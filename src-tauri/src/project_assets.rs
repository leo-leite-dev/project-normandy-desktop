use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::Manager;

use super::{AppHandle, ChatAttachmentInput};

const SCHEMA_VERSION: u32 = 1;
const MAX_ASSETS_PER_SCOPE: usize = 1_000;
const MAX_LINKS_PER_ASSET: usize = 10_000;
const MAX_SCOPE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ASSET_BYTES: usize = 64 * 1024 * 1024;
const MAX_IMAGE_ASSET_BYTES: u64 = 5 * 1024 * 1024;
const MAX_WORKTREE_ASSET_SCAN_BYTES: u64 = 256 * 1024 * 1024;
const MAX_WORKTREE_ASSET_SCAN_ENTRIES: usize = 20_000;
const MAX_WORKTREE_ASSET_SCAN_ERRORS: usize = 100;
const MAX_DELETION_SCAN_ENTRIES: usize = 250_000;
const MAX_DELETION_SCAN_TEXT_BYTES: u64 = 512 * 1024 * 1024;
const MAX_DELETION_PLAN_FILES: usize = 2_000;
const MAX_DELETION_PLAN_REFERENCES: usize = 20_000;
const MAX_DELETION_TEXT_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_DELETION_TRANSACTION_BYTES: u64 = 128 * 1024 * 1024;
static PROJECT_ASSET_MUTATION_LOCK: Mutex<()> = Mutex::new(());

fn lock_asset_mutations() -> Result<MutexGuard<'static, ()>, String> {
    PROJECT_ASSET_MUTATION_LOCK
        .lock()
        .map_err(|_| "A biblioteca de Assets está ocupada por uma operação incompleta.".to_string())
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AssetReference {
    session_id: String,
    request_id: String,
    attachment_id: String,
    usage: String,
    linked_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AssetExportRecord {
    worktree_path: String,
    base_directory: String,
    relative_path: String,
    sha256: String,
    size: usize,
    exported_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AssetRecord {
    asset_id: String,
    profile_id: String,
    project_id: String,
    filename: String,
    mime: String,
    size: usize,
    sha256: String,
    added_at: u64,
    available: bool,
    references: Vec<AssetReference>,
    #[serde(default)]
    exports: Vec<AssetExportRecord>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetManifest {
    schema_version: u32,
    assets: Vec<AssetRecord>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetSummary {
    pub asset_id: String,
    pub profile_id: String,
    pub project_id: String,
    pub filename: String,
    pub mime: String,
    pub size: usize,
    pub sha256: String,
    pub added_at: u64,
    pub available: bool,
    pub file_available: bool,
    pub reference_count: usize,
    pub exports: Vec<ProjectAssetExportSummary>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetExportSummary {
    pub worktree_path: String,
    pub base_directory: String,
    pub relative_path: String,
    pub sha256: String,
    pub exported_at: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct AssetDeletionReference {
    pub path: String,
    pub line: usize,
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct AssetDeletionFile {
    pub path: String,
    pub action: String,
    pub sha256_before: String,
    pub sha256_after: Option<String>,
    pub size: u64,
    pub reference_count: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetDeletionPlan {
    pub plan_token: String,
    pub asset_id: String,
    pub filename: String,
    pub sha256: String,
    pub worktree_path: String,
    pub historical_reference_count: usize,
    pub files: Vec<AssetDeletionFile>,
    pub references: Vec<AssetDeletionReference>,
    pub blockers: Vec<String>,
    pub notes: Vec<String>,
    pub can_execute: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetDeletionResult {
    pub asset_id: String,
    pub sha256: String,
    pub removed_files: Vec<String>,
    pub edited_files: Vec<String>,
    pub worktree_path: String,
    pub recovery_cleanup_pending: bool,
}

#[derive(Clone)]
struct PreparedDeletionOperation {
    relative_path: String,
    action: String,
    before: Vec<u8>,
    after: Option<Vec<u8>>,
    references: Vec<AssetDeletionReference>,
}

struct PreparedAssetDeletion {
    public: ProjectAssetDeletionPlan,
    worktree_root: PathBuf,
    scope_directory: PathBuf,
    manifest_before: Vec<u8>,
    manifest_after: Vec<u8>,
    blob_before: Vec<u8>,
    operations: Vec<PreparedDeletionOperation>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletionJournalOperation {
    relative_path: String,
    action: String,
    before_sha256: String,
    after_sha256: Option<String>,
    backup_file: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletionJournal {
    schema_version: u32,
    state: String,
    token: String,
    asset_id: String,
    worktree_path: String,
    operations: Vec<DeletionJournalOperation>,
    manifest_before_sha256: String,
    manifest_after_sha256: String,
    manifest_backup_file: String,
    blob_before_sha256: String,
    blob_backup_file: String,
}

#[derive(Clone)]
struct WorktreeFileEntry {
    path: PathBuf,
    relative_path: String,
    size: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetFile {
    pub asset: ProjectAssetSummary,
    pub data_url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetImportResult {
    pub asset: ProjectAssetSummary,
    pub data_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectAssetExportResult {
    pub asset_id: String,
    pub sha256: String,
    pub path: String,
    pub relative_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectVisualAssetSelectionInput {
    pub attachment_id: String,
    pub asset_id: String,
    pub sha256: String,
    pub path: String,
    pub relative_path: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectWorktreeImage {
    pub category: String,
    pub path: String,
    pub relative_path: String,
    pub filename: String,
    pub mime: String,
    pub size: usize,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectWorktreeAssetInventory {
    pub assets: Vec<ProjectWorktreeImage>,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectWorktreeImageFile {
    pub image: ProjectWorktreeImage,
    pub data_url: String,
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_relative_export_path(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 2_048
        || value.starts_with('/')
        || value.starts_with('\\')
        || value.as_bytes().get(1) == Some(&b':')
        || value.chars().any(char::is_control)
    {
        return false;
    }
    let blocked = [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "target",
        "dist",
        "build",
        "coverage",
    ];
    let normalized = value.replace('\\', "/");
    !normalized.split('/').any(|component| {
        component.is_empty()
            || component == "."
            || component == ".."
            || component.starts_with('.')
            || component.ends_with('.')
            || component.ends_with(' ')
            || component
                .chars()
                .any(|character| matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
            || blocked
                .iter()
                .any(|name| component.eq_ignore_ascii_case(name))
    })
}

fn valid_reference_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | ':' | '.')
        })
}

pub(super) fn asset_category_for_mime(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" | "image/jpeg" | "image/webp" => Some("images"),
        "audio/mpeg" | "audio/wav" | "audio/ogg" | "audio/flac" | "audio/mp4" | "audio/aac" => {
            Some("audio")
        }
        "video/mp4" | "video/webm" => Some("video"),
        "model/gltf-binary" | "model/gltf+json" => Some("models"),
        "application/pdf" | "application/rtf" => Some("documents"),
        "text/plain" | "text/markdown" | "text/html" | "text/css" | "text/javascript"
        | "text/typescript" | "text/x-rust" | "text/x-python" | "text/x-shellscript" => {
            Some("documents")
        }
        "text/csv" | "application/json" | "application/xml" | "text/yaml" | "application/toml"
        | "application/sql" => Some("data"),
        "application/octet-stream" | "application/zip" => Some("other"),
        _ => None,
    }
}

pub(super) fn asset_max_bytes(mime: &str) -> Option<usize> {
    let mebibyte = 1024 * 1024;
    Some(match asset_category_for_mime(mime)? {
        "images" => 5 * mebibyte,
        "audio" => 32 * mebibyte,
        "video" => 64 * mebibyte,
        "models" => 32 * mebibyte,
        "documents" => {
            if mime == "application/pdf" {
                16 * mebibyte
            } else {
                8 * mebibyte
            }
        }
        "data" => 8 * mebibyte,
        _ => 10 * mebibyte,
    })
}

fn expected_mime_for_path(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" | "opus" => Some("audio/ogg"),
        "flac" => Some("audio/flac"),
        "m4a" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "glb" => Some("model/gltf-binary"),
        "gltf" => Some("model/gltf+json"),
        "pdf" => Some("application/pdf"),
        "rtf" => Some("application/rtf"),
        "txt" | "log" | "ini" | "ps1" => Some("text/plain"),
        "md" | "markdown" => Some("text/markdown"),
        "html" | "htm" => Some("text/html"),
        "css" => Some("text/css"),
        "js" | "jsx" => Some("text/javascript"),
        "ts" | "tsx" => Some("text/typescript"),
        "rs" => Some("text/x-rust"),
        "py" => Some("text/x-python"),
        "sh" => Some("text/x-shellscript"),
        "csv" => Some("text/csv"),
        "json" => Some("application/json"),
        "xml" => Some("application/xml"),
        "yaml" | "yml" => Some("text/yaml"),
        "toml" => Some("application/toml"),
        "sql" => Some("application/sql"),
        "bin" => Some("application/octet-stream"),
        "zip" => Some("application/zip"),
        _ => None,
    }
}

pub(super) fn validate_asset_bytes(path: &Path, mime: &str, bytes: &[u8]) -> Result<(), String> {
    if expected_mime_for_path(path) != Some(mime) {
        return Err("A extensão do arquivo não corresponde ao tipo MIME suportado.".into());
    }
    if bytes.is_empty()
        || bytes.len() > asset_max_bytes(mime).ok_or("O formato do asset não é suportado.")?
    {
        return Err("O asset está vazio ou excede o limite de tamanho para seu tipo.".into());
    }
    let textual = mime.starts_with("text/")
        || matches!(
            mime,
            "application/rtf"
                | "application/json"
                | "application/xml"
                | "application/toml"
                | "application/sql"
        );
    if textual && (std::str::from_utf8(bytes).is_err() || bytes.contains(&0)) {
        return Err("O arquivo de texto/dados não é UTF-8 válido.".into());
    }
    let valid = match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "audio/mpeg" => {
            bytes.starts_with(b"ID3")
                || bytes
                    .get(..2)
                    .is_some_and(|prefix| prefix[0] == 0xff && prefix[1] & 0xe0 == 0xe0)
        }
        "audio/wav" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE",
        "audio/ogg" => bytes.starts_with(b"OggS"),
        "audio/flac" => bytes.starts_with(b"fLaC"),
        "audio/mp4" | "video/mp4" => bytes.get(4..8) == Some(b"ftyp"),
        "audio/aac" => bytes
            .get(..2)
            .is_some_and(|prefix| prefix[0] == 0xff && prefix[1] & 0xf6 == 0xf0),
        "video/webm" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "model/gltf-binary" => {
            bytes.len() >= 12
                && &bytes[..4] == b"glTF"
                && u32::from_le_bytes(bytes[8..12].try_into().unwrap_or_default()) as usize
                    == bytes.len()
        }
        "model/gltf+json" => serde_json::from_slice::<serde_json::Value>(bytes)
            .ok()
            .is_some_and(|value| value["asset"].is_object()),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        "application/zip" => bytes.starts_with(b"PK\x03\x04"),
        "application/octet-stream" => true,
        _ => std::str::from_utf8(bytes).is_ok() && !bytes.contains(&0),
    };
    if !valid {
        return Err("A assinatura ou o conteúdo não corresponde ao formato do arquivo.".into());
    }
    Ok(())
}

fn valid_mime(mime: &str) -> bool {
    asset_category_for_mime(mime).is_some()
}

fn timestamp_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ensure_directory(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(()),
        Ok(_) => Err("Um diretório da biblioteca de assets não é uma pasta regular segura.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(path).map_err(|_| {
                "Não foi possível criar um diretório da biblioteca de assets.".to_string()
            })?;
            let metadata = fs::symlink_metadata(path).map_err(|_| {
                "Não foi possível validar um diretório da biblioteca de assets.".to_string()
            })?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("Um diretório criado para assets não é seguro.".into());
            }
            Ok(())
        }
        Err(_) => Err("Não foi possível validar um diretório da biblioteca de assets.".into()),
    }
}

fn scope_directory(
    app_local: &Path,
    profile_id: &str,
    project_id: &str,
    create: bool,
) -> Result<Option<PathBuf>, String> {
    if !matches!(profile_id, "project" | "personal") || !valid_hash(project_id) {
        return Err("O escopo da biblioteca de assets é inválido.".into());
    }
    let root = app_local.join("project-assets");
    let profile = root.join(profile_id);
    let scope = profile.join(project_id);
    if create {
        ensure_directory(app_local)?;
        ensure_directory(&root)?;
        ensure_directory(&profile)?;
        ensure_directory(&scope)?;
        return Ok(Some(scope));
    }
    for directory in [&root, &profile, &scope] {
        match fs::symlink_metadata(directory) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
            Ok(_) => {
                return Err(
                    "Um diretório da biblioteca de assets não é uma pasta regular segura.".into(),
                )
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => {
                return Err(
                    "Não foi possível validar a localização da biblioteca de assets.".into(),
                )
            }
        }
    }
    Ok(Some(scope))
}

fn manifest_path(directory: &Path) -> PathBuf {
    directory.join("manifest.json")
}

fn asset_file_path(directory: &Path, asset_id: &str) -> Result<PathBuf, String> {
    if !valid_hash(asset_id) {
        return Err("O identificador do asset é inválido.".into());
    }
    Ok(directory.join(format!("{asset_id}.blob")))
}

fn load_manifest(
    directory: &Path,
    profile_id: &str,
    project_id: &str,
) -> Result<AssetManifest, String> {
    let path = manifest_path(directory);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: Vec::new(),
            })
        }
        Err(_) => return Err("Não foi possível validar o índice da biblioteca de assets.".into()),
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MAX_MANIFEST_BYTES
    {
        return Err(
            "O índice da biblioteca de assets não é seguro ou excede o limite local.".into(),
        );
    }
    let bytes = fs::read(&path)
        .map_err(|_| "Não foi possível ler o índice da biblioteca de assets.".to_string())?;
    let manifest: AssetManifest = serde_json::from_slice(&bytes)
        .map_err(|_| "O índice da biblioteca de assets está inválido.".to_string())?;
    if manifest.schema_version != SCHEMA_VERSION || manifest.assets.len() > MAX_ASSETS_PER_SCOPE {
        return Err(
            "O índice da biblioteca de assets tem versão ou quantidade incompatível.".into(),
        );
    }
    for asset in &manifest.assets {
        if !valid_hash(&asset.asset_id)
            || asset.asset_id != asset.sha256
            || asset.profile_id != profile_id
            || asset.project_id != project_id
            || !valid_mime(&asset.mime)
            || asset.filename.is_empty()
            || asset.filename.len() > 180
            || asset.size == 0
            || asset_max_bytes(&asset.mime).is_none_or(|maximum| asset.size > maximum)
            || asset.references.len() > MAX_LINKS_PER_ASSET
            || asset.references.iter().any(|reference| {
                !valid_reference_id(&reference.session_id)
                    || !valid_reference_id(&reference.request_id)
                    || !valid_reference_id(&reference.attachment_id)
                    || !matches!(reference.usage.as_str(), "exact_asset" | "visual_reference")
            })
            || asset.exports.len() > MAX_LINKS_PER_ASSET
            || asset.exports.iter().any(|export| {
                export.worktree_path.is_empty()
                    || export.worktree_path.len() > 4_096
                    || export.base_directory.is_empty()
                    || export.base_directory.len() > 4_096
                    || export.base_directory.chars().any(char::is_control)
                    || export.worktree_path.chars().any(char::is_control)
                    || !valid_relative_export_path(&export.relative_path)
                    || export.sha256 != asset.asset_id
                    || export.size != asset.size
            })
        {
            return Err(
                "Um registro no índice da biblioteca de assets não passou na validação.".into(),
            );
        }
    }
    Ok(manifest)
}

fn save_manifest(directory: &Path, manifest: &AssetManifest) -> Result<(), String> {
    let bytes = serde_json::to_vec(manifest)
        .map_err(|_| "Não foi possível serializar o índice de assets.".to_string())?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("O índice da biblioteca de assets excede o limite seguro.".into());
    }
    match fs::symlink_metadata(manifest_path(directory)) {
        Ok(metadata)
            if metadata.is_file()
                && !metadata.file_type().is_symlink()
                && metadata.len() <= MAX_MANIFEST_BYTES => {}
        Ok(_) => {
            return Err("O índice existente da biblioteca não é um arquivo regular seguro.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o índice existente da biblioteca.".into()),
    }
    let temporary = directory.join(format!(
        ".manifest.{}.{}.tmp",
        std::process::id(),
        timestamp_millis()
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar o índice temporário de assets.".to_string())?;
    if file.write_all(&bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(&temporary);
        return Err("Não foi possível gravar integralmente o índice de assets.".into());
    }
    super::replace_file_with_recovery(&temporary, &manifest_path(directory)).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("Não foi possível finalizar o índice da biblioteca. {error}")
    })
}

fn summary(directory: &Path, record: &AssetRecord) -> ProjectAssetSummary {
    let file_available = asset_file_path(directory, &record.asset_id)
        .ok()
        .and_then(|path| fs::symlink_metadata(path).ok())
        .is_some_and(|metadata| {
            metadata.is_file()
                && !metadata.file_type().is_symlink()
                && metadata.len() == record.size as u64
        });
    ProjectAssetSummary {
        asset_id: record.asset_id.clone(),
        profile_id: record.profile_id.clone(),
        project_id: record.project_id.clone(),
        filename: record.filename.clone(),
        mime: record.mime.clone(),
        size: record.size,
        sha256: record.sha256.clone(),
        added_at: record.added_at,
        available: record.available,
        file_available,
        reference_count: record.references.len(),
        exports: record
            .exports
            .iter()
            .map(|export| ProjectAssetExportSummary {
                worktree_path: export.worktree_path.clone(),
                base_directory: export.base_directory.clone(),
                relative_path: export.relative_path.clone(),
                sha256: export.sha256.clone(),
                exported_at: export.exported_at,
            })
            .collect(),
    }
}

fn write_asset_atomically(directory: &Path, asset_id: &str, bytes: &[u8]) -> Result<(), String> {
    if !valid_hash(asset_id) || digest(bytes) != asset_id {
        return Err(
            "Os bytes recebidos não correspondem ao SHA-256 informado para o asset.".into(),
        );
    }
    let target = asset_file_path(directory, asset_id)?;
    match fs::symlink_metadata(&target) {
        Ok(metadata) => {
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                return Err("O arquivo existente na biblioteca de assets não é regular.".into());
            }
            let existing = fs::read(&target)
                .map_err(|_| "Não foi possível validar o asset existente.".to_string())?;
            if existing.len() != bytes.len() || digest(&existing) != asset_id {
                return Err("O asset existente não corresponde ao SHA-256 esperado; nenhum arquivo foi sobrescrito.".into());
            }
            return Ok(());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o destino local do asset.".into()),
    }
    let temporary = directory.join(format!(".{asset_id}.{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar o arquivo temporário do asset.".to_string())?;
    if file.write_all(bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(&temporary);
        return Err("Não foi possível gravar integralmente o asset original.".into());
    }
    fs::rename(&temporary, &target).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível finalizar o armazenamento do asset original.".to_string()
    })
}

fn import_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    attachment: ChatAttachmentInput,
) -> Result<ProjectAssetSummary, String> {
    let (filename, mime, bytes) = super::validated_asset_attachment_file(attachment)?;
    import_asset_bytes(app, profile_id, project_id, filename, mime, bytes)
}

fn import_asset_bytes<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    filename: String,
    mime: String,
    bytes: Vec<u8>,
) -> Result<ProjectAssetSummary, String> {
    let _mutation = lock_asset_mutations()?;
    validate_asset_bytes(Path::new(&filename), &mime, &bytes)?;
    let sha256 = digest(&bytes);
    let asset_id = sha256.clone();
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, profile_id, project_id, true)?
        .ok_or("A pasta privada da biblioteca não pôde ser criada.")?;
    let mut manifest = load_manifest(&directory, profile_id, project_id)?;
    let existing = manifest
        .assets
        .iter()
        .position(|asset| asset.asset_id == asset_id);
    let total_size = manifest
        .assets
        .iter()
        .map(|asset| asset.size as u64)
        .sum::<u64>();
    if existing.is_some_and(|index| manifest.assets[index].mime != mime) {
        return Err("Os bytes já existem nesta biblioteca com outro tipo de arquivo; o asset existente não será reclassificado nem duplicado.".into());
    }
    if existing.is_none()
        && (manifest.assets.len() >= MAX_ASSETS_PER_SCOPE
            || total_size.saturating_add(bytes.len() as u64) > MAX_SCOPE_BYTES)
    {
        return Err(
            "A biblioteca atingiu o limite de assets ou armazenamento deste projeto.".into(),
        );
    }
    write_asset_atomically(&directory, &asset_id, &bytes)?;
    if let Some(index) = existing {
        manifest.assets[index].available = true;
        manifest.assets[index].filename = filename;
    } else {
        manifest.assets.push(AssetRecord {
            asset_id: asset_id.clone(),
            profile_id: profile_id.into(),
            project_id: project_id.into(),
            filename,
            mime,
            size: bytes.len(),
            sha256: sha256.clone(),
            added_at: timestamp_millis(),
            available: true,
            references: Vec::new(),
            exports: Vec::new(),
        });
    }
    save_manifest(&directory, &manifest)?;
    let record = manifest
        .assets
        .iter()
        .find(|asset| asset.asset_id == asset_id)
        .ok_or("O asset importado não apareceu no índice local.")?;
    Ok(summary(&directory, record))
}

fn list_assets<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
) -> Result<Vec<ProjectAssetSummary>, String> {
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let Some(directory) = scope_directory(&local, profile_id, project_id, false)? else {
        return Ok(Vec::new());
    };
    let manifest = load_manifest(&directory, profile_id, project_id)?;
    let mut assets = manifest
        .assets
        .iter()
        .filter(|asset| asset.available)
        .map(|asset| summary(&directory, asset))
        .collect::<Vec<_>>();
    assets.sort_by(|left, right| right.added_at.cmp(&left.added_at));
    Ok(assets)
}

fn read_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    asset_id: &str,
) -> Result<ProjectAssetFile, String> {
    let (asset, bytes) = read_asset_bytes(app, profile_id, project_id, asset_id)?;
    Ok(ProjectAssetFile {
        data_url: format!(
            "data:{};base64,{}",
            asset.mime,
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
        asset,
    })
}

fn read_asset_bytes<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    asset_id: &str,
) -> Result<(ProjectAssetSummary, Vec<u8>), String> {
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, profile_id, project_id, false)?
        .ok_or("A biblioteca deste perfil/projeto não está disponível.")?;
    let manifest = load_manifest(&directory, profile_id, project_id)?;
    let record = manifest
        .assets
        .iter()
        .find(|asset| asset.asset_id == asset_id && asset.available)
        .ok_or("O asset não está disponível nesta biblioteca ou pertence a outro escopo.")?;
    let path = asset_file_path(&directory, asset_id)?;
    let metadata = fs::symlink_metadata(&path).map_err(|_| {
        format!(
            "O arquivo original {} não está disponível no armazenamento local.",
            record.filename
        )
    })?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != record.size as u64
        || metadata.len() > asset_max_bytes(&record.mime).unwrap_or(0) as u64
    {
        return Err(format!(
            "O arquivo original {} está ausente, alterado ou não é seguro.",
            record.filename
        ));
    }
    let bytes = fs::read(&path).map_err(|_| {
        format!(
            "Não foi possível ler o arquivo original {}.",
            record.filename
        )
    })?;
    if digest(&bytes) != record.sha256 {
        return Err(format!(
            "A integridade SHA-256 do arquivo {} não confere.",
            record.filename
        ));
    }
    validate_asset_bytes(Path::new(&record.filename), &record.mime, &bytes)?;
    Ok((summary(&directory, record), bytes))
}

pub(super) fn read_personal_image_for_studio3d<R: tauri::Runtime>(
    app: &AppHandle<R>,
    asset_id: &str,
) -> Result<(ProjectAssetSummary, Vec<u8>), String> {
    let project_id = asset_scope_for_personal(app)?;
    let (asset, bytes) = read_asset_bytes(app, "personal", &project_id, asset_id)?;
    if !asset.mime.starts_with("image/") {
        return Err("A referência selecionada não é uma imagem PNG, JPEG ou WebP.".into());
    }
    Ok((asset, bytes))
}

pub(super) fn import_generated_studio3d_model<R: tauri::Runtime>(
    app: &AppHandle<R>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<ProjectAssetSummary, String> {
    let project_id = asset_scope_for_personal(app)?;
    import_asset_bytes(
        app,
        "personal",
        &project_id,
        filename,
        "model/gltf-binary".into(),
        bytes,
    )
}

fn copy_image_asset_to_worktree(
    worktree_root: &Path,
    relative_path: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<String, String> {
    if relative_path.is_empty()
        || relative_path.len() > 2_048
        || relative_path.starts_with('/')
        || relative_path.starts_with('\\')
        || relative_path.as_bytes().get(1) == Some(&b':')
        || relative_path.chars().any(char::is_control)
    {
        return Err("Informe um caminho relativo válido dentro da worktree.".into());
    }
    let normalized = relative_path.replace('\\', "/");
    let components = normalized.split('/').collect::<Vec<_>>();
    let blocked_components = [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "target",
        "dist",
        "build",
        "coverage",
    ];
    if components.iter().any(|component| {
        component.is_empty()
            || *component == "."
            || *component == ".."
            || component.starts_with('.')
            || component.ends_with('.')
            || component.ends_with(' ')
            || component
                .chars()
                .any(|character| matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
            || blocked_components
                .iter()
                .any(|blocked| component.eq_ignore_ascii_case(blocked))
    }) {
        return Err("O caminho de destino contém componentes bloqueados ou inválidos.".into());
    }
    let filename = components.last().copied().unwrap_or_default();
    validate_asset_bytes(Path::new(filename), mime, bytes)?;

    let root_metadata = fs::symlink_metadata(worktree_root)
        .map_err(|_| "A worktree de destino não está disponível.".to_string())?;
    if !root_metadata.is_dir() || root_metadata.file_type().is_symlink() {
        return Err("A raiz da worktree de destino não é um diretório seguro.".into());
    }
    let root = worktree_root
        .canonicalize()
        .map_err(|_| "A raiz da worktree não pôde ser normalizada.".to_string())?;
    let mut parent = root.clone();
    for component in &components[..components.len() - 1] {
        parent.push(component);
        let metadata = match fs::symlink_metadata(&parent) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&parent).map_err(|_| {
                    "Não foi possível criar uma pasta de assets segura dentro da worktree."
                        .to_string()
                })?;
                fs::symlink_metadata(&parent)
                    .map_err(|_| "A pasta de assets criada não pôde ser validada.".to_string())?
            }
            Err(_) => return Err("Não foi possível validar a pasta de destino.".into()),
        };
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(
                "A pasta de destino contém um caminho que não é um diretório regular.".into(),
            );
        }
        parent = parent
            .canonicalize()
            .map_err(|_| "A pasta de destino não pôde ser normalizada.".to_string())?;
        if !parent.starts_with(&root) {
            return Err("A pasta de destino sai dos limites da worktree.".into());
        }
    }
    let destination = parent.join(components.last().copied().unwrap_or_default());
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            let existing = fs::read(&destination).map_err(|_| {
                "O arquivo de destino já existe e não pôde ser verificado.".to_string()
            })?;
            if digest(&existing) == digest(bytes) {
                return Ok(normalized);
            }
            return Err("O arquivo de destino já existe com outro conteúdo; nenhum arquivo foi sobrescrito.".into());
        }
        Ok(_) => return Err("O destino já existe e não é um arquivo regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o arquivo de destino.".into()),
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|_| {
            "Não foi possível criar o arquivo de destino; nenhum arquivo existente foi sobrescrito."
                .to_string()
        })?;
    if file.write_all(bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(&destination);
        return Err("Não foi possível gravar integralmente o arquivo original na worktree.".into());
    }
    Ok(normalized)
}

