// 3D text setup: the local Geist font (no CDN) and troika configured before any text is built.
// troika's worker re-imports code from blob: URLs, which the Dashed Content-Security-Policy
// (script-src 'self') forbids, so typesetting runs on the main thread. Glyph atlases are built
// once and cached, so this costs a few milliseconds on first paint only.
// troika reads woff, not woff2, so the static Host Grotesk 600 woff is used rather than the variable font.
import geistWoff from '@fontsource/host-grotesk/files/host-grotesk-latin-600-normal.woff?url';
import { configureTextBuilder } from 'troika-three-text';

configureTextBuilder({ useWorker: false, defaultFontURL: geistWoff, sdfGlyphSize: 64 });

export const FONT_URL: string = geistWoff;

/** Glyphs the labels use, preloaded once so later labels never wait. */
export const FONT_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:;!?()[]/&+-_\'"#%@*';

const REPLACE: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2026': '...',
  '\u00A0': ' ',
};

/**
 * Text safe for the Latin-only font: accents folded, smart punctuation replaced, anything else
 * dropped (a missing glyph would make troika fetch a fallback font from a CDN).
 */
export function latin(input: string, max = 28): string {
  let s = '';
  for (const ch of input.normalize('NFKD')) {
    if (REPLACE[ch]) s += REPLACE[ch];
    else if (ch >= ' ' && ch <= '~') s += ch;
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s;
}
