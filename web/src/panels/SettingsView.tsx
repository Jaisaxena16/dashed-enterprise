// Settings: Autopilot and the daily triage, runs at once, approval expiry, the models behind the Skill
// Router and the Chief of Staff, the folders agents may work in, notifications, every connection with
// its fix, and where Dashed keeps its data. Changes collect in a draft and save together.
import { useEffect, useId, useState, type ReactNode } from 'react';
import { rememberFocusTarget, requestWelcome } from '../welcome/welcomeOpen.ts';
import { AnimatePresence, motion } from 'motion/react';
import { Bell, Bot, Copy, Cpu, Database, FileText, FolderPlus, FolderTree, Gauge, Layers, LogOut, Minus, MonitorSmartphone, Play, Plug, Plus, RefreshCw, Sparkles, X, type LucideIcon } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { AUTOPILOT_PAUSED, hasDoneRole } from '../../../shared/tasks.ts';
import { nextTriage, nextTriageText } from '../../../shared/schedule.ts';
import { MODEL_LABELS, type ConnectionInfo, type IntegrationStatus, type ModelId, type Settings, type Task } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { RISE, STAGGER, clockTime, copyText, errorText, requestNotificationPermission, saveSettings, useNotificationPermission, useNow, useTriage } from '../hooks.ts';
import { useMotionMode, useMotionReduced, setMotionMode, type MotionMode } from '../fx/prefs.ts';
import { PREVIEW_MS, startPreview } from '../fx/preview.ts';
import { useDashed } from '../store.ts';
import { Button, IconButton, Modal, SPRING, Segmented, Spinner, TimeAgo, Toggle, cx, type Tone } from '../ui/kit.tsx';
import { usePairingCount } from './AddDevice.tsx';
import { PanelHead } from './vwKit.tsx';
import { Select } from '../ui/Select.tsx';
import { dataFolderText, examplePath, exampleFolder, isAbsolutePath, isWindows, logsFolderText, pasteIntoHint } from '../platform.ts';
import { NotionPanel, TaskListsPanel } from './TaskListsPanel.tsx';
import { RequestsSettingsPanel } from './RequestsSettings.tsx';
import { LimitsSettingsPanel } from './LimitsSettings.tsx';
import { AlertsSettingsPanel } from './AlertsSettings.tsx';
import { ActivityPanel, BackupsPanel } from './ActivityPanel.tsx';
import { MODELS } from './AgentWizard.tsx';

const DAYS: { n: number; short: string; long: string }[] = [
  { n: 1, short: 'Mon', long: 'Monday' },
  { n: 2, short: 'Tue', long: 'Tuesday' },
  { n: 3, short: 'Wed', long: 'Wednesday' },
  { n: 4, short: 'Thu', long: 'Thursday' },
  { n: 5, short: 'Fri', long: 'Friday' },
  { n: 6, short: 'Sat', long: 'Saturday' },
  { n: 7, short: 'Sun', long: 'Sunday' },
];

// Sunday is stored as both 0 and 7, so the setting works whichever weekday numbering the scheduler uses.
const hasDay = (days: number[], n: number) => (n === 7 ? days.includes(7) || days.includes(0) : days.includes(n));
function toggleDay(days: number[], n: number): number[] {
  const on = hasDay(days, n);
  const rest = days.filter((d) => (n === 7 ? d !== 7 && d !== 0 : d !== n));
  const next = on ? rest : [...rest, ...(n === 7 ? [0, 7] : [n])];
  return next.sort((a, b) => a - b);
}

const normPath = (p: string) => (isWindows ? p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : p.trim().replace(/\/+$/, ''));

type Word = { word: string; tone: Tone };

