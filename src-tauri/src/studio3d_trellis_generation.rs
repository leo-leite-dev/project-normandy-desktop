use super::studio3d_trellis::GPU_TARGET;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const PROGRESS_EVENT: &str = "normandy:studio3d-trellis-generation-progress";
const COMPLETED_EVENT: &str = "normandy:studio3d-trellis-generation-completed";
const FAILED_EVENT: &str = "normandy:studio3d-trellis-generation-failed";
const DEFAULT_TIMEOUT_SECONDS: u64 = 90 * 60;
const MIN_TIMEOUT_SECONDS: u64 = 60;
const MAX_TIMEOUT_SECONDS: u64 = 6 * 60 * 60;
const MAX_REFERENCE_BYTES: usize = 5 * 1024 * 1024;
const MAX_GLB_BYTES: u64 = 128 * 1024 * 1024;
const MAX_REFINEMENT_PLY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_REFINEMENT_SOURCE_DIRECTORIES: usize = 1_000;
const MAX_REFINEMENT_SOURCE_RESULTS: usize = 50;
const MAX_LOG_BYTES: u64 = 16 * 1024 * 1024;
const MAX_LOG_LINE_BYTES: usize = 16 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(100);
const TERMINAL_LIMIT: usize = 20;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum GenerationMode {
    #[default]
    Full,
    GeometryOnly,
}

