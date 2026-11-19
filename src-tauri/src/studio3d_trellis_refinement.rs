use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

use super::studio3d_trellis_generation::{
    self as generation, FailureKind, ManagedChild, OutputStream, ProcessFailure,
    ProcessMessage,
};

const PROGRESS_EVENT: &str = "normandy:studio3d-trellis-refinement-progress";
const COMPLETED_EVENT: &str = "normandy:studio3d-trellis-refinement-completed";
const FAILED_EVENT: &str = "normandy:studio3d-trellis-refinement-failed";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_PLY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_OBJ_BYTES: u64 = 512 * 1024 * 1024;
const MAX_REFINED_GLB_BYTES: u64 = 64 * 1024 * 1024;
const MAX_REPORT_BYTES: u64 = 4 * 1024 * 1024;
const POST_REPLAY_VERSION: &str = "trellis.cpp v0.8.1 (CPU-only)";
const POST_REPLAY_SHA256: &str = "f4d63a987eacdfb60608195664b8569275dfcf0ef659c9f99a7a15a3fd489f9e";
const GGML_DLLS: [(&str, &str); 3] = [
    ("ggml.dll", "7b1a55ccb2355c8d161328fb17291abf111971dfeeb6fe3e490db848f984bba2"),
    ("ggml-base.dll", "500e2109d0598b32db3a7652c154ed757314fe2239093526292fae198288055b"),
    ("ggml-cpu.dll", "8dca36f9c0fbc4d4d9a664fb96f61567a3bd5a1eb289e7d1397d240f7b6233ce"),
];
const BLENDER_SHA256: &str = "6670c69fbb562c0fd1fae1e35f5413a90781cdf7d44af151ee4c9c3b82a38174";
const REFINEMENT_SCRIPT: &str = include_str!("../studio3d_geometry_refinement.py");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementProgress {
    operation_id: String,
    source_operation_id: String,
    stage: String,
    message: String,
    completed: Option<u32>,
    total: Option<u32>,
    logs_directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementMetrics {
    source_vertices: u64,
    source_triangles: u64,
    vertices: u64,
    triangles: u64,
    bytes: u64,
    sha256: String,
    connected_parts: Option<u64>,
    boundary_edges: Option<u64>,
    non_manifold_edges: Option<u64>,
    degenerate_triangles: Option<u64>,
    topology_analysis: String,
    silhouette_iou: Value,
    blender_export_triangle_difference: i64,
    within_viewer_file_limit: bool,
    within_viewer_topology_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementCompleted {
    operation_id: String,
    source_operation_id: String,
    reference_asset_id: String,
    output_path: String,
    logs_directory: String,
    result_label: String,
    metrics: RefinementMetrics,
    provenance: Value,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementFailed {
    operation_id: String,
    source_operation_id: String,
    logs_directory: String,
    stage: String,
    error: String,
    cancelled: bool,
    timed_out: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", content = "result", rename_all = "camelCase")]
pub(super) enum RefinementSnapshot {
    Running(RefinementProgress),
    Completed(RefinementCompleted),
    Failed(RefinementFailed),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RefinementOperationRecord {
    schema_version: u32,
    operation_id: String,
    source_operation_id: String,
    reference_asset_id: String,
    source_glb_sha256: String,
    source_ply_sha256: Option<String>,
    source_generation_provenance: Value,
    snapshot: RefinementSnapshot,
    #[serde(default)]
    review: Option<GeometryReviewRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum GeometryReviewDecision {
    ApprovedVisualForTexturing,
    AdjustmentsRequested,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GeometryReviewEntry {
    decision: GeometryReviewDecision,
    reviewed_at: u64,
    notes: String,
    geometry_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GeometryReviewRecord {
    history: Vec<GeometryReviewEntry>,
    approved_snapshot_sha256: Option<String>,
    registered_asset_id: Option<String>,
    registered_item_id: Option<String>,
    registered_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementReviewSummary {
    operation_id: String,
    source_operation_id: String,
    reference_asset_id: String,
    reference_filename: String,
    source_glb_sha256: String,
    result_label: String,
    metrics: RefinementMetrics,
    warnings: Vec<String>,
    review: GeometryReviewRecord,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementSourcePreview {
    operation_id: String,
    source_operation_id: String,
    filename: String,
    mime: String,
    size: u64,
    sha256: String,
    data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ApprovedGeometryPreview {
    operation_id: String,
    source_operation_id: String,
    filename: String,
    mime: String,
    size: u64,
    sha256: String,
    data_url: String,
    approved_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefinementPreview {
    operation_id: String,
    source_operation_id: String,
    filename: String,
    mime: String,
    size: u64,
    sha256: String,
    data_url: String,
    result_label: String,
    metrics: RefinementMetrics,
    provenance: Value,
    warnings: Vec<String>,
}

struct ActiveRefinement {
    operation_id: String,
    cancelled: Arc<AtomicBool>,
    progress: Arc<Mutex<RefinementProgress>>,
}

#[derive(Default, Clone)]
pub(super) struct TrellisRefinementState {
    active: Arc<Mutex<Option<ActiveRefinement>>>,
    terminal: Arc<Mutex<HashMap<String, RefinementSnapshot>>>,
}

fn safe_refinement_id(value: &str) -> bool {
    generation::safe_operation_id(value)
}

fn write_refinement_record(directory: &Path, record: &RefinementOperationRecord) -> Result<(), String> {
    let path = directory.join("refinement.json");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("O registro de refinamento não é um arquivo regular.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o registro de refinamento.".into()),
    }
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|_| "Não foi possível serializar a operação de refinamento.".to_string())?;
    let mut file = OpenOptions::new().create(true).truncate(true).write(true).open(path)
        .map_err(|_| "Não foi possível gravar o registro de refinamento.".to_string())?;
    file.write_all(&bytes).and_then(|_| file.sync_all())
        .map_err(|_| "Não foi possível sincronizar o registro de refinamento.".to_string())
}

fn read_refinement_record(directory: &Path) -> Result<RefinementOperationRecord, String> {
    super::studio3d_trellis::validate_directory_chain(directory)?;
    let path = directory.join("refinement.json");
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "O registro de refinamento não foi encontrado.".to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4 * 1024 * 1024 {
        return Err("O registro de refinamento não é válido.".into());
    }
    let record: RefinementOperationRecord = serde_json::from_slice(&fs::read(path)
        .map_err(|_| "Não foi possível ler o registro de refinamento.".to_string())?)
        .map_err(|_| "O registro de refinamento está malformado.".to_string())?;
    if record.schema_version != 1 || !safe_refinement_id(&record.operation_id)
        || !safe_refinement_id(&record.source_operation_id) || !valid_sha256(&record.reference_asset_id)
        || !valid_sha256(&record.source_glb_sha256)
        || record.source_ply_sha256.as_ref().is_some_and(|sha| !valid_sha256(sha))
        || directory.file_name().and_then(|name| name.to_str()) != Some(record.operation_id.as_str())
    {
        return Err("O registro de refinamento usa IDs ou hashes inválidos.".into());
    }
    if let Some(review) = record.review.as_ref() {
        let has_approval = review.history.iter()
            .any(|entry| entry.decision == GeometryReviewDecision::ApprovedVisualForTexturing);
        let approved_snapshot_matches_history = review.approved_snapshot_sha256.as_ref().is_some_and(|sha| {
            valid_sha256(sha) && review.history.iter().any(|entry|
                entry.decision == GeometryReviewDecision::ApprovedVisualForTexturing
                    && entry.geometry_sha256.eq_ignore_ascii_case(sha))
        });
        let registration_is_consistent = match (&review.registered_asset_id, &review.registered_item_id, review.registered_at) {
            (None, None, None) => true,
            (Some(asset_id), Some(item_id), Some(_)) => valid_sha256(asset_id)
                && review.approved_snapshot_sha256.as_ref().is_some_and(|sha| asset_id.eq_ignore_ascii_case(sha))
                && valid_studio_item_id(item_id),
            _ => false,
        };
        if review.history.len() > 100
            || review.history.iter().any(|entry| entry.notes.len() > 2_000
                || entry.notes.chars().any(|character| character.is_control() && character != '\n' && character != '\t')
                || !valid_sha256(&entry.geometry_sha256))
            || review.approved_snapshot_sha256.is_some() != has_approval
            || (review.approved_snapshot_sha256.is_some() && !approved_snapshot_matches_history)
            || !registration_is_consistent
        {
            return Err("O histórico de revisão geométrica não passou na validação.".into());
        }
    }
    Ok(record)
}

fn valid_studio_item_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 100
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn progress_record<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    directory: &Path,
    record: &mut RefinementOperationRecord,
    stage: &str,
    message: &str,
    completed: Option<u32>,
    total: Option<u32>,
) -> Result<(), String> {
    let event = RefinementProgress {
        operation_id: record.operation_id.clone(),
        source_operation_id: record.source_operation_id.clone(),
        stage: stage.into(),
        message: message.chars().take(500).collect(),
        completed,
        total,
        logs_directory: directory.display().to_string(),
    };
    record.snapshot = RefinementSnapshot::Running(event.clone());
    write_refinement_record(directory, record)?;
    if let Ok(active) = state.active.lock() {
        if let Some(current) = active.as_ref().filter(|active| active.operation_id == record.operation_id) {
            if let Ok(mut latest) = current.progress.lock() { *latest = event.clone(); }
        }
    }
    let _ = app.emit(PROGRESS_EVENT, event);
    Ok(())
}

fn refinement_stage_root(app_local: &Path) -> Result<PathBuf, String> {
    generation::refinement_staging_root(app_local)
}

fn refinement_stage_roots(app_local: &Path) -> Result<Vec<PathBuf>, String> {
    let primary = refinement_stage_root(app_local)?;
    let mut roots = vec![primary];
    if app_local.file_name().and_then(|name| name.to_str()) == Some("com.normandy.desktop.3d") {
        if let Some(local_data_parent) = app_local.parent() {
            let current_profile = local_data_parent.join("com.normandy.desktop")
                .join("studio3d").join("trellis").join("refinement-staging");
            if let Ok(metadata) = fs::symlink_metadata(&current_profile) {
                if metadata.is_dir() && !metadata.file_type().is_symlink() {
                    super::studio3d_trellis::validate_directory_chain(&current_profile)?;
                    roots.push(current_profile);
                }
            }
        }
    }
    Ok(roots)
}

fn create_refinement_directory(root: &Path, operation_id: &str) -> Result<PathBuf, String> {
    if !safe_refinement_id(operation_id) { return Err("O identificador do refinamento é inválido.".into()); }
    super::studio3d_trellis::validate_directory_chain(root)?;
    let directory = root.join(operation_id);
    fs::create_dir(&directory).map_err(|_| "O diretório de refinamento já existe ou não pôde ser criado; nada foi sobrescrito.".to_string())?;
    let metadata = fs::symlink_metadata(&directory).map_err(|_| "Não foi possível validar o staging recém-criado.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("O staging de refinamento não é um diretório seguro.".into());
    }
    Ok(directory)
}

fn validate_obj(path: &Path) -> Result<(u64, u64), String> {
    require_regular_file(path, MAX_OBJ_BYTES, "OBJ nativo refinado")?;
    let file = File::open(path).map_err(|_| "Não foi possível ler o OBJ nativo refinado.".to_string())?;
    let mut reader = BufReader::new(file);
    let mut vertices = 0_u64;
    let mut faces = 0_u64;
    let mut line = String::new();
    while reader.read_line(&mut line).map_err(|_| "Falha ao ler o OBJ nativo refinado.".to_string())? != 0 {
        if line.len() > 16 * 1024 { return Err("O OBJ contém uma linha acima do limite permitido.".into()); }
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("v ") {
            let values = rest.split_whitespace().collect::<Vec<_>>();
            if values.len() != 3 || values.iter().any(|value| value.parse::<f32>().map_or(true, |v| !v.is_finite())) {
                return Err("O OBJ contém vértices malformados ou não finitos.".into());
            }
            vertices = vertices.saturating_add(1);
        } else if let Some(rest) = trimmed.strip_prefix("f ") {
            let indices = rest.split_whitespace().collect::<Vec<_>>();
            if indices.len() != 3 || indices.iter().any(|value| value.parse::<u64>().map_or(true, |index| index == 0 || index > vertices)) {
                return Err("O OBJ contém uma face não triangular ou índice inválido.".into());
            }
            faces = faces.saturating_add(1);
        } else if !trimmed.is_empty() && !trimmed.starts_with('#') {
            return Err("O OBJ refinado contém registros não suportados além de v/f.".into());
        }
        line.clear();
    }
    if vertices < 3 || faces == 0 { return Err("O OBJ refinado está vazio ou não contém triângulos.".into()); }
    if faces.saturating_mul(3) > u32::MAX as u64 { return Err("O OBJ excede o limite de índices do GLB.".into()); }
    Ok((vertices, faces))
}

fn topology_metrics(report: &Value) -> (Option<u64>, Option<u64>, Option<u64>, Option<u64>, String) {
    let mesh = &report["refinedGeometryOnly"]["mesh"];
    if mesh.is_null() { return (None, None, None, None, "limit_exceeded".into()); }
    let get = |field: &str| mesh[field].as_u64();
    (get("connectedParts"), get("boundaryEdges"), get("nonManifoldEdges"), get("degenerateTriangles"), "complete".into())
}

fn report_warnings(report: &Value, metrics: &RefinementMetrics) -> Vec<String> {
    let mut warnings = Vec::new();
    if metrics.topology_analysis != "complete" {
        warnings.push("A topologia excede o limite de análise de 250.000 triângulos no visualizador.".into());
    } else {
        let boundary = metrics.boundary_edges.unwrap_or(0);
        let non_manifold = metrics.non_manifold_edges.unwrap_or(0);
        let degenerate = metrics.degenerate_triangles.unwrap_or(0);
        if boundary > 0 || non_manifold > 0 || degenerate > 0 {
            warnings.push(format!("Malha requer revisão topológica: {boundary} arestas abertas, {non_manifold} não-manifold, {degenerate} triângulos degenerados."));
        }
    }
    if metrics.blender_export_triangle_difference != 0 {
        warnings.push(format!("O exportador Blender alterou a contagem de faces em {} triângulos; verifique o relatório de conversão.", metrics.blender_export_triangle_difference));
    }
    let minimum_iou = ["front", "side", "top", "perspective"].iter()
        .filter_map(|view| report["silhouetteComparisonToRaw"][*view]["intersectionOverUnion"].as_f64())
        .reduce(f64::min);
    if minimum_iou.is_some_and(|value| value < 0.95) {
        warnings.push(format!("A menor IoU de silhueta contra a geometria original é {:.3}; confira os renders antes de decidir.", minimum_iou.unwrap_or_default()));
    }
    warnings.push("A geometria refinada não foi validada para rig, deformação ou uso em jogo.".into());
    warnings
}

fn run_process_stage<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    directory: &Path,
    record: &mut RefinementOperationRecord,
    cancelled: &AtomicBool,
    phase: &'static str,
    stage: &'static str,
    step: u32,
    mut command: Command,
) -> Result<(), ProcessFailure> {
    progress_record(app, state, directory, record, stage,
        if step == 1 { "Preparando a cópia isolada para refinamento geométrico…" }
        else { "Convertendo a malha refinada para GLB e medindo silhueta…" },
        Some(step - 1), Some(3))
        .map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;
    let stdout_log = generation::create_log_file(&directory.join(format!("{phase}.stdout.log")))
        .map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;
    let stderr_log = generation::create_log_file(&directory.join(format!("{phase}.stderr.log")))
        .map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let child = command.spawn().map_err(|error| ProcessFailure {
        kind: FailureKind::ProcessFailure,
        message: format!("Não foi possível iniciar {phase}: {error}"),
        cancelled: false,
        timed_out: false,
    })?;
    let mut managed = match ManagedChild::attach_named(child, phase) {
        Ok(child) => child,
        Err((mut child, message)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(ProcessFailure { kind: FailureKind::ProcessFailure, message, cancelled: false, timed_out: false });
        }
    };
    let stdout = managed.child.stdout.take().ok_or_else(|| ProcessFailure {
        kind: FailureKind::ProcessFailure,
        message: format!("Não foi possível acompanhar stdout de {phase}."),
        cancelled: false,
        timed_out: false,
    })?;
    let stderr = managed.child.stderr.take().ok_or_else(|| ProcessFailure {
        kind: FailureKind::ProcessFailure,
        message: format!("Não foi possível acompanhar stderr de {phase}."),
        cancelled: false,
        timed_out: false,
    })?;
    let (sender, receiver) = mpsc::channel();
    let readers = [
        generation::capture_output(stdout, OutputStream::Stdout, stdout_log, sender.clone()),
        generation::capture_output(stderr, OutputStream::Stderr, stderr_log, sender.clone()),
    ];
    drop(sender);
    let mut last_line = String::new();
    let mut on_line = |_stream: OutputStream, line: String| -> Option<ProcessFailure> {
        let message: String = line.chars().take(500).collect();
        if message != last_line {
            last_line = message.clone();
            let stage_name = if phase == "post-replay" {
                if line.contains("[weld") { "weld" }
                else if line.contains("[fill") || line.contains("fill_small_holes") { "hole_fill" }
                else if line.contains("remesh_dc") || line.contains("[remesh") { "remesh" }
                else if line.contains("clean_mesh") || line.contains("drop_components") { "cleanup" }
                else if line.contains("decimate_qem") || line.contains("[decimate") { "qem" }
                else if line.contains("wrote geometry") { "validating_geometry" }
                else { "postprocessing" }
            } else if line.contains("Saved:") { "silhouette_validation" } else { "blender_export" };
            let visible = if message.is_empty() { format!("{phase} em execução…") } else { message };
            if let Err(error) = progress_record(app, state, directory, record, stage_name, &visible, Some(step - 1), Some(3)) {
                return Some(ProcessFailure { kind: FailureKind::Internal, message: error, cancelled: false, timed_out: false });
            }
        }
        None
    };
    let monitor = generation::monitor_child(&mut managed, cancelled, DEFAULT_TIMEOUT, &receiver, &mut on_line);
    for reader in readers { let _ = reader.join(); }
    let mut result = monitor;
    while let Ok(message) = receiver.try_recv() {
        match message {
            ProcessMessage::Line(stream, line) if result.is_ok() => {
                if let Some(failure) = on_line(stream, line) { result = Err(failure); }
            }
            ProcessMessage::LogFailure(message) if result.is_ok() => {
                result = Err(ProcessFailure { kind: FailureKind::ProcessFailure, message, cancelled: false, timed_out: false });
            }
            _ => {}
        }
    }
    drop(on_line);
    let exit = match result {
        Ok(exit) => exit,
        Err(failure) => { managed.finish(); return Err(failure); }
    };
    managed.finish();
    if !exit.success() {
        return Err(ProcessFailure {
            kind: FailureKind::ProcessFailure,
            message: format!("{phase} terminou com código {}.", exit.code().unwrap_or(-1)),
            cancelled: false,
            timed_out: false,
        });
    }
    Ok(())
}

fn internal_failure(message: impl Into<String>) -> ProcessFailure {
    ProcessFailure { kind: FailureKind::Internal, message: message.into(), cancelled: false, timed_out: false }
}

fn input_failure(message: impl Into<String>) -> ProcessFailure {
    ProcessFailure { kind: FailureKind::InvalidInput, message: message.into(), cancelled: false, timed_out: false }
}

fn execute_refinement_pipeline<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    directory: &Path,
    record: &mut RefinementOperationRecord,
    source: &generation::ResolvedGeometryRefinementSource,
    tools: &RefinementTools,
    cancelled: &AtomicBool,
) -> Result<RefinementCompleted, (String, ProcessFailure)> {
    let stage = "copying_source";
    progress_record(app, state, directory, record, stage,
        "Verificando e copiando o PLY/GLB originais para o staging de refinamento…", Some(0), Some(3))
        .map_err(|message| (stage.into(), internal_failure(message)))?;
    let source_ply_copy = directory.join("generated-original-copy.ply");
    let source_glb_copy = directory.join("generated-original-copy.glb");
    let source_ply_sha256 = copy_file_exclusive(&source.ply_path, &source_ply_copy, MAX_PLY_BYTES)
        .map_err(|message| (stage.into(), input_failure(message)))?;
    copy_file_exclusive(&source.glb_path, &source_glb_copy, MAX_REFINED_GLB_BYTES.max(128 * 1024 * 1024))
        .map_err(|message| (stage.into(), input_failure(message)))?;
    if source_ply_sha256.is_empty() || digest_file(&source.glb_path).ok().as_deref() != Some(source.summary.source_glb_sha256.as_str()) {
        return Err((stage.into(), input_failure("Os arquivos de origem mudaram durante a cópia.")));
    }
    record.source_ply_sha256 = Some(source_ply_sha256.clone());
    write_refinement_record(directory, record)
        .map_err(|message| (stage.into(), internal_failure(message)))?;
    if cancelled.load(Ordering::SeqCst) {
        return Err((stage.into(), ProcessFailure { kind: FailureKind::Cancelled,
            message: "Refinamento cancelado antes do processamento; os arquivos de origem permanecem preservados.".into(),
            cancelled: true, timed_out: false }));
    }

    let ply_header = parse_ply_header(&source_ply_copy)
        .map_err(|message| (stage.into(), input_failure(message)))?;
    let obj_path = directory.join("geometry-input.obj");
    let (obj_vertices, obj_faces) = convert_ply_copy_to_obj(&source_ply_copy, &obj_path)
        .map_err(|message| ("ply_to_obj".into(), input_failure(message)))?;
    if obj_vertices != ply_header.vertices as u64 || obj_faces != ply_header.faces as u64 {
        return Err(("ply_to_obj".into(), input_failure("A conversão PLY→OBJ alterou as contagens da malha.")));
    }

    let refined_obj = directory.join("generated-refined.obj");
    let unused_glb = directory.join("unused-no-bake.glb");
    let mut post_replay = Command::new(&tools.post_replay);
    post_replay
        .arg(&obj_path)
        .arg(&unused_glb)
        .args(["--geometry-res", "512", "--no-bake", "--faces", "150000", "--dump-geometry"])
        .arg(&refined_obj)
        .current_dir(&tools.post_replay_directory);
    run_process_stage(app, state, directory, record, cancelled, "post-replay", "postprocessing_geometry", 1, post_replay)
        .map_err(|failure| ("post-replay".into(), failure))?;
    let (_refined_vertices, refined_obj_faces) = validate_obj(&refined_obj)
        .map_err(|message| ("validating_geometry".into(), input_failure(message)))?;

    let blender_script = directory.join("studio3d_geometry_refinement.py");
    let mut script_file = OpenOptions::new().write(true).create_new(true).open(&blender_script)
        .map_err(|_| ("blender_export".into(), internal_failure("Não foi possível criar o script isolado do Blender.")))?;
    script_file.write_all(REFINEMENT_SCRIPT.as_bytes())
        .and_then(|_| script_file.sync_all())
        .map_err(|_| ("blender_export".into(), internal_failure("Não foi possível gravar o script isolado do Blender.")))?;
    let output_glb = directory.join("generated-refined-geometry-only.glb");
    let source_renders = directory.join("renders-source-raw");
    let refined_renders = directory.join("renders-refined");
    let validation_report = directory.join("geometry-refinement-report.json");
    let mut blender = Command::new(&tools.blender);
    blender
        .args(["--background", "--factory-startup", "--python-exit-code", "1", "--python"])
        .arg(&blender_script)
        .arg("--")
        .arg(&source_glb_copy)
        .arg(&refined_obj)
        .arg(&output_glb)
        .arg(&source_renders)
        .arg(&refined_renders)
        .arg(&validation_report)
        .current_dir(&tools.blender_directory);
    run_process_stage(app, state, directory, record, cancelled, "blender", "exporting_and_validating", 2, blender)
        .map_err(|failure| ("blender".into(), failure))?;

    progress_record(app, state, directory, record, "validating_result",
        "Validando GLB, topologia, tamanho e fidelidade de silhueta…", Some(2), Some(3))
        .map_err(|message| ("validating_result".into(), internal_failure(message)))?;
    let geometry = validate_geometry_only_glb(&output_glb)
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;
    let (report, silhouettes, triangle_difference) = validate_blender_report(
        &validation_report, &source_glb_copy, &output_glb, &geometry, refined_obj_faces,
    ).map_err(|message| ("validating_result".into(), input_failure(message)))?;
    let output_bytes = fs::metadata(&output_glb)
        .map_err(|_| ("validating_result".into(), input_failure("O GLB refinado não está disponível.")))?.len();
    let output_sha256 = digest_file(&output_glb)
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;
    verify_hash(&source.ply_path, &source_ply_sha256, "PLY de origem")
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;
    verify_hash(&source.glb_path, &source.summary.source_glb_sha256, "GLB de origem")
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;
    verify_hash(&source_ply_copy, &source_ply_sha256, "cópia PLY")
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;
    verify_hash(&source_glb_copy, &source.summary.source_glb_sha256, "cópia GLB")
        .map_err(|message| ("validating_result".into(), input_failure(message)))?;

    let (connected_parts, boundary_edges, non_manifold_edges, degenerate_triangles, topology_analysis) = topology_metrics(&report);
    let metrics = RefinementMetrics {
        source_vertices: source.summary.source_vertices,
        source_triangles: source.summary.source_triangles,
        vertices: geometry.vertices,
        triangles: geometry.triangles,
        bytes: output_bytes,
        sha256: output_sha256,
        connected_parts,
        boundary_edges,
        non_manifold_edges,
        degenerate_triangles,
        topology_analysis,
        silhouette_iou: silhouettes,
        blender_export_triangle_difference: triangle_difference,
        within_viewer_file_limit: output_bytes <= MAX_REFINED_GLB_BYTES,
        within_viewer_topology_limit: geometry.triangles <= 250_000,
    };
    let mut provenance = json!({
        "schemaVersion": 1,
        "engine": "trellis.cpp post-replay",
        "postReplayVersion": POST_REPLAY_VERSION,
        "postReplaySha256": POST_REPLAY_SHA256,
        "blenderVersion": report["blenderVersion"].clone(),
        "blenderSha256": BLENDER_SHA256,
        "sourceOperationId": source.summary.source_operation_id.clone(),
        "sourceGenerationMode": source.summary.generation_mode,
        "sourceReferenceAssetId": source.summary.reference_asset_id.clone(),
        "sourceGlbSha256": source.summary.source_glb_sha256.clone(),
        "sourcePlySha256": source_ply_sha256,
        "sourceGenerationProvenance": source.provenance.clone(),
        "parameters": {
            "geometryResolution": 512,
            "weldAndHoleFill": true,
            "narrowBandRemesh": true,
            "qemTargetFaces": 150000,
            "textureEnabled": false,
            "bakeEnabled": false,
            "cpuOnly": true,
            "sourceOrigin": "local_staging_copy",
            "resultOrigin": "local_refinement_staging",
        },
        "resultLabel": "Geometria refinada — aguardando revisão",
    });
    let warnings = report_warnings(&report, &metrics);
    // Preserve explicit non-readiness even when topology happens to be closed.
    if let Some(object) = provenance.as_object_mut() {
        object.insert("warnings".into(), serde_json::to_value(&warnings).unwrap_or(Value::Null));
        object.insert("animationReady".into(), Value::Bool(false));
    }
    Ok(RefinementCompleted {
        operation_id: record.operation_id.clone(),
        source_operation_id: source.summary.source_operation_id.clone(),
        reference_asset_id: source.summary.reference_asset_id.clone(),
        output_path: output_glb.display().to_string(),
        logs_directory: directory.display().to_string(),
        result_label: "Geometria refinada — aguardando revisão".into(),
        metrics,
        provenance,
        warnings,
    })
}

fn recover_interrupted_refinement(directory: &Path, mut record: RefinementOperationRecord) -> Result<RefinementSnapshot, String> {
    match &record.snapshot {
        RefinementSnapshot::Running(_) => {}
        snapshot => return Ok(snapshot.clone()),
    }
    record.snapshot = RefinementSnapshot::Failed(RefinementFailed {
        operation_id: record.operation_id.clone(),
        source_operation_id: record.source_operation_id.clone(),
        logs_directory: directory.display().to_string(),
        stage: "interrupted".into(),
        error: "O Normandy foi encerrado durante o refinamento. Os originais e os artefatos parciais permanecem preservados.".into(),
        cancelled: false,
        timed_out: false,
    });
    write_refinement_record(directory, &record)?;
    Ok(record.snapshot)
}

fn publish_refinement_terminal<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    operation_id: &str,
    snapshot: RefinementSnapshot,
) {
    match &snapshot {
        RefinementSnapshot::Completed(result) => { let _ = app.emit(COMPLETED_EVENT, result.clone()); }
        RefinementSnapshot::Failed(result) => { let _ = app.emit(FAILED_EVENT, result.clone()); }
        RefinementSnapshot::Running(_) => {}
    }
    if let Ok(mut terminal) = state.terminal.lock() {
        if terminal.len() >= 20 {
            if let Some(oldest) = terminal.keys().next().cloned() { terminal.remove(&oldest); }
        }
        terminal.insert(operation_id.into(), snapshot);
    }
    if let Ok(mut active) = state.active.lock() {
        if active.as_ref().is_some_and(|current| current.operation_id == operation_id) {
            *active = None;
        }
    }
}

#[allow(dead_code)]
fn mapped_postprocess_stage(line: &str) -> Option<&'static str> {
    if line.contains("[weld") || line.contains("weld2") { Some("weld") }
    else if line.contains("fill-holes") || line.contains("fill_small_holes") || line.contains("[fill ") { Some("hole_fill") }
    else if line.contains("remesh_dc") || line.contains("[remesh ") { Some("remesh") }
    else if line.contains("clean_mesh") || line.contains("drop_components") || line.contains("[clean+") { Some("cleanup") }
    else if line.contains("decimate_qem") || line.contains("[decimate ") { Some("qem") }
    else if line.contains("wrote geometry") { Some("validating_geometry") }
    else { None }
}

#[allow(dead_code)]
fn run_child_stage<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    directory: &Path,
    record: &mut RefinementOperationRecord,
    cancelled: &AtomicBool,
    phase: &'static str,
    progress_stage: &'static str,
    progress_step: u32,
    mut command: Command,
) -> Result<(), ProcessFailure> {
    progress_record(
        app, state, directory, record, progress_stage,
        if progress_step == 1 { "Executando o refinamento geométrico nativo CPU…" }
        else { "Convertendo para GLB e validando o resultado…" },
        Some(progress_step - 1), Some(3),
    ).map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;

    let stdout_log = generation::create_log_file(&directory.join(format!("{phase}.stdout.log")))
        .map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;
    let stderr_log = generation::create_log_file(&directory.join(format!("{phase}.stderr.log")))
        .map_err(|message| ProcessFailure { kind: FailureKind::Internal, message, cancelled: false, timed_out: false })?;
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let child = command.spawn().map_err(|error| ProcessFailure {
        kind: FailureKind::ProcessFailure,
        message: format!("Não foi possível iniciar a etapa {phase}: {error}"),
        cancelled: false,
        timed_out: false,
    })?;
    let mut managed = match ManagedChild::attach_named(child, phase) {
        Ok(child) => child,
        Err((mut child, message)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(ProcessFailure { kind: FailureKind::ProcessFailure, message, cancelled: false, timed_out: false });
        }
    };
    let stdout = managed.child.stdout.take().ok_or_else(|| ProcessFailure {
        kind: FailureKind::ProcessFailure, message: format!("A saída stdout de {phase} não pôde ser acompanhada."),
        cancelled: false, timed_out: false,
    })?;
    let stderr = managed.child.stderr.take().ok_or_else(|| ProcessFailure {
        kind: FailureKind::ProcessFailure, message: format!("A saída stderr de {phase} não pôde ser acompanhada."),
        cancelled: false, timed_out: false,
    })?;
    let (sender, receiver) = mpsc::channel();
    let readers = [
        generation::capture_output(stdout, OutputStream::Stdout, stdout_log, sender.clone()),
        generation::capture_output(stderr, OutputStream::Stderr, stderr_log, sender.clone()),
    ];
    drop(sender);
    let mut last_message = String::new();
    let mut on_line = |_stream: OutputStream, line: String| -> Option<ProcessFailure> {
        let clean = line.chars().take(500).collect::<String>();
        let stage = if phase == "post-replay" {
            mapped_postprocess_stage(&line).unwrap_or("postprocessing")
        } else if line.contains("Saved:") {
            "render_validation"
        } else {
            "blender_export"
        };
        let message = if clean.is_empty() { format!("Etapa {phase} em execução…") } else { clean };
        if message != last_message {
            last_message = message.clone();
            if let Err(error) = progress_record(app, state, directory, record, stage, &message,
                Some(progress_step - 1), Some(3)) {
                return Some(ProcessFailure { kind: FailureKind::Internal, message: error, cancelled: false, timed_out: false });
            }
        }
        None
    };
    let monitored = generation::monitor_child(&mut managed, cancelled, DEFAULT_TIMEOUT, &receiver, &mut on_line);
    for reader in readers { let _ = reader.join(); }
    let mut monitor = monitored;
    while let Ok(message) = receiver.try_recv() {
        match message {
            ProcessMessage::Line(stream, line) => {
                if monitor.is_ok() {
                    if let Some(failure) = on_line(stream, line) { monitor = Err(failure); }
                }
            }
            ProcessMessage::LogFailure(message) => {
                if monitor.is_ok() {
                    monitor = Err(ProcessFailure { kind: FailureKind::ProcessFailure, message, cancelled: false, timed_out: false });
                }
            }
        }
    }
    drop(on_line);
    let status = match monitor {
        Ok(status) => status,
        Err(failure) => { managed.finish(); return Err(failure); }
    };
    managed.finish();
    if !status.success() {
        return Err(ProcessFailure {
            kind: FailureKind::ProcessFailure,
            message: format!("A etapa {phase} terminou com código {}.", status.code().unwrap_or(-1)),
            cancelled: false,
            timed_out: false,
        });
    }
    Ok(())
}

struct PlyHeader {
    vertices: usize,
    faces: usize,
    vertex_stride: usize,
    body_offset: usize,
}

#[derive(Debug, Clone)]
struct RefinementTools {
    post_replay_directory: PathBuf,
    post_replay: PathBuf,
    blender_directory: PathBuf,
    blender: PathBuf,
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_ply_header(path: &Path) -> Result<PlyHeader, String> {
    let bytes = MAX_PLY_BYTES;
    let file_size = fs::symlink_metadata(path)
        .map_err(|_| "O PLY de origem não está acessível no staging.".to_string())?;
    if !file_size.is_file() || file_size.file_type().is_symlink() || file_size.len() < 64 || file_size.len() > bytes {
        return Err("O PLY de origem não passou na validação de arquivo/tamanho.".into());
    }
    let mut reader = BufReader::new(File::open(path).map_err(|_| "Não foi possível ler o PLY de origem.".to_string())?);
    let mut header = Vec::<String>::new();
    let mut line_bytes = Vec::new();
    let mut header_bytes = 0_usize;
    let mut finished = false;
    loop {
        line_bytes.clear();
        let count = reader.read_until(b'\n', &mut line_bytes)
            .map_err(|_| "Falha ao ler o cabeçalho PLY.".to_string())?;
        if count == 0 { break; }
        header_bytes = header_bytes.saturating_add(count);
        if header_bytes > 64 * 1024 { return Err("O cabeçalho PLY excede 64 KiB.".into()); }
        let line = std::str::from_utf8(&line_bytes)
            .map_err(|_| "O cabeçalho PLY não é ASCII/UTF-8 válido.".to_string())?
            .trim_end_matches(['\r', '\n']);
        header.push(line.to_string());
        if line == "end_header" { finished = true; break; }
    }
    if !finished || header.first().map(String::as_str) != Some("ply")
        || !header.iter().any(|line| line == "format binary_little_endian 1.0") {
        return Err("O PLY precisa usar binary_little_endian 1.0.".into());
    }
    let parse_element = |name: &str| -> Result<usize, String> {
        let prefix = format!("element {name} ");
        let line = header.iter().find(|line| line.starts_with(&prefix))
            .ok_or_else(|| format!("O cabeçalho PLY não declara element {name}."))?;
        let count = line[prefix.len()..].parse::<usize>()
            .map_err(|_| format!("A contagem PLY de {name} está inválida."))?;
        if count == 0 || count > i32::MAX as usize {
            return Err(format!("A contagem PLY de {name} excede o limite permitido."));
        }
        Ok(count)
    };
    let vertices = parse_element("vertex")?;
    let faces = parse_element("face")?;
    let property_lines = header.iter().filter(|line| line.starts_with("property "))
        .map(String::as_str).collect::<Vec<_>>();
    if property_lines.len() < 4 || property_lines[..3] != [
        "property float x", "property float y", "property float z",
    ] {
        return Err("O PLY precisa armazenar posições float x/y/z em ordem.".into());
    }
    let vertex_stride = if property_lines.len() == 4
        && property_lines[3] == "property list uchar int vertex_indices" {
        12
    } else if property_lines.len() == 7
        && property_lines[3..6] == ["property uchar red", "property uchar green", "property uchar blue"]
        && property_lines[6] == "property list uchar int vertex_indices" {
        15
    } else {
        return Err("O PLY precisa conter xyz, RGB opcional e faces list uchar/int vertex_indices.".into());
    };
    let body_size = (vertices as u64).checked_mul(vertex_stride as u64)
        .and_then(|size| size.checked_add((faces as u64).checked_mul(13)?))
        .ok_or("O tamanho calculado do PLY excede o limite numérico.")?;
    if (header_bytes as u64).checked_add(body_size) != Some(file_size.len()) {
        return Err("O corpo PLY está truncado ou possui dados extras.".into());
    }
    Ok(PlyHeader { vertices, faces, vertex_stride, body_offset: header_bytes })
}

fn convert_ply_copy_to_obj(ply_path: &Path, obj_path: &Path) -> Result<(u64, u64), String> {
    let header = parse_ply_header(ply_path)?;
    let mut reader = BufReader::with_capacity(1024 * 1024,
        File::open(ply_path).map_err(|_| "Não foi possível abrir a cópia PLY.".to_string())?);
    reader.seek(SeekFrom::Start(header.body_offset as u64))
        .map_err(|_| "Não foi possível posicionar a cópia PLY após o cabeçalho.".to_string())?;
    let output = OpenOptions::new().write(true).create_new(true).open(obj_path)
        .map_err(|_| "Não foi possível criar o OBJ temporário de refinamento.".to_string())?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, output);
    writeln!(writer, "# temporary triangle OBJ converted from preserved TRELLIS PLY")
        .map_err(|_| "Falha ao iniciar o OBJ temporário.".to_string())?;
    let mut vertex = vec![0_u8; header.vertex_stride];
    for _ in 0..header.vertices {
        reader.read_exact(&mut vertex).map_err(|_| "PLY truncado na tabela de vértices.".to_string())?;
        let x = f32::from_le_bytes(vertex[0..4].try_into().map_err(|_| "Coordenada PLY x inválida.")?);
        let y = f32::from_le_bytes(vertex[4..8].try_into().map_err(|_| "Coordenada PLY y inválida.")?);
        let z = f32::from_le_bytes(vertex[8..12].try_into().map_err(|_| "Coordenada PLY z inválida.")?);
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err("O PLY contém coordenadas NaN/Inf.".into());
        }
        writeln!(writer, "v {x:.9} {y:.9} {z:.9}")
            .map_err(|_| "Falha ao escrever os vértices OBJ.".to_string())?;
    }
    let mut face = [0_u8; 13];
    for face_id in 0..header.faces {
        reader.read_exact(&mut face).map_err(|_| "PLY truncado na tabela de faces.".to_string())?;
        if face[0] != 3 { return Err(format!("A face PLY {face_id} não é triangular.")); }
        let indices = [
            i32::from_le_bytes(face[1..5].try_into().map_err(|_| "Índice PLY inválido.")?),
            i32::from_le_bytes(face[5..9].try_into().map_err(|_| "Índice PLY inválido.")?),
            i32::from_le_bytes(face[9..13].try_into().map_err(|_| "Índice PLY inválido.")?),
        ];
        if indices.iter().any(|index| *index < 0 || *index as usize >= header.vertices) {
            return Err(format!("A face PLY {face_id} contém índice fora da malha."));
        }
        writeln!(writer, "f {} {} {}", indices[0] + 1, indices[1] + 1, indices[2] + 1)
            .map_err(|_| "Falha ao escrever as faces OBJ.".to_string())?;
    }
    writer.flush().map_err(|_| "Falha ao concluir o OBJ temporário.".to_string())?;
    writer.get_ref().sync_all().map_err(|_| "Falha ao sincronizar o OBJ temporário.".to_string())?;
    require_regular_file(obj_path, MAX_OBJ_BYTES, "OBJ temporário")?;
    Ok((header.vertices as u64, header.faces as u64))
}

fn validate_geometry_only_glb(path: &Path) -> Result<super::studio3d_generation::GeometryReport, String> {
    require_regular_file(path, MAX_REFINED_GLB_BYTES, "GLB geometry-only refinado")?;
    let bytes = fs::read(path).map_err(|_| "Não foi possível ler o GLB refinado.".to_string())?;
    let geometry = super::studio3d_generation::validate_glb_geometry(&bytes)
        .map_err(|error| format!("O GLB refinado falhou a validação geométrica: {error}"))?;
    if bytes.len() < 20 || bytes.get(0..4) != Some(b"glTF") {
        return Err("Cabeçalho GLB refinado inválido.".into());
    }
    let json_length = u32::from_le_bytes(bytes[12..16].try_into().map_err(|_| "Tamanho de JSON GLB inválido.")?) as usize;
    let json_type = u32::from_le_bytes(bytes[16..20].try_into().map_err(|_| "Tipo de chunk JSON GLB inválido.")?);
    if json_type != 0x4e4f534a || 20_usize.checked_add(json_length).is_none_or(|end| end > bytes.len()) {
        return Err("Chunk JSON do GLB refinado inválido.".into());
    }
    let document: Value = serde_json::from_slice(&bytes[20..20 + json_length])
        .map_err(|_| "O chunk JSON do GLB refinado está malformado.".to_string())?;
    for field in ["materials", "textures", "images"] {
        if document.get(field).and_then(Value::as_array).is_some_and(|values| !values.is_empty()) {
            return Err(format!("O GLB refinado contém {field}; a etapa precisa ser geometry-only."));
        }
    }
    if document.get("meshes").and_then(Value::as_array).is_none_or(|meshes| meshes.is_empty()) {
        return Err("O GLB refinado não contém meshes.".into());
    }
    for primitive in document["meshes"].as_array().into_iter().flatten()
        .flat_map(|mesh| mesh["primitives"].as_array().into_iter().flatten()) {
        if primitive["attributes"].get("TEXCOORD_0").is_some() || primitive.get("material").is_some() {
            return Err("O GLB refinado contém UV ou material, não é geometry-only.".into());
        }
    }
    Ok(geometry)
}

fn validate_blender_report(
    path: &Path,
    source_glb_copy: &Path,
    output_glb: &Path,
    geometry: &super::studio3d_generation::GeometryReport,
    obj_faces: u64,
) -> Result<(Value, Value, i64), String> {
    require_regular_file(path, MAX_REPORT_BYTES, "Relatório de validação Blender")?;
    let report: Value = serde_json::from_slice(&fs::read(path)
        .map_err(|_| "Não foi possível ler o relatório Blender.".to_string())?)
        .map_err(|_| "O relatório Blender está malformado.".to_string())?;
    if report["schema"] != "normandy-studio3d-geometry-refinement-v1"
        || report["status"] != "completed_for_manual_review"
        || report["refinedGeometryOnly"]["path"].as_str() != Some(output_glb.to_string_lossy().as_ref())
        || report["sourceRaw"]["path"].as_str() != Some(source_glb_copy.to_string_lossy().as_ref())
        || report["sourceRaw"]["sha256"].as_str() != Some(digest_file(source_glb_copy)?.as_str())
        || report["refinedGeometryOnly"]["sha256"].as_str() != Some(digest_file(output_glb)?.as_str())
        || report["refinedGeometryOnly"]["bytes"].as_u64() != Some(fs::metadata(output_glb)
            .map_err(|_| "Não foi possível ler o tamanho do GLB refinado.".to_string())?.len())
        || report["refinedGeometryOnly"]["gltf"]["triangles"].as_u64() != Some(geometry.triangles)
        || report["blenderExport"]["objTriangles"].as_u64() != Some(obj_faces)
    {
        return Err("O relatório Blender não corresponde ao GLB refinado ou ao GLB de origem.".into());
    }
    let gltf = &report["refinedGeometryOnly"]["gltf"];
    if gltf["uvPrimitiveCount"].as_u64() != Some(0)
        || gltf["materialCount"].as_u64() != Some(0)
        || gltf["textureCount"].as_u64() != Some(0)
        || gltf["imageCount"].as_u64() != Some(0)
    {
        return Err("O relatório Blender não confirma GLB geometry-only sem recursos de textura.".into());
    }
    let silhouettes = report.get("silhouetteComparisonToRaw")
        .and_then(Value::as_object)
        .ok_or("O relatório Blender não contém a comparação de silhueta.")?;
    if !["front", "side", "top", "perspective"].iter().all(|view| {
        silhouettes.get(*view).and_then(|metrics| metrics["intersectionOverUnion"].as_f64())
            .is_some_and(|iou| iou.is_finite() && (0.0..=1.0).contains(&iou))
    }) {
        return Err("O relatório Blender contém métricas de silhueta inválidas/incompletas.".into());
    }
    let exported = report["blenderExport"]["triangleCountDifference"].as_i64()
        .ok_or("O relatório Blender não informa a diferença de triângulos na exportação.")?;
    let silhouettes_value = Value::Object(silhouettes.clone());
    Ok((report, silhouettes_value, exported))
}

fn digest_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|_| format!("Não foi possível ler {}.", path.display()))?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 128 * 1024];
    loop {
        let size = file.read(&mut buffer).map_err(|_| "Falha ao calcular SHA-256 de um arquivo experimental.".to_string())?;
        if size == 0 { break; }
        hash.update(&buffer[..size]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn require_regular_file(path: &Path, max_bytes: u64, description: &str) -> Result<u64, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| format!("{description} ausente ou inacessível: {}.", path.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() == 0 || metadata.len() > max_bytes {
        return Err(format!("{description} não passou na validação de arquivo/tamanho: {}.", path.display()));
    }
    Ok(metadata.len())
}

fn verify_hash(path: &Path, expected: &str, description: &str) -> Result<(), String> {
    if digest_file(path)? != expected {
        return Err(format!("SHA-256 do {description} não corresponde ao artefato original."));
    }
    Ok(())
}

fn local_app_data() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "LOCALAPPDATA não está disponível para localizar o Blender portátil.".into())
}

fn trusted_directory(path: &Path, description: &str) -> Result<(), String> {
    super::studio3d_trellis::validate_directory_chain(path)
        .map_err(|_| format!("O diretório de {description} não é seguro: {}.", path.display()))
}

fn post_replay_directory(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(resource) = app.path().resource_dir() {
        let bundled = resource.join("trellis-post-replay-v0.8.1-cpu");
        if bundled.join("post-replay.exe").is_file() {
            return Ok(bundled);
        }
    }
    if cfg!(debug_assertions) {
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or("Não foi possível localizar o workspace Normandy.")?;
        return Ok(workspace.join("references/normandy-4e1-geometry-only-review/post-replay-v0.8.1-cpu/build-cpu"));
    }
    Err("post-replay CPU v0.8.1 não está empacotado nesta instalação.".into())
}

fn resolve_tools(app: &AppHandle) -> Result<RefinementTools, String> {
    let post_replay_directory = post_replay_directory(app)?;
    trusted_directory(&post_replay_directory, "post-replay")?;
    let post_replay = post_replay_directory.join("post-replay.exe");
    require_regular_file(&post_replay, 64 * 1024 * 1024, "Executável post-replay")?;
    verify_hash(&post_replay, POST_REPLAY_SHA256, "post-replay CPU v0.8.1")?;
    for (name, expected) in GGML_DLLS {
        let dll = post_replay_directory.join(name);
        require_regular_file(&dll, 128 * 1024 * 1024, "Dependência post-replay")?;
        verify_hash(&dll, expected, name)?;
    }

    let blender_directory = local_app_data()?
        .join("Normandy")
        .join("Tools")
        .join("Blender")
        .join("blender-5.3.0-windows-x64");
    trusted_directory(&blender_directory, "Blender portátil")?;
    let blender = blender_directory.join("blender.exe");
    require_regular_file(&blender, 256 * 1024 * 1024, "Blender portátil")?;
    verify_hash(&blender, BLENDER_SHA256, "Blender 5.3.0 portátil")?;
    Ok(RefinementTools { post_replay_directory, post_replay, blender_directory, blender })
}

fn copy_file_exclusive(source: &Path, destination: &Path, max_bytes: u64) -> Result<String, String> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|_| format!("Arquivo de origem ausente: {}.", source.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() == 0 || metadata.len() > max_bytes {
        return Err(format!("Arquivo de origem inseguro ou acima do limite: {}.", source.display()));
    }
    let mut input = File::open(source).map_err(|_| "Não foi possível abrir o arquivo de origem para cópia.".to_string())?;
    let mut output = OpenOptions::new().write(true).create_new(true).open(destination)
        .map_err(|_| format!("Não foi possível criar a cópia isolada {}.", destination.display()))?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 128 * 1024];
    let mut copied = 0_u64;
    loop {
        let count = input.read(&mut buffer).map_err(|_| "Falha ao ler o arquivo de origem.".to_string())?;
        if count == 0 { break; }
        copied = copied.saturating_add(count as u64);
        if copied > max_bytes || copied > metadata.len() {
            return Err("O tamanho do arquivo de origem mudou durante a cópia.".into());
        }
        output.write_all(&buffer[..count]).map_err(|_| "Falha ao gravar a cópia isolada.".to_string())?;
        hash.update(&buffer[..count]);
    }
    output.sync_all().map_err(|_| "Falha ao sincronizar a cópia isolada.".to_string())?;
    if copied != metadata.len() {
        return Err("O tamanho do arquivo de origem mudou durante a cópia.".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}

#[allow(dead_code)]
fn inspect_ply(path: &Path) -> Result<PlyHeader, String> {
    parse_ply_header(path)
}

#[allow(dead_code)]
fn convert_ply_copy_to_obj_legacy(ply_path: &Path, obj_path: &Path) -> Result<(usize, usize), String> {
    let header = inspect_ply(ply_path)?;
    let file = File::open(ply_path).map_err(|_| "Não foi possível abrir a cópia PLY.".to_string())?;
    let mut reader = BufReader::new(file);
    reader.seek(SeekFrom::Start(header.body_offset as u64))
        .map_err(|_| "Não foi possível posicionar o leitor após o cabeçalho PLY.".to_string())?;
    let output = OpenOptions::new().write(true).create_new(true).open(obj_path)
        .map_err(|_| format!("Não foi possível criar o OBJ temporário {}.", obj_path.display()))?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, output);
    writeln!(writer, "# temporary geometry-only conversion from preserved PLY")
        .map_err(|_| "Falha ao iniciar o OBJ temporário.".to_string())?;
    let mut vertex = vec![0_u8; header.vertex_stride];
    for _ in 0..header.vertices {
        reader.read_exact(&mut vertex).map_err(|_| "PLY truncado na tabela de vértices.".to_string())?;
        let x = f32::from_le_bytes(vertex[0..4].try_into().map_err(|_| "x PLY inválido.")?);
        let y = f32::from_le_bytes(vertex[4..8].try_into().map_err(|_| "y PLY inválido.")?);
        let z = f32::from_le_bytes(vertex[8..12].try_into().map_err(|_| "z PLY inválido.")?);
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err("O PLY contém coordenadas NaN/Inf.".into());
        }
        writeln!(writer, "v {x:.9} {y:.9} {z:.9}")
            .map_err(|_| "Falha ao gravar vértices no OBJ.".to_string())?;
    }
    let mut face = [0_u8; 13];
    for face_index in 0..header.faces {
        reader.read_exact(&mut face).map_err(|_| "PLY truncado na tabela de faces.".to_string())?;
        if face[0] != 3 {
            return Err(format!("Face PLY {face_index} não é triangular."));
        }
        let indices = [
            i32::from_le_bytes(face[1..5].try_into().map_err(|_| "Índice PLY inválido.")?),
            i32::from_le_bytes(face[5..9].try_into().map_err(|_| "Índice PLY inválido.")?),
            i32::from_le_bytes(face[9..13].try_into().map_err(|_| "Índice PLY inválido.")?),
        ];
        if indices.iter().any(|index| *index < 0 || *index as usize >= header.vertices) {
            return Err(format!("Face PLY {face_index} referencia índice fora da malha."));
        }
        writeln!(writer, "f {} {} {}", indices[0] + 1, indices[1] + 1, indices[2] + 1)
            .map_err(|_| "Falha ao gravar faces no OBJ.".to_string())?;
    }
    writer.flush().map_err(|_| "Falha ao concluir o OBJ temporário.".to_string())?;
    writer.get_ref().sync_all().map_err(|_| "Falha ao sincronizar o OBJ temporário.".to_string())?;
    let size = fs::metadata(obj_path).map_err(|_| "Não foi possível validar o OBJ temporário.".to_string())?.len();
    if size == 0 || size > MAX_OBJ_BYTES {
        return Err("O OBJ convertido está vazio ou excede 512 MiB.".into());
    }
    Ok((header.vertices, header.faces))
}

