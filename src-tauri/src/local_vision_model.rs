use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const MODEL_BYTES: u64 = 1_107_409_952;
const MMPROJ_BYTES: u64 = 445_053_216;
const MAX_PROCESS_SECONDS: u64 = 10 * 60;
pub(super) const MAX_PROMPT_BYTES: usize = 16 * 1024;
const MAX_RESPONSE_BYTES: usize = 12 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Config {
    executable_path: String,
    executable_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    pub(super) configured: bool,
    pub(super) executable_path: Option<String>,
    pub(super) message: String,
}

#[derive(Debug, Clone)]
pub(super) struct Bundle {
    executable: PathBuf,
    model: PathBuf,
    mmproj: PathBuf,
    working_directory: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    pub operation_id: String,
    pub stage: String,
    pub message: String,
}

#[derive(Debug)]
pub(super) struct RunResult {
    pub response: String,
    pub elapsed: Duration,
    pub vulkan_device: String,
    pub gpu_layers: Option<String>,
    pub model_memory: Option<String>,
    pub template_warning: Option<String>,
    pub vision_evidence: Option<String>,
}

pub(super) struct StructuredDecision {
    pub recommendation: String,
    pub identity_preservation: String,
    pub photorealistic_style: String,
    pub visual_evidence: String,
    pub changes_to_try: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StructuredModelResponse {
    recommendation: String,
    identity_preservation: String,
    photorealistic_style: String,
    #[serde(default)]
    visual_evidence: Option<String>,
    changes_to_try: Option<String>,
}

pub(super) fn decision_schema(kind: &str) -> Result<&'static str, String> {
    match kind {
        "analysis" => Ok(
            r#"{"type":"object","additionalProperties":false,"properties":{"recommendation":{"type":"string","enum":["maintain_current","experiment","inconclusive"]},"identityPreservation":{"type":"string","enum":["not_applicable"]},"photorealisticStyle":{"type":"string","enum":["not_applicable"]},"visualEvidence":{"type":"string","maxLength":600},"changesToTry":{"type":"string","maxLength":600}},"required":["recommendation","identityPreservation","photorealisticStyle","changesToTry"]}"#,
        ),
        "comparison" => Ok(
            r#"{"type":"object","additionalProperties":false,"properties":{"recommendation":{"type":"string","enum":["maintain_current","prefer_candidate","inconclusive"]},"identityPreservation":{"type":"string","enum":["confirmed","not_confirmed"]},"photorealisticStyle":{"type":"string","enum":["confirmed","not_confirmed"]},"visualEvidence":{"type":"string","maxLength":600}},"required":["recommendation","identityPreservation","photorealisticStyle"]}"#,
        ),
        _ => Err("Tipo de avaliação visual local inválido.".into()),
    }
}

pub(super) fn parse_decision(response: &str, kind: &str) -> Result<StructuredDecision, String> {
    let _: &'static str = decision_schema(kind)?;
    let parsed: StructuredModelResponse = serde_json::from_str(response).map_err(|_| {
        "O Qwen não retornou o objeto JSON estruturado esperado; a avaliação foi bloqueada."
            .to_string()
    })?;
    let has_changes_field = parsed.changes_to_try.is_some();
    let changes_to_try = parsed.changes_to_try.unwrap_or_default();
    let visual_evidence = parsed
        .visual_evidence
        .unwrap_or_default()
        .trim()
        .to_string();
    let valid = match kind {
        "analysis" => {
            matches!(
                parsed.recommendation.as_str(),
                "maintain_current" | "experiment" | "inconclusive"
            ) && parsed.identity_preservation == "not_applicable"
                && parsed.photorealistic_style == "not_applicable"
                && has_changes_field
                && (parsed.recommendation != "experiment" || !changes_to_try.trim().is_empty())
        }
        "comparison" => {
            matches!(
                parsed.recommendation.as_str(),
                "maintain_current" | "prefer_candidate" | "inconclusive"
            ) && matches!(
                parsed.identity_preservation.as_str(),
                "confirmed" | "not_confirmed"
            ) && matches!(
                parsed.photorealistic_style.as_str(),
                "confirmed" | "not_confirmed"
            ) && !has_changes_field
        }
        _ => false,
    };
    if !valid
        || changes_to_try.chars().any(char::is_control)
        || changes_to_try.chars().count() > 600
        || visual_evidence.chars().any(char::is_control)
        || visual_evidence.chars().count() > 600
    {
        return Err("O resultado estruturado do Qwen é inválido ou contraditório; a avaliação foi bloqueada.".into());
    }
    Ok(StructuredDecision {
        recommendation: parsed.recommendation,
        identity_preservation: parsed.identity_preservation,
        photorealistic_style: parsed.photorealistic_style,
        visual_evidence,
        changes_to_try: changes_to_try.trim().to_string(),
    })
}