fn default_asset_export_path(project_root: &Path, filename: &str, mime: &str) -> String {
    let is_directory = |path: &Path| {
        fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
    };
    let assets_directory = if is_directory(&project_root.join("src")) {
        "src/assets"
    } else if is_directory(&project_root.join("public/assets")) {
        "public/assets"
    } else if is_directory(&project_root.join("public")) {
        "public"
    } else if is_directory(&project_root.join("assets")) {
        "assets"
    } else {
        "assets"
    };
    let category_directory = match asset_category_for_mime(mime).unwrap_or("other") {
        "images" => "",
        "audio" => "audio",
        "video" => "video",
        "models" => "models",
        "documents" => "documents",
        "data" => "data",
        _ => "other",
    };
    if category_directory.is_empty() {
        format!("{assets_directory}/{filename}")
    } else {
        format!("{assets_directory}/{category_directory}/{filename}")
    }
}

fn existing_asset_copy(
    project_root: &Path,
    asset_id: &str,
    mime: &str,
    size: usize,
) -> Option<String> {
    let blocked = [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "target",
        "dist",
        "build",
        "coverage",
    ];
    let mut directories = vec![(project_root.to_path_buf(), 0usize)];
    let mut visited = 0usize;
    let mut bytes_scanned = 0u64;
    let mut matches = Vec::new();
    while let Some((directory, depth)) = directories.pop() {
        if depth > 12
            || visited >= MAX_WORKTREE_ASSET_SCAN_ENTRIES
            || bytes_scanned >= MAX_WORKTREE_ASSET_SCAN_BYTES
        {
            break;
        }
        let Ok(read_dir) = fs::read_dir(&directory) else {
            continue;
        };
        let mut entries = read_dir.filter_map(Result::ok).collect::<Vec<_>>();
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            visited += 1;
            if visited >= MAX_WORKTREE_ASSET_SCAN_ENTRIES
                || bytes_scanned >= MAX_WORKTREE_ASSET_SCAN_BYTES
            {
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || blocked
                    .iter()
                    .any(|component| name.eq_ignore_ascii_case(component))
            {
                continue;
            }
            let metadata = match fs::symlink_metadata(entry.path()) {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                if depth < 12 {
                    directories.push((entry.path(), depth + 1));
                }
                continue;
            }
            if !metadata.is_file()
                || metadata.len() != size as u64
                || metadata.len() > asset_max_bytes(mime).unwrap_or(0) as u64
                || expected_mime_for_path(&entry.path()) != Some(mime)
                || bytes_scanned.saturating_add(metadata.len()) > MAX_WORKTREE_ASSET_SCAN_BYTES
            {
                continue;
            }
            bytes_scanned = bytes_scanned.saturating_add(metadata.len());
            if fs::read(entry.path())
                .ok()
                .is_some_and(|bytes| digest(&bytes) == asset_id)
            {
                if let Ok(relative) = entry.path().strip_prefix(project_root) {
                    matches.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    matches.sort_by_key(|path| path.to_ascii_lowercase());
    matches.into_iter().next()
}

fn hashed_asset_export_path(relative_path: &str, asset_id: &str) -> Result<String, String> {
    if !valid_hash(asset_id) {
        return Err("O identificador do asset é inválido para nomear o arquivo exportado.".into());
    }
    let path = Path::new(relative_path);
    let parent = path
        .parent()
        .and_then(Path::to_str)
        .unwrap_or_default()
        .replace('\\', "/");
    let stem = path
        .file_stem()
        .and_then(|part| part.to_str())
        .ok_or("O nome original do arquivo não é válido.")?;
    let extension = path
        .extension()
        .and_then(|part| part.to_str())
        .ok_or("O arquivo original não tem uma extensão válida.")?;
    let filename = format!("{stem}-{}.{}", &asset_id[..12], extension);
    Ok(if parent.is_empty() {
        filename
    } else {
        format!("{parent}/{filename}")
    })
}

fn copy_image_asset_to_default_location(
    project_root: &Path,
    filename: &str,
    asset_id: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<String, String> {
    if let Some(existing) = existing_asset_copy(project_root, asset_id, mime, bytes.len()) {
        return Ok(existing);
    }
    let preferred_path = default_asset_export_path(project_root, filename, mime);
    match copy_image_asset_to_worktree(project_root, &preferred_path, mime, bytes) {
        Ok(path) => Ok(path),
        Err(error) if error.contains("já existe com outro conteúdo") => {
            let unique_path = hashed_asset_export_path(&preferred_path, asset_id)?;
            copy_image_asset_to_worktree(project_root, &unique_path, mime, bytes).map_err(
                |unique_error| {
                    format!("{error} A alternativa sem sobrescrita também falhou: {unique_error}")
                },
            )
        }
        Err(error) => Err(error),
    }
}

fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    expected_mime_for_path(path)
}

fn is_asset_collection_directory(name: &str, is_root_child: bool) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "asset"
            | "assets"
            | "media"
            | "images"
            | "image"
            | "audio"
            | "audios"
            | "video"
            | "videos"
            | "models"
            | "model"
            | "documents"
            | "docs"
            | "data"
            | "uploads"
            | "files"
    ) || (is_root_child && matches!(name.to_ascii_lowercase().as_str(), "public" | "static"))
}

fn scan_worktree_images(project_root: &Path) -> Result<ProjectWorktreeAssetInventory, String> {
    let root = project_root.canonicalize().map_err(|_| {
        "A pasta da worktree ativa não pôde ser normalizada para listar arquivos de assets."
            .to_string()
    })?;
    let blocked = [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "target",
        "dist",
        "build",
        "coverage",
    ];
    let mut pending = vec![(root.clone(), false, 0usize)];
    let mut entries_seen = 0usize;
    let mut bytes_scanned = 0u64;
    let mut assets = Vec::new();
    let mut errors = Vec::new();
    let mut errors_omitted = 0usize;
    while let Some((directory, inside_asset_directory, depth)) = pending.pop() {
        if depth > 20 {
            continue;
        }
        let read_dir = match fs::read_dir(&directory) {
            Ok(read_dir) => read_dir,
            Err(error) if directory == root => {
                return Err(format!(
                    "Não foi possível enumerar a raiz da worktree {}: {error}",
                    super::project_environment::display_path(&directory)
                ));
            }
            Err(error) => {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &directory,
                    &format!("não foi possível enumerar este diretório: {error}"),
                );
                continue;
            }
        };
        let mut entries = Vec::new();
        for result in read_dir {
            match result {
                Ok(entry) => entries.push(entry),
                Err(error) => push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &directory,
                    &format!("não foi possível ler uma entrada deste diretório: {error}"),
                ),
            }
        }
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            entries_seen += 1;
            if entries_seen > MAX_WORKTREE_ASSET_SCAN_ENTRIES {
                return Err("A worktree excede o limite seguro de entradas para listar assets; nenhum inventário parcial será exibido.".into());
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || blocked
                    .iter()
                    .any(|component| name.eq_ignore_ascii_case(component))
            {
                continue;
            }
            let entry_path = entry.path();
            let metadata = match fs::symlink_metadata(&entry_path) {
                Ok(metadata) => metadata,
                Err(error) => {
                    push_worktree_asset_error(
                        &mut errors,
                        &mut errors_omitted,
                        &entry_path,
                        &format!("não foi possível ler os metadados: {error}"),
                    );
                    continue;
                }
            };
            if metadata.file_type().is_symlink() {
                if inside_asset_directory
                    || is_asset_collection_directory(&name, directory == root)
                    || image_mime_for_path(&entry_path).is_some()
                {
                    push_worktree_asset_error(
                        &mut errors,
                        &mut errors_omitted,
                        &entry_path,
                        "link simbólico ignorado para manter o inventário dentro da worktree",
                    );
                }
                continue;
            }
            if metadata.is_dir() {
                let is_root_child = directory == root;
                pending.push((
                    entry.path(),
                    inside_asset_directory || is_asset_collection_directory(&name, is_root_child),
                    depth + 1,
                ));
                continue;
            }
            let Some(mime) = expected_mime_for_path(&entry_path) else {
                continue;
            };
            if !metadata.is_file() {
                continue;
            }
            if metadata.len() == 0 || metadata.len() > asset_max_bytes(mime).unwrap_or(0) as u64 {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "arquivo vazio ou acima do limite de tamanho para seu formato",
                );
                continue;
            }
            if bytes_scanned.saturating_add(metadata.len()) > MAX_WORKTREE_ASSET_SCAN_BYTES {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "arquivo ignorado porque o inventário atingiu o limite seguro de 256 MiB de leitura",
                );
                continue;
            }
            let canonical = match entry_path.canonicalize() {
                Ok(canonical) => canonical,
                Err(error) => {
                    push_worktree_asset_error(
                        &mut errors,
                        &mut errors_omitted,
                        &entry_path,
                        &format!("não foi possível normalizar o caminho: {error}"),
                    );
                    continue;
                }
            };
            if !canonical.starts_with(&root) {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "caminho canônico fora da worktree ativa; arquivo bloqueado",
                );
                continue;
            }
            let bytes = match fs::read(&canonical) {
                Ok(bytes) => bytes,
                Err(error) => {
                    push_worktree_asset_error(
                        &mut errors,
                        &mut errors_omitted,
                        &entry_path,
                        &format!("não foi possível ler o arquivo: {error}"),
                    );
                    continue;
                }
            };
            if bytes.len() != metadata.len() as usize {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "arquivo mudou durante a leitura do inventário",
                );
                continue;
            }
            if let Err(reason) = validate_asset_bytes(&canonical, mime, &bytes) {
                push_worktree_asset_error(&mut errors, &mut errors_omitted, &entry_path, &reason);
                continue;
            }
            bytes_scanned = bytes_scanned.saturating_add(metadata.len());
            let relative_path = match canonical.strip_prefix(&root) {
                Ok(relative) => relative.to_string_lossy().replace('\\', "/"),
                Err(_) => {
                    push_worktree_asset_error(
                        &mut errors,
                        &mut errors_omitted,
                        &entry_path,
                        "caminho relativo fora da worktree ativa; arquivo bloqueado",
                    );
                    continue;
                }
            };
            if !valid_relative_export_path(&relative_path) {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "caminho relativo inválido para Assets",
                );
                continue;
            }
            let Some(filename) = canonical.file_name().and_then(|value| value.to_str()) else {
                push_worktree_asset_error(
                    &mut errors,
                    &mut errors_omitted,
                    &entry_path,
                    "nome de arquivo inválido",
                );
                continue;
            };
            assets.push(ProjectWorktreeImage {
                category: asset_category_for_mime(mime).unwrap_or("other").into(),
                path: super::project_environment::display_path(&canonical),
                relative_path,
                filename: filename.to_string(),
                mime: mime.into(),
                size: bytes.len(),
                sha256: digest(&bytes),
            });
            if assets.len() > MAX_ASSETS_PER_SCOPE {
                return Err("A worktree contém mais de 1.000 assets suportados; nenhum inventário parcial será exibido.".into());
            }
        }
    }
    assets.sort_by(|left, right| {
        left.relative_path
            .to_ascii_lowercase()
            .cmp(&right.relative_path.to_ascii_lowercase())
    });
    if errors_omitted > 0 {
        if errors.len() >= MAX_WORKTREE_ASSET_SCAN_ERRORS {
            errors.pop();
        }
        errors.push(format!(
            "Mais {errors_omitted} arquivo(s) ignorado(s); limite de diagnósticos exibidos atingido."
        ));
    }
    Ok(ProjectWorktreeAssetInventory { assets, errors })
}

fn push_worktree_asset_error(
    errors: &mut Vec<String>,
    errors_omitted: &mut usize,
    path: &Path,
    message: &str,
) {
    if errors.len() >= MAX_WORKTREE_ASSET_SCAN_ERRORS {
        *errors_omitted += 1;
        return;
    }
    errors.push(format!(
        "{}: {message}",
        super::project_environment::display_path(path)
    ));
}

fn read_verified_worktree_image(
    project_root: &Path,
    relative_path: &str,
    expected_sha256: &str,
) -> Result<(ProjectWorktreeImage, Vec<u8>), String> {
    if !valid_hash(expected_sha256) {
        return Err("O SHA-256 do asset selecionado é inválido.".into());
    }
    let root = project_root
        .canonicalize()
        .map_err(|_| "A pasta da worktree ativa não pôde ser normalizada.".to_string())?;
    let path = safe_worktree_file(&root, relative_path, false)?;
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "O asset selecionado deixou de estar disponível.".to_string())?;
    let mime = image_mime_for_path(&path)
        .ok_or("O arquivo selecionado não tem uma extensão suportada em Assets.")?;
    if metadata.len() == 0 || metadata.len() > asset_max_bytes(mime).unwrap_or(0) as u64 {
        return Err(
            "O arquivo selecionado está vazio ou excede o limite de tamanho para seu tipo.".into(),
        );
    }
    let bytes =
        fs::read(&path).map_err(|_| "Não foi possível ler o original da worktree.".to_string())?;
    if bytes.len() != metadata.len() as usize || digest(&bytes) != expected_sha256 {
        return Err("O conteúdo do asset mudou desde o inventário. Atualize Assets; nenhum outro arquivo será usado.".into());
    }
    validate_asset_bytes(&path, mime, &bytes)?;
    let relative = path
        .strip_prefix(&root)
        .map_err(|_| "O arquivo saiu da worktree ativa.".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let filename = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("O nome do asset selecionado é inválido.")?
        .to_string();
    Ok((
        ProjectWorktreeImage {
            category: asset_category_for_mime(mime).unwrap_or("other").into(),
            path: path.to_string_lossy().into_owned(),
            relative_path: relative,
            filename,
            mime: mime.into(),
            size: bytes.len(),
            sha256: expected_sha256.to_string(),
        },
        bytes,
    ))
}

fn record_asset_export<R: tauri::Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
    asset_id: &str,
    worktree_root: &Path,
    base_directory: &Path,
    relative_path: &str,
) -> Result<(), String> {
    if !valid_hash(asset_id) || !valid_relative_export_path(relative_path) {
        return Err("O registro da exportação contém um ID ou caminho inválido.".into());
    }
    let root = worktree_root.canonicalize().map_err(|_| {
        "A raiz da worktree não pôde ser validada para registrar a exportação.".to_string()
    })?;
    let base = base_directory
        .canonicalize()
        .map_err(|_| "A pasta base da exportação não pôde ser validada.".to_string())?;
    if !base.starts_with(&root) {
        return Err("A pasta base da exportação saiu da worktree ativa.".into());
    }
    let target = base.join(relative_path.replace('/', std::path::MAIN_SEPARATOR_STR));
    let canonical_target = target.canonicalize().map_err(|_| {
        "O arquivo exportado não pôde ser normalizado para registrar sua origem.".to_string()
    })?;
    if !canonical_target.starts_with(&root) {
        return Err("O arquivo exportado saiu da worktree ativa.".into());
    }
    let metadata = fs::symlink_metadata(&canonical_target).map_err(|_| {
        "O arquivo exportado não está disponível para verificar sua origem.".to_string()
    })?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MAX_ASSET_BYTES as u64
    {
        return Err("O arquivo exportado não é regular ou excede o limite de tamanho.".into());
    }
    let bytes = fs::read(&canonical_target)
        .map_err(|_| "Não foi possível conferir o conteúdo exportado.".to_string())?;
    if digest(&bytes) != asset_id {
        return Err("O SHA-256 do arquivo exportado não corresponde ao asset selecionado.".into());
    }

    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, "project", project_id, false)?
        .ok_or("A biblioteca do projeto não está disponível para registrar a exportação.")?;
    let mut manifest = load_manifest(&directory, "project", project_id)?;
    let record = manifest
        .assets
        .iter_mut()
        .find(|asset| asset.asset_id == asset_id && asset.available)
        .ok_or("O asset exportado não está disponível no manifesto do projeto.")?;
    if bytes.len() > asset_max_bytes(&record.mime).unwrap_or(0)
        || validate_asset_bytes(&canonical_target, &record.mime, &bytes).is_err()
    {
        return Err(
            "O arquivo exportado não corresponde ao formato e limite registrados para o asset."
                .into(),
        );
    }
    if record.sha256 != asset_id || record.size != bytes.len() {
        return Err("O registro do asset mudou antes do registro da exportação.".into());
    }
    let worktree_path = root.to_string_lossy().into_owned();
    let base_path = base.to_string_lossy().into_owned();
    if let Some(existing) = record.exports.iter_mut().find(|export| {
        export.worktree_path.eq_ignore_ascii_case(&worktree_path)
            && export.base_directory.eq_ignore_ascii_case(&base_path)
            && export.relative_path == relative_path
    }) {
        existing.sha256 = asset_id.to_string();
        existing.size = bytes.len();
        existing.exported_at = timestamp_millis();
    } else {
        if record.exports.len() >= MAX_LINKS_PER_ASSET {
            return Err("O asset atingiu o limite de registros de exportação.".into());
        }
        record.exports.push(AssetExportRecord {
            worktree_path,
            base_directory: base_path,
            relative_path: relative_path.into(),
            sha256: asset_id.into(),
            size: bytes.len(),
            exported_at: timestamp_millis(),
        });
    }
    save_manifest(&directory, &manifest)
}

fn is_text_source(path: &str) -> bool {
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(
        extension.as_str(),
        "css"
            | "scss"
            | "sass"
            | "less"
            | "styl"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "vue"
            | "svelte"
            | "astro"
            | "html"
            | "htm"
            | "json"
            | "json5"
            | "jsonc"
            | "mdx"
            | "svg"
            | "xml"
            | "yaml"
            | "yml"
            | "toml"
            | "txt"
            | "php"
            | "py"
            | "rs"
            | "go"
            | "java"
            | "cs"
            | "sql"
            | "ini"
            | "cfg"
            | "conf"
            | "properties"
            | "webmanifest"
            | "graphql"
            | "gql"
            | "hbs"
            | "handlebars"
            | "ejs"
            | "erb"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "csv"
    )
}

fn is_ignored_deletion_directory(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".git"
            | ".normandy"
            | ".opencode"
            | "node_modules"
            | "vendor"
            | "bower_components"
            | ".wrangler"
            | ".pnpm"
            | ".yarn"
            | ".npm"
            | ".bun"
            | "target"
            | "dist"
            | "build"
            | "out"
            | "release"
            | "debug"
            | "bin"
            | "obj"
            | "coverage"
            | "generated"
            | "__generated__"
            | "artifacts"
            | "storybook-static"
            | "playwright-report"
            | "test-results"
            | ".next"
            | ".nuxt"
            | ".svelte-kit"
            | ".astro"
            | ".turbo"
            | ".vite"
            | ".parcel-cache"
            | ".serverless"
            | ".vercel"
            | ".netlify"
            | ".firebase"
            | ".gradle"
            | ".cache"
            | "cache"
            | "caches"
            | "tmp"
            | "temp"
            | "temporary"
            | "tempfiles"
            | "docs"
            | "documentation"
    ) || (lower.starts_with('.') && lower.contains("cache"))
        || lower.ends_with("-cache")
        || lower.ends_with("_cache")
        || lower.starts_with("tmp-")
        || lower.starts_with("temp-")
}

fn is_ignored_deletion_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if name.starts_with(".env")
        || matches!(
            name.as_str(),
            ".ds_store"
                | "thumbs.db"
                | "package-lock.json"
                | "npm-shrinkwrap.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
                | "bun.lock"
                | "bun.lockb"
                | "cargo.lock"
                | "composer.lock"
                | "gemfile.lock"
                | "poetry.lock"
                | "uv.lock"
                | "go.sum"
                | ".eslintcache"
                | ".stylelintcache"
        )
    {
        return true;
    }
    if matches!(
        extension.as_str(),
        "map" | "log" | "tmp" | "temp" | "bak" | "orig" | "rej" | "lock" | "tsbuildinfo"
    ) {
        return true;
    }
    [
        ".min.js",
        ".min.css",
        ".bundle.js",
        ".bundle.css",
        ".generated.ts",
        ".generated.tsx",
        ".generated.js",
        ".generated.jsx",
    ]
    .iter()
    .any(|suffix| name.ends_with(suffix))
}

fn is_deletion_resource_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "assets"
            | "asset"
            | "images"
            | "image"
            | "img"
            | "media"
            | "public"
            | "static"
            | "resources"
            | "content"
            | "uploads"
    )
}

fn is_relevant_deletion_file(path: &Path, relative_path: &str) -> bool {
    if is_ignored_deletion_file(path) {
        return false;
    }
    if is_text_source(relative_path) {
        return true;
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let supported_image = matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "avif" | "gif" | "bmp" | "ico" | "tif" | "tiff" | "svg"
    );
    supported_image
        || Path::new(relative_path).components().any(|component| {
            component
                .as_os_str()
                .to_str()
                .is_some_and(is_deletion_resource_directory)
        })
}

fn is_css_source(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "css" | "scss" | "sass" | "less" | "styl"
    )
}

fn normalize_asset_path(path: &str) -> Option<String> {
    let normalized_path = path.replace('/', "\\");
    let normalized_path = normalized_path.trim_start_matches('\\');
    let mut components = Vec::new();
    for component in Path::new(normalized_path).components() {
        match component {
            Component::Normal(value) => components.push(value.to_string_lossy().to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                components.pop()?;
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if components.is_empty() {
        return None;
    }
    Some(components.join("/").to_ascii_lowercase())
}

fn css_url_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut index = start + 4;
    let mut quote = None;
    let mut escaped = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if escaped {
            escaped = false;
            index += 1;
            continue;
        }
        if byte == b'\\' {
            escaped = true;
            index += 1;
            continue;
        }
        if let Some(active) = quote {
            if byte == active {
                quote = None;
            }
            index += 1;
            continue;
        }
        if byte == b'\'' || byte == b'"' {
            quote = Some(byte);
            index += 1;
            continue;
        }
        if byte == b')' {
            return Some(index + 1);
        }
        index += 1;
    }
    None
}

fn css_declaration_start(text: &str, target: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut index = 0;
    let mut start = 0;
    let mut quote = None;
    let mut escaped = false;
    let mut comment = false;
    let mut parentheses = 0usize;
    while index < target {
        let byte = bytes[index];
        if comment {
            if byte == b'*' && bytes.get(index + 1) == Some(&b'/') {
                comment = false;
                index += 2;
                continue;
            }
            index += 1;
            continue;
        }
        if escaped {
            escaped = false;
            index += 1;
            continue;
        }
        if quote.is_some() && byte == b'\\' {
            escaped = true;
            index += 1;
            continue;
        }
        if let Some(active) = quote {
            if byte == active {
                quote = None;
            }
            index += 1;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            comment = true;
            index += 2;
            continue;
        }
        if byte == b'\'' || byte == b'"' {
            quote = Some(byte);
            index += 1;
            continue;
        }
        if byte == b'(' {
            parentheses += 1;
            index += 1;
            continue;
        }
        if byte == b')' {
            parentheses = parentheses.saturating_sub(1);
            index += 1;
            continue;
        }
        if parentheses == 0 && matches!(byte, b'{' | b'}' | b';') {
            start = index + 1;
        }
        index += 1;
    }
    if quote.is_some() || comment || parentheses != 0 {
        return None;
    }
    Some(start)
}

fn css_declaration_end(text: &str, start: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut index = start;
    let mut quote = None;
    let mut escaped = false;
    let mut comment = false;
    let mut parentheses = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        if comment {
            if byte == b'*' && bytes.get(index + 1) == Some(&b'/') {
                comment = false;
                index += 2;
                continue;
            }
            index += 1;
            continue;
        }
        if escaped {
            escaped = false;
            index += 1;
            continue;
        }
        if quote.is_some() && byte == b'\\' {
            escaped = true;
            index += 1;
            continue;
        }
        if let Some(active) = quote {
            if byte == active {
                quote = None;
            }
            index += 1;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            comment = true;
            index += 2;
            continue;
        }
        if byte == b'\'' || byte == b'"' {
            quote = Some(byte);
            index += 1;
            continue;
        }
        if byte == b'(' {
            parentheses += 1;
            index += 1;
            continue;
        }
        if byte == b')' {
            parentheses = parentheses.saturating_sub(1);
            index += 1;
            continue;
        }
        if parentheses == 0 && byte == b';' {
            return Some((index + 1, index));
        }
        if parentheses == 0 && byte == b'}' {
            return Some((index, index));
        }
        index += 1;
    }
    (!comment && quote.is_none() && parentheses == 0).then_some((bytes.len(), bytes.len()))
}

