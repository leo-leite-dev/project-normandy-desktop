use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const PROGRESS_EVENT: &str = "normandy:studio3d-generation-progress";
const COMPLETED_EVENT: &str = "normandy:studio3d-generation-completed";
const FAILED_EVENT: &str = "normandy:studio3d-generation-failed";
const MAX_GENERATION_SECONDS: u64 = 20 * 60;
const MAX_GLB_BYTES: u64 = 32 * 1024 * 1024;

static GPU_GENERATION_LOCK: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub(super) fn reserve_gpu_generation(operation_id: &str) -> Result<(), String> {
    let mut active = GPU_GENERATION_LOCK
        .lock()
        .map_err(|_| "O controle compartilhado de geração 3D está indisponível.".to_string())?;
    if active.is_some() {
        return Err("Outra geração 3D (TripoSR ou TRELLIS.2) já está usando recursos locais. Aguarde ou cancele antes de iniciar outra.".into());
    }
    *active = Some(operation_id.to_string());
    Ok(())
}

pub(super) fn release_gpu_generation(operation_id: &str) {
    if let Ok(mut active) = GPU_GENERATION_LOCK.lock() {
        if active.as_deref() == Some(operation_id) {
            *active = None;
        }
    }
}

#[derive(Default)]
pub(super) struct GenerationState {
    active: Mutex<Option<ActiveGeneration>>,
    terminal: Mutex<std::collections::HashMap<String, GenerationTerminal>>,
}

struct ActiveGeneration {
    operation_id: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    operation_id: String,
    stage: String,
    message: String,
    completed: Option<u32>,
    total: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CompletedEvent {
    operation_id: String,
    reference_asset_id: String,
    reference_source: String,
    original_reference_asset_id: String,
    asset: super::project_assets::ProjectAssetSummary,
    vertices: u64,
    triangles: u64,
    provider: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FailedEvent {
    operation_id: String,
    error: String,
    cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", content = "result", rename_all = "camelCase")]
pub(super) enum GenerationTerminal {
    Completed(CompletedEvent),
    Failed(FailedEvent),
}

struct GeneratorBundle {
    executable: PathBuf,
    models: PathBuf,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct GeometryReport {
    pub(super) vertices: u64,
    pub(super) triangles: u64,
}

fn accessor_data<'a>(
    glb: &'a [u8],
    bin_start: usize,
    views: &[Value],
    accessor: &Value,
    element_size: usize,
) -> Result<(&'a [u8], usize, usize), String> {
    if accessor["sparse"].is_object() {
        return Err("O GLB usa accessors esparsos que não são aceitos nesta validação.".into());
    }
    let count = accessor["count"]
        .as_u64()
        .ok_or("Um accessor não declara uma contagem válida.")? as usize;
    let view_index = accessor["bufferView"]
        .as_u64()
        .ok_or("Um accessor não aponta para um bufferView.")? as usize;
    let view = views
        .get(view_index)
        .ok_or("Um accessor aponta para um bufferView inexistente.")?;
    let view_offset = view["byteOffset"].as_u64().unwrap_or(0) as usize;
    let accessor_offset = accessor["byteOffset"].as_u64().unwrap_or(0) as usize;
    let stride = view["byteStride"]
        .as_u64()
        .map(|value| value as usize)
        .unwrap_or(element_size);
    if count == 0 || stride < element_size || stride % 4 != 0 && element_size >= 4 {
        return Err("Um accessor possui stride ou contagem incompatível com seus dados.".into());
    }
    let final_size = (count - 1)
        .checked_mul(stride)
        .and_then(|size| size.checked_add(element_size))
        .ok_or("O tamanho de um accessor excede os limites inteiros.")?;
    let declared_view_length = view["byteLength"]
        .as_u64()
        .ok_or("Um bufferView não declara byteLength.")? as usize;
    let local_end = accessor_offset
        .checked_add(final_size)
        .ok_or("O intervalo do accessor excede os limites inteiros.")?;
    if local_end > declared_view_length {
        return Err("Os dados do accessor excedem seu bufferView.".into());
    }
    let start = bin_start
        .checked_add(view_offset)
        .and_then(|offset| offset.checked_add(accessor_offset))
        .ok_or("O offset do accessor excede os limites inteiros.")?;
    let data = glb
        .get(
            start
                ..start
                    .checked_add(final_size)
                    .ok_or("O accessor excede os limites inteiros.")?,
        )
        .ok_or("Os dados do accessor excedem o chunk BIN.")?;
    Ok((data, count, stride))
}

fn safe_item_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn safe_asset_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn safe_operation_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            matches!(index, 8 | 13 | 18 | 23) && byte == b'-'
                || !matches!(index, 8 | 13 | 18 | 23) && byte.is_ascii_hexdigit()
        })
}

