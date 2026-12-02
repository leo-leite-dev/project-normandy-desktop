use getrandom::fill;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

const SCHEMA_VERSION: u32 = 1;
const MAX_PROJECTS: usize = 500;
const MAX_WORKTREES: usize = 128;
const MAX_PATH_BYTES: usize = 32 * 768;
const MAX_CATALOG_BYTES: u64 = 4 * 1024 * 1024;

fn create_git_worktree(project_directory: &Path) -> Result<PathBuf, String> {
    let project_directory = project_directory
        .canonicalize()
        .map_err(|_| "O diretório do projeto selecionado não está disponível.".to_string())?;
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(&project_directory)
        .args(["rev-parse", "--show-toplevel"]);
    super::configure_hidden_console(&mut command);
    let output = command
        .output()
        .map_err(|_| "Não foi possível iniciar Git para criar a worktree.".to_string())?;
    if !output.status.success() {
        return Err("A pasta selecionada não é uma worktree Git disponível.".into());
    }
    let root = PathBuf::from(
        String::from_utf8(output.stdout)
            .map_err(|_| "Git retornou um caminho inválido.".to_string())?
            .trim(),
    )
    .canonicalize()
    .map_err(|_| "A raiz Git da worktree não está disponível.".to_string())?;
    let root_components = root.components().collect::<Vec<_>>();
    let project_components = project_directory.components().collect::<Vec<_>>();
    if project_components.len() < root_components.len()
        || root_components
            .iter()
            .zip(&project_components)
            .any(|(root, project)| {
                !root
                    .as_os_str()
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&project.as_os_str().to_string_lossy())
            })
    {
        return Err("O projeto selecionado está fora da raiz Git.".into());
    }
    let relative = project_components.iter().skip(root_components.len()).fold(
        PathBuf::new(),
        |mut path, component| {
            path.push(component.as_os_str());
            path
        },
    );
    let parent = root
        .parent()
        .ok_or("Não foi possível determinar a pasta para a nova worktree.")?;
    let repo_name = root
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or("O nome do repositório não é válido para criar a worktree.")?;
    let timestamp = now_millis();
    let worktree_root = parent.join(format!("{repo_name}-normandy-{timestamp}"));
    if worktree_root.exists() {
        return Err("A pasta automática da nova worktree já existe; tente novamente.".into());
    }
    let branch = format!("normandy/worktree-{timestamp}");
    let mut command = Command::new("git");
    let worktree_destination = catalog_directory(&worktree_root);
    command
        .args(["-c", "core.hooksPath=NUL", "-C"])
        .arg(&root)
        .args(["worktree", "add", "-b", &branch])
        .arg(&worktree_destination)
        .arg("HEAD");
    super::configure_hidden_console(&mut command);
    let output = command
        .output()
        .map_err(|_| "Não foi possível iniciar Git para criar a worktree.".to_string())?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Git não conseguiu criar a nova worktree: {}",
            detail.trim()
        ));
    }
    PathBuf::from(worktree_destination)
        .join(relative)
        .canonicalize()
        .map_err(|_| {
            "Git criou a worktree, mas a pasta de projeto não pôde ser normalizada.".into()
        })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectWorktreeRef {
    pub id: String,
    pub directory: String,
    pub git_common_directory: Option<String>,
    #[serde(default)]
    pub selected_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub directory: String,
    pub alternate_directories: Vec<String>,
    pub worktrees: Vec<ProjectWorktreeRef>,
    pub selected_worktree_id: String,
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectAvailability {
    pub project_id: String,
    pub available: bool,
    pub moved: bool,
    pub directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectTabRef {
    pub project_id: String,
    pub worktree_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRegistrySnapshot {
    pub schema_version: u32,
    pub projects: Vec<ProjectRecord>,
    pub repository_groups: Vec<ProjectRepositoryGroup>,
    pub open_project_ids: Vec<String>,
    pub open_project_tabs: Vec<ProjectTabRef>,
    pub selected_project_id: Option<String>,
    pub selected_worktree_id: Option<String>,
    pub availability: Vec<ProjectAvailability>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRepositoryGroup {
    pub principal_project_id: String,
    pub principal_worktree_id: String,
    pub principal_directory: String,
    pub principal_name: String,
    pub git_common_directory: Option<String>,
    pub is_git_repository: bool,
    pub selectable: bool,
    pub project_ids: Vec<String>,
    pub worktrees: Vec<ProjectRepositoryWorktree>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectRepositoryWorktree {
    pub project_id: String,
    pub worktree_id: String,
    pub status: ProjectRepositoryWorktreeStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProjectRepositoryWorktreeStatus {
    Active,
    Historical,
    Prunable,
}

struct GitWorktreeEntry {
    directory: PathBuf,
    canonical_directory: Option<PathBuf>,
    prunable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryFile {
    schema_version: u32,
    projects: Vec<ProjectRecord>,
    open_project_ids: Vec<String>,
    #[serde(default)]
    open_project_tabs: Vec<ProjectTabRef>,
    selected_project_id: Option<String>,
}

#[derive(Default)]
pub(crate) struct ProjectRegistryService {
    registry: Mutex<Option<RegistryFile>>,
}

fn registry_path<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Não foi possível localizar o catálogo local de projetos.".to_string())?
        .join("project-registry.json"))
}

fn uuid_v4() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    fill(&mut bytes)
        .map_err(|_| "Não foi possível gerar uma identidade de projeto.".to_string())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

fn canonical_directory(directory: &str) -> Result<PathBuf, String> {
    if directory.trim().is_empty() || directory.len() > MAX_PATH_BYTES || directory.contains('\0') {
        return Err("O caminho do projeto está vazio ou excede o limite permitido.".into());
    }
    let input = Path::new(directory);
    let metadata = std::fs::metadata(input)
        .map_err(|_| "A pasta selecionada não está disponível.".to_string())?;
    if !metadata.is_dir() {
        return Err("O caminho selecionado não é um diretório.".into());
    }
    input
        .canonicalize()
        .map_err(|_| "Não foi possível normalizar o caminho do projeto.".to_string())
}

fn normalize_path(path: &Path) -> String {
    let value = path.to_string_lossy().replace('/', "\\").to_string();
    let value = value
        .strip_prefix("\\\\?\\UNC\\")
        .map(|rest| format!("\\\\{rest}"))
        .or_else(|| value.strip_prefix("\\\\?\\").map(ToString::to_string))
        .unwrap_or(value);
    value.trim_end_matches('\\').to_lowercase()
}

fn catalog_directory(path: &Path) -> String {
    let value = path.to_string_lossy().replace('/', "\\");
    value
        .strip_prefix("\\\\?\\UNC\\")
        .map(|rest| format!("\\\\{rest}"))
        .or_else(|| value.strip_prefix("\\\\?\\").map(ToString::to_string))
        .unwrap_or(value)
}

fn is_uuid_v4(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
        && value.as_bytes()[14] == b'4'
        && matches!(
            value.as_bytes()[19].to_ascii_lowercase(),
            b'8' | b'9' | b'a' | b'b'
        )
}

fn git_common_directory(directory: &Path) -> Option<PathBuf> {
    let mut command = Command::new("git");
    command.args(["-C", directory.to_str()?, "rev-parse", "--git-common-dir"]);
    super::configure_hidden_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?.trim().to_string();
    if value.is_empty() {
        return None;
    }
    let common = PathBuf::from(value);
    let common = if common.is_absolute() {
        common
    } else {
        directory.join(common)
    };
    common.canonicalize().ok()
}

fn valid_project_directory(project: &ProjectRecord, directory: &str) -> Option<PathBuf> {
    let canonical = canonical_directory(directory).ok()?;
    let worktree = project.worktrees.iter().find(|tree| {
        canonical_directory(&tree.directory)
            .ok()
            .is_some_and(|registered| normalize_path(&registered) == normalize_path(&canonical))
    })?;
    let matches_repository = match worktree.git_common_directory.as_deref() {
        Some(expected) => git_common_directory(&canonical)
            .as_ref()
            .is_some_and(|actual| normalize_path(actual) == normalize_path(Path::new(expected))),
        None => !has_git_marker(&canonical),
    };
    matches_repository.then_some(canonical)
}

fn has_git_marker(directory: &Path) -> bool {
    directory
        .ancestors()
        .any(|ancestor| std::fs::symlink_metadata(ancestor.join(".git")).is_ok())
}

fn project_index_for_git_common_directory(
    file: &RegistryFile,
    common_directory: &Path,
) -> Result<Option<usize>, String> {
    let common = normalize_path(common_directory);
    let matches = file
        .projects
        .iter()
        .enumerate()
        .filter_map(|(index, project)| {
            let stored_match = project.worktrees.iter().any(|tree| {
                tree.git_common_directory
                    .as_deref()
                    .is_some_and(|path| normalize_path(Path::new(path)) == common)
            });
            let live_match = !stored_match
                && canonical_directory(&project.directory)
                    .ok()
                    .and_then(|directory| git_common_directory(&directory))
                    .is_some_and(|actual| normalize_path(&actual) == common);
            (stored_match || live_match).then_some(index)
        })
        .collect::<Vec<_>>();
    if matches.len() > 1 {
        let principal_matches = matches
            .iter()
            .copied()
            .filter(|index| {
                let project = &file.projects[*index];
                canonical_directory(&project.directory)
                    .ok()
                    .is_some_and(|directory| normalize_path(&directory.join(".git")) == common)
            })
            .collect::<Vec<_>>();
        if principal_matches.len() == 1 {
            return Ok(principal_matches.first().copied());
        }
        return Err("O catálogo contém associações ambíguas para este repositório; reassocie manualmente antes de abrir.".into());
    }
    Ok(matches.first().copied())
}

fn project_name(directory: &Path) -> String {
    directory
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("Projeto")
        .chars()
        .take(120)
        .collect()
}

fn humanized_repository_name(directory: &Path) -> String {
    project_name(directory)
        .split(|character: char| character == '-' || character == '_' || character.is_whitespace())
        .filter(|segment| !segment.is_empty())
        .map(|segment| {
            let mut characters = segment.chars();
            characters
                .next()
                .map(|first| {
                    format!(
                        "{}{}",
                        first.to_uppercase().collect::<String>(),
                        characters.as_str()
                    )
                })
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn project_git_common_directory(project: &ProjectRecord) -> Option<PathBuf> {
    let mut common_directories = Vec::<PathBuf>::new();
    let mut has_accessible_directory = false;
    for directory in std::iter::once(project.directory.as_str()).chain(
        project
            .worktrees
            .iter()
            .map(|worktree| worktree.directory.as_str()),
    ) {
        let Ok(directory) = canonical_directory(directory) else {
            continue;
        };
        has_accessible_directory = true;
        let Some(common) = git_common_directory(&directory) else {
            continue;
        };
        if common_directories
            .iter()
            .all(|existing| normalize_path(existing) != normalize_path(&common))
        {
            common_directories.push(common);
        }
    }
    if common_directories.len() == 1 {
        return common_directories.pop();
    }
    if !common_directories.is_empty() {
        return None;
    }
    if has_accessible_directory {
        return None;
    }

    let mut stored_common_directories = project
        .worktrees
        .iter()
        .filter_map(|worktree| worktree.git_common_directory.as_deref())
        .map(|directory| normalize_path(Path::new(directory)))
        .collect::<HashSet<_>>();
    if stored_common_directories.len() != 1 {
        return None;
    }
    let normalized = stored_common_directories.drain().next()?;
    project
        .worktrees
        .iter()
        .filter_map(|worktree| worktree.git_common_directory.as_deref())
        .find(|directory| normalize_path(Path::new(directory)) == normalized)
        .map(PathBuf::from)
}

fn stored_git_common_directory(project: &ProjectRecord) -> Option<PathBuf> {
    let mut common_directories = project
        .worktrees
        .iter()
        .filter_map(|worktree| worktree.git_common_directory.as_deref())
        .map(|directory| normalize_path(Path::new(directory)))
        .collect::<HashSet<_>>();
    if common_directories.len() != 1 {
        return None;
    }
    let normalized = common_directories.drain().next()?;
    project
        .worktrees
        .iter()
        .filter_map(|worktree| worktree.git_common_directory.as_deref())
        .find(|directory| normalize_path(Path::new(directory)) == normalized)
        .map(PathBuf::from)
}

fn git_worktree_inventory(directory: &Path) -> Option<Vec<GitWorktreeEntry>> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(directory.to_str()?)
        .args(["worktree", "list", "--porcelain"]);
    super::configure_hidden_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let output = String::from_utf8(output.stdout).ok()?;
    let mut entries = Vec::new();
    let mut current_path: Option<PathBuf> = None;
    let mut current_prunable = false;
    for line in output.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            let path = PathBuf::from(path);
            let path = if path.is_absolute() {
                path
            } else {
                directory.join(path)
            };
            if let Some(previous) = current_path.replace(path) {
                entries.push(GitWorktreeEntry {
                    canonical_directory: canonical_directory(&previous.to_string_lossy()).ok(),
                    directory: previous,
                    prunable: current_prunable,
                });
            }
            current_prunable = false;
        } else if line.starts_with("prunable ") {
            current_prunable = true;
        } else if line.is_empty() {
            if let Some(previous) = current_path.take() {
                entries.push(GitWorktreeEntry {
                    canonical_directory: canonical_directory(&previous.to_string_lossy()).ok(),
                    directory: previous,
                    prunable: current_prunable,
                });
            }
            current_prunable = false;
        }
    }
    if let Some(previous) = current_path.take() {
        entries.push(GitWorktreeEntry {
            canonical_directory: canonical_directory(&previous.to_string_lossy()).ok(),
            directory: previous,
            prunable: current_prunable,
        });
    }
    Some(entries)
}

fn canonical_git_worktree_entry(entry: &GitWorktreeEntry) -> Option<PathBuf> {
    entry
        .canonical_directory
        .clone()
        .or_else(|| canonical_directory(&entry.directory.to_string_lossy()).ok())
}

fn inventory_entry_for_root<'a>(
    inventory: &'a [GitWorktreeEntry],
    root: &Path,
) -> Option<&'a GitWorktreeEntry> {
    inventory.iter().find(|entry| {
        canonical_git_worktree_entry(entry)
            .is_some_and(|directory| normalize_path(&directory) == normalize_path(root))
    })
}

fn git_primary_worktree_directory(
    inventory: &[GitWorktreeEntry],
    expected_common: &Path,
) -> Option<PathBuf> {
    let listed_primary = inventory
        .iter()
        .filter(|entry| !entry.prunable)
        .filter_map(canonical_git_worktree_entry)
        .find(|root| {
            let git_marker_is_directory =
                std::fs::metadata(root.join(".git")).is_ok_and(|metadata| metadata.is_dir());
            git_marker_is_directory
                && git_common_directory(root).is_some_and(|common| {
                    normalize_path(&common) == normalize_path(expected_common)
                })
        });
    if listed_primary.is_some() {
        return listed_primary;
    }

    let common = canonical_directory(&expected_common.to_string_lossy()).ok()?;
    let root = common.parent()?.canonicalize().ok()?;
    let git_marker_is_directory =
        std::fs::metadata(root.join(".git")).is_ok_and(|metadata| metadata.is_dir());
    (git_marker_is_directory
        && git_common_directory(&root)
            .is_some_and(|actual| normalize_path(&actual) == normalize_path(&common)))
    .then_some(root)
}

fn git_worktree_root(directory: &Path) -> Option<PathBuf> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(directory.to_str()?)
        .args(["rev-parse", "--show-toplevel"]);
    super::configure_hidden_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let root = String::from_utf8(output.stdout).ok()?.trim().to_string();
    canonical_directory(&root).ok()
}

fn path_is_within_or_equal(candidate: &Path, root: &Path) -> bool {
    let candidate = normalize_path(candidate);
    let root = normalize_path(root);
    candidate == root
        || candidate
            .strip_prefix(&root)
            .is_some_and(|relative| relative.starts_with('\\'))
}

fn registered_worktree_status(
    worktree: &ProjectWorktreeRef,
    common_directory: &Path,
    inventory: &[GitWorktreeEntry],
    project_identity_matches: bool,
) -> Option<ProjectRepositoryWorktreeStatus> {
    let directory = Path::new(&worktree.directory);
    let stored_common_matches = worktree
        .git_common_directory
        .as_deref()
        .is_some_and(|stored| {
            normalize_path(Path::new(stored)) == normalize_path(common_directory)
        });
    if worktree.git_common_directory.is_some() && !stored_common_matches {
        return None;
    }

    if let Some(entry) = inventory
        .iter()
        .find(|entry| path_is_within_or_equal(directory, &entry.directory))
    {
        if entry.prunable && (stored_common_matches || project_identity_matches) {
            return Some(ProjectRepositoryWorktreeStatus::Prunable);
        }
    }

    if let Ok(canonical) = canonical_directory(&worktree.directory) {
        let actual_common = git_common_directory(&canonical)?;
        if normalize_path(&actual_common) != normalize_path(common_directory) {
            return None;
        }
        let actual_root = git_worktree_root(&canonical)?;
        let inventory_entry = inventory_entry_for_root(inventory, &actual_root);
        if inventory_entry.is_some_and(|entry| entry.prunable) {
            return Some(ProjectRepositoryWorktreeStatus::Prunable);
        }
        let actual_main_worktree =
            std::fs::metadata(actual_root.join(".git")).is_ok_and(|metadata| metadata.is_dir());
        return Some(if inventory_entry.is_some() || actual_main_worktree {
            ProjectRepositoryWorktreeStatus::Active
        } else {
            ProjectRepositoryWorktreeStatus::Historical
        });
    }

    (stored_common_matches || project_identity_matches)
        .then_some(ProjectRepositoryWorktreeStatus::Historical)
}

fn validate_registry(file: &RegistryFile) -> Result<(), String> {
    if file.schema_version != SCHEMA_VERSION || file.projects.len() > MAX_PROJECTS {
        return Err("A versão ou o tamanho do catálogo de projetos não é suportado.".into());
    }
    let mut ids = HashSet::new();
    let mut directories = HashSet::new();
    let mut worktree_directories = HashSet::new();
    let mut git_repositories = std::collections::HashMap::<String, String>::new();
    let mut path_owners = std::collections::HashMap::<String, String>::new();
    for project in &file.projects {
        if !is_uuid_v4(&project.id)
            || !ids.insert(project.id.as_str())
            || project.name.trim().is_empty()
            || project.name.len() > 480
            || project.directory.len() > MAX_PATH_BYTES
            || !directories.insert(normalize_path(Path::new(&project.directory)))
            || project.alternate_directories.len() > 32
            || project.worktrees.len() > 128
            || project.metadata.len() > 64
            || project
                .metadata
                .iter()
                .any(|(key, value)| key.is_empty() || key.len() > 80 || value.len() > 1_024)
        {
            return Err("O catálogo contém um projeto inválido ou duplicado.".into());
        }
        let project_path = normalize_path(Path::new(&project.directory));
        if path_owners
            .get(&project_path)
            .is_some_and(|owner| owner != &project.id)
        {
            return Err("O catálogo associa a mesma pasta a projetos diferentes.".into());
        }
        path_owners.insert(project_path, project.id.clone());
        for alias in &project.alternate_directories {
            if alias.len() > MAX_PATH_BYTES || !directories.insert(normalize_path(Path::new(alias)))
            {
                return Err("O catálogo contém caminhos alternativos ambíguos.".into());
            }
            let alias_path = normalize_path(Path::new(alias));
            if path_owners
                .get(&alias_path)
                .is_some_and(|owner| owner != &project.id)
            {
                return Err("O catálogo associa a mesma pasta a projetos diferentes.".into());
            }
            path_owners.insert(alias_path, project.id.clone());
        }
        let mut worktree_ids = HashSet::new();
        let mut worktree_dirs = HashSet::new();
        for worktree in &project.worktrees {
            if !is_uuid_v4(&worktree.id)
                || !worktree_ids.insert(worktree.id.as_str())
                || worktree.directory.len() > MAX_PATH_BYTES
                || !worktree_dirs.insert(normalize_path(Path::new(&worktree.directory)))
                || !worktree_directories.insert(normalize_path(Path::new(&worktree.directory)))
            {
                return Err("O catálogo contém uma worktree inválida ou duplicada.".into());
            }
            if worktree.selected_session_id.as_ref().is_some_and(|id| {
                id.is_empty() || id.len() > 256 || id.chars().any(char::is_control)
            }) {
                return Err("O catálogo contém uma sessão selecionada inválida.".into());
            }
            let worktree_path = normalize_path(Path::new(&worktree.directory));
            if path_owners
                .get(&worktree_path)
                .is_some_and(|owner| owner != &project.id)
            {
                return Err("O catálogo associa a mesma pasta a projetos diferentes.".into());
            }
            path_owners.insert(worktree_path, project.id.clone());
            if let Some(common) = &worktree.git_common_directory {
                let common = normalize_path(Path::new(common));
                if git_repositories
                    .insert(common, project.id.clone())
                    .is_some_and(|owner| owner != project.id)
                {
                    return Err(
                        "O catálogo associa a mesma identidade Git a projetos diferentes.".into(),
                    );
                }
            }
        }
        if !project
            .worktrees
            .iter()
            .any(|worktree| worktree.id == project.selected_worktree_id)
        {
            return Err("O catálogo aponta para uma worktree selecionada inexistente.".into());
        }
    }
    let mut tab_keys = HashSet::new();
    let mut tab_project_ids = HashSet::new();
    for tab in &file.open_project_tabs {
        let Some(project) = file
            .projects
            .iter()
            .find(|project| project.id == tab.project_id)
        else {
            return Err("Uma aba aponta para um projeto inexistente.".into());
        };
        if !project
            .worktrees
            .iter()
            .any(|worktree| worktree.id == tab.worktree_id)
            || !tab_keys.insert((tab.project_id.as_str(), tab.worktree_id.as_str()))
        {
            return Err("Uma aba aponta para uma worktree inexistente ou duplicada.".into());
        }
        tab_project_ids.insert(tab.project_id.as_str());
    }
    let open_project_set = file
        .open_project_ids
        .iter()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let selected_tab_exists = file.selected_project_id.as_ref().is_some_and(|project_id| {
        file.projects
            .iter()
            .find(|project| project.id == *project_id)
            .is_some_and(|project| {
                file.open_project_tabs.iter().any(|tab| {
                    tab.project_id == *project_id && tab.worktree_id == project.selected_worktree_id
                })
            })
    });
    if file.open_project_ids.len() > MAX_PROJECTS
        || open_project_set.len() != file.open_project_ids.len()
        || open_project_set.iter().any(|id| !ids.contains(id))
        || open_project_set != tab_project_ids
        || file.open_project_tabs.len() > MAX_PROJECTS
        || (file.selected_project_id.is_some() && !selected_tab_exists)
    {
        return Err("As abas restauradas apontam para projetos inexistentes.".into());
    }
    Ok(())
}

fn read_registry(path: &Path) -> Result<RegistryFile, String> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(RegistryFile {
                schema_version: SCHEMA_VERSION,
                projects: Vec::new(),
                open_project_ids: Vec::new(),
                open_project_tabs: Vec::new(),
                selected_project_id: None,
            })
        }
        Err(_) => return Err("Não foi possível consultar o catálogo de projetos.".into()),
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MAX_CATALOG_BYTES
    {
        return Err("O arquivo do catálogo de projetos não é válido.".into());
    }
    let mut file: RegistryFile = serde_json::from_slice(
        &std::fs::read(path)
            .map_err(|_| "Não foi possível ler o catálogo de projetos.".to_string())?,
    )
    .map_err(|_| "O catálogo de projetos contém JSON inválido.".to_string())?;
    if file.open_project_tabs.is_empty() {
        file.open_project_tabs = file
            .open_project_ids
            .iter()
            .filter_map(|project_id| {
                file.projects
                    .iter()
                    .find(|project| project.id == *project_id)
                    .map(|project| ProjectTabRef {
                        project_id: project.id.clone(),
                        worktree_id: project.selected_worktree_id.clone(),
                    })
            })
            .collect();
    }
    validate_registry(&file)?;
    Ok(file)
}

