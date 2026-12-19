#[cfg(feature = "local-engine")]
mod credentials;
#[cfg(feature = "local-engine")]
mod local_engine;

#[cfg(not(feature = "local-engine"))]
mod client_only {
    use serde::Serialize;
    #[cfg(desktop)]
    use tauri::menu::{Menu, MenuItem};
    #[cfg(desktop)]
    use tauri::tray::TrayIconBuilder;
    #[cfg(desktop)]
    use tauri::WindowEvent;
    use tauri::{AppHandle, Manager};

    #[derive(Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct OutgoingAttachment {
        pub filename: String,
        pub content_type: String,
        pub data_base64: String,
    }

    fn sanitize_filename(name: &str) -> String {
        let cleaned: String = name
            .chars()
            .map(|c| {
                if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                    || c.is_control()
                {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let trimmed = cleaned.trim().trim_matches('.');
        if trimmed.is_empty() {
            "attachment.bin".to_string()
        } else {
            trimmed.to_string()
        }
    }

    fn unique_save_path(dir: &std::path::Path, filename: &str) -> std::path::PathBuf {
        let safe = sanitize_filename(filename);
        let candidate = dir.join(&safe);
        if !candidate.exists() {
            return candidate;
        }
        let path = std::path::Path::new(&safe);
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("attachment");
        let ext = path.extension().and_then(|s| s.to_str());
        for idx in 1..=9999 {
            let next_name = match ext {
                Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, idx, e),
                _ => format!("{} ({})", stem, idx),
            };
            let p = dir.join(next_name);
            if !p.exists() {
                return p;
            }
        }
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        dir.join(format!("{}_{}", ts, safe))
    }

    fn base64_encode(input: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
        for chunk in input.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[((n >> 6) & 63) as usize] as char);
            } else {
                out.push('=');
            }
            if chunk.len() > 2 {
                out.push(TABLE[(n & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
        out
    }

    fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity((input.len() * 3) / 4);
        let mut buf: u32 = 0;
        let mut bits: u8 = 0;
        for b in input.bytes() {
            if b.is_ascii_whitespace() {
                continue;
            }
            if b == b'=' {
                break;
            }
            let val: u8 = match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return Err("无效的 Base64 数据".into()),
            };
            buf = (buf << 6) | (val as u32);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push(((buf >> bits) & 0xFF) as u8);
            }
        }
        Ok(out)
    }

    fn open_system_browser(url: &str) -> Result<(), String> {
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            let _ = url;
            return Err("移动端请通过浏览器直接访问外部链接".into());
        }

        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            #[cfg(target_os = "windows")]
            let status = std::process::Command::new("cmd")
                .args(["/C", "start", "", url])
                .status();
            #[cfg(target_os = "macos")]
            let status = std::process::Command::new("open").arg(url).status();
            #[cfg(all(unix, not(target_os = "macos")))]
            let status = std::process::Command::new("xdg-open").arg(url).status();

            status
                .map_err(|e| format!("无法唤起系统浏览器: {}", e))
                .and_then(|s| {
                    if s.success() {
                        Ok(())
                    } else {
                        Err("浏览器进程返回非零状态".into())
                    }
                })
        }
    }

    #[tauri::command]
    fn is_client_only() -> bool {
        true
    }

    #[tauri::command]
    fn open_external_url(url: String) -> Result<(), String> {
        let trimmed = url.trim();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("仅允许打开 http/https 外部链接".into());
        }
        open_system_browser(trimmed)
    }

    #[tauri::command]
    fn open_local_path(path: String) -> Result<(), String> {
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            let _ = path;
            return Err("移动端请使用系统文件管理器查看已保存的附件".into());
        }

        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            #[cfg(target_os = "windows")]
            let status = std::process::Command::new("explorer")
                .arg(format!("/select,{}", path))
                .status();
            #[cfg(target_os = "macos")]
            let status = std::process::Command::new("open")
                .args(["-R", &path])
                .status();
            #[cfg(all(unix, not(target_os = "macos")))]
            let status = {
                let dir = std::path::Path::new(&path)
                    .parent()
                    .unwrap_or_else(|| std::path::Path::new(&path));
                std::process::Command::new("xdg-open").arg(dir).status()
            };
            status
                .map(|_| ())
                .map_err(|e| format!("无法打开本地文件夹: {}", e))
        }
    }

    #[tauri::command]
    fn save_bytes_to_disk(
        app: AppHandle,
        filename: String,
        data_base64: String,
    ) -> Result<String, String> {
        let bytes = base64_decode(&data_base64)?;
        let target_dir = app
            .path()
            .download_dir()
            .or_else(|_| app.path().app_data_dir().map(|d| d.join("downloads")))
            .map_err(|e| format!("无法获取本地下载目录: {}", e))?;
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("创建下载目录失败: {}", e))?;
        let dest = unique_save_path(&target_dir, &filename);
        std::fs::write(&dest, &bytes).map_err(|e| format!("写入本地文件失败: {}", e))?;
        Ok(dest.to_string_lossy().to_string())
    }

    #[tauri::command]
    fn read_local_file_attachment(path: String) -> Result<OutgoingAttachment, String> {
        let file_path = std::path::Path::new(&path);
        let meta = std::fs::metadata(file_path)
            .map_err(|e| format!("无法读取文件信息: {}", e))?;
        if !meta.is_file() {
            return Err("仅支持拖入普通文件，暂不支持文件夹".into());
        }
        const MAX_BYTES: u64 = 25 * 1024 * 1024;
        if meta.len() > MAX_BYTES {
            return Err("单个附件不能超过 25 MB".into());
        }
        let bytes = std::fs::read(file_path).map_err(|e| format!("读取本地文件失败: {}", e))?;
        let filename = file_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("attachment.bin")
            .to_string();
        let ext = file_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let content_type = match ext.as_str() {
            "pdf" => "application/pdf",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "txt" | "log" | "md" => "text/plain; charset=utf-8",
            "csv" => "text/csv; charset=utf-8",
            "html" | "htm" => "text/html; charset=utf-8",
            "json" => "application/json",
            "zip" => "application/zip",
            "doc" => "application/msword",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "xls" => "application/vnd.ms-excel",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "ppt" => "application/vnd.ms-powerpoint",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            _ => "application/octet-stream",
        }
        .to_string();

        Ok(OutgoingAttachment {
            filename,
            content_type,
            data_base64: base64_encode(&bytes),
        })
    }

    pub fn run() {
        let builder = tauri::Builder::default().setup(|app| {
            #[cfg(desktop)]
            {
                let show_item =
                    MenuItem::with_id(app, "show", "打开 Q-Email 客户端", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

                let mut tray = TrayIconBuilder::new()
                    .menu(&menu)
                    .tooltip("Q-Email 客户端 · 后台运行中")
                    .on_menu_event(|app_handle, event| match event.id.as_ref() {
                        "show" => {
                            if let Some(win) = app_handle.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                        "quit" => {
                            app_handle.exit(0);
                        }
                        _ => {}
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                let _ = tray.build(app);
            }
            let _ = app;
            Ok(())
        });

        #[cfg(desktop)]
        let builder = builder.on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        });

        builder
            .invoke_handler(tauri::generate_handler![
                is_client_only,
                open_external_url,
                open_local_path,
                save_bytes_to_disk,
                read_local_file_attachment
            ])
            .run(tauri::generate_context!())
            .expect("error while running Q-Email client");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(feature = "local-engine")]
    local_engine::run();
    #[cfg(not(feature = "local-engine"))]
    client_only::run();
}
