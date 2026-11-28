use super::pairing::MAX_PAIRED_DEVICES;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use zeroize::{Zeroize, Zeroizing};

const STORE_VERSION: u32 = 1;
const MAX_STORE_BYTES: u64 = 16 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StoredPairingDevice {
    pub(super) device_id: String,
    pub(super) token_digest: [u8; 32],
    pub(super) expires_at_unix_ms: u64,
}

impl Drop for StoredPairingDevice {
    fn drop(&mut self) {
        self.token_digest.zeroize();
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredPairingSnapshot {
    version: u32,
    devices: Vec<StoredPairingDevice>,
}

#[derive(Clone)]
pub(super) struct ProtectedPairingStore {
    path: PathBuf,
    entropy: Arc<Zeroizing<Vec<u8>>>,
}

impl ProtectedPairingStore {
    pub(super) fn new(app_local_data_dir: PathBuf, app_identifier: &str) -> Result<Self, String> {
        if app_identifier.is_empty() || app_identifier.len() > 256 {
            return Err("O identificador do perfil do Mobile Bridge é inválido.".into());
        }
        let entropy = format!("Normandy.MobileBridge.Pairings.v1::{app_identifier}");
        Ok(Self {
            path: app_local_data_dir
                .join("mobile-bridge")
                .join("paired-devices.dpapi"),
            entropy: Arc::new(Zeroizing::new(entropy.into_bytes())),
        })
    }

    pub(super) fn load(&self) -> Result<Vec<StoredPairingDevice>, String> {
        let metadata = match fs::symlink_metadata(&self.path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err("Não foi possível consultar o estado protegido do pareamento.".into()),
        };
        if !metadata.file_type().is_file() || metadata.len() == 0 || metadata.len() > MAX_STORE_BYTES {
            return Err("O estado protegido do pareamento tem formato ou tamanho inválido.".into());
        }

        let encrypted = Zeroizing::new(
            fs::read(&self.path)
                .map_err(|_| "Não foi possível ler o estado protegido do pareamento.".to_string())?,
        );
        let plaintext = unprotect(&encrypted, &self.entropy)?;
        let snapshot: StoredPairingSnapshot = serde_json::from_slice(&plaintext)
            .map_err(|_| "O estado protegido do pareamento não passou na validação.".to_string())?;
        if snapshot.version != STORE_VERSION || snapshot.devices.len() > MAX_PAIRED_DEVICES {
            return Err("O estado protegido do pareamento não passou na validação.".into());
        }
        Ok(snapshot.devices)
    }

    pub(super) fn save(&self, devices: &[StoredPairingDevice]) -> Result<(), String> {
        if devices.len() > MAX_PAIRED_DEVICES {
            return Err("O limite de celulares pareados foi excedido.".into());
        }
        let plaintext = Zeroizing::new(
            serde_json::to_vec(&StoredPairingSnapshot {
                version: STORE_VERSION,
                devices: devices.to_vec(),
            })
            .map_err(|_| "Não foi possível serializar o estado de pareamento.".to_string())?,
        );
        let encrypted = protect(&plaintext, &self.entropy)?;
        if encrypted.len() as u64 > MAX_STORE_BYTES {
            return Err("O estado protegido do pareamento excede o limite permitido.".into());
        }

        let parent = self
            .path
            .parent()
            .ok_or("O caminho do estado protegido do pareamento é inválido.")?;
        fs::create_dir_all(parent)
            .map_err(|_| "Não foi possível preparar o armazenamento protegido do pareamento.".to_string())?;
        let temp_path = temporary_path(&self.path)?;
        let mut created_temp = false;
        let write_result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp_path)
                .map_err(|_| "Não foi possível criar a atualização protegida do pareamento.".to_string())?;
            created_temp = true;
            file.write_all(&encrypted)
                .and_then(|()| file.sync_all())
                .map_err(|_| "Não foi possível gravar a atualização protegida do pareamento.".to_string())?;
            replace_atomically(&temp_path, &self.path)
        })();
        if write_result.is_err() && created_temp {
            let _ = fs::remove_file(&temp_path);
        }
        write_result
    }
}

pub(super) fn temporary_path(destination: &Path) -> Result<PathBuf, String> {
    let mut suffix = [0_u8; 8];
    getrandom::fill(&mut suffix)
        .map_err(|_| "Não foi possível preparar a atualização protegida do pareamento.".to_string())?;
    let suffix = suffix.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let name = destination
        .file_name()
        .ok_or("O caminho do estado protegido do pareamento é inválido.")?;
    let mut temp_name = name.to_os_string();
    temp_name.push(format!(".{suffix}.tmp"));
    Ok(destination.with_file_name(temp_name))
}

#[cfg(windows)]
pub(crate) fn protect(plaintext: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr::null;
    use std::slice;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let input = blob(plaintext)?;
    let entropy = blob(entropy)?;
    let mut output: CRYPT_INTEGER_BLOB = unsafe { std::mem::zeroed() };
    let succeeded = unsafe {
        CryptProtectData(
            &input,
            null(),
            &entropy,
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if succeeded == 0 || output.pbData.is_null() || output.cbData == 0 {
        if !output.pbData.is_null() {
            unsafe { LocalFree(output.pbData as _) };
        }
        return Err("O Windows não conseguiu proteger as credenciais do Mobile Bridge.".into());
    }
    let encrypted = unsafe { slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe { LocalFree(output.pbData as _) };
    Ok(encrypted)
}

#[cfg(not(windows))]
pub(crate) fn protect(_plaintext: &[u8], _entropy: &[u8]) -> Result<Vec<u8>, String> {
    Err("O armazenamento protegido do Mobile Bridge requer Windows DPAPI.".into())
}

#[cfg(windows)]
pub(crate) fn unprotect(encrypted: &[u8], entropy: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::ptr::{null, null_mut};
    use std::slice;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let input = blob(encrypted)?;
    let entropy = blob(entropy)?;
    let mut output: CRYPT_INTEGER_BLOB = unsafe { std::mem::zeroed() };
    let succeeded = unsafe {
        CryptUnprotectData(
            &input,
            null_mut(),
            &entropy,
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if succeeded == 0 || output.pbData.is_null() || output.cbData == 0 {
        if !output.pbData.is_null() {
            unsafe { LocalFree(output.pbData as _) };
        }
        return Err("O estado protegido do pareamento não pôde ser aberto neste perfil do Windows.".into());
    }
    let plaintext = Zeroizing::new(unsafe {
        slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    });
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as _);
    }
    Ok(plaintext)
}

#[cfg(not(windows))]
pub(crate) fn unprotect(_encrypted: &[u8], _entropy: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    Err("O armazenamento protegido do Mobile Bridge requer Windows DPAPI.".into())
}

#[cfg(windows)]
fn blob(bytes: &[u8]) -> Result<windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB, String> {
    use windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB;
    Ok(CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(bytes.len())
            .map_err(|_| "O conteúdo protegido do pareamento excede o limite permitido.".to_string())?,
        pbData: bytes.as_ptr() as *mut u8,
    })
}

#[cfg(windows)]
pub(crate) fn replace_atomically(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source = source.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let destination = destination.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let moved = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        return Err("Não foi possível substituir atomicamente o estado protegido do pareamento.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn replace_atomically(source: &Path, destination: &Path) -> Result<(), String> {
    fs::rename(source, destination)
        .map_err(|_| "Não foi possível substituir atomicamente o estado do pareamento.".into())
}
