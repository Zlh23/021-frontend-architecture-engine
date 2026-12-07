use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use wgpu::{
    AdapterInfo, Buffer, BufferUsages, ComputePipeline, Device, Instance, Queue, util::DeviceExt,
};

const B_SCORE_SHADER: &str = r#"
struct Node { rect: vec4<f32> };
struct Params {
    node_count: u32,
    edge_count: u32,
    candidate_count: u32,
    seed: u32,
    sigma: f32,
    spacing: f32,
    center: vec2<f32>,
};
@group(0) @binding(0) var<storage, read> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> members: array<u32>;
@group(0) @binding(2) var<storage, read> edges: array<u32>;
@group(0) @binding(3) var<uniform> params: Params;
@group(0) @binding(4) var<storage, read_write> scores: array<vec4<f32>>;

fn hash0(input: u32) -> u32 {
  var value = input;
  value = value ^ (value >> 16u);
  value = value * 0x7feb352du;
  value = value ^ (value >> 15u);
  value = value * 0x846ca68bu;
  return value ^ (value >> 16u);
}
fn rand01(candidate: u32, node: u32, channel: u32) -> f32 {
  let value = params.seed + candidate * 747796405u + node * 2891336453u + channel * 277803737u;
  return f32(hash0(value)) / 4294967295.0;
}
fn point_at(candidate: u32, index: u32) -> vec2<f32> {
  let base = nodes[index].rect.xy;
  if (candidate == 0u) { return base; }
  let scale = vec2<f32>(0.45 + rand01(candidate, 64u, 3u) * 1.10, 0.45 + rand01(candidate, 64u, 4u) * 1.10);
  let transformed = params.center + (base - params.center) * scale;
  return transformed + (vec2<f32>(rand01(candidate, index, 1u), rand01(candidate, index, 2u)) * 2.0 - vec2<f32>(1.0)) * params.sigma;
}
fn orient(a: vec2<f32>, b: vec2<f32>, c: vec2<f32>) -> f32 { return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x); }
fn segments_cross(a: vec2<f32>, b: vec2<f32>, c: vec2<f32>, d: vec2<f32>) -> bool {
  let x = orient(a,b,c); let y = orient(a,b,d); let z = orient(c,d,a); let w = orient(c,d,b);
  return x*y < -0.01 && z*w < -0.01;
}
@compute @workgroup_size(64)
fn score_main(@builtin(global_invocation_id) id: vec3<u32>) {
  let candidate = id.x;
  if (candidate >= params.candidate_count) { return; }
  var left = 1e20; var right = -1e20; var top = 1e20; var bottom = -1e20;
  var length = 0.0; var overlap = 0.0; var crossings = 0.0; var feasible = true;
  for (var i = 0u; i < params.node_count; i++) {
    let p = point_at(candidate, i); let half = nodes[i].rect.zw * 0.5;
    left = min(left, p.x-half.x); right = max(right, p.x+half.x);
    top = min(top, p.y-half.y); bottom = max(bottom, p.y+half.y);
  }
  for (var i = 0u; i < params.node_count; i++) {
    let a = point_at(candidate, i); let ah = nodes[i].rect.zw * 0.5;
    for (var j = i+1u; j < params.node_count; j++) {
      let b = point_at(candidate, j); let bh = nodes[j].rect.zw * 0.5;
      let x = ah.x + bh.x + 2.0*params.spacing - abs(a.x-b.x);
      let y = ah.y + bh.y + 2.0*params.spacing - abs(a.y-b.y);
      if (x > 0.0 && y > 0.0) { overlap += min(x,y); feasible = false; }
    }
  }
  var group_left = 1e20; var group_right = -1e20; var group_top = 1e20; var group_bottom = -1e20; var has_group = false;
  for (var i = 0u; i < params.node_count; i++) {
    if (members[i] == 0u) { continue; }
    let p=point_at(candidate,i); let half=nodes[i].rect.zw*0.5;
    group_left=min(group_left,p.x-half.x); group_right=max(group_right,p.x+half.x);
    group_top=min(group_top,p.y-half.y); group_bottom=max(group_bottom,p.y+half.y); has_group=true;
  }
  if (has_group) {
    let clear_left=group_left-2.0*params.spacing; let clear_right=group_right+2.0*params.spacing;
    let clear_top=group_top-2.0*params.spacing-26.0; let clear_bottom=group_bottom+2.0*params.spacing;
    for (var i=0u; i<params.node_count; i++) {
      if (members[i] != 0u) { continue; }
      let p=point_at(candidate,i); let half=nodes[i].rect.zw*0.5;
      if (p.x+half.x>clear_left && p.x-half.x<clear_right && p.y+half.y>clear_top && p.y-half.y<clear_bottom) { feasible=false; }
    }
  }
  for (var i=0u; i<params.edge_count; i++) {
    let s=edges[i*2u]; let t=edges[i*2u+1u]; let a=point_at(candidate,s); let b=point_at(candidate,t);
    length += abs(a.x-b.x)+abs(a.y-b.y);
    for (var j=i+1u; j<params.edge_count; j++) {
      let u=edges[j*2u]; let v=edges[j*2u+1u];
      if (s!=u && s!=v && t!=u && t!=v && segments_cross(a,b,point_at(candidate,u),point_at(candidate,v))) { crossings+=1.0; }
    }
  }
  let width=max(1.0,right-left+2.0*params.spacing); let height=max(1.0,bottom-top+2.0*params.spacing);
  let target_gap=0.5*(max(0.0,720.0-width)/720.0+max(0.0,360.0-height)/360.0);
  let target_overflow=0.5*(max(0.0,width-720.0)/720.0+max(0.0,height-360.0)/360.0);
  let score=select(1000000.0+target_overflow*100000.0+target_gap+length/805.0+overlap*1200.0+crossings*50000.0,target_gap+length/805.0,feasible);
  scores[candidate]=vec4<f32>(score,select(0.0,1.0,feasible),crossings,length);
}
"#;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct NodeData {
    rect: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    node_count: u32,
    edge_count: u32,
    candidate_count: u32,
    seed: u32,
    sigma: f32,
    spacing: f32,
    center: [f32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct ScoreRecord {
    values: [f32; 4],
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateScoreRequest {
    pub node_rects: Vec<[f32; 4]>,
    pub group_members: Vec<bool>,
    pub edge_pairs: Vec<[u32; 2]>,
    pub candidate_count: u32,
    pub seed: u32,
    pub sigma: f32,
    pub spacing: f32,
    pub center: [f32; 2],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateScoreResponse {
    pub elapsed_ms: f64,
    pub gpu_device: String,
    pub candidates: Vec<CandidateScore>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateScore {
    pub index: u32,
    pub score: f32,
    pub feasible: bool,
    pub crossings_estimate: u32,
    pub length_estimate: f32,
    pub positions: Vec<[f32; 2]>,
}

fn storage_buffer(device: &Device, label: &str, bytes: &[u8]) -> Buffer {
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: bytes,
        usage: BufferUsages::STORAGE,
    })
}

pub struct GpuEngine {
    _device: Device,
    _queue: Queue,
    pub adapter_info: AdapterInfo,
    score_pipeline: ComputePipeline,
    _instance: Instance,
}

impl GpuEngine {
    pub async fn initialize() -> Result<Self, String> {
        let instance = Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                force_fallback_adapter: false,
                compatible_surface: None,
                ..Default::default()
            })
            .await
            .map_err(|error| format!("No hardware GPU adapter is available: {error}"))?;
        let adapter_info = adapter.get_info();
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor::default())
            .await
            .map_err(|error| format!("Unable to create the GPU compute device: {error}"))?;
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("algorithm-b-candidate-score"),
            source: wgpu::ShaderSource::Wgsl(B_SCORE_SHADER.into()),
        });
        let score_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("algorithm-b-candidate-score-pipeline"),
            layout: None,
            module: &shader,
            entry_point: Some("score_main"),
            compilation_options: Default::default(),
            cache: None,
        });
        Ok(Self {
            _device: device,
            _queue: queue,
            adapter_info,
            score_pipeline,
            _instance: instance,
        })
    }

    pub fn score_candidates(
        &self,
        request: CandidateScoreRequest,
    ) -> Result<CandidateScoreResponse, String> {
        validate_candidate_request(&request)?;
        let started = Instant::now();
        let nodes: Vec<NodeData> = request
            .node_rects
            .iter()
            .map(|rect| NodeData { rect: *rect })
            .collect();
        let members: Vec<u32> = request
            .group_members
            .iter()
            .map(|member| u32::from(*member))
            .collect();
        let edges: Vec<u32> = request
            .edge_pairs
            .iter()
            .flat_map(|pair| pair.iter().copied())
            .collect();
        let params = Params {
            node_count: nodes.len() as u32,
            edge_count: request.edge_pairs.len() as u32,
            candidate_count: request.candidate_count,
            seed: request.seed,
            sigma: request.sigma,
            spacing: request.spacing,
            center: request.center,
        };
        let nodes_buffer = storage_buffer(
            &self._device,
            "algorithm-b-nodes",
            bytemuck::cast_slice(&nodes),
        );
        let members_buffer = storage_buffer(
            &self._device,
            "algorithm-b-group-members",
            bytemuck::cast_slice(&members),
        );
        let edges_buffer = storage_buffer(
            &self._device,
            "algorithm-b-edge-pairs",
            bytemuck::cast_slice(&edges),
        );
        let params_buffer = self
            ._device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("algorithm-b-params"),
                contents: bytemuck::bytes_of(&params),
                usage: BufferUsages::UNIFORM,
            });
        let output_size =
            std::mem::size_of::<ScoreRecord>() as u64 * u64::from(request.candidate_count);
        let output_buffer = self._device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("algorithm-b-scores"),
            size: output_size,
            usage: BufferUsages::STORAGE | BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let bind_group = self._device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("algorithm-b-candidate-score-bind-group"),
            layout: &self.score_pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: nodes_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: members_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: edges_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: params_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: output_buffer.as_entire_binding(),
                },
            ],
        });
        let staging = self._device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("algorithm-b-score-readback"),
            size: output_size,
            usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self
            ._device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("algorithm-b-score-encoder"),
            });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("algorithm-b-candidate-score"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.score_pipeline);
            pass.set_bind_group(0, &bind_group, &[]);
            pass.dispatch_workgroups(request.candidate_count.div_ceil(64), 1, 1);
        }
        encoder.copy_buffer_to_buffer(&output_buffer, 0, &staging, 0, output_size);
        let submission = self._queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        staging
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |result| {
                let _ = tx.send(result);
            });
        self._device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(submission),
                timeout: Some(Duration::from_secs(30)),
            })
            .map_err(|error| format!("GPU candidate scoring timed out: {error}"))?;
        rx.recv()
            .map_err(|error| format!("GPU score readback callback failed: {error}"))?
            .map_err(|error| format!("GPU score readback failed: {error}"))?;
        let mapped = staging
            .slice(..)
            .get_mapped_range()
            .map_err(|error| format!("Unable to read GPU scores: {error}"))?;
        let records: &[ScoreRecord] = bytemuck::cast_slice(&mapped);
        let candidates = records
            .iter()
            .enumerate()
            .map(|(index, record)| CandidateScore {
                index: index as u32,
                score: record.values[0],
                feasible: record.values[1] > 0.5,
                crossings_estimate: record.values[2].round().max(0.0) as u32,
                length_estimate: record.values[3],
                positions: request
                    .node_rects
                    .iter()
                    .enumerate()
                    .map(|(node_index, rect)| {
                        candidate_position(
                            rect,
                            index as u32,
                            node_index as u32,
                            request.seed,
                            request.sigma,
                            request.center,
                        )
                    })
                    .collect(),
            })
            .collect();
        drop(mapped);
        staging.unmap();
        Ok(CandidateScoreResponse {
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            gpu_device: self.adapter_info.name.clone(),
            candidates,
        })
    }
}

