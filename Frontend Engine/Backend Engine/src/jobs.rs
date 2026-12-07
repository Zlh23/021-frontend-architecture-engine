use crate::{
    contract::{LayoutRequest, LayoutResponse},
    gpu::GpuEngine,
    layout,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::Arc,
};
use tokio::{
    fs,
    sync::{Mutex, mpsc},
};

const CACHE_FORMAT: &str = "algorithm-b-rust-job-v1";
const ALGORITHM_CACHE_VERSION: &str = "algorithm-b-joint-push-v3";
const MAX_QUEUED_JOBS: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobRecord {
    hash: String,
    status: String,
    request: LayoutRequest,
    #[serde(default)]
    result: Option<LayoutResponse>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    pub hash: String,
    pub status: String,
    pub cache_hit: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<LayoutResponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct JobCache {
    root: PathBuf,
    records: Arc<Mutex<HashMap<String, JobRecord>>>,
    queue: mpsc::Sender<String>,
}

impl JobCache {
    pub async fn start(root: PathBuf, gpu: Arc<GpuEngine>) -> Result<Self, String> {
        let jobs_dir = root.join("jobs");
        fs::create_dir_all(&jobs_dir)
            .await
            .map_err(|error| format!("cannot create Algorithm B cache directory: {error}"))?;
        let mut records = HashMap::new();
        let mut pending = Vec::new();
        let mut entries = fs::read_dir(&jobs_dir)
            .await
            .map_err(|error| format!("cannot read Algorithm B cache directory: {error}"))?;
        while let Some(entry) = entries
            .next_entry()
            .await
            .map_err(|error| format!("cannot scan Algorithm B cache directory: {error}"))?
        {
            if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let Ok(bytes) = fs::read(entry.path()).await else {
                continue;
            };
            let Ok(mut record) = serde_json::from_slice::<JobRecord>(&bytes) else {
                continue;
            };
            if record.status == "queued" || record.status == "running" {
                record.status = "queued".into();
                record.error = None;
                pending.push(record.hash.clone());
                persist(&root, &record).await?;
            }
            records.insert(record.hash.clone(), record);
        }

        let (queue, receiver) = mpsc::channel(MAX_QUEUED_JOBS);
        let shared_records = Arc::new(Mutex::new(records));
        let cache = Self {
            root: root.clone(),
            records: shared_records.clone(),
            queue,
        };
        tokio::spawn(worker_loop(root, shared_records, receiver, gpu));
        for hash in pending {
            cache
                .queue
                .send(hash)
                .await
                .map_err(|error| format!("cannot resume cached Algorithm B job: {error}"))?;
        }
        Ok(cache)
    }

    pub async fn submit(&self, request: LayoutRequest) -> Result<JobSnapshot, String> {
        let hash = request_hash(&request)?;
        let mut records = self.records.lock().await;
        if let Some(record) = records.get(&hash) {
            return Ok(snapshot(record, record.status == "completed"));
        }
        if let Some(record) = load_record(&self.root, &hash).await? {
            records.insert(hash.clone(), record.clone());
            return Ok(snapshot(&record, record.status == "completed"));
        }

        let record = JobRecord {
            hash: hash.clone(),
            status: "queued".into(),
            request,
            result: None,
            error: None,
        };
        persist(&self.root, &record).await?;
        records.insert(hash.clone(), record.clone());
        if self.queue.try_send(hash.clone()).is_err() {
            records.remove(&hash);
            let _ = fs::remove_file(job_path(&self.root, &hash)).await;
            return Err(
                "Algorithm B background queue is full; retry after a queued layout completes."
                    .into(),
            );
        }
        Ok(snapshot(&record, false))
    }

    pub async fn get(&self, hash: &str) -> Result<Option<JobSnapshot>, String> {
        if !is_sha256(hash) {
            return Ok(None);
        }
        let mut records = self.records.lock().await;
        if let Some(record) = records.get(hash) {
            return Ok(Some(snapshot(record, record.status == "completed")));
        }
        let Some(record) = load_record(&self.root, hash).await? else {
            return Ok(None);
        };
        let completed = record.status == "completed";
        let view = snapshot(&record, completed);
        records.insert(hash.to_string(), record);
        Ok(Some(view))
    }
}

fn snapshot(record: &JobRecord, cache_hit: bool) -> JobSnapshot {
    JobSnapshot {
        hash: record.hash.clone(),
        status: record.status.clone(),
        cache_hit,
        result: record.result.clone(),
        error: record.error.clone(),
    }
}

async fn worker_loop(
    root: PathBuf,
    records: Arc<Mutex<HashMap<String, JobRecord>>>,
    mut queue: mpsc::Receiver<String>,
    gpu: Arc<GpuEngine>,
) {
    while let Some(hash) = queue.recv().await {
        let request = {
            let mut records = records.lock().await;
            let Some(record) = records.get_mut(&hash) else {
                continue;
            };
            record.status = "running".into();
            record.error = None;
            let request = record.request.clone();
            if let Err(error) = persist(&root, record).await {
                record.status = "failed".into();
                record.error = Some(error);
                continue;
            }
            request
        };
        let engine = gpu.clone();
        let computed = tokio::task::spawn_blocking(move || layout::layout(request, &engine)).await;
        let mut records = records.lock().await;
        let Some(record) = records.get_mut(&hash) else {
            continue;
        };
        match computed {
            Ok(Ok(result)) => {
                record.status = "completed".into();
                record.result = Some(result);
                record.error = None;
            }
            Ok(Err(error)) => {
                record.status = "failed".into();
                record.result = None;
                record.error = Some(error);
            }
            Err(error) => {
                record.status = "failed".into();
                record.result = None;
                record.error = Some(format!("Algorithm B worker failed: {error}"));
            }
        }
        if let Err(error) = persist(&root, record).await {
            record.status = "failed".into();
            record.result = None;
            record.error = Some(format!(
                "layout finished but cache persistence failed: {error}"
            ));
        }
    }
}

fn canonical_json(value: &serde_json::Value, output: &mut String) -> Result<(), String> {
    match value {
        serde_json::Value::Object(object) => {
            output.push('{');
            let sorted: BTreeMap<_, _> = object.iter().collect();
            for (index, (key, value)) in sorted.into_iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                output.push_str(&serde_json::to_string(key).map_err(|error| error.to_string())?);
                output.push(':');
                canonical_json(value, output)?;
            }
            output.push('}');
        }
        serde_json::Value::Array(items) => {
            output.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                canonical_json(item, output)?;
            }
            output.push(']');
        }
        scalar => {
            output.push_str(&serde_json::to_string(scalar).map_err(|error| error.to_string())?)
        }
    }
    Ok(())
}

