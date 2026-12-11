// Import agents from Claude Code agent files, plugin agents (ruflo included), CrewAI YAML or AutoGen
// JSON. Imported agents always start as "Looks and reports" until you change them in the editor.
import { useDeferredValue, useMemo, useState } from 'react';
import { CircleCheck, Import, Info, Search, X } from 'lucide-react';
import { ROUTES, type ImportRequest, type ImportResponse, type ImportSource } from '../../../shared/api.ts';
import type { AgentDef } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { AgentAvatar, Button, Empty, IconButton, Modal, Segmented, Spinner, cx, shortPath } from '../ui/kit.tsx';
import { Badge } from './vwKit.tsx';
import { PERMISSION_LABEL } from './AgentWizard.tsx';
import { FocusScope, useApiGet } from './SkillPicker.tsx';
import './views.css';

type Tab = 'claude-code' | 'plugin' | 'crewai' | 'autogen';

interface Outcome {
  agents: AgentDef[];
  warnings: string[];
  failed: string[];
}

const NO_SOURCES: ImportSource[] = [];

const CREWAI_SAMPLE = `researcher:
  role: Market researcher
  goal: Find what clients ask about refinancing
  backstory: You read forums and summarise the questions.`;

const AUTOGEN_SAMPLE = `{
  "name": "reviewer",
  "system_message": "You review drafts for accuracy and plain English."
}`;

