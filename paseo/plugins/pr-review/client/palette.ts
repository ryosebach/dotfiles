/**
 * Colors derived from the active Paseo theme. A color that cannot be read falls back to a theme
 * token, so nothing becomes unreadable.
 */

import { Platform } from "react-native";

export type PaletteColors = {
  readonly surface0: string;
  readonly surface1: string;
  readonly surface2: string;
  readonly border: string;
  readonly foreground: string;
  readonly foregroundMuted: string;
  readonly accent: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
};

type Rgb = { r: number; g: number; b: number };

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_FUNCTION = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+[\d.]+%?)?\s*\)$/i;

function parseColor(input: string): Rgb | null {
  const value = input.trim();
  const hex = HEX.exec(value);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) {
      digits = digits
        .split("")
        .map((digit) => digit + digit)
        .join("");
    }
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
    };
  }
  const fn = RGB_FUNCTION.exec(value);
  if (fn) {
    const [r, g, b] = [fn[1], fn[2], fn[3]].map(Number);
    if ([r, g, b].every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255)) {
      return { r: Math.round(r), g: Math.round(g), b: Math.round(b) };
    }
  }
  return null;
}

export function withAlpha(color: string, alpha: number, fallback: string): string {
  const rgb = parseColor(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : fallback;
}

export function isDarkBackground(color: string): boolean {
  const rgb = parseColor(color);
  if (!rgb) return true;
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b) < 0.4;
}

/** Monospace font for diffs. The plugin theme has no font family, so each platform names its own. */
export const MONOSPACE = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
});

/** Backgrounds of added and deleted lines, and of hunk headers. */
export function diffColors(colors: PaletteColors) {
  const dark = isDarkBackground(colors.surface0);
  return {
    addBackground: withAlpha(colors.statusSuccess, dark ? 0.16 : 0.12, colors.surface1),
    deleteBackground: withAlpha(colors.statusDanger, dark ? 0.16 : 0.12, colors.surface1),
    addMarker: colors.statusSuccess,
    deleteMarker: colors.statusDanger,
    hunkBackground: withAlpha(colors.accent, dark ? 0.1 : 0.06, colors.surface1),
  };
}

/** GitHub's purple for what is merged (Primer's `fgColor-done`). The plugin theme has no color for it. */
const MERGED_PURPLE = { dark: "#ab7df8", light: "#8250df" };

export type Tone = "success" | "warning" | "danger" | "merged" | "muted";

/** Text color, background and border of a small status badge. */
export function badgeColors(colors: PaletteColors, tone: Tone) {
  const dark = isDarkBackground(colors.surface0);
  const base = {
    success: colors.statusSuccess,
    warning: colors.statusWarning,
    danger: colors.statusDanger,
    merged: MERGED_PURPLE[dark ? "dark" : "light"],
    muted: colors.foregroundMuted,
  }[tone];
  return {
    text: base,
    background: withAlpha(base, dark ? 0.14 : 0.1, colors.surface1),
    border: withAlpha(base, dark ? 0.4 : 0.35, colors.border),
  };
}

/**
 * Paseo's own info blue, which the plugin theme does not expose. Paseo uses the same value in every
 * dark theme and in the light theme.
 */
const INFO_BLUE = { dark: "#5caaf6", light: "#268ae0" };

/** Lines selected for a comment, and the "+" that starts a comment, as GitHub draws them. */
export function selectionColors(colors: PaletteColors) {
  const dark = isDarkBackground(colors.surface0);
  return {
    background: withAlpha(colors.statusWarning, dark ? 0.24 : 0.2, colors.surface2),
    edge: colors.statusWarning,
    plus: INFO_BLUE[dark ? "dark" : "light"],
  };
}

export function mix(from: string, to: string, amount: number, fallback: string): string {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return fallback;
  const channel = (x: number, y: number) => Math.round(x + (y - x) * amount);
  return `rgb(${channel(a.r, b.r)}, ${channel(a.g, b.g)}, ${channel(a.b, b.b)})`;
}

/**
 * Colors of a button. A highlighted button gets a light tint of the accent and an accent border
 * rather than a solid fill: Paseo's shortcut badges inside it keep their own colors, and they read
 * on a tint in every theme but not on a solid fill such as a light yellow accent.
 */
export function buttonColors(colors: PaletteColors, active: boolean, pressed: boolean) {
  if (!active) return { background: pressed ? colors.surface2 : colors.surface1, border: colors.border, text: colors.foreground };
  const dark = isDarkBackground(colors.surface0);
  return {
    background: withAlpha(colors.accent, (dark ? 0.22 : 0.13) + (pressed ? 0.08 : 0), colors.surface2),
    border: focusRingColor(colors),
    text: colors.foreground,
  };
}

/** The accent as a border that stays visible on dark themes, for focus and highlighted buttons. */
export function focusRingColor(colors: PaletteColors): string {
  return isDarkBackground(colors.surface0) ? mix(colors.accent, colors.foreground, 0.35, colors.accent) : colors.accent;
}

/**
 * Syntax colors of Paseo's own code blocks in its default dark and light themes (GitHub's colors).
 * The plugin theme does not carry syntax colors, so the two sets are kept here.
 */
const SYNTAX = {
  dark: {
    comment: "#8b949e",
    string: "#a5d6ff",
    number: "#79c0ff",
    keyword: "#ff7b72",
    literal: "#79c0ff",
    type: "#ffa657",
    function: "#d2a8ff",
    property: "#79c0ff",
    tag: "#7ee787",
  },
  light: {
    comment: "#6e7781",
    string: "#0a3069",
    number: "#0550ae",
    keyword: "#cf222e",
    literal: "#0550ae",
    type: "#953800",
    function: "#8250df",
    property: "#0550ae",
    tag: "#116329",
  },
};

export type SyntaxColors = (typeof SYNTAX)["dark"];

export function syntaxColors(colors: PaletteColors): SyntaxColors {
  return SYNTAX[isDarkBackground(colors.surface0) ? "dark" : "light"];
}
