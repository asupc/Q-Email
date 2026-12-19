import React, { useCallback, useEffect, useState } from "react";
import {
  Cloud,
  Database,
  KeyRound,
  LogOut,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import {
  clearOfflineCache,
  formatCacheBytes,
  getOfflineCacheStats,
  isOfflineCacheEnabled,
  setOfflineCacheEnabled,
  type OfflineCacheStats,
} from "../services/offlineCache";
import {
  clearRemoteSession,
  disconnectWs,
  getRemoteSession,
  getSavedServerUrl,
  isOfflineReadOnlyMode,
  loginRemoteServer,
  probeServerHealth,
  setOfflineReadOnlyMode,
} from "../services/remoteApi";

interface ServerLoginModalProps {
  mandatory?: boolean;
  clientOnly?: boolean;
  onClose?: () => void;
  onAuthChanged: () => void;
}

function formatTime(iso: string | null): string {
  if (!iso) return "尚未缓存";
  try {
    return new Date(iso).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return iso;
  }
}

export const ServerLoginModal: React.FC<ServerLoginModalProps> = ({
  mandatory = false,
  clientOnly = false,
  onClose,
  onAuthChanged,
}) => {
  const existing = getRemoteSession();
  const readOnlyOffline = isOfflineReadOnlyMode();
  const [serverUrl, setServerUrl] = useState(
    () => existing?.serverUrl || getSavedServerUrl() || "https://"
  );
  const [username, setUsername] = useState(existing?.username || "admin");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [cacheEnabled, setCacheEnabled] = useState<boolean>(() =>
    isOfflineCacheEnabled()
  );
  const [cacheStats, setCacheStats] = useState<OfflineCacheStats>({
    enabled: true,
    messageCount: 0,
    attachmentCount: 0,
    estimatedBytes: 0,
    lastSyncedAt: null,
  });

  const activeServerForStats =
    existing?.serverUrl ||
    (/^https?:\/\/.+/i.test(serverUrl) ? serverUrl : getSavedServerUrl());

  const refreshCacheStats = useCallback(async () => {
    const stats = await getOfflineCacheStats(
      activeServerForStats || undefined
    );
    setCacheStats(stats);
  }, [activeServerForStats]);

  useEffect(() => {
    void refreshCacheStats();
  }, [refreshCacheStats]);

  useEffect(() => {
    if (!serverUrl || !/^https?:\/\/.+/i.test(serverUrl)) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void probeServerHealth(serverUrl)
        .then((info) => {
          if (!cancelled) setTotpRequired(Boolean(info.totpRequired));
        })
        .catch(() => {});
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [serverUrl]);

  const handleToggleCache = (checked: boolean) => {
    setOfflineCacheEnabled(checked);
    setCacheEnabled(checked);
    setCacheStats((prev) => ({ ...prev, enabled: checked }));
    setCacheNotice(
      checked
        ? "已启用本地离线缓存，后续浏览的邮件与附件将自动缓存以备离线查看。"
        : "已暂停写入新缓存（已缓存数据仍保留，可点击下方按钮清空）。"
    );
  };

  const handleClearCache = async () => {
    await clearOfflineCache(activeServerForStats || undefined);
    await refreshCacheStats();
    setCacheNotice("已清空本地离线缓存数据。");
  };

  const handleEnterOfflineView = () => {
    setOfflineReadOnlyMode(true);
    onAuthChanged();
    onClose?.();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginRemoteServer(serverUrl, username, password, totpCode);
      onAuthChanged();
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = () => {
    disconnectWs();
    clearRemoteSession();
    setOfflineReadOnlyMode(false);
    onAuthChanged();
    onClose?.();
  };

  const cacheSection = (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/80 p-3 text-xs dark:border-slate-700/80 dark:bg-slate-800/60">
      <div className="flex items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
          <input
            type="checkbox"
            checked={cacheEnabled}
            onChange={(e) => handleToggleCache(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          <Database className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
          允许客户端缓存数据（离线只读查看）
        </label>
        <button
          type="button"
          onClick={() => void handleClearCache()}
          disabled={
            cacheStats.messageCount === 0 &&
            cacheStats.attachmentCount === 0 &&
            !cacheStats.lastSyncedAt
          }
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-rose-400 dark:hover:bg-rose-950/50"
        >
          <Trash2 className="h-3 w-3" />
          清空缓存
        </button>
      </div>
      <div className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
        当前已缓存 <span className="font-semibold text-slate-700 dark:text-slate-200">{cacheStats.messageCount}</span> 封邮件、
        <span className="font-semibold text-slate-700 dark:text-slate-200">{cacheStats.attachmentCount}</span> 个附件
        （约 {formatCacheBytes(cacheStats.estimatedBytes)}）· 最近同步：{formatTime(cacheStats.lastSyncedAt)}
      </div>
      {cacheNotice && (
        <div className="text-[11px] text-blue-600 dark:text-blue-400">
          {cacheNotice}
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm dark:bg-black/75">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {existing ? "已连接个人邮件服务器" : "连接个人 Q-Email 服务端"}
            </h2>
          </div>
          {!mandatory && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {existing ? (
          <div className="space-y-4 px-5 py-5">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="h-4 w-4" />
                当前处于服务端连接模式（JWT 加密鉴权）
              </div>
              <p className="mt-1.5 font-mono text-[11px] opacity-90">
                服务器：{existing.serverUrl}
              </p>
              <p className="mt-0.5 text-[11px] opacity-90">
                管理员：{existing.username}
              </p>
            </div>
            {cacheSection}
            <div className="flex justify-end gap-2">
              {!mandatory && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  保持连接
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <LogOut className="h-3.5 w-3.5" />
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="space-y-3.5 px-5 py-5">
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {clientOnly
                ? "当前为纯客户端模式：所有数据均存储在服务端，默认需连接服务端后使用；若曾开启缓存，断网时也可离线只读查看已缓存数据。"
                : "个人私有部署模式（不开放注册）。登录后即可在浏览器、Windows 与 Android 多端实时同步邮件。"}
            </p>

            {readOnlyOffline && (
              <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300">
                <WifiOff className="h-3.5 w-3.5 shrink-0" />
                <span>当前正在离线只读查看缓存，重新登录后恢复全部功能。</span>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                服务器地址（HTTPS / HTTP）
              </label>
              <input
                type="url"
                required
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="https://mail.your-domain.com"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                管理员用户名
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                管理员密码
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入服务器配置的管理员密码"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            {totpRequired && (
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <KeyRound className="h-3.5 w-3.5 text-blue-600" />
                  两步验证码（6 位 TOTP）
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="输入验证器中的 6 位数字"
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tracking-widest text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
            )}

            {cacheSection}

            {error && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              {cacheStats.messageCount > 0 && !readOnlyOffline && (
                <button
                  type="button"
                  onClick={handleEnterOfflineView}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                >
                  <WifiOff className="h-3.5 w-3.5" />
                  离线查看缓存 ({cacheStats.messageCount})
                </button>
              )}
              {!mandatory && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  取消
                </button>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {submitting ? "正在验证..." : "安全登录"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
