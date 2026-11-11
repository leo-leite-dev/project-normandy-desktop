use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const DIFFUSION_MODEL_BYTES: u64 = 2_460_378_560;
const TEXT_ENCODER_BYTES: u64 = 2_383_310_112;
const VAE_BYTES: u64 = 168_120_878;
const MAX_PROCESS_SECONDS: u64 = 20 * 60;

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
    pub executable: PathBuf,
    pub diffusion_model: PathBuf,
    pub text_encoder: PathBuf,
    pub vae: PathBuf,
    working_directory: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    pub operation_id: String,
    pub stage: String,
    pub message: String,
    pub completed: Option<u32>,
    pub total: Option<u32>,
}

#[derive(Debug)]
pub(super) struct RunResult {
    pub elapsed: Duration,
    pub vulkan_device: Option<String>,
    pub parameter_memory: Option<String>,
}

fn regular_file(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| {
        format!(
            "Arquivo necessário ausente ou inacessível: {}",
            path.display()
        )
    })?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!(
            "O caminho não é um arquivo regular: {}",
            path.display()
        ));
    }
    Ok(metadata)
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path)
        .map_err(|_| "Não foi possível ler o executável Vulkan.".to_string())?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)
        .map_err(|_| "Não foi possível verificar o executável Vulkan.".to_string())?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn model_file(models: &Path, name: &str, expected_size: u64) -> Result<PathBuf, String> {
    let path = models.join(name);
    let metadata = regular_file(&path)?;
    if metadata.len() != expected_size {
        return Err(format!("O componente local {name} tem tamanho inesperado; selecione o ambiente FLUX.2 Klein 4B validado."));
    }
    Ok(path)
}

pub(super) fn validate_executable(path: &Path) -> Result<(PathBuf, String), String> {
    let canonical = path
        .canonicalize()
        .map_err(|_| "Não foi possível localizar o executável selecionado.".to_string())?;
    let metadata = regular_file(&canonical)?;
    if metadata.len() < 100_000
        || canonical.file_name().and_then(|name| name.to_str()) != Some("sd-cli.exe")
    {
        return Err(
            "Selecione o sd-cli.exe Windows do stable-diffusion.cpp com backend Vulkan.".into(),
        );
    }
    let bin = canonical
        .parent()
        .ok_or("A pasta do executável é inválida.")?;
    for companion in ["ggml-vulkan.dll", "stable-diffusion.dll", "ggml.dll"] {
        regular_file(&bin.join(companion)).map_err(|_| format!("O pacote selecionado não contém {companion}; escolha o pacote Windows/Vulkan completo."))?;
    }
    let root = bin
        .parent()
        .ok_or("A estrutura do ambiente local é inválida.")?;
    let models = root.join("models");
    model_file(&models, "flux-2-klein-4b-Q4_0.gguf", DIFFUSION_MODEL_BYTES)?;
    model_file(&models, "Qwen3-4B-Q4_K_S.gguf", TEXT_ENCODER_BYTES)?;
    model_file(&models, "flux2-klein-vae.safetensors", VAE_BYTES)?;
    Ok((canonical.clone(), file_sha256(&canonical)?))
}

pub(super) fn bundle_from_config(config: &Config) -> Result<Bundle, String> {
    let selected = PathBuf::from(&config.executable_path);
    let (executable, digest) = validate_executable(&selected)?;
    if digest != config.executable_sha256 {
        return Err(
            "O executável Vulkan mudou desde a seleção. Selecione novamente o sd-cli.exe validado."
                .into(),
        );
    }
    let bin = executable
        .parent()
        .ok_or("A pasta do executável é inválida.")?;
    let root = bin
        .parent()
        .ok_or("A estrutura do ambiente local é inválida.")?;
    let models = root.join("models");
    let working_directory = bin.to_path_buf();
    Ok(Bundle {
        executable,
        diffusion_model: model_file(&models, "flux-2-klein-4b-Q4_0.gguf", DIFFUSION_MODEL_BYTES)?,
        text_encoder: model_file(&models, "Qwen3-4B-Q4_K_S.gguf", TEXT_ENCODER_BYTES)?,
        vae: model_file(&models, "flux2-klein-vae.safetensors", VAE_BYTES)?,
        working_directory,
    })
}