fn write_registry(path: &Path, file: &RegistryFile) -> Result<(), String> {
    validate_registry(file)?;
    let parent = path
        .parent()
        .ok_or("O caminho do catálogo de projetos é inválido.")?;
    std::fs::create_dir_all(parent)
        .map_err(|_| "Não foi possível preparar o catálogo local de projetos.".to_string())?;
    let metadata = std::fs::symlink_metadata(parent)
        .map_err(|_| "Não foi possível validar o catálogo local de projetos.".to_string())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("O armazenamento do catálogo não é um diretório seguro.".into());
    }
    match std::fs::symlink_metadata(path) {
        Ok(metadata)
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() > MAX_CATALOG_BYTES =>
        {
            return Err(
                "O arquivo existente do catálogo não pode ser substituído com segurança.".into(),
            );
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o arquivo existente do catálogo.".into()),
    }
    let temporary = path.with_file_name(format!(
        ".project-registry.{}.{}.tmp",
        std::process::id(),
        uuid_v4()?
    ));
    let bytes = serde_json::to_vec_pretty(file)
        .map_err(|_| "Não foi possível serializar o catálogo de projetos.".to_string())?;
    if bytes.len() as u64 > MAX_CATALOG_BYTES {
        return Err("O catálogo de projetos excede o limite permitido.".into());
    }
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar a gravação temporária do catálogo.".to_string())?;
    if output.write_all(&bytes).is_err() || output.sync_all().is_err() {
        drop(output);
        let _ = std::fs::remove_file(&temporary);
        return Err("Não foi possível gravar o catálogo de projetos.".into());
    }
    drop(output);
    atomic_replace(&temporary, path)
}