fn parse_generation_mode(value: Option<&str>) -> Result<GenerationMode, String> {
    match value {
        None | Some("full") => Ok(GenerationMode::Full),
        Some("geometry_only") => Ok(GenerationMode::GeometryOnly),
        Some(_) => Err("O modo de geração TRELLIS precisa ser full ou geometry_only.".into()),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GenerationParameters {
    resolution: u32,
    seed: u32,
    steps: u32,
    gpu_index: u32,
    require_gpu: bool,
    cpu_fallback_allowed: bool,
    texture_format: String,
    texture_enabled: bool,
}

impl GenerationParameters {
    fn from_runtime(
        configuration: &super::studio3d_trellis::ValidatedGenerationConfig,
        generation_mode: GenerationMode,
    ) -> Self {
        Self {
            resolution: configuration.resolution,
            seed: configuration.seed,
            steps: configuration.steps,
            gpu_index: configuration.gpu_index,
            require_gpu: configuration.require_gpu,
            cpu_fallback_allowed: configuration.cpu_fallback_allowed,
            texture_format: configuration.texture_format.clone(),
            texture_enabled: generation_mode == GenerationMode::Full,
        }
    }

    fn matches_mode(&self, generation_mode: GenerationMode) -> bool {
        self.resolution == 512
            && self.seed == 42
            && self.steps == 12
            && self.gpu_index == 0
            && self.require_gpu
            && !self.cpu_fallback_allowed
            && self.texture_format == "WebP"
            && self.texture_enabled == (generation_mode == GenerationMode::Full)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GenerationProvenance {
    engine: String,
    runtime_version: String,
    backend: String,
    gpu: String,
    generation_mode: GenerationMode,
    reference_asset_id: String,
    reference_sha256: String,
    reference_filename: String,
    reference_mime: String,
    parameters: GenerationParameters,
    result_origin: String,
}

impl GenerationProvenance {
    fn matches_record(&self, record: &OperationRecord) -> bool {
        self.engine == "trellis.cpp"
            && self.runtime_version == "trellis.cpp v0.8.1"
            && self.backend == "Vulkan"
            && self.gpu == GPU_TARGET
            && self.generation_mode == record.generation_mode
            && self.reference_asset_id == record.reference_asset_id
            && self.reference_sha256 == record.reference_asset_id
            && !self.reference_filename.is_empty()
            && self.reference_filename.len() <= 180
            && !self
                .reference_filename
                .chars()
                .any(|character| character.is_control() || matches!(character, '/' | '\\'))
            && input_extension(&self.reference_mime).is_ok()
            && self.parameters.matches_mode(record.generation_mode)
            && self.result_origin == "local_staging"
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum FailureKind {
    InvalidRuntime,
    InvalidInput,
    GpuUnavailable,
    GpuFailure,
    NumericalInstability,
    ProcessFailure,
    InvalidGlb,
    Cancelled,
    Timeout,
    Interrupted,
    Internal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProgressEvent {
    operation_id: String,
    stage: String,
    message: String,
    completed: Option<u32>,
    total: Option<u32>,
    logs_directory: String,
    #[serde(default)]
    generation_mode: GenerationMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompletedEvent {
    operation_id: String,
    reference_asset_id: String,
    output_path: String,
    logs_directory: String,
    runtime_version: String,
    backend: String,
    gpu: String,
    sha256: String,
    vertices: u64,
    triangles: u64,
    elapsed_seconds: u64,
    #[serde(default)]
    generation_mode: GenerationMode,
    #[serde(default)]
    result_label: String,
    #[serde(default)]
    provenance: Option<GenerationProvenance>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FailedEvent {
    operation_id: String,
    reference_asset_id: String,
    logs_directory: String,
    kind: FailureKind,
    error: String,
    cancelled: bool,
    timed_out: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", content = "result", rename_all = "camelCase")]
pub(super) enum GenerationSnapshot {
    Running(ProgressEvent),
    Completed(CompletedEvent),
    Failed(FailedEvent),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OperationRecord {
    schema_version: u32,
    operation_id: String,
    reference_asset_id: String,
    timeout_seconds: u64,
    #[serde(default)]
    generation_mode: GenerationMode,
    #[serde(default)]
    provenance: Option<GenerationProvenance>,
    snapshot: GenerationSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GeometryRefinementSourceSummary {
    pub(super) source_operation_id: String,
    pub(super) reference_asset_id: String,
    pub(super) reference_filename: String,
    pub(super) generation_mode: GenerationMode,
    pub(super) generation_resolution: u32,
    pub(super) source_glb_sha256: String,
    pub(super) source_glb_bytes: u64,
    pub(super) source_vertices: u64,
    pub(super) source_triangles: u64,
    pub(super) source_ply_bytes: u64,
    pub(super) completed_at: u64,
}

#[derive(Debug, Clone)]
pub(super) struct ResolvedGeometryRefinementSource {
    pub(super) summary: GeometryRefinementSourceSummary,
    pub(super) generation_directory: PathBuf,
    pub(super) glb_path: PathBuf,
    pub(super) ply_path: PathBuf,
    pub(super) provenance: serde_json::Value,
}

struct ActiveGeneration {
    operation_id: String,
    cancelled: Arc<AtomicBool>,
    progress: Arc<Mutex<ProgressEvent>>,
    generation_mode: GenerationMode,
}

#[derive(Default, Clone)]
pub(super) struct TrellisGenerationState {
    active: Arc<Mutex<Option<ActiveGeneration>>>,
    terminal: Arc<Mutex<HashMap<String, GenerationSnapshot>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum OutputStream {
    Stdout,
    Stderr,
}

#[derive(Debug)]
pub(super) enum ProcessMessage {
    Line(OutputStream, String),
    LogFailure(String),
}

#[derive(Debug)]
pub(super) struct ProcessFailure {
    pub(super) kind: FailureKind,
    pub(super) message: String,
    pub(super) cancelled: bool,
    pub(super) timed_out: bool,
}

pub(super) struct ManagedChild {
    pub(super) child: Child,
    job_handle: isize,
    finished: bool,
}

impl ManagedChild {
    fn attach(child: Child) -> Result<Self, (Child, String)> {
        Self::attach_named(child, "TRELLIS.2")
    }

    pub(super) fn attach_named(child: Child, process_name: &str) -> Result<Self, (Child, String)> {
        match super::assign_kill_on_close_job(&child, process_name) {
            Ok(job_handle) => Ok(Self {
                child,
                job_handle,
                finished: false,
            }),
            Err(error) => Err((child, error)),
        }
    }

    pub(super) fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    pub(super) fn terminate_and_wait(&mut self) {
        if self.finished {
            return;
        }
        if self.job_handle != 0 {
            super::close_job_handle(&mut self.job_handle);
        } else {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        self.finished = true;
    }

    pub(super) fn finish(&mut self) {
        if self.job_handle != 0 {
            super::close_job_handle(&mut self.job_handle);
        }
        self.finished = true;
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        self.terminate_and_wait();
    }
}

#[derive(Default)]
struct RuntimeLogState {
    selected_gpu: bool,
    stage: String,
    tail: Vec<String>,
}

pub(super) fn safe_operation_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            matches!(index, 8 | 13 | 18 | 23) && byte == b'-'
                || !matches!(index, 8 | 13 | 18 | 23) && byte.is_ascii_hexdigit()
        })
}

fn timeout_for_request(value: Option<u64>) -> Result<u64, String> {
    let seconds = value.unwrap_or(DEFAULT_TIMEOUT_SECONDS);
    if !(MIN_TIMEOUT_SECONDS..=MAX_TIMEOUT_SECONDS).contains(&seconds) {
        return Err(format!(
            "O timeout TRELLIS deve estar entre {MIN_TIMEOUT_SECONDS} e {MAX_TIMEOUT_SECONDS} segundos."
        ));
    }
    Ok(seconds)
}

fn reserve_generation(
    state: &TrellisGenerationState,
    operation_id: &str,
    cancelled: Arc<AtomicBool>,
    generation_mode: GenerationMode,
) -> Result<(), String> {
    let mut active = state
        .active
        .lock()
        .map_err(|_| "O controle de geração TRELLIS está indisponível.".to_string())?;
    if active.is_some() {
        return Err("Já existe uma geração TRELLIS em andamento; aguarde ou cancele antes de iniciar outra.".into());
    }
    *active = Some(ActiveGeneration {
        operation_id: operation_id.into(),
        cancelled,
        progress: Arc::new(Mutex::new(ProgressEvent {
            operation_id: operation_id.into(),
            stage: "queued".into(),
            message: "Geração TRELLIS aceita e aguardando validação local.".into(),
            completed: None,
            total: None,
            logs_directory: String::new(),
            generation_mode,
        })),
        generation_mode,
    });
    Ok(())
}

fn staging_root(app_local_data: &Path) -> Result<PathBuf, String> {
    super::studio3d_trellis::validate_directory_chain(app_local_data)?;
    let studio = app_local_data.join("studio3d");
    ensure_directory(&studio)?;
    let engine = studio.join("trellis");
    ensure_directory(&engine)?;
    let staging = engine.join("generation-staging");
    ensure_directory(&staging)?;
    Ok(staging)
}

fn staging_source_roots(app_local_data: &Path) -> Result<Vec<PathBuf>, String> {
    let mut roots = vec![staging_root(app_local_data)?];
    if app_local_data.file_name().and_then(|name| name.to_str()) == Some("com.normandy.desktop") {
        if let Some(local_data_parent) = app_local_data.parent() {
            let legacy_root = local_data_parent
                .join("com.normandy.desktop.3d")
                .join("studio3d")
                .join("trellis")
                .join("generation-staging");
            if let Ok(metadata) = fs::symlink_metadata(&legacy_root) {
                if metadata.is_dir() && !metadata.file_type().is_symlink() {
                    super::studio3d_trellis::validate_directory_chain(&legacy_root)?;
                    roots.push(legacy_root);
                }
            }
        }
    }
    Ok(roots)
}

pub(super) fn refinement_staging_root(app_local_data: &Path) -> Result<PathBuf, String> {
    super::studio3d_trellis::validate_directory_chain(app_local_data)?;
    let studio = app_local_data.join("studio3d");
    ensure_directory(&studio)?;
    let engine = studio.join("trellis");
    ensure_directory(&engine)?;
    let staging = engine.join("refinement-staging");
    ensure_directory(&staging)?;
    Ok(staging)
}

fn ensure_directory(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(()),
        Ok(_) => Err(format!(
            "O diretório de staging TRELLIS não é seguro: {}.",
            path.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(path)
                .map_err(|_| format!("Não foi possível criar o diretório {}.", path.display()))?;
            let metadata = fs::symlink_metadata(path).map_err(|_| {
                "Não foi possível validar o staging TRELLIS recém-criado.".to_string()
            })?;
            if metadata.is_dir() && !metadata.file_type().is_symlink() {
                Ok(())
            } else {
                Err(
                    "O diretório de staging TRELLIS foi substituído por um caminho inseguro."
                        .into(),
                )
            }
        }
        Err(_) => Err(format!(
            "Não foi possível validar o diretório {}.",
            path.display()
        )),
    }
}

fn create_run_directory(root: &Path, operation_id: &str) -> Result<PathBuf, String> {
    if !safe_operation_id(operation_id) {
        return Err("O identificador da geração TRELLIS é inválido.".into());
    }
    let directory = root.join(operation_id);
    fs::create_dir(&directory).map_err(|_| {
        "O staging desta operação já existe ou não pôde ser criado; nenhum arquivo foi sobrescrito.".to_string()
    })?;
    Ok(directory)
}

fn write_operation_record(directory: &Path, record: &OperationRecord) -> Result<(), String> {
    let path = directory.join("operation.json");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("O registro da operação TRELLIS não é um arquivo regular.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            return Err("Não foi possível inspecionar o registro da operação TRELLIS.".into())
        }
    }
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|_| "Não foi possível serializar o estado da geração TRELLIS.".to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
        .map_err(|_| "Não foi possível persistir o estado da geração TRELLIS.".to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Não foi possível concluir o registro da geração TRELLIS.".to_string())
}

fn input_extension(mime: &str) -> Result<&'static str, String> {
    match mime {
        "image/png" => Ok("png"),
        "image/jpeg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        _ => Err("TRELLIS aceita referências PNG, JPEG ou WebP.".into()),
    }
}

fn build_cli_command(
    runtime: &super::studio3d_trellis::ValidatedRuntime,
    input: &Path,
    output: &Path,
    staging: &Path,
    generation_mode: GenerationMode,
) -> Command {
    let config = &runtime.configuration;
    let mut command = Command::new(&runtime.executable);
    command
        .arg(input)
        .arg(output)
        .arg("--models")
        .arg(&runtime.models_directory)
        .args(["--backend", "Vulkan", "--res"])
        .arg(config.resolution.to_string())
        .args(["--seed"])
        .arg(config.seed.to_string())
        .args(["--steps"])
        .arg(config.steps.to_string())
        .arg("--require-gpu")
        .args(if generation_mode == GenerationMode::GeometryOnly {
            &["--no-texture"][..]
        } else {
            &[][..]
        })
        .arg("--verbose")
        .current_dir(staging)
        .envs(&config.process_environment)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    command
}

pub(super) fn create_log_file(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| format!("Não foi possível criar o log {}.", path.display()))
}

fn log_line(
    file: &mut File,
    written: &mut u64,
    truncated: &mut bool,
    line: &str,
    sender: &Sender<ProcessMessage>,
) {
    if *written < MAX_LOG_BYTES {
        let bytes = line.as_bytes();
        let remaining = (MAX_LOG_BYTES - *written) as usize;
        let count = bytes.len().min(remaining);
        let mut chunk = bytes[..count].to_vec();
        if count < bytes.len() {
            *truncated = true;
        }
        chunk.push(b'\n');
        if file.write_all(&chunk).is_err() {
            let _ = sender.send(ProcessMessage::LogFailure(
                "Falha ao gravar os logs locais do processo TRELLIS.".into(),
            ));
        } else {
            *written = written.saturating_add(chunk.len() as u64);
        }
    } else if !*truncated {
        *truncated = true;
        let _ = sender.send(ProcessMessage::Line(
            OutputStream::Stderr,
            "Limite de log atingido; a saída seguinte foi drenada sem persistência.".into(),
        ));
    }
}

pub(super) fn capture_output<R: Read + Send + 'static>(
    stream: R,
    stream_name: OutputStream,
    mut log: File,
    sender: Sender<ProcessMessage>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut chunk = [0_u8; 4096];
        let mut pending = Vec::new();
        let mut truncated_line = false;
        let mut written = 0_u64;
        let mut truncated_log = false;
        loop {
            let count = match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => count,
            };
            for byte in &chunk[..count] {
                if matches!(*byte, b'\n' | b'\r') {
                    if !pending.is_empty() || truncated_line {
                        let suffix = if truncated_line {
                            " …[linha truncada]"
                        } else {
                            ""
                        };
                        let mut line = String::from_utf8_lossy(&pending).trim().to_string();
                        line.push_str(suffix);
                        log_line(&mut log, &mut written, &mut truncated_log, &line, &sender);
                        if sender
                            .send(ProcessMessage::Line(stream_name, line))
                            .is_err()
                        {
                            return;
                        }
                        pending.clear();
                        truncated_line = false;
                    }
                } else if pending.len() < MAX_LOG_LINE_BYTES {
                    pending.push(*byte);
                } else {
                    truncated_line = true;
                }
            }
        }
        if !pending.is_empty() || truncated_line {
            let suffix = if truncated_line {
                " …[linha truncada]"
            } else {
                ""
            };
            let mut line = String::from_utf8_lossy(&pending).trim().to_string();
            line.push_str(suffix);
            log_line(&mut log, &mut written, &mut truncated_log, &line, &sender);
            let _ = sender.send(ProcessMessage::Line(stream_name, line));
        }
        let _ = log.sync_all();
    })
}

fn non_finite_diagnostic(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let mut remainder = lower.as_str();
    while let Some(position) = remainder.find("nan/inf=") {
        let after = &remainder[position + "nan/inf=".len()..];
        let digits = after
            .chars()
            .take_while(|character| character.is_ascii_digit())
            .collect::<String>();
        if digits.parse::<u64>().map_or(true, |count| count > 0) {
            return true;
        }
        remainder = &after[digits.len()..];
    }
    lower.contains("non-finite")
        || lower.contains("nonfinite")
        || remainder
            .split(|character: char| {
                !character.is_ascii_alphanumeric() && !matches!(character, '+' | '-')
            })
            .any(|token| matches!(token, "nan" | "inf" | "+inf" | "-inf" | "infinity"))
}

fn cpu_fallback_diagnostic(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("runs on the cpu")
        || lower.contains("running on cpu")
        || lower.contains("fallback to cpu")
        || lower.contains("cpu fallback")
        || lower.contains("using cpu")
}

fn gpu_failure_diagnostic(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("vk_error_")
        || lower.contains("device lost")
        || lower.contains("out of device memory")
        || lower.contains("out of memory")
        || (lower.contains("vulkan") && lower.contains("error"))
}

fn selected_gpu(line: &str, expected_gpu: &str) -> Option<Result<(), String>> {
    let lower = line.to_ascii_lowercase();
    let marker = "[trellis] using vulkan0 --";
    let index = lower.find(marker)?;
    let selected = line[index + marker.len()..].trim();
    if selected
        .to_ascii_lowercase()
        .contains(&expected_gpu.to_ascii_lowercase())
    {
        Some(Ok(()))
    } else {
        Some(Err(format!(
            "O runtime selecionou um dispositivo Vulkan diferente do perfil validado ({selected}); nenhuma saída será aceita."
        )))
    }
}

fn progress_from_line(
    line: &str,
    current_stage: &str,
) -> Option<(String, Option<u32>, Option<u32>)> {
    let trimmed = line.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(prefix) = trimmed.strip_prefix('[') {
        if let Some((step, remainder)) = prefix.split_once(']') {
            if let Some((completed, total)) = step.split_once('/') {
                if let (Ok(completed), Ok(total)) = (completed.parse::<u32>(), total.parse::<u32>())
                {
                    let text = remainder.trim();
                    let stage = match text.to_ascii_lowercase().as_str() {
                        value if value.starts_with("preprocess") => "preprocess",
                        value if value.contains("dino") => "conditioning",
                        value if value.contains("sparse-structure") => "sparse_structure",
                        value if value.contains("shape slat") => "shape",
                        value if value.contains("texture slat") => "texture",
                        value if value.contains("write") => "export",
                        _ => "pipeline",
                    };
                    return Some((format!("{stage}: {text}"), Some(completed), Some(total)));
                }
            }
        }
    }
    if lower.contains("[flow]") {
        if let Some((completed, total)) = trimmed
            .split_whitespace()
            .find_map(|token| {
                token
                    .trim_matches(|character: char| !character.is_ascii_digit() && character != '/')
                    .split_once('/')
            })
            .and_then(|(completed, total)| {
                Some((completed.parse::<u32>().ok()?, total.parse::<u32>().ok()?))
            })
        {
            return Some((current_stage.into(), Some(completed), Some(total)));
        }
    }
    None
}

fn failure_for_line(line: &str) -> Option<ProcessFailure> {
    if non_finite_diagnostic(line) {
        return Some(ProcessFailure {
            kind: FailureKind::NumericalInstability,
            message: "O runtime TRELLIS informou valores NaN/Inf; a geração foi interrompida e o GLB não será aceito.".into(),
            cancelled: false,
            timed_out: false,
        });
    }
    if cpu_fallback_diagnostic(line) || line.to_ascii_lowercase().contains("no vulkan devices") {
        return Some(ProcessFailure {
            kind: FailureKind::GpuUnavailable,
            message: "O runtime não confirmou GPU Vulkan disponível e sem fallback para CPU; a geração foi interrompida.".into(),
            cancelled: false,
            timed_out: false,
        });
    }
    if gpu_failure_diagnostic(line) {
        return Some(ProcessFailure {
            kind: FailureKind::GpuFailure,
            message: format!(
                "Falha do backend Vulkan TRELLIS: {}",
                line.chars().take(1_000).collect::<String>()
            ),
            cancelled: false,
            timed_out: false,
        });
    }
    None
}

fn stage_directory_for_app<R: tauri::Runtime>(
    app: &AppHandle<R>,
    operation_id: &str,
) -> Result<PathBuf, String> {
    let app_local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o staging local do Estúdio 3D.".to_string())?;
    let root = staging_root(&app_local)?;
    create_run_directory(&root, operation_id)
}

fn operation_directory(app_local_data: &Path, operation_id: &str) -> PathBuf {
    app_local_data
        .join("studio3d")
        .join("trellis")
        .join("generation-staging")
        .join(operation_id)
}

fn persist_snapshot<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisGenerationState,
    directory: &Path,
    record: &mut OperationRecord,
    snapshot: GenerationSnapshot,
) -> Result<(), String> {
    record.snapshot = snapshot.clone();
    if let GenerationSnapshot::Running(progress) = &snapshot {
        write_operation_record(directory, record)?;
        if let Ok(active) = state.active.lock() {
            if let Some(current) = active
                .as_ref()
                .filter(|active| active.operation_id == record.operation_id)
            {
                if let Ok(mut latest) = current.progress.lock() {
                    *latest = progress.clone();
                }
            }
        }
        let _ = app.emit(PROGRESS_EVENT, progress.clone());
        return Ok(());
    }
    let persistence = write_operation_record(directory, record);
    publish_terminal(app, state, &record.operation_id, snapshot);
    persistence
}

fn publish_terminal<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisGenerationState,
    operation_id: &str,
    snapshot: GenerationSnapshot,
) {
    match &snapshot {
        GenerationSnapshot::Completed(completed) => {
            let _ = app.emit(COMPLETED_EVENT, completed.clone());
        }
        GenerationSnapshot::Failed(failed) => {
            let _ = app.emit(FAILED_EVENT, failed.clone());
        }
        GenerationSnapshot::Running(_) => {}
    }
    if let Ok(mut terminal) = state.terminal.lock() {
        if terminal.len() >= TERMINAL_LIMIT {
            if let Some(oldest) = terminal.keys().next().cloned() {
                terminal.remove(&oldest);
            }
        }
        terminal.insert(operation_id.into(), snapshot);
    }
    if let Ok(mut active) = state.active.lock() {
        if active
            .as_ref()
            .is_some_and(|current| current.operation_id == operation_id)
        {
            *active = None;
        }
    }
}

fn emit_progress<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisGenerationState,
    operation_id: &str,
    logs_directory: &Path,
    stage: &str,
    message: &str,
    completed: Option<u32>,
    total: Option<u32>,
) -> ProgressEvent {
    let generation_mode = state
        .active
        .lock()
        .ok()
        .and_then(|active| {
            active
                .as_ref()
                .filter(|current| current.operation_id == operation_id)
                .map(|current| current.generation_mode)
        })
        .unwrap_or_default();
    let progress = ProgressEvent {
        operation_id: operation_id.into(),
        stage: stage.into(),
        message: message.chars().take(500).collect(),
        completed,
        total,
        logs_directory: logs_directory.display().to_string(),
        generation_mode,
    };
    if let Ok(active) = state.active.lock() {
        if let Some(current) = active
            .as_ref()
            .filter(|active| active.operation_id == operation_id)
        {
            if let Ok(mut latest) = current.progress.lock() {
                *latest = progress.clone();
            }
        }
    }
    let _ = app.emit(PROGRESS_EVENT, progress.clone());
    progress
}

fn terminate_child(child: &mut ManagedChild) {
    child.terminate_and_wait();
}

fn handle_process_line<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisGenerationState,
    operation_id: &str,
    logs_directory: &Path,
    expected_gpu: &str,
    runtime_log: &mut RuntimeLogState,
    stream: OutputStream,
    line: String,
) -> Option<ProcessFailure> {
    let progress = match inspect_process_line(runtime_log, expected_gpu, stream, &line) {
        Ok(progress) => progress,
        Err(failure) => return Some(failure),
    };
    if let Some((stage, message, completed, total)) = progress {
        emit_progress(
            app,
            state,
            operation_id,
            logs_directory,
            &stage,
            &message,
            completed,
            total,
        );
    }
    None
}

fn inspect_process_line(
    runtime_log: &mut RuntimeLogState,
    expected_gpu: &str,
    stream: OutputStream,
    line: &str,
) -> Result<Option<(String, String, Option<u32>, Option<u32>)>, ProcessFailure> {
    if let Some(failure) = failure_for_line(&line) {
        return Err(failure);
    }
    if let Some(selected) = selected_gpu(line, expected_gpu) {
        match selected {
            Ok(()) => {
                runtime_log.selected_gpu = true;
            }
            Err(message) => {
                return Err(ProcessFailure {
                    kind: FailureKind::GpuUnavailable,
                    message,
                    cancelled: false,
                    timed_out: false,
                })
            }
        }
    }
    runtime_log.tail.push(format!(
        "{}: {}",
        if stream == OutputStream::Stdout {
            "stdout"
        } else {
            "stderr"
        },
        line.chars().take(1_000).collect::<String>()
    ));
    if runtime_log.tail.len() > 12 {
        runtime_log.tail.remove(0);
    }
    if let Some((stage_message, completed, total)) = progress_from_line(&line, &runtime_log.stage) {
        if let Some((stage, _)) = stage_message.split_once(':') {
            if !stage.is_empty() && stage != runtime_log.stage {
                runtime_log.stage = stage.trim().into();
            }
        }
        let stage = if runtime_log.stage.is_empty() {
            "pipeline"
        } else {
            &runtime_log.stage
        };
        return Ok(Some((stage.into(), stage_message, completed, total)));
    }
    if selected_gpu(line, expected_gpu).is_some() {
        return Ok(Some((
            "gpu".into(),
            line.chars().take(500).collect(),
            None,
            None,
        )));
    }
    Ok(None)
}

pub(super) fn monitor_child<F>(
    child: &mut ManagedChild,
    cancelled: &AtomicBool,
    timeout: Duration,
    receiver: &Receiver<ProcessMessage>,
    on_line: &mut F,
) -> Result<ExitStatus, ProcessFailure>
where
    F: FnMut(OutputStream, String) -> Option<ProcessFailure>,
{
    let started = Instant::now();
    loop {
        loop {
            match receiver.try_recv() {
                Ok(ProcessMessage::Line(stream, line)) => {
                    if let Some(failure) = on_line(stream, line) {
                        terminate_child(child);
                        return Err(failure);
                    }
                }
                Ok(ProcessMessage::LogFailure(message)) => {
                    terminate_child(child);
                    return Err(ProcessFailure {
                        kind: FailureKind::ProcessFailure,
                        message,
                        cancelled: false,
                        timed_out: false,
                    });
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => break,
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => {
                terminate_child(child);
                return Err(ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message: format!("Não foi possível acompanhar o processo TRELLIS: {error}"),
                    cancelled: false,
                    timed_out: false,
                });
            }
        }
        if cancelled.load(Ordering::SeqCst) {
            terminate_child(child);
            return Err(ProcessFailure {
                kind: FailureKind::Cancelled,
                message: "Geração TRELLIS cancelada pelo usuário; o Asset e as versões anteriores foram preservados.".into(),
                cancelled: true,
                timed_out: false,
            });
        }
        if started.elapsed() >= timeout {
            terminate_child(child);
            return Err(ProcessFailure {
                kind: FailureKind::Timeout,
                message: format!(
                    "A geração TRELLIS excedeu o limite configurado de {} segundos; o processo foi encerrado.",
                    timeout.as_secs()
                ),
                cancelled: false,
                timed_out: true,
            });
        }
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(ProcessMessage::Line(stream, line)) => {
                if let Some(failure) = on_line(stream, line) {
                    terminate_child(child);
                    return Err(failure);
                }
            }
            Ok(ProcessMessage::LogFailure(message)) => {
                terminate_child(child);
                return Err(ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message,
                    cancelled: false,
                    timed_out: false,
                });
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => thread::sleep(POLL_INTERVAL),
        }
    }
}

fn glb_sha256(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|_| "Não foi possível ler o GLB gerado.".to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 128 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Não foi possível calcular o SHA-256 do GLB.".to_string())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn validate_generated_glb(
    path: &Path,
) -> Result<(super::studio3d_generation::GeometryReport, String), ProcessFailure> {
    let metadata = fs::symlink_metadata(path).map_err(|_| ProcessFailure {
        kind: FailureKind::InvalidGlb,
        message: "O runtime encerrou sem criar o GLB esperado.".into(),
        cancelled: false,
        timed_out: false,
    })?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() < 20
        || metadata.len() > MAX_GLB_BYTES
    {
        return Err(ProcessFailure {
            kind: FailureKind::InvalidGlb,
            message: "O GLB produzido está vazio, excede 128 MiB ou não é um arquivo regular."
                .into(),
            cancelled: false,
            timed_out: false,
        });
    }
    let bytes = fs::read(path).map_err(|_| ProcessFailure {
        kind: FailureKind::InvalidGlb,
        message: "Não foi possível ler o GLB gerado para validação.".into(),
        cancelled: false,
        timed_out: false,
    })?;
    let geometry =
        super::studio3d_generation::validate_glb_geometry(&bytes).map_err(|message| {
            let non_finite = message.to_ascii_lowercase().contains("não finitas");
            ProcessFailure {
                kind: if non_finite {
                    FailureKind::NumericalInstability
                } else {
                    FailureKind::InvalidGlb
                },
                message: if non_finite {
                    format!("A geometria GLB contém NaN/Inf: {message}")
                } else {
                    format!("O GLB gerado é inválido: {message}")
                },
                cancelled: false,
                timed_out: false,
            }
        })?;
    let sha256 = glb_sha256(path).map_err(|message| ProcessFailure {
        kind: FailureKind::InvalidGlb,
        message,
        cancelled: false,
        timed_out: false,
    })?;
    Ok((geometry, sha256))
}

fn remove_staged_input(path: &Path) {
    if fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
    {
        let _ = fs::remove_file(path);
    }
}

fn process_failure_snapshot(
    operation_id: &str,
    reference_asset_id: &str,
    logs_directory: &Path,
    failure: ProcessFailure,
) -> GenerationSnapshot {
    GenerationSnapshot::Failed(FailedEvent {
        operation_id: operation_id.into(),
        reference_asset_id: reference_asset_id.into(),
        logs_directory: logs_directory.display().to_string(),
        kind: failure.kind,
        error: failure.message.chars().take(2_000).collect(),
        cancelled: failure.cancelled,
        timed_out: failure.timed_out,
    })
}

fn result_label(generation_mode: GenerationMode) -> &'static str {
    match generation_mode {
        GenerationMode::Full => "Modelo completo gerado — aguardando revisão",
        GenerationMode::GeometryOnly => "Geometria gerada — aguardando revisão",
    }
}

