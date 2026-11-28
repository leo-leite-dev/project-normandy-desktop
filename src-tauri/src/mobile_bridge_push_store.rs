use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use url::Url;
use zeroize::{Zeroize, Zeroizing};

use super::pairing_store::{protect, replace_atomically, temporary_path, unprotect};

const STORE_VERSION: u32 = 1;
const MAX_STORE_BYTES: u64 = 64 * 1024;
const MAX_SUBSCRIPTIONS: usize = 2;
const MAX_ENDPOINT_BYTES: usize = 2_048;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StoredPushSubscription {
    pub(super) device_id: String,
    pub(super) endpoint: String,
    pub(super) p256dh: String,
    pub(super) auth: String,
}

impl Drop for StoredPushSubscription {
    fn drop(&mut self) {
        self.p256dh.zeroize();
        self.auth.zeroize();
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProtectedPushSnapshot {
    version: u32,
    vapid_private_key: String,
    subscriptions: Vec<StoredPushSubscription>,
}

impl Drop for ProtectedPushSnapshot {
    fn drop(&mut self) {
        self.vapid_private_key.zeroize();
    }
}

pub(super) struct ProtectedPushStore {
    root: PathBuf,
    path: PathBuf,
    entropy: Zeroizing<Vec<u8>>,
    approval_ttl_seconds: u32,
}

pub(super) enum PushSendResult {
    Delivered,
    SubscriptionGone,
    Failed,
}

impl ProtectedPushStore {
    pub(super) fn new(app_local_data_dir: PathBuf, app_identifier: &str) -> Result<Self, String> {
        if app_identifier.trim().is_empty() || app_identifier.len() > 256 {
            return Err("O identificador do perfil Web Push é inválido.".into());
        }
        let metadata = fs::symlink_metadata(&app_local_data_dir)
            .map_err(|_| "A pasta de dados do perfil Web Push não está disponível.".to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("A pasta de dados do perfil Web Push precisa ser regular.".into());
        }
        let root = app_local_data_dir.canonicalize()
            .map_err(|_| "Não foi possível normalizar a pasta de dados Web Push.".to_string())?;
        let entropy = format!("Normandy.MobileBridge.WebPush.v1::{app_identifier}");
        let approval_ttl_seconds = if app_identifier.ends_with(".qa") || app_identifier.ends_with(".dev") {
            2 * 60
        } else {
            30 * 60
        };
        Ok(Self {
            path: root.join("mobile-bridge").join("web-push.dpapi"),
            root,
            entropy: Zeroizing::new(entropy.into_bytes()),
            approval_ttl_seconds,
        })
    }

    pub(super) fn initialize(&self) -> Result<String, String> {
        let snapshot = match self.load()? {
            Some(snapshot) => snapshot,
            None => {
                let snapshot = ProtectedPushSnapshot {
                    version: STORE_VERSION,
                    vapid_private_key: generate_vapid_private_key()?,
                    subscriptions: Vec::new(),
                };
                self.save(&snapshot)?;
                snapshot
            }
        };
        if snapshot.version != STORE_VERSION || snapshot.subscriptions.iter().any(|item| !valid_subscription(item)) {
            return Err("O armazenamento Web Push não passou na validação.".into());
        }
        public_key_for(&snapshot.vapid_private_key)
    }

    pub(super) fn public_key(&self) -> Result<String, String> {
        let snapshot = self.load()?.ok_or("O armazenamento Web Push não foi inicializado.")?;
        if snapshot.version != STORE_VERSION || snapshot.subscriptions.iter().any(|item| !valid_subscription(item)) {
            return Err("O armazenamento Web Push não passou na validação.".into());
        }
        public_key_for(&snapshot.vapid_private_key)
    }

    pub(super) fn has_subscription(&self, device_id: &str) -> Result<bool, String> {
        let snapshot = self.load()?.ok_or("O armazenamento Web Push não foi inicializado.")?;
        if snapshot.version != STORE_VERSION || snapshot.subscriptions.iter().any(|item| !valid_subscription(item)) {
            return Err("O armazenamento Web Push não passou na validação.".into());
        }
        Ok(snapshot.subscriptions.iter().any(|item| item.device_id == device_id))
    }

    pub(super) fn upsert_subscription(&self, subscription: StoredPushSubscription) -> Result<(), String> {
        if !valid_subscription(&subscription) {
            return Err("A inscrição Web Push não passou na validação.".into());
        }
        let mut snapshot = self.load()?.ok_or("O armazenamento Web Push não foi inicializado.")?;
        if snapshot.version != STORE_VERSION {
            return Err("A versão do armazenamento Web Push não é compatível.".into());
        }
        if let Some(existing) = snapshot.subscriptions.iter_mut().find(|item| item.device_id == subscription.device_id) {
            *existing = subscription;
        } else {
            if snapshot.subscriptions.len() >= MAX_SUBSCRIPTIONS {
                return Err("O limite de inscrições Web Push foi atingido.".into());
            }
            snapshot.subscriptions.push(subscription);
        }
        self.save(&snapshot)
    }

    pub(super) fn remove_device(&self, device_id: &str) -> Result<(), String> {
        let Some(mut snapshot) = self.load()? else { return Ok(()); };
        if snapshot.version != STORE_VERSION { return Err("A versão do armazenamento Web Push não é compatível.".into()); }
        snapshot.subscriptions.retain(|item| item.device_id != device_id);
        self.save(&snapshot)
    }

    pub(super) fn remove_subscription(&self, device_id: &str, endpoint: &str) -> Result<(), String> {
        let Some(mut snapshot) = self.load()? else { return Ok(()); };
        if snapshot.version != STORE_VERSION { return Err("A versão do armazenamento Web Push não é compatível.".into()); }
        snapshot.subscriptions.retain(|item| item.device_id != device_id || item.endpoint != endpoint);
        self.save(&snapshot)
    }

    pub(super) fn remove_unpaired(&self, paired_device_ids: &[String]) -> Result<(), String> {
        let Some(mut snapshot) = self.load()? else { return Ok(()); };
        if snapshot.version != STORE_VERSION { return Err("A versão do armazenamento Web Push não é compatível.".into()); }
        let previous_len = snapshot.subscriptions.len();
        snapshot.subscriptions.retain(|item| paired_device_ids.iter().any(|device_id| device_id == &item.device_id));
        if snapshot.subscriptions.len() != previous_len { self.save(&snapshot) } else { Ok(()) }
    }

    pub(super) fn subscriptions_for_devices(
        &self,
        paired_device_ids: &[String],
    ) -> Result<(Zeroizing<String>, u32, Vec<StoredPushSubscription>), String> {
        let snapshot = self.load()?.ok_or("O armazenamento Web Push não foi inicializado.")?;
        if snapshot.version != STORE_VERSION || snapshot.subscriptions.iter().any(|item| !valid_subscription(item)) {
            return Err("O armazenamento Web Push não passou na validação.".into());
        }
        let subscriptions = snapshot.subscriptions.iter()
            .filter(|item| paired_device_ids.iter().any(|device_id| device_id == &item.device_id))
            .cloned()
            .collect();
        Ok((Zeroizing::new(snapshot.vapid_private_key.clone()), self.approval_ttl_seconds, subscriptions))
    }

    fn load(&self) -> Result<Option<ProtectedPushSnapshot>, String> {
        let metadata = match fs::symlink_metadata(&self.path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Não foi possível consultar o armazenamento Web Push protegido.".into()),
        };
        if !metadata.file_type().is_file() || metadata.len() == 0 || metadata.len() > MAX_STORE_BYTES {
            return Err("O armazenamento Web Push protegido tem formato ou tamanho inválido.".into());
        }
        let encrypted = Zeroizing::new(fs::read(&self.path)
            .map_err(|_| "Não foi possível ler o armazenamento Web Push protegido.".to_string())?);
        let plaintext = unprotect(&encrypted, &self.entropy)?;
        let snapshot: ProtectedPushSnapshot = serde_json::from_slice(&plaintext)
            .map_err(|_| "O armazenamento Web Push não passou na validação.".to_string())?;
        if snapshot.version != STORE_VERSION || snapshot.vapid_private_key.len() > 128
            || snapshot.subscriptions.len() > MAX_SUBSCRIPTIONS
            || snapshot.subscriptions.iter().any(|item| !valid_subscription(item))
        {
            return Err("O armazenamento Web Push não passou na validação.".into());
        }
        public_key_for(&snapshot.vapid_private_key)?;
        Ok(Some(snapshot))
    }

    fn save(&self, snapshot: &ProtectedPushSnapshot) -> Result<(), String> {
        if snapshot.version != STORE_VERSION || snapshot.vapid_private_key.len() > 128
            || snapshot.subscriptions.len() > MAX_SUBSCRIPTIONS
            || snapshot.subscriptions.iter().any(|item| !valid_subscription(item))
        {
            return Err("O estado Web Push não passou na validação.".into());
        }
        let plaintext = Zeroizing::new(serde_json::to_vec(snapshot)
            .map_err(|_| "Não foi possível serializar o estado Web Push.".to_string())?);
        let encrypted = protect(&plaintext, &self.entropy)?;
        if encrypted.len() as u64 > MAX_STORE_BYTES {
            return Err("O armazenamento Web Push protegido excede o limite permitido.".into());
        }
        let directory = self.path.parent().ok_or("O caminho Web Push é inválido.")?;
        fs::create_dir_all(directory).map_err(|_| "Não foi possível preparar o armazenamento Web Push.".to_string())?;
        let relative = directory.strip_prefix(&self.root)
            .map_err(|_| "O armazenamento Web Push saiu da raiz do perfil.".to_string())?;
        let mut current = self.root.clone();
        for component in relative.components() {
            current.push(component);
            let metadata = fs::symlink_metadata(&current)
                .map_err(|_| "O diretório Web Push não está disponível.".to_string())?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("O armazenamento Web Push precisa usar diretórios regulares.".into());
            }
        }
        if let Ok(metadata) = fs::symlink_metadata(&self.path) {
            if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_STORE_BYTES {
                return Err("O arquivo Web Push existente não é regular ou excede o limite seguro.".into());
            }
        }
        let temp_path = temporary_path(&self.path)?;
        let mut created_temp = false;
        let result = (|| {
            let mut file = OpenOptions::new().write(true).create_new(true).open(&temp_path)
                .map_err(|_| "Não foi possível preparar a gravação Web Push protegida.".to_string())?;
            created_temp = true;
            file.write_all(&encrypted).and_then(|()| file.sync_all())
                .map_err(|_| "Não foi possível gravar o estado Web Push protegido.".to_string())?;
            replace_atomically(&temp_path, &self.path)
        })();
        if result.is_err() && created_temp { let _ = fs::remove_file(temp_path); }
        result
    }
}

fn generate_vapid_private_key() -> Result<String, String> {
    let key = web_push_native::jwt_simple::algorithms::ES256KeyPair::generate();
    let private_key = Zeroizing::new(key.to_bytes());
    Ok(URL_SAFE_NO_PAD.encode(private_key.as_slice()))
}

fn public_key_for(private_key: &str) -> Result<String, String> {
    let private_bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(private_key)
        .map_err(|_| "A chave VAPID protegida não passou na validação.".to_string())?);
    let key = web_push_native::jwt_simple::algorithms::ES256KeyPair::from_bytes(&private_bytes)
        .map_err(|_| "A chave VAPID protegida não passou na validação.".to_string())?;
    let wrapped_public_key = key.public_key();
    let public_key = web_push_native::jwt_simple::algorithms::ECDSAP256PublicKeyLike::public_key(&wrapped_public_key)
        .as_ref().to_encoded_point(false);
    let public_key = public_key.as_bytes();
    if public_key.len() != 65 || public_key[0] != 4 {
        return Err("A chave pública VAPID não passou na validação.".into());
    }
    Ok(URL_SAFE_NO_PAD.encode(public_key))
}

