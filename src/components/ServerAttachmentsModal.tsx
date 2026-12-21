import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  CloudUpload,
  Download,
  Eye,
  FileText,
  HardDrive,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  getRemoteSession,
  serverVaultApi,
  triggerBase64Download,
} from "../services/remoteApi";
import { ConfirmDialog } from "./ConfirmDialog";
import type { SavedAttachmentItem } from "../types/mail";

interface ServerAttachmentsModalProps {
  onClose: () => void;
  onOpenServerLogin: () => void;
  embedded?: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export const ServerAttachmentsModal: React.FC<ServerAttachmentsModalProps> = ({
  onClose,
  onOpenServerLogin,
  embedded = false,
}) => {
  const session = getRemoteSession();
  const [items, setItems] = useState<SavedAttachmentItem[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadNote, setUploadNote] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<SavedAttachmentItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    filename: string;
    contentType: string;
    url: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadList = useCallback(
    async (keyword: string) => {
      if (!getRemoteSession()) return;
      setLoading(true);
      setError(null);
      try {
        const list = await serverVaultApi.listSavedAttachments(keyword);
        setItems(list);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => {
      void loadList(query);
    }, 180);
    return () => clearTimeout(timer);
  }, [query, session?.serverUrl, session?.token, loadList]);

  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  const totalBytes = useMemo(
    () => items.reduce((sum, item) => sum + item.sizeBytes, 0),
    [items]
  );

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      let okCount = 0;
      for (const file of files) {
        if (file.size > 30 * 1024 * 1024) {
          throw new Error(`文件「${file.name}」超过 30MB 上限`);
        }
        const dataBase64 = await readFileAsBase64(file);
        await serverVaultApi.saveAttachmentToServer({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          dataBase64,
          note: uploadNote.trim() || undefined,
        });
        okCount += 1;
      }
      setUploadNote("");
      setNotice(`已上传 ${okCount} 个文件到服务器附件库`);
      await loadList(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (item: SavedAttachmentItem, openPreview = false) => {
    setBusyId(item.id);
    setError(null);
    try {
      const blob = await serverVaultApi.downloadSavedAttachment(item.id);
      if (openPreview) {
        const bin = atob(blob.dataBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: blob.contentType }));
        setPreview((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { filename: blob.filename, contentType: blob.contentType, url };
        });
      } else {
        triggerBase64Download(blob.filename, blob.contentType, blob.dataBase64);
        setNotice(`已开始下载：${blob.filename}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const executeDelete = async (item: SavedAttachmentItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      await serverVaultApi.deleteSavedAttachment(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setNotice(`已删除：${item.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = (item: SavedAttachmentItem) => {
    setConfirmDeleteItem(item);
  };

  const panel = (
    <div
      className={
        embedded
          ? "flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
          : "flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      }
    >
      {/* 头部 */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
            <HardDrive className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              服务器附件库
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {session
                ? `已连接 ${session.serverUrl} · 共 ${items.length} 个文件（${formatBytes(totalBytes)}）`
                : "未连接私有服务器"}
            </p>
          </div>
        </div>
        {!embedded && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

        {!session ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <Cloud className="h-10 w-10 text-slate-300 dark:text-slate-600" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              连接私有服务器后即可使用云端附件库
            </p>
            <p className="max-w-md text-xs text-slate-500 dark:text-slate-400">
              支持将邮件附件或本地文件归档保存到你的个人服务器，并跨浏览器、Windows 客户端和手机端随时检索与下载。
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenServerLogin();
              }}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Cloud className="h-3.5 w-3.5" />
              连接个人私有服务器
            </button>
          </div>
        ) : (
          <>
            {/* 查询与上传区 */}
            <div className="space-y-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="按文件名、来源邮件主题、发件人或备注搜索..."
                    className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void loadList(query)}
                  disabled={loading}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  刷新
                </button>
              </div>

              {/* 拖拽/点击上传本地文件 */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  if (e.dataTransfer.files?.length) {
                    void handleUploadFiles(e.dataTransfer.files);
                  }
                }}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3.5 py-2.5 text-xs transition ${
                  dragActive
                    ? "border-blue-500 bg-blue-50/70 dark:bg-blue-950/40"
                    : "border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900"
                }`}
              >
                <div className="flex flex-1 flex-wrap items-center gap-2">
                  <CloudUpload className="h-4 w-4 shrink-0 text-blue-600" />
                  <span className="text-slate-600 dark:text-slate-300">
                    拖拽文件到此处，或点击上传到服务器（单文件 ≤ 30MB）
                  </span>
                  <input
                    type="text"
                    value={uploadNote}
                    onChange={(e) => setUploadNote(e.target.value)}
                    placeholder="可选备注（如：2026 发票）"
                    className="w-44 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  />
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleUploadFiles(e.target.files);
                      e.target.value = "";
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  {uploading ? "上传中..." : "选择文件"}
                </button>
              </div>

              {(error || notice) && (
                <div
                  className={`rounded-md border px-3 py-1.5 text-xs ${
                    error
                      ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                  }`}
                >
                  {error || notice}
                </div>
              )}
            </div>

            {/* 附件列表 */}
            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
              {loading && items.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">正在加载服务器附件...</div>
              ) : items.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-14 text-center text-xs text-slate-400">
                  <FileText className="h-8 w-8 stroke-[1.5] opacity-60" />
                  <span>
                    {query.trim()
                      ? `未找到匹配「${query.trim()}」的已保存附件`
                      : "服务器附件库暂无文件，可在邮件附件旁点击「存到服务器」或直接上传"}
                  </span>
                </div>
              ) : (
                items.map((item) => {
                  const canPreview =
                    item.contentType.startsWith("image/") ||
                    item.contentType === "application/pdf" ||
                    /\.(png|jpe?g|gif|webp|pdf)$/i.test(item.filename);
                  const isBusy = busyId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {item.filename}
                          </span>
                          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            {formatBytes(item.sizeBytes)}
                          </span>
                          {item.note && (
                            <span className="truncate rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                              {item.note}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {item.sourceSubject && (
                            <span className="max-w-xs truncate">
                              来源邮件：{item.sourceSubject}
                            </span>
                          )}
                          {item.sourceFrom && (
                            <span className="max-w-[200px] truncate">
                              发件人：{item.sourceFrom}
                            </span>
                          )}
                          <span className="font-mono text-[10.5px] text-slate-400">
                            保存于 {new Date(item.savedAt).toLocaleString("zh-CN")}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {canPreview && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownload(item, true)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-50 dark:border-slate-700 dark:text-blue-400 dark:hover:bg-blue-950/40"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            预览
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDownload(item, false)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          <Download className="h-3.5 w-3.5" />
                          下载
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item)}
                          title="从服务器删除"
                          className="rounded-md border border-slate-200 p-1 text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
    </div>
  );

  const overlays = (
    <>
      {/* 在线预览弹窗 */}
      {preview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 sm:p-6">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                附件预览：{preview.filename}
              </span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(preview.url);
                  setPreview(null);
                }}
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-100 p-4 dark:bg-slate-950">
              {preview.contentType.startsWith("image/") ? (
                <img
                  src={preview.url}
                  alt={preview.filename}
                  className="max-h-[75vh] max-w-full rounded object-contain"
                />
              ) : (
                <iframe
                  src={preview.url}
                  title={preview.filename}
                  className="h-[75vh] w-full rounded bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
      {confirmDeleteItem && (
        <ConfirmDialog
          options={{
            title: "永久删除附件",
            description: `确定从服务器附件库永久删除「${confirmDeleteItem.filename}」吗？删除后无法恢复。`,
            confirmText: "确认删除",
            danger: true,
          }}
          onCancel={() => setConfirmDeleteItem(null)}
          onConfirm={() => {
            const target = confirmDeleteItem;
            setConfirmDeleteItem(null);
            void executeDelete(target);
          }}
        />
      )}
    </>
  );

  if (embedded) {
    return (
      <>
        {panel}
        {overlays}
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-xs sm:p-6">
      {panel}
      {overlays}
    </div>
  );
};