pub(super) fn load_config(path: &Path) -> Result<Option<Config>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Não foi possível ler a seleção do gerador local.".into()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return Err("A configuração do gerador local não é um arquivo regular válido.".into());
    }
    serde_json::from_slice(
        &fs::read(path)
            .map_err(|_| "Não foi possível ler a seleção do gerador local.".to_string())?,
    )
    .map(Some)
    .map_err(|_| "A configuração do gerador local está inválida.".into())
}

pub(super) fn save_config(path: &Path, executable: &Path) -> Result<Config, String> {
    let (canonical, digest) = validate_executable(executable)?;
    let config = Config {
        executable_path: canonical.to_string_lossy().into_owned(),
        executable_sha256: digest,
    };
    let bytes = serde_json::to_vec(&config)
        .map_err(|_| "Não foi possível serializar a seleção do gerador local.".to_string())?;
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| {
            "Não foi possível criar a configuração temporária do gerador local.".to_string()
        })?;
    file.write_all(&bytes)
        .map_err(|_| "Não foi possível gravar a seleção do gerador local.".to_string())?;
    drop(file);
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(format!(
            "Não foi possível salvar a seleção do gerador local: {error}"
        ));
    }
    Ok(config)
}

pub(super) fn status(path: &Path) -> Status {
    match load_config(path) {
        Ok(Some(config)) => match bundle_from_config(&config) {
            Ok(_) => Status {
                configured: true,
                executable_path: Some(config.executable_path),
                message: "FLUX.2 Klein 4B local pronto; os pesos existentes foram encontrados."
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
            message: "Selecione o sd-cli.exe Windows/Vulkan do ambiente FLUX existente.".into(),
        },
        Err(error) => Status {
            configured: false,
            executable_path: None,
            message: error,
        },
    }
}

pub(super) fn image_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() >= 24 {
        let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap_or([0; 4]));
        let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap_or([0; 4]));
        if (64..=4096).contains(&width) && (64..=4096).contains(&height) {
            let max_area = (512 * 768) as f32;
            let scale = (max_area / (width as f32 * height as f32)).sqrt().min(1.0);
            let rounded =
                |dimension: u32| (((dimension as f32 * scale / 64.0).round() as u32).max(1)) * 64;
            return (rounded(width), rounded(height));
        }
    }
    (512, 512)
}

