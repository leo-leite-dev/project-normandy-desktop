use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_IMAGE_ASSET_BYTES: u64 = 5 * 1024 * 1024;
const MAX_PROJECT_FILES: usize = 12_000;
const MAX_PROJECT_BYTES: u64 = 48 * 1024 * 1024;
const MAX_CHANGES: usize = 160;
const MAX_RECORD_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct TaskFileChange {
    pub path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub before: Option<String>,
    pub after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_encoding: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum TaskChangeCaptureStatus {
    Captured,
    NoChanges,
    Unavailable,
}

impl Default for TaskChangeCaptureStatus {
    fn default() -> Self {
        Self::Captured
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct TaskChangeRecord {
    pub project_id: String,
    pub session_id: String,
    pub request_id: String,
    pub changes: Vec<TaskFileChange>,
    #[serde(default)]
    pub capture_status: TaskChangeCaptureStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture_reason: Option<String>,
}

#[derive(Default)]
pub(super) struct Snapshot {
    files: BTreeMap<String, Vec<u8>>,
    base64_files: HashSet<String>,
    suppressed: HashSet<String>,
}

pub(super) fn ignored_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "out"
            | ".next"
            | ".nuxt"
            | ".turbo"
            | "coverage"
            | "vendor"
    )
}

pub(crate) fn sensitive_path(relative: &str) -> bool {
    let name = relative
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(relative)
        .to_ascii_lowercase();
    relative.split('/').any(|component| {
        let component = component.to_ascii_lowercase();
        component.starts_with(".env")
            || matches!(
                component.as_str(),
                ".npmrc"
                    | ".netrc"
                    | ".pypirc"
                    | "credentials"
                    | "credentials.json"
                    | "secrets.json"
            )
            || component == "config"
            || component.starts_with("config.")
            || component.starts_with("settings.")
            || component.starts_with("appsettings.")
            || [
                ".pem",
                ".key",
                ".p12",
                ".pfx",
                ".cer",
                ".crt",
                ".keystore",
                ".jks",
            ]
            .iter()
            .any(|extension| component.ends_with(extension))
            || [
                "credential",
                "secret",
                "password",
                "token",
                "auth",
                "private_key",
                "private-key",
            ]
            .iter()
            .any(|needle| component.contains(needle))
    }) || name.starts_with("config.")
}

pub(super) fn binary(bytes: &[u8]) -> bool {
    bytes.contains(&0) || std::str::from_utf8(bytes).is_err()
}

pub(super) fn image_extension(relative: &str) -> bool {
    matches!(
        relative
            .rsplit('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "webp"
    )
}

pub(super) fn valid_image_asset(relative: &str, bytes: &[u8]) -> bool {
    match relative
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

pub(crate) fn contains_secret_marker(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "-----begin private key-----",
        "-----begin rsa private key-----",
        "-----begin openvpn static key-----",
        "ghp_",
        "github_pat_",
        "sk_live_",
        "akia",
    ]
    .iter()
    .any(|marker| lower.contains(&marker.to_ascii_lowercase()))
        || text.lines().any(|line| {
            let normalized = line
                .trim()
                .trim_start_matches(['"', '\'', '{', ' '])
                .to_ascii_lowercase();
            [
                "api_key",
                "api-key",
                "apikey",
                "access_token",
                "accesstoken",
                "refresh_token",
                "refreshtoken",
                "token",
                "client_secret",
                "clientsecret",
                "secret",
                "password",
                "passwd",
                "credential",
                "authorization",
                "auth_token",
                "authtoken",
                "auth_key",
                "authkey",
                "database_url",
                "connection_string",
                "private_key",
                "privatekey",
            ]
            .iter()
            .any(|marker| normalized.contains(marker))
                && (normalized.contains('=') || normalized.contains(':'))
                || (normalized.contains("://") && normalized.contains('@'))
        })
}

fn collect(root: &Path, include_image_assets: bool) -> Result<Snapshot, String> {
    let root = root
        .canonicalize()
        .map_err(|_| "O diretório do projeto não pôde ser validado.".to_string())?;
    if !root.is_dir() {
        return Err("O diretório do projeto não é uma pasta válida.".into());
    }
    let mut snapshot = Snapshot::default();
    let mut pending = vec![root.clone()];
    let mut total_bytes = 0u64;
    while let Some(directory) = pending.pop() {
        let directory = directory.canonicalize().map_err(|_| {
            "A captura foi suspensa porque uma pasta mudou durante a leitura.".to_string()
        })?;
        if !directory.starts_with(&root) {
            return Err("A captura foi suspensa porque um caminho saiu do projeto.".into());
        }
        let entries = fs::read_dir(&directory).map_err(|_| {
            "A captura foi suspensa porque parte do projeto não pôde ser enumerada.".to_string()
        })?;
        for entry in entries {
            let entry = entry.map_err(|_| {
                "A captura foi suspensa porque a árvore do projeto mudou durante a leitura."
                    .to_string()
            })?;
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).map_err(|_| {
                "A captura foi suspensa porque um caminho mudou durante a leitura.".to_string()
            })?;
            let relative = path
                .strip_prefix(&root)
                .map_err(|_| "Caminho fora do projeto.".to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            if metadata.file_type().is_symlink() {
                snapshot.suppressed.insert(relative);
                continue;
            }
            if metadata.is_dir() {
                if !ignored_directory(entry.file_name().to_string_lossy().as_ref()) {
                    pending.push(path);
                } else {
                    snapshot.suppressed.insert(relative);
                }
                continue;
            }
            if !metadata.is_file() {
                continue;
            }
            if sensitive_path(&relative) {
                snapshot.suppressed.insert(relative);
                continue;
            }
            let file_limit = if include_image_assets && image_extension(&relative) {
                MAX_IMAGE_ASSET_BYTES
            } else {
                MAX_FILE_BYTES
            };
            if metadata.len() > file_limit {
                snapshot.suppressed.insert(relative);
                continue;
            }
            let canonical_file = path.canonicalize().map_err(|_| {
                "A captura foi suspensa porque um arquivo mudou durante a leitura.".to_string()
            })?;
            if !canonical_file.starts_with(&root) {
                snapshot.suppressed.insert(relative);
                continue;
            }
            let content = fs::read(canonical_file).map_err(|_| {
                "A captura foi suspensa porque um arquivo do projeto não pôde ser lido.".to_string()
            })?;
            if image_extension(&relative) {
                if !include_image_assets
                    || content.len() as u64 > MAX_IMAGE_ASSET_BYTES
                    || !valid_image_asset(&relative, &content)
                {
                    snapshot.suppressed.insert(relative);
                    continue;
                }
                total_bytes = total_bytes.saturating_add(content.len() as u64);
                snapshot.base64_files.insert(relative.clone());
                snapshot.files.insert(relative, content);
                if snapshot.files.len() > MAX_PROJECT_FILES || total_bytes > MAX_PROJECT_BYTES {
                    return Err("A captura foi suspensa porque o projeto excede os limites seguros de leitura.".into());
                }
                continue;
            }
            if binary(&content) {
                snapshot.suppressed.insert(relative);
                continue;
            }
            let text =
                std::str::from_utf8(&content).map_err(|_| "Arquivo não textual.".to_string())?;
            if contains_secret_marker(text) {
                snapshot.suppressed.insert(relative);
                continue;
            }
            total_bytes = total_bytes.saturating_add(content.len() as u64);
            snapshot.files.insert(relative, content);
            if snapshot.files.len() > MAX_PROJECT_FILES || total_bytes > MAX_PROJECT_BYTES {
                return Err(
                    "A captura foi suspensa porque o projeto excede os limites seguros de leitura."
                        .into(),
                );
            }
        }
    }
    Ok(snapshot)
}

pub(super) fn begin(root: &Path) -> Result<Snapshot, String> {
    collect(root, false)
}
pub(super) fn begin_visual(root: &Path) -> Result<Snapshot, String> {
    collect(root, true)
}

pub(crate) fn same_eligible_project_content(left: &Path, right: &Path) -> Result<bool, String> {
    let mut left = collect(left, true)?;
    let mut right = collect(right, true)?;
    left.suppressed.remove(".git");
    right.suppressed.remove(".git");
    Ok(left.files == right.files && left.suppressed == right.suppressed)
}

pub(super) fn finish(
    root: &Path,
    baseline: Result<Snapshot, String>,
    project_id: &str,
    session_id: &str,
    request_id: &str,
) -> TaskChangeRecord {
    finish_with_limits(
        root,
        baseline,
        project_id,
        session_id,
        request_id,
        false,
        MAX_RECORD_BYTES,
    )
}

pub(super) fn finish_visual(
    root: &Path,
    baseline: Result<Snapshot, String>,
    project_id: &str,
    session_id: &str,
    request_id: &str,
) -> TaskChangeRecord {
    finish_with_limits(
        root,
        baseline,
        project_id,
        session_id,
        request_id,
        true,
        20 * 1024 * 1024,
    )
}

fn finish_with_limits(
    root: &Path,
    baseline: Result<Snapshot, String>,
    project_id: &str,
    session_id: &str,
    request_id: &str,
    include_image_assets: bool,
    max_record_bytes: usize,
) -> TaskChangeRecord {
    let unavailable = |reason: String| TaskChangeRecord {
        project_id: project_id.into(),
        session_id: session_id.into(),
        request_id: request_id.into(),
        changes: Vec::new(),
        capture_status: TaskChangeCaptureStatus::Unavailable,
        capture_reason: Some(reason),
    };
    let baseline = match baseline {
        Ok(snapshot) => snapshot,
        Err(reason) => {
            return unavailable(format!("Snapshot inicial não pôde ser capturado: {reason}"))
        }
    };
    let current = match collect(root, include_image_assets) {
        Ok(snapshot) => snapshot,
        Err(reason) => {
            return unavailable(format!("Snapshot final não pôde ser capturado: {reason}"))
        }
    };
    let had_suppressed_paths = !baseline.suppressed.is_empty() || !current.suppressed.is_empty();
    let mut suppressed = baseline.suppressed;
    suppressed.extend(current.suppressed);
    let base64_files = baseline
        .base64_files
        .union(&current.base64_files)
        .cloned()
        .collect::<HashSet<_>>();
    let paths: BTreeMap<String, ()> = baseline
        .files
        .keys()
        .chain(current.files.keys())
        .map(|path| (path.clone(), ()))
        .collect();
    let mut changes = Vec::new();
    for path in paths.keys().filter(|path| {
        !suppressed
            .iter()
            .any(|excluded| *path == excluded || path.starts_with(&format!("{excluded}/")))
    }) {
        let before = baseline.files.get(path);
        let after = current.files.get(path);
        if before == after {
            continue;
        }
        let content_encoding = base64_files.contains(path).then(|| "base64".to_string());
        let encode = |bytes: &Vec<u8>| {
            if content_encoding.is_some() {
                base64::engine::general_purpose::STANDARD.encode(bytes.as_slice())
            } else {
                String::from_utf8_lossy(bytes).into_owned()
            }
        };
        let kind = match (before, after) {
            (None, Some(_)) => "added",
            (Some(_), None) => "removed",
            _ => "modified",
        };
        changes.push(TaskFileChange {
            path: path.clone(),
            kind: kind.into(),
            previous_path: None,
            before: before.map(encode),
            after: after.map(encode),
            content_encoding,
        });
    }
    if changes.is_empty() {
        return TaskChangeRecord {
            project_id: project_id.into(),
            session_id: session_id.into(),
            request_id: request_id.into(),
            changes,
            capture_status: TaskChangeCaptureStatus::NoChanges,
            capture_reason: Some(if had_suppressed_paths {
                "Nenhuma diferença elegível foi detectada; alguns caminhos foram excluídos pelos filtros de segurança e diretórios ignorados.".into()
            } else {
                "Nenhuma diferença elegível foi detectada entre os snapshots inicial e final."
                    .into()
            }),
        };
    }
    // A rename is reported only for a unique byte-identical removed/added pair.
    let removed: Vec<_> = changes
        .iter()
        .enumerate()
        .filter(|(_, c)| c.kind == "removed")
        .map(|(i, c)| (i, c.before.clone().unwrap_or_default()))
        .collect();
    let added: Vec<_> = changes
        .iter()
        .enumerate()
        .filter(|(_, c)| c.kind == "added")
        .map(|(i, c)| (i, c.after.clone().unwrap_or_default()))
        .collect();
    let mut renamed_indices = HashSet::new();
    for (old_index, old_content) in &removed {
        let matches: Vec<_> = added
            .iter()
            .filter(|(_, content)| content == old_content)
            .collect();
        let reverse_count = removed
            .iter()
            .filter(|(_, content)| content == old_content)
            .count();
        if matches.len() == 1 && reverse_count == 1 {
            let (new_index, _) = matches[0];
            let old_path = changes[*old_index].path.clone();
            changes[*new_index].kind = "renamed".into();
            changes[*new_index].previous_path = Some(old_path);
            changes[*new_index].before = changes[*old_index].before.clone();
            changes[*new_index].content_encoding = changes[*old_index].content_encoding.clone();
            renamed_indices.insert(*old_index);
        }
    }
    changes = changes
        .into_iter()
        .enumerate()
        .filter_map(|(i, change)| (!renamed_indices.contains(&i)).then_some(change))
        .collect();
    if changes.len() > MAX_CHANGES
        || changes
            .iter()
            .map(|change| {
                change
                    .before
                    .as_ref()
                    .map_or(0, String::len)
                    .saturating_add(change.after.as_ref().map_or(0, String::len))
            })
            .sum::<usize>()
            > max_record_bytes
    {
        return unavailable(
            "O diff excedeu os limites seguros de arquivos ou conteúdo e não foi registrado."
                .into(),
        );
    }
    TaskChangeRecord {
        project_id: project_id.into(),
        session_id: session_id.into(),
        request_id: request_id.into(),
        changes,
        capture_status: TaskChangeCaptureStatus::Captured,
        capture_reason: None,
    }
}

pub(super) fn project_id(root: &Path) -> Option<String> {
    let canonical = root.canonicalize().ok()?;
    Some(hex(&Sha256::digest(canonical.to_string_lossy().as_bytes())))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn persist(directory: &Path, record: &TaskChangeRecord) -> Result<(), String> {
    fs::create_dir_all(directory)
        .map_err(|_| "Não foi possível criar o armazenamento local de alterações.".to_string())?;
    let key = format!(
        "{}-{}",
        hex(&Sha256::digest(record.session_id.as_bytes())),
        hex(&Sha256::digest(record.request_id.as_bytes()))
    );
    let target = directory.join(format!("{key}.json"));
    let target_metadata = fs::symlink_metadata(&target);
    match target_metadata {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("O registro local existente não é um arquivo regular.".into())
        }
        Ok(_) => return Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o registro local de alterações.".into()),
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = directory.join(format!("{key}.{}.{}.tmp", std::process::id(), nonce));
    let bytes = serde_json::to_vec(record)
        .map_err(|_| "Não foi possível serializar as alterações capturadas.".to_string())?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("O registro de alterações excede o limite seguro de armazenamento.".into());
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar o arquivo temporário das alterações.".to_string())?;
    file.write_all(&bytes).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível gravar as alterações capturadas.".to_string()
    })?;
    file.sync_all().map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível sincronizar as alterações capturadas.".to_string()
    })?;
    fs::rename(&temporary, &target).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível finalizar o registro local das alterações.".to_string()
    })
}