export default function SettingsView() {
  const settings = useDashed((s) => s.settings);
  const [edits, setEdits] = useState<Partial<Settings>>({});
  const [saving, setSaving] = useState(false);

  if (!settings) {
    return (
      <div className="vw vw-settings">
        <header className="vw-head">
          <div className="vw-head__text">
            <h1>Settings</h1>
            <p className="vw-sub">Loading your settings.</p>
          </div>
        </header>
        <Spinner />
      </div>
    );
  }

  const draft: Settings = { ...settings, ...edits };
  const changed = (Object.keys(edits) as (keyof Settings)[]).filter((k) => JSON.stringify(edits[k]) !== JSON.stringify(settings[k]));
  const dirty = changed.length > 0;
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setEdits((e) => ({ ...e, [key]: value }));

  const ttlValid = Number.isInteger(draft.approvalTtlHours) && draft.approvalTtlHours >= 1 && draft.approvalTtlHours <= 72;
  const timeValid = /^\d{2}:\d{2}$/.test(draft.triageTime);
  const autoValid = Number.isInteger(draft.keepAutoContinueLimit) && draft.keepAutoContinueLimit >= 5 && draft.keepAutoContinueLimit <= 200;
  const uploadValid = Number.isInteger(draft.uploadMaxMb) && draft.uploadMaxMb >= 1 && draft.uploadMaxMb <= 4096;
  const valid = ttlValid && timeValid && autoValid && uploadValid;

  const save = async () => {
    if (!valid || saving) return;
    const patch: Partial<Settings> = {};
    for (const k of changed) (patch as Record<string, unknown>)[k] = draft[k];
    setSaving(true);
    const next = await saveSettings(patch);
    setSaving(false);
    if (!next) return;
    // Clear only what was saved. A field changed again while the save ran keeps its new edit.
    setEdits((cur) => {
      const rest: Partial<Settings> = { ...cur };
      for (const k of Object.keys(patch) as (keyof Settings)[]) {
        if (JSON.stringify(cur[k]) === JSON.stringify(patch[k])) delete rest[k];
      }
      return rest;
    });
    const st = useDashed.getState();
    if (patch.roots) {
      const kept = next.roots.map(normPath);
      const dropped = patch.roots.filter((r) => !kept.includes(normPath(r)));
      if (!patch.roots.length) st.toast('info', 'Saved. With no folders listed, agents have no folder to work in until you add one.');
      else if (dropped.length && next.roots.length < patch.roots.length)
        st.toast('warn', `Saved. These folders were left out because they do not exist on this computer: ${dropped.join(', ')}.`);
      else st.toast('success', 'Settings saved.');
    } else {
      st.toast('success', 'Settings saved.');
    }
  };

  return (
    <>
      <div className="vw vw-settings">
        <header className="vw-head">
          <div className="vw-head__text">
            <h1>Settings</h1>
            <p className="vw-sub">Changes collect here and save together. Nothing changes until you select Save settings.</p>
          </div>
        </header>

        <motion.div className="vw-settings__grid" variants={STAGGER} initial="hidden" animate="show">
          <motion.div variants={RISE}>
            <LimitsSettingsPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <AlertsSettingsPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <ClaudeCodePanel draft={draft} set={set} />
          </motion.div>

          <motion.div variants={RISE}>
            <section className="vw-panel">
              <PanelHead title="Autopilot and the daily briefing" icon={Bot} />
              <SettingRow
                label="Autopilot"
                hint="On each work day at the triage time, the Chief of Staff reads the tracker, writes the briefing and may start agents that only look and report and are allowed to start on their own. Everything else still waits for you."
              >
                <span className="vw-set__state">{draft.autopilot ? 'On' : 'Off'}</span>
                <Toggle checked={draft.autopilot} onChange={(v) => set('autopilot', v)} label="Autopilot" />
              </SettingRow>
              {hasDoneRole(settings?.taskStatuses) ? null : (
                <p className="vw-set__paused" role="status">
                  {AUTOPILOT_PAUSED}
                </p>
              )}
              <NextBriefing settings={settings} />
              <SettingRow
                label="Triage time"
                hint="Your computer's local time, on the work days below."
                htmlFor="vw-set-triage"
                error={timeValid ? undefined : 'Choose a time, such as 08:30.'}
              >
                <input
                  id="vw-set-triage"
                  className="input vw-input-time"
                  type="time"
                  value={draft.triageTime}
                  aria-invalid={!timeValid}
                  onChange={(e) => set('triageTime', e.target.value)}
                />
              </SettingRow>
              <SettingRow label="Work days" hint="Autopilot only runs on these days.">
                <div className="vw-days-pick" role="group" aria-label="Work days">
                  {DAYS.map((d) => {
                    const on = hasDay(draft.workDays, d.n);
                    return (
                      <button
                        key={d.n}
                        type="button"
                        className="vw-day"
                        aria-pressed={on}
                        aria-label={d.long}
                        title={d.long}
                        onClick={() => set('workDays', toggleDay(draft.workDays, d.n))}
                      >
                        {d.short.slice(0, 2)}
                      </button>
                    );
                  })}
                </div>
              </SettingRow>
            </section>
          </motion.div>

          <motion.div variants={RISE}>
            <section className="vw-panel">
              <PanelHead title="Sessions" icon={Layers} />
              <SettingRow
                label="Processes at once"
                hint="How many Claude Code processes may run at the same time. Sessions that are open but waiting, parked or asking for approval do not use one."
              >
                <Stepper label="Processes at once" value={draft.concurrency} min={1} max={12} onChange={(v) => set('concurrency', v)} />
              </SettingRow>
              <SettingRow label="Tasks at once per agent" hint="How many tasks or sessions one agent may work on at the same time. Sessions resting between turns do not count. Anything more waits its turn.">
                <Stepper label="Tasks at once per agent" value={draft.perAgentSessions} min={1} max={8} onChange={(v) => set('perAgentSessions', v)} />
              </SettingRow>
              <SettingRow
                label="Sessions keep working until I end them"
                hint="A session you start stays open between turns, so you can send it more work. Only Stop ends it."
              >
                <span className="vw-set__state">{draft.keepWorkingDefault ? 'On' : 'Off'}</span>
                <Toggle checked={draft.keepWorkingDefault} onChange={(v) => set('keepWorkingDefault', v)} label="Sessions keep working until I end them" />
              </SettingRow>
              <SettingRow
                label="Turns on its own before it waits for you"
                hint="How many turns in a row a session may start by itself before it stops and waits for your reply. This stops a session from running away."
                htmlFor="vw-set-autoturns"
                error={autoValid ? undefined : 'Use a whole number of turns from 5 to 200.'}
              >
                <span className="vw-unit">
                  <input
                    id="vw-set-autoturns"
                    className="input num vw-input-num"
                    type="number"
                    min={5}
                    max={200}
                    step={1}
                    value={Number.isFinite(draft.keepAutoContinueLimit) ? draft.keepAutoContinueLimit : ''}
                    aria-invalid={!autoValid}
                    onChange={(e) => set('keepAutoContinueLimit', e.target.value === '' ? Number.NaN : Number(e.target.value))}
                  />
                  <span>turns</span>
                </span>
              </SettingRow>
              <SettingRow
                label="Largest file you can upload (MB)"
                hint="Any type of file can be uploaded. A file larger than this is refused."
                htmlFor="vw-set-uploadmax"
                error={uploadValid ? undefined : 'Use a whole number of megabytes from 1 to 4096.'}
              >
                <span className="vw-unit">
                  <input
                    id="vw-set-uploadmax"
                    className="input num vw-input-num"
                    type="number"
                    min={1}
                    max={4096}
                    step={1}
                    value={Number.isFinite(draft.uploadMaxMb) ? draft.uploadMaxMb : ''}
                    aria-invalid={!uploadValid}
                    onChange={(e) => set('uploadMaxMb', e.target.value === '' ? Number.NaN : Number(e.target.value))}
                  />
                  <span>MB</span>
                </span>
              </SettingRow>
            </section>
          </motion.div>

          <motion.div variants={RISE}>
            <section className="vw-panel">
              <PanelHead title="Approvals" icon={Gauge} />
              <SettingRow
                label="Approvals expire after"
                hint="A request you have not answered counts as Deny after this long."
                htmlFor="vw-set-ttl"
                error={ttlValid ? undefined : 'Use a whole number of hours from 1 to 72.'}
              >
                <span className="vw-unit">
                  <input
                    id="vw-set-ttl"
                    className="input num vw-input-num"
                    type="number"
                    min={1}
                    max={72}
                    step={1}
                    value={Number.isFinite(draft.approvalTtlHours) ? draft.approvalTtlHours : ''}
                    aria-invalid={!ttlValid}
                    onChange={(e) => set('approvalTtlHours', e.target.value === '' ? Number.NaN : Number(e.target.value))}
                  />
                  <span>hours</span>
                </span>
              </SettingRow>
            </section>
          </motion.div>

          <motion.div variants={RISE}>
            <section className="vw-panel">
              <PanelHead title="Models" icon={Cpu} />
              <SettingRow label="Skill Router" hint="Picks the skills and MCP servers before each run. A fast model is enough." htmlFor="vw-set-router">
                <ModelSelect id="vw-set-router" value={draft.routerModel} onChange={(v) => set('routerModel', v)} />
              </SettingRow>
              <SettingRow label="Chief of Staff" hint="Writes the daily briefing and the update on every task." htmlFor="vw-set-chief">
                <ModelSelect id="vw-set-chief" value={draft.chiefModel} onChange={(v) => set('chiefModel', v)} />
              </SettingRow>
            </section>
          </motion.div>

          <motion.div variants={RISE}>
            <MotionPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <RootsPanel roots={draft.roots} onChange={(r) => set('roots', r)} />
          </motion.div>

          <motion.div variants={RISE}>
            <HouseRulesPanel value={draft.houseRulesFile ?? ''} onChange={(v) => set('houseRulesFile', v)} />
          </motion.div>

          <motion.div variants={RISE}>
            <NotificationsPanel enabled={draft.notifications} onChange={(v) => set('notifications', v)} runs={draft.notifyRuns ?? false} onRuns={(v) => set('notifyRuns', v)} />
          </motion.div>

          <motion.div variants={RISE}>
            <DevicesPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <RequestsSettingsPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <TaskListsPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <NotionPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <WelcomePanel />
          </motion.div>

          <motion.div variants={RISE}>
            <BackupsPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <ActivityPanel />
          </motion.div>

          <motion.div variants={RISE}>
            <DataPanel />
          </motion.div>
        </motion.div>

        <AnimatePresence>
          {dirty ? (
            <motion.div
              className="vw-savebar"
              role="region"
              aria-label="Unsaved changes"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12, transition: { duration: 0.14 } }}
              transition={SPRING}
            >
              <span className="vw-savebar__text">
                {changed.length === 1 ? 'One setting has changed.' : `${changed.length} settings have changed.`}
                {!valid ? ' Fix the highlighted field to save.' : ''}
              </span>
              <Button variant="ghost" onClick={() => setEdits({})} disabled={saving}>
                Discard
              </Button>
              <Button variant="primary" loading={saving} disabled={!valid} onClick={save}>
                Save settings
              </Button>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- pieces

/** When the next briefing runs, and a button to run it now. Switching Autopilot on never runs it by itself. */
function NextBriefing({ settings }: { settings: Settings }) {
  const now = useNow(30_000, true);
  const lastAt = useDashed((s) => s.brief?.at);
  const running = useTriage((s) => s.running);
  const run = useTriage((s) => s.run);
  const nowDate = new Date(now);
  const text = nextTriageText(nextTriage(nowDate, settings, lastAt), nowDate, settings);
  return (
    <SettingRow label="Next briefing" hint={text}>
      <Button variant="secondary" icon={Play} loading={running} onClick={() => void run()} aria-label="Run now (the morning briefing)">
        Run now
      </Button>
    </SettingRow>
  );
}

function SettingRow({ label, hint, htmlFor, error, children }: { label: string; hint?: string; htmlFor?: string; error?: string; children: ReactNode }) {
  return (
    <div className={cx('vw-set', error && 'vw-set--error')}>
      <div className="vw-set__text">
        {htmlFor ? (
          <label className="vw-set__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="vw-set__label">{label}</span>
        )}
        {hint ? <span className="vw-set__hint">{hint}</span> : null}
        {error ? (
          <span className="vw-field__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
      <div className="vw-set__control">{children}</div>
    </div>
  );
}

/**
 * Signed-in devices: Add a device opens the approve list; Sign out every other device makes a new
 * session key after a confirm step. This browser gets the new key in the same answer, so it stays signed in; the
 * desktop shortcut reads the new launch link; every other phone, laptop and browser is signed out at once.
 */
function DevicesPanel() {
  const waiting = usePairingCount();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const signOutOthers = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.post(path(ROUTES.sessionRotate), { confirm: true });
      setConfirming(false);
      useDashed.getState().toast('success', 'Every other browser is signed out. This browser stays signed in, and the desktop shortcut uses the new key.');
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="vw-panel" data-devices-panel>
      <PanelHead title="Signed-in devices" icon={MonitorSmartphone} />
      <SettingRow
        label="Add a device"
        hint="In another browser on this computer, open Dashed and choose Add this device. Type the 6-digit code it shows here to let it in. A code lasts five minutes. Dashed listens on this computer only, so other computers and phones cannot open it."
      >
        {waiting ? <span className="vw-set__state">{waiting} waiting</span> : null}
        <Button variant="quiet" icon={MonitorSmartphone} onClick={() => useDashed.getState().setAddDeviceOpen(true)} data-open-add-device>
          Add a device
        </Button>
      </SettingRow>
      <SettingRow
        label="Sign out every other device"
        hint="Every other browser is signed out at once and needs to be added again. This browser stays signed in."
      >
        <Button variant="danger" icon={LogOut} onClick={() => setConfirming(true)} data-sign-out-others>
          Sign out others
        </Button>
      </SettingRow>
      <Modal open={confirming} onClose={() => (busy ? undefined : setConfirming(false))} label="Sign out every other device" title="Sign out every other device?">
        <div className="vw-mbody">
          <p className="pair-dialog__lead">
            Every other browser signed in to Dashed will be signed out straight away. This browser stays signed in, and the desktop shortcut keeps
            working. To use another browser again, add it with its code.
          </p>
        </div>
        <div className="vw-mfoot pair-dialog__foot">
          <Button variant="quiet" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" icon={LogOut} loading={busy} onClick={() => void signOutOthers()} data-confirm-sign-out>
            Sign out every other device
          </Button>
        </div>
      </Modal>
    </section>
  );
}

/** A small whole-number stepper: minus, the value, plus. Keys and clicks stay inside min and max. */
function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const v = Number.isFinite(value) ? value : min;
  return (
    <div className="vw-stepper" role="group" aria-label={label}>
      <button type="button" aria-label="One fewer" disabled={v <= min} onClick={() => onChange(Math.max(min, v - 1))}>
        <Minus aria-hidden />
      </button>
      <output className="num" aria-live="polite">
        {v}
      </output>
      <button type="button" aria-label="One more" disabled={v >= max} onClick={() => onChange(Math.min(max, v + 1))}>
        <Plus aria-hidden />
      </button>
    </div>
  );
}

const MOTION_OPTIONS: { value: MotionMode; label: string }[] = [
  { value: 'full', label: 'Full' },
  { value: 'reduced', label: 'Reduced' },
];

/** Motion lives on this browser, not in the saved settings, so it takes effect at once. */
function MotionPanel() {
  const mode = useMotionMode();
  const reduced = useMotionReduced();
  const preview = () => {
    useDashed.getState().setView('home');
    startPreview();
  };
  return (
    <section className="vw-panel">
      <PanelHead title="Motion" icon={Sparkles} />
      <SettingRow
        label="Animation"
        hint="Reduced swaps the flying effects, celebrations and camera moves for short fades. Dashed also follows the reduce motion setting on your computer."
      >
        <Segmented value={mode} options={MOTION_OPTIONS} onChange={setMotionMode} label="Animation" />
      </SettingRow>
      {mode === 'full' && reduced ? (
        <p className="vw-set__hint" role="status">
          Your computer is set to reduce motion, so Dashed is showing the reduced version for now.
        </p>
      ) : null}
      <SettingRow label="Preview animations" hint={`A showcase of about ${Math.round(PREVIEW_MS / 1000)} seconds on the Home view. It uses a sample task, so nothing real is created and no run is started. You can stop it at any time.`}>
        <Button variant="quiet" icon={Play} onClick={preview}>
          Preview animations
        </Button>
      </SettingRow>
    </section>
  );
}

function ModelSelect({ id, value, onChange }: { id: string; value: ModelId; onChange: (v: ModelId) => void }) {
  return (
    <Select<ModelId> id={id} wrapClassName="sel--auto" value={value} onChange={onChange} menuMinWidth={240} options={MODELS.map((m) => ({ value: m, label: MODEL_LABELS[m] }))} />
  );
}

function RootsPanel({ roots, onChange }: { roots: string[]; onChange: (r: string[]) => void }) {
  const uid = useId();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
  const add = () => {
    const p = value.trim().replace(/^"(.*)"$/, '$1');
    if (!p) return;
    if (!isAbsolutePath(p)) {
      setError(`Use a full folder path, such as ${examplePath()}.`);
      return;
    }
    if (roots.some((r) => normPath(r) === normPath(p))) {
      setError('That folder is already in the list.');
      return;
    }
    onChange([...roots, p]);
    setValue('');
    setError(undefined);
  };
  return (
    <section className="vw-panel">
      <PanelHead title="Agent folders" count={roots.length} icon={FolderTree} />
      <p className="vw-panel__lead">
        Agents may only read and work inside these folders. A folder that does not exist on this computer is left out when you save. With none listed, Dashed uses its
        default folders.
      </p>
      {roots.length ? (
        <ul className="vw-list vw-roots">
          {roots.map((r) => (
            <li key={r} className="vw-root">
              <span className="mono vw-root__path" title={r}>
                {r}
              </span>
              <IconButton icon={X} label={`Remove ${r}`} onClick={() => onChange(roots.filter((x) => x !== r))} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="vw-muted">No folders listed. Dashed will use its default folders.</p>
      )}
      <div className={cx('vw-root-add', error && 'vw-field--error')}>
        <label className="vw-sr" htmlFor={`${uid}-root`}>
          Folder to add
        </label>
        <input
          id={`${uid}-root`}
          className="input mono"
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={examplePath()}
          aria-invalid={!!error}
          aria-describedby={error ? `${uid}-root-error` : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button variant="quiet" icon={FolderPlus} onClick={add} disabled={!value.trim()}>
          Add folder
        </Button>
      </div>
      {error ? (
        <span className="vw-field__error" id={`${uid}-root-error`} role="alert">
          {error}
        </span>
      ) : null}
    </section>
  );
}

/** An example path in the style of this computer: a drive path on Windows, a plain path elsewhere. */
function rulesPlaceholder(): string {
  return exampleFolder('house-rules.md');
}

function HouseRulesPanel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const uid = useId();
  return (
    <section className="vw-panel">
      <PanelHead title="House rules" icon={FileText} />
      <p className="vw-panel__lead">A Markdown file of rules every agent follows, such as your tone, what never to do and who your customers are.</p>
      <SettingRow
        label="Rules file"
        hint="The full path of a .md file on this computer. Leave it empty for none. Only the first 8 KB is read, and it never loosens the safety rules."
        htmlFor={`${uid}-rules`}
      >
        <input
          id={`${uid}-rules`}
          className="input mono"
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={rulesPlaceholder()}
          onChange={(e) => onChange(e.target.value)}
        />
      </SettingRow>
    </section>
  );
}

function NotificationsPanel({ enabled, onChange, runs, onRuns }: { enabled: boolean; onChange: (v: boolean) => void; runs: boolean; onRuns: (v: boolean) => void }) {
  const perm = useNotificationPermission();
  const [asking, setAsking] = useState(false);
  const browser =
    perm === 'granted'
      ? 'This browser is allowed to show them.'
      : perm === 'denied'
        ? 'This browser blocks them. Allow notifications for this site in the browser settings, then come back.'
        : perm === 'unsupported'
          ? 'This browser cannot show notifications. The tab title still shows how many items need you.'
          : 'This browser has not been asked yet.';
  return (
    <section className="vw-panel">
      <PanelHead title="Notifications" icon={Bell} />
      <SettingRow label="Notify me when something needs me" hint="A desktop notification for each new item in Needs you while Dashed is in the background.">
        <span className="vw-set__state">{enabled ? 'On' : 'Off'}</span>
        <Toggle checked={enabled} onChange={onChange} label="Notify me when something needs me" />
      </SettingRow>
      <SettingRow label="Notify me when a run finishes or fails" hint="Off unless you turn it on. One desktop notification per run, only while Dashed is in the background.">
        <span className="vw-set__state">{runs ? 'On' : 'Off'}</span>
        <Toggle checked={runs} onChange={onRuns} label="Notify me when a run finishes or fails" />
      </SettingRow>
      <SettingRow label="Browser permission" hint={browser}>
        {perm === 'default' ? (
          <Button
            variant="quiet"
            loading={asking}
            onClick={async () => {
              setAsking(true);
              await requestNotificationPermission();
              setAsking(false);
            }}
          >
            Allow notifications
          </Button>
        ) : (
          <span className={cx('vw-state', `vw-state--${perm === 'granted' ? 'mint' : perm === 'denied' ? 'amber' : 'neutral'}`)}>
            <span className="vw-state__dot" aria-hidden />
            {perm === 'granted' ? 'Allowed' : perm === 'denied' ? 'Blocked' : 'Not available'}
          </span>
        )}
      </SettingRow>
    </section>
  );
}

/**
 * Your Claude Code: what Dashed found when it asked your own Claude Code (no tokens spent), the session hook, and the
 * three choices that decide how agents use it. The answer is cached for a minute on the server; Refresh asks again.
 */
function ClaudeCodePanel({ draft, set }: { draft: Settings; set: <K extends keyof Settings>(key: K, value: Settings[K]) => void }) {
  const status = useDashed((s) => s.status);
  const [info, setInfo] = useState<ConnectionInfo | undefined>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState('');
  const [hookBusy, setHookBusy] = useState(false);

  const load = async (refresh: boolean) => {
    setLoading(true);
    setFailed('');
    try {
      const next = await (refresh ? api.post<ConnectionInfo>(path(ROUTES.connectionRefresh)) : api.get<ConnectionInfo>(path(ROUTES.connection)));
      setInfo(next);
    } catch (err) {
      // No stale answer may sit beside "Not answering".
      setInfo(undefined);
      setFailed(errorText(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(false);
  }, []);

  const hook = status?.sessionsHook;
  const claude = status?.claude;
  const limit = claude?.rateLimit;

  const applyHook = async (install: boolean) => {
    setHookBusy(true);
    const st = useDashed.getState();
    try {
      const res = await api.post<IntegrationStatus['sessionsHook']>(path(ROUTES.sessionsHook), { install });
      const cur = useDashed.getState().status;
      if (cur && res && typeof res.installed === 'boolean') st.apply({ t: 'status', status: { ...cur, sessionsHook: res } });
      st.toast('success', install ? 'The session hook is installed. Sessions that wait for you now appear in Needs you.' : 'The session hook is removed. Sessions no longer report to Dashed.');
    } catch (err) {
      st.toast('error', `${install ? 'The hook was not installed' : 'The hook was not removed'}. ${errorText(err)}`);
    } finally {
      setHookBusy(false);
    }
  };

  // A billing refusal means Claude Code answered (the probe reached its start-up message) but your sign-in source is not the one
  // you chose: that is a sign-in problem, not a failure to read. A real read failure has no sign-in and no version.
  const refused = !failed && info?.state === 'error' && info.signedIn;
  const bad = !!failed || (info?.state === 'error' && !refused);
  const found: Word = failed
    ? { word: 'Not answering', tone: 'coral' }
    : !info
      ? { word: 'Checking', tone: 'neutral' }
      : refused || info.cliVersion
        ? { word: 'Found', tone: 'mint' }
        : info.state === 'error'
          ? { word: 'Problem', tone: 'coral' }
          : { word: 'Not found', tone: 'coral' };
  const signed: Word = failed
    ? { word: 'Not known', tone: 'neutral' }
    : !info
      ? { word: 'Checking', tone: 'neutral' }
      : refused
        ? { word: 'Needs a change', tone: 'coral' }
        : info.state === 'error'
          ? { word: 'Not known', tone: 'neutral' }
          : info.signedIn
            ? { word: 'Signed in', tone: 'mint' }
            : { word: 'Not signed in', tone: 'amber' };

  return (
    <section className="vw-panel" aria-label="Your Claude Code">
      <PanelHead title="Your Claude Code" icon={Plug} />
      <ul className="vw-list">
        <Connection
          name="Claude Code"
          word={found}
          detail={
            failed
              ? `Dashed could not ask Claude Code. ${failed}`
              : info?.state === 'error' && !refused
                ? info.detail
                : info?.cliVersion
                  ? `Version ${info.cliVersion}. Agents run on your own Claude Code setup, so your CLAUDE.md files, skills, plugins and settings apply.`
                  : 'Dashed asks Claude Code for its details when you open Settings.'
          }
          checkedAt={info?.checkedAt}
          action={
            <Button variant="quiet" icon={RefreshCw} loading={loading} onClick={() => void load(true)}>
              Refresh
            </Button>
          }
        />
        <Connection
          name="Sign-in"
          word={signed}
          detail={
            failed || !info
              ? undefined
              : refused
                ? info.detail
                : info.state === 'error'
                  ? undefined
                  : !info.signedIn
                    ? info.detail || 'Open a terminal, run claude, and sign in. Then press Refresh.'
                    : `Signed in with ${info.authSource === 'API key' ? 'an API key' : 'your Claude Code sign-in'}${info.plan ? ` on the ${info.plan} plan` : ''}.`
          }
          extra={
            limit?.status === 'rejected' ? (
              <span className="vw-coral">
                Plan limit reached.{limit.resetsAt ? ` New runs wait until ${clockTime(limit.resetsAt)}.` : ' New runs wait until it resets.'}
              </span>
            ) : limit?.status === 'allowed_warning' ? (
              <span className="vw-amber">Close to the plan limit, so Autopilot will not start new work.</span>
            ) : null
          }
        />
        <Connection
          name="Billing source"
          word={info?.signedIn ? { word: info.authSource ?? 'Unknown', tone: 'neutral' } : { word: 'Not known yet', tone: 'neutral' }}
          detail={
            info?.signedIn
              ? info.authSource === 'API key'
                ? 'Runs are billed to your Anthropic API account.'
                : 'Runs count against your Claude plan.'
              : undefined
          }
        />
        <Connection
          name="What Dashed found"
          word={bad ? { word: 'Not read', tone: 'neutral' } : info ? { word: 'Read', tone: 'mint' } : { word: 'Checking', tone: 'neutral' }}
          detail={
            bad
              ? 'Dashed could not read your skills, MCP servers and plugins. Fix the problem above, then press Refresh.'
              : info
                ? `${info.skills} ${info.skills === 1 ? 'skill' : 'skills'}, ${info.mcpServers} MCP ${info.mcpServers === 1 ? 'server' : 'servers'} and ${info.plugins} ${info.plugins === 1 ? 'plugin' : 'plugins'} ${info.skills + info.mcpServers + info.plugins === 1 ? 'is' : 'are'} available to agents.`
                : undefined
          }
        />
        <Connection
          name="Session hook"
          word={hook?.installed ? { word: 'Installed', tone: 'mint' } : { word: 'Not installed', tone: 'neutral' }}
          detail={
            hook?.installed
              ? 'Sessions that are waiting for you appear in Needs you. Dashed added one small hook to your Claude Code settings and kept a backup first.'
              : 'Install the session hook so sessions that are waiting for you appear in Needs you. Dashed keeps a backup of your Claude Code settings first.'
          }
          checkedAt={hook?.lastEventAt}
          checkedLabel="Last heard from a session"
          action={
            hook?.installed ? (
              <Button variant="quiet" loading={hookBusy} onClick={() => void applyHook(false)}>
                Remove session hook
              </Button>
            ) : (
              <Button variant="quiet" loading={hookBusy} onClick={() => void applyHook(true)}>
                Install session hook
              </Button>
            )
          }
        />
      </ul>
      <SettingRow
        label="Use all my MCP servers"
        hint="Agents can use the MCP servers you already set up in Claude Code, including the ones from your plugins and trusted projects. All of them load into every run, which uses more of the model's context, and anything that changes data still asks you first. Agents ask you before they send, post or share anything through your connected tools. Work started from a request or a tracker task uses only the servers set on its agent. Turn this off to let agents use only the servers Dashed picks for each task."
      >
        <span className="vw-set__state">{draft.useAllMcpServers ? 'On' : 'Off'}</span>
        <Toggle checked={draft.useAllMcpServers} onChange={(v) => set('useAllMcpServers', v)} label="Use all my MCP servers" />
      </SettingRow>
      <SettingRow
        label="claude.ai connectors"
        hint="Agents can use the connectors you set up at claude.ai, such as your calendar or documents. Turn this off to keep them out of every run."
      >
        <span className="vw-set__state">{draft.claudeAiConnectors ? 'On' : 'Off'}</span>
        <Toggle checked={draft.claudeAiConnectors} onChange={(v) => set('claudeAiConnectors', v)} label="claude.ai connectors" />
      </SettingRow>
      <SettingRow
        label="Billing"
        hint={
          draft.billing === 'apiKey'
            ? 'Runs are billed to your Anthropic API account, not your Claude plan. Dashed passes the ANTHROPIC_API_KEY from your environment to Claude Code.'
            : 'Runs use your Claude sign-in and count against your plan. If an API key would be used instead, Dashed stops the run and tells you.'
        }
      >
        <Segmented
          label="Billing"
          value={draft.billing}
          options={[
            { value: 'subscription', label: 'Claude plan' },
            { value: 'apiKey', label: 'API key' },
          ]}
          onChange={(v) => set('billing', v)}
        />
      </SettingRow>
    </section>
  );
}

function Connection({
  name,
  word,
  detail,
  checkedAt,
  checkedLabel = 'Checked',
  action,
  extra,
}: {
  name: string;
  word: Word;
  detail?: string;
  checkedAt?: string;
  checkedLabel?: string;
  action?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <li className="vw-conn">
      <div className="vw-conn__main">
        <div className="vw-conn__line">
          <span className="vw-conn__name">{name}</span>
          <span className={cx('vw-state', `vw-state--${word.tone}`)}>
            <span className="vw-state__dot" aria-hidden />
            {word.word}
          </span>
        </div>
        {detail ? <p className="vw-conn__detail">{detail}</p> : null}
        {extra ? <p className="vw-conn__detail">{extra}</p> : null}
        {checkedAt ? (
          <p className="vw-conn__when">
            {checkedLabel} <TimeAgo iso={checkedAt} />
          </p>
        ) : null}
      </div>
      {action ? <div className="vw-conn__action">{action}</div> : null}
    </li>
  );
}

function PathRow({ label, value, icon: Icon }: { label: string; value: string; icon: LucideIcon }) {
  return (
    <li className="vw-pathrow">
      <Icon aria-hidden className="vw-pathrow__icon" />
      <div className="vw-pathrow__main">
        <span className="vw-pathrow__label">{label}</span>
        <span className="mono vw-pathrow__value">{value}</span>
      </div>
      <IconButton
        icon={Copy}
        label={`Copy the ${label.toLowerCase()} path`}
        onClick={() => void copyText(value, `Copied. ${pasteIntoHint()}`)}
      />
    </li>
  );
}

/** Runs the first-run welcome again. Setting welcomeDone to false is all it takes: the welcome opens as soon as Settings says so. */
function WelcomePanel() {
  const [busy, setBusy] = useState(false);
  return (
    <section className="vw-panel" aria-label="The welcome">
      <PanelHead title="The welcome" icon={Sparkles} />
      <p className="vw-panel__lead">
        The welcome walks through your Claude Code connection, what Dashed found, your work folders and the two optional extras. Run it again whenever you like. Nothing you
        already set up is changed unless you change it.
      </p>
      <div>
        <Button
          variant="quiet"
          icon={Play}
          loading={busy}
          onClick={async (e) => {
            rememberFocusTarget(e.currentTarget);
            setBusy(true);
            if (await saveSettings({ welcomeDone: false })) requestWelcome();
            setBusy(false);
          }}
        >
          Run the welcome again
        </Button>
      </div>
    </section>
  );
}

function DataPanel() {
  const stats = useDashed((s) => s.stats);
  return (
    <section className="vw-panel tone-black">
      <PanelHead title="Data on this computer" icon={Database} />
      <p className="vw-panel__lead">
        Settings, agents, runs and logs stay on this computer, outside OneDrive and outside the project, because run logs can hold whatever an agent read.
      </p>
      <ul className="vw-list">
        <PathRow label="Data folder" value={dataFolderText()} icon={Database} />
        <PathRow label="Logs folder" value={logsFolderText()} icon={FolderTree} />
      </ul>
      {stats ? (
        <p className="vw-muted vw-panel__foot">
          Dashed found {stats.skills} skills and {stats.mcpServers} MCP servers on this computer.
        </p>
      ) : null}
      {isWindows ? null : (
        <p className="vw-muted vw-panel__foot">
          A program started from the Dock or a launcher does not see what your shell profile exports. To give Dashed NOTION_TOKEN or ANTHROPIC_API_KEY, put one NAME=value
          per line in a file named env in the data folder, then run chmod 600 on it. Dashed skips the file if anyone else can read it.
        </p>
      )}
    </section>
  );
}
