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
    pub visual_quality: Option<String>,
    pub changes_to_try: String,
    pub technical_quality: Option<VisualQualityAssessment>,
    pub physical_appearance: Option<PhysicalAppearanceAssessment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PhysicalAppearanceAssessment {
    pub features: Vec<PhysicalFeatureObservation>,
    pub style_evidence: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum PhysicalFeature {
    Face,
    Eyes,
    Eyebrows,
    Nose,
    Lips,
    Hair,
    Bangs,
    Makeup,
}

impl PhysicalFeature {
    fn label(self) -> &'static str {
        match self {
            Self::Face => "rosto",
            Self::Eyes => "olhos",
            Self::Eyebrows => "sobrancelhas",
            Self::Nose => "nariz",
            Self::Lips => "lábios",
            Self::Hair => "cabelo",
            Self::Bangs => "franja",
            Self::Makeup => "maquiagem",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum PhysicalFeatureCertainty {
    Visible,
    Uncertain,
    Inconclusive,
    NotVisible,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PhysicalFeatureObservation {
    pub feature: PhysicalFeature,
    pub certainty: PhysicalFeatureCertainty,
    pub observation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct VisualQualityAssessment {
    pub sharpness: ApparentSharpness,
    pub blur: BlurAssessment,
    pub lighting: LightingAssessment,
    pub artifacts: ArtifactAssessment,
    pub visual_note: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ApparentSharpness {
    Clear,
    Soft,
    Inconclusive,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum BlurAssessment {
    NotObserved,
    Possible,
    Pronounced,
    Inconclusive,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum LightingAssessment {
    Balanced,
    Underexposed,
    Overexposed,
    Uneven,
    Inconclusive,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ArtifactAssessment {
    NotObserved,
    Possible,
    Visible,
    Inconclusive,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StructuredModelResponse {
    recommendation: String,
    identity_preservation: String,
    photorealistic_style: String,
    #[serde(default)]
    visual_evidence: Option<String>,
    #[serde(default)]
    visual_quality: Option<String>,
    changes_to_try: Option<String>,
    #[serde(default)]
    technical_quality: Option<VisualQualityAssessment>,
    #[serde(default)]
    physical_appearance: Option<PhysicalAppearanceAssessment>,
}

pub(super) fn decision_schema(kind: &str) -> Result<&'static str, String> {
    match kind {
        "analysis" => Ok(
            r#"{"type":"object","additionalProperties":false,"properties":{"recommendation":{"type":"string","enum":["maintain_current","experiment","inconclusive"]},"identityPreservation":{"type":"string","enum":["not_applicable"]},"photorealisticStyle":{"type":"string","enum":["not_applicable"]},"visualEvidence":{"type":"string","maxLength":600},"changesToTry":{"type":"string","maxLength":600},"technicalQuality":{"type":"object","additionalProperties":false,"properties":{"sharpness":{"type":"string","enum":["clear","soft","inconclusive"]},"blur":{"type":"string","enum":["not_observed","possible","pronounced","inconclusive"]},"lighting":{"type":"string","enum":["balanced","underexposed","overexposed","uneven","inconclusive"]},"artifacts":{"type":"string","enum":["not_observed","possible","visible","inconclusive"]},"visualNote":{"type":"string","maxLength":400}},"required":["sharpness","blur","lighting","artifacts","visualNote"]},"physicalAppearance":{"type":"object","additionalProperties":false,"properties":{"features":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"feature":{"type":"string","enum":["face","eyes","eyebrows","nose","lips","hair","bangs","makeup"]},"certainty":{"type":"string","enum":["visible","uncertain","inconclusive","not_visible"]},"observation":{"type":"string","maxLength":120}},"required":["feature","certainty","observation"]}},"styleEvidence":{"type":"string","maxLength":240}},"required":["features","styleEvidence"]}},"required":["recommendation","identityPreservation","photorealisticStyle","changesToTry","technicalQuality"]}"#,
        ),
        "comparison" => Ok(
            r#"{"type":"object","additionalProperties":false,"properties":{"recommendation":{"type":"string","enum":["maintain_current","prefer_candidate","inconclusive"]},"identityPreservation":{"type":"string","enum":["confirmed","not_confirmed"]},"photorealisticStyle":{"type":"string","enum":["confirmed","not_confirmed"]},"visualQuality":{"type":"string","enum":["candidate_better","current_better","similar","inconclusive"]},"visualEvidence":{"type":"string","maxLength":600}},"required":["recommendation","identityPreservation","photorealisticStyle","visualQuality"]}"#,
        ),
        _ => Err("Tipo de avaliação visual local inválido.".into()),
    }
}

pub(super) fn parse_decision(response: &str, kind: &str) -> Result<StructuredDecision, String> {
    let _: &'static str = decision_schema(kind)?;
    let json = extract_json_object(response).ok_or_else(|| {
        "A saída do Qwen não contém um objeto JSON completo; a avaliação foi bloqueada.".to_string()
    })?;
    let parsed: StructuredModelResponse =
        serde_json::from_str(json).map_err(|error| match error.classify() {
            serde_json::error::Category::Syntax | serde_json::error::Category::Eof => {
                "O objeto JSON do Qwen está malformado ou incompleto; a avaliação foi bloqueada."
                    .to_string()
            }
            serde_json::error::Category::Data => {
                format!("O objeto JSON do Qwen não corresponde ao schema esperado: {error}")
            }
            serde_json::error::Category::Io => {
                "Não foi possível ler o objeto JSON do Qwen.".to_string()
            }
        })?;
    let has_changes_field = parsed.changes_to_try.is_some();
    let has_technical_quality = parsed.technical_quality.is_some();
    let has_physical_appearance = parsed.physical_appearance.is_some();
    let has_visual_quality = parsed.visual_quality.is_some();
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
                && has_technical_quality
                && !has_visual_quality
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
                && !has_technical_quality
                && !has_physical_appearance
                && has_visual_quality
        }
        _ => false,
    };
    if !valid
        || changes_to_try.chars().any(char::is_control)
        || changes_to_try.chars().count() > 600
        || visual_evidence.chars().any(char::is_control)
        || visual_evidence.chars().count() > 600
        || parsed.visual_quality.as_deref().is_some_and(|quality| {
            !matches!(
                quality,
                "candidate_better" | "current_better" | "similar" | "inconclusive"
            )
        })
        || parsed.technical_quality.as_ref().is_some_and(|quality| {
            quality.visual_note.chars().any(char::is_control)
                || quality.visual_note.chars().count() > 400
        })
        || parsed
            .physical_appearance
            .as_ref()
            .is_some_and(|appearance| !valid_physical_appearance(appearance))
    {
        return Err("O resultado estruturado do Qwen é inválido ou contraditório; a avaliação foi bloqueada.".into());
    }
    Ok(StructuredDecision {
        recommendation: parsed.recommendation,
        identity_preservation: parsed.identity_preservation,
        photorealistic_style: parsed.photorealistic_style,
        visual_evidence,
        visual_quality: parsed.visual_quality,
        changes_to_try: changes_to_try.trim().to_string(),
        technical_quality: parsed.technical_quality,
        physical_appearance: parsed.physical_appearance,
    })
}

pub(super) fn valid_physical_appearance(appearance: &PhysicalAppearanceAssessment) -> bool {
    use std::collections::HashSet;
    if appearance.features.len() > 8
        || appearance.style_evidence.chars().count() > 400
        || appearance.style_evidence.chars().any(char::is_control)
    {
        return false;
    }
    let mut features = HashSet::new();
    appearance.features.iter().all(|item| {
        let valid_observation = item.observation.chars().count() <= 180
            && !item.observation.chars().any(char::is_control)
            && match item.certainty {
                PhysicalFeatureCertainty::Visible | PhysicalFeatureCertainty::Uncertain => {
                    !item.observation.trim().is_empty()
                }
                PhysicalFeatureCertainty::Inconclusive | PhysicalFeatureCertainty::NotVisible => {
                    item.observation.trim().is_empty()
                }
            };
        features.insert(item.feature) && valid_observation
    }) && features.len() == appearance.features.len()
}

fn extract_json_object(response: &str) -> Option<&str> {
    let trimmed = response.trim();
    if serde_json::from_str::<serde_json::Value>(trimmed).is_ok() {
        return Some(trimmed);
    }
    let start = response.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (offset, character) in response[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == '"' {
                in_string = false;
            }
            continue;
        }
        match character {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(&response[start..start + offset + character.len_utf8()]);
                }
            }
            _ => {}
        }
    }
    None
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
        let visual_quality = match decision.visual_quality.as_deref() {
            Some("candidate_better") => "proposta visualmente melhor",
            Some("current_better") => "retrato atual visualmente melhor",
            Some("similar") => "qualidade visual semelhante",
            _ => "qualidade visual inconclusiva",
        };
        let evidence = if decision.visual_evidence.is_empty() {
            "Evidência visual: não registrada.".into()
        } else {
            format!("Evidência visual: {}", decision.visual_evidence)
        };
        format!("Preferência: {recommendation}\nPreservação da identidade visual: {identity}\nEstilo fotorrealista: {photorealism}\nQualidade visual comparativa: {visual_quality}\n{evidence}")
    } else {
        let quality = decision
            .technical_quality
            .as_ref()
            .map(quality_report)
            .unwrap_or_else(|| "Qualidade técnica visual: inconclusiva.".into());
        let mut sections = vec![format!("Recomendação estética: {recommendation}"), quality];
        if let Some(appearance) = decision.physical_appearance.as_ref() {
            let features = appearance
                .features
                .iter()
                .filter(|item| {
                    !matches!(
                        item.certainty,
                        PhysicalFeatureCertainty::NotVisible
                            | PhysicalFeatureCertainty::Inconclusive
                    )
                })
                .map(|item| {
                    let uncertainty =
                        if matches!(item.certainty, PhysicalFeatureCertainty::Uncertain) {
                            " (incerto)"
                        } else {
                            ""
                        };
                    format!(
                        "{}: {}{}",
                        item.feature.label(),
                        item.observation,
                        uncertainty
                    )
                })
                .collect::<Vec<_>>();
            if !features.is_empty() {
                sections.push(format!(
                    "Traços físicos observados: {}",
                    features.join("; ")
                ));
            }
            if !appearance.style_evidence.trim().is_empty() {
                sections.push(format!(
                    "Estilo visual observado: {}",
                    appearance.style_evidence.trim()
                ));
            }
        }
        if !decision.changes_to_try.is_empty() {
            sections.push(format!(
                "Mudança estética a experimentar: {}",
                decision.changes_to_try
            ));
        }
        sections.join("\n")
    }
}

fn quality_report(quality: &VisualQualityAssessment) -> String {
    let sharpness = match quality.sharpness {
        ApparentSharpness::Clear => "nítida",
        ApparentSharpness::Soft => "suave ou pouco nítida",
        ApparentSharpness::Inconclusive => "inconclusiva",
    };
    let blur = match quality.blur {
        BlurAssessment::NotObserved => "não observado",
        BlurAssessment::Possible => "possível",
        BlurAssessment::Pronounced => "aparente",
        BlurAssessment::Inconclusive => "inconclusivo",
    };
    let lighting = match quality.lighting {
        LightingAssessment::Balanced => "equilibrada",
        LightingAssessment::Underexposed => "possivelmente subexposta",
        LightingAssessment::Overexposed => "possivelmente superexposta",
        LightingAssessment::Uneven => "irregular",
        LightingAssessment::Inconclusive => "inconclusiva",
    };
    let artifacts = match quality.artifacts {
        ArtifactAssessment::NotObserved => "não observados",
        ArtifactAssessment::Possible => "possíveis",
        ArtifactAssessment::Visible => "visíveis",
        ArtifactAssessment::Inconclusive => "inconclusivos",
    };
    let note = if quality.visual_note.trim().is_empty() {
        String::new()
    } else {
        format!(" Evidência visual: {}", quality.visual_note.trim())
    };
    format!(
        "Qualidade visual subjetiva do Qwen: nitidez {sharpness}; desfoque {blur}; iluminação {lighting}; artefatos {artifacts}.{note}"
    )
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
            "768",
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
        add_image_argument, confirm_vision_evidence, decision_report, decision_schema,
        parse_decision, progress_line, reports_repeated_image_argument, sanitize_response,
    };
    use std::path::PathBuf;
    use std::process::Command;

    const TECHNICAL_QUALITY: &str = r#"{"sharpness":"soft","blur":"possible","lighting":"uneven","artifacts":"inconclusive","visualNote":"Nitidez suavizada e luz irregular aparentes; não há base para afirmar artefatos."}"#;
    const PHYSICAL_APPEARANCE: &str = r#"{"features":[{"feature":"face","certainty":"visible","observation":"formato ovalado"},{"feature":"eyes","certainty":"visible","observation":"olhos azuis"},{"feature":"eyebrows","certainty":"visible","observation":"sobrancelhas arqueadas"},{"feature":"nose","certainty":"visible","observation":"contorno do nariz visível"},{"feature":"lips","certainty":"uncertain","observation":"contorno dos lábios pouco nítido"},{"feature":"hair","certainty":"visible","observation":"cabelo castanho"},{"feature":"bangs","certainty":"not_visible","observation":""},{"feature":"makeup","certainty":"visible","observation":"sombra azul aparente"}],"styleEvidence":"Roupa escura e detalhes digitais azuis no cenário."}"#;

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
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"similar","visualEvidence":"Traços do rosto semelhantes; cenário mais iluminado."}"#,
            "comparison",
        ).expect("valid positive decision");
        assert_eq!(positive.recommendation, "prefer_candidate");
        assert_eq!(positive.identity_preservation, "confirmed");
        assert_eq!(
            positive.visual_evidence,
            "Traços do rosto semelhantes; cenário mais iluminado."
        );
        assert_eq!(positive.visual_quality.as_deref(), Some("similar"));
        let report = decision_report(&positive, "comparison");
        assert!(report.contains("Qualidade visual comparativa: qualidade visual semelhante"));
        assert!(report.contains("Evidência visual: Traços do rosto semelhantes"));
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"maybe","photorealisticStyle":"confirmed","visualQuality":"similar","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"similar","visualEvidence":"Evidência","extra":"conflicting"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision("Resposta livre: talvez a proposta.", "comparison").is_err());
        assert!(parse_decision(
            r#"{"recommendation":"maintain_current","recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"similar","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"similar","visualEvidence":"Evidência","changesToTry":"extra"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualQuality":"similar","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
        assert!(parse_decision(
            r#"{"recommendation":"maintain_current","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"current_better","visualEvidence":"uma observação"}"#,
            "comparison",
        ).is_ok());
        let missing_visual_evidence = parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"similar"}"#,
            "comparison",
        )
        .expect("missing evidence remains an inconclusive comparison input");
        assert!(missing_visual_evidence.visual_evidence.is_empty());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualEvidence":"Evidência sem classificação comparativa de qualidade."}"#,
            "comparison",
        )
        .is_err());
        assert!(parse_decision(
            r#"{"recommendation":"prefer_candidate","identityPreservation":"confirmed","photorealisticStyle":"confirmed","visualQuality":"poor","visualEvidence":"Evidência"}"#,
            "comparison",
        ).is_err());
    }

    #[test]
    fn structured_analysis_and_comparison_have_distinct_constrained_schemas() {
        let analysis = decision_schema("analysis").expect("analysis schema");
        let comparison = decision_schema("comparison").expect("comparison schema");
        assert!(analysis.contains("\"experiment\""));
        assert!(analysis.contains("\"not_applicable\""));
        assert!(analysis.contains("\"changesToTry\""));
        assert!(analysis.contains("\"visualEvidence\""));
        assert!(analysis.contains("\"technicalQuality\""));
        assert!(analysis.contains("\"sharpness\""));
        assert!(analysis.contains("\"physicalAppearance\""));
        assert!(analysis.contains("\"eyebrows\""));
        assert!(analysis.contains("\"not_visible\""));
        assert!(analysis.contains("\"inconclusive\""));
        assert!(!analysis.contains("\"minItems\""));
        let analysis_schema: serde_json::Value =
            serde_json::from_str(analysis).expect("valid analysis schema");
        assert!(!analysis_schema["required"]
            .as_array()
            .expect("top-level required fields")
            .iter()
            .any(|field| field == "physicalAppearance"));
        assert!(comparison.contains("\"prefer_candidate\""));
        assert!(comparison.contains("\"confirmed\""));
        assert!(comparison.contains("\"visualEvidence\""));
        assert!(comparison.contains("\"visualQuality\""));
        assert!(comparison.contains("\"candidate_better\""));
        assert!(comparison.contains("\"current_better\""));
        assert!(!comparison.contains("\"technicalQuality\""));
        assert!(!comparison.contains("\"physicalAppearance\""));
        assert!(decision_schema("unknown").is_err());
        let valid_experiment = format!(
            r#"{{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"Cabelo azul e fundo ciano.","changesToTry":"Mudar iluminação e cenário.","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{PHYSICAL_APPEARANCE}}}"#
        );
        assert!(parse_decision(&valid_experiment, "analysis").is_ok());
        let no_quality = r#"{"recommendation":"experiment","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"Cabelo azul.","changesToTry":"Mudar iluminação."}"#;
        assert!(parse_decision(no_quality, "analysis").is_err());
        let invalid_quality = serde_json::json!({
            "recommendation": "maintain_current",
            "identityPreservation": "not_applicable",
            "photorealisticStyle": "not_applicable",
            "visualEvidence": "",
            "changesToTry": "",
            "technicalQuality": {
                "sharpness": "excellent",
                "blur": "not_observed",
                "lighting": "balanced",
                "artifacts": "not_observed",
                "visualNote": "Nota"
            },
            "physicalAppearance": serde_json::from_str::<serde_json::Value>(PHYSICAL_APPEARANCE).unwrap()
        });
        assert!(parse_decision(&invalid_quality.to_string(), "analysis").is_err());
        let duplicate_feature =
            PHYSICAL_APPEARANCE.replace("\"feature\":\"makeup\"", "\"feature\":\"eyes\"");
        let duplicate_feature_response = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{duplicate_feature}}}"#
        );
        assert!(parse_decision(&duplicate_feature_response, "analysis").is_err());
        let contradictory_visibility = PHYSICAL_APPEARANCE.replace(
            "\"feature\":\"bangs\",\"certainty\":\"not_visible\",\"observation\":\"\"",
            "\"feature\":\"bangs\",\"certainty\":\"not_visible\",\"observation\":\"franja preta\"",
        );
        let contradictory_visibility_response = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{contradictory_visibility}}}"#
        );
        assert!(parse_decision(&contradictory_visibility_response, "analysis").is_err());
        let overlong_evidence = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"{}","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{PHYSICAL_APPEARANCE}}}"#,
            "x".repeat(601)
        );
        assert!(parse_decision(&overlong_evidence, "analysis").is_err());
        let uncertain = format!(
            r#"{{"recommendation":"inconclusive","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{PHYSICAL_APPEARANCE}}}"#
        );
        let uncertain = parse_decision(&uncertain, "analysis")
            .expect("uncertain analysis may record subjective quality separately");
        assert!(uncertain.visual_evidence.is_empty());
        assert_eq!(uncertain.recommendation, "inconclusive");
        assert!(uncertain.technical_quality.is_some());
        let appearance = uncertain
            .physical_appearance
            .as_ref()
            .expect("physical observations");
        assert_eq!(appearance.features.len(), 8);
        assert!(appearance.features.iter().any(|feature| {
            matches!(feature.feature, super::PhysicalFeature::Bangs)
                && matches!(
                    feature.certainty,
                    super::PhysicalFeatureCertainty::NotVisible
                )
                && feature.observation.is_empty()
        }));

        let partial_physical_observations = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{{"features":[{{"feature":"face","certainty":"inconclusive","observation":""}}],"styleEvidence":""}}}}"#
        );
        let partial = parse_decision(
            &format!("```json\n{partial_physical_observations}\n```"),
            "analysis",
        )
        .expect("inconclusive facial fields do not invalidate a valid evaluation");
        assert_eq!(
            partial.physical_appearance.as_ref().unwrap().features.len(),
            1
        );
        assert!(parse_decision(
            &format!(
                r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY}}}"#
            ),
            "analysis",
        )
        .is_ok());

        let incomplete_json = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY}"#
        );
        assert!(parse_decision(&incomplete_json, "analysis")
            .err()
            .expect("incomplete JSON should be rejected")
            .contains("completo"));
        assert!(appearance.features.iter().any(|feature| {
            matches!(feature.feature, super::PhysicalFeature::Lips)
                && matches!(
                    feature.certainty,
                    super::PhysicalFeatureCertainty::Uncertain
                )
        }));

        let keep_current_with_soft_quality = format!(
            r#"{{"recommendation":"maintain_current","identityPreservation":"not_applicable","photorealisticStyle":"not_applicable","visualEvidence":"","changesToTry":"","technicalQuality":{TECHNICAL_QUALITY},"physicalAppearance":{PHYSICAL_APPEARANCE}}}"#
        );
        let keep_current_with_soft_quality =
            parse_decision(&keep_current_with_soft_quality, "analysis")
                .expect("technical quality does not force an aesthetic experiment");
        assert_eq!(
            keep_current_with_soft_quality.recommendation,
            "maintain_current"
        );
        let report = decision_report(&keep_current_with_soft_quality, "analysis");
        assert!(report.contains("Recomendação estética: MANTER ATUAL"));
        assert!(report.contains("Qualidade visual subjetiva do Qwen"));
        assert!(report.contains("nitidez suave ou pouco nítida"));
        assert!(report.contains("Traços físicos observados"));
        assert!(report.contains("sobrancelhas: sobrancelhas arqueadas"));
        assert!(report.contains("lábios: contorno dos lábios pouco nítido (incerto)"));
        assert!(report.contains("Estilo visual observado"));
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
