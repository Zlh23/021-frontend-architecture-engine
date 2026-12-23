"use client";

import { SelectMenu, type SelectMenuOption } from "@021/frontend-engine-ui/controls";
import styles from "./page.module.css";

export function SelectMenuExample({ options }: { options: SelectMenuOption[] }) {
  return <SelectMenu
    ariaLabel="布局示例"
    options={options}
    defaultValue="dashboard"
    menuWidth={260}
    menuMaxHeight={320}
    menuClassName={styles.menuExample}
    renderOption={(option, state) => <>
      <span className={styles.customOptionLabel}>{option.label}{state.selected ? " · 当前" : ""}</span>
      {option.description ? <small>{option.description}</small> : null}
    </>}
  />;
}
