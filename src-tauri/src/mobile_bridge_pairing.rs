use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use qrcodegen::{QrCode, QrCodeEcc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};

const BOOTSTRAP_TTL: Duration = Duration::from_secs(60);
const DEVICE_TOKEN_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const MAX_PAIRED_DEVICES: usize = 2;
const MAX_PAIRING_FAILURES: usize = 5;
const PAIRING_FAILURE_WINDOW: Duration = Duration::from_secs(60);
const MAX_PAIRING_BODY_BYTES: usize = 1024;

#[derive(Default)]
pub(super) struct PairingState {
    expected_origin: Option<String>,
    pending_bootstrap: Option<PendingBootstrap>,
    devices: HashMap<String, DeviceCredential>,
    failed_attempts: Vec<Instant>,
    #[cfg(test)]
    test_bootstrap: Option<String>,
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairedDeviceSummary {
    pub device_id: String,
    pub expires_at_unix_ms: u64,
}

pub(super) struct PairingCompletion {
    pub device: PairedDeviceSummary,
    pub response_body: Zeroizing<Vec<u8>>,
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
    token: &'a str,
    expires_at_unix_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PairingError {
    BadRequest,
    Unauthorized,
    Forbidden,
    TooManyRequests,
    DeviceLimitReached,
}

impl PairingState {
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

    pub(super) fn revoke(&mut self, device_id: &str) -> bool {
        self.devices.remove(device_id).is_some()
    }

    pub(super) fn cancel_invitation(&mut self) -> bool {
        self.pending_bootstrap.take().is_some()
    }

    pub(super) fn authenticate(
        &mut self,
        authorization: Option<&str>,
    ) -> Result<String, PairingError> {
        self.prune_expired();
        self.failed_attempts
            .retain(|attempt| attempt.elapsed() < PAIRING_FAILURE_WINDOW);
        if self.failed_attempts.len() >= MAX_PAIRING_FAILURES {
            return Err(PairingError::TooManyRequests);
        }

        let authenticated_device = authorization
            .and_then(|value| value.strip_prefix("Bearer "))
            .and_then(|token| {
                let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
                self.devices.iter().find_map(|(device_id, device)| {
                    bool::from(digest.ct_eq(&device.token_digest)).then(|| device_id.clone())
                })
            });
        authenticated_device.ok_or_else(|| self.record_failure_result(PairingError::Unauthorized))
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

        let response = PairCompletionResponse {
            device_id: &device_id,
            token: token.as_str(),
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
