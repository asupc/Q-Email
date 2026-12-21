import React, { useEffect, useMemo, useState } from "react";
import { EmailHtmlFrame } from "./EmailHtmlFrame";
import {
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  Clock,
  CloudUpload,
  Download,
  Eye,
  FolderOpen,
  FileDown,
  Forward,
  Mail,
  MailOpen,
  MessageSquare,
  Paperclip,
  Pin,
  Reply,
  ReplyAll,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { getRemoteSession, isRemoteModeActive, serverVaultApi } from "../services/remoteApi";
import { mailApi } from "../services/tauriBridge";
import type { Account, EmailMessage } from "../types/mail";

interface ReadingPaneProps {
  message: EmailMessage | null;
  account: Account | undefined;
  isPinned?: boolean;
  onReply: (msg: EmailMessage) => void;
  onReplyAll: (msg: EmailMessage) => void;
  onForward: (msg: EmailMessage) => void;
  onEditDraft?: (msg: EmailMessage) => void;
  onToggleStar: (msg: EmailMessage) => void;
  onToggleRead: (msg: EmailMessage) => void;
  onTogglePin?: (msg: EmailMessage) => void;
  onSnooze?: (msg: EmailMessage, hours: number) => void;
  onDelete: (msg: EmailMessage) => void;
  onBack?: () => void;
  onOpenVault?: () => void;
  onOpenServerLogin?: () => void;
  defaultRemoteImages?: boolean;
  darkMode?: boolean;
  fontSize?: "sm" | "md" | "lg";
  snoozeHours?: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadBlobUrl(filename: string, contentType: string, data: BlobPart) {
  const blob = new Blob([data], { type: contentType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function hasSuspiciousLinks(html: string | null | undefined, fromEmail: string): boolean {
  if (!html || !fromEmail.includes("@")) return false;
  const senderDomain = fromEmail.split("@")[1]?.toLowerCase() ?? "";
  const matches = html.match(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([^<]+)<\/a>/gi) ?? [];
  for (const m of matches) {
    if (/http:\/\//i.test(m) && /(login|verify|password|account|银行|登录|验证)/i.test(m)) {
      return true;
    }
    if (senderDomain && /bit\.ly|tinyurl\.com|t\.co/i.test(m)) {
      return true;
    }
  }
  return false;
}

export const ReadingPane: React.FC<ReadingPaneProps> = ({
  message,
  account,
  isPinned = false,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  onToggleStar,
  onToggleRead,
  onTogglePin,
  onSnooze,
  onDelete,
  onBack,
  onOpenVault,
  onOpenServerLogin,
  defaultRemoteImages = false,
  darkMode = false,
  fontSize = "md",
  snoozeHours = 2,
}) => {
  const [allowRemoteImages, setAllowRemoteImages] = useState(defaultRemoteImages);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [vaultSavingName, setVaultSavingName] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{
    filename: string;
    contentType: string;
    url: string;
  } | null>(null);
  const [threadMessages, setThreadMessages] = useState<EmailMessage[]>([]);
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setAllowRemoteImages(defaultRemoteImages);
    setExpandedHistory({});
    setPreviewFile(null);
    setSavedNotice(null);
    setVaultNotice(null);
    setDownloadError(null);
    if (!message) {
      setThreadMessages([]);
      return;
    }
    let cancelled = false;
    void mailApi.listThreadMessages(message.threadId).then((list) => {
      if (!cancelled) {
        setThreadMessages(list.filter((item) => item.id !== message.id));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [message?.id, message?.threadId, defaultRemoteImages]);

  const suspicious = useMemo(
    () => (message ? hasSuspiciousLinks(message.bodyHtml, message.fromEmail) : false),
    [message?.bodyHtml, message?.fromEmail]
  );

  const handleDownloadAttachment = async (filename: string, openPreview = false) => {
    if (!message) return;
    setDownloadingName(filename);
    setDownloadError(null);
    try {
      if (openPreview) {
        const blob = await mailApi.getAttachmentBlob(message.id, filename);
        const bin = atob(blob.dataBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const fileBlob = new Blob([bytes], { type: blob.contentType });
        const url = URL.createObjectURL(fileBlob);
        setPreviewFile({ filename: blob.filename, contentType: blob.contentType, url });
      } else {
        const savedPath = await mailApi.saveAttachmentToDisk(message.id, filename);
        setSavedNotice(savedPath);
      }
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingName(null);
    }
  };

  const handleSaveToServer = async (filename: string, contentType: string) => {
    if (!message) return;
    if (!getRemoteSession()) {
      setDownloadError("请先点击顶部「服务器」登录私有服务器后再保存附件到云端");
      onOpenServerLogin?.();
      return;
    }
    setVaultSavingName(filename);
    setDownloadError(null);
    setVaultNotice(null);
    try {
      const sourceFrom = message.fromName
        ? `${message.fromName} <${message.fromEmail}>`
        : message.fromEmail;
      if (isRemoteModeActive()) {
        await serverVaultApi.saveAttachmentToServer({
          filename,
          contentType,
          sourceMessageId: message.id,
          sourceSubject: message.subject,
          sourceFrom,
        });
      } else {
        const blob = await mailApi.getAttachmentBlob(message.id, filename);
        await serverVaultApi.saveAttachmentToServer({
          filename: blob.filename,
          contentType: blob.contentType,
          dataBase64: blob.dataBase64,
          sourceMessageId: message.id,
          sourceSubject: message.subject,
          sourceFrom,
        });
      }
      setVaultNotice(filename);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultSavingName(null);
    }
  };

  const handleExportEml = () => {
    if (!message) return;
    const eml = [
      `From: ${message.fromName} <${message.fromEmail}>`,
      `To: ${message.toRecipients}`,
      message.ccRecipients ? `Cc: ${message.ccRecipients}` : null,
      `Subject: ${message.subject}`,
      `Date: ${message.dateIso}`,
      message.messageIdHeader ? `Message-ID: <${message.messageIdHeader}>` : null,
      "MIME-Version: 1.0",
      `Content-Type: text/plain; charset="utf-8"`,
      "",
      message.bodyText,
    ]
      .filter((line) => line !== null)
      .join("\r\n");
    const safeName = message.subject.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60) || "email";
    downloadBlobUrl(`${safeName}.eml`, "message/rfc822", eml);
  };

  if (!message) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center bg-white text-slate-400 dark:bg-slate-900">
        <Mail className="mb-3 h-10 w-10 stroke-[1.5]" />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          选择一封邮件开始阅读
        </p>
        <p className="mt-1 text-xs text-slate-400">
          支持 J / K 快速切换 · Ctrl + K 高级检索（from:/subject:/has:attachment）
        </p>
      </div>
    );
  }

  const hasRemoteImg =
    Boolean(message.bodyHtml) &&
    /<img\b[^>]*\bsrc=["']https?:\/\//i.test(message.bodyHtml ?? "");

  return (
    <section className="flex flex-1 flex-col overflow-hidden bg-white dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5 md:px-5 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 md:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回
            </button>
          )}
          {message.folderRole === "drafts" && onEditDraft ? (
            <button
              type="button"
              onClick={() => onEditDraft(message)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              继续编辑草稿
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onReply(message)}
                className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Reply className="h-3.5 w-3.5" />
                回复
              </button>
              <button
                type="button"
                onClick={() => onReplyAll(message)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ReplyAll className="h-3.5 w-3.5" />
                回复全部
              </button>
              <button
                type="button"
                onClick={() => onForward(message)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Forward className="h-3.5 w-3.5" />
                转发
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => onToggleStar(message)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            title="星标"
          >
            <Star
              className={`h-3.5 w-3.5 ${
                message.isStarred ? "fill-amber-400 text-amber-500" : "text-slate-500"
              }`}
            />
          </button>

          {onTogglePin && (
            <button
              type="button"
              onClick={() => onTogglePin(message)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium ${
                isPinned
                  ? "border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
              title="置顶邮件"
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
          )}

          {onSnooze && (
            <button
              type="button"
              onClick={() => onSnooze(message, snoozeHours)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              title={`稍后提醒（${snoozeHours} 小时后）`}
            >
              <Clock className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => onToggleRead(message)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            title={message.isRead ? "标为未读" : "标为已读"}
          >
            {message.isRead ? (
              <Mail className="h-3.5 w-3.5 text-slate-500" />
            ) : (
              <MailOpen className="h-3.5 w-3.5 text-slate-500" />
            )}
          </button>

          <button
            type="button"
            onClick={handleExportEml}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            title="导出为 .eml 文件"
          >
            <FileDown className="h-3.5 w-3.5 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={() => onDelete(message)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
            title="删除邮件（同步删除服务器与邮箱账号数据）"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {account && (
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: account.accentColor }}
            />
            <span className="font-medium text-slate-700 dark:text-slate-200">
              {account.displayName}
            </span>
          </div>
        )}
      </div>

      <div key={message.id} className="animate-pane-enter flex-1 overflow-y-auto px-6 py-5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-bold leading-snug text-slate-900 dark:text-slate-100">
            {message.subject}
          </h1>
          {threadMessages.length > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
              <MessageSquare className="h-3 w-3" />
              {threadMessages.length + 1} 封会话
            </span>
          )}
          {suspicious ? (
            <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
              <ShieldAlert className="h-3 w-3" />
              含可疑外链，请勿随意点击
            </span>
          ) : (
            message.fromEmail && (
              <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                安全沙箱已校验
              </span>
            )
          )}
        </div>

        {threadMessages.length > 0 && (
          <div className="mt-4 space-y-2">
            {threadMessages.map((prev) => {
              const open = Boolean(expandedHistory[prev.id]);
              return (
                <div
                  key={prev.id}
                  className="rounded-lg border border-slate-200 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-800/40"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedHistory((cur) => ({ ...cur, [prev.id]: !cur[prev.id] }))
                    }
                    className="flex w-full items-center justify-between px-3.5 py-2 text-left text-xs"
                  >
                    <div className="flex items-center gap-2 truncate">
                      {open ? (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {prev.fromName}
                      </span>
                      <span className="truncate text-slate-500">{prev.snippet}</span>
                    </div>
                    <div className="ml-3 flex shrink-0 items-center gap-2">
                      <time className="font-mono text-[11px] text-slate-400">
                        {new Date(prev.dateIso).toLocaleString("zh-CN")}
                      </time>
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDelete(prev);
                          setThreadMessages((list) => list.filter((item) => item.id !== prev.id));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onDelete(prev);
                            setThreadMessages((list) => list.filter((item) => item.id !== prev.id));
                          }
                        }}
                        title="删除此历史邮件（同步删除服务器与邮箱账号数据）"
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </button>
                  {open && (
                    <div className="border-t border-slate-200 px-4 py-3 text-xs leading-relaxed text-slate-700 dark:border-slate-700 dark:text-slate-300">
                      <pre className="whitespace-pre-wrap font-sans">{prev.bodyText}</pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-sm font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {message.fromName.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {message.fromName}{" "}
                <span className="font-mono text-xs font-normal text-slate-500">
                  &lt;{message.fromEmail}&gt;
                </span>
              </div>
              <div className="mt-0.5 text-xs text-slate-500">
                收件人：{message.toRecipients}
                {message.ccRecipients ? ` · 抄送：${message.ccRecipients}` : ""}
              </div>
            </div>
          </div>
          <time className="font-mono text-xs text-slate-500">
            {new Date(message.dateIso).toLocaleString("zh-CN")}
          </time>
        </div>

        {hasRemoteImg && !allowRemoteImages && (
          <div className="mt-4 flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-600" />
              为防止发件人像素追踪，已默认拦截本邮件中的远程图片。
            </span>
            <button
              type="button"
              onClick={() => setAllowRemoteImages(true)}
              className="font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-800 dark:text-blue-400"
            >
              加载远程图片
            </button>
          </div>
        )}

        {message.attachments.length > 0 && (
          <div className="mt-4 space-y-2">
            {(savedNotice || vaultNotice || downloadError) && (
              <div
                className={`flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs ${
                  downloadError
                    ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                }`}
              >
                <span className="truncate">
                  {downloadError
                    ? `操作失败：${downloadError}`
                    : vaultNotice
                      ? `已保存到服务器附件库：${vaultNotice}`
                      : `已保存到本地：${savedNotice}`}
                </span>
                {vaultNotice && !downloadError && onOpenVault && (
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-300 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-white dark:border-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200"
                  >
                    查看附件库
                  </button>
                )}
                {!vaultNotice && savedNotice && !downloadError && (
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
            <div className="flex flex-wrap gap-2">
            {message.attachments.map((att, idx) => {
              const canPreview =
                att.contentType.startsWith("image/") ||
                att.contentType === "application/pdf" ||
                /\.(png|jpe?g|gif|webp|pdf)$/i.test(att.filename);
              return (
                <div
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Paperclip className="h-3.5 w-3.5 text-slate-500" />
                  <span className="font-medium">{att.filename}</span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {formatBytes(att.sizeBytes)}
                  </span>
                  {canPreview && (
                    <button
                      type="button"
                      onClick={() => void handleDownloadAttachment(att.filename, true)}
                      title="在线预览附件"
                      className="text-blue-600 hover:text-blue-700 dark:text-blue-400"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={downloadingName === att.filename}
                    onClick={() => void handleDownloadAttachment(att.filename, false)}
                    title="下载到本地"
                    className="text-slate-600 hover:text-blue-600 dark:text-slate-300"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={vaultSavingName === att.filename}
                    onClick={() => void handleSaveToServer(att.filename, att.contentType)}
                    title="保存到服务器附件库"
                    className="text-emerald-600 hover:text-emerald-700 disabled:opacity-50 dark:text-emerald-400"
                  >
                    <CloudUpload className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
            </div>
          </div>
        )}

        <div
          className={`mt-6 leading-relaxed text-slate-800 dark:text-slate-200 ${
            fontSize === "sm"
              ? "text-[13px]"
              : fontSize === "lg"
                ? "text-[16px]"
                : "text-[14.5px]"
          }`}
        >
          {message.bodyHtml ? (
            <EmailHtmlFrame
              html={message.bodyHtml}
              darkMode={darkMode}
              allowRemoteImages={allowRemoteImages}
              fontSize={fontSize}
            />
          ) : (
            <pre className="whitespace-pre-wrap font-sans leading-relaxed text-slate-800 dark:text-slate-200">
              {message.bodyText}
            </pre>
          )}
        </div>
      </div>

      {previewFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                附件预览：{previewFile.filename}
              </span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(previewFile.url);
                  setPreviewFile(null);
                }}
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-100 p-4 dark:bg-slate-950">
              {previewFile.contentType.startsWith("image/") ? (
                <img
                  src={previewFile.url}
                  alt={previewFile.filename}
                  className="max-h-[75vh] max-w-full rounded object-contain"
                />
              ) : (
                <iframe
                  src={previewFile.url}
                  title={previewFile.filename}
                  className="h-[75vh] w-full rounded bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
