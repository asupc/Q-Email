use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const SERVICE_NAME: &str = "com.asupc.qemail";

/// 桌面端优先使用系统凭据库（Windows Credential Manager / Keychain / Secret Service）存取邮箱密码与 OAuth2 Token；
/// 当系统密钥环不可用、OAuth2 JSON 超出上限或运行在 Android/iOS 沙盒环境时，
/// 回退到应用私有数据目录持久化存储。
pub struct CredentialStore {
    fallback_path: Option<PathBuf>,
    fallback: Mutex<HashMap<String, String>>,
}

impl CredentialStore {
    pub fn new(fallback_path: Option<PathBuf>) -> Self {
        let initial = fallback_path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|text| serde_json::from_str::<HashMap<String, String>>(&text).ok())
            .unwrap_or_default();
        Self {
            fallback_path,
            fallback: Mutex::new(initial),
        }
    }

    fn persist_fallback(&self, map: &HashMap<String, String>) -> Result<(), String> {
        if let Some(path) = &self.fallback_path {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let json = serde_json::to_string_pretty(map)
                .map_err(|e| format!("序列化本地凭据失败: {}", e))?;
            std::fs::write(path, json).map_err(|e| format!("写入本地凭据文件失败: {}", e))?;
        }
        Ok(())
    }

    pub fn save_secret(&self, account_id: &str, secret: &str) -> Result<(), String> {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            // 1. 桌面端优先写入系统凭据管理器并立即回读校验
            if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
                if entry.set_password(secret).is_ok() {
                    if let Ok(saved) = entry.get_password() {
                        if saved == secret {
                            if let Ok(mut map) = self.fallback.lock() {
                                if map.remove(account_id).is_some() {
                                    let _ = self.persist_fallback(&map);
                                }
                            }
                            return Ok(());
                        }
                    }
                }
            }
        }

        // 2. 回退到应用私有数据目录持久化文件
        let mut map = self.fallback.lock().map_err(|e| e.to_string())?;
        map.insert(account_id.to_string(), secret.to_string());
        self.persist_fallback(&map)?;
        Ok(())
    }

    pub fn get_secret(&self, account_id: &str) -> Result<String, String> {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
                if let Ok(val) = entry.get_password() {
                    if !val.is_empty() {
                        return Ok(val);
                    }
                }
            }
        }
        let map = self.fallback.lock().map_err(|e| e.to_string())?;
        map.get(account_id)
            .cloned()
            .ok_or_else(|| "未找到该账号的加密凭据，请重新添加账号或重新输入密码/授权码".into())
    }

    pub fn delete_secret(&self, account_id: &str) {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, account_id) {
                let _ = entry.delete_credential();
            }
        }
        if let Ok(mut map) = self.fallback.lock() {
            if map.remove(account_id).is_some() {
                let _ = self.persist_fallback(&map);
            }
        }
    }
}