fn normalized_css_url_path(raw_url: &str, css_path: &str) -> Option<String> {
    let value = raw_url.trim().trim_matches(['\'', '"']).trim();
    if value.is_empty()
        || value.starts_with('#')
        || value.starts_with("data:")
        || value.starts_with("http:")
        || value.starts_with("https:")
        || value.starts_with("//")
        || value.contains('%')
        || value.contains('\\')
    {
        return None;
    }
    let path = value.split(['?', '#']).next().unwrap_or(value);
    if path.starts_with('/') {
        normalize_asset_path(path.trim_start_matches('/'))
    } else {
        let parent = Path::new(css_path)
            .parent()
            .unwrap_or_else(|| Path::new(""));
        normalize_asset_path(&parent.join(path).to_string_lossy())
    }
}

fn url_references_asset(
    raw_url: &str,
    css_path: &str,
    candidate_paths: &BTreeSet<String>,
    stale_paths: &BTreeSet<String>,
) -> bool {
    let value = raw_url.trim().trim_matches(['\'', '"']).trim();
    if value.is_empty()
        || value.starts_with('#')
        || value.starts_with("data:")
        || value.starts_with("http:")
        || value.starts_with("https:")
        || value.starts_with("//")
    {
        return false;
    }
    let candidate = normalized_css_url_path(raw_url, css_path);
    if value.starts_with('/') {
        if let Some(route) = candidate.as_deref() {
            let public_path = format!("public/{route}");
            if candidate_paths.contains(&public_path) || stale_paths.contains(&public_path) {
                return true;
            }
        }
        return false;
    }
    candidate.as_ref().is_some_and(|candidate| {
        candidate_paths.contains(candidate) || stale_paths.contains(candidate)
    })
}

fn url_references_stale_asset(
    raw_url: &str,
    css_path: &str,
    stale_paths: &BTreeSet<String>,
) -> bool {
    let value = raw_url.trim().trim_matches(['\'', '"']).trim();
    let Some(route) = normalized_css_url_path(raw_url, css_path) else {
        return false;
    };
    if value.starts_with('/') {
        stale_paths.contains(&format!("public/{route}"))
    } else {
        stale_paths.contains(&route)
    }
}

fn rewrite_css_asset_urls(
    text: &str,
    relative_path: &str,
    candidate_paths: &BTreeSet<String>,
    stale_paths: &BTreeSet<String>,
) -> Result<(String, Vec<AssetDeletionReference>), String> {
    let bytes = text.as_bytes();
    let lower = text.to_ascii_lowercase();
    let mut replacements = Vec::new();
    let mut references = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative_start) = lower[cursor..].find("url(") {
        let start = cursor + relative_start;
        let end = css_url_end(bytes, start)
            .ok_or("CSS contém uma função url() incompleta; nenhuma exclusão será feita.")?;
        let raw = text
            .get(start + 4..end - 1)
            .ok_or("CSS contém um limite url() inválido.")?;
        if !url_references_asset(raw, relative_path, candidate_paths, stale_paths) {
            cursor = end;
            continue;
        }
        if url_references_stale_asset(raw, relative_path, stale_paths) {
            return Err("A URL CSS aponta para um caminho de exportação cujo conteúdo mudou; o arquivo não será removido.".into());
        }
        let declaration_start = css_declaration_start(text, start).ok_or("Uma referência CSS está aninhada em sintaxe não suportada; nenhuma exclusão será feita.")?;
        let (declaration_end, delimiter) = css_declaration_end(text, end)
            .ok_or("Uma declaração CSS não pôde ser delimitada com segurança.")?;
        let declaration = text
            .get(declaration_start..delimiter)
            .ok_or("Uma declaração CSS tem limites inválidos.")?;
        let Some(colon) = declaration.find(':') else {
            return Err(
                "Uma referência CSS não está em uma declaração de propriedade reconhecida.".into(),
            );
        };
        let property = declaration[..colon].trim().to_ascii_lowercase();
        let url_count = lower[declaration_start..delimiter].matches("url(").count();
        if url_count != 1 {
            return Err("Uma declaração CSS mistura a imagem selecionada com outras camadas; nenhuma exclusão parcial será feita.".into());
        }
        let supported = matches!(
            property.as_str(),
            "background-image"
                | "background"
                | "mask"
                | "mask-image"
                | "list-style-image"
                | "border-image"
                | "border-image-source"
                | "content"
                | "cursor"
        );
        if !supported || declaration[..colon].contains("--") {
            return Err(format!("A referência CSS está na propriedade `{property}` ou em variável customizada não suportada; nenhuma exclusão será feita."));
        }
        let after_url = &text[end..declaration_end.min(text.len())];
        let before_url = &text[declaration_start + colon + 1..start];
        let remaining = format!(
            "{}{}",
            before_url.trim(),
            after_url.trim().trim_end_matches(';').trim()
        );
        let remaining = remaining.replace("!important", "").trim().to_string();
        if !remaining.is_empty() {
            return Err(format!("A declaração CSS `{property}` contém valores além do asset; a cor de fundo/estilo existente não será alterada automaticamente."));
        }
        let end_with_semicolon = if bytes.get(declaration_end) == Some(&b';') {
            declaration_end + 1
        } else {
            declaration_end
        };
        let line = text[..start].bytes().filter(|byte| *byte == b'\n').count() + 1;
        let line_text = text
            .lines()
            .nth(line - 1)
            .unwrap_or_default()
            .trim()
            .chars()
            .take(240)
            .collect();
        replacements.push((declaration_start, end_with_semicolon));
        references.push(AssetDeletionReference {
            path: relative_path.into(),
            line,
            kind: property,
            text: line_text,
        });
        cursor = end_with_semicolon.max(end);
    }
    replacements.sort_unstable();
    if replacements.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err("Duas referências CSS se sobrepõem; nenhuma exclusão será feita.".into());
    }
    let mut output = text.to_string();
    for (start, end) in replacements.into_iter().rev() {
        output.replace_range(start..end, "");
    }
    Ok((output, references))
}

fn scan_worktree_files(root: &Path) -> Result<(Vec<WorktreeFileEntry>, Vec<String>), String> {
    let root = root.canonicalize().map_err(|_| {
        "A worktree ativa não pôde ser normalizada para a análise de Assets.".to_string()
    })?;
    let root_metadata = fs::symlink_metadata(&root).map_err(|_| {
        "A worktree ativa não está disponível para a análise de Assets.".to_string()
    })?;
    if !root_metadata.is_dir() || root_metadata.file_type().is_symlink() {
        return Err("A raiz da worktree ativa não é um diretório regular seguro.".into());
    }
    let mut pending = vec![(root.clone(), 0usize)];
    let mut files = Vec::new();
    let mut blockers = Vec::new();
    let mut visited = 0usize;
    while let Some((directory, depth)) = pending.pop() {
        if depth > 64 {
            blockers.push(format!(
                "A varredura atingiu profundidade excessiva em {}.",
                directory
                    .strip_prefix(&root)
                    .unwrap_or(&directory)
                    .display()
            ));
            continue;
        }
        let mut entries = fs::read_dir(&directory)
            .map_err(|_| {
                format!(
                    "Não foi possível enumerar {} com segurança; nada será excluído.",
                    directory
                        .strip_prefix(&root)
                        .unwrap_or(&directory)
                        .display()
                )
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| {
                "A worktree mudou durante a enumeração; nada será excluído.".to_string()
            })?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_ignored_deletion_directory(&name) || is_ignored_deletion_file(Path::new(&name)) {
                continue;
            }
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).map_err(|_| {
                "A worktree mudou durante a enumeração; nada será excluído.".to_string()
            })?;
            let relative = path
                .strip_prefix(&root)
                .map_err(|_| "Um caminho da worktree saiu da raiz selecionada.".to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            if metadata.file_type().is_symlink() {
                visited = visited.saturating_add(1);
                if visited > MAX_DELETION_SCAN_ENTRIES {
                    blockers.push(format!("A worktree excede o limite de varredura de {MAX_DELETION_SCAN_ENTRIES} entradas relevantes; nenhum arquivo será removido."));
                    return Ok((files, blockers));
                }
                blockers.push(format!("O caminho simbólico `{relative}` não foi seguido; não é possível garantir que todas as referências foram examinadas."));
                continue;
            }
            if metadata.is_dir() {
                visited = visited.saturating_add(1);
                if visited > MAX_DELETION_SCAN_ENTRIES {
                    blockers.push(format!("A worktree excede o limite de varredura de {MAX_DELETION_SCAN_ENTRIES} entradas relevantes; nenhum arquivo será removido."));
                    return Ok((files, blockers));
                }
                pending.push((path, depth + 1));
            } else if metadata.is_file() {
                if !is_relevant_deletion_file(&path, &relative) {
                    continue;
                }
                visited = visited.saturating_add(1);
                if visited > MAX_DELETION_SCAN_ENTRIES {
                    blockers.push(format!("A worktree excede o limite de varredura de {MAX_DELETION_SCAN_ENTRIES} entradas relevantes; nenhum arquivo será removido."));
                    return Ok((files, blockers));
                }
                files.push(WorktreeFileEntry {
                    path,
                    relative_path: relative,
                    size: metadata.len(),
                });
            } else {
                blockers.push(format!(
                    "A entrada especial `{relative}` impede confirmar uma exclusão completa."
                ));
            }
        }
    }
    files.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok((files, blockers))
}

fn find_exact_asset_copies(
    entries: &[WorktreeFileEntry],
    asset_id: &str,
    expected_size: usize,
    blockers: &mut Vec<String>,
) -> (Vec<PreparedDeletionOperation>, BTreeSet<String>) {
    let mut paths = BTreeSet::new();
    let mut operations = Vec::new();
    let mut bytes_hashed = 0u64;
    for entry in entries {
        if entry.size != expected_size as u64 {
            continue;
        }
        bytes_hashed = bytes_hashed.saturating_add(entry.size);
        if bytes_hashed > MAX_DELETION_SCAN_TEXT_BYTES {
            blockers.push("A soma de arquivos candidatos a SHA-256 excedeu o limite da varredura; nenhuma exclusão será confirmada.".into());
            break;
        }
        let before = match fs::read(&entry.path) {
            Ok(bytes) => bytes,
            Err(_) => {
                blockers.push(format!(
                    "A cópia candidata `{}` não pôde ser lida.",
                    entry.relative_path
                ));
                continue;
            }
        };
        if before.len() != expected_size {
            blockers.push(format!(
                "A cópia candidata `{}` mudou de tamanho durante a análise.",
                entry.relative_path
            ));
            continue;
        }
        if digest(&before) == asset_id {
            if !valid_relative_export_path(&entry.relative_path) {
                blockers.push(format!("A cópia `{}` está em um diretório protegido e não será removida automaticamente.", entry.relative_path));
            }
            paths.insert(entry.relative_path.to_ascii_lowercase());
            operations.push(PreparedDeletionOperation {
                relative_path: entry.relative_path.clone(),
                action: "remove-worktree-copy".into(),
                before,
                after: None,
                references: Vec::new(),
            });
        }
    }
    (operations, paths)
}

fn line_reference(
    path: &str,
    text: &str,
    byte_offset: usize,
    kind: &str,
) -> AssetDeletionReference {
    let safe_offset = byte_offset.min(text.len());
    let line = text[..safe_offset]
        .bytes()
        .filter(|byte| *byte == b'\n')
        .count()
        + 1;
    let line_text = text
        .lines()
        .nth(line - 1)
        .unwrap_or_default()
        .trim()
        .chars()
        .take(240)
        .collect();
    AssetDeletionReference {
        path: path.into(),
        line,
        kind: kind.into(),
        text: line_text,
    }
}

fn external_url_ranges(text: &str) -> Vec<(usize, usize)> {
    let lower = text.to_ascii_lowercase();
    let mut ranges = Vec::new();
    let mut cursor = 0usize;
    while cursor < lower.len() {
        let next = ["https://", "http://", "//"]
            .iter()
            .filter_map(|scheme| {
                lower[cursor..]
                    .find(scheme)
                    .map(|offset| (cursor + offset, *scheme))
            })
            .min_by_key(|(offset, _)| *offset);
        let Some((start, scheme)) = next else { break };
        let before = lower[..start].chars().next_back();
        let valid_boundary = before.is_none_or(|character| {
            !(character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '.'))
        });
        if !valid_boundary {
            cursor = start + scheme.len();
            continue;
        }
        let mut end = start + scheme.len();
        while end < lower.len() {
            let character = lower[end..].chars().next().unwrap_or_default();
            if character.is_whitespace()
                || matches!(
                    character,
                    '\'' | '"' | '`' | ')' | '}' | ']' | '>' | ',' | ';'
                )
            {
                break;
            }
            end += character.len_utf8();
        }
        if end > start {
            ranges.push((start, end));
        }
        cursor = end.max(start + scheme.len());
    }
    ranges
}

fn mask_external_urls(text: &str) -> String {
    let mut bytes = text.as_bytes().to_vec();
    for (start, end) in external_url_ranges(text) {
        for byte in &mut bytes[start..end] {
            if !matches!(*byte, b'\n' | b'\r') {
                *byte = b' ';
            }
        }
    }
    String::from_utf8(bytes).unwrap_or_else(|_| text.to_string())
}

fn is_test_fixture_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    let components = normalized.split('/').collect::<Vec<_>>();
    components.iter().any(|component| {
        matches!(
            *component,
            "test" | "tests" | "__tests__" | "fixture" | "fixtures" | "__fixtures__"
        )
    }) || normalized.rsplit('/').next().is_some_and(|name| {
        [".test.", ".spec.", ".fixture.", ".fixtures."]
            .iter()
            .any(|marker| name.contains(marker))
    })
}

fn is_explicit_asset_reference_context(text: &str, offset: usize) -> bool {
    let line_start = text[..offset.min(text.len())]
        .rfind('\n')
        .map_or(0, |index| index + 1);
    let line_end = text[offset.min(text.len())..]
        .find('\n')
        .map_or(text.len(), |index| offset.min(text.len()) + index);
    let line = text
        .get(line_start..line_end)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let local_offset = offset.saturating_sub(line_start).min(line.len());
    let prefix = &line[..local_offset];
    let markers = [
        "import ",
        "import(",
        "require(",
        "require.context",
        "new url(",
        "url(",
        "src=",
        "fetch(",
        "readfile(",
        "glob(",
        "glob.sync",
        "include_bytes!(",
    ];
    markers.iter().any(|marker| {
        prefix.rfind(marker).is_some_and(|marker_start| {
            let tail = &prefix[marker_start + marker.len()..];
            !tail.contains([')', '}', ';'])
        })
    })
}

fn assigned_filename_variables(text: &str, filename: &str) -> BTreeSet<String> {
    let lower = strip_code_comments(text).to_lowercase();
    let external_urls = external_url_ranges(&lower);
    let needle = filename.to_lowercase();
    let mut variables = BTreeSet::new();
    if needle.is_empty() {
        return variables;
    }
    for (offset, _) in lower.match_indices(&needle) {
        if external_urls
            .iter()
            .any(|(start, end)| offset < *end && offset + needle.len() > *start)
        {
            continue;
        }
        let line_start = lower[..offset].rfind('\n').map_or(0, |index| index + 1);
        let prefix = lower[line_start..offset].trim_start();
        let Some(declaration) = ["const ", "let ", "var "]
            .iter()
            .find_map(|keyword| prefix.strip_prefix(keyword))
        else {
            continue;
        };
        let identifier = declaration
            .split(|character: char| {
                !(character == '_' || character == '$' || character.is_ascii_alphanumeric())
            })
            .next()
            .unwrap_or_default();
        if is_identifier(identifier) {
            variables.insert(identifier.to_string());
        }
    }
    variables
}

fn is_test_assertion_use(text: &str, offset: usize) -> bool {
    let line_start = text[..offset.min(text.len())]
        .rfind('\n')
        .map_or(0, |index| index + 1);
    let prefix = &text[line_start..offset.min(text.len())];
    let Some(open) = prefix.rfind('(') else {
        return false;
    };
    if prefix.rfind(')').is_some_and(|close| close > open) {
        return false;
    }
    let callee = prefix[..open]
        .trim_end()
        .chars()
        .rev()
        .take_while(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '$' | '.' | '!')
        })
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    let name = callee
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches('!');
    matches!(
        name,
        "expect"
            | "assert"
            | "assert_eq"
            | "assert_ne"
            | "assert_matches"
            | "equal"
            | "strictEqual"
            | "deepEqual"
            | "toBe"
            | "toEqual"
            | "toContain"
            | "toMatch"
            | "toThrow"
            | "toBeDefined"
            | "toBeTruthy"
            | "toBeFalsy"
            | "toHaveLength"
    )
}

fn has_non_assertion_test_variable_use(text: &str, variable: &str) -> bool {
    let lower = strip_code_comments(text).to_lowercase();
    let variable = variable.to_lowercase();
    for (offset, _) in lower.match_indices(&variable) {
        let before = lower[..offset].chars().next_back();
        let after = lower[offset + variable.len()..].chars().next();
        if before.is_some_and(|character| {
            character == '_' || character == '$' || character.is_ascii_alphanumeric()
        }) || after.is_some_and(|character| {
            character == '_' || character == '$' || character.is_ascii_alphanumeric()
        }) {
            continue;
        }
        let line_start = lower[..offset].rfind('\n').map_or(0, |index| index + 1);
        let prefix = lower[line_start..offset].trim_end();
        if ["const", "let", "var"]
            .iter()
            .any(|keyword| prefix == *keyword)
        {
            continue;
        }
        if !is_test_assertion_use(&lower, offset) {
            return true;
        }
    }
    false
}

fn collect_literal_references(
    path: &str,
    text: &str,
    literals: &BTreeSet<String>,
) -> Result<Vec<AssetDeletionReference>, String> {
    let lower = strip_code_comments(text).to_lowercase();
    let external_urls = external_url_ranges(&lower);
    let test_fixture = is_test_fixture_path(path);
    let mut output = Vec::new();
    for literal in literals {
        let needle = literal.to_lowercase();
        if needle.is_empty() {
            continue;
        }
        for (offset, _) in lower.match_indices(&needle) {
            if external_urls
                .iter()
                .any(|(start, end)| offset < *end && offset + needle.len() > *start)
            {
                continue;
            }
            // Filename mentions in test fixtures are data unless used by an asset-loading expression.
            if test_fixture && !is_explicit_asset_reference_context(&lower, offset) {
                continue;
            }
            if output.len() >= MAX_DELETION_PLAN_REFERENCES {
                return Err(format!("`{path}` excede o limite de referências para a prévia; a exclusão completa foi bloqueada."));
            }
            output.push(line_reference(path, text, offset, "literal-reference"));
        }
    }
    output.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(left.line.cmp(&right.line))
            .then(left.text.cmp(&right.text))
    });
    output.dedup();
    Ok(output)
}

fn dynamic_call_arguments<'a>(text: &'a str, marker: &str) -> Vec<&'a str> {
    let lower = text.to_lowercase();
    let mut arguments = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative) = lower[cursor..].find(marker) {
        let start = cursor + relative;
        let marker_end = start + marker.len();
        cursor = marker_end;
        if code_position_is_quoted_or_commented(text, start) {
            continue;
        }
        let open = if marker.ends_with('(') {
            marker_end - 1
        } else {
            let mut index = marker_end;
            while lower
                .as_bytes()
                .get(index)
                .is_some_and(u8::is_ascii_whitespace)
            {
                index += 1;
            }
            if lower.as_bytes().get(index) != Some(&b'(') {
                continue;
            }
            index
        };
        let bytes = text.as_bytes();
        let mut depth = 0usize;
        let mut index = open;
        let mut quote = None;
        let mut escaped = false;
        let mut line_comment = false;
        let mut block_comment = false;
        while index < bytes.len() {
            let byte = bytes[index];
            if line_comment {
                if byte == b'\n' {
                    line_comment = false;
                }
                index += 1;
                continue;
            }
            if block_comment {
                if byte == b'*' && bytes.get(index + 1) == Some(&b'/') {
                    block_comment = false;
                    index += 2;
                } else {
                    index += 1;
                }
                continue;
            }
            if let Some(active_quote) = quote {
                if escaped {
                    escaped = false;
                } else if byte == b'\\' {
                    escaped = true;
                } else if byte == active_quote {
                    quote = None;
                }
                index += 1;
                continue;
            }
            if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
                line_comment = true;
                index += 2;
                continue;
            }
            if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
                block_comment = true;
                index += 2;
                continue;
            }
            if matches!(byte, b'\'' | b'"' | b'`') {
                quote = Some(byte);
                index += 1;
                continue;
            }
            if byte == b'(' {
                depth += 1;
            } else if byte == b')' {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if let Some(argument) = text.get(open + 1..index) {
                        arguments.push(argument);
                    }
                    cursor = index + 1;
                    break;
                }
            }
            index += 1;
        }
    }
    arguments
}

fn strip_code_comments(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut output = bytes.to_vec();
    let mut index = 0usize;
    let mut quote = None;
    let mut escaped = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if let Some(active_quote) = quote {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == active_quote {
                quote = None;
            }
            index += 1;
            continue;
        }
        if matches!(byte, b'\'' | b'"' | b'`') {
            quote = Some(byte);
            index += 1;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            output[index] = b' ';
            output[index + 1] = b' ';
            index += 2;
            while index < bytes.len() && bytes[index] != b'\n' {
                output[index] = b' ';
                index += 1;
            }
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            output[index] = b' ';
            output[index + 1] = b' ';
            index += 2;
            while index < bytes.len() {
                if bytes[index] == b'*' && bytes.get(index + 1) == Some(&b'/') {
                    output[index] = b' ';
                    output[index + 1] = b' ';
                    index += 2;
                    break;
                }
                if bytes[index] != b'\n' && bytes[index] != b'\r' {
                    output[index] = b' ';
                }
                index += 1;
            }
            continue;
        }
        index += 1;
    }
    String::from_utf8(output).unwrap_or_else(|_| text.to_string())
}

fn dynamic_argument_literals(arguments: &str) -> Vec<String> {
    let bytes = arguments.as_bytes();
    let mut literals = Vec::new();
    let mut index = 0usize;
    while index < bytes.len() {
        if !matches!(bytes[index], b'\'' | b'"' | b'`') {
            index += 1;
            continue;
        }
        let quote = bytes[index];
        let start = index + 1;
        index += 1;
        let mut escaped = false;
        while index < bytes.len() {
            if escaped {
                escaped = false;
            } else if bytes[index] == b'\\' {
                escaped = true;
            } else if bytes[index] == quote {
                break;
            }
            index += 1;
        }
        if let Some(literal) = arguments.get(start..index) {
            literals.push(literal.to_string());
        }
        index = (index + 1).min(bytes.len());
    }
    literals
}

fn dynamic_path_pattern(source_path: &str, literal: &str) -> Option<String> {
    let value = literal.replace('\\', "/");
    if value.starts_with("data:")
        || value.starts_with("http:")
        || value.starts_with("https:")
        || value.starts_with("//")
    {
        return None;
    }
    let value = value.split(['?', '#']).next().unwrap_or(&value);
    let value = value
        .split("${")
        .next()
        .unwrap_or(value)
        .trim_end_matches('/');
    if value.is_empty() {
        return None;
    }
    let resolved = if value.starts_with('/') {
        value.trim_start_matches('/').to_string()
    } else {
        Path::new(source_path)
            .parent()
            .unwrap_or_else(|| Path::new(""))
            .join(value)
            .to_string_lossy()
            .replace('\\', "/")
    };
    normalize_asset_path(&resolved)
}

fn glob_path_matches(pattern: &str, candidate: &str) -> bool {
    fn matches_from(
        pattern: &[u8],
        value: &[u8],
        p: usize,
        v: usize,
        memo: &mut [Vec<Option<bool>>],
    ) -> bool {
        if let Some(result) = memo[p][v] {
            return result;
        }
        let result = if p == pattern.len() {
            v == value.len()
        } else if pattern[p] == b'*' {
            let double = pattern.get(p + 1) == Some(&b'*');
            let next = p + if double { 2 } else { 1 };
            matches_from(pattern, value, next, v, memo)
                || (v < value.len()
                    && (double || value[v] != b'/')
                    && matches_from(pattern, value, p, v + 1, memo))
        } else if pattern[p] == b'?' {
            v < value.len() && value[v] != b'/' && matches_from(pattern, value, p + 1, v + 1, memo)
        } else {
            v < value.len()
                && pattern[p] == value[v]
                && matches_from(pattern, value, p + 1, v + 1, memo)
        };
        memo[p][v] = Some(result);
        result
    }
    let pattern = pattern.to_lowercase().replace('\\', "/");
    let value = candidate.to_lowercase().replace('\\', "/");
    let pattern = pattern.trim_start_matches("./");
    let mut memo = vec![vec![None; value.len() + 1]; pattern.len() + 1];
    matches_from(pattern.as_bytes(), value.as_bytes(), 0, 0, &mut memo)
}

