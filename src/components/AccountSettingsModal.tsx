import React, { useEffect, useState } from "react";
import {
  Archive,
  Bell,
  Check,
  CheckCircle2,
  Cloud,
  Database,
  Filter,
  HardDrive,
  KeyRound,
  Layout,
  Lock,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  UserCircle2,
  X,
  Zap,
} from "lucide-react";
import {
  clearOfflineCache,
  formatCacheBytes,
  getOfflineCacheStats,
  isOfflineCacheEnabled,
  setOfflineCacheEnabled,
  type OfflineCacheStats,
} from "../services/offlineCache";
import { getRemoteSession, isOfflineMode } from "../services/remoteApi";
import { mailApi } from "../services/tauriBridge";
import { AddAccountModal } from "./AddAccountModal";
import { ConfirmDialog, type ConfirmDialogOptions } from "./ConfirmDialog";
import { ServerAttachmentsModal } from "./ServerAttachmentsModal";
import { THEME_SKINS, type ThemeSkinId } from "../styles/themeSkins";
import type { Account, AuthMethod, NewAccountInput, ProviderPreset } from "../types/mail";

export type ReadingFontSize = "sm" | "md" | "lg";

export interface AppSettingsSnapshot {
  darkMode: boolean;
  themeSkin: ThemeSkinId;
  viewMode: "list" | "chat";
  splitLayout: "right" | "bottom";
  autoRemoteImages: boolean;
  chatDefaultPlain: boolean;
  chatSendMode: "re" | "new";
  readingFontSize: ReadingFontSize;
  desktopNotify: boolean;
  snoozeHours: number;
}

interface AccountSettingsModalProps {
  accounts: Account[];
  providers?: ProviderPreset[];
  settings: AppSettingsSnapshot;
  onUpdateSettings: (patch: Partial<AppSettingsSnapshot>) => void;
  onClose: () => void;
  onAddAccount: () => void;
  onSubmitNewAccount?: (input: NewAccountInput, verifyConnection: boolean) => Promise<void>;
  onBackupAccountMbox?: (account: Account) => Promise<void>;
  onDeleteAccount: (accountId: string) => Promise<void>;
  onSecretUpdated: (account: Account) => Promise<void>;
  onAccountUpdated?: (account: Account) => void;
  onPollIntervalChanged?: (minutes: number) => void;
  onLockNow?: () => void;
  onOpenRules?: () => void;
  onOpenServerLogin?: () => void;
  initialShowAddAccount?: boolean;
  initialTab?: SettingsTab;
}

export type SettingsTab = "accounts" | "appearance" | "sync" | "server" | "vault" | "security";

const AUTH_LABEL: Record<AuthMethod, string> = {
  password: "账号密码直连",
  auth_code: "授权码 / 专用密码",
  oauth2: "OAuth 2.0",
};

const ACCENT_PRESETS = ["#1D4ED8", "#0F766E", "#D97706", "#DC2626", "#7C3AED", "#0284C7"];

