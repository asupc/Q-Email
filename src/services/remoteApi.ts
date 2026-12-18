import type {
  Account,
  AttachmentBlob,
  ContactItem,
  EmailMessage,
  MailRule,
  NewAccountInput,
  NewRuleInput,
  OutboxItem,
  ProviderPreset,
  SavedAttachmentItem,
  SaveDraftInput,
  SendMailRequest,
  SyncReport,
  UnreadCounts,
} from "../types/mail";

const KEY_SERVER_URL = "q-email-server-url";
const KEY_TOKEN = "q-email-auth-token";
const KEY_USER = "q-email-auth-user";

export interface RemoteSessionInfo {
  serverUrl: string;
  token: string;
  username: string;
}

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getSavedServerUrl(): string {
  const saved = localStorage.getItem(KEY_SERVER_URL)?.trim();
  if (saved) return saved.replace(/\/+$/, "");
  // 浏览器直接访问服务端静态托管页面时，默认使用当前站点同源地址
  if (!isTauriDesktop() && typeof window !== "undefined") {
    return window.location.origin;
  }
  return "";
}

export function getRemoteSession(): RemoteSessionInfo | null {
  const token = localStorage.getItem(KEY_TOKEN)?.trim();
  const serverUrl = getSavedServerUrl();
  if (!token || !serverUrl) return null;
  return {
    serverUrl,
    token,
    username: localStorage.getItem(KEY_USER) || "admin",
  };
}

export function isRemoteModeActive(): boolean {
  return Boolean(getRemoteSession());
}

export function saveRemoteSession(serverUrl: string, token: string, username: string) {
  localStorage.setItem(KEY_SERVER_URL, serverUrl.trim().replace(/\/+$/, ""));
  localStorage.setItem(KEY_TOKEN, token);
  localStorage.setItem(KEY_USER, username);
}

export function clearRemoteSession() {
  localStorage.removeItem(KEY_TOKEN);
  localStorage.removeItem(KEY_USER);
}

export async function probeServerHealth(serverUrl: string): Promise<{
  status: string;
  totpRequired: boolean;
  registrationEnabled: boolean;
}> {
  const base = serverUrl.trim().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/health`);
  if (!res.ok) throw new Error(`服务器响应异常 (${res.status})`);
  return res.json();
}

export async function loginRemoteServer(
  serverUrl: string,
  username: string,
  password: string,
  totpCode?: string
): Promise<RemoteSessionInfo> {
  const base = serverUrl.trim().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      password,
      totpCode: totpCode?.trim() || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `登录失败 (${res.status})`);
  }
  saveRemoteSession(base, data.token, data.username);
  return { serverUrl: base, token: data.token, username: data.username };
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const sess = getRemoteSession();
  if (!sess) {
    throw new Error("未登录远程服务器，请先登录");
  }
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${sess.token}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${sess.serverUrl}/api/v1${path}`, {
    ...init,
    headers,
  });
  if (res.status === 401) {
    clearRemoteSession();
    window.dispatchEvent(new CustomEvent("q-email:auth-expired"));
    throw new Error("登录会话已过期，请重新登录");
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `请求失败 (${res.status})`);
  }
  return res.json();
}

// 单例 WebSocket 订阅分发器
type WsHandler = (payload: unknown) => void;
const wsListeners = new Map<string, Set<WsHandler>>();
let wsInstance: WebSocket | null = null;
let wsReconnectTimer: number | null = null;

function ensureWsConnected() {
  const sess = getRemoteSession();
  if (!sess) return;
  if (
    wsInstance &&
    (wsInstance.readyState === WebSocket.OPEN ||
      wsInstance.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }
  const wsBase = sess.serverUrl.replace(/^http/i, "ws");
  const ws = new WebSocket(
    `${wsBase}/api/v1/ws?token=${encodeURIComponent(sess.token)}`
  );
  wsInstance = ws;
  ws.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(String(evt.data)) as {
        event: string;
        payload: unknown;
      };
      const set = wsListeners.get(parsed.event);
      if (set) {
        set.forEach((fn) => fn(parsed.payload));
      }
    } catch {
      // ignore malformed ws frame
    }
  };
  ws.onclose = () => {
    wsInstance = null;
    if (getRemoteSession() && wsListeners.size > 0 && wsReconnectTimer === null) {
      wsReconnectTimer = window.setTimeout(() => {
        wsReconnectTimer = null;
        ensureWsConnected();
      }, 5000);
    }
  };
}

