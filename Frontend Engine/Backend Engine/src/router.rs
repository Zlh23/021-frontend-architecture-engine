use crate::{
    contract::PortEdge,
    geometry::{self, Geometry, Point, Rect, Side},
    graph::{self, ResolvedGraph},
};
use std::{
    cmp::Ordering,
    collections::{BinaryHeap, HashMap, HashSet},
};

#[derive(Clone, Debug)]
struct Route {
    id: String,
    points: Vec<Point>,
    sections: Vec<serde_json::Value>,
    junctions: Vec<Point>,
}
#[derive(Clone)]
pub struct Candidate {
    pub positions: HashMap<String, Point>,
    pub orders: HashMap<String, Vec<String>>,
    pub sides: HashMap<String, Side>,
    pub result: serde_json::Value,
    pub crossings: usize,
    pub length: f64,
    pub hard_valid: bool,
    pub within_target: bool,
}

pub const TARGET_WIDTH: f64 = 720.0;
pub const TARGET_HEIGHT: f64 = 360.0;
const TARGET_DIAGONAL: f64 = 804.984472;

pub fn layout_target_score(width: f64, height: f64, length: f64) -> f64 {
    let normalized_area = (width * height) / (TARGET_WIDTH * TARGET_HEIGHT);
    let overflow = ((width - TARGET_WIDTH).max(0.0) / TARGET_WIDTH
        + (height - TARGET_HEIGHT).max(0.0) / TARGET_HEIGHT)
        * 0.5;
    // 720×360 is a preference, never a feasibility cliff. Area and route
    // length remain comparable objectives; a little overflow adds a smooth
    // cost instead of making every height/width trade-off impossible.
    normalized_area + length / TARGET_DIAGONAL + overflow * 0.15
}

