export type ThemeSkinId =
  | "ocean"
  | "violet"
  | "emerald"
  | "rose"
  | "amber"
  | "graphite";

export interface ThemeSkinOption {
  id: ThemeSkinId;
  name: string;
  desc: string;
  swatchFrom: string;
  swatchTo: string;
  accentHex: string;
}

export const THEME_SKINS: ThemeSkinOption[] = [
  {
    id: "ocean",
    name: "晴空蓝",
    desc: "经典通透商务蓝",
    swatchFrom: "#3B82F6",
    swatchTo: "#1D4ED8",
    accentHex: "#2563EB",
  },
  {
    id: "violet",
    name: "星云紫",
    desc: "现代优雅极客紫",
    swatchFrom: "#8B5CF6",
    swatchTo: "#6D28D9",
    accentHex: "#7C3AED",
  },
  {
    id: "emerald",
    name: "森系翠绿",
    desc: "护眼清新翡翠绿",
    swatchFrom: "#10B981",
    swatchTo: "#047857",
    accentHex: "#059669",
  },
  {
    id: "rose",
    name: "绯樱玫瑰",
    desc: "柔和明快绯红调",
    swatchFrom: "#F43F5E",
    swatchTo: "#BE123C",
    accentHex: "#E11D48",
  },
  {
    id: "amber",
    name: "暖阳琥珀",
    desc: "温润质感暖金调",
    swatchFrom: "#F59E0B",
    swatchTo: "#B45309",
    accentHex: "#D97706",
  },
  {
    id: "graphite",
    name: "极简石墨",
    desc: "低干扰高定冷灰",
    swatchFrom: "#52525B",
    swatchTo: "#18181B",
    accentHex: "#3F3F46",
  },
];

const STORAGE_KEY = "q-email-theme-skin";

export function isValidThemeSkin(val: string | null | undefined): val is ThemeSkinId {
  return THEME_SKINS.some((s) => s.id === val);
}

export function loadSavedThemeSkin(): ThemeSkinId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (isValidThemeSkin(raw)) return raw;
  } catch {
    // ignore
  }
  return "ocean";
}

export function applyThemeSkin(skin: ThemeSkinId): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.skin = skin;
  }
  try {
    localStorage.setItem(STORAGE_KEY, skin);
  } catch {
    // ignore
  }
}
