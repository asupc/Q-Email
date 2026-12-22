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
import {
  cacheComputeUnreadCounts,
  cacheGetAttachment,
  cacheGetKv,
  cacheGetMessage,
  cacheGetMessagesByIds,
  cacheListMessages,
  computeMessagesFingerprint,
  cacheListThreadMessages,
  cacheMessages,
  cachePatchMessage,
  cachePruneMissingInFolder,
  cachePutAttachment,
  cachePutKv,
  cacheRemoveMessage,
  cacheRemoveMessages,
  cacheSearchMessages,
  isOfflineCacheEnabled,
} from "./offlineCache";
import { beginActivity, inferActivityLabel } from "./activityTracker";

const KEY_SERVER_URL = "q-email-server-url";
const KEY_TOKEN = "q-email-auth-token";
const KEY_USER = "q-email-auth-user";

let offlineState = false;
let offlineReadOnlyMode = false;

export class OfflineNetworkError extends Error {
  constructor(message = "无法连接到服务端，当前处于离线模式") {
    super(message);
    this.name = "OfflineNetworkError";
  }
}

export function isOfflineMode(): boolean {
  return offlineState || offlineReadOnlyMode;
}

export function isOfflineReadOnlyMode(): boolean {
  return offlineReadOnlyMode;
}

export function setOfflineReadOnlyMode(enabled: boolean): void {
  offlineReadOnlyMode = enabled;
  if (enabled) {
    setOfflineState(true);
  }
  window.dispatchEvent(new CustomEvent("q-email:offline-changed"));
}

function setOfflineState(next: boolean): void {
  if (offlineState === next) return;
  offlineState = next;
  window.dispatchEvent(new CustomEvent("q-email:offline-changed"));
}

export function getActiveCacheServerUrl(): string {
  return getRemoteSession()?.serverUrl || getSavedServerUrl();
}

function requireOnlineWrite(): void {
  if (offlineReadOnlyMode) {
    throw new Error("当前处于离线缓存查看模式，请先连接服务端后再执行此操作");
  }
}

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
  return Boolean(getRemoteSession()) || offlineReadOnlyMode;
}

export function saveRemoteSession(serverUrl: string, token: string, username: string) {
  localStorage.setItem(KEY_SERVER_URL, serverUrl.trim().replace(/\/+$/, ""));
  localStorage.setItem(KEY_TOKEN, token);
  localStorage.setItem(KEY_USER, username);
  offlineReadOnlyMode = false;
  setOfflineState(false);
}

export function clearRemoteSession() {
  localStorage.removeItem(KEY_TOKEN);
  localStorage.removeItem(KEY_USER);
}

