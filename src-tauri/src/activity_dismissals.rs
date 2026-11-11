use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_RECORDS_PER_SESSION: usize = 2_000;
const MAX_RECORD_BYTES: u64 = 16 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct ActivityDismissal {
    pub project_id: String,
    pub session_id: String,
    pub record_kind: String,
    pub record_id: String,
    pub dismissed_at: u64,
}

fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn valid_identifier(value: &str, max_length: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_length
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | ':' | '.')
        })
}

fn validate(record: &ActivityDismissal) -> Result<(), String> {
    if !valid_identifier(&record.session_id, 160) || !valid_identifier(&record.record_id, 256) {
        return Err("A sessão ou atividade dispensada possui um identificador inválido.".into());
    }
    if !matches!(record.record_kind.as_str(), "activity" | "conclusion") {
        return Err("O tipo de registro dispensado é inválido.".into());
    }
    Ok(())
}

pub(super) fn storage_directory(root: &Path, project_id: &str, session_id: &str) -> PathBuf {
    root.join("activity-dismissals")
        .join(project_id)
        .join(digest(session_id))
}

fn record_path(directory: &Path, record: &ActivityDismissal) -> PathBuf {
    let key = digest(&format!(
        "{}\0{}\0{}",
        record.session_id, record.record_kind, record.record_id
    ));
    directory.join(format!("{key}.json"))
}

pub(super) fn load(directory: &Path, project_id: &str, session_id: &str) -> Vec<ActivityDismissal> {
    if !valid_identifier(session_id, 160) {
        return Vec::new();
    }
    let Ok(storage_root) = directory.canonicalize() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    let mut bytes_read = 0u64;
    for entry in entries.flatten().take(MAX_RECORDS_PER_SESSION * 4) {
        let path = entry.path();
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() > MAX_RECORD_BYTES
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
        bytes_read = bytes_read.saturating_add(bytes.len() as u64);
        if bytes_read > MAX_RECORDS_PER_SESSION as u64 * MAX_RECORD_BYTES {
            break;
        }
        let Ok(record) = serde_json::from_slice::<ActivityDismissal>(&bytes) else {
            continue;
        };
        if record.project_id == project_id
            && record.session_id == session_id
            && validate(&record).is_ok()
        {
            records.push(record);
            if records.len() >= MAX_RECORDS_PER_SESSION {
                break;
            }
        }
    }
    records
}

pub(super) fn save(directory: &Path, record: &ActivityDismissal) -> Result<(), String> {
    validate(record)?;
    fs::create_dir_all(directory).map_err(|_| {
        "Não foi possível criar o armazenamento local de atividades dispensadas.".to_string()
    })?;
    let target = record_path(directory, record);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("O registro local da atividade não é um arquivo regular.".into())
        }
        Ok(_) => return Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Não foi possível validar o registro da atividade.".into()),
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
            .unwrap_or("dismissal"),
        std::process::id(),
        nonce
    ));
    let bytes = serde_json::to_vec(record).map_err(|_| {
        "Não foi possível serializar o registro da atividade dispensada.".to_string()
    })?;
    if bytes.len() as u64 > MAX_RECORD_BYTES {
        return Err("O registro da atividade dispensada excede o limite seguro.".into());
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| {
            "Não foi possível criar o registro temporário da atividade dispensada.".to_string()
        })?;
    file.write_all(&bytes).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível gravar a atividade dispensada.".to_string()
    })?;
    file.sync_all().map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível sincronizar a atividade dispensada.".to_string()
    })?;
    fs::rename(&temporary, &target).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "Não foi possível finalizar a atividade dispensada.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "normandy-dismissals-{}-{}",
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
    fn persists_and_recovers_dismissals_only_for_the_exact_project_and_session() {
        let root = TempDir::new();
        let directory = storage_directory(&root.0, "project_hash", "ses_one");
        let activity = ActivityDismissal {
            project_id: "project_hash".into(),
            session_id: "ses_one".into(),
            record_kind: "activity".into(),
            record_id: "tool:call_1".into(),
            dismissed_at: 100,
        };
        let conclusion = ActivityDismissal {
            project_id: "project_hash".into(),
            session_id: "ses_one".into(),
            record_kind: "conclusion".into(),
            record_id: "idle_1".into(),
            dismissed_at: 101,
        };
        save(&directory, &activity).unwrap();
        save(&directory, &conclusion).unwrap();
        let mut recovered = load(&directory, "project_hash", "ses_one");
        recovered.sort_by(|left, right| {
            left.record_kind
                .cmp(&right.record_kind)
                .then_with(|| left.record_id.cmp(&right.record_id))
        });
        let mut expected = vec![activity.clone(), conclusion.clone()];
        expected.sort_by(|left, right| {
            left.record_kind
                .cmp(&right.record_kind)
                .then_with(|| left.record_id.cmp(&right.record_id))
        });
        assert_eq!(recovered, expected);
        assert!(load(&directory, "other_project", "ses_one").is_empty());
        assert!(load(&directory, "project_hash", "ses_two").is_empty());
        save(&directory, &activity).unwrap();
        assert_eq!(
            load(&directory, "project_hash", "ses_one").len(),
            2,
            "saving the same dismissal is idempotent"
        );
    }
}
