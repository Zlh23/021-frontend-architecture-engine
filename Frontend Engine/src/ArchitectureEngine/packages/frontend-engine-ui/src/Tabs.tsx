"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "./Tabs.module.css";

export type TabsItem = { id: string; label: ReactNode; content: ReactNode; disabled?: boolean };

export type TabsProps = {
  items: TabsItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  ariaLabel: string;
  className?: string;
  listClassName?: string;
  tabClassName?: string;
  panelClassName?: string;
};

export function Tabs({ items, value, defaultValue, onValueChange, ariaLabel, className = "", listClassName = "", tabClassName = "", panelClassName = "" }: TabsProps) {
  const id = useId();
  const firstEnabled = items.find(item => !item.disabled)?.id ?? "";
  const [internalValue, setInternalValue] = useState(defaultValue ?? firstEnabled);
  const selected = value ?? internalValue;
  const active = items.some(item => item.id === selected && !item.disabled) ? selected : firstEnabled;
  const change = (next: string) => {
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const enabled = items.filter(item => !item.disabled);
    const currentIndex = enabled.findIndex(item => item.id === active);
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (currentIndex + 1) % enabled.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (currentIndex - 1 + enabled.length) % enabled.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = enabled.length - 1;
    else return;
    event.preventDefault();
    const next = enabled[nextIndex];
    change(next.id);
    document.getElementById(`${id}-tab-${next.id}`)?.focus();
  };

  return <div className={`${styles.root} ${className}`.trim()}>
    <div className={`${styles.list} ${listClassName}`.trim()} role="tablist" aria-label={ariaLabel}>
      {items.map(item => <button
        key={item.id}
        id={`${id}-tab-${item.id}`}
        className={`${styles.tab} ${item.id === active ? styles.selected : ""} ${tabClassName}`.trim()}
        type="button"
        role="tab"
        aria-selected={item.id === active}
        aria-controls={`${id}-panel-${item.id}`}
        tabIndex={item.id === active ? 0 : -1}
        disabled={item.disabled}
        data-state={item.id === active ? "active" : "inactive"}
        onClick={() => change(item.id)}
        onKeyDown={onKeyDown}
      >{item.label}</button>)}
    </div>
    {items.map(item => item.id === active ? <div key={item.id} id={`${id}-panel-${item.id}`} className={`${styles.panel} ${panelClassName}`.trim()} role="tabpanel" aria-labelledby={`${id}-tab-${item.id}`} tabIndex={0}>{item.content}</div> : null)}
  </div>;
}
