use crate::{
    contract::{LayoutRequest, LayoutResponse, LayoutStageTiming},
    geometry::{self, Point, Side},
    gpu::{CandidateScoreRequest, GpuEngine},
    graph::{self, ResolvedGraph},
    router::{self, Candidate},
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    thread,
    time::Instant,
};

fn seed_positions(graph: &ResolvedGraph, spacing: f64) -> HashMap<String, Point> {
    let mut p = geometry::initial_positions(graph, spacing);
    let members: Vec<_> = graph
        .nodes
        .iter()
        .filter(|n| n.container_group_id.is_some())
        .collect();
    let outside: Vec<_> = graph
        .nodes
        .iter()
        .filter(|n| n.container_group_id.is_none())
        .collect();
    if members.is_empty() || outside.is_empty() {
        return p;
    }
    let left = members
        .iter()
        .map(|n| p[&n.id].x - n.width / 2.0)
        .fold(f64::INFINITY, f64::min);
    let right = members
        .iter()
        .map(|n| p[&n.id].x + n.width / 2.0)
        .fold(f64::NEG_INFINITY, f64::max);
    let top = members
        .iter()
        .map(|n| p[&n.id].y - graph::layout_node_height(n) / 2.0)
        .fold(f64::INFINITY, f64::min);
    let bottom = members
        .iter()
        .map(|n| p[&n.id].y + graph::layout_node_height(n) / 2.0)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut owners = HashMap::new();
    for n in &graph.nodes {
        for g in &n.groups {
            for port in &g.port_ids {
                owners.insert(port.clone(), n.id.clone());
            }
        }
    }
    let mut prefer_left = HashMap::<String, usize>::new();
    let mut prefer_right = HashMap::<String, usize>::new();
    for edge in &graph.edges {
        let Some(source_index) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        let source = &graph.nodes[*source_index];
        for target in graph::edge_targets(edge) {
            let Some(target_index) = graph.node_by_port.get(&target) else {
                continue;
            };
            let target = &graph.nodes[*target_index];
            match (
                source.container_group_id.as_deref(),
                target.container_group_id.as_deref(),
            ) {
                (None, Some(_)) => *prefer_left.entry(source.id.clone()).or_default() += 1,
                (Some(_), None) => *prefer_right.entry(target.id.clone()).or_default() += 1,
                _ => {}
            }
        }
    }
    let mut left_nodes = Vec::new();
    let mut right_nodes = Vec::new();
    for n in outside {
        let left_bias = prefer_left.get(&n.id).copied().unwrap_or(0);
        let right_bias = prefer_right.get(&n.id).copied().unwrap_or(0);
        if left_bias > right_bias {
            left_nodes.push(n);
            continue;
        }
        if right_bias > left_bias {
            right_nodes.push(n);
            continue;
        }
        let x_l = left - 2.0 * spacing - n.width / 2.0;
        let x_r = right + 2.0 * spacing + n.width / 2.0;
        let mut lcost = 0.0;
        let mut rcost = 0.0;
        for e in &graph.edges {
            let targets = graph::edge_targets(e);
            for t in targets {
                let a = owners.get(&e.source_port_id);
                let b = owners.get(&t);
                if a.is_some_and(|id| id == &n.id) {
                    if let Some(other) = b {
                        lcost += (x_l - p[other].x).abs();
                        rcost += (x_r - p[other].x).abs();
                    }
                } else if b.is_some_and(|id| id == &n.id)
                    && let Some(other) = a
                {
                    lcost += (x_l - p[other].x).abs();
                    rcost += (x_r - p[other].x).abs();
                }
            }
        }
        if lcost <= rcost {
            left_nodes.push(n)
        } else {
            right_nodes.push(n)
        }
    }
    for (side, mut stack) in [(false, left_nodes), (true, right_nodes)] {
        stack.sort_by(|a, b| {
            p[&a.id]
                .y
                .total_cmp(&p[&b.id].y)
                .then_with(|| a.id.cmp(&b.id))
        });
        let total: f64 = stack
            .iter()
            .map(|n| graph::layout_node_height(n))
            .sum::<f64>()
            + spacing * 2.0 * stack.len().saturating_sub(1) as f64;
        let mut y = (top + bottom) / 2.0 - total / 2.0;
        for n in stack {
            let h = graph::layout_node_height(n);
            p.insert(
                n.id.clone(),
                Point {
                    x: if side {
                        right + 2.0 * spacing + n.width / 2.0
                    } else {
                        left - 2.0 * spacing - n.width / 2.0
                    },
                    y: y + h / 2.0,
                },
            );
            y += h + spacing * 2.0;
        }
    }
    p
}

fn score_request(
    graph: &ResolvedGraph,
    base: &HashMap<String, Point>,
    spacing: f64,
    seed: u32,
    sigma: f64,
    population: usize,
) -> CandidateScoreRequest {
    let node_rects: Vec<[f32; 4]> = graph
        .nodes
        .iter()
        .map(|n| {
            [
                base[&n.id].x as f32,
                base[&n.id].y as f32,
                n.width as f32,
                graph::layout_node_height(n) as f32,
            ]
        })
        .collect();
    let group_members = graph
        .nodes
        .iter()
        .map(|n| n.container_group_id.is_some())
        .collect();
    let mut edge_pairs = Vec::new();
    for e in &graph.edges {
        let s = graph.node_by_port[&e.source_port_id] as u32;
        for t in graph::edge_targets(e) {
            let d = graph.node_by_port[&t] as u32;
            if s != d {
                edge_pairs.push([s, d]);
            }
        }
    }
    let center = [
        base.values().map(|p| p.x).sum::<f64>() as f32 / graph.nodes.len() as f32,
        base.values().map(|p| p.y).sum::<f64>() as f32 / graph.nodes.len() as f32,
    ];
    CandidateScoreRequest {
        node_rects,
        group_members,
        edge_pairs,
        candidate_count: population as u32,
        seed,
        sigma: sigma as f32,
        spacing: spacing as f32,
        center,
    }
}

fn route_position(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    orders: Option<&HashMap<String, Vec<String>>>,
    sides: Option<&HashMap<String, Side>>,
) -> Option<Candidate> {
    // A candidate's positions and port geometry are fixed here; B tries the
    // deterministic whole-edge order variants before deciding that its route
    // lanes are infeasible. Keep the best exact route result, prioritizing
    // hard-check defects before visual score.
    // Keep the fast four-order pass as the normal exact-routing budget. The
    // remaining deterministic orders are reserved for states the fast pass
    // cannot validate, via route_position_adaptive below.
    (0..4)
        .filter_map(|route_variant| {
            router::route_candidate(
                graph,
                positions.clone(),
                spacing,
                variant + route_variant,
                orders,
                sides,
            )
        })
        .min_by(|a, b| candidate_rank(a).total_cmp(&candidate_rank(b)))
}

// Most post-processing proposals are clearly worse than the current best.
// Route one deterministic edge order first, then use a rigorous score lower
// bound for this fixed Node/Port state before paying for the other orders.
// If the first result is not a fully valid zero-crossing layout, retain the
// exhaustive four-order retry because another edge order may be necessary to
// make the state feasible.
fn route_position_competitive(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    orders: Option<&HashMap<String, Vec<String>>>,
    sides: Option<&HashMap<String, Side>>,
) -> Option<Candidate> {
    let mut best =
        router::route_candidate(graph, positions.clone(), spacing, variant, orders, sides);
    let Some(first) = best.as_ref() else {
        for route_variant in 1..4 {
            if let Some(candidate) = router::route_candidate(
                graph,
                positions.clone(),
                spacing,
                variant + route_variant,
                orders,
                sides,
            ) && best
                .as_ref()
                .is_none_or(|current| candidate_rank(&candidate) < candidate_rank(current))
            {
                best = Some(candidate);
            }
        }
        return best;
    };
    if !first.hard_valid || first.crossings != 0 {
        for route_variant in 1..4 {
            if let Some(candidate) = router::route_candidate(
                graph,
                positions.clone(),
                spacing,
                variant + route_variant,
                orders,
                sides,
            ) && best
                .as_ref()
                .is_none_or(|current| candidate_rank(&candidate) < candidate_rank(current))
            {
                best = Some(candidate);
            }
        }
        return best;
    }

    // Compare against the first exact result, not the global incumbent. The
    // caller may need this candidate as a beam state or repair seed even when
    // it does not improve the global best; only skip variants that provably
    // cannot improve this state's best route.
    let threshold = candidate_rank(first);
    if route_score_lower_bound(graph, &positions, spacing, orders, sides)
        .is_some_and(|lower_bound| lower_bound + 1e-6 >= threshold)
    {
        return best;
    }

    for route_variant in 1..4 {
        if let Some(candidate) = router::route_candidate(
            graph,
            positions.clone(),
            spacing,
            variant + route_variant,
            orders,
            sides,
        ) && best
            .as_ref()
            .is_none_or(|current| candidate_rank(&candidate) < candidate_rank(current))
        {
            best = Some(candidate);
        }
    }
    best
}

fn route_score_lower_bound(
    graph: &ResolvedGraph,
    positions: &HashMap<String, Point>,
    spacing: f64,
    order_overrides: Option<&HashMap<String, Vec<String>>>,
    side_overrides: Option<&HashMap<String, Side>>,
) -> Option<f64> {
    let mut orders = geometry::initial_port_orders(graph);
    if let Some(overrides) = order_overrides {
        orders.extend(overrides.clone());
    }
    let geom = geometry::geometry_for(
        graph,
        positions,
        &orders,
        &side_overrides.cloned().unwrap_or_default(),
    )
    .ok()?;
    let groups = geometry::group_bounds(graph, &geom.bounds, spacing);
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut top = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for bounds in geom.bounds.values().chain(groups.values()) {
        left = left.min(bounds.x);
        right = right.max(bounds.x + bounds.width);
        top = top.min(bounds.y);
        bottom = bottom.max(bounds.y + bounds.height);
    }
    let mut minimum_length = 0.0;
    for edge in &graph.edges {
        let source = geom.ports.get(&edge.source_port_id)?;
        // A fan-out tree can share its trunk, so the longest source-to-target
        // Manhattan distance is a safe lower bound (summing branches is not).
        let edge_minimum = graph::edge_targets(edge)
            .iter()
            .filter_map(|target_id| geom.ports.get(target_id))
            .map(|target| (source.x - target.x).abs() + (source.y - target.y).abs())
            .fold(0.0, f64::max);
        minimum_length += edge_minimum;
    }
    Some(router::layout_target_score(
        (right - left).max(1.0),
        (bottom - top).max(1.0),
        minimum_length,
    ))
}

