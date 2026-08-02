import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "裂隙 — 霓虹打砖块",
  description: "凿开入口，让能量球在金属腔室里引发连锁雪崩。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
