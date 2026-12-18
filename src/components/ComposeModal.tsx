import React, { useRef, useState } from "react";
import {
  Bold,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Send,
  Underline,
  X,
} from "lucide-react";
import type {
  Account,
  EmailMessage,
  OutgoingAttachment,
  SendMailRequest,
} from "../types/mail";

interface ComposeModalProps {
  accounts: Account[];
  defaultAccountId: string;
  replyTo?: EmailMessage | null;
  onClose: () => void;
  onSend: (req: SendMailRequest) => Promise<void>;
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
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const initialText = replyTo
    ? `<br><br><blockquote style="border-left:2px solid #cbd5e1;padding-left:10px;color:#64748b;">--- 原始邮件 (${replyTo.fromName} &lt;${replyTo.fromEmail}&gt;) ---<br>${replyTo.bodyText.replace(/\n/g, "<br>")}</blockquote>`
    : "";

  const execFmt = (cmd: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false);
  };

  const handleFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    const loaded: OutgoingAttachment[] = [];
    for (const f of files) {
      const b64 = await fileToBase64(f);
      loaded.push({
        filename: f.name,
        contentType: f.type || "application/octet-stream",
        dataBase64: b64,
      });
    }
    setAttachments((prev) => [...prev, ...loaded]);
    e.target.value = "";
  };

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

    const htmlContent = editorRef.current?.innerHTML ?? "";
    const plainContent = editorRef.current?.innerText ?? "";

    setSending(true);
    try {
      await onSend({
        accountId,
        to: toList,
        cc: ccList,
        subject: subject.trim() || "(无主题)",
        bodyText: plainContent,
        bodyHtml: htmlContent.trim() ? htmlContent : null,
        attachments,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] dark:bg-black/65">
      <div className="flex w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {replyTo ? "回复邮件" : "撰写新邮件"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 px-5 py-4">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              发件人
            </span>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="flex-1 rounded bg-transparent text-xs font-medium text-slate-800 focus:outline-none dark:bg-slate-900 dark:text-slate-100"
            >
              {accounts.map((a) => (
                <option
                  key={a.id}
                  value={a.id}
                  className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                >
                  {a.displayName} ({a.email})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              收件人
            </span>
            <input
              type="text"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="多个收件人用逗号分隔"
              className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              抄送
            </span>
            <input
              type="text"
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              placeholder="可选"
              className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              主题
            </span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="邮件主题"
              className="flex-1 bg-transparent text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          {/* Rich Text Formatting Toolbar */}
          <div className="flex items-center justify-between rounded-t-md border border-b-0 border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/80">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => execFmt("bold")}
                title="加粗"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => execFmt("italic")}
                title="斜体"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => execFmt("underline")}
                title="下划线"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <Underline className="h-3.5 w-3.5" />
              </button>
              <span className="mx-1 h-4 w-px bg-slate-300 dark:bg-slate-700" />
              <button
                type="button"
                onClick={() => execFmt("insertUnorderedList")}
                title="无序列表"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => execFmt("insertOrderedList")}
                title="有序列表"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <ListOrdered className="h-3.5 w-3.5" />
              </button>
            </div>

            <div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(e) => void handleFilesSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200/70 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Paperclip className="h-3.5 w-3.5" />
                添加附件
              </button>
            </div>
          </div>

          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            dangerouslySetInnerHTML={{ __html: initialText }}
            className="min-h-[200px] max-h-[280px] overflow-y-auto rounded-b-md border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100 dark:focus:border-blue-500"
          />

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachments.map((att, i) => (
                <span
                  key={`${att.filename}-${i}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Paperclip className="h-3 w-3 text-slate-400" />
                  <span className="max-w-[180px] truncate">{att.filename}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((_, idx) => idx !== i))
                    }
                    className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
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
