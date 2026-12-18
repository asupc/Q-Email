use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;
type HmacSha1 = Hmac<Sha1>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionClaims {
    pub sub: String,
    pub iat: i64,
    pub exp: i64,
    pub jti: String,
}

/// 生成 Argon2id 密码哈希（供 CLI `--hash-password` 使用）
pub fn hash_password_argon2(plain: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(plain.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("Argon2 哈希失败: {}", e))
}

/// 校验管理员密码（优先 Argon2id 哈希，未配置哈希时采用常量时间比对明文）
pub fn verify_admin_password(
    input: &str,
    expected_hash: Option<&str>,
    expected_plain: Option<&str>,
) -> bool {
    if let Some(hash_str) = expected_hash {
        if let Ok(parsed) = PasswordHash::new(hash_str) {
            return Argon2::default()
                .verify_password(input.as_bytes(), &parsed)
                .is_ok();
        }
        return false;
    }
    if let Some(plain) = expected_plain {
        let a = Sha256::digest(input.as_bytes());
        let b = Sha256::digest(plain.as_bytes());
        return bool::from(a.ct_eq(&b));
    }
    false
}

/// 解码 Base32 密钥（用于 RFC 6238 TOTP 2FA）
fn decode_base32(secret: &str) -> Option<Vec<u8>> {
    let cleaned: String = secret
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '=')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let mut buffer: u32 = 0;
    let mut bits_left: u8 = 0;
    let mut out = Vec::with_capacity(cleaned.len() * 5 / 8);
    for ch in cleaned.chars() {
        let val = match ch {
            'A'..='Z' => (ch as u8) - b'A',
            '2'..='7' => (ch as u8) - b'2' + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | (val as u32);
        bits_left += 5;
        if bits_left >= 8 {
            bits_left -= 8;
            out.push(((buffer >> bits_left) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn totp_code_at(secret_bytes: &[u8], counter: u64) -> Option<String> {
    let mut mac = <HmacSha1 as Mac>::new_from_slice(secret_bytes).ok()?;
    mac.update(&counter.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = (hash[19] & 0x0f) as usize;
    let binary = (((hash[offset] & 0x7f) as u32) << 24)
        | ((hash[offset + 1] as u32) << 16)
        | ((hash[offset + 2] as u32) << 8)
        | (hash[offset + 3] as u32);
    Some(format!("{:06}", binary % 1_000_000))
}

/// 校验 6 位 TOTP 动态口令（允许 ±30 秒时钟偏移）
pub fn verify_totp(secret_base32: &str, code: &str) -> bool {
    let trimmed = code.trim();
    if trimmed.len() != 6 || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let Some(secret_bytes) = decode_base32(secret_base32) else {
        return false;
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let step = now / 30;
    for delta in [-1i64, 0, 1] {
        let c = (step as i64 + delta).max(0) as u64;
        if let Some(expected) = totp_code_at(&secret_bytes, c) {
            if bool::from(expected.as_bytes().ct_eq(trimmed.as_bytes())) {
                return true;
            }
        }
    }
    false
}

/// 基于 AES-256-GCM 的服务端邮箱凭据加解密器
pub struct CredentialCipher {
    key: [u8; 32],
}

impl CredentialCipher {
    pub fn from_master_secret(secret: &str) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"q-email-server-cred-key-v1:");
        hasher.update(secret.as_bytes());
        let digest = hasher.finalize();
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        Self { key }
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String, String> {
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| format!("初始化 AES-256-GCM 失败: {}", e))?;
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| format!("加密凭据失败: {}", e))?;
        let mut combined = Vec::with_capacity(12 + ciphertext.len());
        combined.extend_from_slice(&nonce_bytes);
        combined.extend_from_slice(&ciphertext);
        Ok(format!("v1:{}", STANDARD.encode(combined)))
    }

    pub fn decrypt(&self, encoded: &str) -> Result<String, String> {
        let payload = encoded
            .strip_prefix("v1:")
            .ok_or_else(|| "未知的密文格式".to_string())?;
        let combined = STANDARD
            .decode(payload)
            .map_err(|e| format!("密文 Base64 解码失败: {}", e))?;
        if combined.len() <= 12 {
            return Err("密文长度异常".to_string());
        }
        let (nonce_bytes, ciphertext) = combined.split_at(12);
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| format!("初始化 AES-256-GCM 失败: {}", e))?;
        let plaintext = cipher
            .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
            .map_err(|_| "凭据解密失败，请检查 Q_EMAIL_MASTER_KEY 是否变更".to_string())?;
        String::from_utf8(plaintext).map_err(|e| format!("凭据 UTF-8 解码失败: {}", e))
    }
}

/// 基于 HMAC-SHA256 的无状态会话令牌签发与验证
pub struct TokenManager {
    signing_key: [u8; 32],
    ttl_secs: i64,
}

impl TokenManager {
    pub fn from_secret(secret: &str, ttl_hours: i64) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"q-email-server-jwt-key-v1:");
        hasher.update(secret.as_bytes());
        let digest = hasher.finalize();
        let mut signing_key = [0u8; 32];
        signing_key.copy_from_slice(&digest);
        Self {
            signing_key,
            ttl_secs: ttl_hours.max(1) * 3600,
        }
    }

    pub fn issue(&self, username: &str) -> Result<(String, i64), String> {
        let now = chrono::Utc::now().timestamp();
        let exp = now + self.ttl_secs;
        let claims = SessionClaims {
            sub: username.to_string(),
            iat: now,
            exp,
            jti: uuid::Uuid::new_v4().to_string(),
        };
        let header_b64 = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
        let payload_json =
            serde_json::to_vec(&claims).map_err(|e| format!("序列化 Token 失败: {}", e))?;
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json);
        let signing_input = format!("{}.{}", header_b64, payload_b64);

        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.signing_key)
            .map_err(|e| format!("HMAC 初始化失败: {}", e))?;
        mac.update(signing_input.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        Ok((format!("{}.{}", signing_input, sig_b64), exp))
    }

    pub fn verify(&self, token: &str) -> Result<SessionClaims, String> {
        let mut parts = token.split('.');
        let header_b64 = parts.next().ok_or_else(|| "无效 Token".to_string())?;
        let payload_b64 = parts.next().ok_or_else(|| "无效 Token".to_string())?;
        let sig_b64 = parts.next().ok_or_else(|| "无效 Token".to_string())?;
        if parts.next().is_some() {
            return Err("无效 Token 格式".to_string());
        }

        let signing_input = format!("{}.{}", header_b64, payload_b64);
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.signing_key)
            .map_err(|_| "HMAC 验证异常".to_string())?;
        mac.update(signing_input.as_bytes());
        let expected_sig = mac.finalize().into_bytes();
        let provided_sig = URL_SAFE_NO_PAD
            .decode(sig_b64)
            .map_err(|_| "无效签名编码".to_string())?;
        if !bool::from(expected_sig.as_slice().ct_eq(provided_sig.as_slice())) {
            return Err("Token 签名校验失败".to_string());
        }

        let payload_bytes = URL_SAFE_NO_PAD
            .decode(payload_b64)
            .map_err(|_| "无效载荷编码".to_string())?;
        let claims: SessionClaims =
            serde_json::from_slice(&payload_bytes).map_err(|_| "无效 Token 载荷".to_string())?;
        if chrono::Utc::now().timestamp() > claims.exp {
            return Err("登录会话已过期，请重新登录".to_string());
        }
        Ok(claims)
    }
}

