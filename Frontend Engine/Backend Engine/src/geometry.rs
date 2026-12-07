use crate::graph::{
    BASE_NODE_HEIGHT, PORT_PITCH, PORT_START, ResolvedGraph, edge_targets, is_anchor_group,
    layout_node_height,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    North,
    East,
    South,
    West,
}

impl Side {
    pub const ALL: [Side; 4] = [Side::North, Side::East, Side::South, Side::West];
}

#[derive(Debug, Clone)]
pub struct Geometry {
    pub bounds: HashMap<String, Rect>,
    pub ports: HashMap<String, Point>,
    pub sides: HashMap<String, Side>,
}

pub fn node_order_key(node_id: &str) -> String {
    format!("$node:{node_id}:ports")
}

pub fn initial_port_orders(graph: &ResolvedGraph) -> HashMap<String, Vec<String>> {
    let mut orders = HashMap::new();
    for node in &graph.nodes {
        for group in &node.groups {
            orders.insert(group.id.clone(), group.port_ids.clone());
        }
        if node.groups.len() > 1 && node.groups.iter().all(|group| group.order == "variable") {
            orders.insert(
                node_order_key(&node.id),
                node.groups
                    .iter()
                    .filter(|group| !is_anchor_group(group))
                    .flat_map(|group| group.port_ids.clone())
                    .collect(),
            );
        }
    }
    orders
}

pub fn facing_side(dx: f64, dy: f64) -> Side {
    if dx.abs() >= dy.abs() {
        if dx >= 0.0 { Side::East } else { Side::West }
    } else if dy >= 0.0 {
        Side::South
    } else {
        Side::North
    }
}