export function disconnectWs() {
  if (wsReconnectTimer !== null) {
    window.clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsInstance) {
    try {
      wsInstance.close();
    } catch {
      // ignore
    }
    wsInstance = null;
  }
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

async function apiFetch<T>(
  path: string,
  init?: RequestInit,
  options?: { isWrite?: boolean; timeoutMs?: number; silent?: boolean }
): Promise<T> {
  if (options?.isWrite) {
    requireOnlineWrite();
  }
  if (offlineReadOnlyMode) {
    throw new OfflineNetworkError("当前处于离线缓存查看模式");
  }
  const sess = getRemoteSession();
  if (!sess) {
    throw new Error("未连接服务端，请先登录");
  }
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${sess.token}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 15000;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const activityLabel = options?.silent ? null : inferActivityLabel(path, init?.method || "GET");
  const endActivity = activityLabel ? beginActivity(activityLabel) : null;
  let res: Response;
  try {
    res = await fetch(`${sess.serverUrl}/api/v1${path}`, {
      ...init,
      headers,
      signal: init?.signal ?? controller.signal,
    });
  } catch (err) {
    setOfflineState(true);
    const msg =
      err instanceof DOMException && err.name === "AbortError"
        ? "连接服务端超时，已切换至离线缓存模式"
        : "无法连接到服务端，已切换至离线缓存模式";
    throw new OfflineNetworkError(msg);
  } finally {
    window.clearTimeout(timer);
    endActivity?.();
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    setOfflineState(true);
    throw new OfflineNetworkError(`服务端暂不可用 (${res.status})，已切换至离线缓存模式`);
  }
  setOfflineState(false);
  if (res.status === 401) {
    disconnectWs();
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

async function readWithCache<T>(
  fetcher: () => Promise<T>,
  onSuccess: (serverUrl: string, data: T) => Promise<void> | void,
  onOffline: (serverUrl: string) => Promise<T | undefined>
): Promise<T> {
  const serverUrl = getActiveCacheServerUrl();
  if (offlineReadOnlyMode) {
    const cached = await onOffline(serverUrl);
    if (cached !== undefined) return cached;
    throw new OfflineNetworkError("离线缓存中暂无此数据，请连接服务端后重试");
  }
  try {
    const data = await fetcher();
    if (serverUrl) {
      void Promise.resolve(onSuccess(serverUrl, data)).catch(() => {});
    }
    return data;
  } catch (err) {
    if (err instanceof OfflineNetworkError && serverUrl) {
      const cached = await onOffline(serverUrl);
      if (cached !== undefined) return cached;
    }
    throw err;
  }
}

// 单例 WebSocket 订阅分发器
type WsHandler = (payload: unknown) => void;
const wsListeners = new Map<string, Set<WsHandler>>();
let wsInstance: WebSocket | null = null;
let wsReconnectTimer: number | null = null;
let wsReconnectDelayMs = 5000;
const WS_RECONNECT_MAX_MS = 60000;
let wsVisibilityBound = false;

function scheduleWsReconnect() {
  if (!getRemoteSession() || offlineReadOnlyMode || wsListeners.size === 0) return;
  if (wsReconnectTimer !== null) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return;
  }
  const delay = wsReconnectDelayMs;
  wsReconnectDelayMs = Math.min(wsReconnectDelayMs * 2, WS_RECONNECT_MAX_MS);
  wsReconnectTimer = window.setTimeout(() => {
    wsReconnectTimer = null;
    ensureWsConnected();
  }, delay);
}

function ensureWsConnected() {
  const sess = getRemoteSession();
  if (!sess || offlineReadOnlyMode) return;
  if (!wsVisibilityBound && typeof document !== "undefined") {
    wsVisibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && wsListeners.size > 0) {
        wsReconnectDelayMs = 5000;
        ensureWsConnected();
      }
    });
  }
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
  ws.onopen = () => {
    wsReconnectDelayMs = 5000;
  };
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
    scheduleWsReconnect();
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

export interface FolderDigest {
  totalCount: number;
  windowCount: number;
  unreadCount: number;
  fingerprint: string;
}

export interface FolderPageResult {
  items: EmailMessage[];
  totalCount: number;
  hasMore: boolean;
  fromCache: boolean;
}

// 并发请求去重：同一文件夹与分页窗口正在校验/拉取时复用同一个 Promise
const inFlightPageSync = new Map<string, Promise<FolderPageResult>>();

