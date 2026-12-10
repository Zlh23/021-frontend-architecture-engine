// Shared by the browser graph adapter and the Node.js example precomputer.
export const FREE_PORT_VERTICAL_PITCH = 22;
export const FREE_PORT_NODE_LABEL_FONT_SIZE = 14;
export const FREE_PORT_NODE_BADGE_FONT_SIZE = 9;
export const FREE_PORT_NODE_BADGE_LAYOUT_GAP = 5;
export const FREE_PORT_NODE_BADGE_MIN_DIAMETER = 16;
export const FREE_PORT_OUTPUT_LABEL_FONT_SIZE = 11.5;
export const FREE_PORT_NODE_BASE_HEIGHT = 48;
export const DEFAULT_FREE_PORT_SPACING = 18;

export function measureFreePortTextWidth(text, fontSize) {
  return Array.from(text).reduce((width, character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    if (/[\p{Mark}\u200d\uFE0E\uFE0F]/u.test(character)) return width;
    const isWide = (codePoint >= 0x1100 && codePoint <= 0x11ff)
      || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
      || (codePoint >= 0xac00 && codePoint <= 0xd7af)
      || (codePoint >= 0xf900 && codePoint <= 0xfaff)
      || (codePoint >= 0xfe10 && codePoint <= 0xfe6f)
      || (codePoint >= 0xff01 && codePoint <= 0xff60)
      || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
      || (codePoint >= 0x1f300 && codePoint <= 0x1faff)
      || (codePoint >= 0x20000 && codePoint <= 0x3ffff);
    if (isWide) return width + fontSize;
    if (/\s/u.test(character)) return width + fontSize * 0.36;
    if (/[ilI.,:;'`!|]/u.test(character)) return width + fontSize * 0.36;
    if (/[MW@#%&]/u.test(character)) return width + fontSize * 0.82;
    return width + fontSize * 0.5;
  }, 0);
}

export function freePortNodeBadgeDiameter(outputPortCount) {
  const labelWidth = measureFreePortTextWidth(String(outputPortCount), FREE_PORT_NODE_BADGE_FONT_SIZE);
  return Math.max(FREE_PORT_NODE_BADGE_MIN_DIAMETER, Math.ceil(labelWidth + 8));
}

function measureCompactLongLatinTitleWidth(text, fontSize, defaultCharacterScale = 0.53) {
  return Array.from(text).reduce((width, character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    if (/\p{Mark}|\u200d|\uFE0E|\uFE0F/u.test(character)) return width;
    const isWide = (codePoint >= 0x1100 && codePoint <= 0x11ff)
      || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
      || (codePoint >= 0xac00 && codePoint <= 0xd7af)
      || (codePoint >= 0xf900 && codePoint <= 0xfaff)
      || (codePoint >= 0xfe10 && codePoint <= 0xfe6f)
      || (codePoint >= 0xff01 && codePoint <= 0xff60)
      || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
      || (codePoint >= 0x1f300 && codePoint <= 0x1faff)
      || (codePoint >= 0x20000 && codePoint <= 0x3ffff);
    if (isWide) return width + fontSize;
    if (/\s/u.test(character)) return width + fontSize * 0.36;
    if (/[ilI.,:;'`!|]/u.test(character)) return width + fontSize * 0.36;
    if (/[MW@#%&]/u.test(character)) return width + fontSize * 0.82;
    return width + fontSize * defaultCharacterScale;
  }, 0);
}

export function measureFreePortNodeSize(title, outputPortLabels, inputPortCount = 0, spacing = DEFAULT_FREE_PORT_SPACING) {
  const portTextWidths = outputPortLabels.map(label => measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE));
  const compactLongLatinTitle = outputPortLabels.length > 0 && Array.from(title).length > 20 && /[a-z]/iu.test(title);
  const titleWidth = compactLongLatinTitle
    ? measureCompactLongLatinTitleWidth(title, FREE_PORT_NODE_LABEL_FONT_SIZE)
    : measureFreePortTextWidth(title, FREE_PORT_NODE_LABEL_FONT_SIZE);
  const badgeDiameter = freePortNodeBadgeDiameter(outputPortLabels.length);
  const titleAndBadgeWidth = titleWidth + (compactLongLatinTitle ? badgeDiameter * 2 + 6 : FREE_PORT_NODE_BADGE_LAYOUT_GAP + badgeDiameter);
  return {
    width: Math.ceil(Math.max(104, titleAndBadgeWidth + 20, ...portTextWidths.map(width => width + 38), inputPortCount * spacing + 20)),
    height: Math.ceil(outputPortLabels.length ? FREE_PORT_NODE_BASE_HEIGHT + (outputPortLabels.length - 1) * FREE_PORT_VERTICAL_PITCH : 34),
  };
}
