use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::State;

const MAX_EXECUTABLE_SCAN_ENTRIES: usize = 20_000;
const MAX_EXECUTABLE_SCAN_RESULTS: usize = 64;
const MAX_EXECUTABLE_SCAN_DEPTH: usize = 10;

fn is_release_backup_directory(name: &str) -> bool {
    let normalized = name
        .to_ascii_lowercase()
        .replace('_', "-")
        .replace('.', "-");
    normalized.starts_with("release-") && normalized.contains("baseline")
}

fn is_cmake_helper_executable(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "cmake.exe"
            | "cmake-gui.exe"
            | "ctest.exe"
            | "cpack.exe"
            | "all_build.exe"
            | "all-build.exe"
            | "zero_check.exe"
            | "zero-check.exe"
            | "cmake_check_build_system.exe"
            | "cmake-check-build-system.exe"
    )
}

fn executable_candidate_priority(root: &Path, executable: &Path) -> u8 {
    let components = executable
        .strip_prefix(root)
        .unwrap_or(executable)
        .components()
        .filter_map(|component| component.as_os_str().to_str())
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>();
    if components
        .windows(2)
        .any(|pair| pair[0] == "bin" && pair[1] == "release")
    {
        0
    } else if components.iter().any(|component| component == "release") {
        1
    } else {
        2
    }
}

fn executable_working_directory(root: &Path, executable: &Path) -> PathBuf {
    executable
        .parent()
        .filter(|directory| directory.starts_with(root))
        .unwrap_or(root)
        .to_path_buf()
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectExecutableInfo {
    pub state: String,
    pub executable_path: Option<String>,
    pub process_id: Option<u32>,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
}

struct RunningExecutable {
    child: Child,
    job_handle: isize,
    info: ProjectExecutableInfo,
}

#[derive(Default)]
pub(crate) struct ProjectExecutableService {
    running: Mutex<HashMap<String, RunningExecutable>>,
}

fn project_executable_candidates_sync(worktree_directory: String) -> Result<Vec<String>, String> {
    if worktree_directory.trim().is_empty() || worktree_directory.len() > 32_768 {
        return Err("Selecione uma worktree válida para detectar executáveis.".into());
    }
    let root = Path::new(&worktree_directory)
        .canonicalize()
        .map_err(|_| "A worktree selecionada não está disponível.".to_string())?;
    if !root.is_dir() {
        return Err("O caminho selecionado não é uma worktree.".into());
    }

    let mut pending = vec![(root.clone(), 0usize)];
    let mut visited = 0usize;
    let mut candidates = Vec::new();
    while let Some((directory, depth)) = pending.pop() {
        for result in std::fs::read_dir(&directory)
            .map_err(|_| "Não foi possível enumerar executáveis nesta worktree.".to_string())?
        {
            visited = visited.saturating_add(1);
            if visited > MAX_EXECUTABLE_SCAN_ENTRIES {
                return Err(format!(
                    "A detecção encontrou mais de {MAX_EXECUTABLE_SCAN_ENTRIES} entradas; selecione o executável manualmente no painel."
                ));
            }
            let entry = result.map_err(|_| {
                "A worktree mudou durante a detecção; atualize o painel.".to_string()
            })?;
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path).map_err(|_| {
                "Uma entrada mudou durante a detecção; atualize o painel.".to_string()
            })?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if is_release_backup_directory(&name) {
                    continue;
                }
                let scan_is_cargo_output_root = directory.file_name().is_some_and(|parent| {
                    parent.to_string_lossy().eq_ignore_ascii_case("release")
                        || parent.to_string_lossy().eq_ignore_ascii_case("debug")
                }) && directory
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|parent| parent.to_string_lossy().eq_ignore_ascii_case("target"));
                if scan_is_cargo_output_root {
                    continue;
                }
                if name == "target" {
                    for output in [path.join("release"), path.join("debug")] {
                        if std::fs::symlink_metadata(&output).is_ok_and(|metadata| {
                            metadata.is_dir() && !metadata.file_type().is_symlink()
                        }) {
                            if let Ok(canonical) = output.canonicalize() {
                                if canonical.starts_with(&root) {
                                    pending.push((canonical, depth + 1));
                                }
                            }
                        }
                    }
                    continue;
                }
                if depth >= MAX_EXECUTABLE_SCAN_DEPTH
                    || matches!(
                        name.as_str(),
                        ".git"
                            | ".normandy"
                            | ".opencode"
                            | "node_modules"
                            | "vendor"
                            | "bower_components"
                            | "deps"
                            | "cmakefiles"
                            | "testing"
                            | "_deps"
                            | "incremental"
                            | ".fingerprint"
                            | "coverage"
                            | ".dart_tool"
                            | ".gradle"
                            | ".venv"
                            | "venv"
                            | ".cache"
                            | "cache"
                            | "caches"
                            | ".next"
                            | ".nuxt"
                            | ".svelte-kit"
                            | ".turbo"
                            | ".vite"
                            | "playwright-report"
                            | "test-results"
                            | "artifacts"
                    )
                {
                    continue;
                }
                let canonical = path
                    .canonicalize()
                    .map_err(|_| "Uma pasta da worktree não pôde ser normalizada.".to_string())?;
                if canonical.starts_with(&root) {
                    pending.push((canonical, depth + 1));
                }
                continue;
            }
            if !metadata.is_file()
                || !path.extension().is_some_and(|extension| {
                    extension.to_string_lossy().eq_ignore_ascii_case("exe")
                })
                || is_cmake_helper_executable(
                    &path.file_name().unwrap_or_default().to_string_lossy(),
                )
            {
                continue;
            }
            let canonical = path
                .canonicalize()
                .map_err(|_| "Um executável da worktree não pôde ser normalizado.".to_string())?;
            if !canonical.starts_with(&root) {
                continue;
            }
            candidates.push(canonical.to_string_lossy().into_owned());
        }
    }
    candidates.sort_by_key(|path| {
        let candidate = Path::new(path);
        (
            executable_candidate_priority(&root, candidate),
            path.to_ascii_lowercase(),
        )
    });
    candidates.truncate(MAX_EXECUTABLE_SCAN_RESULTS);
    Ok(candidates)
}

