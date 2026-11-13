use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

const CONFIG_SCHEMA: u32 = 1;
const ENGINE_DIRECTORY: &str = "Normandy/studio3d/engines/trellis";
const VERSION_DIRECTORY: &str = "trellis.cpp-v0.8.1-q4";
const ENGINE_VERSION: &str = "trellis.cpp v0.8.1";
const ARCHIVE_SHA256: &str = "d6c70678635f5367f9aa93261e9310e7c0c327ca8395399cf2ef869ccc2e72ba";
const WEIGHTS_REPOSITORY: &str = "ilintar/trellis2-gguf";
const WEIGHTS_REVISION: &str = "a57397bd3d351599d9729fc144b3f87c3f87d65b";
pub(super) const GPU_TARGET: &str = "AMD Radeon RX 6750 XT";
const MAX_CONFIG_BYTES: u64 = 64 * 1024;
const HASH_BUFFER_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResourceFile {
    relative_path: String,
    sha256: String,
    size: u64,
    role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ValidatedGenerationConfig {
    pub(super) resolution: u32,
    pub(super) seed: u32,
    pub(super) steps: u32,
    pub(super) gpu_index: u32,
    pub(super) require_gpu: bool,
    pub(super) cpu_fallback_allowed: bool,
    pub(super) texture_format: String,
    pub(super) process_environment: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EngineManifest {
    schema_version: u32,
    engine: String,
    version: String,
    release_archive_sha256: String,
    backend: String,
    gpu_target: String,
    weights_repository: String,
    weights_revision: String,
    quantization: String,
    config: ValidatedGenerationConfig,
    files: Vec<ResourceFile>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum EngineAvailability {
    Available,
    Absent,
    Invalid,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EngineStatus {
    pub(super) status: EngineAvailability,
    pub(super) message: String,
    pub(super) installation_directory: String,
    pub(super) models_directory: String,
    pub(super) version: Option<String>,
    pub(super) backend: Option<String>,
    pub(super) gpu_target: Option<String>,
    pub(super) weights_revision: Option<String>,
    pub(super) quantization: Option<String>,
    pub(super) verified_files: u32,
    pub(super) total_files: u32,
    pub(super) configuration: Option<ValidatedGenerationConfig>,
}

const RESOURCE_LOCK: &[(&str, &str, u64, &str)] = &[
    (
        "runtime/bin/trellis-cli.exe",
        "e3b3f2bc0381ba6e6fb6f88e98ea118c742b2f2ace57535927d7ab231620bd60",
        1_251_328,
        "cli",
    ),
    (
        "runtime/bin/trellis-server.exe",
        "bf5973ab5c2967e5cd8d8c5815142c21bd2350c5638e07731b3126b543a4417c",
        1_486_336,
        "server",
    ),
    (
        "runtime/bin/ggml.dll",
        "be840bdec3f290ab3c0225f1729e00cd4e458af62e82a4323544c010c5433316",
        61_952,
        "runtime_dependency",
    ),
    (
        "runtime/bin/ggml-base.dll",
        "afb6ccb6e009c0de264a7035802baeb4701cdb98dc4b0f904498efd2dd2e5405",
        670_720,
        "runtime_dependency",
    ),
    (
        "runtime/bin/ggml-cpu.dll",
        "2f85f889b5cb00f8b519604a0d64184280e10eeb21fc5d9a128bd4d792311fb2",
        857_600,
        "runtime_dependency",
    ),
    (
        "runtime/bin/ggml-vulkan.dll",
        "4c5f0d8edf57e49a75e23f6f940955a58e532dadfd727872671d3d65c45e6fdb",
        41_430_016,
        "runtime_dependency",
    ),
    (
        "models/q4/dinov3.gguf",
        "6473cf96fd275bf84f5cc0556975a2abaa10b641e4a07101dcad561df1917ef2",
        172_662_976,
        "weight",
    ),
    (
        "models/q4/ss_flow.gguf",
        "a43c6393ee4a763a03e382de750d4f62752bacf969940442fd856230e62b88c2",
        730_496_672,
        "weight",
    ),
    (
        "models/q4/ss_dec.gguf",
        "2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7",
        147_379_392,
        "weight",
    ),
    (
        "models/q4/shape_flow_512.gguf",
        "de7b87a92280035258c94314258e3b8314de39e5f001eac1ada0b4087785fb63",
        730_520_576,
        "weight",
    ),
    (
        "models/q4/shape_dec.gguf",
        "79a52ddfed3454f724683940c11cfbfcf76c427ab3b7fdeb4c3cfc6d26647de4",
        845_423_552,
        "weight",
    ),
    (
        "models/q4/tex_flow_512.gguf",
        "fff7bca6418ad607b8b9ff24034ff63f591d0a9b72f308960bffd6f5cd17390b",
        730_548_224,
        "weight",
    ),
    (
        "models/q4/tex_dec.gguf",
        "20b208e402db907c6800dd4ad486a0d6e927e4511a6ff87fb51049794988927b",
        845_414_272,
        "weight",
    ),
];

fn locked_files() -> Vec<ResourceFile> {
    RESOURCE_LOCK
        .iter()
        .map(|(relative_path, sha256, size, role)| ResourceFile {
            relative_path: (*relative_path).into(),
            sha256: (*sha256).into(),
            size: *size,
            role: (*role).into(),
        })
        .collect()
}

fn locked_manifest() -> EngineManifest {
    EngineManifest {
        schema_version: CONFIG_SCHEMA,
        engine: "trellis.cpp".into(),
        version: ENGINE_VERSION.into(),
        release_archive_sha256: ARCHIVE_SHA256.into(),
        backend: "Vulkan".into(),
        gpu_target: GPU_TARGET.into(),
        weights_repository: WEIGHTS_REPOSITORY.into(),
        weights_revision: WEIGHTS_REVISION.into(),
        quantization: "Q4".into(),
        config: ValidatedGenerationConfig {
            resolution: 512,
            seed: 42,
            steps: 12,
            gpu_index: 0,
            require_gpu: true,
            cpu_fallback_allowed: false,
            texture_format: "WebP".into(),
            process_environment: BTreeMap::from([(
                "GGML_VK_DISABLE_INTEGER_DOT_PRODUCT".into(),
                "1".into(),
            )]),
        },
        files: locked_files(),
    }
}

fn hash_file_with_cancel(path: &Path, cancelled: Option<&AtomicBool>) -> Result<String, String> {
    let mut file = File::open(path)
        .map_err(|_| format!("Não foi possível ler o arquivo {}.", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; HASH_BUFFER_BYTES];
    loop {
        if cancelled.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            return Err("Verificação de integridade TRELLIS cancelada pelo usuário.".into());
        }
        let read = file
            .read(&mut buffer)
            .map_err(|_| format!("Não foi possível verificar {}.", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn regular_file(path: &Path, expected_size: u64) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| {
        format!(
            "Arquivo necessário ausente ou inacessível: {}.",
            path.display()
        )
    })?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!(
            "O recurso TRELLIS não é um arquivo regular: {}.",
            path.display()
        ));
    }
    if metadata.len() != expected_size {
        return Err(format!(
            "O tamanho de {} não corresponde à versão TRELLIS Q4 validada.",
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("arquivo")
        ));
    }
    Ok(())
}

pub(super) fn validate_directory_chain(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => current.push(prefix.as_os_str()),
            Component::RootDir => current.push(component.as_os_str()),
            Component::Normal(name) => {
                current.push(name);
                let metadata = fs::symlink_metadata(&current).map_err(|_| {
                    format!(
                        "Diretório necessário ausente ou inacessível: {}.",
                        current.display()
                    )
                })?;
                if !metadata.is_dir() || metadata.file_type().is_symlink() {
                    return Err(format!(
                        "O caminho TRELLIS atravessa um diretório que não é regular: {}.",
                        current.display()
                    ));
                }
            }
            Component::CurDir => {}
            Component::ParentDir => return Err("O caminho TRELLIS não pode conter '..'.".into()),
        }
    }
    Ok(())
}

fn validate_resource(root: &Path, resource: &ResourceFile) -> Result<(), String> {
    validate_resource_with_cancel(root, resource, None)
}

fn validate_resource_with_cancel(
    root: &Path,
    resource: &ResourceFile,
    cancelled: Option<&AtomicBool>,
) -> Result<(), String> {
    let relative = Path::new(&resource.relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("O manifesto TRELLIS contém um caminho relativo inválido.".into());
    }
    validate_directory_chain(root)?;
    if let Some(parent) = relative.parent() {
        validate_directory_chain(&root.join(parent))?;
    }
    let path = root.join(relative);
    regular_file(&path, resource.size)?;
    if hash_file_with_cancel(&path, cancelled)? != resource.sha256 {
        return Err(format!(
            "A integridade de {} falhou (SHA-256 diferente). Reconfigure usando a cópia validada.",
            relative
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("arquivo")
        ));
    }
    Ok(())
}

fn ensure_directory(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(()),
        Ok(_) => Err(format!(
            "O caminho de instalação local não é um diretório seguro: {}.",
            path.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(path).map_err(|_| {
                format!(
                    "Não foi possível criar o diretório local TRELLIS: {}.",
                    path.display()
                )
            })?;
            let metadata = fs::symlink_metadata(path).map_err(|_| {
                "Não foi possível validar o diretório local TRELLIS recém-criado.".to_string()
            })?;
            if metadata.is_dir() && !metadata.file_type().is_symlink() {
                Ok(())
            } else {
                Err("O diretório local TRELLIS foi substituído por um caminho inseguro.".into())
            }
        }
        Err(_) => Err(format!(
            "Não foi possível validar o diretório local TRELLIS: {}.",
            path.display()
        )),
    }
}

fn ensure_directory_tree(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => current.push(prefix.as_os_str()),
            Component::RootDir => current.push(component.as_os_str()),
            Component::Normal(name) => {
                current.push(name);
                ensure_directory(&current)?;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err("O caminho de instalação TRELLIS não pode conter '..'.".into())
            }
        }
    }
    Ok(())
}