pub(super) fn decision_report(decision: &StructuredDecision, kind: &str) -> String {
    let recommendation = match decision.recommendation.as_str() {
        "maintain_current" => "MANTER ATUAL",
        "experiment" => "EXPERIMENTAR",
        "prefer_candidate" => "PREFERIR PROPOSTA",
        _ => "INCONCLUSIVO",
    };
    let identity = match decision.identity_preservation.as_str() {
        "confirmed" => "CONFIRMADA",
        "not_confirmed" => "NÃO CONFIRMADA",
        _ => "NÃO APLICÁVEL",
    };
    let photorealism = match decision.photorealistic_style.as_str() {
        "confirmed" => "CONFIRMADO",
        "not_confirmed" => "NÃO CONFIRMADO",
        _ => "NÃO APLICÁVEL",
    };
    if kind == "comparison" {
        format!("Preferência: {recommendation}\nPreservação da identidade visual: {identity}\nEstilo fotorrealista: {photorealism}")
    } else {
        if decision.changes_to_try.is_empty() {
            format!("Recomendação: {recommendation}")
        } else {
            format!(
                "Recomendação: {recommendation}\nMudança a experimentar: {}",
                decision.changes_to_try
            )
        }
    }
}

/// Exige confirmação observável de que o runtime multimodal codificou as imagens
/// antes de devolver uma avaliação como concluída. A ausência da linha mtmd no log
/// verbose significa que os pixels não passaram pelo projector visual.
pub(super) fn confirm_vision_evidence(evidence: Option<String>) -> Result<String, String> {
    match evidence {
        Some(value) if !value.trim().is_empty() => Ok(value),
        _ => Err("O runtime não registrou a codificação das imagens no projector visual (mtmd); a avaliação foi interrompida e nada foi marcado como concluído.".into()),
    }
}

fn regular_file(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| format!("Arquivo local ausente ou inacessível: {}", path.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!(
            "O caminho local não é um arquivo regular: {}",
            path.display()
        ));
    }
    Ok(metadata)
}

fn image_argument(images: &[PathBuf]) -> Result<String, String> {
    let paths = images
        .iter()
        .map(|path| {
            let path = path
                .to_str()
                .ok_or_else(|| "Um caminho de imagem não pode ser representado pelo runtime Qwen3-VL.".to_string())?;
            if path.contains(',') {
                return Err("O caminho de uma imagem contém vírgula, incompatível com a lista de imagens do llama.cpp.".into());
            }
            Ok(path)
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(paths.join(","))
}

fn add_image_argument(command: &mut Command, images: &[PathBuf]) -> Result<(), String> {
    let images_argument = image_argument(images)?;
    command.arg("--image").arg(images_argument);
    Ok(())
}

fn reports_repeated_image_argument(line: &str) -> bool {
    line.contains("argument '--image' specified multiple times")
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path)
        .map_err(|_| "Não foi possível ler o executável llama.cpp.".to_string())?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)
        .map_err(|_| "Não foi possível verificar o executável llama.cpp.".to_string())?;
    Ok(format!("{:x}", digest.finalize()))
}