pub fn geometry_for(
    graph: &ResolvedGraph,
    positions: &HashMap<String, Point>,
    orders: &HashMap<String, Vec<String>>,
    side_choices: &HashMap<String, Side>,
) -> Result<Geometry, String> {
    let mut sides = HashMap::new();
    for node in &graph.nodes {
        for group in &node.groups {
            let mut dx = 0.0;
            let mut dy = 0.0;
            for edge in &graph.edges {
                let targets = edge_targets(edge);
                for target in targets {
                    if !group.port_ids.contains(&edge.source_port_id)
                        && !group.port_ids.contains(&target)
                    {
                        continue;
                    }
                    let own = if group.port_ids.contains(&edge.source_port_id) {
                        &edge.source_port_id
                    } else {
                        &target
                    };
                    let peer = if own == &edge.source_port_id {
                        &target
                    } else {
                        &edge.source_port_id
                    };
                    let peer_index = graph
                        .node_by_port
                        .get(peer)
                        .ok_or_else(|| format!("Port '{peer}' has no owner."))?;
                    let peer_position =
                        positions.get(&graph.nodes[*peer_index].id).ok_or_else(|| {
                            format!(
                                "Node '{}' has no candidate position.",
                                graph.nodes[*peer_index].id
                            )
                        })?;
                    let own_position = positions
                        .get(&node.id)
                        .ok_or_else(|| format!("Node '{}' has no candidate position.", node.id))?;
                    dx += peer_position.x - own_position.x;
                    dy += peer_position.y - own_position.y;
                }
            }
            let inferred = side_choices.get(&group.id).copied().unwrap_or_else(|| {
                if group.direction.as_deref() == Some("output") {
                    if dx >= 0.0 { Side::East } else { Side::West }
                } else {
                    facing_side(dx, dy)
                }
            });
            sides.insert(group.id.clone(), inferred);
            for port in &group.port_ids {
                sides.insert(
                    port.clone(),
                    side_choices
                        .get(port)
                        .or_else(|| side_choices.get(&group.id))
                        .copied()
                        .unwrap_or(inferred),
                );
            }
        }
    }

    let mut bounds = HashMap::new();
    for node in &graph.nodes {
        let groups: Vec<_> = node
            .groups
            .iter()
            .filter(|group| !is_anchor_group(group))
            .collect();
        let outputs: Vec<_> = groups
            .iter()
            .filter(|group| group.direction.as_deref() == Some("output"))
            .flat_map(|group| group.port_ids.iter())
            .filter(|port| matches!(sides.get(*port), Some(Side::East | Side::West)))
            .collect();
        let east_inputs = groups
            .iter()
            .filter(|group| group.direction.as_deref() == Some("input"))
            .flat_map(|group| group.port_ids.iter())
            .filter(|port| sides.get(*port) == Some(&Side::East))
            .count();
        let west_inputs = groups
            .iter()
            .filter(|group| group.direction.as_deref() == Some("input"))
            .flat_map(|group| group.port_ids.iter())
            .filter(|port| sides.get(*port) == Some(&Side::West))
            .count();
        let vertical_count = outputs.len().max(east_inputs).max(west_inputs);
        let height = node
            .height
            .max(BASE_NODE_HEIGHT + vertical_count.saturating_sub(1) as f64 * PORT_PITCH);
        let center = positions
            .get(&node.id)
            .ok_or_else(|| format!("Node '{}' has no candidate position.", node.id))?;
        bounds.insert(
            node.id.clone(),
            Rect {
                x: center.x - node.width / 2.0,
                y: center.y - height / 2.0,
                width: node.width,
                height,
            },
        );
    }

    let mut ports = HashMap::new();
    for node in &graph.nodes {
        let box_ = bounds[&node.id];
        let fallback_order: Vec<String> = node
            .groups
            .iter()
            .flat_map(|group| {
                orders
                    .get(&group.id)
                    .cloned()
                    .unwrap_or_else(|| group.port_ids.clone())
            })
            .collect();
        let visible_groups: HashMap<&str, &crate::contract::PortGroup> = node
            .groups
            .iter()
            .flat_map(|group| {
                group
                    .port_ids
                    .iter()
                    .map(move |port| (port.as_str(), group))
            })
            .collect();
        let ordered = orders
            .get(&node_order_key(&node.id))
            .cloned()
            .unwrap_or(fallback_order.clone());
        let ordered_visible: Vec<String> = ordered
            .into_iter()
            .filter(|port| {
                visible_groups
                    .get(port.as_str())
                    .is_some_and(|group| !is_anchor_group(group))
            })
            .collect();
        let mut vertical_slots = HashMap::new();
        let output_ports: Vec<_> = ordered_visible
            .iter()
            .filter(|port| {
                let group = visible_groups[port.as_str()];
                group.direction.as_deref() == Some("output")
                    && matches!(sides.get(*port), Some(Side::East | Side::West))
            })
            .cloned()
            .collect();
        for (slot, port) in output_ports.iter().enumerate() {
            vertical_slots.insert(port.clone(), slot);
        }
        let mut vertical_count = output_ports.len();
        for side in [Side::East, Side::West] {
            let input_ports: Vec<_> = ordered_visible
                .iter()
                .filter(|port| {
                    visible_groups[port.as_str()].direction.as_deref() == Some("input")
                        && sides.get(*port) == Some(&side)
                })
                .cloned()
                .collect();
            vertical_count = vertical_count.max(input_ports.len());
            for (slot, port) in input_ports.iter().enumerate() {
                vertical_slots.insert(port.clone(), slot);
            }
        }
        let vertical_span = vertical_count.saturating_sub(1) as f64 * PORT_PITCH;
        let vertical_start =
            box_.y + PORT_START + ((box_.height - BASE_NODE_HEIGHT).max(0.0) - vertical_span) / 2.0;
        let mut side_visible: HashMap<Side, Vec<String>> = Side::ALL
            .into_iter()
            .map(|side| (side, Vec::new()))
            .collect();
        let mut anchors: HashMap<Side, Vec<String>> = Side::ALL
            .into_iter()
            .map(|side| (side, Vec::new()))
            .collect();
        let mut included = HashSet::new();
        for port in &ordered_visible {
            if let Some(side) = sides.get(port).copied() {
                side_visible.get_mut(&side).unwrap().push(port.clone());
                included.insert(port.clone());
            }
        }
        for group in node.groups.iter().filter(|group| is_anchor_group(group)) {
            for port in &group.port_ids {
                if let Some(side) = sides.get(port).copied() {
                    anchors.get_mut(&side).unwrap().push(port.clone());
                    included.insert(port.clone());
                }
            }
        }
        for port in fallback_order {
            if included.contains(&port) {
                continue;
            }
            if let Some(side) = sides.get(&port).copied() {
                let group = visible_groups[port.as_str()];
                if is_anchor_group(group) {
                    anchors.get_mut(&side).unwrap().push(port.clone());
                } else {
                    side_visible.get_mut(&side).unwrap().push(port.clone());
                }
            }
        }
        for side in Side::ALL {
            let visible = &side_visible[&side];
            let side_anchors = &anchors[&side];
            for (index, port) in visible.iter().enumerate() {
                let t = (index + 1) as f64 / (visible.len() + 1) as f64;
                let y = vertical_start
                    + vertical_slots.get(port).copied().unwrap_or(index) as f64 * PORT_PITCH;
                let point = match side {
                    Side::East => Point {
                        x: box_.x + box_.width,
                        y,
                    },
                    Side::West => Point { x: box_.x, y },
                    Side::South => Point {
                        x: box_.x + t * box_.width,
                        y: box_.y + box_.height,
                    },
                    Side::North => Point {
                        x: box_.x + t * box_.width,
                        y: box_.y,
                    },
                };
                ports.insert(port.clone(), point);
            }
            let peer_coordinate =
                |port: &String| -> f64 {
                    if let Some(edge) = graph.edges.iter().find(|edge| {
                        edge.source_port_id == *port || edge_targets(edge).contains(port)
                    }) {
                        let peer = if edge.source_port_id == *port {
                            edge_targets(edge).into_iter().next()
                        } else {
                            Some(edge.source_port_id.clone())
                        };
                        if let Some(peer) = peer {
                            if let Some(owner) = graph.node_by_port.get(&peer) {
                                let p = positions[&graph.nodes[*owner].id];
                                return if matches!(side, Side::East | Side::West) {
                                    p.y
                                } else {
                                    p.x
                                };
                            }
                        }
                    }
                    let p = positions[&node.id];
                    if matches!(side, Side::East | Side::West) {
                        p.y
                    } else {
                        p.x
                    }
                };
            let mut sorted_anchors = side_anchors.clone();
            sorted_anchors.sort_by(|a, b| {
                peer_coordinate(a)
                    .total_cmp(&peer_coordinate(b))
                    .then_with(|| a.cmp(b))
            });
            for (index, port) in sorted_anchors.iter().enumerate() {
                let t = (index + 1) as f64 / (sorted_anchors.len() + 1) as f64;
                let point = match side {
                    Side::East => Point {
                        x: box_.x + box_.width,
                        y: box_.y + t * box_.height,
                    },
                    Side::West => Point {
                        x: box_.x,
                        y: box_.y + t * box_.height,
                    },
                    Side::South => Point {
                        x: box_.x + t * box_.width,
                        y: box_.y + box_.height,
                    },
                    Side::North => Point {
                        x: box_.x + t * box_.width,
                        y: box_.y,
                    },
                };
                ports.insert(port.clone(), point);
            }
        }
    }
    Ok(Geometry {
        bounds,
        ports,
        sides,
    })
}

