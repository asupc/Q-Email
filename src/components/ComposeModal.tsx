import React, { useState } from "react";
import { Send, X } from "lucide-react";
import type { Account, EmailMessage, SendMailRequest } from "../types/mail";

interface ComposeModalProps {
  accounts: Account[];
  defaultAccountId: string;
  replyTo?: EmailMessage | null;
  onClose: () => void;
  onSend: (req: SendMailRequest) => Promise<void>;
}

export const ComposeModal: React.FC<ComposeModalProps> = ({
  accounts,
  defaultAccountId,
  replyTo,
  onClose,
  onSend,
}) => {
  const [accountId, setAccountId] = useState(
    replyTo?.accountId || defaultAccountId || accounts[0]?.id || ""
  );
  const [to, setTo] = useState(replyTo ? replyTo.fromEmail : "");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState(
    replyTo
      ? replyTo.subject.startsWith("Re:")
        ? replyTo.subject
        : `Re: ${replyTo.subject}`
      : ""
  );
  const [bodyText, setBodyText] = useState(
    replyTo
      ? `\n\n--- 原始邮件 (${replyTo.fromName} <${replyTo.fromEmail}>) ---\n${replyTo.bodyText}`
      : ""
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const toList = to
      .split(/[,;，；]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ccList = cc
      .split(/[,;，；]/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!accountId) {
      setError("请先添加一个发件邮箱账号");
      return;
    }
    if (toList.length === 0) {
      setError("请至少填写一个收件人邮箱");
      return;
    }

    setSending(true);
    try {
      await onSend({
        accountId,
        to: toList,
        cc: ccList,
        subject: subject.trim() || "(无主题)",
        bodyText,
        bodyHtml: null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]">
      <div className="flex w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-bold text-slate-900">
            {replyTo ? "回复邮件" : "撰写新邮件"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 px-5 py-4">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-2">
            <span className="w-14 text-xs font-medium text-slate-500">发件人</span>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="flex-1 bg-transparent text-xs font-medium text-slate-800 focus:outline-none"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName} ({a.email})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2">
            <span className="w-14 text-xs font-medium text-slate-500">收件人</span>
            <input
              type="text"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="多个收件人用逗号分隔"
              className="flex-1 text-sm text-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2">
            <span className="w-14 text-xs font-medium text-slate-500">抄送</span>
            <input
              type="text"
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              placeholder="可选"
              className="flex-1 text-sm text-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2">
            <span className="w-14 text-xs font-medium text-slate-500">主题</span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="邮件主题"
              className="flex-1 text-sm font-medium text-slate-900 focus:outline-none"
            />
          </div>

          <textarea
            rows={10}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            placeholder="输入邮件正文..."
            className="w-full resize-none rounded-md border border-slate-200 p-3 text-sm leading-relaxed text-slate-800 focus:border-blue-600 focus:outline-none"
          />

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? "发送中..." : "立即发送"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
