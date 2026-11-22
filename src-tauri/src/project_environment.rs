use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use url::{Host, Url};

const MAX_GIT_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_SERVER_LOG_CHARS: usize = 2_000;
const SERVER_START_TIMEOUT: Duration = Duration::from_secs(45);
const SERVER_LISTENER_PROBE_INTERVAL: Duration = Duration::from_secs(3);
const NORMANDY_DEV_SERVER_PORT: u16 = 1420;
static LOCALHOST_HTTP_CLIENT: std::sync::OnceLock<Result<reqwest::Client, String>> =
    std::sync::OnceLock::new();

fn localhost_http_client() -> Result<reqwest::Client, String> {
    LOCALHOST_HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(2))
                .build()
                .map_err(|_| "O cliente localhost não pôde ser preparado.".to_string())
        })
        .clone()
}

fn excluded_localhost_port(port: u16, requested_exclusion: Option<u16>) -> bool {
    port == NORMANDY_DEV_SERVER_PORT || Some(port) == requested_exclusion
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProjectVersionControl {
    Git,
    #[serde(rename = "none")]
    NoGit,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectWorktree {
    pub path: String,
    pub project_directory: String,
    pub project_directory_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_control: Option<ProjectVersionControl>,
    pub branch: Option<String>,
    pub head: String,
    pub current: bool,
    pub detached: bool,
    pub dirty: bool,
    pub changed_files: usize,
    pub locked: bool,
    pub prunable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectWorktreeSnapshot {
    pub repository_root: String,
    pub selected_directory: String,
    pub project_relative_path: String,
    pub worktrees: Vec<ProjectWorktree>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectLocalhostCandidate {
    pub url: String,
    pub port: u16,
    pub http_status: u16,
    pub verified_for_worktree: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct LoopbackListener {
    port: u16,
    process_id: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectDevServerInfo {
    pub state: String,
    pub url: Option<String>,
    pub worktree_path: Option<String>,
    pub script_name: Option<String>,
    pub verified_for_worktree: bool,
    pub http_status: Option<u16>,
    pub error: Option<String>,
    pub logs: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectDevScriptsSnapshot {
    pub package_directory: Option<String>,
    pub package_manager: Option<String>,
    pub scripts: Vec<ProjectDevScript>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectDevScript {
    pub name: String,
    pub package_manager: String,
    pub package_directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectScreenshot {
    pub name: String,
    pub page: String,
    pub created_at: String,
    pub data_url: String,
}

#[derive(Default)]
pub(crate) struct ProjectEnvironmentService {
    servers: Mutex<HashMap<String, ManagedDevServer>>,
    terminal_status: Mutex<HashMap<String, ProjectDevServerInfo>>,
    operation_gates: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

fn startup_timed_out(started_at: Instant, now: Instant) -> bool {
    now.saturating_duration_since(started_at) >= SERVER_START_TIMEOUT
}

struct ManagedDevServer {
    child: Child,
    job_handle: isize,
    info: Arc<Mutex<ProjectDevServerInfo>>,
    started_at: Instant,
    last_listener_probe: Instant,
    output_threads: Vec<JoinHandle<()>>,
}

impl ProjectEnvironmentService {
    fn operation_gate(&self, worktree_path: &str) -> Result<Arc<Mutex<()>>, String> {
        let mut gates = self
            .operation_gates
            .lock()
            .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
        Ok(Arc::clone(
            gates.entry(worktree_path.to_string()).or_default(),
        ))
    }
}

fn invalid_managed_frontend_error(error: &str) -> bool {
    if error.contains("HTTP 404") {
        return true;
    }
    if !error.contains("não entregou um documento HTML frontend válido") {
        return false;
    }
    error
        .split("HTTP ")
        .nth(1)
        .and_then(|tail| {
            tail.split(|character: char| !character.is_ascii_digit())
                .next()
        })
        .and_then(|status| status.parse::<u16>().ok())
        .is_some_and(|status| (200..300).contains(&status))
}

fn managed_root_404_needs_target_route_probe(server: &ProjectDevServerInfo, error: &str) -> bool {
    server.script_name.is_some() && server.verified_for_worktree && error.contains("HTTP 404")
}

fn take_managed_server_if_current(
    servers: &mut HashMap<String, ManagedDevServer>,
    worktree_path: &str,
    expected_info: &Arc<Mutex<ProjectDevServerInfo>>,
) -> Option<ManagedDevServer> {
    if !servers
        .get(worktree_path)
        .is_some_and(|server| Arc::ptr_eq(&server.info, expected_info))
    {
        return None;
    }
    servers.remove(worktree_path)
}

fn verified_frontend_info(
    worktree_path: &str,
    candidates: &[ProjectLocalhostCandidate],
) -> Option<ProjectDevServerInfo> {
    let mut verified = candidates
        .iter()
        .filter(|candidate| candidate.verified_for_worktree);
    let candidate = verified.next()?;
    if verified.next().is_some() {
        return None;
    }
    Some(ProjectDevServerInfo {
        state: "connected".into(),
        url: Some(candidate.url.clone()),
        worktree_path: Some(worktree_path.to_string()),
        script_name: None,
        verified_for_worktree: true,
        http_status: Some(candidate.http_status),
        error: None,
        logs: None,
    })
}

impl Drop for ProjectEnvironmentService {
    fn drop(&mut self) {
        if let Ok(servers) = self.servers.get_mut() {
            for server in servers.values_mut() {
                terminate_process_tree(server);
            }
        }
    }
}

fn terminate_process_tree(server: &mut ManagedDevServer) {
    #[cfg(windows)]
    {
        if server.job_handle != 0 {
            super::close_job_handle(&mut server.job_handle);
        } else {
            terminate_child_tree(&mut server.child);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = server.child.kill();
    }
    if server.child.try_wait().ok().flatten().is_none() {
        let _ = server.child.kill();
    }
    let _ = server.child.wait();
    for output_thread in server.output_threads.drain(..) {
        let _ = output_thread.join();
    }
}

fn terminate_child_tree(child: &mut Child) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let mut command = Command::new("taskkill.exe");
        command.args(["/PID", &pid, "/T", "/F"]);
        super::configure_hidden_console(&mut command);
        let terminated = command.output().is_ok_and(|output| output.status.success());
        if !terminated {
            let _ = child.kill();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = child.kill();
    }
    let _ = child.wait();
}

#[cfg(windows)]
fn assign_managed_job(child: &Child) -> Result<isize, String> {
    super::assign_kill_on_close_job(child, "servidor local")
}

#[cfg(not(windows))]
fn assign_managed_job(_child: &Child) -> Result<isize, String> {
    Ok(0)
}

pub(super) fn project_worktree_or_plain_directory(
    directory: &str,
) -> Result<(String, String), String> {
    let selected = super::project_catalog_directory(Some(directory.to_string()))?;
    let selected_path = PathBuf::from(&selected);
    if let Ok(output) = git_output(&selected_path, &["rev-parse", "--show-toplevel"]) {
        if output.status.success() {
            let root = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
                .canonicalize()
                .map_err(|_| {
                    "A raiz da worktree retornada pelo Git não pôde ser normalizada.".to_string()
                })?;
            let selected_path = selected_path.canonicalize().map_err(|_| {
                "O diretório ativo do projeto não pôde ser normalizado.".to_string()
            })?;
            if !selected_path.starts_with(&root) {
                return Err("O diretório do projeto não pertence à raiz da worktree atual.".into());
            }
            return Ok((display_path(&root), display_path(&selected_path)));
        }
    }
    let display = display_path(&selected_path);
    Ok((display.clone(), display))
}

const MAX_PROJECT_FILE_LISTING_ENTRIES: usize = 2_000;
const MAX_PROJECT_FILE_RELATIVE_PATH_BYTES: usize = 2_048;
const MAX_PREVIEW_UI_SCAN_ENTRIES: usize = 20_000;
const MAX_PREVIEW_UI_IMAGES: usize = 200;
const MAX_PREVIEW_UI_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_PREVIEW_UI_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectFileEntry {
    pub name: String,
    pub relative_path: String,
    pub kind: ProjectFileEntryKind,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProjectFileEntryKind {
    Directory,
    File,
    Symlink,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectFileListing {
    pub relative_directory: String,
    pub entries: Vec<ProjectFileEntry>,
}

fn blocked_project_file_directory(name: &str) -> bool {
    [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "vendor",
        "bower_components",
        "target",
        "dist",
        "build",
        "out",
        "coverage",
        ".cache",
        "cache",
        "caches",
        ".next",
        ".nuxt",
        ".svelte-kit",
        ".turbo",
        ".vite",
        "playwright-report",
        "test-results",
        "artifacts",
    ]
    .iter()
    .any(|blocked| name.eq_ignore_ascii_case(blocked))
}

pub(super) fn normalize_project_file_relative_directory(
    relative: &str,
) -> Result<Vec<&str>, String> {
    if relative.len() > MAX_PROJECT_FILE_RELATIVE_PATH_BYTES
        || relative.starts_with('/')
        || relative.starts_with('\\')
        || relative.as_bytes().get(1) == Some(&b':')
        || relative.chars().any(char::is_control)
    {
        return Err("O caminho do explorador de arquivos é inválido.".into());
    }
    if relative.is_empty() {
        return Ok(Vec::new());
    }
    let components = relative.split(['/', '\\']).collect::<Vec<_>>();
    if components.len() > 32
        || components.iter().any(|component| {
            component.is_empty()
                || *component == "."
                || *component == ".."
                || component.ends_with('.')
                || component.ends_with(' ')
                || component
                    .chars()
                    .any(|character| matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
                || blocked_project_file_directory(component)
        })
    {
        return Err("O caminho do explorador contém componentes bloqueados ou inválidos.".into());
    }
    Ok(components)
}

pub(super) fn project_file_entries_sync(
    worktree_directory: String,
    relative_directory: String,
) -> Result<ProjectFileListing, String> {
    let (worktree, selected_directory) = project_worktree_or_plain_directory(&worktree_directory)?;
    let worktree_root = PathBuf::from(worktree)
        .canonicalize()
        .map_err(|_| "A raiz da worktree não pôde ser normalizada.".to_string())?;
    let selected_root = PathBuf::from(selected_directory)
        .canonicalize()
        .map_err(|_| "O diretório selecionado do projeto não pôde ser normalizado.".to_string())?;
    if !selected_root.starts_with(&worktree_root) {
        return Err("O diretório selecionado saiu da worktree validada.".into());
    }

    let components = normalize_project_file_relative_directory(&relative_directory)?;
    let normalized_relative_directory = relative_directory.replace('\\', "/");
    let mut directory = selected_root.clone();
    for component in &components {
        directory.push(component);
        let metadata = fs::symlink_metadata(&directory).map_err(|_| {
            "A pasta solicitada não existe ou não pôde ser inspecionada.".to_string()
        })?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("O caminho solicitado não é uma pasta regular dentro do projeto.".into());
        }
    }
    let canonical_directory = directory
        .canonicalize()
        .map_err(|_| "A pasta do explorador não pôde ser normalizada.".to_string())?;
    if !canonical_directory.starts_with(&selected_root)
        || !canonical_directory.starts_with(&worktree_root)
    {
        return Err("A pasta solicitada não pertence à raiz validada do projeto.".into());
    }

    let mut entries = Vec::new();
    for result in fs::read_dir(&canonical_directory)
        .map_err(|_| "Não foi possível listar esta pasta do projeto.".to_string())?
    {
        let entry = result
            .map_err(|_| "A pasta mudou durante a listagem; atualize o explorador.".to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.is_empty()
            || name.chars().any(char::is_control)
            || matches!(name.as_str(), "." | "..")
        {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).map_err(|_| {
            "Uma entrada mudou durante a listagem; atualize o explorador.".to_string()
        })?;
        let kind = if metadata.file_type().is_symlink() {
            ProjectFileEntryKind::Symlink
        } else if metadata.is_dir() {
            if blocked_project_file_directory(&name) {
                continue;
            }
            ProjectFileEntryKind::Directory
        } else if metadata.is_file() {
            ProjectFileEntryKind::File
        } else {
            continue;
        };
        let relative_path = if normalized_relative_directory.is_empty() {
            name.clone()
        } else {
            format!("{normalized_relative_directory}/{}", name)
        };
        entries.push(ProjectFileEntry {
            name,
            relative_path,
            kind,
            size: if metadata.is_file() {
                metadata.len()
            } else {
                0
            },
        });
        if entries.len() > MAX_PROJECT_FILE_LISTING_ENTRIES {
            return Err(format!(
                "Esta pasta contém mais de {MAX_PROJECT_FILE_LISTING_ENTRIES} entradas; escolha uma subpasta para continuar."
            ));
        }
    }
    entries.sort_by(|left, right| {
        let left_directory = matches!(left.kind, ProjectFileEntryKind::Directory);
        let right_directory = matches!(right.kind, ProjectFileEntryKind::Directory);
        right_directory.cmp(&left_directory).then_with(|| {
            left.name
                .to_ascii_lowercase()
                .cmp(&right.name.to_ascii_lowercase())
        })
    });
    Ok(ProjectFileListing {
        relative_directory: normalized_relative_directory,
        entries,
    })
}

#[tauri::command]
pub(super) async fn project_file_entries(
    worktree_directory: String,
    relative_directory: String,
) -> Result<ProjectFileListing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_file_entries_sync(worktree_directory, relative_directory)
    })
    .await
    .map_err(|_| "A listagem do explorador de arquivos foi interrompida.".to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectPreviewImage {
    pub filename: String,
    pub relative_path: String,
    pub mime: String,
    pub size: u64,
    pub modified_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectPreviewImagesListing {
    pub directory: String,
    pub exists: bool,
    pub images: Vec<ProjectPreviewImage>,
    pub warnings: Vec<String>,
}

fn previews_ui_directory(worktree_directory: &str) -> Result<(PathBuf, PathBuf), String> {
    let (worktree_path, _) = project_worktree_or_plain_directory(worktree_directory)?;
    let root = PathBuf::from(worktree_path)
        .canonicalize()
        .map_err(|_| "A raiz da worktree não pôde ser normalizada para previews-ui.".to_string())?;
    Ok((root.clone(), root.join("previews-ui")))
}

fn preview_image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn preview_modified_at(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn project_previews_ui_list_sync(
    worktree_directory: String,
) -> Result<ProjectPreviewImagesListing, String> {
    let (root, previews_path) = previews_ui_directory(&worktree_directory)?;
    let directory = display_path(&previews_path);
    match fs::symlink_metadata(&previews_path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
        Ok(_) => return Err("A pasta previews-ui não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ProjectPreviewImagesListing {
                directory,
                exists: false,
                images: Vec::new(),
                warnings: Vec::new(),
            });
        }
        Err(_) => {
            return Err("Não foi possível validar a pasta previews-ui da worktree ativa.".into())
        }
    }
    let previews_root = previews_path
        .canonicalize()
        .map_err(|_| "A pasta previews-ui não pôde ser normalizada.".to_string())?;
    if !previews_root.starts_with(&root) {
        return Err("A pasta previews-ui saiu dos limites da worktree ativa.".into());
    }

    let mut pending = vec![(previews_root.clone(), 0usize)];
    let mut entries_seen = 0usize;
    let mut images = Vec::new();
    let mut warnings = Vec::new();
    let mut omitted_warnings = 0usize;
    while let Some((folder, depth)) = pending.pop() {
        let mut entries = fs::read_dir(&folder)
            .map_err(|_| "Não foi possível listar imagens dentro de previews-ui.".to_string())?
            .map(|entry| {
                entry.map_err(|_| "Uma entrada mudou durante a leitura de previews-ui.".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            entries_seen += 1;
            if entries_seen > MAX_PREVIEW_UI_SCAN_ENTRIES {
                return Err(format!("A pasta previews-ui excede o limite de {MAX_PREVIEW_UI_SCAN_ENTRIES} entradas; a galeria não exibirá um inventário parcial."));
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty() || name.starts_with('.') || name.chars().any(char::is_control) {
                continue;
            }
            let entry_path = entry.path();
            let metadata = fs::symlink_metadata(&entry_path)
                .map_err(|_| "Uma entrada de previews-ui mudou durante a leitura.".to_string())?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                if depth < MAX_PREVIEW_UI_DEPTH && !blocked_project_file_directory(&name) {
                    let canonical = entry_path.canonicalize().map_err(|_| {
                        "Uma subpasta de previews-ui não pôde ser normalizada.".to_string()
                    })?;
                    if !canonical.starts_with(&previews_root) || !canonical.starts_with(&root) {
                        return Err("Uma subpasta de previews-ui saiu da worktree ativa.".into());
                    }
                    pending.push((canonical, depth + 1));
                }
                continue;
            }
            if !metadata.is_file() {
                continue;
            }
            let Some(mime) = preview_image_mime(&entry_path) else {
                continue;
            };
            if metadata.len() == 0 || metadata.len() > MAX_PREVIEW_UI_IMAGE_BYTES {
                if warnings.len() < 20 {
                    warnings.push(format!(
                        "`{name}` foi ignorado por estar vazio ou exceder 20 MiB."
                    ));
                } else {
                    omitted_warnings += 1;
                }
                continue;
            }
            let canonical = entry_path
                .canonicalize()
                .map_err(|_| "Uma imagem de previews-ui não pôde ser normalizada.".to_string())?;
            if !canonical.starts_with(&previews_root) || !canonical.starts_with(&root) {
                return Err("Uma imagem de previews-ui saiu dos limites da worktree ativa.".into());
            }
            let relative_path = canonical
                .strip_prefix(&root)
                .map_err(|_| {
                    "Uma imagem de previews-ui saiu dos limites da worktree ativa.".to_string()
                })?
                .to_string_lossy()
                .replace('\\', "/");
            images.push(ProjectPreviewImage {
                filename: name,
                relative_path,
                mime: mime.into(),
                size: metadata.len(),
                modified_at: preview_modified_at(&metadata),
            });
            if images.len() > MAX_PREVIEW_UI_IMAGES {
                return Err(format!("A pasta previews-ui contém mais de {MAX_PREVIEW_UI_IMAGES} imagens suportadas; reduza ou organize a pasta para abrir a galeria."));
            }
        }
    }
    if omitted_warnings > 0 {
        warnings.push(format!(
            "… mais {omitted_warnings} arquivo(s) foram omitidos por limite de tamanho."
        ));
    }
    images.sort_by(|left, right| {
        right.modified_at.cmp(&left.modified_at).then_with(|| {
            left.relative_path
                .to_lowercase()
                .cmp(&right.relative_path.to_lowercase())
        })
    });
    Ok(ProjectPreviewImagesListing {
        directory,
        exists: true,
        images,
        warnings,
    })
}

#[tauri::command]
pub(crate) async fn project_previews_ui_list(
    worktree_directory: String,
) -> Result<ProjectPreviewImagesListing, String> {
    tauri::async_runtime::spawn_blocking(move || project_previews_ui_list_sync(worktree_directory))
        .await
        .map_err(|_| "A consulta da galeria previews-ui foi interrompida.".to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectPreviewImageData {
    pub data_url: String,
}

fn valid_preview_image_signature(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn project_previews_ui_image_read_sync(
    worktree_directory: String,
    relative_path: String,
    expected_size: u64,
    expected_modified_at: u64,
) -> Result<ProjectPreviewImageData, String> {
    let (root, previews_path) = previews_ui_directory(&worktree_directory)?;
    let previews_root = previews_path.canonicalize().map_err(|_| {
        "A pasta previews-ui não existe mais ou não pôde ser normalizada.".to_string()
    })?;
    if !previews_root.starts_with(&root) {
        return Err("A pasta previews-ui saiu dos limites da worktree ativa.".into());
    }
    let components = normalize_project_file_relative_directory(&relative_path)?;
    if components.len() < 2 || components[0] != "previews-ui" {
        return Err("A imagem solicitada precisa estar dentro de previews-ui.".into());
    }
    let candidate = root.join(components.iter().collect::<PathBuf>());
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| "A screenshot selecionada não existe mais.".to_string())?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != expected_size
        || metadata.len() > MAX_PREVIEW_UI_IMAGE_BYTES
        || preview_modified_at(&metadata) != expected_modified_at
    {
        return Err(
            "A screenshot mudou desde a listagem; atualize a galeria antes de abri-la.".into(),
        );
    }
    let mime = preview_image_mime(&candidate)
        .ok_or("O formato da screenshot selecionada não é PNG, JPEG ou WebP.")?;
    let canonical = candidate
        .canonicalize()
        .map_err(|_| "A screenshot selecionada não pôde ser normalizada.".to_string())?;
    if !canonical.starts_with(&previews_root) || !canonical.starts_with(&root) {
        return Err("A screenshot selecionada saiu de previews-ui ou da worktree ativa.".into());
    }
    let bytes = fs::read(&canonical)
        .map_err(|_| "Não foi possível ler a screenshot selecionada.".to_string())?;
    let after = fs::symlink_metadata(&canonical)
        .map_err(|_| "A screenshot mudou durante a leitura.".to_string())?;
    if after.file_type().is_symlink()
        || !after.is_file()
        || after.len() != expected_size
        || preview_modified_at(&after) != expected_modified_at
        || bytes.len() as u64 != expected_size
        || !valid_preview_image_signature(mime, &bytes)
    {
        return Err("A screenshot mudou ou seu conteúdo não corresponde ao formato declarado; atualize a galeria.".into());
    }
    Ok(ProjectPreviewImageData {
        data_url: format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
    })
}

#[tauri::command]
pub(crate) async fn project_previews_ui_image_read(
    worktree_directory: String,
    relative_path: String,
    expected_size: u64,
    expected_modified_at: u64,
) -> Result<ProjectPreviewImageData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_previews_ui_image_read_sync(
            worktree_directory,
            relative_path,
            expected_size,
            expected_modified_at,
        )
    })
    .await
    .map_err(|_| "A leitura da screenshot foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) fn project_previews_ui_open_folder(
    worktree_directory: String,
    app: AppHandle,
) -> Result<(), String> {
    let (root, previews_path) = previews_ui_directory(&worktree_directory)?;
    let metadata = fs::symlink_metadata(&previews_path)
        .map_err(|_| "A pasta previews-ui não existe nesta worktree.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("A pasta previews-ui não é um diretório regular seguro.".into());
    }
    let canonical = previews_path
        .canonicalize()
        .map_err(|_| "A pasta previews-ui não pôde ser normalizada.".to_string())?;
    if !canonical.starts_with(&root) {
        return Err("A pasta previews-ui saiu dos limites da worktree ativa.".into());
    }
    app.opener()
        .open_path(canonical.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("Não foi possível abrir previews-ui no Windows: {error}"))
}

fn package_manager(package: &Value, package_directory: &Path, worktree_root: &Path) -> String {
    let declared = package
        .get("packageManager")
        .and_then(Value::as_str)
        .unwrap_or_default();
    for manager in ["pnpm", "yarn", "bun", "npm"] {
        if declared.starts_with(manager) {
            return manager.to_string();
        }
    }
    let mut directory = package_directory;
    loop {
        if directory.join("pnpm-lock.yaml").is_file() {
            return "pnpm".into();
        }
        if directory.join("yarn.lock").is_file() {
            return "yarn".into();
        }
        if directory.join("bun.lock").is_file() || directory.join("bun.lockb").is_file() {
            return "bun".into();
        }
        if directory.join("package-lock.json").is_file() {
            return "npm".into();
        }
        if directory == worktree_root {
            break;
        }
        let Some(parent) = directory.parent() else {
            break;
        };
        if !parent.starts_with(worktree_root) {
            break;
        }
        directory = parent;
    }
    "npm".into()
}

fn project_package_directory(selected: &Path, worktree: &Path) -> Option<PathBuf> {
    let mut directory = selected;
    loop {
        let manifest = directory.join("package.json");
        if let Ok(metadata) = std::fs::symlink_metadata(&manifest) {
            if metadata.is_file()
                && !metadata.file_type().is_symlink()
                && metadata.len() <= 1024 * 1024
            {
                return Some(directory.to_path_buf());
            }
        }
        if directory == worktree {
            return None;
        }
        directory = directory.parent()?;
        if !directory.starts_with(worktree) {
            return None;
        }
    }
}

const DEV_SCRIPT_NAMES: [&str; 7] = [
    "dev",
    "start",
    "serve",
    "preview",
    "start:dev",
    "dev:server",
    "start:local",
];

pub(super) fn project_dev_scripts_sync(
    directory: String,
) -> Result<ProjectDevScriptsSnapshot, String> {
    let (worktree_path, project_directory) = project_worktree_or_plain_directory(&directory)?;
    let selected = PathBuf::from(&project_directory);
    let worktree_root = PathBuf::from(&worktree_path);
    let Some(package_directory) = project_package_directory(&selected, &worktree_root) else {
        return Ok(ProjectDevScriptsSnapshot {
            package_directory: None,
            package_manager: None,
            scripts: Vec::new(),
        });
    };
    let manifest_path = package_directory.join("package.json");
    let bytes = std::fs::read(&manifest_path)
        .map_err(|_| "Não foi possível ler o package.json do projeto.".to_string())?;
    if bytes.len() > 1024 * 1024 {
        return Err("O package.json excede o limite seguro de leitura.".into());
    }
    let manifest: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "O package.json do projeto contém JSON inválido.".to_string())?;
    let package_manager = package_manager(&manifest, &package_directory, &worktree_root);
    let scripts = manifest
        .get("scripts")
        .and_then(Value::as_object)
        .map(|scripts| {
            DEV_SCRIPT_NAMES
                .iter()
                .filter(|name| scripts.get(**name).and_then(Value::as_str).is_some())
                .map(|name| ProjectDevScript {
                    name: (*name).to_string(),
                    package_manager: package_manager.clone(),
                    package_directory: package_directory.to_string_lossy().into_owned(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(ProjectDevScriptsSnapshot {
        package_directory: Some(package_directory.to_string_lossy().into_owned()),
        package_manager: Some(package_manager),
        scripts,
    })
}

#[tauri::command]
pub(crate) async fn project_dev_scripts(
    directory: String,
) -> Result<ProjectDevScriptsSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || project_dev_scripts_sync(directory))
        .await
        .map_err(|_| "A consulta dos scripts do projeto foi interrompida.".to_string())?
}

fn parse_loopback_url_from_output(line: &str) -> Option<(String, u16)> {
    for token in line.split_whitespace() {
        let token = token.trim_matches(|ch: char| {
            matches!(
                ch,
                '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';' | '"' | '\''
            )
        });
        let candidate = if token.starts_with("http://") || token.starts_with("https://") {
            token.to_string()
        } else if token.starts_with("localhost:")
            || token.starts_with("127.0.0.1:")
            || token.starts_with("[::1]:")
        {
            format!("http://{token}")
        } else {
            continue;
        };
        if let Ok(url) = validate_localhost_url(&candidate) {
            if let Some(port) = url.port_or_known_default() {
                return Some((url.to_string(), port));
            }
        }
    }
    None
}

fn append_server_output(info: &Arc<Mutex<ProjectDevServerInfo>>, line: &str, is_stderr: bool) {
    if let Ok(mut info) = info.lock() {
        let stream = if is_stderr { "stderr" } else { "stdout" };
        let line = super::bounded_text(&super::redact_command_secrets(line), 800);
        let combined = info
            .logs
            .as_ref()
            .map(|previous| format!("{previous}\n[{stream}] {line}"))
            .unwrap_or_else(|| format!("[{stream}] {line}"));
        let tail = combined
            .chars()
            .rev()
            .take(MAX_SERVER_LOG_CHARS)
            .collect::<String>()
            .chars()
            .rev()
            .collect::<String>();
        info.logs = Some(tail);
    }
}

fn merge_server_status(latest: &mut ProjectDevServerInfo, mut update: ProjectDevServerInfo) {
    if update.logs.is_none() {
        update.logs = latest.logs.clone();
    }
    if update.url.is_none() && latest.url.is_some() {
        update.url = latest.url.clone();
        update.verified_for_worktree = latest.verified_for_worktree;
        if update.state == "starting" {
            update.state = latest.state.clone();
        }
    }
    *latest = update;
}

fn capture_child_output<R: Read + Send + 'static>(
    reader: R,
    info: Arc<Mutex<ProjectDevServerInfo>>,
    is_stderr: bool,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            let Ok(read) = reader.read_until(b'\n', &mut buffer) else {
                break;
            };
            if read == 0 {
                break;
            }
            if buffer.len() > 32 * 1024 {
                continue;
            }
            let line = String::from_utf8_lossy(&buffer).trim().to_string();
            if line.is_empty() {
                continue;
            }
            append_server_output(&info, &line, is_stderr);
            if let Some((url, _)) = parse_loopback_url_from_output(&line) {
                if let Ok(mut info) = info.lock() {
                    info.url = Some(url);
                    info.state = "starting".into();
                    info.verified_for_worktree = true;
                }
            }
        }
    })
}

pub(crate) fn validate_localhost_url(value: &str) -> Result<Url, String> {
    if value.len() > 2048 {
        return Err("A URL localhost excede o limite permitido.".into());
    }
    let url = Url::parse(value)
        .map_err(|_| "Informe uma URL HTTP/HTTPS válida para localhost.".to_string())?;
    let loopback = match url.host() {
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    if !matches!(url.scheme(), "http" | "https")
        || !loopback
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port_or_known_default().is_none()
    {
        return Err("A URL precisa usar HTTP/HTTPS em localhost/loopback, sem credenciais, query ou fragmento.".into());
    }
    Ok(url)
}

fn parse_netstat_loopback_listeners(text: &str) -> Vec<LoopbackListener> {
    let mut listeners = HashSet::new();
    for line in text.lines() {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 5
            || !fields[0].eq_ignore_ascii_case("TCP")
            || !fields[3].eq_ignore_ascii_case("LISTENING")
        {
            continue;
        }
        let local = fields[1];
        let (host, port) = if let Some(rest) = local.strip_prefix("[::1]:") {
            ("::1", rest)
        } else if let Some((host, port)) = local.rsplit_once(':') {
            (host, port)
        } else {
            continue;
        };
        if !matches!(host, "127.0.0.1" | "::1" | "localhost") {
            continue;
        }
        if let (Ok(port), Ok(process_id)) = (port.parse::<u16>(), fields[4].parse::<u32>()) {
            listeners.insert(LoopbackListener { port, process_id });
        }
    }
    let mut listeners = listeners.into_iter().collect::<Vec<_>>();
    listeners.sort_by_key(|listener| (listener.port, listener.process_id));
    listeners
}

#[cfg(test)]
fn parse_netstat_loopback_ports(text: &str) -> Vec<u16> {
    let mut ports = parse_netstat_loopback_listeners(text)
        .into_iter()
        .map(|listener| listener.port)
        .collect::<Vec<_>>();
    ports.sort_unstable();
    ports.dedup();
    ports
}

fn loopback_listeners() -> Result<Vec<LoopbackListener>, String> {
    let mut command = Command::new("netstat.exe");
    command.args(["-ano", "-p", "tcp"]);
    super::configure_hidden_console(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Não foi possível detectar portas localhost ativas: {error}"))?;
    if !output.status.success() {
        return Err("netstat não conseguiu listar listeners TCP.".into());
    }
    if output.stdout.len() > MAX_GIT_OUTPUT_BYTES {
        return Err("A lista de portas localhost excede o limite seguro.".into());
    }
    Ok(parse_netstat_loopback_listeners(&String::from_utf8_lossy(
        &output.stdout,
    )))
}

#[cfg(windows)]
fn worktree_listener_process_ids(worktree_path: &str, process_ids: &[u32]) -> HashSet<u32> {
    use base64::Engine as _;
    if process_ids.is_empty() {
        return HashSet::new();
    }
    let root = base64::engine::general_purpose::STANDARD.encode(
        worktree_path
            .replace('/', "\\")
            .trim_end_matches('\\')
            .as_bytes(),
    );
    let ids = process_ids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        r#"
$root = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{root}')).TrimEnd([char]92)
$pattern = '(?i)(?<![a-z0-9])' + [regex]::Escape($root) + '(?:\\|["''\s]|$)'
$processIds = @({ids})
foreach ($processId in $processIds) {{
  $process = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = $processId") -ErrorAction SilentlyContinue
  if ($process.CommandLine -and ($process.CommandLine.Replace('/', '\') -match $pattern)) {{ [Console]::Out.WriteLine($process.ProcessId) }}
}}
"#
    );
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &script,
    ]);
    super::configure_hidden_console(&mut command);
    let output = command.output();
    let Ok(output) = output else {
        return HashSet::new();
    };
    if !output.status.success() || output.stdout.len() > 8_192 {
        return HashSet::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .collect()
}

#[cfg(not(windows))]
fn worktree_listener_process_ids(_worktree_path: &str, _process_ids: &[u32]) -> HashSet<u32> {
    HashSet::new()
}

#[cfg(test)]
fn probe_http_port(port: u16) -> Option<u16> {
    let address = format!("127.0.0.1:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(180)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(300)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(300)))
        .ok()?;
    let request = format!("GET / HTTP/1.0\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = [0_u8; 512];
    let read = stream.read(&mut response).ok()?;
    let status_line = String::from_utf8_lossy(&response[..read])
        .lines()
        .next()?
        .to_string();
    let mut parts = status_line.split_whitespace();
    if !parts.next()?.starts_with("HTTP/") {
        return None;
    }
    parts.next()?.parse::<u16>().ok()
}

fn probe_frontend_port(port: u16) -> Option<u16> {
    let address = format!("127.0.0.1:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(180)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(450)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(300)))
        .ok()?;
    let request = format!("GET / HTTP/1.0\r\nHost: localhost:{port}\r\nAccept: text/html\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::with_capacity(8_192);
    stream.take(8_192).read_to_end(&mut response).ok()?;
    let response = String::from_utf8_lossy(&response);
    let (headers, body) = response.split_once("\r\n\r\n")?;
    let status = headers
        .lines()
        .next()?
        .split_whitespace()
        .nth(1)?
        .parse::<u16>()
        .ok()?;
    is_frontend_document(status, headers, body).then_some(status)
}

fn is_frontend_document(status: u16, headers: &str, body: &str) -> bool {
    if !(200..300).contains(&status) {
        return false;
    }
    let content_type_is_html = headers.lines().any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case("content-type")
                && value.to_ascii_lowercase().contains("text/html")
        })
    });
    let body = body.to_ascii_lowercase();
    let has_html_document = body.contains("<html")
        && (body.contains("<script") || body.contains("<body") || body.contains("<div"));
    content_type_is_html && has_html_document
}

fn project_localhost_candidates_sync(
    directory: String,
    exclude_url: Option<String>,
) -> Result<Vec<ProjectLocalhostCandidate>, String> {
    let excluded_port = exclude_url
        .as_deref()
        .map(validate_localhost_url)
        .transpose()?
        .and_then(|url| url.port_or_known_default());
    let (worktree_path, _) = project_worktree_or_plain_directory(&directory)?;
    let listeners = loopback_listeners()?
        .into_iter()
        .filter(|listener| !excluded_localhost_port(listener.port, excluded_port))
        .take(32)
        .collect::<Vec<_>>();
    let valid_listeners = thread::scope(|scope| {
        let probes = listeners
            .iter()
            .map(|listener| {
                scope.spawn(move || {
                    probe_frontend_port(listener.port).map(|status| (*listener, status))
                })
            })
            .collect::<Vec<_>>();
        probes
            .into_iter()
            .filter_map(|probe| probe.join().ok().flatten())
            .collect::<Vec<_>>()
    });
    let process_ids = valid_listeners
        .iter()
        .map(|(listener, _)| listener.process_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let worktree_processes = worktree_listener_process_ids(&worktree_path, &process_ids);
    let mut candidates = HashMap::<u16, ProjectLocalhostCandidate>::new();
    for (listener, status) in valid_listeners {
        let port = listener.port;
        let verified = worktree_processes.contains(&listener.process_id);
        candidates
            .entry(port)
            .and_modify(|candidate| candidate.verified_for_worktree |= verified)
            .or_insert(ProjectLocalhostCandidate {
                url: format!("http://127.0.0.1:{port}/"),
                port,
                http_status: status,
                verified_for_worktree: verified,
            });
    }
    let mut candidates = candidates.into_values().collect::<Vec<_>>();
    candidates.sort_by_key(|candidate| candidate.port);
    candidates.truncate(32);
    Ok(candidates)
}

#[tauri::command]
pub(super) async fn project_localhost_candidates(
    directory: String,
    exclude_url: Option<String>,
) -> Result<Vec<ProjectLocalhostCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_localhost_candidates_sync(directory, exclude_url)
    })
    .await
    .map_err(|_| "A descoberta de servidores localhost foi interrompida.".to_string())?
}

fn detected_worktree_frontend(worktree_path: &str) -> Option<ProjectDevServerInfo> {
    let candidates = project_localhost_candidates_sync(worktree_path.to_string(), None).ok()?;
    verified_frontend_info(worktree_path, &candidates)
}

fn stopped_server_info(worktree_path: &str) -> ProjectDevServerInfo {
    ProjectDevServerInfo {
        state: "stopped".into(),
        url: None,
        worktree_path: Some(worktree_path.into()),
        script_name: None,
        verified_for_worktree: false,
        http_status: None,
        error: None,
        logs: None,
    }
}

fn terminal_or_detected_status(
    worktree_path: &str,
    service: &ProjectEnvironmentService,
) -> Result<ProjectDevServerInfo, String> {
    if let Some(status) = service
        .terminal_status
        .lock()
        .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
        .get(worktree_path)
        .cloned()
    {
        return Ok(status);
    }
    if let Some(detected) = detected_worktree_frontend(worktree_path) {
        return Ok(detected);
    }
    Ok(stopped_server_info(worktree_path))
}

fn remember_terminal_status(
    worktree_path: &str,
    info: ProjectDevServerInfo,
    service: &ProjectEnvironmentService,
) -> Result<(), String> {
    service
        .terminal_status
        .lock()
        .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
        .insert(worktree_path.to_string(), info);
    Ok(())
}

fn package_script(directory: &str, script_name: &str) -> Result<ProjectDevScript, String> {
    if !DEV_SCRIPT_NAMES.contains(&script_name) {
        return Err("O nome do script de desenvolvimento não está na lista permitida.".into());
    }
    let snapshot = project_dev_scripts_sync(directory.to_string())?;
    snapshot
        .scripts
        .into_iter()
        .find(|script| script.name == script_name)
        .ok_or("O projeto não declara esse script de desenvolvimento em package.json.".into())
}

fn command_for_script(package_manager: &str, script: &str) -> Result<String, String> {
    let manager = match package_manager {
        "npm" => "npm.cmd run",
        "pnpm" => "pnpm.cmd run",
        "yarn" => "yarn.cmd run",
        "bun" => "bun.exe run",
        _ => {
            return Err(
                "O package manager do projeto não é suportado para iniciar localhost.".into(),
            )
        }
    };
    if !DEV_SCRIPT_NAMES.contains(&script) {
        return Err("O script de desenvolvimento não passou na validação.".into());
    }
    Ok(format!("{manager} {script} -- --host 127.0.0.1"))
}

pub(super) fn project_dev_server_start_sync(
    directory: String,
    script_name: String,
    exclude_url: Option<String>,
    service: &ProjectEnvironmentService,
) -> Result<ProjectDevServerInfo, String> {
    let (worktree_path, _) = project_worktree_or_plain_directory(&directory)?;
    start_server_for_worktree(
        &directory,
        &worktree_path,
        &script_name,
        exclude_url.as_deref(),
        service,
    )
}

#[tauri::command]
pub(crate) async fn project_dev_server_start(
    directory: String,
    script_name: String,
    exclude_url: Option<String>,
    app: AppHandle,
) -> Result<ProjectDevServerInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<ProjectEnvironmentService>();
        project_dev_server_start_sync(directory, script_name, exclude_url, &service)
    })
    .await
    .map_err(|_| "A inicialização do servidor local foi interrompida.".to_string())?
}

fn start_server_for_worktree(
    directory: &str,
    worktree_path: &str,
    script_name: &str,
    exclude_url: Option<&str>,
    service: &ProjectEnvironmentService,
) -> Result<ProjectDevServerInfo, String> {
    let gate = service.operation_gate(worktree_path)?;
    let _operation = gate
        .lock()
        .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
    {
        let mut servers = service
            .servers
            .lock()
            .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
        if let Some(managed) = servers.get_mut(worktree_path) {
            let child_exited = managed
                .child
                .try_wait()
                .map_err(|_| {
                    "Não foi possível consultar o processo do servidor local.".to_string()
                })?
                .is_some();
            let previously_failed = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
                .state
                == "failed";
            if !child_exited && !previously_failed {
                return managed
                    .info
                    .lock()
                    .map(|info| info.clone())
                    .map_err(|_| "O estado do servidor local está indisponível.".into());
            }
            if let Some(mut stale) = servers.remove(worktree_path) {
                terminate_process_tree(&mut stale);
            }
        }
    }
    service
        .terminal_status
        .lock()
        .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
        .remove(worktree_path);
    let candidates = project_localhost_candidates_sync(
        worktree_path.to_string(),
        exclude_url.map(str::to_string),
    )?;
    let verified_count = candidates
        .iter()
        .filter(|candidate| candidate.verified_for_worktree)
        .count();
    if verified_count > 1 {
        return Err("Mais de um frontend ativo foi atribuído a esta worktree. Escolha a URL correta manualmente antes de iniciar outro script.".into());
    }
    if let Some(server) = verified_frontend_info(worktree_path, &candidates) {
        return Ok(server);
    }
    let script = package_script(directory, script_name)?;
    let command_line = command_for_script(&script.package_manager, &script.name)?;
    let mut command = Command::new("cmd.exe");
    command
        .args(["/D", "/S", "/C", &command_line])
        .current_dir(&script.package_directory)
        .env("HOST", "127.0.0.1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar o script {}: {error}", script.name))?;
    let job_handle = match assign_managed_job(&child) {
        Ok(handle) => handle,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let info = Arc::new(Mutex::new(ProjectDevServerInfo {
        state: "starting".into(),
        url: None,
        worktree_path: Some(worktree_path.to_string()),
        script_name: Some(script.name.clone()),
        verified_for_worktree: true,
        http_status: None,
        error: None,
        logs: None,
    }));
    let mut output_threads = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        output_threads.push(capture_child_output(stdout, Arc::clone(&info), false));
    }
    if let Some(stderr) = child.stderr.take() {
        output_threads.push(capture_child_output(stderr, Arc::clone(&info), true));
    }
    let initial = info
        .lock()
        .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
        .clone();
    let mut servers = service
        .servers
        .lock()
        .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
    let now = Instant::now();
    servers.insert(
        worktree_path.to_string(),
        ManagedDevServer {
            child,
            job_handle,
            info,
            started_at: now,
            last_listener_probe: now
                .checked_sub(SERVER_LISTENER_PROBE_INTERVAL)
                .unwrap_or(now),
            output_threads,
        },
    );
    Ok(initial)
}

#[tauri::command]
pub(crate) async fn project_dev_server_status(
    directory: String,
    service: State<'_, ProjectEnvironmentService>,
) -> Result<ProjectDevServerInfo, String> {
    let worktree_path = tauri::async_runtime::spawn_blocking(move || {
        project_worktree_or_plain_directory(&directory).map(|value| value.0)
    })
    .await
    .map_err(|_| "A consulta da worktree ativa foi interrompida.".to_string())??;
    dev_server_status_for_worktree(&worktree_path, &service).await
}

async fn dev_server_status_for_worktree(
    worktree_path: &str,
    service: &ProjectEnvironmentService,
) -> Result<ProjectDevServerInfo, String> {
    let gate = service.operation_gate(worktree_path)?;
    let (info_ref, probe_listeners) = {
        let _operation = gate
            .lock()
            .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
        let mut servers = service
            .servers
            .lock()
            .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
        if !servers.contains_key(worktree_path) {
            drop(servers);
            drop(_operation);
            return terminal_or_detected_status(worktree_path, service);
        }
        let managed = servers
            .get_mut(worktree_path)
            .ok_or("O registro do servidor local mudou durante a consulta.")?;
        if let Some(status) = managed
            .child
            .try_wait()
            .map_err(|_| "Não foi possível consultar o processo do servidor local.".to_string())?
        {
            let managed = servers
                .remove(worktree_path)
                .ok_or("O servidor local terminou e seu registro mudou durante a consulta.")?;
            let was_running = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
                .state
                == "running";
            drop(servers);
            let mut managed = managed;
            terminate_process_tree(&mut managed);
            let mut info = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
            info.state = if status.success() && was_running {
                "stopped"
            } else {
                "failed"
            }
            .into();
            if info.state == "stopped" {
                info.error = None;
            } else {
                let exit_reason = format!(
                    "O script de desenvolvimento terminou antes de conectar (código {}).",
                    status.code().unwrap_or(-1)
                );
                info.error = Some(info.error.take().map_or(exit_reason.clone(), |last_error| {
                    format!("{exit_reason} Última falha de conexão: {last_error}")
                }));
            }
            let finished_info = info.clone();
            drop(info);
            remember_terminal_status(worktree_path, finished_info, service)?;
            drop(_operation);
            return terminal_or_detected_status(worktree_path, service);
        }
        if managed
            .info
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
            .state
            == "starting"
            && startup_timed_out(managed.started_at, Instant::now())
        {
            let mut managed = servers
                .remove(worktree_path)
                .ok_or("O servidor local mudou durante o tempo-limite de inicialização.")?;
            drop(servers);
            terminate_process_tree(&mut managed);
            let mut info = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
            info.state = "failed".into();
            info.error = Some(format!(
                "O servidor não anunciou nem validou um frontend localhost em {} segundos.",
                SERVER_START_TIMEOUT.as_secs()
            ));
            let failed_info = info.clone();
            drop(info);
            remember_terminal_status(worktree_path, failed_info.clone(), service)?;
            return Ok(failed_info);
        }
        let now = Instant::now();
        let no_url = managed
            .info
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
            .url
            .is_none();
        let probe_listeners = no_url
            && now.duration_since(managed.last_listener_probe) >= SERVER_LISTENER_PROBE_INTERVAL;
        if probe_listeners {
            managed.last_listener_probe = now;
        }
        (Arc::clone(&managed.info), probe_listeners)
    };
    let mut info = info_ref
        .lock()
        .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
        .clone();
    if info.url.is_none() && probe_listeners {
        let candidate_path = worktree_path.to_string();
        let discovery = tauri::async_runtime::spawn_blocking(move || {
            project_localhost_candidates_sync(candidate_path, None)
        })
        .await
        .map_err(|_| "A descoberta de portas localhost foi interrompida.".to_string())?;
        match discovery {
            Ok(candidates) => {
                if let Some(detected) = verified_frontend_info(worktree_path, &candidates) {
                    info.url = detected.url;
                    info.http_status = detected.http_status;
                    info.verified_for_worktree = true;
                }
            }
            Err(error) => info.error = Some(error),
        }
    }
    if info.url.is_none() {
        if info.error.is_none() {
            info.error =
                Some("O processo está ativo; aguardando endereço e resposta localhost.".into());
        }
        let _operation = gate
            .lock()
            .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
        let servers = service
            .servers
            .lock()
            .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
        if !servers
            .get(worktree_path)
            .is_some_and(|server| Arc::ptr_eq(&server.info, &info_ref))
        {
            drop(servers);
            return terminal_or_detected_status(worktree_path, service);
        }
        let mut latest = info_ref
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
        if latest.error.is_none() {
            latest.error = info.error;
        }
        return Ok(latest.clone());
    }
    let mut invalid_frontend = false;
    if let Some(url) = info.url.as_deref() {
        match probe_frontend_url(url).await {
            Ok(status) => {
                info.state = "running".into();
                info.http_status = Some(status);
                info.error = None;
            }
            Err(error) => {
                if managed_root_404_needs_target_route_probe(&info, &error) {
                    info.state = "running".into();
                    info.http_status = Some(404);
                    info.error = None;
                } else {
                    invalid_frontend = invalid_managed_frontend_error(&error);
                    info.state = if invalid_frontend {
                        "failed"
                    } else {
                        "starting"
                    }
                    .into();
                    info.http_status = error.contains("HTTP 404").then_some(404);
                    info.error = Some(error);
                }
            }
        }
    }
    let _operation = gate
        .lock()
        .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
    if invalid_frontend {
        let mut servers = service
            .servers
            .lock()
            .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
        if let Some(mut retired) =
            take_managed_server_if_current(&mut servers, &worktree_path, &info_ref)
        {
            terminate_process_tree(&mut retired);
            info.state = "failed".into();
            info.error = Some(
                "O script iniciou, mas o endereço anunciado não serviu um frontend HTML válido."
                    .into(),
            );
            info.logs = retired
                .info
                .lock()
                .ok()
                .and_then(|current| current.logs.clone());
            drop(servers);
            *info_ref
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())? =
                info.clone();
            remember_terminal_status(worktree_path, info, service)?;
            drop(_operation);
            return terminal_or_detected_status(worktree_path, service);
        } else {
            if let Some(managed) = servers.get(worktree_path) {
                return managed
                    .info
                    .lock()
                    .map(|current_info| current_info.clone())
                    .map_err(|_| "O estado do servidor local está indisponível.".into());
            }
            drop(servers);
            drop(_operation);
            return terminal_or_detected_status(worktree_path, service);
        }
    }
    let servers = service
        .servers
        .lock()
        .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
    let Some(managed) = servers
        .get(worktree_path)
        .filter(|server| Arc::ptr_eq(&server.info, &info_ref))
    else {
        drop(servers);
        drop(_operation);
        return terminal_or_detected_status(worktree_path, service);
    };
    let _ = managed;
    let mut latest = info_ref
        .lock()
        .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
    merge_server_status(&mut latest, info);
    Ok(latest.clone())
}

async fn probe_localhost_url(value: &str) -> Result<u16, String> {
    let url = validate_localhost_url(value)?;
    let client = localhost_http_client()?;
    client
        .get(url)
        .send()
        .await
        .map(|response| response.status().as_u16())
        .map_err(|error| format!("Falha real ao conectar ao localhost: {error}"))
}

async fn probe_frontend_url(value: &str) -> Result<u16, String> {
    let url = validate_localhost_url(value)?;
    let client = localhost_http_client()?;
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "text/html")
        .send()
        .await
        .map_err(|error| format!("Falha real ao conectar ao localhost: {error}"))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    if status == 404 {
        return Err(
            "O localhost respondeu HTTP 404; não foi conectado como frontend válido.".into(),
        );
    }
    let mut body = Vec::with_capacity(8_192);
    while body.len() < 8_192 {
        let Some(chunk) = response.chunk().await.map_err(|_| {
            "Não foi possível validar o documento HTML do frontend localhost.".to_string()
        })?
        else {
            break;
        };
        let remaining = 8_192 - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
    }
    let headers = format!("HTTP/1.1 {status} response\r\nContent-Type: {content_type}");
    if !is_frontend_document(status, &headers, &String::from_utf8_lossy(&body)) {
        return Err(format!("O localhost respondeu HTTP {status}, mas não entregou um documento HTML frontend válido."));
    }
    Ok(status)
}

fn same_localhost_server(left: &str, right: &str) -> bool {
    let (Ok(left), Ok(right)) = (validate_localhost_url(left), validate_localhost_url(right))
    else {
        return false;
    };
    left.scheme() == right.scheme() && left.port_or_known_default() == right.port_or_known_default()
}

#[tauri::command]
pub(super) async fn project_localhost_connect(
    directory: String,
    url: String,
    service: State<'_, ProjectEnvironmentService>,
) -> Result<ProjectDevServerInfo, String> {
    let worktree_path = tauri::async_runtime::spawn_blocking(move || {
        project_worktree_or_plain_directory(&directory).map(|value| value.0)
    })
    .await
    .map_err(|_| "A consulta da worktree ativa foi interrompida.".to_string())??;
    let safe_url = validate_localhost_url(&url)?.to_string();
    let http_status = probe_frontend_url(&safe_url).await?;
    let managed_url = service
        .servers
        .lock()
        .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?
        .get(&worktree_path)
        .and_then(|server| server.info.lock().ok().and_then(|info| info.url.clone()));
    let managed_match = managed_url
        .as_deref()
        .is_some_and(|managed| same_localhost_server(managed, &safe_url));
    let discovery_path = worktree_path.clone();
    let discovery_url = safe_url.clone();
    let discovered_match = tauri::async_runtime::spawn_blocking(move || {
        project_localhost_candidates_sync(discovery_path, None)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .is_some_and(|candidates| {
        candidates.iter().any(|candidate| {
            candidate.verified_for_worktree && same_localhost_server(&candidate.url, &discovery_url)
        })
    });
    let verified = managed_match || discovered_match;
    Ok(ProjectDevServerInfo {
        state: "connected".into(),
        url: Some(safe_url),
        worktree_path: verified.then_some(worktree_path),
        script_name: None,
        verified_for_worktree: verified,
        http_status: Some(http_status),
        error: None,
        logs: None,
    })
}

#[tauri::command]
pub(super) async fn project_localhost_open(url: String, app: AppHandle) -> Result<(), String> {
    let url = validate_localhost_url(&url)?;
    let status = probe_localhost_url(url.as_str()).await?;
    if !(200..300).contains(&status) {
        return Err(format!("O localhost respondeu HTTP {status}; o navegador não foi aberto para evitar seguir um redirecionamento não verificado."));
    }
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|error| format!("Não foi possível abrir o localhost no navegador: {error}"))
}

#[tauri::command]
pub(crate) async fn project_dev_server_stop(
    directory: String,
    app: AppHandle,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<ProjectEnvironmentService>();
        let (worktree_path, _) = project_worktree_or_plain_directory(&directory)?;
        stop_server_for_worktree(&worktree_path, &service)
    })
    .await
    .map_err(|_| "A parada do servidor local foi interrompida.".to_string())?
}

pub(super) fn project_dev_server_stop_sync(
    directory: String,
    service: &ProjectEnvironmentService,
) -> Result<(), String> {
    let (worktree_path, _) = project_worktree_or_plain_directory(&directory)?;
    stop_server_for_worktree(&worktree_path, service)
}

fn stop_server_for_worktree(
    worktree_path: &str,
    service: &ProjectEnvironmentService,
) -> Result<(), String> {
    let gate = service.operation_gate(&worktree_path)?;
    let _operation = gate
        .lock()
        .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
    let mut servers = service
        .servers
        .lock()
        .map_err(|_| "O controle dos servidores locais está indisponível.".to_string())?;
    if let Some(mut server) = servers.remove(worktree_path) {
        drop(servers);
        terminate_process_tree(&mut server);
        let mut info = server
            .info
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
        info.state = "stopped".into();
        info.error = None;
        remember_terminal_status(worktree_path, info.clone(), service)?;
    } else {
        drop(servers);
        let previous = service
            .terminal_status
            .lock()
            .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
            .get(worktree_path)
            .cloned()
            .unwrap_or_else(|| stopped_server_info(worktree_path));
        let stopped = ProjectDevServerInfo {
            state: "stopped".into(),
            error: None,
            ..previous
        };
        remember_terminal_status(worktree_path, stopped, service)?;
    }
    Ok(())
}

#[derive(Default)]
struct WorktreeEntry {
    path: Option<PathBuf>,
    head: Option<String>,
    branch: Option<String>,
    detached: bool,
    locked: bool,
    prunable: bool,
}

fn git_command(directory: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .arg("-c")
        .arg("core.fsmonitor=false")
        .arg("--no-optional-locks")
        .arg("-C")
        .arg(directory)
        .args(args);
    command.env("GIT_OPTIONAL_LOCKS", "0");
    super::configure_hidden_console(&mut command);
    command
}

fn git_output(directory: &Path, args: &[&str]) -> Result<Output, String> {
    let mut command = git_command(directory, args);
    command.output().map_err(|error| {
        format!("Não foi possível iniciar Git para inspecionar o projeto: {error}")
    })
}

fn git_repository_root(directory: &Path) -> Result<Option<PathBuf>, String> {
    let output = match git_command(directory, &["rev-parse", "--show-toplevel"]).output() {
        Ok(output) => output,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Não foi possível iniciar Git para inspecionar o projeto: {error}"
            ))
        }
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.to_ascii_lowercase().contains("not a git repository") {
            return Ok(None);
        }
        return Err(format!(
            "Git não conseguiu inspecionar a worktree: {}",
            stderr.trim()
        ));
    }
    if output.stdout.len() > MAX_GIT_OUTPUT_BYTES {
        return Err("A saída de Git excedeu o limite seguro de inspeção.".into());
    }
    let root = String::from_utf8(output.stdout)
        .map_err(|_| "Git retornou dados inválidos ao inspecionar as worktrees.".to_string())?;
    PathBuf::from(root.trim())
        .canonicalize()
        .map(Some)
        .map_err(|_| "A raiz retornada pelo Git não pôde ser normalizada.".to_string())
}

fn git_text(directory: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_output(directory, args)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Git não conseguiu inspecionar a worktree: {}",
            stderr.trim()
        ));
    }
    if output.stdout.len() > MAX_GIT_OUTPUT_BYTES {
        return Err("A saída de Git excedeu o limite seguro de inspeção.".into());
    }
    String::from_utf8(output.stdout)
        .map_err(|_| "Git retornou dados inválidos ao inspecionar as worktrees.".into())
}

