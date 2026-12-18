import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_PROVIDERS } from "../data/providers";
import type {
  Account,
  EmailMessage,
  NewAccountInput,
  ProviderPreset,
  SendMailRequest,
  SyncReport,
} from "../types/mail";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// 浏览器预览模式（npm run dev 无 Tauri 壳时）的内存演示存储
let previewAccounts: Account[] = [
  {
    id: "demo-qq",
    providerId: "qq",
    displayName: "个人 QQ 邮箱",
    email: "demo@qq.com",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: false,
    accentColor: "#1D4ED8",
    lastSyncedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  },
  {
    id: "demo-ali",
    providerId: "alimail",
    displayName: "阿里企业邮",
    email: "work@company-demo.com",
    imapHost: "imap.qiye.aliyun.com",
    imapPort: 993,
    smtpHost: "smtp.qiye.aliyun.com",
    smtpPort: 465,
    smtpStarttls: false,
    authMethod: "auth_code",
    requiresImapId: false,
    accentColor: "#D97706",
    lastSyncedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  },
];

let previewMessages: EmailMessage[] = [
  {
    id: "msg-welcome-1",
    accountId: "demo-qq",
    folderRole: "inbox",
    uid: 1001,
    threadId: "t-1001",
    subject: "欢迎使用 Q-Email：Windows 多平台邮件客户端已就绪",
    fromName: "Q-Email 工程团队",
    fromEmail: "team@q-email.local",
    toRecipients: "demo@qq.com",
    ccRecipients: "",
    snippet:
      "支持 QQ、微信/腾讯企业邮、网易 163、微软 Outlook/365、Gmail 与阿里企业邮箱统一收发管理。",
    bodyText:
      "欢迎使用 Q-Email！\n\n当前支持的特性：\n1. 多平台账号聚合收件箱，左侧色标直观区分来源平台；\n2. 自动注入网易 163 强制的 RFC 2971 IMAP ID 命令，避免 Unsafe Login；\n3. 内置 SQLite FTS5 全文检索，按 Ctrl+K 可随时呼出命令面板；\n4. HTML 正文默认经 DOMPurify 清洗并拦截外部追踪图片。",
    bodyHtml:
      "<p>欢迎使用 <strong>Q-Email</strong>！</p><p>点击左侧 <b>+ 添加邮箱账号</b> 即可接入您的 QQ、163、腾讯企业邮、阿里企业邮、Outlook 或 Gmail 账号。</p><ul><li>本地 SQLite WAL + FTS5 毫秒级中英文检索</li><li>Windows Credential Manager 安全隔离授权码与令牌</li><li>支持 J/K 上下切换邮件、Ctrl+K 全局搜索</li></ul>",
    dateIso: new Date().toISOString(),
    isRead: false,
    isStarred: true,
    hasAttachments: true,
    attachments: [
      {
        filename: "Q-Email-Architecture.pdf",
        contentType: "application/pdf",
        sizeBytes: 245760,
      },
    ],
  },
  {
    id: "msg-welcome-2",
    accountId: "demo-ali",
    folderRole: "inbox",
    uid: 1002,
    threadId: "t-1002",
    subject: "【安全提醒】OAuth 2.0 与三方客户端授权码配置指南",
    fromName: "企业邮件管理员",
    fromEmail: "it-admin@company-demo.com",
    toRecipients: "work@company-demo.com",
    ccRecipients: "",
    snippet:
      "微软与 Google 已全面转向 OAuth 2.0 XOAUTH2，国内邮箱请使用独立的客户端授权码。",
    bodyText:
      "各位同事：\n\n为保障邮箱安全，请在桌面客户端中：\n- QQ / 163 / 阿里企业邮 / 腾讯企业邮：使用网页端生成的独立授权码或客户端安全密码；\n- Outlook / Microsoft 365 / Gmail：使用 OAuth 2.0 (PKCE) 浏览器授权登录。",
    bodyHtml: null,
    dateIso: new Date(Date.now() - 3600_000 * 3).toISOString(),
    isRead: true,
    isStarred: false,
    hasAttachments: false,
    attachments: [],
  },
];

