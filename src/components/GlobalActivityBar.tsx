import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { subscribeActivity, type ActiveTask } from "../services/activityTracker";

/**
 * 全局非阻塞加载提示组件：
 * - 顶部贴边细进度条（跟随当前皮肤色流动动画）
 * - 右下角轻量胶囊提示当前正在处理的服务端任务文案（超过 400ms 才显示，避免快速请求闪烁）
 */
export const GlobalActivityBar: React.FC = () => {
  const [tasks, setTasks] = useState<ActiveTask[]>([]);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let showTimer: number | null = null;
    const unsub = subscribeActivity((next) => {
      setTasks(next);
      if (next.length > 0) {
        if (showTimer === null) {
          showTimer = window.setTimeout(() => {
            showTimer = null;
            setVisible(true);
          }, 400);
        }
      } else {
        if (showTimer !== null) {
          window.clearTimeout(showTimer);
          showTimer = null;
        }
        setVisible(false);
      }
    });
    return () => {
      if (showTimer !== null) window.clearTimeout(showTimer);
      unsub();
    };
  }, []);

  if (!visible || tasks.length === 0) return null;

  const current = tasks[tasks.length - 1];
  const extraCount = tasks.length - 1;

  return (
    <>
      {/* 顶部流动细进度条 */}
      <div className="pointer-events-none fixed left-0 right-0 top-0 z-[90] h-[2px] overflow-hidden bg-blue-500/15">
        <div className="skin-loading-bar h-full w-1/3 rounded-full bg-blue-600 dark:bg-blue-400" />
      </div>

      {/* 右下角轻量任务状态胶囊 */}
      <div className="animate-toast-enter pointer-events-none fixed bottom-4 right-4 z-[90] flex items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 px-3.5 py-2 text-xs font-medium text-slate-700 shadow-lg backdrop-blur-md dark:border-slate-700/90 dark:bg-slate-900/95 dark:text-slate-200">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
        <span className="max-w-[220px] truncate">{current.label}</span>
        {extraCount > 0 && (
          <span className="rounded-full bg-blue-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
            +{extraCount}
          </span>
        )}
      </div>
    </>
  );
};
