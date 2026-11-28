use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::mpsc;
use zeroize::{Zeroize, Zeroizing};

use super::{http_client, local_url, task_coordinator};
use crate::project_registry::ProjectRegistryService;

const CREDENTIAL_TARGET_PREFIX: &str = "Normandy.OpenRP.QABridge";
const MAX_QUEUED_EVENTS: usize = 128;
const MAX_RECENT_RESULTS: usize = 8;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(10);
const MAX_RETRIES: usize = 4;
const MAX_REMOTE_SNAPSHOT_BYTES: usize = 64 * 1024;
const MAX_NAVIGATION_RESPONSE_BYTES: usize = 16 * 1024;
const MAX_REMOTE_ACTIVITIES: usize = 8;
const MAX_CAPTURE_BYTES: usize = 4_000_000;
const CAPTURE_POLL_INTERVAL: Duration = Duration::from_millis(250);
const NAVIGATION_POLL_INTERVAL: Duration = Duration::from_millis(500);
const NAVIGATION_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedConfig {
    endpoint: String,
    project_id: String,
    worktree_id: String,
    directory: String,
    credential_target: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConfigureInput {
    pub endpoint: String,
    pub project_id: String,
    pub worktree_id: String,
    pub directory: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeStatus {
    pub configured: bool,
    pub connected: bool,
    pub endpoint: Option<String>,
    pub project_id: Option<String>,
    pub worktree_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeActivitySummary {
    event_id: String,
    operation_id: String,
    instance_id: String,
    session_id: String,
    request_id: String,
    operation_status: String,
    state: String,
    source_timestamp: u64,
    updated_at: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeResultSummary {
    event_id: String,
    operation_id: String,
    instance_id: String,
    session_id: String,
    request_id: String,
    outcome: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    assistant_message_id: Option<String>,
    source_timestamp: u64,
    updated_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteBridgeSnapshot {
    connection: String,
    last_heartbeat_at: Option<u64>,
    normandy: Value,
    #[serde(default)]
    activities: Vec<BridgeActivitySummary>,
    last_result: Option<BridgeResultSummary>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NavigationResponse {
    accepted: bool,
    #[serde(rename = "duplicate")]
    _duplicate: bool,
    navigation: NavigationStatus,
    #[serde(rename = "normandy")]
    _normandy: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NavigationStatus {
    request_id: String,
    destination_id: String,
    destination_name: String,
    status: String,
    updated_at: u64,
    #[serde(default, rename = "message")]
    _message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeSnapshotView {
    pub connection: String,
    pub last_heartbeat_at: Option<u64>,
    pub npc_state: String,
    pub target_activity: Option<BridgeActivitySummary>,
    pub last_result: Option<BridgeResultSummary>,
}

struct RuntimeSender {
    sender: mpsc::Sender<Value>,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
struct LiveOperations {
    active: BTreeMap<String, Value>,
    results: VecDeque<Value>,
    idle_event: Option<Value>,
}

impl LiveOperations {
    fn clear(&mut self) {
        self.active.clear();
        self.results.clear();
        self.idle_event = None;
    }
}

#[derive(Default)]
pub(crate) struct NormandyQaBridge {
    config: Mutex<Option<SavedConfig>>,
    runtime: Mutex<Option<RuntimeSender>>,
    live: Arc<Mutex<LiveOperations>>,
    connected: Arc<AtomicBool>,
}

impl NormandyQaBridge {
    pub(crate) fn authorizes_operation(&self, operation: &task_coordinator::TaskOperation) -> bool {
        self.config
            .lock()
            .ok()
            .and_then(|config| {
                config
                    .as_ref()
                    .map(|config| matches_scope(config, operation))
            })
            .unwrap_or(false)
    }

    pub(crate) async fn navigate_to_blackjack(&self) -> Result<String, String> {
        let config = self
            .config
            .lock()
            .map_err(|_| "A configuração da ponte Normandy QA está indisponível.".to_string())?
            .clone()
            .ok_or("A ponte Normandy QA não está configurada.")?;
        let token = read_token(&config.credential_target)?
            .ok_or("A credencial da ponte Normandy QA não está disponível.")?;
        let client = http_client()?;
        let request_id = format!("nav_{}", fresh_event_id());
        let url = local_url(&config.endpoint, "/api/normandy-qa/navigate")?;
        let response = client
            .post(url)
            .bearer_auth(&*token)
            .json(&json!({"requestId":request_id,"destinationId":"blackjack-table"}))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|_| "Não foi possível enviar a navegação ao Worker local.".to_string())?;
        match response.status().as_u16() {
            200 => {}
            400 => return Err("O Worker recusou os parâmetros da navegação QA.".into()),
            401 | 403 => return Err("O Worker recusou a autenticação da ponte QA.".into()),
            404 => return Err("O Worker não reconhece o destino blackjack-table.".into()),
            409 => return Err("O Worker já está processando uma navegação incompatível.".into()),
            _ => return Err("O Worker não aceitou a solicitação de navegação.".into()),
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_NAVIGATION_RESPONSE_BYTES as u64)
        {
            return Err("A confirmação de navegação do Worker excede o limite permitido.".into());
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| "O Worker retornou uma confirmação de navegação inválida.".to_string())?;
        if bytes.len() > MAX_NAVIGATION_RESPONSE_BYTES {
            return Err("A confirmação de navegação do Worker excede o limite permitido.".into());
        }
        let body: NavigationResponse = serde_json::from_slice(&bytes)
            .map_err(|_| "O Worker retornou uma confirmação de navegação inválida.".to_string())?;
        if !body.accepted
            || body.navigation.request_id != request_id
            || body.navigation.destination_id != "blackjack-table"
            || body.navigation.destination_name.is_empty()
            || body.navigation.destination_name.len() > 160
            || body.navigation.updated_at == 0
            || !valid_navigation_state(&body.navigation.status)
        {
            return Err(
                "A confirmação do Worker não corresponde à solicitação desta navegação.".into(),
            );
        }
        let deadline = tokio::time::Instant::now() + NAVIGATION_TIMEOUT;
        let mut consecutive_failures = 0_u8;
        loop {
            if tokio::time::Instant::now() >= deadline {
                return Err("O acompanhamento da navegação expirou sem estado terminal; o Worker pode continuar movimentando o NPC.".into());
            }
            tokio::time::sleep(NAVIGATION_POLL_INTERVAL).await;
            let url = local_url(&config.endpoint, "/api/normandy-qa/bridge")?;
            let snapshot = client
                .get(url)
                .bearer_auth(&*token)
                .timeout(Duration::from_secs(3))
                .send()
                .await;
            let response = match snapshot {
                Ok(response) if response.status().is_success() => response,
                Ok(response)
                    if response.status().as_u16() == 401 || response.status().as_u16() == 403 =>
                {
                    return Err(
                        "O Worker recusou a autenticação durante o acompanhamento QA.".into(),
                    )
                }
                Ok(_) | Err(_) => {
                    consecutive_failures = consecutive_failures.saturating_add(1);
                    if consecutive_failures >= 5 {
                        return Err(
                            "A conexão com o Worker caiu durante o acompanhamento da navegação."
                                .into(),
                        );
                    }
                    continue;
                }
            };
            let bytes = match response.bytes().await {
                Ok(bytes) if bytes.len() <= MAX_REMOTE_SNAPSHOT_BYTES => bytes,
                _ => {
                    consecutive_failures = consecutive_failures.saturating_add(1);
                    if consecutive_failures >= 5 {
                        return Err(
                            "O Worker retornou snapshots inválidos durante o acompanhamento QA."
                                .into(),
                        );
                    }
                    continue;
                }
            };
            let snapshot = match serde_json::from_slice::<Value>(&bytes) {
                Ok(value) => value,
                Err(_) => {
                    consecutive_failures = consecutive_failures.saturating_add(1);
                    if consecutive_failures >= 5 {
                        return Err(
                            "O Worker retornou snapshots inválidos durante o acompanhamento QA."
                                .into(),
                        );
                    }
                    continue;
                }
            };
            consecutive_failures = 0;
            let Some(state) = navigation_state_for_request(&snapshot, &request_id) else {
                continue;
            };
            match state {
                "arrived" => {
                    return Ok(
                        "Worker confirmou chegada ao destino blackjack-table (arrived).".into(),
                    )
                }
                "blocked" => {
                    return Err(
                        "O Worker confirmou que a navegação foi bloqueada (blocked).".into(),
                    )
                }
                "failed" => return Err("O Worker confirmou falha na navegação (failed).".into()),
                _ => {}
            }
        }
    }

    pub(crate) fn restore<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        registry: &ProjectRegistryService,
    ) -> Result<(), String> {
        let path = config_path(app)?;
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err("A configuração local da ponte QA não pôde ser lida.".into()),
        };
        let config: SavedConfig = serde_json::from_slice(&bytes)
            .map_err(|_| "A configuração local da ponte QA está inválida.".to_string())?;
        let directory = registry.validate_task_directory(
            app,
            &config.project_id,
            &config.worktree_id,
            &config.directory,
        )?;
        let config = SavedConfig {
            directory,
            ..config
        };
        let Some(token) = read_token(&config.credential_target)? else {
            return Ok(());
        };
        self.remember_config(config.clone())?;
        self.start_runtime(app.clone(), config, token)?;
        Ok(())
    }

    pub(crate) fn configure<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        registry: &ProjectRegistryService,
        input: ConfigureInput,
    ) -> Result<BridgeStatus, String> {
        let token = Zeroizing::new(input.token);
        let endpoint = normalize_endpoint(&input.endpoint)?;
        if !valid_token(&token) {
            return Err(
                "A chave da ponte precisa conter exatamente 32 bytes em hexadecimal.".into(),
            );
        }
        let directory = registry.validate_task_directory(
            app,
            &input.project_id,
            &input.worktree_id,
            &input.directory,
        )?;
        let credential_target = credential_target(&app.config().identifier, &input.project_id);
        let config = SavedConfig {
            endpoint,
            project_id: input.project_id,
            worktree_id: input.worktree_id,
            directory,
            credential_target,
        };
        let old_config = config_path(app)
            .ok()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<SavedConfig>(&bytes).ok());
        let old_token = old_config
            .as_ref()
            .filter(|old| old.credential_target == config.credential_target)
            .and_then(|old| read_token(&old.credential_target).ok().flatten());
        save_credential(&config.credential_target, &token)?;
        if let Err(error) = save_config(app, &config) {
            if let Some(old_token) = old_token {
                let _ = save_credential(&config.credential_target, &old_token);
            } else {
                let _ = delete_token(&config.credential_target);
            }
            return Err(error);
        }
        if let Some(old) =
            old_config.filter(|old| old.credential_target != config.credential_target)
        {
            let _ = delete_token(&old.credential_target);
        }
        self.remember_config(config.clone())?;
        self.start_runtime(app.clone(), config.clone(), token)?;
        Ok(self.status())
    }

    fn remember_config(&self, config: SavedConfig) -> Result<(), String> {
        *self
            .config
            .lock()
            .map_err(|_| "A configuração da ponte Normandy QA está indisponível.".to_string())? =
            Some(config);
        Ok(())
    }

    pub(crate) fn disable<R: Runtime>(&self, app: &AppHandle<R>) -> Result<BridgeStatus, String> {
        self.stop_runtime();
        let path = config_path(app)?;
        let previous_config = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SavedConfig>(&bytes).ok());
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("A configuração local da ponte QA não pôde ser removida.".into()),
        }
        if let Some(config) = previous_config {
            delete_token(&config.credential_target)?;
        }
        *self
            .config
            .lock()
            .map_err(|_| "A configuração da ponte Normandy QA está indisponível.".to_string())? =
            None;
        self.live
            .lock()
            .map_err(|_| "O estado da ponte Normandy QA está indisponível.".to_string())?
            .clear();
        Ok(self.status())
    }

    pub(crate) fn status(&self) -> BridgeStatus {
        let config = self.config.lock().ok().and_then(|config| config.clone());
        BridgeStatus {
            configured: config.is_some(),
            connected: self.connected.load(Ordering::Acquire),
            endpoint: config.as_ref().map(|item| item.endpoint.clone()),
            project_id: config.as_ref().map(|item| item.project_id.clone()),
            worktree_id: config.as_ref().map(|item| item.worktree_id.clone()),
        }
    }

    pub(crate) async fn inspect_snapshot(
        &self,
        operation_id: &str,
    ) -> Result<BridgeSnapshotView, String> {
        if !valid_bridge_id(operation_id) {
            return Err("O identificador da operação QA é inválido.".into());
        }
        let config = {
            let config = self.config.lock().map_err(|_| {
                "A configuração da ponte Normandy QA está indisponível.".to_string()
            })?;
            config
                .clone()
                .ok_or("A ponte Normandy QA não está configurada.")?
        };
        let token = read_token(&config.credential_target)?
            .ok_or("A credencial da ponte Normandy QA não está disponível.")?;
        let client = http_client()?;
        let snapshot = get_bridge_snapshot(&client, &config.endpoint, &token)
            .await
            .ok_or("O snapshot autenticado da Normandy QA não pôde ser consultado.")?;
        bridge_snapshot_view(snapshot, operation_id)
    }

    pub(crate) async fn capture_screenshot(&self) -> Result<Vec<u8>, String> {
        let config = self
            .config
            .lock()
            .map_err(|_| "A configuração da ponte Normandy QA está indisponível.".to_string())?
            .clone()
            .ok_or("A ponte Normandy QA não está configurada.")?;
        let token = read_token(&config.credential_target)?
            .ok_or("A credencial da ponte Normandy QA não está disponível.")?;
        let client = http_client()?;
        let request_id = format!("capture_{}", fresh_event_id());
        let request_url = local_url(&config.endpoint, "/api/normandy-qa/capture/request")?;
        let response = client
            .post(request_url)
            .bearer_auth(&*token)
            .json(&json!({ "requestId": request_id }))
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .map_err(|_| "Não foi possível solicitar a captura ao OpenRP local.".to_string())?;
        match response.status().as_u16() {
            200 => {
                let body = response.json::<Value>().await.map_err(|_| {
                    "O Worker retornou uma confirmação inválida de captura.".to_string()
                })?;
                if body.get("accepted") != Some(&Value::Bool(true))
                    || body.get("requestId").and_then(Value::as_str) != Some(request_id.as_str())
                {
                    return Err("O Worker não confirmou o identificador desta captura.".into());
                }
            }
            409 => return Err("Já existe uma captura QA aguardando resposta.".into()),
            401 => return Err("O OpenRP recusou a autenticação da ponte QA.".into()),
            404 | 503 => {
                return Err("A captura Normandy QA não está habilitada no Worker local.".into())
            }
            _ => return Err("O OpenRP não aceitou a solicitação de captura.".into()),
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(16);
        loop {
            if tokio::time::Instant::now() >= deadline {
                return Err(
                    "A captura expirou. Confirme que um cliente está conectado e com F8 ativo."
                        .into(),
                );
            }
            tokio::time::sleep(CAPTURE_POLL_INTERVAL).await;
            let path = format!("/api/normandy-qa/capture/{request_id}");
            let response = client
                .get(local_url(&config.endpoint, &path)?)
                .bearer_auth(&*token)
                .timeout(Duration::from_secs(3))
                .send()
                .await
                .map_err(|_| "A conexão com o Worker caiu durante a captura.".to_string())?;
            match response.status().as_u16() {
                202 => continue,
                200 => {
                    if response
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|value| value.to_str().ok())
                        != Some("image/png")
                        || response
                            .headers()
                            .get("X-Normandy-Capture-Source")
                            .and_then(|value| value.to_str().ok())
                            != Some("game-renderer")
                    {
                        return Err(
                            "O Worker retornou uma imagem sem a origem de captura esperada.".into(),
                        );
                    }
                    if response
                        .content_length()
                        .is_some_and(|length| length > MAX_CAPTURE_BYTES as u64)
                    {
                        return Err("A screenshot do OpenRP excede o limite de 4 MB.".into());
                    }
                    let mut response = response;
                    let mut bytes = Vec::new();
                    while let Some(chunk) = response
                        .chunk()
                        .await
                        .map_err(|_| "A imagem capturada não pôde ser lida.".to_string())?
                    {
                        if bytes.len().saturating_add(chunk.len()) > MAX_CAPTURE_BYTES {
                            return Err("A screenshot do OpenRP excede o limite de 4 MB.".into());
                        }
                        bytes.extend_from_slice(&chunk);
                    }
                    validate_capture_png(&bytes)?;
                    return Ok(bytes);
                }
                410 => {
                    return Err(
                        "Nenhum cliente com a câmera F8 forneceu uma screenshot a tempo.".into(),
                    )
                }
                404 => {
                    return Err(
                        "A solicitação de captura expirou ou foi substituída no Worker.".into(),
                    )
                }
                _ => return Err("O Worker falhou ao recuperar a screenshot.".into()),
            }
        }
    }

    pub(crate) fn publish_operation(&self, operation: &task_coordinator::TaskOperation) {
        let Some(config) = self.config.lock().ok().and_then(|config| config.clone()) else {
            return;
        };
        if !matches_scope(&config, operation) {
            return;
        }
        let key = operation_key(operation);
        if let Some(result) = terminal_result_event(operation) {
            if let Ok(mut live) = self.live.lock() {
                if !live.active.contains_key(&key) {
                    let mut active = operation.clone();
                    active.status = task_coordinator::OperationStatus::Running;
                    active.finished_at = None;
                    active.result = None;
                    live.active.insert(
                        key.clone(),
                        active_operation_event(&active, "inspecionando"),
                    );
                }
                live.active.remove(&key);
                live.results.push_back(result.clone());
                while live.results.len() > MAX_RECENT_RESULTS {
                    live.results.pop_front();
                }
            }
            self.enqueue(terminal_result_event(operation).unwrap_or(result));
            return;
        }
        if !operation.status.is_active() {
            return;
        }
        let state = operation_state(operation.status);
        let event = if operation.session_id.is_some() && operation.request_id.is_some() {
            active_operation_event(operation, state)
        } else {
            state_event(
                state,
                now_millis(),
                event_id(&format!(
                    "operation:{}:{}",
                    operation.operation_id,
                    operation_status(operation.status)
                )),
            )
        };
        if let Ok(mut live) = self.live.lock() {
            live.active.insert(key, event.clone());
            live.idle_event = None;
        }
        self.enqueue(event);
    }

    pub(crate) fn publish_runtime_activity(
        &self,
        operation: &task_coordinator::TaskOperation,
        event: &super::OpenCodeRuntimeEvent,
    ) {
        let Some(config) = self.config.lock().ok().and_then(|config| config.clone()) else {
            return;
        };
        if !matches_scope(&config, operation)
            || !operation.status.is_active()
            || operation.session_id.as_deref() != Some(event.session_id.as_str())
            || event.event_timestamp.is_some_and(|timestamp| {
                timestamp < operation.started_at
                    || operation
                        .last_event_timestamp
                        .is_some_and(|latest| timestamp < latest)
            })
            || event
                .request_id
                .as_ref()
                .is_some_and(|request| operation.request_id.as_ref() != Some(request))
        {
            return;
        }
        if operation.request_id.is_none() {
            if matches!(
                event.event_type.as_str(),
                "transport.connected" | "transport.reconnecting"
            ) {
                let state = "inspecionando";
                let timestamp = event
                    .event_timestamp
                    .unwrap_or_default()
                    .max(operation.last_event_timestamp.unwrap_or_default())
                    .max(now_millis())
                    .max(1);
                let payload = state_event(
                    state,
                    timestamp,
                    event_id(&format!(
                        "transport:{}:{}:{}",
                        operation.operation_id, event.event_id, timestamp
                    )),
                );
                if let Ok(mut live) = self.live.lock() {
                    live.idle_event = None;
                }
                self.enqueue(payload);
            }
            return;
        }
        let payload = runtime_activity_event(operation, event);
        let key = operation_key(operation);
        if let Ok(mut live) = self.live.lock() {
            live.active.insert(key, payload.clone());
            live.idle_event = None;
        }
        self.enqueue(payload);
    }

    pub(crate) fn publish_idle(&self) {
        if let Ok(mut live) = self.live.lock() {
            if !live.active.is_empty() {
                return;
            }
            let event = state_event("inativa", now_millis(), fresh_event_id());
            live.idle_event = Some(event.clone());
            self.enqueue(event);
        }
    }

    pub(crate) fn seed_snapshot(&self, operations: &[task_coordinator::TaskOperation]) {
        let Some(config) = self.config.lock().ok().and_then(|config| config.clone()) else {
            return;
        };
        let active = operations
            .iter()
            .filter(|operation| operation.status.is_active() && matches_scope(&config, operation))
            .collect::<Vec<_>>();
        for operation in active.iter().copied() {
            self.publish_operation(operation);
        }
        if active.is_empty() {
            self.publish_idle();
        }
    }

    fn start_runtime<R: Runtime>(
        &self,
        app: AppHandle<R>,
        config: SavedConfig,
        token: Zeroizing<String>,
    ) -> Result<(), String> {
        self.stop_runtime();
        if let Ok(mut live) = self.live.lock() {
            live.clear();
        }
        let (sender, receiver) = mpsc::channel(MAX_QUEUED_EVENTS);
        let connected = Arc::clone(&self.connected);
        let live = Arc::clone(&self.live);
        let endpoint = config.endpoint.clone();
        let task = tauri::async_runtime::spawn(async move {
            run_sender(app, config, endpoint, token, receiver, connected, live).await;
        });
        *self
            .runtime
            .lock()
            .map_err(|_| "O controle da ponte Normandy QA está indisponível.".to_string())? =
            Some(RuntimeSender { sender, task });
        Ok(())
    }

    fn stop_runtime(&self) {
        if let Ok(mut runtime) = self.runtime.lock() {
            if let Some(runtime) = runtime.take() {
                runtime.task.abort();
            }
        }
        self.connected.store(false, Ordering::Release);
    }

    fn enqueue(&self, event: Value) {
        let Ok(runtime) = self.runtime.lock() else {
            return;
        };
        let Some(runtime) = runtime.as_ref() else {
            return;
        };
        if runtime.sender.try_send(event).is_err() {
            self.connected.store(false, Ordering::Release);
        }
    }
}

fn operation_key(operation: &task_coordinator::TaskOperation) -> String {
    format!(
        "{}:{}:{}",
        operation.instance_id,
        operation.operation_id,
        operation.request_id.as_deref().unwrap_or("pending")
    )
}

fn matches_scope(config: &SavedConfig, operation: &task_coordinator::TaskOperation) -> bool {
    operation.instance == "project"
        && operation.project_id.as_deref() == Some(config.project_id.as_str())
        && operation.worktree_id.as_deref() == Some(config.worktree_id.as_str())
        && same_directory(&operation.directory, &config.directory)
}

fn same_directory(left: &str, right: &str) -> bool {
    left.replace('/', "\\")
        .trim_end_matches('\\')
        .eq_ignore_ascii_case(right.replace('/', "\\").trim_end_matches('\\'))
}

fn operation_state(status: task_coordinator::OperationStatus) -> &'static str {
    match status {
        task_coordinator::OperationStatus::Preparing
        | task_coordinator::OperationStatus::Running
        | task_coordinator::OperationStatus::Unconfirmed
        | task_coordinator::OperationStatus::Cancelling => "inspecionando",
        _ => "inativa",
    }
}

fn operation_status(status: task_coordinator::OperationStatus) -> &'static str {
    match status {
        task_coordinator::OperationStatus::Preparing => "preparing",
        task_coordinator::OperationStatus::Running => "running",
        task_coordinator::OperationStatus::Unconfirmed => "unconfirmed",
        task_coordinator::OperationStatus::Cancelling => "cancelling",
        task_coordinator::OperationStatus::Completed => "completed",
        task_coordinator::OperationStatus::Failed => "failed",
        task_coordinator::OperationStatus::Interrupted => "interrupted",
        task_coordinator::OperationStatus::Cancelled => "cancelled",
    }
}

