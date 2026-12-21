use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use crate::credentials::CredentialStore;
use q_email_core::db::MailDatabase;
use q_email_core::mail_client::{
    get_inbox_total_count, get_sent_total_count, idle_wait_once, list_remote_folders,
    delete_remote_messages, read_local_file_as_attachment, send_smtp_email, set_imap_flags, sync_folder_by_role,
    sync_inbox_headers_only, sync_inbox_range, sync_inbox_with_attachments, sync_sent_range,
    sync_sent_with_attachments, test_imap_connection,
};
use q_email_core::models::{
    Account, AttachmentBlob, AuthMethod, ContactItem, EmailMessage, Folder, IdleNotification,
    MailRule, NewAccountInput, NewRuleInput, OAuthTokenSet, OutboxItem, OutgoingAttachment, ProviderPreset,
    SaveDraftInput, SendMailRequest, SyncReport, UnreadCounts,
};
use q_email_core::oauth::{
    bind_loopback_listener, build_authorize_url, exchange_code_for_token, generate_pkce,
    is_token_expiring_soon, refresh_access_token, wait_for_oauth_callback,
};
use q_email_core::providers::{builtin_providers, detect_provider_by_email};
use q_email_core::rules::apply_rules_to_message;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::TrayIconBuilder;
#[cfg(desktop)]
use tauri::WindowEvent;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

