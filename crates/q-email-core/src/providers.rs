use crate::models::{AuthMethod, ProviderPreset};

/// 内置国内及海外主流邮箱服务商 + 通用自定义 IMAP/SMTP 预设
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
            setup_hint: "未开启微信安全登录时可直接切至「账号密码直连」；已开启安全登录请在网页版 → 微信绑定/安全设置中生成“客户端专用密码”。".into(),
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
            setup_hint: "推荐使用 OAuth 2.0 (PKCE) 浏览器授权登录；若企业租户仍保留豁免策略，也可手动切换其他授权方式。".into(),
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
            setup_hint: "支持 OAuth 2.0 (XOAUTH2) 浏览器授权，也可直接切至「授权码 / 应用专用密码」使用 Google 16 位应用密码免配置 Client ID 直连。".into(),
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
            auth_method: AuthMethod::Password,
            requires_imap_id: false,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "默认支持「账号密码直连」（与 Foxmail 一致）；若企业管理员强制开启了三方安全密码，切至「授权码 / 安全密码」填入即可。自定义企业域名可直接选用此预设。".into(),
        },
        ProviderPreset {
            id: "custom".into(),
            name: "其他 / 自定义 IMAP 邮箱".into(),
            domains: vec![],
            accent_color: "#64748B".into(),
            imap_host: "".into(),
            imap_port: 993,
            smtp_host: "".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::Password,
            requires_imap_id: false,
            oauth_auth_url: None,
            oauth_token_url: None,
            oauth_scopes: vec![],
            setup_hint: "适用于自建企业邮局、Coremail、263、iCloud、Zoho、Fastmail 等标准协议邮箱，可自由选择密码/授权码/XOAUTH2 与加密方式。".into(),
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

    #[test]
    fn alimail_defaults_to_direct_password_and_custom_preset_exists() {
        let providers = builtin_providers();
        let ali = providers.iter().find(|p| p.id == "alimail").expect("alimail");
        assert_eq!(ali.auth_method, AuthMethod::Password);
        assert!(providers.iter().any(|p| p.id == "custom"));
    }
}