fn activity_event(
    operation: &task_coordinator::TaskOperation,
    state: &str,
    timestamp: u64,
    event_id: String,
    activity_status: Option<&str>,
    activity_kind: Option<&str>,
    tool: Option<&str>,
) -> Value {
    let mut event = json!({
        "type": "activity",
        "eventId": event_id,
        "sourceTimestamp": timestamp,
        "operationId": operation.operation_id,
        "instanceId": operation.instance_id,
        "sessionId": operation.session_id,
        "requestId": operation.request_id,
        "operationStatus": operation_status(operation.status),
        "state": state,
    });
    if let Some(status) = activity_status
        .filter(|status| matches!(*status, "waiting" | "running" | "awaiting_authorization"))
    {
        event["activityStatus"] = json!(status);
    }
    if let Some(kind) = activity_kind.filter(|kind| {
        matches!(
            *kind,
            "tool" | "shell" | "command" | "permission" | "error" | "operation"
        )
    }) {
        event["activityKind"] = json!(kind);
    }
    if let Some(tool) = tool.filter(|tool| valid_tool(tool)) {
        event["tool"] = json!(tool);
    }
    event
}

fn active_operation_event(operation: &task_coordinator::TaskOperation, state: &str) -> Value {
    let timestamp = operation
        .last_event_timestamp
        .unwrap_or(operation.started_at)
        .max(1);
    let event_id = event_id(&format!(
        "snapshot:{}:{}:{}:{}",
        operation.instance_id,
        operation.operation_id,
        operation.request_id.as_deref().unwrap_or("pending"),
        operation_status(operation.status)
    ));
    activity_event(operation, state, timestamp, event_id, None, None, None)
}