fn validate_source_root(source_root: &str) -> Result<PathBuf, String> {
    if source_root.is_empty() || source_root.len() > 32_768 || source_root.contains('\0') {
        return Err("Selecione uma pasta TRELLIS válida.".into());
    }
    let path = PathBuf::from(source_root);
    if !path.is_absolute() {
        return Err("A pasta TRELLIS selecionada precisa ser um caminho absoluto.".into());
    }
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "A pasta selecionada não existe ou não pode ser acessada.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Selecione uma pasta regular, não um link para outra pasta.".into());
    }
    path.canonicalize()
        .map_err(|_| "Não foi possível normalizar a pasta TRELLIS selecionada.".into())
}

fn verify_source_resources(source_root: &Path, files: &[ResourceFile]) -> Result<(), String> {
    for resource in files {
        validate_resource(source_root, resource).map_err(|error| {
            format!("A origem selecionada não corresponde ao runtime/pesos validados: {error}")
        })?;
    }
    Ok(())
}

fn link_resource(
    source_root: &Path,
    install_root: &Path,
    resource: &ResourceFile,
) -> Result<(), String> {
    let relative = Path::new(&resource.relative_path);
    let source = source_root.join(relative);
    let target = install_root.join(relative);
    let parent = target
        .parent()
        .ok_or("O caminho de recurso TRELLIS não tem pasta pai válida.")?;
    ensure_directory_tree(parent)?;
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            validate_resource(install_root, resource).map_err(|_| {
                format!(
                    "O recurso já existente foi preservado e não corresponde à versão validada: {}.",
                    target.display()
                )
            })?;
            return Ok(());
        }
        Ok(_) => {
            return Err(format!(
                "O destino de instalação já existe e não é um arquivo regular; foi preservado: {}.",
                target.display()
            ))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            return Err(format!(
                "Não foi possível inspecionar {}.",
                target.display()
            ))
        }
    }
    fs::hard_link(&source, &target).map_err(|_| {
        "Não foi possível registrar os arquivos sem copiá-los. A pasta de origem e os dados locais da Normandy precisam estar no mesmo volume NTFS.".to_string()
    })?;
    regular_file(&target, resource.size)
}

