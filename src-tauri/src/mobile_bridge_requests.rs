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
const MAX_MOBILE_CATALOG_TARGETS: usize = 2_000;
const ORCHESTRATOR_APPROVAL_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_APPROVAL_SUMMARY_BYTES: usize = 8 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OrchestratorApprovalKind {
    StageReview,
    CallLimit,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OrchestratorApprovalAction {
    Approve,
    Revise,
    Pause,
    Continue,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorApprovalCard {
    pub approval_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub stage_title: String,
    pub kind: OrchestratorApprovalKind,
    pub summary: String,
    pub calls_used: u8,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorApprovalResponse {
    pub approval_id: String,
    pub action: OrchestratorApprovalAction,
    pub instruction: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrchestratorApprovalDecision {
    pub approval_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub action: OrchestratorApprovalAction,
    pub instruction: Option<String>,
}

struct PendingOrchestratorApproval {
    card: OrchestratorApprovalCard,
    decision: Option<OrchestratorApprovalDecision>,
    created_at: Instant,
}

#[derive(Default)]
pub(super) struct OrchestratorApprovalStore {
    pending: Option<PendingOrchestratorApproval>,
}

impl OrchestratorApprovalStore {
    pub(super) fn clear(&mut self) {
        self.pending = None;
    }

    pub(super) fn publish(&mut self, card: OrchestratorApprovalCard) -> Result<bool, String> {
        self.prune();
        if !valid_request_id(&card.approval_id) || !valid_request_id(&card.run_id)
            || !valid_stage_id(&card.stage_id) || !valid_label(&card.stage_title)
            || card.summary.trim().is_empty() || card.summary.len() > MAX_APPROVAL_SUMMARY_BYTES
            || card.summary.chars().any(|character| character.is_control() && !matches!(character, '\n' | '\t'))
            || card.calls_used > 100
        {
            return Err("O cartão de aprovação do Orchestrator não passou na validação.".into());
        }
        if let Some(pending) = self.pending.as_ref() {
            if pending.decision.is_none() && pending.card == card {
                return Ok(false);
            }
            return Err("Já existe uma solicitação ou decisão móvel pendente para o Orchestrator.".into());
        }
        self.pending = Some(PendingOrchestratorApproval { card, decision: None, created_at: Instant::now() });
        Ok(true)
    }

    pub(super) fn current(&mut self) -> Option<OrchestratorApprovalCard> {
        self.prune();
        self.pending.as_ref().filter(|pending| pending.decision.is_none()).map(|pending| pending.card.clone())
    }

    pub(super) fn respond(&mut self, response: OrchestratorApprovalResponse) -> Result<(), String> {
        self.prune();
        let pending = self.pending.as_mut().ok_or("Não há uma aprovação pendente.")?;
        if pending.decision.is_some() || pending.card.approval_id != response.approval_id {
            return Err("A aprovação expirou ou já foi respondida.".into());
        }
        let action_allowed = match pending.card.kind {
            OrchestratorApprovalKind::StageReview => matches!(response.action,
                OrchestratorApprovalAction::Approve | OrchestratorApprovalAction::Revise | OrchestratorApprovalAction::Pause),
            OrchestratorApprovalKind::CallLimit => matches!(response.action,
                OrchestratorApprovalAction::Continue | OrchestratorApprovalAction::Revise | OrchestratorApprovalAction::Pause),
        };
        let instruction = response.instruction.map(|value| value.trim().to_string()).filter(|value| !value.is_empty());
        if !action_allowed || (response.action == OrchestratorApprovalAction::Revise
            && pending.card.kind == OrchestratorApprovalKind::StageReview && instruction.is_none())
            || instruction.as_ref().is_some_and(|value| value.len() > 2_000 || value.chars().any(char::is_control))
        {
            return Err("A resposta móvel não é válida para esta aprovação.".into());
        }
        pending.decision = Some(OrchestratorApprovalDecision {
            approval_id: response.approval_id,
            run_id: pending.card.run_id.clone(),
            stage_id: pending.card.stage_id.clone(),
            action: response.action,
            instruction,
        });
        Ok(())
    }

    pub(super) fn take_decision(&mut self, approval_id: &str, run_id: &str, stage_id: &str) -> Option<OrchestratorApprovalDecision> {
        self.prune();
        let pending = self.pending.as_ref()?;
        if pending.card.approval_id != approval_id || pending.card.run_id != run_id || pending.card.stage_id != stage_id {
            return None;
        }
        let decision = pending.decision.clone()?;
        self.pending = None;
        Some(decision)
    }

    pub(super) fn cancel(&mut self, approval_id: &str, run_id: &str, stage_id: &str) -> bool {
        self.prune();
        if self.pending.as_ref().is_some_and(|pending| pending.card.approval_id == approval_id
            && pending.card.run_id == run_id && pending.card.stage_id == stage_id) {
            self.pending = None;
            true
        } else {
            false
        }
    }

    fn prune(&mut self) {
        if self.pending.as_ref().is_some_and(|pending| pending.created_at.elapsed() > ORCHESTRATOR_APPROVAL_TTL) {
            self.pending = None;
        }
    }
}

fn valid_stage_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MobileCatalogTarget {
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
    pub provider_ready: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MobileCatalogEntry {
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: Option<String>,
    pub project_label: String,
    pub worktree_label: Option<String>,
    pub session_title: Option<String>,
    pub model_provider_id: Option<String>,
    pub model_id: Option<String>,
    pub model_variant: Option<String>,
    pub model_label: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MobileModelOption {
    pub project_id: String,
    pub worktree_id: String,
    pub provider_id: String,
    pub provider_label: String,
    pub model_id: String,
    pub model_label: String,
    pub variants: Vec<String>,
}

impl MobileModelOption {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !valid_identifier(&self.project_id) || !valid_identifier(&self.worktree_id)
            || !valid_optional_model(Some(&self.provider_id)) || !valid_optional_model(Some(&self.model_id))
            || !valid_label(&self.provider_label) || !valid_label(&self.model_label)
            || self.variants.len() > 100
            || self.variants.iter().any(|variant| !valid_optional_model(Some(variant)))
            || self.variants.iter().collect::<std::collections::HashSet<_>>().len() != self.variants.len()
        {
            return Err("O catálogo móvel contém uma opção de modelo inválida.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MobileModelSelection {
    pub provider_id: String,
    pub model_id: String,
    pub variant: Option<String>,
}

impl MobileModelSelection {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !valid_optional_model(Some(&self.provider_id)) || !valid_optional_model(Some(&self.model_id))
            || self.variant.as_deref().is_some_and(|variant| !valid_optional_model(Some(variant)))
        {
            return Err("A seleção de modelo móvel é inválida.".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MobileCatalogResponse {
    pub targets: Vec<MobileCatalogEntry>,
    pub models: Vec<MobileModelOption>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MobileSelectionPayload {
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: Option<String>,
    #[serde(default)]
    pub model: Option<MobileModelSelection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MobileSessionCreatePayload {
    pub project_id: String,
    pub worktree_id: String,
    pub title: String,
    pub model: MobileModelSelection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MobileSessionDeletePayload {
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: String,
}

impl MobileCatalogTarget {
    pub(super) fn validate(&self) -> Result<(), String> {
        let session_is_valid = match (self.session_id.as_deref(), self.session_title.as_deref()) {
            (Some(session_id), Some(session_title)) => valid_identifier(session_id) && valid_label(session_title),
            (None, None) => self.model_provider_id.is_none()
                && self.model_id.is_none()
                && self.model_variant.is_none()
                && self.model_label.is_none()
                && !self.provider_ready,
            _ => false,
        };
        if self.instance != "project"
            || self.project_id.as_deref().is_none_or(|id| !valid_identifier(id))
            || self.worktree_id.as_deref().is_none_or(|id| !valid_identifier(id))
            || !session_is_valid
            || !valid_label(&self.project_label)
            || !valid_optional_label(self.worktree_label.as_deref())
            || !valid_optional_model(self.model_provider_id.as_deref())
            || !valid_optional_model(self.model_id.as_deref())
            || !valid_optional_model(self.model_variant.as_deref())
            || !valid_optional_label(self.model_label.as_deref())
            || self.directory.trim().is_empty()
            || self.directory.len() > 32 * 1024
            || self.directory.chars().any(char::is_control)
        {
            return Err("O catálogo móvel contém um destino inválido.".into());
        }
        Ok(())
    }

    pub(super) fn public_snapshot(&self, revision: u64) -> MobileConversationContextSnapshot {
        let has_model = self.model_provider_id.is_some() && self.model_id.is_some();
        let can_submit = self.session_id.is_some() && self.provider_ready && has_model;
        let blocked_reason = if can_submit {
            None
        } else if self.session_id.is_none() {
            Some("Nenhuma conversa real está disponível nesta worktree.".into())
        } else {
            Some("Selecione um modelo explicitamente disponível no Desktop.".into())
        };
        MobileConversationContextSnapshot {
            context_revision: revision,
            directory: self.directory.clone(),
            instance: self.instance.clone(),
            project_id: self.project_id.clone(),
            worktree_id: self.worktree_id.clone(),
            session_id: self.session_id.clone(),
            project_label: self.project_label.clone(),
            worktree_label: self.worktree_label.clone(),
            session_title: self.session_title.clone(),
            model_provider_id: self.model_provider_id.clone(),
            model_id: self.model_id.clone(),
            model_variant: self.model_variant.clone(),
            model_label: self.model_label.clone(),
            can_submit,
            blocked_reason,
        }
    }
}

#[derive(Default)]
pub(super) struct MobileCatalogStore {
    revision: u64,
    targets: Vec<MobileCatalogTarget>,
    models: Vec<MobileModelOption>,
    selections: HashMap<String, DeviceCatalogSelection>,
    created_session_devices: HashMap<(String, String, String), String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DeviceCatalogSelection {
    revision: u64,
    project_id: String,
    worktree_id: String,
    session_id: Option<String>,
    model: Option<MobileModelSelection>,
}

impl MobileCatalogStore {
    pub(super) fn replace(&mut self, targets: Vec<MobileCatalogTarget>, models: Vec<MobileModelOption>) -> Result<u64, String> {
        if targets.len() > MAX_MOBILE_CATALOG_TARGETS {
            return Err("O catálogo móvel excede o limite permitido.".into());
        }
        for target in &targets { target.validate()?; }
        if models.len() > MAX_MOBILE_CATALOG_TARGETS * 4 {
            return Err("O catálogo de modelos móveis excede o limite permitido.".into());
        }
        for model in &models { model.validate()?; }
        let mut seen = std::collections::HashSet::new();
        if targets.iter().any(|target| !seen.insert((target.project_id.clone(), target.worktree_id.clone(), target.session_id.clone()))) {
            return Err("O catálogo móvel contém destinos duplicados.".into());
        }
        let mut seen_models = std::collections::HashSet::new();
        if models.iter().any(|model| !seen_models.insert((model.project_id.clone(), model.worktree_id.clone(), model.provider_id.clone(), model.model_id.clone()))) {
            return Err("O catálogo de modelos móveis contém opções duplicadas.".into());
        }
        if self.targets != targets || self.models != models {
            self.revision = self.revision.checked_add(1).ok_or("A revisão do catálogo excedeu o limite local.")?;
            self.targets = targets;
            self.models = models;
        }
        Ok(self.revision)
    }

    pub(super) fn public_catalog(&self) -> MobileCatalogResponse {
        MobileCatalogResponse {
            targets: self.targets.iter().map(|target| MobileCatalogEntry {
            project_id: target.project_id.clone().unwrap_or_default(),
            worktree_id: target.worktree_id.clone().unwrap_or_default(),
            session_id: target.session_id.clone(), project_label: target.project_label.clone(),
            worktree_label: target.worktree_label.clone(), session_title: target.session_title.clone(),
            model_provider_id: target.model_provider_id.clone(),
            model_id: target.model_id.clone(),
            model_variant: target.model_variant.clone(),
            model_label: target.model_label.clone(),
            }).collect(),
            models: self.models.clone(),
        }
    }

    pub(super) fn select(&mut self, device_id: &str, project_id: &str, worktree_id: &str, session_id: Option<&str>, model: Option<MobileModelSelection>) -> Result<MobileConversationContextSnapshot, String> {
        let target = self.resolve(project_id, worktree_id, session_id).cloned().ok_or("O projeto, worktree ou sessão não existe mais no catálogo validado.")?;
        let explicit_model = model.is_some();
        let mut model = model.or_else(|| match (target.provider_ready, &target.model_provider_id, &target.model_id) {
            (true, Some(provider_id), Some(model_id)) => Some(MobileModelSelection {
                provider_id: provider_id.clone(), model_id: model_id.clone(), variant: target.model_variant.clone(),
            }),
            _ => None,
        });
        if let Some(selection) = &model {
            selection.validate()?;
            let available = self.models.iter().any(|option| option.project_id == project_id
                && option.worktree_id == worktree_id && option.provider_id == selection.provider_id
                && option.model_id == selection.model_id
                && selection.variant.as_ref().is_none_or(|variant| option.variants.contains(variant)));
            if !available {
                if explicit_model { return Err("O provedor, modelo ou variant não está disponível neste projeto/worktree.".into()); }
                model = None;
            }
        }
        let current = self.selections.get(device_id);
        if current.is_none_or(|selection| selection.project_id != project_id || selection.worktree_id != worktree_id
            || selection.session_id.as_deref() != session_id || selection.model != model) {
            self.revision = self.revision.checked_add(1).ok_or("A revisão do destino móvel excedeu o limite local.")?;
            self.selections.insert(device_id.to_string(), DeviceCatalogSelection {
                revision: self.revision, project_id: project_id.into(), worktree_id: worktree_id.into(),
                session_id: session_id.map(str::to_string), model: model.clone(),
            });
        }
        let selection = self.selections.get(device_id).ok_or("A seleção móvel não foi persistida.")?;
        Ok(self.snapshot_for_selection(&target, selection))
    }

    pub(super) fn selected(&self, device_id: &str) -> Option<(&MobileCatalogTarget, u64)> {
        let selection = self.selections.get(device_id)?;
        Some((self.resolve(&selection.project_id, &selection.worktree_id, selection.session_id.as_deref())?, selection.revision))
    }

    pub(super) fn selected_snapshot(&self, device_id: &str) -> Option<MobileConversationContextSnapshot> {
        let selection = self.selections.get(device_id)?;
        let target = self.resolve(&selection.project_id, &selection.worktree_id, selection.session_id.as_deref())?;
        Some(self.snapshot_for_selection(target, selection))
    }

    pub(super) fn register_created_session(
        &mut self,
        device_id: &str,
        target: MobileCatalogTarget,
        model: MobileModelSelection,
    ) -> Result<MobileConversationContextSnapshot, String> {
        target.validate()?;
        model.validate()?;
        if target.session_id.is_none() || target.project_id.is_none() || target.worktree_id.is_none()
            || target.model_provider_id.as_deref() != Some(model.provider_id.as_str())
            || target.model_id.as_deref() != Some(model.model_id.as_str())
            || target.model_variant != model.variant
        {
            return Err("A conversa criada não corresponde ao destino/modelo autorizado.".into());
        }
        let duplicate = self.targets.iter().find(|existing| existing.project_id == target.project_id
            && existing.worktree_id == target.worktree_id && existing.session_id == target.session_id);
        if duplicate.is_some_and(|existing| existing != &target) {
            return Err("A sessão retornada colide com outra conversa do catálogo.".into());
        }
        if duplicate.is_none() {
            self.revision = self.revision.checked_add(1).ok_or("A revisão do catálogo excedeu o limite local.")?;
            self.targets.push(target.clone());
            let session_id = target.session_id.as_deref().ok_or("A conversa criada não possui sessão.")?;
            self.created_session_devices.insert(
                (target.project_id.clone().unwrap_or_default(), target.worktree_id.clone().unwrap_or_default(), session_id.to_string()),
                device_id.to_string(),
            );
        }
        let project_id = target.project_id.as_deref().ok_or("A conversa criada não possui projeto.")?;
        let worktree_id = target.worktree_id.as_deref().ok_or("A conversa criada não possui worktree.")?;
        let session_id = target.session_id.as_deref().ok_or("A conversa criada não possui sessão.")?;
        self.select(device_id, project_id, worktree_id, Some(session_id), Some(model))
    }

    pub(super) fn target_for_deletion(
        &self,
        device_id: &str,
        project_id: &str,
        worktree_id: &str,
        session_id: &str,
    ) -> Result<MobileCatalogTarget, String> {
        let target = self.resolve(project_id, worktree_id, Some(session_id))
            .cloned().ok_or("A conversa não pertence ao projeto/worktree informado ou não está mais no catálogo.")?;
        let key = (project_id.to_string(), worktree_id.to_string(), session_id.to_string());
        if self.created_session_devices.get(&key).is_some_and(|owner| owner != device_id) {
            return Err("Somente o dispositivo que criou esta conversa QA pode excluí-la pelo celular.".into());
        }
        if self.selections.iter().any(|(selected_device, selection)| selected_device != device_id
            && selection.project_id == project_id && selection.worktree_id == worktree_id
            && selection.session_id.as_deref() == Some(session_id)) {
            return Err("Outro dispositivo está usando esta conversa; a exclusão foi bloqueada.".into());
        }
        Ok(target)
    }

    pub(super) fn remove_deleted_session(
        &mut self,
        device_id: &str,
        target: &MobileCatalogTarget,
    ) -> Result<(), String> {
        target.validate()?;
        let project_id = target.project_id.as_deref().ok_or("A conversa excluída não possui projeto.")?;
        let worktree_id = target.worktree_id.as_deref().ok_or("A conversa excluída não possui worktree.")?;
        let session_id = target.session_id.as_deref().ok_or("A conversa excluída não possui sessão.")?;
        let index = self.targets.iter().position(|current| current == target)
            .ok_or("O catálogo mudou antes da confirmação final da exclusão.")?;
        if self.selections.iter().any(|(selected_device, selection)| selected_device != device_id
            && selection.project_id == project_id && selection.worktree_id == worktree_id
            && selection.session_id.as_deref() == Some(session_id)) {
            return Err("Outro dispositivo selecionou esta conversa durante a exclusão; atualize o catálogo.".into());
        }
        let next_revision = self.revision.checked_add(1).ok_or("A revisão do catálogo excedeu o limite local.")?;
        self.targets.remove(index);
        self.created_session_devices.remove(&(project_id.to_string(), worktree_id.to_string(), session_id.to_string()));
        self.revision = next_revision;

        if self.selections.get(device_id).is_some_and(|selection| selection.project_id == project_id
            && selection.worktree_id == worktree_id && selection.session_id.as_deref() == Some(session_id)) {
            let model = self.selections.get(device_id).and_then(|selection| selection.model.clone());
            if self.resolve(project_id, worktree_id, None).is_some() {
                self.select(device_id, project_id, worktree_id, None, model)?;
            } else {
                self.selections.remove(device_id);
            }
        }
        Ok(())
    }

    fn snapshot_for_selection(&self, target: &MobileCatalogTarget, selection: &DeviceCatalogSelection) -> MobileConversationContextSnapshot {
        let mut snapshot = target.public_snapshot(selection.revision);
        if let Some(model) = &selection.model {
            let option = self.models.iter().find(|option| option.project_id == selection.project_id
                && option.worktree_id == selection.worktree_id && option.provider_id == model.provider_id
                && option.model_id == model.model_id);
            snapshot.model_provider_id = Some(model.provider_id.clone());
            snapshot.model_id = Some(model.model_id.clone());
            snapshot.model_variant = model.variant.clone();
            snapshot.model_label = option.map(|option| match model.variant.as_deref() {
                Some(variant) => format!("{}/{} · {variant}", option.provider_label, option.model_label),
                None => format!("{}/{}", option.provider_label, option.model_label),
            });
            snapshot.can_submit = target.session_id.is_some() && option.is_some();
            snapshot.blocked_reason = if snapshot.can_submit { None }
                else if target.session_id.is_none() { Some("Nenhuma conversa real está disponível nesta worktree.".into()) }
                else { Some("Selecione um modelo explicitamente disponível neste projeto/worktree.".into()) };
        }
        snapshot
    }

    pub(super) fn resolve(&self, project_id: &str, worktree_id: &str, session_id: Option<&str>) -> Option<&MobileCatalogTarget> {
        self.targets.iter().find(|target| target.project_id.as_deref() == Some(project_id)
            && target.worktree_id.as_deref() == Some(worktree_id) && target.session_id.as_deref() == session_id)
    }
}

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
    #[serde(skip_serializing)]
    pub directory: String,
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
            directory: input.directory.clone(),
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
    pub directory: String,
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
    RateLimited(u64),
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

fn request_is_unresolved(status: MobileRequestStatus) -> bool {
    matches!(
        status,
        MobileRequestStatus::Queued | MobileRequestStatus::Dispatched | MobileRequestStatus::Unconfirmed
    )
}

fn same_mobile_conversation(
    left: &MobileConversationContextSnapshot,
    right: &MobileConversationContextSnapshot,
) -> bool {
    left.instance == right.instance
        && left.project_id == right.project_id
        && left.worktree_id == right.worktree_id
        && left.session_id == right.session_id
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
            if existing.device_id != device_id
                || existing.payload_digest != digest
                || MobileRequestTargetIdentity::from_snapshot(&existing.target)
                    != MobileRequestTargetIdentity::from_snapshot(context)
            {
                return Err(MobileRequestError::IdempotencyConflict);
            }
            return Ok((existing.status_response(), false));
        }
        if self.records.values().any(|record| {
            request_is_unresolved(record.status) && same_mobile_conversation(&record.target, context)
        }) {
            return Err(MobileRequestError::Busy);
        }
        let retry_after_seconds = {
            let attempts = self
                .recent_submissions
                .entry(device_id.to_string())
                .or_default();
            attempts.retain(|attempt| attempt.elapsed() < MOBILE_MESSAGE_RATE_WINDOW);
            if attempts.len() >= MAX_MOBILE_MESSAGES_PER_MINUTE {
                attempts.front().map(|oldest| {
                    let remaining = MOBILE_MESSAGE_RATE_WINDOW.saturating_sub(oldest.elapsed());
                    (remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0)).max(1)
                })
            } else {
                None
            }
        };
        if let Some(retry_after_seconds) = retry_after_seconds {
            return Err(MobileRequestError::RateLimited(retry_after_seconds));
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
            directory: record.target.directory.clone(),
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

    pub(super) fn has_unresolved_for_session(&mut self, target: &MobileCatalogTarget) -> bool {
        self.prune_expired();
        self.records.values().any(|record| {
            request_is_unresolved(record.status) && record_target_matches_catalog(record, target)
        })
    }

    pub(super) fn has_unresolved_for_context(&mut self, target: &MobileConversationContextSnapshot) -> bool {
        self.prune_expired();
        self.records.values().any(|record| request_is_unresolved(record.status)
            && same_mobile_conversation(&record.target, target))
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

fn record_target_matches_catalog(record: &MobileRequestRecord, target: &MobileCatalogTarget) -> bool {
    record.target.instance == target.instance
        && record.target.project_id == target.project_id
        && record.target.worktree_id == target.worktree_id
        && record.target.session_id == target.session_id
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
            directory: "C:\\Projects\\mobile-test".into(),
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

    fn approval_card(kind: OrchestratorApprovalKind) -> OrchestratorApprovalCard {
        OrchestratorApprovalCard {
            approval_id: "b3df25a0-fc30-4f77-a9ad-a19629f0cae2".into(),
            run_id: "a3df25a0-fc30-4f77-a9ad-a19629f0cae1".into(),
            stage_id: "stage_1".into(),
            stage_title: "Implementação inicial".into(),
            kind,
            summary: "Progresso e relatório de teste fixture.".into(),
            calls_used: 5,
            elapsed_ms: 1_200_000,
        }
    }

    #[test]
    fn orchestrator_approval_is_correlated_single_use_and_action_scoped() {
        let mut store = OrchestratorApprovalStore::default();
        let card = approval_card(OrchestratorApprovalKind::StageReview);
        assert!(store.publish(card.clone()).expect("publish stage approval"));
        assert!(!store.publish(card.clone()).expect("duplicate publish is idempotent"));
        assert_eq!(store.current().unwrap().stage_id, "stage_1");
        assert!(store.respond(OrchestratorApprovalResponse {
            approval_id: "b3df25a0-fc30-4f77-a9ad-a19629f0cae2".into(),
            action: OrchestratorApprovalAction::Continue,
            instruction: None,
        }).is_err(), "continue is not an action on a completed stage");
        store.respond(OrchestratorApprovalResponse {
            approval_id: "b3df25a0-fc30-4f77-a9ad-a19629f0cae2".into(),
            action: OrchestratorApprovalAction::Approve,
            instruction: None,
        }).expect("approve exact stage");
        assert!(store.publish(card).is_err(), "a response not yet consumed must not be overwritten by duplicate publication");
        assert!(store.take_decision("b3df25a0-fc30-4f77-a9ad-a19629f0cae2", "a3df25a0-fc30-4f77-a9ad-a19629f0cae9", "stage_1").is_none(),
            "reusing a stage ID in another RunId must not retrieve this approval");
        assert!(store.take_decision("b3df25a0-fc30-4f77-a9ad-a19629f0cae2", "a3df25a0-fc30-4f77-a9ad-a19629f0cae1", "stage_other").is_none());
        assert_eq!(store.take_decision("b3df25a0-fc30-4f77-a9ad-a19629f0cae2", "a3df25a0-fc30-4f77-a9ad-a19629f0cae1", "stage_1").unwrap().action, OrchestratorApprovalAction::Approve);
        assert!(store.current().is_none());
    }

    #[test]
    fn orchestrator_call_limit_requires_explicit_continue_and_revision_text() {
        let mut store = OrchestratorApprovalStore::default();
        store.publish(approval_card(OrchestratorApprovalKind::CallLimit)).expect("publish call limit");
        let approval_id = "b3df25a0-fc30-4f77-a9ad-a19629f0cae2";
        assert!(store.respond(OrchestratorApprovalResponse { approval_id: approval_id.into(), action: OrchestratorApprovalAction::Approve, instruction: None }).is_err());
        store.respond(OrchestratorApprovalResponse { approval_id: approval_id.into(), action: OrchestratorApprovalAction::Revise, instruction: None }).expect("manual review is valid without an instruction at call limit");
        assert_eq!(store.take_decision(approval_id, "a3df25a0-fc30-4f77-a9ad-a19629f0cae1", "stage_1").unwrap().action, OrchestratorApprovalAction::Revise);
        let mut next_card = approval_card(OrchestratorApprovalKind::CallLimit);
        next_card.approval_id = "03df25a0-fc30-4f77-a9ad-a19629f0cae7".into();
        store.publish(next_card).expect("reissue call limit for continue test");
        let next_approval_id = "03df25a0-fc30-4f77-a9ad-a19629f0cae7";
        store.respond(OrchestratorApprovalResponse { approval_id: next_approval_id.into(), action: OrchestratorApprovalAction::Continue, instruction: None }).expect("explicitly extend by the existing policy");
        assert_eq!(store.take_decision(next_approval_id, "a3df25a0-fc30-4f77-a9ad-a19629f0cae1", "stage_1").unwrap().action, OrchestratorApprovalAction::Continue);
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
    fn request_queue_isolates_pending_work_by_conversation_and_serializes_the_same_session() {
        let context = ready_context(9);
        let mut other_context = context.clone();
        other_context.session_id = Some("ses_other_conversation".into());
        other_context.session_title = Some("Outra conversa".into());
        let mut store = MobileRequestStore::default();
        let first_id = "a3df25a0-fc30-4f77-a9ad-a19629f0cae1";
        let second_id = "c3df25a0-fc30-4f77-a9ad-a19629f0cae3";
        let other_conversation_id = "d3df25a0-fc30-4f77-a9ad-a19629f0cae4";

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
        assert!(store.has_unresolved_for_context(&context));
        assert!(!store.has_unresolved_for_context(&other_context));
        assert_eq!(
            store.submit("DEVICE_A", payload(first_id, 9, "prompt fixture"), &other_context),
            Err(MobileRequestError::IdempotencyConflict),
            "a RequestId/receipt must not be replayed into another session"
        );
        assert_eq!(
            store.submit(
                "DEVICE_B",
                payload(second_id, 9, "second fixture"),
                &context,
            ),
            Err(MobileRequestError::Busy)
        );
        assert!(store.submit(
            "DEVICE_A",
            payload(other_conversation_id, 9, "conversation B fixture"),
            &other_context,
        ).is_ok(), "an unresolved receipt for conversation A must not block conversation B");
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
        match store.submit(
            "DEVICE_A",
            payload(rate_limited_id, 12, "one too many"),
            &context,
        ) {
            Err(MobileRequestError::RateLimited(retry_after)) => assert!((1..=60).contains(&retry_after)),
            other => panic!("esperava limite explícito por dispositivo com Retry-After, recebido {other:?}"),
        }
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
