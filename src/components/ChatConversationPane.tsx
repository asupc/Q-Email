import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EmailHtmlFrame } from "./EmailHtmlFrame";
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Code2,
  CloudUpload,
  Download,
  ExternalLink,
  FolderOpen,
  Mail,
  MessageSquare,
  Paperclip,
  Pencil,
  Pin,
  RotateCcw,
  Send,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { getRemoteSession, isRemoteModeActive, serverVaultApi } from "../services/remoteApi";
import { mailApi } from "../services/tauriBridge";
import type {
  Account,
  EmailMessage,
  OutgoingAttachment,
  SendMailRequest,
} from "../types/mail";

export interface ContactConversation {
  peerEmail: string;
  displayName: string;
  defaultName: string;
  customTitle?: string;
  isPinned?: boolean;
  accountId: string;
  messages: EmailMessage[];
  lastMessage: EmailMessage;
  unreadCount: number;
  avatarColor: string;
}

const AVATAR_PALETTE = [
  "#2563EB",
  "#0D9488",
  "#7C3AED",
  "#DB2777",
  "#EA580C",
  "#059669",
  "#4F46E5",
  "#0284C7",
  "#CA8A04",
  "#DC2626",
];

function colorForEmail(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function extractFirstEmail(raw: string): string {
  if (!raw) return "";
  const angleMatch = raw.match(/<([^>]+)>/);
  const candidate = angleMatch ? angleMatch[1] : raw.split(/[,;]/)[0];
  return candidate.trim().toLowerCase();
}

const LOCAL_SENT_UID_THRESHOLD = 1_000_000_000_000;

/**
 * 合并“发信瞬间本地占位记录（uid >= 1e12）”与“IMAP 同步回来的真实已发送记录（uid < 1e12）”：
 * 若同账号、同主题、同收件人且时间差在 15 分钟以内，保留真实 IMAP 记录并剔除本地占位，彻底避免出现两条相同的已发消息。
 */
export function deduplicateSentMessages(list: EmailMessage[]): EmailMessage[] {
  if (list.length <= 1) return list;
  const realSent = list.filter(
    (m) => m.folderRole === "sent" && m.uid > 0 && m.uid < LOCAL_SENT_UID_THRESHOLD
  );
  if (realSent.length === 0) return list;

  return list.filter((m) => {
    if (m.folderRole !== "sent" || m.uid < LOCAL_SENT_UID_THRESHOLD) return true;
    const mTo = extractFirstEmail(m.toRecipients);
    const mSubj = m.subject.trim();
    const mTs = Date.parse(m.dateIso);
    const hasRealDup = realSent.some((r) => {
      if (r.accountId !== m.accountId) return false;
      if (r.subject.trim() !== mSubj) return false;
      const rTo = extractFirstEmail(r.toRecipients);
      if (mTo && rTo && mTo !== rTo) return false;
      const rTs = Date.parse(r.dateIso);
      if (!Number.isNaN(mTs) && !Number.isNaN(rTs)) {
        return Math.abs(rTs - mTs) <= 15 * 60 * 1000;
      }
      return true;
    });
    return !hasRealDup;
  });
}

export function isOutgoingMessage(
  msg: EmailMessage,
  accountMap: Map<string, Account>
): boolean {
  if (msg.folderRole === "sent") return true;
  const acc = accountMap.get(msg.accountId);
  if (!acc) return false;
  return msg.fromEmail.trim().toLowerCase() === acc.email.trim().toLowerCase();
}

export function buildContactConversations(
  messages: EmailMessage[],
  accountMap: Map<string, Account>,
  filterMode: "all" | "unread" | "attachments",
  searchQuery: string,
  customTitles?: Record<string, string>,
  pinnedPeers?: Set<string>
): ContactConversation[] {
  const groups = new Map<string, EmailMessage[]>();

  const dedupedMessages = deduplicateSentMessages(messages);
  for (const msg of dedupedMessages) {
    const outgoing = isOutgoingMessage(msg, accountMap);
    const peerEmail = outgoing
      ? extractFirstEmail(msg.toRecipients) || msg.fromEmail.trim().toLowerCase()
      : msg.fromEmail.trim().toLowerCase();
    if (!peerEmail) continue;
    const list = groups.get(peerEmail);
    if (list) {
      list.push(msg);
    } else {
      groups.set(peerEmail, [msg]);
    }
  }

  const q = searchQuery.trim().toLowerCase();
  const conversations: ContactConversation[] = [];

  for (const [peerEmail, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
    const lastMessage = sorted[sorted.length - 1];
    const unreadCount = sorted.filter(
      (m) => !isOutgoingMessage(m, accountMap) && !m.isRead
    ).length;

    if (filterMode === "unread" && unreadCount === 0) continue;
    if (filterMode === "attachments" && !sorted.some((m) => m.hasAttachments)) {
      continue;
    }

    const receivedSample = [...sorted]
      .reverse()
      .find(
        (m) =>
          !isOutgoingMessage(m, accountMap) &&
          m.fromName &&
          m.fromName.trim().toLowerCase() !== peerEmail
      );
    const defaultName =
      receivedSample?.fromName?.trim() ||
      peerEmail.split("@")[0] ||
      peerEmail;
    const customTitle = customTitles?.[peerEmail]?.trim() || undefined;
    const displayName = customTitle || defaultName;
    const isPinned = Boolean(pinnedPeers?.has(peerEmail));

    if (q) {
      const hay = `${displayName} ${defaultName} ${peerEmail} ${sorted
        .map((m) => `${m.subject} ${m.snippet}`)
        .join(" ")}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    conversations.push({
      peerEmail,
      displayName,
      defaultName,
      customTitle,
      isPinned,
      accountId: lastMessage.accountId,
      messages: sorted,
      lastMessage,
      unreadCount,
      avatarColor: colorForEmail(peerEmail),
    });
  }

  return conversations.sort((a, b) => {
    const ap = a.isPinned ? 1 : 0;
    const bp = b.isPinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return b.lastMessage.dateIso.localeCompare(a.lastMessage.dateIso);
  });
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 列表日期格式化：当天 HH:MM，当年 MM-DD，跨年 YYYY-MM-DD */
export function formatSmartDate(dateIso: string): string {
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return sameYear ? md : `${d.getFullYear()}-${md}`;
}

/** 会话气泡时间格式化：当天 HH:MM，当年 MM-DD HH:MM，跨年 YYYY-MM-DD HH:MM */
function formatChatTime(dateIso: string): string {
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (sameDay) return hm;
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return sameYear ? `${md} ${hm}` : `${d.getFullYear()}-${md} ${hm}`;
}

function normalizeReplySubject(subject: string): string {
  const trimmed = (subject || "").trim();
  if (!trimmed) return "Re: (无主题)";
  if (/^(re|回复)\s*[:：]/i.test(trimmed)) return trimmed;
  return `Re: ${trimmed}`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

interface ChatConversationPaneProps {
  conversation: ContactConversation | null;
  accountMap: Map<string, Account>;
  onSendQuickReply: (req: SendMailRequest) => Promise<void>;
  onOpenFullCompose: (lastMsg: EmailMessage) => void;
  onMarkConversationRead: (conv: ContactConversation) => Promise<void>;
  onMarkConversationUnread?: (conv: ContactConversation) => Promise<void>;
  onRenameConversation?: (peerEmail: string, newTitle: string) => void | Promise<void>;
  onTogglePinConversation?: (peerEmail: string) => void | Promise<void>;
  onToggleStar: (msg: EmailMessage) => void;
  onDeleteMessage?: (msg: EmailMessage) => void | Promise<void>;
  onDeleteConversation?: (conv: ContactConversation) => void | Promise<void>;
  onRequestBodies?: (messageIds: string[]) => void;
  onBack?: () => void;
  onOpenVault?: () => void;
  onOpenServerLogin?: () => void;
  defaultPlainMode?: boolean;
  defaultSendMode?: "re" | "new";
  defaultRemoteImages?: boolean;
  darkMode?: boolean;
  fontSize?: "sm" | "md" | "lg";
}

export const ChatConversationPane: React.FC<ChatConversationPaneProps> = ({
  conversation,
  accountMap,
  onSendQuickReply,
  onOpenFullCompose,
  onMarkConversationRead,
  onMarkConversationUnread,
  onRenameConversation,
  onTogglePinConversation,
  onToggleStar,
  onDeleteMessage,
  onDeleteConversation,
  onRequestBodies,
  onBack,
  onOpenVault,
  onOpenServerLogin,
  defaultPlainMode = false,
  defaultSendMode = "re",
  defaultRemoteImages = true,
  darkMode = false,
  fontSize = "md",
}) => {
  const [replyText, setReplyText] = useState("");
  const [sendMode, setSendMode] = useState<"re" | "new">(defaultSendMode);
  const [customSubject, setCustomSubject] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [sending, setSending] = useState(false);
  const [plainTextIds, setPlainTextIds] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState<number>(20);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [vaultSavingKey, setVaultSavingKey] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentWrapperRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const lastPeerRef = useRef<string | null>(null);
  const lastMsgIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);

  const snapToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom <= 60;
  }, []);

  useEffect(() => {
    setSendMode(defaultSendMode);
  }, [defaultSendMode]);

  // 切换会话时重置局部状态，并在绘制前瞬间定位到最新消息底部（无滚动动画）
  useLayoutEffect(() => {
    const peer = conversation?.peerEmail ?? null;
    if (peer !== lastPeerRef.current) {
      lastPeerRef.current = peer;
      lastMsgIdRef.current = conversation?.lastMessage.id ?? null;
      stickToBottomRef.current = true;
      setPlainTextIds(new Set());
      setSavedNotice(null);
      setDownloadError(null);
      setAttachError(null);
      setCustomSubject("");
      setEditingTitle(false);
      setAttachments([]);
      setSendMode(defaultSendMode);
      setVisibleCount(20);
      snapToBottom();
      requestAnimationFrame(snapToBottom);
    }
  }, [conversation?.peerEmail, defaultSendMode, snapToBottom]);

  // 同一会话收到新消息或刚发送消息时，若当前贴近底部则瞬间定位到最新一条
  useLayoutEffect(() => {
    const latestId = conversation?.lastMessage.id ?? null;
    if (!latestId || latestId === lastMsgIdRef.current) return;
    lastMsgIdRef.current = latestId;
    if (stickToBottomRef.current) {
      snapToBottom();
      requestAnimationFrame(snapToBottom);
    }
  }, [conversation?.lastMessage.id, snapToBottom]);

  // 监听气泡区高度变化（异步正文补全 / iframe 高度展开），只要用户未主动上滑就始终贴底展示最新消息
  useEffect(() => {
    const content = contentWrapperRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        snapToBottom();
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [conversation?.peerEmail, snapToBottom]);

  useEffect(() => {
    const preventWindowDrop = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener("dragover", preventWindowDrop);
    window.addEventListener("drop", preventWindowDrop);
    return () => {
      window.removeEventListener("dragover", preventWindowDrop);
      window.removeEventListener("drop", preventWindowDrop);
    };
  }, []);

  const replySubject = useMemo(() => {
    if (!conversation) return "";
    return normalizeReplySubject(conversation.lastMessage.subject);
  }, [conversation]);

  const visibleMessages = useMemo(() => {
    if (!conversation) return [];
    const total = conversation.messages.length;
    if (total <= visibleCount) return conversation.messages;
    return conversation.messages.slice(total - visibleCount);
  }, [conversation, visibleCount]);

  const hiddenOlderCount = conversation
    ? Math.max(0, conversation.messages.length - visibleMessages.length)
    : 0;

  const missingBodyKey = useMemo(
    () =>
      visibleMessages
        .filter((m) => !m.bodyText && !m.bodyHtml)
        .map((m) => m.id)
        .join(","),
    [visibleMessages]
  );

  useEffect(() => {
    if (!onRequestBodies || !missingBodyKey) return;
    onRequestBodies(missingBodyKey.split(","));
  }, [missingBodyKey, onRequestBodies]);

  if (!conversation) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-[#F8FAFC] text-slate-400 dark:bg-slate-950 dark:text-slate-500">
        <MessageSquare className="mb-3 h-10 w-10 stroke-[1.5]" />
        <p className="text-sm font-medium">选择一个联系人查看会话</p>
        <p className="mt-1 text-xs">同一个邮箱的收发邮件已自动归纳为聊天形式</p>
      </main>
    );
  }

  const togglePlainMode = (id: string) => {
    setPlainTextIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDownloadAttachment = async (messageId: string, filename: string) => {
    const key = `${messageId}:${filename}`;
    setDownloadingKey(key);
    setDownloadError(null);
    try {
      const savedPath = await mailApi.saveAttachmentToDisk(messageId, filename);
      setSavedNotice(savedPath);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleSaveAttachmentToServer = async (
    msg: EmailMessage,
    filename: string,
    contentType: string
  ) => {
    if (!getRemoteSession()) {
      setDownloadError("请先连接个人私有服务器后再保存附件到云端");
      onOpenServerLogin?.();
      return;
    }
    const key = `${msg.id}:${filename}`;
    setVaultSavingKey(key);
    setDownloadError(null);
    try {
      const sourceFrom = msg.fromName
        ? `${msg.fromName} <${msg.fromEmail}>`
        : msg.fromEmail;
      if (isRemoteModeActive()) {
        await serverVaultApi.saveAttachmentToServer({
          filename,
          contentType,
          sourceMessageId: msg.id,
          sourceSubject: msg.subject,
          sourceFrom,
        });
      } else {
        const blob = await mailApi.getAttachmentBlob(msg.id, filename);
        await serverVaultApi.saveAttachmentToServer({
          filename: blob.filename,
          contentType: blob.contentType,
          dataBase64: blob.dataBase64,
          sourceMessageId: msg.id,
          sourceSubject: msg.subject,
          sourceFrom,
        });
      }
      setSavedNotice(`服务器附件库：${filename}`);
      if (onOpenVault) {
        // 保持静默提示，用户可在顶部打开附件库查看
      }
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultSavingKey(null);
    }
  };

  const appendDomFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachError(null);
    const loaded: OutgoingAttachment[] = [];
    for (const f of files) {
      if (f.size > 25 * 1024 * 1024) {
        setAttachError(`附件「${f.name}」超过 25 MB 上限`);
        continue;
      }
      try {
        const b64 = await fileToBase64(f);
        loaded.push({
          filename: f.name || `attachment-${Date.now()}`,
          contentType: f.type || "application/octet-stream",
          dataBase64: b64,
        });
      } catch {
        setAttachError(`读取文件「${f.name}」失败（暂不支持拖入文件夹）`);
      }
    }
    if (loaded.length > 0) {
      setAttachments((prev) => [...prev, ...loaded]);
    }
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    await appendDomFiles(files);
    e.target.value = "";
  };

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    await appendDomFiles(files);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void appendDomFiles(files);
    }
  };

  const handleSend = async () => {
    const body = replyText.trim();
    if ((!body && attachments.length === 0) || sending) return;
    const finalSubject =
      sendMode === "new" ? customSubject.trim() || "(无主题)" : replySubject;
    const finalBodyText =
      body ||
      (attachments.length > 0
        ? `[附件] ${attachments.map((a) => a.filename).join(", ")}`
        : "");
    setSending(true);
    setAttachError(null);
    try {
      await onSendQuickReply({
        accountId: conversation.accountId,
        to: [conversation.peerEmail],
        cc: [],
        bcc: [],
        subject: finalSubject,
        bodyText: finalBodyText,
        bodyHtml: finalBodyText
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/\n/g, "<br/>"),
        attachments,
      });
      setReplyText("");
      setAttachments([]);
      if (sendMode === "new") {
        setCustomSubject("");
      }
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <main
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className="relative flex min-w-0 flex-1 flex-col bg-[#F4F6F9] dark:bg-slate-950"
    >
      {isDraggingFiles && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-blue-600/10 backdrop-blur-[1px]">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-blue-500 bg-white/95 px-8 py-6 text-blue-700 shadow-xl dark:bg-slate-900/95 dark:text-blue-300">
            <Upload className="h-7 w-7" />
            <p className="text-sm font-semibold">松开鼠标，添加为本条邮件附件</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              支持同时拖入多个文件（单文件上限 25 MB）
            </p>
          </div>
        </div>
      )}
      {/* 会话顶部栏 */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-3 py-3 md:px-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-2.5 md:gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 md:hidden dark:text-slate-300 dark:hover:bg-slate-800"
              title="返回联系人列表"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white shadow-sm"
            style={{ backgroundColor: conversation.avatarColor }}
          >
            {conversation.displayName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            {editingTitle ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void onRenameConversation?.(conversation.peerEmail, titleDraft.trim());
                  setEditingTitle(false);
                }}
                className="flex items-center gap-1"
              >
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditingTitle(false);
                  }}
                  placeholder={conversation.defaultName}
                  className="w-40 rounded border border-blue-400 bg-white px-2 py-0.5 text-xs font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-blue-500 sm:w-52 dark:border-blue-500 dark:bg-slate-800 dark:text-slate-100"
                />
                <button
                  type="submit"
                  title="保存会话标题"
                  className="rounded p-1 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                {conversation.customTitle && (
                  <button
                    type="button"
                    onClick={() => {
                      void onRenameConversation?.(conversation.peerEmail, "");
                      setEditingTitle(false);
                    }}
                    title="恢复默认名称"
                    className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditingTitle(false)}
                  title="取消"
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-1.5">
                {conversation.isPinned && (
                  <Pin className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                )}
                <h2
                  onDoubleClick={() => {
                    if (!onRenameConversation) return;
                    setTitleDraft(conversation.customTitle ?? conversation.displayName);
                    setEditingTitle(true);
                  }}
                  title={onRenameConversation ? "双击修改会话标题" : undefined}
                  className="cursor-pointer truncate text-sm font-bold text-slate-900 dark:text-slate-100"
                >
                  {conversation.displayName}
                </h2>
                {onRenameConversation && (
                  <button
                    type="button"
                    onClick={() => {
                      setTitleDraft(conversation.customTitle ?? conversation.displayName);
                      setEditingTitle(true);
                    }}
                    title="修改会话标题"
                    className="rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800 dark:hover:text-blue-400"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {conversation.messages.length} 封往来
                </span>
              </div>
            )}
            <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {conversation.peerEmail}
              {conversation.customTitle && conversation.defaultName !== conversation.customTitle
                ? ` · 原名：${conversation.defaultName}`
                : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onTogglePinConversation && (
            <button
              type="button"
              onClick={() => void onTogglePinConversation(conversation.peerEmail)}
              title={conversation.isPinned ? "取消置顶会话" : "置顶该会话"}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition ${
                conversation.isPinned
                  ? "border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{conversation.isPinned ? "已置顶" : "置顶"}</span>
            </button>
          )}
          {conversation.unreadCount > 0 ? (
            <button
              type="button"
              onClick={() => void onMarkConversationRead(conversation)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <CheckCheck className="h-3.5 w-3.5 text-blue-600" />
              标为已读
            </button>
          ) : (
            onMarkConversationUnread && (
              <button
                type="button"
                onClick={() => void onMarkConversationUnread(conversation)}
                title="将本会话标为未读"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Mail className="h-3.5 w-3.5 text-slate-500" />
                <span className="hidden sm:inline">标为未读</span>
              </button>
            )
          )}
          <button
            type="button"
            onClick={() => onOpenFullCompose(conversation.lastMessage)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            title="打开完整写信窗口（支持抄送/密送/附件）"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            完整回复
          </button>
          {onDeleteConversation && (
            <button
              type="button"
              onClick={() => void onDeleteConversation(conversation)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/40"
              title="删除此会话全部邮件（同步删除服务器与邮箱账号数据）"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">删除会话</span>
            </button>
          )}
        </div>
      </div>

      {(savedNotice || downloadError) && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-5 py-2 text-xs ${
            downloadError
              ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300"
              : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
          }`}
        >
          <span className="truncate">
            {downloadError ? `附件下载失败：${downloadError}` : `附件已保存到：${savedNotice}`}
          </span>
          {savedNotice && !downloadError && (
            <button
              type="button"
              onClick={() => void mailApi.revealInFolder(savedNotice)}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-300 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-white dark:border-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200"
            >
              <FolderOpen className="h-3 w-3" />
              打开位置
            </button>
          )}
        </div>
      )}

      {/* 聊天气泡流（默认展示最新 20 封，切换会话瞬间贴底展示最新消息） */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-5 py-5"
      >
        <div ref={contentWrapperRef}>
        <div key={conversation.peerEmail} className="animate-pane-enter space-y-4">
        {hiddenOlderCount > 0 && (
          <div className="flex items-center justify-center gap-2 pb-1">
            <button
              type="button"
              onClick={() => {
                stickToBottomRef.current = false;
                setVisibleCount((c) => c + 20);
              }}
              className="rounded-full border border-slate-200 bg-white px-3.5 py-1 text-[11px] font-medium text-blue-600 shadow-sm transition hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-400 dark:hover:bg-slate-800"
            >
              加载更早的 {Math.min(20, hiddenOlderCount)} 封（还有 {hiddenOlderCount} 封历史）
            </button>
            {hiddenOlderCount > 20 && (
              <button
                type="button"
                onClick={() => {
                  stickToBottomRef.current = false;
                  setVisibleCount(conversation.messages.length);
                }}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] text-slate-500 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                全部展开
              </button>
            )}
          </div>
        )}
        {visibleMessages.map((msg, idx) => {
          const mine = isOutgoingMessage(msg, accountMap);
          const prev = idx > 0 ? visibleMessages[idx - 1] : null;
          const showSubject =
            !prev || prev.subject.trim() !== msg.subject.trim();
          const showPlain = defaultPlainMode ? !plainTextIds.has(msg.id) : plainTextIds.has(msg.id);
          const hasHtml = Boolean(msg.bodyHtml && msg.bodyHtml.trim().length > 0);
          const textBody = (msg.bodyText || msg.snippet || "(无正文)").trim();

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${mine ? "items-end" : "items-start"}`}
            >
              <div
                className={`mb-1 flex items-center gap-2 text-[10.5px] text-slate-400 ${
                  mine ? "flex-row-reverse" : "flex-row"
                }`}
              >
                <span className="font-medium text-slate-500 dark:text-slate-400">
                  {mine ? "我" : conversation.displayName}
                </span>
                <span className="font-mono">{formatChatTime(msg.dateIso)}</span>
                {!mine && !msg.isRead && (
                  <span className="rounded bg-blue-100 px-1 py-0.5 text-[9.5px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                    未读
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onToggleStar(msg)}
                  className="hover:text-amber-500"
                  title="切换星标"
                >
                  <Star
                    className={`h-3 w-3 ${
                      msg.isStarred ? "fill-amber-400 text-amber-400" : ""
                    }`}
                  />
                </button>
                {onDeleteMessage && (
                  <button
                    type="button"
                    onClick={() => void onDeleteMessage(msg)}
                    className="hover:text-rose-500"
                    title="删除此邮件（同步删除服务器与邮箱账号数据）"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div
                className={`min-w-0 max-w-[88%] overflow-hidden rounded-2xl px-4 py-2.5 shadow-sm ${
                  !showPlain && hasHtml ? "w-full" : ""
                } ${
                  mine
                    ? "rounded-tr-sm bg-blue-600 text-white"
                    : "rounded-tl-sm border border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                }`}
              >
                {showSubject && msg.subject && (
                  <div
                    className={`mb-1.5 border-b pb-1 text-[11px] font-semibold ${
                      mine
                        ? "border-blue-500/70 text-blue-100"
                        : "border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {msg.subject}
                  </div>
                )}

                {!showPlain && hasHtml && msg.bodyHtml ? (
                  <EmailHtmlFrame
                    html={msg.bodyHtml}
                    darkMode={darkMode}
                    allowRemoteImages={defaultRemoteImages}
                    fontSize={fontSize}
                    maxCollapsedHeight={520}
                    compact
                  />
                ) : (
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
                    {textBody}
                  </p>
                )}

                {msg.attachments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.attachments.map((att) => {
                      const dlKey = `${msg.id}:${att.filename}`;
                      const isDl = downloadingKey === dlKey;
                      const isVault = vaultSavingKey === dlKey;
                      return (
                        <div
                          key={att.filename}
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                            mine
                              ? "bg-blue-700/90 text-blue-50"
                              : "border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          }`}
                        >
                          <Paperclip className="h-3 w-3 shrink-0" />
                          <span className="max-w-[160px] truncate">
                            {att.filename}
                          </span>
                          <button
                            type="button"
                            disabled={isDl}
                            onClick={() => void handleDownloadAttachment(msg.id, att.filename)}
                            title="下载到本地"
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-black/10 disabled:opacity-60"
                          >
                            <Download className="h-3 w-3 shrink-0" />
                            <span>{isDl ? "保存中" : "下载"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isVault}
                            onClick={() =>
                              void handleSaveAttachmentToServer(msg, att.filename, att.contentType)
                            }
                            title="保存到服务器附件库"
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-black/10 disabled:opacity-60"
                          >
                            <CloudUpload className="h-3 w-3 shrink-0" />
                            <span>{isVault ? "上传中" : "存云端"}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {hasHtml && (
                  <div className="mt-1.5 flex justify-end">
                    <button
                      type="button"
                      onClick={() => togglePlainMode(msg.id)}
                      className={`inline-flex items-center gap-1 text-[10.5px] opacity-80 hover:opacity-100 ${
                        mine
                          ? "text-blue-100"
                          : "text-blue-600 dark:text-blue-400"
                      }`}
                    >
                      <Code2 className="h-3 w-3" />
                      {showPlain ? "查看原文" : "纯文本"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        </div>
        </div>
      </div>

      {/* 底部快速聊天发送栏（支持 Re / 新邮件切换 & 拖拽/上传附件） */}
      <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => void handleFilesSelected(e)}
          className="hidden"
        />

        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="inline-flex shrink-0 rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setSendMode("re")}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  sendMode === "re"
                    ? "bg-white text-blue-600 shadow-sm dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                Re 回复
              </button>
              <button
                type="button"
                onClick={() => setSendMode("new")}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  sendMode === "new"
                    ? "bg-white text-blue-600 shadow-sm dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                新邮件
              </button>
            </div>

            {sendMode === "re" ? (
              <span className="truncate">
                主题：
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  {replySubject}
                </span>
              </span>
            ) : (
              <input
                type="text"
                value={customSubject}
                onChange={(e) => setCustomSubject(e.target.value)}
                placeholder="输入新邮件主题（留空默认无主题）"
                className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
            )}
          </div>
          <span className="shrink-0">支持拖入附件 · Ctrl + Enter 发送</span>
        </div>

        {attachError && (
          <div className="mb-2 flex items-center justify-between rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300">
            <span className="truncate">{attachError}</span>
            <button
              type="button"
              onClick={() => setAttachError(null)}
              className="ml-2 shrink-0 hover:opacity-80"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((att, idx) => (
              <span
                key={`${att.filename}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-800 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-200"
              >
                <Paperclip className="h-3 w-3 shrink-0" />
                <span className="max-w-[180px] truncate">{att.filename}</span>
                <button
                  type="button"
                  onClick={() =>
                    setAttachments((prev) => prev.filter((_, i) => i !== idx))
                  }
                  title="移除附件"
                  className="rounded p-0.5 hover:bg-blue-200/70 dark:hover:bg-blue-900"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="上传附件（也可直接拖拽文件到会话区）"
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Paperclip className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              附件{attachments.length > 0 ? ` (${attachments.length})` : ""}
            </span>
          </button>
          <textarea
            rows={2}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              sendMode === "new"
                ? `给 ${conversation.displayName} 发送新邮件（支持拖入/粘贴附件）...`
                : `回复 ${conversation.displayName}（支持拖入/粘贴附件）...`
            }
            className="flex-1 resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
          />
          <button
            type="button"
            disabled={(!replyText.trim() && attachments.length === 0) || sending}
            onClick={() => void handleSend()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sending ? "发送中..." : sendMode === "new" ? "发新邮件" : "发送"}
          </button>
        </div>
      </div>
    </main>
  );
};