struct AppState {
    db: Arc<MailDatabase>,
    creds: Arc<CredentialStore>,
    idle_watching: Arc<Mutex<HashSet<String>>>,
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

async fn resolve_valid_secret(
    creds: &CredentialStore,
    account: &Account,
) -> Result<String, String> {
    let raw = creds.get_secret(&account.id)?;
    if account.auth_method != AuthMethod::OAuth2 {
        return Ok(raw);
    }

    if let Ok(token_set) = serde_json::from_str::<OAuthTokenSet>(&raw) {
        if !is_token_expiring_soon(&token_set) {
            return Ok(token_set.access_token);
        }
        if let Some(refresh_token) = token_set.refresh_token.as_deref() {
            let token_url = builtin_providers()
                .into_iter()
                .find(|p| p.id == account.provider_id)
                .and_then(|p| p.oauth_token_url)
                .ok_or_else(|| "未配置该平台的 OAuth2 Token 刷新端点".to_string())?;
            let refreshed =
                refresh_access_token(&token_url, &token_set.client_id, None, refresh_token)
                    .await
                    .map_err(|e| e.to_string())?;
            let serialized = serde_json::to_string(&refreshed).map_err(|e| e.to_string())?;
            creds.save_secret(&account.id, &serialized)?;
            return Ok(refreshed.access_token);
        }
        return Ok(token_set.access_token);
    }

    Ok(raw)
}

#[tauri::command]
fn is_client_only() -> bool {
    false
}

#[tauri::command]
fn list_providers() -> Vec<ProviderPreset> {
    builtin_providers()
}

#[tauri::command]
fn detect_provider(email: String) -> Option<ProviderPreset> {
    detect_provider_by_email(&email)
}

#[tauri::command]
fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, String> {
    state.db.list_accounts().map_err(|e| e.to_string())
}

#[tauri::command]
async fn add_account(
    state: State<'_, AppState>,
    input: NewAccountInput,
    verify_connection: bool,
) -> Result<Account, String> {
    if verify_connection {
        let probe = Account {
            id: "probe".into(),
            provider_id: input.provider_id.clone(),
            display_name: input.display_name.clone(),
            email: input.email.clone(),
            imap_host: input.imap_host.clone(),
            imap_port: input.imap_port,
            smtp_host: input.smtp_host.clone(),
            smtp_port: input.smtp_port,
            smtp_starttls: input.smtp_starttls,
            auth_method: input.auth_method.clone(),
            requires_imap_id: input.requires_imap_id,
            accent_color: input.accent_color.clone(),
            last_synced_at: None,
            created_at: Utc::now().to_rfc3339(),
        };
        let test_secret = if input.auth_method == AuthMethod::OAuth2 {
            serde_json::from_str::<OAuthTokenSet>(&input.secret)
                .map(|t| t.access_token)
                .unwrap_or_else(|_| input.secret.clone())
        } else {
            input.secret.clone()
        };
        test_imap_connection(&probe, &test_secret)
            .await
            .map_err(|e| format!("IMAP 连接验证失败: {}", e))?;
    }

    let account = state
        .db
        .insert_account(&input)
        .map_err(|e| e.to_string())?;
    if let Err(err) = state.creds.save_secret(&account.id, &input.secret) {
        let _ = state.db.delete_account(&account.id);
        return Err(format!("保存账号凭据失败，已回滚添加: {}", err));
    }
    if let Err(err) = state.creds.get_secret(&account.id) {
        let _ = state.db.delete_account(&account.id);
        return Err(format!("凭据持久化校验失败，已回滚添加: {}", err));
    }
    Ok(account)
}

#[tauri::command]
fn delete_account(state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    state.creds.delete_secret(&account_id);
    if let Ok(mut set) = state.idle_watching.lock() {
        set.remove(&account_id);
    }
    state
        .db
        .delete_account(&account_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_account_profile(
    state: State<'_, AppState>,
    account_id: String,
    display_name: String,
    email: Option<String>,
    accent_color: Option<String>,
) -> Result<Account, String> {
    state
        .db
        .update_account_profile(
            &account_id,
            &display_name,
            email.as_deref(),
            accent_color.as_deref(),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn update_account_secret(
    state: State<'_, AppState>,
    account_id: String,
    secret: String,
    verify_connection: bool,
) -> Result<(), String> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return Err("密码、授权码或令牌不能为空".into());
    }
    if verify_connection {
        let test_secret = if account.auth_method == AuthMethod::OAuth2 {
            serde_json::from_str::<OAuthTokenSet>(trimmed)
                .map(|t| t.access_token)
                .unwrap_or_else(|_| trimmed.to_string())
        } else {
            trimmed.to_string()
        };
        test_imap_connection(&account, &test_secret)
            .await
            .map_err(|e| format!("IMAP 连接验证失败: {}", e))?;
    }
    state.creds.save_secret(&account_id, trimmed)?;
    state.creds.get_secret(&account_id)?;
    Ok(())
}

#[tauri::command]
fn list_folders(state: State<'_, AppState>, account_id: String) -> Result<Vec<Folder>, String> {
    state
        .db
        .list_folders(&account_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_messages(
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder_role: String,
    limit: Option<i64>,
) -> Result<Vec<EmailMessage>, String> {
    state
        .db
        .list_messages(account_id.as_deref(), &folder_role, limit.unwrap_or(500))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_thread_messages(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<Vec<EmailMessage>, String> {
    state
        .db
        .list_thread_messages(&thread_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn search_messages(
    state: State<'_, AppState>,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<EmailMessage>, String> {
    state
        .db
        .search_messages_advanced(&query, limit.unwrap_or(150))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_attachment_blob(
    state: State<'_, AppState>,
    message_id: String,
    filename: String,
) -> Result<AttachmentBlob, String> {
    state
        .db
        .get_attachment_blob(&message_id, &filename)
        .map_err(|e| e.to_string())
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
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
    dir.join(format!("{}_{}", Uuid::new_v4(), safe))
}

#[tauri::command]
fn save_attachment_to_disk(
    app: AppHandle,
    state: State<'_, AppState>,
    message_id: String,
    filename: String,
) -> Result<String, String> {
    let (stored_name, bytes) = state
        .db
        .get_attachment_bytes(&message_id, &filename)
        .map_err(|e| e.to_string())?;
    let target_dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir().map(|d| d.join("downloads")))
        .map_err(|e| format!("无法获取本地下载目录: {}", e))?;
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("创建下载目录失败: {}", e))?;
    let dest = unique_save_path(&target_dir, &stored_name);
    std::fs::write(&dest, &bytes)
        .map_err(|e| format!("写入本地文件失败: {}", e))?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn read_local_file_attachment(path: String) -> Result<OutgoingAttachment, String> {
    read_local_file_as_attachment(std::path::Path::new(&path)).map_err(|e| e.to_string())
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
async fn sync_account(
    state: State<'_, AppState>,
    account_id: String,
    limit: Option<usize>,
) -> Result<SyncReport, String> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let secret = resolve_valid_secret(&state.creds, &account).await?;
    let rules = state.db.list_rules().unwrap_or_default();
    let bundles = sync_inbox_with_attachments(&account, &secret, limit.unwrap_or(50))
        .await
        .map_err(|e| e.to_string())?;
    let count = bundles.len();
    for mut bundle in bundles {
        let _ = apply_rules_to_message(&mut bundle.message, &rules);
        let msg_id = state
            .db
            .upsert_message(&bundle.message)
            .map_err(|e| e.to_string())?;
        for att in bundle.attachments {
            state
                .db
                .save_attachment_blob(&msg_id, &att.filename, &att.content_type, &att.bytes)
                .map_err(|e| e.to_string())?;
        }
    }
    // 同步远端“已发送”文件夹（不阻断收件箱主同步）
    let mut total_count = count;
    if let Ok(sent_bundles) =
        sync_sent_with_attachments(&account, &secret, limit.unwrap_or(50)).await
    {
        for bundle in sent_bundles {
            if let Ok(msg_id) = state.db.upsert_message(&bundle.message) {
                total_count += 1;
                for att in bundle.attachments {
                    let _ = state.db.save_attachment_blob(
                        &msg_id,
                        &att.filename,
                        &att.content_type,
                        &att.bytes,
                    );
                }
            }
        }
    }
    for role in ["drafts", "trash", "junk"] {
        if let Ok(role_bundles) = sync_folder_by_role(&account, &secret, role, 30).await {
            for bundle in role_bundles {
                if let Ok(msg_id) = state.db.upsert_message(&bundle.message) {
                    total_count += 1;
                    for att in bundle.attachments {
                        let _ = state.db.save_attachment_blob(
                            &msg_id,
                            &att.filename,
                            &att.content_type,
                            &att.bytes,
                        );
                    }
                }
            }
        }
    }

    let synced_at = Utc::now().to_rfc3339();
    state
        .db
        .update_last_synced(&account_id, &synced_at)
        .map_err(|e| e.to_string())?;
    Ok(SyncReport {
        account_id,
        fetched_count: total_count,
        synced_at,
    })
}

/// 从最新到最旧分批回溯同步收件箱全部历史邮件（每批 50 封），并通过事件实时推送进度
#[tauri::command]
async fn sync_all_history(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    batch_size: Option<usize>,
) -> Result<SyncReport, String> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let secret = resolve_valid_secret(&state.creds, &account).await?;
    let rules = state.db.list_rules().unwrap_or_default();
    let total = get_inbox_total_count(&account, &secret)
        .await
        .map_err(|e| e.to_string())?;

    if total == 0 {
        let synced_at = Utc::now().to_rfc3339();
        let _ = state.db.update_last_synced(&account_id, &synced_at);
        return Ok(SyncReport {
            account_id,
            fetched_count: 0,
            synced_at,
        });
    }

    let step = batch_size.unwrap_or(50).clamp(10, 200);
    let mut end = total;
    let mut fetched_total = 0usize;

    while end >= 1 {
        let start = end.saturating_sub(step).saturating_add(1).max(1);
        let bundles = sync_inbox_range(&account, &secret, start, end)
            .await
            .map_err(|e| format!("同步历史批次 [{}:{}] 失败: {}", start, end, e))?;
        for mut bundle in bundles {
            let _ = apply_rules_to_message(&mut bundle.message, &rules);
            let msg_id = state
                .db
                .upsert_message(&bundle.message)
                .map_err(|e| e.to_string())?;
            for att in bundle.attachments {
                let _ = state.db.save_attachment_blob(
                    &msg_id,
                    &att.filename,
                    &att.content_type,
                    &att.bytes,
                );
            }
            fetched_total += 1;
        }
        let done = start == 1;
        let _ = app.emit(
            "mail:sync-progress",
            serde_json::json!({
                "accountId": account_id,
                "fetched": fetched_total,
                "total": total,
                "done": done
            }),
        );
        if start == 1 {
            break;
        }
        end = start - 1;
    }

    // 分批全量回溯远端“已发送”文件夹（每批 50 封，无 200 封上限）
    if let Ok(Some((sent_name, sent_total))) = get_sent_total_count(&account, &secret).await {
        let mut s_end = sent_total;
        while s_end >= 1 {
            let s_start = s_end.saturating_sub(step).saturating_add(1).max(1);
            if let Ok(sent_bundles) =
                sync_sent_range(&account, &secret, &sent_name, s_start, s_end).await
            {
                for bundle in sent_bundles {
                    if let Ok(msg_id) = state.db.upsert_message(&bundle.message) {
                        fetched_total += 1;
                        for att in bundle.attachments {
                            let _ = state.db.save_attachment_blob(
                                &msg_id,
                                &att.filename,
                                &att.content_type,
                                &att.bytes,
                            );
                        }
                    }
                }
            }
            if s_start == 1 {
                break;
            }
            s_end = s_start - 1;
        }
    }

    let synced_at = Utc::now().to_rfc3339();
    state
        .db
        .update_last_synced(&account_id, &synced_at)
        .map_err(|e| e.to_string())?;

    Ok(SyncReport {
        account_id,
        fetched_count: fetched_total,
        synced_at,
    })
}

fn build_sent_record(account: &Account, req: &SendMailRequest) -> EmailMessage {
    EmailMessage {
        id: Uuid::new_v4().to_string(),
        account_id: account.id.clone(),
        folder_role: "sent".into(),
        uid: Utc::now().timestamp_millis(),
        message_id_header: None,
        thread_id: Uuid::new_v4().to_string(),
        subject: req.subject.clone(),
        from_name: account.display_name.clone(),
        from_email: account.email.clone(),
        to_recipients: req.to.join(", "),
        cc_recipients: req.cc.join(", "),
        snippet: req.body_text.chars().take(120).collect(),
        body_text: req.body_text.clone(),
        body_html: req.body_html.clone(),
        date_iso: Utc::now().to_rfc3339(),
        is_read: true,
        is_starred: false,
        has_attachments: !req.attachments.is_empty(),
        attachments: vec![],
    }
}

/// 发送邮件；若网络或 SMTP 临时失败，自动写入离线发件箱队列以便后续重试
#[tauri::command]
async fn send_email(state: State<'_, AppState>, req: SendMailRequest) -> Result<EmailMessage, String> {
    let account = state
        .db
        .get_account(&req.account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "发件账号不存在".to_string())?;
    let secret = resolve_valid_secret(&state.creds, &account).await?;
    if let Err(err) = send_smtp_email(&account, &secret, &req).await {
        let _ = state.db.enqueue_outbox(&req, Some(&err.to_string()));
        return Err(format!("发送失败，已自动转入离线发件队列等待重试: {}", err));
    }

    let sent_msg = build_sent_record(&account, &req);
    state
        .db
        .upsert_message(&sent_msg)
        .map_err(|e| e.to_string())?;
    Ok(sent_msg)
}

#[tauri::command]
fn list_outbox(state: State<'_, AppState>) -> Result<Vec<OutboxItem>, String> {
    state.db.list_outbox().map_err(|e| e.to_string())
}

#[tauri::command]
async fn flush_outbox(state: State<'_, AppState>) -> Result<usize, String> {
    let items = state.db.list_outbox().map_err(|e| e.to_string())?;
    let mut sent_count = 0;
    for item in items {
        let Some(account) = state
            .db
            .get_account(&item.account_id)
            .map_err(|e| e.to_string())?
        else {
            let _ = state.db.delete_outbox_item(&item.id);
            continue;
        };
        let secret = match resolve_valid_secret(&state.creds, &account).await {
            Ok(s) => s,
            Err(e) => {
                let _ = state.db.record_outbox_retry(&item.id, &e);
                continue;
            }
        };
        match send_smtp_email(&account, &secret, &item.request).await {
            Ok(()) => {
                let sent = build_sent_record(&account, &item.request);
                let _ = state.db.upsert_message(&sent);
                let _ = state.db.delete_outbox_item(&item.id);
                sent_count += 1;
            }
            Err(e) => {
                let _ = state.db.record_outbox_retry(&item.id, &e.to_string());
            }
        }
    }
    Ok(sent_count)
}

fn spawn_flag_sync(
    db: Arc<MailDatabase>,
    creds: Arc<CredentialStore>,
    message_id: String,
    add_flags: &'static [&'static str],
    remove_flags: &'static [&'static str],
) {
    tauri::async_runtime::spawn(async move {
        let Ok(Some(msg)) = db.get_message(&message_id) else {
            return;
        };
        if msg.folder_role != "inbox" || msg.uid <= 0 {
            return;
        }
        let Ok(Some(account)) = db.get_account(&msg.account_id) else {
            return;
        };
        let Ok(secret) = resolve_valid_secret(&creds, &account).await else {
            return;
        };
        let _ = set_imap_flags(&account, &secret, msg.uid, add_flags, remove_flags).await;
    });
}

#[tauri::command]
fn set_message_read(
    state: State<'_, AppState>,
    message_id: String,
    is_read: bool,
) -> Result<(), String> {
    state
        .db
        .set_read(&message_id, is_read)
        .map_err(|e| e.to_string())?;
    if is_read {
        spawn_flag_sync(
            state.db.clone(),
            state.creds.clone(),
            message_id,
            &["\\Seen"],
            &[],
        );
    } else {
        spawn_flag_sync(
            state.db.clone(),
            state.creds.clone(),
            message_id,
            &[],
            &["\\Seen"],
        );
    }
    Ok(())
}

#[tauri::command]
fn batch_set_read(
    state: State<'_, AppState>,
    message_ids: Vec<String>,
    is_read: bool,
) -> Result<usize, String> {
    let count = state
        .db
        .batch_set_read(&message_ids, is_read)
        .map_err(|e| e.to_string())?;
    for id in message_ids {
        if is_read {
            spawn_flag_sync(state.db.clone(), state.creds.clone(), id, &["\\Seen"], &[]);
        } else {
            spawn_flag_sync(state.db.clone(), state.creds.clone(), id, &[], &["\\Seen"]);
        }
    }
    Ok(count)
}

#[tauri::command]
fn toggle_message_star(state: State<'_, AppState>, message_id: String) -> Result<bool, String> {
    let next = state
        .db
        .toggle_star(&message_id)
        .map_err(|e| e.to_string())?;
    if next {
        spawn_flag_sync(
            state.db.clone(),
            state.creds.clone(),
            message_id,
            &["\\Flagged"],
            &[],
        );
    } else {
        spawn_flag_sync(
            state.db.clone(),
            state.creds.clone(),
            message_id,
            &[],
            &["\\Flagged"],
        );
    }
    Ok(next)
}

#[tauri::command]
async fn delete_message(state: State<'_, AppState>, message_id: String) -> Result<(), String> {
    let maybe_msg = state.db.get_message(&message_id).ok().flatten();
    state
        .db
        .delete_message_permanently(&message_id)
        .map_err(|e| e.to_string())?;
    if let Some(msg) = maybe_msg {
        if msg.uid > 0 {
            if let Ok(Some(acc)) = state.db.get_account(&msg.account_id) {
                if let Ok(secret) = resolve_valid_secret(&state.creds, &acc).await {
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_secs(15),
                        delete_remote_messages(&acc, &secret, &[(msg.folder_role, msg.uid)]),
                    )
                    .await;
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn batch_delete_messages(
    state: State<'_, AppState>,
    message_ids: Vec<String>,
) -> Result<usize, String> {
    let mut grouped: std::collections::HashMap<String, Vec<(String, i64)>> =
        std::collections::HashMap::new();
    for id in &message_ids {
        if let Ok(Some(msg)) = state.db.get_message(id) {
            if msg.uid > 0 {
                grouped
                    .entry(msg.account_id)
                    .or_default()
                    .push((msg.folder_role, msg.uid));
            }
        }
    }
    let deleted = state
        .db
        .batch_delete_messages_permanently(&message_ids)
        .map_err(|e| e.to_string())?;
    for (acc_id, items) in grouped {
        if let Ok(Some(acc)) = state.db.get_account(&acc_id) {
            if let Ok(secret) = resolve_valid_secret(&state.creds, &acc).await {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_secs(15),
                    delete_remote_messages(&acc, &secret, &items),
                )
                .await;
            }
        }
    }
    Ok(deleted)
}

#[tauri::command]
fn list_rules(state: State<'_, AppState>) -> Result<Vec<MailRule>, String> {
    state.db.list_rules().map_err(|e| e.to_string())
}

#[tauri::command]
fn add_rule(state: State<'_, AppState>, input: NewRuleInput) -> Result<MailRule, String> {
    state.db.insert_rule(&input).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_rule(state: State<'_, AppState>, rule_id: String) -> Result<bool, String> {
    state.db.toggle_rule(&rule_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_rule(state: State<'_, AppState>, rule_id: String) -> Result<(), String> {
    state.db.delete_rule(&rule_id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_oauth_login(
    provider_id: String,
    client_id: String,
    client_secret: Option<String>,
) -> Result<String, String> {
    let preset = builtin_providers()
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "未找到对应的服务商预设".to_string())?;
    let auth_url = preset
        .oauth_auth_url
        .ok_or_else(|| "该邮箱平台使用授权码模式，无需 OAuth2 授权".to_string())?;
    let token_url = preset
        .oauth_token_url
        .ok_or_else(|| "未配置该平台的 Token 端点".to_string())?;

    let pkce = generate_pkce();
    let (listener, redirect_uri) = bind_loopback_listener().await.map_err(|e| e.to_string())?;
    let full_url = build_authorize_url(
        &auth_url,
        &client_id,
        &redirect_uri,
        &preset.oauth_scopes,
        &pkce,
    )
    .map_err(|e| e.to_string())?;

    open_system_browser(&full_url)?;
    let code = wait_for_oauth_callback(listener, &pkce.state)
        .await
        .map_err(|e| e.to_string())?;

    let token_set = exchange_code_for_token(
        &token_url,
        &client_id,
        client_secret.as_deref(),
        &code,
        &redirect_uri,
        &pkce.code_verifier,
    )
    .await
    .map_err(|e| e.to_string())?;

    serde_json::to_string(&token_set).map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_idle_watch(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<bool, String> {
    {
        let mut watching = state.idle_watching.lock().map_err(|e| e.to_string())?;
        if watching.contains(&account_id) {
            return Ok(false);
        }
        watching.insert(account_id.clone());
    }

    let db = state.db.clone();
    let creds = state.creds.clone();
    let watching_set = state.idle_watching.clone();

    tokio::spawn(async move {
        loop {
            let still_active = watching_set
                .lock()
                .map(|s| s.contains(&account_id))
                .unwrap_or(false);
            if !still_active {
                break;
            }

            let account = match db.get_account(&account_id) {
                Ok(Some(a)) => a,
                _ => break,
            };

            if let Ok(secret) = resolve_valid_secret(&creds, &account).await {
                match idle_wait_once(&account, &secret, 25).await {
                    Ok(IdleNotification::NewMail { exists }) => {
                        let _ = app.emit(
                            "mail:new-message",
                            serde_json::json!({
                                "accountId": account_id,
                                "exists": exists
                            }),
                        );
                    }
                    Ok(IdleNotification::Timeout) => {}
                    Err(_) => {
                        tokio::time::sleep(Duration::from_secs(10)).await;
                    }
                }
            } else {
                tokio::time::sleep(Duration::from_secs(15)).await;
            }
        }
    });

    Ok(true)
}

#[tauri::command]
fn get_unread_counts(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> Result<UnreadCounts, String> {
    state
        .db
        .get_unread_counts(account_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn mark_all_read(
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder_role: String,
) -> Result<usize, String> {
    state
        .db
        .mark_all_read(account_id.as_deref(), &folder_role)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_draft(state: State<'_, AppState>, input: SaveDraftInput) -> Result<String, String> {
    state.db.save_draft(&input).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_draft(state: State<'_, AppState>, draft_id: String) -> Result<(), String> {
    state.db.delete_draft(&draft_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_contacts(state: State<'_, AppState>, limit: Option<i64>) -> Result<Vec<ContactItem>, String> {
    state
        .db
        .list_contacts(limit.unwrap_or(100))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_pin(state: State<'_, AppState>, message_id: String) -> Result<bool, String> {
    state.db.toggle_pin(&message_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_pinned_ids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.db.list_pinned_ids().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_snooze(
    state: State<'_, AppState>,
    message_id: String,
    until_iso: Option<String>,
) -> Result<(), String> {
    state
        .db
        .set_snooze(&message_id, until_iso.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_app_pref(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.db.get_kv(&key).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_app_pref(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state.db.set_kv(&key, &value).map_err(|e| e.to_string())
}

#[tauri::command]
fn export_folder_mbox(
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder_role: String,
) -> Result<String, String> {
    state
        .db
        .export_folder_mbox(account_id.as_deref(), &folder_role)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_remote_folders(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<String>, String> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let secret = resolve_valid_secret(&state.creds, &account).await?;
    list_remote_folders(&account, &secret)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_headers_fast(
    state: State<'_, AppState>,
    account_id: String,
    limit: Option<usize>,
) -> Result<usize, String> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let secret = resolve_valid_secret(&state.creds, &account).await?;
    let bundles = sync_inbox_headers_only(&account, &secret, limit.unwrap_or(100))
        .await
        .map_err(|e| e.to_string())?;
    let count = bundles.len();
    for bundle in bundles {
        let _ = state.db.upsert_message(&bundle.message);
    }
    Ok(count)
}

pub fn run() {
    let builder = tauri::Builder::default().setup(|app| {
        let portable_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .filter(|dir| {
                dir.join("portable.flag").exists()
                    || std::env::var("Q_EMAIL_PORTABLE").ok().as_deref() == Some("1")
            })
            .map(|dir| dir.join("data"));
        let data_dir = match portable_dir {
            Some(dir) => dir,
            None => app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir"),
        };
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("q-email.db");
        let db = MailDatabase::open(db_path).expect("failed to open sqlite db");
        app.manage(AppState {
            db: Arc::new(db),
            creds: Arc::new(CredentialStore::new(Some(data_dir.join("credentials.json")))),
            idle_watching: Arc::new(Mutex::new(HashSet::new())),
        });

        // 仅桌面端配置系统托盘菜单：打开主窗口 / 退出程序
        #[cfg(desktop)]
        {
            let show_item = MenuItem::with_id(app, "show", "打开 Q-Email", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Q-Email · 后台运行中")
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
        Ok(())
    });

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        // 桌面端关闭窗口时隐藏到系统托盘，保持后台 IMAP IDLE 推送不断线
        if let WindowEvent::CloseRequested { api, .. } = event {
            let _ = window.hide();
            api.prevent_close();
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            is_client_only,
            list_providers,
            detect_provider,
            list_accounts,
            add_account,
            delete_account,
            update_account_secret,
            update_account_profile,
            list_folders,
            list_messages,
            list_thread_messages,
            search_messages,
            get_attachment_blob,
            save_attachment_to_disk,
            open_local_path,
            read_local_file_attachment,
            open_external_url,
            sync_account,
            sync_all_history,
            send_email,
            list_outbox,
            flush_outbox,
            set_message_read,
            batch_set_read,
            toggle_message_star,
            delete_message,
            batch_delete_messages,
            list_rules,
            add_rule,
            toggle_rule,
            delete_rule,
            start_oauth_login,
            start_idle_watch,
            get_unread_counts,
            mark_all_read,
            save_draft,
            delete_draft,
            list_contacts,
            toggle_pin,
            list_pinned_ids,
            set_snooze,
            get_app_pref,
            set_app_pref,
            export_folder_mbox,
            fetch_remote_folders,
            sync_headers_fast
        ])
        .run(tauri::generate_context!())
        .expect("error while running Q-Email application");
}