fn validate_reference_provenance(
    source: &str,
    selected_asset_id: &str,
    original_asset_id: &str,
) -> Result<(), String> {
    if !safe_asset_id(selected_asset_id) || !safe_asset_id(original_asset_id) {
        return Err("Os Asset IDs da proveniência da geração são inválidos.".into());
    }
    match source {
        "original" if selected_asset_id == original_asset_id => Ok(()),
        "prepared" if selected_asset_id != original_asset_id => Ok(()),
        "original" => Err("A origem original não corresponde ao Asset enviado ao Modelado.".into()),
        "prepared" => {
            Err("A imagem preparada precisa apontar para uma referência original distinta.".into())
        }
        _ => Err("A origem da imagem de geração precisa ser original ou preparada.".into()),
    }
}

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
}

fn model_set_is_complete(models: &Path) -> bool {
    [
        ("triposr-encoder", &["fp16.onnx", "fp32.onnx"][..]),
        ("triposr-decoder", &["fp16.onnx", "fp32.onnx"][..]),
        ("u2net", &["fp16.onnx", "fp32.onnx"][..]),
    ]
    .iter()
    .all(|(name, variants)| {
        let folder = models.join(name);
        is_regular_file(&folder.join("meta.json"))
            && variants
                .iter()
                .any(|variant| is_regular_file(&folder.join(variant)))
    })
}

fn discover_bundle<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<GeneratorBundle, String> {
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o armazenamento local da Normandy.".to_string())?;
    let user_local = local.parent().unwrap_or(&local);
    let roots = [
        user_local.join("Programs").join("Modelado"),
        user_local.join("Modelado"),
        user_local
            .join("Temp")
            .join("opencode")
            .join("modelado-triposr-riffshot"),
    ];
    for root in roots {
        let executables = [
            root.join("modelado-cli.exe"),
            root.join("publish").join("modelado-cli.exe"),
            root.join("tools")
                .join("Modelado.Cli")
                .join("modelado-cli.exe"),
            root.join("tools")
                .join("Modelado.Cli")
                .join("publish")
                .join("modelado-cli.exe"),
        ];
        let model_roots = [root.join("models"), root.join("publish").join("models")];
        for executable in executables {
            if !is_regular_file(&executable)
                || !is_regular_file(&executable.with_file_name("DirectML.dll"))
                || !is_regular_file(&executable.with_file_name("Microsoft.ML.OnnxRuntime.dll"))
            {
                continue;
            }
            if let Some(models) = model_roots
                .iter()
                .find(|models| model_set_is_complete(models))
            {
                return Ok(GeneratorBundle {
                    executable,
                    models: models.clone(),
                });
            }
        }
    }
    Err("O Modelado 0.2.0 local com DirectML e os pesos existentes do TripoSR/U²-Net não foi encontrado. Nenhum modelo foi baixado.".into())
}

fn safe_generation_directory<R: tauri::Runtime>(
    app: &AppHandle<R>,
    operation_id: &str,
) -> Result<PathBuf, String> {
    let local = app.path().app_local_data_dir().map_err(|_| {
        "Não foi possível localizar o armazenamento persistente da Normandy.".to_string()
    })?;
    let studio_root = local.join("studio3d");
    match fs::symlink_metadata(&studio_root) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("O espaço de geração local não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&studio_root)
                .map_err(|_| "Não foi possível preparar o espaço de geração local.".to_string())?;
        }
        Err(_) => return Err("Não foi possível validar o espaço de geração local.".into()),
    }
    let root = studio_root.join("generation-staging");
    match fs::symlink_metadata(&root) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("O espaço de geração local não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&root)
                .map_err(|_| "Não foi possível preparar o espaço de geração local.".to_string())?;
        }
        Err(_) => return Err("Não foi possível validar o espaço de geração local.".into()),
    }
    let directory = root.join(operation_id);
    fs::create_dir(&directory).map_err(|_| {
        "Não foi possível criar um diretório isolado para esta geração.".to_string()
    })?;
    Ok(directory)
}

fn emit_progress<R: tauri::Runtime>(
    app: &AppHandle<R>,
    operation_id: &str,
    stage: &str,
    message: &str,
    completed: Option<u32>,
    total: Option<u32>,
) {
    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressEvent {
            operation_id: operation_id.into(),
            stage: stage.into(),
            message: message.into(),
            completed,
            total,
        },
    );
}