fn route_value_paths(route: &serde_json::Value) -> Vec<Vec<Point>> {
    let mut paths = Vec::new();
    if let Some(points) = route.get("points").and_then(serde_json::Value::as_array) {
        let path: Vec<Point> = points
            .iter()
            .filter_map(|point| {
                Some(Point {
                    x: point.get("x")?.as_f64()?,
                    y: point.get("y")?.as_f64()?,
                })
            })
            .collect();
        if path.len() > 1 {
            paths.push(path);
        }
    }
    if let Some(sections) = route.get("sections").and_then(serde_json::Value::as_array) {
        for section in sections {
            let Some(points) = section.get("points").and_then(serde_json::Value::as_array) else {
                continue;
            };
            let path: Vec<Point> = points
                .iter()
                .filter_map(|point| {
                    Some(Point {
                        x: point.get("x")?.as_f64()?,
                        y: point.get("y")?.as_f64()?,
                    })
                })
                .collect();
            if path.len() > 1 {
                paths.push(path);
            }
        }
    }
    paths
}
fn route_segment_intersection(a: Point, b: Point, c: Point, d: Point) -> Option<Point> {
    let eps = 1e-6;
    let ah = (a.y - b.y).abs() < eps;
    let ch = (c.y - d.y).abs() < eps;
    if ah == ch {
        return None;
    }
    let (h, v) = if ah {
        ((a, b), (c, d))
    } else {
        ((c, d), (a, b))
    };
    let point = Point { x: v.0.x, y: h.0.y };
    (point.x >= h.0.x.min(h.1.x) - eps
        && point.x <= h.0.x.max(h.1.x) + eps
        && point.y >= v.0.y.min(v.1.y) - eps
        && point.y <= v.0.y.max(v.1.y) + eps)
        .then_some(point)
}
fn conflict_route_pairs(candidate: &Candidate) -> Vec<(String, String)> {
    let Some(routes) = candidate.result["optimized"]["routes"].as_array() else {
        return Vec::new();
    };
    let decoded: Vec<_> = routes
        .iter()
        .filter_map(|route| {
            Some((
                route.get("id")?.as_str()?.to_owned(),
                route_value_paths(route),
            ))
        })
        .collect();
    let mut conflicts = Vec::new();
    for left in 0..decoded.len() {
        for right in left + 1..decoded.len() {
            let mut crossed = false;
            'paths: for a_path in &decoded[left].1 {
                for b_path in &decoded[right].1 {
                    for a in a_path.windows(2) {
                        for b in b_path.windows(2) {
                            if let Some(point) = route_segment_intersection(a[0], a[1], b[0], b[1])
                            {
                                let shared_terminal = ([a_path.first(), a_path.last()]
                                    .into_iter()
                                    .flatten()
                                    .any(|p| {
                                        (p.x - point.x).abs() < 1e-6 && (p.y - point.y).abs() < 1e-6
                                    }))
                                    && ([b_path.first(), b_path.last()].into_iter().flatten().any(
                                        |p| {
                                            (p.x - point.x).abs() < 1e-6
                                                && (p.y - point.y).abs() < 1e-6
                                        },
                                    ));
                                if !shared_terminal {
                                    crossed = true;
                                    break 'paths;
                                }
                            }
                        }
                    }
                }
            }
            if crossed {
                conflicts.push((decoded[left].0.clone(), decoded[right].0.clone()));
            }
        }
    }
    conflicts
}
fn route_position_adaptive(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    orders: Option<&HashMap<String, Vec<String>>>,
    sides: Option<&HashMap<String, Side>>,
) -> Option<Candidate> {
    let mut best = route_position(graph, positions.clone(), spacing, variant, orders, sides);
    if best
        .as_ref()
        .is_some_and(|candidate| candidate.hard_valid && candidate.crossings == 0)
    {
        return best;
    }
    for route_variant in 4..8 {
        if let Some(candidate) = router::route_candidate(
            graph,
            positions.clone(),
            spacing,
            variant + route_variant,
            orders,
            sides,
        )
        .filter(|candidate| {
            best.as_ref()
                .is_none_or(|current| candidate_rank(candidate) + 1e-6 < candidate_rank(current))
        }) {
            best = Some(candidate);
        }
    }
    // When geometry changes introduce crossings, route-order variants alone
    // can miss the useful move: the first conflicting route may need to claim
    // a lane before the other one. Reorder only the currently conflicting
    // relationships, then let exact routing place every remaining route.
    if let Some(seed) = best.clone()
        && seed.crossings > 0
    {
        for (index, (first, second)) in conflict_route_pairs(&seed).into_iter().take(2).enumerate()
        {
            for (offset, priority) in [vec![first.clone(), second.clone()], vec![second, first]]
                .into_iter()
                .enumerate()
            {
                let trial = router::route_candidate_prioritized(
                    graph,
                    positions.clone(),
                    spacing,
                    variant.wrapping_add(8 + index * 2 + offset),
                    orders,
                    sides,
                    &priority,
                );
                if let Some(candidate) = trial.filter(|candidate| {
                    best.as_ref().is_none_or(|current| {
                        candidate_rank(candidate) + 1e-6 < candidate_rank(current)
                    })
                }) {
                    best = Some(candidate);
                }
                if best
                    .as_ref()
                    .is_some_and(|candidate| candidate.hard_valid && candidate.crossings == 0)
                {
                    return best;
                }
            }
        }
    }
    best
}
fn candidate_rank(c: &Candidate) -> f64 {
    let checks = &c.result["optimized"]["geometryChecks"];
    let mut rank = 0.0;
    if checks["pairwiseClear"].as_bool() == Some(false) {
        rank += 1e15;
    }
    if checks["routesClearOfNodes"].as_bool() == Some(false) {
        rank += 1e14;
    }
    if checks["nodesOutsideGroups"].as_bool() == Some(false) {
        rank += 1e13;
    }
    if checks["noParallelRouteOverlap"].as_bool() == Some(false) {
        rank += 1e16;
    }
    if checks["atMostOneIntersectionPerPair"].as_bool() == Some(false) {
        rank += 1e16;
    }
    rank += c.result["optimized"]["quality"]["nodeOverlaps"]
        .as_u64()
        .unwrap_or(0) as f64
        * 1e12;
    rank += c.result["optimized"]["geometryFailureIds"]["group"]
        .as_array()
        .map_or(0, |ids| ids.len()) as f64
        * 1e12;
    rank += c.result["optimized"]["quality"]["laneViolations"]
        .as_u64()
        .unwrap_or(0) as f64
        * 1e12;
    if checks["portLabelsClean"].as_bool() != Some(true) {
        rank += 1e10;
    }
    if checks["orthogonal"].as_bool() != Some(true) {
        rank += 1e8;
    }
    if checks["groupBoundaryClean"].as_bool() != Some(true) {
        rank += 1e6;
    }
    let bounds = &c.result["optimized"]["graphBounds"];
    let w = bounds["width"].as_f64().unwrap_or(1.0);
    let h = bounds["height"].as_f64().unwrap_or(1.0);
    let score = c.result["optimized"]["quality"]["overallScore"]
        .as_f64()
        .unwrap_or_else(|| router::layout_target_score(w, h, c.length));
    // Geometry feasibility and crossings stay lexicographically ahead of the
    // unified soft score. All feasible candidates use exactly the same score.
    rank + c.crossings as f64 * 1e15 + score
}
fn transformed(
    base: &HashMap<String, Point>,
    center: Point,
    sx: f64,
    sy: f64,
) -> HashMap<String, Point> {
    base.iter()
        .map(|(id, p)| {
            (
                id.clone(),
                Point {
                    x: center.x + (p.x - center.x) * sx,
                    y: center.y + (p.y - center.y) * sy,
                },
            )
        })
        .collect()
}
fn candidate_center(c: &Candidate) -> Point {
    let mut l = f64::INFINITY;
    let mut r = f64::NEG_INFINITY;
    let mut t = f64::INFINITY;
    let mut b = f64::NEG_INFINITY;
    for p in c.positions.values() {
        l = l.min(p.x);
        r = r.max(p.x);
        t = t.min(p.y);
        b = b.max(p.y);
    }
    Point {
        x: (l + r) / 2.0,
        y: (t + b) / 2.0,
    }
}
fn repack_external_peers(
    graph: &ResolvedGraph,
    positions: &HashMap<String, Point>,
    orders: &HashMap<String, Vec<String>>,
    sides: &HashMap<String, Side>,
    spacing: f64,
) -> Option<HashMap<String, Point>> {
    if graph.container_groups.len() != 1 {
        return None;
    }
    let geom = geometry::geometry_for(graph, positions, orders, sides).ok()?;
    let group = geometry::group_bounds(graph, &geom.bounds, spacing)
        .get(&graph.container_groups[0].id)
        .copied()?;
    let outside: Vec<_> = graph
        .nodes
        .iter()
        .filter(|node| node.container_group_id.is_none())
        .collect();
    if outside.is_empty() {
        return None;
    }
    let mut left_bias = HashMap::<String, usize>::new();
    let mut right_bias = HashMap::<String, usize>::new();
    for edge in &graph.edges {
        let Some(&source_index) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        for target_id in graph::edge_targets(edge) {
            let Some(&target_index) = graph.node_by_port.get(&target_id) else {
                continue;
            };
            let source = &graph.nodes[source_index];
            let target = &graph.nodes[target_index];
            match (
                source.container_group_id.is_some(),
                target.container_group_id.is_some(),
            ) {
                (false, true) => *left_bias.entry(source.id.clone()).or_default() += 1,
                (true, false) => *right_bias.entry(target.id.clone()).or_default() += 1,
                _ => {}
            }
        }
    }
    let mut left = Vec::new();
    let mut right = Vec::new();
    for node in outside {
        let l = left_bias.get(&node.id).copied().unwrap_or(0);
        let r = right_bias.get(&node.id).copied().unwrap_or(0);
        if l > r {
            left.push(node);
        } else if r > l {
            right.push(node);
        } else {
            let mut lcost = 0.0;
            let mut rcost = 0.0;
            for edge in &graph.edges {
                for target_id in graph::edge_targets(edge) {
                    let Some(&source_index) = graph.node_by_port.get(&edge.source_port_id) else {
                        continue;
                    };
                    let Some(&target_index) = graph.node_by_port.get(&target_id) else {
                        continue;
                    };
                    let (peer, other) = if graph.nodes[source_index].id == node.id {
                        (source_index, target_index)
                    } else if graph.nodes[target_index].id == node.id {
                        (target_index, source_index)
                    } else {
                        continue;
                    };
                    let _ = peer;
                    let other_id = &graph.nodes[other].id;
                    let current = positions[other_id];
                    let lx = group.x - 2.0 * spacing - node.width / 2.0;
                    let rx = group.x + group.width + 2.0 * spacing + node.width / 2.0;
                    lcost += (lx - current.x).abs();
                    rcost += (rx - current.x).abs();
                }
            }
            if lcost <= rcost {
                left.push(node);
            } else {
                right.push(node);
            }
        }
    }
    for stack in [&mut left, &mut right] {
        stack.sort_by(|a, b| {
            positions[&a.id]
                .y
                .total_cmp(&positions[&b.id].y)
                .then_with(|| a.id.cmp(&b.id))
        });
    }
    let mut result = positions.clone();
    for (stack, on_left) in [(&left, true), (&right, false)] {
        if stack.is_empty() {
            continue;
        }
        let total = stack
            .iter()
            .map(|node| geom.bounds[&node.id].height)
            .sum::<f64>()
            + 2.0 * spacing * stack.len().saturating_sub(1) as f64;
        let mut y = group.y + group.height / 2.0 - total / 2.0;
        for node in stack {
            let bounds = geom.bounds[&node.id];
            let x = if on_left {
                group.x - 2.0 * spacing - bounds.width / 2.0
            } else {
                group.x + group.width + 2.0 * spacing + bounds.width / 2.0
            };
            result.insert(
                node.id.clone(),
                Point {
                    x,
                    y: y + bounds.height / 2.0,
                },
            );
            y += bounds.height + 2.0 * spacing;
        }
    }
    Some(result)
}
fn port_reorder_key(orders: &HashMap<String, Vec<String>>) -> String {
    let mut keys: Vec<_> = orders.keys().collect();
    keys.sort();
    keys.into_iter()
        .map(|k| format!("{k}={}", orders[k].join(",")))
        .collect::<Vec<_>>()
        .join(";")
}
fn reorder_group_ports(
    graph: &ResolvedGraph,
    orders: &HashMap<String, Vec<String>>,
    node_id: &str,
    group_id: &str,
    moved: &[String],
) -> HashMap<String, Vec<String>> {
    let mut next = orders.clone();
    next.insert(group_id.to_string(), moved.to_vec());
    let key = geometry::node_order_key(node_id);
    if let Some(current) = orders.get(&key) {
        let group_ports: HashSet<&str> = moved.iter().map(String::as_str).collect();
        let slots: Vec<usize> = current
            .iter()
            .enumerate()
            .filter_map(|(index, port)| group_ports.contains(port.as_str()).then_some(index))
            .collect();
        let mut aggregate = current.clone();
        for (slot, port) in slots.into_iter().zip(moved) {
            aggregate[slot] = port.clone();
        }
        next.insert(key, aggregate);
    } else if let Some(node) = graph.nodes.iter().find(|node| node.id == node_id)
        && node.groups.len() > 1
        && node.groups.iter().all(|group| group.order == "variable")
    {
        let aggregate = node
            .groups
            .iter()
            .filter(|group| !graph::is_anchor_group(group))
            .flat_map(|group| {
                if group.id == group_id {
                    moved.to_vec()
                } else {
                    orders
                        .get(&group.id)
                        .cloned()
                        .unwrap_or_else(|| group.port_ids.clone())
                }
            })
            .collect();
        next.insert(key, aggregate);
    }
    next
}
fn refine_port_variables(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
    variant: usize,
    budget: usize,
) -> (Candidate, usize) {
    let mut best = seed;
    let mut spent = 0;
    let mut seen = HashSet::new();
    seen.insert(port_reorder_key(&best.orders));
    // Reorder the visible per-Node Port sequence as well as its local group.
    // geometry_for uses that aggregate sequence when a Node has multiple
    // variable groups; changing only group.id silently left those Ports fixed.
    let mut improved = true;
    while improved && spent < budget {
        improved = false;
        for node in &graph.nodes {
            for group in &node.groups {
                if group.order != "variable" || group.port_ids.len() < 2 {
                    continue;
                }
                let current = best
                    .orders
                    .get(&group.id)
                    .cloned()
                    .unwrap_or_else(|| group.port_ids.clone());
                let mut local = best.clone();
                for from in 0..current.len() {
                    for to in 0..current.len() {
                        if from == to || spent >= budget {
                            continue;
                        }
                        let mut moved = current.clone();
                        let port = moved.remove(from);
                        moved.insert(to, port);
                        let orders =
                            reorder_group_ports(graph, &best.orders, &node.id, &group.id, &moved);
                        let key = port_reorder_key(&orders);
                        if !seen.insert(key) {
                            continue;
                        }
                        spent += 1;
                        if let Some(candidate) = route_position_competitive(
                            graph,
                            best.positions.clone(),
                            spacing,
                            variant + spent,
                            Some(&orders),
                            Some(&best.sides),
                        ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local)
                        {
                            local = candidate;
                        }
                    }
                }
                if candidate_rank(&local) + 1e-6 < candidate_rank(&best) {
                    best = local;
                    improved = true;
                }
            }
        }
    }
    // Side changes are evaluated after order moves so labels, routing and Port
    // order compete in the same exact layout score. Inputs may use any side;
    // outputs retain B's horizontal-side rule.
    let mut ports = Vec::new();
    for node in &graph.nodes {
        for group in &node.groups {
            for port in &group.port_ids {
                ports.push((
                    port.clone(),
                    group.direction.as_deref() == Some("output"),
                    graph::is_anchor_group(group),
                ));
            }
        }
    }
    for (port, is_output, is_anchor) in ports {
        let current = best.sides.get(&port).copied().unwrap_or(Side::East);
        let choices: &[Side] = if is_output && !is_anchor {
            &[Side::East, Side::West]
        } else {
            &Side::ALL
        };
        for side in choices {
            if *side == current || spent >= budget {
                continue;
            }
            let mut sides = best.sides.clone();
            sides.insert(port.clone(), *side);
            spent += 1;
            if let Some(candidate) = route_position_competitive(
                graph,
                best.positions.clone(),
                spacing,
                variant + spent,
                Some(&best.orders),
                Some(&sides),
            ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&best)
            {
                best = candidate;
            }
        }
    }
    (best, spent)
}

// Geometry changes can only be judged fairly after the Port choices they
// unlock have been reconsidered.  Otherwise a useful Node move is rejected
// because its old Port order/side remains attached to it.  This bounded
// compound evaluation is used for structural moves (such as aligning and
// stacking sibling Nodes), where a single move may change several routes.
fn node_order_variants(
    graph: &ResolvedGraph,
    orders: &HashMap<String, Vec<String>>,
    node_id: &str,
) -> Vec<HashMap<String, Vec<String>>> {
    let mut variants = vec![orders.clone()];
    let mut seen = HashSet::new();
    seen.insert(port_reorder_key(orders));
    let Some(node) = graph.nodes.iter().find(|node| node.id == node_id) else {
        return variants;
    };
    for group in &node.groups {
        if group.order != "variable" || group.port_ids.len() < 2 {
            continue;
        }
        let current = orders
            .get(&group.id)
            .cloned()
            .unwrap_or_else(|| group.port_ids.clone());
        let mut permutations = Vec::new();
        if current.len() <= 5 {
            fn permute(items: &mut Vec<String>, at: usize, out: &mut Vec<Vec<String>>) {
                if at == items.len() {
                    out.push(items.clone());
                    return;
                }
                for index in at..items.len() {
                    items.swap(at, index);
                    permute(items, at + 1, out);
                    items.swap(at, index);
                }
            }
            permute(&mut current.clone(), 0, &mut permutations);
        } else {
            for left in 0..current.len() {
                for right in left + 1..current.len() {
                    let mut moved = current.clone();
                    moved.swap(left, right);
                    permutations.push(moved);
                }
            }
        }
        for moved in permutations {
            let candidate = reorder_group_ports(graph, orders, node_id, &group.id, &moved);
            let key = port_reorder_key(&candidate);
            if seen.insert(key) {
                variants.push(candidate);
            }
        }
    }
    variants
}

fn merge_node_order_variant(
    graph: &ResolvedGraph,
    base: &HashMap<String, Vec<String>>,
    node_id: &str,
    variant: &HashMap<String, Vec<String>>,
) -> HashMap<String, Vec<String>> {
    let mut merged = base.clone();
    if let Some(node) = graph.nodes.iter().find(|node| node.id == node_id) {
        for group in &node.groups {
            if let Some(order) = variant.get(&group.id) {
                merged.insert(group.id.clone(), order.clone());
            }
        }
    }
    merged
}

