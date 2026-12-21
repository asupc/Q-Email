import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { ChevronDown, ChevronUp, Sun, Moon } from "lucide-react";

interface EmailHtmlFrameProps {
  html: string;
  darkMode: boolean;
  allowRemoteImages?: boolean;
  fontSize?: "sm" | "md" | "lg";
  /** 可选：在会话气泡等紧凑区域中默认折叠超长邮件的高度上限（px） */
  maxCollapsedHeight?: number;
  /** 可选：显示右上角原色/深色切换小按钮（默认 true） */
  showThemeToggle?: boolean;
  /** 可选：外层圆角与内边距风格 */
  compact?: boolean;
}

const FONT_PX_MAP: Record<"sm" | "md" | "lg", number> = {
  sm: 13,
  md: 14.5,
  lg: 16,
};

export const EmailHtmlFrame: React.FC<EmailHtmlFrameProps> = ({
  html,
  darkMode,
  allowRemoteImages = true,
  fontSize = "md",
  maxCollapsedHeight,
  showThemeToggle = true,
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [contentHeight, setContentHeight] = useState<number>(compact ? 120 : 240);
  const [expanded, setExpanded] = useState(false);
  const [forceLight, setForceLight] = useState(false);
  const [shouldRenderFrame, setShouldRenderFrame] = useState<boolean>(!compact);

  useEffect(() => {
    setExpanded(false);
  }, [html]);

  // 紧凑模式（如长会话流）使用 IntersectionObserver 懒挂载 iframe，避免同时渲染数十个沙箱卡顿
  useEffect(() => {
    if (!compact || shouldRenderFrame) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setShouldRenderFrame(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShouldRenderFrame(true);
          io.disconnect();
        }
      },
      { rootMargin: "320px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [compact, shouldRenderFrame]);

  const effectiveDark = darkMode && !forceLight;

  const sanitizedBody = useMemo(() => {
    if (!shouldRenderFrame) return "";
    const clean = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "script",
        "iframe",
        "object",
        "embed",
        "form",
        "input",
        "meta",
        "base",
        "link",
      ],
      FORBID_ATTR: [
        "onerror",
        "onload",
        "onclick",
        "onmouseover",
        "onfocus",
        "onblur",
      ],
    });
    if (allowRemoteImages) return clean;
    const badgeBg = effectiveDark ? "#1e293b" : "#f8fafc";
    const badgeBorder = effectiveDark ? "#475569" : "#94a3b8";
    const badgeColor = effectiveDark ? "#94a3b8" : "#475569";
    return clean.replace(
      /<img\b[^>]*\bsrc=["']https?:\/\/[^"']+["'][^>]*>/gi,
      `<span style="display:inline-block;padding:2px 8px;border:1px dashed ${badgeBorder};background:${badgeBg};color:${badgeColor};border-radius:4px;font-size:12px;">[已拦截外部图片]</span>`
    );
  }, [html, allowRemoteImages, effectiveDark, shouldRenderFrame]);

  const srcDoc = useMemo(() => {
    if (!shouldRenderFrame) return "";
    const baseFontPx = FONT_PX_MAP[fontSize] ?? 14.5;
    const pad = compact ? "10px 12px" : "6px 4px";
    const darkCss = effectiveDark
      ? `
        :root { color-scheme: dark; }
        html, body {
          background-color: #0f172a !important;
          color: #e2e8f0 !important;
        }
        table, tbody, thead, tfoot, tr, td, th,
        div, section, article, main, header, footer, aside, nav,
        p, span, li, ul, ol, dd, dt, dl, font, label, small, strong, b, em, i,
        h1, h2, h3, h4, h5, h6, center {
          background-color: transparent !important;
          color: #e2e8f0 !important;
          border-color: #334155 !important;
        }
        [bgcolor] {
          background-color: transparent !important;
        }
        a {
          color: #60a5fa !important;
        }
        a[style*="background"] {
          color: #ffffff !important;
        }
        hr {
          border-color: #334155 !important;
          opacity: 0.65;
        }
        blockquote {
          border-left: 3px solid #475569 !important;
          padding-left: 10px !important;
          color: #94a3b8 !important;
        }
        pre, code {
          background-color: #1e293b !important;
          color: #e2e8f0 !important;
          border-radius: 4px;
        }
      `
      : `
        :root { color-scheme: light; }
        html, body {
          background-color: #ffffff !important;
          color: #1e293b !important;
        }
        a {
          color: #2563eb;
        }
      `;

    // 将隔离与深色适配样式放在 body 末尾，确保优先级高于邮件正文内自带的 <style>
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<base target="_blank" />
</head>
<body>${sanitizedBody}
<style>
  *, *::before, *::after {
    box-sizing: border-box;
  }
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    height: auto !important;
    min-height: 0 !important;
    overflow-x: auto !important;
    overflow-y: hidden !important;
    word-wrap: break-word;
    overflow-wrap: break-word;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    font-size: ${baseFontPx}px;
    line-height: 1.6;
  }
  body {
    padding: ${pad} !important;
  }
  img, video, svg {
    max-width: 100% !important;
    height: auto !important;
  }
  table {
    max-width: 100% !important;
    border-collapse: collapse;
  }
  [style*="position: fixed"], [style*="position:fixed"] {
    position: static !important;
  }
  pre {
    white-space: pre-wrap;
    overflow-x: auto;
  }
  ::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  ::-webkit-scrollbar-thumb {
    background: rgba(100, 116, 139, 0.35);
    border-radius: 9999px;
  }
  ${darkCss}
</style>
</body>
</html>`;
  }, [sanitizedBody, effectiveDark, fontSize, compact, shouldRenderFrame]);

  const MAX_IFRAME_HEIGHT = 16000;
  const resizeAdjustCountRef = useRef<number>(0);

  const measureHeight = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc || !doc.body) return;
      const rectHeight = Math.ceil(doc.body.getBoundingClientRect().height);
      const rawNext = Math.max(rectHeight, doc.body.scrollHeight, 48);
      const next = Math.min(rawNext, MAX_IFRAME_HEIGHT);
      setContentHeight((prev) => {
        if (Math.abs(prev - next) <= 2) return prev;
        // 防止包含 height:100vh / min-height:100% 的邮件触发 ResizeObserver 无限增高循环
        if (next > prev) {
          resizeAdjustCountRef.current += 1;
          if (resizeAdjustCountRef.current > 12) {
            return prev;
          }
        }
        return next;
      });
    } catch {
      // 忽略卸载中的访问异常
    }
  }, []);

  useEffect(() => {
    resizeAdjustCountRef.current = 0;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let observer: ResizeObserver | null = null;
    let rafId: number | null = null;
    const cleanupImgListeners: Array<() => void> = [];

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureHeight();
      });
    };

    const bindObservers = () => {
      measureHeight();
      try {
        const doc = iframe.contentDocument;
        if (!doc || !doc.body) return;
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => {
            if (resizeAdjustCountRef.current > 12) {
              observer?.disconnect();
              return;
            }
            scheduleMeasure();
          });
          observer.observe(doc.body);
        }
        const imgs = Array.from(doc.querySelectorAll("img"));
        for (const img of imgs) {
          if (!img.complete) {
            const onDone = () => scheduleMeasure();
            img.addEventListener("load", onDone, { once: true });
            img.addEventListener("error", onDone, { once: true });
            cleanupImgListeners.push(() => {
              img.removeEventListener("load", onDone);
              img.removeEventListener("error", onDone);
            });
          }
        }
      } catch {
        // ignore
      }
    };

    iframe.addEventListener("load", bindObservers);
    const fallbackTimer = window.setTimeout(measureHeight, 250);
    return () => {
      iframe.removeEventListener("load", bindObservers);
      window.clearTimeout(fallbackTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      cleanupImgListeners.forEach((fn) => fn());
    };
  }, [srcDoc, measureHeight]);

  const isCollapsed =
    typeof maxCollapsedHeight === "number" &&
    !expanded &&
    contentHeight > maxCollapsedHeight;

  const displayHeight = isCollapsed ? maxCollapsedHeight : contentHeight;

  return (
    <div
      ref={containerRef}
      className={`relative w-full overflow-hidden rounded-lg border transition-colors ${
        effectiveDark
          ? "border-slate-700/80 bg-slate-900"
          : "border-slate-200 bg-white"
      }`}
    >
      {showThemeToggle && darkMode && (
        <div className="flex items-center justify-end border-b border-slate-200/70 bg-slate-50/70 px-2.5 py-1 dark:border-slate-800 dark:bg-slate-950/60">
          <button
            type="button"
            onClick={() => setForceLight((v) => !v)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            title={forceLight ? "切换为深色适配显示" : "切换为邮件原始亮色背景"}
          >
            {forceLight ? (
              <>
                <Moon className="h-3 w-3" />
                深色适配
              </>
            ) : (
              <>
                <Sun className="h-3 w-3" />
                查看原色
              </>
            )}
          </button>
        </div>
      )}

      <div
        className="relative w-full overflow-hidden"
        style={{ height: `${displayHeight}px` }}
      >
        {shouldRenderFrame ? (
          <iframe
            ref={iframeRef}
            title="邮件 HTML 正文"
            srcDoc={srcDoc}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            className="block w-full border-0"
            style={{ height: `${contentHeight}px` }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-slate-400 dark:text-slate-500">
            滚动至此处自动渲染邮件正文...
          </div>
        )}

        {isCollapsed && (
          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 h-16 ${
              effectiveDark
                ? "bg-gradient-to-t from-slate-900 via-slate-900/80 to-transparent"
                : "bg-gradient-to-t from-white via-white/80 to-transparent"
            }`}
          />
        )}
      </div>

      {typeof maxCollapsedHeight === "number" &&
        contentHeight > maxCollapsedHeight && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className={`flex w-full items-center justify-center gap-1 border-t py-1.5 text-[11px] font-medium transition ${
              effectiveDark
                ? "border-slate-800 bg-slate-900 text-blue-400 hover:bg-slate-800/80"
                : "border-slate-200 bg-slate-50 text-blue-600 hover:bg-slate-100"
            }`}
          >
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                收起长邮件
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                展开完整邮件
              </>
            )}
          </button>
        )}
    </div>
  );
};
