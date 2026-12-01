use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use qrcodegen::{QrCode, QrCodeEcc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};
use super::pairing_store::{ProtectedPairingStore, StoredPairingDevice};

const BOOTSTRAP_TTL: Duration = Duration::from_secs(60);
pub(super) const DEVICE_TOKEN_TTL_SECONDS: u64 = 24 * 60 * 60;
const DEVICE_TOKEN_TTL: Duration = Duration::from_secs(DEVICE_TOKEN_TTL_SECONDS);
pub(super) const MAX_PAIRED_DEVICES: usize = 2;
const MAX_PAIRING_FAILURES: usize = 5;
const PAIRING_FAILURE_WINDOW: Duration = Duration::from_secs(60);
const MAX_PAIRING_BODY_BYTES: usize = 1024;

pub(super) struct PairingState {
    expected_origin: Option<String>,
    pending_bootstrap: Option<PendingBootstrap>,
    devices: HashMap<String, DeviceCredential>,
    failed_attempts: Vec<Instant>,
    storage: Option<Arc<ProtectedPairingStore>>,
    #[cfg(test)]
    test_bootstrap: Option<String>,
}

impl Default for PairingState {
    fn default() -> Self {
        Self {
            expected_origin: None,
            pending_bootstrap: None,
            devices: HashMap::new(),
            failed_attempts: Vec::new(),
            storage: None,
            #[cfg(test)]
            test_bootstrap: None,
        }
    }
}

struct PendingBootstrap {
    digest: [u8; 32],
    expires_at: Instant,
    expires_at_unix_ms: u64,
}

struct DeviceCredential {
    token_digest: [u8; 32],
    expires_at: Instant,
    expires_at_unix_ms: u64,
}