fn parse_worktrees(output: &str) -> Vec<WorktreeEntry> {
    let mut result = Vec::new();
    let mut current = WorktreeEntry::default();
    for line in output.lines().chain(std::iter::once("")) {
        if line.is_empty() {
            if current.path.is_some() {
                result.push(current);
                current = WorktreeEntry::default();
            }
            continue;
        }
        if let Some(path) = line.strip_prefix("worktree ") {
            current.path = Some(PathBuf::from(path));
        } else if let Some(head) = line.strip_prefix("HEAD ") {
            current.head = Some(head.to_string());
        } else if let Some(branch) = line.strip_prefix("branch refs/heads/") {
            current.branch = Some(branch.to_string());
        } else if line == "detached" {
            current.detached = true;
        } else if line == "locked" || line.starts_with("locked ") {
            current.locked = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            current.prunable = true;
        }
    }
    result
}

fn worktree_status(path: &Path) -> Result<(bool, usize), String> {
    let output = git_text(
        path,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
    )?;
    let changed_files = output
        .lines()
        .filter(|line| !line.trim().is_empty())
        .count();
    Ok((changed_files > 0, changed_files))
}

fn canonical_worktree(path: PathBuf) -> Result<PathBuf, String> {
    let metadata = std::fs::symlink_metadata(&path)
        .map_err(|_| "Uma worktree listada pelo Git não está disponível.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Uma worktree listada pelo Git não é uma pasta regular segura.".into());
    }
    path.canonicalize()
        .map_err(|_| "Não foi possível normalizar o caminho de uma worktree.".into())
}