fn progress_from_line(line: &str) -> Option<(&'static str, String, Option<u32>, Option<u32>)> {
    let trimmed = line.trim();
    let lower = trimmed.to_ascii_lowercase();
    let stage_text = trimmed.split_whitespace().next()?.to_ascii_lowercase();
    let (stage, label) = match stage_text.as_str() {
        "removingbackground" => ("background", "Removendo o fundo"),
        "enhancingphoto" => ("enhancing", "Aprimorando a imagem de referência"),
        "encoding" => ("encoding", "Codificando a imagem com TripoSR"),
        "samplingdensity" => ("sampling", "Calculando a geometria 3D"),
        "extractingsurface" => ("mesh", "Extraindo a superfície da malha"),
        "colouring" => ("coloring", "Calculando as cores do modelo"),
        "projectingphoto" => ("texturing", "Projetando cores da referência"),
        _ if lower.starts_with("running on directml") => {
            return Some(("directml", trimmed.to_string(), None, None))
        }
        _ => return None,
    };
    let percent = trimmed
        .split_whitespace()
        .last()
        .and_then(|token| token.trim_end_matches('%').parse::<u32>().ok())
        .filter(|value| *value <= 100);
    Some((
        stage,
        format!(
            "{label}{}",
            percent
                .map(|value| format!(" · {value}%"))
                .unwrap_or_default()
        ),
        percent,
        Some(100),
    ))
}

fn reports_cpu_fallback(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("runs on the cpu")
        || lower.contains("runs on cpu")
        || lower.contains("running on cpu")
}

fn read_output<R: Read + Send + 'static>(
    stream: R,
    sender: mpsc::Sender<String>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut chunk = [0_u8; 4096];
        let mut pending = Vec::new();
        loop {
            let count = match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => count,
            };
            for byte in &chunk[..count] {
                if matches!(*byte, b'\n' | b'\r') {
                    if !pending.is_empty() {
                        let line = String::from_utf8_lossy(&pending).trim().to_string();
                        if sender.send(line).is_err() {
                            return;
                        }
                        pending.clear();
                    }
                } else if pending.len() < 16 * 1024 {
                    pending.push(*byte);
                }
            }
        }
        if !pending.is_empty() {
            let _ = sender.send(String::from_utf8_lossy(&pending).trim().to_string());
        }
    })
}

