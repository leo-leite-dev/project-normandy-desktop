#[path = "mobile_bridge_pairing.rs"]
mod pairing;
#[path = "mobile_bridge_pairing_store.rs"]
pub(crate) mod pairing_store;
#[path = "mobile_bridge_push_store.rs"]
pub(crate) mod push_store;
#[path = "mobile_bridge_requests.rs"]
pub(crate) mod requests;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use pairing::PairingInvitation;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use url::Url;
use zeroize::Zeroizing;

const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_HEADERS: usize = 32;
const MAX_BODY_BYTES: usize = 16 * 1024;
const MAX_PAIRING_PAGE_BYTES: u64 = 60 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(2);
const HEALTH_BODY: &[u8] = br#"{"healthy":true,"apiVersion":1}"#;
const PAIR_PAGE: &str = include_str!("mobile_bridge_pairing.html");
const PUSH_SERVICE_WORKER: &str = include_str!("mobile_bridge_service_worker.js");
const PUSH_CLIENT: &str = include_str!("mobile_bridge_push_client.js");
const PWA_MANIFEST: &str = r##"{"name":"Normandy Mobile Bridge","short_name":"Normandy","start_url":"/pair","scope":"/","display":"standalone","background_color":"#06101c","theme_color":"#07111e","icons":[{"src":"/normandy-app-icon.png","sizes":"256x256","type":"image/png","purpose":"any"}]}"##;
const TAURI_ICON_ICO: &[u8] = include_bytes!("../icons/icon.ico");
const MOBILE_BRIDGE_PAIRED_EVENT: &str = "normandy:mobile-bridge-paired";
const MOBILE_BRIDGE_MESSAGE_EVENT: &str = "normandy:mobile-bridge-message";
const MOBILE_SESSION_COOKIE: &str = "normandy_mobile_session";
const MOBILE_SESSION_COOKIE_MAX_AGE_SECONDS: u64 = pairing::DEVICE_TOKEN_TTL_SECONDS;

type PairEventEmitter = Arc<dyn Fn(pairing::PairedDeviceSummary) + Send + Sync>;
type MobileMessageEmitter = Arc<dyn Fn(String) -> Result<(), String> + Send + Sync>;

pub(crate) struct MobileBridge {
    running: Mutex<Option<RunningBridge>>,
    pairing_store: Mutex<Option<Arc<pairing_store::ProtectedPairingStore>>>,
    web_push_store: Arc<Mutex<Option<Arc<Mutex<push_store::ProtectedPushStore>>>>>,
    tailscale: Arc<dyn ServeController>,
    mobile_context: Arc<Mutex<requests::MobileContextStore>>,
    mobile_catalog: Arc<Mutex<requests::MobileCatalogStore>>,
    orchestrator_approvals: Arc<Mutex<requests::OrchestratorApprovalStore>>,
}

#[cfg(test)]
pub(crate) fn test_orchestrator_approval_round_trip(
    card: requests::OrchestratorApprovalCard,
    response: requests::OrchestratorApprovalResponse,
) -> Result<Option<requests::OrchestratorApprovalDecision>, String> {
    let approval_id = card.approval_id.clone();
    let run_id = card.run_id.clone();
    let stage_id = card.stage_id.clone();
    let mut approvals = requests::OrchestratorApprovalStore::default();
    approvals.publish(card)?;
    approvals.respond(response)?;
    Ok(approvals.take_decision(&approval_id, &run_id, &stage_id))
}

struct RunningBridge {
    address: SocketAddr,
    shutdown: Arc<AtomicBool>,
    listener_thread: Option<JoinHandle<()>>,
    pairing: Arc<Mutex<pairing::PairingState>>,
    mobile_requests: Arc<Mutex<requests::MobileRequestStore>>,
    serve_route: ServeRoute,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeStarted {
    endpoint: String,
    pairing_qr_data_url: Option<String>,
    pairing_expires_at_unix_ms: Option<u64>,
    paired_devices: Vec<pairing::PairedDeviceSummary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeStatus {
    running: bool,
    endpoint: Option<String>,
    pairing_expires_at_unix_ms: Option<u64>,
    paired_devices: Vec<pairing::PairedDeviceSummary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgePairingRefresh {
    pairing_qr_data_url: String,
    pairing_expires_at_unix_ms: u64,
}

#[derive(Clone)]
struct ServeRoute {
    executable: PathBuf,
    origin: String,
    target: String,
}

trait ServeController: Send + Sync {
    fn start(&self, target: SocketAddr) -> Result<ServeRoute, String>;
    fn stop(&self, route: &ServeRoute) -> Result<(), String>;
}

struct SystemServeController;

impl Default for MobileBridge {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            pairing_store: Mutex::new(None),
            web_push_store: Arc::new(Mutex::new(None)),
            tailscale: Arc::new(SystemServeController),
            mobile_context: Arc::new(Mutex::new(requests::MobileContextStore::default())),
            mobile_catalog: Arc::new(Mutex::new(requests::MobileCatalogStore::default())),
            orchestrator_approvals: Arc::new(Mutex::new(requests::OrchestratorApprovalStore::default())),
        }
    }
}

impl ServeController for SystemServeController {
    fn start(&self, target: SocketAddr) -> Result<ServeRoute, String> {
        let executable = tailscale_executable()?;
        let status = run_tailscale(&executable, &["status", "--json"])?;
        let status: serde_json::Value = serde_json::from_str(&status)
            .map_err(|_| "O estado local do Tailscale não é JSON válido.".to_string())?;
        if status["BackendState"].as_str() != Some("Running") {
            return Err("Conecte o Tailscale ao tailnet antes de parear o celular.".into());
        }
        let dns_name = status["Self"]["DNSName"]
            .as_str()
            .ok_or("O Tailscale não informou o nome MagicDNS deste computador.")?
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let origin = format!("https://{dns_name}");
        let parsed_origin = Url::parse(&origin).map_err(|_| {
            "O nome MagicDNS deste computador não é uma origem HTTPS válida.".to_string()
        })?;
        if parsed_origin.scheme() != "https"
            || !parsed_origin.username().is_empty()
            || parsed_origin.password().is_some()
            || parsed_origin
                .host_str()
                .is_none_or(|host| !host.ends_with(".ts.net"))
        {
            return Err(
                "O nome MagicDNS não corresponde a um domínio HTTPS Tailscale válido.".into(),
            );
        }

        ensure_no_existing_serve(&executable)?;
        let target = format!("127.0.0.1:{}", target.port());
        let target_url = format!("http://{target}");
        let route = ServeRoute {
            executable: executable.clone(),
            origin,
            target,
        };
        if let Err(error) = run_tailscale(
            &executable,
            &["serve", "--bg", "--https=443", target_url.as_str()],
        ) {
            let _ = SystemServeController.stop(&route);
            return Err(error);
        }
        if let Err(error) = verify_serve_route(&route) {
            let _ = SystemServeController.stop(&route);
            return Err(error);
        }
        if let Err(error) = verify_serve_https(&route.origin) {
            let cleanup = SystemServeController.stop(&route);
            return Err(match cleanup {
                Ok(()) => error,
                Err(cleanup_error) => format!(
                    "{error} A rota temporária não pôde ser confirmada como removida: {cleanup_error}"
                ),
            });
        }
        Ok(route)
    }

    fn stop(&self, route: &ServeRoute) -> Result<(), String> {
        let status = run_tailscale(&route.executable, &["serve", "status", "--json"])?;
        let target_count = status.matches(&route.target).count();
        if target_count == 0 {
            return Ok(());
        }
        if target_count != 1 {
            return Err(
                "A configuração Serve do gateway não pôde ser identificada sem ambiguidade; ela foi preservada.".into(),
            );
        }

        run_tailscale(&route.executable, &["serve", "--bg", "--https=443", "off"])?;
        let after = run_tailscale(&route.executable, &["serve", "status", "--json"])?;
        if after.contains(&route.target) {
            return Err("O Tailscale ainda informa uma rota Serve ativa após a parada.".into());
        }
        Ok(())
    }
}

fn tailscale_executable() -> Result<PathBuf, String> {
    let program_files = std::env::var_os("ProgramFiles")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    let candidate = program_files.join("Tailscale").join("tailscale.exe");
    if candidate.is_file() {
        return Ok(candidate);
    }
    Err("O executável Tailscale não foi encontrado no caminho padrão do Windows.".into())
}

fn run_tailscale(executable: &std::path::Path, arguments: &[&str]) -> Result<String, String> {
    let mut command = Command::new(executable);
    command
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::configure_hidden_console(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Não foi possível iniciar o cliente Tailscale: {error}"))?;
    if output.stdout.len() > 1024 * 1024 || output.stderr.len() > 1024 * 1024 {
        return Err("A resposta do Tailscale excedeu o limite local de leitura.".into());
    }
    if !output.status.success() {
        let diagnostic = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let diagnostic = if diagnostic.is_empty() {
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        } else {
            diagnostic
        };
        return Err(if diagnostic.is_empty() {
            format!("O Tailscale recusou a operação solicitada (código {}).", output.status)
        } else {
            let diagnostic: String = diagnostic.chars().take(2_000).collect();
            format!("O Tailscale recusou a operação solicitada: {diagnostic}")
        });
    }
    String::from_utf8(output.stdout)
        .map_err(|_| "A resposta do Tailscale não é texto UTF-8 válido.".into())
}

fn ensure_no_existing_serve(executable: &std::path::Path) -> Result<(), String> {
    let status = run_tailscale(executable, &["serve", "status", "--json"])?;
    if count_serve_endpoints(&status) != 0 {
        return Err("Já existe uma configuração Tailscale Serve. Ela não será sobrescrita.".into());
    }
    Ok(())
}

fn verify_serve_route(route: &ServeRoute) -> Result<(), String> {
    let status = run_tailscale(&route.executable, &["serve", "status", "--json"])?;
    if status.matches(&route.target).count() == 1 {
        Ok(())
    } else {
        Err("A rota temporária Tailscale Serve não corresponde ao gateway local esperado.".into())
    }
}

fn verify_serve_https(origin: &str) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|_| "Não foi possível preparar a verificação HTTPS local.".to_string())?;
    let url = format!("{origin}/pair");
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("normandy-mobile-https-check".into())
        .spawn(move || {
            let result = (|| {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "Não foi possível inicializar a validação HTTPS.".to_string())?;
                runtime.block_on(async move {
                    let mut last_error =
                        "A origem HTTPS do Tailscale ainda não respondeu.".to_string();
                    for attempt in 0..4 {
                        match client.get(&url).header("Accept", "text/html").send().await {
                            Ok(mut response) if response.status().as_u16() == 200 => {
                                let is_html = response
                                    .headers()
                                    .get(reqwest::header::CONTENT_TYPE)
                                    .and_then(|value| value.to_str().ok())
                                    .is_some_and(|value| {
                                        value.to_ascii_lowercase().starts_with("text/html")
                                    });
                                if !is_html
                                    || response
                                        .content_length()
                                        .is_some_and(|length| length > MAX_PAIRING_PAGE_BYTES)
                                {
                                    return Err(
                                        "A origem HTTPS não serviu a página mínima de pareamento."
                                            .into(),
                                    );
                                }
                                let mut total = 0_u64;
                                while let Some(chunk) = response.chunk().await.map_err(|_| {
                                    "A resposta HTTPS de pareamento foi interrompida.".to_string()
                                })? {
                                    total = total.saturating_add(chunk.len() as u64);
                                    if total > MAX_PAIRING_PAGE_BYTES {
                                        return Err(
                                            "A página HTTPS de pareamento excedeu o limite seguro."
                                                .into(),
                                        );
                                    }
                                }
                                return Ok(());
                            }
                            Ok(_) => {
                                last_error =
                                    "A origem HTTPS respondeu com estado inesperado.".into()
                            }
                            Err(_) => {
                                last_error =
                                    "O certificado ou a rota HTTPS Tailscale não pôde ser validado."
                                        .into()
                            }
                        }
                        if attempt < 3 {
                            tokio::time::sleep(Duration::from_millis(500)).await;
                        }
                    }
                    Err(last_error)
                })
            })();
            let _ = sender.send(result);
        })
        .map_err(|_| "Não foi possível iniciar a validação HTTPS local.".to_string())?;

    receiver
        .recv_timeout(Duration::from_secs(12))
        .map_err(|_| "A validação HTTPS local excedeu o tempo permitido.".to_string())?
}