fn candidate_path_relative_to_source(source_path: &str, candidate_path: &str) -> Option<String> {
    let source_parent = Path::new(source_path)
        .parent()
        .unwrap_or_else(|| Path::new(""));
    let absolute_candidate = Path::new(candidate_path);
    let source_components = source_parent
        .components()
        .map(|component| component.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect::<Vec<_>>();
    let candidate_components = absolute_candidate
        .components()
        .map(|component| component.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect::<Vec<_>>();
    let mut common = 0usize;
    while common < source_components.len()
        && common < candidate_components.len()
        && source_components[common] == candidate_components[common]
    {
        common += 1;
    }
    let mut relative = vec!["..".to_string(); source_components.len() - common];
    relative.extend(candidate_components[common..].iter().cloned());
    Some(relative.join("/"))
}

fn has_possible_dynamic_asset_reference(
    source_path: &str,
    text: &str,
    candidate_paths: &BTreeSet<String>,
    filename: &str,
) -> bool {
    let lower_filename = filename.to_lowercase();
    if is_test_fixture_path(source_path)
        && assigned_filename_variables(text, filename)
            .iter()
            .any(|variable| has_non_assertion_test_variable_use(text, variable))
    {
        return true;
    }
    let markers = [
        "import.meta.glob",
        "import(",
        "require(",
        "require.context",
        "new url(",
        "glob.sync",
        "fetch(",
        "readfile(",
    ];
    for marker in markers {
        for arguments in dynamic_call_arguments(text, marker) {
            let arguments = strip_code_comments(arguments);
            let lower_arguments = mask_external_urls(&arguments)
                .to_lowercase()
                .replace('\\', "/");
            if !lower_filename.is_empty() && lower_arguments.contains(&lower_filename) {
                return true;
            }
            let literals = dynamic_argument_literals(&arguments);
            for candidate in candidate_paths {
                let Some(relative_candidate) =
                    candidate_path_relative_to_source(source_path, candidate)
                else {
                    continue;
                };
                let public_candidate = candidate.strip_prefix("public/").unwrap_or(candidate);
                let relative_public_candidate = relative_candidate
                    .strip_prefix("../public/")
                    .unwrap_or(&relative_candidate);
                let candidates = [
                    candidate.as_str(),
                    relative_candidate.as_str(),
                    public_candidate,
                    relative_public_candidate,
                ];
                for literal in &literals {
                    let Some(pattern) = dynamic_path_pattern(source_path, literal) else {
                        continue;
                    };
                    if candidates
                        .iter()
                        .any(|candidate| glob_path_matches(&pattern, candidate))
                    {
                        return true;
                    }
                    let prefix = pattern.trim_end_matches('/');
                    let dynamic_suffix =
                        matches!(marker, "import.meta.glob" | "glob.sync" | "require.context")
                            || arguments.contains('+')
                            || arguments.contains("${")
                            || lower_arguments.contains("glob")
                            || lower_arguments.contains("context")
                            || lower_arguments.contains("readdir")
                            || lower_arguments.contains("readfilesync")
                            || lower_arguments.contains("join(")
                            || lower_arguments.contains("resolve(");
                    if dynamic_suffix
                        && candidates
                            .iter()
                            .any(|candidate| candidate.starts_with(&format!("{prefix}/")))
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn is_supported_image_markup_source(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "html" | "htm" | "tsx" | "jsx" | "vue" | "svelte" | "astro" | "mdx"
    )
}

fn is_identifier(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first == '_' || first == '$' || first.is_ascii_alphabetic())
        && chars.all(|character| {
            character == '_' || character == '$' || character.is_ascii_alphanumeric()
        })
}

fn contains_identifier(text: &str, identifier: &str) -> bool {
    if identifier.is_empty() {
        return false;
    }
    text.match_indices(identifier).any(|(offset, _)| {
        let before = text[..offset].chars().next_back();
        let after = text[offset + identifier.len()..].chars().next();
        !before.is_some_and(|character| {
            character == '_' || character == '$' || character.is_ascii_alphanumeric()
        }) && !after.is_some_and(|character| {
            character == '_' || character == '$' || character.is_ascii_alphanumeric()
        })
    })
}

fn code_position_is_quoted_or_commented(text: &str, target: usize) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0usize;
    let mut quote = None;
    let mut escaped = false;
    let mut line_comment = false;
    let mut block_comment = false;
    while index < target.min(bytes.len()) {
        let byte = bytes[index];
        if line_comment {
            if byte == b'\n' {
                line_comment = false;
            }
            index += 1;
            continue;
        }
        if block_comment {
            if byte == b'*' && bytes.get(index + 1) == Some(&b'/') {
                block_comment = false;
                index += 2;
            } else {
                index += 1;
            }
            continue;
        }
        if let Some(active_quote) = quote {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == active_quote {
                quote = None;
            }
            index += 1;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            line_comment = true;
            index += 2;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            block_comment = true;
            index += 2;
            continue;
        }
        if matches!(byte, b'\'' | b'"' | b'`') {
            quote = Some(byte);
        }
        index += 1;
    }
    quote.is_some() || line_comment || block_comment
}

fn jsx_img_tag_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut index = start + 4;
    let mut quote = None;
    let mut escaped = false;
    let mut braces = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        if let Some(active_quote) = quote {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == active_quote {
                quote = None;
            }
            index += 1;
            continue;
        }
        if matches!(byte, b'\'' | b'"' | b'`') {
            quote = Some(byte);
            index += 1;
            continue;
        }
        if byte == b'{' {
            braces += 1;
            index += 1;
            continue;
        }
        if byte == b'}' {
            braces = braces.saturating_sub(1);
            index += 1;
            continue;
        }
        if byte == b'>' && braces == 0 {
            return Some(index + 1);
        }
        index += 1;
    }
    None
}

fn find_jsx_attribute_value<'a>(tag: &'a str, attribute_name: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    let mut index = 4usize;
    while index < bytes.len() {
        while index < bytes.len()
            && (bytes[index].is_ascii_whitespace() || bytes[index] == b'/' || bytes[index] == b'>')
        {
            index += 1;
        }
        let name_start = index;
        while index < bytes.len()
            && (bytes[index].is_ascii_alphanumeric()
                || bytes[index] == b'-'
                || bytes[index] == b'_')
        {
            index += 1;
        }
        if name_start == index {
            index += 1;
            continue;
        }
        let name = &tag[name_start..index];
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if bytes.get(index) != Some(&b'=') {
            continue;
        }
        index += 1;
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        let value_start = index;
        if bytes.get(index) == Some(&b'{') {
            let mut depth = 1usize;
            let mut quote = None;
            let mut escaped = false;
            index += 1;
            while index < bytes.len() && depth > 0 {
                let byte = bytes[index];
                if let Some(active_quote) = quote {
                    if escaped {
                        escaped = false;
                    } else if byte == b'\\' {
                        escaped = true;
                    } else if byte == active_quote {
                        quote = None;
                    }
                } else if matches!(byte, b'\'' | b'"' | b'`') {
                    quote = Some(byte);
                } else if byte == b'{' {
                    depth += 1;
                } else if byte == b'}' {
                    depth -= 1;
                }
                index += 1;
            }
        } else if matches!(bytes.get(index), Some(b'\'' | b'"')) {
            let delimiter = bytes[index];
            index += 1;
            while index < bytes.len() && bytes[index] != delimiter {
                if bytes[index] == b'\\' {
                    index += 1;
                }
                index += 1;
            }
            if index < bytes.len() {
                index += 1;
            }
        } else {
            while index < bytes.len() && !bytes[index].is_ascii_whitespace() && bytes[index] != b'>'
            {
                index += 1;
            }
        }
        if name == attribute_name {
            return tag.get(value_start..index);
        }
    }
    None
}

fn quoted_value(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    let body = trimmed
        .strip_prefix('{')
        .and_then(|value| value.strip_suffix('}'))
        .unwrap_or(trimmed)
        .trim();
    if body.len() < 2 {
        return None;
    }
    let quote = body.as_bytes()[0];
    (matches!(quote, b'\'' | b'"') && body.as_bytes().last() == Some(&quote))
        .then(|| &body[1..body.len() - 1])
}

fn rewrite_source_image_references(
    text: &str,
    relative_path: &str,
    candidate_paths: &BTreeSet<String>,
    stale_paths: &BTreeSet<String>,
) -> Result<(String, Vec<AssetDeletionReference>), String> {
    if !is_supported_image_markup_source(relative_path) {
        return Err("A referência está em código/configuração não suportado; a exclusão foi bloqueada para evitar deixar imports ou usages quebrados.".into());
    }
    let mut replacements = Vec::<(usize, usize)>::new();
    let mut references = Vec::new();
    let mut aliases = BTreeSet::new();
    let mut line_start = 0usize;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("import ") {
            if let Some(from_at) = trimmed.find(" from ") {
                let binding = trimmed["import ".len()..from_at].trim();
                let suffix = trimmed[from_at + " from ".len()..].trim();
                let quote = suffix.as_bytes().first().copied();
                let specifier = quote.and_then(|quote| {
                    matches!(quote, b'\'' | b'"')
                        .then(|| {
                            suffix[1..]
                                .find(quote as char)
                                .map(|end| &suffix[1..1 + end])
                        })
                        .flatten()
                });
                let trailing_valid = specifier.is_some_and(|specifier| {
                    let after = &suffix[specifier.len() + 2..];
                    after.trim().trim_end_matches(';').trim().is_empty()
                });
                if let Some(specifier) = specifier.filter(|_| trailing_valid) {
                    let stale = url_references_asset(
                        specifier,
                        relative_path,
                        &BTreeSet::new(),
                        stale_paths,
                    );
                    if stale {
                        return Err(format!("Import em `{relative_path}` aponta para uma exportação cujo conteúdo mudou; nenhuma exclusão será feita."));
                    }
                    if url_references_asset(specifier, relative_path, candidate_paths, stale_paths)
                    {
                        if !is_identifier(binding) {
                            return Err(format!("O import da imagem em `{relative_path}` usa binding combinado não suportado; nenhuma exclusão será feita."));
                        }
                        if code_position_is_quoted_or_commented(
                            text,
                            line_start + line.find(trimmed).unwrap_or(0),
                        ) {
                            return Err(format!("O import encontrado em `{relative_path}` está em um contexto textual ambíguo."));
                        }
                        if !aliases.insert(binding.to_string()) {
                            return Err(format!("O import `{binding}` aparece mais de uma vez em `{relative_path}`."));
                        }
                        let end = line_start + line.len();
                        replacements.push((line_start, end));
                        let offset = line_start + line.find(trimmed).unwrap_or(0);
                        references.push(line_reference(
                            relative_path,
                            text,
                            offset,
                            "static-image-import",
                        ));
                    }
                }
            }
        }
        line_start += line.len();
    }

    let mut cursor = 0usize;
    while let Some(relative_start) = text[cursor..].find("<img") {
        let start = cursor + relative_start;
        let boundary = text.as_bytes().get(start + 4).copied();
        if !boundary.is_some_and(|byte| byte.is_ascii_whitespace() || byte == b'/' || byte == b'>')
            || code_position_is_quoted_or_commented(text, start)
        {
            cursor = start + 4;
            continue;
        }
        let end = jsx_img_tag_end(text, start).ok_or_else(|| {
            format!("Uma tag img em `{relative_path}` não pôde ser delimitada com segurança.")
        })?;
        let tag = &text[start..end];
        let Some(src) = find_jsx_attribute_value(tag, "src") else {
            cursor = end;
            continue;
        };
        let raw_src = quoted_value(src);
        let src_path = raw_src.is_some_and(|path| {
            url_references_asset(path, relative_path, candidate_paths, stale_paths)
        });
        let stale_src = raw_src.is_some_and(|path| {
            url_references_asset(path, relative_path, &BTreeSet::new(), stale_paths)
        });
        if stale_src {
            return Err(format!("Uma tag img em `{relative_path}` aponta para uma exportação obsoleta; nenhuma exclusão será feita."));
        }
        let expression = src
            .trim()
            .strip_prefix('{')
            .and_then(|value| value.strip_suffix('}'))
            .map(str::trim);
        let alias_src = expression.is_some_and(|value| aliases.contains(value));
        if src_path || alias_src {
            let line = text[..start].bytes().filter(|byte| *byte == b'\n').count() + 1;
            let line_text = text
                .lines()
                .nth(line - 1)
                .unwrap_or_default()
                .trim()
                .chars()
                .take(240)
                .collect();
            replacements.push((start, end));
            references.push(AssetDeletionReference {
                path: relative_path.into(),
                line,
                kind: "image-element-src".into(),
                text: line_text,
            });
            cursor = end;
        } else {
            cursor = end;
        }
    }

    replacements.sort_unstable();
    if replacements.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err(format!("As referências de imagem em `{relative_path}` se sobrepõem; nenhuma exclusão será feita."));
    }
    let mut output = text.to_string();
    for (start, end) in replacements.into_iter().rev() {
        output.replace_range(start..end, "");
    }
    for alias in &aliases {
        if contains_identifier(&output, alias) {
            return Err(format!("O import `{alias}` tem outros usos em `{relative_path}`; a exclusão completa não pode ser comprovada."));
        }
    }
    if output == text {
        return Err(format!("A referência em `{relative_path}` não corresponde a um import/img estático removível com segurança."));
    }
    references.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(left.line.cmp(&right.line))
            .then(left.kind.cmp(&right.kind))
    });
    references.dedup();
    Ok((output, references))
}

fn canonical_export_path(
    worktree_root: &Path,
    export: &AssetExportRecord,
) -> Result<Option<String>, String> {
    let export_root = PathBuf::from(&export.worktree_path).canonicalize();
    let Ok(export_root) = export_root else {
        return Ok(None);
    };
    let root = worktree_root
        .canonicalize()
        .map_err(|_| "A worktree ativa não pôde ser normalizada.".to_string())?;
    if !export_root.starts_with(&root) {
        return Ok(None);
    }
    let base = match PathBuf::from(&export.base_directory).canonicalize() {
        Ok(base) if base.starts_with(&root) => base,
        _ => {
            return Err(
                "Um registro de exportação aponta para uma base fora da worktree ativa.".into(),
            )
        }
    };
    let target = base.join(
        export
            .relative_path
            .replace('/', std::path::MAIN_SEPARATOR_STR),
    );
    let relative = match target.strip_prefix(&root) {
        Ok(relative) => relative.to_string_lossy().replace('\\', "/"),
        Err(_) => return Err("Um registro de exportação sai da worktree ativa.".into()),
    };
    Ok(Some(relative))
}

fn regular_file_bytes(path: &Path, maximum_bytes: u64, label: &str) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| format!("{label} não está disponível para a exclusão."))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > maximum_bytes {
        return Err(format!(
            "{label} não é um arquivo regular ou excede o limite seguro."
        ));
    }
    fs::read(path).map_err(|_| format!("Não foi possível ler {label} para a exclusão."))
}

fn plan_token(
    asset_id: &str,
    worktree_path: &str,
    manifest_before: &[u8],
    blob_before: &[u8],
    operations: &[PreparedDeletionOperation],
) -> Result<String, String> {
    let operations = operations
        .iter()
        .map(|operation| {
            (
                operation.relative_path.as_str(),
                operation.action.as_str(),
                digest(&operation.before),
                operation.after.as_ref().map(|bytes| digest(bytes)),
                operation.references.clone(),
            )
        })
        .collect::<Vec<_>>();
    let token_source = serde_json::to_vec(&(
        asset_id,
        worktree_path,
        digest(manifest_before),
        digest(blob_before),
        operations,
    ))
    .map_err(|_| "Não foi possível criar a impressão do plano de exclusão.".to_string())?;
    Ok(digest(&token_source))
}

fn worktree_scan_text_files(
    root: &Path,
    entries: &[WorktreeFileEntry],
    asset_filename: &str,
    candidate_paths: &BTreeSet<String>,
    stale_paths: &BTreeSet<String>,
    literals: &BTreeSet<String>,
    blockers: &mut Vec<String>,
) -> (Vec<PreparedDeletionOperation>, Vec<AssetDeletionReference>) {
    let mut operations = Vec::new();
    let mut references = Vec::new();
    let mut scanned_bytes = 0u64;
    for entry in entries {
        if !is_text_source(&entry.relative_path) {
            continue;
        }
        if entry.size > MAX_DELETION_TEXT_FILE_BYTES {
            blockers.push(format!("O arquivo textual `{}` excede o limite de leitura completa e pode conter referências não encontradas.", entry.relative_path));
            continue;
        }
        scanned_bytes = scanned_bytes.saturating_add(entry.size);
        if scanned_bytes > MAX_DELETION_SCAN_TEXT_BYTES {
            blockers.push(format!("A varredura textual excedeu {} MiB; não é possível confirmar todas as referências.", MAX_DELETION_SCAN_TEXT_BYTES / (1024 * 1024)));
            break;
        }
        let before = match fs::read(&entry.path) {
            Ok(bytes) => bytes,
            Err(_) => {
                blockers.push(format!(
                    "O arquivo `{}` não pôde ser lido; a exclusão foi bloqueada.",
                    entry.relative_path
                ));
                continue;
            }
        };
        if before.len() as u64 != entry.size {
            blockers.push(format!(
                "O arquivo `{}` mudou durante a varredura; atualize o plano.",
                entry.relative_path
            ));
            continue;
        }
        let text = match String::from_utf8(before.clone()) {
            Ok(text) => text,
            Err(_) => {
                blockers.push(format!("O arquivo `{}` parece textual, mas não é UTF-8 válido; a exclusão foi bloqueada.", entry.relative_path));
                continue;
            }
        };
        if has_possible_dynamic_asset_reference(
            &entry.relative_path,
            &text,
            candidate_paths,
            asset_filename,
        ) {
            blockers.push(format!("`{}` usa carregamento dinâmico de assets no contexto da imagem; não é possível provar todas as referências estáticas.", entry.relative_path));
        }
        let matches = match collect_literal_references(&entry.relative_path, &text, literals) {
            Ok(matches) => matches,
            Err(reason) => {
                blockers.push(reason);
                continue;
            }
        };
        if matches.is_empty() {
            continue;
        }
        let rewrite = if is_css_source(&entry.relative_path) {
            rewrite_css_asset_urls(&text, &entry.relative_path, candidate_paths, stale_paths)
                .map(|(after, references)| (after, references, "edit-css"))
        } else {
            rewrite_source_image_references(
                &text,
                &entry.relative_path,
                candidate_paths,
                stale_paths,
            )
            .map(|(after, references)| (after, references, "edit-source"))
        };
        match rewrite {
            Ok((after_text, source_references, action)) => {
                references.extend(source_references.clone());
                if references.len() > MAX_DELETION_PLAN_REFERENCES {
                    references.truncate(MAX_DELETION_PLAN_REFERENCES);
                    blockers.push(format!("A worktree excede o limite de {} referências listáveis; a exclusão foi bloqueada.", MAX_DELETION_PLAN_REFERENCES));
                    break;
                }
                if after_text == text {
                    references.extend(matches.clone());
                    if references.len() > MAX_DELETION_PLAN_REFERENCES {
                        references.truncate(MAX_DELETION_PLAN_REFERENCES);
                        blockers.push(format!("A worktree excede o limite de {} referências listáveis; a exclusão foi bloqueada.", MAX_DELETION_PLAN_REFERENCES));
                        break;
                    }
                    blockers.push(format!("`{}` contém referências ao asset fora de uma transformação estática suportada; a exclusão foi bloqueada.", entry.relative_path));
                    continue;
                }
                if !collect_literal_references(&entry.relative_path, &after_text, literals)
                    .map_or(true, |matches| matches.is_empty())
                {
                    blockers.push(format!(
                        "A edição proposta para `{}` deixaria referências textuais ao asset.",
                        entry.relative_path
                    ));
                    continue;
                }
                if !valid_relative_export_path(&entry.relative_path) {
                    blockers.push(format!("A referência CSS em `{}` está em um caminho protegido; a exclusão foi bloqueada.", entry.relative_path));
                    continue;
                }
                let after = after_text.into_bytes();
                operations.push(PreparedDeletionOperation {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    before: before.clone(),
                    after: Some(after),
                    references: source_references,
                });
            }
            Err(reason) => {
                references.extend(matches);
                if references.len() > MAX_DELETION_PLAN_REFERENCES {
                    references.truncate(MAX_DELETION_PLAN_REFERENCES);
                    blockers.push(format!("A worktree excede o limite de {} referências listáveis; a exclusão foi bloqueada.", MAX_DELETION_PLAN_REFERENCES));
                    break;
                }
                blockers.push(format!(
                    "`{}` não pode ser alterado integralmente com segurança: {reason}",
                    entry.relative_path
                ));
            }
        }
    }
    let _ = root;
    (operations, references)
}

fn build_asset_deletion_plan<R: tauri::Runtime>(
    app: &AppHandle<R>,
    asset_directory: &str,
    requested_worktree_directory: &str,
    asset_id: &str,
) -> Result<PreparedAssetDeletion, String> {
    if !valid_hash(asset_id) {
        return Err("O assetId/SHA-256 selecionado é inválido.".into());
    }
    let validated_library = super::project_environment::validate_asset_library_directory(
        requested_worktree_directory,
        asset_directory,
    )?;
    let (_, project_id) = asset_scope_for_project(validated_library.clone())?;
    let (active_worktree_path, project_directory) =
        super::project_environment::project_worktree_or_plain_directory(
            requested_worktree_directory,
        )?;
    let worktree_root = PathBuf::from(active_worktree_path)
        .canonicalize()
        .map_err(|_| "A worktree ativa não pôde ser normalizada.".to_string())?;
    let base_directory = PathBuf::from(project_directory)
        .canonicalize()
        .map_err(|_| "O diretório base do projeto não pôde ser normalizado.".to_string())?;
    if !base_directory.starts_with(&worktree_root) {
        return Err("O diretório base do projeto não pertence à worktree ativa.".into());
    }
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let scope = scope_directory(&local, "project", &project_id, false)?
        .ok_or("A biblioteca de Assets do Projeto não está disponível.")?;
    recover_pending_deletions(&scope, &worktree_root)?;
    let mut manifest = load_manifest(&scope, "project", &project_id)?;
    let record = manifest
        .assets
        .iter()
        .find(|asset| asset.asset_id == asset_id && asset.available)
        .cloned()
        .ok_or("O asset selecionado não está disponível na biblioteca atual.")?;
    if !record.mime.starts_with("image/")
        || record.sha256 != asset_id
        || record.asset_id != asset_id
    {
        return Err("A exclusão automática completa aceita somente o asset de imagem validado pelo SHA-256 selecionado.".into());
    }
    let blob_path = asset_file_path(&scope, asset_id)?;
    let blob_before = regular_file_bytes(
        &blob_path,
        MAX_IMAGE_ASSET_BYTES,
        "O original na biblioteca",
    )?;
    if blob_before.len() != record.size || digest(&blob_before) != asset_id {
        return Err("O original na biblioteca não corresponde ao assetId/SHA-256; nenhuma exclusão será preparada.".into());
    }
    let manifest_file = manifest_path(&scope);
    let manifest_before = regular_file_bytes(
        &manifest_file,
        MAX_MANIFEST_BYTES,
        "O manifesto da biblioteca",
    )?;
    let manifest_after_record_count = manifest.assets.len();
    manifest.assets.retain(|asset| asset.asset_id != asset_id);
    if manifest.assets.len() + 1 != manifest_after_record_count {
        return Err("O registro do asset mudou durante a preparação do plano.".into());
    }
    let manifest_after = serde_json::to_vec(&manifest).map_err(|_| {
        "Não foi possível preparar o manifesto sem o asset selecionado.".to_string()
    })?;

    let (entries, mut blockers) = scan_worktree_files(&worktree_root)?;
    let (mut copy_operations, copy_paths) =
        find_exact_asset_copies(&entries, asset_id, record.size, &mut blockers);

    let mut notes = vec![
        "Vínculos de mensagens/sessões OpenCode são preservados; a exclusão remove o registro e o blob da biblioteca, não edita o histórico de conversas.".into(),
        "A análise considera arquivos-fonte e recursos do projeto; dependências, builds, caches, diretórios temporários/gerados e arquivos de log/mapa/lock são ignorados.".into(),
    ];
    let mut stale_export_paths = BTreeSet::new();
    let mut all_export_paths = BTreeSet::new();
    for export in &record.exports {
        let Some(relative) = canonical_export_path(&worktree_root, export)? else {
            notes.push(format!(
                "Exportação registrada fora da worktree ativa foi preservada: {}.",
                export.relative_path
            ));
            continue;
        };
        let lower = relative.to_ascii_lowercase();
        all_export_paths.insert(lower.clone());
        let exported_file = worktree_root.join(&relative);
        match fs::symlink_metadata(&exported_file) {
            Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                let content = fs::read(&exported_file).map_err(|_| {
                    format!("A exportação registrada `{relative}` não pôde ser verificada.")
                })?;
                if digest(&content) != asset_id {
                    stale_export_paths.insert(lower);
                    notes.push(format!("Exportação registrada `{relative}` agora contém bytes diferentes e será preservada."));
                }
            }
            Ok(_) => {
                blockers.push(format!("A exportação registrada `{relative}` não é um arquivo regular; não é possível confirmar a limpeza."));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => notes.push(format!(
                "Exportação registrada `{relative}` já não existe na worktree."
            )),
            Err(_) => blockers.push(format!(
                "A exportação registrada `{relative}` não pôde ser inspecionada."
            )),
        }
    }

    let mut target_literals = BTreeSet::new();
    target_literals.insert(asset_id.to_ascii_lowercase());
    target_literals.insert(record.filename.to_lowercase());
    target_literals.extend(copy_paths.iter().cloned());
    target_literals.extend(all_export_paths.iter().cloned());
    let mut css_candidate_paths = copy_paths.clone();
    css_candidate_paths.extend(
        all_export_paths
            .iter()
            .filter(|path| !stale_export_paths.contains(*path))
            .cloned(),
    );
    let (mut reference_operations, references) = worktree_scan_text_files(
        &worktree_root,
        &entries,
        &record.filename,
        &css_candidate_paths,
        &stale_export_paths,
        &target_literals,
        &mut blockers,
    );

    for operation in &copy_operations {
        if stale_export_paths.contains(&operation.relative_path.to_ascii_lowercase()) {
            blockers.push(format!("A cópia `{}` está marcada em exportação obsoleta; não será removida sem resolver a origem conflitante.", operation.relative_path));
        }
    }
    copy_operations.append(&mut reference_operations);
    copy_operations.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    if copy_operations.len() + 1 > MAX_DELETION_PLAN_FILES {
        blockers.push(format!(
            "O plano excede o limite de {MAX_DELETION_PLAN_FILES} arquivos; nada será alterado."
        ));
    }
    let total_transaction_bytes = copy_operations
        .iter()
        .map(|operation| {
            operation.before.len() as u64
                + operation
                    .after
                    .as_ref()
                    .map_or(0, |bytes| bytes.len() as u64)
        })
        .sum::<u64>()
        .saturating_add(manifest_before.len() as u64 + blob_before.len() as u64);
    if total_transaction_bytes > MAX_DELETION_TRANSACTION_BYTES {
        blockers.push(
            "O plano excede o limite seguro de dados para rollback; nada será alterado.".into(),
        );
    }
    blockers.sort();
    blockers.dedup();
    notes.sort();
    notes.dedup();

    let mut public_files = vec![AssetDeletionFile {
        path: format!("Assets do Projeto/{}/{}.blob", project_id, asset_id),
        action: "remove-library-original".into(),
        sha256_before: asset_id.into(),
        sha256_after: None,
        size: record.size as u64,
        reference_count: 0,
    }];
    for operation in &copy_operations {
        public_files.push(AssetDeletionFile {
            path: operation.relative_path.clone(),
            action: operation.action.clone(),
            sha256_before: digest(&operation.before),
            sha256_after: operation.after.as_ref().map(|bytes| digest(bytes)),
            size: operation.before.len() as u64,
            reference_count: operation.references.len(),
        });
    }
    public_files.sort_by(|left, right| left.path.cmp(&right.path));
    let mut references = references;
    references.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(left.line.cmp(&right.line))
            .then(left.kind.cmp(&right.kind))
    });
    references.dedup();
    let worktree_path = worktree_root.to_string_lossy().into_owned();
    let token = plan_token(
        asset_id,
        &worktree_path,
        &manifest_before,
        &blob_before,
        &copy_operations,
    )?;
    let public = ProjectAssetDeletionPlan {
        plan_token: token,
        asset_id: asset_id.into(),
        filename: record.filename.clone(),
        sha256: record.sha256.clone(),
        worktree_path,
        historical_reference_count: record.references.len(),
        files: public_files,
        references,
        blockers: blockers.clone(),
        notes,
        can_execute: blockers.is_empty(),
    };
    Ok(PreparedAssetDeletion {
        public,
        worktree_root,
        scope_directory: scope,
        manifest_before,
        manifest_after,
        blob_before,
        operations: copy_operations,
    })
}

