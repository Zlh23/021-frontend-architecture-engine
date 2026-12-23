import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { CapabilityNavigation } from "./CapabilityNavigation";

export const metadata: Metadata = {
  title: "021 Frontend Architecture Engine",
  description: "提供可直接复用、又能按需扩展的前端组件与项目基础结构。",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body><CapabilityNavigation />{children}</body>
    </html>
  );
}