pub(super) fn load(
    directory: &Path,
    project_id: &str,
    session_id: &str,
    request_ids: &[String],
) -> Vec<TaskChangeRecord> {
    let Ok(storage_root) = directory.canonicalize() else {
        return Vec::new();
    };
    let mut records = Vec::new();
    let mut total_bytes = 0usize;
    for request_id in request_ids.iter().take(500) {
        let key = format!(
            "{}-{}",
            hex(&Sha256::digest(session_id.as_bytes())),
            hex(&Sha256::digest(request_id.as_bytes()))
        );
        let path = directory.join(format!("{key}.json"));
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() > MAX_RECORD_BYTES as u64
        {
            continue;
        }
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if !canonical.starts_with(&storage_root) {
            continue;
        }
        let Ok(bytes) = fs::read(canonical) else {
            continue;
        };
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > 32 * 1024 * 1024 {
            break;
        }
        let Ok(record) = serde_json::from_slice::<TaskChangeRecord>(&bytes) else {
            continue;
        };
        if record.project_id == project_id
            && record.session_id == session_id
            && record.request_id == *request_id
        {
            records.push(record);
        }
    }
    records
}

pub(super) fn storage_directory(root: &Path, project_id: &str) -> PathBuf {
    root.join("task-changes").join(project_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "normandy-task-changes-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn captures_only_per_request_deltas_and_preserves_prior_edits() {
        let project = TempDir::new();
        let initialized = std::process::Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(&project.0)
            .status();
        assert!(
            initialized.is_ok_and(|status| status.success()),
            "temporary fixture repository must initialize with Git"
        );
        fs::create_dir(project.0.join("src")).unwrap();
        fs::write(project.0.join("src/main.ts"), "before\npreexisting\n").unwrap();
        let first = begin(&project.0).unwrap();
        fs::write(project.0.join("src/main.ts"), "request one\npreexisting\n").unwrap();
        let record1 = finish(&project.0, Ok(first), "proj", "ses_1", "msg_1");
        let second = begin(&project.0).unwrap();
        fs::write(project.0.join("src/main.ts"), "request two\npreexisting\n").unwrap();
        let record2 = finish(&project.0, Ok(second), "proj", "ses_1", "msg_2");
        assert_eq!(
            record1.changes[0].before.as_deref(),
            Some("before\npreexisting\n")
        );
        assert_eq!(
            record1.changes[0].after.as_deref(),
            Some("request one\npreexisting\n")
        );
        assert_eq!(
            record2.changes[0].before.as_deref(),
            Some("request one\npreexisting\n")
        );
        assert_eq!(
            record2.changes[0].after.as_deref(),
            Some("request two\npreexisting\n")
        );
    }

    #[test]
    fn captures_add_remove_rename_and_skips_secrets_and_dependencies() {
        let project = TempDir::new();
        fs::create_dir_all(project.0.join("node_modules/pkg")).unwrap();
        fs::write(project.0.join("old.txt"), "same\n").unwrap();
        fs::write(project.0.join("removed.txt"), "remove me\n").unwrap();
        fs::write(project.0.join(".env"), "API_KEY=topsecret").unwrap();
        let baseline = begin(&project.0).unwrap();
        fs::remove_file(project.0.join("old.txt")).unwrap();
        fs::remove_file(project.0.join("removed.txt")).unwrap();
        fs::write(project.0.join("new.txt"), "same\n").unwrap();
        fs::write(project.0.join("added.txt"), "new\n").unwrap();
        fs::write(project.0.join("node_modules/pkg/x.js"), "ignored").unwrap();
        let record = finish(&project.0, Ok(baseline), "proj", "ses_1", "msg_1");
        assert!(record
            .changes
            .iter()
            .any(|change| change.kind == "renamed"
                && change.previous_path.as_deref() == Some("old.txt")));
        assert!(record
            .changes
            .iter()
            .any(|change| change.kind == "added" && change.path == "added.txt"));
        assert!(record
            .changes
            .iter()
            .any(|change| change.kind == "removed" && change.path == "removed.txt"));
        assert!(!record
            .changes
            .iter()
            .any(|change| change.path.contains("env") || change.path.contains("node_modules")));
    }

    #[test]
    fn persists_and_recovers_only_exact_session_and_request_ids() {
        let project = TempDir::new();
        let store = TempDir::new();
        fs::write(project.0.join("file.txt"), "one").unwrap();
        let baseline = begin(&project.0).unwrap();
        fs::write(project.0.join("file.txt"), "two").unwrap();
        let record = finish(&project.0, Ok(baseline), "project", "session", "request");
        persist(&store.0, &record).unwrap();
        fs::write(project.0.join("file.txt"), "three").unwrap();
        assert_eq!(
            load(&store.0, "project", "session", &["request".into()]).len(),
            1
        );
        assert!(load(&store.0, "project", "other", &["request".into()]).is_empty());
        assert!(load(&store.0, "project", "session", &["another".into()]).is_empty());
    }

    #[test]
    fn interrupted_partial_changes_are_still_recordable() {
        let project = TempDir::new();
        let baseline = begin(&project.0);
        fs::write(project.0.join("partial.txt"), "partial").unwrap();
        let record = finish(&project.0, baseline, "project", "session", "request");
        assert_eq!(record.changes[0].kind, "added");
        assert_eq!(record.capture_status, TaskChangeCaptureStatus::Captured);
    }

    #[test]
    fn excludes_content_with_secret_markers_before_a_record_is_created() {
        let project = TempDir::new();
        let baseline = begin(&project.0).unwrap();
        fs::write(project.0.join("config.txt"), "client_secret=never-store\n").unwrap();
        let record = finish(&project.0, Ok(baseline), "project", "session", "request");
        assert!(record.changes.is_empty());
        assert_eq!(record.capture_status, TaskChangeCaptureStatus::NoChanges);
    }

    #[test]
    fn missing_project_root_is_reported_as_no_capture() {
        let project = TempDir::new();
        let baseline = begin(&project.0).unwrap();
        fs::remove_dir_all(&project.0).unwrap();
        let record = finish(&project.0, Ok(baseline), "project", "session", "request");
        assert!(record.changes.is_empty());
        assert_eq!(record.capture_status, TaskChangeCaptureStatus::Unavailable);
        assert!(record
            .capture_reason
            .as_deref()
            .unwrap_or_default()
            .contains("Snapshot final"));
    }

    #[test]
    fn records_initial_snapshot_failure_reason_without_claiming_an_empty_diff_is_complete() {
        let project = TempDir::new();
        let record = finish(
            &project.0,
            Err("permissão negada na pasta src".into()),
            "project",
            "session",
            "request",
        );
        assert!(record.changes.is_empty());
        assert_eq!(record.capture_status, TaskChangeCaptureStatus::Unavailable);
        assert!(record
            .capture_reason
            .as_deref()
            .unwrap_or_default()
            .contains("permissão negada"));
    }

    #[test]
    fn persists_a_no_eligible_changes_diagnostic_for_the_exact_request() {
        let project = TempDir::new();
        let store = TempDir::new();
        let baseline = begin(&project.0).unwrap();
        let record = finish(
            &project.0,
            Ok(baseline),
            "project",
            "ses_no_diff",
            "user_no_diff",
        );
        assert_eq!(record.capture_status, TaskChangeCaptureStatus::NoChanges);
        persist(&store.0, &record).unwrap();
        let recovered = load(&store.0, "project", "ses_no_diff", &["user_no_diff".into()]);
        assert_eq!(recovered, vec![record]);
    }

    #[test]
    fn compares_preview_and_worktree_content_only_when_all_eligible_files_match() {
        let source = TempDir::new();
        let staging = TempDir::new();
        fs::write(source.0.join("index.html"), "<h1>Changed</h1>").unwrap();
        fs::write(staging.0.join("index.html"), "<h1>Changed</h1>").unwrap();
        fs::write(source.0.join("other.ts"), "current").unwrap();
        fs::write(staging.0.join("other.ts"), "current").unwrap();
        assert!(same_eligible_project_content(&source.0, &staging.0).unwrap());

        fs::write(source.0.join("index.html"), "<h1>Old worktree</h1>").unwrap();
        assert!(!same_eligible_project_content(&source.0, &staging.0).unwrap());
    }
}
