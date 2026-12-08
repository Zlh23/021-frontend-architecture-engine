export const FREE_PORT_VERTICAL_PITCH: number;
export const FREE_PORT_NODE_LABEL_FONT_SIZE: number;
export const FREE_PORT_NODE_BADGE_FONT_SIZE: number;
export const FREE_PORT_NODE_BADGE_LAYOUT_GAP: number;
export const FREE_PORT_NODE_BADGE_MIN_DIAMETER: number;
export const FREE_PORT_OUTPUT_LABEL_FONT_SIZE: number;
export const FREE_PORT_NODE_BASE_HEIGHT: number;
export const DEFAULT_FREE_PORT_SPACING: number;

export function measureFreePortTextWidth(text: string, fontSize: number): number;
export function freePortNodeBadgeDiameter(outputPortCount: number): number;
export function measureFreePortNodeSize(
  title: string,
  outputPortLabels: readonly string[],
  inputPortCount?: number,
  spacing?: number,
): { width: number; height: number };
