/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // 将主色阶映射到皮肤 CSS 变量，实现全站无死角实时换肤并完整保留透明度修饰符
        blue: {
          50: "rgb(var(--skin-50) / <alpha-value>)",
          100: "rgb(var(--skin-100) / <alpha-value>)",
          200: "rgb(var(--skin-200) / <alpha-value>)",
          300: "rgb(var(--skin-300) / <alpha-value>)",
          400: "rgb(var(--skin-400) / <alpha-value>)",
          500: "rgb(var(--skin-500) / <alpha-value>)",
          600: "rgb(var(--skin-600) / <alpha-value>)",
          700: "rgb(var(--skin-700) / <alpha-value>)",
          800: "rgb(var(--skin-800) / <alpha-value>)",
          900: "rgb(var(--skin-900) / <alpha-value>)",
          950: "rgb(var(--skin-950) / <alpha-value>)",
        },
      },
      fontFamily: {
        sans: [
          '"Segoe UI Variable"',
          '"Inter"',
          '"Segoe UI"',
          '"Microsoft YaHei UI"',
          "system-ui",
          "sans-serif",
        ],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', "monospace"],
      },
      boxShadow: {
        soft: "0 2px 12px -2px rgba(15, 23, 42, 0.06), 0 1px 3px rgba(15, 23, 42, 0.04)",
        glow: "0 4px 16px -4px rgb(var(--skin-600) / 0.35)",
      },
    },
  },
  plugins: [],
};
