import React, { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  ShieldCheck,
  X,
} from "lucide-react";
import { PROVIDER_APP_PASSWORD_LINKS, matchProviderLocally } from "../data/providers";
import { mailApi } from "../services/tauriBridge";
import type { AuthMethod, NewAccountInput, ProviderPreset } from "../types/mail";

interface AddAccountModalProps {
  providers: ProviderPreset[];
  onClose: () => void;
  onSubmit: (input: NewAccountInput, verifyConnection: boolean) => Promise<void>;
  /** 嵌入设置中心内展示时不渲染遮罩弹窗外框 */
  embedded?: boolean;
}

const AUTH_OPTIONS: {
  value: AuthMethod;
  label: string;
  desc: string;
}[] = [
  {
    value: "password",
    label: "账号密码直连",
    desc: "直接输入邮箱登录密码（同 Foxmail）",
  },
  {
    value: "auth_code",
    label: "授权码 / 应用专用密码",
    desc: "16 位客户端授权码或三方安全密码",
  },
  {
    value: "oauth2",
    label: "OAuth 2.0 (XOAUTH2)",
    desc: "浏览器 PKCE 授权或 Access Token",
  },
];

export const AddAccountModal: React.FC<AddAccountModalProps> = ({
  providers,
  onClose,
  onSubmit,
  embedded = false,
}) => {
  const [selected, setSelected] = useState<ProviderPreset>(providers[0]);
  const [authMethod, setAuthMethod] = useState<AuthMethod>(
    providers[0].authMethod
  );
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthLoading, setOauthLoading] = useState(false);
  const [imapHost, setImapHost] = useState(providers[0].imapHost);
  const [imapPort, setImapPort] = useState(providers[0].imapPort);
  const [smtpHost, setSmtpHost] = useState(providers[0].smtpHost);
  const [smtpPort, setSmtpPort] = useState(providers[0].smtpPort);
  const [smtpStarttls, setSmtpStarttls] = useState(providers[0].smtpStarttls);
  const [requiresImapId, setRequiresImapId] = useState(
    providers[0].requiresImapId
  );
  const [verifyConn, setVerifyConn] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyPreset = (p: ProviderPreset) => {
    setSelected(p);
    setAuthMethod(p.authMethod);
    setImapHost(p.imapHost);
    setImapPort(p.imapPort);
    setSmtpHost(p.smtpHost);
    setSmtpPort(p.smtpPort);
    setSmtpStarttls(p.smtpStarttls);
    setRequiresImapId(p.requiresImapId);
  };

  const handleEmailChange = (val: string) => {
    setEmail(val);
    const matched = matchProviderLocally(val);
    if (matched) {
      applyPreset(matched);
    }
  };

  const handleToggleStarttls = (useStarttls: boolean) => {
    setSmtpStarttls(useStarttls);
    if (useStarttls && smtpPort === 465) setSmtpPort(587);
    if (!useStarttls && smtpPort === 587) setSmtpPort(465);
  };

  const handleOAuthAuthorize = async () => {
    setError(null);
    if (!oauthClientId.trim()) {
      setError(
        "请先填写已注册的 OAuth 2.0 Client ID（Microsoft Entra 或 Google Cloud）"
      );
      return;
    }
    setOauthLoading(true);
    try {
      const tokenJson = await mailApi.startOAuthLogin(
        selected.id,
        oauthClientId.trim(),
        oauthClientSecret.trim() || undefined
      );
      setSecret(tokenJson);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !secret.trim()) {
      setError("请填写邮箱地址及对应的密码、授权码或 OAuth2 令牌");
      return;
    }
    if (!imapHost.trim() || !smtpHost.trim()) {
      setError("请填写完整的 IMAP 与 SMTP 服务器地址");
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(
        {
          providerId: selected.id,
          displayName: displayName.trim() || selected.name,
          email: email.trim(),
          secret: secret.trim(),
          imapHost: imapHost.trim(),
          imapPort,
          smtpHost: smtpHost.trim(),
          smtpPort,
          smtpStarttls,
          authMethod,
          requiresImapId,
          accentColor: selected.accentColor,
        },
        verifyConn
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const secretLabel =
    authMethod === "password"
      ? "邮箱登录密码"
      : authMethod === "auth_code"
        ? "客户端授权码 / 应用专用密码"
        : "OAuth 2.0 令牌 JSON 或 Access Token";

  const secretPlaceholder =
    authMethod === "password"
      ? "输入邮箱登录密码（直接通过 IMAP/SMTP TLS 验证）"
      : authMethod === "auth_code"
        ? "输入平台生成的 16 位授权码 / 客户端安全密码 / 应用专用密码"
        : "点击上方浏览器授权自动填充，或直接粘贴 Access Token / 令牌 JSON";

  const hasOAuthEndpoints = Boolean(selected.oauthAuthUrl);
  const appPasswordLinks = PROVIDER_APP_PASSWORD_LINKS[selected.id] ?? [];

  const formContent = (
    <form
      onSubmit={handleSubmit}
      className={embedded ? "space-y-4" : "space-y-4 overflow-y-auto px-6 py-5"}
    >
          {/* 1. 邮箱平台预设 */}
          <div>
            <label className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-200">
              选择邮箱平台（输入常见邮箱后缀也会自动切换）
            </label>
            <div className="grid grid-cols-3 gap-2">
              {providers.map((p) => {
                const active = p.id === selected.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p)}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                      active
                        ? "border-blue-600 bg-blue-50 text-blue-900 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:bg-slate-800"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: p.accentColor }}
                    />
                    <span className="truncate">{p.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 配置提示 */}
          <div className="flex items-start gap-2.5 rounded-lg border border-blue-100 bg-blue-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-slate-300">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <div>
              <span className="font-semibold text-blue-900 dark:text-blue-300">
                配置提示：
              </span>
              {selected.setupHint}
              {requiresImapId && (
                <span className="ml-1 inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  已启用 RFC 2971 IMAP ID
                </span>
              )}
              {appPasswordLinks.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {appPasswordLinks.map((link) => (
                    <a
                      key={link.url}
                      href={link.url}
                      onClick={(e) => {
                        e.preventDefault();
                        void mailApi.openExternalUrl(link.url);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-blue-700 transition hover:bg-blue-100 dark:border-blue-800/80 dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-900/70"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      {link.label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 2. 邮箱地址与备注 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                邮箱地址
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => handleEmailChange(e.target.value)}
                placeholder="name@company.com / name@qq.com"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                账号备注名称
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={selected.name}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
              />
            </div>
          </div>

          {/* 3. 自由切换授权方式 */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-200">
              登录 / 授权方式（可自由切换）
            </label>
            <div className="grid grid-cols-3 gap-2">
              {AUTH_OPTIONS.map((opt) => {
                const active = authMethod === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setAuthMethod(opt.value)}
                    className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition ${
                      active
                        ? "border-blue-600 bg-blue-50/90 text-blue-900 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      {opt.value === "password" ? (
                        <Lock className="h-3.5 w-3.5 shrink-0" />
                      ) : opt.value === "auth_code" ? (
                        <KeyRound className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      )}
                      {opt.label}
                    </span>
                    <span className="text-[11px] leading-tight text-slate-500 dark:text-slate-400">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* OAuth 2.0 浏览器 PKCE 面板（仅在选择了 OAuth2 且该平台支持浏览器端点时展示） */}
          {authMethod === "oauth2" && hasOAuthEndpoints && (
            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  OAuth 2.0 (PKCE) 系统浏览器一键授权
                </span>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  127.0.0.1 Loopback
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={oauthClientId}
                  onChange={(e) => setOauthClientId(e.target.value)}
                  placeholder="Client ID（Entra ID / Google Cloud）"
                  className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                />
                <input
                  type="password"
                  value={oauthClientSecret}
                  onChange={(e) => setOauthClientSecret(e.target.value)}
                  placeholder="Client Secret（可选）"
                  className="w-40 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                />
                <button
                  type="button"
                  disabled={oauthLoading}
                  onClick={() => void handleOAuthAuthorize()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {oauthLoading ? "等待回调..." : "浏览器授权"}
                </button>
              </div>
            </div>
          )}

          {/* 密码 / 授权码 / Token 输入框 */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {secretLabel}
              </label>
              {authMethod === "auth_code" && appPasswordLinks[0] && (
                <a
                  href={appPasswordLinks[0].url}
                  onClick={(e) => {
                    e.preventDefault();
                    void mailApi.openExternalUrl(appPasswordLinks[0].url);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <ExternalLink className="h-3 w-3" />
                  去申请应用专用密码 / 授权码
                </a>
              )}
            </div>
            <div className="relative">
              <input
                type={showSecret ? "text" : "password"}
                required
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={secretPlaceholder}
                className="w-full rounded-md border border-slate-300 bg-white py-2 pl-3 pr-9 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                title={showSecret ? "隐藏密码" : "显示密码"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showSecret ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* 4. IMAP / SMTP 服务器参数 */}
          <div className="grid grid-cols-4 gap-2.5">
            <div className="col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                IMAP 服务器（SSL/TLS）
              </label>
              <input
                type="text"
                required
                value={imapHost}
                onChange={(e) => setImapHost(e.target.value)}
                placeholder="imap.example.com"
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                端口
              </label>
              <input
                type="number"
                value={imapPort}
                onChange={(e) => setImapPort(Number(e.target.value))}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                SMTP 发件服务器
              </label>
              <input
                type="text"
                required
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                placeholder="smtp.example.com"
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                端口
              </label>
              <input
                type="number"
                value={smtpPort}
                onChange={(e) => setSmtpPort(Number(e.target.value))}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
              />
            </div>
          </div>

          {/* 高级协议选项 */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-300">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={verifyConn}
                onChange={(e) => setVerifyConn(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 dark:border-slate-600 dark:bg-slate-800"
              />
              添加前实时验证 IMAP 登录
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={smtpStarttls}
                onChange={(e) => handleToggleStarttls(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 dark:border-slate-600 dark:bg-slate-800"
              />
              SMTP 使用 STARTTLS (587)
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={requiresImapId}
                onChange={(e) => setRequiresImapId(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 dark:border-slate-600 dark:bg-slate-800"
              />
              发送 RFC 2971 IMAP ID
            </label>
          </div>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 pt-4 dark:border-slate-800">
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              凭据加密存于 Windows 凭据管理器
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
                disabled={submitting}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {submitting ? "正在连接验证..." : "保存并接入"}
              </button>
            </div>
          </div>
    </form>
  );

  if (embedded) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-800/30">
        <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-2.5 dark:border-slate-700">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              添加邮箱账号
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              输入邮箱自动匹配服务器，支持密码直连、授权码与 OAuth 2.0
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            返回列表
          </button>
        </div>
        {formContent}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] dark:bg-black/65">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              添加邮箱账号
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              输入邮箱自动匹配服务器，支持密码直连、授权码与 OAuth 2.0 多种授权方式
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {formContent}
      </div>
    </div>
  );
};
