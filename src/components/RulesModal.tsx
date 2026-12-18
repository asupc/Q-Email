import React, { useEffect, useState } from "react";
import { Filter, Plus, Trash2, X } from "lucide-react";
import { mailApi } from "../services/tauriBridge";
import type { MailRule, RuleAction, RuleField } from "../types/mail";

interface RulesModalProps {
  onClose: () => void;
}

const FIELD_LABEL: Record<RuleField, string> = {
  from: "发件人",
  subject: "主题",
  body: "正文",
};

const ACTION_LABEL: Record<RuleAction, string> = {
  mark_read: "自动标为已读",
  star: "自动加星标",
  move_trash: "自动移入回收站",
};

export const RulesModal: React.FC<RulesModalProps> = ({ onClose }) => {
  const [rules, setRules] = useState<MailRule[]>([]);
  const [name, setName] = useState("");
  const [matchField, setMatchField] = useState<RuleField>("from");
  const [contains, setContains] = useState("");
  const [action, setAction] = useState<RuleAction>("mark_read");

  useEffect(() => {
    void mailApi.listRules().then(setRules);
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contains.trim()) return;
    const created = await mailApi.addRule({
      name: name.trim() || `${FIELD_LABEL[matchField]}包含 ${contains.trim()}`,
      matchField,
      contains: contains.trim(),
      action,
    });
    setRules((prev) => [...prev, created]);
    setName("");
    setContains("");
  };

  const handleToggle = async (id: string) => {
    const next = await mailApi.toggleRule(id);
    setRules((prev) =>
      prev.map((r) => (r.id === id ? { ...r, enabled: next } : r))
    );
  };

  const handleDelete = async (id: string) => {
    await mailApi.deleteRule(id);
    setRules((prev) => prev.filter((r) => r.id !== id));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              本地自动过滤规则
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <form
            onSubmit={handleAdd}
            className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/50"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="规则名称（可选）"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="text"
                required
                value={contains}
                onChange={(e) => setContains(e.target.value)}
                placeholder="包含关键词（如 noreply@ 或 紧急）"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center gap-2.5">
              <select
                value={matchField}
                onChange={(e) => setMatchField(e.target.value as RuleField)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="from">匹配发件人</option>
                <option value="subject">匹配主题</option>
                <option value="body">匹配正文</option>
              </select>
              <select
                value={action}
                onChange={(e) => setAction(e.target.value as RuleAction)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="mark_read">自动标为已读</option>
                <option value="star">自动加星标</option>
                <option value="move_trash">自动移入回收站</option>
              </select>
              <button
                type="submit"
                className="ml-auto inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                新增规则
              </button>
            </div>
          </form>

          <div className="max-h-64 space-y-2 overflow-y-auto">
            {rules.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">
                暂无本地过滤规则，新邮件同步时将自动执行已启用规则
              </p>
            ) : (
              rules.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs dark:border-slate-800"
                >
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {r.name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      当{FIELD_LABEL[r.matchField]}包含{" "}
                      <code className="rounded bg-slate-100 px-1 py-0.5 dark:bg-slate-800">
                        {r.contains}
                      </code>{" "}
                      → {ACTION_LABEL[r.action]}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggle(r.id)}
                      className={`rounded px-2 py-1 text-[11px] font-medium ${
                        r.enabled
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800"
                      }`}
                    >
                      {r.enabled ? "已启用" : "已停用"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(r.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