fn progress_for_line(operation_id: &str, line: &str) -> Option<Progress> {
    let lower = line.to_ascii_lowercase();
    let (stage, message) = if lower.contains("ggml_vulkan: found") {
        (
            "device",
            "Enumerando dispositivos Vulkan locais".to_string(),
        )
    } else if lower.contains("ggml_vulkan:") && lower.contains("amd radeon") {
        let device = line
            .split_once(" = ")
            .map(|(_, name)| name.split(" |").next().unwrap_or(name).trim())
            .unwrap_or("GPU AMD");
        ("device", format!("Dispositivo Vulkan disponível: {device}"))
    } else if lower.contains("total params memory size") {
        let memory = line
            .split_once("(VRAM ")
            .and_then(|(_, tail)| tail.split_once(")"))
            .map(|(memory, _)| format!("VRAM {}", memory.replace(", RAM ", " de RAM ")))
            .unwrap_or_else(|| "memória de pesos calculada".into());
        (
            "memory",
            format!("Distribuição reportada pelo modelo: {memory}"),
        )
    } else if lower.contains("loading diffusion model") {
        ("loading", "Carregando FLUX.2 Klein 4B".to_string())
    } else if lower.contains("loading llm") {
        ("loading", "Carregando encoder Qwen3".to_string())
    } else if lower.contains("loading vae") {
        ("loading", "Carregando VAE FLUX.2".to_string())
    } else if lower.contains("preprocess ref") {
        (
            "preparing",
            "Preparando o retrato de referência".to_string(),
        )
    } else if lower.contains("edit mode") || lower.contains("encode_first_stage") {
        ("encoding", "Codificando a imagem de referência".to_string())
    } else if lower.contains("get_learned_condition") {
        ("conditioning", "Preparando o prompt local".to_string())
    } else if lower.contains("generating image") {
        ("sampling", "Iniciando edição no backend Vulkan".to_string())
    } else if lower.contains("sampling completed") {
        ("decoding", "Decodificando a imagem editada".to_string())
    } else if lower.contains("save result image") {
        ("saving", "Salvando PNG da edição".to_string())
    } else {
        ("running", "Executando FLUX.2 Klein localmente".to_string())
    };
    let fraction = line.split_whitespace().find_map(|token| {
        let token =
            token.trim_matches(|character: char| !character.is_ascii_digit() && character != '/');
        let (done, total) = token.split_once('/')?;
        let done = done.parse::<u32>().ok()?;
        let total = total.parse::<u32>().ok()?;
        (total > 0 && done <= total).then_some((done, total))
    });
    let (stage, message) =
        if let Some((completed, total)) = fraction.filter(|(_, total)| *total <= 40) {
            ("sampling", format!("Etapa de difusão {completed}/{total}"))
        } else if fraction.is_some() && stage != "device" && stage != "memory" {
            (
                stage,
                format!(
                    "{message} · {}%",
                    fraction
                        .map(|(done, total)| done * 100 / total)
                        .unwrap_or(0)
                ),
            )
        } else {
            (stage, message)
        };
    Some(Progress {
        operation_id: operation_id.into(),
        stage: stage.into(),
        message,
        completed: fraction.map(|item| item.0),
        total: fraction.map(|item| item.1),
    })
}

fn read_child_stream<R: std::io::Read + Send + 'static>(
    stream: R,
    sender: mpsc::Sender<String>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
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
            let line = String::from_utf8_lossy(&buffer).trim().to_string();
            if !line.is_empty() {
                let _ = sender.send(line);
            }
        }
    })
}