fn restore_transaction_on_error(
    scope: &Path,
    directory: &Path,
    journal: &DeletionJournal,
    worktree_root: &Path,
    reason: String,
) -> String {
    match restore_deletion_transaction(scope, directory, journal, worktree_root) {
        Ok(()) => format!("{reason} A transação foi revertida e os arquivos originais foram restaurados."),
        Err(rollback_error) => format!("{reason} O rollback não pôde ser concluído: {rollback_error} Os backups permanecem em {}.", directory.display()),
    }
}

fn execute_prepared_deletion(
    prepared: PreparedAssetDeletion,
    requested_token: &str,
) -> Result<ProjectAssetDeletionResult, String> {
    if !prepared.public.can_execute {
        return Err(format!(
            "A exclusão completa foi bloqueada pela análise: {}",
            prepared.public.blockers.join(" ")
        ));
    }
    if prepared.public.plan_token != requested_token {
        return Err("A worktree, o asset ou as referências mudaram desde a prévia. Nenhum arquivo foi alterado; gere um novo plano.".into());
    }
    let canonical_root = prepared
        .worktree_root
        .canonicalize()
        .map_err(|_| "A worktree ativa mudou após a confirmação.".to_string())?;
    let manifest_path = manifest_path(&prepared.scope_directory);
    let blob_path = asset_file_path(&prepared.scope_directory, &prepared.public.asset_id)?;
    if digest(&regular_file_bytes(
        &manifest_path,
        MAX_MANIFEST_BYTES,
        "O manifesto da biblioteca",
    )?) != digest(&prepared.manifest_before)
        || digest(&regular_file_bytes(
            &blob_path,
            MAX_IMAGE_ASSET_BYTES,
            "O original da biblioteca",
        )?) != prepared.public.sha256
    {
        return Err("O manifesto ou o original da biblioteca mudou após a prévia. Nenhum arquivo foi alterado; gere um novo plano.".into());
    }
    for operation in &prepared.operations {
        let path = safe_worktree_file(&canonical_root, &operation.relative_path, false)?;
        let bytes = regular_file_bytes(
            &path,
            MAX_DELETION_SCAN_TEXT_BYTES,
            &format!("{}", operation.relative_path),
        )?;
        if digest(&bytes) != digest(&operation.before) {
            return Err(format!(
                "`{}` mudou após a prévia. Nenhum arquivo foi alterado; gere um novo plano.",
                operation.relative_path
            ));
        }
    }

    let transaction_root = deletion_transaction_root(&prepared.scope_directory)?;
    let (transaction_directory, mut journal) = create_deletion_transaction(&prepared)?;
    let operation = (|| -> Result<(), String> {
        for item in prepared
            .operations
            .iter()
            .filter(|item| item.action != "remove-worktree-copy")
        {
            apply_deletion_operation(&canonical_root, item)?;
        }
        for item in prepared
            .operations
            .iter()
            .filter(|item| item.action == "remove-worktree-copy")
        {
            apply_deletion_operation(&canonical_root, item)?;
        }

        let remaining = build_asset_deletion_plan_from_context(
            &canonical_root,
            &prepared.scope_directory,
            &prepared.public.asset_id,
        )?;
        if !remaining.public.blockers.is_empty()
            || !remaining.operations.is_empty()
            || !remaining.public.references.is_empty()
        {
            return Err("A verificação final encontrou cópias ou referências novas; nenhuma alteração será considerada concluída.".into());
        }
        if digest(&regular_file_bytes(
            &manifest_path,
            MAX_MANIFEST_BYTES,
            "O manifesto da biblioteca",
        )?) != journal.manifest_before_sha256
            || digest(&regular_file_bytes(
                &blob_path,
                MAX_IMAGE_ASSET_BYTES,
                "O original da biblioteca",
            )?) != journal.blob_before_sha256
        {
            return Err(
                "A biblioteca mudou durante a limpeza; o asset não será removido do índice.".into(),
            );
        }
        write_replacement_file(&manifest_path, &prepared.manifest_after)?;
        fs::remove_file(&blob_path).map_err(|_| {
            "O original da biblioteca não pôde ser removido após a limpeza verificada.".to_string()
        })?;
        if read_current_sha(&blob_path)?.is_some()
            || read_current_sha(&manifest_path)?.as_deref()
                != Some(journal.manifest_after_sha256.as_str())
        {
            return Err(
                "A exclusão final da biblioteca não passou na verificação pós-gravação.".into(),
            );
        }
        journal.state = "committed".into();
        write_deletion_journal(&transaction_directory, &journal)?;
        Ok(())
    })();

    if let Err(reason) = operation {
        let message = restore_transaction_on_error(
            &prepared.scope_directory,
            &transaction_directory,
            &journal,
            &canonical_root,
            reason,
        );
        return Err(message);
    }
    let recovery_cleanup_pending = fs::remove_dir_all(&transaction_directory).is_err();
    let _ = fs::remove_dir(&transaction_root);
    let mut removed_files = prepared
        .operations
        .iter()
        .filter(|item| item.action == "remove-worktree-copy")
        .map(|item| item.relative_path.clone())
        .collect::<Vec<_>>();
    removed_files.push(format!(
        "Assets do Projeto/{}.blob",
        prepared.public.asset_id
    ));
    removed_files.sort();
    let edited_files = prepared
        .operations
        .iter()
        .filter(|item| item.action != "remove-worktree-copy")
        .map(|item| item.relative_path.clone())
        .collect::<Vec<_>>();
    Ok(ProjectAssetDeletionResult {
        asset_id: prepared.public.asset_id.clone(),
        sha256: prepared.public.sha256.clone(),
        removed_files,
        edited_files,
        worktree_path: prepared.public.worktree_path.clone(),
        recovery_cleanup_pending,
    })
}

#[tauri::command]
pub(super) async fn project_asset_deletion_plan(
    asset_directory: String,
    worktree_directory: String,
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetDeletionPlan, String> {
    tokio::task::spawn_blocking(move || {
        let _mutation = lock_asset_mutations()?;
        Ok(
            build_asset_deletion_plan(&app, &asset_directory, &worktree_directory, &asset_id)?
                .public,
        )
    })
    .await
    .map_err(|_| "A análise segura da exclusão foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn project_asset_delete_everywhere(
    asset_directory: String,
    worktree_directory: String,
    asset_id: String,
    plan_token: String,
    app: AppHandle,
) -> Result<ProjectAssetDeletionResult, String> {
    tokio::task::spawn_blocking(move || {
        let _mutation = lock_asset_mutations()?;
        let prepared = build_asset_deletion_plan(&app, &asset_directory, &worktree_directory, &asset_id)?;
        execute_prepared_deletion(prepared, &plan_token)
    }).await.map_err(|_| "A exclusão transacional foi interrompida; reabra Assets para recuperar ou revisar o journal.".to_string())?
}

fn safe_worktree_file(
    root: &Path,
    relative_path: &str,
    allow_missing: bool,
) -> Result<PathBuf, String> {
    if !valid_relative_export_path(relative_path) {
        return Err("Um caminho do plano de exclusão não é relativo e seguro.".into());
    }
    let canonical_root = root.canonicalize().map_err(|_| {
        "A raiz da worktree não pôde ser normalizada durante a exclusão.".to_string()
    })?;
    let components = Path::new(relative_path).components().collect::<Vec<_>>();
    if components.is_empty() {
        return Err("Um caminho do plano de exclusão está vazio.".into());
    }
    let mut parent = canonical_root.clone();
    for component in &components[..components.len() - 1] {
        let Component::Normal(name) = component else {
            return Err("Um caminho do plano contém componentes bloqueados.".into());
        };
        parent.push(name);
        let metadata = fs::symlink_metadata(&parent)
            .map_err(|_| "Uma pasta do plano não está mais disponível.".to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("Uma pasta do plano não é um diretório regular seguro.".into());
        }
        parent = parent
            .canonicalize()
            .map_err(|_| "Uma pasta do plano não pôde ser normalizada.".to_string())?;
        if !parent.starts_with(&canonical_root) {
            return Err("Um caminho do plano saiu da worktree ativa.".into());
        }
    }
    let Component::Normal(name) = components[components.len() - 1] else {
        return Err("O arquivo do plano tem um nome inválido.".into());
    };
    let target = parent.join(name);
    match fs::symlink_metadata(&target) {
        Ok(metadata) => {
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                return Err("Um arquivo do plano deixou de ser regular.".into());
            }
            let canonical = target
                .canonicalize()
                .map_err(|_| "Um arquivo do plano não pôde ser normalizado.".to_string())?;
            if !canonical.starts_with(&canonical_root) {
                return Err("Um arquivo do plano saiu da worktree ativa.".into());
            }
            Ok(canonical)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && allow_missing => Ok(target),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err("Um arquivo do plano não está mais presente.".into())
        }
        Err(_) => Err("Não foi possível validar um arquivo do plano.".into()),
    }
}

pub(super) fn validate_visual_asset_selection(
    worktree_directory: &str,
    selections: &[ProjectVisualAssetSelectionInput],
    attachments: &[ChatAttachmentInput],
) -> Result<(), String> {
    let mut selected_ids = std::collections::HashSet::new();
    for selection in selections {
        if !valid_reference_id(&selection.attachment_id)
            || !valid_hash(&selection.asset_id)
            || selection.sha256 != selection.asset_id
            || !valid_relative_export_path(&selection.relative_path)
            || selection.path.is_empty()
            || selection.path.len() > 32_768
            || selection.path.chars().any(char::is_control)
            || !selected_ids.insert(selection.attachment_id.as_str())
        {
            return Err(
                "Os metadados das imagens escolhidas para o projeto são inválidos ou duplicados."
                    .into(),
            );
        }
        let matches = attachments
            .iter()
            .filter(|attachment| {
                attachment.id == selection.attachment_id
                    && attachment.asset_id.as_deref() == Some(selection.asset_id.as_str())
                    && attachment.role.as_deref() == Some("reference")
                    && attachment.usage.as_deref() == Some("visual_reference")
            })
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return Err(
                "A imagem escolhida não corresponde a um anexo visual único enviado ao agente."
                    .into(),
            );
        }
        let (_, _, role, asset_id, usage, _, attachment_bytes) =
            super::validated_attachment_file((*matches[0]).clone())?;
        if role.as_deref() != Some("reference")
            || usage.as_deref() != Some("visual_reference")
            || asset_id.as_deref() != Some(selection.asset_id.as_str())
            || digest(&attachment_bytes) != selection.sha256
        {
            return Err("Os bytes do anexo enviado não correspondem ao asset escolhido.".into());
        }
        let (worktree_path, project_directory) =
            super::project_environment::project_worktree_or_plain_directory(worktree_directory)?;
        let worktree_root = PathBuf::from(worktree_path).canonicalize().map_err(|_| {
            "A raiz da worktree não pôde ser normalizada para validar a imagem escolhida."
                .to_string()
        })?;
        let project_root = PathBuf::from(project_directory)
            .canonicalize()
            .map_err(|_| {
                "A pasta do projeto não pôde ser normalizada para validar a imagem escolhida."
                    .to_string()
            })?;
        if !project_root.starts_with(&worktree_root) {
            return Err("A pasta do projeto está fora da worktree ativa.".into());
        }
        let expected_path = safe_worktree_file(&project_root, &selection.relative_path, false)?;
        let declared_path = PathBuf::from(&selection.path).canonicalize().map_err(|_| {
            "O caminho absoluto do asset não está disponível na worktree ativa.".to_string()
        })?;
        if declared_path != expected_path || !declared_path.starts_with(&worktree_root) {
            return Err(
                "O caminho absoluto recebido não corresponde ao caminho relativo e à worktree ativa."
                    .into(),
            );
        }
        let file_bytes = fs::read(&declared_path).map_err(|_| {
            "Não foi possível reler a cópia escolhida na worktree ativa.".to_string()
        })?;
        if digest(&file_bytes) != selection.sha256 || file_bytes != attachment_bytes {
            return Err(
                "A cópia da worktree mudou ou difere dos bytes enviados ao agente; o envio visual foi bloqueado."
                    .into(),
            );
        }
    }
    Ok(())
}

pub(super) fn validate_visual_asset_staging(
    staging_directory: &Path,
    selections: &[ProjectVisualAssetSelectionInput],
    attachments: &[ChatAttachmentInput],
) -> Result<(), String> {
    let root = staging_directory.canonicalize().map_err(|_| {
        "O staging visual não pôde ser normalizado para validar os assets selecionados.".to_string()
    })?;
    let mut selected_ids = std::collections::HashSet::new();
    for selection in selections {
        if !valid_reference_id(&selection.attachment_id)
            || !valid_hash(&selection.asset_id)
            || selection.sha256 != selection.asset_id
            || !selected_ids.insert(selection.attachment_id.as_str())
        {
            return Err("A seleção de assets no staging é inválida ou duplicada.".into());
        }
        let matching = attachments
            .iter()
            .filter(|attachment| {
                attachment.id == selection.attachment_id
                    && attachment.asset_id.as_deref() == Some(selection.asset_id.as_str())
                    && attachment.role.as_deref() == Some("reference")
                    && attachment.usage.as_deref() == Some("visual_reference")
            })
            .collect::<Vec<_>>();
        if matching.len() != 1 {
            return Err("O asset selecionado não corresponde a um anexo único no staging.".into());
        }
        let (_, _, _, asset_id, _, _, original_bytes) =
            super::validated_attachment_file((*matching[0]).clone())?;
        let path = safe_worktree_file(&root, &selection.relative_path, false)?;
        let staged_bytes = fs::read(&path).map_err(|_| {
            format!(
                "O original selecionado `{}` não pôde ser lido no staging.",
                selection.relative_path
            )
        })?;
        if asset_id.as_deref() != Some(selection.asset_id.as_str())
            || digest(&staged_bytes) != selection.sha256
            || staged_bytes != original_bytes
        {
            return Err(format!(
                "O original `{}` não preservou seu SHA-256 no staging; a execução foi bloqueada.",
                selection.relative_path
            ));
        }
    }
    Ok(())
}

fn write_new_regular_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| {
            "Não foi possível recriar um arquivo removido durante o rollback.".to_string()
        })?;
    if file.write_all(bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(path);
        return Err("Não foi possível gravar integralmente um arquivo durante o rollback.".into());
    }
    Ok(())
}

fn write_replacement_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or("O arquivo temporário de substituição não tem pasta pai.")?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("O nome do arquivo de substituição não é válido.")?;
    let temporary = parent.join(format!(
        ".{name}.asset-delete-{}-{}.tmp",
        std::process::id(),
        timestamp_millis()
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| {
            "Não foi possível preparar um arquivo temporário para a exclusão segura.".to_string()
        })?;
    if file.write_all(bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(&temporary);
        return Err(
            "Não foi possível gravar integralmente um arquivo temporário da exclusão.".into(),
        );
    }
    super::replace_file_with_recovery(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("Não foi possível substituir atomicamente um arquivo da worktree. {error}")
    })
}

fn write_transaction_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| "Não foi possível criar o backup transacional da exclusão.".to_string())?;
    if file.write_all(bytes).is_err() || file.sync_all().is_err() {
        let _ = fs::remove_file(path);
        return Err("Não foi possível gravar integralmente o backup transacional.".into());
    }
    Ok(())
}

fn write_deletion_journal(directory: &Path, journal: &DeletionJournal) -> Result<(), String> {
    let bytes = serde_json::to_vec(journal)
        .map_err(|_| "Não foi possível serializar o journal da exclusão.".to_string())?;
    let path = directory.join("journal.json");
    if fs::symlink_metadata(&path).is_err() {
        return write_transaction_file(&path, &bytes);
    }
    let temporary = directory.join(format!(".journal.{}.tmp", std::process::id()));
    write_transaction_file(&temporary, &bytes)?;
    super::replace_file_with_recovery(&temporary, &path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("Não foi possível atualizar o journal da exclusão. {error}")
    })
}

fn read_current_sha(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
            let bytes = fs::read(path)
                .map_err(|_| "Um arquivo do plano não pôde ser verificado.".to_string())?;
            Ok(Some(digest(&bytes)))
        }
        Ok(_) => Err("Um arquivo do plano deixou de ser regular durante a transação.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Não foi possível verificar o estado de um arquivo do plano.".into()),
    }
}

fn journal_backup(directory: &Path, name: &str, expected_sha256: &str) -> Result<Vec<u8>, String> {
    if name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        return Err("O journal contém um nome de backup inválido.".into());
    }
    let path = directory.join(name);
    let bytes = regular_file_bytes(
        &path,
        MAX_DELETION_TRANSACTION_BYTES,
        "O backup de recuperação",
    )?;
    if digest(&bytes) != expected_sha256 {
        return Err("O SHA-256 de um backup de recuperação não confere.".into());
    }
    Ok(bytes)
}

fn restore_deletion_transaction(
    scope: &Path,
    directory: &Path,
    journal: &DeletionJournal,
    active_worktree: &Path,
) -> Result<(), String> {
    if journal.schema_version != 1
        || !valid_hash(&journal.token)
        || !valid_hash(&journal.asset_id)
        || journal.operations.len() > MAX_DELETION_PLAN_FILES
    {
        return Err(
            "O journal da exclusão não passou na validação; a pasta de recuperação foi preservada."
                .into(),
        );
    }
    if journal.state == "committed" {
        return fs::remove_dir_all(directory).map_err(|_| {
            "A exclusão foi concluída, mas os backups privados não puderam ser limpos.".into()
        });
    }
    if journal.state != "applying" {
        return Err(
            "O estado do journal da exclusão é desconhecido; a pasta foi preservada.".into(),
        );
    }
    let canonical_root = active_worktree
        .canonicalize()
        .map_err(|_| "A worktree do journal não está disponível para recuperação.".to_string())?;
    if !canonical_root
        .to_string_lossy()
        .eq_ignore_ascii_case(&journal.worktree_path)
    {
        return Err(
            "A recuperação exige selecionar a mesma worktree em que a exclusão começou.".into(),
        );
    }
    let manifest_path = manifest_path(scope);
    let blob_path = asset_file_path(scope, &journal.asset_id)?;
    let manifest_backup = journal_backup(
        directory,
        &journal.manifest_backup_file,
        &journal.manifest_before_sha256,
    )?;
    let blob_backup = journal_backup(
        directory,
        &journal.blob_backup_file,
        &journal.blob_before_sha256,
    )?;

    for operation in &journal.operations {
        if !valid_relative_export_path(&operation.relative_path)
            || !matches!(
                operation.action.as_str(),
                "remove-worktree-copy" | "edit-css" | "edit-source"
            )
        {
            return Err(
                "O journal contém uma operação ou caminho inválido; a recuperação foi bloqueada."
                    .into(),
            );
        }
        let path = safe_worktree_file(&canonical_root, &operation.relative_path, true)?;
        let current = read_current_sha(&path)?;
        match operation.action.as_str() {
            "edit-css" | "edit-source" if current.as_deref() == Some(operation.before_sha256.as_str())
                || current.as_deref() == operation.after_sha256.as_deref() => {}
            "remove-worktree-copy" if current.as_deref() == Some(operation.before_sha256.as_str()) || current.is_none() => {}
            _ => return Err(format!("`{}` mudou fora da transação; o rollback foi bloqueado para preservar alterações externas.", operation.relative_path)),
        }
    }
    let current_manifest = read_current_sha(&manifest_path)?;
    if current_manifest.as_deref() != Some(journal.manifest_before_sha256.as_str())
        && current_manifest.as_deref() != Some(journal.manifest_after_sha256.as_str())
    {
        return Err(
            "O manifesto mudou fora da transação; o rollback foi bloqueado e o backup preservado."
                .into(),
        );
    }
    let current_blob = read_current_sha(&blob_path)?;
    if current_blob.as_deref() != Some(journal.blob_before_sha256.as_str())
        && current_blob.is_some()
    {
        return Err("O asset original mudou fora da transação; o rollback foi bloqueado e o backup preservado.".into());
    }

    for operation in journal.operations.iter().rev() {
        let path = safe_worktree_file(&canonical_root, &operation.relative_path, true)?;
        let current = read_current_sha(&path)?;
        if current.as_deref() == Some(operation.before_sha256.as_str()) {
            continue;
        }
        let backup = journal_backup(directory, &operation.backup_file, &operation.before_sha256)?;
        if operation.action == "remove-worktree-copy" {
            write_new_regular_file(&path, &backup)?;
        } else {
            write_replacement_file(&path, &backup)?;
        }
    }
    if current_manifest.as_deref() != Some(journal.manifest_before_sha256.as_str()) {
        write_replacement_file(&manifest_path, &manifest_backup)?;
    }
    if current_blob.is_none() {
        write_new_regular_file(&blob_path, &blob_backup)?;
    }
    fs::remove_dir_all(directory).map_err(|_| {
        "O rollback restaurou os originais, mas não pôde limpar a pasta de backups.".to_string()
    })?;
    if let Some(recovery_root) = directory.parent() {
        let _ = fs::remove_dir(recovery_root);
    }
    Ok(())
}

fn recover_pending_deletions(scope: &Path, active_worktree: &Path) -> Result<(), String> {
    let root = scope.join("deletion-recovery");
    let metadata = match fs::symlink_metadata(&root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("Não foi possível validar a pasta de recuperação de Assets.".into()),
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("A pasta de recuperação de Assets não é um diretório regular seguro.".into());
    }
    let mut entries = fs::read_dir(&root)
        .map_err(|_| "Não foi possível enumerar transações de exclusão pendentes.".to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "A pasta de recuperação mudou durante a leitura.".to_string())?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let directory = entry.path();
        let metadata = fs::symlink_metadata(&directory)
            .map_err(|_| "Uma transação de exclusão mudou durante a leitura.".to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(
                "A pasta de recuperação contém uma entrada que não é diretório regular.".into(),
            );
        }
        let journal_path = directory.join("journal.json");
        match fs::symlink_metadata(&journal_path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // No worktree mutation starts until the journal is durable.
                fs::remove_dir_all(&directory).map_err(|_| {
                    "Uma preparação incompleta sem journal não pôde ser limpa.".to_string()
                })?;
                continue;
            }
            Err(_) => {
                return Err("Não foi possível validar o journal de uma exclusão pendente.".into())
            }
            Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {}
            Ok(_) => return Err("O journal de uma exclusão pendente não é arquivo regular.".into()),
        }
        let bytes = regular_file_bytes(&journal_path, 4 * 1024 * 1024, "O journal de recuperação")?;
        let journal: DeletionJournal = serde_json::from_slice(&bytes).map_err(|_| {
            "O journal de recuperação está inválido; não houve limpeza automática.".to_string()
        })?;
        if directory.file_name().and_then(|name| name.to_str()) != Some(journal.token.as_str()) {
            return Err(
                "O nome da pasta de recuperação não corresponde ao token do journal.".into(),
            );
        }
        restore_deletion_transaction(scope, &directory, &journal, active_worktree)?;
    }
    let _ = fs::remove_dir(&root);
    Ok(())
}

fn deletion_transaction_root(scope: &Path) -> Result<PathBuf, String> {
    let root = scope.join("deletion-recovery");
    if fs::symlink_metadata(&root).is_err() {
        ensure_directory(&root)?;
    }
    let metadata = fs::symlink_metadata(&root)
        .map_err(|_| "A pasta de transações de exclusão não pôde ser validada.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("A pasta de transações de exclusão não é segura.".into());
    }
    Ok(root)
}

fn create_deletion_transaction(
    prepared: &PreparedAssetDeletion,
) -> Result<(PathBuf, DeletionJournal), String> {
    let root = deletion_transaction_root(&prepared.scope_directory)?;
    let directory = root.join(&prepared.public.plan_token);
    fs::create_dir(&directory)
        .map_err(|_| "Não foi possível criar o staging privado da exclusão.".to_string())?;
    let result = (|| {
        let manifest_backup_file = "manifest-before.bin".to_string();
        let blob_backup_file = "asset-before.bin".to_string();
        write_transaction_file(
            &directory.join(&manifest_backup_file),
            &prepared.manifest_before,
        )?;
        write_transaction_file(&directory.join(&blob_backup_file), &prepared.blob_before)?;
        let mut operations = Vec::with_capacity(prepared.operations.len());
        for (index, operation) in prepared.operations.iter().enumerate() {
            let backup_file = format!("worktree-{index:04}.bin");
            write_transaction_file(&directory.join(&backup_file), &operation.before)?;
            let backup_hash = regular_file_bytes(
                &directory.join(&backup_file),
                MAX_DELETION_TRANSACTION_BYTES,
                "O backup da worktree",
            )?;
            let before_sha256 = digest(&operation.before);
            if digest(&backup_hash) != before_sha256 {
                return Err("A cópia de recuperação de um arquivo da worktree divergiu.".into());
            }
            operations.push(DeletionJournalOperation {
                relative_path: operation.relative_path.clone(),
                action: operation.action.clone(),
                before_sha256,
                after_sha256: operation.after.as_ref().map(|bytes| digest(bytes)),
                backup_file,
            });
        }
        let journal = DeletionJournal {
            schema_version: 1,
            state: "applying".into(),
            token: prepared.public.plan_token.clone(),
            asset_id: prepared.public.asset_id.clone(),
            worktree_path: prepared.public.worktree_path.clone(),
            operations,
            manifest_before_sha256: digest(&prepared.manifest_before),
            manifest_after_sha256: digest(&prepared.manifest_after),
            manifest_backup_file,
            blob_before_sha256: digest(&prepared.blob_before),
            blob_backup_file,
        };
        let bytes = serde_json::to_vec(&journal)
            .map_err(|_| "Não foi possível serializar o journal da exclusão.")?;
        write_transaction_file(&directory.join("journal.json"), &bytes)?;
        Ok(journal)
    })();
    match result {
        Ok(journal) => Ok((directory, journal)),
        Err(error) => {
            let _ = fs::remove_dir_all(&directory);
            Err(error)
        }
    }
}

