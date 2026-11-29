import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    // 👇 여기가 제일 중요합니다! Tailwind가 감시할 폴더들입니다.
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}", // 👈 이 줄이 없어서 스타일이 안 먹혔던 겁니다!
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        accent: "var(--color-accent)",
        "accent-glow": "var(--color-accent-glow)",
        "accent-dim": "var(--color-accent-dim)",
        "bg-base": "var(--color-bg-base)",
        "bg-surface": "var(--color-bg-surface)",
        "bg-elevated": "var(--color-bg-elevated)",
        "bg-hover": "var(--color-bg-hover)",
        "border-default": "var(--color-border)",
        "border-subtle": "var(--color-border-subtle)",
        "text-primary": "var(--color-text-primary)",
        "text-secondary": "var(--color-text-secondary)",
        "text-muted": "var(--color-text-muted)",
        "text-auxiliary": "rgba(255, 255, 255, 0.65)",
        // 상자깡·무기 화면이 쓰는 중간 단계 색. 정의가 없으면 테두리가 글자색(흰색)으로 그려진다.
        slate: { 350: "#b0bccc", 850: "#172033" },
        pink: { 850: "#901848" },
        indigo: { 850: "#342f92" },
      },
      backgroundImage: {
        "gradient-radial": "radial-gradient(var(--tw-gradient-stops))",
        "gradient-conic":
          "conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))",
      },
    },
  },
  plugins: [],
};
export default config;