fn request_hash(request: &LayoutRequest) -> Result<String, String> {
    let value = serde_json::to_value(request)
        .map_err(|error| format!("cannot serialize layout request: {error}"))?;
    let mut canonical = String::new();
    canonical_json(&value, &mut canonical)?;
    let mut digest = Sha256::new();
    digest.update(CACHE_FORMAT.as_bytes());
    digest.update([0]);
    digest.update(ALGORITHM_CACHE_VERSION.as_bytes());
    digest.update([0]);
    digest.update(canonical.as_bytes());
    Ok(format!("{:x}", digest.finalize()))
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn job_path(root: &PathBuf, hash: &str) -> PathBuf {
    root.join("jobs").join(format!("{hash}.json"))
}

async fn load_record(root: &PathBuf, hash: &str) -> Result<Option<JobRecord>, String> {
    let path = job_path(root, hash);
    match fs::read(path).await {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| format!("cached Algorithm B record is invalid: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("cannot read Algorithm B cache record: {error}")),
    }
}

async fn persist(root: &PathBuf, record: &JobRecord) -> Result<(), String> {
    let path = job_path(root, &record.hash);
    let temporary = root
        .join("jobs")
        .join(format!(".{}.{}.tmp", record.hash, std::process::id()));
    let bytes = serde_json::to_vec(record)
        .map_err(|error| format!("cannot encode Algorithm B cache record: {error}"))?;
    fs::write(&temporary, bytes)
        .await
        .map_err(|error| format!("cannot write Algorithm B cache record: {error}"))?;
    fs::rename(&temporary, &path)
        .await
        .map_err(|error| format!("cannot atomically save Algorithm B cache record: {error}"))
}