fn run_modelado<R: tauri::Runtime>(
    app: &AppHandle<R>,
    bundle: &GeneratorBundle,
    input: &Path,
    output: &Path,
    operation_id: &str,
    cancelled: &AtomicBool,
) -> Result<(GeometryReport, String), String> {
    let mut command = Command::new(&bundle.executable);
    command
        .arg("object")
        .arg(input)
        .arg("--out")
        .arg(output)
        .args(["--provider", "dml", "--models"])
        .arg(&bundle.models)
        .args(["--manifest", "http://127.0.0.1:1/normandy-offline.json"])
        .args([
            "--resolution",
            "256",
            "--step",
            "2",
            "--smooth",
            "2",
            "--json",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar o processo local Modelado: {error}"))?;
    let job_handle = match super::assign_kill_on_close_job(&child, "Modelado") {
        Ok(handle) => handle,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let stdout = child
        .stdout
        .take()
        .ok_or("Não foi possível acompanhar a saída do Modelado.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Não foi possível acompanhar os erros do Modelado.")?;
    let (sender, receiver) = mpsc::channel();
    let readers = [
        read_output(stdout, sender.clone()),
        read_output(stderr, sender.clone()),
    ];
    drop(sender);
    let started = Instant::now();
    let mut report_line = None;
    let mut diagnostics = Vec::new();
    let mut directml_device = None;
    emit_progress(
        app,
        operation_id,
        "starting",
        "Iniciando Modelado 0.2.0 com DirectML obrigatório",
        None,
        None,
    );
    let mut failed = None;
    let exit_status = loop {
        while let Ok(line) = receiver.try_recv() {
            let lower = line.to_ascii_lowercase();
            if reports_cpu_fallback(&line) {
                failed = Some("O Modelado informou fallback para CPU. O resultado foi descartado e não foi registrado.".to_string());
                let _ = child.kill();
                break;
            }
            if line.starts_with('{') && line.contains("\"command\"") {
                report_line = Some(line);
            } else {
                if let Some((stage, message, completed, total)) = progress_from_line(&line) {
                    if stage == "directml" {
                        directml_device = Some(message.clone());
                    }
                    emit_progress(app, operation_id, stage, &message, completed, total);
                } else if lower.contains("error")
                    || lower.contains("failed")
                    || lower.contains("exception")
                {
                    diagnostics.push(line);
                    if diagnostics.len() > 8 {
                        diagnostics.remove(0);
                    }
                }
            }
        }
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            failed =
                Some("Geração cancelada pelo usuário. O GLB parcial não foi registrado.".into());
        }
        if started.elapsed() > Duration::from_secs(MAX_GENERATION_SECONDS) {
            let _ = child.kill();
            failed = Some("A geração excedeu 20 minutos e o processo foi encerrado.".into());
        }
        if failed.is_some() {
            let _ = child.wait();
            break None;
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => thread::sleep(Duration::from_millis(75)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                failed = Some(format!(
                    "Não foi possível acompanhar o processo Modelado: {error}"
                ));
                break None;
            }
        }
    };
    for reader in readers {
        let _ = reader.join();
    }
    while let Ok(line) = receiver.try_recv() {
        let lower = line.to_ascii_lowercase();
        if reports_cpu_fallback(&line) {
            failed = Some("O Modelado informou fallback para CPU. O resultado foi descartado e não foi registrado.".to_string());
        }
        if line.starts_with('{') && line.contains("\"command\"") {
            report_line = Some(line);
        } else if let Some((stage, message, completed, total)) = progress_from_line(&line) {
            if stage == "directml" {
                directml_device = Some(message.clone());
            }
            emit_progress(app, operation_id, stage, &message, completed, total);
        } else if lower.contains("error") || lower.contains("failed") || lower.contains("exception")
        {
            diagnostics.push(line);
            if diagnostics.len() > 8 {
                diagnostics.remove(0);
            }
        }
    }
    let mut job_handle = job_handle;
    super::close_job_handle(&mut job_handle);
    if let Some(error) = failed {
        return Err(error.chars().take(2_000).collect());
    }
    if cancelled.load(Ordering::SeqCst) {
        return Err("Geração cancelada pelo usuário. O GLB parcial não foi registrado.".into());
    }
    let status = exit_status.ok_or("O processo Modelado terminou sem um código de saída.")?;
    if !status.success() {
        let detail = diagnostics.join(" | ");
        return Err(if detail.is_empty() {
            format!("Modelado terminou com código {}. Verifique DirectML, pesos locais e a imagem selecionada.", status.code().unwrap_or(-1))
        } else {
            format!(
                "Modelado terminou com código {}: {}",
                status.code().unwrap_or(-1),
                detail.chars().take(1_700).collect::<String>()
            )
        });
    }
    let report: Value = serde_json::from_str(
        report_line
            .as_deref()
            .ok_or("Modelado não retornou o relatório JSON esperado.")?,
    )
    .map_err(|_| "O relatório de geração do Modelado está malformado.".to_string())?;
    if report["command"].as_str() != Some("object")
        || report["warnings"].as_array().is_some_and(|warnings| {
            warnings.iter().any(|warning| {
                warning
                    .as_str()
                    .is_some_and(|text| text.to_ascii_lowercase().contains("cpu"))
            })
        })
    {
        return Err("O relatório indicou fallback para CPU ou operação inesperada. O resultado não foi registrado.".into());
    }
    if !report["written"].as_array().is_some_and(|paths| {
        paths
            .iter()
            .any(|path| path.as_str().is_some_and(|path| Path::new(path) == output))
    }) {
        return Err("O relatório do Modelado não confirma a gravação do GLB esperado.".into());
    }
    let cli_vertices = report["vertices"]
        .as_u64()
        .ok_or("O relatório do Modelado não informou vértices válidos.")?;
    let cli_triangles = report["triangles"]
        .as_u64()
        .ok_or("O relatório do Modelado não informou triângulos válidos.")?;
    if cli_vertices < 3 || cli_triangles == 0 {
        return Err("O Modelado não gerou geometria utilizável.".into());
    }
    let metadata = fs::symlink_metadata(output)
        .map_err(|_| "O Modelado não criou o arquivo GLB informado.".to_string())?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() < 20
        || metadata.len() > MAX_GLB_BYTES
    {
        return Err("O GLB gerado está vazio, acima de 32 MiB ou não é um arquivo regular.".into());
    }
    let bytes = fs::read(output).map_err(|_| "Não foi possível ler o GLB gerado.")?;
    let geometry = validate_glb_geometry(&bytes)?;
    if geometry.vertices != cli_vertices || geometry.triangles != cli_triangles {
        return Err(
            "A geometria declarada no GLB não corresponde ao relatório do Modelado.".into(),
        );
    }
    let provider =
        directml_device.ok_or("O processo não confirmou a execução pelo backend DirectML.")?;
    Ok((geometry, provider))
}

pub(super) fn validate_glb_geometry(bytes: &[u8]) -> Result<GeometryReport, String> {
    if bytes.len() < 20
        || &bytes[..4] != b"glTF"
        || u32::from_le_bytes(bytes[4..8].try_into().unwrap_or_default()) != 2
        || u32::from_le_bytes(bytes[8..12].try_into().unwrap_or_default()) as usize != bytes.len()
    {
        return Err("O arquivo não tem um cabeçalho GLB 2.0 íntegro.".into());
    }
    let json_length = u32::from_le_bytes(bytes[12..16].try_into().unwrap_or_default()) as usize;
    let json_type = u32::from_le_bytes(bytes[16..20].try_into().unwrap_or_default());
    if json_type != 0x4e4f534a
        || json_length == 0
        || 20usize
            .checked_add(json_length)
            .is_none_or(|end| end > bytes.len())
    {
        return Err("O chunk JSON obrigatório do GLB está ausente ou inválido.".into());
    }
    let json_bytes = bytes[20..20 + json_length]
        .iter()
        .copied()
        .take_while(|byte| *byte != 0)
        .collect::<Vec<_>>();
    let gltf: Value = serde_json::from_slice(&json_bytes)
        .map_err(|_| "O JSON glTF está malformado.".to_string())?;
    if gltf["asset"]["version"].as_str() != Some("2.0") {
        return Err("O arquivo não declara glTF 2.0.".into());
    }
    let bin_offset = 20 + json_length;
    let mut bin_length = 0usize;
    if bin_offset < bytes.len() {
        if bin_offset + 8 > bytes.len() {
            return Err("O chunk BIN do GLB está truncado.".into());
        }
        bin_length = u32::from_le_bytes(
            bytes[bin_offset..bin_offset + 4]
                .try_into()
                .unwrap_or_default(),
        ) as usize;
        let bin_type = u32::from_le_bytes(
            bytes[bin_offset + 4..bin_offset + 8]
                .try_into()
                .unwrap_or_default(),
        );
        if bin_type != 0x004e4942 || bin_offset.checked_add(8 + bin_length) != Some(bytes.len()) {
            return Err("O chunk BIN do GLB está malformado.".into());
        }
    }
    let buffers = gltf["buffers"]
        .as_array()
        .ok_or("O GLB não declara buffers embutidos.")?;
    if buffers.len() != 1
        || buffers[0]["byteLength"]
            .as_u64()
            .is_none_or(|length| length as usize > bin_length)
    {
        return Err("O buffer binário não corresponde ao chunk BIN do GLB.".into());
    }
    let bin_start = if bin_length == 0 { 0 } else { bin_offset + 8 };
    let views = gltf["bufferViews"]
        .as_array()
        .ok_or("O GLB não declara bufferViews.")?;
    if views.is_empty()
        || views.iter().any(|view| {
            view["buffer"].as_u64() != Some(0)
                || view["byteOffset"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_add(view["byteLength"].as_u64().unwrap_or(u64::MAX))
                    > bin_length as u64
        })
    {
        return Err("Um bufferView excede os bytes do GLB.".into());
    }
    let accessors = gltf["accessors"]
        .as_array()
        .ok_or("O GLB não declara accessors.")?;
    let meshes = gltf["meshes"]
        .as_array()
        .filter(|items| !items.is_empty())
        .ok_or("O GLB não contém meshes.")?;
    let mut vertices = 0_u64;
    let mut triangles = 0_u64;
    for mesh in meshes {
        let primitives = mesh["primitives"]
            .as_array()
            .filter(|items| !items.is_empty())
            .ok_or("Uma mesh não contém primitivas.")?;
        for primitive in primitives {
            if primitive["mode"].as_u64().unwrap_or(4) != 4 {
                return Err("O GLB contém geometria que não é uma malha de triângulos.".into());
            }
            let position_index = primitive["attributes"]["POSITION"]
                .as_u64()
                .ok_or("Uma primitiva não possui atributo POSITION.")?
                as usize;
            let position = accessors
                .get(position_index)
                .ok_or("O accessor POSITION está fora dos limites.")?;
            if position["type"].as_str() != Some("VEC3")
                || position["componentType"].as_u64() != Some(5126)
                || position["count"].as_u64().unwrap_or(0) < 3
            {
                return Err("O accessor POSITION não contém vértices float VEC3.".into());
            }
            let min = position["min"]
                .as_array()
                .ok_or("POSITION não contém limites espaciais.")?;
            let max = position["max"]
                .as_array()
                .ok_or("POSITION não contém limites espaciais.")?;
            if min.len() != 3
                || max.len() != 3
                || min.iter().any(|v| !v.as_f64().is_some_and(f64::is_finite))
                || max.iter().any(|v| !v.as_f64().is_some_and(f64::is_finite))
                || !(0..3).any(|axis| {
                    max[axis].as_f64().unwrap_or(0.0) > min[axis].as_f64().unwrap_or(0.0)
                })
            {
                return Err("A geometria não tem limites 3D finitos e não degenerados.".into());
            }
            let primitive_vertices = position["count"].as_u64().unwrap_or(0);
            let (position_data, position_count, position_stride) =
                accessor_data(bytes, bin_start, views, position, 12)?;
            if position_count as u64 != primitive_vertices {
                return Err("A contagem declarada de vértices não corresponde ao buffer.".into());
            }
            let mut actual_min = [f32::INFINITY; 3];
            let mut actual_max = [f32::NEG_INFINITY; 3];
            for vertex in 0..position_count {
                for axis in 0..3 {
                    let offset = vertex * position_stride + axis * 4;
                    let coordinate = f32::from_le_bytes(
                        position_data[offset..offset + 4]
                            .try_into()
                            .unwrap_or_default(),
                    );
                    if !coordinate.is_finite() {
                        return Err("A geometria contém coordenadas não finitas.".into());
                    }
                    actual_min[axis] = actual_min[axis].min(coordinate);
                    actual_max[axis] = actual_max[axis].max(coordinate);
                }
            }
            if (0..3).any(|axis| {
                min[axis]
                    .as_f64()
                    .is_none_or(|bound| bound > actual_min[axis] as f64 + 0.00001)
                    || max[axis]
                        .as_f64()
                        .is_none_or(|bound| bound < actual_max[axis] as f64 - 0.00001)
            }) {
                return Err(
                    "Os limites espaciais declarados não contêm os vértices armazenados.".into(),
                );
            }
            let primitive_triangles = if let Some(index) = primitive["indices"].as_u64() {
                let accessor = accessors
                    .get(index as usize)
                    .ok_or("O accessor de índices está fora dos limites.")?;
                let count = accessor["count"].as_u64().unwrap_or(0);
                let component_type = accessor["componentType"].as_u64();
                if accessor["type"].as_str() != Some("SCALAR")
                    || !matches!(component_type, Some(5121 | 5123 | 5125))
                    || count == 0
                    || count % 3 != 0
                {
                    return Err("Os índices da malha não formam triângulos válidos.".into());
                }
                let component_size = match component_type {
                    Some(5121) => 1,
                    Some(5123) => 2,
                    Some(5125) => 4,
                    _ => return Err("O tipo de componente dos índices não é suportado.".into()),
                };
                let (index_data, index_count, index_stride) =
                    accessor_data(bytes, bin_start, views, accessor, component_size)?;
                if index_count as u64 != count {
                    return Err("A contagem declarada de índices não corresponde ao buffer.".into());
                }
                let mut previous = [u32::MAX; 2];
                for entry in 0..index_count {
                    let offset = entry * index_stride;
                    let value = match component_size {
                        1 => u32::from(index_data[offset]),
                        2 => u16::from_le_bytes(
                            index_data[offset..offset + 2]
                                .try_into()
                                .unwrap_or_default(),
                        ) as u32,
                        _ => u32::from_le_bytes(
                            index_data[offset..offset + 4]
                                .try_into()
                                .unwrap_or_default(),
                        ),
                    };
                    if value as u64 >= primitive_vertices {
                        return Err(
                            "Um índice da malha aponta para fora dos vértices declarados.".into(),
                        );
                    }
                    if entry % 3 == 0 {
                        previous[0] = value;
                    } else if entry % 3 == 1 {
                        previous[1] = value;
                    } else if value == previous[0]
                        || value == previous[1]
                        || previous[0] == previous[1]
                    {
                        return Err(
                            "O GLB contém um triângulo degenerado com índices repetidos.".into(),
                        );
                    }
                }
                count / 3
            } else {
                if primitive_vertices % 3 != 0 {
                    return Err("Vértices não indexados não formam triângulos completos.".into());
                }
                primitive_vertices / 3
            };
            vertices = vertices.saturating_add(primitive_vertices);
            triangles = triangles.saturating_add(primitive_triangles);
        }
    }
    if vertices < 3 || triangles == 0 {
        return Err("O GLB não contém geometria renderizável.".into());
    }
    Ok(GeometryReport {
        vertices,
        triangles,
    })
}

fn execute<R: tauri::Runtime>(
    app: AppHandle<R>,
    operation_id: String,
    reference: super::project_assets::ProjectAssetSummary,
    bytes: Vec<u8>,
    reference_source: String,
    original_reference_asset_id: String,
    cancelled: Arc<AtomicBool>,
) {
    let result = (|| {
        if cancelled.load(Ordering::SeqCst) {
            return Err("Geração cancelada antes de iniciar.".into());
        }
        let bundle = discover_bundle(&app)?;
        let directory = safe_generation_directory(&app, &operation_id)?;
        let reference_asset_id = reference.asset_id.clone();
        let extension = match reference.mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => {
                return Err(
                    "O formato da imagem de referência não é suportado pelo Modelado.".into(),
                )
            }
        };
        let input = directory.join(format!("reference.{extension}"));
        let output = directory.join("generated.glb");
        let mut image = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&input)
            .map_err(|_| "Não foi possível preparar a imagem privada de entrada.".to_string())?;
        image
            .write_all(&bytes)
            .and_then(|_| image.sync_all())
            .map_err(|_| "Não foi possível gravar a imagem privada de entrada.".to_string())?;
        drop(image);
        let (geometry, provider) =
            run_modelado(&app, &bundle, &input, &output, &operation_id, &cancelled)?;
        if cancelled.load(Ordering::SeqCst) {
            return Err(
                "Geração cancelada antes do registro persistente. O GLB parcial foi descartado."
                    .into(),
            );
        }
        if !provider.to_ascii_lowercase().contains("directml") {
            return Err(
                "O Modelado não confirmou DirectML como backend; o resultado foi descartado."
                    .into(),
            );
        }
        let glb = fs::read(&output).map_err(|_| {
            "O GLB validado não pôde ser lido para armazenamento persistente.".to_string()
        })?;
        let filename = format!("studio3d-{operation_id}.glb");
        let asset = super::project_assets::import_generated_studio3d_model(&app, filename, glb)?;
        let _ = fs::remove_dir_all(directory);
        Ok((asset, geometry, provider, reference_asset_id))
    })();
    let terminal = match result {
        Ok((asset, geometry, provider, reference_asset_id)) => {
            let completed = CompletedEvent {
                operation_id: operation_id.clone(),
                reference_asset_id,
                reference_source,
                original_reference_asset_id,
                asset,
                vertices: geometry.vertices,
                triangles: geometry.triangles,
                provider,
            };
            let _ = app.emit(COMPLETED_EVENT, completed.clone());
            GenerationTerminal::Completed(completed)
        }
        Err(error) => {
            let failed = FailedEvent {
                operation_id: operation_id.clone(),
                cancelled: cancelled.load(Ordering::SeqCst),
                error,
            };
            let _ = app.emit(FAILED_EVENT, failed.clone());
            GenerationTerminal::Failed(failed)
        }
    };
    if let Ok(mut terminal_events) = app.state::<GenerationState>().terminal.lock() {
        if terminal_events.len() >= 20 {
            if let Some(oldest) = terminal_events.keys().next().cloned() {
                terminal_events.remove(&oldest);
            }
        }
        terminal_events.insert(operation_id.clone(), terminal);
    }
    if let Ok(local) = app.path().app_local_data_dir() {
        let _ = fs::remove_dir_all(
            local
                .join("studio3d")
                .join("generation-staging")
                .join(&operation_id),
        );
    }
    if let Ok(mut active) = app.state::<GenerationState>().active.lock() {
        if active
            .as_ref()
            .is_some_and(|current| current.operation_id == operation_id)
        {
            *active = None;
        }
    }
    release_gpu_generation(&operation_id);
}

#[tauri::command]
pub(super) fn studio3d_generation_start(
    operation_id: String,
    item_id: String,
    reference_asset_id: String,
    reference_source: String,
    original_reference_asset_id: String,
    app: AppHandle,
    state: State<'_, GenerationState>,
) -> Result<String, String> {
    if !safe_item_id(&item_id)
        || !safe_operation_id(&operation_id)
        || reference_asset_id.len() != 64
        || !reference_asset_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("O item ou o Asset ID da imagem de referência é inválido.".into());
    }
    let (reference, bytes) =
        super::project_assets::read_personal_image_for_studio3d(&app, &reference_asset_id)?;
    validate_reference_provenance(
        &reference_source,
        &reference_asset_id,
        &original_reference_asset_id,
    )?;
    if reference_source == "prepared" {
        let _ = super::project_assets::read_personal_image_for_studio3d(
            &app,
            &original_reference_asset_id,
        )?;
    }
    let bundle = discover_bundle(&app)?;
    let _ = bundle;
    let cancelled = Arc::new(AtomicBool::new(false));
    reserve_gpu_generation(&operation_id)?;
    {
        let mut active = state.active.lock().map_err(|_| {
            release_gpu_generation(&operation_id);
            "O estado da geração 3D está indisponível.".to_string()
        })?;
        if active.is_some() {
            release_gpu_generation(&operation_id);
            return Err("Já existe uma geração de modelo 3D em andamento.".into());
        }
        *active = Some(ActiveGeneration {
            operation_id: operation_id.clone(),
            cancelled: Arc::clone(&cancelled),
        });
    }
    let worker_app = app.clone();
    let worker_id = operation_id.clone();
    thread::spawn(move || {
        execute(
            worker_app,
            worker_id,
            reference,
            bytes,
            reference_source,
            original_reference_asset_id,
            cancelled,
        )
    });
    Ok(operation_id)
}