export const remoteMailApi = {
  listProviders: () =>
    readWithCache(
      () => apiFetch<ProviderPreset[]>("/providers"),
      (server, data) => cachePutKv(server, "providers", data),
      async (server) => (await cacheGetKv<ProviderPreset[]>(server, "providers")) ?? []
    ),
  detectProvider: (email: string) =>
    apiFetch<ProviderPreset | null>(
      `/providers/detect?email=${encodeURIComponent(email)}`
    ),
  listAccounts: () =>
    readWithCache(
      () => apiFetch<Account[]>("/accounts"),
      (server, data) => cachePutKv(server, "accounts", data),
      async (server) => (await cacheGetKv<Account[]>(server, "accounts")) ?? []
    ),
  addAccount: (input: NewAccountInput, verifyConnection = true) =>
    apiFetch<Account>(
      "/accounts",
      {
        method: "POST",
        body: JSON.stringify({ input, verifyConnection }),
      },
      { isWrite: true, timeoutMs: 30000 }
    ),
  deleteAccount: async (accountId: string) => {
    await apiFetch<boolean>(
      `/accounts/${encodeURIComponent(accountId)}`,
      { method: "DELETE" },
      { isWrite: true }
    );
  },
  updateAccountProfile: async (
    accountId: string,
    displayName: string,
    email?: string,
    accentColor?: string
  ): Promise<Account> => {
    return apiFetch<Account>(`/accounts/${encodeURIComponent(accountId)}/profile`, {
      method: "PUT",
      body: JSON.stringify({ displayName, email, accentColor }),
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
      },
      { isWrite: true, timeoutMs: 30000 }
    );
  },
  listFolders: (accountId: string) =>
    readWithCache(
      () =>
        apiFetch<
          Array<{
            id: string;
            accountId: string;
            name: string;
            remoteName: string;
            role: string;
          }>
        >(`/accounts/${encodeURIComponent(accountId)}/folders`),
      (server, data) => cachePutKv(server, `folders:${accountId}`, data),
      async (server) =>
        (await cacheGetKv<
          Array<{
            id: string;
            accountId: string;
            name: string;
            remoteName: string;
            role: string;
          }>
        >(server, `folders:${accountId}`)) ?? []
    ),
  listMessagesCached: async (
    accountId: string | null,
    folderRole: string,
    limit = 500
  ): Promise<EmailMessage[]> => {
    const server = getActiveCacheServerUrl();
    if (!server) return [];
    return cacheListMessages(server, accountId, folderRole, limit);
  },
  /**
   * 懒加载 + 服务端指纹对比：
   * 1. 先请求超轻量的 /messages/digest（约 120 字节），与本地缓存指纹比对；
   * 2. 若指纹一致，0 次 /messages 请求，直接返回本地缓存；
   * 3. 仅当服务端有新增/已读/星标/删除变化时，才按需拉取当前这一页数据。
   */
  listMessagesPage: async (
    accountId: string | null,
    folderRole: string,
    options?: {
      limit?: number;
      offset?: number;
      signal?: AbortSignal;
    }
  ): Promise<FolderPageResult> => {
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    const server = getActiveCacheServerUrl();

    if (isOfflineReadOnlyMode()) {
      const allCached = server
        ? await cacheListMessages(server, accountId, folderRole, offset + limit + 1)
        : [];
      const items = allCached.slice(offset, offset + limit);
      return {
        items,
        totalCount: allCached.length,
        hasMore: allCached.length > offset + items.length,
        fromCache: true,
      };
    }

    const dedupKey = `${server}::${accountId ?? "all"}::${folderRole}::${offset}::${limit}`;
    const existing = inFlightPageSync.get(dedupKey);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<FolderPageResult> => {
      try {
        const cachedAll = server
          ? await cacheListMessages(server, accountId, folderRole, Math.max(offset + limit, 500))
          : [];
        const cachedSlice = cachedAll.slice(offset, offset + limit);

        // 先尝试指纹对比（兼容旧版服务端 404 回退）
        let digest: FolderDigest | null = null;
        try {
          const dqs = new URLSearchParams({
            folderRole,
            limit: String(limit),
            offset: String(offset),
          });
          if (accountId) dqs.set("accountId", accountId);
          digest = await apiFetch<FolderDigest>(`/messages/digest?${dqs.toString()}`);
        } catch (err) {
          if (err instanceof OfflineNetworkError) throw err;
          digest = null;
        }

        if (digest) {
          if (digest.windowCount === 0 && cachedSlice.length === 0) {
            if (server && offset === 0) {
              void cachePruneMissingInFolder(server, accountId, folderRole, new Set());
            }
            return {
              items: [],
              totalCount: digest.totalCount,
              hasMore: false,
              fromCache: true,
            };
          }
          const localFp = computeMessagesFingerprint(cachedSlice);
          if (cachedSlice.length === digest.windowCount && localFp === digest.fingerprint) {
            return {
              items: cachedSlice,
              totalCount: digest.totalCount,
              hasMore: offset + cachedSlice.length < digest.totalCount,
              fromCache: true,
            };
          }
        }

        // 指纹不一致或无本地缓存：仅拉取当前这一页（includeBody=false）
        const qs = new URLSearchParams({
          folderRole,
          limit: String(limit),
          offset: String(offset),
          includeBody: "false",
        });
        if (accountId) qs.set("accountId", accountId);
        const page = await apiFetch<EmailMessage[]>(`/messages?${qs.toString()}`);

        if (server && page.length > 0) {
          await cacheMessages(server, page);
        }
        if (server && offset === 0 && (digest ? digest.totalCount <= page.length : page.length < limit)) {
          void cachePruneMissingInFolder(
            server,
            accountId,
            folderRole,
            new Set(page.map((m) => m.id))
          );
        }

        const totalCount = digest ? digest.totalCount : offset + page.length + (page.length >= limit ? 1 : 0);
        const hasMore = digest
          ? offset + page.length < digest.totalCount
          : page.length >= limit;
        return {
          items: page,
          totalCount,
          hasMore,
          fromCache: false,
        };
      } catch (err) {
        if (err instanceof OfflineNetworkError && server && isOfflineCacheEnabled()) {
          const allCached = await cacheListMessages(server, accountId, folderRole, offset + limit + 1);
          const items = allCached.slice(offset, offset + limit);
          return {
            items,
            totalCount: allCached.length,
            hasMore: allCached.length > offset + items.length,
            fromCache: true,
          };
        }
        throw err;
      } finally {
        inFlightPageSync.delete(dedupKey);
      }
    })();

    inFlightPageSync.set(dedupKey, task);
    return task;
  },
  listMessagesChunked: async (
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
  ): Promise<EmailMessage[]> => {
    const firstChunkSize = options?.firstChunkSize ?? 50;
    const chunkSize = options?.chunkSize ?? 100;
    const maxTotal = options?.maxTotal ?? 500;
    const server = getActiveCacheServerUrl();

    if (isOfflineReadOnlyMode()) {
      const cached = server
        ? await cacheListMessages(server, accountId, folderRole)
        : [];
      options?.onChunk?.(cached, { offset: 0, hasMore: false });
      return cached;
    }

    const accumulated: EmailMessage[] = [];
    const seenIds = new Set<string>();
    let offset = 0;

    try {
      while (accumulated.length < maxTotal) {
        if (options?.signal?.aborted) return accumulated;
        const pageLimit = Math.min(
          offset === 0 ? firstChunkSize : chunkSize,
          maxTotal - accumulated.length
        );
        const qs = new URLSearchParams({
          folderRole,
          limit: String(pageLimit),
          offset: String(offset),
          includeBody: "false",
        });
        if (accountId) qs.set("accountId", accountId);

        const chunk = await apiFetch<EmailMessage[]>(`/messages?${qs.toString()}`);
        if (options?.signal?.aborted) return accumulated;

        if (server && chunk.length > 0) {
          void cacheMessages(server, chunk);
        }

        for (const item of chunk) {
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            accumulated.push(item);
          }
        }

        const hasMore =
          chunk.length >= pageLimit && accumulated.length < maxTotal;
        options?.onChunk?.([...accumulated], { offset, hasMore });

        if (!hasMore) break;
        offset += chunk.length;
      }

      if (server && !options?.signal?.aborted) {
        void cachePruneMissingInFolder(server, accountId, folderRole, seenIds);
      }
      return accumulated;
    } catch (err) {
      if (err instanceof OfflineNetworkError && server && isOfflineCacheEnabled()) {
        const cached = await cacheListMessages(server, accountId, folderRole);
        options?.onChunk?.(cached, { offset: 0, hasMore: false });
        return cached;
      }
      throw err;
    }
  },
  listMessages: (accountId: string | null, folderRole: string) =>
    remoteMailApi.listMessagesChunked(accountId, folderRole),
  getMessageDetail: async (messageId: string): Promise<EmailMessage> => {
    const server = getActiveCacheServerUrl();
    if (server && isOfflineCacheEnabled()) {
      const cached = await cacheGetMessage(server, messageId);
      if (cached && (cached.bodyText || cached.bodyHtml)) {
        return cached;
      }
    }
    return readWithCache(
      () => apiFetch<EmailMessage>(`/messages/${encodeURIComponent(messageId)}`),
      (srv, data) => cacheMessages(srv, [data]),
      async (srv) => {
        const cached = await cacheGetMessage(srv, messageId);
        if (!cached) throw new Error("本地离线缓存中暂无该邮件正文");
        return cached;
      }
    );
  },
  getMessagesByIds: async (messageIds: string[]): Promise<EmailMessage[]> => {
    const unique = Array.from(new Set(messageIds)).filter(Boolean);
    if (unique.length === 0) return [];
    const server = getActiveCacheServerUrl();
    const cachedWithBody: EmailMessage[] = [];
    const missingIds: string[] = [];

    if (server && isOfflineCacheEnabled()) {
      const cachedList = await cacheGetMessagesByIds(server, unique);
      const cachedMap = new Map(cachedList.map((m) => [m.id, m]));
      for (const id of unique) {
        const hit = cachedMap.get(id);
        if (hit && (hit.bodyText || hit.bodyHtml)) {
          cachedWithBody.push(hit);
        } else {
          missingIds.push(id);
        }
      }
      if (missingIds.length === 0) {
        return cachedWithBody;
      }
    } else {
      missingIds.push(...unique);
    }

    const fetched = await readWithCache(
      async () => {
        const out: EmailMessage[] = [];
        for (let i = 0; i < missingIds.length; i += 50) {
          const batch = missingIds.slice(i, i + 50);
          const part = await apiFetch<EmailMessage[]>("/messages/bodies", {
            method: "POST",
            body: JSON.stringify({ messageIds: batch }),
          });
          out.push(...part);
        }
        return out;
      },
      (srv, data) => cacheMessages(srv, data),
      (srv) => cacheGetMessagesByIds(srv, missingIds)
    );
    return [...cachedWithBody, ...fetched];
  },
  listThreadMessages: (threadId: string) =>
    readWithCache(
      () =>
        apiFetch<EmailMessage[]>(`/threads/${encodeURIComponent(threadId)}`),
      (server, data) => cacheMessages(server, data),
      (server) => cacheListThreadMessages(server, threadId)
    ),
  searchMessages: (query: string) =>
    readWithCache(
      () =>
        apiFetch<EmailMessage[]>(
          `/messages/search?q=${encodeURIComponent(query)}&limit=100&includeBody=false`
        ),
      (server, data) => cacheMessages(server, data),
      (server) => cacheSearchMessages(server, query)
    ),
  getAttachmentBlob: (messageId: string, filename: string) =>
    readWithCache(
      () =>
        apiFetch<AttachmentBlob>(
          `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(filename)}`,
          undefined,
          { timeoutMs: 60000 }
        ),
      (server, data) => cachePutAttachment(server, messageId, filename, data),
      (server) => cacheGetAttachment(server, messageId, filename)
    ),
  getAttachmentDownloadUrl: (messageId: string, filename: string): string => {
    const sess = getRemoteSession();
    if (!sess) return "";
    return `${sess.serverUrl}/api/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(filename)}?download=1&token=${encodeURIComponent(sess.token)}`;
  },
  syncAccount: (accountId: string, limit = 50, silent = false) =>
    apiFetch<SyncReport>(
      `/accounts/${encodeURIComponent(accountId)}/sync?limit=${limit}`,
      { method: "POST" },
      { isWrite: true, timeoutMs: 120000, silent }
    ),
  syncAllHistory: (accountId: string, batchSize = 50) =>
    apiFetch<SyncReport>(
      `/accounts/${encodeURIComponent(accountId)}/sync-all?batchSize=${batchSize}`,
      { method: "POST" },
      { isWrite: true, timeoutMs: 300000 }
    ),
  sendEmail: (req: SendMailRequest) =>
    apiFetch<EmailMessage>(
      "/send",
      {
        method: "POST",
        body: JSON.stringify(req),
      },
      { isWrite: true, timeoutMs: 60000 }
    ),
  listOutbox: () =>
    readWithCache(
      () => apiFetch<OutboxItem[]>("/outbox"),
      (server, data) => cachePutKv(server, "outbox", data),
      async (server) => (await cacheGetKv<OutboxItem[]>(server, "outbox")) ?? []
    ),
  flushOutbox: () =>
    apiFetch<number>("/outbox/flush", { method: "POST" }, { isWrite: true, timeoutMs: 60000 }),
  setMessageRead: async (messageId: string, isRead: boolean) => {
    await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/read`,
      { method: "POST", body: JSON.stringify({ isRead }) },
      { isWrite: true }
    );
    const server = getActiveCacheServerUrl();
    if (server) void cachePatchMessage(server, messageId, { isRead });
  },
  batchSetRead: async (messageIds: string[], isRead: boolean) => {
    const n = await apiFetch<number>(
      "/messages/batch-read",
      {
        method: "POST",
        body: JSON.stringify({ messageIds, isRead }),
      },
      { isWrite: true }
    );
    const server = getActiveCacheServerUrl();
    if (server) {
      messageIds.forEach((id) => void cachePatchMessage(server, id, { isRead }));
    }
    return n;
  },
  toggleStar: async (messageId: string) => {
    const next = await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/star`,
      { method: "POST" },
      { isWrite: true }
    );
    const server = getActiveCacheServerUrl();
    if (server) void cachePatchMessage(server, messageId, { isStarred: next });
    return next;
  },
  deleteMessage: async (messageId: string) => {
    await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}`,
      { method: "DELETE" },
      { isWrite: true, timeoutMs: 60000 }
    );
    const server = getActiveCacheServerUrl();
    if (server) await cacheRemoveMessage(server, messageId);
  },
  batchDeleteMessages: async (messageIds: string[]) => {
    const n = await apiFetch<number>(
      "/messages/batch-delete",
      {
        method: "POST",
        body: JSON.stringify({ messageIds }),
      },
      { isWrite: true, timeoutMs: 60000 }
    );
    const server = getActiveCacheServerUrl();
    if (server) {
      await cacheRemoveMessages(server, messageIds);
    }
    return n;
  },
  listRules: () =>
    readWithCache(
      () => apiFetch<MailRule[]>("/rules"),
      (server, data) => cachePutKv(server, "rules", data),
      async (server) => (await cacheGetKv<MailRule[]>(server, "rules")) ?? []
    ),
  addRule: (input: NewRuleInput) =>
    apiFetch<MailRule>(
      "/rules",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      { isWrite: true }
    ),
  toggleRule: (ruleId: string) =>
    apiFetch<boolean>(
      `/rules/${encodeURIComponent(ruleId)}/toggle`,
      { method: "POST" },
      { isWrite: true }
    ),
  deleteRule: async (ruleId: string) => {
    await apiFetch<boolean>(
      `/rules/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
      { isWrite: true }
    );
  },
  getUnreadCounts: (accountId: string | null) => {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
    const key = `unread:${accountId || "all"}`;
    return readWithCache(
      () => apiFetch<UnreadCounts>(`/counts/unread${qs}`),
      (server, data) => cachePutKv(server, key, data),
      async (server) =>
        (await cacheGetKv<UnreadCounts>(server, key)) ??
        cacheComputeUnreadCounts(server, accountId)
    );
  },
  markAllRead: (accountId: string | null, folderRole: string) =>
    apiFetch<number>(
      "/messages/mark-all-read",
      {
        method: "POST",
        body: JSON.stringify({ accountId, folderRole }),
      },
      { isWrite: true }
    ),
  saveDraft: (input: SaveDraftInput) =>
    apiFetch<string>(
      "/drafts",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      { isWrite: true }
    ),
  deleteDraft: async (draftId: string) => {
    await apiFetch<boolean>(
      `/drafts/${encodeURIComponent(draftId)}`,
      { method: "DELETE" },
      { isWrite: true }
    );
  },
  listContacts: (limit = 200) =>
    readWithCache(
      () => apiFetch<ContactItem[]>(`/contacts?limit=${limit}`),
      (server, data) => cachePutKv(server, "contacts", data),
      async (server) => (await cacheGetKv<ContactItem[]>(server, "contacts")) ?? []
    ),
  togglePin: (messageId: string) =>
    apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/pin`,
      { method: "POST" },
      { isWrite: true }
    ),
  listPinnedIds: () =>
    readWithCache(
      () => apiFetch<string[]>("/pins"),
      (server, data) => cachePutKv(server, "pins", data),
      async (server) => (await cacheGetKv<string[]>(server, "pins")) ?? []
    ),
  setSnooze: async (messageId: string, untilIso: string | null) => {
    await apiFetch<boolean>(
      `/messages/${encodeURIComponent(messageId)}/snooze`,
      { method: "POST", body: JSON.stringify({ untilIso }) },
      { isWrite: true }
    );
  },
  getAppPref: (key: string) =>
    readWithCache(
      () => apiFetch<string | null>(`/prefs/${encodeURIComponent(key)}`),
      (server, data) => cachePutKv(server, `pref:${key}`, data),
      async (server) => (await cacheGetKv<string | null>(server, `pref:${key}`)) ?? null
    ),
  setAppPref: async (key: string, value: string) => {
    await apiFetch<boolean>(
      `/prefs/${encodeURIComponent(key)}`,
      {
        method: "PUT",
        body: JSON.stringify({ value }),
      },
      { isWrite: true }
    );
    const server = getActiveCacheServerUrl();
    if (server) void cachePutKv(server, `pref:${key}`, value);
  },
  exportFolderMbox: (accountId: string | null, folderRole: string) => {
    const qs = new URLSearchParams({ folderRole });
    if (accountId) qs.set("accountId", accountId);
    return apiFetch<string>(`/export/mbox?${qs.toString()}`, undefined, {
      timeoutMs: 60000,
    });
  },
  fetchRemoteFolders: (accountId: string) =>
    apiFetch<string[]>(
      `/accounts/${encodeURIComponent(accountId)}/remote-folders`
    ),
  syncHeadersFast: (accountId: string, limit = 100) =>
    apiFetch<number>(
      `/accounts/${encodeURIComponent(accountId)}/sync-headers?limit=${limit}`,
      { method: "POST" },
      { isWrite: true, timeoutMs: 60000 }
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
    return apiFetch<SavedAttachmentItem>(
      "/attachments/saved",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
      { isWrite: true, timeoutMs: 60000 }
    );
  },

  async downloadSavedAttachment(id: string): Promise<AttachmentBlob> {
    return apiFetch<AttachmentBlob>(
      `/attachments/saved/${encodeURIComponent(id)}/download`,
      undefined,
      { timeoutMs: 60000 }
    );
  },

  async deleteSavedAttachment(id: string): Promise<void> {
    await apiFetch(
      `/attachments/saved/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      { isWrite: true }
    );
  },
};