fn count_serve_endpoints(config: &str) -> usize {
    ["http://", "https://", "tcp://", "tls-terminated-tcp://"]
        .iter()
        .map(|scheme| config.matches(scheme).count())
        .sum()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Response {
    Ok,
    Created,
    Accepted,
    BadRequest,
    Forbidden,
    Unauthorized,
    Conflict,
    NotFound,
    InternalServerError,
    MethodNotAllowed,
    PayloadTooLarge,
    UnsupportedMediaType,
    TooManyRequests,
    ServiceUnavailable,
    HeadersTooLarge,
}

impl Response {
    fn status(self) -> (u16, &'static str) {
        match self {
            Self::Ok => (200, "OK"),
            Self::Created => (201, "Created"),
            Self::Accepted => (202, "Accepted"),
            Self::BadRequest => (400, "Bad Request"),
            Self::Forbidden => (403, "Forbidden"),
            Self::Unauthorized => (401, "Unauthorized"),
            Self::Conflict => (409, "Conflict"),
            Self::NotFound => (404, "Not Found"),
            Self::InternalServerError => (500, "Internal Server Error"),
            Self::MethodNotAllowed => (405, "Method Not Allowed"),
            Self::PayloadTooLarge => (413, "Payload Too Large"),
            Self::UnsupportedMediaType => (415, "Unsupported Media Type"),
            Self::TooManyRequests => (429, "Too Many Requests"),
            Self::ServiceUnavailable => (503, "Service Unavailable"),
            Self::HeadersTooLarge => (431, "Request Header Fields Too Large"),
        }
    }
}

struct HttpResponse {
    status: Response,
    content_type: &'static str,
    body: Zeroizing<Vec<u8>>,
    headers: Vec<(&'static str, Zeroizing<String>)>,
}

impl HttpResponse {
    fn empty(status: Response) -> Self {
        Self {
            status,
            content_type: "text/plain; charset=utf-8",
            body: Zeroizing::new(Vec::new()),
            headers: Vec::new(),
        }
    }

    fn json(status: Response, body: Zeroizing<Vec<u8>>) -> Self {
        Self {
            status,
            content_type: "application/json; charset=utf-8",
            body,
            headers: Vec::new(),
        }
    }

    fn bytes(status: Response, content_type: &'static str, body: &'static [u8]) -> Self {
        Self { status, content_type, body: Zeroizing::new(body.to_vec()), headers: Vec::new() }
    }
}

fn json_response<T: Serialize>(status: Response, value: &T) -> HttpResponse {
    match serde_json::to_vec(value) {
        Ok(body) => HttpResponse::json(status, Zeroizing::new(body)),
        Err(_) => HttpResponse::empty(Response::InternalServerError),
    }
}

impl MobileBridge {
    pub(crate) fn configure_pairing_store(
        &self,
        app_local_data_dir: PathBuf,
        app_identifier: &str,
    ) -> Result<(), String> {
        let store = Arc::new(pairing_store::ProtectedPairingStore::new(
            app_local_data_dir,
            app_identifier,
        )?);
        let mut configured = self
            .pairing_store
            .lock()
            .map_err(|_| "O armazenamento protegido do Mobile Bridge está indisponível.".to_string())?;
        if configured.is_some() {
            return Err("O armazenamento protegido do Mobile Bridge já foi configurado.".into());
        }
        *configured = Some(store);
        Ok(())
    }

    pub(crate) fn configure_web_push_store(
        &self,
        app_local_data_dir: PathBuf,
        app_identifier: &str,
    ) -> Result<(), String> {
        let candidate = push_store::ProtectedPushStore::new(app_local_data_dir, app_identifier)
            .and_then(|store| { store.initialize()?; Ok(Arc::new(Mutex::new(store))) });
        let mut configured = self.web_push_store.lock()
            .map_err(|_| "O armazenamento Web Push está indisponível.".to_string())?;
        if configured.is_some() {
            return Err("O armazenamento Web Push já foi configurado.".into());
        }
        // Push is optional: local polling/approval remains available if DPAPI storage is unavailable.
        *configured = candidate.ok();
        Ok(())
    }

    #[cfg(test)]
    fn with_serve_controller(tailscale: Arc<dyn ServeController>) -> Self {
        Self {
            running: Mutex::new(None),
            pairing_store: Mutex::new(None),
            web_push_store: Arc::new(Mutex::new(None)),
            tailscale,
            mobile_context: Arc::new(Mutex::new(requests::MobileContextStore::default())),
            mobile_catalog: Arc::new(Mutex::new(requests::MobileCatalogStore::default())),
            orchestrator_approvals: Arc::new(Mutex::new(requests::OrchestratorApprovalStore::default())),
        }
    }

    #[cfg(test)]
    #[cfg(test)]
    fn start_internal(
        &self,
        pair_event: Option<PairEventEmitter>,
    ) -> Result<(BridgeStarted, Zeroizing<String>), String> {
        self.start_internal_with_events(pair_event, None)
    }

    fn start_internal_with_events(
        &self,
        pair_event: Option<PairEventEmitter>,
        mobile_message_event: Option<MobileMessageEmitter>,
    ) -> Result<(BridgeStarted, Zeroizing<String>), String> {
        let mut running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        if running.is_some() {
            return Err("O Mobile Bridge já está ativo.".into());
        }

        let pairing_storage = self
            .pairing_store
            .lock()
            .map_err(|_| "O armazenamento protegido do Mobile Bridge está indisponível.".to_string())?
            .clone();
        let mut pairing_state = pairing::PairingState::load(pairing_storage)?;
        let paired_device_ids = pairing_state.paired_devices().into_iter()
            .map(|device| device.device_id).collect::<Vec<_>>();
        if let Ok(configured) = self.web_push_store.lock() {
            if let Some(store) = configured.as_ref() {
                if let Ok(store) = store.lock() { let _ = store.remove_unpaired(&paired_device_ids); }
            }
        }

        let address = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0));
        let listener = TcpListener::bind(address).map_err(|_| {
            "Não foi possível iniciar o gateway local do Mobile Bridge.".to_string()
        })?;
        let address = listener.local_addr().map_err(|_| {
            "Não foi possível consultar o endpoint local do Mobile Bridge.".to_string()
        })?;
        if !address.ip().is_loopback() || !address.is_ipv4() {
            return Err("O gateway recusou um bind que não é IPv4 loopback.".into());
        }

        let shutdown = Arc::new(AtomicBool::new(false));
        let thread_shutdown = Arc::clone(&shutdown);
        let pairing = Arc::new(Mutex::new(pairing_state));
        let thread_pairing = Arc::clone(&pairing);
        let thread_pair_event = pair_event.clone();
        let mobile_context = Arc::clone(&self.mobile_context);
        let mobile_catalog = Arc::clone(&self.mobile_catalog);
        let orchestrator_approvals = Arc::clone(&self.orchestrator_approvals);
        let web_push_store = self.web_push_store.lock()
            .map_err(|_| "O armazenamento Web Push está indisponível.".to_string())?
            .clone();
        let mobile_requests = Arc::new(Mutex::new(requests::MobileRequestStore::default()));
        let thread_mobile_context = Arc::clone(&mobile_context);
        let thread_mobile_catalog = Arc::clone(&mobile_catalog);
        let thread_orchestrator_approvals = Arc::clone(&orchestrator_approvals);
        let thread_web_push_store = web_push_store.clone();
        let thread_mobile_requests = Arc::clone(&mobile_requests);
        let thread_mobile_message_event = mobile_message_event.clone();
        let listener_thread = thread::Builder::new()
            .name("normandy-mobile-bridge".into())
            .spawn(move || {
                serve(
                    listener,
                    thread_shutdown,
                    thread_pairing,
                    thread_mobile_context,
                    thread_mobile_catalog,
                    thread_orchestrator_approvals,
                    thread_web_push_store,
                    thread_mobile_requests,
                    thread_pair_event,
                    thread_mobile_message_event,
                )
            })
            .map_err(|_| "Não foi possível iniciar a tarefa local do Mobile Bridge.".to_string())?;

        let serve_route = match self.tailscale.start(address) {
            Ok(route) => route,
            Err(error) => {
                stop_listener(address, &shutdown, listener_thread);
                return Err(error);
            }
        };
        let invitation = match pairing
            .lock()
            .map_err(|_| "O estado de pareamento está indisponível.".to_string())
            .and_then(|mut state| state.create_invitation_if_available(&serve_route.origin))
        {
            Ok(invitation) => invitation,
            Err(error) => {
                let _ = self.tailscale.stop(&serve_route);
                stop_listener(address, &shutdown, listener_thread);
                return Err(error);
            }
        };
        let (pairing_qr_data_url, pairing_expires_at_unix_ms, bootstrap) = match invitation {
            Some((invitation, bootstrap)) => (
                Some(invitation.qr_data_url),
                Some(invitation.expires_at_unix_ms),
                bootstrap,
            ),
            None => (None, None, Zeroizing::new(String::new())),
        };
        let paired_devices = match pairing.lock() {
            Ok(mut state) => state.paired_devices(),
            Err(_) => {
                let _ = self.tailscale.stop(&serve_route);
                stop_listener(address, &shutdown, listener_thread);
                return Err("O estado de pareamento está indisponível.".into());
            }
        };

        *running = Some(RunningBridge {
            address,
            shutdown,
            listener_thread: Some(listener_thread),
            pairing,
            mobile_requests,
            serve_route,
        });

        Ok((
            BridgeStarted {
                endpoint: format!("http://{address}"),
                pairing_qr_data_url,
                pairing_expires_at_unix_ms,
                paired_devices,
            },
            bootstrap,
        ))
    }

    fn set_mobile_context(
        &self,
        context: requests::MobileConversationContextInput,
    ) -> Result<u64, String> {
        self.mobile_context
            .lock()
            .map_err(|_| "O contexto móvel está indisponível.".to_string())?
            .update(context)
    }

    fn set_mobile_catalog(&self, targets: Vec<requests::MobileCatalogTarget>) -> Result<u64, String> {
        self.mobile_catalog.lock()
            .map_err(|_| "O catálogo móvel está indisponível.".to_string())?
            .replace(targets)
    }

    fn publish_orchestrator_approval(&self, card: requests::OrchestratorApprovalCard) -> Result<(), String> {
        let newly_published = {
            self.orchestrator_approvals.lock()
                .map_err(|_| "A central móvel de aprovações está indisponível.".to_string())?
                .publish(card.clone())?
        };
        if newly_published { self.notify_approval_subscribers(&card); }
        Ok(())
    }

    fn notify_approval_subscribers(&self, card: &requests::OrchestratorApprovalCard) {
        let configured_store = match self.web_push_store.lock() {
            Ok(configured) => configured.clone(),
            Err(_) => return,
        };
        let Some(push_store) = configured_store else { return; };
        let (paired_device_ids, contact) = {
            let running = match self.running.lock() { Ok(running) => running, Err(_) => return };
            let Some(bridge) = running.as_ref() else { return; };
            let mut pairing = match bridge.pairing.lock() { Ok(pairing) => pairing, Err(_) => return };
            (
                pairing.paired_devices().into_iter().map(|device| device.device_id).collect::<Vec<_>>(),
                bridge.serve_route.origin.clone(),
            )
        };
        let (private_key, ttl_seconds, subscriptions) = match push_store.lock()
            .map_err(|_| ())
            .and_then(|store| store.subscriptions_for_devices(&paired_device_ids).map_err(|_| ()))
        {
            Ok(result) if !result.2.is_empty() => result,
            _ => return,
        };
        let approval_id = card.approval_id.clone();
        let run_id = card.run_id.clone();
        let stage_id = card.stage_id.clone();
        tauri::async_runtime::spawn(async move {
            for subscription in subscriptions {
                let result = push_store::send_approval_push(
                    private_key.as_str(), &contact, ttl_seconds, &subscription, &approval_id, &run_id, &stage_id,
                ).await;
                if matches!(result, push_store::PushSendResult::SubscriptionGone) {
                    if let Ok(store) = push_store.lock() {
                        let _ = store.remove_subscription(&subscription.device_id, &subscription.endpoint);
                    }
                }
            }
        });
    }

    fn current_orchestrator_approval(&self) -> Result<Option<requests::OrchestratorApprovalCard>, String> {
        self.orchestrator_approvals.lock()
            .map_err(|_| "A central móvel de aprovações está indisponível.".to_string())
            .map(|mut approvals| approvals.current())
    }

    fn take_orchestrator_decision(&self, approval_id: &str, run_id: &str, stage_id: &str) -> Result<Option<requests::OrchestratorApprovalDecision>, String> {
        self.orchestrator_approvals.lock()
            .map_err(|_| "A central móvel de aprovações está indisponível.".to_string())
            .map(|mut approvals| approvals.take_decision(approval_id, run_id, stage_id))
    }

    fn cancel_orchestrator_approval(&self, approval_id: &str, run_id: &str, stage_id: &str) -> Result<bool, String> {
        self.orchestrator_approvals.lock()
            .map_err(|_| "A central móvel de aprovações está indisponível.".to_string())
            .map(|mut approvals| approvals.cancel(approval_id, run_id, stage_id))
    }

    fn claim_mobile_message(&self) -> Result<Option<requests::MobileMessageDispatch>, String> {
        let running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let Some(bridge) = running.as_ref() else {
            return Ok(None);
        };
        let dispatch = bridge
            .mobile_requests
            .lock()
            .map_err(|_| "A fila do Mobile Bridge está indisponível.".to_string())?
            .claim_next();
        Ok(dispatch)
    }

    fn complete_mobile_message(
        &self,
        request_id: &str,
        completion: requests::MobileRequestCompletion,
        error_code: Option<requests::MobileRequestErrorCode>,
        open_code_request_id: Option<&str>,
    ) -> Result<bool, String> {
        let running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let Some(bridge) = running.as_ref() else {
            return Ok(false);
        };
        let completed = bridge
            .mobile_requests
            .lock()
            .map_err(|_| "A fila do Mobile Bridge está indisponível.".to_string())?
            .complete(request_id, completion, error_code, open_code_request_id);
        Ok(completed)
    }

    fn mobile_message_status(
        &self,
        request_id: &str,
        target: &requests::MobileRequestTargetIdentity,
    ) -> Result<Option<requests::MobileRequestStatusResponse>, String> {
        let running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let Some(bridge) = running.as_ref() else {
            return Ok(None);
        };
        bridge
            .mobile_requests
            .lock()
            .map_err(|_| "A fila do Mobile Bridge está indisponível.".to_string())
            .map(|mut requests| requests.status_for_target(request_id, target))
    }

    fn status(&self) -> Result<BridgeStatus, String> {
        let mut running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let active = running.as_ref().is_some_and(|bridge| {
            bridge
                .listener_thread
                .as_ref()
                .is_some_and(|thread| !thread.is_finished())
        });
        if !active {
            self.stop_locked(&mut running)?;
        }
        let snapshot = if let Some(bridge) = running.as_ref() {
            let mut pairing = bridge
                .pairing
                .lock()
                .map_err(|_| "O estado de pareamento está indisponível.".to_string())?;
            Some((
                Some(format!("http://{}", bridge.address)),
                pairing.pairing_expiry(),
                pairing.paired_devices(),
            ))
        } else {
            let store = self
                .pairing_store
                .lock()
                .map_err(|_| "O armazenamento protegido do Mobile Bridge está indisponível.".to_string())?
                .clone();
            let paired_devices = match store {
                Some(store) => pairing::PairingState::load(Some(store))?.paired_devices(),
                None => Vec::new(),
            };
            Some((None, None, paired_devices))
        };
        Ok(BridgeStatus {
            running: running.is_some(),
            endpoint: snapshot.as_ref().and_then(|(endpoint, _, _)| endpoint.clone()),
            pairing_expires_at_unix_ms: snapshot
                .as_ref()
                .and_then(|(_, expiration, _)| *expiration),
            paired_devices: snapshot.map_or_else(Vec::new, |(_, _, devices)| devices),
        })
    }

    pub(crate) fn stop(&self) -> Result<(), String> {
        let mut running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        self.stop_locked(&mut running)
    }

    fn refresh_pairing(&self) -> Result<PairingInvitation, String> {
        let running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let bridge = running
            .as_ref()
            .ok_or("Inicie o gateway antes de gerar um QR de pareamento.")?;
        let invitation = bridge
            .pairing
            .lock()
            .map_err(|_| "O estado de pareamento está indisponível.".to_string())?
            .create_invitation(&bridge.serve_route.origin)
            .map(|(invitation, _bootstrap)| invitation)?;
        Ok(invitation)
    }

    fn revoke_device(&self, device_id: &str) -> Result<bool, String> {
        let revoked = {
            let running = self.running.lock()
                .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
            if let Some(bridge) = running.as_ref() {
                bridge.pairing.lock()
                    .map_err(|_| "O estado de pareamento está indisponível.".to_string())?
                    .revoke(device_id)?
            } else {
                false
            }
        };
        if revoked {
            if let Ok(configured) = self.web_push_store.lock() {
                if let Some(store) = configured.as_ref() {
                    if let Ok(store) = store.lock() { let _ = store.remove_device(device_id); }
                }
            }
        }
        Ok(revoked)
    }

    fn cancel_pairing(&self) -> Result<bool, String> {
        let running = self
            .running
            .lock()
            .map_err(|_| "O estado do Mobile Bridge está indisponível.".to_string())?;
        let Some(bridge) = running.as_ref() else {
            return Ok(false);
        };
        let cancelled = bridge
            .pairing
            .lock()
            .map_err(|_| "O estado de pareamento está indisponível.".to_string())?
            .cancel_invitation();
        Ok(cancelled)
    }

    #[cfg(test)]
    fn expire_pending_for_test(&self) {
        if let Ok(running) = self.running.lock() {
            if let Some(bridge) = running.as_ref() {
                if let Ok(mut pairing) = bridge.pairing.lock() {
                    pairing.seed_expired_invitation(&bridge.serve_route.origin);
                }
            }
        }
    }

    #[cfg(test)]
    fn expire_devices_for_test(&self) {
        if let Ok(running) = self.running.lock() {
            if let Some(bridge) = running.as_ref() {
                if let Ok(mut pairing) = bridge.pairing.lock() {
                    pairing.expire_devices_for_test();
                }
            }
        }
    }

    fn stop_locked(&self, running: &mut Option<RunningBridge>) -> Result<(), String> {
        let Some(bridge) = running.as_mut() else {
            return Ok(());
        };
        self.tailscale.stop(&bridge.serve_route)?;
        if let Some(mut bridge) = running.take() {
            bridge.stop_local();
        }
        if let Ok(mut approvals) = self.orchestrator_approvals.lock() {
            approvals.clear();
        }
        Ok(())
    }
}