#[tauri::command]
pub(crate) async fn project_executable_candidates(
    worktree_directory: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_executable_candidates_sync(worktree_directory)
    })
    .await
    .map_err(|_| "A detecção de executáveis foi interrompida.".to_string())?
}

impl Drop for ProjectExecutableService {
    fn drop(&mut self) {
        if let Ok(processes) = self.running.get_mut() {
            for process in processes.values_mut() {
                if process.job_handle != 0 {
                    super::close_job_handle(&mut process.job_handle);
                }
            }
        }
    }
}

fn validate_executable(worktree: &str, selected: &str) -> Result<(PathBuf, PathBuf), String> {
    if worktree.trim().is_empty()
        || worktree.len() > 32_768
        || selected.trim().is_empty()
        || selected.len() > 32_768
    {
        return Err("Selecione uma worktree e um executável válidos.".into());
    }
    let root = Path::new(worktree)
        .canonicalize()
        .map_err(|_| "A worktree selecionada não está disponível.".to_string())?;
    if !root.is_dir() {
        return Err("O caminho selecionado não é uma worktree.".into());
    }
    let executable = Path::new(selected)
        .canonicalize()
        .map_err(|_| "O executável selecionado não está disponível.".to_string())?;
    let metadata = std::fs::symlink_metadata(&executable)
        .map_err(|_| "O executável selecionado não está disponível.".to_string())?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || !executable.starts_with(&root)
        || !executable
            .extension()
            .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("exe"))
    {
        return Err(
            "Selecione um arquivo .exe regular localizado dentro da worktree ativa.".into(),
        );
    }
    Ok((root, executable))
}

