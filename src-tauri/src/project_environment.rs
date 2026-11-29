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
const MAX_PROJECT_SCREENSHOT_BYTES: u64 = 20 * 1024 * 1024;
static MANUAL_SCREENSHOT_SEQUENCE: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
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

struct ProjectLocalhostDiscovery {
    frontends: Vec<ProjectLocalhostCandidate>,
    backend_ports: Vec<u16>,
    communication_failure_ports: Vec<u16>,
    preferred_frontend_port: Option<u16>,
}

fn associated_backend_ports(
    listeners: &[LoopbackListener],
    worktree_processes: &HashSet<u32>,
    frontend_ports: &HashSet<u16>,
    http_service_ports: &HashSet<u16>,
) -> Vec<u16> {
    let mut ports = listeners
        .iter()
        .filter(|listener| {
            worktree_processes.contains(&listener.process_id)
                && !frontend_ports.contains(&listener.port)
                && http_service_ports.contains(&listener.port)
        })
        .map(|listener| listener.port)
        .collect::<Vec<_>>();
    ports.sort_unstable();
    ports.dedup();
    ports
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct LoopbackListener {
    port: u16,
    process_id: u32,
}

#[derive(Default)]
struct WorktreeListenerAssociation {
    process_ids: HashSet<u32>,
    configured_ports: HashSet<u16>,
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
    if error.contains("API/backend") {
        return false;
    }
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
    server.script_name.is_some()
        && server.verified_for_worktree
        && error.contains("HTTP 404")
        && !error.contains("API/backend")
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
    preferred_port: Option<u16>,
) -> Option<ProjectDevServerInfo> {
    let verified = candidates
        .iter()
        .filter(|candidate| candidate.verified_for_worktree)
        .collect::<Vec<_>>();
    let candidate = match verified.as_slice() {
        [candidate] => *candidate,
        _ => {
            let preferred = preferred_port?;
            let mut matches = verified
                .into_iter()
                .filter(|candidate| candidate.port == preferred);
            let candidate = matches.next()?;
            if matches.next().is_some() {
                return None;
            }
            candidate
        }
    };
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

fn append_local_screenshots(
    root: &Path,
    screenshots_root: &Path,
    entries_seen: &mut usize,
    images: &mut Vec<ProjectPreviewImage>,
    warnings: &mut Vec<String>,
    omitted_warnings: &mut usize,
) -> Result<(), String> {
    let mut pages = fs::read_dir(screenshots_root)
        .map_err(|_| "Não foi possível listar screenshots locais da worktree.".to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Uma entrada de screenshots locais mudou durante a leitura.".to_string())?;
    pages.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
    for page in pages {
        *entries_seen += 1;
        if *entries_seen > MAX_PREVIEW_UI_SCAN_ENTRIES {
            return Err(format!("As capturas excedem o limite de {MAX_PREVIEW_UI_SCAN_ENTRIES} entradas; a galeria não exibirá um inventário parcial."));
        }
        let page_name = page.file_name().to_string_lossy().into_owned();
        if page_name.is_empty() || page_name.starts_with('.') || page_name.chars().any(char::is_control) {
            continue;
        }
        let page_path = page.path();
        let page_metadata = fs::symlink_metadata(&page_path)
            .map_err(|_| "Uma pasta de screenshots locais mudou durante a leitura.".to_string())?;
        if !page_metadata.is_dir() || page_metadata.file_type().is_symlink() {
            continue;
        }
        let canonical_page = page_path.canonicalize()
            .map_err(|_| "Uma pasta de screenshots locais não pôde ser normalizada.".to_string())?;
        if !canonical_page.starts_with(screenshots_root) || !canonical_page.starts_with(root) {
            return Err("Uma pasta de screenshots locais saiu da worktree ativa.".into());
        }
        let mut files = fs::read_dir(&canonical_page)
            .map_err(|_| "Não foi possível listar arquivos de screenshots locais.".to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Um arquivo de screenshot local mudou durante a leitura.".to_string())?;
        files.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for file in files {
            *entries_seen += 1;
            if *entries_seen > MAX_PREVIEW_UI_SCAN_ENTRIES {
                return Err(format!("As capturas excedem o limite de {MAX_PREVIEW_UI_SCAN_ENTRIES} entradas; a galeria não exibirá um inventário parcial."));
            }
            let name = file.file_name().to_string_lossy().into_owned();
            if name.is_empty() || name.starts_with('.') || name.chars().any(char::is_control) {
                continue;
            }
            let file_path = file.path();
            let metadata = fs::symlink_metadata(&file_path)
                .map_err(|_| "Um arquivo de screenshot local mudou durante a leitura.".to_string())?;
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                continue;
            }
            let Some(mime) = preview_image_mime(&file_path) else { continue; };
            if metadata.len() == 0 || metadata.len() > MAX_PREVIEW_UI_IMAGE_BYTES {
                if warnings.len() < 20 {
                    warnings.push(format!("`{name}` foi ignorado por estar vazio ou exceder 20 MiB."));
                } else {
                    *omitted_warnings += 1;
                }
                continue;
            }
            let canonical = file_path.canonicalize()
                .map_err(|_| "Um arquivo de screenshot local não pôde ser normalizado.".to_string())?;
            if !canonical.starts_with(screenshots_root) || !canonical.starts_with(root) {
                return Err("Um arquivo de screenshot local saiu da worktree ativa.".into());
            }
            images.push(ProjectPreviewImage {
                filename: name,
                relative_path: canonical.strip_prefix(root)
                    .map_err(|_| "Um arquivo de screenshot local saiu da worktree ativa.".to_string())?
                    .to_string_lossy().replace('\\', "/"),
                mime: mime.into(),
                size: metadata.len(),
                modified_at: preview_modified_at(&metadata),
            });
            if images.len() > MAX_PREVIEW_UI_IMAGES {
                return Err(format!("As pastas de capturas contêm mais de {MAX_PREVIEW_UI_IMAGES} imagens suportadas; organize-as para abrir a galeria."));
            }
        }
    }
    Ok(())
}

fn append_global_screenshots(
    screenshots_root: &Path,
    entries_seen: &mut usize,
    images: &mut Vec<ProjectPreviewImage>,
    warnings: &mut Vec<String>,
    omitted_warnings: &mut usize,
) -> Result<(), String> {
    let mut files = fs::read_dir(screenshots_root)
        .map_err(|_| "Não foi possível listar a biblioteca global de screenshots.".to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Uma entrada da biblioteca global mudou durante a leitura.".to_string())?;
    files.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
    for file in files {
        *entries_seen += 1;
        if *entries_seen > MAX_PREVIEW_UI_SCAN_ENTRIES {
            return Err(format!("A biblioteca global excede o limite de {MAX_PREVIEW_UI_SCAN_ENTRIES} entradas; a galeria não exibirá um inventário parcial."));
        }
        let name = file.file_name().to_string_lossy().into_owned();
        if name.is_empty() || name.starts_with('.') || name.chars().any(char::is_control) {
            continue;
        }
        let path = file.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| "Um arquivo da biblioteca global mudou durante a leitura.".to_string())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            continue;
        }
        let Some(mime) = preview_image_mime(&path) else { continue; };
        if metadata.len() == 0 || metadata.len() > MAX_PREVIEW_UI_IMAGE_BYTES {
            if warnings.len() < 20 {
                warnings.push(format!("`{name}` foi ignorado por estar vazio ou exceder 20 MiB."));
            } else {
                *omitted_warnings += 1;
            }
            continue;
        }
        let canonical = path.canonicalize()
            .map_err(|_| "Um arquivo da biblioteca global não pôde ser normalizado.".to_string())?;
        if !canonical.starts_with(screenshots_root) {
            return Err("Um arquivo saiu da biblioteca global de screenshots.".into());
        }
        images.push(ProjectPreviewImage {
            filename: name.clone(),
            relative_path: format!("global-screenshots/{name}"),
            mime: mime.into(),
            size: metadata.len(),
            modified_at: preview_modified_at(&metadata),
        });
        if images.len() > MAX_PREVIEW_UI_IMAGES {
            return Err(format!("A galeria contém mais de {MAX_PREVIEW_UI_IMAGES} imagens suportadas; organize as capturas para continuar."));
        }
    }
    Ok(())
}

fn optional_global_screenshots_root(path: &Path) -> Result<Option<PathBuf>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            let canonical = path.canonicalize()
                .map_err(|_| "A biblioteca global de screenshots não pôde ser normalizada.".to_string())?;
            let parent = path.parent()
                .ok_or("A biblioteca global de screenshots não possui uma raiz válida.")?
                .canonicalize()
                .map_err(|_| "A raiz da biblioteca global não pôde ser normalizada.".to_string())?;
            if !canonical.starts_with(parent) {
                return Err("A biblioteca global de screenshots saiu de sua raiz de dados.".into());
            }
            Ok(Some(canonical))
        }
        Ok(_) => Err("A biblioteca global de screenshots não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Não foi possível validar a biblioteca global de screenshots.".into()),
    }
}