function subscribeWs(eventName: string, handler: WsHandler): () => void {
  let set = wsListeners.get(eventName);
  if (!set) {
    set = new Set();
    wsListeners.set(eventName, set);
  }
  set.add(handler);
  ensureWsConnected();
  return () => {
    set?.delete(handler);
  };
}

export const remoteMailApi = {
  listProviders: () => apiFetch<ProviderPreset[]>("/providers"),
  detectProvider: (email: string) =>
    apiFetch<ProviderPreset | null>(
      `/providers/detect?email=${encodeURIComponent(email)}`
    ),
  listAccounts: () => apiFetch<Account[]>("/accounts"),
  addAccount: (input: NewAccountInput, verifyConnection = true) =>
    apiFetch<Account>("/accounts", {
      method: "POST",
      body: JSON.stringify({ input, verifyConnection }),
    }),
  deleteAccount: async (accountId: string) => {
    await apiFetch<boolean>(`/accounts/${encodeURIComponent(accountId)}`, {
      method: "DELETE",
    });
  },
  updateAccountSecret: async (
    accountId: string,
    secret: string,
    verifyConnection = true
  ) => {
    await apiFetch<boolean>(
      `/accounts/${encodeURIComponent(accountId)}/secret`,
      {
        method: "PUT",
        body: JSON.stringify({ secret, verifyConnection }),
      }
    );
  },
  listFolders: (accountId: string) =>
    apiFetch<Array<{ id: string; accountId: string; name: string; remoteName: string; role: string }>>(`/accounts/${encodeURIComponent(accountId)}/folders`),
  listMessages: (accountId: string | null, folderRole: string) => {
    const qs = new URLSearchParams({ folderRole, limit: "500" });
    if (accountId) qs.set("accountId", accountId);
    return apiFetch<EmailMessage[]>(`/messages?${qs.toString()}`);
  },
  listThreadMessages: (threadId: string) =>
    apiFetch<EmailMessage[]>(`/threads/${encodeURIComponent(threadId)}`),
  searchMessages: (query: string) =>
    apiFetch<EmailMessage[]>(
      `/messages/search?q=${encodeURIComponent(query)}&limit=150`
    ),
  getAttachmentBlob: (messageId: string, filename: string) =>
    apiFetch<AttachmentBlob>(
      `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(filename)}`
    ),
  getAttachmentDownloadUrl: (messageId: string, filename: string): string => {
    const sess = getRemoteSession();
    if (!sess) return "";
    return `${sess.serverUrl}/api/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(filename)}?download=1&token=${encodeURIComponent(sess.token)}`;
  },
  syncAccount: (accountId: string, limit = 50) =>
    apiFetch<SyncReport>(
      `/accounts/${encodeURIComponent(accountId)}/sync?limit=${limit}`,
      { method: "POST" }
    ),
  syncAllHistory: (accountId: string, batchSize = 50) =>
    apiFetch<SyncReport>(
      `/accounts/${encodeURIComponent(accountId)}/sync-all?batchSize=${batchSize}`,
      { method: "POST" }
    ),
  sendEmail: (req: SendMailRequest) =>
    apiFetch<EmailMessage>("/send", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  listOutbox: () => apiFetch<OutboxItem[]>("/outbox"),
  flushOutbox: () => apiFetch<number>("/outbox/flush", { method: "POST" }),
  setMessageRead: async (messageId: string, isRead: boolean) => {
    await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/read`,
      { method: "POST", body: JSON.stringify({ isRead }) }
    );
  },
  batchSetRead: (messageIds: string[], isRead: boolean) =>
    apiFetch<number>("/messages/batch-read", {
      method: "POST",
      body: JSON.stringify({ messageIds, isRead }),
    }),
  toggleStar: (messageId: string) =>
    apiFetch<boolean>(`/messages/${encodeURIComponent(messageId)}/star`, {
      method: "POST",
    }),
  deleteMessage: async (messageId: string) => {
    await apiFetch<boolean>(`/messages/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
    });
  },
  batchDeleteMessages: (messageIds: string[]) =>
    apiFetch<number>("/messages/batch-delete", {
      method: "POST",
      body: JSON.stringify({ messageIds }),
    }),
  listRules: () => apiFetch<MailRule[]>("/rules"),
  addRule: (input: NewRuleInput) =>
    apiFetch<MailRule>("/rules", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  toggleRule: (ruleId: string) =>
    apiFetch<boolean>(`/rules/${encodeURIComponent(ruleId)}/toggle`, {
      method: "POST",
    }),
  deleteRule: async (ruleId: string) => {
    await apiFetch<boolean>(`/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    });
  },
  getUnreadCounts: (accountId: string | null) => {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
    return apiFetch<UnreadCounts>(`/counts/unread${qs}`);
  },
  markAllRead: (accountId: string | null, folderRole: string) =>
    apiFetch<number>("/messages/mark-all-read", {
      method: "POST",
      body: JSON.stringify({ accountId, folderRole }),
    }),
  saveDraft: (input: SaveDraftInput) =>
    apiFetch<string>("/drafts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteDraft: async (draftId: string) => {
    await apiFetch<boolean>(`/drafts/${encodeURIComponent(draftId)}`, {
      method: "DELETE",
    });
  },
  listContacts: (limit = 200) =>
    apiFetch<ContactItem[]>(`/contacts?limit=${limit}`),
  togglePin: (messageId: string) =>
    apiFetch<boolean>(`/messages/${encodeURIComponent(messageId)}/pin`, {
      method: "POST",
    }),
  listPinnedIds: () => apiFetch<string[]>("/pins"),
  setSnooze: async (messageId: string, untilIso: string | null) => {
    await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/snooze`,
      { method: "POST", body: JSON.stringify({ untilIso }) }
    );
  },
  getAppPref: (key: string) =>
    apiFetch<string | null>(`/prefs/${encodeURIComponent(key)}`),
  setAppPref: async (key: string, value: string) => {
    await apiFetch<boolean>(`/prefs/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    });
  },
  exportFolderMbox: (accountId: string | null, folderRole: string) => {
    const qs = new URLSearchParams({ folderRole });
    if (accountId) qs.set("accountId", accountId);
    return apiFetch<string>(`/export/mbox?${qs.toString()}`);
  },
  fetchRemoteFolders: (accountId: string) =>
    apiFetch<string[]>(
      `/accounts/${encodeURIComponent(accountId)}/remote-folders`
    ),
  syncHeadersFast: (accountId: string, limit = 100) =>
    apiFetch<number>(
      `/accounts/${encodeURIComponent(accountId)}/sync-headers?limit=${limit}`,
      { method: "POST" }
    ),
  onNewMailEvent: (handler: (payload: { accountId: string }) => void) =>
    Promise.resolve(
      subscribeWs("mail:new-message", (p) =>
        handler(p as { accountId: string })
      )
    ),
  onSyncProgressEvent: (
    handler: (payload: {
      accountId: string;
      fetched: number;
      total: number;
      done: boolean;
    }) => void
  ) =>
    Promise.resolve(
      subscribeWs("mail:sync-progress", (p) =>
        handler(
          p as {
            accountId: string;
            fetched: number;
            total: number;
            done: boolean;
          }
        )
      )
    ),
};

export function triggerBase64Download(
  filename: string,
  contentType: string,
  dataBase64: string
) {
  const bin = atob(dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: contentType || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface SaveToServerAttachmentInput {
  filename: string;
  contentType?: string;
  dataBase64?: string;
  sourceMessageId?: string;
  sourceSubject?: string;
  sourceFrom?: string;
  note?: string;
}

export const serverVaultApi = {
  async listSavedAttachments(query?: string, limit = 200): Promise<SavedAttachmentItem[]> {
    const params = new URLSearchParams();
    if (query?.trim()) params.set("q", query.trim());
    params.set("limit", String(limit));
    return apiFetch<SavedAttachmentItem[]>(`/attachments/saved?${params.toString()}`);
  },

  async saveAttachmentToServer(
    input: SaveToServerAttachmentInput
  ): Promise<SavedAttachmentItem> {
    return apiFetch<SavedAttachmentItem>("/attachments/saved", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async downloadSavedAttachment(id: string): Promise<AttachmentBlob> {
    return apiFetch<AttachmentBlob>(
      `/attachments/saved/${encodeURIComponent(id)}/download`
    );
  },

  async deleteSavedAttachment(id: string): Promise<void> {
    await apiFetch(`/attachments/saved/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};
