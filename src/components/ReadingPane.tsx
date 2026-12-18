import React, { useMemo, useState } from "react";
import DOMPurify from "dompurify";
import {
  Download,
  Mail,
  MailOpen,
  Paperclip,
  Reply,
  ShieldAlert,
  Star,
  Trash2,
} from "lucide-react";
import { mailApi } from "../services/tauriBridge";
import type { Account, EmailMessage } from "../types/mail";

interface ReadingPaneProps {
  message: EmailMessage | null;
  account: Account | undefined;
  onReply: (msg: EmailMessage) => void;
  onToggleStar: (msg: EmailMessage) => void;
  onToggleRead: (msg: EmailMessage) => void;
  onDelete: (msg: EmailMessage) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ReadingPane: React.FC<ReadingPaneProps> = ({
  message,
  account,
  onReply,
  onToggleStar,
  onToggleRead,
  onDelete,
}) => {
  const [allowRemoteImages, setAllowRemoteImages] = useState(false);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);

  const sanitizedHtml = useMemo(() => {
    if (!message?.bodyHtml) return null;
    const clean = DOMPurify.sanitize(message.bodyHtml, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input"],
      FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
    });
    if (allowRemoteImages) return clean;
    return clean.replace(
      /<img\b[^>]*\bsrc=["']https?:\/\/[^"']+["'][^>]*>/gi,
      '<span style="display:inline-block;padding:2px 8px;border:1px dashed #94a3b8;color:#475569;font-size:12px;">[已拦截外部图片]</span>'
    );
  }, [message?.bodyHtml, allowRemoteImages]);

  const handleDownloadAttachment = async (filename: string) => {
    if (!message) return;
    setDownloadingName(filename);
    try {
      const blob = await mailApi.getAttachmentBlob(message.id, filename);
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
    } finally {
      setDownloadingName(null);
    }
  };

  if (!message) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center bg-white text-slate-400">
        <Mail className="mb-3 h-10 w-10 stroke-[1.5]" />
        <p className="text-sm font-medium text-slate-500">选择一封邮件开始阅读</p>
        <p className="mt-1 text-xs text-slate-400">
          支持 J / K 快速切换 · Ctrl + K 全局检索
        </p>
      </div>
    );
  }

  const hasRemoteImg =
    Boolean(message.bodyHtml) &&
    /<img\b[^>]*\bsrc=["']https?:\/\//i.test(message.bodyHtml ?? "");

  return (
    <section className="flex flex-1 flex-col overflow-hidden bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onReply(message)}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700"
          >
            <Reply className="h-3.5 w-3.5" />
            回复
          </button>
          <button
            type="button"
            onClick={() => onToggleStar(message)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            title="星标"
          >
            <Star
              className={`h-3.5 w-3.5 ${
                message.isStarred
                  ? "fill-amber-400 text-amber-500"
                  : "text-slate-500"
              }`}
            />
            {message.isStarred ? "已星标" : "星标"}
          </button>
          <button
            type="button"
            onClick={() => onToggleRead(message)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            {message.isRead ? (
              <>
                <Mail className="h-3.5 w-3.5 text-slate-500" />
                标为未读
              </>
            ) : (
              <>
                <MailOpen className="h-3.5 w-3.5 text-slate-500" />
                标为已读
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => onDelete(message)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除
          </button>
        </div>

        {account && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: account.accentColor }}
            />
            <span className="font-medium text-slate-700">
              {account.displayName}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {account.email}
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-7 py-6">
        <h1 className="text-xl font-bold leading-snug text-slate-900">
          {message.subject}
        </h1>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-sm font-bold text-slate-700">
              {message.fromName.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900">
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
          <div className="mt-4 flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-600" />
              为防止发件人像素追踪，已默认拦截本邮件中的远程图片。
            </span>
            <button
              type="button"
              onClick={() => setAllowRemoteImages(true)}
              className="font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-800"
            >
              加载远程图片
            </button>
          </div>
        )}

        {message.attachments.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {message.attachments.map((att, idx) => (
              <button
                key={`${att.filename}-${idx}`}
                type="button"
                disabled={downloadingName === att.filename}
                onClick={() => void handleDownloadAttachment(att.filename)}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 transition hover:border-blue-400 hover:bg-blue-50"
              >
                <Paperclip className="h-3.5 w-3.5 text-slate-500" />
                <span className="font-medium">{att.filename}</span>
                <span className="font-mono text-[11px] text-slate-400">
                  {formatBytes(att.sizeBytes)}
                </span>
                <Download className="h-3.5 w-3.5 text-blue-600" />
              </button>
            ))}
          </div>
        )}

        <div className="mt-6 text-[14.5px] leading-relaxed text-slate-800">
          {sanitizedHtml ? (
            <div
              className="prose prose-sm max-w-none break-words"
              dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
            />
          ) : (
            <pre className="whitespace-pre-wrap font-sans text-[14.5px] leading-relaxed text-slate-800">
              {message.bodyText}
            </pre>
          )}
        </div>
      </div>
    </section>
  );
};