fn register_resources(
    source_root: &Path,
    storage_root: &Path,
    resources: &[ResourceFile],
) -> Result<(), String> {
    let install_root = storage_root.join("versions").join(VERSION_DIRECTORY);
    ensure_directory_tree(&install_root)?;
    for resource in resources {
        link_resource(source_root, &install_root, resource)?;
    }
    Ok(())
}

fn write_manifest(path: &Path, manifest: &EngineManifest) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|_| "Não foi possível serializar a configuração TRELLIS.".to_string())?;
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar a configuração temporária TRELLIS.".to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Não foi possível gravar a configuração TRELLIS.".to_string())?;
    drop(file);
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(if error.kind() == std::io::ErrorKind::AlreadyExists {
            "Uma configuração TRELLIS apareceu durante a gravação; ela foi preservada.".into()
        } else {
            "Não foi possível ativar a configuração persistente TRELLIS.".into()
        });
    }
    Ok(())
}

fn status_base(storage_root: &Path, status: EngineAvailability, message: String) -> EngineStatus {
    let install = storage_root.join("versions").join(VERSION_DIRECTORY);
    EngineStatus {
        status,
        message,
        installation_directory: install.display().to_string(),
        models_directory: install.join("models").join("q4").display().to_string(),
        version: None,
        backend: None,
        gpu_target: None,
        weights_revision: None,
        quantization: None,
        verified_files: 0,
        total_files: RESOURCE_LOCK.len() as u32,
        configuration: None,
    }
}

