use crate::models::{AuthMethod, ProviderPreset};

/// 内置国内及海外 6 大主流邮箱服务商配置库
pub fn builtin_providers() -> Vec<ProviderPreset> {
    vec![
        ProviderPreset {
            id: "qq".into(),
            name: "QQ 邮箱（含微信绑定）".into(),
            domains: vec!["qq.com".into(), "foxmail.com".into()],
            accent_color: "#1D4ED8".into(),
            imap_host: "imap.qq.com".into(),
            imap_port: 993,
            smtp_host: "smtp.qq.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::AuthCode,
            requires_imap_id: false,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "请登录 QQ 邮箱网页版 → 设置 → 账号 → 开启 IMAP/SMTP 服务并生成 16 位授权码；建议将同步范围改为“全部”。".into(),
        },
        ProviderPreset {
            id: "exmail".into(),
            name: "腾讯企业邮 / 企业微信邮箱".into(),
            domains: vec!["exmail.qq.com".into()],
            accent_color: "#0F766E".into(),
            imap_host: "imap.exmail.qq.com".into(),
            imap_port: 993,
            smtp_host: "smtp.exmail.qq.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::AuthCode,
            requires_imap_id: false,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "若已开启微信安全登录，请在腾讯企业邮网页版 → 设置 → 微信绑定/安全设置中生成“客户端专用密码”。".into(),
        },
        ProviderPreset {
            id: "netease163".into(),
            name: "网易 163 / 126 邮箱".into(),
            domains: vec!["163.com".into(), "126.com".into(), "yeah.net".into()],
            accent_color: "#DC2626".into(),
            imap_host: "imap.163.com".into(),
            imap_port: 993,
            smtp_host: "smtp.163.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::AuthCode,
            requires_imap_id: true,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "网易邮箱需在网页版开启 IMAP/SMTP 并生成授权密码；Q-Email 会自动注入 RFC 2971 IMAP ID 避免 Unsafe Login 拦截。".into(),
        },
        ProviderPreset {
            id: "microsoft".into(),
            name: "微软 Outlook / Microsoft 365".into(),
            domains: vec![
                "outlook.com".into(),
                "hotmail.com".into(),
                "live.com".into(),
                "msn.com".into(),
            ],
            accent_color: "#0284C7".into(),
            imap_host: "outlook.office365.com".into(),
            imap_port: 993,
            smtp_host: "smtp.office365.com".into(),
            smtp_port: 587,
            smtp_starttls: true,
            auth_method: AuthMethod::OAuth2,
            requires_imap_id: false,
            oauth_auth_url: Some(
                "https://login.microsoftonline.com/common/oauth2/v2.0/authorize".into(),
            ),
            oauth_token_url: Some(
                "https://login.microsoftonline.com/common/oauth2/v2.0/token".into(),
            ),
            oauth_scopes: vec![
                "offline_access".into(),
                "https://outlook.office.com/IMAP.AccessAsUser.All".into(),
                "https://outlook.office.com/SMTP.Send".into(),
            ],
            setup_hint: "微软已禁用基础密码认证，请通过 OAuth 2.0 (PKCE) 唤起浏览器登录并授权 IMAP/SMTP XOAUTH2 令牌。".into(),
        },
        ProviderPreset {
            id: "gmail".into(),
            name: "Gmail / Google Workspace".into(),
            domains: vec!["gmail.com".into(), "googlemail.com".into()],
            accent_color: "#EA580C".into(),
            imap_host: "imap.gmail.com".into(),
            imap_port: 993,
            smtp_host: "smtp.gmail.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::OAuth2,
            requires_imap_id: false,
            oauth_auth_url: Some("https://accounts.google.com/o/oauth2/v2/auth".into()),
            oauth_token_url: Some("https://oauth2.googleapis.com/token".into()),
            oauth_scopes: vec!["https://mail.google.com/".into()],
            setup_hint: "推荐使用 OAuth 2.0 (XOAUTH2) 登录；个人开发或开启两步验证后亦可在 Google 账号中生成 16 位应用专用密码直连。".into(),
        },
        ProviderPreset {
            id: "alimail".into(),
            name: "阿里企业邮箱".into(),
            domains: vec!["aliyun.com".into(), "qiye.aliyun.com".into()],
            accent_color: "#D97706".into(),
            imap_host: "imap.qiye.aliyun.com".into(),
            imap_port: 993,
            smtp_host: "smtp.qiye.aliyun.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::AuthCode,
            requires_imap_id: false,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "请登录阿里企业邮箱网页版 → 账户与安全 → 开启并生成“三方客户端安全密码”。自定义企业域名可直接选用此预设。".into(),
        },
    ]
}

/// 根据邮箱地址自动推断服务商预设（含 126/yeah.net 主机名自适应）
pub fn detect_provider_by_email(email: &str) -> Option<ProviderPreset> {
    let domain = email.trim().split('@').nth(1)?.to_ascii_lowercase();
    for mut preset in builtin_providers() {
        if preset.domains.iter().any(|d| d == &domain) {
            if domain == "126.com" {
                preset.imap_host = "imap.126.com".into();
                preset.smtp_host = "smtp.126.com".into();
            } else if domain == "yeah.net" {
                preset.imap_host = "imap.yeah.net".into();
                preset.smtp_host = "smtp.yeah.net".into();
            } else if domain == "aliyun.com" {
                preset.imap_host = "imap.aliyun.com".into();
                preset.smtp_host = "smtp.aliyun.com".into();
            }
            return Some(preset);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_netease_and_sets_rfc2971_flag() {
        let p = detect_provider_by_email("alice@126.com").expect("should match 126");
        assert_eq!(p.id, "netease163");
        assert_eq!(p.imap_host, "imap.126.com");
        assert!(p.requires_imap_id);
    }

    #[test]
    fn detects_microsoft_oauth_and_starttls() {
        let p = detect_provider_by_email("bob@outlook.com").expect("should match outlook");
        assert_eq!(p.auth_method, AuthMethod::OAuth2);
        assert_eq!(p.smtp_port, 587);
        assert!(p.smtp_starttls);
    }
}