fn runtime_activity_event(
    operation: &task_coordinator::TaskOperation,
    event: &super::OpenCodeRuntimeEvent,
) -> Value {
    let tool = event.tool.as_deref();
    let state = match (event.activity_kind.as_deref(), tool) {
        (Some("shell"), _) | (_, Some("bash" | "shell")) => "testando",
        (_, Some("write" | "edit" | "patch" | "apply_patch")) => "corrigindo",
        _ => "inspecionando",
    };
    let timestamp = event.event_timestamp.unwrap_or_else(now_millis).max(1);
    let id = event_id(&format!(
        "runtime:{}:{}:{}",
        operation.operation_id, event.event_id, timestamp
    ));
    activity_event(
        operation,
        state,
        timestamp,
        id,
        event.activity_status.as_deref(),
        event.activity_kind.as_deref(),
        tool,
    )
}

fn terminal_result_event(operation: &task_coordinator::TaskOperation) -> Option<Value> {
    let result = operation.result.as_ref()?;
    if !operation.status.is_terminal()
        || result.outcome != operation.status
        || operation.session_id.is_none()
        || operation.request_id.is_none()
    {
        return None;
    }
    let timestamp = operation.finished_at.unwrap_or_else(now_millis).max(1);
    let mut event = json!({
        "type": "result",
        "eventId": event_id(&format!("result:{}:{}:{}:{}", operation.operation_id, operation.instance_id, operation.request_id.as_deref().unwrap_or_default(), operation_status(result.outcome))),
        "sourceTimestamp": timestamp,
        "operationId": operation.operation_id,
        "instanceId": operation.instance_id,
        "sessionId": operation.session_id,
        "requestId": operation.request_id,
        "outcome": operation_status(result.outcome),
        "confirmed": true,
    });
    if let Some(assistant_message_id) = result.assistant_message_id.as_deref() {
        event["assistantMessageId"] = json!(assistant_message_id);
    }
    Some(event)
}