fn containing_worktree_root(
    paths: impl IntoIterator<Item = PathBuf>,
    selected_path: &Path,
) -> Result<PathBuf, String> {
    paths
        .into_iter()
        .filter_map(|path| canonical_worktree(path).ok())
        .filter(|path| selected_path.starts_with(path))
        .max_by_key(|path| path.components().count())
        .ok_or("O diretório selecionado não corresponde a uma worktree Git registrada.".into())
}

pub(super) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    text
}

fn project_worktrees_sync(directory: String) -> Result<ProjectWorktreeSnapshot, String> {
    let selected = super::project_catalog_directory(Some(directory))?;
    let selected_path = PathBuf::from(selected)
        .canonicalize()
        .map_err(|_| "O diretório ativo do projeto não pôde ser normalizado.".to_string())?;
    project_worktrees_sync_selected(&selected_path)
}

fn plain_directory_worktree_snapshot(selected_path: &Path) -> ProjectWorktreeSnapshot {
    let selected_directory = display_path(selected_path);
    ProjectWorktreeSnapshot {
        repository_root: selected_directory.clone(),
        selected_directory: selected_directory.clone(),
        project_relative_path: String::new(),
        worktrees: vec![ProjectWorktree {
            path: selected_directory.clone(),
            project_directory: selected_directory,
            project_directory_available: true,
            version_control: Some(ProjectVersionControl::NoGit),
            branch: None,
            head: String::new(),
            current: true,
            detached: false,
            dirty: false,
            changed_files: 0,
            locked: false,
            prunable: false,
        }],
    }
}