#[cfg(windows)]
fn atomic_replace(temporary: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source = temporary
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let target = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        let _ = std::fs::remove_file(temporary);
        return Err("Não foi possível substituir atomicamente o catálogo de projetos.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn atomic_replace(temporary: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(temporary, destination).map_err(|_| {
        let _ = std::fs::remove_file(temporary);
        "Não foi possível substituir atomicamente o catálogo de projetos.".into()
    })
}

impl ProjectRegistryService {
    pub(crate) async fn sync_worktrees<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        project_id: &str,
    ) -> Result<ProjectRegistrySnapshot, String> {
        let source = self.with_file(app, |file| {
            let project = file
                .projects
                .iter()
                .find(|project| project.id == project_id)
                .ok_or("O projeto não existe no catálogo.")?;
            let source = project
                .worktrees
                .iter()
                .find_map(|tree| canonical_directory(&tree.directory).ok());
            let Some(source) = source else {
                return Ok(None);
            };
            let Some(common) = git_common_directory(&source) else {
                return Ok(None);
            };
            Ok(Some((
                catalog_directory(&source),
                catalog_directory(&common),
            )))
        })?;
        let Some((source, expected_common)) = source else {
            return self.with_file(app, |file| Ok(Self::snapshot(file)));
        };

        let discovery = super::project_environment::project_worktrees(source.clone()).await?;
        let mut discovered = Vec::new();
        for worktree in discovery.worktrees {
            if !worktree.project_directory_available
                || worktree.prunable
                || worktree.version_control
                    != Some(super::project_environment::ProjectVersionControl::Git)
            {
                continue;
            }
            let Ok(directory) = canonical_directory(&worktree.project_directory) else {
                continue;
            };
            let Some(common) = git_common_directory(&directory) else {
                continue;
            };
            if normalize_path(&common) != normalize_path(Path::new(&expected_common)) {
                continue;
            }
            discovered.push((catalog_directory(&directory), catalog_directory(&common)));
        }

        self.with_file(app, |file| {
            let already_registered_elsewhere = file
                .projects
                .iter()
                .filter(|candidate| candidate.id != project_id)
                .flat_map(|candidate| {
                    std::iter::once(candidate.directory.as_str())
                        .chain(candidate.alternate_directories.iter().map(String::as_str))
                        .chain(
                            candidate
                                .worktrees
                                .iter()
                                .map(|tree| tree.directory.as_str()),
                        )
                })
                .map(|directory| normalize_path(Path::new(directory)))
                .collect::<HashSet<_>>();
            let project = file
                .projects
                .iter_mut()
                .find(|project| project.id == project_id)
                .ok_or("O projeto não existe mais no catálogo.")?;
            let mut changed = false;
            for (directory, common) in &discovered {
                if already_registered_elsewhere.contains(&normalize_path(Path::new(directory))) {
                    continue;
                }
                changed |= add_verified_discovered_worktree(
                    project,
                    &source,
                    directory,
                    common,
                    &expected_common,
                )?;
            }
            if changed {
                project.updated_at = now_millis();
            }
            Ok(Self::snapshot(file))
        })
    }

    fn create_worktree<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        project_id: &str,
        base_worktree_id: &str,
    ) -> Result<ProjectRegistrySnapshot, String> {
        self.with_file(app, |file| {
            let project = file
                .projects
                .iter()
                .find(|item| item.id == project_id)
                .ok_or("O projeto não existe no catálogo.")?;
            let base = project
                .worktrees
                .iter()
                .find(|tree| tree.id == base_worktree_id)
                .ok_or("A worktree base não pertence ao projeto informado.")?;
            let project_directory = canonical_directory(&base.directory)?;
            let canonical_project_directory = create_git_worktree(&project_directory)?;
            let common = git_common_directory(&canonical_project_directory);
            register_project_directory(file, &canonical_project_directory, common)
        })
    }

    pub(crate) fn validate_selected_visual_context<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        project_id: &str,
        worktree_id: &str,
        session_id: &str,
        directory: &str,
    ) -> Result<String, String> {
        self.with_file(app, |file| {
            validate_selected_visual_context(file, project_id, worktree_id, session_id, directory)
        })
    }

    pub(crate) fn validate_worktree_directory<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        project_id: &str,
        worktree_id: &str,
        directory: &str,
    ) -> Result<String, String> {
        self.with_file(app, |file| {
            let project = file
                .projects
                .iter()
                .find(|project| project.id == project_id)
                .ok_or("O projeto da operação não existe mais no catálogo.")?;
            let worktree = project
                .worktrees
                .iter()
                .find(|worktree| worktree.id == worktree_id)
                .ok_or("A worktree da operação não pertence ao projeto informado.")?;
            let canonical = valid_project_directory(project, directory)
                .ok_or("O diretório da operação não corresponde a uma worktree validada.")?;
            let registered = canonical_directory(&worktree.directory)
                .map_err(|_| "A worktree registrada não está disponível.")?;
            if normalize_path(&canonical) != normalize_path(&registered) {
                return Err("O diretório canônico não corresponde à worktree identificada.".into());
            }
            Ok(catalog_directory(&canonical))
        })
    }

    pub(crate) fn validate_task_directory<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        project_id: &str,
        worktree_id: &str,
        directory: &str,
    ) -> Result<String, String> {
        self.validate_worktree_directory(app, project_id, worktree_id, directory)
    }

    fn with_file<R: tauri::Runtime, T>(
        &self,
        app: &AppHandle<R>,
        update: impl FnOnce(&mut RegistryFile) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut current = self
            .registry
            .lock()
            .map_err(|_| "O catálogo de projetos está indisponível.".to_string())?;
        if current.is_none() {
            *current = Some(read_registry(&registry_path(app)?)?);
        }
        let mut candidate = current
            .as_ref()
            .ok_or("O catálogo de projetos está indisponível.")?
            .clone();
        let before = serde_json::to_vec(&candidate)
            .map_err(|_| "Não foi possível validar o catálogo de projetos.".to_string())?;
        let result = update(&mut candidate)?;
        if before
            != serde_json::to_vec(&candidate)
                .map_err(|_| "Não foi possível validar o catálogo de projetos.".to_string())?
        {
            write_registry(&registry_path(app)?, &candidate)?;
        }
        *current = Some(candidate);
        Ok(result)
    }

    fn snapshot(file: &RegistryFile) -> ProjectRegistrySnapshot {
        ProjectRegistrySnapshot {
            schema_version: file.schema_version,
            projects: file.projects.clone(),
            repository_groups: project_repository_groups(file),
            open_project_ids: file.open_project_ids.clone(),
            open_project_tabs: file.open_project_tabs.clone(),
            selected_project_id: file.selected_project_id.clone(),
            selected_worktree_id: file.selected_project_id.as_ref().and_then(|selected| {
                file.projects
                    .iter()
                    .find(|project| project.id == *selected)
                    .map(|project| project.selected_worktree_id.clone())
            }),
            availability: file
                .projects
                .iter()
                .map(|project| {
                    let selected_worktree = project
                        .worktrees
                        .iter()
                        .find(|tree| tree.id == project.selected_worktree_id)
                        .and_then(|tree| valid_project_directory(project, &tree.directory));
                    let selected_matches_primary =
                        selected_worktree.as_ref().is_some_and(|selected| {
                            canonical_directory(&project.directory)
                                .ok()
                                .is_some_and(|primary| {
                                    normalize_path(&primary) == normalize_path(selected)
                                })
                        });
                    let primary = if selected_matches_primary {
                        selected_worktree.clone()
                    } else {
                        valid_project_directory(project, &project.directory)
                    };
                    let mut existing = selected_worktree.or(primary.clone());
                    let mut moved = false;
                    if existing.is_none() {
                        existing = project
                            .worktrees
                            .iter()
                            .filter(|tree| tree.id != project.selected_worktree_id)
                            .find_map(|tree| valid_project_directory(project, &tree.directory));
                    }
                    if existing.is_none() {
                        existing = project
                            .alternate_directories
                            .iter()
                            .find_map(|path| valid_project_directory(project, path));
                        moved = primary.is_none() && existing.is_some();
                    }
                    ProjectAvailability {
                        project_id: project.id.clone(),
                        available: existing.is_some(),
                        moved,
                        directory: existing
                            .map(|actual| catalog_directory(&actual))
                            .unwrap_or_else(|| project.directory.clone()),
                    }
                })
                .collect(),
        }
    }
}

fn standalone_project_repository_group(
    project: &ProjectRecord,
    git_common_directory: Option<String>,
    is_git_repository: bool,
    selectable: bool,
    mut worktrees: Vec<ProjectRepositoryWorktree>,
) -> ProjectRepositoryGroup {
    let principal_worktree = project
        .worktrees
        .iter()
        .find(|worktree| {
            normalize_path(Path::new(&worktree.directory))
                == normalize_path(Path::new(&project.directory))
        })
        .or_else(|| {
            project
                .worktrees
                .iter()
                .find(|worktree| worktree.id == project.selected_worktree_id)
        });
    let principal_worktree = principal_worktree.or_else(|| project.worktrees.first());
    if let Some(principal_worktree) = principal_worktree {
        if !worktrees.iter().any(|worktree| {
            worktree.project_id == project.id && worktree.worktree_id == principal_worktree.id
        }) {
            worktrees.push(ProjectRepositoryWorktree {
                project_id: project.id.clone(),
                worktree_id: principal_worktree.id.clone(),
                status: if selectable {
                    ProjectRepositoryWorktreeStatus::Active
                } else {
                    ProjectRepositoryWorktreeStatus::Historical
                },
            });
        }
    }
    ProjectRepositoryGroup {
        principal_project_id: project.id.clone(),
        principal_worktree_id: principal_worktree
            .map(|worktree| worktree.id.clone())
            .unwrap_or_default(),
        principal_directory: principal_worktree
            .map(|worktree| worktree.directory.clone())
            .unwrap_or_else(|| project.directory.clone()),
        principal_name: project.name.clone(),
        git_common_directory,
        is_git_repository,
        selectable,
        project_ids: vec![project.id.clone()],
        worktrees,
    }
}