fn hash32(mut value: u32) -> u32 {
    value ^= value >> 16;
    value = value.wrapping_mul(0x7feb352d);
    value ^= value >> 15;
    value = value.wrapping_mul(0x846ca68b);
    value ^ (value >> 16)
}

fn random01(seed: u32, candidate: u32, node: u32, channel: u32) -> f32 {
    let value = seed
        .wrapping_add(candidate.wrapping_mul(747_796_405))
        .wrapping_add(node.wrapping_mul(2_891_336_453))
        .wrapping_add(channel.wrapping_mul(277_803_737));
    hash32(value) as f32 / u32::MAX as f32
}

fn candidate_position(
    rect: &[f32; 4],
    candidate: u32,
    node: u32,
    seed: u32,
    sigma: f32,
    center: [f32; 2],
) -> [f32; 2] {
    if candidate == 0 {
        return [rect[0], rect[1]];
    }
    let sx = 0.45 + random01(seed, candidate, 64, 3) * 1.10;
    let sy = 0.45 + random01(seed, candidate, 64, 4) * 1.10;
    [
        center[0]
            + (rect[0] - center[0]) * sx
            + (random01(seed, candidate, node, 1) * 2.0 - 1.0) * sigma,
        center[1]
            + (rect[1] - center[1]) * sy
            + (random01(seed, candidate, node, 2) * 2.0 - 1.0) * sigma,
    ]
}

