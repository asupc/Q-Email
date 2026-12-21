export interface ActiveTask {
  id: number;
  label: string;
  startedAt: number;
}

type Listener = (tasks: ActiveTask[]) => void;

let nextTaskId = 1;
let activeTasks: ActiveTask[] = [];
const listeners = new Set<Listener>();

function emit() {
  const snapshot = activeTasks.slice();
  listeners.forEach((fn) => fn(snapshot));
}

export function beginActivity(label: string): () => void {
  const id = nextTaskId++;
  activeTasks.push({ id, label, startedAt: Date.now() });
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeTasks = activeTasks.filter((t) => t.id !== id);
    emit();
  };
}

export function subscribeActivity(listener: Listener): () => void {
  listeners.add(listener);
  listener(activeTasks.slice());
  return () => {
    listeners.delete(listener);
  };
}

/** 根据 API 路径和方法自动生成中文任务提示文案；静默后台查询返回 null，避免顶部进度条常驻 */
export function inferActivityLabel(path: string, method = "GET"): string | null {
  const upper = method.toUpperCase();
  const clean = path.split("?")[0];

  // 静默后台读取/元数据请求：不触发顶部跑马灯
  if (
    clean === "/messages/digest" ||
    clean === "/counts/unread" ||
    clean === "/unread-counts" ||
    clean === "/pins" ||
    clean === "/pinned" ||
    clean === "/outbox" ||
    clean === "/providers" ||
    clean === "/contacts"
  ) {
    return null;
  }
  if (clean.startsWith("/prefs/")) return upper === "PUT" ? "正在同步设置..." : null;
  if (clean.startsWith("/rules")) return upper === "GET" ? null : "正在更新过滤规则...";
  if (clean === "/accounts") {
    return upper === "POST" ? "正在验证并接入邮箱账号..." : null;
  }

  if (clean === "/messages/batch-delete") return "正在批量删除邮件...";
  if (clean === "/messages/batch-read") return "正在更新已读状态...";
  if (clean === "/messages/mark-all-read") return "正在标记全部已读...";
  if (clean === "/messages/bodies") return "正在加载邮件正文...";
  if (clean === "/messages/search") return "正在搜索邮件...";
  if (clean === "/messages") return "正在加载邮件列表...";
  if (clean.startsWith("/threads/")) return "正在加载会话邮件...";
  if (/^\/messages\/[^/]+\/attachments\//.test(clean)) return "正在读取附件...";
  if (/^\/messages\/[^/]+\/read$/.test(clean)) return "正在更新已读状态...";
  if (/^\/messages\/[^/]+\/star$/.test(clean)) return "正在更新星标...";
  if (/^\/messages\/[^/]+\/pin$/.test(clean)) return "正在更新置顶...";
  if (/^\/messages\/[^/]+$/.test(clean)) {
    return upper === "DELETE" ? "正在删除邮件..." : "正在加载邮件正文...";
  }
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
    return "正在加载附件库...";
  }
  if (clean.includes("/profile")) return "正在保存发件人信息...";
  if (clean.includes("/secret")) return "正在更新邮箱凭据...";
  if (clean.startsWith("/accounts/") && upper === "DELETE") return "正在移除邮箱账号...";

  // 仅对未知写操作显示通用提示，避免未知后台 GET 导致进度条一直滚动
  return upper === "GET" ? null : "正在处理服务器请求...";
}