fn refine_geometry_trial(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    budget: usize,
    orders: &HashMap<String, Vec<String>>,
    sides: &HashMap<String, Side>,
    moved_nodes: &[&str],
) -> Option<Candidate> {
    // Search geometry and Port order as one action. Do not require the old
    // order to route first: that made a moved Node geometry disappear before
    // its compensating Port permutation could even be tried.
    let variants: Vec<Vec<HashMap<String, Vec<String>>>> = moved_nodes
        .iter()
        .map(|node_id| node_order_variants(graph, orders, node_id))
        .collect();
    let mut order_trials = Vec::<HashMap<String, Vec<String>>>::new();
    if variants.len() >= 2 {
        for left_orders in &variants[0] {
            for right_orders in &variants[1] {
                let combined = merge_node_order_variant(graph, orders, moved_nodes[0], left_orders);
                let combined =
                    merge_node_order_variant(graph, &combined, moved_nodes[1], right_orders);
                order_trials.push(combined);
            }
        }
    } else if let Some(node_variants) = variants.first() {
        order_trials.extend(node_variants.iter().cloned());
    } else {
        order_trials.push(orders.clone());
    }
    let mut unique = HashSet::new();
    order_trials.retain(|candidate| unique.insert(port_reorder_key(candidate)));
    // Always try the incumbent first, then retain the best single-node
    // permutations for each moved Node. Fill the remaining exact-route budget
    // with the best genuine cross-products. This keeps joint moves visible
    // without letting one large Port group monopolize the search.
    let mut prioritized = Vec::new();
    let mut prioritized_keys = HashSet::new();
    let original_key = port_reorder_key(orders);
    if let Some(original) = order_trials
        .iter()
        .find(|candidate| port_reorder_key(candidate) == original_key)
    {
        prioritized.push(original.clone());
        prioritized_keys.insert(original_key);
    }
    for node_variants in &variants {
        let mut alternatives: Vec<_> = node_variants.iter().skip(1).cloned().collect();
        sort_by_score_once(&mut alternatives, |candidate| {
            joint_proposal_rank(graph, &positions, candidate, sides, spacing)
        });
        alternatives.truncate((budget / 4).max(1));
        for candidate in alternatives {
            let key = port_reorder_key(&candidate);
            if prioritized_keys.insert(key) {
                prioritized.push(candidate);
            }
        }
    }
    let mut compound: Vec<_> = order_trials
        .into_iter()
        .filter(|candidate| !prioritized_keys.contains(&port_reorder_key(candidate)))
        .collect();
    sort_by_score_once(&mut compound, |candidate| {
        joint_proposal_rank(graph, &positions, candidate, sides, spacing)
    });
    prioritized.extend(compound);
    let trial_limit = budget.max(1).min(prioritized.len());
    let mut candidates = Vec::new();
    for (index, candidate_orders) in prioritized.into_iter().take(trial_limit).enumerate() {
        if let Some(candidate) = route_position_adaptive(
            graph,
            positions.clone(),
            spacing,
            variant.wrapping_add(index),
            Some(&candidate_orders),
            Some(sides),
        ) {
            candidates.push(candidate);
        }
    }
    let mut best = candidates
        .into_iter()
        .min_by(|a, b| candidate_rank(a).total_cmp(&candidate_rank(b)))?;
    let (refined, _) = refine_port_variables(
        graph,
        best.clone(),
        spacing,
        variant.saturating_add(trial_limit),
        budget.min(12),
    );
    if candidate_rank(&refined) + 1e-6 < candidate_rank(&best) {
        best = refined;
    }
    Some(best)
}

// Algorithm B's useful post-search work is joint: changing a Port side alters
// the node footprint, which changes where the node can move, which changes
// the best Port sides and routes again.  Run bounded exact coordinate search
// over both variable families instead of treating the first GPU winner as a
// finished layout. Every trial is fully routed and checked by route_candidate.
fn refine_joint_compactness(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
) -> (Candidate, usize) {
    let mut best = seed;
    let mut checked = 0usize;
    let mut side_seen = HashSet::new();
    let mut position_seen = HashSet::new();
    let max_rounds = 8usize;
    for round in 0..max_rounds {
        let score_before = candidate_rank(&best);
        // Port ordering, Node position, and exact routing form one state.
        // Revisit legal order moves after each position/side sweep so a Port
        // permutation unlocked by moving a peer can be accepted next round.
        let (reordered, used) =
            refine_port_variables(graph, best.clone(), spacing, round + checked, 64);
        checked += used;
        best = reordered;
        // Re-evaluate every legal side for every Port from the latest complete
        // state. Outputs retain the existing horizontal-side contract.
        let mut ports = Vec::new();
        for node in &graph.nodes {
            for group in &node.groups {
                for port in &group.port_ids {
                    if graph::is_anchor_group(group) {
                        continue;
                    }
                    ports.push((port.clone(), group.direction.as_deref() == Some("output")));
                }
            }
        }
        for (port, is_output) in ports {
            let current = best.sides.get(&port).copied().unwrap_or(Side::East);
            let choices: &[Side] = if is_output {
                &[Side::East, Side::West]
            } else {
                &Side::ALL
            };
            let mut local_best = best.clone();
            for side in choices {
                if *side == current {
                    continue;
                }
                let key = format!("{}:{}:{:?}", port, round, side);
                if !side_seen.insert(key) {
                    continue;
                }
                let mut sides = best.sides.clone();
                sides.insert(port.clone(), *side);
                checked += 1;
                if let Some(candidate) = route_position_competitive(
                    graph,
                    best.positions.clone(),
                    spacing,
                    round + checked,
                    Some(&best.orders),
                    Some(&sides),
                ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local_best)
                {
                    local_best = candidate;
                }
            }
            best = local_best;
        }

        // Move each Node by whole spacing units. Two scales let the search
        // cross the coarse initial layer gaps and then pack at the local lane
        // scale. A move is accepted only when exact routing remains valid and
        // the combined route/footprint score improves.
        for scale in [2.0, 1.0, 0.5] {
            let step = (spacing * scale).max(1.0);
            let mut changed = true;
            let mut sweeps = 0usize;
            while changed && sweeps < 2 {
                changed = false;
                sweeps += 1;
                for node in &graph.nodes {
                    let Some(origin) = best.positions.get(&node.id).copied() else {
                        continue;
                    };
                    let mut local_best = best.clone();
                    for (dx, dy) in [(-step, 0.0), (step, 0.0), (0.0, -step), (0.0, step)] {
                        let mut positions = best.positions.clone();
                        positions.insert(
                            node.id.clone(),
                            Point {
                                x: origin.x + dx,
                                y: origin.y + dy,
                            },
                        );
                        let key = format!(
                            "{}:{:.1}:{:.1}:{:.1}",
                            node.id, positions[&node.id].x, positions[&node.id].y, step
                        );
                        if !position_seen.insert(key) {
                            continue;
                        }
                        checked += 1;
                        if let Some(candidate) = route_position_competitive(
                            graph,
                            positions,
                            spacing,
                            round + checked,
                            Some(&best.orders),
                            Some(&best.sides),
                        ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local_best)
                        {
                            local_best = candidate;
                        }
                    }
                    if candidate_rank(&local_best) + 1e-6 < candidate_rank(&best) {
                        best = local_best;
                        changed = true;
                    }
                }
            }
        }

        // Reposition whole related regions to escape states where every
        // single Node move is blocked by a neighbour or by a routed lane.
        let mut blocks: Vec<(String, Vec<String>)> = Vec::new();
        for group in &graph.container_groups {
            let mut members: Vec<String> = graph
                .nodes
                .iter()
                .filter(|node| node.container_group_id.as_deref() == Some(group.id.as_str()))
                .map(|node| node.id.clone())
                .collect();
            members.sort();
            if !members.is_empty() {
                blocks.push((format!("group:{}", group.id), members));
            }
        }
        let mut inbound = HashSet::new();
        let mut outbound = HashSet::new();
        for edge in &graph.edges {
            let Some(source) = graph.node_by_port.get(&edge.source_port_id).copied() else {
                continue;
            };
            for target in graph::edge_targets(edge) {
                let Some(destination) = graph.node_by_port.get(&target).copied() else {
                    continue;
                };
                let source_inside = graph.nodes[source].container_group_id.is_some();
                let target_inside = graph.nodes[destination].container_group_id.is_some();
                if !source_inside && target_inside {
                    inbound.insert(source);
                }
                if source_inside && !target_inside {
                    outbound.insert(destination);
                }
            }
        }
        for (name, indices) in [("inbound-peers", inbound), ("outbound-peers", outbound)] {
            let mut ids: Vec<String> = indices
                .into_iter()
                .map(|index| graph.nodes[index].id.clone())
                .collect();
            ids.sort();
            if !ids.is_empty() {
                blocks.push((name.into(), ids));
            }
        }
        for (block_id, ids) in blocks {
            let origins: Option<Vec<Point>> = ids
                .iter()
                .map(|id| best.positions.get(id).copied())
                .collect();
            let Some(origins) = origins else { continue };
            let mut local_best = best.clone();
            for step in [spacing, spacing * 2.0, spacing * 4.0, spacing * 8.0] {
                for (dx, dy) in [(-step, 0.0), (step, 0.0), (0.0, -step), (0.0, step)] {
                    let mut positions = best.positions.clone();
                    for (id, origin) in ids.iter().zip(&origins) {
                        positions.insert(
                            id.clone(),
                            Point {
                                x: origin.x + dx,
                                y: origin.y + dy,
                            },
                        );
                    }
                    let key = format!(
                        "block:{block_id}:{dx:.1}:{dy:.1}:{}",
                        ids.iter()
                            .map(|id| format!("{:.1},{:.1}", positions[id].x, positions[id].y))
                            .collect::<Vec<_>>()
                            .join(";")
                    );
                    if !position_seen.insert(key) {
                        continue;
                    }
                    checked += 1;
                    if let Some(candidate) = route_position_competitive(
                        graph,
                        positions,
                        spacing,
                        round + checked,
                        Some(&best.orders),
                        Some(&best.sides),
                    ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local_best)
                    {
                        local_best = candidate;
                    }
                }
            }
            if candidate_rank(&local_best) + 1e-6 < candidate_rank(&best) {
                best = local_best;
            }
        }

        // Some compact arrangements require two related Nodes to move as a
        // block (or exchange places); neither single-node move is necessarily
        // an improvement on its own. Search connected pairs plus all pairs
        // sharing the same group-membership class, then exact-route each move.
        let mut pair_ids = HashSet::new();
        for edge in &graph.edges {
            let Some(source) = graph.node_by_port.get(&edge.source_port_id).copied() else {
                continue;
            };
            for target in graph::edge_targets(edge) {
                if let Some(destination) = graph.node_by_port.get(&target).copied()
                    && source != destination
                {
                    pair_ids.insert((source.min(destination), source.max(destination)));
                }
            }
        }
        for left in 0..graph.nodes.len() {
            for right in left + 1..graph.nodes.len() {
                if graph.nodes[left].container_group_id.is_some()
                    == graph.nodes[right].container_group_id.is_some()
                {
                    pair_ids.insert((left, right));
                }
            }
        }
        let mut pairs: Vec<_> = pair_ids.into_iter().collect();
        pairs.sort_by(|(a1, b1), (a2, b2)| {
            graph.nodes[*a1]
                .id
                .cmp(&graph.nodes[*a2].id)
                .then_with(|| graph.nodes[*b1].id.cmp(&graph.nodes[*b2].id))
        });
        let step = spacing.max(1.0);
        for (left, right) in pairs {
            let left_id = &graph.nodes[left].id;
            let right_id = &graph.nodes[right].id;
            let (Some(left_origin), Some(right_origin)) = (
                best.positions.get(left_id).copied(),
                best.positions.get(right_id).copied(),
            ) else {
                continue;
            };
            let mut local_best = best.clone();
            for (dx, dy) in [(-step, 0.0), (step, 0.0), (0.0, -step), (0.0, step)] {
                let mut positions = best.positions.clone();
                positions.insert(
                    left_id.clone(),
                    Point {
                        x: left_origin.x + dx,
                        y: left_origin.y + dy,
                    },
                );
                positions.insert(
                    right_id.clone(),
                    Point {
                        x: right_origin.x + dx,
                        y: right_origin.y + dy,
                    },
                );
                let key = format!(
                    "pair:{left_id}:{right_id}:{:.1}:{:.1}:{:.1}:{:.1}",
                    positions[left_id].x,
                    positions[left_id].y,
                    positions[right_id].x,
                    positions[right_id].y
                );
                if !position_seen.insert(key) {
                    continue;
                }
                checked += 1;
                if let Some(candidate) = route_position_competitive(
                    graph,
                    positions,
                    spacing,
                    round + checked,
                    Some(&best.orders),
                    Some(&best.sides),
                ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local_best)
                {
                    local_best = candidate;
                }
            }
            // Position swaps are only meaningful within the same geometric
            // region; never move a Group member outside its Group by swapping.
            if graph.nodes[left].container_group_id == graph.nodes[right].container_group_id {
                let mut positions = best.positions.clone();
                positions.insert(left_id.clone(), right_origin);
                positions.insert(right_id.clone(), left_origin);
                let key = format!(
                    "swap:{left_id}:{right_id}:{:.1}:{:.1}:{:.1}:{:.1}",
                    left_origin.x, left_origin.y, right_origin.x, right_origin.y
                );
                if position_seen.insert(key) {
                    checked += 1;
                    if let Some(candidate) = route_position_competitive(
                        graph,
                        positions,
                        spacing,
                        round + checked,
                        Some(&best.orders),
                        Some(&best.sides),
                    ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&local_best)
                    {
                        local_best = candidate;
                    }
                }
            }
            if candidate_rank(&local_best) + 1e-6 < candidate_rank(&best) {
                best = local_best;
            }
        }
        // A pair can be blocked from improving by itself even when moving it
        // into a shared column and stacking it beside its sibling is better.
        // Treat that as one joint layout action: both centres move together,
        // their vertical order is searched both ways, and exact routing plus
        // all clearances decide whether the arrangement is legal.
        let current_geom =
            geometry::geometry_for(graph, &best.positions, &best.orders, &best.sides).ok();
        if let Some(current_geom) = current_geom {
            let mut proposals = Vec::new();
            let mut related = HashSet::new();
            for edge in &graph.edges {
                let Some(source) = graph.node_by_port.get(&edge.source_port_id).copied() else {
                    continue;
                };
                for target in graph::edge_targets(edge) {
                    if let Some(destination) = graph.node_by_port.get(&target).copied()
                        && source != destination
                        && graph.nodes[source].container_group_id
                            == graph.nodes[destination].container_group_id
                    {
                        related.insert((source.min(destination), source.max(destination)));
                    }
                }
            }
            for left in 0..graph.nodes.len() {
                for right in left + 1..graph.nodes.len() {
                    if graph.nodes[left].container_group_id != graph.nodes[right].container_group_id
                    {
                        continue;
                    }
                    let a = current_geom.bounds[&graph.nodes[left].id];
                    let b = current_geom.bounds[&graph.nodes[right].id];
                    let horizontal_gap = (a.x - b.x).abs() - (a.width + b.width) / 2.0;
                    let key = (left, right);
                    proposals.push((horizontal_gap.abs(), !related.contains(&key), left, right));
                }
            }
            // Vertical stacking is most useful for pairs whose current boxes
            // are horizontally close: stacking those can reclaim width. The
            // old ordering preferred the *largest* gap and then examined only
            // two pairs, which systematically skipped the promising moves.
            proposals.sort_by(|a, b| {
                a.0.total_cmp(&b.0)
                    .then_with(|| a.1.cmp(&b.1))
                    .then_with(|| graph.nodes[a.2].id.cmp(&graph.nodes[b.2].id))
                    .then_with(|| graph.nodes[a.3].id.cmp(&graph.nodes[b.3].id))
            });
            for (_, _, left, right) in proposals.into_iter().take(4) {
                let left_id = &graph.nodes[left].id;
                let right_id = &graph.nodes[right].id;
                let a = current_geom.bounds[left_id];
                let b = current_geom.bounds[right_id];
                let (Some(pa), Some(pb)) = (
                    best.positions.get(left_id).copied(),
                    best.positions.get(right_id).copied(),
                ) else {
                    continue;
                };
                let center_x = (pa.x + pb.x) * 0.5;
                let center_y = (pa.y + pb.y) * 0.5;
                let separation = (a.height + b.height) * 0.5 + spacing * 2.0;
                let mut arrangements = Vec::new();
                // Try one-sided alignment as well as moving both Nodes to a
                // shared column. One-sided moves preserve the anchor's route
                // geometry and can cross a barrier that rejects a half-shift.
                for sign in [-1.0, 1.0] {
                    let mut positions = best.positions.clone();
                    positions.insert(
                        right_id.clone(),
                        Point {
                            x: pa.x,
                            y: pa.y + sign * separation,
                        },
                    );
                    arrangements.push((positions, left_id.as_str(), right_id.as_str()));
                    let mut positions = best.positions.clone();
                    positions.insert(
                        left_id.clone(),
                        Point {
                            x: pb.x,
                            y: pb.y + sign * separation,
                        },
                    );
                    arrangements.push((positions, right_id.as_str(), left_id.as_str()));
                }
                for (upper, lower) in [(left, right), (right, left)] {
                    let upper_node = &graph.nodes[upper];
                    let lower_node = &graph.nodes[lower];
                    // Enumerate the three natural alignments of two differently
                    // sized boxes. Anchor at the pair's current left/right
                    // extents so a compact stack can actually move toward the
                    // existing layout instead of staying centered in the old
                    // gap between the boxes.
                    let pair_left = (pa.x - a.width * 0.5).min(pb.x - b.width * 0.5);
                    let pair_right = (pa.x + a.width * 0.5).max(pb.x + b.width * 0.5);
                    for (upper_x, lower_x) in [
                        (center_x, center_x),
                        (
                            pair_left + upper_node.width * 0.5,
                            pair_left + lower_node.width * 0.5,
                        ),
                        (
                            pair_right - upper_node.width * 0.5,
                            pair_right - lower_node.width * 0.5,
                        ),
                    ] {
                        let mut stacked = best.positions.clone();
                        stacked.insert(
                            upper_node.id.clone(),
                            Point {
                                x: upper_x,
                                y: center_y - separation * 0.5,
                            },
                        );
                        stacked.insert(
                            lower_node.id.clone(),
                            Point {
                                x: lower_x,
                                y: center_y + separation * 0.5,
                            },
                        );
                        arrangements.push((
                            stacked,
                            upper_node.id.as_str(),
                            lower_node.id.as_str(),
                        ));
                    }
                }
                sort_by_score_once(&mut arrangements, |arrangement| {
                    joint_position_rank(graph, &arrangement.0, spacing)
                });
                arrangements.truncate(4);
                for (positions, first_id, second_id) in arrangements {
                    let key = format!(
                        "stack:{first_id}:{second_id}:{:.1},{:.1}:{:.1},{:.1}",
                        positions[left_id].x,
                        positions[left_id].y,
                        positions[right_id].x,
                        positions[right_id].y
                    );
                    if !position_seen.insert(key) {
                        continue;
                    }
                    let trial_orders = best.orders.clone();
                    let trial_sides = best.sides.clone();
                    checked += 1;
                    if let Some(candidate) = refine_geometry_trial(
                        graph,
                        positions.clone(),
                        spacing,
                        round + checked,
                        8,
                        &trial_orders,
                        &trial_sides,
                        &[first_id, second_id],
                    ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&best)
                    {
                        best = candidate;
                    }
                    // Moving a Group's internal Nodes changes the frame; the
                    // best external peer arrangement may need to move with it.
                    // Repack peers from interface direction preferences, then
                    // route and score the complete compound layout.
                    if let Some(repacked) = repack_external_peers(
                        graph,
                        &positions,
                        &trial_orders,
                        &trial_sides,
                        spacing,
                    ) {
                        checked += 1;
                        if let Some(candidate) = refine_geometry_trial(
                            graph,
                            repacked,
                            spacing,
                            round + checked,
                            8,
                            &trial_orders,
                            &trial_sides,
                            &[first_id, second_id],
                        ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&best)
                        {
                            best = candidate;
                        }
                    }
                }
            }
        }
        // A position change can make a different Port side preferable. The
        // next round revisits all Port choices; stop once the joint state
        // reaches a local fixed point.
        if candidate_rank(&best) + 1e-6 >= score_before {
            break;
        }
    }
    (best, checked)
}

