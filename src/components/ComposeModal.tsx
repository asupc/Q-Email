import React, { useEffect, useRef, useState } from "react";
import {
  Bold,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Save,
  Send,
  Underline,
  Upload,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { mailApi } from "../services/tauriBridge";
import type {
  Account,
  ComposeMode,
  ContactItem,
  EmailMessage,
  OutgoingAttachment,
  SendMailRequest,
} from "../types/mail";

interface ComposeModalProps {
  accounts: Account[];
  defaultAccountId: string;
  mode?: ComposeMode;
  targetMessage?: EmailMessage | null;
  initialMailto?: string | null;
  onClose: () => void;
  onSend: (req: SendMailRequest) => Promise<void>;
  onDraftSaved?: () => void;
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

function computeInitialTo(mode: ComposeMode, msg?: EmailMessage | null, mailto?: string | null): string {
  if (mailto) {
    return mailto.replace(/^mailto:/i, "").split("?")[0] ?? "";
  }
  if (!msg) return "";
  if (mode === "draft") return msg.toRecipients;
  if (mode === "reply" || mode === "reply_all") return msg.fromEmail;
  return "";
}

function computeInitialCc(mode: ComposeMode, msg?: EmailMessage | null, selfEmail?: string): string {
  if (!msg) return "";
  if (mode === "draft") return msg.ccRecipients;
  if (mode === "reply_all") {
    const parts = `${msg.toRecipients},${msg.ccRecipients}`
      .split(/[,;，；]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((addr) => !selfEmail || !addr.toLowerCase().includes(selfEmail.toLowerCase()));
    return Array.from(new Set(parts)).join(", ");
  }
  return "";
}

function computeInitialSubject(mode: ComposeMode, msg?: EmailMessage | null, mailto?: string | null): string {
  if (mailto && mailto.includes("subject=")) {
    const qs = mailto.split("?")[1] ?? "";
    const params = new URLSearchParams(qs);
    return params.get("subject") ?? "";
  }
  if (!msg) return "";
  if (mode === "draft") return msg.subject === "(草稿)" ? "" : msg.subject;
  if (mode === "forward") {
    return msg.subject.toLowerCase().startsWith("fwd:") ? msg.subject : `Fwd: ${msg.subject}`;
  }
  if (mode === "reply" || mode === "reply_all") {
    return msg.subject.toLowerCase().startsWith("re:") ? msg.subject : `Re: ${msg.subject}`;
  }
  return msg.subject;
}

export const ComposeModal: React.FC<ComposeModalProps> = ({
  accounts,
  defaultAccountId,
  mode = "new",
  targetMessage,
  initialMailto,
  onClose,
  onSend,
  onDraftSaved,
}) => {
  const initAccId = targetMessage?.accountId || defaultAccountId || accounts[0]?.id || "";
  const initAcc = accounts.find((a) => a.id === initAccId);

  const [accountId, setAccountId] = useState(initAccId);
  const [to, setTo] = useState(() => computeInitialTo(mode, targetMessage, initialMailto));
  const [cc, setCc] = useState(() => computeInitialCc(mode, targetMessage, initAcc?.email));
  const [bcc, setBcc] = useState("");
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(() => computeInitialSubject(mode, targetMessage, initialMailto));
  const [draftId, setDraftId] = useState<string | null>(
    mode === "draft" && targetMessage ? targetMessage.id : null
  );
  const [draftStatus, setDraftStatus] = useState<string | null>(null);
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void mailApi.listContacts(100).then(setContacts).catch(() => {});
  }, []);

  useEffect(() => {
    if (!accountId) return;
    void mailApi
      .getAppPref(`sig:${accountId}`)
      .then((val) => setSignature(val ?? ""))
      .catch(() => setSignature(""));
  }, [accountId]);

  const initialHtmlRef = useRef<string>(
    mode === "draft" && targetMessage
      ? targetMessage.bodyHtml || targetMessage.bodyText.replace(/\n/g, "<br>")
      : targetMessage && (mode === "reply" || mode === "reply_all")
        ? `<br><br><blockquote style="border-left:2px solid #cbd5e1;padding-left:10px;color:#64748b;">--- 原始邮件 (${targetMessage.fromName} &lt;${targetMessage.fromEmail}&gt;) ---<br>${targetMessage.bodyText.replace(/\n/g, "<br>")}</blockquote>`
        : targetMessage && mode === "forward"
          ? `<br><br><div style="border-top:1px solid #cbd5e1;padding-top:8px;color:#64748b;">---------- 转发邮件 ----------<br>发件人：${targetMessage.fromName} &lt;${targetMessage.fromEmail}&gt;<br>日期：${targetMessage.dateIso}<br>主题：${targetMessage.subject}<br>收件人：${targetMessage.toRecipients}<br><br>${targetMessage.bodyText.replace(/\n/g, "<br>")}</div>`
          : ""
  );

  // 自动保存草稿（防抖 2.5s）
  const persistDraft = async () => {
    if (!accountId) return;
    const plain = editorRef.current?.innerText ?? "";
    const html = editorRef.current?.innerHTML ?? "";
    if (!to.trim() && !subject.trim() && !plain.trim()) return;
    try {
      const savedId = await mailApi.saveDraft({
        id: draftId,
        accountId,
        to: to.trim(),
        cc: cc.trim(),
        subject: subject.trim(),
        bodyText: plain,
        bodyHtml: html || null,
      });
      setDraftId(savedId);
      setDraftStatus(`已自动保存草稿 ${new Date().toLocaleTimeString("zh-CN")}`);
      onDraftSaved?.();
    } catch {
      // ignore silent autosave failure
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      void persistDraft();
    }, 2500);
    return () => clearTimeout(t);
  }, [to, cc, subject, accountId]);

  const execFmt = (cmd: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false);
  };

  const appendDomFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    const loaded: OutgoingAttachment[] = [];
    for (const f of files) {
      if (f.size > 25 * 1024 * 1024) {
        setError(`附件「${f.name}」超过 25 MB 上限`);
        continue;
      }
      const b64 = await fileToBase64(f);
      loaded.push({
        filename: f.name,
        contentType: f.type || "application/octet-stream",
        dataBase64: b64,
      });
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

  const handleDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    await appendDomFiles(files);
  };

  // 兼容 Tauri 2.0 桌面端原生文件拖入事件
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let unlisten: (() => void) | null = null;
    let active = true;
    void getCurrentWindow()
      .onDragDropEvent(async (event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDraggingFiles(true);
        } else if (payload.type === "leave") {
          setIsDraggingFiles(false);
        } else if (payload.type === "drop") {
          setIsDraggingFiles(false);
          setError(null);
          const loaded: OutgoingAttachment[] = [];
          for (const p of payload.paths) {
            try {
              const att = await mailApi.readLocalFileAttachment(p);
              loaded.push(att);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }
          if (loaded.length > 0) {
            setAttachments((prev) => [...prev, ...loaded]);
          }
        }
      })
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const splitAddrs = (s: string) =>
      s
        .split(/[,;，；]/)
        .map((x) => x.trim())
        .filter(Boolean);
    const toList = splitAddrs(to);
    const ccList = splitAddrs(cc);
    const bccList = splitAddrs(bcc);

    if (!accountId) {
      setError("请先添加一个发件邮箱账号");
      return;
    }
    if (toList.length === 0) {
      setError("请至少填写一个收件人邮箱");
      return;
    }

    let htmlContent = editorRef.current?.innerHTML ?? "";
    let plainContent = editorRef.current?.innerText ?? "";
    if (signature.trim()) {
      plainContent = `${plainContent}\n\n--\n${signature.trim()}`;
      htmlContent = `${htmlContent}<br><br><div style="color:#64748b;border-top:1px dashed #cbd5e1;padding-top:6px;">${signature.trim().replace(/\n/g, "<br>")}</div>`;
    }

    setSending(true);
    try {
      await onSend({
        accountId,
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject: subject.trim() || "(无主题)",
        bodyText: plainContent,
        bodyHtml: htmlContent.trim() ? htmlContent : null,
        attachments,
      });
      if (draftId) {
        await mailApi.deleteDraft(draftId).catch(() => {});
        onDraftSaved?.();
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const heading =
    mode === "reply"
      ? "回复邮件"
      : mode === "reply_all"
        ? "回复全部"
        : mode === "forward"
          ? "转发邮件"
          : mode === "draft"
            ? "继续编辑草稿"
            : "撰写新邮件";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] dark:bg-black/65">
      <datalist id="q-email-contacts">
        {contacts.map((c) => (
          <option key={c.email} value={c.email}>
            {c.name}
          </option>
        ))}
      </datalist>

      <div
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
        className={`relative flex w-full max-w-2xl flex-col rounded-xl border bg-white shadow-2xl transition dark:bg-slate-900 ${
          isDraggingFiles
            ? "border-2 border-dashed border-blue-500 ring-4 ring-blue-500/20"
            : "border-slate-200 dark:border-slate-700"
        }`}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center rounded-xl bg-blue-50/90 text-blue-700 backdrop-blur-[1px] dark:bg-blue-950/85 dark:text-blue-200">
            <Upload className="mb-2 h-9 w-9" />
            <p className="text-sm font-semibold">松开鼠标即可添加为邮件附件</p>
            <p className="mt-0.5 text-xs opacity-80">支持同时拖入多个文件（单文件上限 25 MB）</p>
          </div>
        )}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {heading}
            </h2>
            {draftStatus && (
              <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                {draftStatus}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2.5 px-5 py-4">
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
            <button
              type="button"
              onClick={() => setShowBcc((v) => !v)}
              className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              {showBcc ? "隐藏密送" : "添加密送"}
            </button>
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              收件人
            </span>
            <input
              type="text"
              required
              list="q-email-contacts"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="多个收件人用逗号分隔（支持历史联系人联想）"
              className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
              抄送
            </span>
            <input
              type="text"
              list="q-email-contacts"
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              placeholder="可选"
              className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          {showBcc && (
            <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
              <span className="w-14 text-xs font-medium text-slate-500 dark:text-slate-400">
                密送
              </span>
              <input
                type="text"
                list="q-email-contacts"
                value={bcc}
                onChange={(e) => setBcc(e.target.value)}
                placeholder="收件人不可见的密送邮箱"
                className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
              />
            </div>
          )}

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

          {/* 富文本工具栏 */}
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

            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(e) => void handleFilesSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => void persistDraft()}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <Save className="h-3.5 w-3.5" />
                存草稿
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200/70 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Paperclip className="h-3.5 w-3.5" />
                添加/拖入附件
              </button>
            </div>
          </div>

          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            dangerouslySetInnerHTML={{ __html: initialHtmlRef.current }}
            className="min-h-[190px] max-h-[270px] overflow-y-auto rounded-b-md border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100 dark:focus:border-blue-500"
          />

          {signature.trim() && (
            <div className="rounded-md border border-dashed border-slate-200 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
              发送时将自动附带签名：{signature.trim().replace(/\n/g, " / ")}
            </div>
          )}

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
