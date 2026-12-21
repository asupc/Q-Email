import type {
  AttachmentBlob,
  EmailMessage,
  UnreadCounts,
} from "../types/mail";

const DB_NAME = "q-email-offline-cache";
const DB_VERSION = 1;
const STORE_KV = "kv";
const STORE_MESSAGES = "messages";
const STORE_ATTACHMENTS = "attachments";

const KEY_CACHE_ENABLED = "q-email-offline-cache-enabled";
const KEY_LAST_SYNC_PREFIX = "q-email-offline-cache-last-sync:";
const MAX_CACHED_ATTACHMENT_BASE64_LEN = 14 * 1024 * 1024; // ~10 MB raw

interface KvEntry {
  id: string;
  serverUrl: string;
  key: string;
  value: unknown;
  updatedAt: string;
}

interface MessageEntry {
  id: string;
  serverUrl: string;
  messageId: string;
  message: EmailMessage;
  updatedAt: string;
}

interface AttachmentEntry {
  id: string;
  serverUrl: string;
  messageId: string;
  filename: string;
  blob: AttachmentBlob;
  approxBytes: number;
  updatedAt: string;
}

export interface OfflineCacheStats {
  enabled: boolean;
  messageCount: number;
  attachmentCount: number;
  estimatedBytes: number;
  lastSyncedAt: string | null;
}

function normalizeServer(serverUrl: string): string {
  return serverUrl.trim().replace(/\/+$/, "");
}

function makeKvId(serverUrl: string, key: string): string {
  return `${normalizeServer(serverUrl)}::${key}`;
}

function makeMsgId(serverUrl: string, messageId: string): string {
  return `${normalizeServer(serverUrl)}::${messageId}`;
}

function makeAttId(
  serverUrl: string,
  messageId: string,
  filename: string
): string {
  return `${normalizeServer(serverUrl)}::${messageId}::${filename}`;
}

export function isOfflineCacheEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY_CACHE_ENABLED);
    return raw !== "0";
  } catch {
    return true;
  }
}