// If the best exact layout still exceeds the target envelope, repack the
// ungrouped Environment peers into two rows above/below the Group. This is a
// targeted feasibility move: Node sizes and the Group's internal layout stay
// intact, while every candidate is routed and checked by the normal exact
// path before it can replace the current result.
fn fit_target_envelope(graph: &ResolvedGraph, seed: Candidate, spacing: f64) -> (Candidate, usize) {
    if graph.container_groups.len() != 1 || seed.within_target {
        return (seed, 0);
    }
    let outside: Vec<_> = graph
        .nodes
        .iter()
        .filter(|node| node.container_group_id.is_none())
        .collect();
    if outside.len() < 2 {
        return (seed, 0);
    }
    let Ok(geom) = geometry::geometry_for(graph, &seed.positions, &seed.orders, &seed.sides) else {
        return (seed, 0);
    };
    let groups = geometry::group_bounds(graph, &geom.bounds, spacing);
    let Some(group) = groups.get(&graph.container_groups[0].id).copied() else {
        return (seed, 0);
    };
    let mut linked_x: HashMap<String, (f64, usize)> = HashMap::new();
    let mut linked_y: HashMap<String, (f64, usize)> = HashMap::new();
    for edge in &graph.edges {
        let Some(&source) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        for target in graph::edge_targets(edge) {
            let Some(&destination) = graph.node_by_port.get(&target) else {
                continue;
            };
            let (outside_index, inside_index) = if graph.nodes[source].container_group_id.is_none()
                && graph.nodes[destination].container_group_id.is_some()
            {
                (source, destination)
            } else if graph.nodes[source].container_group_id.is_some()
                && graph.nodes[destination].container_group_id.is_none()
            {
                (destination, source)
            } else {
                continue;
            };
            let inside_x = seed.positions[&graph.nodes[inside_index].id].x;
            let inside_y = seed.positions[&graph.nodes[inside_index].id].y;
            let entry = linked_x
                .entry(graph.nodes[outside_index].id.clone())
                .or_insert((0.0, 0));
            entry.0 += inside_x;
            entry.1 += 1;
            let entry = linked_y
                .entry(graph.nodes[outside_index].id.clone())
                .or_insert((0.0, 0));
            entry.0 += inside_y;
            entry.1 += 1;
        }
    }
    let mut horizontal_order: Vec<_> = outside.iter().map(|node| node.id.clone()).collect();
    horizontal_order.sort_by(|a, b| {
        let ax = linked_x
            .get(a)
            .map(|(sum, count)| sum / (*count).max(1) as f64)
            .unwrap_or(seed.positions[a].x);
        let bx = linked_x
            .get(b)
            .map(|(sum, count)| sum / (*count).max(1) as f64)
            .unwrap_or(seed.positions[b].x);
        ax.total_cmp(&bx).then_with(|| a.cmp(b))
    });
    let mut vertical_order: Vec<_> = outside.iter().map(|node| node.id.clone()).collect();
    vertical_order.sort_by(|a, b| {
        let ay = linked_y
            .get(a)
            .map(|(sum, count)| sum / (*count).max(1) as f64)
            .unwrap_or(seed.positions[a].y);
        let by = linked_y
            .get(b)
            .map(|(sum, count)| sum / (*count).max(1) as f64)
            .unwrap_or(seed.positions[b].y);
        ay.total_cmp(&by).then_with(|| a.cmp(b))
    });
    let mut best = seed;
    let mut repair_seed: Option<Candidate> = None;
    let mut checked = 0usize;
    let configurations = 4usize.checked_pow(outside.len() as u32).unwrap_or(0);
    for mut code in 0..configurations {
        let mut north = Vec::new();
        let mut south = Vec::new();
        let mut west = Vec::new();
        let mut east = Vec::new();
        let mut side_for = HashMap::new();
        for node in &outside {
            let assigned = code % 4;
            code /= 4;
            side_for.insert(node.id.clone(), assigned);
            match assigned {
                0 => north.push(node.id.clone()),
                1 => south.push(node.id.clone()),
                2 => west.push(node.id.clone()),
                _ => east.push(node.id.clone()),
            }
        }
        north.sort_by_key(|id| {
            horizontal_order
                .iter()
                .position(|item| item == id)
                .unwrap_or(usize::MAX)
        });
        south.sort_by_key(|id| {
            horizontal_order
                .iter()
                .position(|item| item == id)
                .unwrap_or(usize::MAX)
        });
        west.sort_by_key(|id| {
            vertical_order
                .iter()
                .position(|item| item == id)
                .unwrap_or(usize::MAX)
        });
        east.sort_by_key(|id| {
            vertical_order
                .iter()
                .position(|item| item == id)
                .unwrap_or(usize::MAX)
        });
        let mut positions = best.positions.clone();
        for (row, above) in [(&north, true), (&south, false)] {
            if row.is_empty() {
                continue;
            }
            let width = row.iter().map(|id| geom.bounds[id].width).sum::<f64>()
                + 2.0 * spacing * row.len().saturating_sub(1) as f64;
            let height = row
                .iter()
                .map(|id| geom.bounds[id].height)
                .fold(0.0, f64::max);
            let mut x = group.x + group.width / 2.0 - width / 2.0;
            let y = if above {
                group.y - 2.0 * spacing - height / 2.0
            } else {
                group.y + group.height + 2.0 * spacing + height / 2.0
            };
            for id in row {
                let w = geom.bounds[id].width;
                positions.insert(id.clone(), Point { x: x + w / 2.0, y });
                x += w + 2.0 * spacing;
            }
        }
        for (column, left) in [(&west, true), (&east, false)] {
            if column.is_empty() {
                continue;
            }
            let height = column.iter().map(|id| geom.bounds[id].height).sum::<f64>()
                + 2.0 * spacing * column.len().saturating_sub(1) as f64;
            let width = column
                .iter()
                .map(|id| geom.bounds[id].width)
                .fold(0.0, f64::max);
            let mut y = group.y + group.height / 2.0 - height / 2.0;
            let x = if left {
                group.x - 2.0 * spacing - width / 2.0
            } else {
                group.x + group.width + 2.0 * spacing + width / 2.0
            };
            for id in column {
                let h = geom.bounds[id].height;
                positions.insert(id.clone(), Point { x, y: y + h / 2.0 });
                y += h + 2.0 * spacing;
            }
        }
        // Reject placements whose node and Group footprint is already too far
        // outside the target. Exact routed bounds can grow beyond this estimate.
        let candidate_geom =
            match geometry::geometry_for(graph, &positions, &best.orders, &best.sides) {
                Ok(value) => value,
                Err(_) => continue,
            };
        let mut left = group.x;
        let mut right = group.x + group.width;
        let mut top = group.y;
        let mut bottom = group.y + group.height;
        for bounds in candidate_geom.bounds.values() {
            left = left.min(bounds.x);
            right = right.max(bounds.x + bounds.width);
            top = top.min(bounds.y);
            bottom = bottom.max(bounds.y + bounds.height);
        }
        if right - left > router::TARGET_WIDTH + spacing * 4.0
            || bottom - top > router::TARGET_HEIGHT + spacing * 4.0
        {
            continue;
        }
        let mut sides = best.sides.clone();
        for node in &outside {
            let assigned = side_for[&node.id];
            let input_side = match assigned {
                0 => Side::South,
                1 => Side::North,
                2 => Side::East,
                _ => Side::West,
            };
            // Keep output Port sides searchable. Forcing them to face the
            // Group can destroy a valid short route for north/south peers.
            for port_group in &node.groups {
                if port_group.direction.as_deref() == Some("input")
                    && !graph::is_anchor_group(port_group)
                {
                    for port in &port_group.port_ids {
                        sides.insert(port.clone(), input_side);
                    }
                }
            }
        }
        checked += 1;
        if let Some(candidate) = route_position_competitive(
            graph,
            positions,
            spacing,
            checked % 4,
            Some(&best.orders),
            Some(&sides),
        ) {
            if candidate_rank(&candidate) + 1e-6 < candidate_rank(&best) {
                best = candidate.clone();
            }
            let repair_key = |candidate: &Candidate| {
                (
                    candidate.result["optimized"]["quality"]["laneViolations"]
                        .as_u64()
                        .unwrap_or(u64::MAX),
                    candidate.crossings,
                    candidate_rank(candidate),
                )
            };
            if repair_seed
                .as_ref()
                .is_none_or(|old| repair_key(&candidate) < repair_key(old))
            {
                repair_seed = Some(candidate);
            }
        }
    }
    if let Some(seed) = repair_seed {
        let (repaired, used) = refine_port_variables(graph, seed, spacing, 0, 128);
        checked += used;
        if candidate_rank(&repaired) + 1e-6 < candidate_rank(&best) {
            best = repaired;
        }
    }
    (best, checked)
}

fn compact_external_rows(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
) -> (Candidate, usize) {
    if graph.container_groups.len() != 1 {
        return (seed, 0);
    }
    let mut best = seed;
    let mut checked = 0usize;
    for step in [
        (spacing - 1.0).max(1.0),
        spacing * 0.75,
        spacing / 2.0,
        spacing / 4.0,
        1.0,
    ] {
        for _pass in 0..3 {
            let Ok(geom) =
                geometry::geometry_for(graph, &best.positions, &best.orders, &best.sides)
            else {
                break;
            };
            let groups = geometry::group_bounds(graph, &geom.bounds, spacing);
            let Some(group) = groups.get(&graph.container_groups[0].id).copied() else {
                break;
            };
            let center_y = group.y + group.height / 2.0;
            let outside: Vec<_> = graph
                .nodes
                .iter()
                .filter(|node| node.container_group_id.is_none())
                .map(|node| node.id.clone())
                .collect();
            let count = if outside.len() <= 8 {
                1usize.checked_shl(outside.len() as u32).unwrap_or(0)
            } else {
                0
            };
            let masks: Vec<usize> = if count > 0 {
                (1..count).collect()
            } else {
                let mut selected = Vec::new();
                for i in 0..outside.len() {
                    selected.push(1usize.checked_shl(i as u32).unwrap_or(0));
                    for j in i + 1..outside.len() {
                        selected.push(
                            1usize.checked_shl(i as u32).unwrap_or(0)
                                | 1usize.checked_shl(j as u32).unwrap_or(0),
                        );
                    }
                }
                selected
            };
            let origin = best.positions.clone();
            let mut local = best.clone();
            for mask in masks {
                let mut positions = origin.clone();
                for (index, id) in outside.iter().enumerate() {
                    if mask & (1usize << index) != 0 {
                        let p = positions.get_mut(id).unwrap();
                        p.y += if p.y < center_y { step } else { -step };
                    }
                }
                checked += 1;
                if let Some(candidate) = route_position_competitive(
                    graph,
                    positions,
                    spacing,
                    checked % 4,
                    Some(&best.orders),
                    Some(&best.sides),
                )
                .filter(|candidate| candidate_rank(candidate) + 1e-6 < candidate_rank(&local))
                {
                    local = candidate;
                }
            }
            if candidate_rank(&local) + 1e-6 < candidate_rank(&best) {
                best = local;
            } else {
                break;
            }
        }
    }
    (best, checked)
}

