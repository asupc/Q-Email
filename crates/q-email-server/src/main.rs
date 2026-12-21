mod security;

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message as WsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, Request, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine;
use chrono::Utc;
use sha2::{Digest, Sha256};
use futures_util::{SinkExt, StreamExt};
use q_email_core::db::{FolderDigest, MailDatabase};
use q_email_core::mail_client::{
    get_inbox_total_count, get_sent_total_count, idle_wait_once, list_remote_folders,
    delete_remote_messages, send_smtp_email, set_imap_flags, sync_folder_by_role,
    sync_inbox_headers_only, sync_inbox_range, sync_inbox_with_attachments, sync_sent_range,
    sync_sent_with_attachments, test_imap_connection,
};
use q_email_core::models::{
    Account, AttachmentBlob, AuthMethod, ContactItem, EmailMessage, Folder, IdleNotification,
    MailRule,
    NewAccountInput, NewRuleInput, OAuthTokenSet, OutboxItem, ProviderPreset, SaveDraftInput,
    SavedAttachmentItem, SendMailRequest, SyncReport, UnreadCounts,
};
use q_email_core::oauth::{is_token_expiring_soon, refresh_access_token};
use q_email_core::providers::{builtin_providers, detect_provider_by_email};
use q_email_core::rules::apply_rules_to_message;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;
use tracing::{info, warn};
use uuid::Uuid;

use crate::security::{
    hash_password_argon2, verify_admin_password, verify_totp, CredentialCipher, LoginRateLimiter,
    TokenManager,
};

struct ServerConfig {
    bind_addr: String,
    data_dir: PathBuf,
    static_dir: PathBuf,
    admin_user: String,
    admin_password_hash: Option<String>,
    admin_password_plain: Option<String>,
    totp_secret: Option<String>,
    cors_origins: Vec<String>,
    poll_interval_secs: u64,
}

struct ServerState {
    db: Arc<MailDatabase>,
    cipher: Arc<CredentialCipher>,
    tokens: Arc<TokenManager>,
    limiter: Arc<LoginRateLimiter>,
    idle_watching: Arc<Mutex<HashSet<String>>>,
    events_tx: broadcast::Sender<String>,
    admin_user: String,
    admin_password_hash: Option<String>,
    admin_password_plain: Option<String>,
    totp_secret: Option<String>,
}

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ErrorBody>)>;

#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ErrorBody>) {
    (status, Json(ErrorBody { error: msg.into() }))
}

fn save_encrypted_secret(
    db: &MailDatabase,
    cipher: &CredentialCipher,
    account_id: &str,
    secret: &str,
) -> Result<(), String> {
    let enc = cipher.encrypt(secret)?;
    let key = format!("cred:{}", account_id);
    db.set_kv(&key, &enc).map_err(|e| e.to_string())
}

fn load_encrypted_secret(
    db: &MailDatabase,
    cipher: &CredentialCipher,
    account_id: &str,
) -> Result<String, String> {
    let key = format!("cred:{}", account_id);
    let enc = db
        .get_kv(&key)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "未找到该账号的加密凭据，请重新配置授权码/密码".to_string())?;
    cipher.decrypt(&enc)
}

async fn resolve_valid_secret(state: &ServerState, account: &Account) -> Result<String, String> {
    let raw = load_encrypted_secret(&state.db, &state.cipher, &account.id)?;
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
            save_encrypted_secret(&state.db, &state.cipher, &account.id, &serialized)?;
            return Ok(refreshed.access_token);
        }
        return Ok(token_set.access_token);
    }
    Ok(raw)
}

fn broadcast_event(tx: &broadcast::Sender<String>, event: &str, payload: serde_json::Value) {
    let envelope = serde_json::json!({
        "event": event,
        "payload": payload,
    });
    let _ = tx.send(envelope.to_string());
}

fn spawn_idle_watcher(state: Arc<ServerState>, account_id: String) {
    {
        let mut guard = state.idle_watching.lock().expect("idle mutex poisoned");
        if guard.contains(&account_id) {
            return;
        }
        guard.insert(account_id.clone());
    }
    tokio::spawn(async move {
        let mut fast_return_backoff_secs: u64 = 5;
        loop {
            let maybe_acc = state.db.get_account(&account_id).ok().flatten();
            let Some(account) = maybe_acc else {
                let mut guard = state.idle_watching.lock().expect("idle mutex poisoned");
                guard.remove(&account_id);
                break;
            };
            let started_at = std::time::Instant::now();
            match resolve_valid_secret(&state, &account).await {
                Ok(secret) => match idle_wait_once(&account, &secret, 240).await {
                    Ok(IdleNotification::NewMail { exists }) => {
                        let _ = perform_account_sync(&state, &account_id, 50).await;
                        broadcast_event(
                            &state.events_tx,
                            "mail:new-message",
                            serde_json::json!({
                                "accountId": account_id,
                                "exists": exists,
                            }),
                        );
                        // 最小冷却间隔，防止非标准 IMAP 服务器持续立即返回 EXISTS 形成热循环
                        if started_at.elapsed() < Duration::from_secs(10) {
                            tokio::time::sleep(Duration::from_secs(fast_return_backoff_secs)).await;
                            fast_return_backoff_secs = (fast_return_backoff_secs * 2).min(60);
                        } else {
                            fast_return_backoff_secs = 5;
                            tokio::time::sleep(Duration::from_secs(3)).await;
                        }
                    }
                    Ok(IdleNotification::Timeout) => {
                        if started_at.elapsed() < Duration::from_secs(10) {
                            tokio::time::sleep(Duration::from_secs(fast_return_backoff_secs)).await;
                            fast_return_backoff_secs = (fast_return_backoff_secs * 2).min(60);
                        } else {
                            fast_return_backoff_secs = 5;
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        }
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_secs(15)).await;
                    }
                },
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
            }
        }
    });
}