export function setOfflineCacheEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(KEY_CACHE_ENABLED, enabled ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

export function getCacheLastSyncedAt(serverUrl: string): string | null {
  if (!serverUrl) return null;
  try {
    return localStorage.getItem(
      KEY_LAST_SYNC_PREFIX + normalizeServer(serverUrl)
    );
  } catch {
    return null;
  }
}

function touchLastSyncedAt(serverUrl: string): void {
  if (!serverUrl) return;
  try {
    localStorage.setItem(
      KEY_LAST_SYNC_PREFIX + normalizeServer(serverUrl),
      new Date().toISOString()
    );
  } catch {
    // ignore storage errors
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memMessagesByServer = new Map<string, Map<string, EmailMessage>>();

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_KV)) {
          const store = db.createObjectStore(STORE_KV, { keyPath: "id" });
          store.createIndex("serverUrl", "serverUrl", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
          const store = db.createObjectStore(STORE_MESSAGES, { keyPath: "id" });
          store.createIndex("serverUrl", "serverUrl", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
          const store = db.createObjectStore(STORE_ATTACHMENTS, {
            keyPath: "id",
          });
          store.createIndex("serverUrl", "serverUrl", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function cachePutKv<T>(
  serverUrl: string,
  key: string,
  value: T
): Promise<void> {
  if (!isOfflineCacheEnabled() || !serverUrl) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    const norm = normalizeServer(serverUrl);
    const tx = db.transaction(STORE_KV, "readwrite");
    const entry: KvEntry = {
      id: makeKvId(norm, key),
      serverUrl: norm,
      key,
      value,
      updatedAt: new Date().toISOString(),
    };
    tx.objectStore(STORE_KV).put(entry);
    await txDone(tx);
    touchLastSyncedAt(norm);
  } catch {
    // non-fatal cache error
  }
}

export async function cacheGetKv<T>(
  serverUrl: string,
  key: string
): Promise<T | undefined> {
  if (!serverUrl) return undefined;
  const db = await openCacheDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_KV, "readonly");
    const entry = (await reqToPromise(
      tx.objectStore(STORE_KV).get(makeKvId(serverUrl, key))
    )) as KvEntry | undefined;
    return entry ? (entry.value as T) : undefined;
  } catch {
    return undefined;
  }
}

export async function cacheMessages(
  serverUrl: string,
  messages: EmailMessage[]
): Promise<void> {
  if (!isOfflineCacheEnabled() || !serverUrl || messages.length === 0) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    const norm = normalizeServer(serverUrl);
    const memMap = await ensureServerMemMap(norm);
    const now = new Date().toISOString();
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    const store = tx.objectStore(STORE_MESSAGES);
    for (const message of messages) {
      const id = makeMsgId(norm, message.id);
      const isSummaryOnly = !message.bodyText && !message.bodyHtml;
      let mergedMessage = message;
      if (isSummaryOnly) {
        const prev = memMap.get(message.id);
        if (prev && (prev.bodyText || prev.bodyHtml)) {
          mergedMessage = {
            ...message,
            bodyText: prev.bodyText,
            bodyHtml: prev.bodyHtml,
          };
        }
      }
      memMap.set(message.id, mergedMessage);
      const entry: MessageEntry = {
        id,
        serverUrl: norm,
        messageId: message.id,
        message: mergedMessage,
        updatedAt: now,
      };
      store.put(entry);
    }
    await txDone(tx);
    touchLastSyncedAt(norm);
  } catch {
    // non-fatal cache error
  }
}

export async function cacheGetMessage(
  serverUrl: string,
  messageId: string
): Promise<EmailMessage | null> {
  if (!serverUrl || !messageId) return null;
  const memMap = await ensureServerMemMap(serverUrl);
  return memMap.get(messageId) ?? null;
}

export async function cacheGetMessagesByIds(
  serverUrl: string,
  messageIds: string[]
): Promise<EmailMessage[]> {
  if (!serverUrl || messageIds.length === 0) return [];
  const memMap = await ensureServerMemMap(serverUrl);
  const out: EmailMessage[] = [];
  for (const id of messageIds) {
    const m = memMap.get(id);
    if (m) out.push(m);
  }
  return out;
}

export async function cachePruneMissingInFolder(
  serverUrl: string,
  accountId: string | null,
  folderRole: string,
  validIds: Set<string>
): Promise<void> {
  if (!isOfflineCacheEnabled() || !serverUrl) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    const norm = normalizeServer(serverUrl);
    const memMap = await ensureServerMemMap(norm);
    const toDeleteIds: string[] = [];
    const toUnstar: EmailMessage[] = [];
    for (const m of memMap.values()) {
      if (accountId && m.accountId !== accountId) continue;
      const inFolder =
        folderRole === "starred" ? m.isStarred : m.folderRole === folderRole;
      if (inFolder && !validIds.has(m.id)) {
        if (folderRole === "starred") {
          const updated = { ...m, isStarred: false };
          memMap.set(m.id, updated);
          toUnstar.push(updated);
        } else {
          memMap.delete(m.id);
          toDeleteIds.push(m.id);
        }
      }
    }
    if (toDeleteIds.length === 0 && toUnstar.length === 0) return;
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    const store = tx.objectStore(STORE_MESSAGES);
    const now = new Date().toISOString();
    for (const mid of toDeleteIds) {
      store.delete(makeMsgId(norm, mid));
    }
    for (const m of toUnstar) {
      store.put({
        id: makeMsgId(norm, m.id),
        serverUrl: norm,
        messageId: m.id,
        message: m,
        updatedAt: now,
      });
    }
    await txDone(tx);
  } catch {
    // non-fatal cache prune error
  }
}

async function ensureServerMemMap(
  serverUrl: string
): Promise<Map<string, EmailMessage>> {
  const norm = normalizeServer(serverUrl);
  const existing = memMessagesByServer.get(norm);
  if (existing) return existing;
  const map = new Map<string, EmailMessage>();
  const db = await openCacheDb();
  if (db) {
    try {
      const tx = db.transaction(STORE_MESSAGES, "readonly");
      const index = tx.objectStore(STORE_MESSAGES).index("serverUrl");
      const entries = (await reqToPromise(
        index.getAll(norm)
      )) as MessageEntry[];
      for (const e of entries) {
        map.set(e.message.id, e.message);
      }
    } catch {
      // ignore
    }
  }
  memMessagesByServer.set(norm, map);
  return map;
}

async function listAllMessagesForServer(
  serverUrl: string
): Promise<EmailMessage[]> {
  if (!serverUrl) return [];
  const map = await ensureServerMemMap(serverUrl);
  return Array.from(map.values());
}

function cmpDescAscii(a: string, b: string): number {
  if (a === b) return 0;
  return b > a ? 1 : -1;
}