fn snapshot(running: &mut RunningExecutable) -> ProjectExecutableInfo {
    match running.child.try_wait() {
        Ok(Some(status)) => {
            running.info.state = "stopped".into();
            running.info.exit_code = status.code();
            running.info.process_id = None;
            if running.job_handle != 0 {
                super::close_job_handle(&mut running.job_handle);
            }
        }
        Ok(None) => {}
        Err(error) => {
            running.info.state = "unavailable".into();
            running.info.error = Some(format!("Não foi possível consultar o executável: {error}"));
        }
    }
    running.info.clone()
}

#[tauri::command]
pub(crate) fn project_executable_start(
    worktree_directory: String,
    executable_path: String,
    service: State<'_, ProjectExecutableService>,
) -> Result<ProjectExecutableInfo, String> {
    let (root, executable) = validate_executable(&worktree_directory, &executable_path)?;
    let key = root.to_string_lossy().to_lowercase();
    let mut processes = service
        .running
        .lock()
        .map_err(|_| "O controle do executável está indisponível.".to_string())?;
    if let Some(current) = processes.get_mut(&key) {
        if snapshot(current).state == "running" {
            return Err("Já há um executável Normandy em execução nesta worktree.".into());
        }
        if current.job_handle != 0 {
            super::close_job_handle(&mut current.job_handle);
        }
        processes.remove(&key);
    }
    let mut command = Command::new(&executable);
    command
        .current_dir(executable_working_directory(&root, &executable))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    super::configure_hidden_console(&mut command);
    let child = command
        .spawn()
        .map_err(|error| format!("Não foi possível abrir o executável selecionado: {error}"))?;
    let process_id = child.id();
    let job_handle = match super::assign_kill_on_close_job(&child, "executável do projeto") {
        Ok(handle) => handle,
        Err(error) => {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let info = ProjectExecutableInfo {
        state: "running".into(),
        executable_path: Some(executable.to_string_lossy().into_owned()),
        process_id: Some(process_id),
        exit_code: None,
        error: None,
    };
    processes.insert(
        key,
        RunningExecutable {
            child,
            job_handle,
            info: info.clone(),
        },
    );
    Ok(info)
}

#[tauri::command]
pub(crate) fn project_executable_status(
    worktree_directory: String,
    service: State<'_, ProjectExecutableService>,
) -> Result<ProjectExecutableInfo, String> {
    let root = Path::new(&worktree_directory)
        .canonicalize()
        .map_err(|_| "A worktree selecionada não está disponível.".to_string())?;
    let key = root.to_string_lossy().to_lowercase();
    let mut processes = service
        .running
        .lock()
        .map_err(|_| "O controle do executável está indisponível.".to_string())?;
    Ok(processes
        .get_mut(&key)
        .map(snapshot)
        .unwrap_or(ProjectExecutableInfo {
            state: "stopped".into(),
            executable_path: None,
            process_id: None,
            exit_code: None,
            error: None,
        }))
}

#[tauri::command]
pub(crate) fn project_executable_stop(
    worktree_directory: String,
    service: State<'_, ProjectExecutableService>,
) -> Result<ProjectExecutableInfo, String> {
    let root = Path::new(&worktree_directory)
        .canonicalize()
        .map_err(|_| "A worktree selecionada não está disponível.".to_string())?;
    let key = root.to_string_lossy().to_lowercase();
    let mut processes = service
        .running
        .lock()
        .map_err(|_| "O controle do executável está indisponível.".to_string())?;
    let Some(process) = processes.get_mut(&key) else {
        return Ok(ProjectExecutableInfo {
            state: "stopped".into(),
            executable_path: None,
            process_id: None,
            exit_code: None,
            error: None,
        });
    };
    if process.info.state == "running" {
        let kill_result = process.child.kill();
        if process.job_handle != 0 {
            super::close_job_handle(&mut process.job_handle);
        }
        let status = process.child.wait().map_err(|error| {
            let detail = kill_result
                .err()
                .map(|kill_error| format!(" A tentativa direta de encerramento também falhou: {kill_error}."))
                .unwrap_or_default();
            format!("O processo do executável terminou, mas o estado não pôde ser confirmado: {error}.{detail}")
        })?;
        process.info.state = "stopped".into();
        process.info.exit_code = status.code();
        process.info.process_id = None;
    }
    Ok(process.info.clone())
}

#[cfg(test)]
mod tests {
    use super::{
        executable_working_directory, project_executable_candidates_sync, validate_executable,
    };

    #[test]
    fn executable_must_be_an_exe_inside_the_selected_worktree() {
        let root = std::env::temp_dir().join(format!("normandy-exe-{}", std::process::id()));
        let outside = root.with_extension("exe");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("sample.exe"), b"fixture").unwrap();
        std::fs::write(&outside, b"fixture").unwrap();
        assert!(validate_executable(
            &root.to_string_lossy(),
            &root.join("sample.exe").to_string_lossy()
        )
        .is_ok());
        assert!(validate_executable(&root.to_string_lossy(), &outside.to_string_lossy()).is_err());
        assert!(validate_executable(
            &root.to_string_lossy(),
            &root.join("sample.txt").to_string_lossy()
        )
        .is_err());
        let _ = std::fs::remove_file(outside);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn executable_scan_finds_nested_exes_and_skips_dependency_directories() {
        let root = std::env::temp_dir().join(format!("normandy-exe-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("bin/release")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/package")).unwrap();
        std::fs::write(root.join("bin/release/App.EXE"), b"fixture").unwrap();
        std::fs::write(root.join("node_modules/package/dependency.exe"), b"fixture").unwrap();

        let candidates =
            project_executable_candidates_sync(root.to_string_lossy().into_owned()).unwrap();

        assert_eq!(
            candidates,
            vec![root
                .join("bin/release/App.EXE")
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .into_owned()]
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn executable_scan_prioritizes_release_and_skips_backups_and_cmake_helpers() {
        let root =
            std::env::temp_dir().join(format!("normandy-exe-release-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let release = root.join("bin/Release");
        let baseline = root.join("bin/Release-Baseline");
        let cmake_files = root.join("build/CMakeFiles/3.25.0/CompilerIdCXX");
        let tools = root.join("tools");
        std::fs::create_dir_all(&release).unwrap();
        std::fs::create_dir_all(&baseline).unwrap();
        std::fs::create_dir_all(&cmake_files).unwrap();
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::write(release.join("game.exe"), b"fixture").unwrap();
        std::fs::write(baseline.join("game.exe"), b"backup").unwrap();
        std::fs::write(cmake_files.join("cmake_check_build_system.exe"), b"helper").unwrap();
        std::fs::write(tools.join("cmake.exe"), b"helper").unwrap();
        for index in 0..70 {
            std::fs::write(tools.join(format!("candidate-{index:02}.exe")), b"fixture").unwrap();
        }

        let candidates =
            project_executable_candidates_sync(root.to_string_lossy().into_owned()).unwrap();
        let release_executable = release
            .join("game.exe")
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();

        assert_eq!(candidates.len(), super::MAX_EXECUTABLE_SCAN_RESULTS);
        assert_eq!(candidates.first(), Some(&release_executable));
        assert!(candidates.contains(&release_executable));
        assert!(!candidates
            .iter()
            .any(|path| path.contains("Release-Baseline")));
        assert!(!candidates.iter().any(|path| path.ends_with("cmake.exe")));
        assert!(!candidates
            .iter()
            .any(|path| path.contains("CMakeFiles") || path.contains("CompilerIdCXX")));

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn executable_launch_directory_is_the_executable_parent() {
        let root = std::env::temp_dir().join(format!("normandy-exe-cwd-{}", std::process::id()));
        let executable = root.join("bin/Release/game.exe");
        let working_directory = executable_working_directory(&root, &executable);

        assert_eq!(working_directory, executable.parent().unwrap());
        assert_eq!(
            executable_working_directory(&root, &root.with_file_name("outside.exe")),
            root
        );
    }
}
