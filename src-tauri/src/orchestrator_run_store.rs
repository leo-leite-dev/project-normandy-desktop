use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const SCHEMA_VERSION: u32 = 2;
const LEGACY_SCHEMA_VERSION: u32 = 1;
const MAX_INITIAL_CALLS_PER_STAGE: usize = 5;
const MAX_RUNS_PER_WORKTREE: usize = 128;
const MAX_STAGES_PER_RUN: usize = 20;
const MAX_OPERATIONS_PER_RUN: usize = 128;
const MAX_DECISIONS_PER_RUN: usize = 256;
const MAX_REPORTS_PER_RUN: usize = MAX_OPERATIONS_PER_RUN;
const MAX_REPORT_BYTES: usize = 24 * 1024;
const MAX_RUN_RECORD_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOTAL_RUN_STORE_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunModel {
    pub provider_id: String,
    pub model_id: String,
    pub variant: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunStage {
    pub stage_id: String,
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunOperation {
    pub operation_id: String,
    pub stage_id: String,
    pub session_id: String,
    pub role: String,
    pub phase: String,
    pub agent_id: Option<String>,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub variant: Option<String>,
    pub request_id: Option<String>,
    pub assistant_message_id: Option<String>,
    pub status: String,
    pub started_at: u64,
    pub finished_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunReport {
    pub stage_id: String,
    pub role: String,
    pub phase: String,
    pub session_id: String,
    pub operation_id: String,
    pub request_id: String,
    pub assistant_message_id: String,
    pub text: String,
    pub recorded_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunDecision {
    pub sequence: u32,
    pub stage_id: String,
    pub source: String,
    pub decision: String,
    pub operation_id: Option<String>,
    pub request_id: Option<String>,
    pub assistant_message_id: Option<String>,
    pub approval_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_instruction: Option<String>,
    pub recorded_at: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorFinalReviewResume {
    pub stage_id: String,
    pub approval_id: String,
    pub operation_id: String,
    pub last_executor_report_operation_id: String,
    pub final_approval_id: String,
    pub state: String,
    pub calls_used: u32,
    pub elapsed_ms: u64,
    pub user_instruction: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OrchestratorRunRecord {
    pub schema_version: u32,
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub executor_session_id: String,
    pub supervisor_session_id: String,
    pub executor_agent_id: String,
    pub executor_model: OrchestratorRunModel,
    pub supervisor_model: OrchestratorRunModel,
    pub status: String,
    pub stages: Vec<OrchestratorRunStage>,
    pub operations: Vec<OrchestratorRunOperation>,
    pub reports: Vec<OrchestratorRunReport>,
    pub decisions: Vec<OrchestratorRunDecision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub final_review_resume: Option<OrchestratorFinalReviewResume>,
    pub authorized_at: u64,
    pub updated_at: u64,
    pub finished_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BeginOrchestratorRunInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub executor_session_id: String,
    pub supervisor_session_id: String,
    pub executor_agent_id: String,
    pub executor_model: OrchestratorRunModel,
    pub supervisor_model: OrchestratorRunModel,
    pub stages: Vec<OrchestratorRunStage>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordOrchestratorDecisionInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub source: String,
    pub decision: String,
    pub operation_id: Option<String>,
    pub request_id: Option<String>,
    pub assistant_message_id: Option<String>,
    pub approval_id: Option<String>,
    #[serde(default)]
    pub user_instruction: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordOrchestratorReportInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub role: String,
    pub phase: String,
    pub session_id: String,
    pub operation_id: String,
    pub request_id: String,
    pub assistant_message_id: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrepareFinalReviewResumeInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub approval_id: String,
    pub operation_id: String,
    pub final_approval_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FinalReviewResumeDecisionInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub approval_id: String,
    pub decision: String,
    pub instruction: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimFinalReviewResumeInput {
    pub project_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub stage_id: String,
    pub approval_id: String,
}

fn final_review_evidence(
    record: &OrchestratorRunRecord,
    stage_id: &str,
) -> Result<(String, u64), String> {
    if record.status != "paused" {
        return Err("A retomada final exige um run pausado.".into());
    }
    let stage = record
        .stages
        .iter()
        .find(|stage| stage.stage_id == stage_id)
        .ok_or("O StageId não pertence ao run pausado.")?;
    if stage.status != "running" {
        return Err("O estágio não tem uma avaliação final pendente.".into());
    }
    let operations = record
        .operations
        .iter()
        .filter(|operation| operation.stage_id == stage_id)
        .collect::<Vec<_>>();
    if operations.len() != MAX_INITIAL_CALLS_PER_STAGE
        || operations.iter().any(|operation| operation.status != "completed")
    {
        return Err("A retomada exige as cinco chamadas iniciais concluídas e correlacionadas.".into());
    }
    let last_operation = operations
        .last()
        .ok_or("O run não tem operações persistidas para esta etapa.")?;
    if last_operation.role != "executor" || last_operation.phase != "executorCorrection" {
        return Err("A última operação não é um esclarecimento concluído da Executora.".into());
    }
    let last_executor_report = record
        .reports
        .iter()
        .find(|report| report.operation_id == last_operation.operation_id)
        .filter(|report| report.role == "executor" && report.phase == "executorCorrection")
        .ok_or("O último esclarecimento da Executora não tem relatório persistido.")?;
    let last_supervisor_operation = operations
        .iter()
        .rev()
        .find(|operation| operation.role == "supervisor" && operation.phase == "supervisorReview")
        .ok_or("A etapa não contém uma revisão persistida do Supervisor.")?;
    let last_supervisor_report = record
        .reports
        .iter()
        .find(|report| report.operation_id == last_supervisor_operation.operation_id)
        .ok_or("A última revisão do Supervisor não tem relatório persistido.")?;
    let last_supervisor_operation_index = record
        .operations
        .iter()
        .position(|operation| operation.operation_id == last_supervisor_operation.operation_id)
        .ok_or("A ordem da última revisão do Supervisor não está disponível.")?;
    let last_executor_operation_index = record
        .operations
        .iter()
        .position(|operation| operation.operation_id == last_operation.operation_id)
        .ok_or("A ordem do esclarecimento da Executora não está disponível.")?;
    let supervisor_decision = record
        .decisions
        .iter()
        .rev()
        .find(|decision| decision.stage_id == stage_id && decision.source == "supervisor")
        .ok_or("A última revisão do Supervisor não tem decisão persistida.")?;
    let decision_text: serde_json::Value = serde_json::from_str(&last_supervisor_report.text)
        .map_err(|_| "O relatório do Supervisor não contém uma decisão estruturada válida.".to_string())?;
    if last_supervisor_report.role != "supervisor"
        || last_supervisor_report.phase != "supervisorReview"
        || supervisor_decision.decision != "revise"
        || supervisor_decision.operation_id.as_deref() != Some(last_supervisor_operation.operation_id.as_str())
        || supervisor_decision.request_id != last_supervisor_operation.request_id
        || supervisor_decision.assistant_message_id != last_supervisor_operation.assistant_message_id
        || decision_text.get("decision").and_then(serde_json::Value::as_str) != Some("revise")
        || last_supervisor_operation_index >= last_executor_operation_index
    {
        return Err("A evidência não corresponde a uma correção do Supervisor seguida pelo esclarecimento da Executora.".into());
    }
    if record.operations.iter().any(|operation| operation.operation_id == last_operation.operation_id
        && operation.assistant_message_id.as_deref() != Some(last_executor_report.assistant_message_id.as_str())) {
        return Err("A correlação do último esclarecimento da Executora está inconsistente.".into());
    }
    let first_started = operations.first().map(|operation| operation.started_at).unwrap_or(last_operation.started_at);
    let last_finished = last_operation.finished_at.unwrap_or(last_operation.started_at);
    Ok((last_operation.operation_id.clone(), last_finished.saturating_sub(first_started)))
}

pub(crate) fn prepare_final_review_resume(
    root: &Path,
    entropy: &[u8],
    input: PrepareFinalReviewResumeInput,
) -> Result<OrchestratorRunRecord, String> {
    if !valid_identifier(&input.project_id, 256)
        || !valid_identifier(&input.worktree_id, 256)
        || !valid_identifier(&input.run_id, 128)
        || !valid_identifier(&input.stage_id, 64)
        || !valid_identifier(&input.approval_id, 128)
        || !valid_identifier(&input.operation_id, 128)
        || !valid_identifier(&input.final_approval_id, 128)
        || input.approval_id == input.final_approval_id
        || input.operation_id == input.approval_id
        || input.operation_id == input.final_approval_id
    {
        return Err("Os identificadores da retomada final são inválidos ou repetidos.".into());
    }
    let directory = worktree_directory(root, &input.project_id, &input.worktree_id)?;
    let mut record = load(&directory, entropy, &input.project_id, &input.worktree_id, &input.run_id)?;
    if record.final_review_resume.is_some() || record.operations.iter().any(|operation| operation.operation_id == input.operation_id)
        || record.decisions.iter().any(|decision| decision.approval_id.as_deref() == Some(input.approval_id.as_str())
            || decision.approval_id.as_deref() == Some(input.final_approval_id.as_str())) {
        return Err("Este run já possui uma retomada final ou um identificador de aprovação reservado.".into());
    }
    if !record.decisions.last().is_some_and(|decision| {
        decision.source == "supervisor" && decision.decision == "revise" && decision.stage_id == input.stage_id
    }) {
        return Err("A retomada exige que a última decisão persistida do Supervisor seja uma solicitação de esclarecimento.".into());
    }
    let (last_executor_report_operation_id, elapsed_ms) = final_review_evidence(&record, &input.stage_id)?;
    let calls_used = record.operations.iter().filter(|operation| operation.stage_id == input.stage_id).count() as u32;
    record.final_review_resume = Some(OrchestratorFinalReviewResume {
        stage_id: input.stage_id,
        approval_id: input.approval_id,
        operation_id: input.operation_id,
        last_executor_report_operation_id,
        final_approval_id: input.final_approval_id,
        state: "awaitingApproval".into(),
        calls_used,
        elapsed_ms,
        user_instruction: None,
    });
    record.updated_at = super::task_coordinator::now_millis();
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn record_final_review_call_limit_decision(
    root: &Path,
    entropy: &[u8],
    input: FinalReviewResumeDecisionInput,
) -> Result<OrchestratorRunRecord, String> {
    if !valid_identifier(&input.project_id, 256)
        || !valid_identifier(&input.worktree_id, 256)
        || !valid_identifier(&input.run_id, 128)
        || !valid_identifier(&input.stage_id, 64)
        || !valid_identifier(&input.approval_id, 128)
        || !matches!(input.decision.as_str(), "continue" | "pause" | "revise")
        || input.instruction.as_ref().is_some_and(|text| text.trim().is_empty() || text.len() > 2_000 || contains_sensitive_value(text))
        || (input.decision == "revise" && input.instruction.is_none())
    {
        return Err("A decisão móvel do limite de chamadas é inválida.".into());
    }
    let directory = worktree_directory(root, &input.project_id, &input.worktree_id)?;
    let mut record = load(&directory, entropy, &input.project_id, &input.worktree_id, &input.run_id)?;
    let resume = record.final_review_resume.as_ref()
        .ok_or("O run não tem uma retomada final aguardando autorização móvel.")?;
    if resume.stage_id != input.stage_id || resume.approval_id != input.approval_id || resume.state != "awaitingApproval"
        || record.decisions.iter().any(|decision| decision.approval_id.as_deref() == Some(input.approval_id.as_str())) {
        return Err("A aprovação móvel não corresponde à retomada aguardando decisão ou já foi consumida.".into());
    }
    let sequence = record.decisions.len() as u32 + 1;
    record.decisions.push(OrchestratorRunDecision {
        sequence,
        stage_id: input.stage_id.clone(),
        source: "user".into(),
        decision: input.decision.clone(),
        operation_id: None,
        request_id: None,
        assistant_message_id: None,
        approval_id: Some(input.approval_id),
        user_instruction: input.instruction.clone(),
        recorded_at: super::task_coordinator::now_millis(),
    });
    let resume = record.final_review_resume.as_mut().ok_or("O estado de retomada desapareceu durante a decisão.")?;
    resume.user_instruction = input.instruction;
    resume.state = if input.decision == "continue" { "authorized" } else { "paused" }.into();
    if input.decision == "continue" {
        // Keep the run paused until the atomic, single-use claim transitions it to running.
        record.status = "paused".into();
    } else {
        if let Some(stage) = record.stages.iter_mut().find(|stage| stage.stage_id == input.stage_id) {
            stage.status = "paused".into();
        }
        record.status = "paused".into();
    }
    record.updated_at = super::task_coordinator::now_millis();
    validate_run(&record)?;
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn claim_final_review_resume(
    root: &Path,
    entropy: &[u8],
    input: ClaimFinalReviewResumeInput,
) -> Result<OrchestratorRunRecord, String> {
    let directory = worktree_directory(root, &input.project_id, &input.worktree_id)?;
    let mut record = load(&directory, entropy, &input.project_id, &input.worktree_id, &input.run_id)?;
    let resume = record.final_review_resume.as_ref()
        .ok_or("O run não tem uma avaliação final autorizada para retomada.")?;
    if resume.stage_id != input.stage_id || resume.approval_id != input.approval_id || resume.state != "authorized"
        || record.status != "paused" || record.operations.iter().any(|operation| operation.operation_id == resume.operation_id) {
        return Err("A retomada final já foi iniciada, não está autorizada ou não corresponde ao run pausado.".into());
    }
    let (last_executor_operation_id, _) = final_review_evidence(&record, &input.stage_id)?;
    if resume.last_executor_report_operation_id != last_executor_operation_id {
        return Err("A evidência da Executora mudou desde a autorização móvel; a retomada foi bloqueada.".into());
    }
    let resume = record.final_review_resume.as_mut().ok_or("O estado de retomada desapareceu durante o claim.")?;
    resume.state = "started".into();
    record.status = "running".into();
    record.finished_at = None;
    if let Some(stage) = record.stages.iter_mut().find(|stage| stage.stage_id == input.stage_id) {
        stage.status = "running".into();
    }
    record.updated_at = super::task_coordinator::now_millis();
    save(root, entropy, &record)?;
    Ok(record)
}

fn valid_identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-'))
}

fn valid_label(value: &str, limit: usize) -> bool {
    !value.trim().is_empty() && value.len() <= limit && !value.chars().any(char::is_control)
}

fn contains_sensitive_value(text: &str) -> bool {
    let lowercase = text.to_ascii_lowercase();
    let mut remaining = lowercase.as_str();
    while let Some(position) = remaining.find("bearer ") {
        let value = &remaining[position + "bearer ".len()..];
        if !value.starts_with("[credencial redigida]") {
            return true;
        }
        remaining = &value["[credencial redigida]".len()..];
    }
    for marker in [
        "api_key",
        "api-key",
        "api key",
        "access_token",
        "access-token",
        "refresh_token",
        "refresh-token",
        "client_secret",
        "client-secret",
        "password",
    ] {
        let mut remaining = lowercase.as_str();
        while let Some(position) = remaining.find(marker) {
            let remainder = &remaining[position + marker.len()..];
            if let Some(separator) = remainder.find(['=', ':']) {
                let value = remainder[separator + 1..].trim_start();
                if value.starts_with("[credencial redigida]") {
                    remaining = &remainder[separator + 1 + "[credencial redigida]".len()..];
                    continue;
                }
                if value.chars().next().is_some_and(|character| {
                    !character.is_whitespace() && !matches!(character, ',' | ';')
                }) {
                    return true;
                }
            }
            remaining = &remaining[position + marker.len()..];
        }
    }
    for prefix in ["sk-", "rk-", "pk-"] {
        let mut remaining = lowercase.as_str();
        while let Some(position) = remaining.find(prefix) {
            let token = &remaining[position + prefix.len()..];
            let length = token
                .chars()
                .take_while(|character| {
                    character.is_ascii_alphanumeric() || matches!(character, '_' | '-')
                })
                .count();
            if length >= 16 {
                return true;
            }
            let step = position + prefix.len();
            remaining = &remaining[step..];
        }
    }
    false
}

fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn worktree_directory(root: &Path, project_id: &str, worktree_id: &str) -> Result<PathBuf, String> {
    if !valid_identifier(project_id, 256) || !valid_identifier(worktree_id, 256) {
        return Err(
            "O contexto do projeto/worktree para persistir o Orchestrator é inválido.".into(),
        );
    }
    Ok(root
        .join("orchestrator-runs")
        .join(digest(project_id))
        .join(digest(worktree_id)))
}

fn run_path(directory: &Path, run_id: &str) -> Result<PathBuf, String> {
    if !valid_identifier(run_id, 128) {
        return Err("O RunId persistido do Orchestrator é inválido.".into());
    }
    Ok(directory.join(format!("{}.dpapi", digest(run_id))))
}

fn ensure_store_directory(root: &Path, directory: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|_| {
        "Não foi possível preparar o armazenamento local do Orchestrator.".to_string()
    })?;
    let root_metadata = fs::symlink_metadata(root)
        .map_err(|_| "O armazenamento local do Orchestrator não está disponível.".to_string())?;
    if !root_metadata.is_dir() || root_metadata.file_type().is_symlink() {
        return Err("O armazenamento do Orchestrator precisa usar diretórios regulares.".into());
    }
    let relative = directory
        .strip_prefix(root)
        .map_err(|_| "O diretório do Orchestrator saiu da raiz autorizada.".to_string())?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
            Ok(_) => {
                return Err(
                    "O armazenamento do Orchestrator não pode conter links simbólicos.".into(),
                )
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current).map_err(|_| {
                    "Não foi possível criar o diretório local do Orchestrator.".to_string()
                })?;
            }
            Err(_) => {
                return Err("Não foi possível validar o diretório local do Orchestrator.".into())
            }
        }
    }
    let directory_metadata = fs::symlink_metadata(directory).map_err(|_| {
        "O diretório de correlação do Orchestrator não está disponível.".to_string()
    })?;
    if !directory_metadata.is_dir() || directory_metadata.file_type().is_symlink() {
        return Err("O armazenamento do Orchestrator precisa usar diretórios regulares.".into());
    }
    let canonical_root = root.canonicalize().map_err(|_| {
        "Não foi possível validar a raiz do armazenamento do Orchestrator.".to_string()
    })?;
    let canonical_directory = directory
        .canonicalize()
        .map_err(|_| "Não foi possível validar o diretório do Orchestrator.".to_string())?;
    if !canonical_directory.starts_with(&canonical_root) {
        return Err("O armazenamento do Orchestrator saiu do diretório local autorizado.".into());
    }
    Ok(canonical_directory)
}

fn validate_model(model: &OrchestratorRunModel) -> Result<(), String> {
    if !valid_label(&model.provider_id, 160)
        || !valid_label(&model.model_id, 200)
        || model
            .variant
            .as_ref()
            .is_some_and(|value| !valid_label(value, 160))
    {
        return Err(
            "A seleção explícita de modelo do Orchestrator não é válida para persistência.".into(),
        );
    }
    Ok(())
}

fn validate_run(record: &OrchestratorRunRecord) -> Result<(), String> {
    if record.schema_version != SCHEMA_VERSION
        || !valid_identifier(&record.project_id, 256)
        || !valid_identifier(&record.worktree_id, 256)
        || !valid_identifier(&record.run_id, 128)
        || !valid_identifier(&record.executor_session_id, 256)
        || !valid_identifier(&record.supervisor_session_id, 256)
        || !valid_identifier(&record.executor_agent_id, 160)
        || !matches!(
            record.status.as_str(),
            "authorized"
                | "running"
                | "awaitingDecision"
                | "completed"
                | "paused"
                | "blocked"
                | "failed"
                | "interrupted"
        )
        || record.stages.is_empty()
        || record.stages.len() > MAX_STAGES_PER_RUN
        || record.operations.len() > MAX_OPERATIONS_PER_RUN
        || record.reports.len() > MAX_REPORTS_PER_RUN
        || record.decisions.len() > MAX_DECISIONS_PER_RUN
    {
        return Err("O registro persistido do Orchestrator não passou na validação.".into());
    }
    validate_model(&record.executor_model)?;
    validate_model(&record.supervisor_model)?;
    let mut stage_ids = std::collections::HashSet::new();
    for stage in &record.stages {
        if !valid_identifier(&stage.stage_id, 64)
            || !valid_label(&stage.title, 160)
            || !matches!(
                stage.status.as_str(),
                "pending"
                    | "running"
                    | "awaitingDecision"
                    | "completed"
                    | "paused"
                    | "blocked"
                    | "failed"
                    | "interrupted"
            )
            || !stage_ids.insert(stage.stage_id.as_str())
        {
            return Err("O estágio persistido do Orchestrator está inválido ou duplicado.".into());
        }
    }
    let mut operation_ids = std::collections::HashSet::new();
    for operation in &record.operations {
        if !valid_identifier(&operation.operation_id, 128)
            || !valid_identifier(&operation.session_id, 256)
            || !valid_identifier(&operation.stage_id, 64)
            || !stage_ids.contains(operation.stage_id.as_str())
            || !matches!(operation.role.as_str(), "supervisor" | "executor")
            || !matches!(
                operation.phase.as_str(),
                "supervisorPlanning"
                    | "executorExecution"
                    | "supervisorReview"
                    | "executorCorrection"
            )
            || !matches!(
                operation.status.as_str(),
                "preparing"
                    | "running"
                    | "unconfirmed"
                    | "cancelling"
                    | "completed"
                    | "failed"
                    | "interrupted"
                    | "cancelled"
            )
            || operation
                .request_id
                .as_ref()
                .is_some_and(|value| !valid_identifier(value, 256))
            || operation
                .assistant_message_id
                .as_ref()
                .is_some_and(|value| !valid_identifier(value, 256))
            || !operation_ids.insert(operation.operation_id.as_str())
        {
            return Err("A operação persistida do Orchestrator está inválida ou duplicada.".into());
        }
    }
    let mut report_operations = std::collections::HashSet::new();
    for report in &record.reports {
        let matching_operation = record
            .operations
            .iter()
            .find(|operation| operation.operation_id == report.operation_id);
        if !valid_identifier(&report.stage_id, 64)
            || !stage_ids.contains(report.stage_id.as_str())
            || !matches!(report.role.as_str(), "executor" | "supervisor")
            || !matches!(
                report.phase.as_str(),
                "executorExecution" | "executorCorrection" | "supervisorReview"
            )
            || !valid_identifier(&report.session_id, 256)
            || !valid_identifier(&report.operation_id, 128)
            || !valid_identifier(&report.request_id, 256)
            || !valid_identifier(&report.assistant_message_id, 256)
            || report.text.trim().is_empty()
            || report.text.len() > MAX_REPORT_BYTES
            || report.text.chars().any(|character| character == '\0')
            || contains_sensitive_value(&report.text)
            || !matching_operation.is_some_and(|operation| {
                operation.stage_id == report.stage_id
                    && operation.session_id == report.session_id
                    && operation.role == report.role
                    && operation.phase == report.phase
                    && operation.status == "completed"
                    && operation.request_id.as_deref() == Some(report.request_id.as_str())
                    && operation.assistant_message_id.as_deref()
                        == Some(report.assistant_message_id.as_str())
            })
            || !report_operations.insert(report.operation_id.as_str())
        {
            return Err(
                "O relatório persistido não corresponde a uma operação confirmada do run.".into(),
            );
        }
    }
    for (index, decision) in record.decisions.iter().enumerate() {
        if decision.sequence != index as u32 + 1
            || !valid_identifier(&decision.stage_id, 64)
            || !stage_ids.contains(decision.stage_id.as_str())
            || !matches!(decision.source.as_str(), "user" | "supervisor")
            || !valid_label(&decision.decision, 40)
            || decision
                .operation_id
                .as_ref()
                .is_some_and(|id| !operation_ids.contains(id.as_str()))
            || decision
                .request_id
                .as_ref()
                .is_some_and(|value| !valid_identifier(value, 256))
            || decision
                .assistant_message_id
                .as_ref()
                .is_some_and(|value| !valid_identifier(value, 256))
            || decision
                .approval_id
                .as_ref()
                .is_some_and(|value| !valid_identifier(value, 128))
            || decision.user_instruction.as_ref().is_some_and(|instruction| {
                instruction.trim().is_empty()
                    || instruction.len() > 2_000
                    || contains_sensitive_value(instruction)
            })
            || (decision.user_instruction.is_some()
                && (decision.source != "user" || decision.decision != "revise"))
            || (decision.source == "user"
                && decision.decision != "authorize"
                && decision.approval_id.is_none())
            || (decision.source == "user"
                && decision.decision == "authorize"
                && decision.approval_id.is_some())
            || (decision.source == "supervisor" && decision.approval_id.is_some())
        {
            return Err("A decisão persistida do Orchestrator não corresponde ao run.".into());
        }
    }
    if let Some(resume) = &record.final_review_resume {
        let resume_operation = record
            .operations
            .iter()
            .find(|operation| operation.operation_id == resume.operation_id);
        let last_executor_report = record
            .reports
            .iter()
            .find(|report| report.operation_id == resume.last_executor_report_operation_id);
        let call_limit_decision = record.decisions.iter().find(|decision| {
            decision.source == "user"
                && decision.decision == "continue"
                && decision.stage_id == resume.stage_id
                && decision.approval_id.as_deref() == Some(resume.approval_id.as_str())
        });
        if !valid_identifier(&resume.stage_id, 64)
            || !stage_ids.contains(resume.stage_id.as_str())
            || !valid_identifier(&resume.approval_id, 128)
            || !valid_identifier(&resume.operation_id, 128)
            || !valid_identifier(&resume.last_executor_report_operation_id, 128)
            || !valid_identifier(&resume.final_approval_id, 128)
            || resume.approval_id == resume.final_approval_id
            || resume.calls_used != MAX_INITIAL_CALLS_PER_STAGE as u32
            || !matches!(
                resume.state.as_str(),
                "awaitingApproval"
                    | "authorized"
                    | "started"
                    | "running"
                    | "awaitingStageApproval"
                    | "paused"
                    | "blocked"
                    | "interrupted"
                    | "completed"
            )
            || resume.user_instruction.as_ref().is_some_and(|instruction| {
                instruction.trim().is_empty()
                    || instruction.len() > 2_000
                    || contains_sensitive_value(instruction)
            })
            || !last_executor_report.is_some_and(|report| {
                report.stage_id == resume.stage_id
                    && report.role == "executor"
                    && report.phase == "executorCorrection"
                    && record.operations.iter().any(|operation| {
                        operation.operation_id == report.operation_id
                            && operation.stage_id == report.stage_id
                            && operation.role == "executor"
                            && operation.phase == "executorCorrection"
                            && operation.status == "completed"
                    })
            })
            || resume_operation.is_some_and(|operation| {
                operation.stage_id != resume.stage_id
                    || operation.role != "supervisor"
                    || operation.phase != "supervisorReview"
                    || operation.session_id != record.supervisor_session_id
                    || operation.agent_id.as_deref() != Some("plan")
                    || operation.provider_id.as_deref()
                        != Some(record.supervisor_model.provider_id.as_str())
                    || operation.model_id.as_deref()
                        != Some(record.supervisor_model.model_id.as_str())
                    || operation.variant != record.supervisor_model.variant
            })
            || (matches!(resume.state.as_str(), "awaitingApproval" | "authorized")
                && resume_operation.is_some())
            || (matches!(resume.state.as_str(), "running" | "awaitingStageApproval" | "completed")
                && resume_operation.is_none())
            || (matches!(resume.state.as_str(), "authorized" | "started" | "running" | "awaitingStageApproval" | "completed")
                && !record.decisions.iter().any(|decision| {
                    decision.source == "user"
                        && decision.decision == "continue"
                        && decision.approval_id.as_deref() == Some(resume.approval_id.as_str())
                        && decision.stage_id == resume.stage_id
                }))
            || (matches!(resume.state.as_str(), "awaitingStageApproval" | "completed")
                && !record.reports.iter().any(|report| report.operation_id == resume.operation_id
                    && report.role == "supervisor"
                    && report.phase == "supervisorReview"))
            || (resume.state == "awaitingStageApproval"
                && !record.decisions.iter().any(|decision| decision.source == "supervisor"
                    && decision.decision == "approved"
                    && decision.operation_id.as_deref() == Some(resume.operation_id.as_str())))
            || (resume.state == "completed"
                && !record.decisions.iter().any(|decision| decision.source == "user"
                    && decision.decision == "approve"
                    && decision.approval_id.as_deref() == Some(resume.final_approval_id.as_str())))
            || (matches!(resume.state.as_str(), "authorized" | "started" | "running" | "awaitingStageApproval" | "interrupted" | "completed")
                && call_limit_decision.is_none())
            || (resume.state == "awaitingApproval"
                && record.decisions.iter().any(|decision| decision.approval_id.as_deref() == Some(resume.approval_id.as_str())))
        {
            return Err("O estado de retomada da avaliação final não corresponde ao run e às evidências persistidas.".into());
        }
    }
    Ok(())
}

fn load(
    directory: &Path,
    entropy: &[u8],
    project_id: &str,
    worktree_id: &str,
    run_id: &str,
) -> Result<OrchestratorRunRecord, String> {
    let path = run_path(directory, run_id)?;
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "O run persistido do Orchestrator não foi encontrado.".to_string())?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > (MAX_RUN_RECORD_BYTES + 4096) as u64
    {
        return Err(
            "O arquivo de estado do Orchestrator não é regular ou excede o limite permitido."
                .into(),
        );
    }
    let root = directory.canonicalize().map_err(|_| {
        "Não foi possível validar o diretório de estado do Orchestrator.".to_string()
    })?;
    let canonical = path.canonicalize().map_err(|_| {
        "Não foi possível localizar o arquivo de estado do Orchestrator.".to_string()
    })?;
    if !canonical.starts_with(&root) {
        return Err("O arquivo de estado do Orchestrator saiu de sua worktree isolada.".into());
    }
    let encrypted =
        Zeroizing::new(fs::read(canonical).map_err(|_| {
            "Não foi possível ler o estado persistido do Orchestrator.".to_string()
        })?);
    let plaintext = super::mobile_bridge::pairing_store::unprotect(&encrypted, entropy)?;
    let mut record: OrchestratorRunRecord = serde_json::from_slice(&plaintext)
        .map_err(|_| "O estado persistido do Orchestrator está corrompido.".to_string())?;
    if record.schema_version == LEGACY_SCHEMA_VERSION {
        record.schema_version = SCHEMA_VERSION;
    }
    validate_run(&record)?;
    if record.project_id != project_id
        || record.worktree_id != worktree_id
        || record.run_id != run_id
    {
        return Err(
            "O estado recuperado não pertence ao projeto, worktree e RunId solicitados.".into(),
        );
    }
    Ok(record)
}

fn save(root: &Path, entropy: &[u8], record: &OrchestratorRunRecord) -> Result<(), String> {
    validate_run(record)?;
    let directory = worktree_directory(root, &record.project_id, &record.worktree_id)?;
    let directory = ensure_store_directory(root, &directory)?;
    let destination = run_path(&directory, &record.run_id)?;
    let plaintext = Zeroizing::new(
        serde_json::to_vec(record)
            .map_err(|_| "Não foi possível serializar o estado do Orchestrator.".to_string())?,
    );
    if plaintext.len() > MAX_RUN_RECORD_BYTES {
        return Err("O estado do Orchestrator excede o limite permitido.".into());
    }
    let encrypted = super::mobile_bridge::pairing_store::protect(&plaintext, entropy)?;
    if encrypted.len() > MAX_RUN_RECORD_BYTES + 4096 {
        return Err("O estado protegido do Orchestrator excede o limite permitido.".into());
    }
    let mut total_bytes = 0_u64;
    let mut run_count = 0_usize;
    let mut previous_size = 0_u64;
    for entry in fs::read_dir(&directory).map_err(|_| {
        "Não foi possível conferir o limite do armazenamento do Orchestrator.".to_string()
    })? {
        let entry = entry
            .map_err(|_| "Não foi possível conferir um arquivo do Orchestrator.".to_string())?;
        if entry
            .path()
            .extension()
            .and_then(|extension| extension.to_str())
            != Some("dpapi")
        {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|_| "Não foi possível validar o tamanho de um run salvo.".to_string())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err("O armazenamento do Orchestrator contém um registro não regular.".into());
        }
        run_count += 1;
        total_bytes = total_bytes.saturating_add(metadata.len());
        if entry.path() == destination {
            previous_size = metadata.len();
        }
    }
    if previous_size == 0 && run_count >= MAX_RUNS_PER_WORKTREE {
        return Err("O limite de runs persistidos nesta worktree foi atingido; nenhum registro antigo foi removido.".into());
    }
    if total_bytes
        .saturating_sub(previous_size)
        .saturating_add(encrypted.len() as u64)
        > MAX_TOTAL_RUN_STORE_BYTES
    {
        return Err("O limite total do armazenamento do Orchestrator foi atingido; nenhum registro antigo foi removido.".into());
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = directory.join(format!(
        ".{}.{}.{}.tmp",
        digest(&record.run_id),
        std::process::id(),
        nonce
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "Não foi possível criar o arquivo temporário do Orchestrator.".to_string())?;
    if file.write_all(&encrypted).is_err() || file.sync_all().is_err() {
        drop(file);
        let _ = fs::remove_file(&temporary);
        return Err("Não foi possível persistir o estado do Orchestrator.".into());
    }
    drop(file);
    if let Err(error) =
        super::mobile_bridge::pairing_store::replace_atomically(&temporary, &destination)
    {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

pub(crate) fn begin(
    root: &Path,
    entropy: &[u8],
    input: BeginOrchestratorRunInput,
) -> Result<OrchestratorRunRecord, String> {
    if !valid_identifier(&input.project_id, 256)
        || !valid_identifier(&input.worktree_id, 256)
        || !valid_identifier(&input.run_id, 128)
        || !valid_identifier(&input.executor_session_id, 256)
        || !valid_identifier(&input.supervisor_session_id, 256)
        || !valid_identifier(&input.executor_agent_id, 160)
        || input.stages.is_empty()
        || input.stages.len() > MAX_STAGES_PER_RUN
    {
        return Err("Os dados do novo run Orchestrator são inválidos.".into());
    }
    validate_model(&input.executor_model)?;
    validate_model(&input.supervisor_model)?;
    let mut record = OrchestratorRunRecord {
        schema_version: SCHEMA_VERSION,
        project_id: input.project_id,
        worktree_id: input.worktree_id,
        run_id: input.run_id,
        executor_session_id: input.executor_session_id,
        supervisor_session_id: input.supervisor_session_id,
        executor_agent_id: input.executor_agent_id,
        executor_model: input.executor_model,
        supervisor_model: input.supervisor_model,
        status: "authorized".into(),
        stages: input
            .stages
            .into_iter()
            .map(|mut stage| {
                stage.status = "pending".into();
                stage
            })
            .collect(),
        operations: Vec::new(),
        reports: Vec::new(),
        decisions: vec![OrchestratorRunDecision {
            sequence: 1,
            stage_id: "".into(),
            source: "user".into(),
            decision: "authorize".into(),
            operation_id: None,
            request_id: None,
            assistant_message_id: None,
            approval_id: None,
            user_instruction: None,
            recorded_at: super::task_coordinator::now_millis(),
        }],
        final_review_resume: None,
        authorized_at: super::task_coordinator::now_millis(),
        updated_at: super::task_coordinator::now_millis(),
        finished_at: None,
    };
    // The user authorized the plan as a whole; associate that decision with its first stage.
    if let Some(first) = record.stages.first() {
        record.decisions[0].stage_id = first.stage_id.clone();
    }
    validate_run(&record)?;
    let directory = worktree_directory(root, &record.project_id, &record.worktree_id)?;
    ensure_store_directory(root, &directory)?;
    let path = run_path(&directory, &record.run_id)?;
    if path.exists() {
        return Err("Este RunId já tem um registro e não será reutilizado.".into());
    }
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn record_operation(
    root: &Path,
    entropy: &[u8],
    operation: &super::task_coordinator::TaskOperation,
) -> Result<(), String> {
    let Some(context) = operation.orchestrator_context.as_ref() else {
        return Ok(());
    };
    let (Some(project_id), Some(worktree_id), Some(session_id)) = (
        operation.project_id.as_deref(),
        operation.worktree_id.as_deref(),
        operation.session_id.as_deref(),
    ) else {
        return Err(
            "A operação Orchestrator não está vinculada a projeto, worktree e sessão.".into(),
        );
    };
    let directory = worktree_directory(root, project_id, worktree_id)?;
    let mut record = load(
        &directory,
        entropy,
        project_id,
        worktree_id,
        &context.run_id,
    )?;
    if !record
        .stages
        .iter()
        .any(|stage| stage.stage_id == context.stage_id)
    {
        return Err("O StageId da operação não pertence ao run autorizado.".into());
    }
    let valid_role_phase = match context.role.as_str() {
        "executor" => matches!(
            context.phase.as_str(),
            "executorExecution" | "executorCorrection"
        ),
        "supervisor" => matches!(
            context.phase.as_str(),
            "supervisorPlanning" | "supervisorReview"
        ),
        _ => false,
    };
    if !valid_role_phase {
        return Err(
            "O papel e a fase da operação não correspondem ao contrato do Orchestrator.".into(),
        );
    }
    let expected_session = if context.role == "executor" {
        &record.executor_session_id
    } else {
        &record.supervisor_session_id
    };
    let expected_agent = if context.role == "executor" {
        record.executor_agent_id.as_str()
    } else {
        "plan"
    };
    let expected_model = if context.role == "executor" {
        &record.executor_model
    } else {
        &record.supervisor_model
    };
    if session_id != expected_session
        || operation.agent_id.as_deref() != Some(expected_agent)
        || operation.provider_id.as_deref() != Some(expected_model.provider_id.as_str())
        || operation.model_id.as_deref() != Some(expected_model.model_id.as_str())
        || operation.variant.as_deref() != expected_model.variant.as_deref()
    {
        return Err(
            "A operação não corresponde ao papel, sessão, agente e modelo autorizados no run."
                .into(),
        );
    }
    if let Some(resume) = &record.final_review_resume {
        let existing_resume_operation = record
            .operations
            .iter()
            .any(|existing| existing.operation_id == resume.operation_id);
        if context.stage_id != resume.stage_id
            || context.role != "supervisor"
            || context.phase != "supervisorReview"
            || operation.operation_id != resume.operation_id
            || !matches!(resume.state.as_str(), "started" | "running")
            || (resume.state == "started" && existing_resume_operation)
            || (resume.state == "running" && !existing_resume_operation)
        {
            return Err("O run pausado só permite a operação SupervisorReview reservada para a retomada final.".into());
        }
    }
    let next = OrchestratorRunOperation {
        operation_id: operation.operation_id.clone(),
        stage_id: context.stage_id.clone(),
        session_id: session_id.to_string(),
        role: context.role.clone(),
        phase: context.phase.clone(),
        agent_id: operation.agent_id.clone(),
        provider_id: operation.provider_id.clone(),
        model_id: operation.model_id.clone(),
        variant: operation.variant.clone(),
        request_id: operation.request_id.clone(),
        assistant_message_id: operation
            .result
            .as_ref()
            .and_then(|result| result.assistant_message_id.clone()),
        status: format!("{:?}", operation.status).to_lowercase(),
        started_at: operation.started_at,
        finished_at: operation.finished_at,
    };
    if let Some(existing) = record
        .operations
        .iter_mut()
        .find(|existing| existing.operation_id == next.operation_id)
    {
        if operation.status == super::task_coordinator::OperationStatus::Preparing {
            return Err("O OperationId já foi persistido e não pode iniciar uma chamada duplicada.".into());
        }
        if existing.session_id != next.session_id
            || existing.role != next.role
            || existing.phase != next.phase
            || (existing.request_id.is_some() && existing.request_id != next.request_id)
            || (existing.assistant_message_id.is_some()
                && existing.assistant_message_id != next.assistant_message_id)
        {
            return Err("A atualização tentou alterar a correlação imutável da operação.".into());
        }
        *existing = next;
    } else {
        if record.operations.len() >= MAX_OPERATIONS_PER_RUN {
            return Err("O limite de operações correlacionadas deste run foi atingido.".into());
        }
        record.operations.push(next);
    }
    if let Some(resume) = record.final_review_resume.as_mut() {
        if resume.operation_id == operation.operation_id && resume.state == "started" {
            resume.state = "running".into();
        }
    }
    if operation.status.is_active() {
        if let Some(stage) = record
            .stages
            .iter_mut()
            .find(|stage| stage.stage_id == context.stage_id)
        {
            stage.status = "running".into();
        }
    }
    record.updated_at = super::task_coordinator::now_millis();
    if operation.status.is_active() {
        record.status = "running".into();
    }
    save(root, entropy, &record)
}

pub(crate) fn record_decision(
    root: &Path,
    entropy: &[u8],
    input: RecordOrchestratorDecisionInput,
) -> Result<OrchestratorRunRecord, String> {
    if !valid_identifier(&input.project_id, 256)
        || !valid_identifier(&input.worktree_id, 256)
        || !valid_identifier(&input.run_id, 128)
        || !valid_identifier(&input.stage_id, 64)
        || !matches!(input.source.as_str(), "user" | "supervisor")
    {
        return Err("A decisão do Orchestrator tem identificadores inválidos.".into());
    }
    let allowed = if input.source == "supervisor" {
        matches!(input.decision.as_str(), "approved" | "revise" | "blocked")
    } else {
        matches!(
            input.decision.as_str(),
            "approve" | "revise" | "pause" | "continue" | "authorize"
        )
    };
    if !allowed {
        return Err("A decisão do Orchestrator não pertence ao contrato do papel.".into());
    }
    if (input.source == "user" && input.decision != "authorize" && input.approval_id.is_none())
        || (input.source == "user" && input.decision == "authorize" && input.approval_id.is_some())
        || (input.source == "supervisor" && input.approval_id.is_some())
        || input
            .approval_id
            .as_ref()
            .is_some_and(|value| !valid_identifier(value, 128))
    {
        return Err(
            "A decisão do usuário não está vinculada ao ApprovalId autenticado esperado.".into(),
        );
    }
    let directory = worktree_directory(root, &input.project_id, &input.worktree_id)?;
    let mut record = load(
        &directory,
        entropy,
        &input.project_id,
        &input.worktree_id,
        &input.run_id,
    )?;
    let resumed_review_operation = record.final_review_resume.as_ref().and_then(|resume| {
        (input.source == "supervisor"
            && input.stage_id == resume.stage_id
            && input.operation_id.as_deref() == Some(resume.operation_id.as_str())
            && resume.state == "running")
            .then(|| resume.operation_id.clone())
    });
    let resumed_stage_approval = record.final_review_resume.as_ref().is_some_and(|resume| {
        input.source == "user"
            && input.stage_id == resume.stage_id
            && resume.state == "awaitingStageApproval"
            && input.approval_id.as_deref() == Some(resume.final_approval_id.as_str())
    });
    if resumed_stage_approval && input.decision == "revise"
        && input.user_instruction.as_ref().is_none_or(|instruction| {
            instruction.trim().is_empty() || instruction.len() > 2_000 || contains_sensitive_value(instruction)
        }) {
        return Err("A revisão móvel final precisa de uma instrução explícita e segura.".into());
    }
    if let Some(resume) = &record.final_review_resume {
        if input.stage_id == resume.stage_id {
            if input.source == "supervisor" && resumed_review_operation.is_none() {
                return Err("O run pausado só aceita a decisão da avaliação final correlacionada.".into());
            }
            if input.source == "user" {
                let valid_stage_decision = resumed_stage_approval
                    && matches!(input.decision.as_str(), "approve" | "pause" | "revise");
                if input.decision == "continue"
                    || (matches!(input.decision.as_str(), "approve" | "pause" | "revise") && !valid_stage_decision) {
                    return Err("A autorização de +5 chamadas e a aprovação final da etapa são decisões distintas.".into());
                }
            }
        }
    }
    if !record
        .stages
        .iter()
        .any(|stage| stage.stage_id == input.stage_id)
    {
        return Err("A decisão aponta para um StageId que não pertence ao run.".into());
    }
    if input.source == "supervisor" {
        let operation_id = input
            .operation_id
            .as_deref()
            .ok_or("A decisão do Supervisor não está vinculada a um OperationId.")?;
        let operation = record
            .operations
            .iter()
            .find(|operation| operation.operation_id == operation_id)
            .ok_or("A decisão do Supervisor não corresponde a uma operação registrada.")?;
        if operation.role != "supervisor"
            || operation.phase != "supervisorReview"
            || operation.session_id != record.supervisor_session_id
            || operation.request_id != input.request_id
            || operation.assistant_message_id != input.assistant_message_id
            || operation.request_id.is_none()
            || operation.assistant_message_id.is_none()
        {
            return Err("A decisão do Supervisor não corresponde à sessão, fase, RequestId e AssistantMessageId registrados.".into());
        }
        let report = record
            .reports
            .iter()
            .find(|report| report.operation_id == operation_id)
            .ok_or(
                "A decisão do Supervisor não possui relatório público persistido para verificação.",
            )?;
        let parsed_report: serde_json::Value =
            serde_json::from_str(&report.text).map_err(|_| {
                "O relatório do Supervisor não contém uma decisão estruturada verificável."
                    .to_string()
            })?;
        if parsed_report
            .get("decision")
            .and_then(serde_json::Value::as_str)
            != Some(input.decision.as_str())
        {
            return Err(
                "A decisão registrada não corresponde ao relatório público do Supervisor.".into(),
            );
        }
    } else if matches!(input.decision.as_str(), "approve" | "revise") {
        let stage = record
            .stages
            .iter()
            .find(|stage| stage.stage_id == input.stage_id)
            .ok_or("A decisão aponta para uma etapa ausente do run.")?;
        if stage.status != "awaitingDecision" {
            return Err("A etapa não está aguardando uma decisão explícita do usuário.".into());
        }
    }
    let final_user_instruction = input.user_instruction.clone();
    let sequence = record.decisions.len() as u32 + 1;
    record.decisions.push(OrchestratorRunDecision {
        sequence,
        stage_id: input.stage_id.clone(),
        source: input.source.clone(),
        decision: input.decision.clone(),
        operation_id: input.operation_id,
        request_id: input.request_id,
        assistant_message_id: input.assistant_message_id,
        approval_id: input.approval_id,
        user_instruction: input.user_instruction,
        recorded_at: super::task_coordinator::now_millis(),
    });
    if input.source == "supervisor" {
        let stage = record
            .stages
            .iter_mut()
            .find(|stage| stage.stage_id == input.stage_id)
            .ok_or("A decisão aponta para uma etapa ausente do run.")?;
        stage.status = match input.decision.as_str() {
            "revise" => "running",
            "approved" => "awaitingDecision",
            "blocked" => "blocked",
            _ => unreachable!(),
        }
        .into();
        if input.decision == "blocked" {
            record.status = "blocked".into();
        } else if input.decision == "approved" {
            record.status = "awaitingDecision".into();
        } else {
            record.status = "running".into();
        }
    } else {
        match input.decision.as_str() {
            "approve" => {
                if let Some(stage) = record
                    .stages
                    .iter_mut()
                    .find(|stage| stage.stage_id == input.stage_id)
                {
                    stage.status = "completed".into();
                }
                record.status = if record
                    .stages
                    .iter()
                    .all(|stage| stage.status == "completed")
                {
                    "completed"
                } else {
                    "running"
                }
                .into();
            }
            "revise" | "continue" => record.status = "running".into(),
            "pause" => {
                if let Some(stage) = record
                    .stages
                    .iter_mut()
                    .find(|stage| stage.stage_id == input.stage_id)
                {
                    stage.status = "paused".into();
                }
                record.status = "paused".into();
            }
            "authorize" => record.status = "authorized".into(),
            _ => unreachable!(),
        }
    }
    if resumed_review_operation.is_some() {
        if let Some(resume) = record.final_review_resume.as_mut() {
            resume.state = match input.decision.as_str() {
                "approved" => "awaitingStageApproval",
                "revise" => "paused",
                "blocked" => "blocked",
                _ => unreachable!(),
            }
            .into();
        }
        if input.decision == "revise" {
            if let Some(stage) = record.stages.iter_mut().find(|stage| stage.stage_id == input.stage_id) {
                stage.status = "paused".into();
            }
            record.status = "paused".into();
        }
    }
    if resumed_stage_approval {
        let approved = input.decision == "approve";
        if let Some(resume) = record.final_review_resume.as_mut() {
            resume.state = if approved { "completed" } else { "paused" }.into();
            resume.user_instruction = final_user_instruction;
        }
        if !approved {
            if let Some(stage) = record.stages.iter_mut().find(|stage| stage.stage_id == input.stage_id) {
                stage.status = "paused".into();
            }
            record.status = "paused".into();
        }
    }
    record.updated_at = super::task_coordinator::now_millis();
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn record_report(
    root: &Path,
    entropy: &[u8],
    input: RecordOrchestratorReportInput,
) -> Result<OrchestratorRunRecord, String> {
    if !valid_identifier(&input.project_id, 256)
        || !valid_identifier(&input.worktree_id, 256)
        || !valid_identifier(&input.run_id, 128)
        || !valid_identifier(&input.stage_id, 64)
        || !matches!(input.role.as_str(), "executor" | "supervisor")
        || !matches!(
            input.phase.as_str(),
            "executorExecution" | "executorCorrection" | "supervisorReview"
        )
        || !valid_identifier(&input.session_id, 256)
        || !valid_identifier(&input.operation_id, 128)
        || !valid_identifier(&input.request_id, 256)
        || !valid_identifier(&input.assistant_message_id, 256)
        || input.text.trim().is_empty()
        || input.text.len() > MAX_REPORT_BYTES
        || input.text.chars().any(|character| character == '\0')
        || contains_sensitive_value(&input.text)
    {
        return Err("O relatório do Orchestrator está vazio, excede o limite ou contém identificadores inválidos.".into());
    }
    let directory = worktree_directory(root, &input.project_id, &input.worktree_id)?;
    let mut record = load(
        &directory,
        entropy,
        &input.project_id,
        &input.worktree_id,
        &input.run_id,
    )?;
    let operation = record
        .operations
        .iter()
        .find(|operation| operation.operation_id == input.operation_id)
        .ok_or("O relatório não corresponde a uma operação persistida.")?;
    if operation.stage_id != input.stage_id
        || operation.role != input.role
        || operation.phase != input.phase
        || operation.session_id != input.session_id
        || operation.status != "completed"
        || operation.request_id.as_deref() != Some(input.request_id.as_str())
        || operation.assistant_message_id.as_deref() != Some(input.assistant_message_id.as_str())
        || record
            .reports
            .iter()
            .any(|report| report.operation_id == input.operation_id)
    {
        return Err("A correlação do relatório não coincide com a operação verificada ou já foi registrada.".into());
    }
    if record.reports.len() >= MAX_REPORTS_PER_RUN {
        return Err("O limite de relatórios correlacionados deste run foi atingido.".into());
    }
    record.reports.push(OrchestratorRunReport {
        stage_id: input.stage_id,
        role: input.role,
        phase: input.phase,
        session_id: input.session_id,
        operation_id: input.operation_id,
        request_id: input.request_id,
        assistant_message_id: input.assistant_message_id,
        text: input.text,
        recorded_at: super::task_coordinator::now_millis(),
    });
    record.updated_at = super::task_coordinator::now_millis();
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn finish(
    root: &Path,
    entropy: &[u8],
    project_id: &str,
    worktree_id: &str,
    run_id: &str,
    status: &str,
) -> Result<OrchestratorRunRecord, String> {
    if !matches!(
        status,
        "completed" | "paused" | "blocked" | "failed" | "interrupted" | "awaitingDecision"
    ) {
        return Err("O estado terminal do run Orchestrator não é válido.".into());
    }
    let directory = worktree_directory(root, project_id, worktree_id)?;
    let mut record = load(&directory, entropy, project_id, worktree_id, run_id)?;
    record.status = status.into();
    record.updated_at = super::task_coordinator::now_millis();
    record.finished_at = Some(record.updated_at);
    save(root, entropy, &record)?;
    Ok(record)
}

pub(crate) fn list(
    root: &Path,
    entropy: &[u8],
    project_id: &str,
    worktree_id: &str,
    active_runs: &std::collections::HashSet<String>,
) -> Result<Vec<OrchestratorRunRecord>, String> {
    let directory = worktree_directory(root, project_id, worktree_id)?;
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let directory = ensure_store_directory(root, &directory)?;
    let mut runs = Vec::new();
    for entry in fs::read_dir(&directory)
        .map_err(|_| "Não foi possível listar os runs do Orchestrator.".to_string())?
        .take(MAX_RUNS_PER_WORKTREE + 1)
    {
        let entry = entry.map_err(|_| "Não foi possível ler um registro de run.".to_string())?;
        if entry.path().extension().and_then(|ext| ext.to_str()) != Some("dpapi") {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|_| "Não foi possível validar um registro de run.".to_string())?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() > (MAX_RUN_RECORD_BYTES + 4096) as u64
        {
            return Err("Um registro de run não é regular ou excede o limite seguro.".into());
        }
        let encrypted = Zeroizing::new(
            fs::read(entry.path())
                .map_err(|_| "Não foi possível ler um registro de run.".to_string())?,
        );
        let plaintext = super::mobile_bridge::pairing_store::unprotect(&encrypted, entropy)?;
        let mut record: OrchestratorRunRecord = serde_json::from_slice(&plaintext)
            .map_err(|_| "Um registro de run está corrompido.".to_string())?;
        if record.schema_version == LEGACY_SCHEMA_VERSION {
            record.schema_version = SCHEMA_VERSION;
        }
        validate_run(&record)?;
        if record.project_id != project_id || record.worktree_id != worktree_id {
            return Err(
                "Um registro recuperado não pertence ao projeto/worktree solicitado.".into(),
            );
        }
        if run_path(&directory, &record.run_id)? != entry.path() {
            return Err("O nome do arquivo persistido não corresponde ao RunId validado.".into());
        }
        let active_key = format!(
            "{}\u{0}{}\u{0}{}",
            record.project_id, record.worktree_id, record.run_id
        );
        if matches!(record.status.as_str(), "authorized" | "running")
            && !active_runs.contains(&active_key)
        {
            record.status = "interrupted".into();
            record.updated_at = super::task_coordinator::now_millis();
            record.finished_at = Some(record.updated_at);
            for operation in &mut record.operations {
                if matches!(
                    operation.status.as_str(),
                    "preparing" | "running" | "unconfirmed" | "cancelling"
                ) {
                    operation.status = "interrupted".into();
                    operation.finished_at = Some(record.updated_at);
                }
            }
            for stage in &mut record.stages {
                if stage.status == "running" {
                    stage.status = "interrupted".into();
                }
            }
            if let Some(resume) = record.final_review_resume.as_mut() {
                if matches!(resume.state.as_str(), "started" | "running") {
                    resume.state = "interrupted".into();
                }
            }
            save(root, entropy, &record)?;
        }
        runs.push(record);
        if runs.len() > MAX_RUNS_PER_WORKTREE {
            return Err("O limite de runs persistidos nesta worktree foi atingido.".into());
        }
    }
    runs.sort_by_key(|run| run.authorized_at);
    Ok(runs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_coordinator::{
        OperationStatus, OrchestratorOperationContext, TaskOperation, TaskOperationResult,
    };
    use std::collections::HashSet;

    fn test_root() -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "normandy-orchestrator-store-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("unique test storage directory");
        root
    }

    fn begin_input() -> BeginOrchestratorRunInput {
        BeginOrchestratorRunInput {
            project_id: "project-a".into(),
            worktree_id: "worktree-a".into(),
            run_id: "run-a".into(),
            executor_session_id: "session-executor".into(),
            supervisor_session_id: "session-supervisor".into(),
            executor_agent_id: "build".into(),
            executor_model: OrchestratorRunModel {
                provider_id: "provider-a".into(),
                model_id: "executor-model".into(),
                variant: None,
            },
            supervisor_model: OrchestratorRunModel {
                provider_id: "provider-b".into(),
                model_id: "supervisor-model".into(),
                variant: None,
            },
            stages: vec![OrchestratorRunStage {
                stage_id: "stage-a".into(),
                title: "Stage A".into(),
                status: "pending".into(),
            }],
        }
    }

    fn supervisor_operation() -> TaskOperation {
        TaskOperation {
            operation_id: "operation-supervisor".into(),
            instance_id: "instance-a".into(),
            kind: "chat".into(),
            request_id: Some("request-a".into()),
            project_id: Some("project-a".into()),
            worktree_id: Some("worktree-a".into()),
            session_id: Some("session-supervisor".into()),
            instance: "project".into(),
            directory: "C:\\project".into(),
            provider_id: Some("provider-b".into()),
            model_id: Some("supervisor-model".into()),
            variant: None,
            agent_id: Some("plan".into()),
            orchestrator_context: Some(OrchestratorOperationContext {
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                role: "supervisor".into(),
                phase: "supervisorReview".into(),
            }),
            status: OperationStatus::Completed,
            monitoring_ready: true,
            progress: None,
            last_event_timestamp: None,
            started_at: 1,
            finished_at: Some(2),
            error: None,
            result: Some(TaskOperationResult {
                assistant_message_id: Some("assistant-a".into()),
                outcome: OperationStatus::Completed,
            }),
        }
    }

    fn paused_final_review_run(root: &Path, entropy: &[u8]) -> OrchestratorRunRecord {
        paused_final_review_run_with_ids(root, entropy, "run-a", "stage-a")
    }

    fn paused_final_review_run_with_ids(
        root: &Path,
        entropy: &[u8],
        run_id: &str,
        stage_id: &str,
    ) -> OrchestratorRunRecord {
        let mut input = begin_input();
        input.run_id = run_id.into();
        input.stages[0].stage_id = stage_id.into();
        begin(root, entropy, input).expect("begin final review fixture");
        let reports = [
            ("executor", "executorExecution", "op-executor-draft", "req-executor-draft", "msg-executor-draft", "Relatório DRAFT persistido."),
            ("supervisor", "supervisorReview", "op-supervisor-review-1", "req-supervisor-review-1", "msg-supervisor-review-1", r#"{"decision":"revise","correction":"Solicite a linha final após o primeiro relatório."}"#),
            ("executor", "executorCorrection", "op-executor-final", "req-executor-final", "msg-executor-final", "Relatório da linha final persistido."),
            ("supervisor", "supervisorReview", "op-supervisor-review-2", "req-supervisor-review-2", "msg-supervisor-review-2", r#"{"decision":"revise","correction":"Esclareça a leitura literal do DRAFT e confirme o escopo restrito; não altere o artefato."}"#),
            ("executor", "executorCorrection", "op-executor-clarification", "req-executor-clarification", "msg-executor-clarification", "Esclarecimento final correlacionado; nenhuma ferramenta ou caminho adicional foi usado."),
        ];
        for (index, (role, phase, operation_id, request_id, assistant_message_id, text)) in reports.into_iter().enumerate() {
            let (session_id, agent_id, provider_id, model_id) = if role == "executor" {
                ("session-executor", "build", "provider-a", "executor-model")
            } else {
                ("session-supervisor", "plan", "provider-b", "supervisor-model")
            };
            let operation = TaskOperation {
                operation_id: operation_id.into(),
                instance_id: "instance-a".into(),
                kind: "chat".into(),
                request_id: Some(request_id.into()),
                project_id: Some("project-a".into()),
                worktree_id: Some("worktree-a".into()),
                session_id: Some(session_id.into()),
                instance: "project".into(),
                directory: "C:\\project".into(),
                provider_id: Some(provider_id.into()),
                model_id: Some(model_id.into()),
                variant: None,
                agent_id: Some(agent_id.into()),
                orchestrator_context: Some(OrchestratorOperationContext {
                    run_id: run_id.into(),
                    stage_id: stage_id.into(),
                    role: role.into(),
                    phase: phase.into(),
                }),
                status: OperationStatus::Completed,
                monitoring_ready: true,
                progress: None,
                last_event_timestamp: None,
                started_at: 1_000 + index as u64 * 1_000,
                finished_at: Some(1_100 + index as u64 * 1_000),
                error: None,
                result: Some(TaskOperationResult {
                    assistant_message_id: Some(assistant_message_id.into()),
                    outcome: OperationStatus::Completed,
                }),
            };
            record_operation(root, entropy, &operation).expect("persist final review fixture operation");
            record_report(
                root,
                entropy,
                RecordOrchestratorReportInput {
                    project_id: "project-a".into(),
                    worktree_id: "worktree-a".into(),
                    run_id: run_id.into(),
                    stage_id: stage_id.into(),
                    role: role.into(),
                    phase: phase.into(),
                    session_id: session_id.into(),
                    operation_id: operation_id.into(),
                    request_id: request_id.into(),
                    assistant_message_id: assistant_message_id.into(),
                    text: text.into(),
                },
            )
            .expect("persist final review fixture report");
            if role == "supervisor" {
                record_decision(
                    root,
                    entropy,
                    RecordOrchestratorDecisionInput {
                        project_id: "project-a".into(),
                        worktree_id: "worktree-a".into(),
                        run_id: run_id.into(),
                        stage_id: stage_id.into(),
                        source: "supervisor".into(),
                        decision: "revise".into(),
                        operation_id: Some(operation_id.into()),
                        request_id: Some(request_id.into()),
                        assistant_message_id: Some(assistant_message_id.into()),
                        approval_id: None,
                        user_instruction: None,
                    },
                )
                .expect("persist supervisor revision decision");
            }
        }
        finish(root, entropy, "project-a", "worktree-a", run_id, "paused")
            .expect("pause persisted final review fixture")
    }

    fn resume_input_for(run_id: &str, stage_id: &str) -> PrepareFinalReviewResumeInput {
        PrepareFinalReviewResumeInput {
            project_id: "project-a".into(),
            worktree_id: "worktree-a".into(),
            run_id: run_id.into(),
            stage_id: stage_id.into(),
            approval_id: "11111111-1111-4111-8111-111111111111".into(),
            operation_id: "operation-final-supervisor".into(),
            final_approval_id: "22222222-2222-4222-8222-222222222222".into(),
        }
    }

    fn final_review_operation(
        status: OperationStatus,
        request_id: Option<&str>,
        assistant_message_id: Option<&str>,
    ) -> TaskOperation {
        TaskOperation {
            operation_id: "operation-final-supervisor".into(),
            instance_id: "instance-a".into(),
            kind: "chat".into(),
            request_id: request_id.map(str::to_string),
            project_id: Some("project-a".into()),
            worktree_id: Some("worktree-a".into()),
            session_id: Some("session-supervisor".into()),
            instance: "project".into(),
            directory: "C:\\project".into(),
            provider_id: Some("provider-b".into()),
            model_id: Some("supervisor-model".into()),
            variant: None,
            agent_id: Some("plan".into()),
            orchestrator_context: Some(OrchestratorOperationContext {
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                role: "supervisor".into(),
                phase: "supervisorReview".into(),
            }),
            status,
            monitoring_ready: true,
            progress: None,
            last_event_timestamp: None,
            started_at: 20_000,
            finished_at: assistant_message_id.map(|_| 21_000),
            error: None,
            result: assistant_message_id.map(|id| TaskOperationResult {
                assistant_message_id: Some(id.into()),
                outcome: OperationStatus::Completed,
            }),
        }
    }

    fn resume_input() -> PrepareFinalReviewResumeInput {
        PrepareFinalReviewResumeInput {
            project_id: "project-a".into(),
            worktree_id: "worktree-a".into(),
            run_id: "run-a".into(),
            stage_id: "stage-a".into(),
            approval_id: "approval-call-limit".into(),
            operation_id: "operation-final-supervisor".into(),
            final_approval_id: "approval-final-stage".into(),
        }
    }

    fn authorize_final_review(root: &Path, entropy: &[u8]) -> OrchestratorRunRecord {
        paused_final_review_run(root, entropy);
        let prepared = prepare_final_review_resume(root, entropy, resume_input())
            .expect("prepare one final Supervisor evaluation");
        assert_eq!(prepared.final_review_resume.as_ref().unwrap().state, "awaitingApproval");
        record_final_review_call_limit_decision(
            root,
            entropy,
            FinalReviewResumeDecisionInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                approval_id: "approval-call-limit".into(),
                decision: "continue".into(),
                instruction: None,
            },
        )
        .expect("persist explicit +5 mobile decision")
    }

    #[test]
    fn restart_marks_inflight_run_interrupted_and_keeps_worktree_isolation() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        begin(&root, entropy, begin_input()).expect("begin a run");
        let worktree_dir =
            worktree_directory(&root, "project-a", "worktree-a").expect("worktree path");
        let encrypted_record = fs::read_dir(&worktree_dir)
            .expect("run directory")
            .next()
            .expect("run entry")
            .expect("run file");
        assert!(serde_json::from_slice::<OrchestratorRunRecord>(
            &fs::read(encrypted_record.path()).expect("encrypted bytes")
        )
        .is_err());

        let recovered =
            list(&root, entropy, "project-a", "worktree-a", &HashSet::new()).expect("recover runs");
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].status, "interrupted");
        assert!(
            list(&root, entropy, "project-a", "worktree-b", &HashSet::new())
                .expect("isolate worktree")
                .is_empty()
        );
        assert!(list(
            &root,
            b"different-profile-entropy",
            "project-a",
            "worktree-a",
            &HashSet::new()
        )
        .is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn supervisor_decision_must_match_correlated_public_report_before_user_approval() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        begin(&root, entropy, begin_input()).expect("begin a run");
        let operation = supervisor_operation();
        record_operation(&root, entropy, &operation)
            .expect("persist completed supervisor operation");
        record_report(
            &root,
            entropy,
            RecordOrchestratorReportInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                role: "supervisor".into(),
                phase: "supervisorReview".into(),
                session_id: "session-supervisor".into(),
                operation_id: "operation-supervisor".into(),
                request_id: "request-a".into(),
                assistant_message_id: "assistant-a".into(),
                text: r#"{"decision":"approved","summary":"Accepted"}"#.into(),
            },
        )
        .expect("persist actual report");

        let forged = RecordOrchestratorDecisionInput {
            project_id: "project-a".into(),
            worktree_id: "worktree-a".into(),
            run_id: "run-a".into(),
            stage_id: "stage-a".into(),
            source: "supervisor".into(),
            decision: "blocked".into(),
            operation_id: Some("operation-supervisor".into()),
            request_id: Some("request-a".into()),
            assistant_message_id: Some("assistant-a".into()),
            approval_id: None,
            user_instruction: None,
        };
        assert!(record_decision(&root, entropy, forged).is_err());

        let supervisor = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                source: "supervisor".into(),
                decision: "approved".into(),
                operation_id: Some("operation-supervisor".into()),
                request_id: Some("request-a".into()),
                assistant_message_id: Some("assistant-a".into()),
                approval_id: None,
                user_instruction: None,
            },
        )
        .expect("verify supervisor decision");
        assert_eq!(supervisor.stages[0].status, "awaitingDecision");
        assert!(record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                source: "user".into(),
                decision: "approve".into(),
                operation_id: None,
                request_id: None,
                assistant_message_id: None,
                approval_id: None,
                user_instruction: None,
            },
        )
        .is_err());

        let user = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(),
                worktree_id: "worktree-a".into(),
                run_id: "run-a".into(),
                stage_id: "stage-a".into(),
                source: "user".into(),
                decision: "approve".into(),
                operation_id: None,
                request_id: None,
                assistant_message_id: None,
                approval_id: Some("approval-a".into()),
                user_instruction: None,
            },
        )
        .expect("record explicit user approval");
        assert_eq!(user.status, "completed");
        assert_eq!(user.stages[0].status, "completed");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn paused_final_review_checkpoint_survives_restart_and_preserves_all_prior_evidence() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        let before = paused_final_review_run(&root, entropy);
        let prepared = prepare_final_review_resume(&root, entropy, resume_input())
            .expect("reserve one final review without changing prior evidence");
        assert_eq!(prepared.status, "paused");
        assert_eq!(prepared.operations, before.operations);
        assert_eq!(prepared.reports, before.reports);
        assert_eq!(prepared.decisions, before.decisions);
        assert_eq!(prepared.final_review_resume.as_ref().unwrap().state, "awaitingApproval");

        let after_restart = list(&root, entropy, "project-a", "worktree-a", &HashSet::new())
            .expect("reload paused final review after restart");
        assert_eq!(after_restart.len(), 1);
        assert_eq!(after_restart[0].operations, before.operations);
        assert_eq!(after_restart[0].reports, before.reports);
        assert_eq!(after_restart[0].decisions, before.decisions);
        assert_eq!(after_restart[0].final_review_resume.as_ref().unwrap().approval_id, "approval-call-limit");

        assert!(prepare_final_review_resume(&root, entropy, resume_input()).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn unconfirmed_mobile_timeout_can_mark_awaiting_decision_without_grant_or_new_operation() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        paused_final_review_run(&root, entropy);
        prepare_final_review_resume(&root, entropy, resume_input()).expect("prepare pending +5 checkpoint");
        let timed_out = finish(&root, entropy, "project-a", "worktree-a", "run-a", "awaitingDecision")
            .expect("finish the wait without asserting a mobile grant");

        assert_eq!(timed_out.status, "awaitingDecision");
        assert_eq!(timed_out.final_review_resume.as_ref().unwrap().state, "awaitingApproval");
        assert_eq!(timed_out.operations.len(), 5);
        assert_eq!(timed_out.decisions.len(), 3);
        assert!(!timed_out.decisions.iter().any(|decision| decision.approval_id.as_deref() == Some("approval-call-limit")));
        assert!(timed_out.operations.iter().all(|operation| operation.operation_id != "operation-final-supervisor"));
        assert!(claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        ).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn final_review_claim_and_operation_are_single_use_across_restart() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        let authorized = authorize_final_review(&root, entropy);
        assert_eq!(authorized.status, "paused");
        assert_eq!(authorized.final_review_resume.as_ref().unwrap().state, "authorized");

        let claimed = claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        )
        .expect("claim the one final Supervisor evaluation");
        assert_eq!(claimed.final_review_resume.as_ref().unwrap().state, "started");
        assert!(claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        )
        .is_err());

        let operation = final_review_operation(OperationStatus::Preparing, None, None);
        record_operation(&root, entropy, &operation).expect("persist final Supervisor operation claim");
        assert!(record_operation(&root, entropy, &operation).is_err());

        let recovered = list(&root, entropy, "project-a", "worktree-a", &HashSet::new())
            .expect("recover interrupted final review after process restart");
        assert_eq!(recovered[0].status, "interrupted");
        assert_eq!(recovered[0].final_review_resume.as_ref().unwrap().state, "interrupted");
        assert_eq!(recovered[0].operations.len(), 6);
        assert_eq!(recovered[0].operations.last().unwrap().status, "interrupted");
        assert!(claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        )
        .is_err());
        assert!(record_operation(&root, entropy, &operation).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resumed_mobile_grant_after_restart_restores_paused_state_before_claim() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        paused_final_review_run(&root, entropy);
        prepare_final_review_resume(&root, entropy, resume_input()).expect("prepare final review checkpoint");
        finish(&root, entropy, "project-a", "worktree-a", "run-a", "awaitingDecision")
            .expect("persist pending mobile decision before restart");

        let authorized = record_final_review_call_limit_decision(
            &root,
            entropy,
            FinalReviewResumeDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
                decision: "continue".into(), instruction: None,
            },
        ).expect("persist confirmed +5 decision after restart");
        assert_eq!(authorized.status, "paused");
        assert_eq!(authorized.final_review_resume.as_ref().unwrap().state, "authorized");

        let claimed = claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        ).expect("claim the resumed Supervisor review exactly once");
        assert_eq!(claimed.status, "running");
        assert_eq!(claimed.final_review_resume.as_ref().unwrap().state, "started");
        assert_eq!(claimed.finished_at, None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn isolated_mobile_grant_persists_then_claims_only_the_reserved_final_supervisor_operation() {
        let root = test_root();
        let profile_id = "com.normandy.orchestrator-flow.test";
        let entropy = format!("Normandy.AIOrchestrator.Runs.v1::{profile_id}").into_bytes();
        let coordinator = crate::task_coordinator::TaskCoordinator::default();
        coordinator.configure_orchestrator_storage(root.clone(), profile_id)
            .expect("configure isolated test persistence");
        let run_id = "33333333-3333-4333-8333-333333333333";
        let stage_id = "44444444-4444-4444-8444-444444444444";
        let call_limit_approval_id = "11111111-1111-4111-8111-111111111111";
        let final_approval_id = "22222222-2222-4222-8222-222222222222";
        paused_final_review_run_with_ids(&root, &entropy, run_id, stage_id);
        let mut checkpoint = resume_input_for(run_id, stage_id);
        checkpoint.approval_id = call_limit_approval_id.into();
        checkpoint.final_approval_id = final_approval_id.into();
        prepare_final_review_resume(&root, &entropy, checkpoint)
            .expect("persist the isolated call-limit checkpoint");

        let mobile_decision = crate::mobile_bridge::test_orchestrator_approval_round_trip(
            super::super::mobile_bridge::requests::OrchestratorApprovalCard {
                approval_id: call_limit_approval_id.into(),
                run_id: run_id.into(),
                stage_id: stage_id.into(),
                stage_title: "Etapa isolada".into(),
                kind: super::super::mobile_bridge::requests::OrchestratorApprovalKind::CallLimit,
                summary: "Fixture isolada: teste do fluxo +5 sem OpenCode.".into(),
                calls_used: 5,
                elapsed_ms: 1_000,
            },
            super::super::mobile_bridge::requests::OrchestratorApprovalResponse {
                approval_id: call_limit_approval_id.into(),
                action: super::super::mobile_bridge::requests::OrchestratorApprovalAction::Continue,
                instruction: None,
            },
        )
        .expect("round-trip a synthetic Mobile Bridge approval")
        .expect("retrieve the matching isolated decision");
        assert_eq!(mobile_decision.run_id, run_id);
        assert_eq!(mobile_decision.stage_id, stage_id);
        assert_eq!(mobile_decision.approval_id, call_limit_approval_id);
        assert_eq!(mobile_decision.action, super::super::mobile_bridge::requests::OrchestratorApprovalAction::Continue);

        let authorized = coordinator.record_final_review_call_limit_decision(FinalReviewResumeDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: run_id.into(),
                stage_id: stage_id.into(), approval_id: mobile_decision.approval_id,
                decision: "continue".into(), instruction: None,
            })
            .expect("persist the correlated mobile grant through TaskCoordinator");
        assert_eq!(authorized.status, "paused");
        assert_eq!(authorized.final_review_resume.as_ref().unwrap().state, "authorized");
        assert_eq!(authorized.operations.len(), 5);
        assert_eq!(authorized.decisions.last().unwrap().approval_id.as_deref(), Some(call_limit_approval_id));

        let claimed = coordinator.claim_final_review_resume(ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: run_id.into(),
                stage_id: stage_id.into(), approval_id: call_limit_approval_id.into(),
            })
            .expect("claim the authorized final review exactly once through TaskCoordinator");
        assert_eq!(claimed.final_review_resume.as_ref().unwrap().state, "started");

        let mut executor_operation = final_review_operation(OperationStatus::Preparing, None, None);
        executor_operation.operation_id = "operation-forbidden-executor".into();
        executor_operation.session_id = Some("session-executor".into());
        executor_operation.provider_id = Some("provider-a".into());
        executor_operation.model_id = Some("executor-model".into());
        executor_operation.agent_id = Some("build".into());
        let executor_context = executor_operation.orchestrator_context.as_mut().unwrap();
        executor_context.run_id = run_id.into();
        executor_context.stage_id = stage_id.into();
        executor_context.role = "executor".into();
        executor_context.phase = "executorCorrection".into();
        assert!(record_operation(&root, &entropy, &executor_operation).is_err());
        assert_eq!(load(
            &worktree_directory(&root, "project-a", "worktree-a").unwrap(),
            &entropy, "project-a", "worktree-a", run_id,
        ).unwrap().operations.len(), 5);

        let mut supervisor_operation = final_review_operation(OperationStatus::Preparing, None, None);
        let supervisor_context = supervisor_operation.orchestrator_context.as_mut().unwrap();
        supervisor_context.run_id = run_id.into();
        supervisor_context.stage_id = stage_id.into();
        record_operation(&root, &entropy, &supervisor_operation)
            .expect("register only the reserved final SupervisorReview operation");
        let after_claim = load(
            &worktree_directory(&root, "project-a", "worktree-a").unwrap(),
            &entropy, "project-a", "worktree-a", run_id,
        ).unwrap();
        assert_eq!(after_claim.operations.len(), 6);
        assert_eq!(after_claim.operations.last().unwrap().operation_id, "operation-final-supervisor");
        assert_eq!(after_claim.operations.last().unwrap().role, "supervisor");
        assert_eq!(after_claim.operations.last().unwrap().phase, "supervisorReview");
        assert_eq!(after_claim.final_review_resume.as_ref().unwrap().state, "running");
        assert_eq!(after_claim.final_review_resume.as_ref().unwrap().final_approval_id, final_approval_id);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn final_supervisor_approval_remains_separate_from_the_call_limit_grant() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        authorize_final_review(&root, entropy);
        claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        )
        .expect("claim final evaluation");
        let operation = final_review_operation(
            OperationStatus::Completed,
            Some("request-final-supervisor"),
            Some("assistant-final-supervisor"),
        );
        record_operation(&root, entropy, &operation).expect("persist final Supervisor review operation");
        record_report(
            &root,
            entropy,
            RecordOrchestratorReportInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), role: "supervisor".into(), phase: "supervisorReview".into(),
                session_id: "session-supervisor".into(), operation_id: "operation-final-supervisor".into(),
                request_id: "request-final-supervisor".into(), assistant_message_id: "assistant-final-supervisor".into(),
                text: r#"{"decision":"approved","summary":"Os critérios foram avaliados.","criteria":[{"criterion":"Critério QA","passed":true,"evidence":"Relatórios correlacionados."}]}"#.into(),
            },
        )
        .expect("persist final Supervisor report");
        let reviewed = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "supervisor".into(), decision: "approved".into(),
                operation_id: Some("operation-final-supervisor".into()), request_id: Some("request-final-supervisor".into()),
                assistant_message_id: Some("assistant-final-supervisor".into()), approval_id: None, user_instruction: None,
            },
        )
        .expect("persist Supervisor evaluation without approving the stage");
        assert_eq!(reviewed.status, "awaitingDecision");
        assert_eq!(reviewed.stages[0].status, "awaitingDecision");
        assert_eq!(reviewed.final_review_resume.as_ref().unwrap().state, "awaitingStageApproval");
        assert_eq!(reviewed.decisions.last().unwrap().source, "supervisor");
        assert!(record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "user".into(), decision: "approve".into(),
                operation_id: None, request_id: None, assistant_message_id: None,
                approval_id: Some("approval-call-limit".into()), user_instruction: None,
            },
        )
        .is_err());

        let completed = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "user".into(), decision: "approve".into(),
                operation_id: None, request_id: None, assistant_message_id: None,
                approval_id: Some("approval-final-stage".into()), user_instruction: None,
            },
        )
        .expect("record separate final stage approval");
        assert_eq!(completed.status, "completed");
        assert_eq!(completed.final_review_resume.as_ref().unwrap().state, "completed");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resumed_supervisor_approval_keeps_the_final_mobile_stage_gate_separate() {
        let root = test_root();
        let entropy = b"isolated-test-entropy";
        authorize_final_review(&root, entropy);
        claim_final_review_resume(
            &root,
            entropy,
            ClaimFinalReviewResumeInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), approval_id: "approval-call-limit".into(),
            },
        )
        .expect("claim one Supervisor-only evaluation");
        let preparing = final_review_operation(OperationStatus::Preparing, None, None);
        record_operation(&root, entropy, &preparing).expect("start resumed SupervisorReview");
        let completed = final_review_operation(
            OperationStatus::Completed,
            Some("request-final-supervisor"),
            Some("assistant-final-supervisor"),
        );
        record_operation(&root, entropy, &completed).expect("confirm resumed SupervisorReview");
        record_report(
            &root,
            entropy,
            RecordOrchestratorReportInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), role: "supervisor".into(), phase: "supervisorReview".into(),
                session_id: "session-supervisor".into(), operation_id: "operation-final-supervisor".into(),
                request_id: "request-final-supervisor".into(), assistant_message_id: "assistant-final-supervisor".into(),
                text: r#"{"decision":"approved","summary":"Evidências suficientes.","criteria":[{"criterion":"QA final","passed":true,"evidence":"Relatórios correlacionados."}]}"#.into(),
            },
        )
        .expect("persist final evaluation");
        let reviewed = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "supervisor".into(), decision: "approved".into(),
                operation_id: Some("operation-final-supervisor".into()), request_id: Some("request-final-supervisor".into()),
                assistant_message_id: Some("assistant-final-supervisor".into()), approval_id: None, user_instruction: None,
            },
        )
        .expect("record Supervisor approval of criteria");
        assert_eq!(reviewed.status, "awaitingDecision");
        assert_eq!(reviewed.stages[0].status, "awaitingDecision");
        assert_eq!(reviewed.final_review_resume.as_ref().unwrap().state, "awaitingStageApproval");
        assert_eq!(reviewed.decisions.last().unwrap().source, "supervisor");
        assert!(record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "user".into(), decision: "approve".into(),
                operation_id: None, request_id: None, assistant_message_id: None,
                approval_id: Some("approval-call-limit".into()), user_instruction: None,
            },
        )
        .is_err());

        let approved = record_decision(
            &root,
            entropy,
            RecordOrchestratorDecisionInput {
                project_id: "project-a".into(), worktree_id: "worktree-a".into(), run_id: "run-a".into(),
                stage_id: "stage-a".into(), source: "user".into(), decision: "approve".into(),
                operation_id: None, request_id: None, assistant_message_id: None,
                approval_id: Some("approval-final-stage".into()), user_instruction: None,
            },
        )
        .expect("record distinct final stage approval");
        assert_eq!(approved.status, "completed");
        assert_eq!(approved.final_review_resume.as_ref().unwrap().state, "completed");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn persisted_report_validation_rejects_unredacted_credentials() {
        assert!(contains_sensitive_value("Bearer super-secret"));
        assert!(contains_sensitive_value("api_key=private"));
        assert!(contains_sensitive_value("sk-12345678901234567890"));
        assert!(!contains_sensitive_value("Bearer [credencial redigida]"));
        assert!(contains_sensitive_value(
            "Bearer [credencial redigida] then Bearer still-secret"
        ));
        assert!(!contains_sensitive_value(
            "Relatório público sem credenciais."
        ));
    }
}
