import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./ActionButton.module.css";

export type ActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { children: ReactNode; variant?: "primary" | "secondary" };

export function ActionButton({ children, variant = "secondary", className = "", type = "button", ...props }: ActionButtonProps) {
  return <button {...props} type={type} className={`${styles.button} ${variant === "primary" ? styles.primary : ""} ${className}`.trim()}>{children}</button>;
}
