"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./SelectMenu.module.css";

export type SelectMenuOption = { value: string; label: string; description?: string; disabled?: boolean };
export type SelectMenuOptionState = { selected: boolean; active: boolean; disabled: boolean };

export type SelectMenuProps = {
  options: SelectMenuOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  optionClassName?: string;
  menuWidth?: "trigger" | "content" | number;
  menuAlign?: "start" | "end";
  menuMaxHeight?: number;
  viewportPadding?: number;
  menuGap?: number;
  renderTriggerContent?: (state: { selectedOption?: SelectMenuOption; placeholder: string; open: boolean }) => ReactNode;
  renderOption?: (option: SelectMenuOption, state: SelectMenuOptionState) => ReactNode;
};

export function SelectMenu({ options, value, defaultValue, onValueChange, placeholder = "Select an option", ariaLabel, className = "", triggerClassName = "", menuClassName = "", optionClassName = "", menuWidth = "content", menuAlign = "start", menuMaxHeight = 320, viewportPadding = 12, menuGap = 5, renderTriggerContent, renderOption }: SelectMenuProps) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [internalValue, setInternalValue] = useState(defaultValue ?? "");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({});
  const selectedValue = value ?? internalValue;
  const selected = options.find(option => option.value === selectedValue);
  const enabledOptions = options.filter(option => !option.disabled);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const padding = Math.min(Math.max(0, viewportPadding), window.innerWidth / 2, window.innerHeight / 2);
      const gap = Math.max(0, menuGap);
      const availableWidth = Math.max(0, window.innerWidth - padding * 2);
      const preferredWidth = menuWidth === "trigger" ? rect.width : typeof menuWidth === "number" ? menuWidth : Math.max(rect.width, Math.min(420, availableWidth));
      const width = Math.min(availableWidth, Math.max(0, preferredWidth));
      const startLeft = rect.left;
      const endLeft = rect.right - width;
      const primaryLeft = menuAlign === "end" ? endLeft : startLeft;
      const alternateLeft = menuAlign === "end" ? startLeft : endLeft;
      const maxLeft = window.innerWidth - width - padding;
      const fits = (left: number) => left >= padding && left <= maxLeft;
      const left = fits(primaryLeft) ? primaryLeft : fits(alternateLeft) ? alternateLeft : Math.max(padding, Math.min(primaryLeft, maxLeft));
      const below = Math.max(0, window.innerHeight - rect.bottom - padding);
      const above = Math.max(0, rect.top - padding);
      const maxHeight = Math.min(Math.max(0, menuMaxHeight), Math.max(0, window.innerHeight - padding * 2), Math.max(below, above));
      const openUp = below < Math.min(180, maxHeight) && above > below;
      const top = Math.max(padding, Math.min(window.innerHeight - padding - maxHeight, openUp ? rect.top - maxHeight - gap : rect.bottom + gap));
      const customProperties: Record<string, string> = {};
      for (const source of [rootRef.current, menuRef.current]) {
        if (!source) continue;
        const computed = window.getComputedStyle(source);
        for (let index = 0; index < computed.length; index += 1) {
          const property = computed.item(index);
          if (property.startsWith("--fe-")) customProperties[property] = computed.getPropertyValue(property);
        }
      }
      setPosition({ left, top, width, maxHeight, ...customProperties } as CSSProperties);
    };
    place();
    const dismiss = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    optionRefs.current[activeIndex]?.focus();
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [activeIndex, menuAlign, menuGap, menuMaxHeight, menuWidth, open, viewportPadding]);

  const choose = (next: string) => {
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const selectedIndex = options.findIndex(option => option.value === selectedValue && !option.disabled);
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : options.findIndex(option => !option.disabled));
      setOpen(true);
    }
  };

  const onOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, option: SelectMenuOption) => {
    const current = options.findIndex(item => item.value === option.value);
    if (enabledOptions.length === 0) return;
    let next = current;
    let direction = 0;
    if (event.key === "ArrowDown") { next = (current + 1) % options.length; direction = 1; }
    else if (event.key === "ArrowUp") { next = (current - 1 + options.length) % options.length; direction = -1; }
    else if (event.key === "Home") { next = 0; direction = 1; }
    else if (event.key === "End") { next = options.length - 1; direction = -1; }
    else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(option.value); return; }
    else if (event.key === "Escape") { event.preventDefault(); setOpen(false); triggerRef.current?.focus(); return; }
    else return;
    event.preventDefault();
    for (let count = 0; options[next]?.disabled && count < options.length; count += 1) next = (next + direction + options.length) % options.length;
    setActiveIndex(next);
    optionRefs.current[next]?.focus();
  };

  return <div ref={rootRef} className={`${styles.root} ${className}`.trim()}>
    <button ref={triggerRef} className={`${styles.trigger} ${triggerClassName}`.trim()} type="button" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}-listbox`} onClick={() => setOpen(current => !current)} onKeyDown={onTriggerKeyDown}>
      <span>{renderTriggerContent ? renderTriggerContent({ selectedOption: selected, placeholder, open }) : selected?.label ?? placeholder}</span><span className={styles.chevron} aria-hidden="true">▾</span>
    </button>
    {open && typeof document !== "undefined" ? createPortal(<div ref={menuRef} id={`${id}-listbox`} className={`${styles.menu} ${menuClassName}`.trim()} role="listbox" aria-label={ariaLabel} style={position}>
      {options.map((option, index) => <button
        key={option.value}
        ref={node => { optionRefs.current[index] = node; }}
        className={`${styles.option} ${optionClassName}`.trim()}
        type="button"
        role="option"
        aria-selected={option.value === selectedValue}
        aria-disabled={option.disabled || undefined}
        disabled={option.disabled}
        tabIndex={index === activeIndex ? 0 : -1}
        onClick={() => choose(option.value)}
        onKeyDown={event => onOptionKeyDown(event, option)}
      >
        {renderOption ? renderOption(option, { selected: option.value === selectedValue, active: index === activeIndex, disabled: Boolean(option.disabled) }) : <><span className={styles.optionLabel}>{option.label}</span>
          {option.description ? <span className={styles.optionDescription}>{option.description}</span> : null}</>}
      </button>)}
    </div>, document.body) : null}
  </div>;
}