fn validate_candidate_request(request: &CandidateScoreRequest) -> Result<(), String> {
    if request.node_rects.is_empty() || request.node_rects.len() > 64 {
        return Err("GPU B accepts 1 to 64 Nodes.".into());
    }
    if request.node_rects.len() != request.group_members.len() {
        return Err("groupMembers must match nodeRects length.".into());
    }
    if request.edge_pairs.len() > 256 {
        return Err("GPU B accepts no more than 256 route edges.".into());
    }
    if !(1..=2048).contains(&request.candidate_count) {
        return Err("candidateCount must be between 1 and 2048.".into());
    }
    if !request.sigma.is_finite()
        || request.sigma < 0.0
        || !request.spacing.is_finite()
        || request.spacing <= 0.0
        || !request.center.iter().all(|v| v.is_finite())
    {
        return Err("GPU scoring parameters must be finite and spacing positive.".into());
    }
    if request
        .node_rects
        .iter()
        .any(|rect| !rect.iter().all(|value| value.is_finite()) || rect[2] <= 0.0 || rect[3] <= 0.0)
    {
        return Err(
            "Node rectangles must contain finite positions and positive dimensions.".into(),
        );
    }
    if request.edge_pairs.iter().any(|pair| {
        pair[0] as usize >= request.node_rects.len() || pair[1] as usize >= request.node_rects.len()
    }) {
        return Err("Edge pair references an unknown Node index.".into());
    }
    Ok(())
}