fn checked_model(path: PathBuf, name: &str, size: u64) -> Result<PathBuf, String> {
    let metadata = regular_file(&path)?;
    if metadata.len() != size {
        return Err(format!(
            "O arquivo {name} não tem o tamanho do artefato Qwen3-VL 2B validado."
        ));
    }
    Ok(path)
}

pub(super) fn validate_executable(path: &Path) -> Result<(PathBuf, String), String> {
    let canonical = path
        .canonicalize()
        .map_err(|_| "Não foi possível localizar llama-mtmd-cli.exe.".to_string())?;
    if canonical.file_name().and_then(|name| name.to_str()) != Some("llama-mtmd-cli.exe")
        || regular_file(&canonical)?.len() < 50_000
    {
        return Err(
            "Selecione llama-mtmd-cli.exe do pacote Windows/Vulkan oficial do llama.cpp.".into(),
        );
    }
    let runtime = canonical
        .parent()
        .ok_or("A pasta do runtime llama.cpp é inválida.")?;
    for companion in [
        "ggml-vulkan.dll",
        "ggml.dll",
        "llama.dll",
        "llama-common.dll",
        "mtmd.dll",
    ] {
        regular_file(&runtime.join(companion))
            .map_err(|_| format!("O runtime selecionado não contém {companion}."))?;
    }
    let root = runtime
        .parent()
        .ok_or("A estrutura do ambiente Qwen3-VL é inválida.")?;
    let models = root.join("models");
    checked_model(
        models.join("Qwen3VL-2B-Instruct-Q4_K_M.gguf"),
        "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
        MODEL_BYTES,
    )?;
    checked_model(
        models.join("mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf"),
        "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
        MMPROJ_BYTES,
    )?;
    Ok((canonical.clone(), sha256_file(&canonical)?))
}

pub(super) fn save_config(path: &Path, executable: &Path) -> Result<Config, String> {
    let (canonical, digest) = validate_executable(executable)?;
    let config = Config {
        executable_path: canonical.to_string_lossy().into_owned(),
        executable_sha256: digest,
    };
    let bytes = serde_json::to_vec(&config)
        .map_err(|_| "Não foi possível serializar a configuração Qwen3-VL local.".to_string())?;
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar a configuração temporária do Qwen3-VL.".to_string())?;
    file.write_all(&bytes)
        .map_err(|_| "Não foi possível gravar a configuração Qwen3-VL local.".to_string())?;
    drop(file);
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(format!(
            "Não foi possível salvar a configuração Qwen3-VL local: {error}"
        ));
    }
    Ok(config)
}

pub(super) fn load_config(path: &Path) -> Result<Option<Config>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Não foi possível ler a configuração Qwen3-VL local.".into()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return Err("A configuração Qwen3-VL não é um arquivo regular válido.".into());
    }
    serde_json::from_slice(
        &fs::read(path)
            .map_err(|_| "Não foi possível ler a configuração Qwen3-VL local.".to_string())?,
    )
    .map(Some)
    .map_err(|_| "A configuração Qwen3-VL local está inválida.".into())
}

pub(super) fn bundle(config: &Config) -> Result<Bundle, String> {
    let path = PathBuf::from(&config.executable_path);
    let (executable, digest) = validate_executable(&path)?;
    if digest != config.executable_sha256 {
        return Err(
            "llama-mtmd-cli.exe mudou desde a seleção; selecione novamente o runtime validado."
                .into(),
        );
    }
    let runtime = executable
        .parent()
        .ok_or("A pasta do runtime llama.cpp é inválida.")?;
    let models = runtime
        .parent()
        .ok_or("A estrutura do ambiente Qwen3-VL é inválida.")?
        .join("models");
    let working_directory = runtime.to_path_buf();
    Ok(Bundle {
        executable,
        model: checked_model(
            models.join("Qwen3VL-2B-Instruct-Q4_K_M.gguf"),
            "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
            MODEL_BYTES,
        )?,
        mmproj: checked_model(
            models.join("mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf"),
            "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
            MMPROJ_BYTES,
        )?,
        working_directory,
    })
}