async fn perform_account_sync(
    state: &ServerState,
    account_id: &str,
    limit: usize,
) -> Result<SyncReport, String> {
    let account = state
        .db
        .get_account(account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "账号不存在".to_string())?;
    let secret = resolve_valid_secret(state, &account).await?;
    let rules = state.db.list_rules().unwrap_or_default();
    let bundles = sync_inbox_with_attachments(&account, &secret, limit)
        .await
        .map_err(|e| e.to_string())?;
    let mut total_count = bundles.len();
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
    }
    if let Ok(sent_bundles) = sync_sent_with_attachments(&account, &secret, limit).await {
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
        .update_last_synced(account_id, &synced_at)
        .map_err(|e| e.to_string())?;
    Ok(SyncReport {
        account_id: account_id.to_string(),
        fetched_count: total_count,
        synced_at,
    })
}

fn spawn_flag_sync(
    state: Arc<ServerState>,
    account_id: String,
    uid: i64,
    add_flags: Vec<&'static str>,
    remove_flags: Vec<&'static str>,
) {
    if uid <= 0 {
        return;
    }
    tokio::spawn(async move {
        if let Ok(Some(acc)) = state.db.get_account(&account_id) {
            if let Ok(secret) = resolve_valid_secret(&state, &acc).await {
                let _ = set_imap_flags(&acc, &secret, uid, &add_flags, &remove_flags).await;
            }
        }
    });
}

// ==================== 鉴权中间件 ====================

async fn auth_middleware(
    State(state): State<Arc<ServerState>>,
    req: Request,
    next: Next,
) -> Response {
    let header_token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string());

    let query_token = req.uri().query().and_then(|q| {
        q.split('&').find_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            if k == "token" {
                Some(v.to_string())
            } else {
                None
            }
        })
    });

    let Some(token) = header_token.or(query_token) else {
        return err_resp(StatusCode::UNAUTHORIZED, "请先登录后再访问").into_response();
    };

    if let Err(msg) = state.tokens.verify(&token) {
        return err_resp(StatusCode::UNAUTHORIZED, msg).into_response();
    }

    next.run(req).await
}

// ==================== 公开接口：健康检查与登录（无注册） ====================

async fn health(State(state): State<Arc<ServerState>>) -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "mode": "single-owner",
        "totpRequired": state.totp_secret.is_some(),
        "registrationEnabled": false,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginPayload {
    username: String,
    password: String,
    totp_code: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginResponse {
    token: String,
    expires_at: i64,
    username: String,
}

async fn login(
    State(state): State<Arc<ServerState>>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<LoginPayload>,
) -> ApiResult<LoginResponse> {
    let client_key = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "direct".to_string());

    if let Some(wait_secs) = state.limiter.check_locked(&client_key) {
        return Err(err_resp(
            StatusCode::TOO_MANY_REQUESTS,
            format!("登录失败次数过多，请 {} 秒后再试", wait_secs),
        ));
    }

    let user_ok = payload.username.trim() == state.admin_user;
    let pass_ok = verify_admin_password(
        &payload.password,
        state.admin_password_hash.as_deref(),
        state.admin_password_plain.as_deref(),
    );

    if !user_ok || !pass_ok {
        state.limiter.record_failure(&client_key);
        return Err(err_resp(StatusCode::UNAUTHORIZED, "用户名或密码错误"));
    }

    if let Some(secret) = state.totp_secret.as_deref() {
        let code = payload.totp_code.as_deref().unwrap_or("");
        if !verify_totp(secret, code) {
            state.limiter.record_failure(&client_key);
            return Err(err_resp(
                StatusCode::UNAUTHORIZED,
                "两步验证码（TOTP）错误或已过期",
            ));
        }
    }

    state.limiter.record_success(&client_key);
    let (token, expires_at) = state
        .tokens
        .issue(&state.admin_user)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(LoginResponse {
        token,
        expires_at,
        username: state.admin_user.clone(),
    }))
}

async fn auth_me(State(state): State<Arc<ServerState>>) -> impl IntoResponse {
    Json(serde_json::json!({
        "username": state.admin_user,
        "totpEnabled": state.totp_secret.is_some(),
    }))
}

// ==================== 邮箱业务接口（与 Tauri Command 1:1 对应） ====================

async fn api_list_providers() -> Json<Vec<ProviderPreset>> {
    Json(builtin_providers())
}

#[derive(Deserialize)]
struct DetectQuery {
    email: String,
}

async fn api_detect_provider(Query(q): Query<DetectQuery>) -> Json<Option<ProviderPreset>> {
    Json(detect_provider_by_email(&q.email))
}