fn state_event(state: &str, timestamp: u64, id: String) -> Value {
    json!({"type":"state","eventId":id,"sourceTimestamp":timestamp.max(1),"state":state})
}

fn valid_tool(tool: &str) -> bool {
    !tool.is_empty()
        && tool.len() <= 64
        && tool.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-')
        })
}

fn valid_bridge_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn valid_navigation_state(value: &str) -> bool {
    matches!(
        value,
        "destination-located" | "moving" | "arrived" | "blocked" | "failed"
    )
}

fn navigation_state_for_request<'a>(snapshot: &'a Value, request_id: &str) -> Option<&'a str> {
    let navigation = snapshot.get("normandy")?.get("navigation")?;
    if navigation.get("requestId")?.as_str()? != request_id
        || navigation.get("destinationId")?.as_str()? != "blackjack-table"
    {
        return None;
    }
    let state = navigation.get("status")?.as_str()?;
    valid_navigation_state(state).then_some(state)
}

fn bridge_snapshot_view(value: Value, operation_id: &str) -> Result<BridgeSnapshotView, String> {
    let snapshot: RemoteBridgeSnapshot = serde_json::from_value(value)
        .map_err(|_| "O Worker retornou um snapshot QA inválido.".to_string())?;
    if !matches!(snapshot.connection.as_str(), "connected" | "disconnected")
        || !matches!(
            snapshot.normandy.get("state").and_then(Value::as_str),
            Some("inativa" | "inspecionando" | "testando" | "corrigindo")
        )
        || snapshot
            .last_heartbeat_at
            .is_some_and(|timestamp| timestamp == 0)
        || snapshot.activities.len() > MAX_REMOTE_ACTIVITIES
    {
        return Err("O Worker retornou um snapshot QA fora do contrato.".into());
    }

    for activity in &snapshot.activities {
        if !valid_bridge_id(&activity.event_id)
            || !valid_bridge_id(&activity.operation_id)
            || !valid_bridge_id(&activity.instance_id)
            || !valid_bridge_id(&activity.session_id)
            || !valid_bridge_id(&activity.request_id)
            || !matches!(
                activity.operation_status.as_str(),
                "preparing"
                    | "running"
                    | "unconfirmed"
                    | "cancelling"
                    | "completed"
                    | "failed"
                    | "interrupted"
                    | "cancelled"
            )
            || !matches!(
                activity.state.as_str(),
                "inativa" | "inspecionando" | "testando" | "corrigindo"
            )
            || activity.source_timestamp == 0
            || activity.updated_at == 0
        {
            return Err("O Worker retornou uma atividade QA fora do contrato.".into());
        }
    }

    if let Some(result) = snapshot.last_result.as_ref() {
        if !valid_bridge_id(&result.event_id)
            || !valid_bridge_id(&result.operation_id)
            || !valid_bridge_id(&result.instance_id)
            || !valid_bridge_id(&result.session_id)
            || !valid_bridge_id(&result.request_id)
            || !matches!(
                result.outcome.as_str(),
                "completed" | "failed" | "interrupted" | "cancelled"
            )
            || result
                .assistant_message_id
                .as_deref()
                .is_some_and(|id| !valid_bridge_id(id))
            || result.source_timestamp == 0
            || result.updated_at == 0
        {
            return Err("O Worker retornou um resultado QA fora do contrato.".into());
        }
    }

    Ok(BridgeSnapshotView {
        connection: snapshot.connection,
        last_heartbeat_at: snapshot.last_heartbeat_at,
        npc_state: snapshot.normandy["state"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        target_activity: snapshot
            .activities
            .into_iter()
            .find(|activity| activity.operation_id == operation_id),
        last_result: snapshot
            .last_result
            .filter(|result| result.operation_id == operation_id),
    })
}

fn event_id(value: &str) -> String {
    let digest = Sha256::digest(value.as_bytes());
    format!(
        "evt_{}",
        digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

fn fresh_event_id() -> String {
    let mut bytes = [0_u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        return event_id(&format!("fallback:{}", now_millis()));
    }
    format!(
        "hb_{}",
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(1)
}

fn normalize_endpoint(value: &str) -> Result<String, String> {
    let mut url = local_url(value, "/")?;
    url.set_path("/");
    Ok(url.origin().ascii_serialization())
}

fn valid_token(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_capture_png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 24
        || bytes.len() > MAX_CAPTURE_BYTES
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || &bytes[12..16] != b"IHDR"
    {
        return Err("A captura do OpenRP não é um PNG válido ou excede 4 MB.".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap_or_default());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap_or_default());
    if width == 0 || height == 0 || width > 8192 || height > 8192 {
        return Err("As dimensões da captura do OpenRP são inválidas.".into());
    }
    Ok(())
}

fn credential_target(app_identifier: &str, project_id: &str) -> String {
    format!("{CREDENTIAL_TARGET_PREFIX}.{app_identifier}.{project_id}")
}

fn config_path<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("normandy-qa-bridge.json"))
        .map_err(|_| "O local de configuração da ponte QA está indisponível.".to_string())
}

fn save_config<R: Runtime>(app: &AppHandle<R>, config: &SavedConfig) -> Result<(), String> {
    let path = config_path(app)?;
    let parent = path.parent().ok_or("O diretório da ponte QA é inválido.")?;
    std::fs::create_dir_all(parent)
        .map_err(|_| "Não foi possível preparar a configuração da ponte QA.".to_string())?;
    let contents = serde_json::to_vec(config)
        .map_err(|_| "Não foi possível validar a configuração da ponte QA.".to_string())?;
    std::fs::write(path, contents)
        .map_err(|_| "Não foi possível salvar a configuração da ponte QA.".to_string())
}

async fn run_sender<R: Runtime>(
    app: AppHandle<R>,
    config: SavedConfig,
    endpoint: String,
    token: Zeroizing<String>,
    mut receiver: mpsc::Receiver<Value>,
    connected: Arc<AtomicBool>,
    live: Arc<Mutex<LiveOperations>>,
) {
    let client = match http_client() {
        Ok(client) => client,
        Err(_) => return,
    };
    let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut is_connected = false;
    loop {
        tokio::select! {
            maybe_event = receiver.recv() => {
                let Some(event) = maybe_event else { break; };
                if !is_connected {
                    is_connected = reconnect(&client, &endpoint, &token, &live).await;
                    connected.store(is_connected, Ordering::Release);
                    emit_connection_status(&app, &config, is_connected);
                    if is_connected {
                        continue;
                    }
                }
                if !send_event_with_retry(&client, &endpoint, &token, &event).await {
                    is_connected = false;
                    connected.store(false, Ordering::Release);
                    emit_connection_status(&app, &config, false);
                } else {
                    let changed = !is_connected;
                    is_connected = true;
                    connected.store(true, Ordering::Release);
                    if changed { emit_connection_status(&app, &config, true); }
                }
            }
            _ = heartbeat.tick() => {
                if !is_connected {
                    is_connected = reconnect(&client, &endpoint, &token, &live).await;
                    connected.store(is_connected, Ordering::Release);
                    emit_connection_status(&app, &config, is_connected);
                }
                let beat = json!({"eventId":fresh_event_id()});
                if !post_json(&client, &endpoint, &token, "/api/normandy-qa/heartbeat", &beat).await {
                    is_connected = false;
                    connected.store(false, Ordering::Release);
                    emit_connection_status(&app, &config, false);
                } else {
                    let changed = !is_connected;
                    is_connected = true;
                    connected.store(true, Ordering::Release);
                    if changed { emit_connection_status(&app, &config, true); }
                }
            }
        }
    }
    connected.store(false, Ordering::Release);
    emit_connection_status(&app, &config, false);
}

fn emit_connection_status<R: Runtime>(app: &AppHandle<R>, config: &SavedConfig, connected: bool) {
    let _ = app.emit(
        "normandy:qa-bridge-status",
        BridgeStatus {
            configured: true,
            connected,
            endpoint: Some(config.endpoint.clone()),
            project_id: Some(config.project_id.clone()),
            worktree_id: Some(config.worktree_id.clone()),
        },
    );
}

async fn reconnect(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
    live: &Arc<Mutex<LiveOperations>>,
) -> bool {
    let Some(snapshot) = get_bridge_snapshot(client, endpoint, token).await else {
        return false;
    };
    let (active, results, idle) = match live.lock() {
        Ok(live) => (
            live.active.values().cloned().collect::<Vec<_>>(),
            live.results.iter().cloned().collect::<Vec<_>>(),
            live.idle_event.clone(),
        ),
        Err(_) => return false,
    };
    let no_replay = active.is_empty() && results.is_empty();
    for mut activity in active {
        if remote_operation_is_terminal(&snapshot, &activity) {
            continue;
        }
        activity["eventId"] = json!(fresh_event_id());
        activity["sourceTimestamp"] = json!(now_millis());
        if !post_json(
            client,
            endpoint,
            token,
            "/api/normandy-qa/events",
            &activity,
        )
        .await
        {
            return false;
        }
    }
    for mut result in results {
        if remote_result_matches(&snapshot, &result)
            || remote_operation_is_terminal(&snapshot, &result)
        {
            continue;
        }
        let activity = json!({
            "type":"activity",
            "eventId":fresh_event_id(),
            "sourceTimestamp":now_millis(),
            "operationId":result["operationId"],
            "instanceId":result["instanceId"],
            "sessionId":result["sessionId"],
            "requestId":result["requestId"],
            "operationStatus":"running",
            "state":"inspecionando"
        });
        if !post_json(
            client,
            endpoint,
            token,
            "/api/normandy-qa/events",
            &activity,
        )
        .await
        {
            return false;
        }
        result["eventId"] = json!(fresh_event_id());
        result["sourceTimestamp"] = json!(now_millis());
        if !post_json(client, endpoint, token, "/api/normandy-qa/events", &result).await {
            return false;
        }
    }
    if no_replay {
        if let Some(mut idle) = idle {
            idle["eventId"] = json!(fresh_event_id());
            idle["sourceTimestamp"] = json!(now_millis());
            let _ = post_json(client, endpoint, token, "/api/normandy-qa/events", &idle).await;
        }
    }
    true
}

async fn get_bridge_snapshot(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
) -> Option<Value> {
    let Ok(url) = local_url(endpoint, "/api/normandy-qa/bridge") else {
        return None;
    };
    let response = client
        .get(url)
        .bearer_auth(token)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body = response.bytes().await.ok()?;
    if body.len() > MAX_REMOTE_SNAPSHOT_BYTES {
        return None;
    }
    serde_json::from_slice(&body).ok()
}

fn same_operation(left: &Value, right: &Value) -> bool {
    ["operationId", "instanceId", "sessionId", "requestId"]
        .into_iter()
        .all(|key| left.get(key) == right.get(key))
}

fn remote_operation_is_terminal(snapshot: &Value, event: &Value) -> bool {
    snapshot["activities"].as_array().is_some_and(|activities| {
        activities.iter().any(|activity| {
            same_operation(activity, event)
                && matches!(
                    activity["operationStatus"].as_str(),
                    Some("completed" | "failed" | "interrupted" | "cancelled")
                )
        })
    })
}

fn remote_result_matches(snapshot: &Value, event: &Value) -> bool {
    snapshot.get("lastResult").is_some_and(|result| {
        same_operation(result, event) && result["outcome"] == event["outcome"]
    })
}

async fn send_event_with_retry(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
    event: &Value,
) -> bool {
    for attempt in 0..MAX_RETRIES {
        if post_json(client, endpoint, token, "/api/normandy-qa/events", event).await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(200_u64 << attempt)).await;
    }
    false
}

async fn post_json(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
    path: &str,
    body: &Value,
) -> bool {
    let Ok(url) = local_url(endpoint, path) else {
        return false;
    };
    match client
        .post(url)
        .bearer_auth(token)
        .json(body)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        Ok(response) => response.status().is_success(),
        Err(_) => false,
    }
}