fn available_status(storage_root: &Path, manifest: &EngineManifest) -> EngineStatus {
    let install = storage_root.join("versions").join(VERSION_DIRECTORY);
    EngineStatus {
        status: EngineAvailability::Available,
        message: "Runtime trellis.cpp v0.8.1 e pesos Q4 locais íntegros. Backend Vulkan configurado para AMD Radeon RX 6750 XT; nenhuma inferência foi executada.".into(),
        installation_directory: install.display().to_string(),
        models_directory: install.join("models").join("q4").display().to_string(),
        version: Some(manifest.version.clone()),
        backend: Some(manifest.backend.clone()),
        gpu_target: Some(manifest.gpu_target.clone()),
        weights_revision: Some(manifest.weights_revision.clone()),
        quantization: Some(manifest.quantization.clone()),
        verified_files: manifest.files.len() as u32,
        total_files: manifest.files.len() as u32,
        configuration: Some(manifest.config.clone()),
    }
}

fn detect_at(storage_root: &Path, expected: &EngineManifest) -> EngineStatus {
    match detect_at_with_cancel(storage_root, expected, None) {
        Ok(status) => status,
        Err(error) => status_base(storage_root, EngineAvailability::Invalid, error),
    }
}

fn detect_at_with_cancel(
    storage_root: &Path,
    expected: &EngineManifest,
    cancelled: Option<&AtomicBool>,
) -> Result<EngineStatus, String> {
    if cancelled.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err("Verificação de integridade TRELLIS cancelada pelo usuário.".into());
    }
    match fs::symlink_metadata(storage_root) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            if let Err(error) = validate_directory_chain(storage_root) {
                return Ok(status_base(storage_root, EngineAvailability::Invalid, error));
            }
        }
        Ok(_) => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Invalid,
                "A pasta de configuração TRELLIS não é um diretório local seguro.".into(),
            ))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Absent,
                "O motor TRELLIS.2 ainda não foi configurado neste perfil local. Selecione a pasta existente que contém runtime/bin e models/q4.".into(),
            ))
        }
        Err(_) => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Invalid,
                "Não foi possível validar a pasta de configuração local do TRELLIS.2.".into(),
            ))
        }
    }
    let config_path = storage_root.join("config.json");
    let metadata = match fs::symlink_metadata(&config_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Absent,
                "O motor TRELLIS.2 ainda não foi configurado neste perfil local. Selecione a pasta existente que contém runtime/bin e models/q4.".into(),
            ))
        }
        Err(_) => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Invalid,
                "Não foi possível ler a configuração local do motor TRELLIS.2.".into(),
            ))
        }
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_CONFIG_BYTES
    {
        return Ok(status_base(
            storage_root,
            EngineAvailability::Invalid,
            "A configuração persistente do motor TRELLIS.2 não é um arquivo regular válido.".into(),
        ));
    }
    let manifest: EngineManifest = match fs::read(&config_path)
        .map_err(|_| ())
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|_| ()))
    {
        Ok(manifest) => manifest,
        Err(()) => {
            return Ok(status_base(
                storage_root,
                EngineAvailability::Invalid,
                "A configuração persistente do motor TRELLIS.2 está malformada.".into(),
            ))
        }
    };
    if &manifest != expected {
        return Ok(status_base(
            storage_root,
            EngineAvailability::Invalid,
            "A configuração não corresponde à versão Vulkan/Q4 validada; os arquivos existentes foram preservados.".into(),
        ));
    }
    let install = storage_root.join("versions").join(VERSION_DIRECTORY);
    for resource in &manifest.files {
        if let Err(error) = validate_resource_with_cancel(&install, resource, cancelled) {
            if cancelled.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                return Err("Verificação de integridade TRELLIS cancelada pelo usuário.".into());
            }
            let mut status = status_base(storage_root, EngineAvailability::Invalid, error);
            status.version = Some(manifest.version);
            status.backend = Some(manifest.backend);
            status.gpu_target = Some(manifest.gpu_target);
            status.weights_revision = Some(manifest.weights_revision);
            status.quantization = Some(manifest.quantization);
            status.configuration = Some(manifest.config);
            return Ok(status);
        }
    }
    Ok(available_status(storage_root, &manifest))
}

