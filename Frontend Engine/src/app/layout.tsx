import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "021 Frontend Architecture Engine",
  description: "提供可直接复用、又能按需扩展的前端组件与项目基础结构。",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