export const mailApi = {
  async listProviders(): Promise<ProviderPreset[]> {
    if (isTauriRuntime()) {
      return invoke<ProviderPreset[]>("list_providers");
    }
    return DEFAULT_PROVIDERS;
  },

  async listAccounts(): Promise<Account[]> {
    if (isTauriRuntime()) {
      return invoke<Account[]>("list_accounts");
    }
    return [...previewAccounts];
  },

  async addAccount(
    input: NewAccountInput,
    verifyConnection: boolean
  ): Promise<Account> {
    if (isTauriRuntime()) {
      return invoke<Account>("add_account", { input, verifyConnection });
    }
    const created: Account = {
      id: `acc-${Date.now()}`,
      providerId: input.providerId,
      displayName: input.displayName,
      email: input.email,
      imapHost: input.imapHost,
      imapPort: input.imapPort,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpStarttls: input.smtpStarttls,
      authMethod: input.authMethod,
      requiresImapId: input.requiresImapId,
      accentColor: input.accentColor,
      lastSyncedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    previewAccounts = [...previewAccounts, created];
    return created;
  },

  async deleteAccount(accountId: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_account", { accountId });
    }
    previewAccounts = previewAccounts.filter((a) => a.id !== accountId);
    previewMessages = previewMessages.filter((m) => m.accountId !== accountId);
  },

  async listMessages(
    accountId: string | null,
    folderRole: string
  ): Promise<EmailMessage[]> {
    if (isTauriRuntime()) {
      return invoke<EmailMessage[]>("list_messages", {
        accountId,
        folderRole,
        limit: 100,
      });
    }
    return previewMessages.filter((m) => {
      if (accountId && m.accountId !== accountId) return false;
      if (folderRole === "starred") return m.isStarred;
      return m.folderRole === folderRole;
    });
  },

  async searchMessages(query: string): Promise<EmailMessage[]> {
    if (isTauriRuntime()) {
      return invoke<EmailMessage[]>("search_messages", { query, limit: 100 });
    }
    const q = query.trim().toLowerCase();
    if (!q) return [...previewMessages];
    return previewMessages.filter(
      (m) =>
        m.subject.toLowerCase().includes(q) ||
        m.fromName.toLowerCase().includes(q) ||
        m.fromEmail.toLowerCase().includes(q) ||
        m.bodyText.toLowerCase().includes(q)
    );
  },

  async syncAccount(accountId: string): Promise<SyncReport> {
    if (isTauriRuntime()) {
      return invoke<SyncReport>("sync_account", { accountId, limit: 30 });
    }
    return {
      accountId,
      fetchedCount: 0,
      syncedAt: new Date().toISOString(),
    };
  },

  async sendEmail(req: SendMailRequest): Promise<EmailMessage> {
    if (isTauriRuntime()) {
      return invoke<EmailMessage>("send_email", { req });
    }
    const acc = previewAccounts.find((a) => a.id === req.accountId);
    const sent: EmailMessage = {
      id: `sent-${Date.now()}`,
      accountId: req.accountId,
      folderRole: "sent",
      uid: Date.now(),
      threadId: `t-${Date.now()}`,
      subject: req.subject,
      fromName: acc?.displayName ?? "我",
      fromEmail: acc?.email ?? "me@local",
      toRecipients: req.to.join(", "),
      ccRecipients: req.cc.join(", "),
      snippet: req.bodyText.slice(0, 120),
      bodyText: req.bodyText,
      bodyHtml: req.bodyHtml ?? null,
      dateIso: new Date().toISOString(),
      isRead: true,
      isStarred: false,
      hasAttachments: false,
      attachments: [],
    };
    previewMessages = [sent, ...previewMessages];
    return sent;
  },

  async setMessageRead(messageId: string, isRead: boolean): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("set_message_read", { messageId, isRead });
    }
    previewMessages = previewMessages.map((m) =>
      m.id === messageId ? { ...m, isRead } : m
    );
  },

  async toggleMessageStar(messageId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("toggle_message_star", { messageId });
    }
    let next = false;
    previewMessages = previewMessages.map((m) => {
      if (m.id === messageId) {
        next = !m.isStarred;
        return { ...m, isStarred: next };
      }
      return m;
    });
    return next;
  },

  async deleteMessage(messageId: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_message", { messageId });
    }
    previewMessages = previewMessages.map((m) =>
      m.id === messageId ? { ...m, folderRole: "trash" } : m
    );
  },

  async prepareOAuthUrl(
    providerId: string,
    clientId: string
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("prepare_oauth_url", { providerId, clientId });
    }
    return `https://example.invalid/oauth?provider=${encodeURIComponent(providerId)}&client_id=${encodeURIComponent(clientId)}`;
  },
};