#[tauri::command]
pub(crate) fn normandy_qa_bridge_status(
    bridge: tauri::State<'_, NormandyQaBridge>,
) -> BridgeStatus {
    bridge.status()
}

#[tauri::command]
pub(crate) async fn normandy_qa_bridge_snapshot(
    operation_id: String,
    bridge: tauri::State<'_, NormandyQaBridge>,
) -> Result<BridgeSnapshotView, String> {
    bridge.inspect_snapshot(&operation_id).await
}

#[tauri::command]
pub(crate) async fn normandy_qa_bridge_capture(
    bridge: tauri::State<'_, NormandyQaBridge>,
) -> Result<Vec<u8>, String> {
    bridge.capture_screenshot().await
}

#[tauri::command]
pub(crate) fn normandy_qa_bridge_configure<R: Runtime>(
    input: ConfigureInput,
    app: AppHandle<R>,
    bridge: tauri::State<'_, NormandyQaBridge>,
    registry: tauri::State<'_, ProjectRegistryService>,
    coordinator: tauri::State<'_, task_coordinator::TaskCoordinator>,
) -> Result<BridgeStatus, String> {
    let status = bridge.configure(&app, &registry, input)?;
    let snapshot = coordinator.snapshot()?;
    bridge.seed_snapshot(&snapshot.operations);
    Ok(status)
}