// External peers have two complementary moves: assign them to a side/row of
// the Group, then compact their rows toward the Group's centre. Run both over
// one evolving incumbent and share the same exact-route gate so stage 30 does
// not restart from an unrelated snapshot.
fn refine_external_layout(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
) -> (Candidate, usize) {
    let (fitted, fit_checks) = fit_target_envelope(graph, seed, spacing);
    let (compacted, compact_checks) = compact_external_rows(graph, fitted, spacing);
    (compacted, fit_checks + compact_checks)
}

fn compact_target_height(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
) -> (Candidate, usize) {
    let mut best = seed;
    let mut checked = 0usize;
    let center = candidate_center(&best);
    for sy in [0.96, 0.92, 0.88, 0.84, 0.80, 0.76] {
        let positions = transformed(&best.positions, center, 1.0, sy);
        checked += 1;
        if let Some(candidate) = route_position(
            graph,
            positions,
            spacing,
            checked % 4,
            Some(&best.orders),
            Some(&best.sides),
        )
        .filter(|candidate| candidate_rank(candidate) + 1e-6 < candidate_rank(&best))
        {
            best = candidate;
        }
    }
    (best, checked)
}

fn candidate_state_key(candidate: &Candidate) -> String {
    let mut ids: Vec<_> = candidate.positions.keys().collect();
    ids.sort();
    let positions = ids
        .into_iter()
        .map(|id| {
            let point = candidate.positions[id];
            format!("{id}:{:.1}:{:.1}", point.x, point.y)
        })
        .collect::<Vec<_>>()
        .join(";");
    let mut side_ids: Vec<_> = candidate.sides.keys().collect();
    side_ids.sort();
    let sides = side_ids
        .into_iter()
        .map(|id| format!("{id}:{:?}", candidate.sides[id]))
        .collect::<Vec<_>>()
        .join(";");
    format!(
        "{positions}|{}|{sides}",
        port_reorder_key(&candidate.orders)
    )
}

// Keep hard feasibility/crossings separate, then use the same unified score
// used by final selection. Action-family retention below still preserves
// intermediate structural moves that need a follow-up Node/Port change.
fn joint_objectives(candidate: &Candidate) -> [f64; 2] {
    let layout = &candidate.result["optimized"];
    let constraint_cost = if candidate.hard_valid {
        candidate.crossings as f64
    } else {
        1e9 + candidate.crossings as f64
    };
    [
        constraint_cost,
        layout["quality"]["overallScore"]
            .as_f64()
            .unwrap_or(f64::INFINITY),
    ]
}

fn select_joint_frontier(pool: Vec<(usize, usize, Candidate)>, limit: usize) -> Vec<Candidate> {
    let mut unique = HashSet::new();
    let mut items: Vec<(usize, usize, Candidate, [f64; 2])> = pool
        .into_iter()
        .filter_map(|(parent, kind, candidate)| {
            unique.insert(candidate_state_key(&candidate)).then(|| {
                let objectives = joint_objectives(&candidate);
                (parent, kind, candidate, objectives)
            })
        })
        .collect();
    if items.len() <= limit {
        return items
            .drain(..)
            .map(|(_, _, candidate, _)| candidate)
            .collect();
    }

    let mut pareto = Vec::new();
    for i in 0..items.len() {
        let dominated = (0..items.len()).any(|j| {
            j != i && {
                let mut strictly_better = false;
                for objective in 0..2 {
                    if items[j].3[objective] > items[i].3[objective] + 1e-9 {
                        return false;
                    }
                    if items[j].3[objective] + 1e-9 < items[i].3[objective] {
                        strictly_better = true;
                    }
                }
                strictly_better
            }
        });
        if !dominated {
            pareto.push(i);
        }
    }
    // Keep diversity across feasibility and overall score while action-family
    // retention below protects useful intermediate structural moves.
    let mut crowding = vec![0.0f64; items.len()];
    for objective in 0..2 {
        let mut order = pareto.clone();
        order.sort_by(|a, b| items[*a].3[objective].total_cmp(&items[*b].3[objective]));
        let min = items[order[0]].3[objective];
        let max = items[*order.last().unwrap()].3[objective];
        crowding[order[0]] = f64::INFINITY;
        crowding[*order.last().unwrap()] = f64::INFINITY;
        let range = max - min;
        if range <= 1e-9 {
            continue;
        }
        for position in 1..order.len() - 1 {
            let index = order[position];
            if crowding[index].is_finite() {
                crowding[index] += (items[order[position + 1]].3[objective]
                    - items[order[position - 1]].3[objective])
                    / range;
            }
        }
    }
    pareto.sort_by(|a, b| {
        crowding[*b]
            .total_cmp(&crowding[*a])
            .then_with(|| candidate_rank(&items[*a].2).total_cmp(&candidate_rank(&items[*b].2)))
    });
    let mut selected = Vec::with_capacity(limit);
    let mut selected_keys = HashSet::new();
    let mut parents = HashMap::<usize, usize>::new();
    // Preserve one best exact-routed successor from every action family,
    // including dominated intermediate states. A structural move can be a
    // necessary first half of a useful Node+Port sequence even if it briefly
    // worsens area or route length; Pareto pruning alone would erase it before
    // the follow-up action gets evaluated.
    let move_kinds: HashSet<usize> = items.iter().map(|item| item.1).collect();
    let mut ordered_kinds: Vec<usize> = move_kinds.into_iter().collect();
    ordered_kinds.sort_unstable();
    for kind in ordered_kinds {
        let mut family: Vec<usize> = (0..items.len())
            .filter(|index| items[*index].1 == kind)
            .collect();
        family
            .sort_by(|a, b| candidate_rank(&items[*a].2).total_cmp(&candidate_rank(&items[*b].2)));
        let family_limit = if kind == 12 { 4 } else { 1 };
        let mut kept = 0usize;
        for index in family {
            let (parent, _, candidate, _) = &items[index];
            if parents.get(parent).copied().unwrap_or(0) >= 2
                || !selected_keys.insert(candidate_state_key(candidate))
            {
                continue;
            }
            selected.push(index);
            *parents.entry(*parent).or_default() += 1;
            kept += 1;
            if kept >= family_limit || selected.len() == limit {
                break;
            }
        }
        if selected.len() == limit {
            break;
        }
    }
    for index in pareto {
        if selected.len() >= limit {
            break;
        }
        let (parent, _, candidate, _) = &items[index];
        if parents.get(parent).copied().unwrap_or(0) >= 2
            || !selected_keys.insert(candidate_state_key(candidate))
        {
            continue;
        }
        selected.push(index);
        *parents.entry(*parent).or_default() += 1;
    }
    if selected.len() < limit {
        let mut remainder: Vec<usize> = (0..items.len()).collect();
        remainder
            .sort_by(|a, b| candidate_rank(&items[*a].2).total_cmp(&candidate_rank(&items[*b].2)));
        for index in remainder {
            if selected.len() >= limit {
                break;
            }
            let (parent, _, candidate, _) = &items[index];
            if parents.get(parent).copied().unwrap_or(0) >= 2
                || !selected_keys.insert(candidate_state_key(candidate))
            {
                continue;
            }
            selected.push(index);
            *parents.entry(*parent).or_default() += 1;
        }
    }
    selected.into_iter().map(|i| items[i].2.clone()).collect()
}

type JointState = (
    HashMap<String, Point>,
    HashMap<String, Vec<String>>,
    HashMap<String, Side>,
);
type JointMove = (usize, JointState);
fn push_joint_position(
    out: &mut Vec<JointMove>,
    kind: usize,
    state: &Candidate,
    positions: HashMap<String, Point>,
) {
    out.push((kind, (positions, state.orders.clone(), state.sides.clone())));
}
fn joint_state_key(state: &JointState) -> String {
    let mut ids: Vec<_> = state.0.keys().collect();
    ids.sort();
    let positions = ids
        .into_iter()
        .map(|id| {
            let point = state.0[id];
            format!("{id}:{:.1}:{:.1}", point.x, point.y)
        })
        .collect::<Vec<_>>()
        .join(";");
    let mut side_ids: Vec<_> = state.2.keys().collect();
    side_ids.sort();
    let sides = side_ids
        .into_iter()
        .map(|id| format!("{id}:{:?}", state.2[id]))
        .collect::<Vec<_>>()
        .join(";");
    format!("{positions}|{}|{sides}", port_reorder_key(&state.1))
}

fn clearance_overlap(a: geometry::Rect, b: geometry::Rect, spacing: f64) -> bool {
    a.x + a.width + 2.0 * spacing > b.x + 1e-6
        && b.x + b.width + 2.0 * spacing > a.x + 1e-6
        && a.y + a.height + 2.0 * spacing > b.y + 1e-6
        && b.y + b.height + 2.0 * spacing > a.y + 1e-6
}

// Move one Node into a tighter position, then propagate the displacement
// through every colliding Node. Each blocker can yield on any axis, so a push
// chain can route around occupied space instead of assuming one preferred
// perpendicular direction. Group membership is never edited; exact geometry
// and route checks later decide whether the resulting layout is acceptable.
fn push_chain_candidates(
    graph: &ResolvedGraph,
    geom: &geometry::Geometry,
    positions: &HashMap<String, Point>,
    target_id: &str,
    dx: f64,
    dy: f64,
    spacing: f64,
) -> Vec<HashMap<String, Point>> {
    let mut next = positions.clone();
    let Some(origin) = next.get(target_id).copied() else {
        return Vec::new();
    };
    next.insert(
        target_id.to_string(),
        Point {
            x: origin.x + dx,
            y: origin.y + dy,
        },
    );
    let horizontal = dx.abs() > 1e-6;
    let Some(target_index) = graph.nodes.iter().position(|node| node.id == target_id) else {
        return Vec::new();
    };
    let target_bounds = geom.bounds[target_id];
    // Treat the target's motion as a swept body, not a teleport. Nodes crossed
    // on the way to the inward destination must yield even when they do not
    // overlap the target at its final position.
    let sweep = if horizontal {
        geometry::Rect {
            x: (origin.x + dx.min(0.0)) - target_bounds.width * 0.5,
            y: origin.y - target_bounds.height * 0.5,
            width: dx.abs() + target_bounds.width,
            height: target_bounds.height,
        }
    } else {
        geometry::Rect {
            x: origin.x - target_bounds.width * 0.5,
            y: (origin.y + dy.min(0.0)) - target_bounds.height * 0.5,
            width: target_bounds.width,
            height: dy.abs() + target_bounds.height,
        }
    };
    let initial_displaced = HashMap::<usize, usize>::from([(target_index, 0)]);
    // The requested Node has already moved, even if its sweep does not hit a
    // blocker. Treat that as a valid terminal candidate; otherwise free-space
    // moves (including a legal landing on another side of a Group) vanished
    // unless they happened to push a second Node.
    let mut frontier = VecDeque::from([(next, initial_displaced, true)]);
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    let mut result_seen = HashSet::new();
    let mut expanded = 0usize;
    while !frontier.is_empty() && expanded < 96 && results.len() < 16 {
        let (next, displaced, moved_any) = frontier.pop_front().unwrap();
        expanded += 1;
        let mut collision = None;
        // First clear the swept corridor. When the target is outside a Group,
        // only peer outside Nodes yield; Group members remain a fixed boundary.
        for peer_index in 0..graph.nodes.len() {
            if peer_index == target_index {
                continue;
            }
            let peer = &graph.nodes[peer_index];
            if graph.nodes[target_index].container_group_id.is_none()
                && peer.container_group_id.is_some()
            {
                continue;
            }
            if graph.nodes[target_index].container_group_id.is_some()
                && peer.container_group_id != graph.nodes[target_index].container_group_id
            {
                continue;
            }
            let Some(center) = next.get(&peer.id).copied() else {
                continue;
            };
            let bounds = geom.bounds[&peer.id];
            let rect = geometry::Rect {
                x: center.x - bounds.width * 0.5,
                y: center.y - bounds.height * 0.5,
                width: bounds.width,
                height: bounds.height,
            };
            if clearance_overlap(sweep, rect, spacing) {
                collision = Some((peer_index, target_index, Some(sweep)));
                break;
            }
        }
        'pairs: for left in 0..graph.nodes.len() {
            for right in left + 1..graph.nodes.len() {
                if collision.is_some() {
                    break 'pairs;
                }
                if !displaced.contains_key(&left) && !displaced.contains_key(&right) {
                    continue;
                }
                let left_node = &graph.nodes[left];
                let right_node = &graph.nodes[right];
                let (Some(left_center), Some(right_center)) =
                    (next.get(&left_node.id), next.get(&right_node.id))
                else {
                    continue;
                };
                let shift_rect = |node_index: usize, center: Point| {
                    let node = &graph.nodes[node_index];
                    let base = geom.bounds[&node.id];
                    geometry::Rect {
                        x: center.x - base.width * 0.5,
                        y: center.y - base.height * 0.5,
                        width: base.width,
                        height: base.height,
                    }
                };
                if !clearance_overlap(
                    shift_rect(left, *left_center),
                    shift_rect(right, *right_center),
                    spacing,
                ) {
                    continue;
                }
                let push_index = if left == target_index {
                    right
                } else if right == target_index {
                    left
                } else {
                    match (displaced.get(&left), displaced.get(&right)) {
                        (Some(_), None) => right,
                        (None, Some(_)) => left,
                        (Some(a), Some(b)) => {
                            if a <= b {
                                right
                            } else {
                                left
                            }
                        }
                        (None, None) => continue,
                    }
                };
                let anchor_index = if push_index == left { right } else { left };
                collision = Some((push_index, anchor_index, None));
                break 'pairs;
            }
        }
        let Some((push_index, anchor_index, anchor_override)) = collision else {
            if moved_any {
                let mut ids: Vec<_> = next.keys().collect();
                ids.sort();
                let key = ids
                    .into_iter()
                    .map(|id| format!("{id}:{:.1}:{:.1}", next[id].x, next[id].y))
                    .collect::<Vec<_>>()
                    .join(";");
                if result_seen.insert(key) {
                    results.push(next);
                }
            }
            continue;
        };
        if push_index == target_index {
            continue;
        }
        let push_node = &graph.nodes[push_index];
        let anchor_node = &graph.nodes[anchor_index];
        let (Some(push_center), Some(anchor_center)) = (
            next.get(&push_node.id).copied(),
            next.get(&anchor_node.id).copied(),
        ) else {
            continue;
        };
        let push_bounds = geom.bounds[&push_node.id];
        let anchor_bounds = geom.bounds[&anchor_node.id];
        // The yielding node can move on any of the four axes. Restricting a
        // horizontal sweep to vertical displacement (or vice versa) misses
        // useful layouts where a blocker should continue along the sweep,
        // retreat toward the source, or yield diagonally over multiple steps.
        // Each branch is still axis-aligned; exact geometry and routing later
        // decide which direction is legal and useful for the whole graph.
        let anchor_rect = anchor_override.unwrap_or(geometry::Rect {
            x: anchor_center.x - anchor_bounds.width * 0.5,
            y: anchor_center.y - anchor_bounds.height * 0.5,
            width: anchor_bounds.width,
            height: anchor_bounds.height,
        });
        let required_x = (push_bounds.width + anchor_rect.width) * 0.5 + 2.0 * spacing;
        let required_y = (push_bounds.height + anchor_rect.height) * 0.5 + 2.0 * spacing;
        let anchor_center = Point {
            x: anchor_rect.x + anchor_rect.width * 0.5,
            y: anchor_rect.y + anchor_rect.height * 0.5,
        };
        let desired_centers = [
            Point {
                x: anchor_center.x - required_x,
                y: push_center.y,
            },
            Point {
                x: anchor_center.x + required_x,
                y: push_center.y,
            },
            Point {
                x: push_center.x,
                y: anchor_center.y - required_y,
            },
            Point {
                x: push_center.x,
                y: anchor_center.y + required_y,
            },
        ];
        for desired in desired_centers {
            if (desired.x - push_center.x).abs() + (desired.y - push_center.y).abs() < 1e-6 {
                continue;
            }
            let mut branch = next.clone();
            branch.insert(push_node.id.clone(), desired);
            let mut branch_displaced = displaced.clone();
            if !branch_displaced.contains_key(&push_index) {
                let rank = branch_displaced.len();
                branch_displaced.insert(push_index, rank);
            }
            let mut ids: Vec<_> = branch.keys().collect();
            ids.sort();
            let key = ids
                .into_iter()
                .map(|id| format!("{id}:{:.1}:{:.1}", branch[id].x, branch[id].y))
                .collect::<Vec<_>>()
                .join(";");
            if seen.insert(key) {
                frontier.push_back((branch, branch_displaced, true));
            }
        }
    }
    results
}

