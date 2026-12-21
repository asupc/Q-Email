import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bold,
  ChevronDown,
  Italic,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Paperclip,
  Save,
  Send,
  Underline,
  Upload,
  X,
} from "lucide-react";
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

function computeInitialTo(
  mode: ComposeMode,
  msg?: EmailMessage | null,
  mailto?: string | null
): string {
  if (mailto) {
    return mailto.replace(/^mailto:/i, "").split("?")[0] ?? "";
  }
  if (!msg) return "";
  if (mode === "draft") return msg.toRecipients;
  if (mode === "reply" || mode === "reply_all") return msg.fromEmail;
  return "";
}

function computeInitialCc(
  mode: ComposeMode,
  msg?: EmailMessage | null,
  selfEmail?: string
): string {
  if (!msg) return "";
  if (mode === "draft") return msg.ccRecipients;
  if (mode === "reply_all") {
    const parts = `${msg.toRecipients},${msg.ccRecipients}`
      .split(/[,;，；]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter(
        (addr) =>
          !selfEmail || !addr.toLowerCase().includes(selfEmail.toLowerCase())
      );
    return Array.from(new Set(parts)).join(", ");
  }
  return "";
}

function computeInitialSubject(
  mode: ComposeMode,
  msg?: EmailMessage | null,
  mailto?: string | null
): string {
  if (mailto && mailto.includes("subject=")) {
    const qs = mailto.split("?")[1] ?? "";
    const params = new URLSearchParams(qs);
    return params.get("subject") ?? "";
  }
  if (!msg) return "";
  if (mode === "draft") return msg.subject === "(草稿)" ? "" : msg.subject;
  if (mode === "forward") {
    return msg.subject.toLowerCase().startsWith("fwd:")
      ? msg.subject
      : `Fwd: ${msg.subject}`;
  }
  if (mode === "reply" || mode === "reply_all") {
    return msg.subject.toLowerCase().startsWith("re:")
      ? msg.subject
      : `Re: ${msg.subject}`;
  }
  return msg.subject;
}

interface RecipientFieldProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  required?: boolean;
  contacts: ContactItem[];
}

