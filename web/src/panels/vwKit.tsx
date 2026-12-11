// Small shared pieces for the inner pages (Agents, Runs, Sessions, Settings, Tasks, dialogs):
// one Badge in five tones and one panel heading, so every page speaks the same visual language.
// Styles live in views.css (.vw-badge, .vw-panel__title).
import type { CSSProperties, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { NumberTicker, cx, type Tone } from '../ui/kit.tsx';

export type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'solid';

const FROM_KIT: Record<Tone, BadgeTone> = {
  neutral: 'neutral',
  accent: 'neutral',
  azure: 'info',
  mint: 'success',
  amber: 'warning',
  coral: 'danger',
  iris: 'neutral',
  solid: 'solid',
};

/** Accepts the badge tones and the older kit tone names, so call sites read the same either way. */
export const badgeTone = (t?: Tone | BadgeTone): BadgeTone =>
  !t ? 'neutral' : t in FROM_KIT ? FROM_KIT[t as Tone] : (t as BadgeTone);

/** 22 px high, pill, 12 px, tonal. `filled` is a solid fill for the one state that must read at a glance. */
export function Badge({
  tone,
  dot,
  filled,
  icon: Icon,
  children,
  className,
  style,
  title,
}: {
  tone?: Tone | BadgeTone;
  dot?: boolean;
  filled?: boolean;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  const t = badgeTone(tone);
  return (
    <span className={cx('vw-badge', t !== 'neutral' && `vw-badge--${t}`, filled && 'vw-badge--filled', className)} style={style} title={title}>
      {dot ? <span className="vw-badge__dot" aria-hidden /> : null}
      {Icon ? <Icon aria-hidden /> : null}
      {children}
    </span>
  );
}

/** A panel title: 20 px Geist 500, an optional count and one action on the right. */
export function PanelHead({ title, count, icon: Icon, action }: { title: string; count?: number; icon?: LucideIcon; action?: ReactNode }) {
  return (
    <h2 className="vw-panel__title">
      {Icon ? <Icon aria-hidden /> : null}
      <span>{title}</span>
      {count !== undefined ? <span className="vw-panel__count">{count}</span> : null}
      {action ? <span className="vw-panel__action">{action}</span> : null}
    </h2>
  );
}

/**
 * The page's one hero figure (Operations room): a grey sentence-case label, the number in the display face at the top
 * of the type scale (its unit or decimals smaller and grey), and an optional comparison line under it. One per page,
 * and it is the page's one orange card.
 * Styles live in ops-pages.css (.vw-hero).
 */
export function PageHero({
  label,
  value,
  format,
  unit,
  dim,
  delta,
  note,
  children,
  className,
}: {
  label: string;
  value: number;
  format?: (n: number) => string;
  unit?: string;
  dim?: boolean;
  /** A DeltaPill or another small comparison mark, set beside the number. */
  delta?: ReactNode;
  /** One grey line under the number: the comparison or what the number is out of. */
  note?: ReactNode;
  /** A picture under the note (a Spark, a Ring), full width of the hero. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <article className={cx('vw-hero', 'tone-orange', className)} aria-label={label}>
      <span className="vw-hero__label">{label}</span>
      <span className="vw-hero__row">
        <NumberTicker value={value} format={format} unit={unit} dim={dim} className="vw-hero__num" />
        {delta ? <span className="vw-hero__delta">{delta}</span> : null}
      </span>
      {note ? <span className="vw-hero__note">{note}</span> : null}
      {children ? <div className="vw-hero__pic">{children}</div> : null}
    </article>
  );
}

/** A smaller figure beside the hero: label, number in the display face, one grey line. `card="black"` makes it the
 * page's one black card. */
export function LeadStat({ label, value, format, unit, dim, note, tone, card }: { label: string; value: number | null; format?: (n: number) => string; unit?: string; dim?: boolean; note?: ReactNode; tone?: 'amber' | 'mint' | 'coral'; card?: 'black' }) {
  return (
    <article className={cx('vw-stat2', tone && `vw-stat2--${tone}`, card && `tone-${card}`)} aria-label={label}>
      <span className="vw-stat2__label">{label}</span>
      {value === null ? <span className="vw-stat2__none">None yet</span> : <NumberTicker value={value} format={format} unit={unit} dim={dim} className="vw-stat2__num" />}
      {note ? <span className="vw-stat2__note">{note}</span> : null}
    </article>
  );
}

/**
 * A figure with a scale: the value right-aligned in mono, a thin bar under it whose length is the share of the
 * largest value in the table (0 to 1). The bar is decoration; the value carries the meaning.
 */
export function Meter({ share, tone, children }: { share: number; tone?: 'amber' | 'coral' | 'mint'; children: ReactNode }) {
  const s = Number.isFinite(share) ? Math.max(0, Math.min(1, share)) : 0;
  return (
    <span className={cx('vw-meter', tone && `vw-meter--${tone}`)}>
      <span className="vw-meter__val">{children}</span>
      <span className="vw-meter__bar" aria-hidden>
        <span style={{ '--m': s } as CSSProperties} />
      </span>
    </span>
  );
}

/** The agent states the figures report, as badge tones (idle shows nothing). */
export const FIGURE_TONE = { working: 'info', needs_you: 'warning', error: 'danger', done: 'success', queued: 'warning', idle: 'neutral' } as const;