fn push_contact_moves(
    graph: &ResolvedGraph,
    geom: &geometry::Geometry,
    positions: &HashMap<String, Point>,
    target_id: &str,
    spacing: f64,
) -> Vec<(f64, f64)> {
    let Some(target) = graph.nodes.iter().find(|node| node.id == target_id) else {
        return Vec::new();
    };
    let Some(center) = positions.get(target_id) else {
        return Vec::new();
    };
    let target_rect = geom.bounds[&target.id];
    let mut moves = Vec::new();
    for peer in &graph.nodes {
        if peer.id == target.id {
            continue;
        }
        let (Some(peer_center), Some(peer_rect)) =
            (positions.get(&peer.id), geom.bounds.get(&peer.id))
        else {
            continue;
        };
        let clearance_x = (target_rect.width + peer_rect.width) * 0.5 + 2.0 * spacing;
        let clearance_y = (target_rect.height + peer_rect.height) * 0.5 + 2.0 * spacing;
        let vertical_corridor = (center.y - peer_center.y).abs() < clearance_y - 1e-6;
        let horizontal_corridor = (center.x - peer_center.x).abs() < clearance_x - 1e-6;
        if vertical_corridor {
            let right_gap = peer_center.x - center.x - clearance_x;
            let left_gap = center.x - peer_center.x - clearance_x;
            if right_gap > 1e-6 {
                moves.push((right_gap + spacing, 0.0));
            }
            if left_gap > 1e-6 {
                moves.push((-left_gap - spacing, 0.0));
            }
        }
        if horizontal_corridor {
            let down_gap = peer_center.y - center.y - clearance_y;
            let up_gap = center.y - peer_center.y - clearance_y;
            if down_gap > 1e-6 {
                moves.push((0.0, down_gap + spacing));
            }
            if up_gap > 1e-6 {
                moves.push((0.0, -up_gap - spacing));
            }
        }
    }
    // Offer legal positions on every side of each Group. Restricting an
    // external Node to the nearest side traps it on its initial side of the
    // Group: e.g. a peer above the Group can never be proposed below it, and a
    // peer left of the Group can never move to its right. The swept-body
    // resolver may push colliding external peers; exact geometry still rejects
    // any final placement that overlaps the Group or violates clearance.
    if target.container_group_id.is_none() {
        let groups = geometry::group_bounds(graph, &geom.bounds, spacing);
        for group in &graph.container_groups {
            let Some(bounds) = groups.get(&group.id) else {
                continue;
            };
            let left = bounds.x - target.width * 0.5 - 2.0 * spacing;
            let right = bounds.x + bounds.width + target.width * 0.5 + 2.0 * spacing;
            let top = bounds.y - target.height * 0.5 - 2.0 * spacing;
            let bottom = bounds.y + bounds.height + target.height * 0.5 + 2.0 * spacing;
            for destination in [
                Point {
                    x: left,
                    y: center.y,
                },
                Point {
                    x: right,
                    y: center.y,
                },
                Point {
                    x: center.x,
                    y: top,
                },
                Point {
                    x: center.x,
                    y: bottom,
                },
            ] {
                let delta = (destination.x - center.x, destination.y - center.y);
                if delta.0.abs() + delta.1.abs() > spacing * 0.25 {
                    moves.push(delta);
                }
            }
        }
    }
    moves.sort_by(|a, b| (a.0.abs() + a.1.abs()).total_cmp(&(b.0.abs() + b.1.abs())));
    moves.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6);
    moves
}

// Generate structural moves from the graph itself, not from a screenshot- or
// example-specific pair. Besides grid nudges, every node may align with any
// peer, stack above/below a peer at the required clearance, or exchange places
// with a peer in the same container. Port permutations and side changes are
// separate actions in the same beam. Push-chain actions also let occupied
// space yield, instead of treating the first blocking Node as immovable.
fn joint_neighbor_states(graph: &ResolvedGraph, state: &Candidate, spacing: f64) -> Vec<JointMove> {
    let mut out: Vec<JointMove> = Vec::new();
    let Ok(geom) = geometry::geometry_for(graph, &state.positions, &state.orders, &state.sides)
    else {
        return out;
    };
    let nodes = &graph.nodes;
    for node in nodes {
        let Some(origin) = state.positions.get(&node.id).copied() else {
            continue;
        };
        for step in [spacing, spacing * 2.0] {
            for (dx, dy) in [(-step, 0.0), (step, 0.0), (0.0, -step), (0.0, step)] {
                let mut positions = state.positions.clone();
                positions.insert(
                    node.id.clone(),
                    Point {
                        x: origin.x + dx,
                        y: origin.y + dy,
                    },
                );
                push_joint_position(&mut out, 0, state, positions);
            }
        }
        // Advance to the nearest geometric contact, then slightly past it so
        // the blocking Nodes must yield instead of acting as a hard wall.
        for (dx, dy) in push_contact_moves(graph, &geom, &state.positions, &node.id, spacing) {
            for positions in
                push_chain_candidates(graph, &geom, &state.positions, &node.id, dx, dy, spacing)
            {
                push_joint_position(&mut out, 11, state, positions);
            }
        }
        for peer in nodes.iter().filter(|peer| peer.id != node.id) {
            let Some(peer_center) = state.positions.get(&peer.id).copied() else {
                continue;
            };
            let mut aligned = state.positions.clone();
            aligned.insert(
                node.id.clone(),
                Point {
                    x: peer_center.x,
                    y: origin.y,
                },
            );
            push_joint_position(&mut out, 1, state, aligned);
            let mut aligned = state.positions.clone();
            aligned.insert(
                node.id.clone(),
                Point {
                    x: origin.x,
                    y: peer_center.y,
                },
            );
            push_joint_position(&mut out, 1, state, aligned);
            if node.container_group_id != peer.container_group_id {
                continue;
            }
            let node_rect = geom.bounds[&node.id];
            let peer_rect = geom.bounds[&peer.id];
            let y_gap = (node_rect.height + peer_rect.height) * 0.5 + 2.0 * spacing;
            for sign in [-1.0, 1.0] {
                let mut stacked = state.positions.clone();
                stacked.insert(
                    node.id.clone(),
                    Point {
                        x: peer_center.x,
                        y: peer_center.y + sign * y_gap,
                    },
                );
                push_joint_position(&mut out, 2, state, stacked);
            }
            let x_gap = (node_rect.width + peer_rect.width) * 0.5 + 2.0 * spacing;
            for sign in [-1.0, 1.0] {
                let mut adjacent = state.positions.clone();
                adjacent.insert(
                    node.id.clone(),
                    Point {
                        x: peer_center.x + sign * x_gap,
                        y: peer_center.y,
                    },
                );
                push_joint_position(&mut out, 3, state, adjacent);
            }
            if node.id < peer.id {
                let mut swapped = state.positions.clone();
                swapped.insert(node.id.clone(), peer_center);
                swapped.insert(peer.id.clone(), origin);
                push_joint_position(&mut out, 4, state, swapped);
            }
        }
        for group in &node.groups {
            if group.order != "variable" || group.port_ids.len() < 2 {
                continue;
            }
            let current = state
                .orders
                .get(&group.id)
                .cloned()
                .unwrap_or_else(|| group.port_ids.clone());
            for from in 0..current.len() {
                for to in 0..current.len() {
                    if from == to {
                        continue;
                    }
                    let mut moved = current.clone();
                    let port = moved.remove(from);
                    moved.insert(to, port);
                    let orders =
                        reorder_group_ports(graph, &state.orders, &node.id, &group.id, &moved);
                    out.push((5, (state.positions.clone(), orders, state.sides.clone())));
                }
            }
        }
        for group in &node.groups {
            for port in &group.port_ids {
                let is_output =
                    group.direction.as_deref() == Some("output") && !graph::is_anchor_group(group);
                let choices: &[Side] = if is_output {
                    &[Side::East, Side::West]
                } else {
                    &Side::ALL
                };
                let current = state.sides.get(port).copied().unwrap_or(Side::East);
                for side in choices {
                    if *side == current {
                        continue;
                    }
                    let mut sides = state.sides.clone();
                    sides.insert(port.clone(), *side);
                    out.push((6, (state.positions.clone(), state.orders.clone(), sides)));
                }
            }
        }
    }
    // Pair independent one-Node relocations before routing. A coupled move can
    // reduce the whole graph's width/height product even when either half by
    // itself makes the envelope temporarily worse, so a one-move-at-a-time
    // beam can discard the useful combination before it is ever evaluated.
    let mut single_node_moves = HashMap::<String, Vec<JointState>>::new();
    for (_, proposal) in out.iter().filter(|(kind, _)| (0..=4).contains(kind)) {
        let changed: Vec<_> = nodes
            .iter()
            .filter_map(|node| {
                let before = state.positions.get(&node.id)?;
                let after = proposal.0.get(&node.id)?;
                ((before.x - after.x).abs() > 1e-6 || (before.y - after.y).abs() > 1e-6)
                    .then(|| node.id.clone())
            })
            .collect();
        if changed.len() == 1 {
            single_node_moves
                .entry(changed[0].clone())
                .or_default()
                .push(proposal.clone());
        }
    }
    for (node_id, proposals) in single_node_moves.iter_mut() {
        let Some(origin) = state.positions.get(node_id) else {
            continue;
        };
        let mut by_direction = HashMap::<(i8, i8), Vec<(f64, JointState)>>::new();
        for proposal in proposals.drain(..) {
            let Some(destination) = proposal.0.get(node_id) else {
                continue;
            };
            let dx = (destination.x - origin.x).signum() as i8;
            let dy = (destination.y - origin.y).signum() as i8;
            let rank = joint_position_rank(graph, &proposal.0, spacing);
            by_direction
                .entry((dx, dy))
                .or_default()
                .push((rank, proposal));
        }
        let mut diverse = Vec::new();
        for moves in by_direction.values_mut() {
            moves.sort_by(|a, b| a.0.total_cmp(&b.0));
            diverse.extend(moves.drain(..).take(2).map(|(_, proposal)| proposal));
        }
        sort_by_score_once(&mut diverse, |proposal| {
            joint_position_rank(graph, &proposal.0, spacing)
        });
        *proposals = diverse;
    }
    let moved_ids: Vec<_> = single_node_moves.keys().cloned().collect();
    let mut paired_moves = Vec::<(f64, String, JointState)>::new();
    for left in 0..moved_ids.len() {
        for right in left + 1..moved_ids.len() {
            for first in &single_node_moves[&moved_ids[left]] {
                for second in &single_node_moves[&moved_ids[right]] {
                    let mut positions = state.positions.clone();
                    if let Some(point) = first.0.get(&moved_ids[left]) {
                        positions.insert(moved_ids[left].clone(), *point);
                    }
                    if let Some(point) = second.0.get(&moved_ids[right]) {
                        positions.insert(moved_ids[right].clone(), *point);
                    }
                    let proposal = (positions, state.orders.clone(), state.sides.clone());
                    let rank = joint_position_rank(graph, &proposal.0, spacing);
                    paired_moves.push((
                        rank,
                        format!("{}|{}", moved_ids[left], moved_ids[right]),
                        proposal,
                    ));
                }
            }
        }
    }
    paired_moves.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut paired_seen = HashSet::new();
    let mut pair_counts = HashMap::<String, usize>::new();
    let selected_pairs: Vec<_> = paired_moves
        .into_iter()
        .filter(|(_, pair, proposal)| {
            let count = pair_counts.entry(pair.clone()).or_default();
            if *count >= 2 || !paired_seen.insert(joint_state_key(proposal)) {
                return false;
            }
            *count += 1;
            true
        })
        .take(96)
        .collect();
    for (_, _, proposal) in selected_pairs {
        out.push((12, proposal));
    }
    // Add a bounded set of pairwise compound candidates for graph-connected
    // Nodes. First shortlist structural moves cheaply, then consider only the
    // best two endpoint-distance Port reorders per affected group. The earlier
    // full Cartesian product made proposal generation dominate the search.
    let mut geometric_by_kind: Vec<Vec<(usize, JointState)>> = (0..5).map(|_| Vec::new()).collect();
    for item in out.iter().filter(|(kind, _)| (1..=4).contains(kind)) {
        geometric_by_kind[item.0].push(item.clone());
    }
    for moves in &mut geometric_by_kind {
        sort_by_score_once(moves, |movement| {
            joint_position_rank(graph, &movement.1.0, spacing)
        });
        moves.truncate(4);
    }
    let geometric: Vec<(usize, JointState)> = geometric_by_kind.into_iter().flatten().collect();
    let port_states: Vec<JointState> = out
        .iter()
        .filter(|(kind, _)| *kind == 5)
        .map(|(_, state)| state.clone())
        .collect();
    let mut adjacent = HashSet::<(String, String)>::new();
    for edge in &graph.edges {
        let Some(&source) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        for target_id in graph::edge_targets(edge) {
            let Some(&target) = graph.node_by_port.get(&target_id) else {
                continue;
            };
            let a = graph.nodes[source].id.clone();
            let b = graph.nodes[target].id.clone();
            adjacent.insert((a.clone(), b.clone()));
            adjacent.insert((b, a));
        }
    }
    for (move_kind, geometry_state) in geometric {
        let changed_nodes: HashSet<String> = nodes
            .iter()
            .filter_map(|node| {
                let before = state.positions.get(&node.id)?;
                let after = geometry_state.0.get(&node.id)?;
                ((before.x - after.x).abs() > 1e-6 || (before.y - after.y).abs() > 1e-6)
                    .then(|| node.id.clone())
            })
            .collect();
        for node in nodes {
            let connected = changed_nodes.contains(&node.id)
                || changed_nodes
                    .iter()
                    .any(|moved| adjacent.contains(&(moved.clone(), node.id.clone())));
            if !connected {
                continue;
            }
            for group in &node.groups {
                if group.order != "variable" || group.port_ids.len() < 2 {
                    continue;
                }
                let before = state.orders.get(&group.id).unwrap_or(&group.port_ids);
                let mut choices: Vec<(f64, HashMap<String, Vec<String>>)> = port_states
                    .iter()
                    .filter_map(|port_state| {
                        let moved = port_state.1.get(&group.id)?;
                        if before == moved {
                            return None;
                        }
                        let orders = reorder_group_ports(
                            graph,
                            &geometry_state.1,
                            &node.id,
                            &group.id,
                            moved,
                        );
                        let rank = joint_proposal_rank(
                            graph,
                            &geometry_state.0,
                            &orders,
                            &geometry_state.2,
                            spacing,
                        );
                        Some((rank, orders))
                    })
                    .collect();
                choices.sort_by(|a, b| a.0.total_cmp(&b.0));
                for (_, orders) in choices.into_iter().take(2) {
                    out.push((
                        6 + move_kind,
                        (geometry_state.0.clone(), orders, geometry_state.2.clone()),
                    ));
                }
            }
        }
    }
    out
}

