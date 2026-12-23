import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCheck,
  Clock,
  Cloud,
  FileText,
  Filter,
  HardDrive,
  History,
  Inbox,
  Layers,
  List,
  Lock,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Paperclip,
  PanelBottom,
  PanelRight,
  Pencil,
  PenSquare,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Star,
  Sun,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { AccountSettingsModal, type AppSettingsSnapshot, type ReadingFontSize, type SettingsTab } from "./components/AccountSettingsModal";
import { THEME_SKINS, applyThemeSkin, isValidThemeSkin, loadSavedThemeSkin, type ThemeSkinId } from "./styles/themeSkins";
import { AddAccountModal } from "./components/AddAccountModal";
import {
  ChatConversationPane,
  buildContactConversations,
  deduplicateSentMessages,
  formatSmartDate,
  isOutgoingMessage,
  type ContactConversation,
} from "./components/ChatConversationPane";
import { ComposeModal } from "./components/ComposeModal";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";
import { GlobalActivityBar } from "./components/GlobalActivityBar";
import { ReadingPane } from "./components/ReadingPane";
import { RulesModal } from "./components/RulesModal";
import { ServerLoginModal } from "./components/ServerLoginModal";
import {
  getRemoteSession,
  isOfflineMode,
  isOfflineReadOnlyMode,
  isTauriDesktop,
  probeServerHealth,
} from "./services/remoteApi";
import { initClientMode, isClientOnlyBuild, mailApi } from "./services/tauriBridge";
import type {
  Account,
  ComposeMode,
  EmailMessage,
  NewAccountInput,
  ProviderPreset,
  SendMailRequest,
  UnreadCounts,
} from "./types/mail";

const FOLDERS = [
  { role: "inbox", label: "收件箱", icon: Inbox },
  { role: "unread", label: "未读邮件", icon: Mail },
  { role: "starred", label: "星标邮件", icon: Star },
  { role: "sent", label: "已发送", icon: Send },
  { role: "drafts", label: "草稿箱", icon: FileText },
  { role: "junk", label: "垃圾邮件", icon: ShieldAlert },
  { role: "trash", label: "已删除", icon: Trash2 },
] as const;

type FilterMode = "all" | "unread" | "attachments";

function notifyNewMail(accountLabel: string, count: number) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (localStorage.getItem("q-email-desktop-notify") === "0") return;
  if (Notification.permission === "granted") {
    new Notification("Q-Email 收到新邮件", {
      body: `${accountLabel} 同步到 ${count} 封新邮件`,
    });
  }
}