/// IP 级登录防爆破限流器（5 分钟内失败 5 次锁定 15 分钟）
struct FailureState {
    count: u32,
    window_start: Instant,
    locked_until: Option<Instant>,
}

pub struct LoginRateLimiter {
    inner: Mutex<HashMap<String, FailureState>>,
}

impl LoginRateLimiter {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
        }
    }

    pub fn check_locked(&self, key: &str) -> Option<u64> {
        let mut map = self.inner.lock().expect("rate limiter mutex poisoned");
        let now = Instant::now();
        if let Some(st) = map.get(key) {
            if let Some(until) = st.locked_until {
                if until > now {
                    return Some(until.duration_since(now).as_secs().max(1));
                }
            }
        }
        map.retain(|_, v| {
            v.locked_until.map(|u| u > now).unwrap_or(false)
                || now.duration_since(v.window_start) < Duration::from_secs(300)
        });
        None
    }

    pub fn record_failure(&self, key: &str) {
        let mut map = self.inner.lock().expect("rate limiter mutex poisoned");
        let now = Instant::now();
        let entry = map.entry(key.to_string()).or_insert(FailureState {
            count: 0,
            window_start: now,
            locked_until: None,
        });
        if now.duration_since(entry.window_start) > Duration::from_secs(300) {
            entry.count = 0;
            entry.window_start = now;
            entry.locked_until = None;
        }
        entry.count += 1;
        if entry.count >= 5 {
            entry.locked_until = Some(now + Duration::from_secs(900));
        }
    }

    pub fn record_success(&self, key: &str) {
        let mut map = self.inner.lock().expect("rate limiter mutex poisoned");
        map.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_gcm_credential_roundtrip_and_wrong_key_rejected() {
        let c1 = CredentialCipher::from_master_secret("super-strong-master-key-32bytes!");
        let enc = c1.encrypt("my-imap-auth-code-16").expect("encrypt");
        assert!(enc.starts_with("v1:"));
        assert_ne!(enc, "my-imap-auth-code-16");
        let dec = c1.decrypt(&enc).expect("decrypt");
        assert_eq!(dec, "my-imap-auth-code-16");

        let c2 = CredentialCipher::from_master_secret("another-wrong-key");
        assert!(c2.decrypt(&enc).is_err());
    }

    #[test]
    fn argon2_and_jwt_and_rate_limiter_work() {
        let hash = hash_password_argon2("MySecret#2026").expect("hash");
        assert!(verify_admin_password("MySecret#2026", Some(&hash), None));
        assert!(!verify_admin_password("WrongPass", Some(&hash), None));

        let tm = TokenManager::from_secret("jwt-secret-key", 24);
        let (tok, _) = tm.issue("admin").expect("issue");
        let claims = tm.verify(&tok).expect("verify");
        assert_eq!(claims.sub, "admin");

        let limiter = LoginRateLimiter::new();
        for _ in 0..5 {
            limiter.record_failure("1.2.3.4");
        }
        assert!(limiter.check_locked("1.2.3.4").is_some());
        limiter.record_success("1.2.3.4");
        assert!(limiter.check_locked("1.2.3.4").is_none());
    }
}