const TABS: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "accounts", label: "账号管理", icon: UserCircle2 },
  { id: "appearance", label: "外观与阅读", icon: Palette },
  { id: "sync", label: "同步与通知", icon: Bell },
  { id: "server", label: "服务器与缓存", icon: Database },
  { id: "vault", label: "服务器附件库", icon: HardDrive },
  { id: "security", label: "安全与系统", icon: ShieldCheck },
];

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({
  accounts,
  providers = [],
  settings,
  onUpdateSettings,
  onClose,
  onAddAccount,
  onSubmitNewAccount,
  onBackupAccountMbox,
  onDeleteAccount,
  onSecretUpdated,
  onAccountUpdated,
  onPollIntervalChanged,
  onLockNow,
  onOpenRules,
  onOpenServerLogin,
  initialShowAddAccount = false,
  initialTab = "accounts",
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [showAddForm, setShowAddForm] = useState<boolean>(initialShowAddAccount);
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmDialogOptions;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [modalSize, setModalSize] = useState<{ width: number; height: number }>(() => {
    try {
      const raw = localStorage.getItem("q-email-settings-size");
      if (raw) {
        const parsed = JSON.parse(raw) as { width?: number; height?: number };
        if (parsed.width && parsed.height) {
          return {
            width: Math.max(580, Math.min(window.innerWidth - 32, parsed.width)),
            height: Math.max(460, Math.min(window.innerHeight - 32, parsed.height)),
          };
        }
      }
    } catch {
      // ignore
    }
    return {
      width: Math.min(840, window.innerWidth - 32),
      height: Math.min(640, window.innerHeight - 48),
    };
  });

  const startResizeModal = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = modalSize.width;
    const startH = modalSize.height;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(580, Math.min(window.innerWidth - 24, startW + (ev.clientX - startX)));
      const nextH = Math.max(460, Math.min(window.innerHeight - 24, startH + (ev.clientY - startY)));
      setModalSize({ width: nextW, height: nextH });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setModalSize((cur) => {
        try {
          localStorage.setItem("q-email-settings-size", JSON.stringify(cur));
        } catch {
          // ignore
        }
        return cur;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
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
  const [cacheEnabled, setCacheEnabled] = useState<boolean>(() => isOfflineCacheEnabled());
  const [cacheStats, setCacheStats] = useState<OfflineCacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [notifyPermission, setNotifyPermission] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported"
  );
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const remoteSession = getRemoteSession();
  const offline = isOfflineMode();

  const refreshCacheStats = async () => {
    try {
      const stats = await getOfflineCacheStats(remoteSession?.serverUrl);
      setCacheStats(stats);
    } catch {
      setCacheStats(null);
    }
  };

  useEffect(() => {
    void mailApi.getAppPref("poll_minutes").then((v) => {
      if (v) setPollMinutes(Number(v) || 0);
    });
    void mailApi.getAppPref("app_lock_pin").then((v) => {
      setAppLockEnabled(Boolean(v));
    });
    void refreshCacheStats();
  }, []);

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

  const handleRequestNotifyPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    setNotifyPermission(perm);
    if (perm === "granted") {
      onUpdateSettings({ desktopNotify: true });
      setFeedback({ type: "ok", text: "已获得系统桌面通知权限" });
    } else {
      setFeedback({ type: "err", text: "通知权限未授予，请在系统或浏览器设置中允许通知" });
    }
  };

  const handleToggleOfflineCache = (enabled: boolean) => {
    setOfflineCacheEnabled(enabled);
    setCacheEnabled(enabled);
    setFeedback({
      type: "ok",
      text: enabled ? "已开启本地离线只读缓存" : "已关闭本地离线缓存（不会再写入新缓存）",
    });
    void refreshCacheStats();
  };

  const executeClearCache = async () => {
    setClearingCache(true);
    try {
      await clearOfflineCache();
      await refreshCacheStats();
      setFeedback({ type: "ok", text: "已清空本机离线缓存" });
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setClearingCache(false);
    }
  };

  const handleClearCache = () => {
    setConfirmState({
      options: {
        title: "清空本机离线缓存",
        description: "确定清空本机所有已缓存的离线邮件与附件副本吗？云端数据不受影响。",
        confirmText: "确认清空",
        danger: true,
      },
      onConfirm: executeClearCache,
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
    setFeedback({ type: "ok", text: "已启用应用启动锁（下次启动或点击「立即锁定」生效）" });
  };

  return (
    <div className="animate-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[2px] sm:p-4 dark:bg-black/70">
      <div
        style={{
          width: `${modalSize.width}px`,
          height: `${modalSize.height}px`,
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "calc(100vh - 24px)",
        }}
        className="animate-modal-enter relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Settings2 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                设置中心
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                账号发件人、外观阅读偏好、同步通知、服务器缓存与安全选项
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

        {/* 主体：左侧分组导航 + 右侧配置区 */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <aside className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/80 p-2 sm:w-44 sm:flex-col sm:border-b-0 sm:border-r sm:p-3 dark:border-slate-800 dark:bg-slate-950/50">
            {TABS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveTab(id);
                    setShowAddForm(false);
                    setFeedback(null);
                    if (id === "server") void refreshCacheStats();
                  }}
                  className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                    active
                      ? "bg-blue-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="whitespace-nowrap">{label}</span>
                </button>
              );
            })}
          </aside>

          <div
            key={activeTab}
            className={
              activeTab === "vault"
                ? "animate-pane-enter flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4"
                : "animate-pane-enter flex-1 space-y-3 overflow-y-auto px-5 py-4"
            }
          >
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

            {/* Tab 1: 账号管理 */}
            {activeTab === "accounts" && (
              <div className="space-y-3">
                {showAddForm && onSubmitNewAccount && providers.length > 0 ? (
                  <AddAccountModal
                    embedded
                    providers={providers}
                    onClose={() => setShowAddForm(false)}
                    onSubmit={async (input, verifyConnection) => {
                      await onSubmitNewAccount(input, verifyConnection);
                      setShowAddForm(false);
                      setFeedback({ type: "ok", text: `已成功添加邮箱账号：${input.email}` });
                    }}
                  />
                ) : accounts.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    尚未绑定邮箱账号，点击下方「添加账号」即可接入。
                  </div>
                ) : (
                  accounts.map((acc) => {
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
                            {onBackupAccountMbox && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={async () => {
                                  setBusyId(acc.id);
                                  try {
                                    await onBackupAccountMbox(acc);
                                    setFeedback({
                                      type: "ok",
                                      text: `已导出「${acc.email}」的 .mbox 备份文件`,
                                    });
                                  } catch (err) {
                                    setFeedback({
                                      type: "err",
                                      text: err instanceof Error ? err.message : String(err),
                                    });
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                title="备份该账号收件箱邮件为 .mbox 文件"
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                              >
                                <Archive className="h-3.5 w-3.5" />
                                备份
                              </button>
                            )}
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
                                      profileColor === c
                                        ? "ring-2 ring-blue-500 ring-offset-2 dark:ring-offset-slate-900"
                                        : ""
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
                  })
                )}
              </div>
            )}

            {/* Tab 2: 外观与阅读 */}
            {activeTab === "appearance" && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      界面主题
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      切换浅色或深色护眼主题
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => onUpdateSettings({ darkMode: false })}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                        !settings.darkMode
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      <Sun className="h-3.5 w-3.5" />
                      浅色
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateSettings({ darkMode: true })}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                        settings.darkMode
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      <Moon className="h-3.5 w-3.5" />
                      深色
                    </button>
                  </div>
                </div>

                <div className="border-t border-slate-200/70 pt-3 dark:border-slate-700/70">
                  <div className="mb-2 flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        配色皮肤
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        6 套精选主题色，自动适配浅色与深色模式并同步云端
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {THEME_SKINS.map((skin) => {
                      const active = settings.themeSkin === skin.id;
                      return (
                        <button
                          key={skin.id}
                          type="button"
                          onClick={() => onUpdateSettings({ themeSkin: skin.id })}
                          className={`group flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition ${
                            active
                              ? "border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30 dark:border-blue-400 dark:bg-blue-950/50"
                              : "border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:hover:border-slate-600"
                          }`}
                        >
                          <span
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white shadow-sm"
                            style={{
                              backgroundImage: `linear-gradient(135deg, ${skin.swatchFrom}, ${skin.swatchTo})`,
                            }}
                          >
                            {active && <Check className="h-3.5 w-3.5" />}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                              {skin.name}
                            </div>
                            <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                              {skin.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      默认展示形态
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      传统邮件列表，或按往来联系人聚合的聊天会话视图
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    {(
                      [
                        ["list", "列表模式"],
                        ["chat", "会话模式"],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onUpdateSettings({ viewMode: mode })}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          settings.viewMode === mode
                            ? "bg-blue-600 text-white"
                            : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                      <Layout className="h-3.5 w-3.5 text-blue-600" />
                      桌面端阅读分栏布局
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      邮件正文显示在列表右侧或列表下方
                    </div>
                  </div>
                  <select
                    value={settings.splitLayout}
                    onChange={(e) =>
                      onUpdateSettings({ splitLayout: e.target.value as "right" | "bottom" })
                    }
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="right">右侧阅读栏</option>
                    <option value="bottom">底部阅读栏</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      邮件正文字号
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      调整阅读区邮件正文的文字大小
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    {(
                      [
                        ["sm", "紧凑"],
                        ["md", "标准"],
                        ["lg", "偏大"],
                      ] as const
                    ).map(([sz, label]) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => onUpdateSettings({ readingFontSize: sz })}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          settings.readingFontSize === sz
                            ? "bg-blue-600 text-white"
                            : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      默认加载邮件中的远程图片
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      关闭时默认拦截外链图片以防追踪像素，阅读时可单封手动放行
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.autoRemoteImages}
                    onChange={(e) => onUpdateSettings({ autoRemoteImages: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      会话模式默认显示纯文本
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      关闭时会话气泡默认渲染 HTML 原文，开启后默认展示精简纯文本
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.chatDefaultPlain}
                    onChange={(e) => onUpdateSettings({ chatDefaultPlain: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      会话模式默认发送方式
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      控制会话底部输入框默认按 Re 回复上一封，还是以新邮件主题发送
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => onUpdateSettings({ chatSendMode: "re" })}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        settings.chatSendMode === "re"
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      Re 回复
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateSettings({ chatSendMode: "new" })}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        settings.chatSendMode === "new"
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      新邮件
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 3: 同步与通知 */}
            {activeTab === "sync" && (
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
                    <option value={30}>每 30 分钟</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      新邮件桌面通知
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      收到新邮件时发送系统推送提醒（当前权限：
                      {notifyPermission === "granted"
                        ? "已授权"
                        : notifyPermission === "denied"
                          ? "已拒绝"
                          : notifyPermission === "unsupported"
                            ? "当前环境不支持"
                            : "未授权"}
                      ）
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {notifyPermission !== "granted" && notifyPermission !== "unsupported" && (
                      <button
                        type="button"
                        onClick={() => void handleRequestNotifyPermission()}
                        className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                      >
                        申请权限
                      </button>
                    )}
                    <input
                      type="checkbox"
                      checked={settings.desktopNotify}
                      onChange={(e) => onUpdateSettings({ desktopNotify: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      默认「稍后提醒」延后时长
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      点击邮件工具栏时钟图标时默认延后的小时数
                    </div>
                  </div>
                  <select
                    value={settings.snoozeHours}
                    onChange={(e) => onUpdateSettings({ snoozeHours: Number(e.target.value) })}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value={1}>1 小时后</option>
                    <option value={2}>2 小时后</option>
                    <option value={4}>4 小时后</option>
                    <option value={24}>明天（24 小时后）</option>
                  </select>
                </div>

                {onOpenRules && (
                  <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        自动过滤与分类规则
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        按发件人、主题或正文关键词自动标为已读、加星标或移入回收站
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenRules();
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <Filter className="h-3.5 w-3.5" />
                      管理规则
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Tab 4: 服务器与离线缓存 */}
            {activeTab === "server" && (
              <div className="space-y-3">
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                        <Cloud className="h-3.5 w-3.5 text-blue-600" />
                        私有服务器连接状态
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {remoteSession
                          ? `${remoteSession.serverUrl}（${remoteSession.username} · ${offline ? "当前离线只读" : "已连接"}）`
                          : "未连接私有服务器（当前为本地模式）"}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveTab("vault")}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <HardDrive className="h-3.5 w-3.5" />
                        查看附件库
                      </button>
                      {onOpenServerLogin && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenServerLogin();
                          }}
                          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                        >
                          {remoteSession ? "切换 / 管理连接" : "连接服务器"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        本地离线只读缓存（IndexedDB）
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        开启后自动缓存已拉取的邮件与附件副本，断网时仍可离线阅读
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={cacheEnabled}
                      onChange={(e) => handleToggleOfflineCache(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 border-t border-slate-200 pt-3 text-center dark:border-slate-700">
                    <div className="rounded-lg bg-white p-2.5 dark:bg-slate-900">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {cacheStats?.messageCount ?? 0}
                      </div>
                      <div className="text-[10.5px] text-slate-500">缓存邮件</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 dark:bg-slate-900">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {cacheStats?.attachmentCount ?? 0}
                      </div>
                      <div className="text-[10.5px] text-slate-500">缓存附件</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 dark:bg-slate-900">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {formatCacheBytes(cacheStats?.estimatedBytes ?? 0)}
                      </div>
                      <div className="text-[10.5px] text-slate-500">占用空间</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      最近同步：
                      {cacheStats?.lastSyncedAt
                        ? new Date(cacheStats.lastSyncedAt).toLocaleString("zh-CN")
                        : "暂无记录"}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void refreshCacheStats()}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        <RefreshCw className="h-3 w-3" />
                        刷新统计
                      </button>
                      <button
                        type="button"
                        disabled={clearingCache}
                        onClick={() => void handleClearCache()}
                        className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:bg-slate-900 dark:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                        {clearingCache ? "清理中..." : "清空本地缓存"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab: 服务器附件库（内嵌直看，不再弹窗） */}
            {activeTab === "vault" && (
              <ServerAttachmentsModal
                embedded
                onClose={onClose}
                onOpenServerLogin={() => {
                  onClose();
                  onOpenServerLogin?.();
                }}
              />
            )}

            {/* Tab 5: 安全与系统 */}
            {activeTab === "security" && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                      <Lock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      应用启动锁（当前：{appLockEnabled ? "已启用" : "未启用"}）
                    </span>
                    {appLockEnabled && onLockNow && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onLockNow();
                        }}
                        className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        立即锁定
                      </button>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={appLockPin}
                      onChange={(e) => setAppLockPin(e.target.value)}
                      placeholder={
                        appLockEnabled
                          ? "输入新密码更新，或留空后点击清除"
                          : "设置本地解锁密码 / PIN"
                      }
                      className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveAppLock()}
                      className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                    >
                      {appLockPin.trim() ? "设置锁" : appLockEnabled ? "清除锁" : "保存"}
                    </button>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-3 text-[11px] leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">
                    快捷键速查
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    <li>
                      <code className="font-mono">Ctrl + K</code>：快速聚焦全局搜索（支持{" "}
                      <code className="font-mono">from:</code> /{" "}
                      <code className="font-mono">subject:</code> /{" "}
                      <code className="font-mono">has:attachment</code>）
                    </li>
                    <li>
                      <code className="font-mono">J</code> /{" "}
                      <code className="font-mono">K</code>：在邮件列表中快速切换下一封 / 上一封
                    </li>
                  </ul>
                </div>

                <div className="border-t border-slate-200 pt-3 text-[11px] leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  默认邮件协议（<code className="font-mono">mailto:</code>）与开机自启：在 Windows
                  「设置 → 应用 → 默认应用 / 启动」中将 Q-Email 设为默认邮件客户端或开启自启即可自动生效。
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 底栏 */}
        <div className="flex shrink-0 items-center justify-between border-t border-slate-200 px-5 py-3 dark:border-slate-800">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            {remoteSession ? "私有服务端 AES-256-GCM 加密存储" : "Windows 凭据管理器 + 本地持久化双重兜底"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (onSubmitNewAccount && providers.length > 0) {
                  setActiveTab("accounts");
                  setShowAddForm(true);
                  setFeedback(null);
                } else {
                  onClose();
                  onAddAccount();
                }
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

        {/* 右下角拖拽调整设置窗口宽高手柄 */}
        <div
          onMouseDown={startResizeModal}
          title="拖拽调整设置中心宽高"
          className="absolute bottom-0 right-0 hidden h-5 w-5 cursor-nwse-resize items-end justify-end p-1 text-slate-400 hover:text-blue-600 sm:flex dark:text-slate-500"
        >
          <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M11 3L3 11M11 7L7 11" strokeLinecap="round" />
          </svg>
        </div>
      </div>

      {confirmState && (
        <ConfirmDialog
          options={confirmState.options}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            void fn();
          }}
        />
      )}
    </div>
  );
};