/**
 * 与后端 Rust MailDatabase::get_folder_digest 完全一致的 64-bit FNV-1a 指纹算法。
 * 用于在拉取服务端邮件前先做零成本比对，无变化时直接命中本地缓存。
 */
export function computeMessagesFingerprint(messages: EmailMessage[]): string {
  const MASK64 = BigInt("0xffffffffffffffff");
  const PRIME = BigInt("0x100000001b3");
  let hash = BigInt("0xcbf29ce484222325");
  for (const m of messages) {
    const line = `${m.id}|${m.isRead ? 1 : 0}|${m.isStarred ? 1 : 0}|${m.folderRole}|${m.dateIso}|${m.hasAttachments ? 1 : 0}
`;
    for (let i = 0; i < line.length; i += 1) {
      hash ^= BigInt(line.charCodeAt(i) & 0xff);
      hash = (hash * PRIME) & MASK64;
    }
  }
  return hash.toString(16).padStart(16, "0");
}

export async function cacheListMessages(
  serverUrl: string,
  accountId: string | null,
  folderRole: string,
  limit = 5000
): Promise<EmailMessage[]> {
  const all = await listAllMessagesForServer(serverUrl);
  return all
    .filter((m) => {
      if (accountId && m.accountId !== accountId) return false;
      if (folderRole === "starred") return m.isStarred;
      return m.folderRole === folderRole;
    })
    .sort((a, b) => cmpDescAscii(a.dateIso, b.dateIso) || cmpDescAscii(a.id, b.id))
    .slice(0, limit);
}

export async function cacheListThreadMessages(
  serverUrl: string,
  threadId: string
): Promise<EmailMessage[]> {
  const all = await listAllMessagesForServer(serverUrl);
  return all
    .filter((m) => m.threadId === threadId)
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}

export async function cacheSearchMessages(
  serverUrl: string,
  query: string
): Promise<EmailMessage[]> {
  const all = await listAllMessagesForServer(serverUrl);
  const q = query.trim().toLowerCase();
  const matched = !q
    ? all
    : all.filter(
        (m) =>
          m.subject.toLowerCase().includes(q) ||
          m.fromName.toLowerCase().includes(q) ||
          m.fromEmail.toLowerCase().includes(q) ||
          m.toRecipients.toLowerCase().includes(q) ||
          m.bodyText.toLowerCase().includes(q)
      );
  return matched
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
    .slice(0, 150);
}

export async function cacheComputeUnreadCounts(
  serverUrl: string,
  accountId: string | null
): Promise<UnreadCounts> {
  const all = await listAllMessagesForServer(serverUrl);
  const byAccount: Record<string, number> = {};
  const byFolder: Record<string, number> = {};
  let totalInbox = 0;
  for (const m of all) {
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
}

export async function cachePatchMessage(
  serverUrl: string,
  messageId: string,
  patch: Partial<EmailMessage>
): Promise<void> {
  if (!isOfflineCacheEnabled() || !serverUrl) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    const id = makeMsgId(serverUrl, messageId);
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    const store = tx.objectStore(STORE_MESSAGES);
    const existing = (await reqToPromise(store.get(id))) as
      | MessageEntry
      | undefined;
    if (existing) {
      existing.message = { ...existing.message, ...patch };
      existing.updatedAt = new Date().toISOString();
      store.put(existing);
      const mem = memMessagesByServer.get(normalizeServer(serverUrl));
      if (mem) mem.set(messageId, existing.message);
    }
    await txDone(tx);
  } catch {
    // non-fatal
  }
}

export async function cacheRemoveMessages(
  serverUrl: string,
  messageIds: string[]
): Promise<void> {
  if (!serverUrl || messageIds.length === 0) return;
  const norm = normalizeServer(serverUrl);
  const mem = memMessagesByServer.get(norm);
  if (mem) {
    for (const id of messageIds) mem.delete(id);
  }
  const db = await openCacheDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    const store = tx.objectStore(STORE_MESSAGES);
    for (const id of messageIds) {
      store.delete(makeMsgId(norm, id));
    }
    await txDone(tx);
  } catch {
    // non-fatal
  }
}

export async function cacheRemoveMessage(
  serverUrl: string,
  messageId: string
): Promise<void> {
  return cacheRemoveMessages(serverUrl, [messageId]);
}