#[tauri::command]
pub(super) fn studio3d_generation_cancel(
    operation_id: String,
    state: State<'_, GenerationState>,
) -> Result<bool, String> {
    let active = state
        .active
        .lock()
        .map_err(|_| "O estado da geração 3D está indisponível.".to_string())?;
    let Some(current) = active
        .as_ref()
        .filter(|current| current.operation_id == operation_id)
    else {
        return Ok(false);
    };
    current.cancelled.store(true, Ordering::SeqCst);
    Ok(true)
}

#[tauri::command]
pub(super) fn studio3d_generation_status(
    operation_id: String,
    state: State<'_, GenerationState>,
) -> Result<Option<GenerationTerminal>, String> {
    if !safe_operation_id(&operation_id) {
        return Err("O identificador da geração 3D é inválido.".into());
    }
    let terminal = state
        .terminal
        .lock()
        .map_err(|_| "O estado do resultado da geração 3D está indisponível.".to_string())?;
    Ok(terminal.get(&operation_id).cloned())
}

#[cfg(test)]
mod tests {
    use super::{
        progress_from_line, release_gpu_generation, reports_cpu_fallback, reserve_gpu_generation,
        safe_operation_id, validate_glb_geometry, validate_reference_provenance,
    };
    use serde_json::json;