fn project_previews_ui_list_sync(
    worktree_directory: String,
    global_screenshots_path: PathBuf,
) -> Result<ProjectPreviewImagesListing, String> {
    let (root, previews_path) = previews_ui_directory(&worktree_directory)?;
    let global_screenshots_root = optional_global_screenshots_root(&global_screenshots_path)?;
    let previews_root = match fs::symlink_metadata(&previews_path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            let canonical = previews_path
                .canonicalize()
                .map_err(|_| "A pasta previews-ui não pôde ser normalizada.".to_string())?;
            if !canonical.starts_with(&root) {
                return Err("A pasta previews-ui saiu dos limites da worktree ativa.".into());
            }
            Some(canonical)
        }
        Ok(_) => return Err("A pasta previews-ui não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("Não foi possível validar a pasta previews-ui da worktree ativa.".into()),
    };
    let screenshots_path = root.join(".normandy").join("screenshots");
    let screenshots_root = match fs::symlink_metadata(&screenshots_path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            let canonical = screenshots_path
                .canonicalize()
                .map_err(|_| "A pasta local de screenshots não pôde ser normalizada.".to_string())?;
            if !canonical.starts_with(&root) {
                return Err("A pasta local de screenshots saiu dos limites da worktree ativa.".into());
            }
            Some(canonical)
        }
        Ok(_) => return Err("A pasta .normandy/screenshots não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("Não foi possível validar as screenshots locais da worktree ativa.".into()),
    };
    let project_screenshots_path = root.join("screenshots");
    let project_screenshots_root = match fs::symlink_metadata(&project_screenshots_path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            let canonical = project_screenshots_path.canonicalize()
                .map_err(|_| "A pasta screenshots do projeto não pôde ser normalizada.".to_string())?;
            if !canonical.starts_with(&root) {
                return Err("A pasta screenshots saiu dos limites da worktree ativa.".into());
            }
            Some(canonical)
        }
        Ok(_) => return Err("A pasta screenshots do projeto não é um diretório regular seguro.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("Não foi possível validar a pasta screenshots do projeto.".into()),
    };
    if previews_root.is_none() && screenshots_root.is_none()
        && project_screenshots_root.is_none() && global_screenshots_root.is_none() {
        return Ok(ProjectPreviewImagesListing {
            directory: "Biblioteca global de screenshots e previews-ui".into(),
            exists: false,
            images: Vec::new(),
            warnings: Vec::new(),
        });
    }
    let directory = "Biblioteca global · screenshots e previews-ui da worktree ativa".into();

    let mut entries_seen = 0usize;
    let mut images = Vec::new();
    let mut warnings = Vec::new();
    let mut omitted_warnings = 0usize;
    if let Some(previews_root) = previews_root.as_deref() {
    let mut pending = vec![(previews_root.to_path_buf(), 0usize)];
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
    }
    if let Some(screenshots_root) = screenshots_root.as_deref() {
        append_local_screenshots(
            &root,
            screenshots_root,
            &mut entries_seen,
            &mut images,
            &mut warnings,
            &mut omitted_warnings,
        )?;
    }
    if let Some(project_screenshots_root) = project_screenshots_root.as_deref() {
        append_local_screenshots(
            &root,
            project_screenshots_root,
            &mut entries_seen,
            &mut images,
            &mut warnings,
            &mut omitted_warnings,
        )?;
    }
    if let Some(global_screenshots_root) = global_screenshots_root.as_deref() {
        append_global_screenshots(
            global_screenshots_root,
            &mut entries_seen,
            &mut images,
            &mut warnings,
            &mut omitted_warnings,
        )?;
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
    app: AppHandle,
) -> Result<ProjectPreviewImagesListing, String> {
    let global_screenshots_path = app.path().app_local_data_dir()
        .map_err(|_| "A biblioteca local de screenshots não está disponível.".to_string())?
        .join("screenshots");
    tauri::async_runtime::spawn_blocking(move || project_previews_ui_list_sync(worktree_directory, global_screenshots_path))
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

fn normalize_preview_image_relative_path(relative: &str) -> Result<Vec<&str>, String> {
    if let Some(local_path) = relative.strip_prefix(".normandy/screenshots/") {
        let nested = normalize_project_file_relative_directory(local_path)?;
        if nested.is_empty() {
            return Err("O caminho da screenshot local está incompleto.".into());
        }
        let mut components = vec![".normandy", "screenshots"];
        components.extend(nested);
        return Ok(components);
    }
    normalize_project_file_relative_directory(relative)
}

fn project_previews_ui_image_read_sync(
    worktree_directory: String,
    relative_path: String,
    expected_size: u64,
    expected_modified_at: u64,
    global_screenshots_path: PathBuf,
) -> Result<ProjectPreviewImageData, String> {
    let (root, previews_path) = previews_ui_directory(&worktree_directory)?;
    let components = normalize_preview_image_relative_path(&relative_path)?;
    let global_screenshots_root = optional_global_screenshots_root(&global_screenshots_path)?;
    let (allowed_root, global_image) = if components.len() >= 2 && components[0] == "previews-ui" {
        (previews_path, false)
    } else if components.len() >= 3 && components[0] == "screenshots" {
        (root.join("screenshots"), false)
    } else if components.len() >= 4 && components[0] == ".normandy" && components[1] == "screenshots" {
        (root.join(".normandy").join("screenshots"), false)
    } else if components.len() == 2 && components[0] == "global-screenshots" && !components[1].starts_with('.') {
        (
            global_screenshots_root.ok_or("A biblioteca global de screenshots não existe mais.")?,
            true,
        )
    } else {
        return Err("A imagem precisa estar em previews-ui ou em uma biblioteca Normandy de screenshots.".into());
    };
    if !global_image {
        let root_metadata = fs::symlink_metadata(&allowed_root)
            .map_err(|_| "A pasta da screenshot selecionada não existe mais.".to_string())?;
        if !root_metadata.is_dir() || root_metadata.file_type().is_symlink() {
            return Err("A pasta da screenshot selecionada não é segura.".into());
        }
    }
    let images_root = if global_image { allowed_root.clone() } else {
        let canonical = allowed_root.canonicalize()
            .map_err(|_| "A pasta da screenshot selecionada não pôde ser normalizada.".to_string())?;
        if !canonical.starts_with(&root) {
            return Err("A pasta da screenshot selecionada saiu da worktree ativa.".into());
        }
        canonical
    };
    let candidate = if global_image {
        images_root.join(&components[1])
    } else {
        root.join(components.iter().collect::<PathBuf>())
    };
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
    if !canonical.starts_with(&images_root) || (!global_image && !canonical.starts_with(&root)) {
        return Err("A screenshot selecionada saiu da pasta de capturas permitida.".into());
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
    app: AppHandle,
) -> Result<ProjectPreviewImageData, String> {
    let global_screenshots_path = app.path().app_local_data_dir()
        .map_err(|_| "A biblioteca local de screenshots não está disponível.".to_string())?
        .join("screenshots");
    tauri::async_runtime::spawn_blocking(move || {
        project_previews_ui_image_read_sync(
            worktree_directory,
            relative_path,
            expected_size,
            expected_modified_at,
            global_screenshots_path,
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
    let global_screenshots_path = app.path().app_local_data_dir()
        .map_err(|_| "A biblioteca local de screenshots não está disponível.".to_string())?
        .join("screenshots");
    if let Some(global_screenshots_root) = optional_global_screenshots_root(&global_screenshots_path)? {
        return app.opener()
            .open_path(global_screenshots_root.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|error| format!("Não foi possível abrir a biblioteca global de screenshots: {error}"));
    }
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

#[cfg(any(windows, test))]
fn is_opencode_process_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("opencode.exe") || name.eq_ignore_ascii_case("opencode")
}

#[cfg(windows)]
fn opencode_listener_process_ids(process_ids: &[u32]) -> Result<HashSet<u32>, String> {
    if process_ids.is_empty() {
        return Ok(HashSet::new());
    }
    let ids = process_ids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        r#"
$processIds = @({ids})
$processFilter = '(' + (($processIds | ForEach-Object {{ "ProcessId = $_" }}) -join ' OR ') + ')'
$processes = Get-CimInstance -ClassName Win32_Process -Filter $processFilter -Property ProcessId,Name -ErrorAction SilentlyContinue
foreach ($process in $processes) {{
  if ($process.Name) {{ [Console]::Out.WriteLine("$($process.ProcessId)`t$($process.Name)") }}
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
    let output = command.output().map_err(|error| {
        format!("Não foi possível identificar serviços OpenCode locais: {error}")
    })?;
    if !output.status.success() || output.stdout.len() > 8_192 {
        return Err("Não foi possível identificar os processos dos listeners localhost.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let (process_id, name) = line.trim().split_once('\t')?;
            if !is_opencode_process_name(name) {
                return None;
            }
            process_id.parse::<u32>().ok()
        })
        .collect())
}

fn listener_process_ids_on_port(listeners: &[LoopbackListener], port: u16) -> Vec<u32> {
    let mut process_ids = listeners
        .iter()
        .filter(|listener| listener.port == port)
        .map(|listener| listener.process_id)
        .collect::<Vec<_>>();
    process_ids.sort_unstable();
    process_ids.dedup();
    process_ids
}

fn port_has_opencode_listener(
    listeners: &[LoopbackListener],
    port: u16,
    opencode_processes: &HashSet<u32>,
) -> bool {
    listener_process_ids_on_port(listeners, port)
        .iter()
        .any(|process_id| opencode_processes.contains(process_id))
}

fn opencode_listener_on_port(port: u16) -> Result<bool, String> {
    let listeners = loopback_listeners()?;
    let process_ids = listener_process_ids_on_port(&listeners, port);
    let opencode_processes = opencode_listener_process_ids(&process_ids)?;
    Ok(port_has_opencode_listener(
        &listeners,
        port,
        &opencode_processes,
    ))
}

#[cfg(not(windows))]
fn opencode_listener_process_ids(_process_ids: &[u32]) -> Result<HashSet<u32>, String> {
    Ok(HashSet::new())
}

#[cfg(windows)]
fn worktree_listener_process_ids(
    worktree_path: &str,
    process_ids: &[u32],
) -> Result<WorktreeListenerAssociation, String> {
    use base64::Engine as _;
    if process_ids.is_empty() {
        return Ok(WorktreeListenerAssociation::default());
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
$pattern = '(?i)(?<![a-z0-9])' + [regex]::Escape($root) + '\\'
$listenerProcessIds = @({ids})
$processById = @{{}}
$stopNames = '(?i)^(normandy-desktop|opencode|powershell|pwsh|cmd|cargo|rustc|normandy_desktop_lib(?:-[a-z0-9]+)?)\.exe$'
foreach ($listenerProcessId in $listenerProcessIds) {{
  $processId = $listenerProcessId
  $matched = $false
  $portFound = $false
  $visited = @{{}}
  for ($depth = 0; $processId -gt 0 -and $depth -lt 8; $depth++) {{
    if ($visited.ContainsKey([string]$processId)) {{ break }}
    $visited[[string]$processId] = $true
    $process = $processById[[string]$processId]
    if (-not $process) {{
      $process = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = $processId") -ErrorAction SilentlyContinue
      if ($process) {{ $processById[[string]$processId] = $process }}
    }}
    if (-not $process) {{ break }}
    if ($process.Name -match $stopNames) {{ break }}
    if ($process.CommandLine -and ($process.CommandLine.Replace('/', '\') -match $pattern)) {{
      $matched = $true
      $portMatch = [regex]::Match($process.CommandLine, '(?i)(?:^|\s)--port(?:=|\s+)(\d{{1,5}})(?:\s|$)')
      if ($portMatch.Success) {{
        [Console]::Out.WriteLine("$listenerProcessId`t$($portMatch.Groups[1].Value)")
        $portFound = $true
      }}
    }}
    $processId = $process.ParentProcessId
  }}
  if ($matched -and -not $portFound) {{ [Console]::Out.WriteLine($listenerProcessId) }}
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
        return Err("Não foi possível identificar os processos dos listeners localhost.".into());
    };
    if !output.status.success() || output.stdout.len() > 8_192 {
        return Err("Não foi possível identificar os processos dos listeners localhost.".into());
    }
    let mut association = WorktreeListenerAssociation::default();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let mut fields = line.trim().split('\t');
        let Some(listener_id) = fields.next().and_then(|value| value.parse::<u32>().ok()) else {
            continue;
        };
        association.process_ids.insert(listener_id);
        if let Some(port) = fields.next().and_then(|value| value.parse::<u16>().ok()) {
            association.configured_ports.insert(port);
        }
    }
    Ok(association)
}

#[cfg(not(windows))]
fn worktree_listener_process_ids(
    _worktree_path: &str,
    _process_ids: &[u32],
) -> Result<WorktreeListenerAssociation, String> {
    Ok(WorktreeListenerAssociation::default())
}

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

fn is_json_backend_response(content_type: &str, body: &str) -> bool {
    let media_type = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    media_type == "application/json"
        || media_type.ends_with("+json")
        || body.trim_start().starts_with('{')
        || body.trim_start().starts_with('[')
}

fn project_localhost_discovery_sync(
    directory: String,
    exclude_url: Option<String>,
) -> Result<ProjectLocalhostDiscovery, String> {
    let excluded_port = exclude_url
        .as_deref()
        .map(validate_localhost_url)
        .transpose()?
        .and_then(|url| url.port_or_known_default());
    let (worktree_path, _) = project_worktree_or_plain_directory(&directory)?;
    let mut listeners = loopback_listeners()?
        .into_iter()
        .filter(|listener| !excluded_localhost_port(listener.port, excluded_port))
        .collect::<Vec<_>>();
    let listener_process_ids = listeners
        .iter()
        .map(|listener| listener.process_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let opencode_processes = opencode_listener_process_ids(&listener_process_ids)?;
    listeners.retain(|listener| !opencode_processes.contains(&listener.process_id));
    listeners.truncate(32);
    let process_ids = listeners
        .iter()
        .map(|listener| listener.process_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let worktree_association = worktree_listener_process_ids(&worktree_path, &process_ids)?;
    let worktree_processes = &worktree_association.process_ids;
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
    let frontend_ports = valid_listeners
        .iter()
        .map(|(listener, _)| listener.port)
        .collect::<HashSet<_>>()
        ;
    let http_service_ports = thread::scope(|scope| {
        let probes = listeners
            .iter()
            .filter(|listener| {
                worktree_processes.contains(&listener.process_id)
                    && !frontend_ports.contains(&listener.port)
            })
            .map(|listener| scope.spawn(move || probe_http_port(listener.port).map(|_| listener.port)))
            .collect::<Vec<_>>();
        probes
            .into_iter()
            .filter_map(|probe| probe.join().ok().flatten())
            .collect::<HashSet<_>>()
    });
    let backend_ports = associated_backend_ports(
        &listeners,
        &worktree_processes,
        &frontend_ports,
        &http_service_ports,
    );
    let mut communication_failure_ports = listeners.iter()
        .filter(|listener| worktree_processes.contains(&listener.process_id)
            && !frontend_ports.contains(&listener.port)
            && !http_service_ports.contains(&listener.port))
        .map(|listener| listener.port)
        .collect::<Vec<_>>();
    communication_failure_ports.sort_unstable();
    communication_failure_ports.dedup();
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
    let configured_frontend_ports = worktree_association
        .configured_ports
        .iter()
        .filter(|port| {
            candidates
                .iter()
                .any(|candidate| candidate.verified_for_worktree && candidate.port == **port)
        })
        .copied()
        .collect::<HashSet<_>>();
    let preferred_frontend_port = (configured_frontend_ports.len() == 1)
        .then(|| configured_frontend_ports.iter().next().copied())
        .flatten();
    Ok(ProjectLocalhostDiscovery {
        frontends: candidates,
        backend_ports,
        communication_failure_ports,
        preferred_frontend_port,
    })
}

fn project_localhost_candidates_sync(
    directory: String,
    exclude_url: Option<String>,
) -> Result<Vec<ProjectLocalhostCandidate>, String> {
    project_localhost_discovery_sync(directory, exclude_url)
        .map(|discovery| discovery.frontends)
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

fn server_status_from_discovery(
    worktree_path: &str,
    discovery: ProjectLocalhostDiscovery,
) -> ProjectDevServerInfo {
    if let Some(verified) = verified_frontend_info(
        worktree_path,
        &discovery.frontends,
        discovery.preferred_frontend_port,
    ) {
        return verified;
    }
    let unassociated = discovery
        .frontends
        .iter()
        .filter(|candidate| !candidate.verified_for_worktree)
        .collect::<Vec<_>>();
    if !unassociated.is_empty() {
        let candidate = (unassociated.len() == 1).then_some(unassociated[0]);
        return ProjectDevServerInfo {
            state: "unassociated".into(),
            url: candidate.map(|item| item.url.clone()),
            worktree_path: Some(worktree_path.to_string()),
            script_name: None,
            verified_for_worktree: false,
            http_status: candidate.map(|item| item.http_status),
            error: Some(if candidate.is_some() {
                "O frontend respondeu, mas o processo não pôde ser associado com segurança a esta worktree. A conexão não foi alterada.".into()
            } else {
                "Há vários frontends ativos sem associação confirmada a esta worktree. Nenhuma origem foi escolhida.".into()
            }),
            logs: None,
        };
    }
    let verified_count = discovery
        .frontends
        .iter()
        .filter(|candidate| candidate.verified_for_worktree)
        .count();
    if verified_count > 1 {
        return ProjectDevServerInfo {
            state: "ambiguous".into(),
            url: None,
            worktree_path: Some(worktree_path.to_string()),
            script_name: None,
            verified_for_worktree: false,
            http_status: None,
            error: Some("Vários frontends estão associados à worktree e não há uma porta principal configurada; nenhum foi selecionado.".into()),
            logs: None,
        };
    }
    if !discovery.backend_ports.is_empty() {
        let ports = discovery.backend_ports.iter().map(u16::to_string).collect::<Vec<_>>().join(", ");
        return ProjectDevServerInfo {
            state: "unavailable".into(),
            url: None,
            worktree_path: Some(worktree_path.to_string()),
            script_name: None,
            verified_for_worktree: false,
            http_status: None,
            error: Some(format!("A worktree ainda tem serviço(s) HTTP/backend na(s) porta(s) {ports}, mas nenhum frontend HTML foi confirmado.")),
            logs: None,
        };
    }
    if !discovery.communication_failure_ports.is_empty() {
        let ports = discovery.communication_failure_ports.iter().map(u16::to_string).collect::<Vec<_>>().join(", ");
        return ProjectDevServerInfo {
            state: "unavailable".into(),
            url: None,
            worktree_path: Some(worktree_path.to_string()),
            script_name: None,
            verified_for_worktree: false,
            http_status: None,
            error: Some(format!("Há listener(s) associado(s) à worktree nas portas {ports}, mas a sonda HTTP não conseguiu confirmar o estado do frontend. O estado não será marcado como parado.")),
            logs: None,
        };
    }
    stopped_server_info(worktree_path)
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
    exclude_url: Option<&str>,
) -> Result<ProjectDevServerInfo, String> {
    let terminal = service
        .terminal_status
        .lock()
        .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
        .get(worktree_path)
        .cloned();
    match project_localhost_discovery_sync(
        worktree_path.to_string(),
        exclude_url.map(str::to_string),
    ) {
        Ok(discovery) => {
            let detected = server_status_from_discovery(worktree_path, discovery);
            if detected.state != "stopped" {
                return Ok(detected);
            }
            Ok(terminal
                .filter(|status| status.state == "failed")
                .unwrap_or(detected))
        }
        Err(reason) => Ok(ProjectDevServerInfo {
            state: "unavailable".into(),
            url: terminal.as_ref().and_then(|status| status.url.clone()),
            worktree_path: Some(worktree_path.to_string()),
            script_name: terminal.as_ref().and_then(|status| status.script_name.clone()),
            verified_for_worktree: false,
            http_status: None,
            error: Some(format!("A consulta de portas localhost falhou; o estado não será marcado como parado. {reason}")),
            logs: terminal.and_then(|status| status.logs),
        }),
    }
}

fn prefer_detected_frontend_status(
    worktree_path: &str,
    detected: Option<ProjectDevServerInfo>,
    terminal: Option<ProjectDevServerInfo>,
) -> ProjectDevServerInfo {
    detected
        .or(terminal)
        .unwrap_or_else(|| stopped_server_info(worktree_path))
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
            if !child_exited {
                return managed
                    .info
                    .lock()
                    .map(|info| info.clone())
                    .map_err(|_| "O estado do servidor local está indisponível.".into());
            }
            let discovery = project_localhost_discovery_sync(
                worktree_path.to_string(),
                exclude_url.map(str::to_string),
            )?;
            let detected = server_status_from_discovery(worktree_path, discovery);
            if detected.state != "stopped" {
                if matches!(detected.state.as_str(), "connected" | "running") {
                    let mut info = managed.info.lock().map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
                    info.state = detected.state;
                    info.url = detected.url;
                    info.http_status = detected.http_status;
                    info.verified_for_worktree = detected.verified_for_worktree;
                    info.error = detected.error;
                    return Ok(info.clone());
                }
                return Err(detected.error.unwrap_or_else(|| "Há um frontend ativo, mas sua origem ainda não foi confirmada; nenhum novo servidor foi iniciado.".into()));
            }
            if let Some(mut stale) = servers.remove(worktree_path) {
                // This cleanup is only reached by an explicit Start action after confirming
                // that no frontend or backend descendant remains active in the worktree.
                terminate_process_tree(&mut stale);
            }
        }
    }
    service
        .terminal_status
        .lock()
        .map_err(|_| "O estado final do servidor local está indisponível.".to_string())?
        .remove(worktree_path);
    let discovery = project_localhost_discovery_sync(
        worktree_path.to_string(),
        exclude_url.map(str::to_string),
    )?;
    let verified_count = discovery
        .frontends
        .iter()
        .filter(|candidate| candidate.verified_for_worktree)
        .count();
    if let Some(server) = verified_frontend_info(
        worktree_path,
        &discovery.frontends,
        discovery.preferred_frontend_port,
    ) {
        return Ok(server);
    }
    if verified_count > 1 {
        return Err("Mais de um frontend ativo foi atribuído a esta worktree sem uma porta de entrada principal inequívoca. Escolha a URL correta manualmente antes de iniciar outro script.".into());
    }
    if !discovery.backend_ports.is_empty() {
        let ports = discovery
            .backend_ports
            .iter()
            .map(u16::to_string)
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Já há serviço(s) HTTP/API associado(s) a esta worktree nas portas {ports}, mas nenhum frontend HTML foi confirmado. O script não foi iniciado para evitar duplicar o backend."
        ));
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
    exclude_url: Option<String>,
    service: State<'_, ProjectEnvironmentService>,
) -> Result<ProjectDevServerInfo, String> {
    let worktree_path = tauri::async_runtime::spawn_blocking(move || {
        project_worktree_or_plain_directory(&directory).map(|value| value.0)
    })
    .await
    .map_err(|_| "A consulta da worktree ativa foi interrompida.".to_string())??;
    dev_server_status_for_worktree_excluding(&worktree_path, exclude_url.as_deref(), &service).await
}

async fn dev_server_status_for_worktree(
    worktree_path: &str,
    service: &ProjectEnvironmentService,
) -> Result<ProjectDevServerInfo, String> {
    dev_server_status_for_worktree_excluding(worktree_path, None, service).await
}

async fn dev_server_status_for_worktree_excluding(
    worktree_path: &str,
    exclude_url: Option<&str>,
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
            return terminal_or_detected_status(worktree_path, service, exclude_url);
        }
        let managed = servers
            .get_mut(worktree_path)
            .ok_or("O registro do servidor local mudou durante a consulta.")?;
        if let Some(status) = managed
            .child
            .try_wait()
            .map_err(|_| "Não foi possível consultar o processo do servidor local.".to_string())?
        {
            let previous = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
                .clone();
            let mut refreshed = match project_localhost_discovery_sync(
                worktree_path.to_string(),
                exclude_url.map(str::to_string),
            ) {
                Ok(discovery) => server_status_from_discovery(worktree_path, discovery),
                Err(reason) => ProjectDevServerInfo {
                    state: "unavailable".into(),
                    url: previous.url.clone(),
                    worktree_path: Some(worktree_path.to_string()),
                    script_name: previous.script_name.clone(),
                    verified_for_worktree: false,
                    http_status: None,
                    error: Some(format!("O lançador terminou (código {}), mas a verificação do frontend falhou; os processos restantes foram preservados. {reason}", status.code().unwrap_or(-1))),
                    logs: previous.logs.clone(),
                },
            };
            refreshed.script_name = previous.script_name.clone();
            refreshed.logs = previous.logs.clone();
            if refreshed.state == "stopped" {
                if status.success() && previous.state == "running" {
                    refreshed.error = None;
                } else {
                    refreshed.state = "failed".into();
                    refreshed.error = Some(format!(
                        "O lançador terminou (código {}) e não há frontend detectado. Os processos restantes não foram encerrados.",
                        status.code().unwrap_or(-1)
                    ));
                }
            } else if matches!(refreshed.state.as_str(), "unavailable" | "unassociated" | "ambiguous") {
                let exit_detail = format!("O processo lançador terminou (código {}); nenhum processo restante foi encerrado automaticamente.", status.code().unwrap_or(-1));
                refreshed.error = Some(refreshed.error.map_or(exit_detail.clone(), |detail| format!("{detail} {exit_detail}")));
            }
            *managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())? = refreshed.clone();
            return Ok(refreshed);
        }
        if managed
            .info
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?
            .state
            == "starting"
            && startup_timed_out(managed.started_at, Instant::now())
        {
            let mut info = managed
                .info
                .lock()
                .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
            info.state = "unavailable".into();
            info.error = Some(format!(
                "O servidor não anunciou nem validou um frontend localhost em {} segundos. O processo foi preservado e não será reiniciado ou encerrado automaticamente.",
                SERVER_START_TIMEOUT.as_secs()
            ));
            return Ok(info.clone());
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
        let candidate_exclude_url = exclude_url.map(str::to_string);
        let discovery = tauri::async_runtime::spawn_blocking(move || {
            project_localhost_discovery_sync(candidate_path, candidate_exclude_url)
        })
        .await
        .map_err(|_| "A descoberta de portas localhost foi interrompida.".to_string())?;
        match discovery {
            Ok(discovery) => {
                let detected = server_status_from_discovery(worktree_path, discovery);
                if detected.state != "stopped" && detected.verified_for_worktree {
                    info.state = detected.state;
                    info.url = detected.url;
                    info.http_status = detected.http_status;
                    info.verified_for_worktree = detected.verified_for_worktree;
                    info.error = detected.error;
                } else if detected.state != "stopped" {
                    let error = detected.error.unwrap_or_else(|| {
                        "Há um listener localhost ativo, mas ele não foi associado a esta worktree; o servidor gerenciado continua aguardando seu próprio endereço.".to_string()
                    });
                    info.error = Some(error);
                }
            }
            Err(error) => {
                info.state = "unavailable".into();
                info.verified_for_worktree = false;
                info.error = Some(format!("Falha de comunicação durante a descoberta do frontend; o processo foi preservado. {error}"));
            }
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
            return terminal_or_detected_status(worktree_path, service, exclude_url);
        }
        let mut latest = info_ref
            .lock()
            .map_err(|_| "O estado do servidor local está indisponível.".to_string())?;
        if latest.error.is_none() {
            latest.error = info.error;
        }
        return Ok(latest.clone());
    }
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
                    info.state = if invalid_managed_frontend_error(&error) {
                        "failed"
                    } else if error.contains("API/backend") {
                        "unassociated"
                    } else {
                        "unavailable"
                    }.into();
                    info.http_status = error.contains("HTTP 404").then_some(404);
                    info.error = Some(if error.contains("API/backend") {
                        format!("A porta associada responde como backend/API, não como frontend. {error}")
                    } else if invalid_managed_frontend_error(&error) {
                        format!("O endereço respondeu, mas não entregou um frontend HTML válido. O processo foi preservado. {error}")
                    } else {
                        format!("Falha de comunicação ao consultar o frontend; o processo foi preservado. {error}")
                    });
                }
            }
        }
    }
    let _operation = gate
        .lock()
        .map_err(|_| "O controle do ciclo de vida localhost está indisponível.".to_string())?;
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
        return terminal_or_detected_status(worktree_path, service, exclude_url);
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
    let body = String::from_utf8_lossy(&body);
    if is_json_backend_response(&content_type, &body) {
        return Err(format!(
            "O localhost respondeu como API/backend JSON (HTTP {status}); informe a URL do frontend HTML, não a porta do backend."
        ));
    }
    if status == 404 {
        return Err(
            "O localhost respondeu HTTP 404; não foi conectado como frontend válido.".into(),
        );
    }
    let headers = format!("HTTP/1.1 {status} response\r\nContent-Type: {content_type}");
    if !is_frontend_document(status, &headers, &body) {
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
    let port = validate_localhost_url(&safe_url)?
        .port_or_known_default()
        .ok_or("A URL localhost não possui uma porta válida.")?;
    if opencode_listener_on_port(port)? {
        return Err(format!(
            "A porta localhost :{port} pertence a um serviço OpenCode; use a conexão OpenCode, não o frontend do projeto."
        ));
    }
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

pub(super) fn run_project_screenshot_script(app: &AppHandle, arguments: &[&str]) -> Result<(), String> {
    let filename = arguments
        .first()
        .filter(|name| matches!(**name, "capture-visual-preview.mjs" | "create-visual-comparison.mjs"))
        .ok_or("O capturador local solicitado não é permitido.")?;
    let packaged_script = app.path().resource_dir().ok()
        .map(|directory| directory.join("scripts").join(filename));
    let source_script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join(filename);
    let script = packaged_script.filter(|path| path.is_file()).unwrap_or(source_script);
    if !script.is_file() {
        return Err("O script de captura não está disponível nesta instalação.".into());
    }
    let script = script
        .canonicalize()
        .map_err(|_| "O caminho do script de captura não pôde ser validado.".to_string())?;
    let script_directory = script
        .parent()
        .ok_or("A pasta do script de captura não pôde ser determinada.")?;
    let script_filename = script
        .file_name()
        .ok_or("O nome do script de captura não pôde ser determinado.")?;
    let mut command = Command::new("node.exe");
    command
        .current_dir(script_directory)
        .arg(script_filename)
        .args(&arguments[1..]);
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
    app: AppHandle,
) -> Result<(), String> {
    let url = validate_localhost_url(&url)?.to_string();
    if !["antes", "depois"].contains(&phase.as_str()) {
        return Err("A fase da captura precisa ser antes ou depois.".into());
    }
    let destination_path = screenshot_file(&directory, &page, &date, &phase)?;
    let destination = destination_path.to_string_lossy().into_owned();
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
    run_project_screenshot_script(&app, &arguments)?;
    publish_project_screenshot(&app, &directory, &destination_path).map(|_| ())
}

fn global_screenshots_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data = app.path().app_local_data_dir()
        .map_err(|_| "A pasta local de dados da Normandy não está disponível.".to_string())?;
    fs::create_dir_all(&app_data)
        .map_err(|_| "Não foi possível preparar a biblioteca global de screenshots.".to_string())?;
    let app_data = app_data.canonicalize()
        .map_err(|_| "A pasta local de dados da Normandy não pôde ser normalizada.".to_string())?;
    let screenshots = ensure_regular_directory(&app_data, "screenshots")?;
    let screenshots = screenshots.canonicalize()
        .map_err(|_| "A biblioteca global de screenshots não pôde ser normalizada.".to_string())?;
    if !screenshots.starts_with(&app_data) {
        return Err("A biblioteca global de screenshots saiu da pasta de dados da Normandy.".into());
    }
    Ok(screenshots)
}

fn screenshot_name_component(value: &str, limit: usize) -> String {
    let mut component = String::new();
    for character in value.chars().flat_map(char::to_lowercase) {
        if character.is_ascii_alphanumeric() {
            component.push(character);
        } else if !component.is_empty() && !component.ends_with('-') {
            component.push('-');
        }
        if component.len() >= limit { break; }
    }
    component.trim_matches('-').to_string()
}

fn copy_validated_screenshot(
    source: &Path,
    destination_directory: &Path,
    filename: &str,
    temporary_prefix: &str,
    sequence: u64,
) -> Result<PathBuf, String> {
    let destination = destination_directory.join(filename);
    if fs::symlink_metadata(&destination).is_ok() {
        return Err("A screenshot de destino já existe e não será sobrescrita.".into());
    }
    let temporary = destination_directory.join(format!(".{temporary_prefix}-{sequence}-{}.png", std::process::id()));
    let result = (|| {
        fs::copy(source, &temporary)
            .map_err(|_| "A screenshot não pôde ser copiada para o destino.".to_string())?;
        manual_screenshot_is_valid(&temporary)?;
        fs::rename(&temporary, &destination)
            .map_err(|_| "A screenshot validada não pôde ser publicada no destino.".to_string())?;
        Ok(destination.clone())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn copy_project_screenshot_to_global(
    project_root: &Path,
    source: &Path,
    global_screenshots: &Path,
) -> Result<String, String> {
    let project_root = project_root
        .canonicalize()
        .map_err(|_| "A raiz do projeto não pôde ser normalizada para compartilhar a screenshot.".to_string())?;
    let project_screenshots = project_root.join(".normandy").join("screenshots")
        .canonicalize()
        .map_err(|_| "A pasta local da screenshot não existe mais.".to_string())?;
    let source_metadata = fs::symlink_metadata(source)
        .map_err(|_| "A screenshot automática não foi criada.".to_string())?;
    if !source_metadata.is_file() || source_metadata.file_type().is_symlink() {
        return Err("A screenshot automática não é um arquivo regular seguro.".into());
    }
    let source = source.canonicalize()
        .map_err(|_| "A screenshot automática não pôde ser normalizada.".to_string())?;
    if !project_screenshots.starts_with(&project_root) || !source.starts_with(&project_screenshots) {
        return Err("A screenshot automática saiu da pasta Normandy do projeto.".into());
    }
    manual_screenshot_is_valid(&source)?;

    let project_name = project_root.file_name().and_then(|name| name.to_str()).unwrap_or("projeto");
    let project_slug = screenshot_name_component(project_name, 40);
    let page = source.parent().and_then(Path::file_name).and_then(|name| name.to_str()).unwrap_or("pagina");
    let stem = source.file_stem().and_then(|name| name.to_str()).unwrap_or("captura");
    let page_slug = screenshot_name_component(page, 48);
    let stem_slug = screenshot_name_component(stem, 64);
    let sequence = MANUAL_SCREENSHOT_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let filename = format!(
        "{}-auto-{}-{}-{}-{sequence}.png",
        if project_slug.is_empty() { "projeto" } else { &project_slug },
        if page_slug.is_empty() { "pagina" } else { &page_slug },
        if stem_slug.is_empty() { "captura" } else { &stem_slug },
        std::process::id(),
    );
    let global_screenshots = global_screenshots.canonicalize()
        .map_err(|_| "A biblioteca global de screenshots não pôde ser normalizada.".to_string())?;
    let project_screenshot_root = ensure_regular_directory(&project_root, "screenshots")?;
    let project_page = ensure_regular_directory(&project_screenshot_root, &page_slug)?
        .canonicalize()
        .map_err(|_| "A pasta de screenshots do projeto não pôde ser normalizada.".to_string())?;
    if !project_page.starts_with(&project_root) {
        return Err("A pasta de screenshots saiu da raiz do projeto.".into());
    }
    copy_validated_screenshot(&source, &project_page, &filename, "auto-project", sequence)?;
    copy_validated_screenshot(&source, &global_screenshots, &filename, "auto-global", sequence)?;
    Ok(filename)
}

fn publish_project_screenshot(
    app: &AppHandle,
    project_directory: &str,
    source: &Path,
) -> Result<String, String> {
    let project_root = PathBuf::from(super::project_catalog_directory(Some(project_directory.to_string()))?);
    let global_screenshots = global_screenshots_directory(app)?;
    copy_project_screenshot_to_global(&project_root, source, &global_screenshots)
}

fn manual_screenshot_destination(
    app: &AppHandle,
    worktree_directory: &str,
    route: &str,
) -> Result<(PathBuf, String), String> {
    let (worktree_path, _) = project_worktree_or_plain_directory(worktree_directory)?;
    let worktree = PathBuf::from(&worktree_path)
        .canonicalize()
        .map_err(|_| "A worktree ativa não pôde ser normalizada para a captura.".to_string())?;
    let project_name = worktree.file_name().and_then(|name| name.to_str()).unwrap_or("projeto");
    let slug = screenshot_name_component(project_name, 40);
    let slug = if slug.is_empty() { "projeto" } else { &slug };
    let scene = route.split(['?', '#']).next().unwrap_or(route)
        .rsplit('/').find(|part| !part.is_empty()).unwrap_or("pagina-atual");
    let scene = screenshot_name_component(scene, 48);
    let scene = if scene.is_empty() { "pagina-atual" } else { &scene };
    let screenshots = global_screenshots_directory(app)?;
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "O horário da captura não pôde ser determinado.".to_string())?
        .as_millis();
    let sequence = MANUAL_SCREENSHOT_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = format!("{slug}-manual-{scene}-{timestamp}-{}-{sequence}.png", std::process::id());
    Ok((screenshots.join(&name), name))
}

fn copy_manual_screenshot_to_project(
    worktree_directory: &str,
    source: &Path,
    route: &str,
    filename: &str,
) -> Result<PathBuf, String> {
    let (worktree_path, _) = project_worktree_or_plain_directory(worktree_directory)?;
    let worktree = PathBuf::from(worktree_path)
        .canonicalize()
        .map_err(|_| "A worktree ativa não pôde ser normalizada para salvar a screenshot.".to_string())?;
    let scene = route.split(['?', '#']).next().unwrap_or(route)
        .rsplit('/').find(|part| !part.is_empty()).unwrap_or("pagina-atual");
    let scene = screenshot_name_component(scene, 48);
    let scene = if scene.is_empty() { "pagina-atual" } else { &scene };
    let screenshots = ensure_regular_directory(&worktree, "screenshots")?;
    let page = ensure_regular_directory(&screenshots, scene)?
        .canonicalize()
        .map_err(|_| "A pasta screenshots da página não pôde ser normalizada.".to_string())?;
    if !page.starts_with(&worktree) {
        return Err("A pasta screenshots da página saiu da worktree ativa.".into());
    }
    let sequence = MANUAL_SCREENSHOT_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    copy_validated_screenshot(source, &page, filename, "manual-project", sequence)
}

fn manual_screenshot_is_valid(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| "O navegador não criou o arquivo de screenshot.".to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() < 24
        || metadata.len() > MAX_PROJECT_SCREENSHOT_BYTES {
        return Err("A screenshot está vazia, inválida ou excede 20 MiB.".into());
    }
    let mut file = fs::File::open(path)
        .map_err(|_| "A screenshot criada pelo navegador não pôde ser aberta.".to_string())?;
    let mut header = [0_u8; 24];
    file.read_exact(&mut header)
        .map_err(|_| "O cabeçalho PNG da screenshot está incompleto.".to_string())?;
    if !header.starts_with(b"\x89PNG\r\n\x1a\n") || &header[12..16] != b"IHDR" {
        return Err("O capturador não produziu uma imagem PNG reconhecível.".into());
    }
    let width = u32::from_be_bytes(header[16..20].try_into().unwrap_or_default());
    let height = u32::from_be_bytes(header[20..24].try_into().unwrap_or_default());
    if width < 320 || width > 3840 || height < 240 || height > 2160 {
        return Err("As dimensões da screenshot estão fora dos limites permitidos.".into());
    }
    Ok(())
}

fn project_screenshot_capture_manual_sync(
    app: AppHandle,
    worktree_directory: String,
    url: String,
    route: String,
    viewport_only: bool,
    interactive_auth: bool,
    settle_ms: u64,
) -> Result<String, String> {
    let url = validate_localhost_url(&url)?.to_string();
    let route = validate_manual_screenshot_route(&route)?;
    if settle_ms > 15_000 {
        return Err("O tempo de estabilização excede o limite de 15 segundos.".into());
    }
    let (destination, name) = manual_screenshot_destination(&app, &worktree_directory, &route)?;
    let timestamp = MANUAL_SCREENSHOT_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temporary = destination.with_file_name(format!(".manual-{timestamp}-{}.png", std::process::id()));
    let temporary_path = temporary.to_string_lossy().into_owned();
    let width = 1440_u16.to_string();
    let height = 900_u16.to_string();
    let settle_ms = settle_ms.to_string();
    let mut arguments = vec![
        "capture-visual-preview.mjs",
        "--url",
        &url,
        "--route",
        &route,
        "--output",
        &temporary_path,
        "--width",
        &width,
        "--height",
        &height,
        "--settle-ms",
        &settle_ms,
    ];
    if viewport_only {
        arguments.push("--viewport-only");
    }
    if interactive_auth {
        arguments.push("--interactive");
    }
    if let Err(error) = run_project_screenshot_script(&app, &arguments) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    if let Err(error) = manual_screenshot_is_valid(&temporary) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    fs::rename(&temporary, &destination)
        .map_err(|_| "A screenshot verificada não pôde ser salva na worktree ativa.".to_string())?;
    copy_manual_screenshot_to_project(&worktree_directory, &destination, &route, &name)?;
    Ok(name)
}

fn validate_manual_screenshot_route(route: &str) -> Result<String, String> {
    let route = route.trim();
    if route.len() > 2_048 || route.contains(['?', '#']) {
        return Err("A rota da captura precisa ser um caminho local sem query ou fragmento.".into());
    }
    if route.is_empty() {
        return Ok("/".into());
    }
    if route.starts_with("/") && !route.starts_with("//") && !route.contains('\\')
        && !route.chars().any(char::is_control)
        && !["%2e", "%2f", "%5c"].iter().any(|encoded| route.to_ascii_lowercase().contains(encoded))
        && !route.split('/').any(|segment| matches!(segment, "." | "..")) {
        return Ok(route.to_string());
    }
    Err("A rota da captura precisa ser um caminho local absoluto sem traversal.".into())
}

#[tauri::command]
pub(crate) async fn project_screenshot_capture_manual(
    worktree_directory: String,
    url: String,
    route: String,
    viewport_only: bool,
    interactive_auth: bool,
    settle_ms: u64,
    app: AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_screenshot_capture_manual_sync(
            app,
            worktree_directory,
            url,
            route,
            viewport_only,
            interactive_auth,
            settle_ms,
        )
    })
    .await
    .map_err(|_| "A captura manual foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) async fn project_screenshot_read_manual(
    worktree_directory: String,
    route: String,
    filename: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let route = validate_manual_screenshot_route(&route)?;
        if filename.is_empty() || filename.len() > 255
            || !filename.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
            || !filename.ends_with(".png") {
            return Err("O nome da screenshot não é válido.".into());
        }
        let (worktree_path, _) = project_worktree_or_plain_directory(&worktree_directory)?;
        let worktree = PathBuf::from(worktree_path).canonicalize()
            .map_err(|_| "A worktree ativa não está disponível para ler a screenshot.".to_string())?;
        let scene = route.rsplit('/').find(|part| !part.is_empty()).unwrap_or("pagina-atual");
        let scene = screenshot_name_component(scene, 48);
        let scene = if scene.is_empty() { "pagina-atual" } else { &scene };
        let screenshots = worktree.join("screenshots");
        let page = screenshots.join(scene);
        for directory in [&screenshots, &page] {
            let metadata = fs::symlink_metadata(directory)
                .map_err(|_| "A screenshot não foi encontrada na pasta do projeto.".to_string())?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("O caminho da screenshot não é um diretório regular.".into());
            }
        }
        let page = page.canonicalize().map_err(|_| "A pasta da screenshot não pôde ser validada.".to_string())?;
        if !page.starts_with(&worktree) { return Err("A screenshot está fora da worktree ativa.".into()); }
        let path = page.join(filename);
        let metadata = fs::symlink_metadata(&path).map_err(|_| "A screenshot não está disponível.".to_string())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_PROJECT_SCREENSHOT_BYTES {
            return Err("A screenshot não é um PNG regular válido ou excede 20 MiB.".into());
        }
        let bytes = fs::read(&path).map_err(|_| "A screenshot não pôde ser aberta.".to_string())?;
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") { return Err("O arquivo salvo não contém um PNG válido.".into()); }
        Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    }).await.map_err(|_| "A leitura da screenshot foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) fn project_screenshot_compare(
    directory: String,
    page: String,
    date: String,
    app: AppHandle,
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
    run_project_screenshot_script(&app, &[
        "create-visual-comparison.mjs",
        "--before",
        &before,
        "--after",
        &after,
        "--output",
        &output,
    ])?;
    publish_project_screenshot(&app, &directory, Path::new(&output)).map(|_| ())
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
        associated_backend_ports, assign_managed_job, command_for_script, containing_worktree_root,
        copy_project_screenshot_to_global, dev_server_status_for_worktree, display_path,
        excluded_localhost_port, git_text,
        invalid_managed_frontend_error, is_frontend_document, is_json_backend_response,
        is_opencode_process_name, listener_process_ids_on_port, managed_root_404_needs_target_route_probe,
        parse_netstat_loopback_listeners,
        parse_netstat_loopback_ports, parse_worktrees, port_has_opencode_listener, probe_frontend_url, probe_http_port,
        prefer_detected_frontend_status,
        server_status_from_discovery,
        project_dev_scripts_sync, project_file_entries_sync, project_previews_ui_image_read_sync,
        project_previews_ui_list_sync, project_worktree_or_plain_directory, project_worktrees_sync,
        project_worktrees_sync_selected, start_server_for_worktree, startup_timed_out,
        stop_server_for_worktree, take_managed_server_if_current, terminate_child_tree,
        terminate_process_tree, validate_asset_library_directory, validate_localhost_url,
        validate_manual_screenshot_route, verified_frontend_info,
        worktree_listener_process_ids, worktree_status, LoopbackListener, ManagedDevServer,
        ProjectDevServerInfo, ProjectEnvironmentService, ProjectFileEntryKind,
        ProjectLocalhostCandidate, ProjectLocalhostDiscovery, ProjectVersionControl, SERVER_START_TIMEOUT,
    };
    use std::collections::{HashMap, HashSet};
    use std::fs;
    use std::io::{BufRead, Read, Write};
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
    fn recognizes_opencode_listener_process_names_case_insensitively() {
        assert!(is_opencode_process_name("opencode.exe"));
        assert!(is_opencode_process_name("OpenCode"));
        assert!(!is_opencode_process_name("node.exe"));
        assert!(!is_opencode_process_name("workerd.exe"));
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
        let global = project.0.join("global-screenshots");
        let missing = project_previews_ui_list_sync(
            project.0.to_string_lossy().into_owned(),
            global.clone(),
        ).unwrap();
        assert!(!missing.exists);
        assert!(missing.images.is_empty());

        let previews = project.0.join("previews-ui");
        fs::create_dir_all(&previews).unwrap();
        let empty = project_previews_ui_list_sync(
            project.0.to_string_lossy().into_owned(),
            global.clone(),
        ).unwrap();
        assert!(empty.exists);
        assert!(empty.images.is_empty());

        let image = include_bytes!("../../references/normandy-avatar.png");
        fs::write(previews.join("old.png"), image).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        fs::write(previews.join("recent.png"), image).unwrap();
        fs::write(previews.join("ignore.gif"), b"gif is not supported").unwrap();
        let listing = project_previews_ui_list_sync(
            project.0.to_string_lossy().into_owned(),
            global.clone(),
        ).unwrap();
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
    fn project_screenshot_directory_images_are_listed_and_readable_in_gallery() {
        let project = TempDir::new();
        let screenshots = project.0.join("screenshots").join("casino");
        fs::create_dir_all(&screenshots).unwrap();
        let bytes = include_bytes!("../../references/normandy-avatar.png");
        fs::write(screenshots.join("grand-casino-facade.png"), bytes).unwrap();
        let global = project.0.join("global-screenshots");

        let listing = project_previews_ui_list_sync(
            project.0.to_string_lossy().into_owned(), global.clone(),
        ).unwrap();
        let image = listing.images.iter().find(|item| item.filename == "grand-casino-facade.png")
            .expect("project screenshots root is included in the gallery");
        assert_eq!(image.relative_path, "screenshots/casino/grand-casino-facade.png");

        let read = project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(), image.relative_path.clone(),
            image.size, image.modified_at, global,
        ).unwrap();
        assert!(read.data_url.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn global_screenshots_are_visible_and_readable_from_another_project_worktree() {
        let origin = TempDir::new();
        let other_worktree = TempDir::new();
        let global = TempDir::new();
        let image = include_bytes!("../../references/normandy-avatar.png");
        let filename = "sample-project-manual-1700000000000-123-0.png";
        fs::write(global.0.join(filename), image).unwrap();

        let origin_listing = project_previews_ui_list_sync(
            origin.0.to_string_lossy().into_owned(),
            global.0.clone(),
        ).unwrap();
        let other_listing = project_previews_ui_list_sync(
            other_worktree.0.to_string_lossy().into_owned(),
            global.0.clone(),
        ).unwrap();
        assert!(origin_listing.exists && other_listing.exists);
        assert_eq!(origin_listing.images[0].relative_path, format!("global-screenshots/{filename}"));
        assert_eq!(other_listing.images[0].filename, filename);

        let image = project_previews_ui_image_read_sync(
            other_worktree.0.to_string_lossy().into_owned(),
            other_listing.images[0].relative_path.clone(),
            other_listing.images[0].size,
            other_listing.images[0].modified_at,
            global.0.clone(),
        ).unwrap();
        assert!(image.data_url.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn automatic_project_screenshots_are_copied_to_the_shared_library_without_moving_the_original() {
        let project = TempDir::new();
        let another_worktree = TempDir::new();
        let global = TempDir::new();
        let local_directory = project.0.join(".normandy/screenshots/casino");
        fs::create_dir_all(&local_directory).unwrap();
        let source = local_directory.join("2026-11-21T12-34-56-depois.png");
        let bytes = include_bytes!("../../references/normandy-avatar.png");
        fs::write(&source, bytes).unwrap();

        let filename = copy_project_screenshot_to_global(&project.0, &source, &global.0).unwrap();
        assert!(filename.contains("-auto-casino-"));
        assert!(source.is_file(), "the project-local source remains untouched");
        let listing = project_previews_ui_list_sync(
            another_worktree.0.to_string_lossy().into_owned(),
            global.0.clone(),
        ).unwrap();
        assert!(listing.images.iter().any(|image| image.filename == filename));
    }

    #[test]
    fn previews_ui_image_read_revalidates_path_metadata_and_image_signature() {
        let project = TempDir::new();
        let previews = project.0.join("previews-ui");
        fs::create_dir_all(&previews).unwrap();
        let bytes = include_bytes!("../../references/normandy-avatar.png");
        fs::write(previews.join("screen.png"), bytes).unwrap();
        let global = project.0.join("global-screenshots");
        let item = project_previews_ui_list_sync(project.0.to_string_lossy().into_owned(), global.clone())
            .unwrap()
            .images
            .remove(0);
        let image = project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            item.relative_path.clone(),
            item.size,
            item.modified_at,
            global.clone(),
        )
        .unwrap();
        assert!(image.data_url.starts_with("data:image/png;base64,"));
        assert!(project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            "previews-ui/../screen.png".into(),
            item.size,
            item.modified_at,
            global.clone(),
        )
        .is_err());
        assert!(project_previews_ui_image_read_sync(
            project.0.to_string_lossy().into_owned(),
            item.relative_path,
            item.size + 1,
            item.modified_at,
            global,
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
    fn manual_screenshot_route_accepts_local_game_routes_and_rejects_traversal() {
        assert_eq!(validate_manual_screenshot_route("/casino").unwrap(), "/casino");
        assert_eq!(validate_manual_screenshot_route("").unwrap(), "/");
        assert!(validate_manual_screenshot_route("../private").is_err());
        assert!(validate_manual_screenshot_route("/%2e%2e/private").is_err());
        assert!(validate_manual_screenshot_route("/casino?token=secret").is_err());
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
        assert!(is_json_backend_response("application/json; charset=utf-8", "{\"ok\":true}"));
        assert!(is_json_backend_response("application/problem+json", "not-json"));
        assert!(!is_json_backend_response("text/html", "<html><body>front</body></html>"));
    }

    #[test]
    fn stale_terminal_failure_cannot_mask_a_live_frontend_for_the_worktree() {
        let stale = ProjectDevServerInfo {
            state: "failed".into(), url: Some("http://127.0.0.1:4096/".into()),
            worktree_path: Some("C:/repo".into()), script_name: None,
            verified_for_worktree: false, http_status: None,
            error: Some("Falha anterior ao conectar".into()), logs: None,
        };
        let current = ProjectDevServerInfo {
            state: "connected".into(), url: Some("http://127.0.0.1:5173/".into()),
            worktree_path: Some("C:/repo".into()), script_name: None,
            verified_for_worktree: true, http_status: Some(200), error: None, logs: None,
        };

        let status = prefer_detected_frontend_status("C:/repo", Some(current.clone()), Some(stale));

        assert_eq!(status, current);
    }

    #[test]
    fn localhost_status_distinguishes_stopped_from_unassociated_and_communication_states() {
        let stopped = server_status_from_discovery("C:/repo", ProjectLocalhostDiscovery {
            frontends: Vec::new(), backend_ports: Vec::new(), communication_failure_ports: Vec::new(), preferred_frontend_port: None,
        });
        let unassociated = server_status_from_discovery("C:/repo", ProjectLocalhostDiscovery {
            frontends: vec![ProjectLocalhostCandidate {
                url: "http://127.0.0.1:5173/".into(), port: 5173, http_status: 200, verified_for_worktree: false,
            }],
            backend_ports: Vec::new(), communication_failure_ports: Vec::new(), preferred_frontend_port: None,
        });
        let unavailable = server_status_from_discovery("C:/repo", ProjectLocalhostDiscovery {
            frontends: Vec::new(), backend_ports: vec![4100], communication_failure_ports: Vec::new(), preferred_frontend_port: None,
        });
        let failed_probe = server_status_from_discovery("C:/repo", ProjectLocalhostDiscovery {
            frontends: Vec::new(), backend_ports: Vec::new(), communication_failure_ports: vec![5174], preferred_frontend_port: None,
        });
        let ambiguous = server_status_from_discovery("C:/repo", ProjectLocalhostDiscovery {
            frontends: vec![
                ProjectLocalhostCandidate { url: "http://127.0.0.1:5173/".into(), port: 5173, http_status: 200, verified_for_worktree: true },
                ProjectLocalhostCandidate { url: "http://127.0.0.1:4173/".into(), port: 4173, http_status: 200, verified_for_worktree: true },
            ],
            backend_ports: Vec::new(), communication_failure_ports: Vec::new(), preferred_frontend_port: None,
        });

        assert_eq!(stopped.state, "stopped");
        assert_eq!(unassociated.state, "unassociated");
        assert_eq!(unassociated.url.as_deref(), Some("http://127.0.0.1:5173/"));
        assert_eq!(unavailable.state, "unavailable");
        assert_eq!(failed_probe.state, "unavailable");
        assert!(failed_probe.error.as_deref().is_some_and(|error| error.contains("sonda HTTP")));
        assert_eq!(ambiguous.state, "ambiguous");
        assert!(ambiguous.url.is_none(), "no frontend may be selected from an ambiguous set");
    }

    #[test]
    fn backend_listener_guard_only_blocks_http_services_owned_by_this_worktree() {
        let listeners = [
            LoopbackListener { port: 5173, process_id: 10 },
            LoopbackListener { port: 4096, process_id: 10 },
            LoopbackListener { port: 4100, process_id: 20 },
        ];
        let owned_processes = HashSet::from([10]);
        let frontend_ports = HashSet::from([5173]);
        let http_services = HashSet::from([4096, 4100]);

        assert_eq!(
            associated_backend_ports(&listeners, &owned_processes, &frontend_ports, &http_services),
            vec![4096],
        );
    }

    #[test]
    fn opencode_listener_ports_are_detected_by_pid_not_port_number() {
        let listeners = [
            LoopbackListener { port: 4096, process_id: 90 },
            LoopbackListener { port: 4096, process_id: 91 },
            LoopbackListener { port: 5173, process_id: 90 },
        ];

        assert_eq!(listener_process_ids_on_port(&listeners, 4096), vec![90, 91]);
        assert!(is_opencode_process_name("opencode.exe"));
        assert!(!is_opencode_process_name("node.exe"));
        assert!(port_has_opencode_listener(&listeners, 4096, &HashSet::from([91])));
        assert!(!port_has_opencode_listener(&listeners, 5173, &HashSet::from([91])));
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

        let (backend_url, backend_server) = serve_once(b"HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":\"route not found\"}");
        let backend = probe_frontend_url(&backend_url).await;
        backend_server.join().expect("backend fixture finished");
        assert!(backend.unwrap_err().contains("API/backend JSON"));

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
        let server_script = package_directory.join("server.cjs");
        std::fs::write(
            package_directory.join("package.json"),
            serde_json::json!({ "scripts": { "dev": format!("node \"{}\"", server_script.display()) } })
                .to_string(),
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
        assert!(
            status.verified_for_worktree,
            "server status lost worktree ownership: state={:?}, url={:?}, error={:?}, logs={:?}",
            status.state, status.url, status.error, status.logs
        );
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
        assert!(
            stopped.state == "stopped"
                || (stopped.state == "unassociated"
                    && !stopped.verified_for_worktree
                    && stopped.url.as_deref() != Some(server_url.as_str())),
            "stop must report its own listener stopped without adopting an external one: {stopped:?}"
        );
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
    async fn status_poll_keeps_verified_descendant_alive_after_launcher_exits() {
        let temporary = TempDir::new();
        let worktree = temporary.0.join("launcher-exit-fixture");
        fs::create_dir_all(&worktree).expect("create isolated worktree fixture");
        let port = TcpListener::bind("127.0.0.1:0").expect("reserve local fixture port")
            .local_addr().expect("read fixture port").port();
        fs::write(worktree.join("package.json"), r#"{"scripts":{"dev":"node launcher.cjs"}}"#)
            .expect("write fixture package manifest");
        fs::write(worktree.join("launcher.cjs"),
            "const { spawn } = require('node:child_process');\nconst path = require('node:path');\nconst child = spawn(process.execPath, [path.join(__dirname, 'frontend.cjs')], { cwd: __dirname, stdio: 'inherit', detached: true });\nchild.unref();\n")
            .expect("write short-lived frontend launcher");
        fs::write(worktree.join("frontend.cjs"), format!(
            "const http = require('node:http');\nconst server = http.createServer((_request, response) => {{ response.writeHead(200, {{ 'content-type': 'text/html; charset=utf-8' }}); response.end('<!doctype html><html><body><div>descendant fixture</div></body></html>'); }});\nserver.listen({port}, '127.0.0.1', () => console.log('Local: http://127.0.0.1:{port}/'));\n"
        )).expect("write long-lived frontend descendant");

        let (worktree_path, _) = project_worktree_or_plain_directory(&worktree.to_string_lossy())
            .expect("resolve fixture directory");
        let service = ProjectEnvironmentService::default();
        start_server_for_worktree(&worktree.to_string_lossy(), &worktree_path, "dev", None, &service)
            .expect("start fixture server manually through the manager");

        let address = format!("127.0.0.1:{port}").parse().expect("parse fixture server address");
        let mut reachable = false;
        for _ in 0..40 {
            if TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
                reachable = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(reachable, "fixture frontend did not start listening");
        let status = dev_server_status_for_worktree(&worktree_path, &service).await.unwrap();
        assert!(["running", "connected"].contains(&status.state.as_str()), "live frontend descendant was not retained: {:?}", status.error);
        assert!(status.verified_for_worktree);
        assert_eq!(status.http_status, Some(200));
        assert!(service.servers.lock().unwrap().contains_key(&worktree_path), "status polling discarded the owned JobObject");
        assert!(TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok(),
            "status polling terminated the launcher descendant's frontend");

        let refreshed = dev_server_status_for_worktree(&worktree_path, &service).await.unwrap();
        assert!(["running", "connected"].contains(&refreshed.state.as_str()));
        assert!(TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok(),
            "a later status poll terminated the still-verified frontend");

        stop_server_for_worktree(&worktree_path, &service).expect("explicitly stop only the QA-owned server job");
        assert!(TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_err(),
            "explicit QA stop did not close its own JobObject");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn failed_managed_server_retains_exit_error_and_logs_until_restarted_or_stopped() {
        let temporary = TempDir::new();
        let package_directory = temporary.0.join("failing-project");
        std::fs::create_dir_all(&package_directory).expect("create isolated failing fixture");
        let missing_script = package_directory.join("missing-server.cjs");
        std::fs::write(
            package_directory.join("package.json"),
            serde_json::json!({ "scripts": { "dev": format!("node \"{}\"", missing_script.display()) } })
                .to_string(),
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
        assert!(
            status.state == "failed"
                || (status.state == "unassociated" && !status.verified_for_worktree),
            "unexpected managed launcher terminal state: url={:?}, error={:?}, logs={:?}",
            status.url, status.error, status.logs
        );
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
        if let Some(managed) = service.servers.lock().unwrap().get_mut(&worktree_path) {
            assert!(managed.child.try_wait().unwrap().is_some(), "exited launcher remained active");
        }

        let repeated = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .expect("query retained failure without respawning");
        assert_eq!(repeated.state, status.state);
        assert_eq!(repeated.logs, status.logs);

        stop_server_for_worktree(&worktree_path, &service)
            .expect("acknowledge stopped failed process");
        let stopped = dev_server_status_for_worktree(&worktree_path, &service)
            .await
            .expect("query stopped fixture");
        assert!(stopped.state == "stopped" || stopped.state == "unassociated");
        let terminal = service.terminal_status.lock().unwrap().get(&worktree_path).cloned();
        assert_eq!(terminal.and_then(|info| info.logs), status.logs);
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
        let selected = verified_frontend_info("C:/repo-worktree", &candidates, None).unwrap();
        assert_eq!(selected.url.as_deref(), Some("http://127.0.0.1:5173/"));
        assert_eq!(selected.worktree_path.as_deref(), Some("C:/repo-worktree"));
        assert_eq!(selected.script_name, None);
        assert!(selected.verified_for_worktree);
        assert!(verified_frontend_info("C:/repo-worktree", &candidates[..1], None).is_none());
        let multiple = [
            candidates[1].clone(),
            ProjectLocalhostCandidate {
                url: "http://127.0.0.1:6006/".into(),
                port: 6006,
                http_status: 200,
                verified_for_worktree: true,
            },
        ];
        assert!(verified_frontend_info("C:/repo-worktree", &multiple, None).is_none());
        let configured = verified_frontend_info("C:/repo-worktree", &multiple, Some(5173))
            .expect("prefer the frontend's configured Wrangler port");
        assert_eq!(configured.url.as_deref(), Some("http://127.0.0.1:5173/"));
        assert!(verified_frontend_info("C:/repo-worktree", &multiple, Some(8787)).is_none());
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
    fn listener_process_verification_does_not_trust_a_shell_marker_for_worktree_association() {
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

        let verified = worktree_listener_process_ids(&active_root.to_string_lossy(), &process_ids)
            .expect("inspect listener process command paths");

        assert!(!verified.process_ids.contains(&active_process.id()));
        assert!(!verified.process_ids.contains(&unrelated_process.id()));
        terminate_child_tree(&mut active_process);
        terminate_child_tree(&mut unrelated_process);
    }

    #[cfg(windows)]
    #[test]
    fn listener_process_verification_follows_a_wrapper_script_inside_the_worktree() {
        use std::os::windows::process::CommandExt;

        let directory = TempDir::new();
        let wrapper_script = directory.0.join("server-wrapper.cjs");
        let wrapper_source = concat!(
            "const { spawn } = require('node:child_process');\n",
            "const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 30000)'], ",
            "{ windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });\n",
            "console.log(child.pid);\n",
            "setTimeout(() => process.exit(0), 30000);\n",
        );
        std::fs::write(&wrapper_script, wrapper_source).expect("write temporary project wrapper");
        let mut wrapper = Command::new("node.exe")
            .arg(&wrapper_script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
            .spawn()
            .expect("start isolated project wrapper process");
        let mut line = String::new();
        let child_id = wrapper.stdout.take().and_then(|stdout| {
            std::io::BufReader::new(stdout)
                .read_line(&mut line)
                .ok()
                .filter(|read| *read > 0)
                .and_then(|_| line.trim().parse::<u32>().ok())
        });
        let verified = child_id.is_some_and(|child_id| {
            worktree_listener_process_ids(&directory.0.to_string_lossy(), &[child_id])
                .is_ok_and(|association| association.process_ids.contains(&child_id))
        });
        terminate_child_tree(&mut wrapper);

        assert!(
            verified,
            "a listener child must inherit the project association from its wrapper; output={line:?}, pid={child_id:?}"
        );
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