impl RunningBridge {
    fn stop_local(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        let _ = TcpStream::connect_timeout(&self.address, Duration::from_millis(100));
        if let Some(listener_thread) = self.listener_thread.take() {
            let _ = listener_thread.join();
        }
    }
}

impl Drop for MobileBridge {
    fn drop(&mut self) {
        if let Ok(running) = self.running.get_mut() {
            if let Some(mut bridge) = running.take() {
                let _ = self.tailscale.stop(&bridge.serve_route);
                bridge.stop_local();
            }
        }
    }
}

fn stop_listener(address: SocketAddr, shutdown: &AtomicBool, listener_thread: JoinHandle<()>) {
    shutdown.store(true, Ordering::Release);
    let _ = TcpStream::connect_timeout(&address, Duration::from_millis(100));
    let _ = listener_thread.join();
}

#[tauri::command]
pub(crate) fn mobile_bridge_start<R: tauri::Runtime>(
    app: AppHandle<R>,
    bridge: State<'_, MobileBridge>,
) -> Result<BridgeStarted, String> {
    let pair_app = app.clone();
    let message_app = app;
    bridge
        .start_internal_with_events(
            Some(Arc::new(move |device| {
                let _ = pair_app.emit(MOBILE_BRIDGE_PAIRED_EVENT, device);
            })),
            Some(Arc::new(move |request_id| {
                message_app
                    .emit(MOBILE_BRIDGE_MESSAGE_EVENT, request_id)
                    .map_err(|_| {
                        "A Normandy não conseguiu notificar o workspace do pedido móvel."
                            .to_string()
                    })
            })),
        )
        .map(|(started, _bootstrap)| started)
}

#[tauri::command]
pub(crate) fn mobile_bridge_status(
    bridge: State<'_, MobileBridge>,
) -> Result<BridgeStatus, String> {
    bridge.status()
}

#[tauri::command]
pub(crate) fn mobile_bridge_stop(bridge: State<'_, MobileBridge>) -> Result<(), String> {
    bridge.stop()
}

#[tauri::command]
pub(crate) fn mobile_bridge_pairing_refresh(
    bridge: State<'_, MobileBridge>,
) -> Result<BridgePairingRefresh, String> {
    let invitation = bridge.refresh_pairing()?;
    Ok(BridgePairingRefresh {
        pairing_qr_data_url: invitation.qr_data_url,
        pairing_expires_at_unix_ms: invitation.expires_at_unix_ms,
    })
}

#[tauri::command]
pub(crate) fn mobile_bridge_device_revoke(
    device_id: String,
    bridge: State<'_, MobileBridge>,
) -> Result<bool, String> {
    if device_id.len() != 22
        || !device_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err("O identificador do celular pareado é inválido.".into());
    }
    bridge.revoke_device(&device_id)
}

#[tauri::command]
pub(crate) fn mobile_bridge_context_set(
    context: requests::MobileConversationContextInput,
    bridge: State<'_, MobileBridge>,
) -> Result<u64, String> {
    bridge.set_mobile_context(context)
}

#[tauri::command]
pub(crate) fn mobile_bridge_catalog_set(
    targets: Vec<requests::MobileCatalogTarget>,
    bridge: State<'_, MobileBridge>,
) -> Result<u64, String> {
    bridge.set_mobile_catalog(targets)
}

#[tauri::command]
pub(crate) fn mobile_bridge_orchestrator_approval_publish(
    card: requests::OrchestratorApprovalCard,
    bridge: State<'_, MobileBridge>,
) -> Result<(), String> {
    bridge.publish_orchestrator_approval(card)
}

#[tauri::command]
pub(crate) fn mobile_bridge_orchestrator_approval_current(
    bridge: State<'_, MobileBridge>,
) -> Result<Option<requests::OrchestratorApprovalCard>, String> {
    bridge.current_orchestrator_approval()
}

#[tauri::command]
pub(crate) fn mobile_bridge_orchestrator_approval_take(
    approval_id: String,
    run_id: String,
    stage_id: String,
    bridge: State<'_, MobileBridge>,
) -> Result<Option<requests::OrchestratorApprovalDecision>, String> {
    if !requests::valid_request_id(&approval_id) || !requests::valid_request_id(&run_id) || stage_id.is_empty()
        || stage_id.len() > 64 || !stage_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
        return Err("A correlação da aprovação do Orchestrator é inválida.".into());
    }
    bridge.take_orchestrator_decision(&approval_id, &run_id, &stage_id)
}

#[tauri::command]
pub(crate) fn mobile_bridge_orchestrator_approval_cancel(
    approval_id: String,
    run_id: String,
    stage_id: String,
    bridge: State<'_, MobileBridge>,
) -> Result<bool, String> {
    if !requests::valid_request_id(&approval_id) || !requests::valid_request_id(&run_id) || stage_id.is_empty()
        || stage_id.len() > 64 || !stage_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
        return Err("A correlação da aprovação do Orchestrator é inválida.".into());
    }
    bridge.cancel_orchestrator_approval(&approval_id, &run_id, &stage_id)
}

#[tauri::command]
pub(crate) fn mobile_bridge_message_claim(
    bridge: State<'_, MobileBridge>,
) -> Result<Option<requests::MobileMessageDispatch>, String> {
    bridge.claim_mobile_message()
}

