pub mod contract;
pub mod geometry;
pub mod gpu;
pub mod graph;
pub mod layout;
pub mod router;

use contract::LayoutRequest;
use gpu::{CandidateScoreRequest, GpuEngine};
use napi::{Error, Result, Status};
use napi_derive::napi;

#[napi]
pub struct AlgorithmBEngine {
    gpu: GpuEngine,
}

#[napi]
impl AlgorithmBEngine {
    #[napi(constructor)]
    pub fn new() -> Result<Self> {
        let gpu = pollster::block_on(GpuEngine::initialize())
            .map_err(|message| Error::new(Status::GenericFailure, message))?;
        Ok(Self { gpu })
    }

    #[napi(getter)]
    pub fn gpu_device(&self) -> String {
        format!(
            "{} ({:?})",
            self.gpu.adapter_info.name, self.gpu.adapter_info.backend
        )
    }

    #[napi]
    pub fn layout_json(&self, request_json: String) -> Result<String> {
        let request: LayoutRequest = serde_json::from_str(&request_json)
            .map_err(|error| Error::new(Status::InvalidArg, error.to_string()))?;
        request
            .validate()
            .map_err(|message| Error::new(Status::InvalidArg, message))?;
        let response = layout::layout(request, &self.gpu)
            .map_err(|message| Error::new(Status::GenericFailure, message))?;
        serde_json::to_string(&response)
            .map_err(|error| Error::new(Status::GenericFailure, error.to_string()))
    }

    #[napi]
    pub fn score_candidates_json(&self, request_json: String) -> Result<String> {
        let request: CandidateScoreRequest = serde_json::from_str(&request_json)
            .map_err(|error| Error::new(Status::InvalidArg, error.to_string()))?;
        let response = self
            .gpu
            .score_candidates(request)
            .map_err(|message| Error::new(Status::InvalidArg, message))?;
        serde_json::to_string(&response)
            .map_err(|error| Error::new(Status::GenericFailure, error.to_string()))
    }
}
