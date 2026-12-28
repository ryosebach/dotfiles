/**
 * Colors of the board, derived from the active Paseo theme.
 *
 * Paseo themes define their colors as hex strings; rgb() and rgba() strings are read too. A color
 * that cannot be read falls back to a theme token, so a section never becomes unreadable.
 */

import type { JobState } from "../shared/board";
import type { TodaySection } from "./today-data";

/** The theme colors this module reads. The plugin theme passed to components satisfies it. */
export type PaletteColors = {
  readonly surface0: string;
  readonly surface1: string;
  readonly surface2: string;
  readonly border: string;
  readonly foreground: string;
  readonly foregroundMuted: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
};

export type Tone = { label: string; background: string; border: string };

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

function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseColor(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : null;
}

function mix(from: string, to: string, amount: number): string | null {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return null;
  const channel = (x: number, y: number) => Math.round(x + (y - x) * amount);
  return `rgb(${channel(a.r, b.r)}, ${channel(a.g, b.g)}, ${channel(a.b, b.b)})`;
}

function isDarkBackground(color: string): boolean {
  const rgb = parseColor(color);
  if (!rgb) return true;
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b) < 0.4;
}

/**
 * Paseo's own info blue and merge purple, which the plugin theme does not expose. Paseo uses the
 * same values in every dark theme and in the light theme, so they are fixed per color scheme.
 */
const SCHEME_COLORS = {
  dark: { info: "#5caaf6", merged: "#a890d5" },
  light: { info: "#268ae0", merged: "#7347af" },
};

/** Section strength per color scheme: lighter than a callout card, since sections stack. */
const STRENGTH = {
  dark: { background: 0.14, border: 0.4, labelTowardForeground: 0.2 },
  light: { background: 0.08, border: 0.35, labelTowardForeground: 0.25 },
};

/** Japanese label, Lucide icon, and base color of each state. */
export const STATE_STYLES: Record<
  JobState,
  { label: string; icon: string; color: (colors: PaletteColors, dark: boolean) => string }
> = {
  "needs-you": { label: "判断待ち", icon: "CircleHelp", color: (colors) => colors.statusWarning },
  "to-check": { label: "確認待ち", icon: "Eye", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].info },
  running: { label: "作業中", icon: "Hammer", color: (colors) => colors.foregroundMuted },
  parked: { label: "保留", icon: "CirclePause", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].merged },
  done: { label: "完了", icon: "CircleCheck", color: (colors) => colors.statusSuccess },
};

/** Colors of one state's section: a tinted background, a tinted border, and a readable label. */
export const stateTone = (state: JobState, colors: PaletteColors): Tone =>
  toneFrom(STATE_STYLES[state].color(colors, isDarkBackground(colors.surface0)), colors);

/** Japanese label, Lucide icon, and base color of each section of the day's list. */
export const TODAY_STYLES: Record<
  TodaySection,
  { label: string; icon: string; color: (colors: PaletteColors & { readonly accent: string }, dark: boolean) => string }
> = {
  goal: { label: "今日のゴール", icon: "Target", color: (colors) => colors.accent },
  quick: { label: "サクッと", icon: "Zap", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].info },
  close: { label: "完了にしてよさそう", icon: "CircleCheck", color: (colors) => colors.statusSuccess },
  later: { label: "今日でなくてよさそう", icon: "CalendarClock", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].merged },
  open: { label: "まだ分けていない", icon: "Inbox", color: (colors) => colors.foregroundMuted },
  off: { label: "あとで", icon: "CalendarDays", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].merged },
  handled: { label: "今日片付けた", icon: "CircleCheck", color: (colors) => colors.statusSuccess },
};

/** Colors of a section of the day's list, as strong as those of a state's section. */
export const todayTone = (section: TodaySection, colors: PaletteColors & { readonly accent: string }): Tone =>
  toneFrom(TODAY_STYLES[section].color(colors, isDarkBackground(colors.surface0)), colors);

function toneFrom(base: string, colors: PaletteColors): Tone {
  const dark = isDarkBackground(colors.surface0);
  const strength = STRENGTH[dark ? "dark" : "light"];
  return {
    label: mix(base, colors.foreground, strength.labelTowardForeground) ?? base,
    background: withAlpha(base, strength.background) ?? colors.surface1,
    border: withAlpha(base, strength.border) ?? colors.border,
  };
}

/** Colors of a job's card, and of the card under the pointer. */
export type CardTone = { background: string; border: string; hoverBackground: string; hoverBorder: string };

/**
 * Colors of a job's card inside its state's section. The card is a plain surface, so that each job
 * stands apart from the tinted section: one step up from the panel in a dark theme, where surfaces
 * lighten as they rise, and white in a light one. Under the pointer it rises one more step, and its
 * border takes the state's color.
 */
export function cardTone(state: JobState, colors: PaletteColors): CardTone {
  const dark = isDarkBackground(colors.surface0);
  const base = STATE_STYLES[state].color(colors, dark);
  return {
    background: dark ? colors.surface1 : colors.surface0,
    border: colors.border,
    hoverBackground: colors.surface2,
    hoverBorder: withAlpha(base, 0.7) ?? colors.foregroundMuted,
  };
}