fn run_trellis<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisGenerationState,
    directory: &Path,
    operation_id: &str,
    reference_asset_id: &str,
    reference: &super::project_assets::ProjectAssetSummary,
    reference_bytes: &[u8],
    timeout_seconds: u64,
    generation_mode: GenerationMode,
    cancelled: &AtomicBool,
) -> GenerationSnapshot {
    let logs_directory = directory.to_path_buf();
    let initial_progress = ProgressEvent {
        operation_id: operation_id.into(),
        stage: "validating_runtime".into(),
        message: "Validando hashes do runtime Vulkan e dos pesos Q4 locais…".into(),
        completed: None,
        total: None,
        logs_directory: logs_directory.display().to_string(),
        generation_mode,
    };
    let mut record = OperationRecord {
        schema_version: 1,
        operation_id: operation_id.into(),
        reference_asset_id: reference_asset_id.into(),
        timeout_seconds,
        generation_mode,
        provenance: None,
        snapshot: GenerationSnapshot::Running(initial_progress.clone()),
    };
    if let Err(error) = write_operation_record(directory, &record) {
        return process_failure_snapshot(
            operation_id,
            reference_asset_id,
            &logs_directory,
            ProcessFailure {
                kind: FailureKind::Internal,
                message: error,
                cancelled: false,
                timed_out: false,
            },
        );
    }
    let _ = emit_progress(
        app,
        state,
        operation_id,
        &logs_directory,
        "validating_runtime",
        &initial_progress.message,
        None,
        None,
    );
    if cancelled.load(Ordering::SeqCst) {
        let failure = ProcessFailure {
            kind: FailureKind::Cancelled,
            message: "Geração TRELLIS cancelada antes do início; os Assets foram preservados."
                .into(),
            cancelled: true,
            timed_out: false,
        };
        let snapshot =
            process_failure_snapshot(operation_id, reference_asset_id, &logs_directory, failure);
        let _ = persist_snapshot(app, state, directory, &mut record, snapshot.clone());
        return snapshot;
    }
    let local_data = match app.path().local_data_dir() {
        Ok(path) => path,
        Err(_) => {
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::InvalidRuntime,
                    message: "Não foi possível localizar os recursos locais do TRELLIS.".into(),
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let runtime = match super::studio3d_trellis::validated_runtime(&local_data, cancelled) {
        Ok(runtime) => runtime,
        Err(error) => {
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: if cancelled.load(Ordering::SeqCst) {
                        FailureKind::Cancelled
                    } else {
                        FailureKind::InvalidRuntime
                    },
                    message: if cancelled.load(Ordering::SeqCst) {
                        "Verificação do runtime TRELLIS cancelada pelo usuário; nenhum processo foi iniciado.".into()
                    } else {
                        error
                    },
                    cancelled: cancelled.load(Ordering::SeqCst),
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let provenance = GenerationProvenance {
        engine: "trellis.cpp".into(),
        runtime_version: runtime.version.clone(),
        backend: "Vulkan".into(),
        gpu: GPU_TARGET.into(),
        generation_mode,
        reference_asset_id: reference_asset_id.into(),
        reference_sha256: reference_asset_id.into(),
        reference_filename: reference.filename.clone(),
        reference_mime: reference.mime.clone(),
        parameters: GenerationParameters::from_runtime(&runtime.configuration, generation_mode),
        result_origin: "local_staging".into(),
    };
    record.provenance = Some(provenance.clone());
    if let Err(error) = write_operation_record(directory, &record) {
        let snapshot = process_failure_snapshot(
            operation_id,
            reference_asset_id,
            &logs_directory,
            ProcessFailure {
                kind: FailureKind::Internal,
                message: error,
                cancelled: false,
                timed_out: false,
            },
        );
        let _ = persist_snapshot(app, state, directory, &mut record, snapshot.clone());
        return snapshot;
    }
    let extension = match input_extension(&reference.mime) {
        Ok(extension) if reference_bytes.len() <= MAX_REFERENCE_BYTES => extension,
        Ok(_) => {
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::InvalidInput,
                    message: "A imagem de referência excede o limite de 5 MiB do Estúdio 3D."
                        .into(),
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
        Err(error) => {
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::InvalidInput,
                    message: error,
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let input_path = directory.join(format!("reference.{extension}"));
    let output_path = directory.join("generated.glb");
    let input_write = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&input_path)
        .and_then(|mut file| {
            file.write_all(reference_bytes)
                .and_then(|_| file.sync_all())
        });
    if input_write.is_err() {
        remove_staged_input(&input_path);
        let snapshot = process_failure_snapshot(
            operation_id,
            reference_asset_id,
            &logs_directory,
            ProcessFailure {
                kind: FailureKind::Internal,
                message:
                    "Não foi possível preparar a cópia temporária da referência no staging isolado."
                        .into(),
                cancelled: false,
                timed_out: false,
            },
        );
        let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
        return snapshot;
    }
    let stdout_log = match create_log_file(&directory.join("stdout.log")) {
        Ok(file) => file,
        Err(error) => {
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::Internal,
                    message: error,
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let stderr_log = match create_log_file(&directory.join("stderr.log")) {
        Ok(file) => file,
        Err(error) => {
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::Internal,
                    message: error,
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let mut command = build_cli_command(
        &runtime,
        &input_path,
        &output_path,
        &directory,
        generation_mode,
    );
    let child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message: format!("Não foi possível iniciar trellis-cli.exe: {error}"),
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let mut managed = match ManagedChild::attach(child) {
        Ok(managed) => managed,
        Err((mut child, error)) => {
            let _ = child.kill();
            let _ = child.wait();
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message: error,
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let stdout = match managed.child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            terminate_child(&mut managed);
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message: "Não foi possível acompanhar stdout de trellis-cli.exe.".into(),
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let stderr = match managed.child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            terminate_child(&mut managed);
            remove_staged_input(&input_path);
            let snapshot = process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message: "Não foi possível acompanhar stderr de trellis-cli.exe.".into(),
                    cancelled: false,
                    timed_out: false,
                },
            );
            let _ = persist_snapshot(app, state, &directory, &mut record, snapshot.clone());
            return snapshot;
        }
    };
    let (sender, receiver) = mpsc::channel();
    let readers = [
        capture_output(stdout, OutputStream::Stdout, stdout_log, sender.clone()),
        capture_output(stderr, OutputStream::Stderr, stderr_log, sender.clone()),
    ];
    drop(sender);
    let mut runtime_log = RuntimeLogState::default();
    let timeout = Duration::from_secs(timeout_seconds);
    let process_started = Instant::now();
    let mut on_line = |stream, line| {
        handle_process_line(
            app,
            state,
            operation_id,
            &logs_directory,
            GPU_TARGET,
            &mut runtime_log,
            stream,
            line,
        )
    };
    let monitored = monitor_child(&mut managed, cancelled, timeout, &receiver, &mut on_line);
    for reader in readers {
        let _ = reader.join();
    }
    let mut monitor_result = monitored;
    while let Ok(message) = receiver.try_recv() {
        match message {
            ProcessMessage::Line(stream, line) => {
                if monitor_result.is_ok() {
                    if let Some(failure) = on_line(stream, line) {
                        monitor_result = Err(failure);
                    }
                }
            }
            ProcessMessage::LogFailure(message) if monitor_result.is_ok() => {
                monitor_result = Err(ProcessFailure {
                    kind: FailureKind::ProcessFailure,
                    message,
                    cancelled: false,
                    timed_out: false,
                });
            }
            ProcessMessage::LogFailure(_) => {}
        }
    }
    drop(on_line);
    let exit_status = match monitor_result {
        Ok(status) => status,
        Err(failure) => {
            managed.finish();
            remove_staged_input(&input_path);
            return process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                failure,
            );
        }
    };
    managed.finish();
    remove_staged_input(&input_path);
    if !exit_status.success() {
        let detail = runtime_log.tail.join(" | ");
        return process_failure_snapshot(
            operation_id,
            reference_asset_id,
            &logs_directory,
            ProcessFailure {
                kind: if runtime_log.selected_gpu {
                    FailureKind::ProcessFailure
                } else {
                    FailureKind::GpuUnavailable
                },
                message: if detail.is_empty() {
                    format!(
                        "trellis-cli.exe terminou com código {} sem concluir o GLB.",
                        exit_status.code().unwrap_or(-1)
                    )
                } else {
                    format!(
                        "trellis-cli.exe terminou com código {}: {}",
                        exit_status.code().unwrap_or(-1),
                        detail.chars().take(1_500).collect::<String>()
                    )
                },
                cancelled: false,
                timed_out: false,
            },
        );
    }
    if !runtime_log.selected_gpu {
        return process_failure_snapshot(operation_id, reference_asset_id, &logs_directory, ProcessFailure {
            kind: FailureKind::GpuUnavailable,
            message: "A saída do runtime não confirmou Vulkan0 na AMD Radeon RX 6750 XT; o GLB não foi aceito.".into(),
            cancelled: false,
            timed_out: false,
        });
    }
    let (geometry, sha256) = match validate_generated_glb(&output_path) {
        Ok(validated) => validated,
        Err(failure) => {
            return process_failure_snapshot(
                operation_id,
                reference_asset_id,
                &logs_directory,
                failure,
            )
        }
    };
    GenerationSnapshot::Completed(CompletedEvent {
        operation_id: operation_id.into(),
        reference_asset_id: reference_asset_id.into(),
        output_path: output_path.display().to_string(),
        logs_directory: logs_directory.display().to_string(),
        runtime_version: runtime.version,
        backend: "Vulkan".into(),
        gpu: GPU_TARGET.into(),
        sha256,
        vertices: geometry.vertices,
        triangles: geometry.triangles,
        elapsed_seconds: process_started.elapsed().as_secs(),
        generation_mode,
        result_label: result_label(generation_mode).into(),
        provenance: Some(provenance),
    })
}

fn execute<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: TrellisGenerationState,
    operation_id: String,
    reference: super::project_assets::ProjectAssetSummary,
    bytes: Vec<u8>,
    timeout_seconds: u64,
    generation_mode: GenerationMode,
    cancelled: Arc<AtomicBool>,
) {
    let directory = match stage_directory_for_app(&app, &operation_id) {
        Ok(directory) => directory,
        Err(error) => {
            let snapshot = process_failure_snapshot(
                &operation_id,
                &reference.asset_id,
                Path::new(""),
                ProcessFailure {
                    kind: FailureKind::Internal,
                    message: error,
                    cancelled: false,
                    timed_out: false,
                },
            );
            publish_terminal(&app, &state, &operation_id, snapshot);
            super::studio3d_generation::release_gpu_generation(&operation_id);
            return;
        }
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        run_trellis(
            &app,
            &state,
            &directory,
            &operation_id,
            &reference.asset_id,
            &reference,
            &bytes,
            timeout_seconds,
            generation_mode,
            &cancelled,
        )
    }));
    let snapshot = match result {
        Ok(snapshot) => snapshot,
        Err(_) => process_failure_snapshot(
            &operation_id,
            &reference.asset_id,
            &directory,
            ProcessFailure {
                kind: FailureKind::Internal,
                message: "O worker nativo TRELLIS foi interrompido por uma falha interna; nenhum Asset foi registrado.".into(),
                cancelled: false,
                timed_out: false,
            },
        ),
    };
    if let Ok(mut record) = read_operation_record(&directory) {
        let _ = persist_snapshot(&app, &state, &directory, &mut record, snapshot.clone());
        super::studio3d_generation::release_gpu_generation(&operation_id);
        return;
    }
    publish_terminal(&app, &state, &operation_id, snapshot);
    super::studio3d_generation::release_gpu_generation(&operation_id);
}

fn read_operation_record(directory: &Path) -> Result<OperationRecord, String> {
    super::studio3d_trellis::validate_directory_chain(directory)?;
    let path = directory.join("operation.json");
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "O registro da operação TRELLIS não foi encontrado.".to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 64 * 1024 {
        return Err("O registro da operação TRELLIS não é válido.".into());
    }
    let record: OperationRecord = serde_json::from_slice(
        &fs::read(path).map_err(|_| "Não foi possível ler o registro TRELLIS.".to_string())?,
    )
    .map_err(|_| "O registro da operação TRELLIS está malformado.".to_string())?;
    if record.schema_version != 1
        || !safe_operation_id(&record.operation_id)
        || record.reference_asset_id.len() != 64
        || !record
            .reference_asset_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || !(MIN_TIMEOUT_SECONDS..=MAX_TIMEOUT_SECONDS).contains(&record.timeout_seconds)
    {
        return Err("O registro da operação TRELLIS usa uma versão ou ID inválido.".into());
    }
    if record
        .provenance
        .as_ref()
        .is_some_and(|provenance| !provenance.matches_record(&record))
    {
        return Err(
            "A proveniência da operação TRELLIS não corresponde ao perfil local fixado.".into(),
        );
    }
    Ok(record)
}

fn resolve_refinement_source(
    directory: &Path,
    operation_id: &str,
    verify_glb_hash: bool,
) -> Result<ResolvedGeometryRefinementSource, String> {
    if !safe_operation_id(operation_id) || directory.file_name().and_then(|name| name.to_str()) != Some(operation_id) {
        return Err("O identificador ou diretório da geração TRELLIS é inválido.".into());
    }
    super::studio3d_trellis::validate_directory_chain(directory)?;
    let record = read_operation_record(directory)?;
    if record.operation_id != operation_id {
        return Err("O registro de staging pertence a outra operação TRELLIS.".into());
    }
    let GenerationSnapshot::Completed(completed) = &record.snapshot else {
        return Err("Só é possível refinar uma geração TRELLIS concluída.".into());
    };
    let provenance = record
        .provenance
        .as_ref()
        .filter(|provenance| provenance.matches_record(&record))
        .ok_or("A origem não tem proveniência TRELLIS v0.8.1 íntegra.")?;
    if completed.operation_id != operation_id
        || completed.reference_asset_id != record.reference_asset_id
        || completed.generation_mode != record.generation_mode
        || completed.provenance.as_ref() != Some(provenance)
        || completed.result_label != result_label(record.generation_mode)
    {
        return Err("O resultado concluído não corresponde ao registro TRELLIS preservado.".into());
    }
    let expected_glb = directory.join("generated.glb");
    if PathBuf::from(&completed.output_path) != expected_glb {
        return Err("O GLB da geração não está no arquivo gerado.glb esperado.".into());
    }
    let glb_metadata = fs::symlink_metadata(&expected_glb)
        .map_err(|_| "O GLB original da geração não está disponível no staging.".to_string())?;
    if !glb_metadata.is_file() || glb_metadata.file_type().is_symlink()
        || glb_metadata.len() < 20 || glb_metadata.len() > MAX_GLB_BYTES
        || !completed.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("O GLB original do staging não passou na validação de arquivo, tamanho ou hash.".into());
    }
    let ply_path = directory.join("generated.ply");
    let ply_metadata = fs::symlink_metadata(&ply_path)
        .map_err(|_| "O PLY geométrico preservado não está disponível no staging.".to_string())?;
    if !ply_metadata.is_file() || ply_metadata.file_type().is_symlink()
        || ply_metadata.len() < 64 || ply_metadata.len() > MAX_REFINEMENT_PLY_BYTES
    {
        return Err("O PLY geométrico preservado não passou na validação de arquivo ou tamanho.".into());
    }
    let completed_at = ply_metadata.modified().ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_secs());
    let source_glb_sha256 = completed.sha256.clone();
    if verify_glb_hash && glb_sha256(&expected_glb)? != source_glb_sha256 {
        return Err("O hash do GLB original não corresponde ao registro concluído; a origem foi preservada sem alteração.".into());
    }
    let provenance_value = serde_json::to_value(provenance)
        .map_err(|_| "Não foi possível preservar a proveniência da geração TRELLIS.".to_string())?;
    Ok(ResolvedGeometryRefinementSource {
        summary: GeometryRefinementSourceSummary {
            source_operation_id: operation_id.into(),
            reference_asset_id: record.reference_asset_id,
            reference_filename: provenance.reference_filename.clone(),
            generation_mode: record.generation_mode,
            generation_resolution: provenance.parameters.resolution,
            source_glb_sha256,
            source_glb_bytes: glb_metadata.len(),
            source_vertices: completed.vertices,
            source_triangles: completed.triangles,
            source_ply_bytes: ply_metadata.len(),
            completed_at,
        },
        generation_directory: directory.to_path_buf(),
        glb_path: expected_glb,
        ply_path,
        provenance: provenance_value,
    })
}

pub(super) fn list_geometry_refinement_sources<R: tauri::Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<GeometryRefinementSourceSummary>, String> {
    let app_local = app.path().app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o staging TRELLIS.".to_string())?;
    let mut directories = Vec::new();
    for root in staging_source_roots(&app_local)? {
        let entries = fs::read_dir(&root)
            .map_err(|_| "Não foi possível listar as gerações TRELLIS em staging.".to_string())?;
        for entry in entries {
            if directories.len() >= MAX_REFINEMENT_SOURCE_DIRECTORIES {
                break;
            }
            let entry = match entry { Ok(entry) => entry, Err(_) => continue };
            let path = entry.path();
            let metadata = match fs::symlink_metadata(&path) { Ok(metadata) => metadata, Err(_) => continue };
            if metadata.is_dir() && !metadata.file_type().is_symlink() {
                directories.push((metadata.modified().ok(), path));
            }
        }
    }
    directories.sort_by(|left, right| right.0.cmp(&left.0));
    let mut results = Vec::new();
    for (_, directory) in directories {
        let operation_id = match directory.file_name().and_then(|name| name.to_str()) {
            Some(value) if safe_operation_id(value) => value,
            _ => continue,
        };
        if let Ok(source) = resolve_refinement_source(&directory, operation_id, false) {
            results.push(source.summary);
            if results.len() >= MAX_REFINEMENT_SOURCE_RESULTS {
                break;
            }
        }
    }
    Ok(results)
}

pub(super) fn resolve_geometry_refinement_source<R: tauri::Runtime>(
    app: &AppHandle<R>,
    operation_id: &str,
) -> Result<ResolvedGeometryRefinementSource, String> {
    let app_local = app.path().app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o staging TRELLIS.".to_string())?;
    let roots = staging_source_roots(&app_local)?;
    let matching_roots = roots.iter()
        .filter(|root| root.join(operation_id).is_dir())
        .collect::<Vec<_>>();
    if matching_roots.len() != 1 {
        return Err(if matching_roots.is_empty() {
            "A geração de origem não foi encontrada nos stagings TRELLIS autorizados.".into()
        } else {
            "O identificador de origem existe em mais de um staging; a seleção é ambígua.".into()
        });
    }
    resolve_refinement_source(&matching_roots[0].join(operation_id), operation_id, true)
}

fn recover_interrupted(
    directory: &Path,
    mut record: OperationRecord,
) -> Result<GenerationSnapshot, String> {
    match &record.snapshot {
        GenerationSnapshot::Running(_) => {}
        snapshot => return Ok(snapshot.clone()),
    }
    remove_staged_input(&directory.join("reference.png"));
    remove_staged_input(&directory.join("reference.jpg"));
    remove_staged_input(&directory.join("reference.webp"));
    let failure = FailedEvent {
        operation_id: record.operation_id.clone(),
        reference_asset_id: record.reference_asset_id.clone(),
        logs_directory: directory.display().to_string(),
        kind: FailureKind::Interrupted,
        error: "O Normandy foi encerrado durante a geração TRELLIS. Os logs parciais foram preservados; o GLB não foi registrado.".into(),
        cancelled: false,
        timed_out: false,
    };
    record.snapshot = GenerationSnapshot::Failed(failure);
    write_operation_record(directory, &record)?;
    Ok(record.snapshot)
}

#[tauri::command]
pub(super) fn studio3d_trellis_generation_start(
    operation_id: String,
    reference_asset_id: String,
    timeout_seconds: Option<u64>,
    generation_mode: Option<String>,
    app: AppHandle,
    state: State<'_, TrellisGenerationState>,
) -> Result<String, String> {
    if !super::studio3d_generation::safe_operation_id(&operation_id) {
        return Err("O identificador da geração TRELLIS é inválido.".into());
    }
    let timeout_seconds = timeout_for_request(timeout_seconds)?;
    let generation_mode = parse_generation_mode(generation_mode.as_deref())?;
    let app_local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o staging local do Estúdio 3D.".to_string())?;
    match fs::symlink_metadata(operation_directory(&app_local, &operation_id)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => {
            return Err("O Operation ID já existe no staging; ele não será sobrescrito.".into())
        }
        Err(_) => return Err("Não foi possível verificar o Operation ID no staging.".into()),
    }
    let (reference, bytes) =
        super::project_assets::read_personal_image_for_studio3d(&app, &reference_asset_id)?;
    input_extension(&reference.mime)?;
    if bytes.len() > MAX_REFERENCE_BYTES {
        return Err("A imagem de referência excede o limite de 5 MiB do Estúdio 3D.".into());
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    if state
        .terminal
        .lock()
        .map_err(|_| "O estado das operações TRELLIS está indisponível.".to_string())?
        .contains_key(&operation_id)
    {
        return Err(
            "O Operation ID já foi usado por uma operação TRELLIS e não pode ser reutilizado."
                .into(),
        );
    }
    super::studio3d_generation::reserve_gpu_generation(&operation_id)?;
    if let Err(error) = reserve_generation(
        &state,
        &operation_id,
        Arc::clone(&cancelled),
        generation_mode,
    ) {
        super::studio3d_generation::release_gpu_generation(&operation_id);
        return Err(error);
    }
    let worker_app = app.clone();
    let worker_state = state.inner().clone();
    let worker_id = operation_id.clone();
    thread::spawn(move || {
        execute(
            worker_app,
            worker_state,
            worker_id,
            reference,
            bytes,
            timeout_seconds,
            generation_mode,
            cancelled,
        )
    });
    Ok(operation_id)
}

#[tauri::command]
pub(super) fn studio3d_trellis_generation_cancel(
    operation_id: String,
    state: State<'_, TrellisGenerationState>,
) -> Result<bool, String> {
    if !super::studio3d_generation::safe_operation_id(&operation_id) {
        return Err("O identificador da geração TRELLIS é inválido.".into());
    }
    let active = state
        .active
        .lock()
        .map_err(|_| "O controle de geração TRELLIS está indisponível.".to_string())?;
    let Some(current) = active
        .as_ref()
        .filter(|active| active.operation_id == operation_id)
    else {
        return Ok(false);
    };
    current.cancelled.store(true, Ordering::SeqCst);
    Ok(true)
}

#[tauri::command]
pub(super) fn studio3d_trellis_generation_status(
    operation_id: String,
    app: AppHandle,
    state: State<'_, TrellisGenerationState>,
) -> Result<Option<GenerationSnapshot>, String> {
    if !super::studio3d_generation::safe_operation_id(&operation_id) {
        return Err("O identificador da geração TRELLIS é inválido.".into());
    }
    if let Ok(active) = state.active.lock() {
        if let Some(current) = active
            .as_ref()
            .filter(|active| active.operation_id == operation_id)
        {
            let snapshot = current
                .progress
                .lock()
                .map_err(|_| "O progresso TRELLIS está indisponível.".to_string())?;
            return Ok(Some(GenerationSnapshot::Running(snapshot.clone())));
        }
    }
    if let Ok(terminal) = state.terminal.lock() {
        if let Some(snapshot) = terminal.get(&operation_id) {
            return Ok(Some(snapshot.clone()));
        }
    }
    let app_local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Não foi possível localizar os registros de staging TRELLIS.".to_string())?;
    let directory = operation_directory(&app_local, &operation_id);
    match fs::symlink_metadata(&directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("O diretório de staging da operação TRELLIS não é seguro.".into()),
        Err(_) => return Err("Não foi possível validar o staging da operação TRELLIS.".into()),
    }
    super::studio3d_trellis::validate_directory_chain(&directory)?;
    match read_operation_record(&directory) {
        Ok(record) => {
            if record.operation_id != operation_id {
                return Err("O registro de staging pertence a outra operação.".into());
            }
            if matches!(record.snapshot, GenerationSnapshot::Running(_)) {
                return recover_interrupted(&directory, record).map(Some);
            }
            Ok(Some(record.snapshot))
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::super::studio3d_trellis::{ValidatedGenerationConfig, ValidatedRuntime};
    use super::{
        build_cli_command, cpu_fallback_diagnostic, create_run_directory, failure_for_line,
        non_finite_diagnostic, parse_generation_mode, progress_from_line, recover_interrupted,
        reserve_generation, timeout_for_request, validate_generated_glb, write_operation_record,
        FailureKind, GenerationMode, GenerationParameters, GenerationProvenance,
        GenerationSnapshot, OperationRecord, ProgressEvent, RuntimeLogState,
        TrellisGenerationState, DEFAULT_TIMEOUT_SECONDS,
    };
    #[cfg(windows)]
    use super::{
        capture_output, monitor_child, ManagedChild, OutputStream, ProcessMessage, GPU_TARGET,
    };
    use std::fs;
    use std::path::PathBuf;
    #[cfg(windows)]
    use std::process::{Command, ExitStatus, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    #[cfg(windows)]
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "normandy-studio3d-trellis-run-{label}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("create isolated process test root");
        root
    }

    fn glb_fixture(non_finite_position: bool) -> Vec<u8> {
        use serde_json::json;

        let mut bin = Vec::new();
        let mut points = [[0.0_f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 1.0]];
        if non_finite_position {
            points[0][0] = f32::NAN;
        }
        for point in points {
            for value in point {
                bin.extend_from_slice(&value.to_le_bytes());
            }
        }
        for index in [0_u16, 1, 2] {
            bin.extend_from_slice(&index.to_le_bytes());
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let document = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": 36},
                {"buffer": 0, "byteOffset": 36, "byteLength": 6}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0,0,0], "max": [1,1,1]},
                {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}]
        });
        let mut json_chunk = document.to_string().into_bytes();
        while json_chunk.len() % 4 != 0 {
            json_chunk.push(b' ');
        }
        let total = 12 + 8 + json_chunk.len() + 8 + bin.len();
        let mut glb = Vec::with_capacity(total);
        glb.extend_from_slice(b"glTF");
        glb.extend_from_slice(&2_u32.to_le_bytes());
        glb.extend_from_slice(&(total as u32).to_le_bytes());
        glb.extend_from_slice(&(json_chunk.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x4e4f534a_u32.to_le_bytes());
        glb.extend_from_slice(&json_chunk);
        glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x004e4942_u32.to_le_bytes());
        glb.extend_from_slice(&bin);
        glb
    }

    #[test]
    fn generation_mode_defaults_to_full_and_rejects_unknown_modes() {
        assert_eq!(parse_generation_mode(None).unwrap(), GenerationMode::Full);
        assert_eq!(
            parse_generation_mode(Some("full")).unwrap(),
            GenerationMode::Full
        );
        assert_eq!(
            parse_generation_mode(Some("geometry_only")).unwrap(),
            GenerationMode::GeometryOnly
        );
        assert!(parse_generation_mode(Some("remove_textures_afterward")).is_err());
    }

    #[test]
    fn staging_is_unique_and_does_not_overwrite_existing_runs() {
        let root = temp_root("staging");
        let operation = "f92a7bd5-61d2-44da-b316-abcad4ff11aa";
        let run = create_run_directory(&root, operation).expect("create isolated operation folder");
        fs::write(run.join("sentinel.log"), b"keep").expect("write sentinel");
        assert!(create_run_directory(&root, operation).is_err());
        assert_eq!(fs::read(run.join("sentinel.log")).unwrap(), b"keep");
        assert!(create_run_directory(&root, "..\\overwrite").is_err());
        fs::remove_dir_all(root).expect("remove isolated staging fixture");
    }

    #[test]
    fn operation_record_keeps_reference_parameters_mode_and_staging_origin() {
        let root = temp_root("provenance");
        let operation_id = "f92a7bd5-61d2-44da-b316-abcad4ff11aa";
        let reference_asset_id = "a".repeat(64);
        let mode = GenerationMode::GeometryOnly;
        let parameters = GenerationParameters {
            resolution: 512,
            seed: 42,
            steps: 12,
            gpu_index: 0,
            require_gpu: true,
            cpu_fallback_allowed: false,
            texture_format: "WebP".into(),
            texture_enabled: false,
        };
        let record = OperationRecord {
            schema_version: 1,
            operation_id: operation_id.into(),
            reference_asset_id: reference_asset_id.clone(),
            timeout_seconds: DEFAULT_TIMEOUT_SECONDS,
            generation_mode: mode,
            provenance: Some(GenerationProvenance {
                engine: "trellis.cpp".into(),
                runtime_version: "trellis.cpp v0.8.1".into(),
                backend: "Vulkan".into(),
                gpu: super::super::studio3d_trellis::GPU_TARGET.into(),
                generation_mode: mode,
                reference_asset_id: reference_asset_id.clone(),
                reference_sha256: reference_asset_id,
                reference_filename: "reference.png".into(),
                reference_mime: "image/png".into(),
                parameters,
                result_origin: "local_staging".into(),
            }),
            snapshot: GenerationSnapshot::Running(ProgressEvent {
                operation_id: operation_id.into(),
                stage: "validating_runtime".into(),
                message: "Validando runtime".into(),
                completed: None,
                total: None,
                logs_directory: root.display().to_string(),
                generation_mode: mode,
            }),
        };
        assert!(record
            .provenance
            .as_ref()
            .is_some_and(|provenance| provenance.matches_record(&record)));
        write_operation_record(&root, &record).expect("persist generation provenance");
        let stored = super::read_operation_record(&root).expect("read persisted provenance");
        assert_eq!(stored.generation_mode, GenerationMode::GeometryOnly);
        let provenance = stored.provenance.expect("provenance persisted");
        assert_eq!(provenance.engine, "trellis.cpp");
        assert_eq!(provenance.reference_filename, "reference.png");
        assert_eq!(provenance.reference_mime, "image/png");
        assert!(!provenance.parameters.texture_enabled);
        assert_eq!(provenance.result_origin, "local_staging");

        let mut legacy = serde_json::to_value(&record).expect("serialize current record");
        legacy.as_object_mut().unwrap().remove("generationMode");
        legacy.as_object_mut().unwrap().remove("provenance");
        legacy["snapshot"]["result"]
            .as_object_mut()
            .unwrap()
            .remove("generationMode");
        let old_record: OperationRecord =
            serde_json::from_value(legacy).expect("accept the earlier operation record format");
        assert_eq!(old_record.generation_mode, GenerationMode::Full);
        assert!(old_record.provenance.is_none());
        fs::remove_dir_all(root).expect("remove provenance fixture");
    }

    #[test]
    fn rejects_a_second_concurrent_trellis_operation_without_replacing_the_active_one() {
        let state = TrellisGenerationState::default();
        let cancel_first = Arc::new(AtomicBool::new(false));
        reserve_generation(
            &state,
            "f92a7bd5-61d2-44da-b316-abcad4ff11aa",
            Arc::clone(&cancel_first),
            GenerationMode::Full,
        )
        .expect("reserve first TRELLIS operation");

        let second = reserve_generation(
            &state,
            "f92a7bd5-61d2-44da-b316-abcad4ff11ab",
            Arc::new(AtomicBool::new(false)),
            GenerationMode::GeometryOnly,
        );

        assert!(second.is_err());
        let active = state.active.lock().expect("active operation lock");
        assert_eq!(
            active
                .as_ref()
                .map(|operation| operation.operation_id.as_str()),
            Some("f92a7bd5-61d2-44da-b316-abcad4ff11aa")
        );
        assert!(!cancel_first.load(Ordering::SeqCst));
    }

    #[test]
    fn preserves_full_mode_arguments_and_adds_no_texture_only_for_geometry_mode() {
        let root = temp_root("command");
        let runtime = ValidatedRuntime {
            executable: root.join("bin/trellis-cli.exe"),
            version: "trellis.cpp v0.8.1".into(),
            models_directory: root.join("models/q4"),
            configuration: ValidatedGenerationConfig {
                resolution: 512,
                seed: 42,
                steps: 12,
                gpu_index: 0,
                require_gpu: true,
                cpu_fallback_allowed: false,
                texture_format: "WebP".into(),
                process_environment: std::collections::BTreeMap::from([(
                    "GGML_VK_DISABLE_INTEGER_DOT_PRODUCT".into(),
                    "1".into(),
                )]),
            },
        };
        let input = root.join("reference.png");
        let output = root.join("generated.glb");
        let command = build_cli_command(&runtime, &input, &output, &root, GenerationMode::Full);
        let arguments = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(arguments
            .windows(2)
            .any(|pair| pair == ["--backend", "Vulkan"]));
        assert!(arguments.contains(&"--require-gpu".into()));
        assert!(arguments.windows(2).any(|pair| pair == ["--res", "512"]));
        assert!(arguments.windows(2).any(|pair| pair == ["--seed", "42"]));
        assert!(arguments.windows(2).any(|pair| pair == ["--steps", "12"]));
        assert!(!arguments.contains(&"--no-texture".into()));
        assert!(command.get_envs().any(|(key, value)| {
            key == "GGML_VK_DISABLE_INTEGER_DOT_PRODUCT" && value == Some(std::ffi::OsStr::new("1"))
        }));
        assert!(std::env::var_os("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT").is_none());
        assert_eq!(command.get_current_dir(), Some(root.as_path()));

        let geometry_command = build_cli_command(
            &runtime,
            &input,
            &output,
            &root,
            GenerationMode::GeometryOnly,
        );
        let geometry_arguments = geometry_command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(geometry_arguments.contains(&"--no-texture".into()));
        assert!(geometry_arguments
            .windows(2)
            .any(|pair| pair == ["--backend", "Vulkan"]));
        assert!(geometry_arguments
            .windows(2)
            .any(|pair| pair == ["--res", "512"]));
        assert!(geometry_arguments
            .windows(2)
            .any(|pair| pair == ["--seed", "42"]));
        assert!(geometry_arguments
            .windows(2)
            .any(|pair| pair == ["--steps", "12"]));
        assert!(geometry_arguments.contains(&"--require-gpu".into()));
        fs::remove_dir_all(root).expect("remove command fixture");
    }

    #[test]
    fn geometry_only_accepts_valid_glb_without_uv_material_or_texture() {
        let root = temp_root("geometry-only-glb");
        let output = root.join("generated.glb");
        let fixture = glb_fixture(false);
        assert!(!fixture
            .windows(b"TEXCOORD_0".len())
            .any(|bytes| bytes == b"TEXCOORD_0"));
        assert!(!fixture
            .windows(b"\"textures\"".len())
            .any(|bytes| bytes == b"\"textures\""));
        assert!(!fixture
            .windows(b"\"materials\"".len())
            .any(|bytes| bytes == b"\"materials\""));
        fs::write(&output, fixture).expect("write untextured geometry GLB fixture");
        let (geometry, digest) =
            validate_generated_glb(&output).expect("accept valid geometry GLB");
        assert_eq!((geometry.vertices, geometry.triangles), (3, 1));
        assert_eq!(digest.len(), 64);
        fs::remove_dir_all(root).expect("remove isolated geometry fixture");
    }

    #[test]
    fn validates_staged_glb_and_classifies_non_finite_or_malformed_output() {
        let root = temp_root("glb");
        let output = root.join("generated.glb");
        fs::write(&output, glb_fixture(false)).expect("write valid fixture GLB");
        let (geometry, digest) = validate_generated_glb(&output).expect("validate fixture GLB");
        assert_eq!((geometry.vertices, geometry.triangles), (3, 1));
        assert_eq!(digest.len(), 64);

        fs::write(&output, glb_fixture(true)).expect("write NaN fixture GLB");
        assert!(matches!(
            validate_generated_glb(&output).unwrap_err().kind,
            FailureKind::NumericalInstability
        ));
        fs::write(&output, b"invalid GLB").expect("write malformed fixture");
        assert!(matches!(
            validate_generated_glb(&output).unwrap_err().kind,
            FailureKind::InvalidGlb
        ));
        fs::remove_dir_all(root).expect("remove isolated GLB fixture");
    }

    #[test]
    fn interrupted_operation_preserves_logs_and_partial_output_but_removes_reference_copy() {
        let root = temp_root("interrupted");
        let operation_id = "f92a7bd5-61d2-44da-b316-abcad4ff11aa";
        fs::write(root.join("reference.png"), b"temporary input").expect("write input copy");
        fs::write(root.join("generated.glb"), b"partial output").expect("write partial output");
        fs::write(root.join("stderr.log"), b"last pipeline line").expect("write process log");
        let mut record = OperationRecord {
            schema_version: 1,
            operation_id: operation_id.into(),
            reference_asset_id: "a".repeat(64),
            timeout_seconds: DEFAULT_TIMEOUT_SECONDS,
            generation_mode: GenerationMode::GeometryOnly,
            provenance: None,
            snapshot: GenerationSnapshot::Running(ProgressEvent {
                operation_id: operation_id.into(),
                stage: "shape".into(),
                message: "flow in progress".into(),
                completed: Some(4),
                total: Some(12),
                logs_directory: root.display().to_string(),
                generation_mode: GenerationMode::GeometryOnly,
            }),
        };
        write_operation_record(&root, &record).expect("persist running state");

        let recovered =
            recover_interrupted(&root, record.clone()).expect("recover interrupted run");
        let GenerationSnapshot::Failed(failure) = recovered else {
            panic!("expected interrupted failure")
        };
        assert!(matches!(failure.kind, FailureKind::Interrupted));
        assert!(!root.join("reference.png").exists());
        assert!(root.join("generated.glb").exists());
        assert!(root.join("stderr.log").exists());
        record.snapshot = GenerationSnapshot::Failed(failure);
        let stored = super::read_operation_record(&root).expect("read persisted interruption");
        assert!(matches!(stored.snapshot, GenerationSnapshot::Failed(_)));
        assert_eq!(stored.generation_mode, GenerationMode::GeometryOnly);
        fs::remove_dir_all(root).expect("remove isolated interruption fixture");
    }

    #[test]
    fn command_arguments_are_vulkan_gpu_required_and_keep_the_rdna2_override_process_local() {
        let root = temp_root("arguments");
        let environment_before = std::env::var_os("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT");
        let runtime = ValidatedRuntime {
            executable: root.join("bin/trellis-cli.exe"),
            version: "trellis.cpp v0.8.1".into(),
            models_directory: root.join("models/q4"),
            configuration: ValidatedGenerationConfig {
                resolution: 512,
                seed: 42,
                steps: 12,
                gpu_index: 0,
                require_gpu: true,
                cpu_fallback_allowed: false,
                texture_format: "WebP".into(),
                process_environment: std::collections::BTreeMap::from([(
                    "GGML_VK_DISABLE_INTEGER_DOT_PRODUCT".into(),
                    "1".into(),
                )]),
            },
        };
        let command = build_cli_command(
            &runtime,
            &root.join("reference.png"),
            &root.join("generated.glb"),
            &root,
            GenerationMode::Full,
        );
        let args = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(args.windows(2).any(|pair| pair == ["--backend", "Vulkan"]));
        assert!(args.windows(2).any(|pair| pair == ["--res", "512"]));
        assert!(args.windows(2).any(|pair| pair == ["--seed", "42"]));
        assert!(args.windows(2).any(|pair| pair == ["--steps", "12"]));
        assert!(args.contains(&"--require-gpu".into()));
        assert!(command.get_envs().any(|(key, value)| {
            key == "GGML_VK_DISABLE_INTEGER_DOT_PRODUCT" && value == Some(std::ffi::OsStr::new("1"))
        }));
        assert_eq!(
            std::env::var_os("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT"),
            environment_before
        );
        fs::remove_dir_all(root).expect("remove argument fixture");
    }

    #[cfg(windows)]
    fn simulated_child(
        mode: &str,
    ) -> (
        ManagedChild,
        mpsc::Receiver<ProcessMessage>,
        Vec<std::thread::JoinHandle<()>>,
        PathBuf,
    ) {
        let root = temp_root(mode);
        let mut command = Command::new(std::env::current_exe().expect("current test executable"));
        command
            .args([
                "--ignored",
                "--exact",
                "studio3d_trellis_generation::tests::simulated_process_child",
                "--nocapture",
            ])
            .env("NORMANDY_TRELLIS_SIMULATED_CHILD", mode)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        super::super::configure_hidden_console(&mut command);
        let child = command.spawn().expect("spawn simulated test process");
        let mut child =
            ManagedChild::attach(child).expect("assign simulated test process Job Object");
        let stdout = child.child.stdout.take().expect("simulated stdout");
        let stderr = child.child.stderr.take().expect("simulated stderr");
        let stdout_log = fs::File::create(root.join("stdout.log")).expect("create stdout log");
        let stderr_log = fs::File::create(root.join("stderr.log")).expect("create stderr log");
        let (sender, receiver) = mpsc::channel();
        let readers = vec![
            capture_output(stdout, OutputStream::Stdout, stdout_log, sender.clone()),
            capture_output(stderr, OutputStream::Stderr, stderr_log, sender.clone()),
        ];
        drop(sender);
        (child, receiver, readers, root)
    }

    #[cfg(windows)]
    fn monitor_simulated(
        mode: &str,
        cancelled: &AtomicBool,
        timeout: Duration,
    ) -> (
        Result<ExitStatus, super::ProcessFailure>,
        RuntimeLogState,
        bool,
        PathBuf,
    ) {
        let (mut child, receiver, readers, root) = simulated_child(mode);
        let mut runtime_log = RuntimeLogState::default();
        let mut on_line = |stream: OutputStream, line: String| match super::inspect_process_line(
            &mut runtime_log,
            GPU_TARGET,
            stream,
            &line,
        ) {
            Ok(_) => None,
            Err(failure) => Some(failure),
        };
        let result = monitor_child(&mut child, cancelled, timeout, &receiver, &mut on_line);
        for reader in readers {
            let _ = reader.join();
        }
        while let Ok(ProcessMessage::Line(stream, line)) = receiver.try_recv() {
            let _ = on_line(stream, line);
        }
        drop(on_line);
        let exited = child.child.try_wait().ok().flatten().is_some();
        child.finish();
        (result, runtime_log, exited, root)
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "child process used by isolated TRELLIS executor tests"]
    fn simulated_process_child() {
        match std::env::var("NORMANDY_TRELLIS_SIMULATED_CHILD").as_deref() {
            Ok("success") => {
                eprintln!("[trellis] using Vulkan0 -- AMD Radeon RX 6750 XT (12272 MB)");
                println!("[4/7] shape SLAT flow (512)");
                println!("[flow] [##########..........] 6/12 0.1s left");
                std::thread::sleep(Duration::from_millis(250));
            }
            Ok("nan") => {
                eprintln!("nan/inf=32");
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
            Ok("gpu-error") => {
                eprintln!("VK_ERROR_DEVICE_LOST");
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
            Ok("exit-code") => {
                eprintln!("[trellis] using Vulkan0 -- AMD Radeon RX 6750 XT (12272 MB)");
                std::process::exit(9);
            }
            Ok("sleep") => loop {
                std::thread::sleep(Duration::from_secs(1));
            },
            _ => panic!("simulated process requires an explicit test mode"),
        }
    }

    #[cfg(windows)]
    #[test]
    fn simulated_success_reports_vulkan_and_pipeline_progress() {
        let cancelled = AtomicBool::new(false);
        let (result, runtime_log, exited, root) =
            monitor_simulated("success", &cancelled, Duration::from_secs(5));
        assert!(result.expect("simulated child status").success());
        assert!(runtime_log.selected_gpu);
        assert_eq!(runtime_log.stage, "shape");
        assert!(exited);
        assert!(root.join("stdout.log").is_file());
        assert!(root.join("stderr.log").is_file());
        fs::remove_dir_all(root).expect("remove simulated success logs");
    }

    #[cfg(windows)]
    #[test]
    fn simulated_nan_inf_and_gpu_errors_stop_child_tree() {
        for (mode, expected_kind) in [
            ("nan", FailureKind::NumericalInstability),
            ("gpu-error", FailureKind::GpuFailure),
        ] {
            let cancelled = AtomicBool::new(false);
            let (result, _, exited, root) =
                monitor_simulated(mode, &cancelled, Duration::from_secs(5));
            assert_eq!(
                result.expect_err("simulated process must fail").kind,
                expected_kind
            );
            assert!(exited, "the {mode} child process must be reaped");
            fs::remove_dir_all(root).expect("remove simulated error logs");
        }
    }

    #[cfg(windows)]
    #[test]
    fn simulated_user_cancel_and_timeout_kill_and_reap_child_tree() {
        let cancelled = AtomicBool::new(true);
        let (result, _, exited, root) =
            monitor_simulated("sleep", &cancelled, Duration::from_secs(30));
        let cancelled_result = result.expect_err("cancelled child must stop");
        assert!(matches!(cancelled_result.kind, FailureKind::Cancelled));
        assert!(exited);
        fs::remove_dir_all(root).expect("remove cancelled process logs");

        let cancelled = AtomicBool::new(false);
        let (result, _, exited, root) =
            monitor_simulated("sleep", &cancelled, Duration::from_millis(300));
        let timeout_result = result.expect_err("timed out child must stop");
        assert!(matches!(timeout_result.kind, FailureKind::Timeout));
        assert!(timeout_result.timed_out);
        assert!(exited);
        fs::remove_dir_all(root).expect("remove timed-out process logs");
    }

    #[cfg(windows)]
    #[test]
    fn simulated_nonzero_exit_is_never_success() {
        let cancelled = AtomicBool::new(false);
        let (result, runtime_log, exited, root) =
            monitor_simulated("exit-code", &cancelled, Duration::from_secs(5));
        assert!(!result.expect("process exit status").success());
        assert!(runtime_log.selected_gpu);
        assert!(exited);
        fs::remove_dir_all(root).expect("remove simulated nonzero logs");
    }

    #[test]
    fn accepts_long_but_bounded_generation_timeouts() {
        assert_eq!(timeout_for_request(None).unwrap(), 90 * 60);
        assert_eq!(timeout_for_request(Some(3600)).unwrap(), 3600);
        assert!(timeout_for_request(Some(59)).is_err());
        assert!(timeout_for_request(Some(6 * 60 * 60 + 1)).is_err());
        assert_eq!(
            Duration::from_secs(timeout_for_request(None).unwrap()),
            Duration::from_secs(5400)
        );
    }

    #[test]
    fn parses_pipeline_and_flow_progress_from_simulated_output() {
        let stage = progress_from_line("[4/7] shape SLAT flow (512)", "pipeline").unwrap();
        assert_eq!(stage.0, "shape: shape SLAT flow (512)");
        assert_eq!((stage.1, stage.2), (Some(4), Some(7)));
        let flow = progress_from_line(
            "[flow] [##########..........] 6/12 563.1s ~563s left",
            "shape",
        )
        .unwrap();
        assert_eq!((flow.1, flow.2), (Some(6), Some(12)));
        assert_eq!(flow.0, "shape");
    }

    #[test]
    fn classifies_non_finite_values_cpu_fallback_and_vulkan_failures() {
        assert!(!non_finite_diagnostic("mean=0.1 nan/inf=0 min=-1 max=1"));
        assert!(non_finite_diagnostic("nan/inf=102912"));
        assert!(non_finite_diagnostic("mean=NaN"));
        assert!(cpu_fallback_diagnostic(
            "backend failed and now runs on the CPU"
        ));
        assert_eq!(
            failure_for_line("VK_ERROR_DEVICE_LOST").map(|failure| failure.kind),
            Some(FailureKind::GpuFailure)
        );
    }

    #[test]
    fn accepts_only_the_validated_vulkan_adapter_line() {
        assert!(super::selected_gpu(
            "[trellis] using Vulkan0 -- AMD Radeon RX 6750 XT (12272 MB)",
            "AMD Radeon RX 6750 XT"
        )
        .unwrap()
        .is_ok());
        assert!(super::selected_gpu(
            "[trellis] using Vulkan0 -- Other Adapter",
            "AMD Radeon RX 6750 XT"
        )
        .unwrap()
        .is_err());
        assert!(super::selected_gpu("[trellis] using CPU", "AMD Radeon RX 6750 XT").is_none());
    }
}