#[tauri::command]
pub(crate) fn mobile_bridge_message_complete(
    request_id: String,
    status: requests::MobileRequestCompletion,
    error_code: Option<requests::MobileRequestErrorCode>,
    open_code_request_id: Option<String>,
    bridge: State<'_, MobileBridge>,
) -> Result<bool, String> {
    if request_id.len() != 36 || !requests::valid_request_id(&request_id) {
        return Err("O identificador do envio móvel é inválido.".into());
    }
    if open_code_request_id
        .as_deref()
        .is_some_and(|id| id.is_empty() || id.len() > 256 || id.chars().any(char::is_control))
    {
        return Err("O identificador de mensagem OpenCode do recibo é inválido.".into());
    }
    bridge.complete_mobile_message(
        &request_id,
        status,
        error_code,
        open_code_request_id.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn mobile_bridge_message_status(
    request_id: String,
    target: requests::MobileRequestTargetIdentity,
    bridge: State<'_, MobileBridge>,
) -> Result<Option<requests::MobileRequestStatusResponse>, String> {
    if request_id.len() != 36 || !requests::valid_request_id(&request_id) {
        return Err("O identificador do envio móvel é inválido.".into());
    }
    target.validate()?;
    bridge.mobile_message_status(&request_id, &target)
}

#[tauri::command]
pub(crate) fn mobile_bridge_pairing_cancel(
    bridge: State<'_, MobileBridge>,
) -> Result<bool, String> {
    bridge.cancel_pairing()
}

fn serve(
    listener: TcpListener,
    shutdown: Arc<AtomicBool>,
    pairing: Arc<Mutex<pairing::PairingState>>,
    mobile_context: Arc<Mutex<requests::MobileContextStore>>,
    mobile_catalog: Arc<Mutex<requests::MobileCatalogStore>>,
    orchestrator_approvals: Arc<Mutex<requests::OrchestratorApprovalStore>>,
    web_push_store: Option<Arc<Mutex<push_store::ProtectedPushStore>>>,
    mobile_requests: Arc<Mutex<requests::MobileRequestStore>>,
    pair_event: Option<PairEventEmitter>,
    mobile_message_event: Option<MobileMessageEmitter>,
) {
    loop {
        match listener.accept() {
            Ok((mut stream, peer)) => {
                if shutdown.load(Ordering::Acquire) {
                    break;
                }
                if !peer.ip().is_loopback() {
                    let _ = write_response(&mut stream, HttpResponse::empty(Response::NotFound));
                    continue;
                }
                let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
                let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
                let response = handle_request(
                    &mut stream,
                    &pairing,
                    &mobile_context,
                    &mobile_catalog,
                    &orchestrator_approvals,
                    web_push_store.as_ref(),
                    &mobile_requests,
                    pair_event.as_ref(),
                    mobile_message_event.as_ref(),
                );
                let _ = write_response(&mut stream, response);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn mobile_context_for_device(
    device_id: &str,
    mobile_context: &Mutex<requests::MobileContextStore>,
    mobile_catalog: &Mutex<requests::MobileCatalogStore>,
) -> Result<Option<requests::MobileConversationContextSnapshot>, ()> {
    // Etapa 6 can provide a device-specific target. Until that device has selected one,
    // the authenticated mobile page follows the active context published by Desktop.
    let selected_target = {
        let catalog = mobile_catalog.lock().map_err(|_| ())?;
        catalog
            .selected(device_id)
            .map(|(target, revision)| target.public_snapshot(revision))
    };
    if selected_target.is_some() {
        return Ok(selected_target);
    }
    mobile_context
        .lock()
        .map_err(|_| ())
        .map(|context| context.snapshot())
}

fn handle_request(
    stream: &mut TcpStream,
    pairing: &Mutex<pairing::PairingState>,
    mobile_context: &Mutex<requests::MobileContextStore>,
    mobile_catalog: &Mutex<requests::MobileCatalogStore>,
    orchestrator_approvals: &Mutex<requests::OrchestratorApprovalStore>,
    web_push_store: Option<&Arc<Mutex<push_store::ProtectedPushStore>>>,
    mobile_requests: &Mutex<requests::MobileRequestStore>,
    pair_event: Option<&PairEventEmitter>,
    mobile_message_event: Option<&MobileMessageEmitter>,
) -> HttpResponse {
    let request = match read_request(stream) {
        Ok(request) => request,
        Err(response) => return HttpResponse::empty(response),
    };

    if request.path == "/service-worker.js" {
        if request.method != "GET" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.body.is_empty() { return HttpResponse::empty(Response::PayloadTooLarge); }
        let mut response = HttpResponse::bytes(Response::Ok, "application/javascript; charset=utf-8", PUSH_SERVICE_WORKER.as_bytes());
        response.headers.push(("Service-Worker-Allowed", Zeroizing::new("/".into())));
        response.headers.push(("Cache-Control", Zeroizing::new("no-cache".into())));
        response.headers.push(("X-Content-Type-Options", Zeroizing::new("nosniff".into())));
        return response;
    }
    if request.path == "/mobile-bridge-push-client.js" {
        if request.method != "GET" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.body.is_empty() { return HttpResponse::empty(Response::PayloadTooLarge); }
        let mut response = HttpResponse::bytes(Response::Ok, "application/javascript; charset=utf-8", PUSH_CLIENT.as_bytes());
        response.headers.push(("X-Content-Type-Options", Zeroizing::new("nosniff".into())));
        return response;
    }
    if request.path == "/manifest.webmanifest" {
        if request.method != "GET" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.body.is_empty() { return HttpResponse::empty(Response::PayloadTooLarge); }
        return HttpResponse::bytes(Response::Ok, "application/manifest+json; charset=utf-8", PWA_MANIFEST.as_bytes());
    }
    if request.path == "/normandy-app-icon.png" {
        if request.method != "GET" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.body.is_empty() { return HttpResponse::empty(Response::PayloadTooLarge); }
        return pwa_icon_png().map_or_else(|| HttpResponse::empty(Response::InternalServerError),
            |icon| HttpResponse::bytes(Response::Ok, "image/png", icon));
    }

    if request.path == "/pair" {
        if request.method != "GET" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request.body.is_empty() {
            return HttpResponse::empty(Response::PayloadTooLarge);
        }
        return pairing_page_response().unwrap_or_else(HttpResponse::empty);
    }

    if request.path == "/v1/pair/complete" {
        if request.method != "POST" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request
            .content_type
            .as_deref()
            .is_some_and(|value| value.split(';').next().unwrap_or("").trim() == "application/json")
        {
            return HttpResponse::empty(Response::UnsupportedMediaType);
        }
        let result = match pairing.lock() {
            Ok(mut state) => state.pair(&request.body, request.origin.as_deref()),
            Err(_) => return HttpResponse::empty(Response::Conflict),
        };
        return match result {
            Ok(completion) => {
                if let Some(emit) = pair_event {
                    emit(completion.device.clone());
                }
                let mut response = HttpResponse::json(Response::Created, completion.response_body);
                response.headers.push((
                    "Set-Cookie",
                    Zeroizing::new(format!(
                        "{MOBILE_SESSION_COOKIE}={}; Max-Age={MOBILE_SESSION_COOKIE_MAX_AGE_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Strict",
                        completion.session_token.as_str()
                    )),
                ));
                response
            }
            Err(error) => HttpResponse::empty(pairing_error_response(error)),
        };
    }

    let device_id = match pairing.lock() {
        Ok(mut state) => match state.authenticate(
            request.authorization.as_ref().map(|value| value.as_str()),
            request.session_cookie.as_ref().map(|token| token.as_str()),
        ) {
            Ok(device_id) => device_id,
            Err(error) => {
                let mut response = HttpResponse::empty(pairing_error_response(error));
                if request.session_cookie.is_some() {
                    response.headers.push((
                        "Set-Cookie",
                        Zeroizing::new(format!("{MOBILE_SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict")),
                    ));
                }
                return response;
            }
        },
        Err(_) => return HttpResponse::empty(Response::Conflict),
    };
    if request.path == "/v1/health" {
        if request.method != "GET" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request.body.is_empty() {
            return HttpResponse::empty(Response::PayloadTooLarge);
        }
        return HttpResponse::json(Response::Ok, Zeroizing::new(HEALTH_BODY.to_vec()));
    }

    let origin_allowed = || {
        request.origin.as_deref().is_none_or(|origin| {
            pairing
                .lock()
                .map(|state| state.origin_matches(Some(origin)))
                .unwrap_or(false)
        })
    };
    let strict_origin_allowed = || {
        request.origin.as_deref().is_some_and(|origin| pairing
            .lock()
            .map(|state| state.origin_matches(Some(origin)))
            .unwrap_or(false))
    };
    if request.session_cookie.is_some() && request.method != "GET" && !strict_origin_allowed() {
        return HttpResponse::empty(Response::Forbidden);
    }

    if request.path == "/v1/orchestrator/approvals" {
        if request.method != "GET" || !request.body.is_empty() {
            return HttpResponse::empty(if request.method == "GET" { Response::PayloadTooLarge } else { Response::MethodNotAllowed });
        }
        if !strict_origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        return match orchestrator_approvals.lock() {
            Ok(mut approvals) => json_response(Response::Ok, &approvals.current()),
            Err(_) => HttpResponse::empty(Response::Conflict),
        };
    }

    if request.path == "/v1/orchestrator/approvals/respond" {
        if request.method != "POST" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.content_type.as_deref().is_some_and(|value| value.split(';').next().unwrap_or("").trim() == "application/json") {
            return HttpResponse::empty(Response::UnsupportedMediaType);
        }
        if !strict_origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        let response: requests::OrchestratorApprovalResponse = match serde_json::from_slice(&request.body) {
            Ok(response) => response,
            Err(_) => return HttpResponse::empty(Response::BadRequest),
        };
        return match orchestrator_approvals.lock() {
            Ok(mut approvals) => match approvals.respond(response) {
                Ok(()) => json_response(Response::Accepted, &serde_json::json!({"accepted":true})),
                Err(_) => HttpResponse::empty(Response::Conflict),
            },
            Err(_) => HttpResponse::empty(Response::Conflict),
        };
    }

    if request.path == "/v1/push/config" {
        if request.method != "GET" || !request.body.is_empty() {
            return HttpResponse::empty(if request.method == "GET" { Response::PayloadTooLarge } else { Response::MethodNotAllowed });
        }
        if !strict_origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        let Some(store) = web_push_store else { return HttpResponse::empty(Response::ServiceUnavailable); };
        let (public_key, subscribed) = match store.lock() {
            Ok(store) => match (store.public_key(), store.has_subscription(&device_id)) {
                (Ok(public_key), Ok(subscribed)) => (public_key, subscribed),
                _ => return HttpResponse::empty(Response::ServiceUnavailable),
            },
            Err(_) => return HttpResponse::empty(Response::ServiceUnavailable),
        };
        return json_response(Response::Ok, &serde_json::json!({
            "available": true,
            "applicationServerKey": public_key,
            "subscribed": subscribed,
        }));
    }

    if request.path == "/v1/push/subscription" {
        if !strict_origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        let Some(store) = web_push_store else { return HttpResponse::empty(Response::ServiceUnavailable); };
        return match request.method.as_str() {
            "POST" => {
                if !request.content_type.as_deref().is_some_and(|value| value.split(';').next().unwrap_or("").trim() == "application/json") {
                    return HttpResponse::empty(Response::UnsupportedMediaType);
                }
                let subscription: BrowserPushSubscription = match serde_json::from_slice(&request.body) {
                    Ok(subscription) => subscription,
                    Err(_) => return HttpResponse::empty(Response::BadRequest),
                };
                let _expiration_time = subscription.expiration_time;
                let stored = push_store::StoredPushSubscription {
                    device_id,
                    endpoint: subscription.endpoint,
                    p256dh: subscription.keys.p256dh,
                    auth: subscription.keys.auth,
                };
                let result = match store.lock() {
                    Ok(store) => store.upsert_subscription(stored),
                    Err(_) => return HttpResponse::empty(Response::ServiceUnavailable),
                };
                match result {
                    Ok(()) => json_response(Response::Created, &serde_json::json!({"subscribed":true})),
                    Err(_) => HttpResponse::empty(Response::BadRequest),
                }
            }
            "DELETE" => {
                if !request.body.is_empty() { return HttpResponse::empty(Response::PayloadTooLarge); }
                let result = match store.lock() {
                    Ok(store) => store.remove_device(&device_id),
                    Err(_) => return HttpResponse::empty(Response::ServiceUnavailable),
                };
                match result {
                    Ok(()) => json_response(Response::Ok, &serde_json::json!({"subscribed":false})),
                    Err(_) => HttpResponse::empty(Response::ServiceUnavailable),
                }
            }
            _ => HttpResponse::empty(Response::MethodNotAllowed),
        }
    }

    if request.path == "/v1/catalog" {
        if request.method != "GET" || !request.body.is_empty() {
            return HttpResponse::empty(if request.method == "GET" { Response::PayloadTooLarge } else { Response::MethodNotAllowed });
        }
        if !origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        let catalog = match mobile_catalog.lock() {
            Ok(catalog) => catalog.public_targets(),
            Err(_) => return HttpResponse::empty(Response::Conflict),
        };
        return json_response(Response::Ok, &catalog);
    }

    if request.path == "/v1/selection" {
        if request.method != "POST" { return HttpResponse::empty(Response::MethodNotAllowed); }
        if !request.content_type.as_deref().is_some_and(|value| value.split(';').next().unwrap_or("").trim() == "application/json") {
            return HttpResponse::empty(Response::UnsupportedMediaType);
        }
        if !origin_allowed() { return HttpResponse::empty(Response::Forbidden); }
        let selection: requests::MobileSelectionPayload = match serde_json::from_slice(&request.body) {
            Ok(selection) => selection,
            Err(_) => return HttpResponse::empty(Response::BadRequest),
        };
        let snapshot = match mobile_catalog.lock() {
            Ok(mut catalog) => match catalog.select(&device_id, &selection.project_id, &selection.worktree_id, &selection.session_id) {
                Ok(snapshot) => snapshot,
                Err(_) => return HttpResponse::empty(Response::Conflict),
            },
            Err(_) => return HttpResponse::empty(Response::Conflict),
        };
        return json_response(Response::Ok, &snapshot);
    }

    if request.path == "/v1/context" {
        if request.method != "GET" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request.body.is_empty() {
            return HttpResponse::empty(Response::PayloadTooLarge);
        }
        if !origin_allowed() {
            return HttpResponse::empty(Response::Forbidden);
        }
        let snapshot = match mobile_context_for_device(&device_id, mobile_context, mobile_catalog) {
            Ok(Some(snapshot)) => snapshot,
            Ok(None) | Err(()) => return HttpResponse::empty(Response::Conflict),
        };
        let mut snapshot = snapshot;
        if snapshot.context_revision == 0 {
            return HttpResponse::empty(Response::Conflict);
        }
        let unresolved = match mobile_requests.lock() {
            Ok(mut requests) => requests.has_unresolved_submission(),
            Err(_) => return HttpResponse::empty(Response::Conflict),
        };
        if unresolved {
            snapshot.can_submit = false;
            snapshot.blocked_reason =
                Some("Um envio móvel anterior ainda está sem estado terminal confirmado.".into());
        }
        return json_response(Response::Ok, &snapshot);
    }

    if request.path == "/v1/messages" {
        if request.method != "POST" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request
            .content_type
            .as_deref()
            .is_some_and(|value| value.split(';').next().unwrap_or("").trim() == "application/json")
        {
            return HttpResponse::empty(Response::UnsupportedMediaType);
        }
        if !pairing
            .lock()
            .map(|state| state.origin_matches(request.origin.as_deref()))
            .unwrap_or(false)
        {
            return HttpResponse::empty(Response::Forbidden);
        }
        let payload: requests::MobileSubmitPayload = match serde_json::from_slice(&request.body) {
            Ok(payload) => payload,
            Err(_) => return HttpResponse::empty(Response::BadRequest),
        };
        let context = match mobile_context_for_device(&device_id, mobile_context, mobile_catalog) {
            Ok(Some(context)) => context,
            Ok(None) | Err(()) => return HttpResponse::empty(Response::Conflict),
        };
        if context.context_revision == 0 {
            return HttpResponse::empty(Response::Conflict);
        }
        let (status, emit_request) = match mobile_requests.lock() {
            Ok(mut requests) => match requests.submit(&device_id, payload, &context) {
                Ok(result) => result,
                Err(error) => return HttpResponse::empty(mobile_request_error_response(error)),
            },
            Err(_) => return HttpResponse::empty(Response::Conflict),
        };
        if emit_request {
            let emit_result = mobile_message_event
                .ok_or_else(|| {
                    "O workspace Normandy não está disponível para receber o prompt.".to_string()
                })
                .and_then(|emit| emit(status.request_id.clone()));
            if emit_result.is_err() {
                if let Ok(mut requests) = mobile_requests.lock() {
                    requests.complete(
                        &status.request_id,
                        requests::MobileRequestCompletion::Failed,
                        Some(requests::MobileRequestErrorCode::DesktopBlocked),
                        None,
                    );
                }
                return json_response(
                    Response::ServiceUnavailable,
                    &requests::MobileRequestStatusResponse {
                        status: requests::MobileRequestStatus::Failed,
                        error: Some(
                            requests::MobileRequestErrorCode::DesktopBlocked
                                .public_message()
                                .into(),
                        ),
                        ..status
                    },
                );
            }
        }
        return json_response(Response::Accepted, &status);
    }

    if let Some(request_id) = request.path.strip_prefix("/v1/requests/") {
        if request.method != "GET" {
            return HttpResponse::empty(Response::MethodNotAllowed);
        }
        if !request.body.is_empty() {
            return HttpResponse::empty(Response::PayloadTooLarge);
        }
        if !origin_allowed() {
            return HttpResponse::empty(Response::Forbidden);
        }
        if request_id.len() != 36 || !requests::valid_request_id(request_id) {
            return HttpResponse::empty(Response::NotFound);
        }
        return match mobile_requests.lock() {
            Ok(mut requests) => match requests.status_for_device(&device_id, request_id) {
                Some(status) => json_response(Response::Ok, &status),
                None => HttpResponse::empty(Response::NotFound),
            },
            Err(_) => HttpResponse::empty(Response::Conflict),
        };
    }

    HttpResponse::empty(Response::NotFound)
}

fn mobile_request_error_response(error: requests::MobileRequestError) -> Response {
    match error {
        requests::MobileRequestError::BadRequest => Response::BadRequest,
        requests::MobileRequestError::PayloadTooLarge => Response::PayloadTooLarge,
        requests::MobileRequestError::StaleContext
        | requests::MobileRequestError::ContextUnavailable
        | requests::MobileRequestError::IdempotencyConflict => Response::Conflict,
        requests::MobileRequestError::Busy | requests::MobileRequestError::Capacity => {
            Response::TooManyRequests
        }
    }
}

fn pairing_error_response(error: pairing::PairingError) -> Response {
    match error {
        pairing::PairingError::BadRequest => Response::BadRequest,
        pairing::PairingError::Unauthorized => Response::Unauthorized,
        pairing::PairingError::Forbidden => Response::Forbidden,
        pairing::PairingError::TooManyRequests => Response::TooManyRequests,
        pairing::PairingError::DeviceLimitReached => Response::Conflict,
        pairing::PairingError::StorageFailure => Response::InternalServerError,
    }
}

fn pairing_page_response() -> Result<HttpResponse, Response> {
    let mut nonce_bytes = [0_u8; 18];
    getrandom::fill(&mut nonce_bytes).map_err(|_| Response::Conflict)?;
    let nonce = URL_SAFE_NO_PAD.encode(nonce_bytes);
    nonce_bytes.fill(0);
    let html = PAIR_PAGE.replace("__CSP_NONCE__", &nonce);
    let mut response = HttpResponse {
        status: Response::Ok,
        content_type: "text/html; charset=utf-8",
        body: Zeroizing::new(html.into_bytes()),
        headers: Vec::with_capacity(3),
    };
    response.headers.push((
        "Content-Security-Policy",
        Zeroizing::new(format!(
            "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; connect-src 'self'; img-src 'self' data:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        )),
    ));
    response
        .headers
        .push(("Referrer-Policy", Zeroizing::new("no-referrer".into())));
    response
        .headers
        .push(("X-Content-Type-Options", Zeroizing::new("nosniff".into())));
    Ok(response)
}

fn pwa_icon_png() -> Option<&'static [u8]> {
    let bytes = TAURI_ICON_ICO;
    if bytes.len() < 6 || u16::from_le_bytes(bytes.get(2..4)?.try_into().ok()?) != 1 { return None; }
    let count = usize::from(u16::from_le_bytes(bytes.get(4..6)?.try_into().ok()?));
    for index in 0..count {
        let entry = 6_usize.checked_add(index.checked_mul(16)?)?;
        let width = *bytes.get(entry)?;
        let height = *bytes.get(entry.checked_add(1)?)?;
        let width = if width == 0 { 256 } else { usize::from(width) };
        let height = if height == 0 { 256 } else { usize::from(height) };
        let length = usize::try_from(u32::from_le_bytes(bytes.get(entry.checked_add(8)?..entry.checked_add(12)?).and_then(|value| value.try_into().ok())?)).ok()?;
        let offset = usize::try_from(u32::from_le_bytes(bytes.get(entry.checked_add(12)?..entry.checked_add(16)?).and_then(|value| value.try_into().ok())?)).ok()?;
        let end = offset.checked_add(length)?;
        let image = bytes.get(offset..end)?;
        if width == 256 && height == 256 && image.starts_with(b"\x89PNG\r\n\x1a\n") { return Some(image); }
    }
    None
}

struct Request {
    method: String,
    path: String,
    authorization: Option<Zeroizing<String>>,
    session_cookie: Option<Zeroizing<String>>,
    origin: Option<String>,
    content_type: Option<String>,
    body: Zeroizing<Vec<u8>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BrowserPushSubscription {
    endpoint: String,
    expiration_time: Option<u64>,
    keys: BrowserPushKeys,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserPushKeys {
    p256dh: String,
    auth: String,
}

fn read_request(stream: &mut TcpStream) -> Result<Request, Response> {
    let mut reader = BufReader::with_capacity(1024, stream);
    let mut header_bytes = Zeroizing::new(Vec::with_capacity(1024));
    let mut total_header_bytes = 0_usize;
    loop {
        let line = read_header_line(&mut reader, &mut total_header_bytes)?;
        let terminator = line.as_slice() == b"\r\n";
        header_bytes.extend_from_slice(&line);
        if terminator {
            break;
        }
    }

    let text = std::str::from_utf8(header_bytes.as_slice()).map_err(|_| Response::BadRequest)?;
    let mut lines = text.split("\r\n");
    let mut request_line = lines
        .next()
        .ok_or(Response::BadRequest)?
        .split_ascii_whitespace();
    let method = request_line.next().ok_or(Response::BadRequest)?;
    let path = request_line.next().ok_or(Response::BadRequest)?;
    let version = request_line.next().ok_or(Response::BadRequest)?;
    if request_line.next().is_some()
        || !matches!(version, "HTTP/1.0" | "HTTP/1.1")
        || !path.starts_with('/')
        || path.contains('#')
        || path.contains('?')
    {
        return Err(Response::BadRequest);
    }

    let mut authorization = None;
    let mut session_cookie = None;
    let mut cookie_header_seen = false;
    let mut origin = None;
    let mut content_type = None;
    let mut host_seen = false;
    let mut content_length = 0_usize;
    let mut content_length_seen = false;
    let mut header_count = 0;
    for line in lines {
        if line.is_empty() {
            break;
        }
        header_count += 1;
        if header_count > MAX_HEADERS {
            return Err(Response::HeadersTooLarge);
        }
        let (name, value) = line.split_once(':').ok_or(Response::BadRequest)?;
        if name.is_empty() || !name.bytes().all(is_http_token_byte) {
            return Err(Response::BadRequest);
        }
        let value = value.trim();
        if value
            .bytes()
            .any(|byte| byte < 0x20 && byte != b'\t' || byte == 0x7f)
        {
            return Err(Response::BadRequest);
        }
        if name.eq_ignore_ascii_case("host") {
            if host_seen || value.is_empty() {
                return Err(Response::BadRequest);
            }
            host_seen = true;
        } else if name.eq_ignore_ascii_case("authorization") {
            if authorization.replace(Zeroizing::new(value.to_string())).is_some() {
                return Err(Response::BadRequest);
            }
        } else if name.eq_ignore_ascii_case("cookie") {
            if cookie_header_seen {
                return Err(Response::BadRequest);
            }
            cookie_header_seen = true;
            for cookie in value.split(';') {
                let Some((cookie_name, cookie_value)) = cookie.trim().split_once('=') else {
                    continue;
                };
                if cookie_name.trim() == MOBILE_SESSION_COOKIE {
                    if session_cookie.is_some() {
                        return Err(Response::BadRequest);
                    }
                    session_cookie = Some(Zeroizing::new(cookie_value.trim().to_string()));
                }
            }
        } else if name.eq_ignore_ascii_case("origin") {
            if origin.replace(value.to_string()).is_some() {
                return Err(Response::BadRequest);
            }
        } else if name.eq_ignore_ascii_case("content-type") {
            if content_type.replace(value.to_ascii_lowercase()).is_some() {
                return Err(Response::BadRequest);
            }
        } else if name.eq_ignore_ascii_case("content-length") {
            if content_length_seen {
                return Err(Response::BadRequest);
            }
            content_length_seen = true;
            content_length = value.parse::<usize>().map_err(|_| Response::BadRequest)?;
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(Response::BadRequest);
        }
    }
    if version == "HTTP/1.1" && !host_seen {
        return Err(Response::BadRequest);
    }
    if content_length > MAX_BODY_BYTES {
        return Err(Response::PayloadTooLarge);
    }

    let mut body = Zeroizing::new(vec![0_u8; content_length]);
    reader
        .read_exact(&mut body)
        .map_err(|_| Response::BadRequest)?;
    Ok(Request {
        method: method.to_string(),
        path: path.to_string(),
        authorization,
        session_cookie,
        origin,
        content_type,
        body,
    })
}

fn read_header_line(
    reader: &mut BufReader<&mut TcpStream>,
    total_bytes: &mut usize,
) -> Result<Zeroizing<Vec<u8>>, Response> {
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf().map_err(|_| Response::BadRequest)?;
        if available.is_empty() {
            return Err(Response::BadRequest);
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let length = newline.map_or(available.len(), |index| index + 1);
        if total_bytes.saturating_add(length) > MAX_HEADER_BYTES {
            return Err(Response::HeadersTooLarge);
        }
        line.extend_from_slice(&available[..length]);
        reader.consume(length);
        *total_bytes += length;
        if newline.is_some() {
            if !line.ends_with(b"\r\n") {
                return Err(Response::BadRequest);
            }
            return Ok(Zeroizing::new(line));
        }
    }
}

fn is_http_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

fn write_response(stream: &mut TcpStream, response: HttpResponse) -> std::io::Result<()> {
    let (status, reason) = response.status.status();
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nContent-Type: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        response.body.len(),
        response.content_type,
    )?;
    if response.status == Response::Unauthorized {
        stream.write_all(b"WWW-Authenticate: Bearer\r\n")?;
    }
    for (name, value) in &response.headers {
        write!(stream, "{name}: {}\r\n", value.as_str())?;
    }
    stream.write_all(b"\r\n")?;
    stream.write_all(&response.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Read, Write};
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};
    use sha2::Digest;

    #[test]
    fn pairing_refresh_serializes_the_frontend_ipc_contract() {
        let response = BridgePairingRefresh {
            pairing_qr_data_url: "data:image/png;base64,AA==".into(),
            pairing_expires_at_unix_ms: 1_900_000_000_000,
        };
        let serialized = serde_json::to_value(response).expect("serialize refresh response");

        assert_eq!(serialized["pairingQrDataUrl"], "data:image/png;base64,AA==");
        assert_eq!(serialized["pairingExpiresAtUnixMs"], 1_900_000_000_000_u64);
        assert!(serialized.get("qrDataUrl").is_none());
        assert!(serialized.get("expiresAtUnixMs").is_none());
    }

    #[test]
    fn pairing_issues_an_http_only_24_hour_cookie_that_restores_and_revokes_immediately() {
        let bridge = test_bridge();
        let (started, bootstrap) = bridge.start_internal(None).expect("start bridge fixture");
        let origin = "https://leoker.tail-example.ts.net";
        let qr_expiration = started
            .pairing_expires_at_unix_ms
            .expect("fresh QR expiration");
        let qr_ttl_ms = qr_expiration.saturating_sub(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock")
                .as_millis() as u64,
        );
        assert!(qr_ttl_ms > 0 && qr_ttl_ms <= 60_000);
        let paired = pair_request(&started.endpoint, origin, bootstrap.as_str());
        assert!(paired.starts_with("HTTP/1.1 201"));
        let body: serde_json::Value =
            serde_json::from_str(response_body(&paired)).expect("parse pairing response");
        assert!(body.get("token").is_none());
        let device_ttl_ms = body["expiresAtUnixMs"]
            .as_u64()
            .expect("device token expiry")
            .saturating_sub(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .expect("system clock")
                    .as_millis() as u64,
            );
        assert!(device_ttl_ms > 23 * 60 * 60 * 1_000 && device_ttl_ms <= 24 * 60 * 60 * 1_000);
        let (device_id, token) = pair_response_token(&paired);
        let set_cookie = paired
            .lines()
            .find(|line| line.starts_with("Set-Cookie: normandy_mobile_session="))
            .expect("Set-Cookie response header");
        assert!(set_cookie.contains("Max-Age=86400"));
        assert!(set_cookie.contains("Path=/"));
        assert!(set_cookie.contains("Secure"));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Strict"));

        let cookie = session_cookie_header(&token);
        let restored = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            None,
            Some(origin),
            None,
            &[],
            &cookie,
        );
        assert!(restored.starts_with("HTTP/1.1 200"));
        let duplicate_cookie = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            None,
            Some(origin),
            None,
            &[],
            &format!("{cookie}Cookie: {MOBILE_SESSION_COOKIE}={token}\r\n"),
        );
        assert!(duplicate_cookie.starts_with("HTTP/1.1 400"));

        bridge
            .publish_orchestrator_approval(requests::OrchestratorApprovalCard {
                approval_id: "b3df25a0-fc30-4f77-a9ad-a19629f0cae2".into(),
                run_id: "a3df25a0-fc30-4f77-a9ad-a19629f0cae1".into(),
                stage_id: "stage_1".into(),
                stage_title: "Etapa QA".into(),
                kind: requests::OrchestratorApprovalKind::StageReview,
                summary: "Aprovação sintética de teste; sem inferência.".into(),
                calls_used: 1,
                elapsed_ms: 100,
            })
            .expect("publish fixture approval");
        let cross_origin_decision = request(
            &started.endpoint,
            "POST",
            "/v1/orchestrator/approvals/respond",
            None,
            Some("https://attacker.invalid"),
            Some("application/json"),
            br#"{"approvalId":"b3df25a0-fc30-4f77-a9ad-a19629f0cae2","action":"approve","instruction":null}"#,
            &cookie,
        );
        assert!(cross_origin_decision.starts_with("HTTP/1.1 403"));
        let restored_approval = request(
            &started.endpoint,
            "GET",
            "/v1/orchestrator/approvals",
            None,
            Some(origin),
            None,
            &[],
            &cookie,
        );
        assert!(restored_approval.starts_with("HTTP/1.1 200"));
        let approval: serde_json::Value =
            serde_json::from_str(response_body(&restored_approval)).expect("parse restored approval");
        assert_eq!(approval["approvalId"], "b3df25a0-fc30-4f77-a9ad-a19629f0cae2");

        assert!(bridge.revoke_device(&device_id).expect("revoke paired device"));
        let revoked = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            None,
            Some(origin),
            None,
            &[],
            &cookie,
        );
        assert!(revoked.starts_with("HTTP/1.1 401"));
        assert!(revoked.contains("Set-Cookie: normandy_mobile_session=; Max-Age=0"));
        bridge.stop().expect("stop bridge fixture");
    }

    #[cfg(windows)]
    #[test]
    fn protected_pairing_state_survives_native_restart_and_revocation() {
        let (root, store) = temporary_pairing_store();
        let origin = "https://qa.tail-example.ts.net";
        let mut first_process = pairing::PairingState::load(Some(Arc::clone(&store)))
            .expect("load empty QA pairing state");
        let (_, bootstrap) = first_process
            .create_invitation(origin)
            .expect("create one-time bootstrap");
        assert!(store.load().expect("read pre-pair storage").is_empty());

        let body = serde_json::to_vec(&serde_json::json!({ "bootstrap": bootstrap.as_str() }))
            .expect("serialize pairing completion fixture");
        let completion = first_process
            .pair(&body, Some(origin))
            .expect("pair first device");
        let device_id = completion.device.device_id.clone();
        let token = Zeroizing::new(completion.session_token.to_string());
        drop(completion);

        let encrypted_file = root.join("mobile-bridge").join("paired-devices.dpapi");
        let encrypted = fs::read(&encrypted_file).expect("read encrypted pairing fixture");
        assert!(!encrypted
            .windows(device_id.len())
            .any(|window| window == device_id.as_bytes()));
        assert!(!encrypted
            .windows(token.len())
            .any(|window| window == token.as_bytes()));

        drop(first_process);
        let mut restarted_process = pairing::PairingState::load(Some(Arc::clone(&store)))
            .expect("restore QA pairing state after native restart");
        let devices = restarted_process.paired_devices();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].device_id, device_id);
        assert_eq!(
            restarted_process
                .authenticate(None, Some(token.as_str()))
                .expect("old browser cookie authenticates after restart"),
            device_id
        );

        assert!(restarted_process
            .revoke(&device_id)
            .expect("persist device revocation"));
        drop(restarted_process);
        let mut after_revocation = pairing::PairingState::load(Some(Arc::clone(&store)))
            .expect("reload revoked pairing state");
        assert!(after_revocation.paired_devices().is_empty());
        assert_eq!(
            after_revocation.authenticate(None, Some(token.as_str())),
            Err(pairing::PairingError::Unauthorized)
        );
        fs::remove_dir_all(root).expect("remove isolated pairing-store fixture");
    }

    #[cfg(windows)]
    #[test]
    fn protected_pairing_state_isolated_by_app_profile_and_discards_expired_devices() {
        let (root, qa_store) = temporary_pairing_store();
        let qa_device = pairing_store::StoredPairingDevice {
            device_id: "A".repeat(22),
            token_digest: [7_u8; 32],
            expires_at_unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock")
                .as_millis() as u64
                + pairing::DEVICE_TOKEN_TTL_SECONDS * 1_000,
        };
        qa_store.save(std::slice::from_ref(&qa_device)).expect("save QA profile pairing");
        let production_profile = pairing_store::ProtectedPairingStore::new(
            root.clone(),
            "com.normandy.desktop",
        )
        .expect("create production profile pairing store");
        assert!(production_profile.load().is_err());

        let expired_store = Arc::new(
            pairing_store::ProtectedPairingStore::new(root.join("expired"), "com.normandy.desktop.qa")
                .expect("create expired-state fixture store"),
        );
        let expired_device = pairing_store::StoredPairingDevice {
            device_id: "B".repeat(22),
            token_digest: [9_u8; 32],
            expires_at_unix_ms: 1,
        };
        expired_store
            .save(std::slice::from_ref(&expired_device))
            .expect("save expired device fixture");
        let mut expired_state = pairing::PairingState::load(Some(Arc::clone(&expired_store)))
            .expect("load and prune expired device");
        assert!(expired_state.paired_devices().is_empty());
        assert!(expired_store.load().expect("read pruned fixture").is_empty());

        fs::remove_dir_all(root).expect("remove isolated pairing-store fixtures");
    }

    #[cfg(windows)]
    #[test]
    fn bridge_restart_restores_two_devices_without_consuming_or_reissuing_a_qr() {
        let (root, store) = temporary_pairing_store();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_millis() as u64;
        let tokens = ["A".repeat(43), "B".repeat(43)];
        let devices = tokens
            .iter()
            .enumerate()
            .map(|(index, token)| pairing_store::StoredPairingDevice {
                device_id: if index == 0 { "C".repeat(22) } else { "D".repeat(22) },
                token_digest: sha2::Sha256::digest(token.as_bytes()).into(),
                expires_at_unix_ms: now + pairing::DEVICE_TOKEN_TTL_SECONDS * 1_000,
            })
            .collect::<Vec<_>>();
        store.save(&devices).expect("persist two QA devices");

        let bridge = test_bridge();
        bridge
            .configure_pairing_store(root.clone(), "com.normandy.desktop.qa")
            .expect("configure isolated QA storage");
        let (started, bootstrap) = bridge
            .start_internal(None)
            .expect("start bridge with restored devices");
        assert!(started.pairing_qr_data_url.is_none());
        assert!(started.pairing_expires_at_unix_ms.is_none());
        assert_eq!(started.paired_devices.len(), 2);
        assert!(bootstrap.is_empty());

        let cookie = session_cookie_header(&tokens[0]);
        let origin = "https://leoker.tail-example.ts.net";
        let approvals = request(
            &started.endpoint,
            "GET",
            "/v1/orchestrator/approvals",
            None,
            Some(origin),
            None,
            &[],
            &cookie,
        );
        assert!(approvals.starts_with("HTTP/1.1 200"));
        bridge.stop().expect("stop restarted bridge fixture");
        drop(bridge);
        fs::remove_dir_all(root).expect("remove isolated QA store");
    }

    #[test]
    fn refreshing_invitation_preserves_an_existing_paired_device() {
        let bridge = test_bridge();
        let (started, bootstrap) = bridge.start_internal(None).expect("start bridge fixture");
        let origin = "https://leoker.tail-example.ts.net";
        let paired = pair_request(&started.endpoint, origin, bootstrap.as_str());
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (device_id, _) = pair_response_token(&paired);

        let invitation = bridge.refresh_pairing().expect("create another invitation");
        assert!(invitation.qr_data_url.starts_with("data:image/png;base64,"));
        let status = bridge.status().expect("read bridge status");
        assert_eq!(status.paired_devices.len(), 1);
        assert_eq!(status.paired_devices[0].device_id, device_id);

        bridge.stop().expect("stop bridge fixture");
    }

    #[test]
    fn embedded_mobile_workspace_targets_the_authenticated_gateway_not_open_code_directly() {
        assert!(PAIR_PAGE.contains("id=\"mobile-workspace\""));
        assert!(PAIR_PAGE.contains("id=\"project-select\" disabled"));
        assert!(PAIR_PAGE.contains("id=\"session-select\" disabled"));
        assert!(PAIR_PAGE.contains("id=\"prompt-input\""));
        assert!(
            PAIR_PAGE.contains("id=\"send-prompt\" class=\"send-button\" type=\"button\" disabled")
        );
        assert!(PAIR_PAGE.contains("id=\"retry-send\""));
        assert!(PAIR_PAGE.contains("id=\"send-request-reference\""));
        assert!(PAIR_PAGE.contains("id=\"send-opencode-reference\""));
        assert!(PAIR_PAGE.contains("RequestId para rastreamento"));
        assert_eq!(PAIR_PAGE.matches("fetch('/v1/messages'").count(), 1);
        assert!(PAIR_PAGE.contains("receipt.status === 'completed'"));
        assert!(PAIR_PAGE.contains("receipt.status === 'noResponse'"));
        assert!(PAIR_PAGE.contains("submissionRetryRequired"));
        assert!(PAIR_PAGE.contains("retrySendButton.addEventListener('click'"));
        assert!(PAIR_PAGE.contains("fetch(`/v1/requests/${encodeURIComponent(requestId)}`"));
        assert!(PAIR_PAGE.contains("/v1/orchestrator/approvals/respond"));
        assert!(PAIR_PAGE.contains("Continuar (+5 chamadas)"));
        let push_enable_button = PAIR_PAGE.find("id=\"orchestrator-notifications\"").expect("push setup control");
        let approval_panel = PAIR_PAGE.find("id=\"orchestrator-approvals\"").expect("approval panel");
        assert!(push_enable_button < approval_panel, "push enrollment must remain available before an approval exists");
        assert!(PUSH_CLIENT.contains("credentials: 'same-origin'"));
        assert!(PUSH_CLIENT.contains("/v1/push/subscription"));
        assert!(PUSH_SERVICE_WORKER.contains("self.clients.openWindow(destination)"));
        assert!(PUSH_CLIENT.contains("Notification.requestPermission()"));
        assert!(PUSH_CLIENT.contains("navigator.serviceWorker.register('/service-worker.js'"));
        assert!(PAIR_PAGE.contains("/manifest.webmanifest"));
        assert!(PUSH_SERVICE_WORKER.contains("notificationclick"));
        assert!(PUSH_SERVICE_WORKER.contains("approval: target.approvalId"));
        assert!(!PUSH_SERVICE_WORKER.contains("/v1/orchestrator/approvals/respond"), "push/click handlers must never answer an approval");
        assert!(PUSH_SERVICE_WORKER.contains("tag: `approval-${target.approvalId}`"));
        assert!(PAIR_PAGE.contains("value.stageId !== approvalDeepLink.stageId"));
        assert!(PAIR_PAGE.contains("approval-arrival"));
        assert!(PUSH_CLIENT.contains("createOscillator"));
        assert!(PAIR_PAGE.len() as u64 <= MAX_PAIRING_PAGE_BYTES);
        assert!(PAIR_PAGE.contains("fetch('/v1/messages'"));
        assert!(PAIR_PAGE.contains("fetch(`/v1/requests/"));
        assert!(!PAIR_PAGE.contains("/api/session/"));
        assert!(!PAIR_PAGE.contains("/v1/catalog"));
        assert!(!PAIR_PAGE.contains("localStorage"));
        assert!(!PAIR_PAGE.contains("sessionStorage"));
        assert!(PAIR_PAGE.contains("credentials: 'same-origin'"));
        assert!(PAIR_PAGE.contains("let contextRefreshPromise = null;"));
        assert!(PAIR_PAGE.contains("controller.abort(), 5_000"));
        assert!(PAIR_PAGE.contains("Atualizando o destino ativo da Normandy Desktop"));
        assert!(PAIR_PAGE.contains("A atualização do destino expirou após 5 segundos"));
        assert!(PAIR_PAGE.contains("refreshContextButton.setAttribute('aria-busy', 'true')"));
        assert!(PAIR_PAGE.contains("function restoreSession()"));
        assert!(PAIR_PAGE.contains("async function restoreSessionOnce()"));
        assert!(PAIR_PAGE.contains("window.addEventListener('pageshow'"));
        assert!(PAIR_PAGE.contains("await refreshApprovals();"));
        assert!(PAIR_PAGE.contains("let contextRefreshPromise = null;"));
        assert!(PAIR_PAGE.contains("controller.abort(), 5_000"));
        assert!(PAIR_PAGE.contains("Atualizando o destino ativo da Normandy Desktop"));
        assert!(PAIR_PAGE.contains("A atualização do destino expirou após 5 segundos"));
        assert!(PAIR_PAGE.contains("refreshContextButton.setAttribute('aria-busy', 'true')"));
        assert!(!PAIR_PAGE.contains("Authorization: `Bearer"));
        assert!(!PAIR_PAGE.contains("paired.token"));
    }

    #[test]
    fn pwa_manifest_and_service_worker_are_served_from_the_pairing_origin_with_root_scope() {
        let bridge = test_bridge();
        let (started, _) = bridge.start_internal(None).expect("start isolated gateway");
        let worker = request(&started.endpoint, "GET", "/service-worker.js", None, None, None, &[], "");
        assert!(worker.starts_with("HTTP/1.1 200"));
        assert!(worker.contains("Service-Worker-Allowed: /"));
        assert!(response_body(&worker).contains("notificationclick"));
        assert!(response_body(&worker).contains("approvalId"));

        let icon_bytes = pwa_icon_png().expect("extract existing square app icon for PWA");
        assert!(icon_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(icon_bytes.len() < 150_000, "reuse the existing square app-icon resource without embedding the full portrait asset");

        let manifest = request(&started.endpoint, "GET", "/manifest.webmanifest", None, None, None, &[], "");
        assert!(manifest.starts_with("HTTP/1.1 200"));
        let manifest: serde_json::Value = serde_json::from_str(response_body(&manifest)).expect("parse PWA manifest");
        assert_eq!(manifest["start_url"], "/pair");
        assert_eq!(manifest["scope"], "/");
        assert_eq!(manifest["icons"][0]["src"], "/normandy-app-icon.png");

        let page = request(&started.endpoint, "GET", "/pair", None, None, None, &[], "");
        assert!(page.starts_with("HTTP/1.1 200"));
        assert!(page.contains("worker-src 'self'"));
        assert!(page.contains("mobile-bridge-push-client.js"));
        assert!(response_body(&page).len() as u64 <= MAX_PAIRING_PAGE_BYTES);
        bridge.stop().expect("stop isolated gateway");
    }

    #[cfg(windows)]
    #[test]
    fn web_push_subscription_is_bound_to_the_paired_device_and_removed_on_revoke() {
        let (root, _) = temporary_pairing_store();
        let bridge = test_bridge();
        bridge.configure_pairing_store(root.clone(), "com.normandy.desktop.qa")
            .expect("configure isolated pairing storage");
        bridge.configure_web_push_store(root.clone(), "com.normandy.desktop.qa")
            .expect("configure isolated Web Push storage");
        let (started, bootstrap) = bridge.start_internal(None).expect("start isolated Bridge");
        let origin = "https://leoker.tail-example.ts.net";
        let paired = pair_request(&started.endpoint, origin, bootstrap.as_str());
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (device_id, token) = pair_response_token(&paired);
        let cookie = session_cookie_header(&token);

        let unauthorized = request(&started.endpoint, "GET", "/v1/push/config", None, Some(origin), None, &[], "");
        assert!(unauthorized.starts_with("HTTP/1.1 401"));
        let config = request(&started.endpoint, "GET", "/v1/push/config", None, Some(origin), None, &[], &cookie);
        assert!(config.starts_with("HTTP/1.1 200"));
        let config: serde_json::Value = serde_json::from_str(response_body(&config)).expect("parse public VAPID configuration");
        assert_eq!(config["available"], true);
        assert_eq!(config["subscribed"], false);
        let public_key = config["applicationServerKey"].as_str().expect("public key only");
        assert_eq!(URL_SAFE_NO_PAD.decode(public_key).expect("decode public key").len(), 65);
        assert!(config.get("privateKey").is_none());

        let body = serde_json::to_vec(&serde_json::json!({
            "endpoint": "https://fcm.googleapis.com/fcm/send/isolated-fixture",
            "expirationTime": null,
            "keys": {
                "p256dh": "BLMbF9ffKBiWQLCKvTHb6LO8Nb6dcUh6TItC455vu2kElga6PQvUmaFyCdykxY2nOSSL3yKgfbmFLRTUaGv4yV8",
                "auth": "xS03Fi5ErfTNH_l9WHE9Ig"
            }
        })).expect("serialize synthetic browser subscription");
        let wrong_origin = request(&started.endpoint, "POST", "/v1/push/subscription", None,
            Some("https://attacker.invalid"), Some("application/json"), &body, &cookie);
        assert!(wrong_origin.starts_with("HTTP/1.1 403"));
        let saved = request(&started.endpoint, "POST", "/v1/push/subscription", None,
            Some(origin), Some("application/json"), &body, &cookie);
        assert!(saved.starts_with("HTTP/1.1 201"));
        assert!(!response_body(&saved).contains("isolated-fixture"));
        let registered = request(&started.endpoint, "GET", "/v1/push/config", None, Some(origin), None, &[], &cookie);
        let registered: serde_json::Value = serde_json::from_str(response_body(&registered)).expect("read current-device push state");
        assert_eq!(registered["subscribed"], true);

        let bad_endpoint_body = serde_json::to_vec(&serde_json::json!({
            "endpoint": "http://127.0.0.1:8080/internal",
            "expirationTime": null,
            "keys": {
                "p256dh": "BLMbF9ffKBiWQLCKvTHb6LO8Nb6dcUh6TItC455vu2kElga6PQvUmaFyCdykxY2nOSSL3yKgfbmFLRTUaGv4yV8",
                "auth": "xS03Fi5ErfTNH_l9WHE9Ig"
            }
        })).expect("serialize invalid endpoint fixture");
        let rejected_endpoint = request(&started.endpoint, "POST", "/v1/push/subscription", None,
            Some(origin), Some("application/json"), &bad_endpoint_body, &cookie);
        assert!(rejected_endpoint.starts_with("HTTP/1.1 400"));

        let configured = bridge.web_push_store.lock().expect("Web Push config lock").clone().unwrap();
        let (_, _, subscriptions) = configured.lock().expect("Web Push store lock")
            .subscriptions_for_devices(&[device_id.clone()]).expect("read isolated subscription");
        assert_eq!(subscriptions.len(), 1);
        let removed = request(&started.endpoint, "DELETE", "/v1/push/subscription", None,
            Some(origin), None, &[], &cookie);
        assert!(removed.starts_with("HTTP/1.1 200"));
        let unsubscribed = request(&started.endpoint, "GET", "/v1/push/config", None, Some(origin), None, &[], &cookie);
        let unsubscribed: serde_json::Value = serde_json::from_str(response_body(&unsubscribed)).expect("read unsubscribed state");
        assert_eq!(unsubscribed["subscribed"], false);
        assert!(configured.lock().expect("Web Push store lock after unsubscribe")
            .subscriptions_for_devices(&[device_id.clone()]).expect("read unsubscribed device").2.is_empty());
        let resaved = request(&started.endpoint, "POST", "/v1/push/subscription", None,
            Some(origin), Some("application/json"), &body, &cookie);
        assert!(resaved.starts_with("HTTP/1.1 201"));
        assert!(bridge.revoke_device(&device_id).expect("revoke paired device"));
        let (_, _, subscriptions) = configured.lock().expect("Web Push store lock after revoke")
            .subscriptions_for_devices(&[device_id.clone()]).expect("read revoked subscription");
        assert!(subscriptions.is_empty());
        let revoked_cookie = request(&started.endpoint, "GET", "/v1/push/config", None,
            Some(origin), None, &[], &cookie);
        assert!(revoked_cookie.starts_with("HTTP/1.1 401"));
        let _ = bridge.stop();
        let _ = fs::remove_dir_all(root);
    }

    #[derive(Default)]
    struct FakeServeController {
        active_target: Mutex<Option<String>>,
    }

    impl ServeController for FakeServeController {
        fn start(&self, target: SocketAddr) -> Result<ServeRoute, String> {
            let target = format!("http://{target}");
            let mut active = self.active_target.lock().expect("fake Serve lock");
            if active.is_some() {
                return Err("fake Serve conflict".into());
            }
            *active = Some(target.clone());
            Ok(ServeRoute {
                executable: PathBuf::new(),
                origin: "https://leoker.tail-example.ts.net".into(),
                target,
            })
        }

        fn stop(&self, route: &ServeRoute) -> Result<(), String> {
            let mut active = self.active_target.lock().expect("fake Serve lock");
            if active.as_deref() == Some(route.target.as_str()) {
                *active = None;
                Ok(())
            } else {
                Err("fake Serve ownership mismatch".into())
            }
        }
    }

    fn test_bridge() -> MobileBridge {
        MobileBridge::with_serve_controller(Arc::new(FakeServeController::default()))
    }

    #[cfg(windows)]
    fn temporary_pairing_store() -> (PathBuf, Arc<pairing_store::ProtectedPairingStore>) {
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random).expect("random temp directory suffix");
        let root = std::env::temp_dir().join(format!(
            "normandy-mobile-pairing-test-{}-{}",
            std::process::id(),
            URL_SAFE_NO_PAD.encode(random)
        ));
        fs::create_dir(&root).expect("create isolated pairing-store fixture");
        let store = Arc::new(
            pairing_store::ProtectedPairingStore::new(root.clone(), "com.normandy.desktop.qa")
                .expect("create QA pairing store"),
        );
        (root, store)
    }

    fn ready_mobile_context() -> requests::MobileConversationContextInput {
        requests::MobileConversationContextInput {
            instance: "project".into(),
            project_id: Some("11111111-1111-4111-8111-111111111111".into()),
            worktree_id: Some("22222222-2222-4222-8222-222222222222".into()),
            session_id: Some("ses_mobile_active".into()),
            directory: r"C:\Project".into(),
            project_label: "Projeto ativo".into(),
            worktree_label: Some("main".into()),
            session_title: Some("Conversa ativa".into()),
            model_provider_id: Some("test-provider".into()),
            model_id: Some("test-model".into()),
            model_variant: None,
            model_label: Some("test-provider/test-model".into()),
            connected: true,
            sending: false,
            target_ready: true,
            provider_ready: true,
            blocked_reason: None,
        }
    }

    #[test]
    fn desktop_context_is_used_until_the_device_selects_a_catalog_target() {
        let desktop_context = Mutex::new(requests::MobileContextStore::default());
        desktop_context
            .lock()
            .expect("desktop context lock")
            .update(ready_mobile_context())
            .expect("publish active Desktop context");
        let catalog = Mutex::new(requests::MobileCatalogStore::default());

        let fallback = super::mobile_context_for_device("DEVICE_A", &desktop_context, &catalog)
            .expect("read active Desktop context")
            .expect("Desktop context exists");
        assert_eq!(fallback.session_id.as_deref(), Some("ses_mobile_active"));
        assert_eq!(fallback.project_id.as_deref(), Some("11111111-1111-4111-8111-111111111111"));

        let selected_target = requests::MobileCatalogTarget {
            instance: "project".into(),
            project_id: Some("33333333-3333-4333-8333-333333333333".into()),
            worktree_id: Some("44444444-4444-4444-8444-444444444444".into()),
            session_id: "ses_catalog_selected".into(),
            project_label: "Catálogo QA".into(),
            worktree_label: Some("Etapa 6".into()),
            session_title: "Sessão selecionada no catálogo".into(),
            model_provider_id: Some("test-provider".into()),
            model_id: Some("test-model".into()),
            model_variant: None,
            model_label: Some("test-provider/test-model".into()),
            directory: r"C:\Projects\catalog-selected".into(),
            provider_ready: true,
        };
        catalog
            .lock()
            .expect("catalog lock")
            .replace(vec![selected_target])
            .expect("publish catalog fixture");
        catalog
            .lock()
            .expect("catalog lock")
            .select(
                "DEVICE_A",
                "33333333-3333-4333-8333-333333333333",
                "44444444-4444-4444-8444-444444444444",
                "ses_catalog_selected",
            )
            .expect("select catalog target");

        let selected = super::mobile_context_for_device("DEVICE_A", &desktop_context, &catalog)
            .expect("read selected catalog target")
            .expect("catalog selection exists");
        assert_eq!(selected.session_id.as_deref(), Some("ses_catalog_selected"));
        assert_eq!(selected.project_id.as_deref(), Some("33333333-3333-4333-8333-333333333333"));
    }

    fn request(
        endpoint: &str,
        method: &str,
        path: &str,
        authorization: Option<&str>,
        origin: Option<&str>,
        content_type: Option<&str>,
        body: &[u8],
        extra_headers: &str,
    ) -> String {
        let address = endpoint.trim_start_matches("http://");
        let mut stream = TcpStream::connect(address).expect("connect to loopback bridge");
        let authorization = authorization
            .map(|value| format!("Authorization: {value}\r\n"))
            .unwrap_or_default();
        let origin = origin
            .map(|value| format!("Origin: {value}\r\n"))
            .unwrap_or_default();
        let content_type = content_type
            .map(|value| format!("Content-Type: {value}\r\n"))
            .unwrap_or_default();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: {address}\r\n{authorization}{origin}{content_type}Content-Length: {}\r\n{extra_headers}\r\n",
            body.len()
        )
        .expect("write HTTP request");
        stream.write_all(body).expect("write HTTP body");
        let mut response = String::new();
        stream
            .read_to_string(&mut response)
            .expect("read HTTP response");
        response
    }

    fn response_body(response: &str) -> &str {
        response.split_once("\r\n\r\n").map_or("", |(_, body)| body)
    }

    fn pair_request(endpoint: &str, origin: &str, bootstrap: &str) -> String {
        let body = serde_json::to_vec(&serde_json::json!({ "bootstrap": bootstrap }))
            .expect("serialize bootstrap request");
        request(
            endpoint,
            "POST",
            "/v1/pair/complete",
            None,
            Some(origin),
            Some("application/json"),
            &body,
            "",
        )
    }

    fn pair_response_token(response: &str) -> (String, String) {
        let json: serde_json::Value =
            serde_json::from_str(response_body(response)).expect("parse pair response");
        let token = response
            .lines()
            .find_map(|line| line.strip_prefix("Set-Cookie: normandy_mobile_session="))
            .and_then(|cookie| cookie.split(';').next())
            .expect("HttpOnly session cookie");
        (
            json["deviceId"].as_str().expect("device id").to_string(),
            token.to_string(),
        )
    }

    fn session_cookie_header(token: &str) -> String {
        format!("Cookie: {MOBILE_SESSION_COOKIE}={token}\r\n")
    }

    #[test]
    fn mobile_submission_is_authenticated_context_bound_idempotent_and_dispatched_to_desktop() {
        let bridge = test_bridge();
        bridge
            .set_mobile_context(ready_mobile_context())
            .expect("register active desktop conversation");
        let emitted = Arc::new(Mutex::new(Vec::<String>::new()));
        let emitted_event = Arc::clone(&emitted);
        let (started, bootstrap) = bridge
            .start_internal_with_events(
                None,
                Some(Arc::new(move |request_id| {
                    emitted_event
                        .lock()
                        .map_err(|_| "event capture lock poisoned".to_string())?
                        .push(request_id);
                    Ok(())
                })),
            )
            .expect("start local gateway");
        let origin = "https://leoker.tail-example.ts.net";
        let paired = pair_request(&started.endpoint, origin, bootstrap.as_str());
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (_device_id, token) = pair_response_token(&paired);
        let authorization = format!("Bearer {token}");

        let context_response = request(
            &started.endpoint,
            "GET",
            "/v1/context",
            Some(&authorization),
            Some(origin),
            None,
            &[],
            "",
        );
        assert!(context_response.starts_with("HTTP/1.1 200"));
        let context: serde_json::Value =
            serde_json::from_str(response_body(&context_response)).expect("parse mobile context");
        assert_eq!(context["sessionId"], "ses_mobile_active");
        assert_eq!(context["projectId"], "11111111-1111-4111-8111-111111111111");
        assert!(context.get("directory").is_none());

        let request_id = "b3df25a0-fc30-4f77-a9ad-a19629f0cae2";
        let body = serde_json::to_vec(&serde_json::json!({
            "requestId": request_id,
            "contextRevision": context["contextRevision"],
            "text": "prompt fixture: sem inferência"
        }))
        .expect("serialize mobile request fixture");
        let unauthenticated = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            None,
            Some(origin),
            Some("application/json"),
            &body,
            "",
        );
        assert!(unauthenticated.starts_with("HTTP/1.1 401"));

        let wrong_origin = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&authorization),
            Some("https://attacker.example"),
            Some("application/json"),
            &body,
            "",
        );
        assert!(wrong_origin.starts_with("HTTP/1.1 403"));

        let queued = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&authorization),
            Some(origin),
            Some("application/json"),
            &body,
            "",
        );
        assert!(queued.starts_with("HTTP/1.1 202"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(response_body(&queued))
                .expect("queued receipt")["status"],
            "queued"
        );
        assert_eq!(
            emitted.lock().expect("event lock").as_slice(),
            &[request_id]
        );

        let duplicate = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&authorization),
            Some(origin),
            Some("application/json"),
            &body,
            "",
        );
        assert!(duplicate.starts_with("HTTP/1.1 202"));
        assert_eq!(emitted.lock().expect("event lock").len(), 1);

        let parallel_body = serde_json::to_vec(&serde_json::json!({
            "requestId": "a3df25a0-fc30-4f77-a9ad-a19629f0cae1",
            "contextRevision": context["contextRevision"],
            "text": "outro prompt fixture"
        }))
        .expect("serialize second request fixture");
        let parallel = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&authorization),
            Some(origin),
            Some("application/json"),
            &parallel_body,
            "",
        );
        assert!(parallel.starts_with("HTTP/1.1 429"));

        let injected_target = serde_json::to_vec(&serde_json::json!({
            "requestId": "c3df25a0-fc30-4f77-a9ad-a19629f0cae3",
            "contextRevision": context["contextRevision"],
            "text": "must not choose another session",
            "sessionId": "ses_other"
        }))
        .expect("serialize invalid target fixture");
        let injected = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&authorization),
            Some(origin),
            Some("application/json"),
            &injected_target,
            "",
        );
        assert!(injected.starts_with("HTTP/1.1 400"));

        let dispatch = bridge
            .claim_mobile_message()
            .expect("claim native dispatch")
            .expect("queued message");
        assert_eq!(dispatch.request_id, request_id);
        assert_eq!(dispatch.text, "prompt fixture: sem inferência");
        assert_eq!(
            dispatch.target.session_id.as_deref(),
            Some("ses_mobile_active")
        );
        assert!(bridge
            .claim_mobile_message()
            .expect("claim once more")
            .is_none());
        assert!(bridge
            .complete_mobile_message(
                request_id,
                requests::MobileRequestCompletion::Completed,
                None,
                Some("msg_user_mobile_fixture"),
            )
            .expect("complete receipt"));

        let completed_status = request(
            &started.endpoint,
            "GET",
            &format!("/v1/requests/{request_id}"),
            Some(&authorization),
            Some(origin),
            None,
            &[],
            "",
        );
        assert!(completed_status.starts_with("HTTP/1.1 200"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(response_body(&completed_status))
                .expect("completed receipt")["status"],
            "completed"
        );
        let receipt: serde_json::Value = serde_json::from_str(response_body(&completed_status))
            .expect("parse completed receipt");
        assert_eq!(receipt["openCodeRequestId"], "msg_user_mobile_fixture");
        assert_eq!(receipt["target"]["sessionId"], "ses_mobile_active");
        assert_eq!(receipt["target"]["modelProviderId"], "test-provider");
        let diagnostic_target = requests::MobileRequestTargetIdentity {
            instance: "project".into(),
            project_id: Some("11111111-1111-4111-8111-111111111111".into()),
            worktree_id: Some("22222222-2222-4222-8222-222222222222".into()),
            session_id: Some("ses_mobile_active".into()),
            model_provider_id: Some("test-provider".into()),
            model_id: Some("test-model".into()),
            model_variant: None,
        };
        let diagnostic = bridge
            .mobile_message_status(request_id, &diagnostic_target)
            .expect("query desktop receipt")
            .expect("receipt exists in the active bridge");
        assert_eq!(
            diagnostic.open_code_request_id.as_deref(),
            Some("msg_user_mobile_fixture")
        );
        let other_session = requests::MobileRequestTargetIdentity {
            session_id: Some("ses_other".into()),
            ..diagnostic_target.clone()
        };
        assert!(bridge
            .mobile_message_status(request_id, &other_session)
            .expect("query another target")
            .is_none());

        for (request_id, completion, expected_status, expected_error) in [
            (
                "d3df25a0-fc30-4f77-a9ad-a19629f0cae4",
                requests::MobileRequestCompletion::NoResponse,
                "noResponse",
                "não retornou resposta textual",
            ),
            (
                "e3df25a0-fc30-4f77-a9ad-a19629f0cae5",
                requests::MobileRequestCompletion::Failed,
                "failed",
                "falta de créditos ou cota",
            ),
        ] {
            let body = serde_json::to_vec(&serde_json::json!({
                "requestId": request_id,
                "contextRevision": context["contextRevision"],
                "text": "fixture terminal outcome"
            }))
            .expect("serialize terminal-outcome fixture");
            let queued = request(
                &started.endpoint,
                "POST",
                "/v1/messages",
                Some(&authorization),
                Some(origin),
                Some("application/json"),
                &body,
                "",
            );
            assert!(queued.starts_with("HTTP/1.1 202"));
            bridge
                .claim_mobile_message()
                .expect("claim terminal-outcome fixture")
                .expect("terminal-outcome fixture queued");
            let error_code = (completion == requests::MobileRequestCompletion::Failed)
                .then_some(requests::MobileRequestErrorCode::NoCredits);
            assert!(bridge
                .complete_mobile_message(request_id, completion, error_code, None)
                .expect("complete terminal outcome"));
            let receipt = request(
                &started.endpoint,
                "GET",
                &format!("/v1/requests/{request_id}"),
                Some(&authorization),
                Some(origin),
                None,
                &[],
                "",
            );
            assert!(receipt.starts_with("HTTP/1.1 200"));
            let receipt: serde_json::Value =
                serde_json::from_str(response_body(&receipt)).expect("parse terminal receipt");
            assert_eq!(receipt["status"], expected_status);
            assert!(receipt["error"]
                .as_str()
                .unwrap_or_default()
                .contains(expected_error));
        }

        let second_invitation = bridge
            .refresh_pairing()
            .expect("create second device invitation");
        assert!(second_invitation
            .qr_data_url
            .starts_with("data:image/png;base64,"));
        let second_bootstrap = bridge
            .running
            .lock()
            .expect("bridge state")
            .as_ref()
            .and_then(|running| running.pairing.lock().ok()?.test_pending_bootstrap())
            .expect("second test bootstrap");
        let second_pair = pair_request(&started.endpoint, origin, &second_bootstrap);
        assert!(second_pair.starts_with("HTTP/1.1 201"));
        let (_, second_token) = pair_response_token(&second_pair);
        let cross_device_status = request(
            &started.endpoint,
            "GET",
            &format!("/v1/requests/{request_id}"),
            Some(&format!("Bearer {second_token}")),
            Some(origin),
            None,
            &[],
            "",
        );
        assert!(cross_device_status.starts_with("HTTP/1.1 404"));

        bridge.stop().expect("stop gateway");
    }

    #[test]
    fn orchestrator_approval_routes_require_pairing_and_return_the_correlated_single_use_decision() {
        let bridge = test_bridge();
        let (started, bootstrap) = bridge.start_internal(None).expect("start bridge fixture");
        let origin = "https://leoker.tail-example.ts.net";
        let pairing = pair_request(&started.endpoint, origin, &bootstrap);
        assert!(pairing.starts_with("HTTP/1.1 201"));
        let (_, token) = pair_response_token(&pairing);
        let auth = format!("Bearer {token}");
        let card = requests::OrchestratorApprovalCard {
            approval_id: "b3df25a0-fc30-4f77-a9ad-a19629f0cae2".into(),
            run_id: "a3df25a0-fc30-4f77-a9ad-a19629f0cae1".into(),
            stage_id: "stage_1".into(),
            stage_title: "Implementação".into(),
            kind: requests::OrchestratorApprovalKind::StageReview,
            summary: "Relatório fixture; avaliação independente fixture.".into(),
            calls_used: 3,
            elapsed_ms: 1_000,
        };
        bridge.publish_orchestrator_approval(card).expect("publish card to native bridge");
        let unauthorized = request(&started.endpoint, "GET", "/v1/orchestrator/approvals", None, Some(origin), None, &[], "");
        assert!(unauthorized.starts_with("HTTP/1.1 401"));
        let wrong_origin = request(&started.endpoint, "GET", "/v1/orchestrator/approvals", Some(&auth), Some("https://attacker.invalid"), None, &[], "");
        assert!(wrong_origin.starts_with("HTTP/1.1 403"));
        let missing_origin = request(&started.endpoint, "GET", "/v1/orchestrator/approvals", Some(&auth), None, None, &[], "");
        assert!(missing_origin.starts_with("HTTP/1.1 403"));
        let current = request(&started.endpoint, "GET", "/v1/orchestrator/approvals", Some(&auth), Some(origin), None, &[], "");
        assert!(current.starts_with("HTTP/1.1 200"));
        let current: serde_json::Value = serde_json::from_str(response_body(&current)).expect("parse approval card");
        assert_eq!(current["runId"], "a3df25a0-fc30-4f77-a9ad-a19629f0cae1");
        assert_eq!(current["stageId"], "stage_1");
        let body = serde_json::to_vec(&serde_json::json!({
            "approvalId":"b3df25a0-fc30-4f77-a9ad-a19629f0cae2", "action":"approve", "instruction":null
        })).expect("encode mobile approval");
        let response = request(&started.endpoint, "POST", "/v1/orchestrator/approvals/respond", Some(&auth), Some(origin), Some("application/json"), &body, "");
        assert!(response.starts_with("HTTP/1.1 202"));
        assert_eq!(bridge.take_orchestrator_decision("b3df25a0-fc30-4f77-a9ad-a19629f0cae2", "a3df25a0-fc30-4f77-a9ad-a19629f0cae1", "stage_1").expect("read decision").unwrap().action, requests::OrchestratorApprovalAction::Approve);
        assert!(bridge.current_orchestrator_approval().expect("read empty board").is_none());
        bridge.stop().expect("stop bridge fixture");
    }

    #[test]
    fn pairing_is_one_time_authenticated_revocable_and_loopback_only() {
        let bridge = test_bridge();
        assert!(!bridge.status().expect("initial status").running);

        let (started, bootstrap) = bridge
            .start_internal(None)
            .expect("start secure pairing gateway on demand");
        let address: SocketAddr = started
            .endpoint
            .trim_start_matches("http://")
            .parse()
            .expect("parse bridge endpoint");
        assert!(address.ip().is_loopback());
        assert!(address.is_ipv4());
        let qr_data_url = started
            .pairing_qr_data_url
            .as_deref()
            .expect("fresh QR invitation");
        assert!(qr_data_url.starts_with("data:image/png;base64,"));
        assert!(!qr_data_url.contains(bootstrap.as_str()));
        assert!(started.pairing_expires_at_unix_ms.is_some_and(|expiry| expiry > 0));
        let serialized_start = serde_json::to_value(&started).expect("serialize start response");
        assert!(serialized_start.get("token").is_none());

        let pair_page = request(&started.endpoint, "GET", "/pair", None, None, None, &[], "");
        assert!(pair_page.starts_with("HTTP/1.1 200"));
        assert!(pair_page.contains("Content-Security-Policy: default-src 'none'"));
        assert!(!pair_page.contains(bootstrap.as_str()));
        assert!(response_body(&pair_page).len() as u64 <= MAX_PAIRING_PAGE_BYTES);
        assert!(pair_page.contains("history.replaceState(null, '', window.location.pathname)"));
        assert!(pair_page.contains("/v1/pair/complete"));
        assert!(!pair_page.contains("localStorage"));

        let unauthenticated = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            None,
            None,
            None,
            &[],
            "",
        );
        assert!(unauthenticated.starts_with("HTTP/1.1 401"));
        assert!(unauthenticated.contains("WWW-Authenticate: Bearer"));

        let wrong_origin = pair_request(
            &started.endpoint,
            "https://attacker.example",
            bootstrap.as_str(),
        );
        assert!(wrong_origin.starts_with("HTTP/1.1 403"));

        let paired = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            bootstrap.as_str(),
        );
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (device_id, token) = pair_response_token(&paired);

        let replay = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            bootstrap.as_str(),
        );
        assert!(replay.starts_with("HTTP/1.1 401"));

        let authorized = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&format!("Bearer {token}")),
            None,
            None,
            &[],
            "",
        );
        assert!(authorized.starts_with("HTTP/1.1 200"));
        assert!(authorized.contains("\"healthy\":true"));
        assert!(authorized.contains("Cache-Control: no-store"));

        let prompt_route = request(
            &started.endpoint,
            "POST",
            "/v1/messages",
            Some(&format!("Bearer {token}")),
            Some("https://leoker.tail-example.ts.net"),
            Some("application/json"),
            br#"{"requestId":"a3df25a0-fc30-4f77-a9ad-a19629f0cae1","contextRevision":1,"text":"must-not-run"}"#,
            "",
        );
        assert!(prompt_route.starts_with("HTTP/1.1 409"));

        let status = bridge.status().expect("paired status");
        assert_eq!(status.paired_devices.len(), 1);
        assert_eq!(status.paired_devices[0].device_id, device_id);
        assert!(bridge
            .revoke_device(&device_id)
            .expect("revoke paired device"));
        let revoked = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&format!("Bearer {token}")),
            None,
            None,
            &[],
            "",
        );
        assert!(revoked.starts_with("HTTP/1.1 401"));

        assert!(bridge.status().expect("active status").running);
        assert!(
            bridge.start_internal(None).is_err(),
            "a second start must be refused"
        );
        bridge.stop().expect("stop bridge");
        assert!(!bridge.status().expect("stopped status").running);
        assert!(TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_err());

        let (restarted, restarted_bootstrap) = bridge
            .start_internal(None)
            .expect("restart with a fresh invitation");
        assert_ne!(bootstrap.as_str(), restarted_bootstrap.as_str());
        let prior_invitation = pair_request(
            &restarted.endpoint,
            "https://leoker.tail-example.ts.net",
            bootstrap.as_str(),
        );
        assert!(prior_invitation.starts_with("HTTP/1.1 401"));
        bridge.stop().expect("stop restarted bridge");
    }

    #[test]
    fn bridge_rejects_oversized_and_unsupported_requests() {
        let bridge = test_bridge();
        let (started, bootstrap) = bridge.start_internal(None).expect("start bridge");
        let paired = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            bootstrap.as_str(),
        );
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (_, token) = pair_response_token(&paired);
        let token = format!("Bearer {token}");

        let unsupported_route = request(
            &started.endpoint,
            "GET",
            "/v1/messages",
            Some(&token),
            None,
            None,
            &[],
            "",
        );
        assert!(unsupported_route.starts_with("HTTP/1.1 405"));
        let unsupported_method = request(
            &started.endpoint,
            "POST",
            "/v1/health",
            Some(&token),
            None,
            None,
            &[],
            "",
        );
        assert!(unsupported_method.starts_with("HTTP/1.1 405"));
        let duplicate_authorization = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&token),
            None,
            None,
            &[],
            "Authorization: Bearer duplicate\r\n",
        );
        assert!(duplicate_authorization.starts_with("HTTP/1.1 400"));
        let chunked_body = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&token),
            None,
            None,
            &[],
            "Transfer-Encoding: chunked\r\n",
        );
        assert!(chunked_body.starts_with("HTTP/1.1 400"));
        let insecure_origin = request(
            &started.endpoint,
            "POST",
            "/v1/pair/complete",
            None,
            Some("http://leoker.tail-example.ts.net"),
            Some("application/json"),
            br#"{"bootstrap":"invalid"}"#,
            "",
        );
        assert!(insecure_origin.starts_with("HTTP/1.1 403"));

        let address = started.endpoint.trim_start_matches("http://");
        let mut stream = TcpStream::connect(address).expect("connect to loopback bridge");
        write!(
            stream,
            "POST /v1/pair/complete HTTP/1.1\r\nHost: {address}\r\nOrigin: https://leoker.tail-example.ts.net\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY_BYTES + 1
        )
        .expect("write oversized request headers");
        let mut response = String::new();
        stream
            .read_to_string(&mut response)
            .expect("read oversized body response");
        assert!(response.starts_with("HTTP/1.1 413"));

        for attempt in 0..5 {
            let response = request(
                &started.endpoint,
                "GET",
                "/v1/health",
                Some("Bearer wrong"),
                None,
                None,
                &[],
                "",
            );
            if attempt >= 3 {
                assert!(response.starts_with("HTTP/1.1 429"));
            } else {
                assert!(response.starts_with("HTTP/1.1 401"));
            }
        }

        bridge.stop().expect("stop bridge");
    }

    #[test]
    fn expired_bootstrap_is_rejected_and_new_invitation_can_pair() {
        let bridge = test_bridge();
        let (started, expired_bootstrap) = bridge.start_internal(None).expect("start bridge");
        bridge.expire_pending_for_test();
        let expired = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            expired_bootstrap.as_str(),
        );
        assert!(expired.starts_with("HTTP/1.1 401"));

        let refreshed = bridge
            .refresh_pairing()
            .expect("refresh one-time invitation");
        assert!(refreshed.qr_data_url.starts_with("data:image/png;base64,"));
        let current_bootstrap = bridge
            .running
            .lock()
            .expect("bridge state")
            .as_ref()
            .map(|running| {
                let pairing = running.pairing.lock().expect("pairing state");
                pairing
                    .test_pending_bootstrap()
                    .expect("current bootstrap test fixture")
            })
            .expect("running bridge");
        let paired = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            &current_bootstrap,
        );
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (_, token) = pair_response_token(&paired);
        bridge.expire_devices_for_test();
        let expired_device = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&format!("Bearer {token}")),
            None,
            None,
            &[],
            "",
        );
        assert!(expired_device.starts_with("HTTP/1.1 401"));
        bridge.stop().expect("stop bridge");
    }

    #[test]
    fn expired_device_bearer_is_rejected() {
        let bridge = test_bridge();
        let (started, bootstrap) = bridge.start_internal(None).expect("start bridge");
        let paired = pair_request(
            &started.endpoint,
            "https://leoker.tail-example.ts.net",
            bootstrap.as_str(),
        );
        assert!(paired.starts_with("HTTP/1.1 201"));
        let (_, token) = pair_response_token(&paired);
        bridge.expire_devices_for_test();
        let response = request(
            &started.endpoint,
            "GET",
            "/v1/health",
            Some(&format!("Bearer {token}")),
            None,
            None,
            &[],
            "",
        );
        assert!(response.starts_with("HTTP/1.1 401"));
        assert!(bridge
            .status()
            .expect("expired device status")
            .paired_devices
            .is_empty());
        bridge.stop().expect("stop bridge");
    }

    #[test]
    #[cfg(windows)]
    fn reports_idle_working_set_delta_for_the_gateway() {
        use windows_sys::Win32::System::ProcessStatus::{
            GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;

        fn memory() -> PROCESS_MEMORY_COUNTERS {
            let mut counters = PROCESS_MEMORY_COUNTERS {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                PageFaultCount: 0,
                PeakWorkingSetSize: 0,
                WorkingSetSize: 0,
                QuotaPeakPagedPoolUsage: 0,
                QuotaPagedPoolUsage: 0,
                QuotaPeakNonPagedPoolUsage: 0,
                QuotaNonPagedPoolUsage: 0,
                PagefileUsage: 0,
                PeakPagefileUsage: 0,
            };
            let result = unsafe {
                GetProcessMemoryInfo(
                    GetCurrentProcess(),
                    &mut counters,
                    std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                )
            };
            assert_ne!(result, 0, "read current process memory counters");
            counters
        }

        let before = memory();
        let bridge = test_bridge();
        let _started = bridge
            .start_internal(None)
            .expect("start bridge for RAM measurement");
        thread::sleep(Duration::from_secs(2));
        let during = memory();
        bridge.stop().expect("stop measured bridge");
        let after = memory();
        eprintln!(
            "mobile bridge RAM: working-set delta={:+} KiB, private-bytes delta={:+} KiB (idle for 2s; after stop WS={} KiB, private={} KiB)",
            (during.WorkingSetSize as i64 - before.WorkingSetSize as i64) / 1024,
            (during.PagefileUsage as i64 - before.PagefileUsage as i64) / 1024,
            after.WorkingSetSize / 1024,
            after.PagefileUsage / 1024,
        );
    }
}
