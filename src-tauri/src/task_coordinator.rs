use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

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
}

#[derive(Clone, Default)]
pub(crate) struct TaskCoordinator {
    operations: Arc<Mutex<HashMap<String, TaskOperation>>>,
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
    left.replace('/', "\\")
        .trim_end_matches('\\')
        .eq_ignore_ascii_case(right.replace('/', "\\").trim_end_matches('\\'))
}

impl TaskCoordinator {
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
        if let Some(active) = operations
            .values()
            .find(|operation| operation.status.is_active())
        {
            return Err(format!(
                "A operação {} ainda está ativa ({}); nenhuma nova execução foi iniciada.",
                active.operation_id,
                status_name(active.status)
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
        Ok(operation)
    }

    pub(crate) fn snapshot(&self) -> Result<TaskOperationSnapshot, String> {
        let operations = self
            .operations
            .lock()
            .map_err(|_| "O coordenador de operações está indisponível.".to_string())?;
        let mut list = operations.values().cloned().collect::<Vec<_>>();
        list.sort_by_key(|operation| operation.started_at);
        let active_operation = list
            .iter()
            .rev()
            .find(|operation| operation.status.is_active())
            .cloned();
        Ok(TaskOperationSnapshot {
            active_operation,
            operations: list,
        })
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
        self.update(operation_id, instance_id, |operation| {
            if operation
                .session_id
                .as_deref()
                .is_some_and(|existing| existing != session_id)
            {
                return Err("A operação já está associada a outra sessão.".into());
            }
            operation.session_id = Some(session_id.to_string());
            Ok(())
        })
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
            .max_by_key(|operation| operation.started_at)?;
        if event_timestamp.is_some_and(|timestamp| {
            timestamp < operation.started_at
                || operation
                    .last_event_timestamp
                    .is_some_and(|last| timestamp < last)
        }) {
            return None;
        }
        if let Some(request_id) = request_id {
            if operation
                .request_id
                .as_deref()
                .is_some_and(|expected| expected != request_id)
            {
                return None;
            }
            if operation.request_id.is_none() {
                let Some(event_timestamp) = event_timestamp else {
                    return None;
                };
                if event_timestamp < operation.started_at {
                    return None;
                }
                operation.request_id = Some(request_id.to_string());
            }
        }
        if event_timestamp.is_some() {
            operation.last_event_timestamp = event_timestamp;
        }
        if progress.is_some() {
            operation.progress = progress;
        }
        match event_type {
            "transport.connected" => operation.monitoring_ready = true,
            "transport.reconnecting" => operation.monitoring_ready = false,
            "session.next.text.started" => operation.status = OperationStatus::Running,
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
        Ok(operation.clone())
    }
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
        }
    }

    #[test]
    fn enforces_one_global_active_operation_and_preserves_context() {
        let coordinator = TaskCoordinator::default();
        let first = coordinator.begin(operation("operation-a")).unwrap();
        assert_eq!(first.project_id.as_deref(), Some("project-a"));
        assert_eq!(first.worktree_id.as_deref(), Some("worktree-a"));
        assert!(coordinator.begin(operation("operation-b")).is_err());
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
