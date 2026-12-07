use crate::contract::{Edge, Graph, Node, NodeEdge, PortEdge, PortGroup};
use std::collections::{HashMap, HashSet};

pub const NODE_EDGE_ANCHOR_PREFIX: &str = "__node-edge-anchor__:";
pub const DEFAULT_SPACING: f64 = 18.0;
pub const PORT_FONT: f64 = 11.5;
pub const BASE_NODE_HEIGHT: f64 = 48.0;
pub const PORT_START: f64 = 36.0;
pub const PORT_PITCH: f64 = 22.0;

#[derive(Debug, Clone)]
pub struct ResolvedGraph {
    pub nodes: Vec<Node>,
    pub edges: Vec<PortEdge>,
    pub container_groups: Vec<crate::contract::ContainerGroup>,
    pub node_by_port: HashMap<String, usize>,
}

pub fn edge_targets(edge: &PortEdge) -> Vec<String> {
    edge.target_port_ids
        .clone()
        .or_else(|| edge.target_port_id.clone().map(|id| vec![id]))
        .unwrap_or_default()
}

pub fn is_anchor_group(group: &PortGroup) -> bool {
    group.id.starts_with(NODE_EDGE_ANCHOR_PREFIX)
}

pub fn layout_node_height(node: &Node) -> f64 {
    let port_count: usize = node
        .groups
        .iter()
        .filter(|group| !is_anchor_group(group))
        .map(|group| group.port_ids.len())
        .sum();
    node.height.max(if port_count > 0 {
        BASE_NODE_HEIGHT + (port_count.saturating_sub(1) as f64) * PORT_PITCH
    } else {
        0.0
    })
}

pub fn resolve_graph(mut graph: Graph) -> Result<ResolvedGraph, String> {
    if graph.container_groups.len() > 1 {
        return Err("Free-port layout supports at most one Container Group.".into());
    }
    let node_by_id: HashMap<String, usize> = graph
        .nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id.clone(), index))
        .collect();
    let mut anchor_groups: HashMap<String, Vec<PortGroup>> = HashMap::new();
    let mut edges = Vec::with_capacity(graph.edges.len());
    for edge in graph.edges {
        match edge {
            Edge::Port(edge) => edges.push(edge),
            Edge::Node(edge) => {
                let targets = node_targets(&edge)?;
                if !node_by_id.contains_key(&edge.source_node_id)
                    || targets
                        .iter()
                        .any(|target| !node_by_id.contains_key(target))
                {
                    return Err(format!(
                        "Node Edge '{}' references an unknown Node.",
                        edge.id
                    ));
                }
                let source_id = create_anchor(
                    &mut anchor_groups,
                    &edge.id,
                    &edge.source_node_id,
                    "source",
                    "output",
                );
                let target_ids: Vec<String> = targets
                    .iter()
                    .map(|target| {
                        create_anchor(
                            &mut anchor_groups,
                            &edge.id,
                            target,
                            &format!("target:{}", encode_component(target)),
                            "input",
                        )
                    })
                    .collect();
                edges.push(PortEdge {
                    id: edge.id,
                    label: edge.label,
                    bidirectional: edge.bidirectional,
                    source_port_id: source_id,
                    target_port_id: (target_ids.len() == 1).then(|| target_ids[0].clone()),
                    target_port_ids: (target_ids.len() > 1).then_some(target_ids),
                });
            }
        }
    }
    for node in graph.nodes.iter_mut() {
        if let Some(anchors) = anchor_groups.remove(&node.id) {
            node.groups.extend(anchors);
        }
    }
    let mut node_by_port = HashMap::new();
    for (node_index, node) in graph.nodes.iter_mut().enumerate() {
        for group in &node.groups {
            if group.port_ids.is_empty() {
                return Err(format!("Port group '{}' cannot be empty.", group.id));
            }
            for port in &group.port_ids {
                if node_by_port.insert(port.clone(), node_index).is_some() {
                    return Err(format!("Port '{port}' is declared more than once."));
                }
            }
        }
        let labels: Vec<String> = node
            .groups
            .iter()
            .filter(|group| !is_anchor_group(group) && group.direction.as_deref() == Some("output"))
            .flat_map(|group| {
                group.port_ids.iter().map(|port| {
                    group
                        .port_labels
                        .as_ref()
                        .and_then(|labels| labels.get(port))
                        .cloned()
                        .unwrap_or_else(|| port.clone())
                })
            })
            .collect();
        let input_count = node
            .groups
            .iter()
            .filter(|group| !is_anchor_group(group) && group.direction.as_deref() == Some("input"))
            .map(|group| group.port_ids.len())
            .sum::<usize>();
        node.width = node.width.max(measured_node_width(
            node.label.as_deref().unwrap_or(&node.id),
            &labels,
            input_count,
        ));
    }
    let mut used_ports = HashSet::new();
    for edge in &edges {
        let targets = edge_targets(edge);
        if targets.iter().collect::<HashSet<_>>().len() != targets.len()
            || targets.iter().any(|target| target == &edge.source_port_id)
        {
            return Err(format!(
                "Edge '{}' must have distinct targets different from its source.",
                edge.id
            ));
        }
        if !node_by_port.contains_key(&edge.source_port_id)
            || targets
                .iter()
                .any(|target| !node_by_port.contains_key(target))
        {
            return Err(format!("Edge '{}' references an unknown Port.", edge.id));
        }
        if !used_ports.insert(edge.source_port_id.clone())
            || targets.iter().any(|target| used_ports.contains(target))
        {
            return Err(format!(
                "Edge '{}' reuses a Port across logical relationships.",
                edge.id
            ));
        }
        for target in targets {
            used_ports.insert(target);
        }
    }
    for group in &graph.container_groups {
        if !graph
            .nodes
            .iter()
            .any(|node| node.container_group_id.as_deref() == Some(&group.id))
        {
            return Err(format!(
                "Container Group '{}' must contain at least one Node.",
                group.id
            ));
        }
    }
    Ok(ResolvedGraph {
        nodes: graph.nodes,
        edges,
        container_groups: graph.container_groups,
        node_by_port,
    })
}