#[tauri::command]
pub(crate) fn normandy_qa_bridge_disable<R: Runtime>(
    app: AppHandle<R>,
    bridge: tauri::State<'_, NormandyQaBridge>,
) -> Result<BridgeStatus, String> {
    bridge.disable(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_coordinator::{OperationStatus, TaskOperation, TaskOperationResult};

    #[test]
    fn navigation_completion_requires_matching_request_and_terminal_state() {
        let snapshot = json!({"normandy":{"navigation":{"requestId":"nav_123","destinationId":"blackjack-table","status":"arrived"}}});
        assert_eq!(navigation_state_for_request(&snapshot, "nav_other"), None);
        assert_eq!(
            navigation_state_for_request(&snapshot, "nav_123"),
            Some("arrived")
        );
        let moving = json!({"normandy":{"navigation":{"requestId":"nav_123","destinationId":"blackjack-table","status":"moving"}}});
        assert_eq!(
            navigation_state_for_request(&moving, "nav_123"),
            Some("moving")
        );
        let unexpected = json!({"normandy":{"navigation":{"requestId":"nav_123","destinationId":"blackjack-table","status":"teleport"}}});
        assert_eq!(navigation_state_for_request(&unexpected, "nav_123"), None);
    }

    fn operation() -> TaskOperation {
        TaskOperation {
            operation_id: "operation_qa_1".into(),
            instance_id: "normandy-instance_1".into(),
            kind: "chat".into(),
            request_id: Some("request_qa_1".into()),
            project_id: Some("project_qa".into()),
            worktree_id: Some("worktree_qa".into()),
            session_id: Some("ses_qa_1".into()),
            instance: "project".into(),
            directory: "C:\\qa\\openrp".into(),
            provider_id: Some("provider".into()),
            model_id: Some("model".into()),
            variant: None,
            agent_id: None,
            orchestrator_context: None,
            status: OperationStatus::Running,
            monitoring_ready: true,
            progress: Some(json!({"steps":[{"content":"never forward this prompt"}]})),
            last_event_timestamp: Some(1_700_000_000_100),
            started_at: 1_700_000_000_000,
            finished_at: None,
            error: Some("private error detail".into()),
            result: None,
        }
    }

    fn runtime_event(tool: &str, kind: &str) -> super::super::OpenCodeRuntimeEvent {
        super::super::OpenCodeRuntimeEvent {
            instance: "project".into(),
            session_id: "ses_qa_1".into(),
            directory: Some("C:\\qa\\openrp".into()),
            event_id: "sse:event:{untrusted-properties}".into(),
            event_type: "session.next.tool.called".into(),
            event_timestamp: Some(1_700_000_000_120),
            message_id: None,
            request_id: Some("request_qa_1".into()),
            assistant_message_id: None,
            text_part_id: None,
            text_delta: Some("private assistant text".into()),
            activity_id: Some("tool:call_1".into()),
            activity_kind: Some(kind.into()),
            activity_status: Some("running".into()),
            title: Some("private title".into()),
            tool: Some(tool.into()),
            file_path: Some("C:/private/project/file.ts".into()),
            command: Some("npm test --token=secret".into()),
            detail: Some("private tool output".into()),
            detail_delta: None,
            permission_id: None,
            permission: None,
            form_id: None,
            form: None,
            patterns: Vec::new(),
            task_progress: Some(vec![super::super::TaskProgressStep {
                content: "private task detail".into(),
                status: "executing".into(),
                subtasks: None,
            }]),
            task_progress_mode: None,
            task_progress_request_id: Some("request_qa_1".into()),
            task_progress_timing_source: None,
        }
    }

    #[test]
    fn activity_mapping_uses_only_safe_fields_and_hashes_untrusted_event_ids() {
        let operation = operation();
        let testing = runtime_activity_event(&operation, &runtime_event("bash", "shell"));
        assert_eq!(testing["state"], "testando");
        assert_eq!(testing["tool"], "bash");
        let serialized = testing.to_string();
        for private in [
            "untrusted-properties",
            "private assistant text",
            "private title",
            "file.ts",
            "npm test",
            "private tool output",
            "private task detail",
            "secret",
        ] {
            assert!(
                !serialized.contains(private),
                "unexpected bridge field: {private}"
            );
        }
        assert!(valid_id_for_test(
            testing["eventId"].as_str().unwrap_or_default()
        ));

        let correcting = runtime_activity_event(&operation, &runtime_event("edit", "tool"));
        assert_eq!(correcting["state"], "corrigindo");
        assert_eq!(correcting["activityKind"], "tool");
    }

    #[test]
    fn project_worktree_filter_rejects_personal_and_other_worktrees() {
        let config = SavedConfig {
            endpoint: "http://127.0.0.1:8787".into(),
            project_id: "project_qa".into(),
            worktree_id: "worktree_qa".into(),
            directory: "C:\\qa\\openrp".into(),
            credential_target: "Normandy.OpenRP.QABridge.test".into(),
        };
        assert!(matches_scope(&config, &operation()));
        let mut other = operation();
        other.worktree_id = Some("worktree_elsewhere".into());
        assert!(!matches_scope(&config, &other));
        other = operation();
        other.instance = "personal".into();
        other.project_id = None;
        other.worktree_id = None;
        assert!(!matches_scope(&config, &other));
    }

    #[test]
    fn restored_config_exposes_its_project_worktree_and_endpoint_in_status() {
        let bridge = NormandyQaBridge::default();
        bridge
            .remember_config(SavedConfig {
                endpoint: "http://127.0.0.1:8787".into(),
                project_id: "project_qa".into(),
                worktree_id: "worktree_qa".into(),
                directory: "C:\\qa\\openrp".into(),
                credential_target: "credential_target_test".into(),
            })
            .expect("remember restored config");

        let status = bridge.status();
        assert!(status.configured);
        assert!(!status.connected);
        assert_eq!(status.endpoint.as_deref(), Some("http://127.0.0.1:8787"));
        assert_eq!(status.project_id.as_deref(), Some("project_qa"));
        assert_eq!(status.worktree_id.as_deref(), Some("worktree_qa"));
    }

    #[test]
    fn capture_png_validation_rejects_bad_signature_oversize_and_dimensions() {
        let mut png = vec![0; 24];
        png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png[12..16].copy_from_slice(b"IHDR");
        png[16..20].copy_from_slice(&1600_u32.to_be_bytes());
        png[20..24].copy_from_slice(&1000_u32.to_be_bytes());
        assert!(validate_capture_png(&png).is_ok());
        png[16..20].copy_from_slice(&9000_u32.to_be_bytes());
        assert!(validate_capture_png(&png).is_err());
        png[16..20].copy_from_slice(&1_u32.to_be_bytes());
        png[20..24].copy_from_slice(&1000_u32.to_be_bytes());
        assert!(validate_capture_png(&png).is_ok());
        png.resize(MAX_CAPTURE_BYTES + 1, 0);
        assert!(validate_capture_png(&png).is_err());
    }

    #[test]
    fn terminal_result_requires_a_coordinator_result_and_sends_only_message_identity() {
        let mut operation = operation();
        operation.status = OperationStatus::Completed;
        operation.finished_at = Some(1_700_000_000_200);
        assert!(terminal_result_event(&operation).is_none());
        operation.result = Some(TaskOperationResult {
            assistant_message_id: Some("msg_final_1".into()),
            outcome: OperationStatus::Completed,
        });
        let result = terminal_result_event(&operation).expect("confirmed task result");
        assert_eq!(result["confirmed"], true);
        assert_eq!(result["assistantMessageId"], "msg_final_1");
        assert!(result.get("text").is_none());
        assert!(result.get("error").is_none());

        operation.result = Some(TaskOperationResult {
            assistant_message_id: None,
            outcome: OperationStatus::Completed,
        });
        let result = terminal_result_event(&operation).expect("confirmed task result");
        assert!(result.get("assistantMessageId").is_none());
        assert_eq!(result["outcome"], "completed");
    }

    #[test]
    fn authenticated_snapshot_view_returns_only_safe_correlated_fields() {
        let snapshot = json!({
            "connection": "connected",
            "lastHeartbeatAt": 1_700_000_000_500_u64,
            "normandy": {"state":"inativa", "privateNpcField":"redacted"},
            "activities": [{
                "eventId":"evt_activity_1",
                "operationId":"operation_qa_1",
                "instanceId":"normandy-instance_1",
                "sessionId":"ses_qa_1",
                "requestId":"request_qa_1",
                "operationStatus":"completed",
                "state":"inativa",
                "sourceTimestamp":1_700_000_000_400_u64,
                "updatedAt":1_700_000_000_450_u64,
                "tool":"read",
                "privateToolOutput":"redacted"
            }],
            "lastResult": {
                "eventId":"evt_result_1",
                "operationId":"operation_qa_1",
                "instanceId":"normandy-instance_1",
                "sessionId":"ses_qa_1",
                "requestId":"request_qa_1",
                "outcome":"completed",
                "assistantMessageId":null,
                "sourceTimestamp":1_700_000_000_500_u64,
                "updatedAt":1_700_000_000_500_u64,
                "privateResponse":"redacted"
            },
            "privateCredential":"must-not-leak"
        });

        let view = bridge_snapshot_view(snapshot, "operation_qa_1")
            .expect("valid authenticated Worker snapshot");
        assert_eq!(view.connection, "connected");
        assert_eq!(view.npc_state, "inativa");
        assert_eq!(
            view.target_activity
                .as_ref()
                .map(|item| item.request_id.as_str()),
            Some("request_qa_1")
        );
        assert_eq!(
            view.last_result.as_ref().map(|item| item.outcome.as_str()),
            Some("completed")
        );
        assert_eq!(
            view.last_result
                .as_ref()
                .and_then(|item| item.assistant_message_id.as_deref()),
            None
        );
        let serialized = serde_json::to_string(&view).expect("serialize sanitized snapshot");
        for private in [
            "privateNpcField",
            "privateToolOutput",
            "privateResponse",
            "must-not-leak",
            "assistantMessageId",
        ] {
            assert!(
                !serialized.contains(private),
                "unexpected snapshot field: {private}"
            );
        }
    }

    fn valid_id_for_test(value: &str) -> bool {
        !value.is_empty()
            && value.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '_' | '-')
            })
    }
}