export async function cachePutAttachment(
  serverUrl: string,
  messageId: string,
  filename: string,
  blob: AttachmentBlob
): Promise<void> {
  if (!isOfflineCacheEnabled() || !serverUrl) return;
  if (blob.dataBase64.length > MAX_CACHED_ATTACHMENT_BASE64_LEN) return;
  const db = await openCacheDb();
  if (!db) return;
  try {
    const norm = normalizeServer(serverUrl);
    const tx = db.transaction(STORE_ATTACHMENTS, "readwrite");
    const entry: AttachmentEntry = {
      id: makeAttId(norm, messageId, filename),
      serverUrl: norm,
      messageId,
      filename,
      blob,
      approxBytes: Math.round((blob.dataBase64.length * 3) / 4),
      updatedAt: new Date().toISOString(),
    };
    tx.objectStore(STORE_ATTACHMENTS).put(entry);
    await txDone(tx);
  } catch {
    // non-fatal
  }
}

export async function cacheGetAttachment(
  serverUrl: string,
  messageId: string,
  filename: string
): Promise<AttachmentBlob | undefined> {
  if (!serverUrl) return undefined;
  const db = await openCacheDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_ATTACHMENTS, "readonly");
    const entry = (await reqToPromise(
      tx.objectStore(STORE_ATTACHMENTS).get(makeAttId(serverUrl, messageId, filename))
    )) as AttachmentEntry | undefined;
    return entry?.blob;
  } catch {
    return undefined;
  }
}

export async function getOfflineCacheStats(
  serverUrl?: string
): Promise<OfflineCacheStats> {
  const enabled = isOfflineCacheEnabled();
  const norm = serverUrl ? normalizeServer(serverUrl) : "";
  const lastSyncedAt = norm ? getCacheLastSyncedAt(norm) : null;
  const db = await openCacheDb();
  if (!db) {
    return {
      enabled,
      messageCount: 0,
      attachmentCount: 0,
      estimatedBytes: 0,
      lastSyncedAt,
    };
  }
  try {
    const tx = db.transaction(
      [STORE_MESSAGES, STORE_ATTACHMENTS],
      "readonly"
    );
    const msgStore = tx.objectStore(STORE_MESSAGES);
    const attStore = tx.objectStore(STORE_ATTACHMENTS);
    const msgs = (await reqToPromise(
      norm ? msgStore.index("serverUrl").getAll(norm) : msgStore.getAll()
    )) as MessageEntry[];
    const atts = (await reqToPromise(
      norm ? attStore.index("serverUrl").getAll(norm) : attStore.getAll()
    )) as AttachmentEntry[];

    let estimatedBytes = 0;
    for (const m of msgs) {
      estimatedBytes +=
        (m.message.subject?.length || 0) +
        (m.message.bodyText?.length || 0) +
        (m.message.bodyHtml?.length || 0) +
        256;
    }
    for (const a of atts) {
      estimatedBytes += a.approxBytes || 0;
    }
    return {
      enabled,
      messageCount: msgs.length,
      attachmentCount: atts.length,
      estimatedBytes,
      lastSyncedAt,
    };
  } catch {
    return {
      enabled,
      messageCount: 0,
      attachmentCount: 0,
      estimatedBytes: 0,
      lastSyncedAt,
    };
  }
}

export async function hasOfflineCache(serverUrl?: string): Promise<boolean> {
  const stats = await getOfflineCacheStats(serverUrl);
  return stats.messageCount > 0 || Boolean(stats.lastSyncedAt);
}

export async function clearOfflineCache(serverUrl?: string): Promise<void> {
  if (serverUrl) {
    memMessagesByServer.delete(normalizeServer(serverUrl));
  } else {
    memMessagesByServer.clear();
  }
  const db = await openCacheDb();
  const norm = serverUrl ? normalizeServer(serverUrl) : "";
  try {
    if (norm) {
      localStorage.removeItem(KEY_LAST_SYNC_PREFIX + norm);
    } else {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(KEY_LAST_SYNC_PREFIX)) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    }
  } catch {
    // ignore
  }
  if (!db) return;
  try {
    const tx = db.transaction(
      [STORE_KV, STORE_MESSAGES, STORE_ATTACHMENTS],
      "readwrite"
    );
    for (const storeName of [STORE_KV, STORE_MESSAGES, STORE_ATTACHMENTS]) {
      const store = tx.objectStore(storeName);
      if (!norm) {
        store.clear();
      } else {
        const keys = await reqToPromise(store.index("serverUrl").getAllKeys(norm));
        for (const key of keys) {
          store.delete(key);
        }
      }
    }
    await txDone(tx);
  } catch {
    // ignore
  }
}

export function formatCacheBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
