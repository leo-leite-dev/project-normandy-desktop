use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const DEFAULT_MAX_CONCURRENT_OPERATIONS: usize = 6;
const MAX_SUPPORTED_CONCURRENT_OPERATIONS: usize = 6;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OperationStatus {
    Preparing,
    Running,
    Unconfirmed,
    Cancelling,
    Completed,
    Failed,
    Interrupted,
    Cancelled,
}

impl OperationStatus {
    pub(crate) fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Interrupted | Self::Cancelled
        )
    }

    pub(crate) fn is_active(self) -> bool {
        matches!(
            self,
            Self::Preparing | Self::Running | Self::Unconfirmed | Self::Cancelling
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskOperation {
    pub operation_id: String,
    pub instance_id: String,
    pub kind: String,
    pub request_id: Option<String>,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub instance: String,
    pub directory: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub variant: Option<String>,
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orchestrator_context: Option<OrchestratorOperationContext>,
    pub status: OperationStatus,
    pub monitoring_ready: bool,
    pub progress: Option<serde_json::Value>,
    pub last_event_timestamp: Option<u64>,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    pub error: Option<String>,
    pub result: Option<TaskOperationResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskOperationResult {
    pub assistant_message_id: Option<String>,
    pub outcome: OperationStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskOperationSnapshot {
    pub active_operation: Option<TaskOperation>,
    pub active_operations: Vec<TaskOperation>,
    pub max_concurrent_operations: usize,
    pub operations: Vec<TaskOperation>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BeginOperationInput {
    pub operation_id: String,
    pub instance_id: String,
    pub kind: String,
    pub request_id: Option<String>,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub instance: String,
    pub directory: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub variant: Option<String>,
    pub agent_id: Option<String>,
    #[serde(default)]
    pub orchestrator_context: Option<OrchestratorOperationContext>,
}

#[derive(Clone)]
pub(crate) struct TaskCoordinator {
    operations: Arc<Mutex<HashMap<String, TaskOperation>>>,
    max_concurrent_operations: usize,
    orchestrator_storage: Arc<Mutex<Option<OrchestratorStorageConfig>>>,
    orchestrator_store_lock: Arc<Mutex<()>>,
    active_orchestrator_runs: Arc<Mutex<HashSet<String>>>,
}

#[derive(Clone)]
struct OrchestratorStorageConfig {
    root: PathBuf,
    entropy: Arc<Zeroizing<Vec<u8>>>,
}

impl Default for TaskCoordinator {
    fn default() -> Self {
        let max_concurrent_operations = std::env::var("NORMANDY_MAX_CONCURRENT_OPERATIONS")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|value| (1..=MAX_SUPPORTED_CONCURRENT_OPERATIONS).contains(value))
            .unwrap_or(DEFAULT_MAX_CONCURRENT_OPERATIONS);
        Self {
            operations: Arc::new(Mutex::new(HashMap::new())),
            max_concurrent_operations,
            orchestrator_storage: Arc::new(Mutex::new(None)),
            orchestrator_store_lock: Arc::new(Mutex::new(())),
            active_orchestrator_runs: Arc::new(Mutex::new(HashSet::new())),
        }
    }
}

pub(crate) fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn valid_token(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

fn same_directory(left: &str, right: &str) -> bool {
    fn normalized(value: &str) -> String {
        let value = value.replace('/', "\\");
        let value = value
            .strip_prefix("\\\\?\\UNC\\")
            .map(|rest| format!("\\\\{rest}"))
            .or_else(|| value.strip_prefix("\\\\?\\").map(str::to_string))
            .unwrap_or(value);
        value.trim_end_matches('\\').to_lowercase()
    }

    normalized(left) == normalized(right)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrchestratorOperationContext {
    pub run_id: String,
    pub stage_id: String,
    pub role: String,
    pub phase: String,
}

impl TaskCoordinator {
    #[cfg(test)]
    fn with_max_concurrent_operations(max_concurrent_operations: usize) -> Self {
        assert!((1..=MAX_SUPPORTED_CONCURRENT_OPERATIONS).contains(&max_concurrent_operations));
        Self {
            operations: Arc::new(Mutex::new(HashMap::new())),
            max_concurrent_operations,
            orchestrator_storage: Arc::new(Mutex::new(None)),
            orchestrator_store_lock: Arc::new(Mutex::new(())),
            active_orchestrator_runs: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    pub(crate) fn configure_orchestrator_storage(&self, root: PathBuf, app_identifier: &str) -> Result<(), String> {
        if app_identifier.trim().is_empty() || app_identifier.len() > 256 {
            return Err("O identificador do perfil do Orchestrator é inválido.".into());
        }
        std::fs::create_dir_all(&root)
            .map_err(|_| "Não foi possível preparar o armazenamento do Orchestrator.".to_string())?;
        let metadata = std::fs::symlink_metadata(&root)
            .map_err(|_| "Não foi possível validar o armazenamento do Orchestrator.".to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("O armazenamento do Orchestrator precisa ser uma pasta regular.".into());
        }
        let canonical = root.canonicalize()
            .map_err(|_| "Não foi possível normalizar o armazenamento do Orchestrator.".to_string())?;
        let entropy = format!("Normandy.AIOrchestrator.Runs.v1::{app_identifier}").into_bytes();
        *self.orchestrator_storage.lock()
            .map_err(|_| "O caminho do armazenamento do Orchestrator está indisponível.".to_string())? =
            Some(OrchestratorStorageConfig { root: canonical, entropy: Arc::new(Zeroizing::new(entropy)) });
        Ok(())
    }

    fn orchestrator_storage_config(&self) -> Result<OrchestratorStorageConfig, String> {
        self.orchestrator_storage.lock()
            .map_err(|_| "O armazenamento persistente do Orchestrator está indisponível.".to_string())?
            .clone()
            .ok_or_else(|| "O armazenamento persistente do Orchestrator não foi configurado.".into())
    }

    fn persist_orchestrator_operation(&self, operation: &TaskOperation) -> Result<(), String> {
        if operation.orchestrator_context.is_none() { return Ok(()); }
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        super::orchestrator_run_store::record_operation(&config.root, &config.entropy, operation)
    }

    pub(crate) fn begin_orchestrator_run(
        &self,
        input: super::orchestrator_run_store::BeginOrchestratorRunInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        let key = orchestrator_run_key(&input.project_id, &input.worktree_id, &input.run_id);
        let record = super::orchestrator_run_store::begin(&config.root, &config.entropy, input)?;
        self.active_orchestrator_runs.lock()
            .map_err(|_| "O estado em memória dos runs Orchestrator está indisponível.".to_string())?
            .insert(key);
        Ok(record)
    }

    pub(crate) fn record_orchestrator_decision(
        &self,
        input: super::orchestrator_run_store::RecordOrchestratorDecisionInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        super::orchestrator_run_store::record_decision(&config.root, &config.entropy, input)
    }

    pub(crate) fn prepare_final_review_resume(
        &self,
        input: super::orchestrator_run_store::PrepareFinalReviewResumeInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        super::orchestrator_run_store::prepare_final_review_resume(&config.root, &config.entropy, input)
    }

    pub(crate) fn record_final_review_call_limit_decision(
        &self,
        input: super::orchestrator_run_store::FinalReviewResumeDecisionInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        super::orchestrator_run_store::record_final_review_call_limit_decision(&config.root, &config.entropy, input)
    }

    pub(crate) fn claim_final_review_resume(
        &self,
        input: super::orchestrator_run_store::ClaimFinalReviewResumeInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        let key = orchestrator_run_key(&input.project_id, &input.worktree_id, &input.run_id);
        let record = super::orchestrator_run_store::claim_final_review_resume(&config.root, &config.entropy, input)?;
        self.active_orchestrator_runs.lock()
            .map_err(|_| "O estado em memória dos runs Orchestrator está indisponível.".to_string())?
            .insert(key);
        Ok(record)
    }

    pub(crate) fn record_orchestrator_report(
        &self,
        input: super::orchestrator_run_store::RecordOrchestratorReportInput,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        super::orchestrator_run_store::record_report(&config.root, &config.entropy, input)
    }

    pub(crate) fn finish_orchestrator_run(
        &self,
        project_id: &str,
        worktree_id: &str,
        run_id: &str,
        status: &str,
    ) -> Result<super::orchestrator_run_store::OrchestratorRunRecord, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A gravação do estado Orchestrator está indisponível.".to_string())?;
        let record = super::orchestrator_run_store::finish(&config.root, &config.entropy, project_id, worktree_id, run_id, status)?;
        let key = orchestrator_run_key(project_id, worktree_id, run_id);
        self.active_orchestrator_runs.lock()
            .map_err(|_| "O estado em memória dos runs Orchestrator está indisponível.".to_string())?
            .remove(&key);
        Ok(record)
    }

    pub(crate) fn list_orchestrator_runs(
        &self,
        project_id: &str,
        worktree_id: &str,
    ) -> Result<Vec<super::orchestrator_run_store::OrchestratorRunRecord>, String> {
        let config = self.orchestrator_storage_config()?;
        let _guard = self.orchestrator_store_lock.lock()
            .map_err(|_| "A leitura do estado Orchestrator está indisponível.".to_string())?;
        let active_runs = self.active_orchestrator_runs.lock()
            .map_err(|_| "O estado em memória dos runs Orchestrator está indisponível.".to_string())?
            .clone();
        super::orchestrator_run_store::list(&config.root, &config.entropy, project_id, worktree_id, &active_runs)
    }

    pub(crate) fn begin(&self, input: BeginOperationInput) -> Result<TaskOperation, String> {
        if !valid_token(&input.operation_id, 128)
            || !valid_token(&input.instance_id, 128)
            || !matches!(input.kind.as_str(), "chat" | "visual_preview")
            || !matches!(input.instance.as_str(), "project" | "personal")
            || (input.instance == "project") != input.project_id.is_some()
            || (input.instance == "project") != input.worktree_id.is_some()
            || (input.instance == "personal"
                && (input.project_id.is_some() || input.worktree_id.is_some()))
            || input
                .session_id
                .as_deref()
                .is_some_and(|id| !valid_token(id, 256))
            || input
                .request_id
                .as_deref()
                .is_some_and(|id| !valid_token(id, 256))
            || input.orchestrator_context.as_ref().is_some_and(|context| {
                !valid_token(&context.run_id, 128)
                    || !valid_token(&context.stage_id, 64)
                    || !matches!(context.role.as_str(), "supervisor" | "executor")
                    || !matches!(context.phase.as_str(), "supervisorPlanning" | "executorExecution" | "supervisorReview" | "executorCorrection")
                    || input.kind != "chat"
                    || input.session_id.is_none()
            })
        {
            return Err("O contexto ou identificador da operação é inválido.".into());
        }
        if input.directory.is_empty() || input.directory.len() > 32 * 768 {
            return Err("O diretório canônico da operação é inválido.".into());
        }
        let mut operations = self
            .operations
            .lock()
            .map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        if operations.contains_key(&input.operation_id) {
            return Err("O OperationId já foi registrado.".into());
        }
        let active_operations = operations
            .values()
            .filter(|operation| operation.status.is_active())
            .collect::<Vec<_>>();
        if let Some(active) = active_operations
            .iter()
            .find(|operation| same_directory(&operation.directory, &input.directory))
        {
            return Err(format!(
                "A operação {} ainda está ativa ({}); outra execução na mesma worktree foi bloqueada.",
                active.operation_id,
                status_name(active.status)
            ));
        }
        if active_operations.len() >= self.max_concurrent_operations {
            return Err(format!(
                "O limite de {} operações simultâneas foi atingido.",
                self.max_concurrent_operations
            ));
        }
        let operation = TaskOperation {
            operation_id: input.operation_id.clone(),
            instance_id: input.instance_id,
            kind: input.kind,
            request_id: input.request_id,
            project_id: input.project_id,
            worktree_id: input.worktree_id,
            session_id: input.session_id,
            instance: input.instance,
            directory: input.directory,
            provider_id: input.provider_id,
            model_id: input.model_id,
            variant: input.variant,
            agent_id: input.agent_id,
            orchestrator_context: input.orchestrator_context,
            status: OperationStatus::Preparing,
            monitoring_ready: false,
            progress: None,
            last_event_timestamp: None,
            started_at: now_millis(),
            finished_at: None,
            error: None,
            result: None,
        };
        operations.insert(operation.operation_id.clone(), operation.clone());
        drop(operations);
        if let Err(error) = self.persist_orchestrator_operation(&operation) {
            if let Ok(mut operations) = self.operations.lock() {
                operations.remove(&operation.operation_id);
            }
            return Err(error);
        }
        Ok(operation)
    }

    pub(crate) fn snapshot(&self) -> Result<TaskOperationSnapshot, String> {
        let operations = self
            .operations
            .lock()
            .map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        let mut list = operations.values().cloned().collect::<Vec<_>>();
        list.sort_by_key(|operation| operation.started_at);
        let active_operations = list
            .iter()
            .filter(|operation| operation.status.is_active())
            .cloned()
            .collect::<Vec<_>>();
        let active_operation = active_operations.last().cloned();
        Ok(TaskOperationSnapshot {
            active_operation,
            active_operations,
            max_concurrent_operations: self.max_concurrent_operations,
            operations: list,
        })
    }

    pub(crate) fn operation_request_id(&self, operation_id: &str) -> Result<Option<String>, String> {
        let operations = self.operations.lock().map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        Ok(operations.get(operation_id).and_then(|operation| operation.request_id.clone()))
    }

    pub(crate) fn attach_session(
        &self,
        operation_id: &str,
        instance_id: &str,
        session_id: &str,
    ) -> Result<TaskOperation, String> {
        if !valid_token(session_id, 256) {
            return Err("O SessionId informado é inválido.".into());
        }
        let mut operations = self
            .operations
            .lock()
            .map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        let current = operations
            .get(operation_id)
            .ok_or("A operação não existe no coordenador nativo.")?;
        if current.instance_id != instance_id {
            return Err("A InstanceId não corresponde à operação registrada.".into());
        }
        if current
            .session_id
            .as_deref()
            .is_some_and(|existing| existing != session_id)
        {
            return Err("A operação já está associada a outra sessão.".into());
        }
        let operation = operations
            .get_mut(operation_id)
            .ok_or("A operação não existe no coordenador nativo.")?;
        operation.session_id = Some(session_id.to_string());
        let updated = operation.clone();
        drop(operations);
        self.persist_orchestrator_operation(&updated)?;
        Ok(updated)
    }

    pub(crate) fn associate_request(
        &self,
        operation_id: &str,
        instance_id: &str,
        request_id: &str,
    ) -> Result<TaskOperation, String> {
        if !valid_token(request_id, 256) {
            return Err("O RequestId informado é inválido.".into());
        }
        self.update(operation_id, instance_id, |operation| {
            if operation
                .request_id
                .as_deref()
                .is_some_and(|existing| existing != request_id)
            {
                return Err("O RequestId não corresponde a esta operação.".into());
            }
            operation.request_id = Some(request_id.to_string());
            Ok(())
        })
    }

    pub(crate) fn set_status(
        &self,
        operation_id: &str,
        instance_id: &str,
        request_id: Option<&str>,
        status: OperationStatus,
        error: Option<String>,
        assistant_message_id: Option<String>,
        confirmed_terminal: bool,
        monitoring_ready: Option<bool>,
    ) -> Result<TaskOperation, String> {
        self.update(operation_id, instance_id, |operation| {
            if request_id.is_some_and(|request_id| operation.request_id.as_deref() != Some(request_id)) {
                return Err("A atualização atrasada não corresponde ao RequestId desta operação.".into());
            }
            if status.is_terminal() && !confirmed_terminal {
                return Err("Um estado terminal exige confirmação do resultado no OpenCode.".into());
            }
            if status == OperationStatus::Completed
                && (request_id.is_none() || operation.request_id.is_none())
            {
                return Err("A conclusão exige o RequestId correlacionado desta operação.".into());
            }
            if operation.status.is_terminal() {
                if operation.status == status {
                    return Ok(());
                }
                return Err("O resultado terminal da operação já está confirmado e é imutável.".into());
            }
            if matches!(operation.status, OperationStatus::Unconfirmed | OperationStatus::Cancelling)
                && matches!(status, OperationStatus::Preparing | OperationStatus::Running)
            {
                return Err("Uma atualização atrasada não pode reativar ou substituir um estado não confirmado/cancelando.".into());
            }
            if operation.status == OperationStatus::Running && status == OperationStatus::Preparing {
                return Err("Uma atualização atrasada não pode devolver a operação ao preparo.".into());
            }
            operation.status = status;
            if let Some(monitoring_ready) = monitoring_ready {
                operation.monitoring_ready = monitoring_ready;
            }
            operation.error = error;
            if status.is_terminal() {
                operation.finished_at = Some(now_millis());
                operation.result = Some(TaskOperationResult { assistant_message_id, outcome: status });
            } else {
                operation.finished_at = None;
                operation.result = None;
            }
            Ok(())
        })
    }

    pub(crate) fn confirm_response(
        &self,
        operation_id: &str,
        instance_id: &str,
        directory: &str,
        session_id: &str,
        request_id: &str,
        assistant_message_id: Option<String>,
    ) -> Result<TaskOperation, String> {
        if !valid_token(request_id, 256) {
            return Err("A resposta final não informou um RequestId válido.".into());
        }
        self.update(operation_id, instance_id, |operation| {
            if !same_directory(&operation.directory, directory)
                || operation.session_id.as_deref() != Some(session_id)
                || operation
                    .request_id
                    .as_deref()
                    .is_some_and(|current| current != request_id)
            {
                return Err("A resposta final pertence a outra sessão ou RequestId.".into());
            }
            if operation.status.is_terminal() && operation.status != OperationStatus::Completed {
                return Err(
                    "A resposta não pode substituir outro resultado terminal já confirmado.".into(),
                );
            }
            operation.request_id = Some(request_id.to_string());
            operation.status = OperationStatus::Completed;
            operation.finished_at = Some(now_millis());
            operation.error = None;
            operation.result = Some(TaskOperationResult {
                assistant_message_id,
                outcome: OperationStatus::Completed,
            });
            Ok(())
        })
    }

    pub(crate) fn reconcile_confirmed_history_response(
        &self,
        operation_id: &str,
        instance_id: &str,
        directory: &str,
        session_id: &str,
        request_id: &str,
        assistant_message_id: &str,
    ) -> Result<TaskOperation, String> {
        if !valid_token(request_id, 256) || !valid_token(assistant_message_id, 256) {
            return Err("A evidência de resposta OpenCode não possui IDs válidos.".into());
        }
        self.update(operation_id, instance_id, |operation| {
            if !same_directory(&operation.directory, directory)
                || operation.session_id.as_deref() != Some(session_id)
                || operation.request_id.as_deref() != Some(request_id)
            {
                return Err("A resposta reconciliada pertence a outra sessão, worktree ou RequestId.".into());
            }
            if !matches!(operation.status, OperationStatus::Failed | OperationStatus::Unconfirmed | OperationStatus::Completed) {
                return Err("A operação não está em um estado reconciliável.".into());
            }
            operation.status = OperationStatus::Completed;
            operation.finished_at = Some(now_millis());
            operation.error = None;
            operation.result = Some(TaskOperationResult {
                assistant_message_id: Some(assistant_message_id.to_string()),
                outcome: OperationStatus::Completed,
            });
            Ok(())
        })
    }

    pub(crate) fn observe_event(
        &self,
        directory: &str,
        session_id: &str,
        request_id: Option<&str>,
        event_type: &str,
        activity_status: Option<&str>,
        event_timestamp: Option<u64>,
        detail: Option<String>,
        progress: Option<serde_json::Value>,
    ) -> Option<TaskOperation> {
        let mut operations = self.operations.lock().ok()?;
        let operation = operations
            .values_mut()
            .filter(|operation| {
                operation.status.is_active()
                    && operation.session_id.as_deref() == Some(session_id)
                    && same_directory(&operation.directory, directory)
            })
            .max_by_key(|operation| (operation.started_at, operation.operation_id.clone()))?;
        if event_timestamp.is_some_and(|timestamp| {
            timestamp < operation.started_at
                || operation
                    .last_event_timestamp
                    .is_some_and(|last| timestamp < last)
        }) {
            return None;
        }
        let terminal_event = matches!(
            event_type,
            "session.error" | "session.idle" | "session.status.completed"
        );
        if let Some(request_id) = request_id {
            if operation.request_id.as_deref() != Some(request_id) {
                if operation.request_id.is_some() || !terminal_event {
                    return None;
                }
                operation.status = OperationStatus::Unconfirmed;
                operation.error = Some(
                    "O evento terminal não corresponde a um RequestId associado à operação.".into(),
                );
                operation.last_event_timestamp = event_timestamp;
                return Some(operation.clone());
            }
        } else if terminal_event {
            operation.status = OperationStatus::Unconfirmed;
            operation.error =
                Some("O evento terminal não identificou o RequestId da operação.".into());
            operation.last_event_timestamp = event_timestamp;
            return Some(operation.clone());
        } else if !matches!(event_type, "transport.connected" | "transport.reconnecting") {
            return None;
        }
        if event_timestamp.is_some() {
            operation.last_event_timestamp = event_timestamp;
        }
        let progress_is_correlated = progress
            .as_ref()
            .and_then(|snapshot| snapshot.get("requestId"))
            .and_then(serde_json::Value::as_str)
            .is_some_and(|request_id| operation.request_id.as_deref() == Some(request_id));
        if progress_is_correlated {
            operation.progress = progress;
        }
        match event_type {
            "transport.connected" => operation.monitoring_ready = true,
            "transport.reconnecting" => operation.monitoring_ready = false,
            "session.next.text.started"
                if !matches!(
                    operation.status,
                    OperationStatus::Unconfirmed | OperationStatus::Cancelling
                ) =>
            {
                operation.status = OperationStatus::Running
            }
            "session.error" => {
                if request_id.is_some() && operation.request_id.as_deref() == request_id {
                    let status = match activity_status {
                        Some("cancelled") => OperationStatus::Cancelled,
                        Some("interrupted") => OperationStatus::Interrupted,
                        _ => OperationStatus::Failed,
                    };
                    operation.status = status;
                    operation.finished_at = Some(now_millis());
                    operation.error = if status == OperationStatus::Cancelled {
                        None
                    } else {
                        detail
                    };
                    operation.result = Some(TaskOperationResult {
                        assistant_message_id: None,
                        outcome: status,
                    });
                } else {
                    operation.status = OperationStatus::Unconfirmed;
                    operation.error =
                        Some("O erro SSE não foi correlacionado ao RequestId da operação.".into());
                }
            }
            "session.idle" | "session.status.completed" => {
                operation.status = OperationStatus::Unconfirmed;
                operation.error = Some("A sessão ficou inativa; o resultado terminal deve ser reconciliado com o histórico.".into());
            }
            _ => {}
        }
        Some(operation.clone())
    }

    pub(crate) fn has_active_operation(&self, directory: &str, session_id: &str) -> bool {
        self.operations.lock().ok().is_some_and(|operations| {
            operations.values().any(|operation| {
                operation.status.is_active()
                    && operation.session_id.as_deref() == Some(session_id)
                    && same_directory(&operation.directory, directory)
            })
        })
    }

    fn update(
        &self,
        operation_id: &str,
        instance_id: &str,
        change: impl FnOnce(&mut TaskOperation) -> Result<(), String>,
    ) -> Result<TaskOperation, String> {
        let mut operations = self
            .operations
            .lock()
            .map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        let operation = operations
            .get_mut(operation_id)
            .ok_or("A operação não existe no coordenador nativo.")?;
        if operation.instance_id != instance_id {
            return Err("A InstanceId não corresponde à operação registrada.".into());
        }
        change(operation)?;
        let updated = operation.clone();
        drop(operations);
        self.persist_orchestrator_operation(&updated)?;
        Ok(updated)
    }
}

fn orchestrator_run_key(project_id: &str, worktree_id: &str, run_id: &str) -> String {
    format!("{project_id}\u{0}{worktree_id}\u{0}{run_id}")
}

fn status_name(status: OperationStatus) -> &'static str {
    match status {
        OperationStatus::Preparing => "preparing",
        OperationStatus::Running => "running",
        OperationStatus::Unconfirmed => "unconfirmed",
        OperationStatus::Cancelling => "cancelling",
        OperationStatus::Completed => "completed",
        OperationStatus::Failed => "failed",
        OperationStatus::Interrupted => "interrupted",
        OperationStatus::Cancelled => "cancelled",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn operation(operation_id: &str) -> BeginOperationInput {
        BeginOperationInput {
            operation_id: operation_id.into(),
            instance_id: "instance-a".into(),
            kind: "chat".into(),
            request_id: Some("request-a".into()),
            project_id: Some("project-a".into()),
            worktree_id: Some("worktree-a".into()),
            session_id: Some("ses-a".into()),
            instance: "project".into(),
            directory: "C:\\projects\\a".into(),
            provider_id: None,
            model_id: None,
            variant: None,
            agent_id: None,
            orchestrator_context: None,
        }
    }

    #[test]
    fn supports_six_isolated_worktrees_and_rejects_a_seventh_active_operation() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(6);
        for index in 0..6 {
            let mut input = operation(&format!("operation-{index}"));
            input.project_id = Some(format!("project-{index}"));
            input.worktree_id = Some(format!("worktree-{index}"));
            input.session_id = Some(format!("ses-{index}"));
            input.directory = format!("C:\\projects\\{index}");
            coordinator.begin(input).unwrap();
        }
        assert_eq!(coordinator.snapshot().unwrap().active_operations.len(), 6);

        let mut seventh = operation("operation-6");
        seventh.project_id = Some("project-6".into());
        seventh.worktree_id = Some("worktree-6".into());
        seventh.session_id = Some("ses-6".into());
        seventh.directory = "C:\\projects\\6".into();
        assert!(coordinator
            .begin(seventh)
            .unwrap_err()
            .contains("limite de 6"));
    }

    #[test]
    fn stores_valid_orchestrator_context_and_rejects_invalid_metadata() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let storage = std::env::temp_dir().join(format!(
            "normandy-task-coordinator-orchestrator-{}-{}",
            std::process::id(),
            now_millis()
        ));
        coordinator
            .configure_orchestrator_storage(storage.clone(), "com.normandy.desktop.test")
            .expect("configure isolated orchestrator persistence");
        coordinator
            .begin_orchestrator_run(super::super::orchestrator_run_store::BeginOrchestratorRunInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-qa-1".into(),
                executor_session_id: "ses-a".into(),
                supervisor_session_id: "ses-supervisor".into(),
                executor_agent_id: "build".into(),
                executor_model: super::super::orchestrator_run_store::OrchestratorRunModel {
                    provider_id: "provider-a".into(),
                    model_id: "executor-model".into(),
                    variant: None,
                },
                supervisor_model: super::super::orchestrator_run_store::OrchestratorRunModel {
                    provider_id: "provider-a".into(),
                    model_id: "supervisor-model".into(),
                    variant: None,
                },
                stages: vec![super::super::orchestrator_run_store::OrchestratorRunStage {
                    stage_id: "s1_feedback_cycle".into(),
                    title: "QA stage".into(),
                    status: "pending".into(),
                }],
            })
            .expect("begin isolated orchestrator run");
        let context = OrchestratorOperationContext {
            run_id: "run-qa-1".into(),
            stage_id: "s1_feedback_cycle".into(),
            role: "executor".into(),
            phase: "executorExecution".into(),
        };
        let mut input = operation("operation-correlated");
        input.agent_id = Some("build".into());
        input.provider_id = Some("provider-a".into());
        input.model_id = Some("executor-model".into());
        input.orchestrator_context = Some(context.clone());
        let started = coordinator.begin(input).expect("accept valid Orchestrator context");

        assert_eq!(started.orchestrator_context, Some(context.clone()));
        assert_eq!(coordinator.snapshot().unwrap().operations[0].orchestrator_context, Some(context));

        let mut invalid = operation("operation-invalid-correlation");
        invalid.orchestrator_context = Some(OrchestratorOperationContext {
            run_id: "run-qa-2".into(),
            stage_id: "../outside".into(),
            role: "executor".into(),
            phase: "executorExecution".into(),
        });
        assert!(coordinator.begin(invalid).unwrap_err().contains("identificador da operação é inválido"));
        std::fs::remove_dir_all(storage).expect("remove isolated orchestrator persistence");
    }

    #[test]
    fn allows_two_independent_worktrees_and_preserves_context() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let first = coordinator.begin(operation("operation-a")).unwrap();
        assert_eq!(first.project_id.as_deref(), Some("project-a"));
        assert_eq!(first.worktree_id.as_deref(), Some("worktree-a"));

        let mut second_input = operation("operation-b");
        second_input.project_id = Some("project-b".into());
        second_input.worktree_id = Some("worktree-b".into());
        second_input.session_id = Some("ses-b".into());
        second_input.directory = "C:\\projects\\b".into();
        let second = coordinator.begin(second_input).unwrap();
        assert_eq!(second.project_id.as_deref(), Some("project-b"));
        assert_eq!(coordinator.snapshot().unwrap().active_operations.len(), 2);

        let mut third_input = operation("operation-c");
        third_input.project_id = Some("project-c".into());
        third_input.worktree_id = Some("worktree-c".into());
        third_input.session_id = Some("ses-c".into());
        third_input.directory = "C:\\projects\\c".into();
        assert!(coordinator
            .begin(third_input)
            .unwrap_err()
            .contains("limite de 2"));
    }

    #[test]
    fn blocks_the_same_worktree_but_isolates_equal_session_ids_across_worktrees() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        coordinator.begin(operation("operation-a")).unwrap();
        assert_eq!(coordinator.operation_request_id("operation-a").unwrap().as_deref(), Some("request-a"));

        let mut same_worktree = operation("operation-b");
        same_worktree.session_id = Some("ses-b".into());
        assert!(coordinator
            .begin(same_worktree)
            .unwrap_err()
            .contains("mesma worktree"));

        let mut same_session = operation("operation-c");
        same_session.project_id = Some("project-b".into());
        same_session.worktree_id = Some("worktree-b".into());
        same_session.session_id = Some("ses-a".into());
        same_session.directory = "C:\\projects\\b".into();
        assert!(coordinator.begin(same_session).is_ok());
    }

    #[test]
    fn allows_concurrent_operations_in_two_tabs_of_the_same_project() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let first = coordinator.begin(operation("operation-a")).unwrap();
        let mut second_input = operation("operation-b");
        second_input.worktree_id = Some("worktree-b".into());
        second_input.session_id = Some("ses-b".into());
        second_input.directory = "C:\\projects\\a-feature".into();
        let second = coordinator.begin(second_input).unwrap();

        assert_eq!(first.project_id, second.project_id);
        assert_ne!(first.worktree_id, second.worktree_id);
        assert_eq!(coordinator.snapshot().unwrap().active_operations.len(), 2);
    }

    #[test]
    fn honors_a_configured_single_operation_limit() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(1);
        coordinator.begin(operation("operation-a")).unwrap();

        let mut second = operation("operation-b");
        second.project_id = Some("project-b".into());
        second.worktree_id = Some("worktree-b".into());
        second.session_id = Some("ses-b".into());
        second.directory = "C:\\projects\\b".into();
        assert!(coordinator
            .begin(second)
            .unwrap_err()
            .contains("limite de 1"));
    }

    #[test]
    fn attaches_equal_session_ids_independently_per_worktree() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let mut first = operation("operation-a");
        first.session_id = None;
        coordinator.begin(first).unwrap();

        let mut second = operation("operation-b");
        second.project_id = Some("project-b".into());
        second.worktree_id = Some("worktree-b".into());
        second.session_id = None;
        second.directory = "C:\\projects\\b".into();
        coordinator.begin(second).unwrap();

        coordinator
            .attach_session("operation-a", "instance-a", "ses-shared")
            .unwrap();
        assert!(coordinator
            .attach_session("operation-b", "instance-a", "ses-shared")
            .is_ok());
    }

    #[test]
    fn rejects_stale_request_updates_and_unknown_terminal_results() {
        let coordinator = TaskCoordinator::default();
        coordinator.begin(operation("operation-a")).unwrap();
        assert!(coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-old"),
                OperationStatus::Completed,
                None,
                None,
                true,
                None,
            )
            .is_err());
        assert!(coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-a"),
                OperationStatus::Completed,
                None,
                None,
                false,
                None,
            )
            .is_err());
        let unconfirmed = coordinator
            .set_status(
                "operation-a",
                "instance-a",
                None,
                OperationStatus::Unconfirmed,
                Some("unknown".into()),
                None,
                false,
                None,
            )
            .unwrap();
        assert_eq!(unconfirmed.status, OperationStatus::Unconfirmed);
        let complete = coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-a"),
                OperationStatus::Completed,
                None,
                Some("assistant-a".into()),
                true,
                None,
            )
            .unwrap();
        assert_eq!(
            complete.result.unwrap().assistant_message_id.as_deref(),
            Some("assistant-a")
        );
        coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-a"),
                OperationStatus::Completed,
                Some("late stale error".into()),
                None,
                true,
                None,
            )
            .unwrap();
        let unchanged = coordinator.snapshot().unwrap().operations.remove(0);
        assert_eq!(unchanged.status, OperationStatus::Completed);
        assert_eq!(unchanged.error, None);
        assert_eq!(
            unchanged.result.unwrap().assistant_message_id.as_deref(),
            Some("assistant-a")
        );
        assert!(coordinator
            .observe_event(
                "C:\\projects\\a",
                "ses-a",
                Some("request-a"),
                "session.error",
                Some("failed"),
                Some(now_millis() + 1),
                Some("late terminal SSE failure".into()),
                None,
            )
            .is_none());
        assert_eq!(
            coordinator.snapshot().unwrap().operations[0].status,
            OperationStatus::Completed
        );
    }

    #[test]
    fn reconciles_a_failed_transport_only_with_the_same_completed_history_response() {
        let coordinator = TaskCoordinator::default();
        let mut input = operation("operation-recover");
        input.provider_id = Some("openai".into());
        input.model_id = Some("gpt-6-luna".into());
        coordinator.begin(input).unwrap();
        coordinator.set_status(
            "operation-recover", "instance-a", Some("request-a"), OperationStatus::Failed,
            Some("transport failed after request".into()), None, true, None,
        ).expect("record failed transport result");

        assert!(coordinator.reconcile_confirmed_history_response(
            "operation-recover", "instance-a", "C:\\projects\\other", "ses-a", "request-a", "assistant-a",
        ).is_err(), "a different worktree must not be reconciled");
        assert!(coordinator.reconcile_confirmed_history_response(
            "operation-recover", "instance-a", "C:\\projects\\a", "ses-a", "request-other", "assistant-a",
        ).is_err(), "a different request id must not be reconciled");
        let recovered = coordinator.reconcile_confirmed_history_response(
            "operation-recover", "instance-a", "\\\\?\\C:\\projects\\a", "ses-a", "request-a", "assistant-a",
        ).expect("reconcile exact OpenCode history evidence");
        assert_eq!(recovered.status, OperationStatus::Completed);
        assert_eq!(recovered.result.unwrap().assistant_message_id.as_deref(), Some("assistant-a"));
    }

    #[test]
    fn shared_idle_events_never_invent_success_and_directory_isolation_holds() {
        let coordinator = TaskCoordinator::default();
        coordinator.begin(operation("operation-a")).unwrap();
        assert!(coordinator
            .observe_event(
                "C:\\projects\\b",
                "ses-a",
                Some("request-a"),
                "session.idle",
                None,
                None,
                None,
                None
            )
            .is_none());
        let event = coordinator
            .observe_event(
                "c:\\projects\\a",
                "ses-a",
                Some("request-a"),
                "session.idle",
                None,
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(event.status, OperationStatus::Unconfirmed);
        assert!(event.result.is_none());
    }

    #[test]
    fn an_event_without_a_timestamp_cannot_claim_an_unassociated_request() {
        let coordinator = TaskCoordinator::default();
        let mut input = operation("operation-a");
        input.request_id = None;
        coordinator.begin(input).unwrap();
        assert!(coordinator
            .observe_event(
                "C:\\projects\\a",
                "ses-a",
                Some("request-a"),
                "session.next.text.started",
                None,
                None,
                None,
                None,
            )
            .is_none());
        assert_eq!(
            coordinator
                .snapshot()
                .unwrap()
                .active_operation
                .unwrap()
                .request_id,
            None
        );
    }

    #[test]
    fn an_unassociated_terminal_request_id_is_unconfirmed_not_adopted_from_its_timestamp() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let mut input = operation("operation-a");
        input.request_id = None;
        coordinator.begin(input).unwrap();

        let event = coordinator
            .observe_event(
                "C:\\projects\\a",
                "ses-a",
                Some("request-from-another-turn"),
                "session.error",
                Some("failed"),
                Some(now_millis() + 1),
                Some("late event".into()),
                None,
            )
            .unwrap();

        assert_eq!(event.status, OperationStatus::Unconfirmed);
        assert_eq!(event.request_id, None);
        assert!(event.error.unwrap().contains("não corresponde"));
    }

    #[test]
    fn an_old_request_error_does_not_fail_a_newer_request_in_the_same_session() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let mut input = operation("operation-a");
        input.request_id = None;
        coordinator.begin(input).unwrap();
        coordinator
            .associate_request("operation-a", "instance-a", "request-current")
            .unwrap();

        assert!(coordinator
            .observe_event(
                "C:\\projects\\a",
                "ses-a",
                Some("request-old"),
                "session.error",
                Some("failed"),
                Some(now_millis() + 1),
                Some("old failure".into()),
                None,
            )
            .is_none());
        assert_eq!(
            coordinator
                .snapshot()
                .unwrap()
                .active_operation
                .unwrap()
                .status,
            OperationStatus::Preparing
        );
    }

    #[test]
    fn an_out_of_order_terminal_event_cannot_replace_a_newer_event_for_the_same_request() {
        let coordinator = TaskCoordinator::with_max_concurrent_operations(2);
        let operation = coordinator.begin(operation("operation-a")).unwrap();
        coordinator
            .associate_request("operation-a", "instance-a", "request-a")
            .unwrap();
        let started_at = operation.started_at;
        assert_eq!(
            coordinator
                .observe_event(
                    "C:\\projects\\a",
                    "ses-a",
                    Some("request-a"),
                    "session.next.text.started",
                    None,
                    Some(started_at + 20),
                    None,
                    None,
                )
                .unwrap()
                .status,
            OperationStatus::Running
        );

        assert!(coordinator
            .observe_event(
                "C:\\projects\\a",
                "ses-a",
                Some("request-a"),
                "session.error",
                Some("failed"),
                Some(started_at + 10),
                Some("out-of-order error".into()),
                None,
            )
            .is_none());
        let snapshot = coordinator.snapshot().unwrap();
        assert_eq!(
            snapshot.active_operation.unwrap().status,
            OperationStatus::Running
        );
    }

    #[test]
    fn final_response_requires_exact_operation_instance_directory_session_and_request() {
        let coordinator = TaskCoordinator::default();
        coordinator.begin(operation("operation-a")).unwrap();
        assert!(coordinator
            .confirm_response(
                "operation-a",
                "instance-a",
                "C:\\projects\\b",
                "ses-a",
                "request-a",
                Some("assistant-a".into()),
            )
            .is_err());
        assert!(coordinator
            .confirm_response(
                "operation-a",
                "instance-b",
                "C:\\projects\\a",
                "ses-a",
                "request-a",
                Some("assistant-a".into()),
            )
            .is_err());
        assert!(coordinator
            .confirm_response(
                "operation-a",
                "instance-a",
                "C:\\projects\\a",
                "ses-other",
                "request-a",
                Some("assistant-a".into()),
            )
            .is_err());
        assert!(coordinator
            .confirm_response(
                "operation-a",
                "instance-a",
                "C:\\projects\\a",
                "ses-a",
                "request-other",
                Some("assistant-a".into()),
            )
            .is_err());
        let confirmed = coordinator
            .confirm_response(
                "operation-a",
                "instance-a",
                "c:\\projects\\a",
                "ses-a",
                "request-a",
                Some("assistant-a".into()),
            )
            .unwrap();
        assert_eq!(confirmed.status, OperationStatus::Completed);
    }

    #[test]
    fn final_response_accepts_equivalent_extended_windows_directory_prefixes() {
        let coordinator = TaskCoordinator::default();
        coordinator.begin(operation("operation-a")).unwrap();

        let confirmed = coordinator
            .confirm_response(
                "operation-a",
                "instance-a",
                "\\\\?\\C:\\projects\\a\\",
                "ses-a",
                "request-a",
                Some("assistant-a".into()),
            )
            .unwrap();

        assert_eq!(confirmed.status, OperationStatus::Completed);
        assert!(same_directory(
            "\\\\?\\UNC\\server\\share\\project",
            "\\\\server\\share\\project"
        ));
        assert!(!same_directory("\\\\?\\C:\\projects\\a", "C:\\projects\\b"));
    }

    #[test]
    fn keeps_a_deferred_watcher_owned_until_a_confirmed_terminal_result() {
        let coordinator = TaskCoordinator::default();
        coordinator.begin(operation("operation-a")).unwrap();
        assert!(coordinator.has_active_operation("c:\\projects\\a", "ses-a"));
        coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-a"),
                OperationStatus::Unconfirmed,
                Some("history is not conclusive".into()),
                None,
                false,
                None,
            )
            .unwrap();
        assert!(coordinator.has_active_operation("c:\\projects\\a", "ses-a"));
        coordinator
            .set_status(
                "operation-a",
                "instance-a",
                Some("request-a"),
                OperationStatus::Completed,
                None,
                Some("assistant-a".into()),
                true,
                None,
            )
            .unwrap();
        assert!(!coordinator.has_active_operation("c:\\projects\\a", "ses-a"));
        assert!(coordinator.begin(operation("operation-b")).is_ok());
    }
}