fn project_worktrees_sync_selected(
    selected_path: &Path,
) -> Result<ProjectWorktreeSnapshot, String> {
    let Some(current_worktree_root) = git_repository_root(selected_path)? else {
        return Ok(plain_directory_worktree_snapshot(selected_path));
    };
    let worktree_output = git_text(&current_worktree_root, &["worktree", "list", "--porcelain"])?;
    let mut entries = parse_worktrees(&worktree_output);
    let repository_root = entries
        .iter()
        .filter_map(|entry| entry.path.as_ref())
        .find_map(|path| canonical_worktree(path.clone()).ok())
        .ok_or(
            "O Git não retornou uma worktree física disponível para representar o repositório.",
        )?;
    let current_root = containing_worktree_root(
        entries.iter().filter_map(|entry| entry.path.clone()),
        &selected_path,
    )?;
    let project_relative_path = selected_path
        .strip_prefix(&current_root)
        .map_err(|_| "Não foi possível relacionar o diretório do projeto à sua worktree.")?;

    let mut worktrees = Vec::with_capacity(entries.len());
    for entry in entries.drain(..) {
        let Some(path) = entry.path else { continue };
        let canonical = match canonical_worktree(path.clone()) {
            Ok(path) => path,
            Err(_) if entry.prunable => {
                let display = display_path(&path);
                worktrees.push(ProjectWorktree {
                    path: display.clone(),
                    project_directory: display,
                    project_directory_available: false,
                    version_control: Some(ProjectVersionControl::Git),
                    branch: entry.branch,
                    head: entry.head.unwrap_or_default(),
                    current: false,
                    detached: entry.detached,
                    dirty: false,
                    changed_files: 0,
                    locked: entry.locked,
                    prunable: true,
                });
                continue;
            }
            Err(_) => continue,
        };
        let project_directory_path = canonical.join(project_relative_path);
        if !project_directory_path.starts_with(&canonical) {
            return Err("O subdiretório do projeto sairia do limite da worktree.".into());
        }
        let project_directory_canonical = project_directory_path.canonicalize().ok();
        let project_directory_available = std::fs::symlink_metadata(&project_directory_path)
            .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
            && project_directory_canonical
                .as_ref()
                .is_some_and(|resolved| resolved.starts_with(&canonical));
        let project_directory = if project_directory_available {
            project_directory_canonical.unwrap_or(project_directory_path.clone())
        } else {
            project_directory_path
        };
        let (dirty, changed_files) = worktree_status(&canonical)?;
        worktrees.push(ProjectWorktree {
            current: canonical == current_root,
            path: display_path(&canonical),
            project_directory: display_path(&project_directory),
            project_directory_available,
            version_control: Some(ProjectVersionControl::Git),
            branch: entry.branch,
            head: entry.head.unwrap_or_default(),
            detached: entry.detached,
            dirty,
            changed_files,
            locked: entry.locked,
            prunable: entry.prunable,
        });
    }
    worktrees.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));
    Ok(ProjectWorktreeSnapshot {
        repository_root: display_path(&repository_root),
        selected_directory: display_path(&selected_path),
        project_relative_path: project_relative_path.to_string_lossy().into_owned(),
        worktrees,
    })
}