fn apply_deletion_operation(
    root: &Path,
    operation: &PreparedDeletionOperation,
) -> Result<(), String> {
    let path = safe_worktree_file(root, &operation.relative_path, false)?;
    let current = fs::read(&path).map_err(|_| {
        format!(
            "`{}` não pôde ser lido antes da confirmação final.",
            operation.relative_path
        )
    })?;
    if digest(&current) != digest(&operation.before) {
        return Err(format!(
            "`{}` mudou após a prévia; nada será presumido nem substituído.",
            operation.relative_path
        ));
    }
    match operation.action.as_str() {
        "edit-css" | "edit-source" => {
            let after = operation
                .after
                .as_ref()
                .ok_or("Uma edição CSS não contém o conteúdo validado.")?;
            write_replacement_file(&path, after)?;
            let saved = fs::read(&path).map_err(|_| {
                format!(
                    "`{}` não pôde ser conferido após a edição CSS.",
                    operation.relative_path
                )
            })?;
            if digest(&saved) != digest(after) {
                return Err(format!(
                    "A edição CSS de `{}` não passou na verificação SHA-256.",
                    operation.relative_path
                ));
            }
        }
        "remove-worktree-copy" => {
            if operation.after.is_some() {
                return Err("Uma remoção de cópia contém conteúdo substituto inválido.".into());
            }
            fs::remove_file(&path).map_err(|_| {
                format!(
                    "A cópia `{}` não pôde ser removida.",
                    operation.relative_path
                )
            })?;
        }
        _ => return Err("O plano contém uma operação de worktree não suportada.".into()),
    }
    Ok(())
}

fn build_asset_deletion_plan_from_context(
    worktree_root: &Path,
    scope: &Path,
    asset_id: &str,
) -> Result<PreparedAssetDeletion, String> {
    let manifest_bytes = regular_file_bytes(
        &manifest_path(scope),
        MAX_MANIFEST_BYTES,
        "O manifesto da biblioteca",
    )?;
    let manifest: AssetManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|_| "O manifesto mudou e não pôde ser validado na nova varredura.".to_string())?;
    let record = manifest
        .assets
        .iter()
        .find(|asset| asset.asset_id == asset_id && asset.available)
        .cloned()
        .ok_or("O registro do asset mudou durante a transação.")?;
    let mut blockers = Vec::new();
    let (entries, scan_blockers) = scan_worktree_files(worktree_root)?;
    blockers.extend(scan_blockers);
    let mut operations = Vec::new();
    let mut copy_paths = BTreeSet::new();
    for entry in &entries {
        if entry.size != record.size as u64 {
            continue;
        }
        let bytes = fs::read(&entry.path).map_err(|_| {
            format!(
                "A nova varredura não conseguiu ler `{}`.",
                entry.relative_path
            )
        })?;
        if digest(&bytes) == asset_id {
            copy_paths.insert(entry.relative_path.to_ascii_lowercase());
            operations.push(PreparedDeletionOperation {
                relative_path: entry.relative_path.clone(),
                action: "remove-worktree-copy".into(),
                before: bytes,
                after: None,
                references: Vec::new(),
            });
        }
    }
    let mut all_export_paths = BTreeSet::new();
    let mut stale_export_paths = BTreeSet::new();
    for export in &record.exports {
        let Some(relative) = canonical_export_path(worktree_root, export)? else {
            continue;
        };
        let lower = relative.to_ascii_lowercase();
        all_export_paths.insert(lower.clone());
        let path = worktree_root.join(&relative);
        if let Ok(bytes) = fs::read(&path) {
            if digest(&bytes) != asset_id {
                stale_export_paths.insert(lower);
            }
        }
    }
    let mut literals = BTreeSet::from([
        asset_id.to_ascii_lowercase(),
        record.filename.to_lowercase(),
    ]);
    literals.extend(copy_paths.iter().cloned());
    literals.extend(all_export_paths.iter().cloned());
    let mut css_paths = copy_paths;
    css_paths.extend(
        all_export_paths
            .iter()
            .filter(|path| !stale_export_paths.contains(*path))
            .cloned(),
    );
    let (mut edits, references) = worktree_scan_text_files(
        worktree_root,
        &entries,
        &record.filename,
        &css_paths,
        &stale_export_paths,
        &literals,
        &mut blockers,
    );
    operations.append(&mut edits);
    let manifest_after = manifest_bytes.clone();
    let blob_path = scope.join(format!("{asset_id}.blob"));
    let blob_bytes = regular_file_bytes(
        &blob_path,
        MAX_IMAGE_ASSET_BYTES,
        "O original da biblioteca",
    )?;
    let public = ProjectAssetDeletionPlan {
        plan_token: String::new(),
        asset_id: asset_id.into(),
        filename: record.filename.clone(),
        sha256: record.sha256.clone(),
        worktree_path: worktree_root.to_string_lossy().into_owned(),
        historical_reference_count: record.references.len(),
        files: Vec::new(),
        references,
        blockers,
        notes: Vec::new(),
        can_execute: false,
    };
    Ok(PreparedAssetDeletion {
        public,
        worktree_root: worktree_root.to_path_buf(),
        scope_directory: scope.to_path_buf(),
        manifest_before: manifest_bytes,
        manifest_after,
        blob_before: blob_bytes,
        operations,
    })
}

fn remove_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    asset_id: &str,
) -> Result<ProjectAssetSummary, String> {
    let _mutation = lock_asset_mutations()?;
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, profile_id, project_id, false)?
        .ok_or("A biblioteca deste perfil/projeto não está disponível.")?;
    let mut manifest = load_manifest(&directory, profile_id, project_id)?;
    let record = manifest
        .assets
        .iter_mut()
        .find(|asset| asset.asset_id == asset_id && asset.available)
        .ok_or("O asset não está disponível nesta biblioteca ou pertence a outro escopo.")?;
    record.available = false;
    save_manifest(&directory, &manifest)?;
    let record = manifest
        .assets
        .iter()
        .find(|asset| asset.asset_id == asset_id)
        .ok_or("O registro removido não foi encontrado.")?;
    // O blob é preservado para as referências históricas; a remoção só o oculta da biblioteca ativa.
    Ok(summary(&directory, record))
}

fn link_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    project_id: &str,
    asset_id: &str,
    session_id: &str,
    request_id: &str,
    attachment_id: &str,
    usage: &str,
) -> Result<(), String> {
    let _mutation = lock_asset_mutations()?;
    if !valid_reference_id(session_id)
        || !valid_reference_id(request_id)
        || !valid_reference_id(attachment_id)
        || !matches!(usage, "exact_asset" | "visual_reference")
    {
        return Err("O vínculo do asset com a requisição está malformado.".into());
    }
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, profile_id, project_id, false)?
        .ok_or("A biblioteca vinculada ao asset não está disponível.")?;
    let mut manifest = load_manifest(&directory, profile_id, project_id)?;
    let record = manifest
        .assets
        .iter_mut()
        .find(|asset| asset.asset_id == asset_id)
        .ok_or("O asset vinculado não pertence a este perfil/projeto.")?;
    if record.references.iter().any(|reference| {
        reference.session_id == session_id
            && reference.request_id == request_id
            && reference.attachment_id == attachment_id
    }) {
        return Ok(());
    }
    if record.references.len() >= MAX_LINKS_PER_ASSET {
        return Err("O asset atingiu o limite de vínculos históricos.".into());
    }
    record.references.push(AssetReference {
        session_id: session_id.into(),
        request_id: request_id.into(),
        attachment_id: attachment_id.into(),
        usage: usage.into(),
        linked_at: timestamp_millis(),
    });
    save_manifest(&directory, &manifest)
}

fn asset_scope_for_project(directory: String) -> Result<(String, String), String> {
    let directory = super::project_catalog_directory(Some(directory))?;
    let project_id = super::task_changes::project_id(Path::new(&directory))
        .ok_or("Não foi possível identificar o projeto da biblioteca de assets.")?;
    Ok((directory, project_id))
}

fn asset_scope_for_personal<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<String, String> {
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let workspace = super::personal_workspace_directory(&local);
    let metadata = fs::symlink_metadata(&workspace)
        .map_err(|_| "O workspace do perfil pessoal não está disponível para os assets.")?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("O workspace pessoal dos assets não é um diretório seguro.".into());
    }
    let canonical = workspace
        .canonicalize()
        .map_err(|_| "O workspace pessoal dos assets não pôde ser normalizado.".to_string())?;
    super::task_changes::project_id(&canonical)
        .ok_or("Não foi possível identificar o workspace pessoal dos assets.".into())
}

