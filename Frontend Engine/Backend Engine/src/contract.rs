use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const CONTRACT_VERSION: u32 = 1;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterMetrics {
    pub route_candidate_calls: usize,
    pub joint_proposal_rank_evaluations: usize,
    pub joint_proposal_rank_elapsed_us: u64,
    pub route_targets: usize,
    pub route_grid_searches: usize,
    pub direct_route_shortcuts: usize,
    pub fallback_searches: usize,
    pub astar_expanded_states: usize,
    pub obstacle_segment_checks: usize,
    pub obstacle_indexed_edges: usize,
    pub segment_pair_checks: usize,
    pub segment_relation_checks: usize,
    pub route_candidate_elapsed_us: u64,
    pub geometry_elapsed_us: u64,
    pub route_search_elapsed_us: u64,
    pub validation_elapsed_us: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutRequest {
    pub contract_version: u32,
    pub graph: Graph,
    #[serde(default)]
    pub options: LayoutOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutOptions {
    pub spacing: f64,
    pub seed: u32,
    pub population: usize,
    pub generations: usize,
    pub finalists: usize,
}

impl Default for LayoutOptions {
    fn default() -> Self {
        Self {
            spacing: 18.0,
            seed: 90_210,
            population: 512,
            generations: 6,
            finalists: 8,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    #[serde(default)]
    pub container_groups: Vec<ContainerGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    pub width: f64,
    pub height: f64,
    pub groups: Vec<PortGroup>,
    #[serde(default)]
    pub container_group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortGroup {
    pub id: String,
    pub port_ids: Vec<String>,
    #[serde(default)]
    pub port_labels: Option<std::collections::HashMap<String, String>>,
    pub order: String,
    #[serde(default)]
    pub direction: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", untagged)]
pub enum Edge {
    Port(PortEdge),
    Node(NodeEdge),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortEdge {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub bidirectional: Option<bool>,
    pub source_port_id: String,
    #[serde(default)]
    pub target_port_id: Option<String>,
    #[serde(default)]
    pub target_port_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeEdge {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub bidirectional: Option<bool>,
    pub source_node_id: String,
    #[serde(default)]
    pub target_node_id: Option<String>,
    #[serde(default)]
    pub target_node_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerGroup {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutResponse {
    pub contract_version: u32,
    pub algorithm: String,
    pub result: serde_json::Value,
    pub elapsed_ms: u64,
    pub gpu_device: String,
    pub gpu_elapsed_ms: u64,
    pub gpu_candidates: usize,
    pub exact_candidates: usize,
    pub hard_valid: bool,
    #[serde(default)]
    pub router_metrics: RouterMetrics,
    #[serde(default)]
    pub stage_timings: Vec<LayoutStageTiming>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutStageTiming {
    pub order: usize,
    pub stage: String,
    pub elapsed_ms: f64,
    pub operations: usize,
}

impl LayoutRequest {
    pub fn validate(&self) -> Result<(), String> {
        if self.contract_version != CONTRACT_VERSION {
            return Err(format!(
                "unsupported Algorithm B contractVersion {}; expected {}",
                self.contract_version, CONTRACT_VERSION
            ));
        }
        if self.graph.nodes.is_empty() || self.graph.nodes.len() > 64 {
            return Err("Algorithm B accepts 1 to 64 Nodes.".into());
        }
        if self.graph.edges.is_empty() || self.graph.edges.len() > 256 {
            return Err("Algorithm B accepts 1 to 256 relationships.".into());
        }
        if !self.options.spacing.is_finite() || self.options.spacing <= 0.0 {
            return Err("options.spacing must be a finite positive number.".into());
        }
        if !(64..=2048).contains(&self.options.population)
            || !(1..=12).contains(&self.options.generations)
            || !(1..=12).contains(&self.options.finalists)
        {
            return Err("Algorithm B options exceed the supported search bounds.".into());
        }

        let node_ids: HashSet<&str> = self
            .graph
            .nodes
            .iter()
            .map(|node| node.id.as_str())
            .collect();
        if node_ids.len() != self.graph.nodes.len() || node_ids.contains("") {
            return Err("Node IDs must be unique and non-empty.".into());
        }
        let container_ids: HashSet<&str> = self
            .graph
            .container_groups
            .iter()
            .map(|group| group.id.as_str())
            .collect();
        if container_ids.len() != self.graph.container_groups.len() || container_ids.contains("") {
            return Err("Container Group IDs must be unique and non-empty.".into());
        }
        let group_list: Vec<_> = self
            .graph
            .nodes
            .iter()
            .flat_map(|node| node.groups.iter())
            .collect();
        let group_ids: HashSet<&str> = group_list.iter().map(|group| group.id.as_str()).collect();
        let edge_ids: HashSet<&str> = self
            .graph
            .edges
            .iter()
            .map(|edge| match edge {
                Edge::Port(edge) => edge.id.as_str(),
                Edge::Node(edge) => edge.id.as_str(),
            })
            .collect();
        if edge_ids.len() != self.graph.edges.len() || edge_ids.contains("") {
            return Err("Relationship IDs must be unique and non-empty.".into());
        }
        if group_ids.len() != group_list.len() || group_ids.contains("") {
            return Err("Port group IDs must be unique.".into());
        }
        let mut port_ids = HashSet::new();
        for node in &self.graph.nodes {
            if !node.width.is_finite()
                || node.width <= 0.0
                || !node.height.is_finite()
                || node.height <= 0.0
            {
                return Err(format!(
                    "Node '{}' must have finite positive dimensions.",
                    node.id
                ));
            }
            if let Some(group_id) = node.container_group_id.as_deref()
                && !container_ids.contains(group_id)
            {
                return Err(format!(
                    "Node '{}' references unknown Container Group '{}'.",
                    node.id, group_id
                ));
            }
            for group in &node.groups {
                if !matches!(group.order.as_str(), "fixed" | "variable") {
                    return Err(format!(
                        "Port group '{}' must use order 'fixed' or 'variable'.",
                        group.id
                    ));
                }
                if group
                    .direction
                    .as_deref()
                    .is_some_and(|direction| !matches!(direction, "input" | "output"))
                {
                    return Err(format!(
                        "Port group '{}' has an unsupported direction.",
                        group.id
                    ));
                }
                for port_id in &group.port_ids {
                    if port_id.is_empty() || !port_ids.insert(port_id.as_str()) {
                        return Err(format!("Port ID '{}' is empty or duplicated.", port_id));
                    }
                }
            }
        }
        for edge in &self.graph.edges {
            match edge {
                Edge::Port(edge) => {
                    let target_fields = usize::from(edge.target_port_id.is_some())
                        + usize::from(edge.target_port_ids.is_some());
                    if target_fields != 1
                        || edge
                            .target_port_ids
                            .as_ref()
                            .is_some_and(|targets| targets.len() < 2)
                    {
                        return Err(format!(
                            "Port relationship '{}' must have exactly one targetPortId or at least two targetPortIds.",
                            edge.id
                        ));
                    }
                    let targets = edge
                        .target_port_ids
                        .as_deref()
                        .or_else(|| edge.target_port_id.as_ref().map(std::slice::from_ref))
                        .unwrap();
                    if targets.iter().collect::<HashSet<_>>().len() != targets.len() {
                        return Err(format!(
                            "Port relationship '{}' contains duplicate target Ports.",
                            edge.id
                        ));
                    }
                    if !port_ids.contains(edge.source_port_id.as_str())
                        || targets
                            .iter()
                            .any(|target| !port_ids.contains(target.as_str()))
                    {
                        return Err(format!(
                            "Port relationship '{}' references an unknown Port.",
                            edge.id
                        ));
                    }
                }
                Edge::Node(edge) => {
                    let target_fields = usize::from(edge.target_node_id.is_some())
                        + usize::from(edge.target_node_ids.is_some());
                    if target_fields != 1
                        || edge
                            .target_node_ids
                            .as_ref()
                            .is_some_and(|targets| targets.len() < 2)
                    {
                        return Err(format!(
                            "Node relationship '{}' must have exactly one targetNodeId or at least two targetNodeIds.",
                            edge.id
                        ));
                    }
                    let targets = edge
                        .target_node_ids
                        .as_deref()
                        .or_else(|| edge.target_node_id.as_ref().map(std::slice::from_ref))
                        .unwrap();
                    if targets.iter().collect::<HashSet<_>>().len() != targets.len()
                        || targets.iter().any(|target| target == &edge.source_node_id)
                    {
                        return Err(format!(
                            "Node relationship '{}' must target distinct Nodes other than its source.",
                            edge.id
                        ));
                    }
                    if !node_ids.contains(edge.source_node_id.as_str())
                        || targets
                            .iter()
                            .any(|target| !node_ids.contains(target.as_str()))
                    {
                        return Err(format!(
                            "Node relationship '{}' references an unknown Node.",
                            edge.id
                        ));
                    }
                }
            }
        }
        Ok(())
    }
}
