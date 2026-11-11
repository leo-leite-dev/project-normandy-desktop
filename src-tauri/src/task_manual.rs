use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use url::Url;

const MAX_COMPLETIONS: usize = 100;
const MAX_OBSERVATION_CHARS: usize = 2_000;
const MAX_URL_CHARS: usize = 2_048;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ManualTaskCompletion {
    pub project_id: String,
    pub session_id: String,
    pub request_id: String,
    pub step_index: usize,
    pub step_content: String,
    pub completed_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence_url: Option<String>,
}

fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        })
}

fn validate(record: &ManualTaskCompletion) -> Result<(), String> {
    if !valid_id(&record.session_id) || !valid_id(&record.request_id) {
        return Err("A sessão ou requisição da conclusão manual é inválida.".into());
    }
    if record.step_index >= MAX_COMPLETIONS
        || record.step_content.trim().is_empty()
        || record.step_content.chars().count() > 500
    {
        return Err("A etapa da conclusão manual é inválida.".into());
    }
    if record
        .observation
        .as_ref()
        .is_some_and(|text| text.chars().count() > MAX_OBSERVATION_CHARS)
    {
        return Err("A observação excede o limite de 2.000 caracteres.".into());
    }
    if let Some(link) = record.evidence_url.as_deref() {
        if link.chars().count() > MAX_URL_CHARS {
            return Err("O link de evidência excede o limite permitido.".into());
        }
        if !link.is_empty() {
            let parsed = Url::parse(link).map_err(|_| {
                "O link de evidência precisa ser uma URL HTTP ou HTTPS válida.".to_string()
            })?;
            if !matches!(parsed.scheme(), "http" | "https")
                || parsed.host_str().is_none()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err(
                    "O link de evidência precisa usar HTTP ou HTTPS e não pode conter credenciais."
                        .into(),
                );
            }
        }
    }
    Ok(())
}

fn record_path(directory: &Path, record: &ManualTaskCompletion) -> PathBuf {
    let key = format!(
        "{}-{}-{}",
        digest(&record.session_id),
        digest(&record.request_id),
        record.step_index
    );
    directory.join(format!("{key}.json"))
}

pub(super) fn storage_directory(
    root: &Path,
    project_id: &str,
    session_id: &str,
    request_id: &str,
) -> PathBuf {
    root.join("task-manual-completions")
        .join(project_id)
        .join(format!("{}-{}", digest(session_id), digest(request_id)))
}

pub(super) fn load(
    directory: &Path,
    project_id: &str,
    session_id: &str,
    request_id: &str,
) -> Vec<ManualTaskCompletion> {
    if !valid_id(session_id) || !valid_id(request_id) {
        return Vec::new();
    }
    let mut results = Vec::new();
    let Ok(entries) = fs::read_dir(directory) else {
        return results;
    };
    for entry in entries.flatten().take(MAX_COMPLETIONS) {
        let path = entry.path();
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 32 * 1024 {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(record) = serde_json::from_slice::<ManualTaskCompletion>(&bytes) else {
            continue;
        };
        if record.project_id == project_id
            && record.session_id == session_id
            && record.request_id == request_id
            && validate(&record).is_ok()
        {
            results.push(record);
        }
    }
    results.sort_by_key(|record| record.step_index);
    results
}

pub(super) fn save(directory: &Path, record: &ManualTaskCompletion) -> Result<(), String> {
    validate(record)?;
    fs::create_dir_all(directory)
        .map_err(|_| "Não foi possível criar o armazenamento de conclusões manuais.".to_string())?;
    let target = record_path(directory, record);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("O registro local da etapa não é um arquivo regular.".into())
        }
        Ok(_) => return Err("Esta etapa já possui uma conclusão manual registrada.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o registro da etapa.".into()),
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = directory.join(format!(
        "{}.{}.{}.tmp",
        target
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("manual"),
        std::process::id(),
        nonce
    ));
    let bytes = serde_json::to_vec(record)
        .map_err(|_| "Não foi possível serializar a conclusão manual.".to_string())?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| {
            "Não foi possível criar o registro temporário da conclusão manual.".to_string()
        })?;
    file.write_all(&bytes).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível gravar a conclusão manual.".to_string()
    })?;
    file.sync_all().map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível sincronizar a conclusão manual.".to_string()
    })?;
    fs::rename(&temporary, &target).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível finalizar a conclusão manual.".to_string()
    })
}

pub(super) fn remove(directory: &Path, record: &ManualTaskCompletion) -> Result<bool, String> {
    validate(record)?;
    let target = record_path(directory, record);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err("O registro local da etapa não é um arquivo regular.".into())
        }
        Ok(_) => {
            let bytes = fs::read(&target).map_err(|_| {
                "Não foi possível validar a conclusão manual existente.".to_string()
            })?;
            let existing: ManualTaskCompletion = serde_json::from_slice(&bytes)
                .map_err(|_| "A conclusão manual existente está inválida.".to_string())?;
            if existing.project_id != record.project_id
                || existing.session_id != record.session_id
                || existing.request_id != record.request_id
                || existing.step_index != record.step_index
                || existing.step_content != record.step_content
            {
                return Err("A etapa não corresponde à conclusão manual armazenada.".into());
            }
            fs::remove_file(target)
                .map_err(|_| "Não foi possível desfazer a conclusão manual.".to_string())?;
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Não foi possível validar o registro da etapa.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "normandy-manual-{}-{}",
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

    fn record() -> ManualTaskCompletion {
        ManualTaskCompletion {
            project_id: "project-a".into(),
            session_id: "ses_a".into(),
            request_id: "user_a".into(),
            step_index: 2,
            step_content: "Executar testes".into(),
            completed_at: 123,
            observation: Some("Validado localmente".into()),
            evidence_url: Some("https://example.test/build/42".into()),
        }
    }

    #[test]
    fn persists_recovers_and_undoes_by_exact_project_session_request_and_step() {
        let root = TempDir::new();
        let directory = storage_directory(&root.0, "project-a", "ses_a", "user_a");
        let record = record();
        save(&directory, &record).unwrap();
        assert_eq!(
            load(&directory, "project-a", "ses_a", "user_a"),
            vec![record.clone()]
        );
        assert!(load(&directory, "project-b", "ses_a", "user_a").is_empty());
        assert!(load(&directory, "project-a", "ses_other", "user_a").is_empty());
        assert!(load(&directory, "project-a", "ses_a", "user_other").is_empty());
        assert!(remove(&directory, &record).unwrap());
        assert!(load(&directory, "project-a", "ses_a", "user_a").is_empty());
    }

    #[test]
    fn rejects_non_http_links_and_credentials_in_evidence_urls() {
        let root = TempDir::new();
        let directory = storage_directory(&root.0, "project-a", "ses_a", "user_a");
        let mut invalid = record();
        invalid.evidence_url = Some("file:///C:/private.txt".into());
        assert!(save(&directory, &invalid).is_err());
        invalid.evidence_url = Some("https://user:password@example.test/evidence".into());
        assert!(save(&directory, &invalid).is_err());
    }
}
