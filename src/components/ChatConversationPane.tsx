import React, { useEffect, useMemo, useRef, useState } from "react";
import { EmailHtmlFrame } from "./EmailHtmlFrame";
import {
  ArrowLeft,
  CheckCheck,
  Code2,
  CloudUpload,
  Download,
  ExternalLink,
  FolderOpen,
  MessageSquare,
  Paperclip,
  Send,
  Star,
  Trash2,
} from "lucide-react";
import { getRemoteSession, isRemoteModeActive, serverVaultApi } from "../services/remoteApi";
import { mailApi } from "../services/tauriBridge";
import type { Account, EmailMessage, SendMailRequest } from "../types/mail";

export interface ContactConversation {
  peerEmail: string;
  displayName: string;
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
  searchQuery: string
): ContactConversation[] {
  const groups = new Map<string, EmailMessage[]>();

  for (const msg of messages) {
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
    const displayName =
      receivedSample?.fromName?.trim() ||
      peerEmail.split("@")[0] ||
      peerEmail;

    if (q) {
      const hay = `${displayName} ${peerEmail} ${sorted
        .map((m) => `${m.subject} ${m.snippet}`)
        .join(" ")}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    conversations.push({
      peerEmail,
      displayName,
      accountId: lastMessage.accountId,
      messages: sorted,
      lastMessage,
      unreadCount,
      avatarColor: colorForEmail(peerEmail),
    });
  }

  return conversations.sort((a, b) =>
    b.lastMessage.dateIso.localeCompare(a.lastMessage.dateIso)
  );
}

function formatChatTime(dateIso: string): string {
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function normalizeReplySubject(subject: string): string {
  const trimmed = (subject || "").trim();
  if (!trimmed) return "Re: (无主题)";
  if (/^(re|回复)\s*[:：]/i.test(trimmed)) return trimmed;
  return `Re: ${trimmed}`;
}

interface ChatConversationPaneProps {
  conversation: ContactConversation | null;
  accountMap: Map<string, Account>;
  onSendQuickReply: (req: SendMailRequest) => Promise<void>;
  onOpenFullCompose: (lastMsg: EmailMessage) => void;
  onMarkConversationRead: (conv: ContactConversation) => Promise<void>;
  onToggleStar: (msg: EmailMessage) => void;
  onDeleteMessage?: (msg: EmailMessage) => void | Promise<void>;
  onDeleteConversation?: (conv: ContactConversation) => void | Promise<void>;
  onBack?: () => void;
  onOpenVault?: () => void;
  onOpenServerLogin?: () => void;
  defaultPlainMode?: boolean;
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
  onToggleStar,
  onDeleteMessage,
  onDeleteConversation,
  onBack,
  onOpenVault,
  onOpenServerLogin,
  defaultPlainMode = false,
  defaultRemoteImages = true,
  darkMode = false,
  fontSize = "md",
}) => {
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [plainTextIds, setPlainTextIds] = useState<Set<string>>(new Set());
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [vaultSavingKey, setVaultSavingKey] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPlainTextIds(new Set());
    setSavedNotice(null);
    setDownloadError(null);
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation?.peerEmail, conversation?.messages.length]);

  const replySubject = useMemo(() => {
    if (!conversation) return "";
    return normalizeReplySubject(conversation.lastMessage.subject);
  }, [conversation]);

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

  const handleSend = async () => {
    const body = replyText.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await onSendQuickReply({
        accountId: conversation.accountId,
        to: [conversation.peerEmail],
        cc: [],
        bcc: [],
        subject: replySubject,
        bodyText: body,
        bodyHtml: body
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/\n/g, "<br/>"),
        attachments: [],
      });
      setReplyText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#F4F6F9] dark:bg-slate-950">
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
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                {conversation.displayName}
              </h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {conversation.messages.length} 封往来
              </span>
            </div>
            <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {conversation.peerEmail}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {conversation.unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void onMarkConversationRead(conversation)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <CheckCheck className="h-3.5 w-3.5 text-blue-600" />
              标为已读
            </button>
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

      {/* 聊天气泡流 */}
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
        {conversation.messages.map((msg, idx) => {
          const mine = isOutgoingMessage(msg, accountMap);
          const prev = idx > 0 ? conversation.messages[idx - 1] : null;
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
        <div ref={bottomRef} />
      </div>

      {/* 底部快速聊天回复栏 */}
      <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span className="truncate">
            回复主题：<span className="font-medium text-slate-700 dark:text-slate-300">{replySubject}</span>
          </span>
          <span className="shrink-0">Ctrl + Enter 发送</span>
        </div>
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={`给 ${conversation.displayName} 发送消息（将通过 SMTP 邮件发出）...`}
            className="flex-1 resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
          />
          <button
            type="button"
            disabled={!replyText.trim() || sending}
            onClick={() => void handleSend()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sending ? "发送中..." : "发送"}
          </button>
        </div>
      </div>
    </main>
  );
};