pub fn group_bounds(
    graph: &ResolvedGraph,
    node_bounds: &HashMap<String, Rect>,
    spacing: f64,
) -> HashMap<String, Rect> {
    let mut result = HashMap::new();
    for group in &graph.container_groups {
        let members: Vec<Rect> = graph
            .nodes
            .iter()
            .filter(|node| node.container_group_id.as_deref() == Some(&group.id))
            .filter_map(|node| node_bounds.get(&node.id).copied())
            .collect();
        if members.is_empty() {
            continue;
        }
        let left = members.iter().map(|r| r.x).fold(f64::INFINITY, f64::min);
        let top = members.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        let right = members
            .iter()
            .map(|r| r.x + r.width)
            .fold(f64::NEG_INFINITY, f64::max);
        let bottom = members
            .iter()
            .map(|r| r.y + r.height)
            .fold(f64::NEG_INFINITY, f64::max);
        result.insert(
            group.id.clone(),
            Rect {
                x: left - spacing,
                y: top - spacing - 26.0,
                width: right - left + spacing * 2.0,
                height: bottom - top + spacing * 2.0 + 26.0,
            },
        );
    }
    result
}

pub fn initial_positions(graph: &ResolvedGraph, spacing: f64) -> HashMap<String, Point> {
    // Longest-path ranks. Cycles collapse to a common rank, matching B's stable relaxation seed.
    let mut ranks = vec![0usize; graph.nodes.len()];
    for _ in 0..graph.nodes.len() {
        let mut changed = false;
        for edge in &graph.edges {
            if let (Some(&source), Some(targets)) = (
                graph.node_by_port.get(&edge.source_port_id),
                Some(edge_targets(edge)),
            ) {
                for target in targets {
                    if let Some(&to) = graph.node_by_port.get(&target) {
                        if source != to && ranks[to] < ranks[source] + 1 {
                            ranks[to] = ranks[source] + 1;
                            changed = true;
                        }
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    let max_width = graph
        .nodes
        .iter()
        .map(|node| node.width)
        .fold(0.0, f64::max);
    let mut layer_x = HashMap::new();
    let mut x = spacing * 2.0;
    for rank in 0..=ranks.iter().copied().max().unwrap_or(0) {
        layer_x.insert(rank, x + max_width / 2.0);
        x += max_width + spacing * 5.0;
    }
    let mut layers: HashMap<usize, Vec<usize>> = HashMap::new();
    for (index, rank) in ranks.iter().copied().enumerate() {
        layers.entry(rank).or_default().push(index);
    }
    let mut result = HashMap::new();
    for (rank, indices) in layers {
        for (slot, index) in indices.iter().copied().enumerate() {
            let node = &graph.nodes[index];
            let y = (slot as f64 - (indices.len().saturating_sub(1) as f64) / 2.0)
                * (layout_node_height(node) + spacing * 3.0).max(72.0);
            result.insert(
                node.id.clone(),
                Point {
                    x: layer_x[&rank],
                    y,
                },
            );
        }
    }
    result
}