// Give push-chain moves a dedicated exact-routing pass after the general
// beam. This prevents a useful “move inward while peers move up/down” state
// from being starved by unrelated action families in a crowded beam layer.
fn refine_push_chains(
    graph: &ResolvedGraph,
    seed: Candidate,
    spacing: f64,
    route_budget: usize,
) -> (Candidate, usize) {
    let mut best = seed;
    let mut checked = 0usize;
    let mut seen = HashSet::new();
    for round in 0usize..2 {
        let Ok(geom) = geometry::geometry_for(graph, &best.positions, &best.orders, &best.sides)
        else {
            break;
        };
        let mut proposals = Vec::<(f64, String, u8, JointState)>::new();
        let mut by_target = Vec::<(String, Vec<JointState>)>::new();
        for node in &graph.nodes {
            let mut target_moves = Vec::new();
            for (dx, dy) in push_contact_moves(graph, &geom, &best.positions, &node.id, spacing) {
                for positions in
                    push_chain_candidates(graph, &geom, &best.positions, &node.id, dx, dy, spacing)
                {
                    let state = (positions, best.orders.clone(), best.sides.clone());
                    if !seen.insert(joint_state_key(&state)) {
                        continue;
                    }
                    let rank = joint_proposal_rank(graph, &state.0, &state.1, &state.2, spacing);
                    let direction = if dx < -1e-6 {
                        0
                    } else if dx > 1e-6 {
                        1
                    } else if dy < -1e-6 {
                        2
                    } else {
                        3
                    };
                    proposals.push((rank, node.id.clone(), direction, state.clone()));
                    target_moves.push(state);
                }
            }
            sort_by_score_once(&mut target_moves, |state| {
                joint_proposal_rank(graph, &state.0, &state.1, &state.2, spacing)
            });
            // Keep alternatives from a wider contact neighborhood. A farther
            // Group-side landing may be worse as a single move but valuable
            // when paired with another external Node's displacement.
            target_moves.truncate(12);
            if !target_moves.is_empty() {
                by_target.push((node.id.clone(), target_moves));
            }
        }

        // Two independent pushes may only become useful together. Previously
        // this stage accepted a push only when that single push improved the
        // score, so a temporarily neutral/worse first move could never combine
        // with a second move that reduces the overall footprint (for example,
        // moving one external Node right while another yields downward).
        // Compose bounded pairs, including chains that move the same blocker.
        // Shared displacements add as vectors; exact geometry and routing reject
        // combinations that collide or create an invalid route.
        let changed_nodes = |positions: &HashMap<String, Point>| {
            positions
                .iter()
                .filter_map(|(id, point)| {
                    let before = best.positions.get(id)?;
                    ((point.x - before.x).abs() > 1e-6 || (point.y - before.y).abs() > 1e-6)
                        .then(|| id.clone())
                })
                .collect::<HashSet<_>>()
        };
        let mut compound = Vec::<(f64, String, u8, JointState)>::new();
        for left in 0..by_target.len() {
            for right in left + 1..by_target.len() {
                for first in &by_target[left].1 {
                    let first_changed = changed_nodes(&first.0);
                    if first_changed.is_empty() {
                        continue;
                    }
                    for second in &by_target[right].1 {
                        let second_changed = changed_nodes(&second.0);
                        if second_changed.is_empty() {
                            continue;
                        }
                        let mut positions = best.positions.clone();
                        for id in first_changed.union(&second_changed) {
                            let Some(base) = best.positions.get(id).copied() else {
                                continue;
                            };
                            let first_delta = first
                                .0
                                .get(id)
                                .map_or((0.0, 0.0), |point| (point.x - base.x, point.y - base.y));
                            let second_delta = second
                                .0
                                .get(id)
                                .map_or((0.0, 0.0), |point| (point.x - base.x, point.y - base.y));
                            let combined = Point {
                                x: base.x + first_delta.0 + second_delta.0,
                                y: base.y + first_delta.1 + second_delta.1,
                            };
                            if (combined.x - base.x).abs() > 1e-6
                                || (combined.y - base.y).abs() > 1e-6
                            {
                                positions.insert(id.clone(), combined);
                            }
                        }
                        let state = (positions, best.orders.clone(), best.sides.clone());
                        let key = joint_state_key(&state);
                        if !seen.insert(key) {
                            continue;
                        }
                        let rank =
                            joint_proposal_rank(graph, &state.0, &state.1, &state.2, spacing);
                        compound.push((
                            rank,
                            format!("{}+{}", by_target[left].0, by_target[right].0),
                            4,
                            state,
                        ));
                    }
                }
            }
        }
        compound.sort_by(|a, b| a.0.total_cmp(&b.0));
        compound.truncate(512);
        proposals.extend(compound);
        proposals.sort_by(|a, b| a.0.total_cmp(&b.0));
        let limit = route_budget.saturating_sub(checked).min(128);
        let mut selected = Vec::with_capacity(limit);
        let mut families = HashSet::new();
        // Keep both individual pushes and composed pushes in the exact-route
        // budget; neither family should starve the other by rank alone.
        let singles_quota = limit.div_ceil(2);
        for proposal in proposals.iter().filter(|proposal| proposal.2 < 4) {
            if selected.len() >= singles_quota {
                break;
            }
            if families.insert((proposal.1.clone(), proposal.2)) {
                selected.push(proposal.3.clone());
            }
        }
        let compound_quota = limit.saturating_sub(selected.len());
        let mut compound_selected = 0usize;
        for proposal in proposals.iter().filter(|proposal| proposal.2 == 4) {
            if compound_selected >= compound_quota || selected.len() >= limit {
                break;
            }
            if families.insert((proposal.1.clone(), proposal.2)) {
                selected.push(proposal.3.clone());
                compound_selected += 1;
            }
        }
        for proposal in &proposals {
            if selected.len() >= limit {
                break;
            }
            if families.insert((proposal.1.clone(), proposal.2)) {
                selected.push(proposal.3.clone());
            }
        }
        if selected.len() < limit {
            let mut selected_keys: HashSet<String> = selected.iter().map(joint_state_key).collect();
            for proposal in proposals {
                if selected.len() >= limit {
                    break;
                }
                if selected_keys.insert(joint_state_key(&proposal.3)) {
                    selected.push(proposal.3);
                }
            }
        }
        let mut round_best = best.clone();
        for state in selected {
            if checked >= route_budget {
                break;
            }
            checked += 1;
            if let Some(candidate) = route_position_adaptive(
                graph,
                state.0,
                spacing,
                round.wrapping_mul(route_budget).wrapping_add(checked),
                Some(&state.1),
                Some(&state.2),
            ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&round_best)
            {
                round_best = candidate;
            }
        }
        if candidate_rank(&round_best) + 1e-6 >= candidate_rank(&best) {
            break;
        }
        best = round_best;
    }
    (best, checked)
}

// A cheap, topology-agnostic proposal score controls which complete states
// receive expensive exact routing. Exact route geometry remains the authority
// for acceptance and final ranking; this lower-cost score only preserves moves
// likely to improve occupied area and connected-node distance.
fn joint_position_rank(
    graph: &ResolvedGraph,
    positions: &HashMap<String, Point>,
    spacing: f64,
) -> f64 {
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut top = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for node in &graph.nodes {
        let Some(center) = positions.get(&node.id).copied() else {
            continue;
        };
        let width = node.width;
        let height = graph::layout_node_height(node);
        left = left.min(center.x - width * 0.5);
        right = right.max(center.x + width * 0.5);
        top = top.min(center.y - height * 0.5);
        bottom = bottom.max(center.y + height * 0.5);
    }
    let mut length = 0.0;
    for edge in &graph.edges {
        let Some(&source) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        for target_id in graph::edge_targets(edge) {
            let Some(&target) = graph.node_by_port.get(&target_id) else {
                continue;
            };
            if source == target {
                continue;
            }
            if let (Some(a), Some(b)) = (
                positions.get(&graph.nodes[source].id),
                positions.get(&graph.nodes[target].id),
            ) {
                length += (a.x - b.x).abs() + (a.y - b.y).abs();
            }
        }
    }
    let width = (right - left + 2.0 * spacing).max(1.0);
    let height = (bottom - top + 2.0 * spacing).max(1.0);
    router::layout_target_score(width, height, length)
}

fn sort_by_score_once<T>(items: &mut Vec<T>, mut score: impl FnMut(&T) -> f64) {
    let mut scored: Vec<(f64, T)> = items.drain(..).map(|item| (score(&item), item)).collect();
    scored.sort_by(|a, b| a.0.total_cmp(&b.0));
    items.extend(scored.into_iter().map(|(_, item)| item));
}

fn joint_proposal_rank(
    graph: &ResolvedGraph,
    positions: &HashMap<String, Point>,
    orders: &HashMap<String, Vec<String>>,
    sides: &HashMap<String, Side>,
    spacing: f64,
) -> f64 {
    let started = Instant::now();
    let node_rank = joint_position_rank(graph, positions, spacing);
    let rank = if let Ok(geom) = geometry::geometry_for(graph, positions, orders, sides) {
        let mut endpoint_length = 0.0;
        for edge in &graph.edges {
            let Some(source) = geom.ports.get(&edge.source_port_id) else {
                continue;
            };
            for target_id in graph::edge_targets(edge) {
                let Some(target) = geom.ports.get(&target_id) else {
                    continue;
                };
                endpoint_length += (source.x - target.x).abs() + (source.y - target.y).abs();
            }
        }
        node_rank + endpoint_length / router::TARGET_WIDTH.max(router::TARGET_HEIGHT)
    } else {
        joint_position_rank(graph, positions, spacing)
    };
    router::record_joint_proposal_rank(started.elapsed().as_micros() as u64);
    rank
}