    fn fixture(position_count: usize, indices: &[u16]) -> Vec<u8> {
        let mut bin = Vec::new();
        for point in [[0.0_f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 1.0]] {
            for value in point {
                bin.extend_from_slice(&value.to_le_bytes());
            }
        }
        for index in indices {
            bin.extend_from_slice(&index.to_le_bytes());
        }
        let json = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": indices.len() * 2}],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": position_count, "type": "VEC3", "min": [0,0,0], "max": [1,1,1]},
                {"bufferView": 1, "componentType": 5123, "count": indices.len(), "type": "SCALAR"}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}]
        }).to_string();
        let mut json_chunk = json.into_bytes();
        while json_chunk.len() % 4 != 0 {
            json_chunk.push(b' ');
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let total = 12 + 8 + json_chunk.len() + 8 + bin.len();
        let mut glb = Vec::new();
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
    fn accepts_an_embedded_glb_with_renderable_triangle_geometry() {
        let report = validate_glb_geometry(&fixture(3, &[0, 1, 2])).unwrap();
        assert_eq!(report.vertices, 3);
        assert_eq!(report.triangles, 1);
    }

    #[test]
    fn rejects_glbs_with_invalid_triangle_indices_or_corrupt_headers() {
        assert!(validate_glb_geometry(&fixture(3, &[0, 1])).is_err());
        assert!(validate_glb_geometry(&fixture(3, &[0, 1, 3])).is_err());
        let mut glb = fixture(3, &[0, 1, 2]);
        glb[4] = 1;
        assert!(validate_glb_geometry(&glb).is_err());
    }

    #[test]
    fn requires_an_operation_uuid_and_detects_directml_and_cpu_fallback_statuses() {
        assert!(safe_operation_id("f92a7bd5-61d2-44da-b316-abcad4ff11aa"));
        assert!(!safe_operation_id("not-an-operation"));
        assert_eq!(
            progress_from_line("Running on DirectML · AMD Radeon RX 6750 XT, 12 GB")
                .map(|event| event.0),
            Some("directml")
        );
        assert!(reports_cpu_fallback(
            "triposr-encoder failed on GPU and now runs on the CPU."
        ));
        assert!(!reports_cpu_fallback("Running on DirectML"));
    }

    #[test]
    fn validates_original_and_prepared_generation_provenance_without_conflating_assets() {
        let original = "a".repeat(64);
        let prepared = "b".repeat(64);
        assert!(validate_reference_provenance("original", &original, &original).is_ok());
        assert!(validate_reference_provenance("prepared", &prepared, &original).is_ok());
        assert!(validate_reference_provenance("original", &prepared, &original).is_err());
        assert!(validate_reference_provenance("prepared", &original, &original).is_err());
        assert!(validate_reference_provenance("paid", &original, &original).is_err());
    }

    #[test]
    fn shared_gpu_reservation_rejects_a_second_engine_until_the_first_releases() {
        let first = "f92a7bd5-61d2-44da-b316-abcad4ff11aa";
        let second = "f92a7bd5-61d2-44da-b316-abcad4ff11ab";
        reserve_gpu_generation(first).expect("reserve first engine");
        assert!(reserve_gpu_generation(second).is_err());
        release_gpu_generation(first);
        reserve_gpu_generation(second).expect("reserve after first engine finishes");
        release_gpu_generation(second);
    }
}