pub(super) fn status(path: &Path) -> Status {
    match load_config(path) {
        Ok(Some(config)) => match bundle(&config) {
            Ok(_) => Status {
                configured: true,
                executable_path: Some(config.executable_path),
                message: "Qwen3-VL 2B local pronto; modelo e projector existentes foram validados."
                    .into(),
            },
            Err(error) => Status {
                configured: false,
                executable_path: Some(config.executable_path),
                message: error,
            },
        },
        Ok(None) => Status {
            configured: false,
            executable_path: None,
            message: "Selecione llama-mtmd-cli.exe do ambiente Qwen3-VL local.".into(),
        },
        Err(error) => Status {
            configured: false,
            executable_path: None,
            message: error,
        },
    }
}

pub(super) fn sanitize_response(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("A resposta visual local excedeu o limite de 12 KiB.".into());
    }
    let decoded = String::from_utf8_lossy(bytes);
    let clean = strip_ansi_sequences(&decoded);
    let public_response = if let Some((_, final_text)) = clean.rsplit_once("</think>") {
        final_text.trim()
    } else if clean.contains("<think>") {
        return Err("A saída do modelo contém um bloco de raciocínio não encerrado; ela não foi exibida nem salva.".into());
    } else {
        clean.trim()
    };
    if public_response.is_empty() {
        return Err("O modelo local não retornou uma avaliação textual.".into());
    }
    Ok(public_response.to_string())
}

fn strip_ansi_sequences(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut escape = false;
    for character in input.chars() {
        if escape {
            if character.is_ascii_alphabetic() || character == 'm' {
                escape = false;
            }
        } else if character == '\u{1b}' {
            escape = true;
        } else {
            output.push(character);
        }
    }
    output
}

fn progress_line(operation_id: &str, line: &str) -> Option<Progress> {
    let lower = line.to_ascii_lowercase();
    let (stage, message) = if lower.contains("using device vulkan0") {
        let name = line
            .split("using device Vulkan0")
            .nth(1)
            .unwrap_or("")
            .trim();
        ("device", format!("Qwen3-VL executando em Vulkan0 {name}"))
    } else if lower.contains("offloaded") && lower.contains("layers to gpu") {
        ("loading", line.trim().to_string())
    } else if lower.contains("encoding mtmd batch") {
        (
            "vision",
            "Codificando a(s) imagem(ns) no projector visual".into(),
        )
    } else if lower.contains("mtmd batch encoding done") {
        ("vision", line.trim().to_string())
    } else if lower.contains("prompt eval time") {
        ("prefill", "Processando contexto e imagem".into())
    } else if lower.contains("eval time =") {
        ("generating", "Gerando avaliação local".into())
    } else if lower.contains("template application failed") {
        ("warning", "O runtime registrou um aviso de template multimodal; a resposta será validada antes de salvar".into())
    } else {
        return None;
    };
    Some(Progress {
        operation_id: operation_id.into(),
        stage: stage.into(),
        message,
    })
}

