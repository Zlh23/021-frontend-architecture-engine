"use client";

import { SelectMenu, type SelectMenuOption } from "@021/frontend-engine-ui";
import styles from "./page.module.css";

export function SelectMenuExample({ options }: { options: SelectMenuOption[] }) {
  return <SelectMenu
    ariaLabel="Example layout"
    options={options}
    defaultValue="dashboard"
    menuWidth={260}
    menuMaxHeight={320}
    menuClassName={styles.menuExample}
    renderOption={(option, state) => <>
      <span className={styles.customOptionLabel}>{option.label}{state.selected ? " · Current" : ""}</span>
      {option.description ? <small>{option.description}</small> : null}
    </>}
  />;
}