fn project_repository_groups(file: &RegistryFile) -> Vec<ProjectRepositoryGroup> {
    let mut repository_records = Vec::<(String, PathBuf, Vec<usize>)>::new();
    let mut unresolved_indices = Vec::new();
    for (index, project) in file.projects.iter().enumerate() {
        let common = project_git_common_directory(project);
        let Some(common) = common else {
            unresolved_indices.push(index);
            continue;
        };
        let common_key = normalize_path(&common);
        if let Some((_, _, indices)) = repository_records
            .iter_mut()
            .find(|(key, _, _)| key == &common_key)
        {
            if !indices.contains(&index) {
                indices.push(index);
            }
        } else {
            repository_records.push((common_key, common, vec![index]));
        }
    }

    let mut groups = Vec::new();
    for (_, common, indices) in repository_records {
        let Some(source) = indices
            .iter()
            .flat_map(|index| {
                std::iter::once(file.projects[*index].directory.as_str()).chain(
                    file.projects[*index]
                        .worktrees
                        .iter()
                        .map(|worktree| worktree.directory.as_str()),
                )
            })
            .find_map(|directory| canonical_directory(directory).ok())
        else {
            unresolved_indices.extend(indices);
            continue;
        };
        let Some(inventory) = git_worktree_inventory(&source) else {
            unresolved_indices.extend(indices);
            continue;
        };
        let Some(primary_directory) = git_primary_worktree_directory(&inventory, &common) else {
            unresolved_indices.extend(indices);
            continue;
        };

        let mut primary_owner = None::<(usize, String, String)>;
        let mut worktrees = Vec::new();
        let mut seen_directories = HashSet::new();
        let mut ambiguous_primary = false;
        for index in &indices {
            let project = &file.projects[*index];
            let project_identity_matches =
                project_git_common_directory(project).is_some_and(|project_common| {
                    normalize_path(&project_common) == normalize_path(&common)
                });
            for worktree in &project.worktrees {
                let Some(mut status) = registered_worktree_status(
                    worktree,
                    &common,
                    &inventory,
                    project_identity_matches,
                ) else {
                    continue;
                };
                let directory_key = normalize_path(Path::new(&worktree.directory));
                if !seen_directories.insert(directory_key.clone()) {
                    continue;
                }
                let worktree_root = canonical_directory(&worktree.directory)
                    .ok()
                    .and_then(|directory| git_worktree_root(&directory));
                if worktree_root
                    .as_ref()
                    .is_some_and(|root| normalize_path(root) == normalize_path(&primary_directory))
                {
                    status = ProjectRepositoryWorktreeStatus::Active;
                }
                if status == ProjectRepositoryWorktreeStatus::Active
                    && worktree_root.as_ref().is_some_and(|root| {
                        normalize_path(root) == normalize_path(&primary_directory)
                    })
                {
                    if primary_owner.is_some() {
                        ambiguous_primary = true;
                    } else {
                        primary_owner =
                            Some((*index, worktree.id.clone(), worktree.directory.clone()));
                    }
                }
                worktrees.push(ProjectRepositoryWorktree {
                    project_id: project.id.clone(),
                    worktree_id: worktree.id.clone(),
                    status,
                });
            }
        }

        let Some((principal_index, principal_worktree_id, principal_directory)) =
            primary_owner.filter(|_| !ambiguous_primary)
        else {
            unresolved_indices.extend(indices);
            continue;
        };
        let principal_project = &file.projects[principal_index];
        let project_directory_is_primary = canonical_directory(&principal_project.directory)
            .ok()
            .and_then(|directory| git_worktree_root(&directory))
            .is_some_and(|root| normalize_path(&root) == normalize_path(&primary_directory));
        let principal_name = if project_directory_is_primary {
            principal_project.name.clone()
        } else {
            humanized_repository_name(&primary_directory)
        };
        let mut project_ids = indices
            .iter()
            .map(|index| file.projects[*index].id.clone())
            .collect::<Vec<_>>();
        project_ids.sort();
        worktrees.sort_by_key(|worktree| {
            (
                worktree.worktree_id != principal_worktree_id,
                match worktree.status {
                    ProjectRepositoryWorktreeStatus::Active => 0,
                    ProjectRepositoryWorktreeStatus::Historical => 1,
                    ProjectRepositoryWorktreeStatus::Prunable => 2,
                },
                worktree.project_id != principal_project.id,
                worktree.worktree_id.clone(),
            )
        });
        groups.push(ProjectRepositoryGroup {
            principal_project_id: principal_project.id.clone(),
            principal_worktree_id,
            principal_directory,
            principal_name,
            git_common_directory: Some(catalog_directory(&common)),
            is_git_repository: true,
            selectable: true,
            project_ids,
            worktrees,
        });
    }

    for index in unresolved_indices {
        let project = &file.projects[index];
        let live_common_directory = project_git_common_directory(project);
        let stored_common_directory = stored_git_common_directory(project);
        let is_git_repository = live_common_directory.is_some()
            || project
                .worktrees
                .iter()
                .any(|worktree| worktree.git_common_directory.is_some());
        let selectable = !is_git_repository
            && canonical_directory(&project.directory)
                .ok()
                .is_some_and(|directory| !has_git_marker(&directory));
        let worktrees = project
            .worktrees
            .iter()
            .filter(|worktree| {
                canonical_directory(&worktree.directory)
                    .ok()
                    .is_some_and(|directory| {
                        normalize_path(&directory) == normalize_path(Path::new(&project.directory))
                    })
            })
            .map(|worktree| ProjectRepositoryWorktree {
                project_id: project.id.clone(),
                worktree_id: worktree.id.clone(),
                status: if selectable {
                    ProjectRepositoryWorktreeStatus::Active
                } else {
                    ProjectRepositoryWorktreeStatus::Historical
                },
            })
            .collect();
        groups.push(standalone_project_repository_group(
            project,
            live_common_directory
                .or(stored_common_directory)
                .map(|directory| catalog_directory(&directory)),
            is_git_repository,
            selectable,
            worktrees,
        ));
    }
    groups
}

#[tauri::command]
pub(crate) async fn project_registry_create_worktree(
    project_id: String,
    base_worktree_id: String,
    app: AppHandle,
) -> Result<ProjectRegistrySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<ProjectRegistryService>()
            .create_worktree(&app, &project_id, &base_worktree_id)
    })
    .await
    .map_err(|_| "A criação da worktree foi interrompida.".to_string())?
}

fn validate_selected_visual_context(
    file: &RegistryFile,
    project_id: &str,
    worktree_id: &str,
    session_id: &str,
    directory: &str,
) -> Result<String, String> {
    let project = file
        .projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or("O projeto da associação visual não existe mais no catálogo.")?;
    if file.selected_project_id.as_deref() != Some(project_id)
        || !file
            .open_project_ids
            .iter()
            .any(|open_id| open_id == project_id)
    {
        return Err("O projeto da associação visual não está selecionado e aberto.".into());
    }
    if project.selected_worktree_id != worktree_id {
        return Err("A worktree da associação visual não está selecionada no projeto.".into());
    }
    let worktree = project
        .worktrees
        .iter()
        .find(|worktree| worktree.id == worktree_id)
        .ok_or("A worktree da associação visual não pertence ao projeto informado.")?;
    if worktree.selected_session_id.as_deref() != Some(session_id) {
        return Err("A sessão da associação visual não está selecionada nessa worktree.".into());
    }
    let canonical = valid_project_directory(project, directory)
        .ok_or("O diretório da associação visual não corresponde a uma worktree validada.")?;
    let registered = canonical_directory(&worktree.directory)
        .map_err(|_| "A worktree registrada não está disponível.")?;
    if normalize_path(&canonical) != normalize_path(&registered) {
        return Err("O diretório canônico não corresponde à worktree identificada.".into());
    }
    Ok(catalog_directory(&canonical))
}

fn register_project_directory(
    file: &mut RegistryFile,
    canonical: &Path,
    common: Option<PathBuf>,
) -> Result<ProjectRegistrySnapshot, String> {
    let canonical_string = catalog_directory(canonical);
    let normalized = normalize_path(canonical);
    if let Some(existing) = file.projects.iter_mut().find(|project| {
        normalize_path(Path::new(&project.directory)) == normalized
            || project
                .alternate_directories
                .iter()
                .any(|path| normalize_path(Path::new(path)) == normalized)
    }) {
        if let Some(worktree) = existing
            .worktrees
            .iter()
            .find(|tree| normalize_path(Path::new(&tree.directory)) == normalized)
        {
            if valid_project_directory(existing, &canonical_string).is_none() {
                return Err("A pasta corresponde ao caminho cadastrado, mas sua identidade Git foi alterada; associação duplicada bloqueada.".into());
            }
            existing.selected_worktree_id = worktree.id.clone();
        }
        let project_id = existing.id.clone();
        let worktree_id = existing.selected_worktree_id.clone();
        activate_project_tab(file, &project_id, &worktree_id);
        return Ok(ProjectRegistryService::snapshot(file));
    }
    if let Some(common_dir) = common.as_ref() {
        if let Some(index) = project_index_for_git_common_directory(file, common_dir)? {
            let project = &mut file.projects[index];
            if let Some(worktree) = project
                .worktrees
                .iter()
                .find(|tree| normalize_path(Path::new(&tree.directory)) == normalized)
            {
                project.selected_worktree_id = worktree.id.clone();
            } else {
                let worktree = ProjectWorktreeRef {
                    id: uuid_v4()?,
                    directory: canonical_string.clone(),
                    git_common_directory: Some(catalog_directory(common_dir)),
                    selected_session_id: None,
                };
                project.selected_worktree_id = worktree.id.clone();
                project.worktrees.push(worktree);
            }
            project.updated_at = now_millis();
            let project_id = project.id.clone();
            let worktree_id = project.selected_worktree_id.clone();
            activate_project_tab(file, &project_id, &worktree_id);
            return Ok(ProjectRegistryService::snapshot(file));
        }
    }
    if file.projects.len() >= MAX_PROJECTS {
        return Err("O catálogo atingiu o limite de projetos.".into());
    }
    let id = uuid_v4()?;
    let now = now_millis();
    let worktree = ProjectWorktreeRef {
        id: uuid_v4()?,
        directory: canonical_string.clone(),
        git_common_directory: common.as_ref().map(|path| catalog_directory(path)),
        selected_session_id: None,
    };
    file.projects.push(ProjectRecord {
        id: id.clone(),
        name: project_name(canonical),
        directory: canonical_string,
        alternate_directories: Vec::new(),
        worktrees: vec![worktree.clone()],
        selected_worktree_id: worktree.id.clone(),
        metadata: BTreeMap::new(),
        created_at: now,
        updated_at: now,
    });
    activate_project_tab(file, &id, &worktree.id);
    Ok(ProjectRegistryService::snapshot(file))
}

fn add_verified_discovered_worktree(
    project: &mut ProjectRecord,
    source_directory: &str,
    directory: &str,
    git_common_directory: &str,
    expected_git_common_directory: &str,
) -> Result<bool, String> {
    if normalize_path(Path::new(git_common_directory))
        != normalize_path(Path::new(expected_git_common_directory))
        || !project.worktrees.iter().any(|worktree| {
            normalize_path(Path::new(&worktree.directory))
                == normalize_path(Path::new(source_directory))
        })
    {
        return Ok(false);
    }
    let normalized_directory = normalize_path(Path::new(directory));
    if project
        .worktrees
        .iter()
        .any(|worktree| normalize_path(Path::new(&worktree.directory)) == normalized_directory)
    {
        return Ok(false);
    }
    if project.worktrees.len() >= MAX_WORKTREES {
        return Err("O projeto atingiu o limite de worktrees registradas.".into());
    }
    project.worktrees.push(ProjectWorktreeRef {
        id: uuid_v4()?,
        directory: directory.to_string(),
        git_common_directory: Some(git_common_directory.to_string()),
        selected_session_id: None,
    });
    Ok(true)
}

