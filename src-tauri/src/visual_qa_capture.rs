use serde::Serialize;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowEntry {
    id: String,
    process_id: u32,
    title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowCapture {
    title: String,
    width: u32,
    height: u32,
    captured_at: u64,
    data_url: String,
}

#[derive(Default)]
struct AuthorizedWindow {
    id: String,
    process_id: u32,
    project_directory: String,
    session_id: Option<String>,
}

#[derive(Default)]
pub(crate) struct VisualQaCaptureState(Mutex<Option<AuthorizedWindow>>);

fn normalize_directory(directory: &str) -> String {
    directory
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn matches_context(
    window: &AuthorizedWindow,
    directory: &str,
    session_id: &Option<String>,
) -> bool {
    normalize_directory(directory) == window.project_directory && session_id == &window.session_id
}

#[tauri::command]
pub(crate) fn visual_qa_windows() -> Result<Vec<WindowEntry>, String> {
    #[cfg(windows)]
    {
        windows_capture::enumerate()
    }
    #[cfg(not(windows))]
    {
        Err("A captura de janelas está disponível somente no Windows.".into())
    }
}

#[tauri::command]
pub(crate) fn visual_qa_authorize_window(
    state: tauri::State<'_, VisualQaCaptureState>,
    directory: String,
    session_id: Option<String>,
    window_id: String,
    process_id: u32,
) -> Result<WindowEntry, String> {
    if directory.trim().is_empty() || directory.len() > 32_768 {
        return Err("Abra um projeto antes de autorizar uma janela.".into());
    }
    #[cfg(windows)]
    {
        let entry = windows_capture::validate(&window_id, process_id)?;
        let mut authorized = state
            .0
            .lock()
            .map_err(|_| "O estado de autorização está indisponível.".to_string())?;
        *authorized = Some(AuthorizedWindow {
            id: entry.id.clone(),
            process_id: entry.process_id,
            project_directory: normalize_directory(&directory),
            session_id,
        });
        Ok(entry)
    }
    #[cfg(not(windows))]
    {
        let _ = (state, session_id, window_id, process_id);
        Err("A captura de janelas está disponível somente no Windows.".into())
    }
}

#[tauri::command]
pub(crate) fn visual_qa_capture(
    state: tauri::State<'_, VisualQaCaptureState>,
    directory: String,
    session_id: Option<String>,
) -> Result<WindowCapture, String> {
    let authorized = state
        .0
        .lock()
        .map_err(|_| "O estado de autorização está indisponível.".to_string())?;
    let window = authorized
        .as_ref()
        .ok_or("Autorize uma janela antes de capturar.")?;
    if !matches_context(window, &directory, &session_id) {
        return Err(
            "O projeto ou a sessão mudou; autorize novamente a janela para este contexto.".into(),
        );
    }
    #[cfg(windows)]
    {
        windows_capture::capture(window)
    }
    #[cfg(not(windows))]
    {
        Err("A captura de janelas está disponível somente no Windows.".into())
    }
}

#[tauri::command]
pub(crate) fn visual_qa_revoke_window(
    state: tauri::State<'_, VisualQaCaptureState>,
) -> Result<(), String> {
    *state
        .0
        .lock()
        .map_err(|_| "O estado de autorização está indisponível.".to_string())? = None;
    Ok(())
}

#[cfg(windows)]
mod windows_capture {
    use super::{AuthorizedWindow, WindowCapture, WindowEntry};
    use base64::Engine;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, BITMAPINFO, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsIconic, IsWindow, IsWindowVisible, PW_RENDERFULLCONTENT,
    };

    const MAX_CAPTURE_BYTES: usize = 12 * 1024 * 1024;
    const MAX_PIXELS: i64 = (MAX_CAPTURE_BYTES / 4) as i64;

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let entries = &mut *(lparam as *mut Vec<WindowEntry>);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        let length = GetWindowTextLengthW(hwnd);
        if length <= 0 || length > 1_000 {
            return 1;
        }
        let mut title = vec![0u16; length as usize + 1];
        let copied = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
        if copied <= 0 {
            return 1;
        }
        title.truncate(copied as usize);
        let title = String::from_utf16_lossy(&title).trim().to_string();
        if title.is_empty() {
            return 1;
        }
        let mut process_id = 0;
        GetWindowThreadProcessId(hwnd, &mut process_id);
        if process_id != std::process::id() {
            entries.push(WindowEntry {
                id: format!("{:x}", hwnd as usize),
                process_id,
                title,
            });
        }
        1
    }

    pub(super) fn enumerate() -> Result<Vec<WindowEntry>, String> {
        let mut entries: Vec<WindowEntry> = Vec::new();
        if unsafe { EnumWindows(Some(collect), &mut entries as *mut _ as LPARAM) } == 0 {
            return Err("Não foi possível enumerar as janelas visíveis.".into());
        }
        entries.sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
        Ok(entries)
    }

    fn hwnd_from_id(id: &str) -> Result<HWND, String> {
        let value =
            usize::from_str_radix(id, 16).map_err(|_| "O identificador da janela é inválido.")?;
        if value == 0 {
            return Err("O identificador da janela é inválido.".into());
        }
        Ok(value as HWND)
    }

    pub(super) fn validate(id: &str, expected_process_id: u32) -> Result<WindowEntry, String> {
        let hwnd = hwnd_from_id(id)?;
        unsafe {
            if IsWindow(hwnd) == 0 || IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return Err(
                    "A janela autorizada não está mais disponível ou está minimizada.".into(),
                );
            }
            let mut process_id = 0;
            GetWindowThreadProcessId(hwnd, &mut process_id);
            if process_id != expected_process_id {
                return Err("A identidade do processo da janela mudou; autorize novamente.".into());
            }
            let length = GetWindowTextLengthW(hwnd);
            if length <= 0 || length > 1_000 {
                return Err("A janela autorizada não tem um título legível.".into());
            }
            let mut title = vec![0u16; length as usize + 1];
            let copied = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
            if copied <= 0 {
                return Err("A janela autorizada não está mais disponível.".into());
            }
            title.truncate(copied as usize);
            Ok(WindowEntry {
                id: id.into(),
                process_id,
                title: String::from_utf16_lossy(&title).trim().to_string(),
            })
        }
    }

    fn bmp_bytes(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>, String> {
        let image_bytes = pixels.len();
        if image_bytes > MAX_CAPTURE_BYTES || image_bytes > u32::MAX as usize - 54 {
            return Err("A captura excede o limite de tamanho permitido (12 MiB).".into());
        }
        let mut result = Vec::with_capacity(image_bytes + 54);
        result.extend_from_slice(b"BM");
        result.extend_from_slice(&((image_bytes + 54) as u32).to_le_bytes());
        result.extend_from_slice(&[0; 4]);
        result.extend_from_slice(&54u32.to_le_bytes());
        result.extend_from_slice(&40u32.to_le_bytes());
        result.extend_from_slice(&(width as i32).to_le_bytes());
        result.extend_from_slice(&(-(height as i32)).to_le_bytes());
        result.extend_from_slice(&1u16.to_le_bytes());
        result.extend_from_slice(&32u16.to_le_bytes());
        result.extend_from_slice(&0u32.to_le_bytes());
        result.extend_from_slice(&(image_bytes as u32).to_le_bytes());
        result.extend_from_slice(&[0; 16]);
        result.extend_from_slice(pixels);
        Ok(result)
    }

    pub(super) fn capture(window: &AuthorizedWindow) -> Result<WindowCapture, String> {
        let entry = validate(&window.id, window.process_id)?;
        let hwnd = hwnd_from_id(&window.id)?;
        unsafe {
            let mut rect: RECT = zeroed();
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return Err("Não foi possível obter as dimensões da janela.".into());
            }
            let width = (rect.right - rect.left) as i64;
            let height = (rect.bottom - rect.top) as i64;
            if width <= 0 || height <= 0 || width * height > MAX_PIXELS {
                return Err("As dimensões da janela excedem o limite de 12 MiB da captura.".into());
            }
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() {
                return Err("Não foi possível abrir o contexto de captura do Windows.".into());
            }
            let memory = CreateCompatibleDC(screen);
            if memory.is_null() {
                ReleaseDC(std::ptr::null_mut(), screen);
                return Err("Não foi possível preparar a captura da janela.".into());
            }
            let mut info: BITMAPINFO = zeroed();
            info.bmiHeader.biSize =
                size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width as i32;
            info.bmiHeader.biHeight = -(height as i32);
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let mut bits: *mut c_void = std::ptr::null_mut();
            let bitmap: HBITMAP = CreateDIBSection(
                screen,
                &info,
                DIB_RGB_COLORS,
                &mut bits,
                std::ptr::null_mut(),
                0,
            );
            if bitmap.is_null() || bits.is_null() {
                if !bitmap.is_null() {
                    DeleteObject(bitmap as HGDIOBJ);
                }
                DeleteDC(memory);
                ReleaseDC(std::ptr::null_mut(), screen);
                return Err("Não foi possível alocar a imagem da janela.".into());
            }
            let previous = SelectObject(memory, bitmap as HGDIOBJ);
            let success = PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT) != 0;
            let pixels =
                std::slice::from_raw_parts(bits as *const u8, (width * height * 4) as usize)
                    .to_vec();
            SelectObject(memory, previous);
            DeleteObject(bitmap as HGDIOBJ);
            DeleteDC(memory);
            ReleaseDC(std::ptr::null_mut(), screen);
            if !success {
                return Err("O Windows não conseguiu capturar o conteúdo da janela autorizada; não foi usada uma captura alternativa da área de trabalho.".into());
            }
            let bmp = bmp_bytes(width as u32, height as u32, &pixels)?;
            let data_url = format!(
                "data:image/bmp;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bmp)
            );
            let captured_at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            Ok(WindowCapture {
                title: entry.title,
                width: width as u32,
                height: height as u32,
                captured_at,
                data_url,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn project_directory_normalization_ignores_case_and_separator() {
        assert_eq!(
            super::normalize_directory("C:/Work/App/"),
            super::normalize_directory("c:\\work\\app")
        );
    }

    #[test]
    fn authorization_is_bound_to_project_and_session() {
        let window = super::AuthorizedWindow {
            id: "abc".into(),
            process_id: 7,
            project_directory: super::normalize_directory("C:/project"),
            session_id: Some("session-a".into()),
        };
        assert!(super::matches_context(
            &window,
            "c:\\PROJECT\\",
            &Some("session-a".into())
        ));
        assert!(!super::matches_context(
            &window,
            "c:\\other",
            &Some("session-a".into())
        ));
        assert!(!super::matches_context(
            &window,
            "c:\\project",
            &Some("session-b".into())
        ));
    }
}