async fn api_list_accounts(State(state): State<Arc<ServerState>>) -> ApiResult<Vec<Account>> {
    state
        .db
        .list_accounts()
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddAccountPayload {
    input: NewAccountInput,
    verify_connection: Option<bool>,
}

async fn api_add_account(
    State(state): State<Arc<ServerState>>,
    Json(payload): Json<AddAccountPayload>,
) -> ApiResult<Account> {
    let input = payload.input;
    if payload.verify_connection.unwrap_or(true) {
        let probe = Account {
            id: String::new(),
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
            created_at: String::new(),
        };
        test_imap_connection(&probe, &input.secret)
            .await
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("IMAP 连接验证失败: {}", e)))?;
    }
    let account = state
        .db
        .insert_account(&input)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Err(e) = save_encrypted_secret(&state.db, &state.cipher, &account.id, &input.secret) {
        let _ = state.db.delete_account(&account.id);
        return Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, e));
    }
    spawn_idle_watcher(state.clone(), account.id.clone());
    Ok(Json(account))
}

async fn api_delete_account(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
) -> ApiResult<bool> {
    let _ = state.db.set_kv(&format!("cred:{}", account_id), "");
    state
        .db
        .delete_account(&account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSecretPayload {
    secret: String,
    verify_connection: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAccountProfileBody {
    display_name: String,
    email: Option<String>,
    accent_color: Option<String>,
}

async fn api_update_account_profile(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
    Json(body): Json<UpdateAccountProfileBody>,
) -> ApiResult<Account> {
    let updated = state
        .db
        .update_account_profile(
            &id,
            &body.display_name,
            body.email.as_deref(),
            body.accent_color.as_deref(),
        )
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(updated))
}

async fn api_update_account_secret(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
    Json(payload): Json<UpdateSecretPayload>,
) -> ApiResult<bool> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "账号不存在"))?;
    if payload.verify_connection.unwrap_or(true) {
        test_imap_connection(&account, &payload.secret)
            .await
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("IMAP 验证失败: {}", e)))?;
    }
    save_encrypted_secret(&state.db, &state.cipher, &account_id, &payload.secret)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(true))
}

async fn api_list_folders(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
) -> ApiResult<Vec<Folder>> {
    state
        .db
        .list_folders(&account_id)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListMessagesQuery {
    account_id: Option<String>,
    folder_role: String,
    limit: Option<i64>,
    offset: Option<i64>,
    include_body: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FolderDigestQuery {
    account_id: Option<String>,
    folder_role: String,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn api_folder_digest(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<FolderDigestQuery>,
) -> ApiResult<FolderDigest> {
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    state
        .db
        .get_folder_digest(q.account_id.as_deref(), &q.folder_role, limit, offset)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_list_messages(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<ListMessagesQuery>,
) -> ApiResult<Vec<EmailMessage>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    let include_body = q.include_body.unwrap_or(true);
    state
        .db
        .list_messages_paged(
            q.account_id.as_deref(),
            &q.folder_role,
            limit,
            offset,
            include_body,
        )
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_get_message(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
) -> ApiResult<EmailMessage> {
    match state.db.get_message(&message_id) {
        Ok(Some(msg)) => Ok(Json(msg)),
        Ok(None) => Err(err_resp(StatusCode::NOT_FOUND, "邮件不存在")),
        Err(e) => Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageIdsPayload {
    message_ids: Vec<String>,
}

async fn api_get_messages_bodies(
    State(state): State<Arc<ServerState>>,
    Json(p): Json<MessageIdsPayload>,
) -> ApiResult<Vec<EmailMessage>> {
    state
        .db
        .get_messages_by_ids(&p.message_ids)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_list_thread_messages(
    State(state): State<Arc<ServerState>>,
    Path(thread_id): Path<String>,
) -> ApiResult<Vec<EmailMessage>> {
    state
        .db
        .list_thread_messages(&thread_id)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchQuery {
    q: String,
    limit: Option<i64>,
    include_body: Option<bool>,
}

async fn api_search_messages(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Vec<EmailMessage>> {
    let limit = q.limit.unwrap_or(100).clamp(1, 300);
    let include_body = q.include_body.unwrap_or(true);
    state
        .db
        .search_messages_advanced_with_options(&q.q, limit, include_body)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
struct AttachmentQuery {
    download: Option<u8>,
}

async fn api_get_attachment(
    State(state): State<Arc<ServerState>>,
    Path((message_id, filename)): Path<(String, String)>,
    Query(q): Query<AttachmentQuery>,
) -> Response {
    if q.download == Some(1) {
        match state.db.get_attachment_bytes(&message_id, &filename) {
            Ok((stored_name, bytes)) => {
                let safe_disp = format!(
                    "attachment; filename=\"{}\"",
                    stored_name.replace('"', "_")
                );
                let mut resp = Response::new(axum::body::Body::from(bytes));
                resp.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/octet-stream"),
                );
                if let Ok(val) = HeaderValue::from_str(&safe_disp) {
                    resp.headers_mut().insert(header::CONTENT_DISPOSITION, val);
                }
                resp
            }
            Err(e) => err_resp(StatusCode::NOT_FOUND, e.to_string()).into_response(),
        }
    } else {
        match state.db.get_attachment_blob(&message_id, &filename) {
            Ok(blob) => Json::<AttachmentBlob>(blob).into_response(),
            Err(e) => err_resp(StatusCode::NOT_FOUND, e.to_string()).into_response(),
        }
    }
}

#[derive(Deserialize)]
struct SyncQuery {
    limit: Option<usize>,
}

async fn api_sync_account(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
    Query(q): Query<SyncQuery>,
) -> ApiResult<SyncReport> {
    perform_account_sync(&state, &account_id, q.limit.unwrap_or(50))
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncAllQuery {
    batch_size: Option<usize>,
}

async fn api_sync_all_history(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
    Query(q): Query<SyncAllQuery>,
) -> ApiResult<SyncReport> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "账号不存在"))?;
    let secret = resolve_valid_secret(&state, &account)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let rules = state.db.list_rules().unwrap_or_default();
    let total = get_inbox_total_count(&account, &secret)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e.to_string()))?;

    let step = q.batch_size.unwrap_or(50).clamp(10, 200);
    let mut fetched_total = 0usize;

    if total > 0 {
        let mut end = total;
        while end >= 1 {
            let start = end.saturating_sub(step).saturating_add(1).max(1);
            let bundles = sync_inbox_range(&account, &secret, start, end)
                .await
                .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e.to_string()))?;
            for mut bundle in bundles {
                let _ = apply_rules_to_message(&mut bundle.message, &rules);
                if let Ok(msg_id) = state.db.upsert_message(&bundle.message) {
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
            }
            broadcast_event(
                &state.events_tx,
                "mail:sync-progress",
                serde_json::json!({
                    "accountId": account_id,
                    "fetched": fetched_total,
                    "total": total,
                    "done": start == 1,
                }),
            );
            if start == 1 {
                break;
            }
            end = start - 1;
        }
    }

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
    let _ = state.db.update_last_synced(&account_id, &synced_at);
    Ok(Json(SyncReport {
        account_id,
        fetched_count: fetched_total,
        synced_at,
    }))
}

async fn api_sync_headers_fast(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
    Query(q): Query<SyncQuery>,
) -> ApiResult<usize> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "账号不存在"))?;
    let secret = resolve_valid_secret(&state, &account)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let bundles = sync_inbox_headers_only(&account, &secret, q.limit.unwrap_or(100))
        .await
        .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let count = bundles.len();
    for bundle in bundles {
        let _ = state.db.upsert_message(&bundle.message);
    }
    Ok(Json(count))
}

async fn api_fetch_remote_folders(
    State(state): State<Arc<ServerState>>,
    Path(account_id): Path<String>,
) -> ApiResult<Vec<String>> {
    let account = state
        .db
        .get_account(&account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "账号不存在"))?;
    let secret = resolve_valid_secret(&state, &account)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    list_remote_folders(&account, &secret)
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e.to_string()))
}

