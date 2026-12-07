mod contract;
mod geometry;
mod gpu;
mod graph;
mod jobs;
mod layout;
mod router;

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use contract::LayoutRequest;
use serde::Serialize;
use std::{env, net::SocketAddr, path::PathBuf, sync::Arc};

#[derive(Clone)]
struct AppState {
    build_version: &'static str,
    gpu: Option<Arc<gpu::GpuEngine>>,
    gpu_error: Option<String>,
    jobs: Option<jobs::JobCache>,
}

#[derive(Serialize)]
struct HealthResponse {
    service: &'static str,
    build_version: &'static str,
    algorithm: &'static str,
    ready: bool,
    gpu_device: Option<String>,
    gpu_error: Option<String>,
}

async fn health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        service: "021-algorithm-b-backend",
        build_version: state.build_version,
        algorithm: "B",
        ready: state.gpu.is_some() && state.jobs.is_some(),
        gpu_device: state
            .gpu
            .as_ref()
            .map(|gpu| format!("{} ({:?})", gpu.adapter_info.name, gpu.adapter_info.backend)),
        gpu_error: state.gpu_error.clone(),
    })
}

async fn layout(
    State(state): State<Arc<AppState>>,
    Json(request): Json<LayoutRequest>,
) -> Result<(StatusCode, Json<jobs::JobSnapshot>), (StatusCode, String)> {
    request
        .validate()
        .map_err(|message| (StatusCode::BAD_REQUEST, message))?;
    let jobs = state.jobs.as_ref().ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            state
                .gpu_error
                .clone()
                .unwrap_or_else(|| "Hardware GPU is unavailable.".into()),
        )
    })?;
    let snapshot = jobs
        .submit(request)
        .await
        .map_err(|message| (StatusCode::SERVICE_UNAVAILABLE, message))?;
    let status = if snapshot.cache_hit {
        StatusCode::OK
    } else {
        StatusCode::ACCEPTED
    };
    Ok((status, Json(snapshot)))
}

async fn layout_status(
    State(state): State<Arc<AppState>>,
    Path(hash): Path<String>,
) -> Result<Json<jobs::JobSnapshot>, (StatusCode, String)> {
    let jobs = state.jobs.as_ref().ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            state
                .gpu_error
                .clone()
                .unwrap_or_else(|| "Hardware GPU is unavailable.".into()),
        )
    })?;
    jobs.get(&hash)
        .await
        .map_err(|message| (StatusCode::INTERNAL_SERVER_ERROR, message))?
        .map(Json)
        .ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!("Algorithm B layout job '{hash}' was not found."),
            )
        })
}

async fn score_candidates(
    State(state): State<Arc<AppState>>,
    Json(request): Json<gpu::CandidateScoreRequest>,
) -> Result<Json<gpu::CandidateScoreResponse>, (StatusCode, String)> {
    let engine = state.gpu.clone().ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            state
                .gpu_error
                .clone()
                .unwrap_or_else(|| "Hardware GPU is unavailable.".into()),
        )
    })?;
    tokio::task::spawn_blocking(move || engine.score_candidates(request))
        .await
        .map_err(|error| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("GPU worker failed: {error}"),
            )
        })?
        .map(Json)
        .map_err(|error| (StatusCode::UNPROCESSABLE_ENTITY, error))
}

#[tokio::main]
async fn main() {
    let port = env::var("ALGORITHM_B_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(3022);
    let (gpu, mut gpu_error) = match gpu::GpuEngine::initialize().await {
        Ok(gpu) => (Some(Arc::new(gpu)), None),
        Err(error) => {
            eprintln!("Algorithm B backend GPU is unavailable: {error}");
            (None, Some(error))
        }
    };
    let cache_root = env::var_os("ALGORITHM_B_CACHE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data/layout-cache"));
    let jobs = match gpu.clone() {
        Some(engine) => match jobs::JobCache::start(cache_root, engine).await {
            Ok(jobs) => Some(jobs),
            Err(error) => {
                eprintln!("Algorithm B disk cache unavailable: {error}");
                gpu_error = Some(format!("Algorithm B disk cache unavailable: {error}"));
                None
            }
        },
        None => None,
    };
    let state = Arc::new(AppState {
        build_version: env!("CARGO_PKG_VERSION"),
        gpu,
        gpu_error,
        jobs,
    });
    let app = Router::new()
        .route("/health", get(health))
        .route("/v1/algorithm-b/score-candidates", post(score_candidates))
        .route("/v1/algorithm-b/layout", post(layout))
        .route("/v1/algorithm-b/layout/{hash}", get(layout_status))
        .with_state(state);
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .expect("failed to bind Algorithm B backend listener");
    println!("Algorithm B Rust backend listening on http://{address}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("Algorithm B backend stopped unexpectedly");
}
