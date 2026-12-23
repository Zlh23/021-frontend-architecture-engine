"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./capabilityNavigation.module.css";

export function CapabilityNavigation() {
  const pathname = usePathname();
  const active = pathname === "/style-showcase" || pathname === "/";
  return <nav className={styles.nav} aria-label="021 API 导航">
    <Link className={styles.brand} href="/style-showcase" aria-label="021 API 目录"><span>021</span><small>前端 API</small></Link>
    <div className={styles.links}>
      <Link href="/style-showcase" aria-current={active ? "page" : undefined} className={active ? styles.overview : undefined}>API 目录</Link>
    </div>
  </nav>;
}