fn save_credential(target_name: &str, token: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Security::Credentials::{
            CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        };
        let target = std::ffi::OsStr::new(target_name)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let mut blob = Zeroizing::new(token.as_bytes().to_vec());
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_ptr() as *mut u16,
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        let saved = unsafe { CredWriteW(&credential, 0) };
        blob.zeroize();
        if saved == 0 {
            return Err(
                "O Windows não conseguiu guardar a chave da ponte no Credential Manager.".into(),
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (target_name, token);
        Err("A ponte Normandy QA requer o armazenamento seguro do Windows.".into())
    }
}

fn read_token(target_name: &str) -> Result<Option<Zeroizing<String>>, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Security::Credentials::{
            CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
        };
        let target = std::ffi::OsStr::new(target_name)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let mut pointer: *mut CREDENTIALW = std::ptr::null_mut();
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut pointer) } == 0 {
            return Ok(None);
        }
        let token = unsafe {
            let credential = &*pointer;
            if credential.CredentialBlob.is_null() || credential.CredentialBlobSize != 64 {
                CredFree(pointer.cast());
                return Err("A credencial da ponte salva no Windows está inválida.".into());
            }
            let bytes = std::slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            );
            let result = String::from_utf8(bytes.to_vec())
                .map_err(|_| "A credencial da ponte salva no Windows está inválida.".to_string());
            CredFree(pointer.cast());
            result?
        };
        if !valid_token(&token) {
            return Err("A credencial da ponte salva no Windows está inválida.".into());
        }
        Ok(Some(Zeroizing::new(token)))
    }
    #[cfg(not(windows))]
    {
        let _ = target_name;
        Ok(None)
    }
}

fn delete_token(target_name: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
        use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
        let target = std::ffi::OsStr::new(target_name)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
            && unsafe { GetLastError() } != ERROR_NOT_FOUND
        {
            return Err(
                "O Windows não conseguiu remover a chave da ponte QA do Credential Manager.".into(),
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}