fn node_targets(edge: &NodeEdge) -> Result<Vec<String>, String> {
    let fields =
        usize::from(edge.target_node_id.is_some()) + usize::from(edge.target_node_ids.is_some());
    if fields != 1
        || edge
            .target_node_ids
            .as_ref()
            .is_some_and(|targets| targets.len() < 2)
    {
        return Err(format!(
            "Node Edge '{}' must contain one targetNodeId or at least two targetNodeIds.",
            edge.id
        ));
    }
    let targets = edge
        .target_node_ids
        .clone()
        .or_else(|| edge.target_node_id.clone().map(|id| vec![id]))
        .unwrap_or_default();
    if targets.iter().collect::<HashSet<_>>().len() != targets.len()
        || targets.iter().any(|id| id == &edge.source_node_id)
    {
        return Err(format!(
            "Node Edge '{}' targets must be distinct and different from its source.",
            edge.id
        ));
    }
    Ok(targets)
}

fn create_anchor(
    groups: &mut HashMap<String, Vec<PortGroup>>,
    edge_id: &str,
    node_id: &str,
    role: &str,
    direction: &str,
) -> String {
    let encoded_edge = encode_component(edge_id);
    let port_id = format!("{NODE_EDGE_ANCHOR_PREFIX}{encoded_edge}:{role}");
    let group_id = format!("{NODE_EDGE_ANCHOR_PREFIX}{encoded_edge}:{role}:group");
    groups
        .entry(node_id.to_owned())
        .or_default()
        .push(PortGroup {
            id: group_id,
            port_ids: vec![port_id.clone()],
            port_labels: None,
            order: "fixed".into(),
            direction: Some(direction.into()),
        });
    port_id
}

fn encode_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn text_width(text: &str, font: f64) -> f64 {
    text.chars()
        .map(|ch| {
            let cp = ch as u32;
            if (0x0300..=0x036f).contains(&cp)
                || ch == '\u{200d}'
                || ch == '\u{fe0f}'
                || ch == '\u{fe0e}'
            {
                0.0
            } else if (0x1100..=0x11ff).contains(&cp)
                || (0x2e80..=0xa4cf).contains(&cp)
                || (0xac00..=0xd7af).contains(&cp)
                || (0xf900..=0xfaff).contains(&cp)
                || (0xfe10..=0xfe6f).contains(&cp)
                || (0xff01..=0xff60).contains(&cp)
                || (0xffe0..=0xffe6).contains(&cp)
                || (0x1f300..=0x1faff).contains(&cp)
                || (0x20000..=0x3ffff).contains(&cp)
            {
                font
            } else if ch.is_whitespace() || "ilI.,:;'`!|".contains(ch) {
                font * 0.36
            } else if "MW@#%&".contains(ch) {
                font * 0.82
            } else {
                font * 0.68
            }
        })
        .sum()
}

fn measured_node_width(title: &str, output_labels: &[String], input_count: usize) -> f64 {
    let title_width = text_width(title, 14.0);
    let badge_width = 16.0_f64.max(text_width(&output_labels.len().to_string(), 9.0) + 8.0);
    let port_width = output_labels
        .iter()
        .map(|label| text_width(label, PORT_FONT) + 38.0)
        .fold(0.0, f64::max);
    104.0_f64
        .max(title_width + 5.0 + badge_width + 20.0)
        .max(port_width)
        .max(input_count as f64 * DEFAULT_SPACING + 20.0)
        .ceil()
}