fn handle_failed_stage<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &TrellisRefinementState,
    directory: &Path,
    record: &mut RefinementOperationRecord,
    stage: &str,
    failure: ProcessFailure,
) -> RefinementSnapshot {
    let snapshot = RefinementSnapshot::Failed(RefinementFailed {
        operation_id: record.operation_id.clone(),
        source_operation_id: record.source_operation_id.clone(),
        logs_directory: directory.display().to_string(),
        stage: stage.into(),
        error: failure.message.chars().take(2_000).collect(),
        cancelled: failure.cancelled,
        timed_out: failure.timed_out,
    });
    record.snapshot = snapshot.clone();
    let _ = write_refinement_record(directory, record);
    publish_refinement_terminal(app, state, &record.operation_id, snapshot.clone());
    snapshot
}

fn run_refinement_worker<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: TrellisRefinementState,
    directory: PathBuf,
    mut record: RefinementOperationRecord,
    source: generation::ResolvedGeometryRefinementSource,
    tools: RefinementTools,
    cancelled: Arc<AtomicBool>,
) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        execute_refinement_pipeline(&app, &state, &directory, &mut record, &source, &tools, &cancelled)
    }));
    let snapshot = match result {
        Ok(Ok(completed)) => RefinementSnapshot::Completed(completed),
        Ok(Err((stage, failure))) => {
            if cancelled.load(Ordering::SeqCst) && !failure.cancelled {
                let failure = ProcessFailure {
                    kind: FailureKind::Cancelled,
                    message: "Refinamento cancelado; original, Asset e versões anteriores foram preservados.".into(),
                    cancelled: true,
                    timed_out: false,
                };
                handle_failed_stage(&app, &state, &directory, &mut record, &stage, failure)
            } else {
                handle_failed_stage(&app, &state, &directory, &mut record, &stage, failure)
            }
        }
        Err(_) => handle_failed_stage(&app, &state, &directory, &mut record, "internal",
            internal_failure("O worker de refinamento foi interrompido por uma falha interna; os originais foram preservados.")),
    };
    if matches!(snapshot, RefinementSnapshot::Completed(_)) {
        record.snapshot = snapshot.clone();
        if let Err(message) = write_refinement_record(&directory, &record) {
            let failed = RefinementSnapshot::Failed(RefinementFailed {
                operation_id: record.operation_id.clone(),
                source_operation_id: record.source_operation_id.clone(),
                logs_directory: directory.display().to_string(),
                stage: "persisting_result".into(),
                error: message,
                cancelled: false,
                timed_out: false,
            });
            publish_refinement_terminal(&app, &state, &record.operation_id, failed);
        } else {
            publish_refinement_terminal(&app, &state, &record.operation_id, snapshot);
        }
    }
    super::studio3d_generation::release_gpu_generation(&record.operation_id);
}

