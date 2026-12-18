mod credentials;

use std::sync::Arc;

use chrono::Utc;
use credentials::CredentialStore;
use q_email_core::db::MailDatabase;
use q_email_core::mail_client::{send_smtp_email, sync_inbox, test_imap_connection};
use q_email_core::models::{
    Account, EmailMessage, Folder, NewAccountInput, ProviderPreset, SendMailRequest, SyncReport,
};
use q_email_core::oauth::{build_authorize_url, generate_pkce};
use q_email_core::providers::{builtin_providers, detect_provider_by_email};
use tauri::{Manager, State};
use uuid::Uuid;

struct AppState {
    db: Arc<MailDatabase>,
    creds: Arc<CredentialStore>,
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
        test_imap_connection(&probe, &input.secret)
            .await
            .map_err(|e| format!("IMAP 连接验证失败: {}", e))?;
    }

    let account = state
        .db
        .insert_account(&input)
        .map_err(|e| e.to_string())?;
    state.creds.save_secret(&account.id, &input.secret)?;
    Ok(account)
}

#[tauri::command]
fn delete_account(state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    state.creds.delete_secret(&account_id);
    state
        .db
        .delete_account(&account_id)
        .map_err(|e| e.to_string())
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
        .list_messages(account_id.as_deref(), &folder_role, limit.unwrap_or(100))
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
        .search_messages(&query, limit.unwrap_or(100))
        .map_err(|e| e.to_string())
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
    let secret = state.creds.get_secret(&account_id)?;
    let fetched = sync_inbox(&account, &secret, limit.unwrap_or(30))
        .await
        .map_err(|e| e.to_string())?;
    let count = fetched.len();
    for msg in fetched {
        state.db.upsert_message(&msg).map_err(|e| e.to_string())?;
    }
    let synced_at = Utc::now().to_rfc3339();
    state
        .db
        .update_last_synced(&account_id, &synced_at)
        .map_err(|e| e.to_string())?;
    Ok(SyncReport {
        account_id,
        fetched_count: count,
        synced_at,
    })
}

#[tauri::command]
async fn send_email(state: State<'_, AppState>, req: SendMailRequest) -> Result<EmailMessage, String> {
    let account = state
        .db
        .get_account(&req.account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "发件账号不存在".to_string())?;
    let secret = state.creds.get_secret(&req.account_id)?;
    send_smtp_email(&account, &secret, &req)
        .await
        .map_err(|e| e.to_string())?;

    let sent_msg = EmailMessage {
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
        has_attachments: false,
        attachments: vec![],
    };
    state
        .db
        .upsert_message(&sent_msg)
        .map_err(|e| e.to_string())?;
    Ok(sent_msg)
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
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_message_star(state: State<'_, AppState>, message_id: String) -> Result<bool, String> {
    state
        .db
        .toggle_star(&message_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_message(state: State<'_, AppState>, message_id: String) -> Result<(), String> {
    state
        .db
        .move_to_trash(&message_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn prepare_oauth_url(provider_id: String, client_id: String) -> Result<String, String> {
    let preset = builtin_providers()
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "未找到对应的服务商预设".to_string())?;
    let auth_url = preset
        .oauth_auth_url
        .ok_or_else(|| "该邮箱平台使用授权码模式，无需 OAuth2 授权".to_string())?;
    let pkce = generate_pkce();
    build_authorize_url(
        &auth_url,
        &client_id,
        "http://127.0.0.1:43821/oauth/callback",
        &preset.oauth_scopes,
        &pkce,
    )
    .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir");
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("q-email.db");
            let db = MailDatabase::open(db_path).expect("failed to open sqlite db");
            app.manage(AppState {
                db: Arc::new(db),
                creds: Arc::new(CredentialStore::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_providers,
            detect_provider,
            list_accounts,
            add_account,
            delete_account,
            list_folders,
            list_messages,
            search_messages,
            sync_account,
            send_email,
            set_message_read,
            toggle_message_star,
            delete_message,
            prepare_oauth_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Q-Email application");
}
