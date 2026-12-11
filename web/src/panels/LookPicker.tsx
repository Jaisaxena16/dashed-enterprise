// The agent's look in the studio: which accessory its figure wears and in what
// colour, with a live 3D preview of the figure that changes as you choose. Used by the agent editor for new agents and
// for editing any agent later. The look is saved with the agent on the server (AgentDef.look) and drawn by
// mission/figure.ts figureLook, so the studio shows the new figure as soon as the agent is saved.
//
// Colour rule: the interface stays orange, black, white and greys; the accessory colour
// is the one exception, and it appears only on the swatches and on the figure itself.
import { Component, Suspense, lazy, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { AgentLook } from '../../../shared/types.ts';
import { FIGURE_PROPS } from '../../../shared/types.ts';
import { useMotionReduced } from '../fx/prefs.ts';
import { cx } from '../ui/kit.tsx';
import { ACCESSORY_COLORS, PROP_LABEL, figureLook, type FigurePose } from '../mission/figure.ts';
import { FlatFigure } from '../mission/Studio.tsx';
import { HEX } from './agentForm.ts';
import type { FigureSlot } from '../mission/Figures3D.tsx';
import './look.css';

const Figures3D = lazy(() => import('../mission/Figures3D.tsx'));


/** Arrow keys move between options in a radio group (icons, accessories, colours); selection follows focus. */
export function radioKeys(e: KeyboardEvent<HTMLButtonElement>) {
  const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const group = e.currentTarget.closest('[role="radiogroup"]');
  if (!group) return;
  const items = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const i = items.indexOf(e.currentTarget);
  if (i === -1) return;
  e.preventDefault();
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? items.length - 1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? (i + 1) % items.length
          : (i - 1 + items.length) % items.length;
  items[next]?.focus();
  items[next]?.click();
}

/** The colour's name when it is one of the offered ones, else "custom colour plus its hex code". */
export function colourName(hex: string): string {
  const hit = ACCESSORY_COLORS.find((c) => c.hex.toLowerCase() === hex.toLowerCase());
  return hit ? hit.name.toLowerCase() : `custom colour ${hex.toUpperCase()}`;
}

/** One sentence for screen readers and the caption: "A figure with a blue headset." */
export function lookSentence(look: AgentLook): string {
  if (look.prop === 'none') return 'A plain figure with no accessory.';
  return `A figure with a ${colourName(look.color)} ${PROP_LABEL[look.prop].toLowerCase()}.`;
}

// ---------------------------------------------------------------- the live preview

let webgl: boolean | null = null;
function webglAvailable(): boolean {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement('canvas');
    const ctx = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    webgl = !!ctx;
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

class PreviewBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const PREVIEW_W = 260;
const PREVIEW_H = 230;
const POSES: { value: FigurePose; label: string }[] = [
  { value: 'idle', label: 'Free' },
  { value: 'working', label: 'Working' },
  { value: 'needs', label: 'Needs you' },
];

/** The figure as it will stand in the studio, redrawn as the look changes. Drawing only: the caption says it in words. */
export function FigurePreview({ agentId, look, active = true }: { agentId?: string; look: AgentLook; active?: boolean }) {
  const reduced = useMotionReduced();
  const [pose, setPose] = useState<FigurePose>('idle');
  const [failed, setFailed] = useState(() => !webglAvailable());
  const full = figureLook(agentId ?? 'new-agent', look);
  const scale = 118;
  const slots = useMemo<FigureSlot[]>(
    () => [{ id: 'preview', color: '#FD6029', look: full, pose, x: PREVIEW_W / 2, y: PREVIEW_H * 0.8, scale: scale * full.size, cue: 0, hot: true }],
    // full is rebuilt every render; its parts are what matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [full.prop, full.color, full.tint, full.size, pose],
  );
  const flat = (
    <span className="lk-flat" aria-hidden>
      <FlatFigure pose={pose} color="#FD6029" look={full} />
    </span>
  );
  return (
    <figure className="lk-preview">
      <div className="lk-stage" style={{ width: PREVIEW_W, height: PREVIEW_H }} aria-hidden>
        <span className="lk-floor" />
        {failed ? (
          flat
        ) : (
          <PreviewBoundary fallback={flat}>
            <Suspense fallback={flat}>
              <Figures3D slots={slots} width={PREVIEW_W} height={PREVIEW_H} reduced={reduced} active={active} onFail={() => setFailed(true)} />
            </Suspense>
          </PreviewBoundary>
        )}
      </div>
      <figcaption className="lk-caption" aria-live="polite">
        {lookSentence(look)}
      </figcaption>
      <div className="lk-poses" role="group" aria-label="Preview pose">
        {POSES.map((p) => (
          <button key={p.value} type="button" className="lk-pose" aria-pressed={pose === p.value} onClick={() => setPose(p.value)}>
            {p.label}
          </button>
        ))}
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- the picker

export function LookPicker({ agentId, value, onChange, active = true }: { agentId?: string; value: AgentLook; onChange: (next: AgentLook) => void; active?: boolean }) {
  const uid = useId();
  const curated = ACCESSORY_COLORS.some((c) => c.hex.toLowerCase() === value.color.toLowerCase());
  // The hex field holds what is typed until it is a whole colour, so typing never fights the picker.
  const [draftHex, setDraftHex] = useState<string | null>(null);
  const hexText = draftHex ?? value.color.toUpperCase();
  const hexBad = draftHex !== null && !HEX.test(draftHex.trim());
  const setHex = (text: string) => {
    const t = text.trim();
    const withHash = t.startsWith('#') ? t : `#${t}`;
    if (HEX.test(withHash)) {
      setDraftHex(null);
      onChange({ ...value, color: withHash.toUpperCase() });
    } else setDraftHex(text);
  };
  const noAccessory = value.prop === 'none';

  return (
    <div className="lk">
      <FigurePreview agentId={agentId} look={value} active={active} />
      <div className="lk-controls">
        <fieldset className="vw-fieldset">
          <legend>Accessory</legend>
          <div className="lk-props" role="radiogroup" aria-label="Accessory">
            {FIGURE_PROPS.map((p) => {
              const on = value.prop === p;
              return (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={on ? 0 : -1}
                  className="lk-prop"
                  onClick={() => onChange({ ...value, prop: p })}
                  onKeyDown={radioKeys}
                >
                  {on ? <Check aria-hidden /> : null}
                  {PROP_LABEL[p]}
                </button>
              );
            })}
          </div>
        </fieldset>
        <fieldset className="vw-fieldset" disabled={noAccessory}>
          <legend>Accessory colour</legend>
          {noAccessory ? <p className="lk-note">Choose an accessory to give it a colour.</p> : null}
          <div className="vw-swatches lk-swatches" role="radiogroup" aria-label="Accessory colour">
            {ACCESSORY_COLORS.map((c) => {
              const on = c.hex.toLowerCase() === value.color.toLowerCase();
              return (
                <button
                  key={c.hex}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={c.name}
                  title={c.name}
                  tabIndex={on || (!curated && c === ACCESSORY_COLORS[0]) ? 0 : -1}
                  className="vw-swatch"
                  style={{ ['--sw' as string]: c.hex }}
                  onClick={() => {
                    setDraftHex(null);
                    onChange({ ...value, color: c.hex });
                  }}
                  onKeyDown={radioKeys}
                >
                  <span />
                </button>
              );
            })}
          </div>
          <div className={cx('lk-custom', hexBad && 'vw-field--error')}>
            <label className="field__label" htmlFor={`${uid}-hex`}>
              Custom colour
            </label>
            <div className="lk-custom__row">
              <input
                className="lk-native"
                type="color"
                aria-label="Pick a custom colour"
                value={HEX.test(value.color) ? value.color.toLowerCase() : '#1d1d1f'}
                onChange={(e) => setHex(e.target.value)}
              />
              <input
                id={`${uid}-hex`}
                className="input mono lk-hex"
                value={hexText}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={hexBad}
                aria-describedby={`${uid}-hex-msg`}
                onChange={(e) => setHex(e.target.value)}
                onBlur={() => setDraftHex(null)}
              />
              {!curated ? <span className="lk-custom__on">In use</span> : null}
            </div>
            {hexBad ? (
              <span className="vw-field__error" id={`${uid}-hex-msg`} role="alert">
                Use six hex digits after the #, such as #1D1D1F.
              </span>
            ) : (
              <span className="field__hint" id={`${uid}-hex-msg`}>
                Any colour as a hex code. Darker or brighter colours stand out best against the clay.
              </span>
            )}
          </div>
        </fieldset>
      </div>
    </div>
  );
}