pub(super) fn valid_subscription(subscription: &StoredPushSubscription) -> bool {
    let endpoint = match Url::parse(&subscription.endpoint) { Ok(value) => value, Err(_) => return false };
    let host_allowed = endpoint.host_str().is_some_and(|host| host == "fcm.googleapis.com"
        || host == "web.push.apple.com"
        || host == "updates.push.services.mozilla.com"
        || host.ends_with(".notify.windows.com"));
    let device_valid = subscription.device_id.len() == 22
        && subscription.device_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    let p256dh = URL_SAFE_NO_PAD.decode(&subscription.p256dh).ok();
    let auth = URL_SAFE_NO_PAD.decode(&subscription.auth).ok();
    let p256dh_valid = p256dh.as_ref().is_some_and(|key| {
        key.len() == 65 && key[0] == 4 && web_push_native::p256::PublicKey::from_sec1_bytes(key).is_ok()
    });
    device_valid && subscription.endpoint.len() <= MAX_ENDPOINT_BYTES
        && endpoint.scheme() == "https" && endpoint.username().is_empty() && endpoint.password().is_none()
        && endpoint.port_or_known_default() == Some(443) && endpoint.fragment().is_none() && host_allowed
        && p256dh_valid
        && auth.is_some_and(|secret| secret.len() == 16)
}

