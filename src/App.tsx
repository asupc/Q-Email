import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCheck,
  Clock,
  FileText,
  Filter,
  History,
  Inbox,
  Layers,
  Moon,
  Paperclip,
  PenSquare,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Settings,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import { AccountSettingsModal } from "./components/AccountSettingsModal";
import { AddAccountModal } from "./components/AddAccountModal";
import { ComposeModal } from "./components/ComposeModal";
import { ReadingPane } from "./components/ReadingPane";
import { RulesModal } from "./components/RulesModal";
import { mailApi } from "./services/tauriBridge";
import type {
  Account,
  EmailMessage,
  NewAccountInput,
  ProviderPreset,
  SendMailRequest,
} from "./types/mail";

const FOLDERS = [
  { role: "inbox", label: "收件箱", icon: Inbox },
  { role: "starred", label: "星标邮件", icon: Star },
  { role: "sent", label: "已发送", icon: Send },
  { role: "drafts", label: "草稿箱", icon: FileText },
  { role: "trash", label: "已删除", icon: Trash2 },
] as const;

type FilterMode = "all" | "unread" | "attachments";

function notifyNewMail(accountLabel: string, count: number) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission === "granted") {
    new Notification("Q-Email 收到新邮件", {
      body: `${accountLabel} 同步到 ${count} 封新邮件`,
    });
  }
}