const RecipientField: React.FC<RecipientFieldProps> = ({
  label,
  value,
  onChange,
  placeholder,
  required,
  contacts,
}) => {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, []);

  const { existingSet, currentToken } = useMemo(() => {
    const parts = value.split(/[,;，；]/);
    const token = (parts[parts.length - 1] ?? "").trim().toLowerCase();
    const set = new Set(
      parts
        .slice(0, -1)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    return { existingSet: set, currentToken: token };
  }, [value]);

  const filtered = useMemo(() => {
    return contacts
      .filter((c) => !existingSet.has(c.email.toLowerCase()))
      .filter((c) => {
        if (!currentToken) return true;
        return (
          c.email.toLowerCase().includes(currentToken) ||
          c.name.toLowerCase().includes(currentToken)
        );
      })
      .slice(0, 12);
  }, [contacts, existingSet, currentToken]);

  const pickContact = (email: string) => {
    const parts = value.split(/[,;，；]/);
    parts[parts.length - 1] = email;
    const cleaned = parts.map((p) => p.trim()).filter(Boolean);
    onChange(Array.from(new Set(cleaned)).join(", ") + ", ");
    setOpen(false);
  };

  return (
    <div
      ref={boxRef}
      className="relative flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800"
    >
      <span className="w-14 shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
        {label}
      </span>
      <input
        type="text"
        required={required}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        placeholder={placeholder}
        className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
      />
      {contacts.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title="从历史往来联系人中选择"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      )}

      {open && filtered.length > 0 && (
        <div className="absolute left-14 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-800">
          <div className="px-3 py-1 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
            历史往来联系人（已收/已发）
          </div>
          {filtered.map((c) => (
            <button
              key={c.email}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                pickContact(c.email);
              }}
              className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-blue-50 dark:hover:bg-slate-700/80"
            >
              <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                {c.name}
              </span>
              <span className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {c.email}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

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
  const initAccId =
    targetMessage?.accountId || defaultAccountId || accounts[0]?.id || "";
  const initAcc = accounts.find((a) => a.id === initAccId);

  const [accountId, setAccountId] = useState(initAccId);
  const [to, setTo] = useState(() =>
    computeInitialTo(mode, targetMessage, initialMailto)
  );
  const [cc, setCc] = useState(() =>
    computeInitialCc(mode, targetMessage, initAcc?.email)
  );
  const [bcc, setBcc] = useState("");
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(() =>
    computeInitialSubject(mode, targetMessage, initialMailto)
  );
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
  const dragCounterRef = useRef(0);
  const [isMaximized, setIsMaximized] = useState(false);
  const [modalSize, setModalSize] = useState<{ width: number; height: number }>(() => {
    try {
      const raw = localStorage.getItem("q-email-compose-size");
      if (raw) {
        const parsed = JSON.parse(raw) as { width?: number; height?: number };
        if (parsed.width && parsed.height) {
          return {
            width: Math.max(480, Math.min(window.innerWidth - 32, parsed.width)),
            height: Math.max(420, Math.min(window.innerHeight - 32, parsed.height)),
          };
        }
      }
    } catch {
      // ignore
    }
    return {
      width: Math.min(720, window.innerWidth - 32),
      height: Math.min(580, window.innerHeight - 48),
    };
  });

  const startResizeModal = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsMaximized(false);
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = modalSize.width;
    const startH = modalSize.height;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(480, Math.min(window.innerWidth - 24, startW + (ev.clientX - startX)));
      const nextH = Math.max(420, Math.min(window.innerHeight - 24, startH + (ev.clientY - startY)));
      setModalSize({ width: nextW, height: nextH });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setModalSize((cur) => {
        try {
          localStorage.setItem("q-email-compose-size", JSON.stringify(cur));
        } catch {
          // ignore
        }
        return cur;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    void mailApi
      .listContacts(200)
      .then((list) => {
        const selfEmails = new Set(
          accounts.map((a) => a.email.trim().toLowerCase())
        );
        const sorted = [...list].sort((a, b) => {
          const aSelf = selfEmails.has(a.email.toLowerCase()) ? 1 : 0;
          const bSelf = selfEmails.has(b.email.toLowerCase()) ? 1 : 0;
          return aSelf - bSelf;
        });
        setContacts(sorted);
      })
      .catch(() => {});
  }, [accounts]);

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

  // 阻止窗口级默认拖放行为（避免把文件拖进窗口时 WebView 直接打开文件）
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
      try {
        const b64 = await fileToBase64(f);
        loaded.push({
          filename: f.name,
          contentType: f.type || "application/octet-stream",
          dataBase64: b64,
        });
      } catch {
        setError(`读取文件「${f.name}」失败（暂不支持拖入文件夹）`);
      }
    }
    if (loaded.length > 0) {
      setAttachments((prev) => [...prev, ...loaded]);
    }
  };

  const handleFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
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
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className="animate-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] dark:bg-black/65"
    >
      <div
        style={
          isMaximized
            ? { width: "calc(100vw - 24px)", height: "calc(100vh - 24px)" }
            : {
                width: `${modalSize.width}px`,
                height: `${modalSize.height}px`,
                maxWidth: "calc(100vw - 24px)",
                maxHeight: "calc(100vh - 24px)",
              }
        }
        className={`animate-modal-enter relative flex flex-col overflow-hidden rounded-xl border bg-white shadow-2xl dark:bg-slate-900 ${
          isDraggingFiles
            ? "border-2 border-dashed border-blue-500 ring-4 ring-blue-500/20"
            : "border-slate-200 dark:border-slate-700"
        }`}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center rounded-xl bg-blue-50/92 text-blue-700 backdrop-blur-[1px] dark:bg-blue-950/90 dark:text-blue-200">
            <Upload className="mb-2 h-9 w-9" />
            <p className="text-sm font-semibold">松开鼠标即可添加为邮件附件</p>
            <p className="mt-0.5 text-xs opacity-80">
              支持同时拖入多个文件（单文件上限 25 MB）
            </p>
          </div>
        )}

        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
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
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsMaximized((v) => !v)}
              title={isMaximized ? "还原窗口大小" : "最大化撰写窗口"}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              {isMaximized ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          autoComplete="off"
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-5 py-4"
        >
          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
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

          <RecipientField
            label="收件人"
            required
            value={to}
            onChange={setTo}
            placeholder="输入邮箱或从下拉清单选择（多人用逗号分隔）"
            contacts={contacts}
          />

          <RecipientField
            label="抄送"
            value={cc}
            onChange={setCc}
            placeholder="可选，点击下拉选择联系人"
            contacts={contacts}
          />

          {showBcc && (
            <RecipientField
              label="密送"
              value={bcc}
              onChange={setBcc}
              placeholder="收件人不可见的密送邮箱"
              contacts={contacts}
            />
          )}

          <div className="flex items-center gap-3 border-b border-slate-100 pb-2 dark:border-slate-800">
            <span className="w-14 shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
              主题
            </span>
            <input
              type="text"
              autoComplete="off"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="邮件主题"
              className="flex-1 bg-transparent text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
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
            className="min-h-[140px] flex-1 overflow-y-auto rounded-b-md border border-slate-200 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100"
          />
          </div>

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {attachments.map((att, idx) => (
                <span
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Paperclip className="h-3 w-3 text-slate-400" />
                  <span className="max-w-[200px] truncate">{att.filename}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-slate-400 hover:text-rose-600"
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

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-400">
              可直接将本地文件拖拽到窗口中作为附件
            </span>
            <div className="flex items-center gap-2">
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
          </div>
        </form>

        {!isMaximized && (
          <div
            onMouseDown={startResizeModal}
            title="拖拽调整撰写窗口大小"
            className="absolute bottom-0 right-0 z-20 flex h-4 w-4 cursor-nwse-resize items-end justify-end p-0.5 text-slate-400 hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
          >
            <svg viewBox="0 0 10 10" className="h-2.5 w-2.5 fill-current">
              <path d="M9 1L1 9H3L9 3V1ZM9 5L5 9H7L9 7V5Z" />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
};