fn configure_at(storage_root: &Path, source_root: &Path) -> Result<EngineStatus, String> {
    let expected = locked_manifest();
    let existing = detect_at(storage_root, &expected);
    match existing.status {
        EngineAvailability::Available => return Ok(existing),
        EngineAvailability::Invalid => {
            if existing.version.is_some()
                || fs::symlink_metadata(storage_root.join("config.json")).is_ok()
            {
                return Err(format!(
                    "A instalação TRELLIS existente está inválida e foi preservada: {}",
                    existing.message
                ));
            }
        }
        EngineAvailability::Absent => {}
    }
    verify_source_resources(source_root, &expected.files)?;
    ensure_directory_tree(storage_root)?;
    register_resources(source_root, storage_root, &expected.files)?;
    let config_path = storage_root.join("config.json");
    write_manifest(&config_path, &expected)?;
    Ok(available_status(storage_root, &expected))
}

fn status_for_local_data(local_data: &Path) -> EngineStatus {
    detect_at(&local_data.join(ENGINE_DIRECTORY), &locked_manifest())
}

#[derive(Debug, Clone)]
pub(super) struct ValidatedRuntime {
    pub(super) executable: PathBuf,
    pub(super) version: String,
    pub(super) models_directory: PathBuf,
    pub(super) configuration: ValidatedGenerationConfig,
}

pub(super) fn validated_runtime(
    local_data: &Path,
    cancelled: &AtomicBool,
) -> Result<ValidatedRuntime, String> {
    let status = detect_at_with_cancel(
        &local_data.join(ENGINE_DIRECTORY),
        &locked_manifest(),
        Some(cancelled),
    )?;
    if !matches!(status.status, EngineAvailability::Available) {
        return Err(format!(
            "O motor TRELLIS não passou na validação de runtime/pesos: {}",
            status.message
        ));
    }
    let install = local_data
        .join(ENGINE_DIRECTORY)
        .join("versions")
        .join(VERSION_DIRECTORY);
    let runtime_directory = install.join("runtime").join("bin");
    let models_directory = install.join("models").join("q4");
    let executable = runtime_directory.join("trellis-cli.exe");
    Ok(ValidatedRuntime {
        executable,
        version: ENGINE_VERSION.into(),
        models_directory,
        configuration: locked_manifest().config,
    })
}