pub(super) fn build_approval_push_request(
    private_key: &str,
    contact: &str,
    ttl_seconds: u32,
    subscription: &StoredPushSubscription,
    approval_id: &str,
    run_id: &str,
    stage_id: &str,
) -> Result<reqwest::Request, String> {
    if !valid_subscription(subscription) { return Err("A inscrição Web Push não passou na validação.".into()); }
    let private_bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(private_key)
        .map_err(|_| "A chave VAPID não passou na validação.".to_string())?);
    let key_pair = web_push_native::jwt_simple::algorithms::ES256KeyPair::from_bytes(&private_bytes)
        .map_err(|_| "A chave VAPID não passou na validação.".to_string())?;
    let client_key_bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(&subscription.p256dh)
        .map_err(|_| "A chave da inscrição Push não passou na validação.".to_string())?);
    let client_key = web_push_native::p256::PublicKey::from_sec1_bytes(&client_key_bytes)
        .map_err(|_| "A chave pública da inscrição Push não é válida.".to_string())?;
    let auth_bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(&subscription.auth)
        .map_err(|_| "O segredo da inscrição Push não passou na validação.".to_string())?);
    let auth = web_push_native::Auth::clone_from_slice(&auth_bytes);
    let builder = web_push_native::WebPushBuilder::new(
        subscription.endpoint.parse()
            .map_err(|_| "O endpoint Push não passou na validação.".to_string())?,
        client_key,
        auth,
    ).with_valid_duration(std::time::Duration::from_secs(ttl_seconds as u64))
        .with_vapid(&key_pair, contact);
    let payload = match serde_json::to_vec(&serde_json::json!({
        "type": "orchestratorApproval",
        "approvalId": approval_id,
        "runId": run_id,
        "stageId": stage_id,
    })) {
        Ok(payload) => payload,
        Err(_) => return Err("Não foi possível preparar o payload Web Push.".into()),
    };
    let mut request = builder.build(payload)
        .map_err(|_| "Não foi possível criptografar e assinar a notificação Web Push.".to_string())?;
    let mut digest = sha2::Sha256::digest(approval_id.as_bytes());
    let topic = URL_SAFE_NO_PAD.encode(&digest[..18]);
    digest.zeroize();
    request.headers_mut().insert("Topic", topic.parse()
        .map_err(|_| "O identificador de deduplicação Push não passou na validação.".to_string())?);
    request.headers_mut().insert("Urgency", "high".parse()
        .map_err(|_| "A urgência Push não passou na validação.".to_string())?);
    let (parts, body) = request.into_parts();
    let method = match reqwest::Method::from_bytes(parts.method.as_str().as_bytes()) {
        Ok(method) => method,
        Err(_) => return Err("O método Web Push não passou na validação.".into()),
    };
    let url = match reqwest::Url::parse(&parts.uri.to_string()) {
        Ok(url) => url,
        Err(_) => return Err("O endpoint Web Push não passou na validação.".into()),
    };
    let mut request = reqwest::Request::new(method, url);
    for (name, value) in &parts.headers {
        let name = match reqwest::header::HeaderName::from_bytes(name.as_str().as_bytes()) {
            Ok(name) => name,
            Err(_) => return Err("Um cabeçalho Web Push não passou na validação.".into()),
        };
        let value = match reqwest::header::HeaderValue::from_bytes(value.as_bytes()) {
            Ok(value) => value,
            Err(_) => return Err("Um cabeçalho Web Push não passou na validação.".into()),
        };
        request.headers_mut().append(name, value);
    }
    *request.body_mut() = Some(body.into());
    Ok(request)
}