impl Drop for DeviceCredential {
    fn drop(&mut self) {
        self.token_digest.zeroize();
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairedDeviceSummary {
    pub device_id: String,
    pub expires_at_unix_ms: u64,
}

pub(super) struct PairingCompletion {
    pub device: PairedDeviceSummary,
    pub response_body: Zeroizing<Vec<u8>>,
    pub session_token: Zeroizing<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairingInvitation {
    pub qr_data_url: String,
    pub expires_at_unix_ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairCompletionRequest {
    bootstrap: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairCompletionResponse<'a> {
    device_id: &'a str,
    expires_at_unix_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PairingError {
    BadRequest,
    Unauthorized,
    Forbidden,
    TooManyRequests,
    DeviceLimitReached,
    StorageFailure,
}

impl PairingState {
    pub(super) fn load(storage: Option<Arc<ProtectedPairingStore>>) -> Result<Self, String> {
        let mut state = Self {
            storage: storage.clone(),
            ..Self::default()
        };
        if let Some(storage) = storage {
            let persisted = storage.load()?;
            let now_unix_ms = unix_time_millis(SystemTime::now())?;
            let maximum_expiry = now_unix_ms.saturating_add(DEVICE_TOKEN_TTL_SECONDS * 1_000);
            let mut seen = std::collections::HashSet::new();
            let mut discarded_expired = false;
            for device in persisted {
                if !valid_device_id(&device.device_id)
                    || !seen.insert(device.device_id.clone())
                    || device.expires_at_unix_ms > maximum_expiry
                {
                    return Err("O estado protegido do pareamento contém um dispositivo inválido.".into());
                }
                if device.expires_at_unix_ms <= now_unix_ms {
                    discarded_expired = true;
                    continue;
                }
                let remaining = device.expires_at_unix_ms - now_unix_ms;
                state.devices.insert(
                    device.device_id.clone(),
                    DeviceCredential {
                        token_digest: device.token_digest,
                        expires_at: Instant::now() + Duration::from_millis(remaining),
                        expires_at_unix_ms: device.expires_at_unix_ms,
                    },
                );
            }
            if discarded_expired {
                state.persist_devices()?;
            }
        }
        Ok(state)
    }

    pub(super) fn create_invitation(
        &mut self,
        https_origin: &str,
    ) -> Result<(PairingInvitation, Zeroizing<String>), String> {
        self.prune_expired();
        if self.devices.len() >= MAX_PAIRED_DEVICES {
            return Err(
                "O limite de celulares pareados foi atingido. Revogue um antes de criar outro QR."
                    .into(),
            );
        }
        let mut bootstrap_bytes = [0_u8; 32];
        getrandom::fill(&mut bootstrap_bytes)
            .map_err(|_| "Não foi possível gerar o convite temporário.".to_string())?;
        let bootstrap = Zeroizing::new(URL_SAFE_NO_PAD.encode(bootstrap_bytes));
        bootstrap_bytes.zeroize();

        let expiry = SystemTime::now()
            .checked_add(BOOTSTRAP_TTL)
            .ok_or_else(|| "Não foi possível calcular a validade do convite.".to_string())?;
        let expires_at_unix_ms = unix_time_millis(expiry)?;
        let https_origin = https_origin.trim_end_matches('/');
        let payload = Zeroizing::new(format!(
            "{https_origin}/pair#bootstrap={}",
            bootstrap.as_str()
        ));
        let qr_data_url = qr_png_data_url(payload.as_str())?;

        self.expected_origin = Some(https_origin.to_string());
        self.pending_bootstrap = Some(PendingBootstrap {
            digest: Sha256::digest(bootstrap.as_bytes()).into(),
            expires_at: Instant::now() + BOOTSTRAP_TTL,
            expires_at_unix_ms,
        });
        #[cfg(test)]
        {
            self.test_bootstrap = Some(bootstrap.to_string());
        }
        self.prune_expired();
        self.failed_attempts.clear();

        Ok((
            PairingInvitation {
                qr_data_url,
                expires_at_unix_ms,
            },
            bootstrap,
        ))
    }

    pub(super) fn set_expected_origin(&mut self, https_origin: &str) {
        self.expected_origin = Some(https_origin.trim_end_matches('/').to_string());
    }

    pub(super) fn pairing_expiry(&mut self) -> Option<u64> {
        self.prune_expired();
        self.pending_bootstrap
            .as_ref()
            .map(|pending| pending.expires_at_unix_ms)
    }

    pub(super) fn paired_devices(&mut self) -> Vec<PairedDeviceSummary> {
        self.prune_expired();
        let mut devices = self
            .devices
            .iter()
            .map(|(device_id, credential)| PairedDeviceSummary {
                device_id: device_id.clone(),
                expires_at_unix_ms: credential.expires_at_unix_ms,
            })
            .collect::<Vec<_>>();
        devices.sort_by(|left, right| left.device_id.cmp(&right.device_id));
        devices
    }

    pub(super) fn revoke(&mut self, device_id: &str) -> Result<bool, String> {
        let Some(device) = self.devices.remove(device_id) else {
            return Ok(false);
        };
        if self.persist_devices().is_err() {
            self.devices.insert(device_id.to_string(), device);
            return Err("Não foi possível persistir a revogação no armazenamento protegido.".into());
        }
        Ok(true)
    }

    pub(super) fn cancel_invitation(&mut self) -> bool {
        self.pending_bootstrap.take().is_some()
    }

    pub(super) fn authenticate(
        &mut self,
        authorization: Option<&str>,
        session_cookie: Option<&str>,
    ) -> Result<String, PairingError> {
        self.prune_expired();
        self.failed_attempts
            .retain(|attempt| attempt.elapsed() < PAIRING_FAILURE_WINDOW);
        let authenticated_device = session_cookie
            .and_then(|token| self.device_for_token(token))
            .or_else(|| authorization
                .and_then(|value| value.strip_prefix("Bearer "))
                .and_then(|token| self.device_for_token(token)));
        if let Some(device_id) = authenticated_device {
            return Ok(device_id);
        }
        if self.failed_attempts.len() >= MAX_PAIRING_FAILURES {
            return Err(PairingError::TooManyRequests);
        }
        Err(self.record_failure_result(PairingError::Unauthorized))
    }

    pub(super) fn retry_after_seconds(&self) -> Option<u64> {
        let oldest_failure = self.failed_attempts.first()?;
        let remaining = PAIRING_FAILURE_WINDOW.saturating_sub(oldest_failure.elapsed());
        Some((remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0)).max(1))
    }

    fn device_for_token(&self, token: &str) -> Option<String> {
        let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        self.devices.iter().find_map(|(device_id, device)| {
            bool::from(digest.ct_eq(&device.token_digest)).then(|| device_id.clone())
        })
    }

    pub(super) fn origin_matches(&self, origin: Option<&str>) -> bool {
        origin == self.expected_origin.as_deref()
    }

    pub(super) fn pair(
        &mut self,
        body: &[u8],
        origin: Option<&str>,
    ) -> Result<PairingCompletion, PairingError> {
        self.prune_expired();
        self.failed_attempts
            .retain(|attempt| attempt.elapsed() < PAIRING_FAILURE_WINDOW);
        if self.failed_attempts.len() >= MAX_PAIRING_FAILURES {
            return Err(PairingError::TooManyRequests);
        }
        if origin != self.expected_origin.as_deref() {
            return Err(self.record_failure_result(PairingError::Forbidden));
        }
        if body.len() > MAX_PAIRING_BODY_BYTES {
            return Err(self.record_failure_result(PairingError::BadRequest));
        }

        let request: PairCompletionRequest = match serde_json::from_slice(body) {
            Ok(request) => request,
            Err(_) => {
                return Err(self.record_failure_result(PairingError::BadRequest));
            }
        };
        let bootstrap = Zeroizing::new(request.bootstrap);
        if bootstrap.len() != 43
            || !bootstrap
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
        {
            return Err(self.record_failure_result(PairingError::Unauthorized));
        }

        let supplied_digest: [u8; 32] = Sha256::digest(bootstrap.as_bytes()).into();
        let bootstrap_matches = self.pending_bootstrap.as_ref().is_some_and(|pending| {
            pending.expires_at > Instant::now()
                && bool::from(supplied_digest.ct_eq(&pending.digest))
        });
        if !bootstrap_matches {
            return Err(self.record_failure_result(PairingError::Unauthorized));
        }
        if self.devices.len() >= MAX_PAIRED_DEVICES {
            return Err(PairingError::DeviceLimitReached);
        }

        self.pending_bootstrap.take();
        let mut device_id_bytes = [0_u8; 16];
        getrandom::fill(&mut device_id_bytes).map_err(|_| PairingError::BadRequest)?;
        let device_id = URL_SAFE_NO_PAD.encode(device_id_bytes);
        device_id_bytes.zeroize();

        let mut token_bytes = [0_u8; 32];
        getrandom::fill(&mut token_bytes).map_err(|_| PairingError::BadRequest)?;
        let token = Zeroizing::new(URL_SAFE_NO_PAD.encode(token_bytes));
        token_bytes.zeroize();

        let expires_at = Instant::now() + DEVICE_TOKEN_TTL;
        let expires_at_unix_ms = SystemTime::now()
            .checked_add(DEVICE_TOKEN_TTL)
            .and_then(|time| unix_time_millis(time).ok())
            .ok_or(PairingError::BadRequest)?;
        let token_digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        self.devices.insert(
            device_id.clone(),
            DeviceCredential {
                token_digest,
                expires_at,
                expires_at_unix_ms,
            },
        );
        if self.persist_devices().is_err() {
            self.devices.remove(&device_id);
            return Err(PairingError::StorageFailure);
        }

        let response = PairCompletionResponse {
            device_id: &device_id,
            expires_at_unix_ms,
        };
        let body = serde_json::to_vec(&response)
            .map(Zeroizing::new)
            .map_err(|_| PairingError::BadRequest)?;
        Ok(PairingCompletion {
            device: PairedDeviceSummary {
                device_id,
                expires_at_unix_ms,
            },
            response_body: body,
            session_token: token,
        })
    }

    fn record_failure(&mut self) {
        self.failed_attempts.push(Instant::now());
    }

    fn record_failure_result(&mut self, initial: PairingError) -> PairingError {
        self.record_failure();
        if self.failed_attempts.len() >= MAX_PAIRING_FAILURES {
            PairingError::TooManyRequests
        } else {
            initial
        }
    }

    fn persist_devices(&self) -> Result<(), String> {
        let Some(storage) = self.storage.as_ref() else {
            return Ok(());
        };
        let mut devices = self
            .devices
            .iter()
            .map(|(device_id, credential)| StoredPairingDevice {
                device_id: device_id.clone(),
                token_digest: credential.token_digest,
                expires_at_unix_ms: credential.expires_at_unix_ms,
            })
            .collect::<Vec<_>>();
        devices.sort_by(|left, right| left.device_id.cmp(&right.device_id));
        storage.save(&devices)
    }

    fn prune_expired(&mut self) {
        if self
            .pending_bootstrap
            .as_ref()
            .is_some_and(|pending| pending.expires_at <= Instant::now())
        {
            self.pending_bootstrap = None;
        }
        self.devices
            .retain(|_, device| device.expires_at > Instant::now());
        self.failed_attempts
            .retain(|attempt| attempt.elapsed() < PAIRING_FAILURE_WINDOW);
    }

    #[cfg(test)]
    pub(super) fn test_pending_bootstrap(&self) -> Option<String> {
        self.test_bootstrap.clone()
    }

    #[cfg(test)]
    pub(super) fn expire_devices_for_test(&mut self) {
        for device in self.devices.values_mut() {
            device.expires_at = Instant::now() - Duration::from_secs(1);
            device.expires_at_unix_ms = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_rate_limit_preserves_valid_auth_and_exposes_retry_after() {
        let mut state = PairingState::default();
        let device_id = "D".repeat(22);
        let token = "T".repeat(43);
        state.devices.insert(device_id.clone(), DeviceCredential {
            token_digest: Sha256::digest(token.as_bytes()).into(),
            expires_at: Instant::now() + DEVICE_TOKEN_TTL,
            expires_at_unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock")
                .as_millis() as u64 + DEVICE_TOKEN_TTL_SECONDS * 1_000,
        });

        for attempt in 0..MAX_PAIRING_FAILURES {
            let result = state.authenticate(Some("Bearer invalid-token"), None);
            if attempt + 1 == MAX_PAIRING_FAILURES {
                assert_eq!(result, Err(PairingError::TooManyRequests));
            } else {
                assert_eq!(result, Err(PairingError::Unauthorized));
            }
        }
        assert!(state.retry_after_seconds().is_some_and(|seconds| (1..=60).contains(&seconds)));
        assert_eq!(state.authenticate(Some(&format!("Bearer {token}")), None), Ok(device_id));
        assert_eq!(state.authenticate(Some("Bearer invalid-token"), None), Err(PairingError::TooManyRequests));
    }
}

fn valid_device_id(device_id: &str) -> bool {
    device_id.len() == 22
        && device_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

pub(super) fn qr_png_data_url(payload: &str) -> Result<String, String> {
    let qr = QrCode::encode_text(payload, QrCodeEcc::Medium)
        .map_err(|_| "O convite temporário excede o limite do QR Code.".to_string())?;
    let quiet_zone = 4_i32;
    let scale = 5_i32;
    let width = (qr.size() + quiet_zone * 2) * scale;
    let mut pixels = vec![255_u8; (width * width) as usize];
    for y in 0..qr.size() {
        for x in 0..qr.size() {
            if qr.get_module(x, y) {
                for dy in 0..scale {
                    for dx in 0..scale {
                        let pixel_x = (x + quiet_zone) * scale + dx;
                        let pixel_y = (y + quiet_zone) * scale + dy;
                        pixels[(pixel_y * width + pixel_x) as usize] = 0;
                    }
                }
            }
        }
    }

    let mut png_bytes = Vec::with_capacity(pixels.len() / 2);
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width as u32, width as u32);
        encoder.set_color(png::ColorType::Grayscale);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|_| "Não foi possível preparar a imagem temporária do QR.".to_string())?;
        writer
            .write_image_data(&pixels)
            .map_err(|_| "Não foi possível gerar a imagem temporária do QR.".to_string())?;
    }
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png_bytes)
    ))
}

fn unix_time_millis(time: SystemTime) -> Result<u64, String> {
    let millis = time
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "O relógio do sistema está inválido para o pareamento.".to_string())?
        .as_millis();
    u64::try_from(millis)
        .map_err(|_| "Não foi possível calcular a validade do pareamento.".to_string())
}

#[cfg(test)]
impl PairingState {
    pub(super) fn seed_expired_invitation(&mut self, origin: &str) {
        self.expected_origin = Some(origin.to_string());
        #[cfg(test)]
        {
            self.test_bootstrap = None;
        }
        self.pending_bootstrap = Some(PendingBootstrap {
            digest: [0_u8; 32],
            expires_at: Instant::now() - Duration::from_secs(1),
            expires_at_unix_ms: 0,
        });
    }
}