async fn api_send_email(
    State(state): State<Arc<ServerState>>,
    Json(req): Json<SendMailRequest>,
) -> ApiResult<EmailMessage> {
    let account = state
        .db
        .get_account(&req.account_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "发件账号不存在"))?;
    let secret = resolve_valid_secret(&state, &account)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    if let Err(err) = send_smtp_email(&account, &secret, &req).await {
        let err_text = err.to_string();
        let _ = state.db.enqueue_outbox(&req, Some(&err_text));
        return Err(err_resp(
            StatusCode::BAD_GATEWAY,
            format!("发送失败，已自动加入发件重试队列: {}", err_text),
        ));
    }

    let now = Utc::now();
    let msg_id = Uuid::new_v4().to_string();
    let sent_msg = EmailMessage {
        id: msg_id.clone(),
        account_id: account.id.clone(),
        folder_role: "sent".into(),
        uid: now.timestamp_millis(),
        message_id_header: None,
        thread_id: format!("sent:{}", msg_id),
        subject: req.subject.clone(),
        from_name: account.display_name.clone(),
        from_email: account.email.clone(),
        to_recipients: req.to.join(", "),
        cc_recipients: req.cc.join(", "),
        snippet: req.body_text.chars().take(120).collect(),
        body_text: req.body_text.clone(),
        body_html: req.body_html.clone(),
        date_iso: now.to_rfc3339(),
        is_read: true,
        is_starred: false,
        has_attachments: !req.attachments.is_empty(),
        attachments: req
            .attachments
            .iter()
            .map(|a| q_email_core::models::AttachmentMeta {
                filename: a.filename.clone(),
                content_type: a.content_type.clone(),
                size_bytes: (a.data_base64.len() * 3) / 4,
            })
            .collect(),
    };
    state
        .db
        .upsert_message(&sent_msg)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(sent_msg))
}