fn refinement_directory(app: &AppHandle, operation_id: &str) -> Result<PathBuf, String> {
    if !safe_refinement_id(operation_id) {
        return Err("O identificador do refinamento é inválido.".into());
    }
    let app_local = app.path().app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o staging de refinamento.".to_string())?;
    let mut matches = Vec::new();
    for root in refinement_stage_roots(&app_local)? {
        let directory = root.join(operation_id);
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => matches.push(directory),
            Ok(_) => return Err("O diretório de refinamento não é seguro.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Não foi possível validar o staging de refinamento.".into()),
        }
    }
    if matches.len() != 1 {
        return Err(if matches.is_empty() {
            "A operação de refinamento não existe nos stagings permitidos deste perfil.".into()
        } else {
            "A operação de refinamento existe em mais de um perfil; a seleção é ambígua.".into()
        });
    }
    let directory = matches.remove(0);
    super::studio3d_trellis::validate_directory_chain(&directory)?;
    if directory.file_name().and_then(|name| name.to_str()) != Some(operation_id) {
        return Err("O diretório de refinamento não corresponde à operação.".into());
    }
    Ok(directory)
}

fn completed_result(record: &RefinementOperationRecord) -> Result<&RefinementCompleted, String> {
    match &record.snapshot {
        RefinementSnapshot::Completed(result) => Ok(result),
        _ => Err("A revisão só está disponível após a conclusão do refinamento.".into()),
    }
}

