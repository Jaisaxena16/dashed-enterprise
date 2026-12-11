// The "?" overlay: every shortcut Dashed answers to, built from the one keymap (home/keymap.ts). Opens from "?" anywhere
// (hooks.ts) or the "?" button in the top bar; Escape or "?" closes it.
import { Fragment } from 'react';
import { Kbd, Modal } from '../ui/kit.tsx';
import { KEYMAP, useShortcuts } from './keymap.ts';

export default function Shortcuts() {
  const open = useShortcuts((s) => s.open);
  const set = useShortcuts((s) => s.set);
  return (
    <Modal open={open} onClose={() => set(false)} label="Keyboard shortcuts" title="Keyboard shortcuts">
      <div className="keys-sheet">
        {KEYMAP.map((sec) => (
          <section key={sec.title} className="keys-sheet__sec" aria-label={sec.title}>
            <h3 className="keys-sheet__title">{sec.title}</h3>
            <dl className="keys-sheet__list">
              {sec.entries.map((e) => (
                <div key={e.what} className="keys-sheet__row">
                  <dt className="keys-sheet__keys">
                    {e.keys.map((chord, i) => (
                      <Fragment key={chord.join('+')}>
                        {i > 0 ? <span className="keys-sheet__or">{sec.title === 'Anywhere' && e.keys.length === 2 && chord[0] === '7' ? 'to' : 'or'}</span> : null}
                        {chord.map((k, j) => (
                          <Fragment key={k}>
                            {j > 0 ? <span className="keys-sheet__then">{k.length === 1 && chord[0] === 'G' ? 'then' : '+'}</span> : null}
                            <Kbd>{k}</Kbd>
                          </Fragment>
                        ))}
                      </Fragment>
                    ))}
                  </dt>
                  <dd className="keys-sheet__what">{e.what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