#[tauri::command]
pub(crate) async fn project_worktrees(
    directory: String,
) -> Result<ProjectWorktreeSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || project_worktrees_sync(directory))
        .await
        .map_err(|_| "A consulta das worktrees foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) fn project_screenshots_list(
    directory: String,
) -> Result<Vec<ProjectScreenshot>, String> {
    let active = PathBuf::from(super::project_catalog_directory(Some(directory))?);
    let root = active.join(".normandy").join("screenshots");
    let metadata = match std::fs::symlink_metadata(&root) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => metadata,
        Ok(_) => return Err("A pasta de screenshots não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("Não foi possível consultar as screenshots do projeto.".into()),
    };
    let _ = metadata;
    let mut entries = Vec::new();
    for page_entry in std::fs::read_dir(&root)
        .map_err(|_| "Não foi possível listar as screenshots do projeto.".to_string())?
    {
        let page_entry =
            page_entry.map_err(|_| "Não foi possível ler uma pasta de screenshots.".to_string())?;
        let page_metadata = std::fs::symlink_metadata(page_entry.path())
            .map_err(|_| "Não foi possível validar uma pasta de screenshots.".to_string())?;
        if !page_metadata.is_dir() || page_metadata.file_type().is_symlink() {
            continue;
        }
        let page = page_entry.file_name().to_string_lossy().into_owned();
        for file_entry in std::fs::read_dir(page_entry.path())
            .map_err(|_| "Não foi possível listar os arquivos de screenshot.".to_string())?
        {
            let file_entry = file_entry
                .map_err(|_| "Não foi possível ler um arquivo de screenshot.".to_string())?;
            if file_entry
                .file_name()
                .to_string_lossy()
                .ends_with(".gitignore")
            {
                continue;
            }
            let file_metadata = std::fs::symlink_metadata(file_entry.path())
                .map_err(|_| "Não foi possível validar um arquivo de screenshot.".to_string())?;
            if !file_metadata.is_file()
                || file_metadata.file_type().is_symlink()
                || file_metadata.len() > 20 * 1024 * 1024
            {
                continue;
            }
            let name = file_entry.file_name().to_string_lossy().into_owned();
            if !name.ends_with("-comparacao.png") {
                continue;
            }
            let bytes = std::fs::read(file_entry.path())
                .map_err(|_| "Não foi possível abrir uma comparação de screenshot.".to_string())?;
            if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                continue;
            }
            let created_at = name
                .strip_suffix("-comparacao.png")
                .unwrap_or(&name)
                .to_string();
            entries.push(ProjectScreenshot {
                name,
                page: page.clone(),
                created_at,
                data_url: format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                ),
            });
            if entries.len() >= 100 {
                return Ok(entries);
            }
        }
    }
    entries.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(entries)
}

