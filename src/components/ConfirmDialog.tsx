import React, { useEffect, useState } from "react";
import { AlertTriangle, HelpCircle, X } from "lucide-react";

export interface ConfirmDialogOptions {
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  /** 若提供，则弹出带输入框的自定义弹窗（替代 window.prompt） */
  inputMode?: {
    defaultValue: string;
    placeholder?: string;
    allowEmpty?: boolean;
  };
}

interface ConfirmDialogProps {
  options: ConfirmDialogOptions;
  onConfirm: (inputValue?: string) => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  options,
  onConfirm,
  onCancel,
}) => {
  const [inputValue, setInputValue] = useState(
    options.inputMode?.defaultValue ?? ""
  );

  useEffect(() => {
    setInputValue(options.inputMode?.defaultValue ?? "");
  }, [options]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  const danger = Boolean(options.danger);

  return (
    <div
      className="animate-backdrop-enter fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-[2px] dark:bg-black/70"
      onClick={onCancel}
    >
      <div
        className="animate-modal-enter w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              danger
                ? "bg-rose-100 text-rose-600 dark:bg-rose-950/70 dark:text-rose-400"
                : "bg-blue-100 text-blue-600 dark:bg-blue-950/70 dark:text-blue-400"
            }`}
          >
            {danger ? (
              <AlertTriangle className="h-5 w-5" />
            ) : (
              <HelpCircle className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {options.title}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {options.description}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (options.inputMode) {
              if (!options.inputMode.allowEmpty && !inputValue.trim()) return;
              onConfirm(inputValue);
            } else {
              onConfirm();
            }
          }}
        >
          {options.inputMode && (
            <input
              type="text"
              autoFocus
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={options.inputMode.placeholder}
              className="mt-4 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {options.cancelText ?? "取消"}
            </button>
            <button
              type="submit"
              className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white transition active:scale-[0.98] ${
                danger
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-blue-600 hover:bg-blue-700"
              }`}
            >
              {options.confirmText ?? (danger ? "确认删除" : "确定")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