fn review_record(record: &RefinementOperationRecord) -> GeometryReviewRecord {
    record.review.clone().unwrap_or_default()
}

fn append_review_decision(
    review: &mut GeometryReviewRecord,
    decision: GeometryReviewDecision,
    notes: &str,
    geometry_sha256: &str,
    reviewed_at: u64,
    approved_snapshot_sha256: Option<&str>,
) -> Result<(), String> {
    if review.history.len() >= 100 || notes.len() > 2_000
        || notes.chars().any(|character| character.is_control() && character != '\n' && character != '\t')
        || !valid_sha256(geometry_sha256) {
        return Err("A decisão não passou na validação do histórico de revisão.".into());
    }
    if decision == GeometryReviewDecision::ApprovedVisualForTexturing {
        let snapshot_sha = approved_snapshot_sha256
            .filter(|sha| sha.eq_ignore_ascii_case(geometry_sha256))
            .ok_or("A aprovação visual exige um snapshot imutável com o SHA-256 da malha.")?;
        review.approved_snapshot_sha256 = Some(snapshot_sha.to_ascii_lowercase());
    }
    review.history.push(GeometryReviewEntry {
        decision,
        reviewed_at,
        notes: notes.trim().to_string(),
        geometry_sha256: geometry_sha256.to_ascii_lowercase(),
    });
    Ok(())
}