fn stream_stderr<R: Read + Send + 'static>(
    reader: R,
    sender: mpsc::Sender<String>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buffer = Vec::new();
        loop {
            let (consumed, delimiter_found) = {
                let available = match reader.fill_buf() {
                    Ok(available) if !available.is_empty() => available,
                    _ => break,
                };
                match available
                    .iter()
                    .position(|byte| matches!(byte, b'\r' | b'\n'))
                {
                    Some(index) => {
                        buffer.extend_from_slice(&available[..index]);
                        (index + 1, true)
                    }
                    None => {
                        buffer.extend_from_slice(available);
                        (available.len(), false)
                    }
                }
            };
            reader.consume(consumed);
            if delimiter_found {
                let line = String::from_utf8_lossy(&buffer).trim().to_string();
                if !line.is_empty() && sender.send(line).is_err() {
                    break;
                }
                buffer.clear();
            }
        }
        if !buffer.is_empty() {
            let _ = sender.send(String::from_utf8_lossy(&buffer).trim().to_string());
        }
    })
}

pub(super) fn run<F>(
    bundle: &Bundle,
    images: &[PathBuf],
    prompt_file: &Path,
    schema_file: Option<&Path>,
    operation_id: &str,
    mut progress: F,
) -> Result<RunResult, String>
where
    F: FnMut(Progress),
{
    if images.is_empty() || images.len() > 5 {
        return Err("A análise local requer entre uma e cinco imagens de referência.".into());
    }
    regular_file(prompt_file)?;
    if let Some(schema_file) = schema_file {
        regular_file(schema_file)?;
    }
    for image in images {
        regular_file(image)?;
    }
    let mut command = Command::new(&bundle.executable);
    let temperature = if schema_file.is_some() { "0.0" } else { "0.7" };
    command
        .current_dir(&bundle.working_directory)
        .arg("-m")
        .arg(&bundle.model)
        .arg("--mmproj")
        .arg(&bundle.mmproj);
    if let Some(schema_file) = schema_file {
        command.arg("--json-schema-file").arg(schema_file);
    }
    add_image_argument(&mut command, images)?;
    command
        .args([
            "--device",
            "Vulkan0",
            "--mmproj-device",
            "Vulkan0",
            "-ngl",
            "all",
            "-c",
            "8192",
            "--image-min-tokens",
            "1024",
            "-n",
            "512",
            "--temp",
            temperature,
            "--top-k",
            "20",
            "--top-p",
            "0.8",
            "--repeat-penalty",
            "1.1",
            "--repeat-last-n",
            "128",
            "--seed",
            "42",
            "-v",
            "-f",
        ])
        .arg(prompt_file)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar Qwen3-VL local: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("Não foi possível capturar a resposta do Qwen3-VL.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Não foi possível monitorar o log local.")?;
    let (sender, receiver) = mpsc::channel();
    let stderr_reader = stream_stderr(stderr, sender.clone());
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        bytes
    });
    drop(sender);
    progress(Progress {
        operation_id: operation_id.into(),
        stage: "started".into(),
        message: "Iniciando Qwen3-VL 2B local no backend Vulkan".into(),
    });
    let started = Instant::now();
    let mut device = None;
    let mut gpu_layers = None;
    let mut model_memory_parts = Vec::new();
    let mut template_warning = None;
    let mut vision_evidence = None;
    let mut repeated_image_argument_warning = false;
    loop {
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => {
                repeated_image_argument_warning |= reports_repeated_image_argument(&line);
                if line.contains("Template application failed") {
                    template_warning = Some("Aviso não fatal: o CLI falhou ao renderizar parte do template de reasoning, mas a inferência terminou. A saída foi revisada antes de ser exibida.".to_string());
                }
                if let Some(event) = progress_line(operation_id, &line) {
                    if event.stage == "device" {
                        device = Some(event.message.clone());
                    }
                    if event.stage == "loading" {
                        gpu_layers = Some(event.message.clone());
                    }
                    if event.stage == "vision" {
                        vision_evidence = Some(event.message.clone());
                    }
                    if event.message.contains("model buffer size")
                        || event.message.contains("KV buffer size")
                        || event.message.contains("compute buffer size")
                    {
                        model_memory_parts.push(event.message.clone());
                    }
                    progress(event);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) | Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if started.elapsed() > Duration::from_secs(MAX_PROCESS_SECONDS) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stderr_reader.join();
            let _ = stdout_reader.join();
            return Err("A avaliação Qwen3-VL ultrapassou 10 minutos e foi encerrada.".into());
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Não foi possível acompanhar Qwen3-VL: {error}"))?
        {
            let _ = stderr_reader.join();
            while let Ok(line) = receiver.try_recv() {
                repeated_image_argument_warning |= reports_repeated_image_argument(&line);
                if line.contains("Template application failed") {
                    template_warning = Some("Aviso não fatal: o CLI falhou ao renderizar parte do template de reasoning, mas a inferência terminou. A saída foi revisada antes de ser exibida.".to_string());
                }
                if let Some(event) = progress_line(operation_id, &line) {
                    if event.stage == "device" {
                        device = Some(event.message.clone())
                    }
                    if event.stage == "loading" {
                        gpu_layers = Some(event.message.clone())
                    }
                    if event.stage == "vision" {
                        vision_evidence = Some(event.message.clone())
                    }
                    if event.message.contains("model buffer size")
                        || event.message.contains("KV buffer size")
                        || event.message.contains("compute buffer size")
                    {
                        model_memory_parts.push(event.message.clone());
                    }
                    progress(event)
                }
            }
            let response_bytes = stdout_reader
                .join()
                .map_err(|_| "A captura da resposta Qwen3-VL falhou.".to_string())?;
            if repeated_image_argument_warning {
                return Err("O llama.cpp informou que ignorou referências de imagem repetidas; a avaliação foi bloqueada.".into());
            }
            if !status.success() {
                return Err(format!(
                    "llama-mtmd-cli terminou com código {}.",
                    status.code().unwrap_or(-1)
                ));
            }
            let response = sanitize_response(&response_bytes)?;
            if device.is_none() {
                return Err(
                    "Qwen3-VL concluiu sem reportar Vulkan0; a resposta não foi arquivada.".into(),
                );
            }
            let vision_evidence = confirm_vision_evidence(vision_evidence)?;
            return Ok(RunResult {
                response,
                elapsed: started.elapsed(),
                vulkan_device: device.unwrap_or_default(),
                gpu_layers,
                model_memory: if model_memory_parts.is_empty() {
                    None
                } else {
                    Some(model_memory_parts.join("; "))
                },
                template_warning,
                vision_evidence: Some(vision_evidence),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        add_image_argument, confirm_vision_evidence, decision_schema, parse_decision,
        progress_line, reports_repeated_image_argument, sanitize_response,
    };
    use std::path::PathBuf;
    use std::process::Command;

    #[test]
    fn serializes_all_image_paths_in_order_for_llama_cpp() {
        let images = [
            PathBuf::from(r"C:\profiles\Normandy\official anchor.png"),
            PathBuf::from(r"C:\profiles\Normandy\current.png"),
            PathBuf::from(r"C:\profiles\Normandy\candidate.png"),
        ];

        let mut command = Command::new("llama-mtmd-cli.exe");
        add_image_argument(&mut command, &images).expect("image list argument");
        let args = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "--image");
        assert_eq!(
            args[1],
            r"C:\profiles\Normandy\official anchor.png,C:\profiles\Normandy\current.png,C:\profiles\Normandy\candidate.png"
        );
    }

    #[test]
    fn rejects_image_paths_that_cannot_be_represented_in_cli_comma_list() {
        let images = [
            PathBuf::from(r"C:\profiles\Normandy\anchor.png"),
            PathBuf::from(r"C:\profiles\Normandy,Local\candidate.png"),
        ];

        let mut command = Command::new("llama-mtmd-cli.exe");
        assert!(add_image_argument(&mut command, &images).is_err());
        assert!(command.get_args().next().is_none());
    }

    #[test]
    fn detects_llama_cpp_warning_that_would_drop_image_references() {
        assert!(reports_repeated_image_argument(
            "W DEPRECATED: argument '--image' specified multiple times, use comma-separated values instead (only last value will be used)"
        ));
        assert!(!reports_repeated_image_argument(
            "mtmd batch encoding done in 123 ms"
        ));
    }

    #[test]
    fn reports_mtmd_vision_stages_as_evaluation_evidence() {
        let started = progress_line("op-1", "mtmd: encoding mtmd batch, n_tokens = 640")
            .expect("vision start evidence");
        assert_eq!(started.stage, "vision");
        let done = progress_line("op-1", "mtmd batch encoding done in 123 ms")
            .expect("vision done evidence");
        assert_eq!(done.stage, "vision");
        assert!(progress_line("op-1", "llama_new_context_with_model: n_ctx = 8192").is_none());
    }

    #[test]
    fn refuses_completion_without_observed_vision_encoding() {
        assert_eq!(
            confirm_vision_evidence(Some("mtmd batch encoding done in 123 ms".into())).unwrap(),
            "mtmd batch encoding done in 123 ms"
        );
        assert!(confirm_vision_evidence(None).is_err());
        assert!(confirm_vision_evidence(Some("   ".into())).is_err());
    }

    #[test]
    fn structured_comparison_requires_one_explicit_consistent_decision() {
        let positive = parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"Traços do rosto semelhantes; cenário mais iluminado."}"#,
            "comparison",
        ).expect("valid positive decision");
        assert_eq!(positive.recommendation, "prefer_candidate");
        assert_eq!(positive.identity_preservation, "confirmed");
        assert_eq!(
            positive.visual_evidence,
            "Traços do rosto semelhantes; cenário mais iluminado."
        );
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"maybe","photorealisticStyle":"confirmed","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"Evidência","extra":"conflicting"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision("Resposta livre: talvez a proposta.", "comparison").is_err());
        assert!(parse_decision(
            r#"{"recommendation":"maintain_current","recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"Evidência","changesToTry":"extra"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"maintain_current","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"uma observação"}"#,
            "comparison",
        ).is_ok());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed"}"#,
            "comparison",
        )
        .expect("legacy comparison output remains compatible when no evidence is returned")
        .visual_evidence
        .is_empty());
    }

    #[test]
    fn structured_analysis_and_comparison_have_distinct_constrained_schemas() {
        let analysis = decision_schema("analysis").expect("analysis schema");
        let comparison = decision_schema("comparison").expect("comparison schema");
        assert!(analysis.contains("\"experiment\""));
        assert!(analysis.contains("\"not_applicable\""));
        assert!(analysis.contains("\"changesToTry\""));
        assert!(analysis.contains("\"visualEvidence\""));
        assert!(comparison.contains("\"prefer_candidate\""));
        assert!(comparison.contains("\"confirmed\""));
        assert!(comparison.contains("\"visualEvidence\""));
        assert!(decision_schema("unknown").is_err());
        assert!(parse_decision(
            r#"{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"Cabelo azul e fundo ciano.","changesToTry":"Mudar iluminação e cenário."}"#,
            "analysis",
        ).is_ok());
        assert!(parse_decision(
            r#"{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"Cabelo azul.","changesToTry":""}"#,
            "analysis",
        ).is_err());
        assert!(parse_decision(
            &format!(r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"{}","changesToTry":""}}"#, "x".repeat(601)),
            "analysis",
        ).is_err());
        let uncertain = parse_decision(
            r#"{"recommendation":"inconclusive","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"","changesToTry":""}"#,
            "analysis",
        ).expect("uncertain analysis may record no visual evidence");
        assert!(uncertain.visual_evidence.is_empty());
    }

    #[test]
    fn strips_private_thinking_and_refuses_unclosed_thinking_blocks() {
        assert_eq!(
            sanitize_response(b"<think>private</think>Resposta final").unwrap(),
            "Resposta final"
        );
        assert!(sanitize_response(b"<think>private").is_err());
    }
}