fn route_path_for_target(route: &Route, target_id: &str) -> Vec<Point> {
    if route.sections.is_empty() {
        return route.points.clone();
    }
    let trunk = route
        .sections
        .iter()
        .find(|section| section["role"].as_str() == Some("trunk"))
        .and_then(|section| section["points"].as_array())
        .map(|points| {
            points
                .iter()
                .filter_map(|point| serde_json::from_value::<Point>(point.clone()).ok())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let branch = route
        .sections
        .iter()
        .find(|section| {
            section["role"].as_str() == Some("branch")
                && section["targetPortId"].as_str() == Some(target_id)
        })
        .and_then(|section| section["points"].as_array())
        .map(|points| {
            points
                .iter()
                .filter_map(|point| serde_json::from_value::<Point>(point.clone()).ok())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if trunk.is_empty() {
        return branch;
    }
    if branch.is_empty() {
        return trunk;
    }
    trunk
        .into_iter()
        .chain(branch.into_iter().skip(1))
        .collect()
}

fn first_group_boundary_crossing(path: &[Point], bounds: Rect) -> Option<Side> {
    let right = bounds.x + bounds.width;
    let bottom = bounds.y + bounds.height;
    let eps = 1e-6;
    for segment in path.windows(2) {
        let a = segment[0];
        let b = segment[1];
        if (a.y - b.y).abs() < eps && a.y > bounds.y + eps && a.y < bottom - eps {
            let lo = a.x.min(b.x);
            let hi = a.x.max(b.x);
            if lo < bounds.x - eps && hi >= bounds.x - eps {
                return Some(Side::West);
            }
            if lo <= right + eps && hi > right + eps {
                return Some(Side::East);
            }
        } else if (a.x - b.x).abs() < eps && a.x > bounds.x + eps && a.x < right - eps {
            let lo = a.y.min(b.y);
            let hi = a.y.max(b.y);
            if lo < bounds.y - eps && hi >= bounds.y - eps {
                return Some(Side::North);
            }
            if lo <= bottom + eps && hi > bottom + eps {
                return Some(Side::South);
            }
        }
    }
    None
}

fn group_direction_preference_penalty(
    graph: &ResolvedGraph,
    groups: &HashMap<String, Rect>,
    routes: &[Route],
) -> usize {
    let mut penalty = 0;
    for route in routes {
        let Some(edge) = graph.edges.iter().find(|edge| edge.id == route.id) else {
            continue;
        };
        let Some(&source_index) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        let source = &graph.nodes[source_index];
        for target_id in graph::edge_targets(edge) {
            let Some(&target_index) = graph.node_by_port.get(&target_id) else {
                continue;
            };
            let target = &graph.nodes[target_index];
            let (group_id, preferred) = match (
                source.container_group_id.as_deref(),
                target.container_group_id.as_deref(),
            ) {
                (None, Some(group_id)) => (group_id, Side::West),
                (Some(group_id), None) => (group_id, Side::East),
                _ => continue,
            };
            let Some(bounds) = groups.get(group_id) else {
                continue;
            };
            let path = route_path_for_target(route, &target_id);
            if first_group_boundary_crossing(&path, *bounds) != Some(preferred) {
                penalty += 1;
            }
        }
    }
    penalty
}

fn group_peer_position_preference_penalty(
    graph: &ResolvedGraph,
    groups: &HashMap<String, Rect>,
    positions: &HashMap<String, Point>,
) -> usize {
    let mut penalty = 0;
    for edge in &graph.edges {
        let Some(&source_index) = graph.node_by_port.get(&edge.source_port_id) else {
            continue;
        };
        let source = &graph.nodes[source_index];
        for target_id in graph::edge_targets(edge) {
            let Some(&target_index) = graph.node_by_port.get(&target_id) else {
                continue;
            };
            let target = &graph.nodes[target_index];
            match (
                source.container_group_id.as_deref(),
                target.container_group_id.as_deref(),
            ) {
                (None, Some(group_id)) => {
                    if let (Some(bounds), Some(position)) =
                        (groups.get(group_id), positions.get(&source.id))
                    {
                        if position.x + source.width / 2.0 > bounds.x + 1e-6 {
                            penalty += 1;
                        }
                    }
                }
                (Some(group_id), None) => {
                    if let (Some(bounds), Some(position)) =
                        (groups.get(group_id), positions.get(&target.id))
                    {
                        if position.x - target.width / 2.0 < bounds.x + bounds.width - 1e-6 {
                            penalty += 1;
                        }
                    }
                }
                _ => {}
            }
        }
    }
    penalty
}

#[derive(Clone, Copy)]
struct Heap {
    state: usize,
    cost: f64,
    priority: f64,
}
impl PartialEq for Heap {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority
    }
}
impl Eq for Heap {}
impl PartialOrd for Heap {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Heap {
    fn cmp(&self, other: &Self) -> Ordering {
        other.priority.total_cmp(&self.priority)
    }
}

fn dist(a: Point, b: Point) -> f64 {
    (a.x - b.x).abs() + (a.y - b.y).abs()
}
fn expand(r: Rect, p: f64) -> Rect {
    Rect {
        x: r.x - p,
        y: r.y - p,
        width: r.width + 2.0 * p,
        height: r.height + 2.0 * p,
    }
}
fn contains_segment(r: Rect, a: Point, b: Point) -> bool {
    if (a.y - b.y).abs() < 1e-6 {
        let lo = a.x.min(b.x);
        let hi = a.x.max(b.x);
        hi > r.x + 1e-6
            && lo < r.x + r.width - 1e-6
            && a.y > r.y + 1e-6
            && a.y < r.y + r.height - 1e-6
    } else if (a.x - b.x).abs() < 1e-6 {
        let lo = a.y.min(b.y);
        let hi = a.y.max(b.y);
        hi > r.y + 1e-6
            && lo < r.y + r.height - 1e-6
            && a.x > r.x + 1e-6
            && a.x < r.x + r.width - 1e-6
    } else {
        true
    }
}
fn escape(p: Point, r: Rect, s: Side, gap: f64) -> Point {
    match s {
        Side::East => Point {
            x: r.x + r.width + gap,
            y: p.y,
        },
        Side::West => Point {
            x: r.x - gap,
            y: p.y,
        },
        Side::North => Point {
            x: p.x,
            y: r.y - gap,
        },
        Side::South => Point {
            x: p.x,
            y: r.y + r.height + gap,
        },
    }
}

fn boundary_crossing_side_segment(a: Point, b: Point, bounds: Rect) -> Option<Side> {
    let right = bounds.x + bounds.width;
    let bottom = bounds.y + bounds.height;
    let eps = 1e-6;
    if (a.y - b.y).abs() < eps && a.y > bounds.y + eps && a.y < bottom - eps {
        let lo = a.x.min(b.x);
        let hi = a.x.max(b.x);
        if lo < bounds.x - eps && hi >= bounds.x - eps {
            return Some(Side::West);
        }
        if lo <= right + eps && hi > right + eps {
            return Some(Side::East);
        }
    } else if (a.x - b.x).abs() < eps && a.x > bounds.x + eps && a.x < right - eps {
        let lo = a.y.min(b.y);
        let hi = a.y.max(b.y);
        if lo < bounds.y - eps && hi >= bounds.y - eps {
            return Some(Side::North);
        }
        if lo <= bottom + eps && hi > bottom + eps {
            return Some(Side::South);
        }
    }
    None
}
fn unique_sorted(mut v: Vec<f64>) -> Vec<f64> {
    v.sort_by(f64::total_cmp);
    v.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
    v
}
fn soft_route_occupation(a: Point, b: Point, bounds: Rect) -> f64 {
    if (a.y - b.y).abs() < 1e-6 && a.y >= bounds.y && a.y <= bounds.y + bounds.height {
        (a.x.max(b.x).min(bounds.x + bounds.width) - a.x.min(b.x).max(bounds.x)).max(0.0)
    } else if (a.x - b.x).abs() < 1e-6 && a.x >= bounds.x && a.x <= bounds.x + bounds.width {
        (a.y.max(b.y).min(bounds.y + bounds.height) - a.y.min(b.y).max(bounds.y)).max(0.0)
    } else {
        0.0
    }
}
fn route_grid(
    start: Point,
    end: Point,
    obstacles: &[Rect],
    soft_routes: &[Rect],
    spacing: f64,
    variant: usize,
    blocked: Option<&dyn Fn(Point, Point) -> bool>,
    group_preference: Option<(Rect, Side)>,
) -> Option<Vec<Point>> {
    let mut xs = vec![start.x, end.x];
    let mut ys = vec![start.y, end.y];
    for r in obstacles {
        xs.extend([r.x, r.x + r.width]);
        ys.extend([r.y, r.y + r.height]);
    }
    let margin = spacing * 3.0;
    xs.extend([
        start
            .x
            .min(end.x)
            .min(obstacles.iter().map(|r| r.x).fold(f64::INFINITY, f64::min))
            - margin,
        start.x.max(end.x).max(
            obstacles
                .iter()
                .map(|r| r.x + r.width)
                .fold(f64::NEG_INFINITY, f64::max),
        ) + margin,
    ]);
    ys.extend([
        start
            .y
            .min(end.y)
            .min(obstacles.iter().map(|r| r.y).fold(f64::INFINITY, f64::min))
            - margin,
        start.y.max(end.y).max(
            obstacles
                .iter()
                .map(|r| r.y + r.height)
                .fold(f64::NEG_INFINITY, f64::max),
        ) + margin,
    ]);
    let xs = unique_sorted(xs);
    let ys = unique_sorted(ys);
    let nx = xs.len();
    let ny = ys.len();
    let si = (
        xs.iter().position(|x| (*x - start.x).abs() < 1e-6)?,
        ys.iter().position(|y| (*y - start.y).abs() < 1e-6)?,
    );
    let gi = (
        xs.iter().position(|x| (*x - end.x).abs() < 1e-6)?,
        ys.iter().position(|y| (*y - end.y).abs() < 1e-6)?,
    );
    let encode = |x: usize, y: usize, d: usize| (y * nx + x) * 3 + d;
    let count = nx * ny * 3;
    let origin = encode(si.0, si.1, 0);
    let mut costs = vec![f64::INFINITY; count];
    let mut prev = vec![usize::MAX; count];
    costs[origin] = 0.0;
    let mut heap = BinaryHeap::new();
    heap.push(Heap {
        state: origin,
        cost: 0.0,
        priority: dist(start, end),
    });
    let mut final_state = None;
    let variants = [
        [(-1, 0, 1), (1, 0, 1), (0, -1, 2), (0, 1, 2)],
        [(0, -1, 2), (0, 1, 2), (-1, 0, 1), (1, 0, 1)],
        [(1, 0, 1), (-1, 0, 1), (0, 1, 2), (0, -1, 2)],
        [(0, 1, 2), (0, -1, 2), (1, 0, 1), (-1, 0, 1)],
    ];
    while let Some(item) = heap.pop() {
        if item.cost > costs[item.state] + 1e-6 {
            continue;
        }
        let cell = item.state / 3;
        let dir = item.state % 3;
        let x = cell % nx;
        let y = cell / nx;
        let p = Point { x: xs[x], y: ys[y] };
        if x == gi.0 && y == gi.1 {
            final_state = Some(item.state);
            break;
        }
        for (dx, dy, next_dir) in variants[variant % 4] {
            let xx = x as isize + dx;
            let yy = y as isize + dy;
            if xx < 0 || yy < 0 || xx >= nx as isize || yy >= ny as isize {
                continue;
            }
            let xx = xx as usize;
            let yy = yy as usize;
            let q = Point {
                x: xs[xx],
                y: ys[yy],
            };
            if obstacles.iter().any(|r| contains_segment(*r, p, q))
                || blocked.is_some_and(|predicate| predicate(p, q))
            {
                continue;
            }
            let length = dist(p, q);
            let turn = if dir != 0 && dir != next_dir {
                spacing * [0.16, 0.45, 0.9, 1.8][variant % 4]
            } else {
                0.0
            };
            let group_penalty = group_preference
                .filter(|(bounds, preferred)| {
                    boundary_crossing_side_segment(p, q, *bounds)
                        .is_some_and(|crossing| crossing != *preferred)
                })
                .map_or(0.0, |_| spacing * 24.0);
            let occupied = soft_routes
                .iter()
                .map(|route| soft_route_occupation(p, q, *route))
                .sum::<f64>()
                * 2.0;
            let next = encode(xx, yy, next_dir);
            let cost = item.cost + length + turn + group_penalty + occupied;
            if cost + 1e-6 >= costs[next] {
                continue;
            }
            costs[next] = cost;
            prev[next] = item.state;
            heap.push(Heap {
                state: next,
                cost,
                priority: cost + dist(q, end),
            });
        }
    }
    let mut state = final_state?;
    let mut path = Vec::new();
    loop {
        let cell = state / 3;
        path.push(Point {
            x: xs[cell % nx],
            y: ys[cell / nx],
        });
        if state == origin {
            break;
        }
        state = prev[state];
        if state == usize::MAX {
            return None;
        }
    }
    path.reverse();
    Some(simplify(path))
}
fn simplify(points: Vec<Point>) -> Vec<Point> {
    let mut out: Vec<Point> = Vec::new();
    for p in points {
        if let Some(last) = out.last() {
            if dist(*last, p) < 1e-6 {
                continue;
            }
        }
        if out.len() >= 2 {
            let a = out[out.len() - 2];
            let b = out[out.len() - 1];
            if ((a.x - b.x).abs() < 1e-6 && (b.x - p.x).abs() < 1e-6)
                || ((a.y - b.y).abs() < 1e-6 && (b.y - p.y).abs() < 1e-6)
            {
                out.pop();
            }
        }
        out.push(p);
    }
    out
}
fn linked_group_boundary_blocked(a: Point, b: Point, groups: &[Rect], spacing: f64) -> bool {
    for r in groups {
        let horizontal = (a.y - b.y).abs() < 1e-6;
        let vertical = (a.x - b.x).abs() < 1e-6;
        if horizontal {
            let lo = a.x.min(b.x);
            let hi = a.x.max(b.x);
            let overlaps = hi > r.x - spacing + 0.01 && lo < r.x + r.width + spacing - 0.01;
            if overlaps
                && ((a.y - r.y).abs() < spacing - 1e-6
                    || (a.y - (r.y + r.height)).abs() < spacing - 1e-6)
            {
                return true;
            }
        }
        if vertical {
            let lo = a.y.min(b.y);
            let hi = a.y.max(b.y);
            let overlaps = hi > r.y - spacing + 0.01 && lo < r.y + r.height + spacing - 0.01;
            if overlaps
                && ((a.x - r.x).abs() < spacing - 1e-6
                    || (a.x - (r.x + r.width)).abs() < spacing - 1e-6)
            {
                return true;
            }
        }
    }
    false
}
fn route_one(
    graph: &ResolvedGraph,
    geom: &Geometry,
    groups: &HashMap<String, Rect>,
    edge: &PortEdge,
    target_id: &str,
    reserved: &[Rect],
    spacing: f64,
    variant: usize,
) -> Option<Vec<Point>> {
    let sn = *graph.node_by_port.get(&edge.source_port_id)?;
    let tn = *graph.node_by_port.get(target_id)?;
    let source_node = &graph.nodes[sn];
    let target_node = &graph.nodes[tn];
    let source = geom.ports[&edge.source_port_id];
    let target = geom.ports[target_id];
    let sb = geom.bounds[&source_node.id];
    let tb = geom.bounds[&target_node.id];
    let ss = geom.sides[&edge.source_port_id];
    let ts = geom.sides[target_id];
    let start = escape(source, sb, ss, spacing);
    let end = escape(target, tb, ts, spacing);
    let linked_ids: HashSet<&str> = [
        source_node.container_group_id.as_deref(),
        target_node.container_group_id.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect();
    let linked: Vec<Rect> = linked_ids
        .iter()
        .filter_map(|id| groups.get(*id).copied())
        .collect();
    let group_preference = match (
        source_node.container_group_id.as_deref(),
        target_node.container_group_id.as_deref(),
    ) {
        (None, Some(id)) => groups.get(id).copied().map(|bounds| (bounds, Side::West)),
        (Some(id), None) => groups.get(id).copied().map(|bounds| (bounds, Side::East)),
        _ => None,
    };
    let node_obstacles: Vec<Rect> = geom.bounds.values().map(|r| expand(*r, spacing)).collect();
    let mut base_obstacles = node_obstacles.clone();
    // Non-linked groups are strict obstacles; linked group outlines are represented by the frame clearance predicate.
    for (id, r) in groups {
        if !linked_ids.contains(id.as_str()) {
            base_obstacles.push(expand(*r, spacing));
        }
    }
    let blocked = |a, b| linked_group_boundary_blocked(a, b, &linked, spacing);
    let mut obstacles = base_obstacles.clone();
    obstacles.extend(reserved.iter().copied());
    let mut path = route_grid(
        start,
        end,
        &obstacles,
        &[],
        spacing,
        variant,
        Some(&blocked),
        group_preference,
    );
    if path.is_none() && !reserved.is_empty() {
        path = route_grid(
            start,
            end,
            &base_obstacles,
            &reserved,
            spacing,
            variant,
            Some(&blocked),
            group_preference,
        );
    }
    if path.is_none() && !linked.is_empty() {
        path = route_grid(
            start,
            end,
            &obstacles,
            &[],
            spacing,
            variant,
            None,
            group_preference,
        );
    }
    // Match B's pruning retries independently: either reserved lanes or the
    // linked-frame pruning predicate may make the first visibility graph
    // disconnected. Both are retried without weakening final route checks.
    if path.is_none() && !reserved.is_empty() && !linked.is_empty() {
        path = route_grid(
            start,
            end,
            &base_obstacles,
            &reserved,
            spacing,
            variant,
            None,
            group_preference,
        );
    }
    let Some(path) = path else {
        return None;
    };
    let mut all = vec![source, start];
    if path.len() > 2 {
        all.extend_from_slice(&path[1..path.len() - 1]);
    }
    all.push(end);
    all.push(target);
    Some(simplify(all))
}

fn routes_group_boundary_clean(
    graph: &ResolvedGraph,
    groups: &HashMap<String, Rect>,
    routes: &[Route],
    spacing: f64,
) -> bool {
    let mut group_for_node = HashMap::new();
    for node in &graph.nodes {
        group_for_node.insert(node.id.as_str(), node.container_group_id.as_deref());
    }
    routes.iter().all(|route| {
        let Some(edge) = graph.edges.iter().find(|edge| edge.id == route.id) else {
            return false;
        };
        let Some(source_index) = graph.node_by_port.get(&edge.source_port_id) else {
            return false;
        };
        let mut linked_ids = HashSet::new();
        if let Some(Some(id)) = group_for_node.get(graph.nodes[*source_index].id.as_str()) {
            linked_ids.insert(*id);
        }
        for target in graph::edge_targets(edge) {
            if let Some(index) = graph.node_by_port.get(&target) {
                if let Some(Some(id)) = group_for_node.get(graph.nodes[*index].id.as_str()) {
                    linked_ids.insert(*id);
                }
            }
        }
        let linked: Vec<Rect> = linked_ids
            .iter()
            .filter_map(|id| groups.get(*id).copied())
            .collect();
        let paths: Vec<Vec<Point>> = if route.sections.is_empty() {
            vec![route.points.clone()]
        } else {
            route
                .sections
                .iter()
                .filter_map(|section| {
                    section
                        .get("points")
                        .and_then(|value| serde_json::from_value(value.clone()).ok())
                })
                .collect()
        };
        paths.iter().all(|path| {
            path.windows(2).all(|segment| {
                !linked_group_boundary_blocked(segment[0], segment[1], &linked, spacing)
            })
        })
    })
}

#[derive(Default)]
struct PairGeometry {
    points: HashSet<(i64, i64)>,
    parallel_overlap: bool,
    lane_violation: bool,
}
fn point_key(p: Point) -> (i64, i64) {
    ((p.x * 1000.0).round() as i64, (p.y * 1000.0).round() as i64)
}
fn segment_relation(a: Point, b: Point, c: Point, d: Point) -> (Option<Point>, bool) {
    let eps = 1e-6;
    let ah = (a.y - b.y).abs() < eps;
    let ch = (c.y - d.y).abs() < eps;
    if ah == ch {
        if ah {
            if (a.y - c.y).abs() > eps {
                return (None, false);
            }
            let lo = a.x.min(b.x).max(c.x.min(d.x));
            let hi = a.x.max(b.x).min(c.x.max(d.x));
            if hi > lo + eps {
                (None, true)
            } else if (hi - lo).abs() <= eps {
                (
                    Some(Point {
                        x: (lo + hi) * 0.5,
                        y: a.y,
                    }),
                    false,
                )
            } else {
                (None, false)
            }
        } else {
            if (a.x - c.x).abs() > eps {
                return (None, false);
            }
            let lo = a.y.min(b.y).max(c.y.min(d.y));
            let hi = a.y.max(b.y).min(c.y.max(d.y));
            if hi > lo + eps {
                (None, true)
            } else if (hi - lo).abs() <= eps {
                (
                    Some(Point {
                        x: a.x,
                        y: (lo + hi) * 0.5,
                    }),
                    false,
                )
            } else {
                (None, false)
            }
        }
    } else {
        let (h, v) = if ah {
            ((a, b), (c, d))
        } else {
            ((c, d), (a, b))
        };
        let p = Point { x: v.0.x, y: h.0.y };
        if p.x >= h.0.x.min(h.1.x) - eps
            && p.x <= h.0.x.max(h.1.x) + eps
            && p.y >= v.0.y.min(v.1.y) - eps
            && p.y <= v.0.y.max(v.1.y) + eps
        {
            (Some(p), false)
        } else {
            (None, false)
        }
    }
}
fn lane_clear(a: Point, b: Point, c: Point, d: Point, spacing: f64) -> bool {
    let a_min_x = a.x.min(b.x);
    let a_max_x = a.x.max(b.x);
    let a_min_y = a.y.min(b.y);
    let a_max_y = a.y.max(b.y);
    let b_min_x = c.x.min(d.x);
    let b_max_x = c.x.max(d.x);
    let b_min_y = c.y.min(d.y);
    let b_max_y = c.y.max(d.y);
    let gap_x = (a_min_x - b_max_x).max(b_min_x - a_max_x).max(0.0);
    let gap_y = (a_min_y - b_max_y).max(b_min_y - a_max_y).max(0.0);
    let a_length = dist(a, b);
    let b_length = dist(c, d);
    a_length < 0.01 || b_length < 0.01 || (gap_x * gap_x + gap_y * gap_y).sqrt() + 0.001 >= spacing
}
fn route_paths(route: &Route) -> Vec<Vec<Point>> {
    if route.sections.is_empty() {
        vec![route.points.clone()]
    } else {
        route
            .sections
            .iter()
            .filter_map(|s| {
                s.get("points")
                    .and_then(|p| serde_json::from_value::<Vec<Point>>(p.clone()).ok())
            })
            .collect()
    }
}
fn assess_routes(routes: &[Route], spacing: f64) -> (usize, f64, usize, usize, usize, usize) {
    let mut length = 0.0;
    let mut bends = 0;
    let paths: Vec<Vec<Vec<Point>>> = routes.iter().map(route_paths).collect();
    for route_paths in &paths {
        for path in route_paths {
            for w in path.windows(2) {
                length += dist(w[0], w[1]);
            }
            for j in 1..path.len().saturating_sub(1) {
                if ((path[j].x - path[j - 1].x).abs() < 1e-6)
                    != ((path[j + 1].x - path[j].x).abs() < 1e-6)
                {
                    bends += 1;
                }
            }
        }
    }
    let mut crossings = 0;
    let mut parallel_overlap_pairs = 0;
    let mut multi_crossing_pairs = 0;
    let mut violating_routes = HashSet::new();
    for i in 0..routes.len() {
        for j in i + 1..routes.len() {
            let mut pair = PairGeometry::default();
            for a in paths[i].iter().flat_map(|p| p.windows(2)) {
                for b in paths[j].iter().flat_map(|p| p.windows(2)) {
                    let (point, overlap) = segment_relation(a[0], a[1], b[0], b[1]);
                    if overlap {
                        pair.parallel_overlap = true;
                    }
                    if let Some(point) = point {
                        pair.points.insert(point_key(point));
                    }
                    if !overlap && point.is_none() && !lane_clear(a[0], a[1], b[0], b[1], spacing) {
                        pair.lane_violation = true;
                    }
                }
            }
            crossings += pair.points.len();
            if pair.parallel_overlap {
                parallel_overlap_pairs += 1;
                violating_routes.insert(routes[i].id.as_str());
                violating_routes.insert(routes[j].id.as_str());
            }
            if pair.points.len() > 1 {
                multi_crossing_pairs += 1;
                violating_routes.insert(routes[i].id.as_str());
                violating_routes.insert(routes[j].id.as_str());
            }
            if pair.lane_violation {
                violating_routes.insert(routes[i].id.as_str());
                violating_routes.insert(routes[j].id.as_str());
            }
        }
    }
    (
        crossings,
        length,
        bends,
        parallel_overlap_pairs,
        multi_crossing_pairs,
        violating_routes.len(),
    )
}

pub fn route_candidate(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    order_overrides: Option<&HashMap<String, Vec<String>>>,
    side_overrides: Option<&HashMap<String, Side>>,
) -> Option<Candidate> {
    route_candidate_impl(
        graph,
        positions,
        spacing,
        variant,
        order_overrides,
        side_overrides,
        None,
    )
}

/// Route a candidate with selected logical relationships first. This is used
/// by conflict-directed retries: when an exact layout has crossing routes,
/// retrying either relationship first gives the remaining routes a chance to
/// take the free lanes before a fallback route is allowed to cross them.
pub fn route_candidate_prioritized(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    order_overrides: Option<&HashMap<String, Vec<String>>>,
    side_overrides: Option<&HashMap<String, Side>>,
    priority: &[String],
) -> Option<Candidate> {
    route_candidate_impl(
        graph,
        positions,
        spacing,
        variant,
        order_overrides,
        side_overrides,
        Some(priority),
    )
}

fn route_candidate_impl(
    graph: &ResolvedGraph,
    positions: HashMap<String, Point>,
    spacing: f64,
    variant: usize,
    order_overrides: Option<&HashMap<String, Vec<String>>>,
    side_overrides: Option<&HashMap<String, Side>>,
    priority: Option<&[String]>,
) -> Option<Candidate> {
    let mut orders = geometry::initial_port_orders(graph);
    if let Some(overrides) = order_overrides {
        orders.extend(overrides.clone());
    }
    let sides = side_overrides.cloned().unwrap_or_default();
    let geom = geometry::geometry_for(graph, &positions, &orders, &sides).ok()?;
    let groups = geometry::group_bounds(graph, &geom.bounds, spacing);
    let mut overlapping_nodes = HashSet::new();
    for i in 0..graph.nodes.len() {
        for j in i + 1..graph.nodes.len() {
            let a = geom.bounds[&graph.nodes[i].id];
            let b = geom.bounds[&graph.nodes[j].id];
            if a.x + a.width + 2.0 * spacing > b.x
                && b.x + b.width + 2.0 * spacing > a.x
                && a.y + a.height + 2.0 * spacing > b.y
                && b.y + b.height + 2.0 * spacing > a.y
            {
                overlapping_nodes.insert(graph.nodes[i].id.clone());
                overlapping_nodes.insert(graph.nodes[j].id.clone());
            }
        }
    }
    let mut outside_group_nodes = HashSet::new();
    for node in &graph.nodes {
        if node.container_group_id.is_some() {
            continue;
        }
        let a = geom.bounds[&node.id];
        for g in groups.values() {
            let clear = expand(*g, spacing);
            if a.x < clear.x + clear.width
                && a.x + a.width > clear.x
                && a.y < clear.y + clear.height
                && a.y + a.height > clear.y
            {
                outside_group_nodes.insert(node.id.clone());
            }
        }
    }
    let mut routes = Vec::new();
    let mut reserved = Vec::new();
    let mut edges = graph.edges.clone();
    let weight = |e: &PortEdge| {
        let s = graph.node_by_port[&e.source_port_id];
        graph::edge_targets(e)
            .iter()
            .filter_map(|p| graph.node_by_port.get(p))
            .map(|t| {
                dist(
                    positions[&graph.nodes[s].id],
                    positions[&graph.nodes[*t].id],
                )
            })
            .fold(0.0, f64::max)
    };
    let fanout = |e: &PortEdge| graph::edge_targets(e).len();
    match variant % 8 {
        0 => edges.sort_by(|a, b| {
            weight(b)
                .total_cmp(&weight(a))
                .then_with(|| a.id.cmp(&b.id))
        }),
        1 => edges.sort_by(|a, b| {
            weight(a)
                .total_cmp(&weight(b))
                .then_with(|| a.id.cmp(&b.id))
        }),
        2 => {}
        3 => edges.reverse(),
        4 => edges.sort_by(|a, b| {
            fanout(b)
                .cmp(&fanout(a))
                .then_with(|| weight(b).total_cmp(&weight(a)))
                .then_with(|| a.id.cmp(&b.id))
        }),
        5 => edges.sort_by(|a, b| {
            fanout(a)
                .cmp(&fanout(b))
                .then_with(|| weight(a).total_cmp(&weight(b)))
                .then_with(|| a.id.cmp(&b.id))
        }),
        6 => edges.sort_by(|a, b| a.id.cmp(&b.id)),
        _ => edges.sort_by(|a, b| b.id.cmp(&a.id)),
    }
    if let Some(priority) = priority {
        let rank: HashMap<&str, usize> = priority
            .iter()
            .enumerate()
            .map(|(index, id)| (id.as_str(), index))
            .collect();
        edges.sort_by_key(|edge| rank.get(edge.id.as_str()).copied().unwrap_or(usize::MAX));
    }
    for edge in &edges {
        let targets = graph::edge_targets(edge);
        let mut paths = Vec::new();
        for target in &targets {
            let Some(mut path) = route_one(
                graph, &geom, &groups, edge, target, &reserved, spacing, variant,
            ) else {
                return None;
            };
            if path.len() < 2 {
                return None;
            }
            paths.push(std::mem::take(&mut path));
        }
        let mut shared = paths.first()?.len();
        for p in paths.iter().skip(1) {
            let mut i = 0;
            while i < shared && i < p.len() && dist(paths[0][i], p[i]) < 1e-6 {
                i += 1;
            }
            shared = shared.min(i);
        }
        shared = shared.max(2).min(paths[0].len());
        let junction = paths[0][shared - 1];
        let mut sections = Vec::new();
        if paths.len() > 1 {
            sections.push(serde_json::json!({"id":format!("{}:trunk",edge.id),"role":"trunk","points":paths[0][..shared]}));
            for (i, p) in paths.iter().enumerate() {
                sections.push(serde_json::json!({"id":format!("{}:branch:{}",edge.id,i),"role":"branch","targetPortId":targets[i],"points":std::iter::once(junction).chain(p[shared..].iter().copied()).collect::<Vec<_>>()}));
            }
        } else {
            sections.push(serde_json::json!({"id":edge.id,"role":"trunk","targetPortId":targets.first(),"points":paths[0]}));
        }
        for path in &paths {
            for w in path.windows(2) {
                reserved.push(Rect {
                    x: w[0].x.min(w[1].x) - spacing,
                    y: w[0].y.min(w[1].y) - spacing,
                    width: (w[0].x - w[1].x).abs().max(1.0) + spacing * 2.0,
                    height: (w[0].y - w[1].y).abs().max(1.0) + spacing * 2.0,
                });
            }
        }
        routes.push(Route {
            id: edge.id.clone(),
            points: paths[0].clone(),
            sections: if paths.len() > 1 {
                sections
            } else {
                Vec::new()
            },
            junctions: if paths.len() > 1 {
                vec![junction]
            } else {
                Vec::new()
            },
        });
    }
    let (crossings, length, bends, parallel_overlap_pairs, multi_crossing_pairs, lane_violations) =
        assess_routes(&routes, spacing);
    let direction_preference_penalty = group_direction_preference_penalty(graph, &groups, &routes)
        + group_peer_position_preference_penalty(graph, &groups, &positions);
    let lane_clean = lane_violations == 0;
    let orthogonal = routes.iter().all(|r| {
        let sections = if r.sections.is_empty() {
            vec![r.points.clone()]
        } else {
            r.sections
                .iter()
                .filter_map(|s| {
                    s.get("points")
                        .and_then(|p| serde_json::from_value::<Vec<Point>>(p.clone()).ok())
                })
                .collect()
        };
        sections.iter().all(|p| {
            p.windows(2)
                .all(|w| (w[0].x - w[1].x).abs() < 1e-6 || (w[0].y - w[1].y).abs() < 1e-6)
        })
    });
    let mut labels = Vec::new();
    for node in &graph.nodes {
        let mut visible = Vec::new();
        for group in &node.groups {
            if group.direction.as_deref() != Some("output") || graph::is_anchor_group(group) {
                continue;
            }
            for port in &group.port_ids {
                let point = geom.ports[port];
                let label = group
                    .port_labels
                    .as_ref()
                    .and_then(|m| m.get(port))
                    .cloned()
                    .unwrap_or_else(|| port.clone());
                let width = (label.chars().count() as f64 * 6.0 + 18.0)
                    .min(geom.bounds[&node.id].width - 20.0)
                    .max(40.0);
                visible.push((
                    port.clone(),
                    Rect {
                        x: point.x - width / 2.0,
                        y: point.y - 8.5,
                        width,
                        height: 17.0,
                    },
                ));
            }
        }
        for i in 0..visible.len() {
            for j in i + 1..visible.len() {
                let (a, ra) = &visible[i];
                let (b, rb) = &visible[j];
                if ra.x < rb.x + rb.width - 0.01
                    && ra.x + ra.width > rb.x + 0.01
                    && ra.y < rb.y + rb.height - 0.01
                    && ra.y + ra.height > rb.y + 0.01
                {
                    labels.push(format!("{a}:{b}"));
                }
            }
        }
    }
    let label_clean = labels.is_empty();
    let group_boundary_clean = routes_group_boundary_clean(graph, &groups, &routes, spacing);
    let pairwise_clear = overlapping_nodes.is_empty();
    let nodes_outside_groups = outside_group_nodes.is_empty();
    let no_parallel_overlap = parallel_overlap_pairs == 0;
    let at_most_one_intersection = multi_crossing_pairs == 0;
    let hard_valid = pairwise_clear
        && nodes_outside_groups
        && lane_clean
        && no_parallel_overlap
        && at_most_one_intersection
        && orthogonal
        && label_clean
        && group_boundary_clean;
    let candidate_result = serialize(
        graph,
        &geom,
        &groups,
        &routes,
        &positions,
        &orders,
        spacing,
        crossings,
        length,
        bends,
        overlapping_nodes.len(),
        lane_clean,
        lane_violations,
        parallel_overlap_pairs,
        multi_crossing_pairs,
        no_parallel_overlap,
        at_most_one_intersection,
        orthogonal,
        label_clean,
        &labels,
        group_boundary_clean,
        pairwise_clear,
        nodes_outside_groups,
        &overlapping_nodes,
        &outside_group_nodes,
        hard_valid,
        direction_preference_penalty,
    );
    let footprint = candidate_result["optimized"]["graphBounds"].clone();
    let w = footprint["width"].as_f64().unwrap_or(1.0);
    let h = footprint["height"].as_f64().unwrap_or(1.0);
    let within_target = w <= TARGET_WIDTH + 1e-6 && h <= TARGET_HEIGHT + 1e-6;
    let mut candidate_result = candidate_result;
    for key in ["initial", "optimized"] {
        let layout = &mut candidate_result[key];
        layout["geometryChecks"]["withinTargetBounds"] = serde_json::json!(within_target);
        layout["geometryChecks"]["ok"] = serde_json::json!(hard_valid);
        // The envelope is a preference, not a hard geometry failure.
        layout["geometryFailureIds"]["targetBounds"] = serde_json::json!([]);
    }
    Some(Candidate {
        positions,
        orders,
        sides: geom.sides,
        result: candidate_result,
        crossings,
        length,
        hard_valid,
        within_target,
    })
}

fn serialize(
    _graph: &ResolvedGraph,
    geom: &Geometry,
    groups: &HashMap<String, Rect>,
    routes: &[Route],
    positions: &HashMap<String, Point>,
    orders: &HashMap<String, Vec<String>>,
    spacing: f64,
    crossings: usize,
    length: f64,
    bends: usize,
    node_overlaps: usize,
    lane_clean: bool,
    lane_violations: usize,
    parallel_overlap_pairs: usize,
    multi_crossing_pairs: usize,
    no_parallel_overlap: bool,
    at_most_one_intersection: bool,
    orthogonal: bool,
    label_clean: bool,
    label_collisions: &[String],
    group_boundary_clean: bool,
    pairwise_clear: bool,
    nodes_outside_groups: bool,
    node_ids: &HashSet<String>,
    group_node_ids: &HashSet<String>,
    hard_valid: bool,
    direction_preference_penalty: usize,
) -> serde_json::Value {
    let round = |x: f64| (x * 1000.0).round() / 1000.0;
    let bounds: HashMap<String, Rect> = geom.bounds.iter().map(|(k, r)| (k.clone(), *r)).collect();
    let points: Vec<Point> = bounds
        .values()
        .flat_map(|r| {
            [
                Point { x: r.x, y: r.y },
                Point {
                    x: r.x + r.width,
                    y: r.y + r.height,
                },
            ]
        })
        .chain(groups.values().flat_map(|r| {
            [
                Point { x: r.x, y: r.y },
                Point {
                    x: r.x + r.width,
                    y: r.y + r.height,
                },
            ]
        }))
        .chain(routes.iter().flat_map(|r| r.points.iter().copied()))
        .collect();
    let left = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min) - spacing;
    let top = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min) - spacing;
    let right = points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max) + spacing;
    let bottom = points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max) + spacing;
    let width = right - left;
    let height = bottom - top;
    let ratio = (width / height.max(1.0) - 2.0).abs();
    let shape = ((TARGET_WIDTH - width).max(0.0) / TARGET_WIDTH
        + (TARGET_HEIGHT - height).max(0.0) / TARGET_HEIGHT)
        * 0.5;
    let to_bounds = |m: &HashMap<String, Rect>| -> serde_json::Value {
        serde_json::to_value(m.iter().map(|(id,r)|(id.clone(),serde_json::json!({"x":round(r.x),"y":round(r.y),"width":round(r.width),"height":round(r.height)}))).collect::<HashMap<_,_>>()).unwrap()
    };
    let route_values:Vec<_>=routes.iter().map(|r|{let mut v=serde_json::json!({"id":r.id,"points":r.points.iter().map(|p|serde_json::json!({"x":round(p.x),"y":round(p.y)})).collect::<Vec<_>>()});if !r.sections.is_empty(){v["sections"]=serde_json::Value::Array(r.sections.clone());v["junctions"]=serde_json::json!(r.junctions);}v}).collect();
    let port_values = geom
        .ports
        .iter()
        .map(|(id, p)| {
            (
                id.clone(),
                serde_json::json!({"x":round(p.x),"y":round(p.y)}),
            )
        })
        .collect::<HashMap<_, _>>();
    let side_values = geom
        .sides
        .iter()
        .map(|(id, s)| (id.clone(), serde_json::to_value(s).unwrap()))
        .collect::<HashMap<_, _>>();
    let within_target = width <= TARGET_WIDTH + 1e-6 && height <= TARGET_HEIGHT + 1e-6;
    let layout = serde_json::json!({"positions":positions,"portOrders":orders,"bounds":to_bounds(&bounds),"containerGroupBounds":to_bounds(groups),"graphBounds":{"x":round(left),"y":round(top),"width":round(width),"height":round(height)},"ports":port_values,"portSides":side_values,"routes":route_values,"crossings":crossings,"improvingNodeSwaps":0,"improvingPortReorders":0,"quality":{"crossings":crossings,"laneViolations":lane_violations,"parallelOverlapPairs":parallel_overlap_pairs,"multiCrossingPairs":multi_crossing_pairs,"bends":bends,"nodeOverlaps":node_overlaps,"totalLength":round(length),"routeCost":round(length),"shapeCost":round(shape),"aspectRatioError":round(ratio),"sideConflictPenalty":0,"directionPreferencePenalty":direction_preference_penalty,"spacingPreference":0,"compactGapPenalty":0},"geometryChecks":{"ok":hard_valid,"withinTargetBounds":within_target,"pairwiseClear":pairwise_clear,"laneClean":lane_clean,"noParallelRouteOverlap":no_parallel_overlap,"atMostOneIntersectionPerPair":at_most_one_intersection,"portLabelsClean":label_clean,"portLabelCollisions":label_collisions,"orthogonal":orthogonal,"groupBoundaryClean":group_boundary_clean,"groupBoundaryViolations":if group_boundary_clean{vec![]}else{vec!["group-boundary-clearance"]},"routesClearOfNodes":true,"nodesOutsideGroups":nodes_outside_groups},"geometryFailureIds":{"lane":if lane_clean{vec![]}else{vec!["route-lanes"]},"orthogonal":if orthogonal{vec![]}else{vec!["non-orthogonal"]},"node":node_ids,"group":group_node_ids,"targetBounds":[]},"totalLength":round(length)});
    serde_json::json!({"initial":layout,"optimized":layout})
}