pub(super) async fn send_approval_push(
    private_key: &str,
    contact: &str,
    ttl_seconds: u32,
    subscription: &StoredPushSubscription,
    approval_id: &str,
    run_id: &str,
    stage_id: &str,
) -> PushSendResult {
    let client = match reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(8))
        .build()
    {
        Ok(client) => client,
        Err(_) => return PushSendResult::Failed,
    };
    for attempt in 0..2 {
        let request = match build_approval_push_request(private_key, contact, ttl_seconds, subscription, approval_id, run_id, stage_id) {
            Ok(request) => request,
            Err(_) => return PushSendResult::Failed,
        };
        match client.execute(request).await {
            Ok(response) if response.status().is_success() => return PushSendResult::Delivered,
            Ok(response) if matches!(response.status().as_u16(), 404 | 410) => return PushSendResult::SubscriptionGone,
            Ok(response) if attempt == 0 && matches!(response.status().as_u16(), 408 | 429 | 500..=599) => {}
            Err(_) if attempt == 0 => {}
            _ => return PushSendResult::Failed,
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    PushSendResult::Failed
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn test_root() -> PathBuf {
        let mut suffix = [0_u8; 12];
        getrandom::fill(&mut suffix).expect("generate test root suffix");
        let root = std::env::temp_dir().join(format!("normandy-web-push-{}-{}", std::process::id(), URL_SAFE_NO_PAD.encode(suffix)));
        fs::create_dir(&root).expect("create isolated Web Push storage");
        root
    }

    fn subscription() -> StoredPushSubscription {
        StoredPushSubscription {
            device_id: "A".repeat(22),
            endpoint: "https://fcm.googleapis.com/fcm/send/fixture-endpoint".into(),
            p256dh: "BLMbF9ffKBiWQLCKvTHb6LO8Nb6dcUh6TItC455vu2kElga6PQvUmaFyCdykxY2nOSSL3yKgfbmFLRTUaGv4yV8".into(),
            auth: "xS03Fi5ErfTNH_l9WHE9Ig".into(),
        }
    }

    #[test]
    fn vapid_key_and_authenticated_device_subscription_survive_dpapi_restart() {
        let root = test_root();
        let store = ProtectedPushStore::new(root.clone(), "com.normandy.desktop.qa")
            .expect("create isolated protected Web Push store");
        let public_key = store.initialize().expect("generate and protect VAPID key");
        assert_eq!(URL_SAFE_NO_PAD.decode(&public_key).expect("decode public key").len(), 65);
        store.upsert_subscription(subscription()).expect("persist one device subscription");

        let restarted = ProtectedPushStore::new(root.clone(), "com.normandy.desktop.qa")
            .expect("reopen protected Web Push store");
        assert_eq!(restarted.public_key().expect("stable VAPID public key"), public_key);
        let (private_key, ttl_seconds, subscriptions) = restarted.subscriptions_for_devices(&["A".repeat(22)])
            .expect("read subscription for paired device");
        assert_eq!(subscriptions.len(), 1);
        assert_eq!(subscriptions[0].endpoint, subscription().endpoint);
        assert_eq!(ttl_seconds, 120, "QA profile limits background approval notifications to two minutes");
        let encrypted = fs::read(root.join("mobile-bridge").join("web-push.dpapi"))
            .expect("read ciphertext fixture");
        assert!(!encrypted.windows(private_key.len()).any(|part| part == private_key.as_bytes()));
        assert!(!encrypted.windows(subscriptions[0].auth.len()).any(|part| part == subscriptions[0].auth.as_bytes()));

        restarted.remove_device(&"A".repeat(22)).expect("remove revoked device subscription");
        assert!(restarted.subscriptions_for_devices(&["A".repeat(22)]).expect("read after revoke").2.is_empty());
        let production_root = test_root();
        let production = ProtectedPushStore::new(production_root.clone(), "com.normandy.desktop")
            .expect("create production-profile fixture");
        assert_eq!(production.initialize().expect("initialize production VAPID").len(), 87);
        assert_eq!(production.subscriptions_for_devices(&[]).expect("read production push config").1, 1_800);
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(production_root);
    }

    #[test]
    fn browser_push_request_is_signed_encrypted_and_contains_only_approval_correlation() {
        let root = test_root();
        let store = ProtectedPushStore::new(root.clone(), "com.normandy.desktop.qa")
            .expect("create isolated store");
        store.initialize().expect("initialize VAPID key");
        store.upsert_subscription(subscription()).expect("save browser subscription fixture");
        let (private_key, ttl_seconds, subscriptions) = store.subscriptions_for_devices(&["A".repeat(22)])
            .expect("load subscription fixture");
        let request = build_approval_push_request(
            &private_key,
            "https://qa.tail-example.ts.net",
            ttl_seconds,
            &subscriptions[0],
            "11111111-1111-4111-8111-111111111111",
            "22222222-2222-4222-8222-222222222222",
            "33333333-3333-4333-8333-333333333333",
        ).expect("build encrypted VAPID request without sending it");
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().host_str(), Some("fcm.googleapis.com"));
        assert_eq!(request.headers().get("content-encoding").unwrap(), "aes128gcm");
        assert!(request.headers().get("authorization").unwrap().to_str().unwrap().starts_with("vapid t="));
        assert_eq!(request.headers().get("ttl").unwrap(), "120");
        assert!(request.headers().contains_key("topic"));
        assert!(request.body().is_some());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn push_store_rejects_local_http_and_unapproved_endpoint_hosts() {
        let mut value = subscription();
        value.endpoint = "http://127.0.0.1:8080/push".into();
        assert!(!valid_subscription(&value));
        value.endpoint = "https://evil.example/push".into();
        assert!(!valid_subscription(&value));
        value.endpoint = "https://fcm.googleapis.com/push".into();
        value.auth = "short".into();
        assert!(!valid_subscription(&value));
    }
}
