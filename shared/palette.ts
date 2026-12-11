// Dashed Studio palette. A premium white editorial look modelled on
// wabi.ai, bpowell.co, imbarinov.com and mikematas.com: white ground, one ink colour (#191919), grey
// metadata, a black pill for the one primary action, and colour that comes only from the content.
// The agents are the colour: each one is a glossy squircle tile in its own bright, saturated hue
// (like wabi's app tiles), distinct from its neighbours and gender-neutral.
export const BRAND = {
  ink: '#191919', // all text, the black pill, focus rings
  soft: '#6B6B66', // metadata text (5.4:1 on white)
  line: '#ECECE8', // hairline
  accent: '#191919', // the one primary action: a black pill with white text (17.6:1)
  accentHi: '#2F6BFF', // the live signal (working); used where the old neon pink glowed
  azure: '#2F6BFF', // working
  violet: '#8B5CF6', // agent colour only, never chrome
  magenta: '#D946EF', // agent colour only, never chrome
  mint: '#12A150', // done
  amber: '#F5A524', // needs you
  coral: '#E5484D', // error
  badge: '#E0261B', // the iOS-style "needs you" badge: iOS red #FF3B30 deepened so its white count reads 4.7:1
  bg: '#FFFFFF',
  bg2: '#F6F6F4', // quiet panel and the floor stage ground
  panel: '#FFFFFF',
} as const;

/**
 * One colour per agent, in built-in order (Chief of Staff first). Bright and saturated like wabi's app tiles.
 * Every fill but yellow and lime clears 3:1 against a white glyph (an icon is a graphic, so 3:1 is the bar);
 * yellow and lime take a dark glyph (glyphOn picks it).
 */
export const AGENT_COLORS = [
  '#FF4F8B', // pink (Chief of Staff)
  '#2F6BFF', // blue
  '#F26B0F', // orange
  '#8B5CF6', // violet
  '#0E9F5C', // green
  '#3446D9', // cobalt
  '#F5B400', // yellow (dark glyph)
  '#0EA5A4', // teal
  '#D946EF', // magenta
  '#0B8FD0', // sky
  '#F04438', // red
  '#191919', // black
  '#84CC16', // lime (dark glyph)
  '#C2410C', // rust (Service Desk)
] as const;

/**
 * The Dashed City colours (before 17 November 2026) mapped to their Studio equivalents, so an agent saved
 * with an old colour still shows as a bright Studio tile. Keys are lower case.
 */
const LEGACY_AGENT_COLORS: Record<string, string> = {
  '#ef6099': '#FF4F8B',
  '#3c74b8': '#2F6BFF',
  '#ff8a3d': '#F26B0F',
  '#8e5bd8': '#8B5CF6',
  '#00c389': '#0E9F5C',
  '#2f5bff': '#3446D9',
  '#ffb020': '#F5B400',
  '#00b3c7': '#0EA5A4',
  '#d562ab': '#D946EF',
  '#00a8e8': '#0B8FD0',
  '#e5484d': '#F04438',
  '#34c759': '#84CC16',
  '#3b3f8f': '#191919',
};

/** The Studio colour for an agent: its own colour, with a Dashed City colour swapped for its Studio twin. Kept for data
 * (saved agents, imports); the interface paints with agentTone instead. */
export function agentHue(hex: string | undefined): string {
  if (!hex) return '#A3A39E';
  return LEGACY_AGENT_COLORS[hex.trim().toLowerCase()] ?? hex;
}

/**
 * The Dealwren card mix:
 * the interface uses only the orange, Dealwren's near-black, white and warm greys, so an agent no longer paints its own
 * hue anywhere. Agents are told apart by name, icon and the 3D figure's accessory. Every agent colour maps to the
 * near-black (marks become a light grey tile with an ink icon); no colour maps to the idle grey.
 */
export const AGENT_TONE = '#1D1D1F';
export function studioColor(hex: string | undefined): string {
  return hex ? AGENT_TONE : STATE_COLORS.idle;
}

/** The only colours the interface may paint with (besides the warm greys of theme.css). */
export const UI_PALETTE = {
  orange: '#FD6029',
  orangeDeep: '#C33402',
  orangeHover: '#F05B26',
  orangeLight: '#FF8656',
  black: '#1D1D1F',
  ink: '#0D0C0A',
  white: '#FFFFFF',
} as const;

export const STATE_COLORS = {
  idle: '#A3A39E',
  queued: '#FD6029',
  working: '#FD6029',
  needs_you: '#FD6029',
  done: '#1D1D1F',
  error: '#C33402',
} as const;

export function colorForIndex(i: number): string {
  return AGENT_COLORS[((i % AGENT_COLORS.length) + AGENT_COLORS.length) % AGENT_COLORS.length];
}

/** WCAG relative luminance of a #rrggbb colour (0 black, 1 white). Invalid input counts as mid grey. */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.2;
  const v = parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((v >> 16) & 255) + 0.7152 * lin((v >> 8) & 255) + 0.0722 * lin(v & 255);
}

/** Contrast ratio between two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The text colour to put on a filled colour: white when white reaches 4.5:1, otherwise ink (#191919) when
 * ink does; when neither reaches 4.5:1, whichever contrasts more.
 */
export function onColor(fill: string): string {
  const white = contrast(fill, '#FFFFFF');
  if (white >= 4.5) return '#FFFFFF';
  const ink = contrast(fill, BRAND.ink);
  if (ink >= 4.5) return BRAND.ink;
  return white >= ink ? '#FFFFFF' : BRAND.ink;
}

/**
 * The glyph (icon) colour on a filled agent tile: white whenever it clears 3:1 (the bar for graphics), as on
 * wabi's tiles; ink on the light fills (yellow, lime) where white would not.
 */
export function glyphOn(fill: string): string {
  return contrast(fill, '#FFFFFF') >= 3 ? '#FFFFFF' : BRAND.ink;
}
