import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Settings2,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { mailApi } from "../services/tauriBridge";
import type { Account, AuthMethod } from "../types/mail";

interface AccountSettingsModalProps {
  accounts: Account[];
  onClose: () => void;
  onAddAccount: () => void;
  onDeleteAccount: (accountId: string) => Promise<void>;
  onSecretUpdated: (account: Account) => Promise<void>;
  onAccountUpdated?: (account: Account) => void;
  onPollIntervalChanged?: (minutes: number) => void;
}

const AUTH_LABEL: Record<AuthMethod, string> = {
  password: "账号密码直连",
  auth_code: "授权码 / 专用密码",
  oauth2: "OAuth 2.0",
};

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({
  accounts,
  onClose,
  onAddAccount,
  onDeleteAccount,
  onSecretUpdated,
  onAccountUpdated,
  onPollIntervalChanged,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [profileEditingId, setProfileEditingId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState("");
  const [profileEmail, setProfileEmail] = useState("");
  const [profileColor, setProfileColor] = useState("#1D4ED8");
  const [sigEditingId, setSigEditingId] = useState<string | null>(null);
  const [sigText, setSigText] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [verifyBeforeSave, setVerifyBeforeSave] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pollMinutes, setPollMinutes] = useState<number>(5);
  const [appLockPin, setAppLockPin] = useState("");
  const [appLockEnabled, setAppLockEnabled] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    void mailApi.getAppPref("poll_minutes").then((v) => {
      if (v) setPollMinutes(Number(v) || 0);
    });
    void mailApi.getAppPref("app_lock_pin").then((v) => {
      setAppLockEnabled(Boolean(v));
    });
  }, []);

  const ACCENT_PRESETS = ["#1D4ED8", "#0F766E", "#D97706", "#DC2626", "#7C3AED", "#0284C7"];

  const handleOpenProfile = (acc: Account) => {
    if (profileEditingId === acc.id) {
      setProfileEditingId(null);
      return;
    }
    setProfileName(acc.displayName);
    setProfileEmail(acc.email);
    setProfileColor(acc.accentColor || "#1D4ED8");
    setProfileEditingId(acc.id);
    setEditingId(null);
    setSigEditingId(null);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const handleSaveProfile = async (acc: Account) => {
    setFeedback(null);
    if (!profileName.trim()) {
      setFeedback({ type: "err", text: "发件人名称不能为空" });
      return;
    }
    if (!profileEmail.trim() || !profileEmail.includes("@")) {
      setFeedback({ type: "err", text: "请输入有效的发件人邮箱地址" });
      return;
    }
    setBusyId(acc.id);
    try {
      const updated = await mailApi.updateAccountProfile(
        acc.id,
        profileName.trim(),
        profileEmail.trim(),
        profileColor
      );
      onAccountUpdated?.(updated);
      setProfileEditingId(null);
      setFeedback({
        type: "ok",
        text: `已更新发件人信息：${updated.displayName} <${updated.email}>`,
      });
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSecret = async (acc: Account) => {
    setFeedback(null);
    if (!secretInput.trim()) {
      setFeedback({ type: "err", text: "请输入新的密码、授权码或 OAuth2 令牌" });
      return;
    }
    setBusyId(acc.id);
    try {
      await mailApi.updateAccountSecret(acc.id, secretInput.trim(), verifyBeforeSave);
      setSecretInput("");
      setEditingId(null);
      setFeedback({
        type: "ok",
        text: `已更新「${acc.email}」的凭据并完成持久化校验`,
      });
      await onSecretUpdated(acc);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenSig = async (acc: Account) => {
    if (sigEditingId === acc.id) {
      setSigEditingId(null);
      return;
    }
    const existing = (await mailApi.getAppPref(`sig:${acc.id}`)) ?? "";
    setSigText(existing);
    setSigEditingId(acc.id);
    setEditingId(null);
    setProfileEditingId(null);
    setConfirmDeleteId(null);
  };

  const handleSaveSig = async (acc: Account) => {
    await mailApi.setAppPref(`sig:${acc.id}`, sigText);
    setSigEditingId(null);
    setFeedback({ type: "ok", text: `已保存「${acc.email}」的独立邮件签名` });
  };

  const handleFastHeaders = async (acc: Account) => {
    setBusyId(acc.id);
    setFeedback(null);
    try {
      const n = await mailApi.syncHeadersFast(acc.id, 100);
      setFeedback({ type: "ok", text: `快速同步完成：拉取 ${n} 封邮件头` });
      await onSecretUpdated(acc);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (acc: Account) => {
    setFeedback(null);
    setBusyId(acc.id);
    try {
      await onDeleteAccount(acc.id);
      setConfirmDeleteId(null);
      setFeedback({
        type: "ok",
        text: `已移除账号「${acc.email}」及本地缓存邮件、加密凭据`,
      });
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePollChange = async (minutes: number) => {
    setPollMinutes(minutes);
    await mailApi.setAppPref("poll_minutes", String(minutes));
    onPollIntervalChanged?.(minutes);
    setFeedback({
      type: "ok",
      text: minutes > 0 ? `已开启后台每 ${minutes} 分钟自动轮询兜底` : "已关闭定时轮询",
    });
  };

  const handleSaveAppLock = async () => {
    if (!appLockPin.trim()) {
      await mailApi.setAppPref("app_lock_pin", "");
      setAppLockEnabled(false);
      setFeedback({ type: "ok", text: "已关闭应用启动锁" });
      return;
    }
    await mailApi.setAppPref("app_lock_pin", appLockPin.trim());
    setAppLockPin("");
    setAppLockEnabled(true);
    setFeedback({ type: "ok", text: "已启用应用启动锁（下次启动或手动锁定生效）" });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] dark:bg-black/65">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Settings2 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                账号管理与系统设置
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                更新凭据、独立签名、快速邮件头同步、轮询兜底与应用启动锁
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
          {feedback && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs ${
                feedback.type === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300"
                  : "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300"
              }`}
            >
              {feedback.type === "ok" && <CheckCircle2 className="h-4 w-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          {accounts.map((acc) => {
            const isEditing = editingId === acc.id;
            const isProfile = profileEditingId === acc.id;
            const isSig = sigEditingId === acc.id;
            const isConfirmDelete = confirmDeleteId === acc.id;
            const isBusy = busyId === acc.id;
            return (
              <div
                key={acc.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white"
                      style={{ backgroundColor: acc.accentColor }}
                    >
                      {acc.displayName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {acc.displayName}
                        </span>
                        <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800 dark:bg-blue-900/50 dark:text-blue-200">
                          {AUTH_LABEL[acc.authMethod]}
                        </span>
                      </div>
                      <div className="truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                        {acc.email}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleOpenProfile(acc)}
                      title="修改发件人名称、邮箱与标识色"
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-50 ${
                        isProfile
                          ? "border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      }`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      发件人
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleFastHeaders(acc)}
                      title="仅同步邮件头（跳过大附件，更快）"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      快同步
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleOpenSig(acc)}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      签名
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setEditingId(isEditing ? null : acc.id);
                        setProfileEditingId(null);
                        setSigEditingId(null);
                        setSecretInput("");
                        setConfirmDeleteId(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      凭据
                    </button>
                    {isConfirmDelete ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(acc)}
                        className="rounded-md bg-rose-600 px-2 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                      >
                        确认移除
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmDeleteId(acc.id);
                          setEditingId(null);
                          setProfileEditingId(null);
                          setSigEditingId(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:bg-slate-900 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        移除
                      </button>
                    )}
                  </div>
                </div>

                {isProfile && (
                  <div className="mt-3 space-y-2.5 border-t border-slate-200 pt-3 dark:border-slate-700">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          发件人名称（收件人看到的昵称）
                        </label>
                        <input
                          type="text"
                          value={profileName}
                          onChange={(e) => setProfileName(e.target.value)}
                          placeholder="例如：黄茂秋 / Kyber"
                          className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          发件人邮箱地址
                        </label>
                        <input
                          type="email"
                          value={profileEmail}
                          onChange={(e) => setProfileEmail(e.target.value)}
                          placeholder="name@company.com"
                          className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          标识色：
                        </span>
                        {ACCENT_PRESETS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setProfileColor(c)}
                            className={`h-5 w-5 rounded-full transition ${
                              profileColor === c ? "ring-2 ring-blue-500 ring-offset-2 dark:ring-offset-slate-900" : ""
                            }`}
                            style={{ backgroundColor: c }}
                            title={c}
                          />
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setProfileEditingId(null)}
                          className="rounded border border-slate-200 px-3 py-1 text-xs dark:border-slate-700"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSaveProfile(acc)}
                          className="rounded bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {isBusy ? "保存中..." : "保存发件人"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {isSig && (
                  <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                    <textarea
                      rows={3}
                      value={sigText}
                      onChange={(e) => setSigText(e.target.value)}
                      placeholder="例如：张三 | 产品研发部&#10;Tel: 138-0000-0000"
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setSigEditingId(null)}
                        className="rounded border border-slate-200 px-3 py-1 text-xs dark:border-slate-700"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveSig(acc)}
                        className="rounded bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                      >
                        保存签名
                      </button>
                    </div>
                  </div>
                )}

                {isEditing && (
                  <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={secretInput}
                        onChange={(e) => setSecretInput(e.target.value)}
                        placeholder="输入新的邮箱密码、授权码或 OAuth2 令牌"
                        className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSaveSecret(acc)}
                        className="shrink-0 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {isBusy ? "验证中..." : "验证并保存"}
                      </button>
                    </div>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                      <input
                        type="checkbox"
                        checked={verifyBeforeSave}
                        onChange={(e) => setVerifyBeforeSave(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      保存前先通过 IMAP 实时验证新凭据
                    </label>
                  </div>
                )}
              </div>
            );
          })}

          {/* 系统级设置：轮询兜底 + 应用启动锁 + mailto 协议 */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  后台定时轮询兜底（适配不支持 IDLE 的服务器）
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  在 IMAP IDLE 之外按固定间隔自动检查新邮件
                </div>
              </div>
              <select
                value={pollMinutes}
                onChange={(e) => void handlePollChange(Number(e.target.value))}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value={0}>关闭轮询</option>
                <option value={1}>每 1 分钟</option>
                <option value={5}>每 5 分钟</option>
                <option value={15}>每 15 分钟</option>
              </select>
            </div>

            <div className="border-t border-slate-200 pt-3 dark:border-slate-700">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                应用启动锁（当前：{appLockEnabled ? "已启用" : "未启用"}）
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={appLockPin}
                  onChange={(e) => setAppLockPin(e.target.value)}
                  placeholder={appLockEnabled ? "输入新密码更新，或留空后点击清除" : "设置本地解锁密码 / PIN"}
                  className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveAppLock()}
                  className="rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  {appLockPin.trim() ? "设置锁" : appLockEnabled ? "清除锁" : "保存"}
                </button>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
              默认邮件协议（<code className="font-mono">mailto:</code>）与开机自启：在 Windows 「设置 → 应用 → 默认应用 / 启动」中将 Q-Email 设为默认邮件客户端或开启自启即可自动生效。
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-slate-200 px-6 py-3.5 dark:border-slate-800">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Windows 凭据管理器 + 本地持久化双重兜底
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onAddAccount();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              添加账号
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