pub(super) fn run<F>(
    bundle: &Bundle,
    identity_anchor: &Path,
    input: &Path,
    output: &Path,
    prompt: &str,
    operation_id: &str,
    width: u32,
    height: u32,
    mut progress: F,
) -> Result<RunResult, String>
where
    F: FnMut(Progress),
{
    let mut command = Command::new(&bundle.executable);
    command
        .current_dir(&bundle.working_directory)
        .arg("--diffusion-model")
        .arg(&bundle.diffusion_model)
        .arg("--vae")
        .arg(&bundle.vae)
        .arg("--llm")
        .arg(&bundle.text_encoder)
        .args([
            "--backend",
            "vulkan0",
            "--auto-fit",
            "on",
            "--max-vram",
            "vulkan0=9",
            "--steps",
            "4",
            "--cfg-scale",
            "1.0",
            "--width",
        ])
        .arg(width.to_string())
        .arg("--height")
        .arg(height.to_string())
        .arg("--ref-image")
        .arg(identity_anchor)
        .arg("--ref-image")
        .arg(input)
        .arg("--increase-ref-index")
        .arg("-p")
        .arg(prompt)
        .arg("--output")
        .arg(output)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar o sd-cli Vulkan: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Não foi possível monitorar a saída do sd-cli.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Não foi possível monitorar os erros do sd-cli.")?;
    let (sender, receiver) = mpsc::channel::<String>();
    let readers = [
        read_child_stream(stdout, sender.clone()),
        read_child_stream(stderr, sender.clone()),
    ];
    drop(sender);
    let started = Instant::now();
    progress(Progress {
        operation_id: operation_id.into(),
        stage: "started".into(),
        message: "Iniciando FLUX.2 Klein 4B pelo backend Vulkan".into(),
        completed: None,
        total: None,
    });
    let mut recent_errors = Vec::new();
    let mut vulkan_device = None;
    let mut parameter_memory = None;
    loop {
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => {
                if line.contains("ERROR") || line.contains("error:") || line.contains("failed") {
                    recent_errors.push(line.clone());
                    if recent_errors.len() > 8 {
                        recent_errors.remove(0);
                    }
                }
                if let Some(event) = progress_for_line(operation_id, &line) {
                    match event.stage.as_str() {
                        "device" if event.message.starts_with("Dispositivo Vulkan disponível:") => {
                            vulkan_device = Some(event.message.clone());
                        }
                        "memory" => parameter_memory = Some(event.message.clone()),
                        _ => {}
                    }
                    progress(event);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) | Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if started.elapsed() > Duration::from_secs(MAX_PROCESS_SECONDS) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("A geração local excedeu o limite de 20 minutos e foi encerrada.".into());
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Não foi possível acompanhar o sd-cli: {error}"))?
        {
            for reader in readers {
                let _ = reader.join();
            }
            while let Ok(line) = receiver.try_recv() {
                if line.contains("ERROR") || line.contains("error:") || line.contains("failed") {
                    recent_errors.push(line.clone());
                    if recent_errors.len() > 8 {
                        recent_errors.remove(0);
                    }
                }
                if let Some(event) = progress_for_line(operation_id, &line) {
                    match event.stage.as_str() {
                        "device" if event.message.starts_with("Dispositivo Vulkan disponível:") => {
                            vulkan_device = Some(event.message.clone());
                        }
                        "memory" => parameter_memory = Some(event.message.clone()),
                        _ => {}
                    }
                    progress(event);
                }
            }
            if !status.success() {
                let detail = recent_errors.into_iter().collect::<Vec<_>>().join(" | ");
                return Err(if detail.is_empty() {
                    format!(
                        "sd-cli terminou com código {}.",
                        status.code().unwrap_or(-1)
                    )
                } else {
                    format!(
                        "sd-cli terminou com código {}: {detail}",
                        status.code().unwrap_or(-1)
                    )
                });
            }
            return Ok(RunResult {
                elapsed: started.elapsed(),
                vulkan_device,
                parameter_memory,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{image_dimensions, progress_for_line};

    #[test]
    fn uses_portrait_dimensions_without_upscaling() {
        let mut png = vec![0; 24];
        png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png[16..20].copy_from_slice(&1024_u32.to_be_bytes());
        png[20..24].copy_from_slice(&1536_u32.to_be_bytes());
        assert_eq!(image_dimensions(&png), (512, 768));
    }

    #[test]
    fn reports_diffusion_step_progress_without_raw_log_content() {
        let event = progress_for_line("op-1", "|############> | 2/4 - 1.6s/it").unwrap();
        assert_eq!(event.stage, "sampling");
        assert_eq!(event.completed, Some(2));
        assert_eq!(event.total, Some(4));
    }

    #[test]
    fn surfaces_backend_device_and_actual_parameter_memory_from_cli_logs() {
        let device = progress_for_line(
            "op-1",
            "ggml_vulkan: 0 = AMD Radeon Test GPU (AMD driver) | uma: 0",
        )
        .unwrap();
        assert_eq!(device.stage, "device");
        assert!(device.message.contains("AMD Radeon Test GPU"));

        let memory = progress_for_line(
            "op-1",
            "total params memory size = 1024.00MB (VRAM 1024.00MB, RAM 0.00MB)",
        )
        .unwrap();
        assert_eq!(memory.stage, "memory");
        assert!(memory.message.contains("VRAM 1024.00MB"));
    }

    #[tokio::test]
    async fn shared_mirror_generation_gate_rejects_a_concurrent_run() {
        let service = super::super::PersonalOpenCodeService::default();
        let permit = service
            .mirror_image_generation_lock
            .clone()
            .try_lock_owned()
            .expect("the image-generation gate starts available");
        assert!(service
            .mirror_image_generation_lock
            .clone()
            .try_lock_owned()
            .is_err());
        drop(permit);
        assert!(service
            .mirror_image_generation_lock
            .clone()
            .try_lock_owned()
            .is_ok());
    }
}