fn activate_project_tab(file: &mut RegistryFile, project_id: &str, worktree_id: &str) {
    if !file.open_project_ids.iter().any(|id| id == project_id) {
        file.open_project_ids.push(project_id.to_string());
    }
    if !file
        .open_project_tabs
        .iter()
        .any(|tab| tab.project_id == project_id && tab.worktree_id == worktree_id)
    {
        file.open_project_tabs.push(ProjectTabRef {
            project_id: project_id.to_string(),
            worktree_id: worktree_id.to_string(),
        });
    }
    if let Some(project) = file
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
    {
        project.selected_worktree_id = worktree_id.to_string();
    }
    file.selected_project_id = Some(project_id.to_string());
}

fn open_project(
    file: &mut RegistryFile,
    project_id: &str,
    requested_worktree_id: Option<&str>,
) -> Result<ProjectRegistrySnapshot, String> {
    let project = file
        .projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or("O projeto não existe no catálogo.")?;
    let worktree = project
        .worktrees
        .iter()
        .find(|tree| {
            requested_worktree_id
                .map_or(tree.id == project.selected_worktree_id, |id| tree.id == id)
        })
        .ok_or("A worktree solicitada não pertence ao projeto.")?;
    if valid_project_directory(project, &worktree.directory).is_none() {
        return Err(
            "O projeto está indisponível. Reassocie uma pasta existente antes de abri-lo.".into(),
        );
    }
    let worktree_id = worktree.id.clone();
    activate_project_tab(file, project_id, &worktree_id);
    Ok(ProjectRegistryService::snapshot(file))
}

fn select_project(
    file: &mut RegistryFile,
    project_id: &str,
    requested_worktree_id: Option<&str>,
) -> Result<ProjectRegistrySnapshot, String> {
    let project = file
        .projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or("O projeto não existe no catálogo.")?;
    let worktree = project
        .worktrees
        .iter()
        .find(|tree| {
            requested_worktree_id
                .map_or(tree.id == project.selected_worktree_id, |id| tree.id == id)
        })
        .ok_or("A worktree solicitada não pertence ao projeto.")?;
    if valid_project_directory(project, &worktree.directory).is_none() {
        return Err(
            "O projeto está indisponível. Reassocie uma pasta existente antes de selecioná-lo."
                .into(),
        );
    }
    let worktree_id = worktree.id.clone();
    activate_project_tab(file, project_id, &worktree_id);
    Ok(ProjectRegistryService::snapshot(file))
}

fn close_project(
    file: &mut RegistryFile,
    project_id: &str,
    worktree_id: Option<&str>,
) -> ProjectRegistrySnapshot {
    let was_selected = file.selected_project_id.as_deref() == Some(project_id)
        && worktree_id.map_or(true, |worktree_id| {
            file.projects
                .iter()
                .find(|project| project.id == project_id)
                .is_some_and(|project| project.selected_worktree_id == worktree_id)
        });
    file.open_project_tabs.retain(|tab| {
        tab.project_id != project_id
            || worktree_id.is_some_and(|worktree_id| tab.worktree_id != worktree_id)
    });
    let mut seen = HashSet::new();
    file.open_project_ids = file
        .open_project_tabs
        .iter()
        .filter_map(|tab| {
            seen.insert(tab.project_id.clone())
                .then_some(tab.project_id.clone())
        })
        .collect();
    if was_selected {
        if let Some(next_tab) = file.open_project_tabs.last().cloned() {
            if let Some(project) = file
                .projects
                .iter_mut()
                .find(|project| project.id == next_tab.project_id)
            {
                project.selected_worktree_id = next_tab.worktree_id.clone();
            }
            file.selected_project_id = Some(next_tab.project_id);
        } else {
            file.selected_project_id = None;
        }
    }
    ProjectRegistryService::snapshot(file)
}

fn reassociate_project_directory(
    file: &mut RegistryFile,
    project_id: &str,
    canonical: &Path,
    common: Option<PathBuf>,
) -> Result<ProjectRegistrySnapshot, String> {
    let canonical_string = catalog_directory(canonical);
    let normalized = normalize_path(canonical);
    if file.projects.iter().any(|project| {
        project.id != project_id
            && (normalize_path(Path::new(&project.directory)) == normalized
                || project
                    .alternate_directories
                    .iter()
                    .any(|path| normalize_path(Path::new(path)) == normalized))
    }) {
        return Err(
            "Esta pasta já está associada a outro projeto; a associação seria ambígua.".into(),
        );
    }
    if let Some(common) = common.as_ref() {
        let common = normalize_path(common);
        if file.projects.iter().any(|project| {
            project.id != project_id
                && project.worktrees.iter().any(|tree| {
                    tree.git_common_directory
                        .as_deref()
                        .is_some_and(|path| normalize_path(Path::new(path)) == common)
                })
        }) {
            return Err("Esta pasta pertence a uma worktree já vinculada a outro projeto; reassociação ambígua foi bloqueada.".into());
        }
    }
    let project = file
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
        .ok_or("O projeto não existe no catálogo.")?;
    if normalize_path(Path::new(&project.directory)) != normalized
        && !project.alternate_directories.iter().any(|path| {
            normalize_path(Path::new(path)) == normalize_path(Path::new(&project.directory))
        })
    {
        project
            .alternate_directories
            .push(project.directory.clone());
    }
    project.directory = canonical_string.clone();
    project.name = project_name(canonical);
    if !project
        .worktrees
        .iter()
        .any(|tree| normalize_path(Path::new(&tree.directory)) == normalized)
    {
        let worktree = ProjectWorktreeRef {
            id: uuid_v4()?,
            directory: canonical_string,
            git_common_directory: common.as_ref().map(|path| catalog_directory(path)),
            selected_session_id: None,
        };
        project.selected_worktree_id = worktree.id.clone();
        project.worktrees.push(worktree);
    } else if let Some(worktree) = project
        .worktrees
        .iter()
        .find(|tree| normalize_path(Path::new(&tree.directory)) == normalized)
    {
        project.selected_worktree_id = worktree.id.clone();
    }
    project.updated_at = now_millis();
    let selected_worktree_id = project.selected_worktree_id.clone();
    activate_project_tab(file, project_id, &selected_worktree_id);
    Ok(ProjectRegistryService::snapshot(file))
}

#[tauri::command]
pub(crate) fn project_registry_get(
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    registry.with_file(&app, |file| Ok(ProjectRegistryService::snapshot(file)))
}

#[tauri::command]
pub(crate) fn project_registry_register(
    directory: String,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    let canonical = canonical_directory(&directory)?;
    let common = git_common_directory(&canonical);
    registry.with_file(&app, |file| {
        register_project_directory(file, &canonical, common)
    })
}

#[tauri::command]
pub(crate) async fn project_registry_sync_worktrees<R: tauri::Runtime>(
    project_id: String,
    app: AppHandle<R>,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    if project_id.is_empty() || project_id.len() > 128 {
        return Err("O identificador do projeto é inválido.".into());
    }
    registry.sync_worktrees(&app, &project_id).await
}

#[tauri::command]
pub(crate) fn project_registry_open(
    project_id: String,
    worktree_id: Option<String>,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    registry.with_file(&app, |file| {
        open_project(file, &project_id, worktree_id.as_deref())
    })
}

#[tauri::command]
pub(crate) fn project_registry_select(
    project_id: String,
    worktree_id: Option<String>,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    registry.with_file(&app, |file| {
        select_project(file, &project_id, worktree_id.as_deref())
    })
}

#[tauri::command]
pub(crate) fn project_registry_close(
    project_id: String,
    worktree_id: Option<String>,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    registry.with_file(&app, |file| {
        Ok(close_project(file, &project_id, worktree_id.as_deref()))
    })
}

#[tauri::command]
pub(crate) fn project_registry_set_session(
    project_id: String,
    worktree_id: String,
    session_id: Option<String>,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    if session_id.as_ref().is_some_and(|id| {
        id.trim().is_empty() || id.len() > 256 || id.chars().any(char::is_control)
    }) {
        return Err("A identidade da sessão selecionada é inválida.".into());
    }
    registry.with_file(&app, |file| {
        let project = file
            .projects
            .iter_mut()
            .find(|project| project.id == project_id)
            .ok_or("O projeto não existe no catálogo.")?;
        set_worktree_session(project, &worktree_id, session_id, now_millis())?;
        Ok(ProjectRegistryService::snapshot(file))
    })
}

fn set_worktree_session(
    project: &mut ProjectRecord,
    worktree_id: &str,
    session_id: Option<String>,
    updated_at: u64,
) -> Result<bool, String> {
    let worktree = project
        .worktrees
        .iter_mut()
        .find(|worktree| worktree.id == worktree_id)
        .ok_or("A worktree não pertence ao projeto selecionado.")?;
    if worktree.selected_session_id == session_id {
        return Ok(false);
    }

    worktree.selected_session_id = session_id;
    project.updated_at = updated_at;
    Ok(true)
}

