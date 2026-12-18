import React, { useEffect, useState } from "react";
import { Cloud, KeyRound, LogOut, ShieldCheck, X } from "lucide-react";
import {
  clearRemoteSession,
  getRemoteSession,
  getSavedServerUrl,
  loginRemoteServer,
  probeServerHealth,
} from "../services/remoteApi";

interface ServerLoginModalProps {
  mandatory?: boolean;
  onClose?: () => void;
  onAuthChanged: () => void;
}

export const ServerLoginModal: React.FC<ServerLoginModalProps> = ({
  mandatory = false,
  onClose,
  onAuthChanged,
}) => {
  const existing = getRemoteSession();
  const [serverUrl, setServerUrl] = useState(
    () => existing?.serverUrl || getSavedServerUrl() || "https://"
  );
  const [username, setUsername] = useState(existing?.username || "admin");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    clearRemoteSession();
    onAuthChanged();
    onClose?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm dark:bg-black/75">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {existing ? "已连接个人邮件服务器" : "登录个人 Q-Email 服务器"}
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
                当前处于远程服务器模式（JWT 加密鉴权）
              </div>
              <p className="mt-1.5 font-mono text-[11px] opacity-90">
                服务器：{existing.serverUrl}
              </p>
              <p className="mt-0.5 text-[11px] opacity-90">
                管理员：{existing.username}
              </p>
            </div>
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
              个人私有部署模式（不开放注册）。登录后即可在浏览器、Windows 与 Android 多端实时同步邮件。
            </p>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                服务器地址（HTTPS）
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

            {error && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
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
