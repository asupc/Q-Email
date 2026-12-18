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
      "未开启微信安全登录时可直接切至「账号密码直连」；已开启安全登录请在网页版 → 微信绑定/安全设置中生成“客户端专用密码”。",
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
      "推荐使用 OAuth 2.0 (PKCE) 浏览器授权登录；若企业租户仍保留豁免策略，也可手动切换其他授权方式。",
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
      "支持 OAuth 2.0 (XOAUTH2) 浏览器授权，也可直接切至「授权码 / 应用专用密码」使用 Google 16 位应用密码免配置 Client ID 直连。",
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
    authMethod: "password",
    requiresImapId: false,
    oauthScopes: [],
    setupHint:
      "默认支持「账号密码直连」（与 Foxmail 一致）；若企业管理员强制开启了三方安全密码，切至「授权码 / 安全密码」填入即可。自定义企业域名可直接选用此预设。",
  },
  {
    id: "custom",
    name: "其他 / 自定义 IMAP 邮箱",
    domains: [],
    accentColor: "#64748B",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "password",
    requiresImapId: false,
    oauthScopes: [],
    setupHint:
      "适用于自建企业邮局、Coremail、263、iCloud、Zoho、Fastmail 等标准协议邮箱，可自由选择密码/授权码/XOAUTH2 与加密方式。",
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

export interface AppPasswordLink {
  label: string;
  url: string;
}

export const PROVIDER_APP_PASSWORD_LINKS: Record<string, AppPasswordLink[]> = {
  qq: [
    { label: "QQ 邮箱授权码申请指引", url: "https://help.mail.qq.com/detail/0/1087" },
    { label: "打开 QQ 邮箱网页版", url: "https://mail.qq.com/" },
  ],
  exmail: [
    {
      label: "客户端专用密码获取指引",
      url: "https://open.work.weixin.qq.com/help2/pc/19902",
    },
    { label: "打开腾讯企业邮网页版", url: "https://exmail.qq.com/" },
  ],
  netease163: [
    {
      label: "网易授权密码申请指引",
      url: "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089",
    },
    { label: "打开网易 163 邮箱", url: "https://mail.163.com/" },
  ],
  microsoft: [
    {
      label: "个人账号应用密码指引",
      url: "https://support.microsoft.com/en-us/accounts-billing/manage/how-to-get-and-use-app-passwords",
    },
    {
      label: "工作/学校账号安全信息页",
      url: "https://myaccount.microsoft.com/",
    },
  ],
  gmail: [
    {
      label: "直达 Google 应用专用密码页",
      url: "https://myaccount.google.com/apppasswords",
    },
  ],
  alimail: [
    {
      label: "三方客户端安全密码指引",
      url: "https://help.aliyun.com/zh/document_detail/444269.html",
    },
    { label: "打开阿里企业邮箱", url: "https://qiye.aliyun.com/" },
  ],
  custom: [],
};
