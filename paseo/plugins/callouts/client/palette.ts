/**
 * Colors of the callout cards, derived from the active Paseo theme.
 *
 * Paseo themes define their colors as hex strings; rgb() and rgba() strings are read too. A color
 * that cannot be read falls back to a theme token, so a card never becomes unreadable.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { CalloutVariant } from "./parse";

export type ColoredVariant = Exclude<CalloutVariant, "details">;

/** The theme colors this module reads. The plugin theme passed to renderers satisfies it. */
export type PaletteColors = {
  readonly surface0: string;
  readonly surface1: string;
  readonly border: string;
  readonly foreground: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
};

export type Tone = { label: string; background: string; border: string };

type Rgb = { r: number; g: number; b: number };

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_FUNCTION = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+[\d.]+%?)?\s*\)$/i;

/** Reads a hex or rgb()/rgba() color. The alpha channel of the input is ignored. */
export function parseColor(input: string): Rgb | null {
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

/** The same color with the given opacity, as an rgba() string. */
export function withAlpha(color: string, alpha: number): string | null {
  const rgb = parseColor(color);
  if (!rgb) return null;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

/** Moves `from` toward `to` by `amount` (0 keeps `from`, 1 gives `to`), as an rgb() string. */
export function mix(from: string, to: string, amount: number): string | null {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return null;
  const channel = (x: number, y: number) => Math.round(x + (y - x) * amount);
  return `rgb(${channel(a.r, b.r)}, ${channel(a.g, b.g)}, ${channel(a.b, b.b)})`;
}

function relativeLuminance({ r, g, b }: Rgb): number {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** True when the page background is dark. A color that cannot be read counts as dark. */
export function isDarkBackground(color: string): boolean {
  const rgb = parseColor(color);
  return rgb ? relativeLuminance(rgb) < 0.4 : true;
}

/**
 * Paseo's own info blue and merge purple, which the plugin theme does not expose. Paseo uses the
 * same values in every dark theme and in the light theme, so they are fixed per color scheme.
 */
const SCHEME_COLORS = {
  dark: { info: "#5caaf6", merged: "#a890d5" },
  light: { info: "#268ae0", merged: "#7347af" },
};

/**
 * Card strength per color scheme. These values keep the label text at a contrast of 4.5:1 or more
 * on its card in every built-in Paseo theme, while the card stands apart from the page.
 */
const STRENGTH = {
  dark: { background: 0.18, border: 0.5, labelTowardForeground: 0.2, neutralBackground: 0.08, neutralBorder: 0.22 },
  light: { background: 0.1, border: 0.4, labelTowardForeground: 0.25, neutralBackground: 0.05, neutralBorder: 0.2 },
};

/** Label, Lucide icon, and base color of each colored card. */
export const VARIANT_STYLES: Record<
  ColoredVariant,
  { label: string; icon: string; color: (colors: PaletteColors, dark: boolean) => string }
> = {
  note: { label: "補足", icon: "Info", color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].info },
  tip: { label: "ヒント", icon: "Lightbulb", color: (colors) => colors.statusSuccess },
  important: {
    label: "重要",
    icon: "MessageSquareWarning",
    color: (_, dark) => SCHEME_COLORS[dark ? "dark" : "light"].merged,
  },
  warning: { label: "注意", icon: "TriangleAlert", color: (colors) => colors.statusWarning },
  caution: { label: "警告", icon: "OctagonAlert", color: (colors) => colors.statusDanger },
};

/** Colors of a colored card: a tinted background, a tinted border, and a readable label. */
export function coloredTone(variant: ColoredVariant, colors: PaletteColors): Tone {
  const dark = isDarkBackground(colors.surface0);
  const strength = STRENGTH[dark ? "dark" : "light"];
  const base = VARIANT_STYLES[variant].color(colors, dark);
  return {
    label: mix(base, colors.foreground, strength.labelTowardForeground) ?? base,
    background: withAlpha(base, strength.background) ?? colors.surface1,
    border: withAlpha(base, strength.border) ?? base,
  };
}

/** Colors of the neutral card used for [!DETAILS]. */
export function neutralTone(colors: PaletteColors): Tone {
  const strength = STRENGTH[isDarkBackground(colors.surface0) ? "dark" : "light"];
  return {
    label: colors.foreground,
    background: withAlpha(colors.foreground, strength.neutralBackground) ?? colors.surface1,
    border: withAlpha(colors.foreground, strength.neutralBorder) ?? colors.border,
  };
}