fn review_summary(directory: &Path, record: &RefinementOperationRecord) -> Result<RefinementReviewSummary, String> {
    let result = completed_result(record)?;
    if let Some(review) = record.review.as_ref() {
        if let Some(approved_sha256) = review.approved_snapshot_sha256.as_deref() {
            verify_approved_snapshot(directory, result, approved_sha256)?;
        }
    }
    let reference_filename = record.source_generation_provenance["referenceFilename"]
        .as_str().filter(|value| value.len() <= 180)
        .unwrap_or("Referência TRELLIS").to_string();
    Ok(RefinementReviewSummary {
        operation_id: result.operation_id.clone(),
        source_operation_id: result.source_operation_id.clone(),
        reference_asset_id: result.reference_asset_id.clone(),
        reference_filename,
        source_glb_sha256: record.source_glb_sha256.clone(),
        result_label: result.result_label.clone(),
        metrics: result.metrics.clone(),
        warnings: result.warnings.clone(),
        review: review_record(record),
    })
}

fn verify_approved_snapshot(directory: &Path, result: &RefinementCompleted, expected_sha256: &str) -> Result<(), String> {
    if expected_sha256 != result.metrics.sha256 {
        return Err("O SHA-256 do snapshot aprovado não corresponde à geometria refinada.".into());
    }
    let path = directory.join(format!("generated-refined-geometry-only.approved-{expected_sha256}.glb"));
    require_regular_file(&path, MAX_REFINED_GLB_BYTES, "Snapshot aprovado")?;
    verify_hash(&path, expected_sha256, "snapshot aprovado")
}