export default function App() {
  const [providers, setProviders] = useState<ProviderPreset[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    null
  );
  const [folderRole, setFolderRole] = useState<string>("inbox");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [messages, setMessages] = useState<EmailMessage[]>([]);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(
    null
  );
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [flushingOutbox, setFlushingOutbox] = useState(false);
  const [outboxCount, setOutboxCount] = useState(0);
  const [idleActive, setIdleActive] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem("q-email-theme") === "dark"
  );
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [showCompose, setShowCompose] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [replyTarget, setReplyTarget] = useState<EmailMessage | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("q-email-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  const accountMap = useMemo(() => {
    const map = new Map<string, Account>();
    accounts.forEach((a) => map.set(a.id, a));
    return map;
  }, [accounts]);

  const visibleMessages = useMemo(() => {
    if (filterMode === "unread") return messages.filter((m) => !m.isRead);
    if (filterMode === "attachments")
      return messages.filter((m) => m.hasAttachments);
    return messages;
  }, [messages, filterMode]);

  const refreshOutbox = useCallback(async () => {
    try {
      const list = await mailApi.listOutbox();
      setOutboxCount(list.length);
    } catch {
      // ignore
    }
  }, []);

  const loadMessages = useCallback(
    async (accId: string | null, role: string, query: string) => {
      const list = query.trim()
        ? await mailApi.searchMessages(query)
        : await mailApi.listMessages(accId, role);
      setMessages(list);
      setCheckedIds(new Set());
      if (list.length > 0 && !list.some((m) => m.id === selectedMessageId)) {
        setSelectedMessageId(list[0].id);
      } else if (list.length === 0) {
        setSelectedMessageId(null);
      }
    },
    [selectedMessageId]
  );

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      void Notification.requestPermission();
    }
    (async () => {
      const [pList, aList] = await Promise.all([
        mailApi.listProviders(),
        mailApi.listAccounts(),
      ]);
      setProviders(pList);
      setAccounts(aList);
      await loadMessages(null, "inbox", "");
      await refreshOutbox();
      for (const acc of aList) {
        await mailApi.startIdleWatch(acc.id);
      }
      if (aList.length > 0) setIdleActive(true);
    })();
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void mailApi
      .onNewMailEvent(async ({ accountId }) => {
        setStatusBanner("检测到新邮件到达，正在自动同步...");
        try {
          const rep = await mailApi.syncAccount(accountId);
          await loadMessages(selectedAccountId, folderRole, searchQuery);
          setStatusBanner("新邮件已实时同步");
          const label =
            accountMap.get(accountId)?.displayName ?? "您的邮箱";
          if (rep.fetchedCount > 0) {
            notifyNewMail(label, rep.fetchedCount);
          }
        } catch {
          setStatusBanner("实时推送同步失败，请稍后手动重试");
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [selectedAccountId, folderRole, searchQuery, loadMessages, accountMap]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void mailApi
      .onSyncProgress(async ({ fetched, total, done }) => {
        const pct = total > 0 ? Math.min(100, Math.round((fetched / total) * 100)) : 100;
        setStatusBanner(
          done
            ? `全部历史邮件同步完成（共 ${fetched} / ${total} 封）`
            : `正在分批同步历史邮件：${fetched} / ${total} (${pct}%)`
        );
        await loadMessages(selectedAccountId, folderRole, searchQuery);
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [selectedAccountId, folderRole, searchQuery, loadMessages]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadMessages(selectedAccountId, folderRole, searchQuery);
    }, 150);
    return () => clearTimeout(timer);
  }, [selectedAccountId, folderRole, searchQuery, loadMessages]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        document.getElementById("q-email-search")?.focus();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (visibleMessages.length === 0) return;

      const idx = visibleMessages.findIndex((m) => m.id === selectedMessageId);
      if (e.key.toLowerCase() === "j") {
        const next =
          visibleMessages[Math.min(visibleMessages.length - 1, idx + 1)];
        if (next) setSelectedMessageId(next.id);
      } else if (e.key.toLowerCase() === "k") {
        const prev = visibleMessages[Math.max(0, idx - 1)];
        if (prev) setSelectedMessageId(prev.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleMessages, selectedMessageId]);

  const activeMessage = useMemo(
    () => visibleMessages.find((m) => m.id === selectedMessageId) ?? null,
    [visibleMessages, selectedMessageId]
  );

  const handleSync = async () => {
    const targets = selectedAccountId
      ? accounts.filter((a) => a.id === selectedAccountId)
      : accounts;
    if (targets.length === 0) return;
    setSyncing(true);
    setStatusBanner("正在同步邮箱收件箱...");
    try {
      let total = 0;
      for (const acc of targets) {
        const rep = await mailApi.syncAccount(acc.id);
        total += rep.fetchedCount;
      }
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`同步完成，本次拉取 ${total} 封邮件`);
    } catch (err) {
      setStatusBanner(
        `同步异常：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncAllHistory = async () => {
    const targets = selectedAccountId
      ? accounts.filter((a) => a.id === selectedAccountId)
      : accounts;
    if (targets.length === 0) return;
    setSyncing(true);
    setStatusBanner("正在连接服务器准备同步全部历史邮件...");
    try {
      let total = 0;
      for (const acc of targets) {
        const rep = await mailApi.syncAllHistory(acc.id, 50);
        total += rep.fetchedCount;
      }
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`全部历史邮件同步完成，共处理 ${total} 封邮件`);
    } catch (err) {
      setStatusBanner(
        `历史同步异常：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleFlushOutbox = async () => {
    setFlushingOutbox(true);
    setStatusBanner("正在重试离线发件队列...");
    try {
      const sent = await mailApi.flushOutbox();
      await refreshOutbox();
      if (folderRole === "sent") {
        await loadMessages(selectedAccountId, folderRole, searchQuery);
      }
      setStatusBanner(
        sent > 0
          ? `离线队列重发成功：已发出 ${sent} 封邮件`
          : "离线队列暂无可重发邮件或网络仍未恢复"
      );
    } catch (err) {
      setStatusBanner(
        `重发失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setFlushingOutbox(false);
    }
  };

  const handleAddAccount = async (
    input: NewAccountInput,
    verifyConnection: boolean
  ) => {
    const created = await mailApi.addAccount(input, verifyConnection);
    setAccounts((prev) => [...prev, created]);
    setSelectedAccountId(created.id);
    await mailApi.startIdleWatch(created.id);
    setIdleActive(true);
    setStatusBanner(`已接入账号并开启 IDLE 推送：${created.email}`);
  };

  const handleDeleteAccount = async (accountId: string) => {
    await mailApi.deleteAccount(accountId);
    setAccounts((prev) => prev.filter((a) => a.id !== accountId));
    setMessages((prev) => prev.filter((m) => m.accountId !== accountId));
    if (selectedAccountId === accountId) {
      setSelectedAccountId(null);
    }
    setSelectedMessageId(null);
    setStatusBanner("已移除账号及本地缓存");
  };

  const handleSecretUpdated = async (acc: Account) => {
    setStatusBanner(`凭据已更新，正在重新同步 ${acc.email}...`);
    try {
      const rep = await mailApi.syncAccount(acc.id);
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`凭据更新并同步成功，拉取 ${rep.fetchedCount} 封邮件`);
    } catch (err) {
      setStatusBanner(
        `凭据已保存，但同步异常：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleSend = async (req: SendMailRequest) => {
    try {
      await mailApi.sendEmail(req);
      setStatusBanner("邮件已发送并归档至已发送");
      if (folderRole === "sent") {
        await loadMessages(selectedAccountId, folderRole, searchQuery);
      }
    } catch (err) {
      await refreshOutbox();
      setStatusBanner(
        err instanceof Error ? err.message : "发送失败，已转入离线待发队列"
      );
      throw err;
    }
  };

  const handleSelectMessage = async (msg: EmailMessage) => {
    setSelectedMessageId(msg.id);
    if (!msg.isRead) {
      await mailApi.setMessageRead(msg.id, true);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, isRead: true } : m))
      );
    }
  };

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchRead = async () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    await mailApi.batchSetRead(ids, true);
    setMessages((prev) =>
      prev.map((m) => (checkedIds.has(m.id) ? { ...m, isRead: true } : m))
    );
    setCheckedIds(new Set());
    setStatusBanner(`已批量标记 ${ids.length} 封邮件为已读`);
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    await mailApi.batchDeleteMessages(ids);
    setMessages((prev) => prev.filter((m) => !checkedIds.has(m.id)));
    setCheckedIds(new Set());
    setSelectedMessageId(null);
    setStatusBanner(`已批量删除 ${ids.length} 封邮件`);
  };

  const handleToggleStar = async (msg: EmailMessage) => {
    const next = await mailApi.toggleMessageStar(msg.id);
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, isStarred: next } : m))
    );
  };

  const handleToggleRead = async (msg: EmailMessage) => {
    const next = !msg.isRead;
    await mailApi.setMessageRead(msg.id, next);
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, isRead: next } : m))
    );
  };

  const handleDelete = async (msg: EmailMessage) => {
    await mailApi.deleteMessage(msg.id);
    setMessages((prev) => prev.filter((m) => m.id !== msg.id));
    setSelectedMessageId(null);
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F3F5F8] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-[#F3F5F8] px-4 dark:border-slate-800 dark:bg-slate-950">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-xs font-bold text-white">
            Q
          </div>
          <span className="text-sm font-bold tracking-tight">Q-Email</span>
          {idleActive && (
            <span
              title="IMAP IDLE 后台实时推送已启用"
              className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300"
            >
              <Radio className="h-3 w-3" />
              IDLE
            </span>
          )}
        </div>

        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            id="q-email-search"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索所有邮箱的主题、发件人或正文 (Ctrl + K)"
            className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="flex items-center gap-2">
          {outboxCount > 0 && (
            <button
              type="button"
              onClick={() => void handleFlushOutbox()}
              disabled={flushingOutbox}
              title="点击重试发送离线队列中的邮件"
              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
            >
              <Clock className="h-3.5 w-3.5" />
              待发 ({outboxCount}) · 重试
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRules(true)}
            title="本地自动过滤规则"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Filter className="h-3.5 w-3.5" />
            规则
          </button>
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            title="切换深浅色主题"
            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {darkMode ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleSyncAllHistory()}
            disabled={syncing}
            title="从最新到最旧分批回溯同步收件箱全部历史邮件"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <History className="h-3.5 w-3.5" />
            全部历史
          </button>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`}
            />
            同步
          </button>
          <button
            type="button"
            onClick={() => {
              setReplyTarget(null);
              setShowCompose(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <PenSquare className="h-3.5 w-3.5" />
            写邮件
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-14 shrink-0 flex-col items-center gap-2.5 border-r border-slate-200 bg-[#EAEFF5] py-3 dark:border-slate-800 dark:bg-slate-950">
          <button
            type="button"
            onClick={() => setSelectedAccountId(null)}
            title="全部账号（统一收件箱）"
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
              selectedAccountId === null
                ? "bg-blue-600 text-white shadow-sm"
                : "bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            <Layers className="h-4 w-4" />
          </button>

          <div className="h-px w-6 bg-slate-300 dark:bg-slate-800" />

          {accounts.map((acc) => {
            const active = selectedAccountId === acc.id;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => setSelectedAccountId(acc.id)}
                title={`${acc.displayName} (${acc.email})`}
                className={`relative flex h-9 w-9 items-center justify-center rounded-lg text-xs font-bold text-white transition ${
                  active
                    ? "ring-2 ring-blue-600 ring-offset-2 dark:ring-offset-slate-950"
                    : "opacity-85 hover:opacity-100"
                }`}
                style={{ backgroundColor: acc.accentColor }}
              >
                {acc.displayName.slice(0, 1).toUpperCase()}
              </button>
            );
          })}

          <div className="mt-auto flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAccountSettings(true)}
              title="账号管理（更新凭据 / 移除账号）"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:text-blue-600 dark:text-slate-400 dark:hover:bg-slate-900 dark:hover:text-blue-400"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowAddAccount(true)}
              title="添加邮箱账号"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-dashed border-slate-400 text-slate-600 transition hover:border-blue-600 hover:bg-white hover:text-blue-600 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-900"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </aside>

        <nav className="flex w-48 shrink-0 flex-col border-r border-slate-200 bg-[#F7F9FC] px-2.5 py-3 dark:border-slate-800 dark:bg-slate-900/70">
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="truncate text-xs font-semibold text-slate-500 dark:text-slate-400">
              {selectedAccountId
                ? accountMap.get(selectedAccountId)?.displayName
                : "全部账号视图"}
            </span>
            <button
              type="button"
              onClick={() => setShowAccountSettings(true)}
              className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              管理
            </button>
          </div>
          <div className="space-y-0.5">
            {FOLDERS.map(({ role, label, icon: Icon }) => {
              const active = folderRole === role;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => setFolderRole(role)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition ${
                    active
                      ? "bg-blue-50 font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-300"
                      : "text-slate-700 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {statusBanner && (
            <div className="mt-auto rounded-md border border-slate-200 bg-white p-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              {statusBanner}
            </div>
          )}
        </nav>

        <section className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {searchQuery.trim()
                  ? `搜索结果 (${visibleMessages.length})`
                  : `${
                      FOLDERS.find((f) => f.role === folderRole)?.label ?? "邮件"
                    } (${visibleMessages.length})`}
              </span>
              <div className="flex items-center gap-1 text-[11px]">
                {(
                  [
                    ["all", "全部"],
                    ["unread", "未读"],
                    ["attachments", "附件"],
                  ] as const
                ).map(([mode, text]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFilterMode(mode)}
                    className={`rounded px-1.5 py-0.5 font-medium ${
                      filterMode === mode
                        ? "bg-blue-600 text-white"
                        : "text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>

            {checkedIds.size > 0 && (
              <div className="flex items-center justify-between rounded bg-blue-50 px-2 py-1 text-[11px] text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                <span>已选 {checkedIds.size} 封</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleBatchRead()}
                    className="inline-flex items-center gap-0.5 font-semibold hover:underline"
                  >
                    <CheckCheck className="h-3 w-3" />
                    已读
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchDelete()}
                    className="font-semibold text-rose-600 hover:underline dark:text-rose-400"
                  >
                    删除
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80">
            {visibleMessages.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-slate-400">
                当前视图暂无邮件
              </div>
            ) : (
              visibleMessages.map((msg) => {
                const active = msg.id === selectedMessageId;
                const acc = accountMap.get(msg.accountId);
                return (
                  <div
                    key={msg.id}
                    className={`relative flex items-start gap-2.5 px-3.5 py-3 transition ${
                      active
                        ? "bg-blue-50/90 dark:bg-blue-950/40"
                        : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    }`}
                  >
                    {acc && (
                      <span
                        className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r"
                        style={{ backgroundColor: acc.accentColor }}
                      />
                    )}
                    <input
                      type="checkbox"
                      checked={checkedIds.has(msg.id)}
                      onChange={() => toggleCheck(msg.id)}
                      className="mt-1 rounded border-slate-300 text-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSelectMessage(msg)}
                      className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`truncate text-xs ${
                            msg.isRead
                              ? "font-medium text-slate-700 dark:text-slate-300"
                              : "font-bold text-slate-950 dark:text-white"
                          }`}
                        >
                          {msg.fromName}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">
                          {new Date(msg.dateIso).toLocaleDateString("zh-CN", {
                            month: "numeric",
                            day: "numeric",
                          })}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!msg.isRead && (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" />
                        )}
                        <span
                          className={`truncate text-xs ${
                            msg.isRead
                              ? "text-slate-600 dark:text-slate-400"
                              : "font-semibold text-slate-900 dark:text-slate-100"
                          }`}
                        >
                          {msg.subject}
                        </span>
                        {msg.hasAttachments && (
                          <Paperclip className="ml-auto h-3 w-3 shrink-0 text-slate-400" />
                        )}
                      </div>
                      <p className="line-clamp-2 text-[11.5px] leading-snug text-slate-500 dark:text-slate-400">
                        {msg.snippet}
                      </p>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <ReadingPane
          message={activeMessage}
          account={
            activeMessage ? accountMap.get(activeMessage.accountId) : undefined
          }
          onReply={(msg) => {
            setReplyTarget(msg);
            setShowCompose(true);
          }}
          onToggleStar={(msg) => void handleToggleStar(msg)}
          onToggleRead={(msg) => void handleToggleRead(msg)}
          onDelete={(msg) => void handleDelete(msg)}
        />
      </div>

      {showAddAccount && providers.length > 0 && (
        <AddAccountModal
          providers={providers}
          onClose={() => setShowAddAccount(false)}
          onSubmit={handleAddAccount}
        />
      )}

      {showCompose && (
        <ComposeModal
          accounts={accounts}
          defaultAccountId={selectedAccountId ?? accounts[0]?.id ?? ""}
          replyTo={replyTarget}
          onClose={() => setShowCompose(false)}
          onSend={handleSend}
        />
      )}

      {showRules && <RulesModal onClose={() => setShowRules(false)} />}

      {showAccountSettings && (
        <AccountSettingsModal
          accounts={accounts}
          onClose={() => setShowAccountSettings(false)}
          onAddAccount={() => setShowAddAccount(true)}
          onDeleteAccount={handleDeleteAccount}
          onSecretUpdated={handleSecretUpdated}
        />
      )}
    </div>
  );
}