export function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('claude-code');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [yaml, setYaml] = useState('');
  const [json, setJson] = useState('');
  const [pasteError, setPasteError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const sources = useApiGet<{ items: ImportSource[] }>(open ? path(ROUTES.agentsImportSources) : null);
  const q = useDeferredValue(query.trim().toLowerCase());

  // Start fresh every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTab('claude-code');
      setPicked(new Set());
      setQuery('');
      setYaml('');
      setJson('');
      setPasteError(undefined);
      setBusy(false);
      setOutcome(null);
    }
  }

  const all = sources.data?.items ?? NO_SOURCES;
  const counts = useMemo(
    () => ({
      'claude-code': all.filter((s) => s.kind === 'claude-code' && !s.alreadyImported).length,
      plugin: all.filter((s) => s.kind === 'plugin' && !s.alreadyImported).length,
    }),
    [all],
  );
  const list = useMemo(
    () =>
      all
        .filter((s) => s.kind === tab)
        .filter((s) => !q || `${s.name} ${s.description} ${s.plugin ?? ''}`.toLowerCase().includes(q))
        .sort((a, b) => Number(a.alreadyImported) - Number(b.alreadyImported) || a.name.localeCompare(b.name)),
    [all, tab, q],
  );
  const pickable = list.filter((s) => !s.alreadyImported);
  const pickedTotal = all.filter((s) => picked.has(s.id) && !s.alreadyImported).length;
  const isList = tab === 'claude-code' || tab === 'plugin';

  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allPickedHere = pickable.length > 0 && pickable.every((s) => picked.has(s.id));
  const pickAllHere = () =>
    setPicked((cur) => {
      const next = new Set(cur);
      for (const s of pickable) {
        if (allPickedHere) next.delete(s.id);
        else next.add(s.id);
      }
      return next;
    });

  const runImport = async () => {
    let jobs: { req: ImportRequest; label: string }[];
    if (tab === 'crewai') {
      if (!yaml.trim()) {
        setPasteError('Paste the CrewAI YAML first.');
        return;
      }
      jobs = [{ req: { kind: 'crewai', yaml }, label: 'The CrewAI YAML' }];
    } else if (tab === 'autogen') {
      if (!json.trim()) {
        setPasteError('Paste the AutoGen JSON first.');
        return;
      }
      try {
        JSON.parse(json);
      } catch {
        setPasteError('This is not valid JSON. Check for a missing comma, bracket or quote.');
        return;
      }
      jobs = [{ req: { kind: 'autogen', json }, label: 'The AutoGen JSON' }];
    } else {
      jobs = all.filter((s) => picked.has(s.id) && !s.alreadyImported).map((s) => ({ req: { kind: s.kind, path: s.id }, label: s.name }));
      if (!jobs.length) return;
    }

    setBusy(true);
    setPasteError(undefined);
    const out: Outcome = { agents: [], warnings: [], failed: [] };
    const st = useDashed.getState();
    for (const job of jobs) {
      try {
        const res = await api.post<ImportResponse>(path(ROUTES.agentsImport), job.req);
        for (const agent of res?.agents ?? []) {
          out.agents.push(agent);
          st.apply({ t: 'agent', agent });
        }
        out.warnings.push(...(res?.warnings ?? []));
      } catch (err) {
        out.failed.push(`${job.label}: ${errorText(err)}`);
      }
    }
    setBusy(false);
    setOutcome(out);
    setPicked(new Set());
    sources.reload();
    if (out.agents.length) st.toast('success', `Imported ${out.agents.length} ${out.agents.length === 1 ? 'agent' : 'agents'}.`);
    else if (out.failed.length) st.toast('error', 'Nothing was imported. The reasons are listed in the import window.');
  };

  const edit = (agentId: string) => useDashed.getState().openAgentEditor({ mode: 'edit', agentId });

  const tabs: { value: Tab; label: string }[] = [
    { value: 'claude-code', label: counts['claude-code'] ? `Claude Code (${counts['claude-code']})` : 'Claude Code' },
    { value: 'plugin', label: counts.plugin ? `Plugins (${counts.plugin})` : 'Plugins' },
    { value: 'crewai', label: 'CrewAI YAML' },
    { value: 'autogen', label: 'AutoGen JSON' },
  ];

  return (
    <Modal open={open} onClose={onClose} label="Import agents">
      <FocusScope active={open}>
        <div className="vw-mhead">
          <span className="vw-mhead__icon" aria-hidden>
            <Import />
          </span>
          <div className="vw-mhead__text">
            <h2>Import agents</h2>
            <p>Bring in agents you already have. Each one becomes a Dashed agent with its own brief.</p>
          </div>
          <IconButton icon={X} label="Close" className="vw-mhead__close" onClick={onClose} />
        </div>

        {outcome ? (
          <div className="vw-mbody">
            {outcome.agents.length ? (
              <>
                <p className="vw-outcome">
                  <CircleCheck aria-hidden />
                  <span>
                    Imported {outcome.agents.length} {outcome.agents.length === 1 ? 'agent' : 'agents'}. They start as {PERMISSION_LABEL.read}, so they cannot
                    change files until you edit them.
                  </span>
                </p>
                <ul className="vw-list">
                  {outcome.agents.map((a) => (
                    <li key={a.id} className="vw-imported">
                      <AgentAvatar agent={a} size={36} />
                      <div className="vw-imported__text">
                        <div className="vw-strong">{a.name}</div>
                        <div className="vw-muted vw-clamp2">{a.role}</div>
                      </div>
                      <Button variant="quiet" onClick={() => edit(a.id)}>
                        Edit
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Empty icon={Info} title="Nothing was imported">
                The reasons are below. Fix the source and try again.
              </Empty>
            )}
            {outcome.warnings.length ? (
              <div className="vw-notes vw-notes--amber">
                <h3>Worth checking</h3>
                <ul>
                  {outcome.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {outcome.failed.length ? (
              <div className="vw-notes vw-notes--coral">
                <h3>Not imported</h3>
                <ul>
                  {outcome.failed.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="vw-mbody">
            <div className="vw-tabs">
              <Segmented
                label="Import from"
                value={tab}
                options={tabs}
                onChange={(v) => {
                  setTab(v);
                  setPasteError(undefined);
                }}
              />
            </div>
            <p className="vw-notice">
              <Info aria-hidden />
              <span>Imported agents start as {PERMISSION_LABEL.read}. They cannot change files until you edit them and choose otherwise.</span>
            </p>

            {isList ? (
              <>
                <div className="vw-skills__bar">
                  <label className="vw-search vw-search--grow">
                    <Search aria-hidden />
                    <input
                      className="input"
                      type="search"
                      placeholder={tab === 'plugin' ? 'Search plugin agents' : 'Search Claude Code agents'}
                      aria-label="Search agents to import"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <Button variant="quiet" onClick={pickAllHere} disabled={!pickable.length || busy}>
                    {allPickedHere ? 'Clear these' : `Select all (${pickable.length})`}
                  </Button>
                </div>
                {sources.loading && !sources.data ? (
                  <div className="vw-skills__state">
                    <Spinner />
                    <span>Looking for agents on this computer.</span>
                  </div>
                ) : sources.error && !sources.data ? (
                  <div className="vw-skills__state">
                    <span>Dashed could not list the agents. {sources.error}</span>
                    <Button size="sm" onClick={sources.reload}>
                      Try again
                    </Button>
                  </div>
                ) : !list.length ? (
                  <Empty icon={Import} title={q ? 'No agents match that search' : tab === 'plugin' ? 'No plugin agents found' : 'No Claude Code agents found'}>
                    {q
                      ? 'Try fewer or different words.'
                      : tab === 'plugin'
                        ? 'Agents that ship with your Claude Code plugins, such as ruflo, show up here.'
                        : 'Agent files in your Claude Code agents folder show up here.'}
                  </Empty>
                ) : (
                  <ul className="vw-list vw-import-list" aria-label="Agents you can import">
                    {list.map((s) => (
                      <li key={s.id}>
                        <label className={cx('vw-check', s.alreadyImported && 'vw-check--locked')}>
                          <input
                            type="checkbox"
                            checked={s.alreadyImported || picked.has(s.id)}
                            disabled={s.alreadyImported || busy}
                            onChange={() => toggle(s.id)}
                          />
                          <span className="vw-check__body">
                            <span className="vw-check__title">
                              {s.name}
                              {s.plugin ? <Badge>{s.plugin}</Badge> : null}
                              {s.alreadyImported ? <Badge tone="mint">Already imported</Badge> : null}
                            </span>
                            {s.description ? <span className="vw-check__hint vw-clamp2">{s.description}</span> : null}
                            <span className="vw-check__path mono" title={s.id}>
                              {shortPath(s.id)}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className={cx('field', pasteError && 'vw-field--error')}>
                <label className="field__label" htmlFor="vw-import-paste">
                  {tab === 'crewai' ? 'CrewAI agents YAML' : 'AutoGen agent JSON'}
                </label>
                <textarea
                  id="vw-import-paste"
                  className="textarea mono vw-paste"
                  spellCheck={false}
                  rows={12}
                  value={tab === 'crewai' ? yaml : json}
                  placeholder={tab === 'crewai' ? CREWAI_SAMPLE : AUTOGEN_SAMPLE}
                  aria-invalid={!!pasteError}
                  aria-describedby="vw-import-paste-hint"
                  onChange={(e) => {
                    setPasteError(undefined);
                    if (tab === 'crewai') setYaml(e.target.value);
                    else setJson(e.target.value);
                  }}
                />
                {pasteError ? (
                  <span className="vw-field__error" id="vw-import-paste-hint" role="alert">
                    {pasteError}
                  </span>
                ) : (
                  <span className="field__hint" id="vw-import-paste-hint">
                    {tab === 'crewai'
                      ? 'Paste the contents of a CrewAI agents.yaml file. Each agent becomes a Dashed agent.'
                      : 'Paste an AutoGen agent or team configuration. Each agent becomes a Dashed agent.'}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="vw-mfoot">
          {outcome ? (
            <>
              <Button variant="ghost" onClick={() => setOutcome(null)}>
                Import more
              </Button>
              <span className="vw-spacer" />
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <span className="vw-spacer" />
              {isList ? (
                <Button variant="accent" icon={Import} loading={busy} disabled={!pickedTotal} onClick={runImport}>
                  {pickedTotal ? `Import ${pickedTotal} ${pickedTotal === 1 ? 'agent' : 'agents'}` : 'Choose agents to import'}
                </Button>
              ) : (
                <Button variant="accent" icon={Import} loading={busy} onClick={runImport}>
                  Import
                </Button>
              )}
            </>
          )}
        </div>
      </FocusScope>
    </Modal>
  );
}
