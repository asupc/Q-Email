use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE_NAME: &str = "com.asupc.qemail";

/// 使用 Windows Credential Manager (via keyring) 安全存取邮箱授权码与 OAuth2 Token，
/// 并在无系统密钥环的测试环境中提供内存回退。
pub struct CredentialStore {
    fallback: Mutex<HashMap<String, String>>,
}

impl CredentialStore {
    pub fn new() -> Self {
        Self {
            fallback: Mutex::new(HashMap::new()),
        }
    }

    pub fn save_secret(&self, account_id: &str, secret: &str) -> Result<(), String> {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
            if entry.set_password(secret).is_ok() {
                return Ok(());
            }
        }
        let mut map = self.fallback.lock().map_err(|e| e.to_string())?;
        map.insert(account_id.to_string(), secret.to_string());
        Ok(())
    }

    pub fn get_secret(&self, account_id: &str) -> Result<String, String> {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
            if let Ok(val) = entry.get_password() {
                return Ok(val);
            }
        }
        let map = self.fallback.lock().map_err(|e| e.to_string())?;
        map.get(account_id)
            .cloned()
            .ok_or_else(|| "未找到该账号的加密凭据，请重新输入授权码或完成 OAuth2 登录".into())
    }

    pub fn delete_secret(&self, account_id: &str) {
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
            let _ = entry.delete_credential();
        }
        if let Ok(mut map) = self.fallback.lock() {
            map.remove(account_id);
        }
    }
}
