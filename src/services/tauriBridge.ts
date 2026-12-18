import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { DEFAULT_PROVIDERS } from "../data/providers";
import type {
  Account,
  AttachmentBlob,
  EmailMessage,
  MailRule,
  NewAccountInput,
  NewRuleInput,
  ProviderPreset,
  SendMailRequest,
  SyncReport,
} from "../types/mail";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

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
    id: "msg-welcome-0",
    accountId: "demo-qq",
    folderRole: "inbox",
    uid: 1000,
    threadId: "t-1001",
    subject: "Q-Email 阶段三功能确认",
    fromName: "技术负责人",
    fromEmail: "lead@q-email.local",
    toRecipients: "demo@qq.com",
    ccRecipients: "",
    snippet: "请确认会话聚合、本地规则引擎与深色模式体验。",
    bodyText:
      "阶段三需要完成 RFC 5322 会话聚合、本地自动过滤规则、未读/附件筛选与深浅色主题切换。",
    bodyHtml: null,
    dateIso: new Date(Date.now() - 3600_000 * 5).toISOString(),
    isRead: true,
    isStarred: false,
    hasAttachments: false,
    attachments: [],
  },
  {
    id: "msg-welcome-1",
    accountId: "demo-qq",
    folderRole: "inbox",
    uid: 1001,
    threadId: "t-1001",
    subject: "Re: Q-Email 阶段三功能确认",
    fromName: "Q-Email 工程团队",
    fromEmail: "team@q-email.local",
    toRecipients: "demo@qq.com",
    ccRecipients: "",
    snippet:
      "已全部落地：支持会话历史展开、批量已读/删除、深浅色主题与本地自动过滤规则。",
    bodyText:
      "阶段三已全部落地！\n\n新增特性：\n1. 自动按 References / In-Reply-To 与归一化主题聚合历史会话；\n2. 未读/含附件一键筛选与多选批量操作；\n3. 本地自动过滤规则引擎（同步时自动标记已读、加星标或移入回收站）；\n4. Windows 11 深色/浅色主题一键切换。",
    bodyHtml:
      "<p><strong>阶段三已全部落地！</strong></p><ul><li>按 <code>References</code> / <code>In-Reply-To</code> 聚合历史会话</li><li>支持未读/含附件筛选与多选批量操作</li><li>本地自动过滤规则与深浅色主题切换</li></ul>",
    dateIso: new Date().toISOString(),
    isRead: false,
    isStarred: true,
    hasAttachments: true,
    attachments: [
      {
        filename: "Q-Email-Release-Notes.txt",
        contentType: "text/plain",
        sizeBytes: 128,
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

let previewRules: MailRule[] = [
  {
    id: "rule-demo-1",
    name: "紧急告警自动加星",
    enabled: true,
    matchField: "subject",
    contains: "紧急",
    action: "star",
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

  async listThreadMessages(threadId: string): Promise<EmailMessage[]> {
    if (isTauriRuntime()) {
      return invoke<EmailMessage[]>("list_thread_messages", { threadId });
    }
    return previewMessages
      .filter((m) => m.threadId === threadId)
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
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

  async getAttachmentBlob(
    messageId: string,
    filename: string
  ): Promise<AttachmentBlob> {
    if (isTauriRuntime()) {
      return invoke<AttachmentBlob>("get_attachment_blob", {
        messageId,
        filename,
      });
    }
    return {
      filename,
      contentType: "text/plain",
      dataBase64: btoa("Q-Email preview attachment content."),
    };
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
      hasAttachments: req.attachments.length > 0,
      attachments: req.attachments.map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        sizeBytes: Math.round((a.dataBase64.length * 3) / 4),
      })),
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

  async batchSetRead(messageIds: string[], isRead: boolean): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("batch_set_read", { messageIds, isRead });
    }
    const idSet = new Set(messageIds);
    previewMessages = previewMessages.map((m) =>
      idSet.has(m.id) ? { ...m, isRead } : m
    );
    return messageIds.length;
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

  async batchDeleteMessages(messageIds: string[]): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("batch_delete_messages", { messageIds });
    }
    const idSet = new Set(messageIds);
    previewMessages = previewMessages.map((m) =>
      idSet.has(m.id) ? { ...m, folderRole: "trash" } : m
    );
    return messageIds.length;
  },

  async listRules(): Promise<MailRule[]> {
    if (isTauriRuntime()) {
      return invoke<MailRule[]>("list_rules");
    }
    return [...previewRules];
  },

  async addRule(input: NewRuleInput): Promise<MailRule> {
    if (isTauriRuntime()) {
      return invoke<MailRule>("add_rule", { input });
    }
    const created: MailRule = {
      id: `rule-${Date.now()}`,
      enabled: true,
      ...input,
    };
    previewRules = [...previewRules, created];
    return created;
  },

  async toggleRule(ruleId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("toggle_rule", { ruleId });
    }
    let next = false;
    previewRules = previewRules.map((r) => {
      if (r.id === ruleId) {
        next = !r.enabled;
        return { ...r, enabled: next };
      }
      return r;
    });
    return next;
  },

  async deleteRule(ruleId: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_rule", { ruleId });
    }
    previewRules = previewRules.filter((r) => r.id !== ruleId);
  },

  async startOAuthLogin(
    providerId: string,
    clientId: string,
    clientSecret?: string
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("start_oauth_login", {
        providerId,
        clientId,
        clientSecret: clientSecret || null,
      });
    }
    return JSON.stringify({
      accessToken: "demo-oauth-access-token",
      refreshToken: "demo-oauth-refresh-token",
      tokenType: "Bearer",
      expiresAtUnix: Math.floor(Date.now() / 1000) + 3600,
      clientId,
    });
  },

  async startIdleWatch(accountId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("start_idle_watch", { accountId });
    }
    return true;
  },

  async onNewMailEvent(
    handler: (payload: { accountId: string; exists: number }) => void
  ): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<{ accountId: string; exists: number }>(
        "mail:new-message",
        (e) => handler(e.payload)
      );
    }
    return () => {};
  },
};
