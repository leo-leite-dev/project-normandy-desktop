use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};
use zeroize::Zeroize;

pub(super) const MAX_MOBILE_PROMPT_BYTES: usize = 12 * 1024;
const MAX_CONTEXT_LABEL_BYTES: usize = 160;
const MAX_REQUEST_ERROR_BYTES: usize = 240;
const MAX_REQUEST_RECORDS: usize = 16;
const REQUEST_RECORD_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_MOBILE_MESSAGES_PER_MINUTE: usize = 60;
const MOBILE_MESSAGE_RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MobileConversationContextInput {
    pub instance: String,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub project_label: String,
    pub worktree_label: Option<String>,
    pub session_title: Option<String>,
    pub model_provider_id: Option<String>,
    pub model_id: Option<String>,
    pub model_variant: Option<String>,
    pub model_label: Option<String>,
    pub directory: String,
    pub connected: bool,
    pub sending: bool,
    pub target_ready: bool,
    pub provider_ready: bool,
    pub blocked_reason: Option<String>,
}

impl MobileConversationContextInput {
    pub(super) fn validate(self) -> Result<Self, String> {
        if self.instance != "project" && self.instance != "personal" {
            return Err("A origem da conversa móvel é inválida.".into());
        }
        if self.project_label.trim().is_empty()
            || !valid_label(&self.project_label)
            || !valid_optional_label(self.worktree_label.as_deref())
            || !valid_optional_label(self.session_title.as_deref())
            || !valid_optional_label(self.model_label.as_deref())
            || !valid_optional_label(self.blocked_reason.as_deref())
        {
            return Err("Os rótulos do contexto móvel são inválidos.".into());
        }
        if !valid_optional_identifier(self.project_id.as_deref())
            || !valid_optional_identifier(self.worktree_id.as_deref())
            || !valid_optional_identifier(self.session_id.as_deref())
            || !valid_optional_model(self.model_provider_id.as_deref())
            || !valid_optional_model(self.model_id.as_deref())
            || !valid_optional_model(self.model_variant.as_deref())
        {
            return Err("Um identificador do contexto móvel é inválido.".into());
        }
        if self.directory.len() > 32 * 1024 || self.directory.chars().any(char::is_control) {
            return Err("A localização interna do contexto móvel é inválida.".into());
        }
        match self.instance.as_str() {
            "project" if self.project_id.is_some() != self.worktree_id.is_some() => {
                Err("O projeto e a worktree ativos não correspondem.".into())
            }
            "personal" if self.project_id.is_some() || self.worktree_id.is_some() => {
                Err("O contexto pessoal não pode conter IDs de projeto ou worktree.".into())
            }
            "personal" if !self.directory.is_empty() => {
                Err("O contexto pessoal não pode conter um diretório de projeto.".into())
            }
            _ => Ok(self),
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MobileConversationContextSnapshot {
    pub context_revision: u64,
    pub instance: String,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub project_label: String,
    pub worktree_label: Option<String>,
    pub session_title: Option<String>,
    pub model_provider_id: Option<String>,
    pub model_id: Option<String>,
    pub model_variant: Option<String>,
    pub model_label: Option<String>,
    pub can_submit: bool,
    pub blocked_reason: Option<String>,
}

#[derive(Default)]
pub(super) struct MobileContextStore {
    revision: u64,
    input: Option<MobileConversationContextInput>,
}

impl MobileContextStore {
    pub(super) fn update(&mut self, input: MobileConversationContextInput) -> Result<u64, String> {
        let input = input.validate()?;
        if self.input.as_ref() != Some(&input) {
            self.revision = self
                .revision
                .checked_add(1)
                .ok_or_else(|| "A revisão do contexto móvel excedeu o limite local.".to_string())?;
            self.input = Some(input);
        }
        Ok(self.revision)
    }

    pub(super) fn snapshot(&self) -> Option<MobileConversationContextSnapshot> {
        let input = self.input.as_ref()?;
        let has_target = input.session_id.is_some()
            && (input.instance == "personal"
                || (input.project_id.is_some() && input.worktree_id.is_some()));
        let has_model = input.model_provider_id.is_some() && input.model_id.is_some();
        let can_submit = input.connected
            && !input.sending
            && input.target_ready
            && input.provider_ready
            && has_target
            && has_model;
        let blocked_reason = if can_submit {
            None
        } else {
            Some(input.blocked_reason.clone().unwrap_or_else(|| {
                if !input.connected {
                    "A conexão local com o OpenCode não está pronta.".into()
                } else if input.sending {
                    "Aguarde a operação ativa terminar antes de enviar outra mensagem.".into()
                } else if !has_target {
                    "Selecione um projeto e uma sessão ativa na Normandy Desktop.".into()
                } else if !has_model {
                    "Selecione explicitamente um modelo na Normandy Desktop.".into()
                } else {
                    "O provedor selecionado não está pronto para envio.".into()
                }
            }))
        };
        Some(MobileConversationContextSnapshot {
            context_revision: self.revision,
            instance: input.instance.clone(),
            project_id: input.project_id.clone(),
            worktree_id: input.worktree_id.clone(),
            session_id: input.session_id.clone(),
            project_label: input.project_label.clone(),
            worktree_label: input.worktree_label.clone(),
            session_title: input.session_title.clone(),
            model_provider_id: input.model_provider_id.clone(),
            model_id: input.model_id.clone(),
            model_variant: input.model_variant.clone(),
            model_label: input.model_label.clone(),
            can_submit,
            blocked_reason,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MobileSubmitPayload {
    pub request_id: String,
    pub context_revision: u64,
    pub text: String,
}

impl Drop for MobileSubmitPayload {
    fn drop(&mut self) {
        self.text.zeroize();
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MobileRequestStatus {
    Queued,
    Dispatched,
    Completed,
    NoResponse,
    Failed,
    Unconfirmed,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MobileRequestCompletion {
    Completed,
    Failed,
    NoResponse,
    Unconfirmed,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MobileRequestErrorCode {
    NoCredits,
    ProviderAuth,
    ModelMismatch,
    ContextChanged,
    OperationBusy,
    SessionBusy,
    ModelUnavailable,
    DesktopBlocked,
    GenerationFailed,
}

impl MobileRequestErrorCode {
    pub(super) fn public_message(self) -> &'static str {
        match self {
            Self::NoCredits => "O provedor informou falta de créditos ou cota. Confira o Desktop antes de tentar novamente.",
            Self::ProviderAuth => "O provedor recusou a autenticação. Confira o estado no Desktop antes de tentar novamente.",
            Self::ModelMismatch => "O OpenCode respondeu com um modelo diferente da seleção ativa. A resposta não foi marcada como concluída.",
            Self::ContextChanged => "O projeto, a sessão ou o modelo mudou. Atualize o destino no Desktop antes de tentar novamente.",
            Self::OperationBusy => "Há outra operação ativa na Normandy. Aguarde o término antes de tentar novamente.",
            Self::SessionBusy => "A sessão ainda está executando no OpenCode. Aguarde ou cancele no Desktop antes de tentar novamente.",
            Self::ModelUnavailable => "O modelo selecionado não está disponível ou conectado. Confira a seleção no Desktop.",
            Self::DesktopBlocked => "O Desktop bloqueou o envio. Confira a sessão, o modelo e a operação ativa antes de tentar novamente.",
            Self::GenerationFailed => "O OpenCode não concluiu a geração. Confira o erro detalhado no Desktop antes de tentar novamente.",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MobileRequestTargetIdentity {
    pub instance: String,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub model_provider_id: Option<String>,
    pub model_id: Option<String>,
    pub model_variant: Option<String>,
}

impl MobileRequestTargetIdentity {
    pub(super) fn validate(&self) -> Result<(), String> {
        if (self.instance != "project" && self.instance != "personal")
            || !valid_optional_identifier(self.project_id.as_deref())
            || !valid_optional_identifier(self.worktree_id.as_deref())
            || !valid_optional_model(self.model_provider_id.as_deref())
            || !valid_optional_model(self.model_id.as_deref())
            || !valid_optional_model(self.model_variant.as_deref())
            || self.session_id.as_deref().is_none_or(str::is_empty)
            || !valid_optional_identifier(self.session_id.as_deref())
            || self.model_provider_id.is_none()
            || self.model_id.is_none()
            || (self.instance == "project"
                && (self.project_id.is_none() || self.worktree_id.is_none()))
            || (self.instance == "personal"
                && (self.project_id.is_some() || self.worktree_id.is_some()))
        {
            return Err("O alvo do recibo móvel não é válido.".into());
        }
        Ok(())
    }

    fn from_snapshot(snapshot: &MobileConversationContextSnapshot) -> Self {
        Self {
            instance: snapshot.instance.clone(),
            project_id: snapshot.project_id.clone(),
            worktree_id: snapshot.worktree_id.clone(),
            session_id: snapshot.session_id.clone(),
            model_provider_id: snapshot.model_provider_id.clone(),
            model_id: snapshot.model_id.clone(),
            model_variant: snapshot.model_variant.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MobileRequestStatusResponse {
    pub request_id: String,
    pub status: MobileRequestStatus,
    pub error: Option<String>,
    pub context_revision: u64,
    pub target: MobileRequestTargetIdentity,
    pub open_code_request_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MobileMessageDispatch {
    pub request_id: String,
    pub context_revision: u64,
    pub text: String,
    pub target: MobileConversationContextSnapshot,
}

impl Drop for MobileMessageDispatch {
    fn drop(&mut self) {
        self.text.zeroize();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum MobileRequestError {
    BadRequest,
    PayloadTooLarge,
    StaleContext,
    ContextUnavailable,
    Busy,
    IdempotencyConflict,
    Capacity,
}

struct MobileRequestRecord {
    device_id: String,
    request_id: String,
    context_revision: u64,
    payload_digest: [u8; 32],
    status: MobileRequestStatus,
    error: Option<String>,
    text: Option<String>,
    target: MobileConversationContextSnapshot,
    open_code_request_id: Option<String>,
    created_at: Instant,
    updated_at: Instant,
}

impl Drop for MobileRequestRecord {
    fn drop(&mut self) {
        if let Some(text) = self.text.as_mut() {
            text.zeroize();
        }
    }
}

#[derive(Default)]
pub(super) struct MobileRequestStore {
    records: HashMap<String, MobileRequestRecord>,
    recent_submissions: HashMap<String, VecDeque<Instant>>,
}

impl MobileRequestStore {
    pub(super) fn submit(
        &mut self,
        device_id: &str,
        mut payload: MobileSubmitPayload,
        context: &MobileConversationContextSnapshot,
    ) -> Result<(MobileRequestStatusResponse, bool), MobileRequestError> {
        self.prune_expired();
        if !valid_request_id(&payload.request_id) {
            return Err(MobileRequestError::BadRequest);
        }
        if payload.text.len() > MAX_MOBILE_PROMPT_BYTES {
            return Err(MobileRequestError::PayloadTooLarge);
        }
        if payload.text.trim().is_empty() {
            return Err(MobileRequestError::BadRequest);
        }
        if payload.text.contains('\0') {
            return Err(MobileRequestError::BadRequest);
        }
        if payload.context_revision != context.context_revision {
            return Err(MobileRequestError::StaleContext);
        }
        if !context.can_submit {
            return Err(MobileRequestError::ContextUnavailable);
        }

        let request_id = payload.request_id.to_ascii_lowercase();
        let context_revision = payload.context_revision;
        let digest = request_digest(context_revision, payload.text.as_bytes());
        if let Some(existing) = self.records.get(&request_id) {
            if existing.device_id != device_id || existing.payload_digest != digest {
                return Err(MobileRequestError::IdempotencyConflict);
            }
            return Ok((existing.status_response(), false));
        }
        if self.records.values().any(|record| {
            matches!(
                record.status,
                MobileRequestStatus::Queued
                    | MobileRequestStatus::Dispatched
                    | MobileRequestStatus::Unconfirmed
            )
        }) {
            return Err(MobileRequestError::Busy);
        }
        let rate_limited = {
            let attempts = self
                .recent_submissions
                .entry(device_id.to_string())
                .or_default();
            attempts.retain(|attempt| attempt.elapsed() < MOBILE_MESSAGE_RATE_WINDOW);
            attempts.len() >= MAX_MOBILE_MESSAGES_PER_MINUTE
        };
        if rate_limited {
            return Err(MobileRequestError::Busy);
        }
        if self.records.len() >= MAX_REQUEST_RECORDS {
            self.remove_oldest_terminal();
            if self.records.len() >= MAX_REQUEST_RECORDS {
                return Err(MobileRequestError::Capacity);
            }
        }

        let text = std::mem::take(&mut payload.text);
        let now = Instant::now();
        let record = MobileRequestRecord {
            device_id: device_id.to_string(),
            request_id: request_id.clone(),
            context_revision,
            payload_digest: digest,
            status: MobileRequestStatus::Queued,
            error: None,
            text: Some(text),
            target: context.clone(),
            open_code_request_id: None,
            created_at: now,
            updated_at: now,
        };
        let response = record.status_response();
        self.records.insert(request_id, record);
        self.recent_submissions
            .entry(device_id.to_string())
            .or_default()
            .push_back(now);
        Ok((response, true))
    }

    pub(super) fn claim_next(&mut self) -> Option<MobileMessageDispatch> {
        self.prune_expired();
        let record = self
            .records
            .values_mut()
            .filter(|record| record.status == MobileRequestStatus::Queued)
            .min_by_key(|record| record.created_at)?;
        let Some(text) = record.text.take() else {
            record.status = MobileRequestStatus::Failed;
            record.error = Some("O rascunho não pôde ser entregue ao Desktop.".into());
            record.updated_at = Instant::now();
            return None;
        };
        record.status = MobileRequestStatus::Dispatched;
        record.updated_at = Instant::now();
        Some(MobileMessageDispatch {
            request_id: record.request_id.clone(),
            context_revision: record.context_revision,
            text,
            target: record.target.clone(),
        })
    }

    pub(super) fn complete(
        &mut self,
        request_id: &str,
        completion: MobileRequestCompletion,
        error_code: Option<MobileRequestErrorCode>,
        open_code_request_id: Option<&str>,
    ) -> bool {
        self.prune_expired();
        let request_id = request_id.to_ascii_lowercase();
        let Some(record) = self.records.get_mut(&request_id) else {
            return false;
        };
        if open_code_request_id
            .is_some_and(|id| id.is_empty() || id.len() > 256 || id.chars().any(char::is_control))
            || open_code_request_id.is_some_and(|id| {
                record
                    .open_code_request_id
                    .as_deref()
                    .is_some_and(|existing| existing != id)
            })
        {
            return false;
        }
        let (status, error) = match completion {
            MobileRequestCompletion::Completed => (MobileRequestStatus::Completed, None),
            MobileRequestCompletion::NoResponse => (
                MobileRequestStatus::NoResponse,
                Some("O OpenCode aceitou a mensagem, mas não retornou resposta textual. Use Tentar novamente apenas se desejar uma nova tentativa.".to_string()),
            ),
            MobileRequestCompletion::Failed => (
                MobileRequestStatus::Failed,
                Some(error_code.unwrap_or(MobileRequestErrorCode::GenerationFailed).public_message().to_string()),
            ),
            MobileRequestCompletion::Unconfirmed => (
                MobileRequestStatus::Unconfirmed,
                Some("O estado final não foi confirmado. Consulte o mesmo recibo; o prompt não será reenviado automaticamente.".to_string()),
            ),
        };
        if record.status == status
            && record.error == error
            && (open_code_request_id.is_none()
                || record.open_code_request_id.as_deref() == open_code_request_id)
        {
            return true;
        }
        if !matches!(
            record.status,
            MobileRequestStatus::Dispatched | MobileRequestStatus::Unconfirmed
        ) {
            return false;
        }
        if let Some(text) = record.text.as_mut() {
            text.zeroize();
        }
        record.text = None;
        record.status = status;
        record.error = error.map(|message| safe_error(&message));
        if open_code_request_id.is_some() {
            record.open_code_request_id = open_code_request_id.map(str::to_string);
        }
        record.updated_at = Instant::now();
        true
    }

    pub(super) fn status_for_device(
        &mut self,
        device_id: &str,
        request_id: &str,
    ) -> Option<MobileRequestStatusResponse> {
        self.prune_expired();
        let request_id = request_id.to_ascii_lowercase();
        self.records
            .get(&request_id)
            .filter(|record| record.device_id == device_id)
            .map(MobileRequestRecord::status_response)
    }

    pub(super) fn status_for_target(
        &mut self,
        request_id: &str,
        target: &MobileRequestTargetIdentity,
    ) -> Option<MobileRequestStatusResponse> {
        self.prune_expired();
        let request_id = request_id.to_ascii_lowercase();
        self.records.get(&request_id).and_then(|record| {
            (MobileRequestTargetIdentity::from_snapshot(&record.target) == *target)
                .then(|| record.status_response())
        })
    }

    pub(super) fn has_unresolved_submission(&mut self) -> bool {
        self.prune_expired();
        self.records.values().any(|record| {
            matches!(
                record.status,
                MobileRequestStatus::Queued
                    | MobileRequestStatus::Dispatched
                    | MobileRequestStatus::Unconfirmed
            )
        })
    }

    fn prune_expired(&mut self) {
        let now = Instant::now();
        self.records.retain(|_, record| {
            if now.duration_since(record.created_at) > REQUEST_RECORD_TTL
                && matches!(
                    record.status,
                    MobileRequestStatus::Queued | MobileRequestStatus::Dispatched
                )
            {
                if let Some(text) = record.text.as_mut() {
                    text.zeroize();
                }
                record.text = None;
                record.status = MobileRequestStatus::Unconfirmed;
                record.error = Some(
                    "O estado do envio não foi confirmado; não reenviamos automaticamente.".into(),
                );
                record.updated_at = now;
            }
            record.status == MobileRequestStatus::Unconfirmed
                || now.duration_since(record.updated_at) <= REQUEST_RECORD_TTL
        });
    }

    fn remove_oldest_terminal(&mut self) {
        let oldest = self
            .records
            .values()
            .filter(|record| {
                matches!(
                    record.status,
                    MobileRequestStatus::Completed
                        | MobileRequestStatus::NoResponse
                        | MobileRequestStatus::Failed
                )
            })
            .min_by_key(|record| record.updated_at)
            .map(|record| record.request_id.clone());
        if let Some(request_id) = oldest {
            self.records.remove(&request_id);
        }
    }
}

impl MobileRequestRecord {
    fn status_response(&self) -> MobileRequestStatusResponse {
        MobileRequestStatusResponse {
            request_id: self.request_id.clone(),
            status: self.status,
            error: self.error.clone(),
            context_revision: self.context_revision,
            target: MobileRequestTargetIdentity::from_snapshot(&self.target),
            open_code_request_id: self.open_code_request_id.clone(),
        }
    }
}

pub(super) fn valid_request_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn valid_optional_identifier(value: Option<&str>) -> bool {
    value.is_none_or(valid_identifier)
}

fn valid_label(value: &str) -> bool {
    !value.trim().is_empty()
        && value.len() <= MAX_CONTEXT_LABEL_BYTES
        && !value.chars().any(char::is_control)
}

fn valid_optional_label(value: Option<&str>) -> bool {
    value.is_none_or(|value| {
        value.len() <= MAX_CONTEXT_LABEL_BYTES && !value.chars().any(char::is_control)
    })
}

fn valid_optional_model(value: Option<&str>) -> bool {
    value.is_none_or(|value| {
        !value.trim().is_empty()
            && value.len() <= MAX_CONTEXT_LABEL_BYTES
            && !value.chars().any(char::is_control)
    })
}

fn request_digest(context_revision: u64, text: &[u8]) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(context_revision.to_be_bytes());
    digest.update(text);
    digest.finalize().into()
}

fn safe_error(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_REQUEST_ERROR_BYTES)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready_context(revision: u64) -> MobileConversationContextSnapshot {
        MobileConversationContextSnapshot {
            context_revision: revision,
            instance: "project".into(),
            project_id: Some("11111111-1111-4111-8111-111111111111".into()),
            worktree_id: Some("22222222-2222-4222-8222-222222222222".into()),
            session_id: Some("ses_test_01".into()),
            project_label: "Projeto de teste".into(),
            worktree_label: Some("main".into()),
            session_title: Some("Sessão ativa".into()),
            model_provider_id: Some("test-provider".into()),
            model_id: Some("test-model".into()),
            model_variant: None,
            model_label: Some("test-provider/test-model".into()),
            can_submit: true,
            blocked_reason: None,
        }
    }

    fn payload(request_id: &str, revision: u64, text: &str) -> MobileSubmitPayload {
        MobileSubmitPayload {
            request_id: request_id.into(),
            context_revision: revision,
            text: text.into(),
        }
    }

    #[test]
    fn request_queue_is_context_bound_idempotent_and_device_scoped() {
        let context = ready_context(7);
        let mut store = MobileRequestStore::default();
        let request_id = "b3df25a0-fc30-4f77-a9ad-a19629f0cae2";

        let (queued, inserted) = store
            .submit(
                "DEVICE_A",
                payload(request_id, 7, "prompt fixture"),
                &context,
            )
            .expect("queue one request");
        assert_eq!(queued.status, MobileRequestStatus::Queued);
        assert!(inserted);

        let (duplicate, inserted) = store
            .submit(
                "DEVICE_A",
                payload(request_id, 7, "prompt fixture"),
                &context,
            )
            .expect("return original idempotent request");
        assert_eq!(duplicate.status, MobileRequestStatus::Queued);
        assert!(!inserted);

        assert_eq!(
            store.submit(
                "DEVICE_A",
                payload(request_id, 7, "changed prompt"),
                &context,
            ),
            Err(MobileRequestError::IdempotencyConflict)
        );
        assert_eq!(
            store.submit(
                "DEVICE_A",
                payload(request_id, 6, "prompt fixture"),
                &context,
            ),
            Err(MobileRequestError::StaleContext)
        );
        assert_eq!(
            store.status_for_device("DEVICE_B", request_id),
            None,
            "a different paired device must not inspect another device's receipt"
        );

        let dispatch = store.claim_next().expect("claim pending request");
        assert_eq!(dispatch.text, "prompt fixture");
        assert_eq!(dispatch.target.session_id.as_deref(), Some("ses_test_01"));
        assert!(
            store.claim_next().is_none(),
            "a request is dispatched only once"
        );
        assert!(store.complete(
            request_id,
            MobileRequestCompletion::Completed,
            None,
            Some("msg_user_completed")
        ));
        assert_eq!(
            store
                .status_for_device("DEVICE_A", request_id)
                .unwrap()
                .status,
            MobileRequestStatus::Completed
        );
        let target = MobileRequestTargetIdentity::from_snapshot(&context);
        let receipt = store
            .status_for_target(request_id, &target)
            .expect("receipt is queryable for its exact target");
        assert_eq!(
            receipt.open_code_request_id.as_deref(),
            Some("msg_user_completed")
        );
        assert_eq!(receipt.target.session_id.as_deref(), Some("ses_test_01"));
        let mut other_session = target.clone();
        other_session.session_id = Some("ses_other".into());
        assert!(store
            .status_for_target(request_id, &other_session)
            .is_none());
        assert!(store.complete(
            request_id,
            MobileRequestCompletion::Completed,
            None,
            Some("msg_user_completed")
        ));
        assert!(!store.complete(
            request_id,
            MobileRequestCompletion::Failed,
            Some(MobileRequestErrorCode::GenerationFailed),
            None,
        ));
    }

    #[test]
    fn request_queue_rejects_missing_context_empty_text_and_parallel_pending_requests() {
        let context = ready_context(9);
        let mut store = MobileRequestStore::default();
        let first_id = "a3df25a0-fc30-4f77-a9ad-a19629f0cae1";
        let second_id = "c3df25a0-fc30-4f77-a9ad-a19629f0cae3";

        assert_eq!(
            store.submit("DEVICE_A", payload(first_id, 8, "prompt fixture"), &context),
            Err(MobileRequestError::StaleContext)
        );
        assert_eq!(
            store.submit("DEVICE_A", payload(first_id, 9, "  \n"), &context),
            Err(MobileRequestError::BadRequest)
        );

        store
            .submit("DEVICE_A", payload(first_id, 9, "prompt fixture"), &context)
            .expect("queue first request");
        assert_eq!(
            store.submit(
                "DEVICE_B",
                payload(second_id, 9, "second fixture"),
                &context,
            ),
            Err(MobileRequestError::Busy)
        );
    }

    #[test]
    fn unconfirmed_submission_blocks_resend_until_original_receipt_arrives() {
        let context = ready_context(11);
        let mut store = MobileRequestStore::default();
        let request_id = "d3df25a0-fc30-4f77-a9ad-a19629f0cae4";
        store
            .submit(
                "DEVICE_A",
                payload(request_id, 11, "single real attempt"),
                &context,
            )
            .expect("queue one attempt");
        let dispatch = store.claim_next().expect("dispatch once");
        assert_eq!(dispatch.text, "single real attempt");
        drop(dispatch);

        store
            .records
            .get_mut(request_id)
            .expect("stored request")
            .created_at = Instant::now() - REQUEST_RECORD_TTL - Duration::from_secs(1);
        assert_eq!(
            store
                .status_for_device("DEVICE_A", request_id)
                .unwrap()
                .status,
            MobileRequestStatus::Unconfirmed
        );
        assert_eq!(
            store.submit(
                "DEVICE_A",
                payload(
                    "e3df25a0-fc30-4f77-a9ad-a19629f0cae5",
                    11,
                    "must not duplicate"
                ),
                &context,
            ),
            Err(MobileRequestError::Busy)
        );

        assert!(store.complete(
            request_id,
            MobileRequestCompletion::Completed,
            None,
            Some("msg_user_recovered")
        ));
        assert_eq!(
            store
                .status_for_device("DEVICE_A", request_id)
                .unwrap()
                .status,
            MobileRequestStatus::Completed
        );
    }

    #[test]
    fn terminal_outcomes_distinguish_response_absence_and_safe_provider_errors() {
        let context = ready_context(13);
        let mut store = MobileRequestStore::default();
        let no_response_id = "f3df25a0-fc30-4f77-a9ad-a19629f0cae6";
        store
            .submit(
                "DEVICE_A",
                payload(no_response_id, 13, "prompt without answer"),
                &context,
            )
            .expect("queue no-response fixture");
        store.claim_next().expect("claim no-response fixture");
        assert!(store.complete(
            no_response_id,
            MobileRequestCompletion::NoResponse,
            None,
            Some("msg_user_no_response")
        ));
        let no_response = store.status_for_device("DEVICE_A", no_response_id).unwrap();
        assert_eq!(no_response.status, MobileRequestStatus::NoResponse);
        assert!(no_response
            .error
            .as_deref()
            .is_some_and(|message| message.contains("não retornou resposta textual")));
        assert!(store.complete(
            no_response_id,
            MobileRequestCompletion::NoResponse,
            None,
            Some("msg_user_no_response")
        ));

        let (duplicate, inserted) = store
            .submit(
                "DEVICE_A",
                payload(no_response_id, 13, "prompt without answer"),
                &context,
            )
            .expect("same request id keeps its terminal receipt");
        assert!(!inserted);
        assert_eq!(duplicate.status, MobileRequestStatus::NoResponse);

        let retry_id = "03df25a0-fc30-4f77-a9ad-a19629f0cae7";
        store
            .submit(
                "DEVICE_A",
                payload(retry_id, 13, "explicit retry after no response"),
                &context,
            )
            .expect("a new request id permits a deliberate retry");
        store.claim_next().expect("claim retry fixture");
        assert!(store.complete(
            retry_id,
            MobileRequestCompletion::Failed,
            Some(MobileRequestErrorCode::NoCredits),
            None,
        ));
        let failed = store.status_for_device("DEVICE_A", retry_id).unwrap();
        assert_eq!(failed.status, MobileRequestStatus::Failed);
        assert_eq!(
            failed.error.as_deref(),
            Some("O provedor informou falta de créditos ou cota. Confira o Desktop antes de tentar novamente.")
        );
    }

    #[test]
    fn mobile_submission_rate_limit_bounds_new_requests_per_device() {
        let context = ready_context(12);
        let mut store = MobileRequestStore::default();
        for index in 0..MAX_MOBILE_MESSAGES_PER_MINUTE {
            let request_id = format!("00000000-0000-4000-8000-{index:012x}");
            store
                .submit(
                    "DEVICE_A",
                    payload(&request_id, 12, "short fixture"),
                    &context,
                )
                .expect("submit within per-device rate limit");
            let dispatch = store.claim_next().expect("claim request");
            assert!(store.complete(
                &dispatch.request_id,
                MobileRequestCompletion::Completed,
                None,
                Some("msg_user_rate_limited_fixture")
            ));
        }
        let rate_limited_id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
        assert_eq!(
            store.submit(
                "DEVICE_A",
                payload(rate_limited_id, 12, "one too many"),
                &context
            ),
            Err(MobileRequestError::Busy)
        );
    }

    #[test]
    fn mobile_context_requires_a_real_session_model_and_opaque_project_target() {
        let mut context = MobileContextStore::default();
        let input = MobileConversationContextInput {
            instance: "project".into(),
            project_id: Some("11111111-1111-4111-8111-111111111111".into()),
            worktree_id: Some("22222222-2222-4222-8222-222222222222".into()),
            session_id: None,
            project_label: "Projeto".into(),
            worktree_label: Some("main".into()),
            session_title: None,
            model_provider_id: Some("test-provider".into()),
            model_id: Some("test-model".into()),
            model_variant: None,
            model_label: Some("test-provider/test-model".into()),
            directory: "C:\\Project".into(),
            connected: true,
            sending: false,
            target_ready: true,
            provider_ready: true,
            blocked_reason: None,
        };
        context.update(input).expect("set active context");
        let snapshot = context.snapshot().expect("read active context");
        assert!(!snapshot.can_submit);
        assert_eq!(
            snapshot.blocked_reason.as_deref(),
            Some("Selecione um projeto e uma sessão ativa na Normandy Desktop.")
        );
        let serialized = serde_json::to_value(snapshot).expect("serialize mobile context");
        assert!(serialized.get("directory").is_none());
    }
}