export default function App() {
  const [providers, setProviders] = useState<ProviderPreset[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [folderRole, setFolderRole] = useState<string>("inbox");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [messages, setMessages] = useState<EmailMessage[]>([]);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [unreadCounts, setUnreadCounts] = useState<UnreadCounts>({
    totalInbox: 0,
    byAccount: {},
    byFolder: {},
  });
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [checkedPeerEmails, setCheckedPeerEmails] = useState<Set<string>>(new Set());
  const lastCheckedIndexRef = useRef<number | null>(null);
  const lastCheckedConvIndexRef = useRef<number | null>(null);
  const LIST_PAGE_SIZE = 50;
  const CHAT_PAGE_SIZE = 80;
  const [hasMoreMessages, setHasMoreMessages] = useState<boolean>(false);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState<boolean>(false);
  const [serverTotalCount, setServerTotalCount] = useState<number | null>(null);
  const [chatHasMore, setChatHasMore] = useState<boolean>(false);
  const [loadingMoreChat, setLoadingMoreChat] = useState<boolean>(false);
  const loadingMoreRef = useRef<boolean>(false);
  const loadingMoreChatRef = useRef<boolean>(false);
  const chatInboxOffsetRef = useRef<number>(0);
  const chatSentOffsetRef = useRef<number>(0);
  const chatInboxHasMoreRef = useRef<boolean>(false);
  const chatSentHasMoreRef = useRef<boolean>(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [flushingOutbox, setFlushingOutbox] = useState(false);
  const [outboxCount, setOutboxCount] = useState(0);
  const [idleActive, setIdleActive] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem("q-email-theme") === "dark"
  );
  const [themeSkin, setThemeSkin] = useState<ThemeSkinId>(() => loadSavedThemeSkin());
  const [showSkinPicker, setShowSkinPicker] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<"list" | "chat">(
    () => (localStorage.getItem("q-email-view-mode") as "list" | "chat") || "list"
  );
  const [chatMessages, setChatMessages] = useState<EmailMessage[]>([]);
  const [selectedPeerEmail, setSelectedPeerEmail] = useState<string | null>(null);
  const [chatCustomTitles, setChatCustomTitles] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("q-email-chat-custom-titles");
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [chatPinnedPeers, setChatPinnedPeers] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem("q-email-chat-pinned-peers");
      const arr = raw ? (JSON.parse(raw) as string[]) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  });
  const [splitLayout, setSplitLayout] = useState<"right" | "bottom">(
    () => (localStorage.getItem("q-email-layout") as "right" | "bottom") || "right"
  );
  const [autoRemoteImages, setAutoRemoteImages] = useState<boolean>(
    () => localStorage.getItem("q-email-auto-remote-images") === "1"
  );
  const [chatDefaultPlain, setChatDefaultPlain] = useState<boolean>(
    () => localStorage.getItem("q-email-chat-default-plain") === "1"
  );
  const [chatSendMode, setChatSendMode] = useState<"re" | "new">(
    () => (localStorage.getItem("q-email-chat-send-mode") === "new" ? "new" : "re")
  );
  const [readingFontSize, setReadingFontSize] = useState<ReadingFontSize>(
    () => (localStorage.getItem("q-email-font-size") as ReadingFontSize) || "md"
  );
  const [desktopNotify, setDesktopNotify] = useState<boolean>(
    () => localStorage.getItem("q-email-desktop-notify") !== "0"
  );
  const [snoozeHours, setSnoozeHours] = useState<number>(
    () => Number(localStorage.getItem("q-email-snooze-hours")) || 2
  );
  const [listWidth, setListWidth] = useState<number>(330);
  const [folderNavWidth, setFolderNavWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("q-email-folder-nav-width") || "192");
    return Number.isFinite(saved) && saved >= 140 && saved <= 360 ? saved : 192;
  });
  const draggingFolderRef = useRef(false);
  const [settingsStartWithAdd, setSettingsStartWithAdd] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    options: ConfirmDialogOptions;
    onConfirm: (inputValue?: string) => Promise<void> | void;
  } | null>(null);
  const [convContextMenu, setConvContextMenu] = useState<{
    x: number;
    y: number;
    conv: ContactConversation;
  } | null>(null);

  useEffect(() => {
    if (!convContextMenu) return;
    const close = () => setConvContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [convContextMenu]);
  const draggingRef = useRef(false);
  const [pollMinutes, setPollMinutes] = useState<number>(5);
  const [locked, setLocked] = useState<boolean>(false);
  const [savedPin, setSavedPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState(false);

  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [showCompose, setShowCompose] = useState(false);
  const [composeMode, setComposeMode] = useState<ComposeMode>("new");
  const [composeTarget, setComposeTarget] = useState<EmailMessage | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [showServerLogin, setShowServerLogin] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("accounts");
  const [mandatoryServerLogin, setMandatoryServerLogin] = useState(false);
  const [clientOnlyBuild, setClientOnlyBuild] = useState<boolean>(() => isClientOnlyBuild());
  const [clientReady, setClientReady] = useState(false);
  const [offlineMode, setOfflineMode] = useState<boolean>(() => isOfflineMode());
  const [remoteSession, setRemoteSession] = useState(() => getRemoteSession());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(
    () => (typeof window !== "undefined" ? window.innerWidth < 768 : false)
  );

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("q-email-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  useEffect(() => {
    applyThemeSkin(themeSkin);
  }, [themeSkin]);

  useEffect(() => {
    localStorage.setItem("q-email-layout", splitLayout);
  }, [splitLayout]);

  useEffect(() => {
    localStorage.setItem("q-email-view-mode", viewMode);
  }, [viewMode]);

  const handleUpdateSettings = (patch: Partial<AppSettingsSnapshot>) => {
    if (patch.darkMode !== undefined) setDarkMode(patch.darkMode);
    if (patch.themeSkin !== undefined) {
      setThemeSkin(patch.themeSkin);
      void mailApi.setAppPref("ui_theme_skin", patch.themeSkin).catch(() => {});
    }
    if (patch.viewMode !== undefined) setViewMode(patch.viewMode);
    if (patch.splitLayout !== undefined) setSplitLayout(patch.splitLayout);
    if (patch.autoRemoteImages !== undefined) {
      setAutoRemoteImages(patch.autoRemoteImages);
      localStorage.setItem("q-email-auto-remote-images", patch.autoRemoteImages ? "1" : "0");
    }
    if (patch.chatDefaultPlain !== undefined) {
      setChatDefaultPlain(patch.chatDefaultPlain);
      localStorage.setItem("q-email-chat-default-plain", patch.chatDefaultPlain ? "1" : "0");
    }
    if (patch.chatSendMode !== undefined) {
      setChatSendMode(patch.chatSendMode);
      localStorage.setItem("q-email-chat-send-mode", patch.chatSendMode);
    }
    if (patch.readingFontSize !== undefined) {
      setReadingFontSize(patch.readingFontSize);
      localStorage.setItem("q-email-font-size", patch.readingFontSize);
    }
    if (patch.desktopNotify !== undefined) {
      setDesktopNotify(patch.desktopNotify);
      localStorage.setItem("q-email-desktop-notify", patch.desktopNotify ? "1" : "0");
    }
    if (patch.snoozeHours !== undefined) {
      setSnoozeHours(patch.snoozeHours);
      localStorage.setItem("q-email-snooze-hours", String(patch.snoozeHours));
    }
  };

  useEffect(() => {
    const onExpired = () => {
      setRemoteSession(null);
      setShowServerLogin(true);
      if (!isTauriDesktop() || isClientOnlyBuild()) {
        setMandatoryServerLogin(true);
      }
    };
    const onOfflineChanged = () => {
      setOfflineMode(isOfflineMode());
    };
    window.addEventListener("q-email:auth-expired", onExpired);
    window.addEventListener("q-email:offline-changed", onOfflineChanged);
    return () => {
      window.removeEventListener("q-email:auth-expired", onExpired);
      window.removeEventListener("q-email:offline-changed", onOfflineChanged);
    };
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (draggingFolderRef.current) {
        const nextFolder = Math.min(360, Math.max(140, e.clientX - 56));
        setFolderNavWidth(nextFolder);
        return;
      }
      if (!draggingRef.current) return;
      const navOffset = viewMode === "chat" ? 56 : 56 + folderNavWidth;
      const next = Math.min(540, Math.max(240, e.clientX - navOffset));
      setListWidth(next);
    };
    const onUp = () => {
      if (draggingFolderRef.current) {
        draggingFolderRef.current = false;
        setFolderNavWidth((cur) => {
          localStorage.setItem("q-email-folder-nav-width", String(Math.round(cur)));
          return cur;
        });
      }
      draggingRef.current = false;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [viewMode, folderNavWidth]);

  const accountMap = useMemo(() => {
    const map = new Map<string, Account>();
    accounts.forEach((a) => map.set(a.id, a));
    return map;
  }, [accounts]);

  const visibleMessages = useMemo(() => {
    let list = deduplicateSentMessages(messages);
    if (filterMode === "unread") list = list.filter((m) => !m.isRead);
    if (filterMode === "attachments") list = list.filter((m) => m.hasAttachments);
    return [...list].sort((a, b) => {
      const ap = pinnedIds.has(a.id) ? 1 : 0;
      const bp = pinnedIds.has(b.id) ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return b.dateIso.localeCompare(a.dateIso);
    });
  }, [messages, filterMode, pinnedIds]);

  useEffect(() => {
    if (!clientReady) return;
    if (clientOnlyBuild && !remoteSession) return;
    void Promise.all([
      mailApi.getAppPref("chat_custom_titles").catch(() => null),
      mailApi.getAppPref("chat_pinned_peers").catch(() => null),
      mailApi.getAppPref("ui_theme_skin").catch(() => null),
    ]).then(([titlesRaw, pinsRaw, skinRaw]) => {
      if (isValidThemeSkin(skinRaw)) {
        setThemeSkin(skinRaw);
        applyThemeSkin(skinRaw);
      }
      if (titlesRaw) {
        try {
          const parsed = JSON.parse(titlesRaw) as Record<string, string>;
          if (parsed && typeof parsed === "object") {
            setChatCustomTitles(parsed);
            localStorage.setItem("q-email-chat-custom-titles", JSON.stringify(parsed));
          }
        } catch {
          // ignore invalid json
        }
      }
      if (pinsRaw) {
        try {
          const parsed = JSON.parse(pinsRaw) as string[];
          if (Array.isArray(parsed)) {
            setChatPinnedPeers(new Set(parsed));
            localStorage.setItem("q-email-chat-pinned-peers", JSON.stringify(parsed));
          }
        } catch {
          // ignore invalid json
        }
      }
    });
  }, [clientReady, clientOnlyBuild, remoteSession]);

  const chatCustomTitlesRef = useRef(chatCustomTitles);
  chatCustomTitlesRef.current = chatCustomTitles;
  const chatPinnedPeersRef = useRef(chatPinnedPeers);
  chatPinnedPeersRef.current = chatPinnedPeers;

  const handleRenameConversation = useCallback(async (peerEmail: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    const next = { ...chatCustomTitlesRef.current };
    if (trimmed) next[peerEmail] = trimmed;
    else delete next[peerEmail];
    chatCustomTitlesRef.current = next;
    setChatCustomTitles(next);
    try {
      localStorage.setItem("q-email-chat-custom-titles", JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
    setStatusBanner(trimmed ? `已修改会话标题为「${trimmed}」` : "已恢复默认会话标题");
    try {
      await mailApi.setAppPref("chat_custom_titles", JSON.stringify(next));
    } catch {
      // local copy already saved
    }
  }, []);

  const handleTogglePinConversation = useCallback(async (peerEmail: string) => {
    const next = new Set(chatPinnedPeersRef.current);
    const nowPinned = !next.has(peerEmail);
    if (nowPinned) next.add(peerEmail);
    else next.delete(peerEmail);
    const nextArr = Array.from(next);
    chatPinnedPeersRef.current = next;
    setChatPinnedPeers(next);
    try {
      localStorage.setItem("q-email-chat-pinned-peers", JSON.stringify(nextArr));
    } catch {
      // ignore
    }
    setStatusBanner(nowPinned ? "已置顶该会话" : "已取消置顶会话");
    try {
      await mailApi.setAppPref("chat_pinned_peers", JSON.stringify(nextArr));
    } catch {
      // local copy already saved
    }
  }, []);

  const contactConversations = useMemo(
    () =>
      buildContactConversations(
        chatMessages,
        accountMap,
        filterMode,
        searchQuery,
        chatCustomTitles,
        chatPinnedPeers
      ),
    [chatMessages, accountMap, filterMode, searchQuery, chatCustomTitles, chatPinnedPeers]
  );

  const activeConversation = useMemo(
    () =>
      contactConversations.find((c) => c.peerEmail === selectedPeerEmail) ??
      contactConversations[0] ??
      null,
    [contactConversations, selectedPeerEmail]
  );

  const refreshCountsAndPins = useCallback(async (accId: string | null) => {
    try {
      const [counts, pins] = await Promise.all([
        mailApi.getUnreadCounts(accId),
        mailApi.listPinnedIds(),
      ]);
      setUnreadCounts(counts);
      setPinnedIds(new Set(pins));
    } catch {
      // ignore
    }
  }, []);

  const refreshOutbox = useCallback(async () => {
    try {
      const list = await mailApi.listOutbox();
      setOutboxCount(list.length);
    } catch {
      // ignore
    }
  }, []);

  const selectedMessageIdRef = useRef<string | null>(selectedMessageId);
  selectedMessageIdRef.current = selectedMessageId;
  const listAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const bodyFetchingIdsRef = useRef<Set<string>>(new Set());
  const bodyResolvedIdsRef = useRef<Set<string>>(new Set());
  const bodyFailedUntilRef = useRef<Map<string, number>>(new Map());

  const mergeWithLoadedBodies = useCallback(
    (incoming: EmailMessage[], existing: EmailMessage[]): EmailMessage[] => {
      if (existing.length === 0) return incoming;
      const existingMap = new Map(existing.map((m) => [m.id, m]));
      return incoming.map((m) => {
        if (m.bodyText || m.bodyHtml) return m;
        const old = existingMap.get(m.id);
        if (old && (old.bodyText || old.bodyHtml)) {
          return { ...m, bodyText: old.bodyText, bodyHtml: old.bodyHtml };
        }
        return m;
      });
    },
    []
  );

  const hasListChanged = useCallback(
    (prev: EmailMessage[], next: EmailMessage[]): boolean => {
      if (prev.length !== next.length) return true;
      for (let i = 0; i < prev.length; i += 1) {
        const a = prev[i];
        const b = next[i];
        if (
          a.id !== b.id ||
          a.isRead !== b.isRead ||
          a.isStarred !== b.isStarred ||
          a.folderRole !== b.folderRole ||
          a.dateIso !== b.dateIso ||
          a.subject !== b.subject ||
          a.snippet !== b.snippet ||
          a.hasAttachments !== b.hasAttachments ||
          a.attachments.length !== b.attachments.length ||
          Boolean(a.bodyText || a.bodyHtml) !== Boolean(b.bodyText || b.bodyHtml)
        ) {
          return true;
        }
      }
      return false;
    },
    []
  );

  const loadChatMessages = useCallback(
    async (accId: string | null) => {
      chatAbortRef.current?.abort();
      const ctrl = new AbortController();
      chatAbortRef.current = ctrl;

      // 1. 优先展示本地 IndexedDB 缓存首屏（固定每页 CHAT_PAGE_SIZE，不无限放大 limit）
      const [cachedInbox, cachedSent] = await Promise.all([
        mailApi.listMessagesCached(accId, "inbox", CHAT_PAGE_SIZE),
        mailApi.listMessagesCached(accId, "sent", CHAT_PAGE_SIZE),
      ]);
      if (ctrl.signal.aborted) return;
      if (cachedInbox.length > 0 || cachedSent.length > 0) {
        const mergedCache = new Map<string, EmailMessage>();
        for (const m of [...cachedInbox, ...cachedSent]) mergedCache.set(m.id, m);
        const sortedCache = Array.from(mergedCache.values()).sort((a, b) =>
          b.dateIso.localeCompare(a.dateIso)
        );
        setChatMessages((prev) => {
          const next = mergeWithLoadedBodies(sortedCache, prev);
          return hasListChanged(prev, next) ? next : prev;
        });
      }

      // 2. 先比对服务端首屏指纹，无变化则 0 次 /messages 请求
      const [inboxPage, sentPage] = await Promise.all([
        mailApi.listMessagesPage(accId, "inbox", {
          limit: CHAT_PAGE_SIZE,
          offset: 0,
          signal: ctrl.signal,
        }),
        mailApi.listMessagesPage(accId, "sent", {
          limit: CHAT_PAGE_SIZE,
          offset: 0,
          signal: ctrl.signal,
        }),
      ]);
      if (ctrl.signal.aborted) return;

      chatInboxOffsetRef.current = inboxPage.items.length;
      chatSentOffsetRef.current = sentPage.items.length;
      chatInboxHasMoreRef.current = inboxPage.hasMore && inboxPage.items.length > 0;
      chatSentHasMoreRef.current = sentPage.hasMore && sentPage.items.length > 0;
      setChatHasMore(chatInboxHasMoreRef.current || chatSentHasMoreRef.current);

      const map = new Map<string, EmailMessage>();
      for (const m of [...inboxPage.items, ...sentPage.items]) map.set(m.id, m);
      const sorted = Array.from(map.values()).sort((a, b) =>
        b.dateIso.localeCompare(a.dateIso)
      );
      setChatMessages((prev) => {
        const next = mergeWithLoadedBodies(sorted, prev);
        return hasListChanged(prev, next) ? next : prev;
      });
    },
    [mergeWithLoadedBodies, hasListChanged]
  );

  const loadMoreChatMessages = useCallback(async () => {
    if (loadingMoreChatRef.current || !chatHasMore) return;
    const needInbox = chatInboxHasMoreRef.current;
    const needSent = chatSentHasMoreRef.current;
    if (!needInbox && !needSent) {
      setChatHasMore(false);
      return;
    }
    loadingMoreChatRef.current = true;
    setLoadingMoreChat(true);
    try {
      const [inboxPage, sentPage] = await Promise.all([
        needInbox
          ? mailApi.listMessagesPage(selectedAccountId, "inbox", {
              limit: CHAT_PAGE_SIZE,
              offset: chatInboxOffsetRef.current,
            })
          : Promise.resolve(null),
        needSent
          ? mailApi.listMessagesPage(selectedAccountId, "sent", {
              limit: CHAT_PAGE_SIZE,
              offset: chatSentOffsetRef.current,
            })
          : Promise.resolve(null),
      ]);

      const incoming: EmailMessage[] = [];
      if (inboxPage) {
        if (inboxPage.items.length === 0) {
          chatInboxHasMoreRef.current = false;
        } else {
          chatInboxOffsetRef.current += inboxPage.items.length;
          chatInboxHasMoreRef.current = inboxPage.hasMore;
          incoming.push(...inboxPage.items);
        }
      }
      if (sentPage) {
        if (sentPage.items.length === 0) {
          chatSentHasMoreRef.current = false;
        } else {
          chatSentOffsetRef.current += sentPage.items.length;
          chatSentHasMoreRef.current = sentPage.hasMore;
          incoming.push(...sentPage.items);
        }
      }

      if (incoming.length === 0) {
        chatInboxHasMoreRef.current = false;
        chatSentHasMoreRef.current = false;
        setChatHasMore(false);
        return;
      }

      setChatMessages((prev) => {
        const map = new Map(prev.map((m) => [m.id, m]));
        let changed = false;
        for (const item of incoming) {
          if (!map.has(item.id)) {
            changed = true;
            map.set(item.id, item);
          }
        }
        if (!changed) return prev;
        return Array.from(map.values()).sort((a, b) => b.dateIso.localeCompare(a.dateIso));
      });

      const stillHasMore = chatInboxHasMoreRef.current || chatSentHasMoreRef.current;
      setChatHasMore(stillHasMore);
    } catch {
      // ignore transient error
    } finally {
      loadingMoreChatRef.current = false;
      setLoadingMoreChat(false);
    }
  }, [chatHasMore, selectedAccountId]);

  const loadMessages = useCallback(
    async (accId: string | null, role: string, query: string) => {
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setCheckedIds(new Set());

      if (query.trim()) {
        setHasMoreMessages(false);
        setServerTotalCount(null);
        const list = await mailApi.searchMessages(query);
        if (ctrl.signal.aborted) return;
        setMessages((prev) => {
          const next = mergeWithLoadedBodies(list, prev);
          return hasListChanged(prev, next) ? next : prev;
        });
        const curSel = selectedMessageIdRef.current;
        if (list.length > 0 && !list.some((m) => m.id === curSel)) {
          setSelectedMessageId(list[0].id);
        } else if (list.length === 0) {
          setSelectedMessageId(null);
        }
        await refreshCountsAndPins(accId);
        return;
      }

      // 会话模式只加载会话所需的收件箱+已发送懒加载首屏，避免重复拉取列表视图
      if (viewMode === "chat") {
        await loadChatMessages(accId);
        if (ctrl.signal.aborted) return;
        await refreshCountsAndPins(accId);
        return;
      }

      // 1. 优先从本地 IndexedDB 缓存加载首屏（50 封），立即呈现
      const cachedFirstPage = await mailApi.listMessagesCached(accId, role, LIST_PAGE_SIZE);
      if (ctrl.signal.aborted) return;
      if (cachedFirstPage.length > 0) {
        setMessages((prev) => {
          const next = mergeWithLoadedBodies(cachedFirstPage, prev);
          return hasListChanged(prev, next) ? next : prev;
        });
        const curSel = selectedMessageIdRef.current;
        if (!cachedFirstPage.some((m) => m.id === curSel)) {
          setSelectedMessageId(cachedFirstPage[0].id);
        }
      }

      // 2. 先比对服务端首屏指纹，无更新则 0 次 /messages 请求；有更新时仅拉取首屏 50 封
      const pageRes = await mailApi.listMessagesPage(accId, role, {
        limit: LIST_PAGE_SIZE,
        offset: 0,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;

      setServerTotalCount(pageRes.totalCount);
      setHasMoreMessages(pageRes.hasMore);
      if (pageRes.items.length === 0) {
        setMessages((prev) => (prev.length === 0 ? prev : []));
        setSelectedMessageId(null);
      } else {
        setMessages((prev) => {
          const next = mergeWithLoadedBodies(pageRes.items, prev);
          return hasListChanged(prev, next) ? next : prev;
        });
        const curSel = selectedMessageIdRef.current;
        if (!pageRes.items.some((m) => m.id === curSel)) {
          setSelectedMessageId(pageRes.items[0].id);
        }
      }

      await refreshCountsAndPins(accId);
    },
    [refreshCountsAndPins, viewMode, mergeWithLoadedBodies, hasListChanged, loadChatMessages]
  );

  const loadMoreMessages = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreMessages || searchQuery.trim() || viewMode !== "list") {
      return;
    }
    loadingMoreRef.current = true;
    setLoadingMoreMessages(true);
    try {
      const offset = messages.length;
      const pageRes = await mailApi.listMessagesPage(selectedAccountId, folderRole, {
        limit: LIST_PAGE_SIZE,
        offset,
      });
      setServerTotalCount(pageRes.totalCount);
      if (pageRes.items.length === 0) {
        setHasMoreMessages(false);
      } else {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const appended = pageRes.items.filter((m) => !seen.has(m.id));
          if (appended.length === 0) return prev;
          return [...prev, ...appended];
        });
        setHasMoreMessages(pageRes.hasMore);
      }
    } catch {
      // ignore transient pagination error
    } finally {
      loadingMoreRef.current = false;
      setLoadingMoreMessages(false);
    }
  }, [hasMoreMessages, searchQuery, viewMode, messages.length, selectedAccountId, folderRole]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      void Notification.requestPermission();
    }
    (async () => {
      const onlyClient = await initClientMode();
      setClientOnlyBuild(onlyClient);

      if (onlyClient && !getRemoteSession() && !isOfflineReadOnlyMode()) {
        setMandatoryServerLogin(true);
        setShowServerLogin(true);
        setClientReady(true);
        return;
      }

      if (!isTauriDesktop() && !getRemoteSession() && !isOfflineReadOnlyMode()) {
        try {
          const info = await probeServerHealth(window.location.origin);
          if (info.status === "ok") {
            setMandatoryServerLogin(true);
            setShowServerLogin(true);
            setClientReady(true);
            return;
          }
        } catch {
          // fall through to preview/local web mode if health endpoint unavailable
        }
      }

      try {
        const [pList, aList, pinPref, pollPref] = await Promise.all([
          mailApi.listProviders().catch(() => []),
          mailApi.listAccounts().catch(() => []),
          mailApi.getAppPref("app_lock_pin").catch(() => null),
          mailApi.getAppPref("poll_minutes").catch(() => null),
        ]);
        setProviders(pList);
        setAccounts(aList);
        if (pinPref) {
          setSavedPin(pinPref);
          setLocked(true);
        }
        if (pollPref) setPollMinutes(Number(pollPref) || 0);
        await loadMessages(null, "inbox", "").catch(() => {});
        await refreshOutbox();
        if (!isOfflineMode()) {
          for (const acc of aList) {
            await mailApi.startIdleWatch(acc.id).catch(() => {});
          }
          if (aList.length > 0) setIdleActive(true);
        }
      } finally {
        setClientReady(true);
      }
    })();
  }, []);

  const pollingInFlightRef = useRef<boolean>(false);
  const latestQueryStateRef = useRef({
    selectedAccountId,
    folderRole,
    searchQuery,
    loadMessages,
    accountMap,
  });
  latestQueryStateRef.current = {
    selectedAccountId,
    folderRole,
    searchQuery,
    loadMessages,
    accountMap,
  };

  // 后台定时轮询兜底（适配不支持 IDLE 的服务器，带防重入锁）
  useEffect(() => {
    if (pollMinutes <= 0 || accounts.length === 0) return;
    const timer = setInterval(async () => {
      if (pollingInFlightRef.current) return;
      pollingInFlightRef.current = true;
      try {
        for (const acc of accounts) {
          await mailApi.syncAccount(acc.id, 50, true).catch(() => {});
        }
        const cur = latestQueryStateRef.current;
        await cur.loadMessages(cur.selectedAccountId, cur.folderRole, cur.searchQuery);
      } finally {
        pollingInFlightRef.current = false;
      }
    }, pollMinutes * 60_000);
    return () => clearInterval(timer);
  }, [pollMinutes, accounts]);

  // 实时新邮件事件监听：仅注册一次 + disposed 防异步泄漏；远程模式服务端已同步，直接刷新列表避免双倍 IMAP 同步
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void mailApi
      .onNewMailEvent(async ({ accountId }) => {
        const cur = latestQueryStateRef.current;
        const isRemote = Boolean(getRemoteSession());
        setStatusBanner(isRemote ? "检测到新邮件到达，正在刷新列表..." : "检测到新邮件到达，正在自动同步...");
        try {
          let fetchedCount = 1;
          if (!isRemote) {
            const rep = await mailApi.syncAccount(accountId);
            fetchedCount = rep.fetchedCount;
          }
          await cur.loadMessages(cur.selectedAccountId, cur.folderRole, cur.searchQuery);
          setStatusBanner("新邮件已实时同步");
          const label = cur.accountMap.get(accountId)?.displayName ?? "您的邮箱";
          if (fetchedCount > 0) notifyNewMail(label, fetchedCount);
        } catch {
          setStatusBanner("实时推送同步失败，请稍后手动重试");
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [remoteSession, clientOnlyBuild]);

  // 历史同步进度事件监听：仅注册一次 + disposed 防异步泄漏
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void mailApi
      .onSyncProgress(async ({ fetched, total, done }) => {
        const cur = latestQueryStateRef.current;
        const pct = total > 0 ? Math.min(100, Math.round((fetched / total) * 100)) : 100;
        setStatusBanner(
          done
            ? `收件箱历史同步完成（共 ${fetched} / ${total} 封），正在同步已发送...`
            : `正在分批同步历史邮件：${fetched} / ${total} (${pct}%)`
        );
        await cur.loadMessages(cur.selectedAccountId, cur.folderRole, cur.searchQuery);
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [remoteSession, clientOnlyBuild]);

  useEffect(() => {
    if (!clientReady) return;
    if (clientOnlyBuild && !remoteSession && !isOfflineReadOnlyMode()) return;
    const delay = searchQuery.trim() ? 280 : 0;
    const timer = setTimeout(() => {
      void loadMessages(selectedAccountId, folderRole, searchQuery).catch(() => {});
    }, delay);
    return () => clearTimeout(timer);
  }, [clientReady, clientOnlyBuild, remoteSession, selectedAccountId, folderRole, searchQuery, loadMessages]);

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
        const next = visibleMessages[Math.min(visibleMessages.length - 1, idx + 1)];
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

  // 列表模式按需拉取当前选中邮件的完整正文（优先复用缓存，空正文或已拉取过的不再重复请求）
  useEffect(() => {
    if (!activeMessage) return;
    const msgId = activeMessage.id;
    if (activeMessage.bodyText || activeMessage.bodyHtml) {
      bodyResolvedIdsRef.current.add(msgId);
      return;
    }
    if (bodyResolvedIdsRef.current.has(msgId) || bodyFetchingIdsRef.current.has(msgId)) return;
    const retryAfter = bodyFailedUntilRef.current.get(msgId) ?? 0;
    if (Date.now() < retryAfter) return;

    bodyFetchingIdsRef.current.add(msgId);
    let cancelled = false;
    void mailApi
      .getMessageDetail(msgId)
      .then((full) => {
        bodyResolvedIdsRef.current.add(msgId);
        if (cancelled) return;
        if (!full.bodyText && !full.bodyHtml) return;
        setMessages((prev) =>
          prev.map((m) => (m.id === full.id ? { ...m, ...full } : m))
        );
        setChatMessages((prev) =>
          prev.map((m) => (m.id === full.id ? { ...m, ...full } : m))
        );
      })
      .catch(() => {
        bodyFailedUntilRef.current.set(msgId, Date.now() + 30_000);
      })
      .finally(() => {
        bodyFetchingIdsRef.current.delete(msgId);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMessage?.id, activeMessage?.bodyText, activeMessage?.bodyHtml]);

  // 会话模式按需批量拉取当前可见气泡中尚未加载正文的邮件（防止空正文或失败导致无限循环）
  const handleRequestChatBodies = useCallback((ids: string[]) => {
    const now = Date.now();
    const missingIds = Array.from(new Set(ids)).filter(
      (id) =>
        !bodyResolvedIdsRef.current.has(id) &&
        !bodyFetchingIdsRef.current.has(id) &&
        now >= (bodyFailedUntilRef.current.get(id) ?? 0)
    );
    if (missingIds.length === 0) return;
    missingIds.forEach((id) => bodyFetchingIdsRef.current.add(id));
    void mailApi
      .getMessagesByIds(missingIds)
      .then((fullList) => {
        // 无论服务端返回的正文是否为空，都将本次请求的 ID 标记为已解析，彻底杜绝空正文死循环
        missingIds.forEach((id) => bodyResolvedIdsRef.current.add(id));
        if (fullList.length === 0) return;
        const fullMap = new Map(
          fullList
            .filter((m) => Boolean(m.bodyText || m.bodyHtml))
            .map((m) => [m.id, m])
        );
        if (fullMap.size === 0) return;
        const patchList = (prev: EmailMessage[]) => {
          let changed = false;
          const next = prev.map((m) => {
            const full = fullMap.get(m.id);
            if (full && (m.bodyText !== full.bodyText || m.bodyHtml !== full.bodyHtml)) {
              changed = true;
              return { ...m, ...full };
            }
            return m;
          });
          return changed ? next : prev;
        };
        setChatMessages(patchList);
        setMessages(patchList);
      })
      .catch(() => {
        const until = Date.now() + 30_000;
        missingIds.forEach((id) => bodyFailedUntilRef.current.set(id, until));
      })
      .finally(() => {
        missingIds.forEach((id) => bodyFetchingIdsRef.current.delete(id));
      });
  }, []);

  const handleMarkConversationRead = async (conv: ContactConversation) => {
    const unreadIds = conv.messages
      .filter((m) => !isOutgoingMessage(m, accountMap) && !m.isRead)
      .map((m) => m.id);
    if (unreadIds.length === 0) return;
    await mailApi.batchSetRead(unreadIds, true);
    setChatMessages((prev) =>
      prev.map((m) => (unreadIds.includes(m.id) ? { ...m, isRead: true } : m))
    );
    setMessages((prev) =>
      prev.map((m) => (unreadIds.includes(m.id) ? { ...m, isRead: true } : m))
    );
    await refreshCountsAndPins(selectedAccountId);
  };

  const handleMarkConversationUnread = async (conv: ContactConversation) => {
    const target =
      [...conv.messages].reverse().find((m) => !isOutgoingMessage(m, accountMap)) ??
      conv.lastMessage;
    if (!target) return;
    await mailApi.setMessageRead(target.id, false);
    setChatMessages((prev) =>
      prev.map((m) => (m.id === target.id ? { ...m, isRead: false } : m))
    );
    setMessages((prev) =>
      prev.map((m) => (m.id === target.id ? { ...m, isRead: false } : m))
    );
    await refreshCountsAndPins(selectedAccountId);
    setStatusBanner(`已将「${conv.displayName}」标为未读`);
  };

  const handleSelectConversation = async (conv: ContactConversation) => {
    setSelectedPeerEmail(conv.peerEmail);
    setMobilePane("detail");
    if (conv.unreadCount > 0) {
      await handleMarkConversationRead(conv);
    }
  };

  const openCompose = (mode: ComposeMode, msg: EmailMessage | null = null) => {
    setComposeMode(mode);
    setComposeTarget(msg);
    setShowCompose(true);
  };

  const handleSync = async () => {
    const targets = selectedAccountId
      ? accounts.filter((a) => a.id === selectedAccountId)
      : accounts;
    if (targets.length === 0) return;
    setSyncing(true);
    setStatusBanner("正在同步收件箱、已发送及常规文件夹...");
    try {
      let total = 0;
      for (const acc of targets) {
        const rep = await mailApi.syncAccount(acc.id);
        total += rep.fetchedCount;
      }
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`同步完成，本次更新 ${total} 封邮件`);
    } catch (err) {
      setStatusBanner(`同步异常：${err instanceof Error ? err.message : String(err)}`);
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
    setStatusBanner("正在连接服务器准备全量回溯收件箱与已发送...");
    try {
      let total = 0;
      for (const acc of targets) {
        const rep = await mailApi.syncAllHistory(acc.id, 50);
        total += rep.fetchedCount;
      }
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`全部历史邮件同步完成，共处理 ${total} 封邮件`);
    } catch (err) {
      setStatusBanner(`历史同步异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleMarkAllRead = async () => {
    const n = await mailApi.markAllRead(selectedAccountId, folderRole);
    await loadMessages(selectedAccountId, folderRole, searchQuery);
    setStatusBanner(`已将当前文件夹 ${n} 封未读邮件全部标为已读`);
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
        sent > 0 ? `离线队列重发成功：已发出 ${sent} 封邮件` : "离线队列暂无可重发邮件"
      );
    } catch (err) {
      setStatusBanner(`重发失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFlushingOutbox(false);
    }
  };

  const handleAddAccount = async (input: NewAccountInput, verifyConnection: boolean) => {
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
    if (selectedAccountId === accountId) setSelectedAccountId(null);
    setSelectedMessageId(null);
    await refreshCountsAndPins(null);
    setStatusBanner("已移除账号及本地缓存");
  };

  const handleSecretUpdated = async (acc: Account) => {
    setStatusBanner(`正在同步 ${acc.email}...`);
    try {
      const rep = await mailApi.syncAccount(acc.id);
      await loadMessages(selectedAccountId, folderRole, searchQuery);
      setStatusBanner(`同步成功，更新 ${rep.fetchedCount} 封邮件`);
    } catch (err) {
      setStatusBanner(`同步异常：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSend = async (req: SendMailRequest) => {
    try {
      const sentMsg = await mailApi.sendEmail(req);
      const enriched: EmailMessage = {
        ...sentMsg,
        folderRole: sentMsg.folderRole || "sent",
        isRead: true,
        bodyText: sentMsg.bodyText || req.bodyText,
        bodyHtml: sentMsg.bodyHtml || req.bodyHtml || null,
        snippet: sentMsg.snippet || req.bodyText.slice(0, 120),
        toRecipients: sentMsg.toRecipients || req.to.join(", "),
      };
      // 立即插入会话列表与当前已发送列表，无需等待重新同步
      if (!selectedAccountId || selectedAccountId === enriched.accountId) {
        setChatMessages((prev) =>
          prev.some((m) => m.id === enriched.id) ? prev : [enriched, ...prev]
        );
        if (folderRole === "sent") {
          setMessages((prev) =>
            prev.some((m) => m.id === enriched.id) ? prev : [enriched, ...prev]
          );
        }
      }
      setStatusBanner("邮件已发送并归档至已发送");
    } catch (err) {
      await refreshOutbox();
      setStatusBanner(err instanceof Error ? err.message : "发送失败，已转入离线待发队列");
      throw err;
    }
  };

  const handleSelectMessage = async (msg: EmailMessage) => {
    setSelectedMessageId(msg.id);
    setMobilePane("detail");
    if (!msg.isRead) {
      await mailApi.setMessageRead(msg.id, true);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, isRead: true } : m)));
      await refreshCountsAndPins(selectedAccountId);
    }
  };

  // 切换账号、文件夹、筛选或视图时清空多选状态，避免误操作隐藏项
  useEffect(() => {
    setCheckedIds(new Set());
    setCheckedPeerEmails(new Set());
    lastCheckedIndexRef.current = null;
    lastCheckedConvIndexRef.current = null;
  }, [selectedAccountId, folderRole, filterMode, viewMode]);

  const toggleCheck = (id: string, index?: number, shiftKey?: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && index !== undefined && lastCheckedIndexRef.current !== null) {
        const start = Math.min(lastCheckedIndexRef.current, index);
        const end = Math.max(lastCheckedIndexRef.current, index);
        const shouldSelect = !prev.has(id);
        for (let i = start; i <= end; i++) {
          const target = visibleMessages[i];
          if (!target) continue;
          if (shouldSelect) next.add(target.id);
          else next.delete(target.id);
        }
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
    if (index !== undefined) {
      lastCheckedIndexRef.current = index;
    }
  };

  const allVisibleChecked =
    visibleMessages.length > 0 && visibleMessages.every((m) => checkedIds.has(m.id));
  const someVisibleChecked =
    !allVisibleChecked && visibleMessages.some((m) => checkedIds.has(m.id));

  const handleToggleSelectAllMessages = () => {
    if (allVisibleChecked) {
      setCheckedIds(new Set());
      lastCheckedIndexRef.current = null;
    } else {
      setCheckedIds(new Set(visibleMessages.map((m) => m.id)));
    }
  };

  const handleInvertMessageSelection = () => {
    setCheckedIds((prev) => {
      const next = new Set<string>();
      for (const m of visibleMessages) {
        if (!prev.has(m.id)) next.add(m.id);
      }
      return next;
    });
  };

  const handleBatchSetRead = async (isRead: boolean) => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    await mailApi.batchSetRead(ids, isRead);
    const idSet = new Set(ids);
    setMessages((prev) =>
      prev.map((m) => (idSet.has(m.id) ? { ...m, isRead } : m))
    );
    setChatMessages((prev) =>
      prev.map((m) => (idSet.has(m.id) ? { ...m, isRead } : m))
    );
    setCheckedIds(new Set());
    lastCheckedIndexRef.current = null;
    await refreshCountsAndPins(selectedAccountId);
    setStatusBanner(`已批量标记 ${ids.length} 封邮件为${isRead ? "已读" : "未读"}`);
  };

  const executeBatchDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    setStatusBanner(`正在删除 ${ids.length} 封邮件...`);
    try {
      await mailApi.batchDeleteMessages(ids);
      const idSet = new Set(ids);
      setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setChatMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setPinnedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setCheckedIds(new Set());
      lastCheckedIndexRef.current = null;
      if (selectedMessageId && idSet.has(selectedMessageId)) {
        setSelectedMessageId(null);
      }
      await refreshCountsAndPins(selectedAccountId);
      setStatusBanner(`已批量删除 ${ids.length} 封邮件（已同步删除服务器与邮箱数据）`);
    } catch (err) {
      setStatusBanner(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleBatchDelete = () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    setConfirmDialog({
      options: {
        title: "彻底删除选中邮件",
        description: `确定彻底删除已选中的 ${ids.length} 封邮件吗？将同步删除服务器与邮箱账号数据，且不可恢复。`,
        confirmText: "确认删除",
        danger: true,
      },
      onConfirm: () => executeBatchDelete(ids),
    });
  };

  const toggleCheckConversation = (peerEmail: string, index?: number, shiftKey?: boolean) => {
    setCheckedPeerEmails((prev) => {
      const next = new Set(prev);
      if (shiftKey && index !== undefined && lastCheckedConvIndexRef.current !== null) {
        const start = Math.min(lastCheckedConvIndexRef.current, index);
        const end = Math.max(lastCheckedConvIndexRef.current, index);
        const shouldSelect = !prev.has(peerEmail);
        for (let i = start; i <= end; i++) {
          const target = contactConversations[i];
          if (!target) continue;
          if (shouldSelect) next.add(target.peerEmail);
          else next.delete(target.peerEmail);
        }
      } else {
        if (next.has(peerEmail)) next.delete(peerEmail);
        else next.add(peerEmail);
      }
      return next;
    });
    if (index !== undefined) {
      lastCheckedConvIndexRef.current = index;
    }
  };

  const allConvsChecked =
    contactConversations.length > 0 &&
    contactConversations.every((c) => checkedPeerEmails.has(c.peerEmail));
  const someConvsChecked =
    !allConvsChecked && contactConversations.some((c) => checkedPeerEmails.has(c.peerEmail));

  const handleToggleSelectAllConversations = () => {
    if (allConvsChecked) {
      setCheckedPeerEmails(new Set());
      lastCheckedConvIndexRef.current = null;
    } else {
      setCheckedPeerEmails(new Set(contactConversations.map((c) => c.peerEmail)));
    }
  };

  const handleBatchConversationsSetRead = async (isRead: boolean) => {
    const selectedConvs = contactConversations.filter((c) => checkedPeerEmails.has(c.peerEmail));
    const ids = Array.from(new Set(selectedConvs.flatMap((c) => c.messages.map((m) => m.id))));
    if (ids.length === 0) return;
    await mailApi.batchSetRead(ids, isRead);
    const idSet = new Set(ids);
    setMessages((prev) => prev.map((m) => (idSet.has(m.id) ? { ...m, isRead } : m)));
    setChatMessages((prev) => prev.map((m) => (idSet.has(m.id) ? { ...m, isRead } : m)));
    setCheckedPeerEmails(new Set());
    lastCheckedConvIndexRef.current = null;
    await refreshCountsAndPins(selectedAccountId);
    setStatusBanner(`已将 ${selectedConvs.length} 个会话（共 ${ids.length} 封邮件）标为${isRead ? "已读" : "未读"}`);
  };

  const executeBatchConversationsDelete = async (
    selectedConvs: ContactConversation[],
    ids: string[]
  ) => {
    setStatusBanner(`正在删除 ${selectedConvs.length} 个会话（共 ${ids.length} 封邮件）...`);
    try {
      await mailApi.batchDeleteMessages(ids);
      const idSet = new Set(ids);
      setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setChatMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setPinnedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      if (selectedPeerEmail && checkedPeerEmails.has(selectedPeerEmail)) {
        setSelectedPeerEmail(null);
      }
      if (selectedMessageId && idSet.has(selectedMessageId)) {
        setSelectedMessageId(null);
      }
      setCheckedPeerEmails(new Set());
      lastCheckedConvIndexRef.current = null;
      await refreshCountsAndPins(selectedAccountId);
      setStatusBanner(`已批量删除 ${selectedConvs.length} 个会话（共 ${ids.length} 封邮件，已同步删除服务器与邮箱数据）`);
    } catch (err) {
      setStatusBanner(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleBatchConversationsDelete = () => {
    const selectedConvs = contactConversations.filter((c) => checkedPeerEmails.has(c.peerEmail));
    const ids = Array.from(new Set(selectedConvs.flatMap((c) => c.messages.map((m) => m.id))));
    if (ids.length === 0) return;
    setConfirmDialog({
      options: {
        title: "彻底删除选中会话",
        description: `确定彻底删除已选中的 ${selectedConvs.length} 个会话（共 ${ids.length} 封邮件）吗？将同步删除服务器与邮箱账号数据，且不可恢复。`,
        confirmText: "确认删除",
        danger: true,
      },
      onConfirm: () => executeBatchConversationsDelete(selectedConvs, ids),
    });
  };

  const handleToggleStar = async (msg: EmailMessage) => {
    const next = await mailApi.toggleMessageStar(msg.id);
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, isStarred: next } : m)));
    setChatMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, isStarred: next } : m)));
  };

  const handleTogglePin = async (msg: EmailMessage) => {
    const next = await mailApi.togglePin(msg.id);
    setPinnedIds((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(msg.id);
      else copy.delete(msg.id);
      return copy;
    });
    setStatusBanner(next ? "已置顶该邮件" : "已取消置顶");
  };

  const handleSnooze = async (msg: EmailMessage, hours: number) => {
    const until = new Date(Date.now() + hours * 3600_000).toISOString();
    await mailApi.setSnooze(msg.id, until);
    setStatusBanner(`已设置稍后提醒：${hours} 小时后`);
  };

  const handleToggleRead = async (msg: EmailMessage) => {
    const next = !msg.isRead;
    await mailApi.setMessageRead(msg.id, next);
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, isRead: next } : m)));
    await refreshCountsAndPins(selectedAccountId);
  };

  const handleDelete = async (msg: EmailMessage) => {
    try {
      await mailApi.deleteMessage(msg.id);
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setChatMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setPinnedIds((prev) => {
        if (!prev.has(msg.id)) return prev;
        const next = new Set(prev);
        next.delete(msg.id);
        return next;
      });
      setCheckedIds((prev) => {
        if (!prev.has(msg.id)) return prev;
        const next = new Set(prev);
        next.delete(msg.id);
        return next;
      });
      if (selectedMessageId === msg.id) {
        setSelectedMessageId(null);
      }
      await refreshCountsAndPins(selectedAccountId);
      setStatusBanner("已删除邮件（已同步删除服务器与邮箱数据）");
    } catch (err) {
      setStatusBanner(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const executeDeleteConversation = async (conv: ContactConversation, ids: string[]) => {
    try {
      await mailApi.batchDeleteMessages(ids);
      const idSet = new Set(ids);
      setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setChatMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      setPinnedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      if (selectedPeerEmail === conv.peerEmail) {
        setSelectedPeerEmail(null);
        setMobilePane("list");
      }
      await refreshCountsAndPins(selectedAccountId);
      setStatusBanner(`已删除会话全部 ${ids.length} 封邮件（已同步删除服务器与邮箱数据）`);
    } catch (err) {
      setStatusBanner(`删除会话失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteConversation = (conv: ContactConversation) => {
    const ids = conv.messages.map((m) => m.id);
    if (ids.length === 0) return;
    setConfirmDialog({
      options: {
        title: "删除整个会话",
        description: `确定永久删除与「${conv.displayName}」的全部 ${ids.length} 封往来邮件吗？该操作会同步删除服务器及对应邮箱账号中的邮件数据。`,
        confirmText: "确认删除",
        danger: true,
      },
      onConfirm: () => executeDeleteConversation(conv, ids),
    });
  };

  const handleExportAccountMbox = async (acc: Account) => {
    const saved = await mailApi.exportFolderMbox(acc.id, "inbox");
    setStatusBanner(`已导出「${acc.email}」.mbox 备份文件：${saved}`);
  };

  if (locked && savedPin) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-slate-100 p-6 dark:bg-slate-950">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-white">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="text-center text-base font-bold text-slate-900 dark:text-slate-100">
            Q-Email 已锁定
          </h1>
          <p className="mt-1 text-center text-xs text-slate-500">
            请输入本地启动锁密码以访问邮件
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (pinInput === savedPin) {
                setLocked(false);
                setPinInput("");
                setPinError(false);
              } else {
                setPinError(true);
              }
            }}
            className="mt-5 space-y-3"
          >
            <input
              type="password"
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="输入解锁密码"
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            {pinError && (
              <p className="text-xs text-rose-600">密码错误，请重试</p>
            )}
            <button
              type="submit"
              className="w-full rounded-lg bg-blue-600 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              解锁进入
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F3F5F8] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-[#F3F5F8] px-2.5 sm:px-4 dark:border-slate-800 dark:bg-slate-950">
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            title="展开账号与文件夹"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 md:hidden dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600 text-xs font-bold text-white">
            Q
          </div>
          <span className="hidden text-sm font-bold tracking-tight sm:inline">Q-Email</span>
          {idleActive && (
            <span
              title="IMAP IDLE 后台实时推送已启用"
              className="hidden items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 sm:inline-flex dark:bg-emerald-900/50 dark:text-emerald-300"
            >
              <Radio className="h-3 w-3" />
              IDLE
            </span>
          )}
        </div>

        <div className="relative mx-2 min-w-0 flex-1 sm:mx-4 sm:max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            id="q-email-search"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索邮件 (Ctrl+K)"
            className="w-full rounded-lg border border-slate-200/90 bg-slate-50/80 py-1.5 pl-8 pr-3 text-xs text-slate-800 transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700/80 dark:bg-slate-800/70 dark:text-slate-100 dark:focus:bg-slate-900"
          />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {outboxCount > 0 && (
            <button
              type="button"
              onClick={() => void handleFlushOutbox()}
              disabled={flushingOutbox}
              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
            >
              <Clock className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">待发</span> ({outboxCount})
            </button>
          )}
          <button
            type="button"
            onClick={() => setSplitLayout((l) => (l === "right" ? "bottom" : "right"))}
            title="切换右侧 / 底部阅读布局"
            className="hidden rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 md:inline-flex dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          >
            {splitLayout === "right" ? (
              <PanelBottom className="h-3.5 w-3.5" />
            ) : (
              <PanelRight className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setShowServerLogin(true)}
            title={
              offlineMode
                ? "当前处于离线缓存模式（点击管理连接与缓存）"
                : remoteSession
                  ? `已连接私有服务器：${remoteSession.serverUrl}`
                  : "连接个人自托管服务器（多端同步）"
            }
            className={`hidden items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition md:inline-flex ${
              offlineMode
                ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                : remoteSession
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            }`}
          >
            {offlineMode ? (
              <WifiOff className="h-3.5 w-3.5" />
            ) : (
              <Cloud className="h-3.5 w-3.5" />
            )}
            {offlineMode ? "离线缓存" : remoteSession ? "云端已连" : "服务器"}
          </button>

          <button
            type="button"
            onClick={() => { setSettingsInitialTab("vault"); setShowAccountSettings(true); }}
            title="服务器附件库（查询、上传与下载已保存附件）"
            className="hidden items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 md:inline-flex dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
          >
            <HardDrive className="h-3.5 w-3.5" />
            附件库
          </button>
          <button
            type="button"
            onClick={() => setShowRules(true)}
            title="本地自动过滤规则"
            className="hidden items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 lg:inline-flex dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
          >
            <Filter className="h-3.5 w-3.5" />
            规则
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowSkinPicker((v) => !v)}
              title="切换界面配色皮肤"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                showSkinPicker
                  ? "border-blue-400 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <Palette className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span className="hidden xl:inline">换肤</span>
            </button>
            {showSkinPicker && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowSkinPicker(false)}
                />
                <div className="absolute right-0 top-10 z-50 w-64 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      配色皮肤
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {THEME_SKINS.find((s) => s.id === themeSkin)?.name}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {THEME_SKINS.map((skin) => {
                      const active = themeSkin === skin.id;
                      return (
                        <button
                          key={skin.id}
                          type="button"
                          onClick={() => {
                            handleUpdateSettings({ themeSkin: skin.id });
                            setShowSkinPicker(false);
                            setStatusBanner(`已切换皮肤：${skin.name}`);
                          }}
                          className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition ${
                            active
                              ? "border-blue-500 bg-blue-50/80 dark:border-blue-400 dark:bg-blue-950/50"
                              : "border-slate-200/80 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/70"
                          }`}
                        >
                          <span
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white shadow-sm"
                            style={{
                              backgroundImage: `linear-gradient(135deg, ${skin.swatchFrom}, ${skin.swatchTo})`,
                            }}
                          >
                            {active && <Check className="h-3 w-3" />}
                          </span>
                          <span className="truncate text-[11.5px] font-medium text-slate-700 dark:text-slate-200">
                            {skin.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            title="切换深浅色主题"
            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => void handleSyncAllHistory()}
            disabled={syncing}
            title="分批全量回溯收件箱与已发送历史邮件"
            className="hidden items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 lg:inline-flex dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
          >
            <History className="h-3.5 w-3.5" />
            全量
          </button>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            title="同步最新邮件"
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:px-2.5 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">同步</span>
          </button>
          <button
            type="button"
            onClick={() => openCompose("new")}
            className="skin-primary-btn hidden items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white transition active:scale-[0.98] md:inline-flex"
          >
            <PenSquare className="h-3.5 w-3.5" />
            写邮件
          </button>
        </div>
      </header>

      {offlineMode && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/70 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <WifiOff className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isOfflineReadOnlyMode()
                ? "离线只读模式：当前正在查看本地已缓存的服务端数据。"
                : "无法连接到服务端：已自动切换为离线缓存查看模式（写操作暂不可用）。"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!remoteSession || isOfflineReadOnlyMode()) {
                setShowServerLogin(true);
                return;
              }
              void (async () => {
                try {
                  const [pList, aList] = await Promise.all([
                    mailApi.listProviders(),
                    mailApi.listAccounts(),
                  ]);
                  setProviders(pList);
                  setAccounts(aList);
                  await loadMessages(selectedAccountId, folderRole, searchQuery);
                  setOfflineMode(isOfflineMode());
                } catch {
                  setShowServerLogin(true);
                }
              })();
            }}
            className="shrink-0 rounded border border-amber-400/70 bg-white/80 px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-white dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-100"
          >
            {remoteSession && !isOfflineReadOnlyMode() ? "重试连接" : "连接服务端"}
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-40 bg-slate-900/50 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}
        <div
          className={`${
            mobileMenuOpen ? "fixed inset-y-0 left-0 z-50 flex shadow-2xl" : "hidden"
          } md:static md:z-auto md:flex md:shadow-none`}
        >
        {/* 左侧账号栏（含未读角标） */}
        <aside className="flex w-14 shrink-0 flex-col items-center gap-2.5 border-r border-slate-200 bg-[#EAEFF5] py-3 dark:border-slate-800 dark:bg-slate-950">
          <button
            type="button"
            onClick={() => { setSelectedAccountId(null); setMobilePane("list"); setMobileMenuOpen(false); }}
            title="全部账号（统一收件箱）"
            className={`relative flex h-9 w-9 items-center justify-center rounded-xl transition ${
              selectedAccountId === null
                ? "scale-105 bg-blue-600 text-white shadow-glow ring-[3px] ring-blue-500 ring-offset-2 ring-offset-[#EAEFF5] dark:ring-white dark:ring-offset-slate-950"
                : "bg-white text-slate-600 opacity-70 hover:opacity-100 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            <Layers className="h-4 w-4" />
            {unreadCounts.totalInbox > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white">
                {unreadCounts.totalInbox > 99 ? "99+" : unreadCounts.totalInbox}
              </span>
            )}
          </button>

          <div className="h-px w-6 bg-slate-300 dark:bg-slate-800" />

          {accounts.map((acc) => {
            const active = selectedAccountId === acc.id;
            const cnt = unreadCounts.byAccount[acc.id] ?? 0;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => { setSelectedAccountId(acc.id); setMobilePane("list"); setMobileMenuOpen(false); }}
                title={`${acc.displayName} (${acc.email})`}
                className={`relative flex h-9 w-9 items-center justify-center rounded-xl text-xs font-bold text-white transition ${
                  active
                    ? "scale-105 shadow-lg ring-[3px] ring-blue-500 ring-offset-2 ring-offset-[#EAEFF5] dark:ring-white dark:ring-offset-slate-950"
                    : "opacity-55 hover:opacity-95"
                }`}
                style={{ backgroundColor: acc.accentColor }}
              >
                {active && (
                  <span className="absolute -left-[10px] top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-blue-600 dark:bg-white" />
                )}
                {acc.displayName.slice(0, 1).toUpperCase()}
                {cnt > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white">
                    {cnt > 99 ? "99+" : cnt}
                  </span>
                )}
              </button>
            );
          })}

          <div className="mt-auto flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAccountSettings(true)}
              title="账号管理与系统设置"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:text-blue-600 dark:text-slate-400 dark:hover:bg-slate-900"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsStartWithAdd(true);
                setShowAccountSettings(true);
              }}
              title="在设置中心添加邮箱账号"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-dashed border-slate-400 text-slate-600 transition hover:border-blue-600 hover:bg-white hover:text-blue-600 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-900"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </aside>

        {/* 文件夹导航（会话模式自动隐藏；列表模式支持拖拽调宽） */}
        {viewMode !== "chat" && (
        <>
        <nav
          style={!isMobileViewport ? { width: `${folderNavWidth}px` } : undefined}
          className="flex w-48 shrink-0 flex-col border-r border-slate-200 bg-[#F7F9FC] px-2.5 py-3 md:w-auto dark:border-slate-800 dark:bg-slate-900/70"
        >
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="truncate text-xs font-semibold text-slate-500 dark:text-slate-400">
              {selectedAccountId
                ? accountMap.get(selectedAccountId)?.displayName
                : "全部账号视图"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowAccountSettings(true);
                }}
                className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                管理
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                title="关闭侧边栏"
                className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 md:hidden dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="space-y-0.5">
            {FOLDERS.map(({ role, label, icon: Icon }) => {
              const isUnreadNav = role === "unread";
              const active = isUnreadNav
                ? folderRole === "inbox" && filterMode === "unread"
                : role === "inbox"
                  ? folderRole === "inbox" && filterMode !== "unread"
                  : folderRole === role;
              const unread = isUnreadNav
                ? unreadCounts.byFolder["inbox"] ?? 0
                : unreadCounts.byFolder[role] ?? 0;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => {
                    if (isUnreadNav) {
                      setFolderRole("inbox");
                      setFilterMode("unread");
                    } else {
                      setFolderRole(role);
                      setFilterMode((prev) => (prev === "unread" ? "all" : prev));
                    }
                    setMobilePane("list");
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-xs font-medium transition ${
                    active
                      ? "bg-blue-50 font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-300"
                      : "text-slate-700 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4" />
                    <span>{label}</span>
                  </span>
                  {unread > 0 && (
                    <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {unread}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {statusBanner && (
            <div className="mt-auto rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              {statusBanner}
            </div>
          )}
        </nav>
        <div
          onMouseDown={() => {
            draggingFolderRef.current = true;
          }}
          title="拖拽调整文件夹导航宽度"
          className="hidden w-1 shrink-0 cursor-col-resize bg-transparent transition hover:bg-blue-500/40 md:block"
        />
        </>
        )}
        </div>

        {/* 主内容区：支持右侧 / 底部布局与拖拽调宽（移动端单栏切换） */}
        <div
          className={`flex min-w-0 flex-1 overflow-hidden ${
            splitLayout === "bottom" ? "flex-col" : "flex-row"
          }`}
        >
          <section
            style={!isMobileViewport && splitLayout === "right" ? { width: `${listWidth}px` } : undefined}
            className={`${
              mobilePane === "detail" ? "hidden md:flex" : "flex"
            } w-full shrink-0 flex-col border-slate-200 bg-white md:w-auto dark:border-slate-800 dark:bg-slate-900 ${
              splitLayout === "right" ? "md:border-r" : "md:h-64 md:border-b"
            }`}
          >
            <div className="flex flex-col gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
              {/* 第一行：标题与 列表/会话 展示形态切换 */}
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {viewMode === "chat"
                    ? `会话 (${contactConversations.length})`
                    : searchQuery.trim()
                      ? `搜索 (${visibleMessages.length})`
                      : `${
                          folderRole === "inbox" && filterMode === "unread"
                            ? "未读邮件"
                            : FOLDERS.find((f) => f.role === folderRole)?.label ?? "邮件"
                        } (${
                          filterMode === "all" && serverTotalCount !== null && serverTotalCount > visibleMessages.length
                            ? `${visibleMessages.length}/${serverTotalCount}`
                            : visibleMessages.length
                        })`}
                </span>
                <div
                  className="inline-flex shrink-0 items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800"
                  title="切换邮件展示形态"
                >
                  <button
                    type="button"
                    onClick={() => setViewMode("list")}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition ${
                      viewMode === "list"
                        ? "bg-white text-blue-600 shadow-sm dark:bg-slate-900 dark:text-blue-400"
                        : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    <List className="h-3 w-3 shrink-0" />
                    列表
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("chat")}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition ${
                      viewMode === "chat"
                        ? "bg-white text-blue-600 shadow-sm dark:bg-slate-900 dark:text-blue-400"
                        : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    <MessageSquare className="h-3 w-3 shrink-0" />
                    会话
                  </button>
                </div>
              </div>

              {/* 第二行：全选、状态筛选与一键全部已读 */}
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <label
                    className="inline-flex cursor-pointer select-none items-center gap-1 rounded px-1 py-0.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    title={viewMode === "chat" ? "全选/取消全选当前会话" : "全选/取消全选当前列表邮件（支持 Shift 连选）"}
                  >
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) {
                          el.indeterminate =
                            viewMode === "chat" ? someConvsChecked : someVisibleChecked;
                        }
                      }}
                      checked={viewMode === "chat" ? allConvsChecked : allVisibleChecked}
                      disabled={
                        viewMode === "chat"
                          ? contactConversations.length === 0
                          : visibleMessages.length === 0
                      }
                      onChange={
                        viewMode === "chat"
                          ? handleToggleSelectAllConversations
                          : handleToggleSelectAllMessages
                      }
                      className="h-3.5 w-3.5 cursor-pointer rounded border-slate-300 text-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    <span className="whitespace-nowrap font-medium">全选</span>
                  </label>
                  <span className="h-3 w-px bg-slate-200 dark:bg-slate-700" />
                  <div className="flex items-center gap-0.5">
                    {(
                      viewMode === "chat"
                        ? ([
                            ["all", "全部"],
                            ["unread", "未读"],
                            ["attachments", "附件"],
                          ] as const)
                        : ([
                            ["all", "全部"],
                            ["attachments", "附件"],
                          ] as const)
                    ).map(([mode, text]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setFilterMode(mode)}
                        className={`whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition ${
                          filterMode === mode
                            ? "bg-blue-600 text-white"
                            : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                        }`}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  title="一键全部标为已读"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>全部已读</span>
                </button>
              </div>

              {viewMode === "list" && checkedIds.size > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md bg-blue-50 px-2.5 py-1.5 text-[11px] text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">
                      已选 {checkedIds.size}/{visibleMessages.length}
                    </span>
                    <button
                      type="button"
                      onClick={handleInvertMessageSelection}
                      className="text-blue-700 hover:underline dark:text-blue-300"
                    >
                      反选
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCheckedIds(new Set());
                        lastCheckedIndexRef.current = null;
                      }}
                      className="text-slate-500 hover:underline dark:text-slate-400"
                    >
                      取消
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleBatchSetRead(true)}
                      className="font-semibold hover:underline"
                    >
                      已读
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBatchSetRead(false)}
                      className="font-semibold hover:underline"
                    >
                      未读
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

              {viewMode === "chat" && checkedPeerEmails.size > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md bg-blue-50 px-2.5 py-1.5 text-[11px] text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">
                      已选 {checkedPeerEmails.size}/{contactConversations.length} 会话
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setCheckedPeerEmails(new Set());
                        lastCheckedConvIndexRef.current = null;
                      }}
                      className="text-slate-500 hover:underline dark:text-slate-400"
                    >
                      取消
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleBatchConversationsSetRead(true)}
                      className="font-semibold hover:underline"
                    >
                      已读
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBatchConversationsSetRead(false)}
                      className="font-semibold hover:underline"
                    >
                      未读
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBatchConversationsDelete()}
                      className="font-semibold text-rose-600 hover:underline dark:text-rose-400"
                    >
                      删除
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div
              onScroll={(e) => {
                const el = e.currentTarget;
                if (
                  el.scrollHeight > el.clientHeight + 20 &&
                  el.scrollHeight - el.scrollTop - el.clientHeight < 220
                ) {
                  if (viewMode === "chat") {
                    void loadMoreChatMessages();
                  } else {
                    void loadMoreMessages();
                  }
                }
              }}
              className="flex-1 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80"
            >
              {viewMode === "chat" ? (
                contactConversations.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-xs text-slate-400">
                    <span>
                      {filterMode !== "all" && chatMessages.length > 0
                        ? `当前「${filterMode === "unread" ? "未读" : "附件"}」筛选下暂无会话`
                        : "暂无联系人会话"}
                    </span>
                    {filterMode !== "all" && chatMessages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFilterMode("all")}
                        className="rounded-md bg-blue-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
                      >
                        显示全部会话
                      </button>
                    )}
                  </div>
                ) : (
                  contactConversations.map((conv, convIdx) => {
                    const active = activeConversation?.peerEmail === conv.peerEmail;
                    const checked = checkedPeerEmails.has(conv.peerEmail);
                    return (
                      <div
                        key={conv.peerEmail}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          const menuW = 180;
                          const menuH = 136;
                          const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
                          const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
                          setConvContextMenu({
                            x: Math.max(8, x),
                            y: Math.max(8, y),
                            conv,
                          });
                        }}
                        className={`group relative flex w-full items-center gap-2 px-3 py-3 transition-colors duration-200 ease-out ${
                          checked
                            ? "bg-blue-50/70 dark:bg-blue-950/30"
                            : active
                              ? "bg-blue-50/90 dark:bg-blue-950/40"
                              : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleCheckConversation(conv.peerEmail, convIdx, e.shiftKey);
                          }}
                          title="勾选会话（按住 Shift 可连续多选）"
                          className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-slate-300 text-blue-600"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSelectConversation(conv)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <div className="relative shrink-0">
                            <div
                              className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white"
                              style={{ backgroundColor: conv.avatarColor }}
                            >
                              {conv.displayName.slice(0, 1).toUpperCase()}
                            </div>
                            {conv.unreadCount > 0 && (
                              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[9.5px] font-bold text-white ring-2 ring-white dark:ring-slate-900">
                                {conv.unreadCount}
                              </span>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`flex items-center gap-1 truncate text-xs ${
                                  conv.unreadCount > 0
                                    ? "font-bold text-slate-950 dark:text-white"
                                    : "font-semibold text-slate-800 dark:text-slate-200"
                                }`}
                              >
                                {conv.isPinned && (
                                  <Pin className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
                                )}
                                <span className="truncate">{conv.displayName}</span>
                              </span>
                              <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                                {formatSmartDate(conv.lastMessage.dateIso)}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between gap-2">
                              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                                {isOutgoingMessage(conv.lastMessage, accountMap) ? "我：" : ""}
                                {conv.lastMessage.subject || conv.lastMessage.snippet}
                              </p>
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                {conv.messages.length}
                              </span>
                            </div>
                          </div>
                        </button>
                      </div>
                    );
                  })
                )
              ) : visibleMessages.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-xs text-slate-400">
                  <span>
                    {filterMode !== "all" && messages.length > 0
                      ? `当前「${filterMode === "unread" ? "未读" : "附件"}」筛选下暂无邮件（本文件夹共 ${messages.length} 封）`
                      : "当前视图暂无邮件"}
                  </span>
                  {filterMode !== "all" && messages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilterMode("all")}
                      className="rounded-md bg-blue-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
                    >
                      显示全部邮件
                    </button>
                  )}
                </div>
              ) : (
                visibleMessages.map((msg, msgIdx) => {
                  const active = msg.id === selectedMessageId;
                  const checked = checkedIds.has(msg.id);
                  const acc = accountMap.get(msg.accountId);
                  const pinned = pinnedIds.has(msg.id);
                  return (
                    <div
                      key={msg.id}
                      className={`group relative flex items-start gap-2.5 px-3.5 py-3 transition ${
                        checked
                          ? "bg-blue-50/70 dark:bg-blue-950/30"
                          : active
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
                        checked={checked}
                        onChange={() => {}}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCheck(msg.id, msgIdx, e.shiftKey);
                        }}
                        title="勾选邮件（按住 Shift 可连续多选）"
                        className="mt-1 h-3.5 w-3.5 cursor-pointer rounded border-slate-300 text-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSelectMessage(msg)}
                        className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`flex items-center gap-1 truncate text-xs ${
                              msg.isRead
                                ? "font-medium text-slate-700 dark:text-slate-300"
                                : "font-bold text-slate-950 dark:text-white"
                            }`}
                          >
                            {pinned && <Pin className="h-3 w-3 shrink-0 text-blue-600" />}
                            {msg.fromName}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-slate-400">
                            {formatSmartDate(msg.dateIso)}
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
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(msg);
                        }}
                        title="删除邮件（同步删除服务器与邮箱账号数据）"
                        className="mt-0.5 shrink-0 rounded p-1 text-slate-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
              {viewMode === "list" && !searchQuery.trim() && visibleMessages.length > 0 && (
                <div className="flex items-center justify-center py-3 text-[11px] text-slate-400">
                  {loadingMoreMessages ? (
                    <span className="inline-flex items-center gap-1.5">
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      正在懒加载更多邮件...
                    </span>
                  ) : hasMoreMessages ? (
                    <button
                      type="button"
                      onClick={() => void loadMoreMessages()}
                      className="rounded-md border border-slate-200 px-3 py-1 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      加载更多邮件（已加载 {messages.length}
                      {serverTotalCount !== null ? ` / ${serverTotalCount}` : ""}）
                    </button>
                  ) : (
                    <span>已加载全部 {messages.length} 封邮件</span>
                  )}
                </div>
              )}
              {viewMode === "chat" && contactConversations.length > 0 && (
                <div className="flex items-center justify-center py-3 text-[11px] text-slate-400">
                  {loadingMoreChat ? (
                    <span className="inline-flex items-center gap-1.5">
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      正在加载更早会话...
                    </span>
                  ) : chatHasMore ? (
                    <button
                      type="button"
                      onClick={() => void loadMoreChatMessages()}
                      className="rounded-md border border-slate-200 px-3 py-1 text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      加载更早会话
                    </button>
                  ) : (
                    <span>已加载全部会话</span>
                  )}
                </div>
              )}
            </div>
          </section>

          {splitLayout === "right" && (
            <div
              onMouseDown={() => {
                draggingRef.current = true;
              }}
              title="拖拽调整列表宽度"
              className="hidden w-1 shrink-0 cursor-col-resize bg-transparent transition hover:bg-blue-500/40 md:block"
            />
          )}

          <div
            className={`${
              mobilePane === "detail" ? "flex" : "hidden md:flex"
            } min-w-0 flex-1 overflow-hidden`}
          >
            {viewMode === "chat" ? (
              <ChatConversationPane
                conversation={activeConversation}
                accountMap={accountMap}
                onSendQuickReply={handleSend}
                onOpenFullCompose={(msg) => openCompose("reply", msg)}
                onMarkConversationRead={handleMarkConversationRead}
                onMarkConversationUnread={handleMarkConversationUnread}
                onRenameConversation={handleRenameConversation}
                onTogglePinConversation={handleTogglePinConversation}
                onToggleStar={(msg) => void handleToggleStar(msg)}
                onDeleteMessage={(msg) => void handleDelete(msg)}
                onDeleteConversation={(conv) => void handleDeleteConversation(conv)}
                onRequestBodies={handleRequestChatBodies}
                defaultPlainMode={chatDefaultPlain}
                defaultSendMode={chatSendMode}
                defaultRemoteImages={autoRemoteImages}
                darkMode={darkMode}
                fontSize={readingFontSize}
                onBack={() => setMobilePane("list")}
                onOpenVault={() => { setSettingsInitialTab("vault"); setShowAccountSettings(true); }}
                onOpenServerLogin={() => setShowServerLogin(true)}
              />
            ) : (
              <ReadingPane
                message={activeMessage}
                account={activeMessage ? accountMap.get(activeMessage.accountId) : undefined}
                isPinned={activeMessage ? pinnedIds.has(activeMessage.id) : false}
                onReply={(msg) => openCompose("reply", msg)}
                onReplyAll={(msg) => openCompose("reply_all", msg)}
                onForward={(msg) => openCompose("forward", msg)}
                onEditDraft={(msg) => openCompose("draft", msg)}
                onToggleStar={(msg) => void handleToggleStar(msg)}
                onToggleRead={(msg) => void handleToggleRead(msg)}
                onTogglePin={(msg) => void handleTogglePin(msg)}
                onSnooze={(msg, h) => void handleSnooze(msg, h)}
                onDelete={(msg) => void handleDelete(msg)}
                defaultRemoteImages={autoRemoteImages}
                darkMode={darkMode}
                fontSize={readingFontSize}
                snoozeHours={snoozeHours}
                onBack={() => setMobilePane("list")}
                onOpenVault={() => { setSettingsInitialTab("vault"); setShowAccountSettings(true); }}
                onOpenServerLogin={() => setShowServerLogin(true)}
              />
            )}
          </div>
        </div>
      </div>

      {/* 移动端底部导航栏 */}
      <nav className="flex shrink-0 items-center justify-around border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] pt-1 md:hidden dark:border-slate-800 dark:bg-slate-950">
        <button
          type="button"
          onClick={() => {
            setViewMode("list");
            setMobilePane("list");
          }}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-medium ${
            viewMode === "list"
              ? "text-blue-600 dark:text-blue-400"
              : "text-slate-500 dark:text-slate-400"
          }`}
        >
          <Inbox className="h-4 w-4" />
          <span>邮件</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setViewMode("chat");
            setMobilePane("list");
          }}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-medium ${
            viewMode === "chat"
              ? "text-blue-600 dark:text-blue-400"
              : "text-slate-500 dark:text-slate-400"
          }`}
        >
          <MessageSquare className="h-4 w-4" />
          <span>会话</span>
        </button>
        <button
          type="button"
          onClick={() => openCompose("new")}
          className="flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-medium text-blue-600 dark:text-blue-400"
        >
          <PenSquare className="h-4 w-4" />
          <span>写信</span>
        </button>
        <button
          type="button"
          onClick={() => setShowServerLogin(true)}
          className={`flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-medium ${
            offlineMode
              ? "text-amber-600 dark:text-amber-400"
              : remoteSession
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-slate-500 dark:text-slate-400"
          }`}
        >
          {offlineMode ? <WifiOff className="h-4 w-4" /> : <Cloud className="h-4 w-4" />}
          <span>{offlineMode ? "离线" : remoteSession ? "云端" : "连接"}</span>
        </button>
      </nav>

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
          mode={composeMode}
          targetMessage={composeTarget}
          onClose={() => setShowCompose(false)}
          onSend={handleSend}
          onDraftSaved={() => {
            if (folderRole === "drafts") {
              void loadMessages(selectedAccountId, folderRole, searchQuery);
            }
          }}
        />
      )}

      {showRules && <RulesModal onClose={() => setShowRules(false)} />}

      {showServerLogin && (
        <ServerLoginModal
          mandatory={mandatoryServerLogin}
          clientOnly={clientOnlyBuild}
          onClose={() => setShowServerLogin(false)}
          onAuthChanged={() => {
            const next = getRemoteSession();
            setRemoteSession(next);
            setOfflineMode(isOfflineMode());
            if (isOfflineReadOnlyMode()) {
              setMandatoryServerLogin(false);
              setShowServerLogin(false);
              void (async () => {
                const [pList, aList, pinPref, pollPref] = await Promise.all([
                  mailApi.listProviders().catch(() => []),
                  mailApi.listAccounts().catch(() => []),
                  mailApi.getAppPref("app_lock_pin").catch(() => null),
                  mailApi.getAppPref("poll_minutes").catch(() => null),
                ]);
                setProviders(pList);
                setAccounts(aList);
                if (pinPref) {
                  setSavedPin(pinPref);
                  setLocked(true);
                }
                if (pollPref) setPollMinutes(Number(pollPref) || 0);
                await loadMessages(null, "inbox", "").catch(() => {});
                await refreshOutbox();
              })();
              return;
            }
            if (next) {
              setMandatoryServerLogin(false);
              window.location.reload();
              return;
            }
            // 已退出登录
            setAccounts([]);
            setMessages([]);
            setChatMessages([]);
            setSelectedMessageId(null);
            if (clientOnlyBuild || !isTauriDesktop()) {
              setMandatoryServerLogin(true);
              setShowServerLogin(true);
            } else {
              window.location.reload();
            }
          }}
        />
      )}

      {confirmDialog && (
        <ConfirmDialog
          options={confirmDialog.options}
          onCancel={() => setConfirmDialog(null)}
          onConfirm={(val) => {
            const fn = confirmDialog.onConfirm;
            setConfirmDialog(null);
            void fn(val);
          }}
        />
      )}

      {showAccountSettings && (
        <AccountSettingsModal
          accounts={accounts}
          providers={providers}
          initialShowAddAccount={settingsStartWithAdd}
          initialTab={settingsInitialTab}
          onSubmitNewAccount={handleAddAccount}
          onBackupAccountMbox={handleExportAccountMbox}
          settings={{
            darkMode,
            themeSkin,
            viewMode,
            splitLayout,
            autoRemoteImages,
            chatDefaultPlain,
            chatSendMode,
            readingFontSize,
            desktopNotify,
            snoozeHours,
          }}
          onUpdateSettings={handleUpdateSettings}
          onLockNow={() => {
            if (savedPin) setLocked(true);
          }}
          onOpenRules={() => setShowRules(true)}
          onOpenServerLogin={() => setShowServerLogin(true)}
          onClose={() => {
            setShowAccountSettings(false);
            setSettingsStartWithAdd(false);
            setSettingsInitialTab("accounts");
          }}
          onAddAccount={() => setShowAddAccount(true)}
          onDeleteAccount={handleDeleteAccount}
          onSecretUpdated={handleSecretUpdated}
          onAccountUpdated={(updated) => {
            setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            setStatusBanner(`已更新发件人信息：${updated.displayName} <${updated.email}>`);
          }}
          onPollIntervalChanged={setPollMinutes}
        />
      )}

      {convContextMenu && (
        <div
          style={{ left: `${convContextMenu.x}px`, top: `${convContextMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="animate-menu-enter fixed z-[80] w-44 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          <button
            type="button"
            onClick={() => {
              const target = convContextMenu.conv;
              setConvContextMenu(null);
              void handleTogglePinConversation(target.peerEmail);
            }}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-blue-300"
          >
            <Pin className={`h-3.5 w-3.5 shrink-0 ${convContextMenu.conv.isPinned ? "text-blue-600 dark:text-blue-400" : "text-slate-400"}`} />
            <span>{convContextMenu.conv.isPinned ? "取消置顶会话" : "置顶会话"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = convContextMenu.conv;
              setConvContextMenu(null);
              setConfirmDialog({
                options: {
                  title: "修改会话标题",
                  description: `留空并保存可恢复默认名称「${target.defaultName}」`,
                  confirmText: "保存",
                  inputMode: {
                    defaultValue: target.customTitle ?? target.displayName,
                    placeholder: target.defaultName,
                    allowEmpty: true,
                  },
                },
                onConfirm: (val) => handleRenameConversation(target.peerEmail, val ?? ""),
              });
            }}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-blue-300"
          >
            <Pencil className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>修改会话标题</span>
          </button>
          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
          <button
            type="button"
            onClick={() => {
              const target = convContextMenu.conv;
              setConvContextMenu(null);
              void handleDeleteConversation(target);
            }}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>删除整个会话</span>
          </button>
        </div>
      )}

      <GlobalActivityBar />
    </div>
  );
}
