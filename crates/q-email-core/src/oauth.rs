use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::models::OAuthTokenSet;
use crate::{MailError, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PkceChallenge {
    pub code_verifier: String,
    pub code_challenge: String,
    pub state: String,
}

#[derive(Debug, Deserialize)]
struct RawTokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    token_type: Option<String>,
    expires_in: Option<i64>,
    scope: Option<String>,
}

/// 生成符合 RFC 7636 规范的 OAuth 2.0 PKCE 验证码与 S256 摘要
pub fn generate_pkce() -> PkceChallenge {
    let mut verifier_bytes = [0u8; 32];
    let mut state_bytes = [0u8; 16];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut verifier_bytes);
    rng.fill_bytes(&mut state_bytes);

    let code_verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
    let digest = Sha256::digest(code_verifier.as_bytes());
    let code_challenge = URL_SAFE_NO_PAD.encode(digest);
    let state = URL_SAFE_NO_PAD.encode(state_bytes);

    PkceChallenge {
        code_verifier,
        code_challenge,
        state,
    }
}

/// 构造标准 SASL XOAUTH2 认证串（适用于 Microsoft Outlook/365 与 Gmail）
pub fn build_xoauth2_token(email: &str, access_token: &str) -> String {
    let raw = format!("user={}\x01auth=Bearer {}\x01\x01", email, access_token);
    STANDARD.encode(raw.as_bytes())
}

/// 判断 OAuth2 Access Token 是否已过期或将在 120 秒内过期
pub fn is_token_expiring_soon(token: &OAuthTokenSet) -> bool {
    Utc::now().timestamp() + 120 >= token.expires_at_unix
}

/// 构造带 PKCE 参数的浏览器 OAuth2 授权 URL
pub fn build_authorize_url(
    auth_endpoint: &str,
    client_id: &str,
    redirect_uri: &str,
    scopes: &[String],
    pkce: &PkceChallenge,
) -> Result<String> {
    let mut url = Url::parse(auth_endpoint)
        .map_err(|e| MailError::OAuth(format!("无效的授权地址: {}", e)))?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", &scopes.join(" "))
        .append_pair("state", &pkce.state)
        .append_pair("code_challenge", &pkce.code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");
    Ok(url.to_string())
}

/// 启动临时本地 Loopback HTTP 服务（127.0.0.1:0）监听系统浏览器回传的 OAuth2 Authorization Code
pub async fn bind_loopback_listener() -> Result<(TcpListener, String)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{}/oauth/callback", port);
    Ok((listener, redirect_uri))
}

/// 等待单次 OAuth2 回调并提取 code 与 state
pub async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String> {
    let (mut stream, _) = listener.accept().await?;
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).await?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");
    let parsed = Url::parse(&format!("http://127.0.0.1{}", path))
        .map_err(|e| MailError::OAuth(format!("回调 URL 解析失败: {}", e)))?;

    let mut code = None;
    let mut state = None;
    let mut error = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }

    let html = if error.is_some() || code.is_none() {
        "<html><meta charset='utf-8'><body style='font-family:sans-serif;padding:40px'><h2>授权未完成</h2><p>请返回 Q-Email 重试。</p></body></html>"
    } else {
        "<html><meta charset='utf-8'><body style='font-family:sans-serif;padding:40px'><h2>授权成功</h2><p>您现在可以关闭此浏览器标签页并返回 Q-Email。</p></body></html>"
    };
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes()).await;

    if let Some(err) = error {
        return Err(MailError::OAuth(format!("授权被拒绝: {}", err)));
    }
    if state.as_deref() != Some(expected_state) {
        return Err(MailError::OAuth("OAuth2 state 校验失败".into()));
    }
    code.ok_or_else(|| MailError::OAuth("回调中缺少 authorization code".into()))
}

/// 用 Authorization Code + PKCE code_verifier 向厂商令牌端点换取 Access Token 与 Refresh Token
pub async fn exchange_code_for_token(
    token_endpoint: &str,
    client_id: &str,
    client_secret: Option<&str>,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<OAuthTokenSet> {
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", code_verifier),
    ];
    if let Some(sec) = client_secret.filter(|s| !s.trim().is_empty()) {
        form.push(("client_secret", sec));
    }

    let client = reqwest::Client::new();
    let resp = client
        .post(token_endpoint)
        .form(&form)
        .send()
        .await
        .map_err(|e| MailError::OAuth(format!("令牌交换网络请求失败: {}", e)))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(MailError::OAuth(format!(
            "令牌交换被拒绝 ({}): {}",
            status, body
        )));
    }

    let raw: RawTokenResponse = resp
        .json()
        .await
        .map_err(|e| MailError::OAuth(format!("令牌响应 JSON 解析失败: {}", e)))?;
    Ok(into_token_set(raw, client_id, None))
}

/// 使用 Refresh Token 静默刷新过期的 Access Token
pub async fn refresh_access_token(
    token_endpoint: &str,
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
) -> Result<OAuthTokenSet> {
    let mut form = vec![
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
    ];
    if let Some(sec) = client_secret.filter(|s| !s.trim().is_empty()) {
        form.push(("client_secret", sec));
    }

    let client = reqwest::Client::new();
    let resp = client
        .post(token_endpoint)
        .form(&form)
        .send()
        .await
        .map_err(|e| MailError::OAuth(format!("静默刷新令牌网络失败: {}", e)))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(MailError::OAuth(format!(
            "静默刷新令牌失败 ({}): {}",
            status, body
        )));
    }

    let raw: RawTokenResponse = resp
        .json()
        .await
        .map_err(|e| MailError::OAuth(format!("刷新响应 JSON 解析失败: {}", e)))?;
    Ok(into_token_set(raw, client_id, Some(refresh_token.to_string())))
}

fn into_token_set(
    raw: RawTokenResponse,
    client_id: &str,
    fallback_refresh: Option<String>,
) -> OAuthTokenSet {
    let expires_in = raw.expires_in.unwrap_or(3600);
    OAuthTokenSet {
        access_token: raw.access_token,
        refresh_token: raw.refresh_token.or(fallback_refresh),
        token_type: raw.token_type.unwrap_or_else(|| "Bearer".into()),
        expires_at_unix: Utc::now().timestamp() + expires_in,
        scope: raw.scope,
        client_id: client_id.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_pkce_and_xoauth2() {
        let pkce = generate_pkce();
        assert!(pkce.code_verifier.len() >= 43);
        assert!(!pkce.code_challenge.is_empty());

        let token = build_xoauth2_token("user@outlook.com", "eyJhbGciOi...");
        let decoded = String::from_utf8(STANDARD.decode(token).unwrap()).unwrap();
        assert_eq!(
            decoded,
            "user=user@outlook.com\x01auth=Bearer eyJhbGciOi...\x01\x01"
        );
    }

    #[test]
    fn detects_token_expiry_window() {
        let expired = OAuthTokenSet {
            access_token: "a".into(),
            refresh_token: Some("r".into()),
            token_type: "Bearer".into(),
            expires_at_unix: Utc::now().timestamp() + 60,
            scope: None,
            client_id: "cid".into(),
        };
        assert!(is_token_expiring_soon(&expired));

        let fresh = OAuthTokenSet {
            expires_at_unix: Utc::now().timestamp() + 3600,
            ..expired
        };
        assert!(!is_token_expiring_soon(&fresh));
    }
}