#[tauri::command]
pub(crate) fn project_registry_reassociate(
    project_id: String,
    directory: String,
    app: AppHandle,
    registry: State<'_, ProjectRegistryService>,
) -> Result<ProjectRegistrySnapshot, String> {
    let canonical = canonical_directory(&directory)?;
    let common = git_common_directory(&canonical);
    registry.with_file(&app, |file| {
        reassociate_project_directory(file, &project_id, &canonical, common)
    })
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, directory: &str) -> ProjectRecord {
        ProjectRecord {
            id: id.into(),
            name: "Fixture".into(),
            directory: directory.into(),
            alternate_directories: Vec::new(),
            worktrees: vec![ProjectWorktreeRef {
                id: "00000000-0000-4000-8000-000000000009".into(),
                directory: directory.into(),
                git_common_directory: None,
                selected_session_id: None,
            }],
            selected_worktree_id: "00000000-0000-4000-8000-000000000009".into(),
            metadata: BTreeMap::new(),
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn persisting_an_unchanged_session_does_not_mutate_the_registry_record() {
        let mut project = record("project-session", r"D:\Projects\session");
        project.worktrees[0].selected_session_id = Some("ses_current".into());
        project.updated_at = 10;
        let worktree_id = project.selected_worktree_id.clone();

        let changed =
            set_worktree_session(&mut project, &worktree_id, Some("ses_current".into()), 20)
                .expect("same session is valid");

        assert!(!changed);
        assert_eq!(
            project.worktrees[0].selected_session_id.as_deref(),
            Some("ses_current")
        );
        assert_eq!(project.updated_at, 10);

        let changed = set_worktree_session(&mut project, &worktree_id, Some("ses_next".into()), 30)
            .expect("new session is valid");

        assert!(changed);
        assert_eq!(
            project.worktrees[0].selected_session_id.as_deref(),
            Some("ses_next")
        );
        assert_eq!(project.updated_at, 30);
    }

    #[test]
    fn discovered_linked_worktree_is_added_without_changing_selected_or_existing_session() {
        let project_id = "00000000-0000-4000-8000-000000000041";
        let main_path = r"D:\Projects\openrp-original";
        let common = r"D:\Projects\openrp-original\.git";
        let mut project = record(project_id, main_path);
        project.worktrees[0].git_common_directory = Some(common.into());
        project.worktrees[0].selected_session_id = Some("ses_main_preserved".into());
        let selected_worktree_id = project.selected_worktree_id.clone();
        let main_worktree_id = project.worktrees[0].id.clone();

        assert!(add_verified_discovered_worktree(
            &mut project,
            main_path,
            r"D:\Projects\openrp-qa",
            common,
            common,
        )
        .expect("merge linked worktree"));
        assert!(!add_verified_discovered_worktree(
            &mut project,
            main_path,
            r"d:/projects/openrp-qa/",
            common,
            common,
        )
        .expect("duplicate discovery is idempotent"));
        assert!(!add_verified_discovered_worktree(
            &mut project,
            main_path,
            r"D:\Projects\independent-clone",
            r"D:\Projects\independent-clone\.git",
            common,
        )
        .expect("independent clone is not merged"));

        assert_eq!(project.worktrees.len(), 2);
        assert_eq!(project.worktrees[0].id, main_worktree_id);
        assert_eq!(
            project.worktrees[0].selected_session_id.as_deref(),
            Some("ses_main_preserved")
        );
        assert_eq!(project.selected_worktree_id, selected_worktree_id);
        assert_eq!(project.worktrees[1].directory, r"D:\Projects\openrp-qa");
        assert_eq!(project.worktrees[1].selected_session_id, None);
    }

    #[test]
    fn discovered_worktree_reconciliation_respects_project_limit() {
        let common = r"D:\Projects\repo\.git";
        let mut project = record("project-limit", r"D:\Projects\repo\main");
        project.worktrees[0].git_common_directory = Some(common.into());
        for index in 1..MAX_WORKTREES {
            project.worktrees.push(ProjectWorktreeRef {
                id: format!("00000000-0000-4000-8000-{index:012x}"),
                directory: format!(r"D:\Projects\repo\tree-{index}"),
                git_common_directory: Some(common.into()),
                selected_session_id: None,
            });
        }
        assert!(add_verified_discovered_worktree(
            &mut project,
            r"D:\Projects\repo\main",
            r"D:\Projects\repo\one-more",
            common,
            common,
        )
        .is_err());
        assert_eq!(project.worktrees.len(), MAX_WORKTREES);
    }

    #[test]
    fn registering_the_container_folder_keeps_the_git_project_untouched() {
        let container = r"D:\Projetos\Games\Gta Cassino";
        let original = r"D:\Projetos\Games\Gta Cassino\openrp-original";
        let qa = r"D:\Projetos\Games\Gta Cassino\openrp-qa";
        let common = r"D:\Projetos\Games\Gta Cassino\openrp-original\.git";
        let git_id = "00000000-0000-4000-8000-000000000071";
        let main_id = "00000000-0000-4000-8000-000000000072";
        let qa_id = "00000000-0000-4000-8000-000000000073";
        let container_id = "00000000-0000-4000-8000-000000000074";
        let container_worktree_id = "00000000-0000-4000-8000-000000000075";
        let mut git_project = record(git_id, original);
        git_project.name = "openrp-original".into();
        git_project.worktrees[0].id = main_id.into();
        git_project.worktrees[0].git_common_directory = Some(common.into());
        git_project.worktrees[0].selected_session_id = Some("ses_main_preserved".into());
        git_project.selected_worktree_id = main_id.into();
        git_project.worktrees.push(ProjectWorktreeRef {
            id: qa_id.into(),
            directory: qa.into(),
            git_common_directory: Some(common.into()),
            selected_session_id: Some("ses_qa_preserved".into()),
        });
        let mut container_project = record(container_id, container);
        container_project.name = "Gta Cassino".into();
        container_project.worktrees[0].id = container_worktree_id.into();
        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![git_project, container_project],
            open_project_ids: vec![git_id.into()],
            open_project_tabs: vec![ProjectTabRef {
                project_id: git_id.into(),
                worktree_id: main_id.into(),
            }],
            selected_project_id: Some(git_id.into()),
        };

        let snapshot =
            register_project_directory(&mut file, Path::new(container), None).expect("register");

        assert_eq!(file.projects.len(), 2);
        let git = &file.projects[0];
        assert_eq!(git.id, git_id);
        assert_eq!(git.name, "openrp-original");
        assert_eq!(git.directory, original);
        assert_eq!(git.selected_worktree_id, main_id);
        assert_eq!(git.worktrees.len(), 2);
        assert_eq!(git.worktrees[0].id, main_id);
        assert_eq!(
            git.worktrees[0].selected_session_id.as_deref(),
            Some("ses_main_preserved")
        );
        assert_eq!(git.worktrees[1].id, qa_id);
        assert_eq!(
            git.worktrees[1].selected_session_id.as_deref(),
            Some("ses_qa_preserved")
        );
        assert!(git
            .worktrees
            .iter()
            .all(|worktree| normalize_path(Path::new(&worktree.directory))
                != normalize_path(Path::new(container))));
        assert!(git.alternate_directories.is_empty());
        let container = &file.projects[1];
        assert_eq!(container.id, container_id);
        assert_eq!(container.name, "Gta Cassino");
        assert_eq!(container.directory, r"D:\Projetos\Games\Gta Cassino");
        assert_eq!(container.worktrees.len(), 1);
        assert!(file
            .open_project_tabs
            .iter()
            .any(|tab| tab.project_id == git_id && tab.worktree_id == main_id));
        assert_eq!(
            snapshot.selected_project_id.as_deref(),
            Some(container_id),
            "registering the plain folder still selects its own record"
        );
    }

    #[test]
    fn visual_context_requires_exact_selected_project_worktree_and_session() {
        let nonce = now_millis();
        let directory = std::env::temp_dir().join(format!("normandy-visual-context-{nonce}"));
        std::fs::create_dir(&directory).expect("create isolated project fixture");
        let path = directory.canonicalize().expect("canonicalize fixture");
        let project_id = "00000000-0000-4000-8000-000000000041";
        let worktree_id = "00000000-0000-4000-8000-000000000042";
        let mut project = record(project_id, &path.to_string_lossy());
        project.worktrees[0].id = worktree_id.into();
        project.worktrees[0].selected_session_id = Some("ses_visual_fixture".into());
        project.selected_worktree_id = worktree_id.into();
        let file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![project],
            open_project_ids: vec![project_id.into()],
            open_project_tabs: vec![ProjectTabRef {
                project_id: project_id.into(),
                worktree_id: worktree_id.into(),
            }],
            selected_project_id: Some(project_id.into()),
        };

        let validated = validate_selected_visual_context(
            &file,
            project_id,
            worktree_id,
            "ses_visual_fixture",
            &path.to_string_lossy(),
        )
        .expect("exact selected context should validate");
        assert_eq!(normalize_path(Path::new(&validated)), normalize_path(&path));
        assert!(validate_selected_visual_context(
            &file,
            project_id,
            worktree_id,
            "ses_other",
            &path.to_string_lossy(),
        )
        .is_err());
        assert!(validate_selected_visual_context(
            &file,
            project_id,
            "00000000-0000-4000-8000-000000000043",
            "ses_visual_fixture",
            &path.to_string_lossy(),
        )
        .is_err());
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn registry_rejects_duplicate_ids_directories_and_dangling_tabs() {
        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![
                record("00000000-0000-4000-8000-000000000001", "C:\\A"),
                record("00000000-0000-4000-8000-000000000002", "c:/a"),
            ],
            open_project_ids: Vec::new(),
            open_project_tabs: Vec::new(),
            selected_project_id: None,
        };
        assert!(validate_registry(&file).is_err());
        file.projects.truncate(1);
        file.open_project_ids.push("missing".into());
        assert!(validate_registry(&file).is_err());
    }

    #[test]
    fn legacy_registry_restores_one_tab_per_project_selected_worktree() {
        let root =
            std::env::temp_dir().join(format!("normandy-legacy-registry-{}", uuid_v4().unwrap()));
        std::fs::create_dir_all(&root).unwrap();
        let project_id = "00000000-0000-4000-8000-000000000001";
        let mut project = record(project_id, "C:\\Legacy");
        project.worktrees[0].selected_session_id = Some("ses_legacy".into());
        let legacy = serde_json::json!({
            "schemaVersion": SCHEMA_VERSION,
            "projects": [project],
            "openProjectIds": [project_id],
            "selectedProjectId": project_id,
        });
        let path = root.join("project-registry.json");
        std::fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let restored = read_registry(&path).unwrap();
        assert_eq!(
            restored.open_project_tabs,
            vec![ProjectTabRef {
                project_id: project_id.into(),
                worktree_id: "00000000-0000-4000-8000-000000000009".into(),
            }]
        );
        assert_eq!(
            restored.projects[0].worktrees[0]
                .selected_session_id
                .as_deref(),
            Some("ses_legacy")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registry_round_trips_tabs_and_preserves_catalog_when_a_tab_closes() {
        let a = "00000000-0000-4000-8000-000000000001";
        let b = "00000000-0000-4000-8000-000000000002";
        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![record(a, "C:\\A"), record(b, "C:\\B")],
            open_project_ids: vec![a.into(), b.into()],
            open_project_tabs: vec![
                ProjectTabRef {
                    project_id: a.into(),
                    worktree_id: "00000000-0000-4000-8000-000000000009".into(),
                },
                ProjectTabRef {
                    project_id: b.into(),
                    worktree_id: "00000000-0000-4000-8000-000000000009".into(),
                },
            ],
            selected_project_id: Some(b.into()),
        };
        validate_registry(&file).unwrap();
        close_project(&mut file, b, None);
        validate_registry(&file).unwrap();
        assert_eq!(file.projects.len(), 2);
        assert_eq!(file.selected_project_id.as_deref(), Some(a));
    }

    #[test]
    fn project_ids_are_uuid_v4() {
        let id = uuid_v4().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
    }

    #[test]
    fn three_project_catalog_persists_tabs_and_reassociation_without_touching_project_files() {
        let root =
            std::env::temp_dir().join(format!("normandy-project-registry-{}", uuid_v4().unwrap()));
        let storage = root.join("app-data");
        let projects_root = root.join("projects");
        std::fs::create_dir_all(&projects_root).unwrap();
        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: Vec::new(),
            open_project_ids: Vec::new(),
            open_project_tabs: Vec::new(),
            selected_project_id: None,
        };
        let mut ids = Vec::new();
        for name in ["project-a", "project-b", "project-c"] {
            let directory = projects_root.join(name);
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join("preserve.txt"), name).unwrap();
            let canonical = directory.canonicalize().unwrap();
            let snapshot = register_project_directory(&mut file, &canonical, None).unwrap();
            let id = snapshot.selected_project_id.unwrap();
            ids.push(id.clone());
            let project = file
                .projects
                .iter_mut()
                .find(|project| project.id == id)
                .unwrap();
            assert_eq!(project.directory, catalog_directory(&canonical));
        }
        assert_eq!(file.projects.len(), 3);
        assert_eq!(file.open_project_ids.len(), 3);
        let project_a_directory = projects_root.join("project-a").canonicalize().unwrap();
        let duplicate = register_project_directory(&mut file, &project_a_directory, None).unwrap();
        assert_eq!(
            duplicate.selected_project_id.as_deref(),
            Some(ids[0].as_str())
        );
        assert_eq!(file.projects.len(), 3);
        let project_b_directory = projects_root.join("project-b").canonicalize().unwrap();
        assert!(
            reassociate_project_directory(&mut file, &ids[0], &project_b_directory, None).is_err()
        );
        assert_eq!(
            file.projects[0].directory,
            catalog_directory(&project_a_directory)
        );
        file.projects[0].worktrees[0].selected_session_id = Some("ses_project_a".into());

        for id in ids.iter().rev() {
            close_project(&mut file, id, None);
        }
        assert!(file.open_project_ids.is_empty());
        for id in [&ids[1], &ids[2], &ids[0]] {
            let snapshot = select_project(&mut file, id, None).unwrap();
            assert_eq!(snapshot.selected_project_id.as_deref(), Some(id.as_str()));
            assert!(snapshot.open_project_ids.contains(id));
            let selected = snapshot
                .projects
                .iter()
                .find(|project| project.id == *id)
                .unwrap();
            assert_eq!(
                selected.worktrees[0].directory,
                snapshot
                    .availability
                    .iter()
                    .find(|item| item.project_id == *id)
                    .unwrap()
                    .directory
            );
        }
        assert_eq!(file.open_project_ids.len(), 3);
        let catalog_path = storage.join("project-registry.json");
        write_registry(&catalog_path, &file).unwrap();
        file = read_registry(&catalog_path).unwrap();
        assert_eq!(file.projects.len(), 3);
        assert_eq!(
            file.open_project_ids,
            vec![ids[1].clone(), ids[2].clone(), ids[0].clone()]
        );
        assert_eq!(
            file.projects[0].worktrees[0].selected_session_id.as_deref(),
            Some("ses_project_a")
        );

        close_project(&mut file, &ids[1], None);
        assert_eq!(file.projects.len(), 3);
        assert!(!file.open_project_ids.contains(&ids[1]));
        write_registry(&catalog_path, &file).unwrap();
        let mut reloaded = read_registry(&catalog_path).unwrap();
        assert_eq!(reloaded.projects.len(), 3);
        assert!(!reloaded.open_project_ids.contains(&ids[1]));

        let old_directory = PathBuf::from(&reloaded.projects[0].directory);
        let moved_path = projects_root.join("project-a-moved");
        std::fs::rename(&old_directory, &moved_path).unwrap();
        let moved_directory = moved_path.canonicalize().unwrap();
        let before_reassociation = ProjectRegistryService::snapshot(&reloaded);
        assert!(!before_reassociation.availability[0].available);
        let after_reassociation =
            reassociate_project_directory(&mut reloaded, &ids[0], &moved_directory, None).unwrap();
        assert_eq!(
            after_reassociation.selected_project_id.as_deref(),
            Some(ids[0].as_str())
        );
        assert!(after_reassociation.availability[0].available);
        write_registry(&catalog_path, &reloaded).unwrap();
        let reloaded_after_move = read_registry(&catalog_path).unwrap();
        let snapshot = ProjectRegistryService::snapshot(&reloaded_after_move);
        assert_eq!(reloaded_after_move.projects[0].id, ids[0]);
        assert_eq!(
            reloaded_after_move.projects[0].worktrees[0]
                .selected_session_id
                .as_deref(),
            Some("ses_project_a")
        );
        assert_eq!(
            reloaded_after_move.projects[0].worktrees[1].selected_session_id,
            None
        );
        assert!(snapshot.availability[0].available);
        assert_eq!(
            std::fs::read_to_string(moved_directory.join("preserve.txt")).unwrap(),
            "project-a"
        );
        assert_eq!(
            std::fs::read_to_string(projects_root.join("project-b").join("preserve.txt")).unwrap(),
            "project-b"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registry_rejects_two_projects_claiming_the_same_git_common_directory() {
        let mut first = record("00000000-0000-4000-8000-000000000001", "C:\\RepoA");
        first.worktrees[0].git_common_directory = Some("C:\\RepoA\\.git".into());
        let mut second = record("00000000-0000-4000-8000-000000000002", "C:\\RepoB");
        second.worktrees[0].git_common_directory = Some("c:/repoa/.git".into());
        let file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![first, second],
            open_project_ids: Vec::new(),
            open_project_tabs: Vec::new(),
            selected_project_id: None,
        };
        assert!(validate_registry(&file).is_err());
    }

    #[test]
    fn linked_worktrees_share_a_registry_identity_but_an_independent_clone_does_not() {
        let root =
            std::env::temp_dir().join(format!("normandy-worktree-registry-{}", uuid_v4().unwrap()));
        let main = root.join("repository");
        let linked = root.join("linked worktree");
        let independent = root.join("independent clone");
        std::fs::create_dir_all(&main).unwrap();
        let run = |args: &[&str]| {
            let output = Command::new("git")
                .args(args)
                .output()
                .expect("Git must be available for this test");
            assert!(
                output.status.success(),
                "git command failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&["-C", main.to_str().unwrap(), "init", "--quiet"]);
        run(&[
            "-C",
            main.to_str().unwrap(),
            "-c",
            "user.name=Normandy Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "--quiet",
            "-m",
            "registry fixture",
        ]);
        run(&[
            "-C",
            main.to_str().unwrap(),
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            linked.to_str().unwrap(),
        ]);
        std::fs::create_dir_all(&independent).unwrap();
        run(&["-C", independent.to_str().unwrap(), "init", "--quiet"]);

        let main_common = git_common_directory(&main).unwrap();
        let linked_common = git_common_directory(&linked).unwrap();
        let independent_common = git_common_directory(&independent).unwrap();
        assert_eq!(normalize_path(&main_common), normalize_path(&linked_common));
        assert_ne!(
            normalize_path(&main_common),
            normalize_path(&independent_common)
        );

        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: Vec::new(),
            open_project_ids: Vec::new(),
            open_project_tabs: Vec::new(),
            selected_project_id: None,
        };
        let main_snapshot =
            register_project_directory(&mut file, &main, Some(main_common.clone())).unwrap();
        let main_project_id = main_snapshot.selected_project_id.unwrap();
        let main_worktree_id = main_snapshot.selected_worktree_id.unwrap();
        let linked_snapshot =
            register_project_directory(&mut file, &linked, Some(linked_common)).unwrap();
        assert_eq!(
            linked_snapshot.selected_project_id.as_deref(),
            Some(main_project_id.as_str())
        );
        assert_ne!(
            linked_snapshot.selected_worktree_id.as_deref(),
            Some(main_worktree_id.as_str())
        );
        assert_eq!(file.projects[0].worktrees.len(), 2);
        assert_eq!(file.open_project_ids, vec![main_project_id.clone()]);
        assert_eq!(file.open_project_tabs.len(), 2);
        assert_eq!(file.open_project_tabs[0].project_id, main_project_id);
        assert_eq!(file.open_project_tabs[1].project_id, main_project_id);
        let linked_worktree_id = linked_snapshot.selected_worktree_id.unwrap();
        let project = &mut file.projects[0];
        project
            .worktrees
            .iter_mut()
            .find(|tree| tree.id == main_worktree_id)
            .unwrap()
            .selected_session_id = Some("ses_main".into());
        project
            .worktrees
            .iter_mut()
            .find(|tree| tree.id == linked_worktree_id)
            .unwrap()
            .selected_session_id = Some("ses_linked".into());
        let main_selected =
            select_project(&mut file, &main_project_id, Some(&main_worktree_id)).unwrap();
        assert_eq!(
            main_selected.selected_worktree_id.as_deref(),
            Some(main_worktree_id.as_str())
        );
        assert_eq!(main_selected.open_project_tabs.len(), 2);
        let linked_selected =
            select_project(&mut file, &main_project_id, Some(&linked_worktree_id)).unwrap();
        assert_eq!(
            linked_selected.selected_worktree_id.as_deref(),
            Some(linked_worktree_id.as_str())
        );
        let linked_project = linked_selected
            .projects
            .iter()
            .find(|item| item.id == main_project_id)
            .unwrap();
        assert_eq!(
            linked_project
                .worktrees
                .iter()
                .find(|tree| tree.id == main_worktree_id)
                .unwrap()
                .selected_session_id
                .as_deref(),
            Some("ses_main")
        );
        assert_eq!(
            linked_project
                .worktrees
                .iter()
                .find(|tree| tree.id == linked_worktree_id)
                .unwrap()
                .selected_session_id
                .as_deref(),
            Some("ses_linked")
        );
        assert_eq!(
            project_index_for_git_common_directory(&file, &independent_common).unwrap(),
            None
        );
        let independent_snapshot =
            register_project_directory(&mut file, &independent, Some(independent_common)).unwrap();
        assert_ne!(
            independent_snapshot.selected_project_id.as_deref(),
            Some(main_project_id.as_str())
        );
        assert_eq!(file.projects.len(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repository_groups_find_the_real_main_worktree_inside_a_secondary_named_record() {
        let root =
            std::env::temp_dir().join(format!("normandy-repository-groups-{}", uuid_v4().unwrap()));
        let normandy_main = root.join("normandy-desktop");
        let mobile_bridge = root.join("Normandy-Mobile-Bridge");
        let desktop_3d = root.join("normandy-desktop-3d");
        let desktop_mirror = root.join("normandy-desktop-espelho");
        let mobile_android = root.join("Normandy-Mobile-Android");
        let visual_qa = root.join("Normandy-Visual-QA");
        let release_snapshot = root.join("normandy-desktop-release-snapshot");
        let prunable = root.join("normandy-main-prunable");
        let openrp_main = root.join("openrp-original");
        let openrp_qa = root.join("openrp-qa");
        let independent = root.join("independent clone");
        let second_independent = root.join("second independent clone");
        let plain = root.join("plain folder");
        std::fs::create_dir_all(&normandy_main).unwrap();
        std::fs::create_dir_all(&openrp_main).unwrap();
        std::fs::create_dir_all(&independent).unwrap();
        std::fs::create_dir_all(&second_independent).unwrap();
        std::fs::create_dir_all(&plain).unwrap();
        let run = |args: &[&str]| {
            let output = Command::new("git")
                .args(args)
                .output()
                .expect("Git must be available");
            assert!(
                output.status.success(),
                "git command failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&[
            "-C",
            normandy_main.to_str().unwrap(),
            "init",
            "--quiet",
            "--initial-branch=main",
        ]);
        run(&[
            "-C",
            normandy_main.to_str().unwrap(),
            "-c",
            "user.name=Normandy Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "--quiet",
            "-m",
            "fixture",
        ]);
        run(&[
            "-C",
            normandy_main.to_str().unwrap(),
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature/visual-qa",
            visual_qa.to_str().unwrap(),
        ]);
        for (branch, directory) in [
            ("dev/3d", &desktop_3d),
            ("dev/espelho", &desktop_mirror),
            ("feature/mobile-android", &mobile_android),
            ("release/snapshot", &release_snapshot),
            ("qa/prunable", &prunable),
        ] {
            run(&[
                "-C",
                normandy_main.to_str().unwrap(),
                "worktree",
                "add",
                "--quiet",
                "-b",
                branch,
                directory.to_str().unwrap(),
            ]);
        }
        std::fs::remove_dir_all(&prunable).unwrap();
        run(&[
            "-C",
            openrp_main.to_str().unwrap(),
            "init",
            "--quiet",
            "--initial-branch=main",
        ]);
        run(&[
            "-C",
            openrp_main.to_str().unwrap(),
            "-c",
            "user.name=Normandy Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "--quiet",
            "-m",
            "openrp fixture",
        ]);
        run(&[
            "-C",
            openrp_main.to_str().unwrap(),
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature/openrp-qa",
            openrp_qa.to_str().unwrap(),
        ]);
        run(&["-C", independent.to_str().unwrap(), "init", "--quiet"]);
        run(&[
            "-C",
            second_independent.to_str().unwrap(),
            "init",
            "--quiet",
        ]);

        let normandy_main = normandy_main.canonicalize().unwrap();
        let desktop_3d = desktop_3d.canonicalize().unwrap();
        let desktop_mirror = desktop_mirror.canonicalize().unwrap();
        let mobile_android = mobile_android.canonicalize().unwrap();
        let visual_qa = visual_qa.canonicalize().unwrap();
        let release_snapshot = release_snapshot.canonicalize().unwrap();
        let prunable_directory = prunable.clone();
        let openrp_main = openrp_main.canonicalize().unwrap();
        let openrp_qa = openrp_qa.canonicalize().unwrap();
        let independent = independent.canonicalize().unwrap();
        let second_independent = second_independent.canonicalize().unwrap();
        let plain = plain.canonicalize().unwrap();
        let normandy_common = git_common_directory(&normandy_main).unwrap();
        let openrp_common = git_common_directory(&openrp_main).unwrap();
        let independent_common = git_common_directory(&independent).unwrap();
        let second_independent_common = git_common_directory(&second_independent).unwrap();
        let normandy_id = "00000000-0000-4000-8000-000000000081";
        let normandy_main_id = "00000000-0000-4000-8000-000000000091";
        let mobile_id = "00000000-0000-4000-8000-000000000092";
        let visual_id = "00000000-0000-4000-8000-000000000093";
        let desktop_3d_id = "00000000-0000-4000-8000-000000000096";
        let desktop_mirror_id = "00000000-0000-4000-8000-000000000097";
        let mobile_android_id = "00000000-0000-4000-8000-000000000098";
        let release_snapshot_id = "00000000-0000-4000-8000-000000000099";
        let prunable_id = "00000000-0000-4000-8000-000000000100";
        let mut normandy_record = record(normandy_id, &catalog_directory(&mobile_bridge));
        normandy_record.name = "Normandy-Mobile-Bridge".into();
        normandy_record.worktrees[0].id = mobile_id.into();
        normandy_record.worktrees[0].directory = catalog_directory(&mobile_bridge);
        normandy_record.worktrees[0].git_common_directory =
            Some(catalog_directory(&normandy_common));
        normandy_record.worktrees[0].selected_session_id = Some("ses_mobile_preserved".into());
        normandy_record.selected_worktree_id = mobile_id.into();
        normandy_record.worktrees.push(ProjectWorktreeRef {
            id: normandy_main_id.into(),
            directory: catalog_directory(&normandy_main),
            git_common_directory: Some(catalog_directory(&normandy_common)),
            selected_session_id: Some("ses_main_preserved".into()),
        });
        normandy_record.worktrees.push(ProjectWorktreeRef {
            id: visual_id.into(),
            directory: catalog_directory(&visual_qa),
            git_common_directory: Some(catalog_directory(&normandy_common)),
            selected_session_id: Some("ses_visual_preserved".into()),
        });
        for (id, directory, session) in [
            (desktop_3d_id, &desktop_3d, "ses_3d_preserved"),
            (desktop_mirror_id, &desktop_mirror, "ses_mirror_preserved"),
            (
                mobile_android_id,
                &mobile_android,
                "ses_mobile_android_preserved",
            ),
            (
                release_snapshot_id,
                &release_snapshot,
                "ses_release_preserved",
            ),
        ] {
            normandy_record.worktrees.push(ProjectWorktreeRef {
                id: id.into(),
                directory: catalog_directory(directory),
                git_common_directory: Some(catalog_directory(&normandy_common)),
                selected_session_id: Some(session.into()),
            });
        }
        normandy_record.worktrees.push(ProjectWorktreeRef {
            id: prunable_id.into(),
            directory: catalog_directory(&prunable_directory),
            git_common_directory: Some(catalog_directory(&normandy_common)),
            selected_session_id: Some("ses_prunable_preserved".into()),
        });
        let openrp_id = "00000000-0000-4000-8000-000000000082";
        let openrp_main_id = "00000000-0000-4000-8000-000000000094";
        let openrp_qa_id = "00000000-0000-4000-8000-000000000095";
        let mut openrp_record = record(openrp_id, &catalog_directory(&openrp_main));
        openrp_record.name = "openrp-original".into();
        openrp_record.worktrees[0].id = openrp_main_id.into();
        openrp_record.worktrees[0].git_common_directory = Some(catalog_directory(&openrp_common));
        openrp_record.worktrees[0].selected_session_id = Some("ses_openrp_main".into());
        openrp_record.selected_worktree_id = openrp_main_id.into();
        let mut openrp_qa_record = record(
            "00000000-0000-4000-8000-000000000083",
            &catalog_directory(&openrp_qa),
        );
        openrp_qa_record.name = "openrp-qa".into();
        openrp_qa_record.worktrees[0].id = openrp_qa_id.into();
        openrp_qa_record.worktrees[0].git_common_directory = None;
        let independent_record = record(
            "00000000-0000-4000-8000-000000000084",
            &catalog_directory(&independent),
        );
        let second_independent_record = record(
            "00000000-0000-4000-8000-000000000085",
            &catalog_directory(&second_independent),
        );
        let plain_record = record(
            "00000000-0000-4000-8000-000000000086",
            &catalog_directory(&plain),
        );
        let file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![
                normandy_record,
                openrp_record,
                openrp_qa_record,
                independent_record,
                second_independent_record,
                plain_record,
            ],
            open_project_ids: Vec::new(),
            open_project_tabs: Vec::new(),
            selected_project_id: None,
        };

        let groups = project_repository_groups(&file);
        assert_eq!(groups.len(), 5);
        assert_eq!(groups[0].principal_project_id, normandy_id);
        assert_eq!(groups[0].principal_worktree_id, normandy_main_id);
        assert_eq!(
            groups[0].principal_directory,
            catalog_directory(&normandy_main)
        );
        assert_eq!(groups[0].principal_name, "Normandy Desktop");
        assert!(groups[0].is_git_repository);
        assert!(groups[0].selectable);
        assert_eq!(groups[0].project_ids, vec![normandy_id]);
        assert_eq!(groups[0].worktrees.len(), 8);
        let status_for = |worktree_id: &str| {
            groups[0]
                .worktrees
                .iter()
                .find(|worktree| worktree.worktree_id == worktree_id)
                .map(|worktree| worktree.status.clone())
                .expect("the registered worktree should remain visible in the group")
        };
        assert_eq!(
            status_for(normandy_main_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(desktop_3d_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(desktop_mirror_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(mobile_android_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(visual_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(release_snapshot_id),
            ProjectRepositoryWorktreeStatus::Active
        );
        assert_eq!(
            status_for(mobile_id),
            ProjectRepositoryWorktreeStatus::Historical
        );
        assert_eq!(
            status_for(prunable_id),
            ProjectRepositoryWorktreeStatus::Prunable
        );
        assert!(
            !mobile_bridge.exists(),
            "A ausente não deve virar raiz Git independente."
        );
        assert!(
            !prunable_directory.exists(),
            "A fixture prunable permanece ausente; não foi executado prune."
        );
        assert_eq!(groups[1].principal_project_id, openrp_id);
        assert_eq!(groups[1].principal_worktree_id, openrp_main_id);
        assert_eq!(groups[1].principal_name, "openrp-original");
        assert!(groups[1].selectable);
        assert_eq!(
            groups[1].project_ids,
            vec![openrp_id, "00000000-0000-4000-8000-000000000083"]
        );
        assert_eq!(groups[1].worktrees.len(), 2);
        assert!(groups[1]
            .worktrees
            .iter()
            .all(|worktree| worktree.status == ProjectRepositoryWorktreeStatus::Active));
        assert_eq!(
            groups[2].principal_project_id,
            "00000000-0000-4000-8000-000000000084"
        );
        assert_eq!(
            groups[3].principal_project_id,
            "00000000-0000-4000-8000-000000000085"
        );
        assert_eq!(
            groups[4].principal_project_id,
            "00000000-0000-4000-8000-000000000086"
        );
        assert!(!groups[4].is_git_repository);
        assert_ne!(
            normalize_path(&normandy_common),
            normalize_path(&independent_common)
        );
        assert_ne!(
            normalize_path(&independent_common),
            normalize_path(&second_independent_common)
        );
        assert_eq!(
            file.projects[0].worktrees[1].selected_session_id.as_deref(),
            Some("ses_main_preserved")
        );
        assert_eq!(
            file.projects[0].directory,
            catalog_directory(&mobile_bridge)
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registering_a_legacy_linked_worktree_reuses_the_live_repository_record() {
        let root = std::env::temp_dir().join(format!(
            "normandy-legacy-worktree-register-{}",
            uuid_v4().unwrap()
        ));
        let main = root.join("repository");
        let linked = root.join("linked worktree");
        std::fs::create_dir_all(&main).unwrap();
        let run = |args: &[&str]| {
            let output = Command::new("git")
                .args(args)
                .output()
                .expect("Git must be available");
            assert!(
                output.status.success(),
                "git command failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&["-C", main.to_str().unwrap(), "init", "--quiet"]);
        run(&[
            "-C",
            main.to_str().unwrap(),
            "-c",
            "user.name=Normandy Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "--quiet",
            "-m",
            "fixture",
        ]);
        run(&[
            "-C",
            main.to_str().unwrap(),
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            linked.to_str().unwrap(),
        ]);
        let main = main.canonicalize().unwrap();
        let linked = linked.canonicalize().unwrap();
        let project_id = "00000000-0000-4000-8000-000000000085";
        let main_worktree_id = "00000000-0000-4000-8000-000000000086";
        let mut project = record(project_id, &catalog_directory(&main));
        project.worktrees[0].id = main_worktree_id.into();
        project.worktrees[0].git_common_directory = None;
        project.worktrees[0].selected_session_id = Some("ses_legacy_main".into());
        project.selected_worktree_id = main_worktree_id.into();
        let mut file = RegistryFile {
            schema_version: SCHEMA_VERSION,
            projects: vec![project],
            open_project_ids: vec![project_id.into()],
            open_project_tabs: vec![ProjectTabRef {
                project_id: project_id.into(),
                worktree_id: main_worktree_id.into(),
            }],
            selected_project_id: Some(project_id.into()),
        };

        let snapshot =
            register_project_directory(&mut file, &linked, git_common_directory(&linked)).unwrap();
        assert_eq!(file.projects.len(), 1);
        assert_eq!(snapshot.selected_project_id.as_deref(), Some(project_id));
        let project = &file.projects[0];
        assert_eq!(project.worktrees.len(), 2);
        assert_eq!(project.worktrees[0].id, main_worktree_id);
        assert_eq!(
            project.worktrees[0].selected_session_id.as_deref(),
            Some("ses_legacy_main")
        );
        assert_eq!(project.worktrees[1].directory, catalog_directory(&linked));
        assert_eq!(
            project.worktrees[1].git_common_directory.as_deref(),
            Some(catalog_directory(&git_common_directory(&linked).unwrap()).as_str())
        );
        assert_eq!(file.open_project_ids, vec![project_id]);
        assert!(file
            .open_project_tabs
            .iter()
            .any(|tab| tab.project_id == project_id && tab.worktree_id == main_worktree_id));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn automatically_creates_a_distinct_worktree_for_a_nested_project_directory() {
        let root =
            std::env::temp_dir().join(format!("normandy-create-worktree-{}", uuid_v4().unwrap()));
        let repository = root.join("sample-repository");
        let nested_project = repository.join("apps").join("desktop");
        std::fs::create_dir_all(&nested_project).unwrap();
        std::fs::write(nested_project.join("README.md"), "fixture\n").unwrap();
        let run = |directory: &Path, args: &[&str]| {
            let output = Command::new("git")
                .arg("-C")
                .arg(directory)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "git failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&repository, &["init", "--quiet"]);
        run(&repository, &["add", "apps/desktop/README.md"]);
        run(
            &repository,
            &[
                "-c",
                "user.name=Normandy Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "--quiet",
                "-m",
                "fixture",
            ],
        );

        let created_project = create_git_worktree(&nested_project).unwrap();
        assert!(created_project.ends_with(Path::new("apps").join("desktop")));
        assert!(created_project.is_dir());
        let created_root = created_project.ancestors().nth(2).unwrap();
        let branch = git_common_directory(&created_project).unwrap();
        assert!(branch.exists());
        let output = Command::new("git")
            .arg("-C")
            .arg(&created_project)
            .args(["branch", "--show-current"])
            .output()
            .unwrap();
        let branch_name = String::from_utf8(output.stdout).unwrap();
        assert!(branch_name.trim().starts_with("normandy/worktree-"));
        assert_ne!(created_root, repository);
        assert!(repository.join("apps").join("desktop").is_dir());
        std::fs::remove_dir_all(root).unwrap();
    }
}