// Keep a small beam of complete routed states instead of requiring every
// intermediate move to improve the final score. This allows a temporary route
// conflict after moving a Node to be repaired by a Port reorder or a second
// Node move on the next depth. Only the best hard-valid state is returned.
fn refine_joint_beam(
    graph: &ResolvedGraph,
    mut seeds: Vec<Candidate>,
    spacing: f64,
    depth_limit: usize,
    beam_width: usize,
    budget: usize,
) -> (Candidate, usize) {
    seeds.sort_by(|a, b| candidate_rank(a).total_cmp(&candidate_rank(b)));
    let mut root_keys = HashSet::new();
    seeds.retain(|candidate| root_keys.insert(candidate_state_key(candidate)));
    seeds.truncate(beam_width.max(1));
    let mut best = seeds[0].clone();
    let mut frontier = seeds;
    let mut checked = 0usize;
    let mut seen = HashSet::new();
    let mut routed_proposals = HashSet::new();
    for depth in 0..depth_limit {
        // Reserve exact-route work for every remaining layer. Without this,
        // the root state's large neighborhood can consume the entire budget,
        // turning a nominal multi-step beam into a single-move hill climb.
        let remaining_depth = depth_limit - depth;
        let layer_budget = ((budget - checked) / remaining_depth).max(1);
        let mut pool: Vec<(usize, usize, Candidate)> = Vec::new();
        for (parent_index, state) in frontier.iter().enumerate() {
            if checked >= budget {
                break;
            }
            let proposals = joint_neighbor_states(graph, state, spacing);
            let per_state_limit = (layer_budget / frontier.len().max(1))
                .max(1)
                .min(proposals.len());
            let mut buckets: Vec<Vec<JointState>> = (0..13).map(|_| Vec::new()).collect();
            for (kind, proposal) in proposals {
                buckets[kind].push(proposal);
            }
            for (kind, bucket) in buckets.iter_mut().enumerate() {
                // Several move generators can describe the same complete
                // Node/Port state (for example, align and stack can coincide
                // on an already aligned Node). Score and route that state only
                // once per move family.
                let mut unique = HashSet::with_capacity(bucket.len());
                bucket.retain(|proposal| unique.insert(joint_state_key(proposal)));
                if kind == 5 || kind >= 7 {
                    sort_by_score_once(bucket, |proposal| {
                        joint_proposal_rank(graph, &proposal.0, &proposal.1, &proposal.2, spacing)
                    });
                } else {
                    sort_by_score_once(bucket, |proposal| {
                        joint_position_rank(graph, &proposal.0, spacing)
                    });
                }
            }
            // Round-robin by move family so a cheap geometric proxy cannot
            // starve stacked/aligned Node moves or Port actions before exact
            // routing gets a chance to evaluate their real consequences.
            let mut selected = Vec::with_capacity(per_state_limit);
            let mut indices = [0usize; 13];
            let mut keys = HashSet::new();
            let family_start = (depth + parent_index) % buckets.len();
            // Keep at least one Port-order successor alive from every parent
            // whenever that variable exists. A Node move and an arbitrary
            // reorder are often a coupled improvement: if the reorder family
            // is sampled only globally, a low-ranked stacked/aligned parent
            // can lose the exact Port follow-up needed to make its geometry
            // useful.
            if per_state_limit > 0 && !buckets[5].is_empty() {
                while indices[5] < buckets[5].len() {
                    let proposal = buckets[5][indices[5]].clone();
                    indices[5] += 1;
                    if keys.insert(joint_state_key(&proposal)) {
                        selected.push((5, proposal));
                        break;
                    }
                }
            }
            // Preserve a jointly moved Node pair from every parent when the
            // budget allows it; this is the action family that can realize a
            // better envelope even when neither individual move is attractive.
            if per_state_limit > 1 && !buckets[12].is_empty() {
                let pair_quota = per_state_limit.min(2);
                let mut pair_families = HashSet::new();
                let mut selected_pairs = 0usize;
                while indices[12] < buckets[12].len()
                    && selected_pairs < pair_quota
                    && selected.len() < per_state_limit
                {
                    let proposal = buckets[12][indices[12]].clone();
                    indices[12] += 1;
                    let moved = graph
                        .nodes
                        .iter()
                        .filter_map(|node| {
                            let before = state.positions.get(&node.id)?;
                            let after = proposal.0.get(&node.id)?;
                            ((before.x - after.x).abs() > 1e-6 || (before.y - after.y).abs() > 1e-6)
                                .then(|| node.id.clone())
                        })
                        .collect::<Vec<_>>();
                    if pair_families.insert(moved.join("|"))
                        && keys.insert(joint_state_key(&proposal))
                    {
                        selected.push((12, proposal));
                        selected_pairs += 1;
                    }
                }
            }
            while selected.len() < per_state_limit {
                let before = selected.len();
                for offset in 0..buckets.len() {
                    if selected.len() >= per_state_limit {
                        break;
                    }
                    let kind = (family_start + offset) % buckets.len();
                    if kind == 5 || kind == 12 {
                        continue;
                    }
                    while indices[kind] < buckets[kind].len() {
                        let proposal = buckets[kind][indices[kind]].clone();
                        indices[kind] += 1;
                        if keys.insert(joint_state_key(&proposal)) {
                            selected.push((kind, proposal));
                            break;
                        }
                    }
                }
                if selected.len() == before {
                    break;
                }
            }
            let mut tasks = Vec::new();
            for (kind, state) in selected {
                if checked >= budget {
                    break;
                }
                checked += 1;
                let variant = depth * budget + checked;
                let adaptive_route = kind == 8 || kind == 11 || kind == 12;
                let proposal_key = joint_state_key(&state);
                let route_key = format!(
                    "{}:{}:{proposal_key}",
                    if adaptive_route {
                        "adaptive"
                    } else {
                        "competitive"
                    },
                    variant % 8
                );
                // The exact router is deterministic for a fixed Node/Port
                // state, route policy and order variant. Deduplicate before
                // routing, since checking `seen` after routing still paid the
                // full A* cost for proposals reached through another parent.
                if !routed_proposals.insert(route_key) {
                    continue;
                }
                tasks.push((parent_index, kind, state, variant, adaptive_route));
            }
            let worker_count = thread::available_parallelism()
                .map_or(1, |count| count.get())
                .min(6)
                .min(tasks.len().max(1));
            let chunk_size = tasks.len().div_ceil(worker_count);
            let routed_batches = thread::scope(|scope| {
                let handles: Vec<_> = tasks
                    .chunks(chunk_size)
                    .map(|chunk| {
                        scope.spawn(move || {
                            router::reset_metrics();
                            let results = chunk
                                .iter()
                                .map(
                                    |(
                                        parent,
                                        kind,
                                        (positions, orders, sides),
                                        variant,
                                        adaptive,
                                    )| {
                                        // A stacked Node plus its Port permutation is
                                        // a compound topology move. Use conflict-
                                        // directed routing only for those actions.
                                        let candidate = if *adaptive {
                                            route_position_adaptive(
                                                graph,
                                                positions.clone(),
                                                spacing,
                                                *variant,
                                                Some(orders),
                                                Some(sides),
                                            )
                                        } else {
                                            route_position_competitive(
                                                graph,
                                                positions.clone(),
                                                spacing,
                                                *variant,
                                                Some(orders),
                                                Some(sides),
                                            )
                                        };
                                        (*parent, *kind, candidate)
                                    },
                                )
                                .collect::<Vec<_>>();
                            (results, router::take_metrics())
                        })
                    })
                    .collect();
                let mut batches = Vec::with_capacity(handles.len());
                for handle in handles {
                    batches.push(handle.join().expect("parallel exact-route worker panicked"));
                }
                batches
            });
            let mut routed = Vec::new();
            for (batch, metrics) in routed_batches {
                router::merge_metrics(metrics);
                routed.extend(batch);
            }
            for (parent_index, kind, routed) in routed {
                if let Some(candidate) = routed {
                    let key = candidate_state_key(&candidate);
                    if !seen.insert(key) {
                        continue;
                    }
                    if candidate.hard_valid
                        && candidate.crossings == 0
                        && candidate_rank(&candidate) + 1e-6 < candidate_rank(&best)
                    {
                        best = candidate.clone();
                    }
                    pool.push((parent_index, kind, candidate));
                }
            }
        }
        if pool.is_empty() {
            break;
        }
        frontier = select_joint_frontier(pool, beam_width);
    }
    (best, checked)
}

fn with_optimized(initial: serde_json::Value, optimized: serde_json::Value) -> serde_json::Value {
    serde_json::json!({"initial":initial["optimized"].clone(),"optimized":optimized["optimized"].clone()})
}

fn joint_root_signature(candidate: &Candidate, graph: &ResolvedGraph) -> String {
    let mut by_x: Vec<_> = graph
        .nodes
        .iter()
        .filter_map(|node| {
            candidate
                .positions
                .get(&node.id)
                .map(|point| (point.x, point.y, node.id.as_str()))
        })
        .collect();
    let mut by_y = by_x.clone();
    by_x.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then_with(|| a.1.total_cmp(&b.1))
            .then_with(|| a.2.cmp(b.2))
    });
    by_y.sort_by(|a, b| {
        a.1.total_cmp(&b.1)
            .then_with(|| a.0.total_cmp(&b.0))
            .then_with(|| a.2.cmp(b.2))
    });
    let x_order = by_x
        .into_iter()
        .map(|(_, _, id)| id)
        .collect::<Vec<_>>()
        .join(",");
    let y_order = by_y
        .into_iter()
        .map(|(_, _, id)| id)
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "x:{x_order}|y:{y_order}|ports:{}",
        port_reorder_key(&candidate.orders)
    )
}

fn retain_joint_root(
    roots: &mut Vec<Candidate>,
    candidate: Candidate,
    graph: &ResolvedGraph,
    limit: usize,
) {
    if !candidate.hard_valid || candidate.crossings != 0 {
        return;
    }
    let signature = joint_root_signature(&candidate, graph);
    if let Some(index) = roots
        .iter()
        .position(|existing| joint_root_signature(existing, graph) == signature)
    {
        if candidate_rank(&candidate) + 1e-6 >= candidate_rank(&roots[index]) {
            return;
        }
        roots.remove(index);
    }
    roots.push(candidate);
    roots.sort_by(|a, b| candidate_rank(a).total_cmp(&candidate_rank(b)));
    roots.truncate(limit);
}

pub fn layout(request: LayoutRequest, gpu: &GpuEngine) -> Result<LayoutResponse, String> {
    router::reset_metrics();
    let started = Instant::now();
    let mut stage_timings = Vec::new();
    let spacing = request.options.spacing;
    let population = request.options.population;
    let generations = request.options.generations;
    let finalists = request.options.finalists;
    let stage_started = Instant::now();
    let graph = graph::resolve_graph(request.graph)?;
    push_stage_timing(&mut stage_timings, "解析图与端口关系", stage_started, 1);
    let stage_started = Instant::now();
    let mut base = seed_positions(&graph, spacing);
    push_stage_timing(
        &mut stage_timings,
        "生成初始节点位置",
        stage_started,
        graph.nodes.len(),
    );
    let stage_started = Instant::now();
    let initial = route_position(&graph, base.clone(), spacing, 0, None, None);
    push_stage_timing(&mut stage_timings, "初始布局精确布线", stage_started, 1);
    let mut joint_roots = Vec::<Candidate>::new();
    let mut best: Option<Candidate> = initial.clone();
    let mut gpu_elapsed = 0.0;
    let mut checked = 0usize;
    let mut evaluated = 0usize;
    for generation in 0..generations {
        let sigma = if generation == 0 {
            240.0
        } else {
            (240.0 * 0.64_f64.powi(generation as i32)).max(10.0)
        };
        let seed = request.options.seed.wrapping_add((generation as u32) * 997);
        let req = score_request(&graph, &base, spacing, seed, sigma, population);
        let stage_started = Instant::now();
        let scored = gpu.score_candidates(req)?;
        push_stage_timing(
            &mut stage_timings,
            &format!("第 {} 代 GPU 候选生成与评分", generation + 1),
            stage_started,
            population,
        );
        gpu_elapsed += scored.elapsed_ms;
        evaluated += population;
        let stage_started = Instant::now();
        let mut ranked: Vec<_> = scored
            .candidates
            .into_iter()
            .filter(|c| c.feasible)
            .collect();
        ranked.sort_by(|a, b| a.score.total_cmp(&b.score));
        ranked.truncate(finalists);
        let finalists_count = ranked.len();
        push_stage_timing(
            &mut stage_timings,
            &format!("第 {} 代候选排序与决赛筛选", generation + 1),
            stage_started,
            finalists_count,
        );
        let mut generation_best: Option<Candidate> = None;
        let stage_started = Instant::now();
        let checked_before_routes = checked;
        for (offset, item) in ranked.into_iter().enumerate() {
            let positions: HashMap<String, Point> = graph
                .nodes
                .iter()
                .enumerate()
                .map(|(i, n)| {
                    (
                        n.id.clone(),
                        Point {
                            x: item.positions[i][0] as f64,
                            y: item.positions[i][1] as f64,
                        },
                    )
                })
                .collect();
            checked += 1;
            let Some(candidate) = route_position(
                &graph,
                positions,
                spacing,
                (generation + offset) % 4,
                None,
                None,
            ) else {
                continue;
            };
            retain_joint_root(&mut joint_roots, candidate.clone(), &graph, 12);
            if generation_best
                .as_ref()
                .is_none_or(|old| candidate_rank(&candidate) < candidate_rank(old))
            {
                generation_best = Some(candidate);
            }
        }
        push_stage_timing(
            &mut stage_timings,
            &format!("第 {} 代决赛候选精确布线", generation + 1),
            stage_started,
            checked - checked_before_routes,
        );
        if let Some(candidate) = generation_best.take() {
            let stage_started = Instant::now();
            let (refined, used) = refine_port_variables(&graph, candidate, spacing, generation, 24);
            checked += used;
            retain_joint_root(&mut joint_roots, refined.clone(), &graph, 12);
            generation_best = Some(refined);
            push_stage_timing(
                &mut stage_timings,
                &format!("第 {} 代端口顺序与方向联合优化", generation + 1),
                stage_started,
                used,
            );
        }
        if let Some(candidate) = generation_best
            && best
                .as_ref()
                .is_none_or(|old| candidate_rank(&candidate) < candidate_rank(old))
        {
            base = candidate.positions.clone();
            best = Some(candidate);
        }
    }
    let mut best=best.ok_or_else(||format!("Algorithm B exhausted its configured search after {checked} exact route attempts and {} GPU candidates without producing a complete routed layout.",evaluated))?;
    // Preserve B's post-route compaction phase: shrink the accepted geometry
    // around its occupied centre, then let exact routing and all hard checks
    // decide whether the move is accepted. No route or geometry is interpolated.
    let center = candidate_center(&best);
    let stage_started = Instant::now();
    let checked_before_scales = checked;
    for (sx, sy) in [
        (0.94, 1.0),
        (1.0, 0.94),
        (0.94, 0.94),
        (0.88, 1.0),
        (1.0, 0.88),
        (0.88, 0.88),
        (0.78, 1.0),
        (1.0, 0.78),
        (0.78, 0.78),
        (0.94, 1.06),
        (0.88, 1.12),
        (0.82, 1.18),
        (0.76, 1.24),
    ] {
        let positions = transformed(&best.positions, center, sx, sy);
        checked += 1;
        if let Some(candidate) = route_position(
            &graph,
            positions,
            spacing,
            checked % 4,
            Some(&best.orders),
            Some(&best.sides),
        ) && candidate_rank(&candidate) + 1e-6 < candidate_rank(&best)
        {
            best = candidate;
        }
    }
    push_stage_timing(
        &mut stage_timings,
        "整体比例候选压缩与精确验收",
        stage_started,
        checked - checked_before_scales,
    );
    let stage_started = Instant::now();
    let (compacted, used) = refine_external_layout(&graph, best, spacing);
    checked += used;
    best = compacted;
    push_stage_timing(
        &mut stage_timings,
        "外部节点侧向拟合与行压缩",
        stage_started,
        used,
    );
    let stage_started = Instant::now();
    let (compacted, used) = compact_target_height(&graph, best, spacing);
    checked += used;
    best = compacted;
    push_stage_timing(&mut stage_timings, "目标高度压缩", stage_started, used);
    let stage_started = Instant::now();
    let (ported, used) = refine_port_variables(&graph, best.clone(), spacing, checked, 512);
    checked += used;
    if candidate_rank(&ported) + 1e-6 < candidate_rank(&best) {
        best = ported;
    }
    push_stage_timing(
        &mut stage_timings,
        "全局端口顺序与方向优化",
        stage_started,
        used,
    );
    let stage_started = Instant::now();
    let (refined, used) = refine_joint_compactness(&graph, best, spacing);
    checked += used;
    best = refined;
    push_stage_timing(
        &mut stage_timings,
        "节点位置与端口联合紧凑搜索",
        stage_started,
        used,
    );
    // A wider, parent-preserving beam is needed for coupled improvements:
    // e.g. a geometrically neutral Node move can become valuable only after a
    // Port reorder or side change in the next layer. Keep the same exact-route
    // budget; spend it across more live branches instead of deepening one
    // locally attractive branch.
    let mut beam_seeds = joint_roots;
    beam_seeds.push(best);
    let stage_started = Instant::now();
    let (searched, used) = refine_joint_beam(&graph, beam_seeds, spacing, 4, 21, 384);
    checked += used;
    best = searched;
    push_stage_timing(&mut stage_timings, "联合候选束搜索", stage_started, used);
    let stage_started = Instant::now();
    let (pushed, used) = refine_push_chains(&graph, best, spacing, 128);
    checked += used;
    best = pushed;
    push_stage_timing(&mut stage_timings, "推挤链联合优化", stage_started, used);
    // A geometry defect is a score to improve, not a reason to erase the best
    // complete layout found. Report validation separately so callers can inspect
    // remaining issues and rerun with a larger search budget.
    let stage_started = Instant::now();
    let initial_candidate = initial.unwrap_or_else(|| best.clone());
    let combined = with_optimized(initial_candidate.result, best.result);
    let router_metrics = router::take_metrics();
    push_stage_timing(
        &mut stage_timings,
        "结果组装与最终指标汇总",
        stage_started,
        1,
    );
    Ok(LayoutResponse {
        contract_version: crate::contract::CONTRACT_VERSION,
        algorithm: "B".into(),
        result: combined,
        elapsed_ms: started.elapsed().as_millis() as u64,
        gpu_device: gpu.adapter_info.name.clone(),
        gpu_elapsed_ms: gpu_elapsed.round() as u64,
        gpu_candidates: evaluated,
        exact_candidates: checked,
        hard_valid: best.hard_valid,
        router_metrics,
        stage_timings,
    })
}

fn push_stage_timing(
    timings: &mut Vec<LayoutStageTiming>,
    stage: &str,
    started: Instant,
    operations: usize,
) {
    timings.push(LayoutStageTiming {
        order: timings.len() + 1,
        stage: stage.to_owned(),
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        operations,
    });
}
