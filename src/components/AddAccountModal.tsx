import React, { useState } from "react";
import { CheckCircle2, ExternalLink, Info, ShieldCheck, X } from "lucide-react";
import { matchProviderLocally } from "../data/providers";
import { mailApi } from "../services/tauriBridge";
import type { NewAccountInput, ProviderPreset } from "../types/mail";

interface AddAccountModalProps {
  providers: ProviderPreset[];
  onClose: () => void;
  onSubmit: (input: NewAccountInput, verifyConnection: boolean) => Promise<void>;
}

export const AddAccountModal: React.FC<AddAccountModalProps> = ({
  providers,
  onClose,
  onSubmit,
}) => {
  const [selected, setSelected] = useState<ProviderPreset>(providers[0]);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [secret, setSecret] = useState("");
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthLoading, setOauthLoading] = useState(false);
  const [imapHost, setImapHost] = useState(providers[0].imapHost);
  const [imapPort, setImapPort] = useState(providers[0].imapPort);
  const [smtpHost, setSmtpHost] = useState(providers[0].smtpHost);
  const [smtpPort, setSmtpPort] = useState(providers[0].smtpPort);
  const [verifyConn, setVerifyConn] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyPreset = (p: ProviderPreset) => {
    setSelected(p);
    setImapHost(p.imapHost);
    setImapPort(p.imapPort);
    setSmtpHost(p.smtpHost);
    setSmtpPort(p.smtpPort);
  };

  const handleEmailChange = (val: string) => {
    setEmail(val);
    const matched = matchProviderLocally(val);
    if (matched) {
      applyPreset(matched);
    }
  };

  const handleOAuthAuthorize = async () => {
    setError(null);
    if (!oauthClientId.trim()) {
      setError("请先填写已注册的 OAuth 2.0 Client ID（Microsoft Entra 或 Google Cloud）");
      return;
    }
    setOauthLoading(true);
    try {
      const tokenJson = await mailApi.startOAuthLogin(
        selected.id,
        oauthClientId.trim()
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
      setError("请填写邮箱地址并完成授权或填写授权码");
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
          smtpStarttls: selected.smtpStarttls,
          authMethod: selected.authMethod,
          requiresImapId: selected.requiresImapId,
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">添加邮箱账号</h2>
            <p className="text-xs text-slate-500">
              输入邮箱地址自动匹配服务器，凭据通过 Windows 凭据管理器加密存储
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
          <div>
            <label className="mb-2 block text-xs font-semibold text-slate-700">
              选择邮箱平台（输入邮箱后也会自动切换）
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
                        ? "border-blue-600 bg-blue-50 text-blue-900"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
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

          <div className="flex items-start gap-2.5 rounded-lg border border-blue-100 bg-blue-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
            <div>
              <span className="font-semibold text-blue-900">配置提示：</span>
              {selected.setupHint}
              {selected.requiresImapId && (
                <span className="ml-1 inline-flex items-center gap-1 font-medium text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  已启用 RFC 2971 IMAP ID
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                邮箱地址
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => handleEmailChange(e.target.value)}
                placeholder="name@qq.com / name@outlook.com"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                账号备注名称
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={selected.name}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {selected.authMethod === "oauth2" && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">
                  OAuth 2.0 (PKCE) 系统浏览器一键授权
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  127.0.0.1 Loopback
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={oauthClientId}
                  onChange={(e) => setOauthClientId(e.target.value)}
                  placeholder="输入 Entra ID / Google Cloud Client ID"
                  className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={oauthLoading}
                  onClick={() => void handleOAuthAuthorize()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {oauthLoading ? "等待浏览器回调..." : "浏览器授权"}
                </button>
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {selected.authMethod === "oauth2"
                ? "OAuth 2.0 令牌 JSON（授权后自动填充）或应用专用密码"
                : "客户端授权码 / 专用密码"}
            </label>
            <input
              type="password"
              required
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="请输入平台生成的 16 位授权码或通过上方按钮获取 OAuth2 令牌"
              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-4 gap-2.5">
            <div className="col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-600">
                IMAP 服务器
              </label>
              <input
                type="text"
                value={imapHost}
                onChange={(e) => setImapHost(e.target.value)}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                端口
              </label>
              <input
                type="number"
                value={imapPort}
                onChange={(e) => setImapPort(Number(e.target.value))}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-600">
                SMTP 服务器
              </label>
              <input
                type="text"
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                端口
              </label>
              <input
                type="number"
                value={smtpPort}
                onChange={(e) => setSmtpPort(Number(e.target.value))}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={verifyConn}
              onChange={(e) => setVerifyConn(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            添加前实时验证 IMAP 登录连接（推荐开启）
          </label>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              纯本地直连，令牌过期自动静默刷新
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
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
      </div>
    </div>
  );
};