fn immutable_approved_snapshot(
    directory: &Path,
    result: &RefinementCompleted,
) -> Result<String, String> {
    let source = directory.join("generated-refined-geometry-only.glb");
    if PathBuf::from(&result.output_path) != source {
        return Err("O caminho do refinamento não corresponde ao staging esperado.".into());
    }
    verify_hash(&source, &result.metrics.sha256, "geometria refinada antes da aprovação")?;
    let snapshot = directory.join(format!("generated-refined-geometry-only.approved-{}.glb", result.metrics.sha256));
    match fs::symlink_metadata(&snapshot) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            require_regular_file(&snapshot, MAX_REFINED_GLB_BYTES, "Snapshot aprovado")?;
            verify_hash(&snapshot, &result.metrics.sha256, "snapshot aprovado")?;
        }
        Ok(_) => return Err("O caminho do snapshot aprovado não é um arquivo regular.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let copied_hash = copy_file_exclusive(&source, &snapshot, MAX_REFINED_GLB_BYTES)?;
            if copied_hash != result.metrics.sha256 {
                return Err("O SHA-256 do snapshot não corresponde à malha aprovada.".into());
            }
            let mut permissions = fs::metadata(&snapshot)
                .map_err(|_| "Não foi possível proteger o snapshot aprovado.".to_string())?.permissions();
            permissions.set_readonly(true);
            fs::set_permissions(&snapshot, permissions)
                .map_err(|_| "Não foi possível marcar o snapshot aprovado como somente leitura.".to_string())?;
        }
        Err(_) => return Err("Não foi possível verificar o snapshot aprovado.".into()),
    }
    Ok(result.metrics.sha256.clone())
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_sources(
    app: AppHandle,
) -> Result<Vec<generation::GeometryRefinementSourceSummary>, String> {
    generation::list_geometry_refinement_sources(&app)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_reviews(
    app: AppHandle,
) -> Result<Vec<RefinementReviewSummary>, String> {
    let app_local = app.path().app_local_data_dir()
        .map_err(|_| "Não foi possível localizar as revisões geométricas.".to_string())?;
    let mut directories = Vec::new();
    let mut seen_operations = std::collections::HashSet::new();
    for root in refinement_stage_roots(&app_local)? {
        let entries = fs::read_dir(&root)
            .map_err(|_| "Não foi possível listar os refinamentos em staging.".to_string())?;
        for entry in entries {
            if directories.len() >= 100 { break; }
            let entry = match entry { Ok(entry) => entry, Err(_) => continue };
            let path = entry.path();
            let metadata = match fs::symlink_metadata(&path) { Ok(metadata) => metadata, Err(_) => continue };
            let operation_id = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
            if metadata.is_dir() && !metadata.file_type().is_symlink()
                && safe_refinement_id(operation_id) && seen_operations.insert(operation_id.to_string()) {
                directories.push((metadata.modified().ok(), path));
            }
        }
    }
    directories.sort_by(|left, right| right.0.cmp(&left.0));
    let mut results = Vec::new();
    for (_, directory) in directories {
        let Some(operation_id) = directory.file_name().and_then(|name| name.to_str()) else { continue; };
        let Ok(record) = read_refinement_record(&directory) else { continue; };
        if record.operation_id != operation_id || !matches!(record.snapshot, RefinementSnapshot::Completed(_)) { continue; }
        if let Ok(summary) = review_summary(&directory, &record) { results.push(summary); }
        if results.len() >= 50 { break; }
    }
    Ok(results)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_review(
    operation_id: String,
    decision: GeometryReviewDecision,
    notes: String,
    app: AppHandle,
) -> Result<GeometryReviewRecord, String> {
    let directory = refinement_directory(&app, &operation_id)?;
    let mut record = read_refinement_record(&directory)?;
    let result = completed_result(&record)?.clone();
    let output = directory.join("generated-refined-geometry-only.glb");
    require_regular_file(&output, MAX_REFINED_GLB_BYTES, "GLB refinado")?;
    verify_hash(&output, &result.metrics.sha256, "GLB refinado durante a revisão")?;

    let approved_snapshot_sha256 = if decision == GeometryReviewDecision::ApprovedVisualForTexturing {
        Some(immutable_approved_snapshot(&directory, &result)?)
    } else {
        None
    };
    let mut review = review_record(&record);
    let reviewed_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis().min(u64::MAX as u128) as u64);
    append_review_decision(
        &mut review,
        decision,
        &notes,
        &result.metrics.sha256,
        reviewed_at,
        approved_snapshot_sha256.as_deref(),
    )?;
    record.review = Some(review.clone());
    write_refinement_record(&directory, &record)?;
    Ok(review)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_read_source(
    operation_id: String,
    app: AppHandle,
) -> Result<RefinementSourcePreview, String> {
    let directory = refinement_directory(&app, &operation_id)?;
    let record = read_refinement_record(&directory)?;
    completed_result(&record)?;
    let source = generation::resolve_geometry_refinement_source(&app, &record.source_operation_id)?;
    if source.summary.source_glb_sha256 != record.source_glb_sha256 {
        return Err("O GLB anterior não corresponde ao hash de origem desta revisão.".into());
    }
    let size = require_regular_file(&source.glb_path, MAX_REFINED_GLB_BYTES, "GLB anterior para comparação")?;
    verify_hash(&source.glb_path, &record.source_glb_sha256, "GLB anterior para comparação")?;
    let bytes = fs::read(&source.glb_path).map_err(|_| "Não foi possível ler o GLB anterior para comparação.".to_string())?;
    if bytes.len() as u64 != size { return Err("O tamanho do GLB anterior mudou durante a leitura.".into()); }
    Ok(RefinementSourcePreview {
        operation_id: operation_id.clone(),
        source_operation_id: record.source_operation_id.clone(),
        filename: "generated-original-copy.glb".into(),
        mime: "model/gltf-binary".into(),
        size,
        sha256: record.source_glb_sha256.clone(),
        data_url: format!("data:model/gltf-binary;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)),
    })
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_read_approved(
    operation_id: String,
    app: AppHandle,
) -> Result<ApprovedGeometryPreview, String> {
    let directory = refinement_directory(&app, &operation_id)?;
    let record = read_refinement_record(&directory)?;
    let result = completed_result(&record)?;
    let review = review_record(&record);
    if review.history.last().is_none_or(|entry| entry.decision != GeometryReviewDecision::ApprovedVisualForTexturing) {
        return Err("A cópia aprovada só pode ser lida quando a decisão mais recente for Aprovar visualmente.".into());
    }
    let approved_sha256 = review.approved_snapshot_sha256.as_deref()
        .ok_or("A decisão aprovada não possui um snapshot imutável registrado.")?;
    verify_approved_snapshot(&directory, result, approved_sha256)?;
    let path = directory.join(format!("generated-refined-geometry-only.approved-{approved_sha256}.glb"));
    let metadata = fs::metadata(&path)
        .map_err(|_| "O snapshot aprovado não está disponível para cadastro.".to_string())?;
    if !metadata.permissions().readonly() {
        return Err("O snapshot aprovado deixou de estar marcado como somente leitura.".into());
    }
    let bytes = fs::read(&path).map_err(|_| "Não foi possível ler o snapshot aprovado.".to_string())?;
    let approved_at = review.history.last().map_or(0, |entry| entry.reviewed_at);
    Ok(ApprovedGeometryPreview {
        operation_id: result.operation_id.clone(),
        source_operation_id: result.source_operation_id.clone(),
        filename: "generated-refined-geometry-only.approved.glb".into(),
        mime: "model/gltf-binary".into(),
        size: metadata.len(),
        sha256: approved_sha256.into(),
        data_url: format!("data:model/gltf-binary;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)),
        approved_at,
    })
}

#[tauri::command]
pub(super) async fn studio3d_trellis_refinement_mark_registered(
    operation_id: String,
    asset_id: String,
    item_id: String,
    app: AppHandle,
) -> Result<GeometryReviewRecord, String> {
    if !valid_sha256(&asset_id) || !valid_studio_item_id(&item_id) {
        return Err("O Asset ID ou item do cadastro confirmado é inválido.".into());
    }
    let assets = super::project_assets::personal_assets_list(app.clone()).await?;
    if !assets.iter().any(|asset| asset.asset_id.eq_ignore_ascii_case(&asset_id)
        && asset.sha256.eq_ignore_ascii_case(&asset_id) && asset.mime == "model/gltf-binary"
        && asset.file_available) {
        return Err("O Asset aprovado ainda não está disponível no armazenamento pessoal com o SHA-256 esperado.".into());
    }
    let directory = refinement_directory(&app, &operation_id)?;
    let mut record = read_refinement_record(&directory)?;
    let result = completed_result(&record)?;
    let mut review = review_record(&record);
    if review.history.last().is_none_or(|entry| entry.decision != GeometryReviewDecision::ApprovedVisualForTexturing)
        || review.approved_snapshot_sha256.as_deref() != Some(result.metrics.sha256.as_str()) {
        return Err("O cadastro exige que a decisão mais recente seja Aprovar visualmente para futura texturização.".into());
    }
    if !assets.iter().any(|asset| asset.asset_id.eq_ignore_ascii_case(&asset_id)
        && asset.size as u64 == result.metrics.bytes) {
        return Err("O tamanho do Asset pessoal não corresponde aos bytes da geometria aprovada.".into());
    }
    verify_approved_snapshot(&directory, result, &result.metrics.sha256)?;
    match (&review.registered_asset_id, &review.registered_item_id) {
        (Some(existing_asset), Some(existing_item)) if existing_asset == &asset_id && existing_item == &item_id => return Ok(review),
        (Some(_), Some(_)) => return Err("Este refinamento já foi vinculado a um item da biblioteca.".into()),
        _ => {}
    }
    review.registered_asset_id = Some(asset_id);
    review.registered_item_id = Some(item_id);
    review.registered_at = Some(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis().min(u64::MAX as u128) as u64));
    record.review = Some(review.clone());
    write_refinement_record(&directory, &record)?;
    Ok(review)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_start(
    operation_id: String,
    source_operation_id: String,
    app: AppHandle,
    state: State<'_, TrellisRefinementState>,
) -> Result<String, String> {
    if !safe_refinement_id(&operation_id) || !safe_refinement_id(&source_operation_id) {
        return Err("O identificador da operação de refinamento é inválido.".into());
    }
    if operation_id == source_operation_id {
        return Err("O refinamento precisa usar um novo Operation ID, distinto da geração de origem.".into());
    }
    let source = generation::resolve_geometry_refinement_source(&app, &source_operation_id)?;
    if source.summary.generation_resolution != 512 {
        return Err("O post-replay local validado nesta etapa suporta apenas a origem de resolução 512.".into());
    }
    let tools = resolve_tools(&app)?;
    {
        let active = state.active.lock().map_err(|_| "O controle de refinamento TRELLIS está indisponível.".to_string())?;
        if active.is_some() {
            return Err("Já existe um refinamento TRELLIS em andamento.".into());
        }
    }
    if state.terminal.lock().map_err(|_| "O estado de refinamentos TRELLIS está indisponível.".to_string())?.contains_key(&operation_id) {
        return Err("O Operation ID de refinamento já foi usado.".into());
    }
    super::studio3d_generation::reserve_gpu_generation(&operation_id)?;
    let app_local = match app.path().app_local_data_dir() {
        Ok(path) => path,
        Err(_) => {
            super::studio3d_generation::release_gpu_generation(&operation_id);
            return Err("Não foi possível localizar o staging local do refinamento.".into());
        }
    };
    let root = match refinement_stage_root(&app_local) {
        Ok(path) => path,
        Err(error) => {
            super::studio3d_generation::release_gpu_generation(&operation_id);
            return Err(error);
        }
    };
    let directory = match create_refinement_directory(&root, &operation_id) {
        Ok(path) => path,
        Err(error) => {
            super::studio3d_generation::release_gpu_generation(&operation_id);
            return Err(error);
        }
    };
    let initial = RefinementProgress {
        operation_id: operation_id.clone(),
        source_operation_id: source_operation_id.clone(),
        stage: "queued".into(),
        message: "Refinamento geométrico aceito; nenhuma inferência será executada.".into(),
        completed: Some(0),
        total: Some(3),
        logs_directory: directory.display().to_string(),
    };
    let record = RefinementOperationRecord {
        schema_version: 1,
        operation_id: operation_id.clone(),
        source_operation_id: source_operation_id.clone(),
        reference_asset_id: source.summary.reference_asset_id.clone(),
        source_glb_sha256: source.summary.source_glb_sha256.clone(),
        source_ply_sha256: None,
        source_generation_provenance: source.provenance.clone(),
        snapshot: RefinementSnapshot::Running(initial.clone()),
        review: None,
    };
    if let Err(error) = write_refinement_record(&directory, &record) {
        super::studio3d_generation::release_gpu_generation(&operation_id);
        return Err(error);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut active = state.active.lock().map_err(|_| "O controle de refinamento TRELLIS está indisponível.".to_string())?;
        if active.is_some() {
            super::studio3d_generation::release_gpu_generation(&operation_id);
            return Err("Outro refinamento TRELLIS foi iniciado antes desta operação.".into());
        }
        *active = Some(ActiveRefinement {
            operation_id: operation_id.clone(),
            cancelled: Arc::clone(&cancelled),
            progress: Arc::new(Mutex::new(initial)),
        });
    }
    let worker_app = app.clone();
    let worker_state = state.inner().clone();
    let worker_operation_id = operation_id.clone();
    thread::spawn(move || {
        run_refinement_worker(worker_app, worker_state, directory, record, source, tools, cancelled);
    });
    Ok(worker_operation_id)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_cancel(
    operation_id: String,
    state: State<'_, TrellisRefinementState>,
) -> Result<bool, String> {
    if !safe_refinement_id(&operation_id) { return Err("O identificador da operação de refinamento é inválido.".into()); }
    let active = state.active.lock().map_err(|_| "O controle de refinamento TRELLIS está indisponível.".to_string())?;
    if let Some(current) = active.as_ref().filter(|current| current.operation_id == operation_id) {
        current.cancelled.store(true, Ordering::SeqCst);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_status(
    operation_id: String,
    app: AppHandle,
    state: State<'_, TrellisRefinementState>,
) -> Result<Option<RefinementSnapshot>, String> {
    if !safe_refinement_id(&operation_id) { return Err("O identificador da operação de refinamento é inválido.".into()); }
    if let Ok(active) = state.active.lock() {
        if let Some(current) = active.as_ref().filter(|current| current.operation_id == operation_id) {
            let snapshot = current.progress.lock().map_err(|_| "O progresso do refinamento está indisponível.".to_string())?;
            return Ok(Some(RefinementSnapshot::Running(snapshot.clone())));
        }
    }
    if let Ok(terminal) = state.terminal.lock() {
        if let Some(snapshot) = terminal.get(&operation_id) { return Ok(Some(snapshot.clone())); }
    }
    let app_local = app.path().app_local_data_dir().map_err(|_| "Não foi possível localizar o staging de refinamento.".to_string())?;
    let mut matches = Vec::new();
    for root in refinement_stage_roots(&app_local)? {
        let directory = root.join(&operation_id);
        match fs::symlink_metadata(&directory) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => matches.push(directory),
            Ok(_) => return Err("O diretório de refinamento não é seguro.".into()),
            Err(_) => return Err("Não foi possível validar o staging de refinamento.".into()),
        }
    }
    if matches.is_empty() { return Ok(None); }
    if matches.len() != 1 { return Err("A operação de refinamento existe em mais de um perfil e não pode ser resolvida com segurança.".into()); }
    let directory = matches.remove(0);
    let record = read_refinement_record(&directory)?;
    if record.operation_id != operation_id { return Err("O registro pertence a outra operação.".into()); }
    if matches!(record.snapshot, RefinementSnapshot::Running(_)) {
        return recover_interrupted_refinement(&directory, record).map(Some);
    }
    Ok(Some(record.snapshot))
}

#[tauri::command]
pub(super) fn studio3d_trellis_refinement_read_result(
    operation_id: String,
    app: AppHandle,
) -> Result<RefinementPreview, String> {
    if !safe_refinement_id(&operation_id) { return Err("O identificador da operação de refinamento é inválido.".into()); }
    let directory = refinement_directory(&app, &operation_id)?;
    let record = read_refinement_record(&directory)?;
    let RefinementSnapshot::Completed(result) = record.snapshot else {
        return Err("O GLB refinado ainda não está concluído.".into());
    };
    let output_glb = directory.join("generated-refined-geometry-only.glb");
    if PathBuf::from(&result.output_path) != output_glb { return Err("O caminho do GLB não corresponde ao staging desta operação.".into()); }
    let size = require_regular_file(&output_glb, MAX_REFINED_GLB_BYTES, "GLB refinado")?;
    verify_hash(&output_glb, &result.metrics.sha256, "GLB refinado")?;
    let bytes = fs::read(&output_glb).map_err(|_| "Não foi possível ler o GLB refinado para a prévia.".to_string())?;
    validate_geometry_only_glb(&output_glb)?;
    Ok(RefinementPreview {
        operation_id: result.operation_id.clone(),
        source_operation_id: result.source_operation_id.clone(),
        filename: "generated-refined-geometry-only.glb".into(),
        mime: "model/gltf-binary".into(),
        size,
        sha256: result.metrics.sha256.clone(),
        data_url: format!("data:model/gltf-binary;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)),
        result_label: result.result_label.clone(),
        metrics: result.metrics.clone(),
        provenance: result.provenance.clone(),
        warnings: result.warnings.clone(),
    })
}

#[cfg(test)]
mod review_tests {
    use super::*;

    fn temporary_review_directory() -> PathBuf {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |duration| duration.as_nanos());
        let path = std::env::temp_dir().join(format!("normandy-geometry-review-{}-{nonce}", std::process::id()));
        fs::create_dir(&path).expect("create isolated test folder");
        path
    }

    #[test]
    fn review_history_preserves_decisions_and_visual_approval_provenance() {
        let hash = "a".repeat(64);
        let mut review = GeometryReviewRecord::default();
        append_review_decision(&mut review, GeometryReviewDecision::AdjustmentsRequested,
            "Corrigir proporção", &hash, 10, None).expect("append adjustments");
        append_review_decision(&mut review, GeometryReviewDecision::ApprovedVisualForTexturing,
            "", &hash, 20, Some(&hash)).expect("append approval");
        append_review_decision(&mut review, GeometryReviewDecision::Rejected,
            "Reprovada em inspeção posterior", &hash, 30, None).expect("append later decision");

        assert_eq!(review.history.len(), 3);
        assert_eq!(review.history[0].decision, GeometryReviewDecision::AdjustmentsRequested);
        assert_eq!(review.history[1].decision, GeometryReviewDecision::ApprovedVisualForTexturing);
        assert_eq!(review.history[2].decision, GeometryReviewDecision::Rejected);
        assert_eq!(review.approved_snapshot_sha256.as_deref(), Some(hash.as_str()));
        assert!(append_review_decision(&mut review, GeometryReviewDecision::ApprovedVisualForTexturing,
            "", &hash, 40, None).is_err());
    }

    #[test]
    fn legacy_3d_profile_can_read_only_the_current_profile_refinement_staging() {
        let root = temporary_review_directory();
        let local_data = root.join("Local");
        let legacy_profile = local_data.join("com.normandy.desktop.3d");
        let current_profile = local_data.join("com.normandy.desktop");
        fs::create_dir_all(&legacy_profile).expect("create legacy profile fixture");
        fs::create_dir_all(current_profile.join("studio3d/trellis/refinement-staging"))
            .expect("create current refinement staging fixture");

        let legacy_roots = refinement_stage_roots(&legacy_profile).expect("resolve allowed legacy roots");
        assert_eq!(legacy_roots.len(), 2);
        assert_eq!(legacy_roots[0], legacy_profile.join("studio3d/trellis/refinement-staging"));
        assert_eq!(legacy_roots[1], current_profile.join("studio3d/trellis/refinement-staging"));

        let current_roots = refinement_stage_roots(&current_profile).expect("resolve current profile roots");
        assert_eq!(current_roots, vec![current_profile.join("studio3d/trellis/refinement-staging")]);
        fs::remove_dir_all(root).expect("remove isolated test profiles");
    }

    #[test]
    fn approved_snapshot_is_created_once_and_rejects_changed_parent_bytes() {
        let directory = temporary_review_directory();
        let source = directory.join("generated-refined-geometry-only.glb");
        let original_bytes = b"immutable approved geometry fixture";
        fs::write(&source, original_bytes).expect("write test source");
        let sha256 = digest_file(&source).expect("hash fixture");
        let result = RefinementCompleted {
            operation_id: "3610f31c-e589-4f72-a6eb-676c3756bea7".into(),
            source_operation_id: "c43c7b8c-9251-42f4-b234-d45a28c25c99".into(),
            reference_asset_id: "b".repeat(64),
            output_path: source.display().to_string(),
            logs_directory: directory.display().to_string(),
            result_label: "Geometria refinada — aguardando revisão".into(),
            metrics: RefinementMetrics {
                source_vertices: 3, source_triangles: 1, vertices: 3, triangles: 1,
                bytes: original_bytes.len() as u64, sha256: sha256.clone(), connected_parts: Some(1),
                boundary_edges: Some(3), non_manifold_edges: Some(0), degenerate_triangles: Some(0),
                topology_analysis: "complete".into(), silhouette_iou: json!({}),
                blender_export_triangle_difference: 0, within_viewer_file_limit: true,
                within_viewer_topology_limit: true,
            },
            provenance: json!({"sourceGlbSha256": "c".repeat(64)}),
            warnings: Vec::new(),
        };

        assert_eq!(immutable_approved_snapshot(&directory, &result).expect("create approval snapshot"), sha256);
        let snapshot = directory.join(format!("generated-refined-geometry-only.approved-{sha256}.glb"));
        assert!(fs::metadata(&snapshot).expect("snapshot metadata").permissions().readonly());
        assert_eq!(digest_file(&snapshot).expect("snapshot hash"), sha256);
        assert_eq!(immutable_approved_snapshot(&directory, &result).expect("reuse identical immutable snapshot"), sha256);

        let mut permissions = fs::metadata(&source).expect("source metadata").permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&source, permissions).expect("make test source writable");
        fs::write(&source, b"different geometry bytes").expect("alter only test source");
        assert!(immutable_approved_snapshot(&directory, &result).is_err());
        assert_eq!(digest_file(&snapshot).expect("immutable snapshot remains intact"), sha256);

        let mut permissions = fs::metadata(&snapshot).expect("snapshot metadata").permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&snapshot, permissions).expect("allow test cleanup");
        fs::remove_dir_all(directory).expect("remove isolated test folder");
    }
}