#[tauri::command]
pub(super) async fn studio3d_trellis_status(app: AppHandle) -> Result<EngineStatus, String> {
    let local_data = app
        .path()
        .local_data_dir()
        .map_err(|_| "Não foi possível localizar os dados locais da Normandy.".to_string())?;
    tokio::task::spawn_blocking(move || Ok(status_for_local_data(&local_data)))
        .await
        .map_err(|_| "A verificação do motor TRELLIS foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn studio3d_trellis_configure(
    source_root: String,
    app: AppHandle,
) -> Result<EngineStatus, String> {
    let local_data = app
        .path()
        .local_data_dir()
        .map_err(|_| "Não foi possível localizar os dados locais da Normandy.".to_string())?;
    tokio::task::spawn_blocking(move || {
        let source = validate_source_root(&source_root)?;
        configure_at(&local_data.join(ENGINE_DIRECTORY), &source)
    })
    .await
    .map_err(|_| "A configuração local do motor TRELLIS foi interrompida.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::{
        configure_at, detect_at, locked_manifest, EngineAvailability, EngineManifest, ResourceFile,
    };
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "normandy-studio3d-trellis-{label}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("create test root");
        root
    }

    fn test_manifest(relative_path: &str, content: &[u8]) -> EngineManifest {
        let mut manifest = locked_manifest();
        let resource = ResourceFile {
            relative_path: relative_path.into(),
            sha256: format!("{:x}", Sha256::digest(content)),
            size: content.len() as u64,
            role: "fixture".into(),
        };
        manifest.files = vec![resource];
        manifest
    }

    fn create_fixture(root: &std::path::Path, manifest: &EngineManifest, content: &[u8]) {
        for file in &manifest.files {
            let path = root.join(&file.relative_path);
            fs::create_dir_all(path.parent().expect("fixture parent"))
                .expect("create fixture parent");
            let mut output = fs::File::create(path).expect("create fixture file");
            output.write_all(content).expect("write fixture");
        }
    }

    fn write_test_config(root: &std::path::Path, manifest: &EngineManifest) {
        fs::create_dir_all(root).expect("create test configuration root");
        super::write_manifest(&root.join("config.json"), manifest)
            .expect("write test manifest atomically");
    }

    #[test]
    fn reports_absent_without_creating_or_changing_local_files() {
        let root = temp_root("absent");
        let status = detect_at(&root, &locked_manifest());
        assert!(matches!(status.status, EngineAvailability::Absent));
        assert!(!root.join("config.json").exists());
        fs::remove_dir_all(root).expect("remove isolated test root");
    }

    #[test]
    fn reports_available_only_when_manifest_and_resource_hashes_match() {
        let root = temp_root("available");
        let manifest = test_manifest("runtime/bin/trellis-cli.exe", b"known-good");
        create_fixture(
            &root.join("versions").join("trellis.cpp-v0.8.1-q4"),
            &manifest,
            b"known-good",
        );
        write_test_config(&root, &manifest);

        let status = detect_at(&root, &manifest);
        assert!(matches!(status.status, EngineAvailability::Available));
        assert_eq!(status.verified_files, 1);
        fs::remove_dir_all(root).expect("remove isolated test root");
    }

    #[test]
    fn reports_invalid_for_missing_or_corrupted_resources() {
        let root = temp_root("invalid");
        let manifest = test_manifest("runtime/bin/trellis-cli.exe", b"known-good");
        write_test_config(&root, &manifest);
        let missing = detect_at(&root, &manifest);
        assert!(matches!(missing.status, EngineAvailability::Invalid));

        create_fixture(
            &root.join("versions").join("trellis.cpp-v0.8.1-q4"),
            &manifest,
            b"tampered!!",
        );
        let tampered = detect_at(&root, &manifest);
        assert!(matches!(tampered.status, EngineAvailability::Invalid));
        assert!(tampered.message.contains("SHA-256"));
        fs::remove_dir_all(root).expect("remove isolated test root");
    }

    #[test]
    fn configures_by_hard_link_and_preserves_the_original_source() {
        let root = temp_root("hardlink");
        let source = root.join("selected-source");
        let destination = root.join("app-local-data").join("studio3d/engines/trellis");
        let manifest = test_manifest("runtime/bin/trellis-cli.exe", b"same-volume fixture");
        create_fixture(&source, &manifest, b"same-volume fixture");

        let result = super::register_resources(&source, &destination, &manifest.files);
        assert!(result.is_ok(), "{}", result.unwrap_err());
        let source_file = source.join(&manifest.files[0].relative_path);
        let linked_file = destination
            .join("versions")
            .join("trellis.cpp-v0.8.1-q4")
            .join(&manifest.files[0].relative_path);
        assert!(source_file.is_file());
        assert_eq!(
            fs::read(&source_file).unwrap(),
            fs::read(&linked_file).unwrap()
        );
        fs::remove_dir_all(root).expect("remove isolated test root");
    }

    #[test]
    fn rejects_a_tampered_source_before_creating_the_installation() {
        let root = temp_root("reject-source");
        let source = root.join("selected-source");
        let destination = root.join("app-local-data").join("studio3d/engines/trellis");
        let manifest = test_manifest("models/q4/ss_flow.gguf", b"expected");
        create_fixture(&source, &manifest, b"tampered");

        let result = configure_at(&destination, &source);
        assert!(result.is_err());
        assert!(!destination.join("config.json").exists());
        assert!(source.join("models/q4/ss_flow.gguf").is_file());
        fs::remove_dir_all(root).expect("remove isolated test root");
    }

    #[test]
    fn stores_the_validated_vulkan_profile_and_process_local_workaround() {
        let manifest = locked_manifest();
        assert_eq!(manifest.backend, "Vulkan");
        assert_eq!(manifest.gpu_target, "AMD Radeon RX 6750 XT");
        assert_eq!(manifest.config.gpu_index, 0);
        assert!(manifest.config.require_gpu);
        assert!(!manifest.config.cpu_fallback_allowed);
        assert_eq!(manifest.config.steps, 12);
        assert_eq!(manifest.config.resolution, 512);
        assert_eq!(manifest.config.seed, 42);
        assert_eq!(
            manifest
                .config
                .process_environment
                .get("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT"),
            Some(&"1".to_string())
        );

        assert!(std::env::var_os("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT").is_none());
    }
}
