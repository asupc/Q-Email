import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { DEFAULT_PROVIDERS } from "../data/providers";
import {
  isRemoteModeActive,
  remoteMailApi,
  triggerBase64Download,
} from "./remoteApi";
import type {
  Account,
  AttachmentBlob,
  EmailMessage,
  MailRule,
  NewAccountInput,
  NewRuleInput,
  OutgoingAttachment,
  OutboxItem,
  ContactItem,
  ProviderPreset,
  SaveDraftInput,
  SendMailRequest,
  SyncReport,
  UnreadCounts,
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
    subject: "Q-Email 阶段四功能验收",
    fromName: "技术负责人",
    fromEmail: "lead@q-email.local",
    toRecipients: "demo@qq.com",
    ccRecipients: "",
    snippet: "请确认离线发件箱重试队列、系统托盘后台驻留与桌面新邮件通知。",
    bodyText:
      "阶段四重点完成离线发件箱自动重试队列、Windows 系统托盘最小化驻留、桌面新邮件通知及发布合规清单。",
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
    subject: "Re: Q-Email 阶段四功能验收",
    fromName: "Q-Email 工程团队",
    fromEmail: "team@q-email.local",
    toRecipients: "demo@qq.com",
    ccRecipients: "",
    snippet:
      "全部 4 个阶段均已交付：支持 6 大平台协议适配、IMAP IDLE、会话聚合、本地规则、离线发件重试与系统托盘驻留。",
    bodyText:
      "阶段四已全部落地！\n\n新增特性：\n1. 离线发件队列（SMTP 失败自动入队并支持一键重试）；\n2. Windows 系统托盘图标与关闭按钮最小化至托盘驻留；\n3. IMAP IDLE 新邮件到达触发桌面通知；\n4. 完整的 Windows 发布签名与 OAuth2 / CASA 合规检查清单。",
    bodyHtml:
      "<p><strong>Q-Email 四个阶段已全部交付！</strong></p><ul><li>离线发件队列与一键重发</li><li>Windows 系统托盘驻留（关闭窗口不退出后台同步）</li><li>桌面原生新邮件通知</li><li>发布签名、Entra ID 与 Google CASA Tier 2 合规清单</li></ul>",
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

let previewOutbox: OutboxItem[] = [];

const localMailApi = {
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

  async updateAccountProfile(
    accountId: string,
    displayName: string,
    email?: string,
    accentColor?: string
  ): Promise<Account> {
    if (isTauriRuntime()) {
      return invoke<Account>("update_account_profile", {
        accountId,
        displayName,
        email: email ?? null,
        accentColor: accentColor ?? null,
      });
    }
    const idx = previewAccounts.findIndex((a) => a.id === accountId);
    if (idx < 0) throw new Error("账号不存在");
    const updated: Account = {
      ...previewAccounts[idx],
      displayName: displayName.trim(),
      email: email?.trim() || previewAccounts[idx].email,
      accentColor: accentColor?.trim() || previewAccounts[idx].accentColor,
    };
    previewAccounts[idx] = updated;
    return updated;
  },

  async updateAccountSecret(
    accountId: string,
    secret: string,
    verifyConnection: boolean
  ): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("update_account_secret", {
        accountId,
        secret,
        verifyConnection,
      });
    }
  },

  async listMessagesCached(
    _accountId: string | null,
    _folderRole: string,
    _limit = 500
  ): Promise<EmailMessage[]> {
    return [];
  },

  async listMessagesPage(
    accountId: string | null,
    folderRole: string,
    options?: {
      limit?: number;
      offset?: number;
      signal?: AbortSignal;
    }
  ): Promise<{
    items: EmailMessage[];
    totalCount: number;
    hasMore: boolean;
    fromCache: boolean;
  }> {
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    const all = await this.listMessages(accountId, folderRole);
    const items = all.slice(offset, offset + limit);
    return {
      items,
      totalCount: all.length,
      hasMore: offset + items.length < all.length,
      fromCache: false,
    };
  },

  async listMessagesChunked(
    accountId: string | null,
    folderRole: string,
    options?: {
      firstChunkSize?: number;
      chunkSize?: number;
      maxTotal?: number;
      onChunk?: (
        accumulated: EmailMessage[],
        meta: { offset: number; hasMore: boolean }
      ) => void;
      signal?: AbortSignal;
    }
  ): Promise<EmailMessage[]> {
    const list = await this.listMessages(accountId, folderRole);
    options?.onChunk?.(list, { offset: 0, hasMore: false });
    return list;
  },

  async listMessages(
    accountId: string | null,
    folderRole: string
  ): Promise<EmailMessage[]> {
    if (isTauriRuntime()) {
      return invoke<EmailMessage[]>("list_messages", {
        accountId,
        folderRole,
        limit: 500,
      });
    }
    return previewMessages.filter((m) => {
      if (accountId && m.accountId !== accountId) return false;
      if (folderRole === "starred") return m.isStarred;
      return m.folderRole === folderRole;
    });
  },

  async getMessageDetail(messageId: string): Promise<EmailMessage> {
    const found = previewMessages.find((m) => m.id === messageId);
    if (found) return found;
    throw new Error("未找到邮件正文");
  },

  async getMessagesByIds(messageIds: string[]): Promise<EmailMessage[]> {
    const set = new Set(messageIds);
    return previewMessages.filter((m) => set.has(m.id));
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

  async saveAttachmentToDisk(
    messageId: string,
    filename: string
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_attachment_to_disk", {
        messageId,
        filename,
      });
    }
    const blob = await this.getAttachmentBlob(messageId, filename);
    const bin = atob(blob.dataBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const fileBlob = new Blob([bytes], { type: blob.contentType });
    const url = URL.createObjectURL(fileBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = blob.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return blob.filename;
  },

  async revealInFolder(path: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("open_local_path", { path });
    }
  },

  async readLocalFileAttachment(path: string): Promise<OutgoingAttachment> {
    if (isTauriRuntime()) {
      return invoke<OutgoingAttachment>("read_local_file_attachment", { path });
    }
    throw new Error("当前预览模式不支持直接读取本地文件路径");
  },

  async openExternalUrl(url: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("open_external_url", { url });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  },

  async syncAccount(accountId: string, limit = 50, _silent = false): Promise<SyncReport> {
    if (isTauriRuntime()) {
      return invoke<SyncReport>("sync_account", { accountId, limit });
    }
    return {
      accountId,
      fetchedCount: 0,
      syncedAt: new Date().toISOString(),
    };
  },

  async syncAllHistory(
    accountId: string,
    batchSize = 50
  ): Promise<SyncReport> {
    if (isTauriRuntime()) {
      return invoke<SyncReport>("sync_all_history", { accountId, batchSize });
    }
    return {
      accountId,
      fetchedCount: previewMessages.length,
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

  async listOutbox(): Promise<OutboxItem[]> {
    if (isTauriRuntime()) {
      return invoke<OutboxItem[]>("list_outbox");
    }
    return [...previewOutbox];
  },

  async flushOutbox(): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("flush_outbox");
    }
    const count = previewOutbox.length;
    previewOutbox = [];
    return count;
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

  async getUnreadCounts(accountId: string | null): Promise<UnreadCounts> {
    if (isTauriRuntime()) {
      return invoke<UnreadCounts>("get_unread_counts", { accountId });
    }
    const byAccount: Record<string, number> = {};
    const byFolder: Record<string, number> = {};
    let totalInbox = 0;
    for (const m of previewMessages) {
      if (!m.isRead) {
        if (m.folderRole === "inbox") {
          totalInbox += 1;
          byAccount[m.accountId] = (byAccount[m.accountId] ?? 0) + 1;
        }
        if (!accountId || m.accountId === accountId) {
          byFolder[m.folderRole] = (byFolder[m.folderRole] ?? 0) + 1;
        }
      }
    }
    return { totalInbox, byAccount, byFolder };
  },

  async markAllRead(accountId: string | null, folderRole: string): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("mark_all_read", { accountId, folderRole });
    }
    let n = 0;
    previewMessages = previewMessages.map((m) => {
      if (!m.isRead && m.folderRole === folderRole && (!accountId || m.accountId === accountId)) {
        n += 1;
        return { ...m, isRead: true };
      }
      return m;
    });
    return n;
  },

  async saveDraft(input: SaveDraftInput): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_draft", { input });
    }
    const id = input.id || `draft-${Date.now()}`;
    const existing = previewMessages.findIndex((m) => m.id === id);
    const msg: EmailMessage = {
      id,
      accountId: input.accountId,
      folderRole: "drafts",
      uid: Date.now(),
      threadId: id,
      subject: input.subject || "(草稿)",
      fromName: "我 (草稿)",
      fromEmail: "",
      toRecipients: input.to,
      ccRecipients: input.cc,
      snippet: input.bodyText.slice(0, 120),
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml ?? null,
      dateIso: new Date().toISOString(),
      isRead: true,
      isStarred: false,
      hasAttachments: false,
      attachments: [],
    };
    if (existing >= 0) previewMessages[existing] = msg;
    else previewMessages = [msg, ...previewMessages];
    return id;
  },

  async deleteDraft(draftId: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_draft", { draftId });
    }
    previewMessages = previewMessages.filter((m) => m.id !== draftId);
  },

  async listContacts(limit = 100): Promise<ContactItem[]> {
    if (isTauriRuntime()) {
      return invoke<ContactItem[]>("list_contacts", { limit });
    }
    const seen = new Set<string>();
    const out: ContactItem[] = [];
    for (const m of previewMessages) {
      if (m.fromEmail && !seen.has(m.fromEmail.toLowerCase())) {
        seen.add(m.fromEmail.toLowerCase());
        out.push({ name: m.fromName, email: m.fromEmail });
      }
    }
    return out;
  },

  async togglePin(messageId: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("toggle_pin", { messageId });
    }
    return true;
  },

  async listPinnedIds(): Promise<string[]> {
    if (isTauriRuntime()) {
      return invoke<string[]>("list_pinned_ids");
    }
    return [];
  },

  async setSnooze(messageId: string, untilIso: string | null): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("set_snooze", { messageId, untilIso });
    }
  },

  async getAppPref(key: string): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>("get_app_pref", { key });
    }
    return localStorage.getItem(`qemail-pref:${key}`);
  },

  async setAppPref(key: string, value: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("set_app_pref", { key, value });
      return;
    }
    localStorage.setItem(`qemail-pref:${key}`, value);
  },

  async exportFolderMbox(accountId: string | null, folderRole: string): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("export_folder_mbox", { accountId, folderRole });
    }
    return previewMessages
      .filter((m) => m.folderRole === folderRole && (!accountId || m.accountId === accountId))
      .map((m) => `From ${m.fromEmail} ${m.dateIso}
Subject: ${m.subject}

${m.bodyText}

`)
      .join("");
  },

  async fetchRemoteFolders(accountId: string): Promise<string[]> {
    if (isTauriRuntime()) {
      return invoke<string[]>("fetch_remote_folders", { accountId });
    }
    return ["INBOX", "Sent Messages", "Drafts", "Deleted Messages", "Junk"];
  },

  async syncHeadersFast(accountId: string, limit = 100): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("sync_headers_fast", { accountId, limit });
    }
    return 0;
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

  async onSyncProgress(
    handler: (payload: {
      accountId: string;
      fetched: number;
      total: number;
      done: boolean;
    }) => void
  ): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<{
        accountId: string;
        fetched: number;
        total: number;
        done: boolean;
      }>("mail:sync-progress", (e) => handler(e.payload));
    }
    return () => {};
  },
};