#[tauri::command]
pub(super) async fn project_assets_list(
    directory: String,
    app: AppHandle,
) -> Result<Vec<ProjectAssetSummary>, String> {
    tokio::task::spawn_blocking(move || {
        let (_, project_id) = asset_scope_for_project(directory)?;
        list_assets(&app, "project", &project_id)
    })
    .await
    .map_err(|_| "A consulta da biblioteca de Assets foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn project_asset_import(
    directory: String,
    attachment: ChatAttachmentInput,
    app: AppHandle,
) -> Result<ProjectAssetSummary, String> {
    tokio::task::spawn_blocking(move || {
        let (_, project_id) = asset_scope_for_project(directory)?;
        import_asset(&app, "project", &project_id, attachment)
    })
    .await
    .map_err(|_| "A importação do asset foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn project_asset_read(
    directory: String,
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetFile, String> {
    tokio::task::spawn_blocking(move || {
        let (_, project_id) = asset_scope_for_project(directory)?;
        read_asset(&app, "project", &project_id, &asset_id)
    })
    .await
    .map_err(|_| "A leitura do asset foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn project_asset_export_to_worktree(
    asset_directory: String,
    worktree_directory: String,
    asset_id: String,
    relative_path: Option<String>,
    app: AppHandle,
) -> Result<ProjectAssetExportResult, String> {
    tokio::task::spawn_blocking(move || {
        project_asset_export_to_worktree_sync(
            asset_directory,
            worktree_directory,
            asset_id,
            relative_path,
            app,
        )
    })
    .await
    .map_err(|_| "A cópia verificada do asset foi interrompida.".to_string())?
}

fn project_asset_export_to_worktree_sync(
    asset_directory: String,
    worktree_directory: String,
    asset_id: String,
    relative_path: Option<String>,
    app: AppHandle,
) -> Result<ProjectAssetExportResult, String> {
    let _mutation = lock_asset_mutations()?;
    let asset_directory = super::project_environment::validate_asset_library_directory(
        &worktree_directory,
        &asset_directory,
    )?;
    let (_, project_id) = asset_scope_for_project(asset_directory)?;
    let (asset, bytes) = read_asset_bytes(&app, "project", &project_id, &asset_id)?;
    let (worktree_path, project_directory) =
        super::project_environment::project_worktree_or_plain_directory(&worktree_directory)?;
    let worktree_root = PathBuf::from(worktree_path)
        .canonicalize()
        .map_err(|_| "A raiz da worktree ativa não pôde ser normalizada.".to_string())?;
    let project_root = PathBuf::from(project_directory)
        .canonicalize()
        .map_err(|_| "A pasta de projeto da worktree não pôde ser normalizada.".to_string())?;
    if !project_root.starts_with(&worktree_root) {
        return Err("A pasta de projeto está fora da worktree ativa.".into());
    }
    let relative_path = if let Some(relative_path) = relative_path {
        copy_image_asset_to_worktree(&project_root, &relative_path, &asset.mime, &bytes)?
    } else {
        copy_image_asset_to_default_location(
            &project_root,
            &asset.filename,
            &asset.asset_id,
            &asset.mime,
            &bytes,
        )?
    };
    record_asset_export(
        &app,
        &asset.project_id,
        &asset.asset_id,
        &worktree_root,
        &project_root,
        &relative_path,
    )?;
    let canonical_path = safe_worktree_file(&project_root, &relative_path, false)?;
    Ok(ProjectAssetExportResult {
        asset_id: asset.asset_id.clone(),
        sha256: asset.sha256.clone(),
        path: canonical_path.to_string_lossy().into_owned(),
        relative_path,
    })
}

#[tauri::command]
pub(super) async fn project_worktree_images(
    worktree_directory: String,
) -> Result<ProjectWorktreeAssetInventory, String> {
    tokio::task::spawn_blocking(move || project_worktree_images_sync(worktree_directory))
        .await
        .map_err(|_| "A consulta de arquivos da worktree foi interrompida.".to_string())?
}

fn project_worktree_images_sync(
    worktree_directory: String,
) -> Result<ProjectWorktreeAssetInventory, String> {
    let (_, project_directory) =
        super::project_environment::project_worktree_or_plain_directory(&worktree_directory)?;
    let project_root = PathBuf::from(project_directory)
        .canonicalize()
        .map_err(|_| "A pasta selecionada da worktree não pôde ser normalizada.".to_string())?;
    scan_worktree_images(&project_root)
}

#[tauri::command]
pub(super) async fn project_worktree_image_read(
    worktree_directory: String,
    relative_path: String,
    sha256: String,
) -> Result<ProjectWorktreeImageFile, String> {
    tokio::task::spawn_blocking(move || {
        project_worktree_image_read_sync(worktree_directory, relative_path, sha256)
    })
    .await
    .map_err(|_| "A leitura verificada do arquivo da worktree foi interrompida.".to_string())?
}

fn project_worktree_image_read_sync(
    worktree_directory: String,
    relative_path: String,
    sha256: String,
) -> Result<ProjectWorktreeImageFile, String> {
    let (_, project_directory) =
        super::project_environment::project_worktree_or_plain_directory(&worktree_directory)?;
    let project_root = PathBuf::from(project_directory)
        .canonicalize()
        .map_err(|_| "A pasta selecionada da worktree não pôde ser normalizada.".to_string())?;
    let (image, bytes) = read_verified_worktree_image(&project_root, &relative_path, &sha256)?;
    let mime = image.mime.clone();
    Ok(ProjectWorktreeImageFile {
        image,
        data_url: format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
    })
}

#[tauri::command]
pub(super) async fn project_asset_import_from_worktree(
    asset_directory: String,
    worktree_directory: String,
    relative_path: String,
    sha256: String,
    app: AppHandle,
) -> Result<ProjectAssetImportResult, String> {
    tokio::task::spawn_blocking(move || {
        project_asset_import_from_worktree_sync(
            asset_directory,
            worktree_directory,
            relative_path,
            sha256,
            app,
        )
    })
    .await
    .map_err(|_| "A importação verificada da worktree foi interrompida.".to_string())?
}

fn project_asset_import_from_worktree_sync(
    asset_directory: String,
    worktree_directory: String,
    relative_path: String,
    sha256: String,
    app: AppHandle,
) -> Result<ProjectAssetImportResult, String> {
    if !valid_hash(&sha256) || !valid_relative_export_path(&relative_path) {
        return Err("O asset selecionado ou seu SHA-256 não passaram na validação.".into());
    }
    let asset_directory = super::project_environment::validate_asset_library_directory(
        &worktree_directory,
        &asset_directory,
    )?;
    let (_, project_id) = asset_scope_for_project(asset_directory)?;
    let (_, project_directory) =
        super::project_environment::project_worktree_or_plain_directory(&worktree_directory)?;
    let project_root = PathBuf::from(project_directory)
        .canonicalize()
        .map_err(|_| "A pasta selecionada da worktree não pôde ser normalizada.".to_string())?;
    let (image, bytes) = read_verified_worktree_image(&project_root, &relative_path, &sha256)?;
    let mime = image.mime.clone();
    let data_url = (bytes.len() <= super::asset_chat_attachment_limit(&mime)).then(|| {
        format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        )
    });
    let summary = import_asset_bytes(&app, "project", &project_id, image.filename, mime, bytes)?;
    Ok(ProjectAssetImportResult {
        asset: summary,
        data_url,
    })
}

#[tauri::command]
pub(super) fn project_asset_remove(
    directory: String,
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetSummary, String> {
    let (_, project_id) = asset_scope_for_project(directory)?;
    remove_asset(&app, "project", &project_id, &asset_id)
}

#[tauri::command]
pub(super) async fn personal_assets_list(
    app: AppHandle,
) -> Result<Vec<ProjectAssetSummary>, String> {
    personal_assets_list_for_runtime(app).await
}

pub(super) async fn personal_assets_list_for_runtime<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<ProjectAssetSummary>, String> {
    tokio::task::spawn_blocking(move || {
        let project_id = asset_scope_for_personal(&app)?;
        list_assets(&app, "personal", &project_id)
    })
    .await
    .map_err(|_| "A consulta dos Assets pessoais foi interrompida.".to_string())?
}

#[cfg(feature = "tauri-test-host")]
pub(super) fn import_personal_image_for_test<R: tauri::Runtime>(
    app: &AppHandle<R>,
    filename: String,
    mime: String,
    bytes: Vec<u8>,
) -> Result<ProjectAssetSummary, String> {
    let project_id = asset_scope_for_personal(app)?;
    import_asset_bytes(app, "personal", &project_id, filename, mime, bytes)
}

#[tauri::command]
pub(super) async fn personal_asset_import(
    attachment: ChatAttachmentInput,
    app: AppHandle,
) -> Result<ProjectAssetSummary, String> {
    tokio::task::spawn_blocking(move || {
        let project_id = asset_scope_for_personal(&app)?;
        import_asset(&app, "personal", &project_id, attachment)
    })
    .await
    .map_err(|_| "A importação do asset pessoal foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) async fn personal_asset_read(
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetFile, String> {
    tokio::task::spawn_blocking(move || {
        let project_id = asset_scope_for_personal(&app)?;
        read_asset(&app, "personal", &project_id, &asset_id)
    })
    .await
    .map_err(|_| "A leitura do asset pessoal foi interrompida.".to_string())?
}

#[tauri::command]
pub(super) fn personal_asset_remove(
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetSummary, String> {
    let project_id = asset_scope_for_personal(&app)?;
    remove_asset(&app, "personal", &project_id, &asset_id)
}

fn delete_unreferenced_personal_model_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
    asset_id: &str,
) -> Result<ProjectAssetSummary, String> {
    if !valid_hash(asset_id) {
        return Err("O SHA-256 do modelo selecionado é inválido.".into());
    }
    let local = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento privado da Normandy não está disponível.".to_string())?;
    let directory = scope_directory(&local, "personal", project_id, false)?
        .ok_or("A biblioteca pessoal não está disponível.")?;
    delete_unreferenced_personal_model_asset_in_directory(&directory, project_id, asset_id)
}

fn delete_unreferenced_personal_model_asset_in_directory(
    directory: &Path,
    project_id: &str,
    asset_id: &str,
) -> Result<ProjectAssetSummary, String> {
    if !valid_hash(project_id) || !valid_hash(asset_id) {
        return Err("O escopo ou SHA-256 do modelo pessoal é inválido.".into());
    }
    let _mutation = lock_asset_mutations()?;
    let mut manifest = load_manifest(directory, "personal", project_id)?;
    let index = manifest
        .assets
        .iter()
        .position(|asset| asset.asset_id == asset_id && asset.available)
        .ok_or("O modelo não está disponível nos Assets pessoais.")?;
    let record = manifest.assets[index].clone();
    if !matches!(
        record.mime.as_str(),
        "model/gltf-binary" | "model/gltf+json"
    ) || record.sha256 != asset_id
        || record.asset_id != asset_id
    {
        return Err("A exclusão definitiva aceita somente modelos GLB/GLTF verificados.".into());
    }
    if !record.references.is_empty() || !record.exports.is_empty() {
        return Err("O arquivo possui vínculos históricos ou exportações; foi preservado nos Assets pessoais.".into());
    }
    let maximum = asset_max_bytes(&record.mime)
        .ok_or("O tipo do modelo não possui um limite de bytes conhecido.")?;
    let blob_path = asset_file_path(directory, asset_id)?;
    let bytes = regular_file_bytes(&blob_path, maximum as u64, "O modelo pessoal")?;
    if bytes.len() != record.size || digest(&bytes) != asset_id {
        return Err("Os bytes do modelo não correspondem ao SHA-256 registrado; nenhum arquivo foi removido.".into());
    }

    let manifest_before = manifest.clone();
    manifest.assets.remove(index);
    save_manifest(directory, &manifest)?;

    let deletion_result = (|| {
        let current = regular_file_bytes(&blob_path, maximum as u64, "O modelo pessoal")?;
        if current.len() != record.size || digest(&current) != asset_id {
            return Err(
                "O modelo mudou antes da remoção; a versão atual foi preservada.".to_string(),
            );
        }
        fs::remove_file(&blob_path)
            .map_err(|_| "O arquivo do modelo não pôde ser removido com segurança.".to_string())
    })();
    if let Err(error) = deletion_result {
        return match save_manifest(directory, &manifest_before) {
            Ok(()) => Err(error),
            Err(rollback_error) => Err(format!(
                "{error} A cópia do arquivo foi preservada, mas o manifesto não pôde ser restaurado: {rollback_error}"
            )),
        };
    }

    let mut removed = record;
    removed.available = false;
    Ok(summary(directory, &removed))
}

#[tauri::command]
pub(super) fn personal_asset_delete_unreferenced_model(
    asset_id: String,
    app: AppHandle,
) -> Result<ProjectAssetSummary, String> {
    let project_id = asset_scope_for_personal(&app)?;
    delete_unreferenced_personal_model_asset(&app, &project_id, &asset_id)
}

pub(super) fn link_project_asset_for_directory<R: tauri::Runtime>(
    app: &AppHandle<R>,
    directory: &str,
    asset_id: &str,
    session_id: &str,
    request_id: &str,
    attachment_id: &str,
    usage: &str,
) -> Result<(), String> {
    let (_, project_id) = asset_scope_for_project(directory.to_string())?;
    link_asset(
        app,
        "project",
        &project_id,
        asset_id,
        session_id,
        request_id,
        attachment_id,
        usage,
    )
}

pub(super) fn link_personal_asset<R: tauri::Runtime>(
    app: &AppHandle<R>,
    asset_id: &str,
    session_id: &str,
    request_id: &str,
    attachment_id: &str,
    usage: &str,
) -> Result<(), String> {
    let project_id = asset_scope_for_personal(app)?;
    link_asset(
        app,
        "personal",
        &project_id,
        asset_id,
        session_id,
        request_id,
        attachment_id,
        usage,
    )
}

pub(super) fn link_project_attachments<R: tauri::Runtime>(
    app: &AppHandle<R>,
    directory: &str,
    session_id: &str,
    request_id: &str,
    attachments: &[ChatAttachmentInput],
) -> Result<(), String> {
    for attachment in attachments {
        let Some(asset_id) = attachment.asset_id.as_deref() else {
            continue;
        };
        let attachment_id = if valid_reference_id(&attachment.id) {
            attachment.id.as_str()
        } else {
            asset_id
        };
        let usage = if attachment.role.is_some() {
            "visual_reference"
        } else {
            "exact_asset"
        };
        link_project_asset_for_directory(
            app,
            directory,
            asset_id,
            session_id,
            request_id,
            attachment_id,
            usage,
        )?;
    }
    Ok(())
}

pub(super) fn link_personal_attachments<R: tauri::Runtime>(
    app: &AppHandle<R>,
    session_id: &str,
    request_id: &str,
    attachments: &[ChatAttachmentInput],
) -> Result<(), String> {
    for attachment in attachments {
        let Some(asset_id) = attachment.asset_id.as_deref() else {
            continue;
        };
        let attachment_id = if valid_reference_id(&attachment.id) {
            attachment.id.as_str()
        } else {
            asset_id
        };
        let usage = if attachment.role.is_some() {
            "visual_reference"
        } else {
            "exact_asset"
        };
        link_personal_asset(app, asset_id, session_id, request_id, attachment_id, usage)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "normandy-asset-library-{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
                TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn persists_hashed_original_and_preserves_historical_links_on_soft_remove() {
        let app_data = TempDir::new();
        let project_id = "a".repeat(64);
        let other_project_id = "b".repeat(64);
        let bytes = b"\x89PNG\r\n\x1a\nfixture-original-image";
        let hash = digest(bytes);
        let directory = scope_directory(&app_data.0, "project", &project_id, true)
            .unwrap()
            .unwrap();
        let other_project = scope_directory(&app_data.0, "project", &other_project_id, true)
            .unwrap()
            .unwrap();
        let personal = scope_directory(&app_data.0, "personal", &project_id, true)
            .unwrap()
            .unwrap();
        let record = AssetRecord {
            asset_id: hash.clone(),
            profile_id: "project".into(),
            project_id: project_id.clone(),
            filename: "sun.png".into(),
            mime: "image/png".into(),
            size: bytes.len(),
            sha256: hash.clone(),
            added_at: timestamp_millis(),
            available: true,
            references: vec![AssetReference {
                session_id: "ses_1".into(),
                request_id: "msg_1".into(),
                attachment_id: "att_1".into(),
                usage: "exact_asset".into(),
                linked_at: timestamp_millis(),
            }],
            exports: vec![AssetExportRecord {
                worktree_path: "C:/repo/worktree".into(),
                base_directory: "C:/repo/worktree".into(),
                relative_path: "src/assets/sun.png".into(),
                sha256: hash.clone(),
                size: bytes.len(),
                exported_at: timestamp_millis(),
            }],
        };
        write_asset_atomically(&directory, &hash, bytes).unwrap();
        save_manifest(
            &directory,
            &AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: vec![record.clone()],
            },
        )
        .unwrap();

        let reopened = load_manifest(&directory, "project", &project_id).unwrap();
        assert_eq!(reopened.assets, vec![record]);
        assert_eq!(
            summary(&directory, &reopened.assets[0]).exports[0].relative_path,
            "src/assets/sun.png"
        );
        let blob = fs::read(asset_file_path(&directory, &hash).unwrap()).unwrap();
        assert_eq!(blob, bytes);
        assert_eq!(digest(&blob), hash);
        assert!(load_manifest(&other_project, "project", &other_project_id)
            .unwrap()
            .assets
            .is_empty());
        assert!(load_manifest(&personal, "personal", &project_id)
            .unwrap()
            .assets
            .is_empty());

        let mut removed = reopened;
        removed.assets[0].available = false;
        save_manifest(&directory, &removed).unwrap();
        let recovered = load_manifest(&directory, "project", &project_id).unwrap();
        assert!(!recovered.assets[0].available);
        assert_eq!(recovered.assets[0].references[0].request_id, "msg_1");
        assert_eq!(
            fs::read(asset_file_path(&directory, &hash).unwrap()).unwrap(),
            bytes
        );
        assert!(!summary(&directory, &recovered.assets[0]).available);
    }

    #[test]
    fn blocks_path_based_ids_and_refuses_to_overwrite_hash_mismatched_blob() {
        let directory = TempDir::new();
        assert!(asset_file_path(&directory.0, "../outside").is_err());
        let bytes = b"original-bytes";
        let hash = digest(bytes);
        write_asset_atomically(&directory.0, &hash, bytes).unwrap();
        assert!(write_asset_atomically(&directory.0, &hash, b"tampered-bytes").is_err());
        assert_eq!(
            fs::read(asset_file_path(&directory.0, &hash).unwrap()).unwrap(),
            bytes
        );
    }

    #[test]
    fn exports_an_image_to_an_explicit_existing_worktree_path_without_overwriting() {
        let worktree = TempDir::new();
        let assets = worktree.0.join("src").join("assets");
        fs::create_dir_all(&assets).unwrap();
        let original = b"\x89PNG\r\n\x1a\noriginal image bytes";

        assert_eq!(
            copy_image_asset_to_worktree(
                &worktree.0,
                "src/assets/guest.png",
                "image/png",
                original
            )
            .unwrap(),
            "src/assets/guest.png"
        );
        assert_eq!(fs::read(assets.join("guest.png")).unwrap(), original);
        assert_eq!(
            copy_image_asset_to_worktree(
                &worktree.0,
                "src/assets/guest.png",
                "image/png",
                original
            )
            .unwrap(),
            "src/assets/guest.png"
        );
        assert!(copy_image_asset_to_worktree(
            &worktree.0,
            "src/assets/guest.png",
            "image/png",
            b"replacement"
        )
        .is_err());
        assert_eq!(fs::read(assets.join("guest.png")).unwrap(), original);
    }

    #[test]
    fn lists_worktree_images_by_content_hash_and_never_by_similar_filename() {
        let worktree = TempDir::new();
        let first = worktree.0.join("src/assets");
        let second = worktree.0.join("public/assets");
        let excluded = worktree.0.join("node_modules/pkg/assets");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::create_dir_all(&excluded).unwrap();
        let first_bytes = b"\x89PNG\r\n\x1a\nimage-one";
        let second_bytes = b"\x89PNG\r\n\x1a\nimage-two";
        fs::write(first.join("banner.png"), first_bytes).unwrap();
        fs::write(second.join("banner.png"), second_bytes).unwrap();
        fs::write(excluded.join("ignored.png"), first_bytes).unwrap();

        let inventory = scan_worktree_images(&worktree.0).unwrap();
        let images = inventory.assets;

        assert_eq!(images.len(), 2);
        let one = images
            .iter()
            .find(|image| image.relative_path == "src/assets/banner.png")
            .unwrap();
        let two = images
            .iter()
            .find(|image| image.relative_path == "public/assets/banner.png")
            .unwrap();
        assert_eq!(one.sha256, digest(first_bytes));
        assert_eq!(two.sha256, digest(second_bytes));
        assert_ne!(one.sha256, two.sha256);
        assert!(
            one.path
                .to_ascii_lowercase()
                .ends_with("src\\assets\\banner.png")
                || one.path.ends_with("src/assets/banner.png")
        );
        #[cfg(windows)]
        assert!(!one.path.starts_with(r"\\?\"));
        let (read_image, read_bytes) =
            read_verified_worktree_image(&worktree.0, &one.relative_path, &one.sha256).unwrap();
        assert_eq!(read_image.sha256, one.sha256);
        assert_eq!(read_bytes, first_bytes);
        assert!(
            read_verified_worktree_image(&worktree.0, &one.relative_path, &two.sha256).is_err()
        );
        assert!(read_verified_worktree_image(
            &worktree.0,
            "../public/assets/banner.png",
            &two.sha256
        )
        .is_err());
    }

    fn personal_model_fixture(
        directory: &Path,
        project_id: &str,
        bytes: &[u8],
        references: Vec<AssetReference>,
        exports: Vec<AssetExportRecord>,
    ) -> String {
        let asset_id = digest(bytes);
        fs::write(asset_file_path(directory, &asset_id).unwrap(), bytes).unwrap();
        save_manifest(
            directory,
            &AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: vec![AssetRecord {
                    asset_id: asset_id.clone(),
                    profile_id: "personal".into(),
                    project_id: project_id.into(),
                    filename: "fixture.glb".into(),
                    mime: "model/gltf-binary".into(),
                    size: bytes.len(),
                    sha256: asset_id.clone(),
                    added_at: timestamp_millis(),
                    available: true,
                    references,
                    exports,
                }],
            },
        )
        .unwrap();
        asset_id
    }

    #[test]
    fn removes_only_an_unreferenced_personal_model_fixture() {
        let app_data = TempDir::new();
        let project_id = "c".repeat(64);
        let directory = scope_directory(&app_data.0, "personal", &project_id, true)
            .unwrap()
            .unwrap();
        let fixture = b"temporary isolated personal GLB fixture";
        let asset_id =
            personal_model_fixture(&directory, &project_id, fixture, Vec::new(), Vec::new());
        let blob = asset_file_path(&directory, &asset_id).unwrap();

        let result = delete_unreferenced_personal_model_asset_in_directory(
            &directory,
            &project_id,
            &asset_id,
        )
        .unwrap();

        assert!(!blob.exists());
        assert!(!result.available);
        assert!(!result.file_available);
        assert!(load_manifest(&directory, "personal", &project_id)
            .unwrap()
            .assets
            .is_empty());
    }

    #[test]
    fn refuses_personal_model_fixture_with_history_or_export_and_preserves_bytes() {
        let app_data = TempDir::new();
        let project_id = "d".repeat(64);
        let directory = scope_directory(&app_data.0, "personal", &project_id, true)
            .unwrap()
            .unwrap();
        let fixture = b"temporary protected personal GLB fixture";
        let asset_id = digest(fixture);
        let blob = asset_file_path(&directory, &asset_id).unwrap();
        let history = AssetReference {
            session_id: "ses_fixture".into(),
            request_id: "msg_fixture".into(),
            attachment_id: "att_fixture".into(),
            usage: "exact_asset".into(),
            linked_at: timestamp_millis(),
        };
        let export = AssetExportRecord {
            worktree_path: "C:/fixture".into(),
            base_directory: "C:/fixture".into(),
            relative_path: "assets/model.glb".into(),
            sha256: asset_id.clone(),
            size: fixture.len(),
            exported_at: timestamp_millis(),
        };

        for (references, exports) in [(vec![history], Vec::new()), (Vec::new(), vec![export])] {
            personal_model_fixture(&directory, &project_id, fixture, references, exports);
            assert!(delete_unreferenced_personal_model_asset_in_directory(
                &directory,
                &project_id,
                &asset_id,
            )
            .is_err());
            assert_eq!(fs::read(&blob).unwrap(), fixture);
            assert_eq!(
                load_manifest(&directory, "personal", &project_id)
                    .unwrap()
                    .assets
                    .len(),
                1
            );
        }
    }

    #[test]
    fn permanently_removes_only_verified_unreferenced_personal_model_fixture() {
        let app_data = TempDir::new();
        let project_id = "a".repeat(64);
        let directory = scope_directory(&app_data.0, "personal", &project_id, true)
            .unwrap()
            .unwrap();
        let bytes = b"isolated temporary GLB fixture";
        let asset_id =
            personal_model_fixture(&directory, &project_id, bytes, Vec::new(), Vec::new());
        let blob = asset_file_path(&directory, &asset_id).unwrap();

        let removed = delete_unreferenced_personal_model_asset_in_directory(
            &directory,
            &project_id,
            &asset_id,
        )
        .unwrap();

        assert!(!blob.exists());
        assert!(!removed.available);
        assert!(!removed.file_available);
        assert!(load_manifest(&directory, "personal", &project_id)
            .unwrap()
            .assets
            .is_empty());
    }

    #[test]
    fn preserves_personal_model_fixture_with_historical_links_or_exports() {
        let app_data = TempDir::new();
        let project_id = "b".repeat(64);
        let directory = scope_directory(&app_data.0, "personal", &project_id, true)
            .unwrap()
            .unwrap();
        let bytes = b"historically linked temporary GLB fixture";
        let asset_id = digest(bytes);
        let blob = asset_file_path(&directory, &asset_id).unwrap();
        let reference = AssetReference {
            session_id: "ses_1".into(),
            request_id: "msg_1".into(),
            attachment_id: "att_1".into(),
            usage: "exact_asset".into(),
            linked_at: timestamp_millis(),
        };
        let export = AssetExportRecord {
            worktree_path: "C:/fixture".into(),
            base_directory: "C:/fixture".into(),
            relative_path: "assets/model.glb".into(),
            sha256: asset_id.clone(),
            size: bytes.len(),
            exported_at: timestamp_millis(),
        };

        for (references, exports) in [(vec![reference], Vec::new()), (Vec::new(), vec![export])] {
            let current_id =
                personal_model_fixture(&directory, &project_id, bytes, references, exports);
            assert_eq!(current_id, asset_id);
            assert!(delete_unreferenced_personal_model_asset_in_directory(
                &directory,
                &project_id,
                &asset_id,
            )
            .is_err());
            assert!(blob.exists());
            assert_eq!(
                load_manifest(&directory, "personal", &project_id)
                    .unwrap()
                    .assets
                    .len(),
                1
            );
        }
    }

    #[test]
    fn malformed_supported_asset_is_reported_without_hiding_valid_worktree_assets() {
        let worktree = TempDir::new();
        fs::create_dir_all(worktree.0.join("src/assets")).unwrap();
        fs::create_dir_all(worktree.0.join("public/assets/audio")).unwrap();
        fs::write(
            worktree.0.join("src/assets/valid.png"),
            b"\x89PNG\r\n\x1a\nvalid-image",
        )
        .unwrap();
        fs::write(
            worktree.0.join("public/assets/audio/broken.wav"),
            b"not-a-wave-file",
        )
        .unwrap();

        let inventory = scan_worktree_images(&worktree.0).unwrap();

        assert_eq!(inventory.assets.len(), 1);
        assert_eq!(inventory.assets[0].relative_path, "src/assets/valid.png");
        assert_eq!(inventory.assets[0].category, "images");
        assert_eq!(inventory.errors.len(), 1);
        assert!(inventory.errors[0]
            .replace('\\', "/")
            .contains("public/assets/audio/broken.wav"));
        assert!(inventory.errors[0].contains("conteúdo não corresponde"));
    }

    #[test]
    fn imports_distinct_image_and_audio_by_sha_and_copies_each_only_to_the_selected_worktree() {
        let repository = TempDir::new();
        let feature = repository.0.join("worktrees").join("feature");
        fs::create_dir_all(feature.join("public/assets")).unwrap();
        fs::create_dir_all(feature.join("src/assets")).unwrap();
        let image_bytes = b"\x89PNG\r\n\x1a\nfeature-image-original";
        let audio_bytes = b"RIFF\x04\0\0\0WAVE";
        let image_source = feature.join("public/assets/shared-name.png");
        let audio_source = feature.join("public/assets/shared-name.wav");
        fs::write(&image_source, image_bytes).unwrap();
        fs::write(&audio_source, audio_bytes).unwrap();
        let image_hash = digest(image_bytes);
        let audio_hash = digest(audio_bytes);
        assert_ne!(image_hash, audio_hash);

        let inventory = scan_worktree_images(&feature).unwrap();
        let image = inventory
            .assets
            .iter()
            .find(|item| item.sha256 == image_hash)
            .unwrap();
        let audio = inventory
            .assets
            .iter()
            .find(|item| item.sha256 == audio_hash)
            .unwrap();
        assert_eq!(image.category, "images");
        assert_eq!(image.mime, "image/png");
        assert_eq!(audio.category, "audio");
        assert_eq!(audio.mime, "audio/wav");
        assert_eq!(
            read_verified_worktree_image(&feature, &image.relative_path, &image_hash)
                .unwrap()
                .1,
            image_bytes
        );
        assert_eq!(
            read_verified_worktree_image(&feature, &audio.relative_path, &audio_hash)
                .unwrap()
                .1,
            audio_bytes
        );
        assert!(read_verified_worktree_image(&feature, &audio.relative_path, &image_hash).is_err());

        let scope_id = "c".repeat(64);
        let scope = scope_directory(&repository.0, "project", &scope_id, true)
            .unwrap()
            .unwrap();
        let records = [
            (image, image_bytes.as_slice()),
            (audio, audio_bytes.as_slice()),
        ]
        .map(|(item, bytes)| {
            write_asset_atomically(&scope, &item.sha256, bytes).unwrap();
            AssetRecord {
                asset_id: item.sha256.clone(),
                profile_id: "project".into(),
                project_id: scope_id.clone(),
                filename: item.filename.clone(),
                mime: item.mime.clone(),
                size: bytes.len(),
                sha256: item.sha256.clone(),
                added_at: timestamp_millis(),
                available: true,
                references: Vec::new(),
                exports: Vec::new(),
            }
        });
        save_manifest(
            &scope,
            &AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: records.to_vec(),
            },
        )
        .unwrap();
        let reloaded = load_manifest(&scope, "project", &scope_id).unwrap();
        assert_eq!(reloaded.assets.len(), 2);
        assert!(reloaded
            .assets
            .iter()
            .any(|asset| asset.asset_id == image_hash && asset.mime == "image/png"));
        assert!(reloaded
            .assets
            .iter()
            .any(|asset| asset.asset_id == audio_hash && asset.mime == "audio/wav"));

        assert_eq!(
            copy_image_asset_to_worktree(
                &feature,
                "src/assets/verified.png",
                "image/png",
                image_bytes
            )
            .unwrap(),
            "src/assets/verified.png"
        );
        assert_eq!(
            copy_image_asset_to_worktree(
                &feature,
                "src/assets/audio/verified.wav",
                "audio/wav",
                audio_bytes
            )
            .unwrap(),
            "src/assets/audio/verified.wav"
        );
        assert_eq!(
            fs::read(feature.join("src/assets/verified.png")).unwrap(),
            image_bytes
        );
        assert_eq!(
            fs::read(feature.join("src/assets/audio/verified.wav")).unwrap(),
            audio_bytes
        );

        let conflict = feature.join("src/assets/audio/conflict.wav");
        fs::create_dir_all(conflict.parent().unwrap()).unwrap();
        fs::write(&conflict, b"RIFFxxxxWAVEdifferent").unwrap();
        assert!(copy_image_asset_to_worktree(
            &feature,
            "src/assets/audio/conflict.wav",
            "audio/wav",
            audio_bytes
        )
        .is_err());
        assert_eq!(fs::read(conflict).unwrap(), b"RIFFxxxxWAVEdifferent");
        assert_eq!(fs::read(image_source).unwrap(), image_bytes);
        assert_eq!(fs::read(audio_source).unwrap(), audio_bytes);
    }

    #[test]
    fn asset_type_validation_checks_signatures_mime_extensions_and_per_type_limits() {
        assert!(validate_asset_bytes(Path::new("track.mp3"), "audio/mpeg", b"ID3\x04\0\0").is_ok());
        assert!(validate_asset_bytes(Path::new("track.mp3"), "audio/mpeg", b"not audio").is_err());
        assert!(validate_asset_bytes(Path::new("track.mp3"), "audio/wav", b"ID3\x04\0\0").is_err());
        assert!(validate_asset_bytes(
            Path::new("document.pdf"),
            "application/pdf",
            b"%PDF-1.7\n\0\xff"
        )
        .is_ok());
        assert!(
            validate_asset_bytes(Path::new("invalid.txt"), "text/plain", &[0xff])
                .unwrap_err()
                .contains("UTF-8")
        );
        assert_eq!(asset_max_bytes("image/png"), Some(5 * 1024 * 1024));
        assert_eq!(asset_max_bytes("video/mp4"), Some(64 * 1024 * 1024));
        assert!(asset_category_for_mime("model/gltf-binary") == Some("models"));
        assert!(asset_category_for_mime("application/pdf") == Some("documents"));
    }

    #[test]
    fn deletion_scan_skips_dependencies_caches_builds_and_temp_files_but_keeps_dj_page_css() {
        let worktree = TempDir::new();
        let public_assets = worktree.0.join("public/assets");
        let page_dir = worktree.0.join("src/pages/dj");
        let dependency = worktree.0.join("node_modules/pkg");
        let wrangler = worktree.0.join(".wrangler/tmp");
        let cache = worktree.0.join(".cache");
        let build = worktree.0.join("dist");
        let temporary = worktree.0.join("tmp");
        for directory in [
            &public_assets,
            &page_dir,
            &dependency,
            &wrangler,
            &cache,
            &build,
            &temporary,
        ] {
            fs::create_dir_all(directory).unwrap();
        }
        let image = b"\x89PNG\r\n\x1a\nactive-dj-page";
        let image_hash = digest(image);
        fs::write(public_assets.join("dj-banner.png"), image).unwrap();
        let css_path = page_dir.join("DjRoomManagementPage.css");
        let css_before =
            ".dj-banner { background-image: url('../../../public/assets/dj-banner.png'); }\n";
        fs::write(&css_path, css_before).unwrap();
        let page_path = page_dir.join("DjRoomManagementPage.tsx");
        let page_before = "export const pageTitle = 'DJ';\n";
        fs::write(&page_path, page_before).unwrap();
        fs::write(
            dependency.join("ignored.css"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            wrangler.join("ignored.css"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            cache.join("ignored.css"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            build.join("bundle.css.map"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            temporary.join("scan.tmp"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            worktree.0.join("vite-dev.log"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();
        fs::write(
            worktree.0.join("package-lock.json"),
            "url('../../../public/assets/dj-banner.png')",
        )
        .unwrap();

        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let paths = entries
            .iter()
            .map(|entry| entry.relative_path.as_str())
            .collect::<BTreeSet<_>>();
        assert!(paths.contains("src/pages/dj/DjRoomManagementPage.css"));
        assert!(paths.contains("src/pages/dj/DjRoomManagementPage.tsx"));
        assert!(!paths.iter().any(|path| path.starts_with("node_modules/")
            || path.starts_with(".wrangler/")
            || path.starts_with(".cache/")
            || path.starts_with("dist/")
            || path.starts_with("tmp/")));
        assert!(!paths.contains("vite-dev.log"));
        assert!(!paths.contains("package-lock.json"));

        let (_, candidate_paths) =
            find_exact_asset_copies(&entries, &image_hash, image.len(), &mut blockers);
        let literals = BTreeSet::from([
            image_hash,
            "dj-banner.png".to_string(),
            "public/assets/dj-banner.png".to_string(),
        ]);
        let (operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "dj-banner.png",
            &candidate_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert!(blockers.is_empty(), "{blockers:?}");
        assert!(references
            .iter()
            .any(|reference| reference.path.ends_with("DjRoomManagementPage.css")));
        let css_operation = operations
            .iter()
            .find(|operation| {
                operation
                    .relative_path
                    .ends_with("DjRoomManagementPage.css")
            })
            .unwrap();
        assert_eq!(css_operation.action, "edit-css");
        assert!(!String::from_utf8(css_operation.after.clone().unwrap())
            .unwrap()
            .contains("dj-banner.png"));
        assert_eq!(fs::read(&page_path).unwrap(), page_before.as_bytes());
        assert_eq!(
            fs::read(public_assets.join("dj-banner.png")).unwrap(),
            image
        );
    }

    #[test]
    fn dynamic_reference_in_project_source_still_blocks_after_generated_tree_is_pruned() {
        let worktree = TempDir::new();
        let source = worktree.0.join("src");
        let dependencies = worktree.0.join("node_modules/pkg");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&dependencies).unwrap();
        let dynamic_source = "const images = import.meta.glob('./assets/*.png');\n";
        fs::write(source.join("asset-loader.ts"), dynamic_source).unwrap();
        fs::write(dependencies.join("loader.ts"), dynamic_source).unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        assert!(entries
            .iter()
            .any(|entry| entry.relative_path == "src/asset-loader.ts"));
        assert!(!entries
            .iter()
            .any(|entry| entry.relative_path.starts_with("node_modules/")));
        let candidates = BTreeSet::from(["src/assets/dj-banner.png".to_string()]);
        let literals = BTreeSet::from([
            "dj-banner.png".to_string(),
            "src/assets/dj-banner.png".to_string(),
        ]);

        let (operations, _) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "dj-banner.png",
            &candidates,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert!(operations.is_empty());
        assert!(blockers
            .iter()
            .any(|blocker| blocker.contains("carregamento dinâmico")));
        assert!(has_possible_dynamic_asset_reference(
            "src/asset-loader.ts",
            "const context = require.context('./assets', true, /\\.png$/);",
            &candidates,
            "dj-banner.png",
        ));
        let public_candidate =
            BTreeSet::from(["public/assets/Fundo neon de DJ sem barra lateral.png".to_string()]);
        assert!(has_possible_dynamic_asset_reference(
            "scripts/image-loader.mjs",
            "const image = fetch('/assets/' + selectedName);",
            &public_candidate,
            "Fundo neon de DJ sem barra lateral.png",
        ));
    }

    #[test]
    fn unrelated_mobile_dev_url_and_qr_png_do_not_block_an_image_deletion() {
        let dev_mobile = r#"
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const serverProject = new URL(serverEnv.SUPABASE_URL).host
const url = `http://${lanIp}:5173/sala/${roomCode}`
await QRCode.toFile(path.join(tmpDir, 'youdj-dev-room-qr.png'), url, { width: 360, margin: 2 })
"#;
        let mut candidates = BTreeSet::new();
        candidates.insert("src/assets/Fundo neon de DJ sem barra lateral.png".to_ascii_lowercase());

        assert!(!has_possible_dynamic_asset_reference(
            "scripts/dev-mobile.mjs",
            dev_mobile,
            &candidates,
            "Fundo neon de DJ sem barra lateral.png",
        ));
    }

    #[test]
    fn external_example_image_url_in_test_fixture_does_not_count_as_worktree_asset_reference() {
        let worktree = TempDir::new();
        let image_directory = worktree.0.join("src/assets");
        let tests_directory = worktree.0.join("tests");
        fs::create_dir_all(&image_directory).unwrap();
        fs::create_dir_all(&tests_directory).unwrap();
        let image = b"\x89PNG\r\n\x1a\nselected-image";
        let asset_id = digest(image);
        let image_path = image_directory.join("image.png");
        fs::write(&image_path, image).unwrap();
        let fixture_path = tests_directory.join("asset-reference.test.ts");
        let fixture = "const fixtureUrl = 'https://example.com/image.png';\nconst fixturePath = '../src/assets/image.png';\nconst fixtureName = 'image.png';\nfetch('https://example.com/image.png');\nexpect(fixturePath).toBe('../src/assets/image.png');\nexpect(fixtureName).toBe('image.png');\n";
        fs::write(&fixture_path, fixture).unwrap();

        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, candidate_paths) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        let literals = BTreeSet::from([
            asset_id,
            "image.png".to_string(),
            "src/assets/image.png".to_string(),
        ]);
        let (operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "image.png",
            &candidate_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert_eq!(copies.len(), 1);
        assert!(operations.is_empty());
        assert!(references.is_empty());
        assert!(blockers.is_empty(), "{blockers:?}");
        assert_eq!(fs::read(image_path).unwrap(), image);
        assert_eq!(fs::read_to_string(fixture_path).unwrap(), fixture);
    }

    #[test]
    fn local_dynamic_image_fetch_remains_a_deletion_blocker() {
        let worktree = TempDir::new();
        let public_assets = worktree.0.join("public/assets");
        let source_directory = worktree.0.join("src");
        fs::create_dir_all(&public_assets).unwrap();
        fs::create_dir_all(&source_directory).unwrap();
        let image = b"\x89PNG\r\n\x1a\nselected-image";
        let asset_id = digest(image);
        let image_path = public_assets.join("image.png");
        fs::write(&image_path, image).unwrap();
        fs::write(
            source_directory.join("image-loader.ts"),
            "export const loadImage = () => fetch('/assets/image.png');\n",
        )
        .unwrap();

        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, candidate_paths) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        let literals = BTreeSet::from([
            asset_id,
            "image.png".to_string(),
            "public/assets/image.png".to_string(),
        ]);
        let (operations, _) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "image.png",
            &candidate_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert_eq!(copies.len(), 1);
        assert!(operations.is_empty());
        assert!(blockers
            .iter()
            .any(|blocker| blocker.contains("carregamento dinâmico")));
        assert_eq!(fs::read(image_path).unwrap(), image);
    }

    #[test]
    fn test_fixture_filename_used_by_unparsed_loader_remains_a_deletion_blocker() {
        let worktree = TempDir::new();
        let image_directory = worktree.0.join("src/assets");
        let tests_directory = worktree.0.join("tests");
        fs::create_dir_all(&image_directory).unwrap();
        fs::create_dir_all(&tests_directory).unwrap();
        let image = b"\x89PNG\r\n\x1a\nselected-image";
        let asset_id = digest(image);
        let image_path = image_directory.join("image.png");
        fs::write(&image_path, image).unwrap();
        fs::write(
            tests_directory.join("image-loader.test.ts"),
            "const fixturePath = '../src/assets/image.png';\nloadImage(fixturePath);\n",
        )
        .unwrap();

        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, candidate_paths) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        let literals = BTreeSet::from([
            asset_id,
            "image.png".to_string(),
            "src/assets/image.png".to_string(),
        ]);
        let (operations, _) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "image.png",
            &candidate_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert_eq!(copies.len(), 1);
        assert!(operations.is_empty());
        assert!(blockers
            .iter()
            .any(|blocker| blocker.contains("carregamento dinâmico")));
        assert_eq!(fs::read(image_path).unwrap(), image);
    }

    #[test]
    fn visual_send_metadata_is_bound_to_the_exact_attachment_and_current_worktree_file() {
        let worktree = TempDir::new();
        let assets = worktree.0.join("src/assets");
        fs::create_dir_all(&assets).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nselected-original";
        let sha256 = digest(bytes);
        let relative_path = "src/assets/banner.png".to_string();
        let path = assets
            .join("banner.png")
            .canonicalize()
            .or_else(|_| {
                fs::write(assets.join("banner.png"), bytes)?;
                assets.join("banner.png").canonicalize()
            })
            .unwrap();
        let attachment = ChatAttachmentInput {
            id: "selected-attachment".into(),
            filename: "banner.png".into(),
            mime: "image/png".into(),
            size: bytes.len(),
            data_url: format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ),
            role: Some("reference".into()),
            asset_id: Some(sha256.clone()),
            usage: Some("visual_reference".into()),
            reference_label: None,
        };
        let selection = ProjectVisualAssetSelectionInput {
            attachment_id: attachment.id.clone(),
            asset_id: sha256.clone(),
            sha256: sha256.clone(),
            path: path.to_string_lossy().into_owned(),
            relative_path: relative_path.clone(),
        };

        validate_visual_asset_selection(
            worktree.0.to_str().unwrap(),
            &[selection.clone()],
            &[attachment.clone()],
        )
        .unwrap();
        assert!(validate_visual_asset_selection(
            worktree.0.to_str().unwrap(),
            &[selection.clone()],
            &[]
        )
        .is_err());
        assert!(validate_visual_asset_selection(
            worktree.0.to_str().unwrap(),
            &[ProjectVisualAssetSelectionInput {
                path: worktree
                    .0
                    .join("src/assets/other.png")
                    .to_string_lossy()
                    .into_owned(),
                ..selection.clone()
            }],
            &[attachment.clone()]
        )
        .is_err());
        fs::write(&path, b"\x89PNG\r\n\x1a\nchanged-image").unwrap();
        assert!(validate_visual_asset_selection(
            worktree.0.to_str().unwrap(),
            &[selection],
            &[attachment]
        )
        .is_err());
    }

    #[test]
    fn copied_visual_staging_preserves_every_selected_original_sha256() {
        let staging = TempDir::new();
        fs::create_dir_all(staging.0.join("assets")).unwrap();
        let assets = [
            (
                "header",
                "header.png",
                "assets/header.png",
                b"\x89PNG\r\n\x1a\nheader original".as_slice(),
            ),
            (
                "player",
                "player.png",
                "assets/player.png",
                b"\x89PNG\r\n\x1a\nplayer original".as_slice(),
            ),
        ];
        let attachments = assets
            .iter()
            .map(|(id, filename, relative, bytes)| {
                fs::write(staging.0.join(relative), bytes).unwrap();
                ChatAttachmentInput {
                    id: format!("attachment-{id}"),
                    filename: (*filename).into(),
                    mime: "image/png".into(),
                    size: bytes.len(),
                    data_url: format!(
                        "data:image/png;base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(bytes)
                    ),
                    role: Some("reference".into()),
                    asset_id: Some(digest(bytes)),
                    usage: Some("visual_reference".into()),
                    reference_label: None,
                }
            })
            .collect::<Vec<_>>();
        let selections = assets
            .iter()
            .zip(&attachments)
            .map(
                |((_, _, relative, bytes), attachment)| ProjectVisualAssetSelectionInput {
                    attachment_id: attachment.id.clone(),
                    asset_id: digest(bytes),
                    sha256: digest(bytes),
                    path: format!("C:/repo/{relative}"),
                    relative_path: (*relative).into(),
                },
            )
            .collect::<Vec<_>>();

        validate_visual_asset_staging(&staging.0, &selections, &attachments).unwrap();
        fs::write(
            staging.0.join("assets/player.png"),
            b"\x89PNG\r\n\x1a\nregenerated",
        )
        .unwrap();
        assert!(
            validate_visual_asset_staging(&staging.0, &selections, &attachments)
                .unwrap_err()
                .contains("player.png")
        );
    }

    #[test]
    fn default_export_is_idempotent_and_uses_a_hash_suffix_for_filename_collisions() {
        let worktree = TempDir::new();
        fs::create_dir(worktree.0.join("src")).unwrap();
        let first = b"\x89PNG\r\n\x1a\nfirst original image";
        let second = b"\x89PNG\r\n\x1a\nsecond different original";
        let first_hash = digest(first);
        let second_hash = digest(second);

        let first_path = copy_image_asset_to_default_location(
            &worktree.0,
            "logo.png",
            &first_hash,
            "image/png",
            first,
        )
        .unwrap();
        assert_eq!(first_path, "src/assets/logo.png");
        assert!(
            worktree.0.is_dir(),
            "export removed its worktree root: {}",
            worktree.0.display()
        );
        assert_eq!(
            copy_image_asset_to_default_location(
                &worktree.0,
                "logo.png",
                &first_hash,
                "image/png",
                first
            )
            .unwrap(),
            first_path
        );
        let second_path = copy_image_asset_to_default_location(
            &worktree.0,
            "logo.png",
            &second_hash,
            "image/png",
            second,
        )
        .unwrap();
        assert_eq!(
            second_path,
            format!("src/assets/logo-{}.png", &second_hash[..12])
        );
        assert_eq!(fs::read(worktree.0.join(&first_path)).unwrap(), first);
        assert_eq!(fs::read(worktree.0.join(&second_path)).unwrap(), second);
    }

    #[test]
    fn default_export_reuses_an_existing_worktree_image_with_the_same_original_bytes() {
        let worktree = TempDir::new();
        let public = worktree.0.join("public");
        fs::create_dir(&public).unwrap();
        let original = b"\x89PNG\r\n\x1a\nsame source image";
        fs::write(public.join("existing-copy.png"), original).unwrap();
        let hash = digest(original);

        assert_eq!(
            copy_image_asset_to_default_location(
                &worktree.0,
                "room.png",
                &hash,
                "image/png",
                original
            )
            .unwrap(),
            "public/existing-copy.png"
        );
        assert!(!worktree.0.join("assets").exists());
    }

    #[test]
    fn rejects_asset_export_paths_that_escape_or_target_private_metadata() {
        let worktree = TempDir::new();
        assert!(
            copy_image_asset_to_worktree(&worktree.0, "../outside.png", "image/png", b"image")
                .is_err()
        );
        assert!(copy_image_asset_to_worktree(
            &worktree.0,
            ".git/config.png",
            "image/png",
            b"image"
        )
        .is_err());
        assert!(copy_image_asset_to_worktree(
            &worktree.0,
            "src/assets/file.jpg",
            "image/png",
            b"image"
        )
        .is_err());
    }

    #[test]
    fn removes_only_a_verified_background_url_and_preserves_the_existing_background_color() {
        let css = ".hero {\n  background-color: #06101d;\n  background-image: url('../assets/sun.png');\n  color: #fff;\n}\n";
        let candidates = BTreeSet::from(["src/assets/sun.png".to_string()]);
        let (after, references) =
            rewrite_css_asset_urls(css, "src/styles/hero.css", &candidates, &BTreeSet::new())
                .unwrap();

        assert!(!after.contains("sun.png"));
        assert!(after.contains("background-color: #06101d;"));
        assert!(after.contains("color: #fff;"));
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].line, 3);
        assert_eq!(references[0].kind, "background-image");
    }

    #[test]
    fn removes_a_public_root_background_url_only_when_its_exact_public_path_is_selected() {
        let css = ".banner { background-image: url('/assets/banner.png'); }";
        let (rewritten, references) = rewrite_css_asset_urls(
            css,
            "src/styles/banner.css",
            &BTreeSet::from(["public/assets/banner.png".to_string()]),
            &BTreeSet::new(),
        )
        .unwrap();

        assert!(!rewritten.contains("banner.png"));
        assert_eq!(references[0].kind, "background-image");
    }

    #[test]
    fn blocks_mixed_background_values_instead_of_changing_other_visuals() {
        let css =
            ".hero { background: url('../assets/sun.png') center / cover no-repeat #06101d; }";
        let candidates = BTreeSet::from(["src/assets/sun.png".to_string()]);
        assert!(
            rewrite_css_asset_urls(css, "src/styles/hero.css", &candidates, &BTreeSet::new())
                .unwrap_err()
                .contains("valores além do asset")
        );
    }

    #[test]
    fn matches_every_exact_hash_copy_without_selecting_a_different_image() {
        let worktree = TempDir::new();
        let original = b"selected image exact bytes";
        let different = b"another image, different bytes";
        fs::create_dir_all(worktree.0.join("src/assets")).unwrap();
        fs::create_dir_all(worktree.0.join("public/media")).unwrap();
        fs::write(worktree.0.join("src/assets/selected.png"), original).unwrap();
        fs::write(worktree.0.join("public/media/renamed.data"), original).unwrap();
        fs::write(worktree.0.join("public/media/other.png"), different).unwrap();
        let (entries, blockers) = scan_worktree_files(&worktree.0).unwrap();
        let mut blockers = blockers;
        let (copies, paths) =
            find_exact_asset_copies(&entries, &digest(original), original.len(), &mut blockers);

        assert!(blockers.is_empty());
        assert_eq!(copies.len(), 2);
        assert!(paths.contains("src/assets/selected.png"));
        assert!(paths.contains("public/media/renamed.data"));
        assert!(!paths.contains("public/media/other.png"));
    }

    #[test]
    fn complete_asset_deletion_edits_css_removes_only_hash_matches_and_removes_library_blob() {
        let app_data = TempDir::new();
        let worktree = TempDir::new();
        let project_id = "c".repeat(64);
        let image = b"\x89PNG\r\n\x1a\ntransaction-image";
        let asset_id = digest(image);
        let scope = scope_directory(&app_data.0, "project", &project_id, true)
            .unwrap()
            .unwrap();
        let copies_dir = worktree.0.join("src/assets");
        let style_dir = worktree.0.join("src/styles");
        let component_dir = worktree.0.join("src/components");
        fs::create_dir_all(&copies_dir).unwrap();
        fs::create_dir_all(&style_dir).unwrap();
        fs::create_dir_all(&component_dir).unwrap();
        let selected_copy = copies_dir.join("selected.png");
        let other_copy = copies_dir.join("other.png");
        fs::write(&selected_copy, image).unwrap();
        fs::write(&other_copy, b"different image").unwrap();
        let css_path = style_dir.join("hero.css");
        let css_before = b".hero { background-color: #06101d; background-image: url('../assets/selected.png'); }\n".to_vec();
        fs::write(&css_path, &css_before).unwrap();
        let component_path = component_dir.join("Hero.tsx");
        let component_before = "import selected from '../assets/selected.png';\nexport function Hero() { return <section><img src={selected} alt=\"hero\" /><h1>Keep this heading</h1></section>; }\n".to_string();
        fs::write(&component_path, &component_before).unwrap();
        let record = AssetRecord {
            asset_id: asset_id.clone(),
            profile_id: "project".into(),
            project_id: project_id.clone(),
            filename: "selected.png".into(),
            mime: "image/png".into(),
            size: image.len(),
            sha256: asset_id.clone(),
            added_at: timestamp_millis(),
            available: true,
            references: Vec::new(),
            exports: Vec::new(),
        };
        write_asset_atomically(&scope, &asset_id, image).unwrap();
        let manifest = AssetManifest {
            schema_version: SCHEMA_VERSION,
            assets: vec![record.clone()],
        };
        save_manifest(&scope, &manifest).unwrap();
        let manifest_before = fs::read(manifest_path(&scope)).unwrap();
        let manifest_after = serde_json::to_vec(&AssetManifest {
            schema_version: SCHEMA_VERSION,
            assets: Vec::new(),
        })
        .unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (mut operations, copy_paths) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        let mut literals = BTreeSet::from([asset_id.clone(), record.filename.to_lowercase()]);
        literals.extend(copy_paths.iter().cloned());
        let (mut reference_operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            &record.filename,
            &copy_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );
        assert!(blockers.is_empty(), "{blockers:?}");
        operations.append(&mut reference_operations);
        operations.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
        let worktree_root = worktree.0.canonicalize().unwrap();
        let worktree_path = worktree_root.to_string_lossy().into_owned();
        let token = plan_token(
            &asset_id,
            &worktree_path,
            &manifest_before,
            image,
            &operations,
        )
        .unwrap();
        let prepared = PreparedAssetDeletion {
            public: ProjectAssetDeletionPlan {
                plan_token: token.clone(),
                asset_id: asset_id.clone(),
                filename: record.filename.clone(),
                sha256: asset_id.clone(),
                worktree_path,
                historical_reference_count: 0,
                files: Vec::new(),
                references,
                blockers,
                notes: Vec::new(),
                can_execute: true,
            },
            worktree_root,
            scope_directory: scope.clone(),
            manifest_before,
            manifest_after,
            blob_before: image.to_vec(),
            operations,
        };

        let result = execute_prepared_deletion(prepared, &token).unwrap();

        assert!(!selected_copy.exists());
        assert_eq!(fs::read(&other_copy).unwrap(), b"different image");
        let css_after = fs::read_to_string(css_path).unwrap();
        assert!(!css_after.contains("selected.png"));
        assert!(css_after.contains("background-color: #06101d"));
        let component_after = fs::read_to_string(component_path).unwrap();
        assert!(!component_after.contains("import selected"));
        assert!(!component_after.contains("<img"));
        assert!(component_after.contains("Keep this heading"));
        assert!(!asset_file_path(&scope, &asset_id).unwrap().exists());
        assert!(load_manifest(&scope, "project", &project_id)
            .unwrap()
            .assets
            .is_empty());
        assert_eq!(
            result.edited_files,
            vec!["src/components/Hero.tsx", "src/styles/hero.css"]
        );
    }

    #[test]
    fn rolls_back_all_changes_if_a_new_matching_copy_appears_during_confirmation() {
        let app_data = TempDir::new();
        let worktree = TempDir::new();
        let project_id = "d".repeat(64);
        let image = b"\x89PNG\r\n\x1a\ntransaction-image-race";
        let asset_id = digest(image);
        let scope = scope_directory(&app_data.0, "project", &project_id, true)
            .unwrap()
            .unwrap();
        let assets = worktree.0.join("src/assets");
        let styles = worktree.0.join("src/styles");
        let components = worktree.0.join("src/components");
        fs::create_dir_all(&assets).unwrap();
        fs::create_dir_all(&styles).unwrap();
        fs::create_dir_all(&components).unwrap();
        let selected = assets.join("selected.png");
        let css_path = styles.join("hero.css");
        let css_before = b".hero { background-color: #06101d; background-image: url('../assets/selected.png'); }\n".to_vec();
        fs::write(&selected, image).unwrap();
        fs::write(&css_path, &css_before).unwrap();
        let source_path = components.join("Hero.tsx");
        let source_before = "import hero from '../assets/selected.png';\nexport function Hero() { return <img src={hero} alt=\"hero\" />; }\n";
        fs::write(&source_path, source_before).unwrap();
        let record = AssetRecord {
            asset_id: asset_id.clone(),
            profile_id: "project".into(),
            project_id: project_id.clone(),
            filename: "selected.png".into(),
            mime: "image/png".into(),
            size: image.len(),
            sha256: asset_id.clone(),
            added_at: timestamp_millis(),
            available: true,
            references: Vec::new(),
            exports: Vec::new(),
        };
        write_asset_atomically(&scope, &asset_id, image).unwrap();
        let manifest_before = serde_json::to_vec(&AssetManifest {
            schema_version: SCHEMA_VERSION,
            assets: vec![record.clone()],
        })
        .unwrap();
        save_manifest(
            &scope,
            &AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: vec![record.clone()],
            },
        )
        .unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (mut operations, candidates) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        let mut literals = BTreeSet::from([asset_id.clone(), record.filename.to_lowercase()]);
        literals.extend(candidates.iter().cloned());
        let (mut reference_operations, refs) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            &record.filename,
            &candidates,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );
        assert!(blockers.is_empty(), "{blockers:?}");
        operations.append(&mut reference_operations);
        operations.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
        let worktree_root = worktree.0.canonicalize().unwrap();
        let worktree_path = worktree_root.to_string_lossy().into_owned();
        let token = plan_token(
            &asset_id,
            &worktree_path,
            &manifest_before,
            image,
            &operations,
        )
        .unwrap();
        let prepared = PreparedAssetDeletion {
            public: ProjectAssetDeletionPlan {
                plan_token: token.clone(),
                asset_id: asset_id.clone(),
                filename: record.filename.clone(),
                sha256: asset_id.clone(),
                worktree_path,
                historical_reference_count: 0,
                files: Vec::new(),
                references: refs,
                blockers: Vec::new(),
                notes: Vec::new(),
                can_execute: true,
            },
            worktree_root,
            scope_directory: scope.clone(),
            manifest_before,
            manifest_after: serde_json::to_vec(&AssetManifest {
                schema_version: SCHEMA_VERSION,
                assets: Vec::new(),
            })
            .unwrap(),
            blob_before: image.to_vec(),
            operations,
        };
        let late_copy = assets.join("late-copy.png");
        fs::write(&late_copy, image).unwrap();

        let error = execute_prepared_deletion(prepared, &token).unwrap_err();

        assert!(error.contains("verificação final encontrou cópias"));
        assert_eq!(fs::read(&selected).unwrap(), image);
        assert_eq!(fs::read(&late_copy).unwrap(), image);
        assert_eq!(fs::read(&css_path).unwrap(), css_before);
        assert_eq!(fs::read(&source_path).unwrap(), source_before.as_bytes());
        assert_eq!(
            fs::read(asset_file_path(&scope, &asset_id).unwrap()).unwrap(),
            image
        );
        assert_eq!(
            load_manifest(&scope, "project", &project_id)
                .unwrap()
                .assets,
            vec![record]
        );
        assert!(!scope.join("deletion-recovery").exists());
    }

    #[test]
    fn blocks_unparsed_tsx_references_instead_of_deleting_a_referenced_file() {
        let worktree = TempDir::new();
        let source = worktree.0.join("src");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("Hero.tsx"),
            "import hero from './assets/sun.png';\nexport const icon = hero;\n",
        )
        .unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let candidate_paths = BTreeSet::from(["src/assets/sun.png".to_string()]);
        let literals = BTreeSet::from(["sun.png".to_string(), "src/assets/sun.png".to_string()]);
        let (operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "sun.png",
            &candidate_paths,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert!(operations.is_empty());
        assert_eq!(references.len(), 1);
        assert!(blockers
            .iter()
            .any(|blocker| blocker.contains("outros usos")));
    }

    #[test]
    fn removes_static_tsx_image_import_and_img_element_without_touching_unrelated_ui_or_images() {
        let worktree = TempDir::new();
        let assets = worktree.0.join("src/assets");
        let components = worktree.0.join("src/components");
        fs::create_dir_all(&assets).unwrap();
        fs::create_dir_all(&components).unwrap();
        let image = b"\x89PNG\r\n\x1a\nselected-logo";
        let unrelated_image = b"\x89PNG\r\n\x1a\nunrelated-icon";
        let asset_id = digest(image);
        fs::write(assets.join("logo.png"), image).unwrap();
        fs::write(assets.join("other.png"), unrelated_image).unwrap();
        let component_path = components.join("Header.tsx");
        let component_before = "import logo from '../assets/logo.png';\nexport function Header() { return <header><span>Keep this title</span><img src={logo} alt=\"brand\" /><img src=\"../assets/logo.png\" alt=\"direct brand\" /><p>Keep this content</p></header>; }\n";
        let unrelated_path = components.join("Footer.tsx");
        let unrelated_before = "export function Footer() { return <footer><img src=\"../assets/other.png\" alt=\"icon\" /><span>Unrelated footer</span></footer>; }\n";
        fs::write(&component_path, component_before).unwrap();
        fs::write(&unrelated_path, unrelated_before).unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, candidates) =
            find_exact_asset_copies(&entries, &asset_id, image.len(), &mut blockers);
        assert_eq!(copies.len(), 1);
        let literals = BTreeSet::from([
            asset_id.clone(),
            "logo.png".to_string(),
            "src/assets/logo.png".to_string(),
        ]);
        let (operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "logo.png",
            &candidates,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert!(blockers.is_empty(), "{blockers:?}");
        assert_eq!(operations.len(), 1);
        assert_eq!(operations[0].action, "edit-source");
        assert!(references
            .iter()
            .any(|reference| reference.kind == "static-image-import"));
        assert!(references
            .iter()
            .any(|reference| reference.kind == "image-element-src"));
        let edited = String::from_utf8(operations[0].after.clone().unwrap()).unwrap();
        assert!(!edited.contains("import logo"));
        assert!(!edited.contains("<img"));
        assert!(edited.contains("Keep this title"));
        assert!(edited.contains("Keep this content"));
        assert_eq!(
            fs::read(&unrelated_path).unwrap(),
            unrelated_before.as_bytes()
        );
        assert_eq!(fs::read(assets.join("other.png")).unwrap(), unrelated_image);
        assert_eq!(
            fs::read(component_path).unwrap(),
            component_before.as_bytes()
        );
    }

    #[test]
    fn blocks_ambiguous_root_css_url_when_another_asset_has_the_same_path_suffix() {
        let worktree = TempDir::new();
        let selected_directory = worktree.0.join("src/assets");
        let public_directory = worktree.0.join("public/assets");
        let styles = worktree.0.join("src/styles");
        fs::create_dir_all(&selected_directory).unwrap();
        fs::create_dir_all(&public_directory).unwrap();
        fs::create_dir_all(&styles).unwrap();
        let selected_bytes = b"\x89PNG\r\n\x1a\nselected-logo";
        let unrelated_bytes = b"\x89PNG\r\n\x1a\nunrelated-logo";
        let asset_id = digest(selected_bytes);
        fs::write(selected_directory.join("logo.png"), selected_bytes).unwrap();
        let unrelated_path = public_directory.join("logo.png");
        fs::write(&unrelated_path, unrelated_bytes).unwrap();
        let css_path = styles.join("logo.css");
        let css_before = ".logo { background-image: url('/assets/logo.png'); }\n";
        fs::write(&css_path, css_before).unwrap();
        let (entries, mut blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, candidates) =
            find_exact_asset_copies(&entries, &asset_id, selected_bytes.len(), &mut blockers);
        let literals = BTreeSet::from([
            asset_id.clone(),
            "logo.png".to_string(),
            "src/assets/logo.png".to_string(),
        ]);
        let (reference_operations, references) = worktree_scan_text_files(
            &worktree.0,
            &entries,
            "logo.png",
            &candidates,
            &BTreeSet::new(),
            &literals,
            &mut blockers,
        );

        assert_eq!(copies.len(), 1);
        assert!(reference_operations.is_empty());
        assert!(!references.is_empty());
        assert!(blockers
            .iter()
            .any(|blocker| blocker.contains("não foi comprovada")
                || blocker.contains("fora de uma transformação")));
        assert_eq!(fs::read(&unrelated_path).unwrap(), unrelated_bytes);
        assert_eq!(fs::read_to_string(css_path).unwrap(), css_before);
    }

    #[test]
    fn removes_a_simple_background_image_declaration_without_changing_dark_background_color() {
        let css = ".hero {\n  background-color: #06101d;\n  background-image: url('../assets/sun.png');\n  color: #fff;\n}\n";
        let candidates = BTreeSet::from(["src/assets/sun.png".to_string()]);
        let (after, references) =
            rewrite_css_asset_urls(css, "src/styles/hero.css", &candidates, &BTreeSet::new())
                .unwrap();

        assert!(!after.contains("sun.png"));
        assert!(after.contains("background-color: #06101d;"));
        assert!(after.contains("color: #fff;"));
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].line, 3);
        assert_eq!(references[0].kind, "background-image");
    }

    #[test]
    fn blocks_mixed_css_layers_instead_of_replacing_other_visual_resources() {
        let css =
            ".hero { background: url('../assets/sun.png') center / cover no-repeat #06101d; }";
        let candidates = BTreeSet::from(["src/assets/sun.png".to_string()]);
        assert!(
            rewrite_css_asset_urls(css, "src/styles/hero.css", &candidates, &BTreeSet::new())
                .unwrap_err()
                .contains("valores além do asset")
        );
    }

    #[test]
    fn finds_every_byte_identical_copy_and_does_not_select_a_different_image() {
        let worktree = TempDir::new();
        let original = b"the selected exact image bytes";
        let different = b"another distinct image bytes";
        fs::create_dir_all(worktree.0.join("src/assets")).unwrap();
        fs::create_dir_all(worktree.0.join("public/media")).unwrap();
        fs::write(worktree.0.join("src/assets/selected.png"), original).unwrap();
        fs::write(worktree.0.join("public/media/renamed.bin"), original).unwrap();
        fs::write(worktree.0.join("public/media/other.png"), different).unwrap();
        let (entries, blockers) = scan_worktree_files(&worktree.0).unwrap();
        let (copies, paths) = find_exact_asset_copies(
            &entries,
            &digest(original),
            original.len(),
            &mut blockers.clone(),
        );

        assert_eq!(copies.len(), 2);
        assert!(paths.contains("src/assets/selected.png"));
        assert!(paths.contains("public/media/renamed.bin"));
        assert!(!paths.contains("public/media/other.png"));
    }

    #[test]
    fn reference_tags_are_parsed_by_usage_and_asset_and_attachment_ids_survive_in_history() {
        let asset_id = "a".repeat(64);
        let description = format!("normandy-mirror-role:target;normandy-asset-usage:visual-reference;normandy-project-asset:{asset_id};normandy-attachment-id:att_1");
        let tags = description.split(';').map(str::trim).collect::<Vec<_>>();
        assert!(tags.contains(&"normandy-mirror-role:target"));
        assert!(tags.contains(&"normandy-asset-usage:visual-reference"));
        assert_eq!(
            tags.iter()
                .find_map(|tag| tag.strip_prefix("normandy-project-asset:")),
            Some(asset_id.as_str())
        );
        assert_eq!(
            tags.iter()
                .find_map(|tag| tag.strip_prefix("normandy-attachment-id:")),
            Some("att_1")
        );
    }
}