async fn api_list_outbox(State(state): State<Arc<ServerState>>) -> ApiResult<Vec<OutboxItem>> {
    state
        .db
        .list_outbox()
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_flush_outbox(State(state): State<Arc<ServerState>>) -> ApiResult<usize> {
    let items = state
        .db
        .list_outbox()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut sent_ok = 0usize;
    for item in items {
        let Ok(Some(account)) = state.db.get_account(&item.account_id) else {
            let _ = state.db.record_outbox_retry(&item.id, "账号已被删除");
            continue;
        };
        let Ok(secret) = resolve_valid_secret(&state, &account).await else {
            let _ = state.db.record_outbox_retry(&item.id, "凭据不可用");
            continue;
        };
        if let Ok(()) = send_smtp_email(&account, &secret, &item.request).await {
            let _ = state.db.delete_outbox_item(&item.id);
            sent_ok += 1;
        } else {
            let _ = state.db.record_outbox_retry(&item.id, "重试发送失败");
        }
    }
    Ok(Json(sent_ok))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadPayload {
    is_read: bool,
}

async fn api_set_read(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
    Json(p): Json<ReadPayload>,
) -> ApiResult<bool> {
    state
        .db
        .set_read(&message_id, p.is_read)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Ok(Some(msg)) = state.db.get_message(&message_id) {
        if msg.folder_role == "inbox" {
            let (add, rem) = if p.is_read {
                (vec!["\\Seen"], vec![])
            } else {
                (vec![], vec!["\\Seen"])
            };
            spawn_flag_sync(state, msg.account_id, msg.uid, add, rem);
        }
    }
    Ok(Json(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchReadPayload {
    message_ids: Vec<String>,
    is_read: bool,
}

async fn api_batch_read(
    State(state): State<Arc<ServerState>>,
    Json(p): Json<BatchReadPayload>,
) -> ApiResult<usize> {
    let n = state
        .db
        .batch_set_read(&p.message_ids, p.is_read)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    for id in p.message_ids {
        if let Ok(Some(msg)) = state.db.get_message(&id) {
            if msg.folder_role == "inbox" {
                let (add, rem) = if p.is_read {
                    (vec!["\\Seen"], vec![])
                } else {
                    (vec![], vec!["\\Seen"])
                };
                spawn_flag_sync(state.clone(), msg.account_id, msg.uid, add, rem);
            }
        }
    }
    Ok(Json(n))
}

async fn api_toggle_star(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
) -> ApiResult<bool> {
    let next = state
        .db
        .toggle_star(&message_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Ok(Some(msg)) = state.db.get_message(&message_id) {
        if msg.folder_role == "inbox" {
            let (add, rem) = if next {
                (vec!["\\Flagged"], vec![])
            } else {
                (vec![], vec!["\\Flagged"])
            };
            spawn_flag_sync(state, msg.account_id, msg.uid, add, rem);
        }
    }
    Ok(Json(next))
}

async fn sync_remote_delete_by_account(
    state: &Arc<ServerState>,
    grouped: std::collections::HashMap<String, Vec<(String, i64)>>,
) {
    for (account_id, items) in grouped {
        if let Ok(Some(acc)) = state.db.get_account(&account_id) {
            if let Ok(secret) = resolve_valid_secret(state, &acc).await {
                let res = tokio::time::timeout(
                    Duration::from_secs(15),
                    delete_remote_messages(&acc, &secret, &items),
                )
                .await;
                match res {
                    Ok(Ok(_)) => {}
                    Ok(Err(e)) => {
                        tracing::warn!(
                            account = %acc.email,
                            count = items.len(),
                            error = %e,
                            "IMAP remote delete failed; server DB record and tombstone recorded"
                        );
                    }
                    Err(_) => {
                        tracing::warn!(
                            account = %acc.email,
                            count = items.len(),
                            "IMAP remote delete timed out; server DB record and tombstone recorded"
                        );
                    }
                }
            }
        }
    }
}

async fn api_delete_message(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
) -> ApiResult<bool> {
    let maybe_msg = state.db.get_message(&message_id).ok().flatten();
    state
        .db
        .delete_message_permanently(&message_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Some(msg) = maybe_msg {
        if msg.uid > 0 {
            let mut grouped: std::collections::HashMap<String, Vec<(String, i64)>> =
                std::collections::HashMap::new();
            grouped
                .entry(msg.account_id)
                .or_default()
                .push((msg.folder_role, msg.uid));
            let bg_state = state.clone();
            tokio::spawn(async move {
                sync_remote_delete_by_account(&bg_state, grouped).await;
            });
        }
    }
    Ok(Json(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchDeletePayload {
    message_ids: Vec<String>,
}

async fn api_batch_delete(
    State(state): State<Arc<ServerState>>,
    Json(p): Json<BatchDeletePayload>,
) -> ApiResult<usize> {
    let mut grouped: std::collections::HashMap<String, Vec<(String, i64)>> =
        std::collections::HashMap::new();
    for id in &p.message_ids {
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
        .batch_delete_messages_permanently(&p.message_ids)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if !grouped.is_empty() {
        let bg_state = state.clone();
        tokio::spawn(async move {
            sync_remote_delete_by_account(&bg_state, grouped).await;
        });
    }
    Ok(Json(deleted))
}

async fn api_toggle_pin(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
) -> ApiResult<bool> {
    state
        .db
        .toggle_pin(&message_id)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnoozePayload {
    until_iso: Option<String>,
}

async fn api_set_snooze(
    State(state): State<Arc<ServerState>>,
    Path(message_id): Path<String>,
    Json(p): Json<SnoozePayload>,
) -> ApiResult<bool> {
    state
        .db
        .set_snooze(&message_id, p.until_iso.as_deref())
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkAllReadPayload {
    account_id: Option<String>,
    folder_role: String,
}

async fn api_mark_all_read(
    State(state): State<Arc<ServerState>>,
    Json(p): Json<MarkAllReadPayload>,
) -> ApiResult<usize> {
    state
        .db
        .mark_all_read(p.account_id.as_deref(), &p.folder_role)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountOptionalQuery {
    account_id: Option<String>,
}

async fn api_unread_counts(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<AccountOptionalQuery>,
) -> ApiResult<UnreadCounts> {
    state
        .db
        .get_unread_counts(q.account_id.as_deref())
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_list_pinned(State(state): State<Arc<ServerState>>) -> ApiResult<Vec<String>> {
    state
        .db
        .list_pinned_ids()
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
struct LimitQuery {
    limit: Option<i64>,
}

async fn api_list_contacts(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<LimitQuery>,
) -> ApiResult<Vec<ContactItem>> {
    state
        .db
        .list_contacts(q.limit.unwrap_or(200))
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_save_draft(
    State(state): State<Arc<ServerState>>,
    Json(input): Json<SaveDraftInput>,
) -> ApiResult<String> {
    state
        .db
        .save_draft(&input)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_delete_draft(
    State(state): State<Arc<ServerState>>,
    Path(draft_id): Path<String>,
) -> ApiResult<bool> {
    state
        .db
        .delete_draft(&draft_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportMboxQuery {
    account_id: Option<String>,
    folder_role: String,
}

async fn api_export_mbox(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<ExportMboxQuery>,
) -> ApiResult<String> {
    state
        .db
        .export_folder_mbox(q.account_id.as_deref(), &q.folder_role)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_list_rules(State(state): State<Arc<ServerState>>) -> ApiResult<Vec<MailRule>> {
    state
        .db
        .list_rules()
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_add_rule(
    State(state): State<Arc<ServerState>>,
    Json(input): Json<NewRuleInput>,
) -> ApiResult<MailRule> {
    state
        .db
        .insert_rule(&input)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn api_toggle_rule(
    State(state): State<Arc<ServerState>>,
    Path(rule_id): Path<String>,
) -> ApiResult<bool> {
    let next = state
        .db
        .toggle_rule(&rule_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(next))
}

async fn api_delete_rule(
    State(state): State<Arc<ServerState>>,
    Path(rule_id): Path<String>,
) -> ApiResult<bool> {
    state
        .db
        .delete_rule(&rule_id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(true))
}

async fn api_get_pref(
    State(state): State<Arc<ServerState>>,
    Path(key): Path<String>,
) -> ApiResult<Option<String>> {
    // 禁止通过通用 prefs 接口读取服务端加密凭据命名空间
    if key.starts_with("cred:") {
        return Err(err_resp(StatusCode::FORBIDDEN, "禁止访问受保护命名空间"));
    }
    state
        .db
        .get_kv(&key)
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize)]
struct PrefPayload {
    value: String,
}

async fn api_set_pref(
    State(state): State<Arc<ServerState>>,
    Path(key): Path<String>,
    Json(p): Json<PrefPayload>,
) -> ApiResult<bool> {
    if key.starts_with("cred:") {
        return Err(err_resp(StatusCode::FORBIDDEN, "禁止写入受保护命名空间"));
    }
    state
        .db
        .set_kv(&key, &p.value)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(true))
}


#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedAttachmentQuery {
    q: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveVaultAttachmentBody {
    filename: String,
    content_type: Option<String>,
    data_base64: Option<String>,
    source_message_id: Option<String>,
    source_subject: Option<String>,
    source_from: Option<String>,
    note: Option<String>,
}

fn sanitize_vault_filename(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches('.').trim();
    if trimmed.is_empty() {
        "attachment.bin".to_string()
    } else {
        trimmed.chars().take(180).collect()
    }
}

async fn api_list_saved_attachments(
    State(state): State<Arc<ServerState>>,
    Query(q): Query<SavedAttachmentQuery>,
) -> ApiResult<Vec<SavedAttachmentItem>> {
    let items = state
        .db
        .list_vault_attachments(q.q.as_deref(), q.limit.unwrap_or(200))
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(items))
}

async fn api_save_vault_attachment(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<SaveVaultAttachmentBody>,
) -> ApiResult<SavedAttachmentItem> {
    let safe_name = sanitize_vault_filename(&body.filename);
    let (bytes, content_type) = if let Some(b64) = body.data_base64.as_deref().filter(|s| !s.trim().is_empty()) {
        let decoded = B64_STANDARD
            .decode(b64.trim())
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("附件 Base64 解码失败: {}", e)))?;
        let ct = body
            .content_type
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "application/octet-stream".to_string());
        (decoded, ct)
    } else if let Some(msg_id) = body.source_message_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let blob = state
            .db
            .get_attachment_blob(msg_id, &body.filename)
            .map_err(|e| err_resp(StatusCode::NOT_FOUND, format!("未找到源邮件附件: {}", e)))?;
        let decoded = B64_STANDARD
            .decode(blob.data_base64.trim())
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("源附件解码失败: {}", e)))?;
        (decoded, blob.content_type)
    } else {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "请提供附件内容 (dataBase64) 或源邮件 ID (sourceMessageId)",
        ));
    };

    if bytes.len() > 30 * 1024 * 1024 {
        return Err(err_resp(
            StatusCode::PAYLOAD_TOO_LARGE,
            "单个归档附件大小不能超过 30MB",
        ));
    }

    let digest = Sha256::digest(&bytes);
    let sha256_hex: String = digest.iter().map(|b| format!("{:02x}", b)).collect();

    let saved = state
        .db
        .save_vault_attachment(
            &safe_name,
            &content_type,
            &bytes,
            &sha256_hex,
            body.source_message_id.as_deref(),
            body.source_subject.as_deref(),
            body.source_from.as_deref(),
            body.note.as_deref().unwrap_or(""),
        )
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(saved))
}

async fn api_download_saved_attachment(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> ApiResult<AttachmentBlob> {
    let blob = state
        .db
        .get_vault_attachment_blob(&id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "已保存的附件不存在"))?;
    Ok(Json(blob))
}

async fn api_delete_saved_attachment(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> ApiResult<serde_json::Value> {
    let deleted = state
        .db
        .delete_vault_attachment(&id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if !deleted {
        return Err(err_resp(StatusCode::NOT_FOUND, "附件不存在或已被删除"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn api_ws(
    State(state): State<Arc<ServerState>>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_connection(socket, state))
}

async fn handle_ws_connection(socket: WebSocket, state: Arc<ServerState>) {
    let mut rx = state.events_tx.subscribe();
    let (mut sender, mut receiver) = socket.split();

    let send_task = tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if sender.send(WsMessage::Text(msg)).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(_)) = receiver.next().await {}
    send_task.abort();
}

fn load_config() -> Result<ServerConfig, String> {
    let bind_addr =
        std::env::var("Q_EMAIL_BIND").unwrap_or_else(|_| "0.0.0.0:8787".to_string());
    let data_dir = PathBuf::from(
        std::env::var("Q_EMAIL_DATA_DIR").unwrap_or_else(|_| "./data".to_string()),
    );
    let static_dir = PathBuf::from(
        std::env::var("Q_EMAIL_STATIC_DIR").unwrap_or_else(|_| "./dist".to_string()),
    );
    let admin_user =
        std::env::var("Q_EMAIL_ADMIN_USER").unwrap_or_else(|_| "admin".to_string());
    let admin_password_hash = std::env::var("Q_EMAIL_ADMIN_PASSWORD_HASH")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let admin_password_plain = std::env::var("Q_EMAIL_ADMIN_PASSWORD")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let totp_secret = std::env::var("Q_EMAIL_TOTP_SECRET")
        .ok()
        .filter(|s| !s.trim().is_empty());

    if admin_password_hash.is_none() && admin_password_plain.is_none() {
        return Err(
            "安全拒绝启动：必须设置 Q_EMAIL_ADMIN_PASSWORD_HASH（推荐）或 Q_EMAIL_ADMIN_PASSWORD"
                .to_string(),
        );
    }

    let cors_origins = std::env::var("Q_EMAIL_CORS_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let poll_interval_secs = std::env::var("Q_EMAIL_POLL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(300);

    Ok(ServerConfig {
        bind_addr,
        data_dir,
        static_dir,
        admin_user,
        admin_password_hash,
        admin_password_plain,
        totp_secret,
        cors_origins,
        poll_interval_secs,
    })
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("--hash-password") {
        let Some(plain) = args.get(2) else {
            eprintln!("用法: q-email-server --hash-password <你的强密码>");
            std::process::exit(1);
        };
        match hash_password_argon2(plain) {
            Ok(h) => {
                println!("{}", h);
                return;
            }
            Err(e) => {
                eprintln!("{}", e);
                std::process::exit(1);
            }
        }
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "q_email_server=info,tower_http=info".into()),
        )
        .init();

    let cfg = match load_config() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{}", e);
            std::process::exit(1);
        }
    };

    let master_key = match std::env::var("Q_EMAIL_MASTER_KEY") {
        Ok(v) if v.trim().len() >= 16 => v,
        _ => {
            eprintln!("安全拒绝启动：必须设置长度不少于 16 字符的 Q_EMAIL_MASTER_KEY（用于 AES-256-GCM 加密邮箱凭据）");
            std::process::exit(1);
        }
    };
    let jwt_secret = std::env::var("Q_EMAIL_JWT_SECRET")
        .ok()
        .filter(|s| s.trim().len() >= 16)
        .unwrap_or_else(|| format!("jwt-derived:{}", master_key));
    let token_ttl_hours = std::env::var("Q_EMAIL_TOKEN_TTL_HOURS")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(168);

    std::fs::create_dir_all(&cfg.data_dir).expect("创建数据目录失败");
    let db = MailDatabase::open(cfg.data_dir.join("q-email.db")).expect("打开 SQLite 失败");
    let (events_tx, _) = broadcast::channel::<String>(256);

    let state = Arc::new(ServerState {
        db: Arc::new(db),
        cipher: Arc::new(CredentialCipher::from_master_secret(&master_key)),
        tokens: Arc::new(TokenManager::from_secret(&jwt_secret, token_ttl_hours)),
        limiter: Arc::new(LoginRateLimiter::new()),
        idle_watching: Arc::new(Mutex::new(HashSet::new())),
        events_tx,
        admin_user: cfg.admin_user.clone(),
        admin_password_hash: cfg.admin_password_hash.clone(),
        admin_password_plain: cfg.admin_password_plain.clone(),
        totp_secret: cfg.totp_secret.clone(),
    });

    if cfg.admin_password_hash.is_none() {
        warn!("当前使用明文 Q_EMAIL_ADMIN_PASSWORD，生产环境强烈建议改用 `--hash-password` 生成的 Q_EMAIL_ADMIN_PASSWORD_HASH");
    }

    // 启动所有已绑定账号的后台 IMAP IDLE 监听
    if let Ok(accounts) = state.db.list_accounts() {
        for acc in accounts {
            spawn_idle_watcher(state.clone(), acc.id);
        }
    }

    // 后台定时同步兜底（适配不支持 IDLE 的邮箱）
    if cfg.poll_interval_secs > 0 {
        let poll_state = state.clone();
        let interval = cfg.poll_interval_secs;
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(interval)).await;
                if let Ok(accounts) = poll_state.db.list_accounts() {
                    for acc in accounts {
                        let _ = perform_account_sync(&poll_state, &acc.id, 50).await;
                    }
                }
            }
        });
    }

    let protected_api = Router::new()
        .route("/auth/me", get(auth_me))
        .route("/providers", get(api_list_providers))
        .route("/providers/detect", get(api_detect_provider))
        .route("/accounts", get(api_list_accounts).post(api_add_account))
        .route("/accounts/:id", delete(api_delete_account))
        .route("/accounts/:id/secret", put(api_update_account_secret))
        .route("/accounts/:id/profile", put(api_update_account_profile))
        .route("/accounts/:id/folders", get(api_list_folders))
        .route("/accounts/:id/sync", post(api_sync_account))
        .route("/accounts/:id/sync-all", post(api_sync_all_history))
        .route("/accounts/:id/sync-headers", post(api_sync_headers_fast))
        .route("/accounts/:id/remote-folders", get(api_fetch_remote_folders))
        .route("/messages", get(api_list_messages))
        .route("/messages/digest", get(api_folder_digest))
        .route("/messages/bodies", post(api_get_messages_bodies))
        .route("/messages/search", get(api_search_messages))
        .route("/messages/batch-read", post(api_batch_read))
        .route("/messages/batch-delete", post(api_batch_delete))
        .route("/messages/mark-all-read", post(api_mark_all_read))
        .route("/messages/:id/read", post(api_set_read))
        .route("/messages/:id/star", post(api_toggle_star))
        .route("/messages/:id/pin", post(api_toggle_pin))
        .route("/messages/:id/snooze", post(api_set_snooze))
        .route("/messages/:id", get(api_get_message).delete(api_delete_message))
        .route(
            "/messages/:id/attachments/:filename",
            get(api_get_attachment),
        )
        .route(
            "/attachments/saved",
            get(api_list_saved_attachments).post(api_save_vault_attachment),
        )
        .route(
            "/attachments/saved/:id/download",
            get(api_download_saved_attachment),
        )
        .route(
            "/attachments/saved/:id",
            delete(api_delete_saved_attachment),
        )
        .route("/threads/:thread_id", get(api_list_thread_messages))
        .route("/send", post(api_send_email))
        .route("/outbox", get(api_list_outbox))
        .route("/outbox/flush", post(api_flush_outbox))
        .route("/drafts", post(api_save_draft))
        .route("/drafts/:id", delete(api_delete_draft))
        .route("/counts/unread", get(api_unread_counts))
        .route("/pins", get(api_list_pinned))
        .route("/contacts", get(api_list_contacts))
        .route("/export/mbox", get(api_export_mbox))
        .route("/rules", get(api_list_rules).post(api_add_rule))
        .route("/rules/:id/toggle", post(api_toggle_rule))
        .route("/rules/:id", delete(api_delete_rule))
        .route("/prefs/:key", get(api_get_pref).put(api_set_pref))
        .route("/ws", get(api_ws))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ));

    let api_router = Router::new()
        .route("/health", get(health))
        .route("/auth/login", post(login))
        .merge(protected_api);

    let mut cors = CorsLayer::new()
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);

    if cfg.cors_origins.is_empty() {
        cors = cors.allow_origin(Any);
    } else {
        let origins: Vec<HeaderValue> = cfg
            .cors_origins
            .iter()
            .filter_map(|o| HeaderValue::from_str(o).ok())
            .collect();
        cors = cors.allow_origin(origins);
    }

    let index_file = cfg.static_dir.join("index.html");
    let static_service = ServeDir::new(&cfg.static_dir).not_found_service(ServeFile::new(index_file));

    let app = Router::new()
        .nest("/api/v1", api_router)
        .fallback_service(static_service)
        .layer(tower_http::compression::CompressionLayer::new())
        .layer(RequestBodyLimitLayer::new(40 * 1024 * 1024))
        .layer(cors)
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .with_state(state);

    let addr: SocketAddr = cfg.bind_addr.parse().expect("无效的 Q_EMAIL_BIND 地址");
    info!(
        "Q-Email Server (single-owner, no registration) listening on http://{}",
        addr
    );
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("端口绑定失败");
    axum::serve(listener, app).await.expect("服务端运行异常");
}