let clientOnlyFlag = isTauriRuntime();

export async function initClientMode(): Promise<boolean> {
  if (!isTauriRuntime()) {
    clientOnlyFlag = false;
    return false;
  }
  try {
    clientOnlyFlag = await invoke<boolean>("is_client_only");
  } catch {
    clientOnlyFlag = true;
  }
  return clientOnlyFlag;
}

export function isClientOnlyBuild(): boolean {
  return clientOnlyFlag;
}

const DESKTOP_SHELL_PROPS = new Set<PropertyKey>([
  "openExternalUrl",
  "revealInFolder",
  "readLocalFileAttachment",
]);

export const mailApi: typeof localMailApi = new Proxy(localMailApi, {
  get(target, prop, receiver) {
    if (DESKTOP_SHELL_PROPS.has(prop)) {
      return Reflect.get(target, prop, receiver);
    }
    if (isRemoteModeActive() || isClientOnlyBuild()) {
      if (prop === "saveAttachmentToDisk") {
        return async (messageId: string, filename: string): Promise<string> => {
          const blob = await remoteMailApi.getAttachmentBlob(messageId, filename);
          if (isTauriRuntime()) {
            return invoke<string>("save_bytes_to_disk", {
              filename: blob.filename,
              dataBase64: blob.dataBase64,
            });
          }
          triggerBase64Download(
            blob.filename,
            blob.contentType,
            blob.dataBase64
          );
          return blob.filename;
        };
      }
      if (prop === "toggleMessageStar") {
        return remoteMailApi.toggleStar;
      }
      if (prop === "onSyncProgress") {
        return remoteMailApi.onSyncProgressEvent;
      }
      if (prop === "startIdleWatch") {
        return async () => true;
      }
      if (prop === "startOAuthLogin") {
        return async () => {
          throw new Error(
            "纯客户端模式下请使用邮箱授权码 / 应用专用密码，或在服务端配置 OAuth 凭据"
          );
        };
      }
      if (prop in remoteMailApi) {
        return (remoteMailApi as Record<PropertyKey, unknown>)[prop];
      }
    }
    return Reflect.get(target, prop, receiver);
  },
});
