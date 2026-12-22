export interface ActiveTask {
  id: number;
  label: string;
  startedAt: number;
}

type Listener = (tasks: ActiveTask[]) => void;

const STALE_TASK_MS = 120_000;
let nextTaskId = 1;
let activeTasks: ActiveTask[] = [];
const listeners = new Set<Listener>();

function pruneStale() {
  const now = Date.now();
  const before = activeTasks.length;
  activeTasks = activeTasks.filter((t) => now - t.startedAt < STALE_TASK_MS);
  return activeTasks.length !== before;
}

function emit() {
  pruneStale();
  const snapshot = activeTasks.slice();
  listeners.forEach((fn) => fn(snapshot));
}

export function beginActivity(label: string): () => void {
  const id = nextTaskId++;
  activeTasks.push({ id, label, startedAt: Date.now() });
  emit();
  let ended = false;
  const fallbackTimer =
    typeof window !== "undefined"
      ? window.setTimeout(() => {
          if (!ended) {
            ended = true;
            activeTasks = activeTasks.filter((t) => t.id !== id);
            emit();
          }
        }, STALE_TASK_MS)
      : null;

  return () => {
    if (ended) return;
    ended = true;
    if (fallbackTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(fallbackTimer);
    }
    activeTasks = activeTasks.filter((t) => t.id !== id);
    emit();
  };
}

export function subscribeActivity(listener: Listener): () => void {
  listeners.add(listener);
  pruneStale();
  listener(activeTasks.slice());
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 仅对用户主动触发且可能耗时的服务端任务返回中文提示文案；
 * 常规列表拉取、正文补全、后台轮询、单封已读/星标/置顶、配置同步等均静默返回 null，
 * 避免顶部进度条频繁或常驻滚动。
 */
export function inferActivityLabel(path: string, method = "GET"): string | null {
  const upper = method.toUpperCase();
  const clean = path.split("?")[0];

  if (clean === "/messages/batch-delete") return "正在批量删除邮件...";
  if (clean === "/messages/batch-read") return "正在批量更新已读状态...";
  if (clean === "/messages/mark-all-read") return "正在标记全部已读...";
  if (clean === "/messages/search") return "正在搜索邮件...";
  if (/^\/messages\/[^/]+\/attachments\//.test(clean)) return "正在读取附件...";
  if (/^\/messages\/[^/]+$/.test(clean) && upper === "DELETE") return "正在删除邮件...";

  if (clean.includes("/sync-all")) return "正在全量同步历史邮件...";
  if (clean.includes("/sync-headers")) return "正在快速同步邮件头...";
  if (clean.includes("/sync")) return "正在同步邮箱...";

  if (clean === "/send") return "正在发送邮件...";
  if (clean === "/outbox/flush") return "正在发送待发队列...";
  if (clean === "/export/mbox") return "正在导出 .mbox 备份...";

  if (clean.startsWith("/attachments/saved")) {
    if (upper === "POST") return "正在保存附件到服务器...";
    if (upper === "DELETE") return "正在删除服务器附件...";
    if (clean.endsWith("/download")) return "正在下载附件...";
    return null;
  }

  if (clean === "/accounts" && upper === "POST") return "正在验证并接入邮箱账号...";
  if (clean.includes("/profile") && upper !== "GET") return "正在保存发件人信息...";
  if (clean.includes("/secret") && upper !== "GET") return "正在更新邮箱凭据...";
  if (clean.startsWith("/accounts/") && upper === "DELETE") return "正在移除邮箱账号...";

  return null;
}
