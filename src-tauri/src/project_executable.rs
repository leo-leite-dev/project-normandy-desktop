use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::State;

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
        .current_dir(&root)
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
    use super::validate_executable;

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
}
