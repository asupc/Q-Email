import type { ProviderPreset } from "../types/mail";

export const DEFAULT_PROVIDERS: ProviderPreset[] = [
  {
    id: "qq",
    name: "QQ 邮箱（含微信绑定）",
    domains: ["qq.com", "foxmail.com"],
    accentColor: "#1D4ED8",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: false,
    oauthScopes: [],
    setupHint:
      "登录 QQ 邮箱网页版 → 设置 → 账号 → 开启 IMAP/SMTP 服务并生成 16 位授权码；建议将同步范围改为“全部”。",
  },
  {
    id: "exmail",
    name: "腾讯企业邮 / 企业微信邮箱",
    domains: ["exmail.qq.com"],
    accentColor: "#0F766E",
    imapHost: "imap.exmail.qq.com",
    imapPort: 993,
    smtpHost: "smtp.exmail.qq.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: false,
    oauthScopes: [],
    setupHint:
      "已开启微信安全登录的企业账号，请在腾讯企业邮网页版 → 设置 → 微信绑定/安全设置中生成“客户端专用密码”。",
  },
  {
    id: "netease163",
    name: "网易 163 / 126 邮箱",
    domains: ["163.com", "126.com", "yeah.net"],
    accentColor: "#DC2626",
    imapHost: "imap.163.com",
    imapPort: 993,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: true,
    oauthScopes: [],
    setupHint:
      "在网易邮箱网页版开启 IMAP/SMTP 并生成授权密码；Q-Email 会自动注入 RFC 2971 IMAP ID 命令避免 Unsafe Login 拦截。",
  },
  {
    id: "microsoft",
    name: "微软 Outlook / Microsoft 365",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    accentColor: "#0284C7",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpStarttls: true,
    authMethod: "oauth2",
    requiresImapId: false,
    oauthAuthUrl:
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    oauthTokenUrl:
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    oauthScopes: [
      "offline_access",
      "https://outlook.office.com/IMAP.AccessAsUser.All",
      "https://outlook.office.com/SMTP.Send",
    ],
    setupHint:
      "微软已禁用基础认证，请使用 OAuth 2.0 (PKCE) 唤起系统浏览器完成授权并获取 XOAUTH2 令牌。",
  },
  {
    id: "gmail",
    name: "Gmail / Google Workspace",
    domains: ["gmail.com", "googlemail.com"],
    accentColor: "#EA580C",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "oauth2",
    requiresImapId: false,
    oauthAuthUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    oauthTokenUrl: "https://oauth2.googleapis.com/token",
    oauthScopes: ["https://mail.google.com/"],
    setupHint:
      "推荐通过 OAuth 2.0 (XOAUTH2) 登录；开发调试或个人两步验证账号也可使用 Google 16 位应用专用密码直连。",
  },
  {
    id: "alimail",
    name: "阿里企业邮箱",
    domains: ["aliyun.com", "qiye.aliyun.com"],
    accentColor: "#D97706",
    imapHost: "imap.qiye.aliyun.com",
    imapPort: 993,
    smtpHost: "smtp.qiye.aliyun.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: false,
    oauthScopes: [],
    setupHint:
      "登录阿里企业邮箱网页版 → 账户与安全 → 生成“三方客户端安全密码”。自定义企业域名可直接选用此预设。",
  },
];

export function matchProviderLocally(email: string): ProviderPreset | null {
  const domain = email.trim().split("@")[1]?.toLowerCase();
  if (!domain) return null;
  const found = DEFAULT_PROVIDERS.find((p) => p.domains.includes(domain));
  if (!found) return null;
  if (domain === "126.com") {
    return { ...found, imapHost: "imap.126.com", smtpHost: "smtp.126.com" };
  }
  if (domain === "yeah.net") {
    return { ...found, imapHost: "imap.yeah.net", smtpHost: "smtp.yeah.net" };
  }
  if (domain === "aliyun.com") {
    return {
      ...found,
      imapHost: "imap.aliyun.com",
      smtpHost: "smtp.aliyun.com",
    };
  }
  return found;
}