fn ensure_regular_directory(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let path = parent.join(name);
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(path),
        Ok(_) => {
            Err("O destino de screenshots contém um caminho que não é diretório regular.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(&path)
                .map_err(|_| "Não foi possível criar a pasta local de screenshots.".to_string())?;
            Ok(path)
        }
        Err(_) => Err("Não foi possível validar o destino de screenshots.".into()),
    }
}

fn ensure_screenshot_ignore(directory: &Path) -> Result<(), String> {
    let ignore = directory.join(".gitignore");
    match std::fs::symlink_metadata(&ignore) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => Ok(()),
        Ok(_) => Err("O arquivo .gitignore das screenshots não é um arquivo regular.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(ignore)
            .and_then(|mut file| file.write_all(b"*\n!.gitignore\n"))
            .map_err(|_| {
                "Não foi possível proteger as capturas locais contra inclusão no Git.".to_string()
            }),
        Err(_) => Err("Não foi possível validar o .gitignore das screenshots.".into()),
    }
}

fn screenshot_file(
    directory: &str,
    page: &str,
    date: &str,
    suffix: &str,
) -> Result<PathBuf, String> {
    if !page
        .bytes()
        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        || page.is_empty()
        || page.len() > 60
        || date.len() != 19
        || !date.as_bytes().iter().enumerate().all(|(index, byte)| {
            if [4, 7].contains(&index) {
                *byte == b'-'
            } else if index == 10 {
                *byte == b'T'
            } else if [13, 16].contains(&index) {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
        || !["antes", "depois", "comparacao"].contains(&suffix)
    {
        return Err("Os metadados da captura local são inválidos.".into());
    }
    let active = PathBuf::from(super::project_catalog_directory(Some(
        directory.to_string(),
    ))?)
    .canonicalize()
    .map_err(|_| "O diretório do projeto não pôde ser normalizado para screenshots.".to_string())?;
    let normandy = ensure_regular_directory(&active, ".normandy")?;
    let screenshots = ensure_regular_directory(&normandy, "screenshots")?;
    ensure_screenshot_ignore(&screenshots)?;
    let page_dir = ensure_regular_directory(&screenshots, page)?;
    Ok(page_dir.join(format!("{date}-{suffix}.png")))
}

pub(super) fn run_project_screenshot_script(arguments: &[&str]) -> Result<(), String> {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join(arguments[0]);
    let mut command = Command::new("node.exe");
    command.arg(script).args(&arguments[1..]);
    super::configure_hidden_console(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Não foi possível iniciar a captura local (Node.js): {error}"))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(if message.trim().is_empty() {
            "A captura localhost falhou no navegador automatizado.".into()
        } else {
            super::bounded_text(message.trim(), 1_000)
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn project_screenshot_capture(
    directory: String,
    url: String,
    route: String,
    page: String,
    date: String,
    phase: String,
    interactive_auth: bool,
) -> Result<(), String> {
    let url = validate_localhost_url(&url)?.to_string();
    if !["antes", "depois"].contains(&phase.as_str()) {
        return Err("A fase da captura precisa ser antes ou depois.".into());
    }
    let destination = screenshot_file(&directory, &page, &date, &phase)?;
    let destination = destination.to_string_lossy().into_owned();
    let mut arguments = vec![
        "capture-visual-preview.mjs",
        "--url",
        &url,
        "--route",
        &route,
        "--output",
        &destination,
        "--viewport-only",
    ];
    if interactive_auth {
        arguments.push("--interactive");
    }
    run_project_screenshot_script(&arguments)
}

#[tauri::command]
pub(crate) fn project_screenshot_compare(
    directory: String,
    page: String,
    date: String,
) -> Result<(), String> {
    let before = screenshot_file(&directory, &page, &date, "antes")?
        .to_string_lossy()
        .into_owned();
    let after = screenshot_file(&directory, &page, &date, "depois")?
        .to_string_lossy()
        .into_owned();
    let output = screenshot_file(&directory, &page, &date, "comparacao")?
        .to_string_lossy()
        .into_owned();
    run_project_screenshot_script(&[
        "create-visual-comparison.mjs",
        "--before",
        &before,
        "--after",
        &after,
        "--output",
        &output,
    ])
}

pub(super) fn validate_asset_library_directory(
    active_directory: &str,
    asset_directory: &str,
) -> Result<String, String> {
    let active = super::project_catalog_directory(Some(active_directory.to_string()))?;
    let assets = super::project_catalog_directory(Some(asset_directory.to_string()))?;
    if active.eq_ignore_ascii_case(&assets) {
        return Ok(assets);
    }
    let active_snapshot = project_worktrees_sync(active.clone())?;
    let assets_snapshot = project_worktrees_sync(assets.clone())?;
    if active_snapshot
        .repository_root
        .eq_ignore_ascii_case(&assets_snapshot.repository_root)
    {
        return Ok(assets);
    }
    Err(
        "A biblioteca de assets precisa pertencer ao mesmo repositório Git da worktree ativa."
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::{
        assign_managed_job, command_for_script, containing_worktree_root,
        dev_server_status_for_worktree, display_path, excluded_localhost_port, git_text,
        invalid_managed_frontend_error, is_frontend_document,
        managed_root_404_needs_target_route_probe, parse_netstat_loopback_listeners,
        parse_netstat_loopback_ports, parse_worktrees, probe_frontend_url, probe_http_port,
        project_dev_scripts_sync, project_file_entries_sync, project_previews_ui_image_read_sync,
        project_previews_ui_list_sync, project_worktree_or_plain_directory, project_worktrees_sync,
        project_worktrees_sync_selected, start_server_for_worktree, startup_timed_out,
        stop_server_for_worktree, take_managed_server_if_current, terminate_child_tree,
        terminate_process_tree, validate_asset_library_directory, validate_localhost_url,
        verified_frontend_info, worktree_listener_process_ids, worktree_status, LoopbackListener,
        ManagedDevServer, ProjectDevServerInfo, ProjectEnvironmentService, ProjectFileEntryKind,
        ProjectLocalhostCandidate, ProjectVersionControl, SERVER_START_TIMEOUT,
    };
    use std::collections::HashMap;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::Arc;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "normandy-worktree-test-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
            ));
            std::fs::create_dir_all(&path).expect("create temporary Git repository");
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn containing_worktree_prefers_the_most_specific_nested_root() {
        let parent = TempDir::new();
        let nested = parent.0.join("nested-worktree");
        std::fs::create_dir_all(&nested).expect("create nested worktree fixture");
        let selected = nested.join("project");
        std::fs::create_dir_all(&selected).expect("create selected project fixture");
        let canonical_selected = selected
            .canonicalize()
            .expect("canonicalize selected project");

        let root =
            containing_worktree_root(vec![parent.0.clone(), nested.clone()], &canonical_selected)
                .expect("resolve deepest containing worktree");

        assert_eq!(
            root,
            nested.canonicalize().expect("canonicalize nested root")
        );
    }

    #[test]
    fn registered_plain_project_gets_a_gitless_worktree_context_without_git_mutations() {
        let project = TempDir::new();
        let root = project.0.join("paciência");
        std::fs::create_dir_all(&root).expect("create plain project directory");
        std::fs::write(root.join("preserve.txt"), "keep").expect("write plain project fixture");
        let selected = root
            .canonicalize()
            .expect("canonicalize plain project root");

        let snapshot = project_worktrees_sync_selected(&selected)
            .expect("a registered directory without Git remains a selectable project root");

        assert_eq!(snapshot.repository_root, display_path(&selected));
        assert_eq!(snapshot.selected_directory, display_path(&selected));
        assert_eq!(snapshot.project_relative_path, "");
        assert_eq!(snapshot.worktrees.len(), 1);
        assert_eq!(snapshot.worktrees[0].path, display_path(&selected));
        assert_eq!(
            snapshot.worktrees[0].version_control,
            Some(ProjectVersionControl::NoGit)
        );
        assert!(snapshot.worktrees[0].current);
        assert_eq!(snapshot.worktrees[0].head, "");
        assert_eq!(std::fs::read(root.join("preserve.txt")).unwrap(), b"keep");
    }

    fn git(path: &std::path::Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .expect("run git fixture");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn discovers_real_worktrees_and_maps_a_selected_subdirectory_without_mutating_git() {
        let repository = TempDir::new();
        git(&repository.0, &["init", "--quiet", "-b", "main"]);
        git(
            &repository.0,
            &["config", "user.email", "test@example.invalid"],
        );
        git(&repository.0, &["config", "user.name", "Normandy test"]);
        std::fs::create_dir_all(repository.0.join("apps/site")).expect("create nested project");
        std::fs::write(repository.0.join("apps/site/index.html"), "initial")
            .expect("write nested file");
        git(&repository.0, &["add", "apps/site/index.html"]);
        git(&repository.0, &["commit", "--quiet", "-m", "initial"]);
        let feature = repository.0.with_file_name(format!(
            "{}-feature",
            repository.0.file_name().unwrap().to_string_lossy()
        ));
        git(
            &repository.0,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feature",
                feature.to_str().unwrap(),
            ],
        );
        let initial_head = git_text(&repository.0, &["rev-parse", "HEAD"]).unwrap();

        let snapshot = project_worktrees_sync(
            repository
                .0
                .join("apps/site")
                .to_string_lossy()
                .into_owned(),
        )
        .unwrap();
        let feature_snapshot =
            project_worktrees_sync(feature.join("apps/site").to_string_lossy().into_owned())
                .unwrap();

        assert_eq!(snapshot.worktrees.len(), 2);
        assert_eq!(
            snapshot.repository_root,
            display_path(&repository.0.canonicalize().unwrap())
        );
        assert_eq!(
            snapshot.selected_directory,
            display_path(
                &repository
                    .0
                    .canonicalize()
                    .unwrap()
                    .join("apps")
                    .join("site")
            )
        );
        assert!(!snapshot.repository_root.starts_with(r"\\?\"));
        assert!(snapshot
            .worktrees
            .iter()
            .all(|worktree| !worktree.path.starts_with(r"\\?\")
                && !worktree.project_directory.starts_with(r"\\?\")));
        assert_eq!(feature_snapshot.repository_root, snapshot.repository_root);
        assert_eq!(snapshot.project_relative_path, "apps\\site");
        assert_eq!(
            validate_asset_library_directory(
                &feature.join("apps/site").to_string_lossy(),
                &repository.0.to_string_lossy()
            )
            .unwrap(),
            repository.0.canonicalize().unwrap().to_string_lossy()
        );
        assert!(snapshot.worktrees.iter().any(|worktree| worktree.current
            && worktree.branch.as_deref() == Some("main")
            && worktree.project_directory.ends_with("apps\\site")));
        assert!(snapshot
            .worktrees
            .iter()
            .any(|worktree| worktree.branch.as_deref() == Some("feature") && !worktree.current));
        assert_eq!(
            git_text(&repository.0, &["rev-parse", "HEAD"]).unwrap(),
            initial_head
        );
        assert_eq!(
            git_text(&repository.0, &["branch", "--format=%(refname:short)"])
                .unwrap()
                .lines()
                .count(),
            2
        );
        let _ = std::fs::remove_dir_all(feature);
    }

    #[test]
    fn project_file_browser_lists_real_entries_and_rejects_traversal_or_build_directories() {
        let project = TempDir::new();
        std::fs::create_dir_all(project.0.join("src/components")).unwrap();
        std::fs::create_dir_all(project.0.join("node_modules/pkg")).unwrap();
        std::fs::create_dir_all(project.0.join("target/debug")).unwrap();
        std::fs::create_dir_all(project.0.join(".git/objects")).unwrap();
        std::fs::write(project.0.join("README.md"), "source README").unwrap();
        std::fs::write(project.0.join("src/components/App.tsx"), "source file").unwrap();
        std::fs::write(project.0.join("node_modules/pkg/index.js"), "dependency").unwrap();

        let root_listing =
            project_file_entries_sync(project.0.to_string_lossy().into_owned(), String::new())
                .expect("list project root");
        assert_eq!(root_listing.relative_directory, "");
        assert!(root_listing.entries.iter().any(|entry| {
            entry.name == "src" && matches!(entry.kind, ProjectFileEntryKind::Directory)
        }));
        assert!(root_listing.entries.iter().any(|entry| {
            entry.name == "README.md" && matches!(entry.kind, ProjectFileEntryKind::File)
        }));
        assert!(!root_listing
            .entries
            .iter()
            .any(|entry| { matches!(entry.name.as_str(), "node_modules" | "target" | ".git") }));

        let nested_listing = project_file_entries_sync(
            project.0.to_string_lossy().into_owned(),
            "src/components".into(),
        )
        .expect("list nested source directory");
        assert!(nested_listing.entries.iter().any(|entry| {
            entry.relative_path == "src/components/App.tsx"
                && entry.size == "source file".len() as u64
        }));
        assert!(project_file_entries_sync(
            project.0.to_string_lossy().into_owned(),
            "../outside".into(),
        )
        .is_err());
    }

    #[test]
    fn previews_ui_listing_handles_missing_empty_and_sorts_recent_supported_images() {
        let project = TempDir::new();
        let missing =
            project_previews_ui_list_sync(project.0.to_string_lossy().into_owned()).unwrap();
        assert!(!missing.exists);
        assert!(missing.images.is_empty());

        let previews = project.0.join("previews-ui");
        fs::create_dir_all(&previews).unwrap();
        let empty =
            project_previews_ui_list_sync(project.0.to_string_lossy().into_owned()).unwrap();
        assert!(empty.exists);
        assert!(empty.images.is_empty());

        let image = include_bytes!("../../references/normandy-avatar.png");
        fs::write(previews.join("old.png"), image).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        fs::write(previews.join("recent.png"), image).unwrap();
        fs::write(previews.join("ignore.gif"), b"gif is not supported").unwrap();
        let listing =
            project_previews_ui_list_sync(project.0.to_string_lossy().into_owned()).unwrap();
        assert_eq!(
            listing
                .images
                .iter()
                .map(|item| item.filename.as_str())
                .collect::<Vec<_>>(),
            vec!["recent.png", "old.png"]
        );
        assert!(listing
            .images
            .iter()
            .all(|item| item.relative_path.starts_with("previews-ui/")));
    }

    #[test]
    fn previews_ui_image_read_revalidates_path_metadata_and_image_signature() {
        let project = TempDir::new();
        let previews = project.0.join("previews-ui");
        fs::create_dir_all(&previews).unwrap();
        let bytes = include_bytes!("../../references/normandy-avatar.png");
        fs::write(previews.join("screen.png"), bytes).unwrap();
        let item = project_previews_ui_list_sync(project.0.to_string_lossy().into_owned())
            .unwrap()
            .images
            .remove(0);
        let image = project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            item.relative_path.clone(),
            item.size,
            item.modified_at,
        )
        .unwrap();
        assert!(image.data_url.starts_with("data:image/png;base64,"));
        assert!(project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            "previews-ui/../screen.png".into(),
            item.size,
            item.modified_at
        )
        .is_err());
        assert!(project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            item.relative_path,
            item.size + 1,
            item.modified_at
        )
        .unwrap_err()
        .contains("mudou desde a listagem"));
    }

    #[test]
    fn detects_only_known_dev_scripts_and_manager_without_installing_or_rewriting_project_files() {
        let repository = TempDir::new();
        git(&repository.0, &["init", "--quiet"]);
        let manifest = r#"{"packageManager":"pnpm@9.0.0","scripts":{"dev":"vite --host","build":"vite build","start:local":"node server.js"}}"#;
        std::fs::write(repository.0.join("package.json"), manifest)
            .expect("write package manifest");

        let scripts =
            project_dev_scripts_sync(repository.0.to_string_lossy().into_owned()).unwrap();

        assert_eq!(scripts.package_manager.as_deref(), Some("pnpm"));
        assert_eq!(
            scripts
                .scripts
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            vec!["dev", "start:local"]
        );
        assert_eq!(
            std::fs::read_to_string(repository.0.join("package.json")).unwrap(),
            manifest
        );
        assert!(!repository.0.join("node_modules").exists());
    }

    #[test]
    fn dev_script_keeps_the_projects_declared_port_configuration() {
        let command = command_for_script("npm", "dev").unwrap();
        assert_eq!(command, "npm.cmd run dev -- --host 127.0.0.1");
        assert!(!command.contains("--port"));
    }

    #[test]
    fn localhost_discovery_excludes_normandys_development_frontend_and_requested_origin() {
        assert!(excluded_localhost_port(1420, None));
        assert!(excluded_localhost_port(5173, Some(5173)));
        assert!(!excluded_localhost_port(5173, None));
    }

    #[test]
    fn managed_server_start_has_a_finite_readiness_deadline() {
        let now = Instant::now();
        assert!(!startup_timed_out(
            now - SERVER_START_TIMEOUT + Duration::from_secs(1),
            now
        ));
        assert!(startup_timed_out(
            now - SERVER_START_TIMEOUT - Duration::from_secs(1),
            now
        ));
    }

    #[test]
    fn discovers_an_ephemeral_loopback_http_port_without_a_fixed_port_assumption() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral loopback port");
        let port = listener.local_addr().expect("read ephemeral port").port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept localhost probe");
            let mut request = [0_u8; 512];
            let _ = stream.read(&mut request).expect("read HTTP probe");
            stream
                .write_all(b"HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok")
                .expect("reply to HTTP probe");
        });
        let status_text = format!(" TCP    127.0.0.1:{port}         0.0.0.0:0              LISTENING       1234\r\n TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       1234\r\n");
        assert_eq!(parse_netstat_loopback_ports(&status_text), vec![port]);
        assert_eq!(
            parse_netstat_loopback_listeners(&status_text),
            vec![LoopbackListener {
                port,
                process_id: 1234
            }]
        );
        assert_eq!(probe_http_port(port), Some(200));
        server.join().expect("localhost probe server completed");
    }

    #[test]
    fn localhost_url_validation_rejects_remote_hosts_credentials_and_query_secrets() {
        assert!(validate_localhost_url("http://localhost:5173/").is_ok());
        assert!(validate_localhost_url("http://127.0.0.1:4100/app").is_ok());
        assert!(validate_localhost_url("http://example.com:5173/").is_err());
        assert!(validate_localhost_url("http://user:secret@localhost:5173/").is_err());
        assert!(validate_localhost_url("http://localhost:5173/?token=secret").is_err());
    }

    #[test]
    fn frontend_detection_rejects_not_found_redirects_and_non_html_http_services() {
        let headers = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8";
        assert!(is_frontend_document(200, headers, "<!doctype html><html><body><div id=app></div><script src=app.js></script></body></html>"));
        assert!(is_frontend_document(
            200,
            headers,
            "<html><body><main>Server rendered application</main></body></html>"
        ));
        assert!(!is_frontend_document(
            404,
            "HTTP/1.1 404 Not Found\r\nContent-Type: text/html",
            "<html><body>Not found</body></html>"
        ));
        assert!(!is_frontend_document(
            302,
            "HTTP/1.1 302 Found\r\nContent-Type: text/html",
            "<html><body>Redirect</body></html>"
        ));
        assert!(!is_frontend_document(
            200,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json",
            "{\"ok\":true}"
        ));
    }

    #[tokio::test]
    async fn manual_localhost_connection_rejects_404_and_accepts_a_real_html_frontend() {
        fn serve_once(response: &'static [u8]) -> (String, std::thread::JoinHandle<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral frontend port");
            let port = listener.local_addr().expect("read frontend port").port();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().expect("accept frontend probe");
                let mut request = [0_u8; 1_024];
                let _ = stream.read(&mut request).expect("read frontend request");
                stream
                    .write_all(response)
                    .expect("respond to frontend probe");
            });
            (format!("http://127.0.0.1:{port}/"), server)
        }

        let (not_found_url, not_found_server) = serve_once(b"HTTP/1.1 404 Not Found\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<html><body>not found</body></html>");
        let not_found = probe_frontend_url(&not_found_url).await;
        not_found_server.join().expect("404 fixture finished");
        assert!(not_found.unwrap_err().contains("HTTP 404"));

        let (frontend_url, frontend_server) = serve_once(b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html><body><div id=app>Frontend</div></body></html>");
        assert_eq!(probe_frontend_url(&frontend_url).await.unwrap(), 200);
        frontend_server.join().expect("frontend fixture finished");
    }

    #[test]
    fn distinguishes_an_invalid_managed_frontend_from_transient_or_auth_errors() {
        assert!(invalid_managed_frontend_error(
            "O localhost respondeu HTTP 404; não foi conectado como frontend válido."
        ));
        assert!(invalid_managed_frontend_error(
            "O localhost respondeu HTTP 200, mas não entregou um documento HTML frontend válido."
        ));
        assert!(!invalid_managed_frontend_error(
            "O localhost respondeu HTTP 401, mas não entregou um documento HTML frontend válido."
        ));
        assert!(!invalid_managed_frontend_error(
            "O localhost respondeu HTTP 500, mas não entregou um documento HTML frontend válido."
        ));
        assert!(!invalid_managed_frontend_error(
            "Falha real ao conectar ao localhost: conexão recusada"
        ));
    }

    #[test]
    fn managed_worktree_script_root_404_is_deferred_to_the_concrete_capture_route() {
        let error = "O localhost respondeu HTTP 404; não foi conectado como frontend válido.";
        let managed = ProjectDevServerInfo {
            state: "running".into(),
            url: Some("http://127.0.0.1:3000/".into()),
            worktree_path: Some("C:/repo".into()),
            script_name: Some("dev".into()),
            verified_for_worktree: true,
            http_status: Some(404),
            error: None,
            logs: None,
        };
        assert!(managed_root_404_needs_target_route_probe(&managed, error));

        let external = ProjectDevServerInfo {
            script_name: None,
            ..managed.clone()
        };
        assert!(!managed_root_404_needs_target_route_probe(&external, error));
        let unverified = ProjectDevServerInfo {
            verified_for_worktree: false,
            ..managed
        };
        assert!(!managed_root_404_needs_target_route_probe(
            &unverified,
            error
        ));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn managed_server_starts_once_hides_console_reaches_http_and_stops_only_its_job() {
        use std::os::windows::process::CommandExt;

        let temporary = TempDir::new();
        let package_directory = temporary.0.join("project with spaces");
        std::fs::create_dir_all(&package_directory).expect("create isolated worktree fixture");
        std::fs::write(
            package_directory.join("package.json"),
            r#"{"scripts":{"dev":"node server.cjs"}}"#,
        )
        .expect("write synthetic package manifest");
        std::fs::write(
            package_directory.join("server.cjs"),
            "const http = require('node:http');\nconst server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><body><div>fixture</div></body></html>'); });\nserver.listen(0, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${server.address().port}/`));\n",
        ).expect("write synthetic frontend server");

        let (worktree_path, _) =
            project_worktree_or_plain_directory(&package_directory.to_string_lossy())
                .expect("resolve isolated fixture worktree");
        let directory = package_directory.to_string_lossy().into_owned();
        let service = Arc::new(ProjectEnvironmentService::default());
        let starts = (0..2)
            .map(|_| {
                let service = Arc::clone(&service);
                let directory = directory.clone();
                let worktree_path = worktree_path.clone();
                std::thread::spawn(move || {
                    start_server_for_worktree(&directory, &worktree_path, "dev", None, &service)
                })
            })
            .collect::<Vec<_>>();
        for start in starts {
            assert_eq!(
                start
                    .join()
                    .expect("join concurrent start request")
                    .unwrap()
                    .script_name
                    .as_deref(),
                Some("dev")
            );
        }
        assert_eq!(
            service.servers.lock().unwrap().len(),
            1,
            "two start requests created more than one managed process"
        );

        let mut status = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .unwrap();
        for _ in 0..30 {
            if status.state == "running" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            status = dev_server_status_for_worktree(&worktree_path, &service)
                .await
                .unwrap();
        }
        assert_eq!(
            status.state, "running",
            "server did not become HTTP-ready: {:?}",
            status.error
        );
        assert!(status.verified_for_worktree);
        assert_eq!(status.http_status, Some(200));
        let server_url = status
            .url
            .clone()
            .expect("server URL discovered from output");
        let server_port = validate_localhost_url(&server_url).unwrap().port().unwrap();

        let mut unrelated = Command::new("cmd.exe")
            .args(["/D", "/S", "/C", "ping -n 30 127.0.0.1 >NUL"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
            .spawn()
            .expect("start unrelated process fixture");
        stop_server_for_worktree(&worktree_path, &service)
            .expect("stop only managed worktree server");
        assert!(service.servers.lock().unwrap().is_empty());
        assert!(
            unrelated
                .try_wait()
                .expect("check unrelated process")
                .is_none(),
            "stop killed a process outside the Normandy job"
        );
        let stopped = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .unwrap();
        assert_eq!(stopped.state, "stopped");
        assert!(
            TcpStream::connect_timeout(
                &format!("127.0.0.1:{server_port}")
                    .parse()
                    .expect("parse fixture server address"),
                Duration::from_millis(250),
            )
            .is_err(),
            "managed server listener survived stop"
        );
        terminate_child_tree(&mut unrelated);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn failed_managed_server_retains_exit_error_and_logs_until_restarted_or_stopped() {
        let temporary = TempDir::new();
        let package_directory = temporary.0.join("failing-project");
        std::fs::create_dir_all(&package_directory).expect("create isolated failing fixture");
        std::fs::write(
            package_directory.join("package.json"),
            r#"{"scripts":{"dev":"node missing-server.cjs"}}"#,
        )
        .expect("write failing fixture manifest");
        let (worktree_path, _) =
            project_worktree_or_plain_directory(&package_directory.to_string_lossy())
                .expect("resolve failing fixture worktree");
        let directory = package_directory.to_string_lossy().into_owned();
        let service = ProjectEnvironmentService::default();
        let initial = start_server_for_worktree(&directory, &worktree_path, "dev", None, &service)
            .expect("start failing server fixture");
        assert_eq!(initial.state, "starting");

        let mut status = initial;
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(250)).await;
            status = dev_server_status_for_worktree(&worktree_path, &service)
                .await
                .expect("query failing fixture status");
            if status.state == "failed" {
                break;
            }
        }
        assert_eq!(status.state, "failed");
        assert!(status
            .error
            .as_deref()
            .is_some_and(|error| error.contains("código")));
        assert!(
            status
                .logs
                .as_deref()
                .is_some_and(|logs| logs.contains("missing-server.cjs")),
            "server stderr was not retained; state={:?} error={:?} logs={:?}",
            status.state,
            status.error,
            status.logs
        );
        assert!(
            service.servers.lock().unwrap().is_empty(),
            "failed process remained registered as active"
        );

        let repeated = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .expect("query retained failure without respawning");
        assert_eq!(repeated.state, "failed");
        assert_eq!(repeated.logs, status.logs);

        stop_server_for_worktree(&worktree_path, &service)
            .expect("acknowledge stopped failed process");
        let stopped = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .expect("query stopped fixture");
        assert_eq!(stopped.state, "stopped");
        assert_eq!(stopped.logs, status.logs);
    }

    #[test]
    fn only_reuses_frontends_verified_for_the_selected_worktree() {
        let candidates = vec![
            ProjectLocalhostCandidate {
                url: "http://127.0.0.1:3000/".into(),
                port: 3000,
                http_status: 200,
                verified_for_worktree: false,
            },
            ProjectLocalhostCandidate {
                url: "http://127.0.0.1:5173/".into(),
                port: 5173,
                http_status: 200,
                verified_for_worktree: true,
            },
        ];
        let selected = verified_frontend_info("C:/repo-worktree", &candidates).unwrap();
        assert_eq!(selected.url.as_deref(), Some("http://127.0.0.1:5173/"));
        assert_eq!(selected.worktree_path.as_deref(), Some("C:/repo-worktree"));
        assert_eq!(selected.script_name, None);
        assert!(selected.verified_for_worktree);
        assert!(verified_frontend_info("C:/repo-worktree", &candidates[..1]).is_none());
        let multiple = [
            candidates[1].clone(),
            ProjectLocalhostCandidate {
                url: "http://127.0.0.1:6006/".into(),
                port: 6006,
                http_status: 200,
                verified_for_worktree: true,
            },
        ];
        assert!(verified_frontend_info("C:/repo-worktree", &multiple).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn invalid_server_cleanup_only_terminates_the_child_registered_as_managed() {
        use std::process::{Command, Stdio};
        use std::sync::{Arc, Mutex};

        let mut command = Command::new("cmd.exe");
        command
            .args(["/D", "/S", "/C", "ping -n 30 127.0.0.1 >NUL"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        let child = command.spawn().expect("start owned managed-server fixture");
        let job_handle = assign_managed_job(&child).expect("assign process fixture job");
        let info = Arc::new(Mutex::new(ProjectDevServerInfo {
            state: "failed".into(),
            url: Some("http://127.0.0.1:8788/".into()),
            worktree_path: Some("C:/repo".into()),
            script_name: Some("dev".into()),
            verified_for_worktree: true,
            http_status: Some(404),
            error: Some("HTTP 404".into()),
            logs: Some("[stderr] fixture".into()),
        }));
        let mut servers = HashMap::from([(
            "C:/repo".into(),
            ManagedDevServer {
                child,
                job_handle,
                info: Arc::clone(&info),
                started_at: Instant::now(),
                last_listener_probe: Instant::now(),
                output_threads: Vec::new(),
            },
        )]);
        let unrelated_info = Arc::new(Mutex::new(ProjectDevServerInfo {
            state: "connected".into(),
            url: Some("http://localhost:3000/".into()),
            worktree_path: None,
            script_name: None,
            verified_for_worktree: false,
            http_status: Some(200),
            error: None,
            logs: None,
        }));

        assert!(take_managed_server_if_current(&mut servers, "C:/repo", &unrelated_info).is_none());
        let mut retired = take_managed_server_if_current(&mut servers, "C:/repo", &info)
            .expect("remove only the registered child");
        assert!(servers.is_empty());
        terminate_process_tree(&mut retired);
        assert!(retired
            .child
            .try_wait()
            .expect("query terminated owned child")
            .is_some());
    }

    #[cfg(windows)]
    #[test]
    fn listener_process_verification_matches_worktree_command_path_not_sibling_paths() {
        use std::process::{Command, Stdio};

        let active_root = std::env::current_dir().expect("read test worktree root");
        let unrelated_root = active_root.with_file_name("normandy-unrelated-worktree");
        let spawn_process = |root: &Path| {
            let marker = root.to_string_lossy().replace('\'', "''");
            let script = format!("$marker = '{marker}'; Start-Sleep -Seconds 30");
            Command::new("powershell.exe")
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &script,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("start process fixture with worktree marker")
        };
        let mut active_process = spawn_process(&active_root);
        let mut unrelated_process = spawn_process(&unrelated_root);
        let process_ids = [active_process.id(), unrelated_process.id()];

        let verified = worktree_listener_process_ids(&active_root.to_string_lossy(), &process_ids);

        assert!(verified.contains(&active_process.id()));
        assert!(!verified.contains(&unrelated_process.id()));
        terminate_child_tree(&mut active_process);
        terminate_child_tree(&mut unrelated_process);
    }

    #[test]
    fn parses_branch_detached_locked_and_prunable_worktree_metadata_without_changing_refs() {
        let entries = parse_worktrees(concat!(
            "worktree C:/Projects/site\nHEAD abc123\nbranch refs/heads/main\n\n",
            "worktree C:/Projects/site-feature\nHEAD def456\nbranch refs/heads/feature\nlocked test lock\n\n",
            "worktree C:/Projects/site-detached\nHEAD ghi789\ndetached\nprunable gitdir file points to non-existent location\n\n",
        ));
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert!(entries[1].locked);
        assert!(entries[2].detached);
        assert!(entries[2].prunable);
    }

    #[test]
    fn reports_dirty_status_read_only_and_counts_untracked_files() {
        let repository = TempDir::new();
        git(&repository.0, &["init", "--quiet"]);
        git(
            &repository.0,
            &["config", "user.email", "test@example.invalid"],
        );
        git(&repository.0, &["config", "user.name", "Normandy test"]);
        std::fs::write(repository.0.join("index.html"), "initial").expect("write initial file");
        git(&repository.0, &["add", "index.html"]);
        git(&repository.0, &["commit", "--quiet", "-m", "initial"]);

        assert_eq!(worktree_status(&repository.0).unwrap(), (false, 0));
        std::fs::write(repository.0.join("index.html"), "modified").expect("modify tracked file");
        std::fs::write(repository.0.join("new.txt"), "untracked").expect("write untracked file");
        assert_eq!(worktree_status(&repository.0).unwrap(), (true, 2));
        assert_eq!(
            std::fs::read_to_string(repository.0.join("index.html")).unwrap(),
            "modified"
        );
    }
}
