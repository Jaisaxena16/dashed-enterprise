// Dashed composition root: builds every module, wires the routes, starts the server.
// Start: npm run dev (development, Vite middleware) or npm start (build + serve).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ServerEvent, Snapshot } from '../shared/api.ts';
import { PORT, ROUTES } from '../shared/api.ts';
import type { IntegrationStatus, NeedItem, RequestStatus, Settings } from '../shared/types.ts';
import { checkRequestDesk } from '../shared/request-desk.ts';
import { DEFAULT_SETTINGS, OPEN_JOB_STATES, REQUEST_STATUSES, migrateSettings, isOpenRun } from '../shared/types.ts';
import type { ChainMove, Dispatcher, JobMove, Runner, Sessions, StructuredFn } from './contracts.ts';
import { Bus, redactEvent } from './events.ts';
import { HttpError, RAW, Router, createApp, healthId, safeEqual } from './http.ts';
import { checkHouseRulesFile, setHouseRulesFile } from './agents/rules.ts';
import { createLogger } from './log.ts';
import {
  DATA_DIR,
  DIST_DIR,
  LOGS_DIR,
  OUTPUTS_DIR,
  PROJECT_DIR,
  RUNS_DIR,
  WORKTREES_DIR,
  canonical,
  dataPath,
  defaultRoots,
  ensureDir,
  ensurePrivateDir,
  exists,
} from './paths.ts';
import { isAbsolutePath, openUrl } from './platform.ts';
import { primeEnvSecrets, redact } from './redact.ts';
import { readRunFile, revealRunFile } from './run-files.ts';
import { JsonStore } from './store.ts';
import { AUDIT_MAX_LIMIT, auditToCsv, auditToJsonl, createAudit, currentActor, runAs, settingsDiff } from './audit.ts';
import { createSettingsSaver } from './settings-saver.ts';
import { auditAgents, auditBus, auditNotStarted, auditTasks, createBackupService } from './audit-wire.ts';
import { createNotices } from './notices.ts';
import { rootsFromInput } from './settings-input.ts';
import { VERSION } from './version.ts';
import { createPolicy, setDashedPortSource } from './agents/policy.ts';
import { createRunner } from './agents/runner.ts';
import { isGitRepo } from './agents/worktree.ts';
import { createDashedTools } from './agents/dashed-tools.ts';
import { createRegistry } from './agents/registry.ts';
import { createCatalogue } from './skills/catalogue.ts';
import { createRouter } from './skills/router.ts';
import { createTasksWith } from './integrations/notion.ts';
import { createDispatcher } from './dispatch.ts';
import { createRequests } from './integrations/requests.ts';
import { createRequestDesk } from './request-desk.ts';
import { createSessions } from './integrations/sessions.ts';
import { createVsCode } from './integrations/vscode.ts';
import { createOrchestrator } from './orchestrator.ts';
import { createSchedules, releaseSchedulerLock } from './schedules.ts';
import { createResults } from './results.ts';
import { createProjects, type Projects } from './projects.ts';
import { createLimits, type Limits } from './limits.ts';
import { createAlerts } from './alerts.ts';
import { createReports } from './reports.ts';
import { checkLimits, nextDayStart, nextMonthStart, startKind } from '../shared/limits.ts';
import { fillUserEnv } from './user-env.ts';
import { scriptedRunner } from './test-mode.ts';
import { SERVICE_DESK_ID, createServiceDesk } from './service-desk.ts';
import { createPairing } from './pairing.ts';
import { cleanAttachmentIds } from './attachments.ts';
import { createUploads, serveUploadRaw } from './uploads.ts';
import { createSessionKeys } from './session-keys.ts';
import { createSdkUsageFetcher, createUsageRefresher } from './claude-usage.ts';
import { createConnection } from './connection.ts';
import { DraftLimiter, cleanAnswers, draftChain, vagueQuestions } from './drafting.ts';

const DEV = process.argv.includes('--dev');
const NO_OPEN = process.argv.includes('--no-open') || process.env.DASHED_NO_OPEN === '1';

fillUserEnv();
primeEnvSecrets();
try {
  ensurePrivateDir(DATA_DIR);
  for (const d of [DATA_DIR, OUTPUTS_DIR, WORKTREES_DIR, RUNS_DIR, LOGS_DIR]) ensureDir(d);
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  const why = code === 'ENOTDIR' || code === 'EEXIST' ? 'a file, not a folder, is in the way' : code === 'EACCES' || code === 'EPERM' || code === 'EROFS' ? 'it is read-only or Dashed is not allowed to write there' : 'it could not be made';
  console.error(`Dashed cannot use ${DATA_DIR} as its data folder: ${why}. Set DASHED_DATA_DIR to a folder you can write to, or fix that folder, then try again.`);
  process.exit(1);
}
const log = createLogger();
const store = new JsonStore(DATA_DIR, { log });
const audit = createAudit({ dir: dataPath('audit'), log });

// ---------------------------------------------------------------- settings and tokens

const customAgentCount = (() => {
  const raw = store.read<{ custom?: unknown[] } | null>('agents', null);
  return Array.isArray(raw?.custom) ? raw.custom.length : 0;
})();
let settings: Settings = migrateSettings(store.read<Partial<Settings>>('settings', {}), customAgentCount);
if (!settings.roots?.length) settings.roots = defaultRoots();
{
  // A saved path may have moved or been deleted since: check it again and carry on without it if it fails.
  const saved = checkHouseRulesFile(settings.houseRulesFile);
  if (!saved.ok) log.warn('The saved house rules file is not usable, so agents run without it.', { error: saved.error });
  settings.houseRulesFile = saved.ok ? saved.value : '';
  setHouseRulesFile(settings.houseRulesFile, log);
}
const getSettings = () => settings;
/** Saves Settings and takes a failed save back to the last copy that reached the disk, even when two saves overlapped. */
const settingsSaver = createSettingsSaver<Settings>({ store, get: () => settings, set: (v) => void (settings = v), initial: settings, log });

function token(name: string): string {
  const file = path.join(DATA_DIR, name);
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t.length >= 32) return t;
  } catch {
    /* create below */
  }
  const t = randomBytes(32).toString('hex');
  fs.writeFileSync(file, t, { encoding: 'utf8', mode: 0o600 });
  return t;
}
// session.token and launch.url (server/session-keys.ts): "Sign out every other device" rewrites both.
const sessionKeys = createSessionKeys(DATA_DIR, PORT);
const hookToken = token('hook.token');
/** Made fresh at every start and written to stop.token once the port is ours: npm run stop reads it (POST /api/internal/stop). */
const stopToken = randomBytes(32).toString('hex');

// ---------------------------------------------------------------- modules

const bus = new Bus();
// Notices: a damaged data file that was set aside shows in the app until it is dismissed, and goes in the audit trail.
const notices = createNotices({ store, bus, log });
store.onNotice((n) => {
  notices.add({ kind: n.kind, text: n.text });
  audit.record('data.recovered', 'system', n.text, { store: n.name }, n.keptAs ? { keptAs: n.keptAs } : undefined);
});
const backups = createBackupService({ dataDir: DATA_DIR, version: VERSION, audit, log });
let runner!: Runner;
let limits!: Limits;
let projects!: Projects;
let sessions!: Sessions;
const structured: StructuredFn = (req) => runner.structured(req);
const base = { store, bus, log, settings: getSettings };

const catalogue = await createCatalogue({ log, workFolders: () => settings.roots ?? [] });
const skillRouter = createRouter({ log, catalogue, structured, settings: getSettings });
const registry = auditAgents(await createRegistry({ ...base, catalogue, router: skillRouter, structured }), audit);
const policy = createPolicy();
/** Saves part of Settings (the task lists, the Notion choice) and tells the web app. */
async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const prev = settings;
  const next: Settings = { ...settings, ...patch };
  if ('notion' in patch && patch.notion === undefined) delete next.notion;
  await settingsSaver.save(next);
  recordSettingsChange(prev, settings);
  bus.emit({ t: 'settings', settings });
  return settings;
}
/** One line in the audit trail naming what changed in Settings (never the values of secret-like keys). */
function recordSettingsChange(prev: Settings, next: Settings): void {
  const d = settingsDiff(prev, next);
  if (d.keys.length) audit.record('settings.changed', currentActor(), `Settings changed: ${d.keys.join(', ')}.`, undefined, { changes: d.changes });
}
const tasks = auditTasks(createTasksWith(base, { updateSettings }), audit);
sessions = createSessions({
  ...base,
  raiseNeed: (n) => runner.raiseNeed(n),
  decideNeed: (id, decision) => runner.decide(id, decision),
  needs: () => runner.needs(),
  hookToken,
});
// The Chief of Staff's dispatcher.
let dispatcher: Dispatcher | undefined;
const dashedTools = createDashedTools({ log, tasks, sessions, dispatcher: () => dispatcher, projects: () => projects, runAs });
// Uploaded files (server/uploads.ts): any type, size cap from Settings.
const uploads = createUploads({
  dir: dataPath('uploads'),
  maxBytes: () => clampInt(settings.uploadMaxMb, 1, 4096, DEFAULT_SETTINGS.uploadMaxMb) * 1024 * 1024,
  log,
});
runner = createRunner({
  ...base,
  registry,
  policy,
  catalogue,
  router: skillRouter,
  dashedTools,
  tasks,
  uploads,
  // Spending limits, the plan guard and quiet hours (server/limits.ts): work Dashed starts on its own is held, not dropped.
  startGate: (input) => limits.gate(input),
  // Project memory: the owner's notes go into the prompt of every run that matches a project (server/projects.ts).
  projects: () => projects,
  allowanceUsd: (agentId) => limits.allowance(agentId),
  onHold: (run, check) => limits.onHold(run, check),
  onRelease: (run) => limits.onRelease(run),
  onDropHeld: (run) => limits.onDrop(run),
  // Start on a proposal that started nothing: the trail says so, and never records it as an approval.
  onProposalNotStarted: (need, reason) => auditNotStarted(audit, need, reason),
});
limits = createLimits({ ...base, runner, registry, audit, startHeldSchedule: (id) => schedules.startHeld(id) });
auditBus(bus, audit, { runs: runner.list(), needs: runner.needs() });
const vscode = createVsCode({ log, settings: getSettings });
const orchestrator = createOrchestrator({
  ...base,
  runner,
  registry,
  tasks,
  sessions,
  structured,
  gateOwner: (agentId, startAnyway) => limits.gateOwner(agentId, startAnyway),
  held: (origin) => !limits.check(origin).ok,
});
dispatcher = createDispatcher({
  ...base,
  runner,
  registry,
  folderForTask: (taskId) => {
    const task = tasks.get(taskId);
    return task ? orchestrator.folderFor(task) : undefined;
  },
});
const jobs = dispatcher;
// Schedules: repeating work for an agent. They share the orchestrator's minute tick (the briefing is one of them), and the limits
// feature will fill in canStart. Autopilot is the master switch (server/schedules.ts).
const schedules = createSchedules({
  ...base,
  runner,
  registry,
  tasks,
  audit,
  updateSettings,
  runBriefing: () => orchestrator.triage({}),
  briefingAt: () => orchestrator.brief()?.at,
  canStart: (origin, agentId) => limits.check(origin, agentId),
  lockFile: dataPath('scheduler.lock'),
  holds: { held: (s, check) => limits.holdSchedule(s, check), released: (id) => limits.releaseSchedule(id) },
});
// Alerts when you are away (F3) and the weekly report (F4).
const alerts = createAlerts({ ...base, runner, registry, audit });
const reports = createReports({ ...base, audit, runner, registry, alerts, spendBetween: (from, to) => limits.spendBetween(from, to) });
orchestrator.onTick(() => schedules.tick());
orchestrator.onTick(() => limits.tick());
orchestrator.onTick(() => alerts.tick());
orchestrator.onTick(() => reports.tick());
// Results come back to the task: a finished run leaves its answer there, with Accept and Send back (server/results.ts).
const results = createResults({ ...base, runner, tasks, audit });
// Project memory: notes per project, a version history, and the Needs you items agents' suggestions become (server/projects.ts).
projects = createProjects({ ...base, dir: dataPath('projects'), runner, tasks, audit });
const requests = createRequests(base);
const serviceDesk = createServiceDesk({ ...base, runner, registry, requests, structured });
// The request desk: the form other people use to send requests, on its own port (server/request-desk.ts).
const requestDesk = createRequestDesk({ requests, settings: getSettings, dataDir: DATA_DIR, log,
  onChange: () => pushStatus(),
  // A new port or bind that could not start: the old one keeps serving, so the saved settings go back to match it.
  onRollback: (prev) => {
    settings = { ...settings, requestDesk: { ...settings.requestDesk, ...prev } };
    settingsSaver.saveCurrentInBackground();
    bus.emit({ t: 'settings', settings });
  },
 });
// Agents must never reach the desk, wherever Settings has put it.
setDashedPortSource(() => [settings.requestDesk.port, requestDesk.port()]);
// "Add a device": in memory only; signed-in browsers see the waiting devices live.
const pairing = createPairing({ log, onChange: (list) => bus.emit({ t: 'pairing', pairing: list }) });

// The Claude plan usage card (server/claude-usage.ts): exact 5-hour and weekly windows from Claude Code's /usage data,
// asked of a live run's own process when one is running, else of a short probe that never sends a message.
const usage = createUsageRefresher({
  fetch: createSdkUsageFetcher({ log, cwd: () => ensureDir(path.join(DATA_DIR, 'scratch')), live: () => runner.liveUsageCall?.() }),
  apply: (reading) => {
    runner.applyUsage?.(reading);
    pushStatus();
  },
  clients: () => bus.clientCount,
  log,
  onChange: () => pushStatus(),
});
runner.onTurnEnded?.(() => usage.runEnded());
runner.onLiveUsage?.((call) => usage.liveTurn(call));

// The Connection card (server/connection.ts): what your own Claude Code reports, cached for 60 seconds.
const connection = createConnection({ log, settings: getSettings, hookInstalled: () => sessions.hookStatus().installed });

function claudeStatus(): IntegrationStatus['claude'] {
  const c = runner.claudeStatus();
  return { ...c, usage: { ...(c.usage ?? {}), ...usage.info() } };
}

function status(): IntegrationStatus {
  const desk = requestDesk.info();
  const stored = requests.status();
  // A desk that should be running but is not is shown as a problem, with the reason in plain words.
  return {
    notion: tasks.status(),
    claude: claudeStatus(),
    sessionsHook: sessions.hookStatus(),
    requests: desk.error ? { ...stored, state: 'error', detail: desk.error, desk } : { ...stored, desk },
  };
}

/** Upload ids from a request body: at most 20, each one still in the uploads store (400 otherwise). */
function attachmentIds(raw: unknown): string[] | undefined {
  return cleanAttachmentIds(raw, (id) => !!uploads.get(id));
}

/** A task's project from a request: absent, cleared, or the id of a project that exists. */
function projectIdOf(raw: unknown): void {
  if (raw === undefined || raw === null || raw === '') return;
  if (typeof raw !== 'string' || !projects.get(raw)) throw new HttpError(400, 'That project does not exist. Pick one from your projects.');
}

function sortedNeeds(): NeedItem[] {
  const all = runner.needs();
  const pending = all.filter((n) => n.status === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const decided = all
    .filter((n) => n.status !== 'pending')
    .sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt))
    .slice(0, 50);
  return [...pending, ...decided];
}

function snapshot(): Snapshot {
  const runs = runner.list();
  const today = localDate(new Date());
  return {
    bootId: bus.bootId,
    seq: bus.currentSeq,
    agents: registry.list(),
    // The newest 150, plus any older session that is still open (a long-lived keep-working session).
    runs: [...runs.slice(0, 150), ...runs.slice(150).filter((r) => isOpenRun(r))],
    needs: sortedNeeds(),
    tasks: tasks.list(),
    brief: orchestrator.brief(),
    status: status(),
    settings,
    sessions: sessions.list().slice(0, 60),
    requests: requests.list(),
    jobs: snapshotJobs(),
    jobChains: snapshotChains(),
    schedules: schedules.list(),
    projects: projects.list(),
    chains: registry.chains(),
    chainRuns: orchestrator.chainRuns().slice(0, 30),
    stats: {
      skills: catalogue.skills().length,
      mcpServers: catalogue.mcpServers().length,
      sessionsOutsideToday: sessions.startedOutsideToday(),
      runsToday: runs.filter((r) => localDate(new Date(r.createdAt)) === today).length,
    },
    pairing: pairing.list(),
    notices: notices.list(),
  };
}
bus.setSnapshotProvider(snapshot);

/** A project as the page needs it: the notes, and the earlier versions that can come back. */
function projectWithHistory(id: string) {
  const p = projects.get(id);
  if (!p) throw new HttpError(404, 'There is no such project.');
  return { ...p, versions: projects.versions(id) };
}

/** A refused move is a 409 with the reason in plain words; an accepted one answers with the job. */
function moved(r: JobMove) {
  if (!r.ok) throw new HttpError(409, r.why);
  return r.job;
}

/** The same for chain actions: a 409 with the reason, or the chain as it now stands. */
function chained(r: ChainMove) {
  if (!r.ok) throw new HttpError(409, r.why);
  return r.chain;
}

/** Drafts and open chains, plus the newest 20 finished. */
function snapshotChains() {
  const all = jobs.chains();
  const open = all.filter((c) => c.status === 'draft' || c.status === 'running' || c.status === 'paused' || c.status === 'waiting');
  return [...open, ...all.filter((c) => !open.includes(c)).slice(0, 20)];
}

/** Every open job, plus the newest 100 finished ones. */
function snapshotJobs() {
  const all = jobs.list();
  const open = all.filter((j) => OPEN_JOB_STATES.includes(j.state));
  const done = all.filter((j) => !OPEN_JOB_STATES.includes(j.state)).slice(0, 100);
  return [...open, ...done];
}

function localDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// Re-broadcast integration status whenever it may have changed (every 5 s, and at once after a usage reading).
let lastStatus = '';
function pushStatus(): void {
  const s = status();
  const key = JSON.stringify(s);
  if (key !== lastStatus) {
    lastStatus = key;
    bus.emit({ t: 'status', status: s });
  }
}
setInterval(pushStatus, 5_000).unref();

// ---------------------------------------------------------------- routes

const api = new Router();
/** Create with Claude: one draft at a time, at most 10 an hour (agents and chains together). */
const drafts = new DraftLimiter({ perHour: 10 });
const need = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${what} is required`);
  return v.trim();
};

api
  // Redacted exactly like the snapshot on the event stream: the web app paints from this copy first.
  .add(ROUTES.snapshot, () => (redactEvent({ t: 'snapshot', snapshot: snapshot() }) as Extract<ServerEvent, { t: 'snapshot' }>).snapshot)
  .add(ROUTES.status, () => status())

  .add(ROUTES.agentsList, () => ({ items: registry.list() }))
  .add(ROUTES.agentsCreate, ({ body }) => registry.create(body))
  .add(ROUTES.agentsOrder, async ({ body }) => ({ items: (await registry.reorder?.(body.ids)) ?? registry.list() }))
  .add(ROUTES.agentsUpdate, ({ params, body }) => registry.update(params.id, body))
  .add(ROUTES.agentsRemove, async ({ params }) => {
    // An agent with a session still open (working, waiting, idle or parked) keeps it: end those first. Deleting removes
    // only the definition; its runs and their history stay.
    const open = runner.list().filter((r) => r.agentId === params.id && isOpenRun(r)).length;
    if (open) throw new HttpError(409, `This agent has ${open === 1 ? 'a session' : `${open} sessions`} still open. End ${open === 1 ? 'it' : 'them'} on the Runs page first, then delete the agent.`);
    await registry.remove(params.id);
    return { ok: true };
  })
  // Create with Claude: drafts save nothing. One at a time and 10 an hour, shared with chain drafts;
  // questions for a too-short description come back without a model call and do not count.
  .add(ROUTES.agentsDraft, ({ body }) => {
    const req = {
      description: need(body?.description, 'description'),
      ...(body?.mayAsk === true ? { mayAsk: true } : {}),
      ...(Array.isArray(body?.answers) ? { answers: cleanAnswers(body.answers) } : {}),
      ...(Array.isArray(body?.lookColors) ? { lookColors: body.lookColors.filter((c: unknown) => typeof c === 'string').slice(0, 24) } : {}),
    };
    if (req.mayAsk && vagueQuestions('agent', req.description, req.answers)) return registry.draft(req);
    return drafts.run(() => registry.draft(req));
  })
  .add(ROUTES.chainsDraft, ({ body }) => {
    const req = { description: need(body?.description, 'description'), answers: cleanAnswers(body?.answers) };
    const deps = { log, structured, agents: () => registry.list() };
    if (vagueQuestions('chain', req.description, req.answers)) return draftChain(deps, req);
    return drafts.run(() => draftChain(deps, req));
  })
  .add(ROUTES.agentsSuggest, ({ body }) => skillRouter.suggest(body))
  .add(ROUTES.agentsImportSources, async () => ({ items: await registry.importSources() }))
  .add(ROUTES.agentsImport, ({ body }) => registry.import(body))
  .add(ROUTES.agentGrants, ({ params }) => ({ items: registry.grants(params.id) }))
  .add(ROUTES.grantRevoke, async ({ params }) => {
    await registry.revokeGrant(params.id);
    return { ok: true };
  })

  .add(ROUTES.skills, () => ({ items: catalogue.skills() }))
  .add(ROUTES.mcp, () => ({ items: catalogue.mcpServers() }))

  .add(ROUTES.runStart, ({ body }) => {
    const attachments = attachmentIds(body.attachments);
    if (startKind(body.origin ?? 'manual') === 'manual') limits.gateOwner(typeof body.agentId === 'string' ? body.agentId : undefined, body.startAnyway);
    return runner.start({
      agentId: need(body.agentId, 'agentId'),
      prompt: need(body.prompt, 'prompt'),
      title: body.title,
      taskId: body.taskId,
      folder: body.folder,
      skills: body.skills,
      mcpServers: body.mcpServers,
      origin: body.origin ?? 'manual',
      ...(typeof body.keepWorking === 'boolean' ? { keepWorking: body.keepWorking } : {}),
      ...(typeof body.goal === 'string' && body.goal.trim() ? { goal: body.goal.trim().slice(0, 20_000) } : {}),
      ...(body.goalFromOwner === true && body.origin !== 'drag' ? { goalFromOwner: true } : {}),
      ...(body.untrustedInput === true ? { untrustedInput: true } : {}),
      ...(attachments ? { attachments } : {}),
    });
  })
  .add(ROUTES.runPreview, async ({ body }) => {
    const agent = registry.get(need(body.agentId, 'agentId'));
    if (!agent) throw new HttpError(404, 'No such agent');
    const pick = await skillRouter.pick(agent, `${body.title ?? ''}\n${body.prompt ?? ''}`);
    const folder = canonical(body.folder || agent.folder || settings.roots[0] || PROJECT_DIR);
    return {
      pick,
      folder,
      willUseWorktree: agent.level === 'change' && agent.useWorktree && (await isGitRepo(folder)),
      needsApprovalToStart: false,
    };
  })
  .add(ROUTES.runGet, ({ params }) => {
    const run = runner.get(params.id);
    if (!run) throw new HttpError(404, 'This run is no longer in Dashed');
    return run;
  })
  .add(ROUTES.runStop, async ({ params }) => {
    await runner.stop(params.id, 'Stopped from Dashed');
    return { ok: true };
  })
  .add(ROUTES.runFollowUp, ({ params, body }) => {
    limits.gateOwner(runner.get(params.id)?.agentId, body?.startAnyway);
    return runner.followUp(params.id, need(body.text, 'text'), attachmentIds(body.attachments));
  })
  .add(ROUTES.runMessage, ({ params, body }) => {
    const text = need(body?.text, 'text');
    if (text.length > 20_000) throw new HttpError(400, 'The message is too long (at most 20,000 characters).');
    limits.gateOwner(runner.get(params.id)?.agentId, body?.startAnyway);
    return runner.send(params.id, text, attachmentIds(body?.attachments));
  })
  .add(ROUTES.runPause, async ({ params }) => {
    await runner.pause(params.id);
    return { ok: true };
  })
  .add(ROUTES.runSteps, async ({ params }) => ({ items: await runner.steps(params.id) }))
  .add(ROUTES.runDiff, async ({ params }) => ({ diff: redact(await runner.diff(params.id)) }))
  .add(ROUTES.runFile, async ({ params }) => {
    const run = runner.get(params.id);
    if (!run) throw new HttpError(404, 'No such run');
    const file = readRunFile(run.outputDir, params.name);
    return { name: file.name, content: redact(file.content) };
  })
  .add(ROUTES.runFileReveal, async ({ params }) => {
    const run = runner.get(params.id);
    if (!run) throw new HttpError(404, 'No such run');
    revealRunFile(run.outputDir, params.name);
    return { ok: true };
  })

  .add(ROUTES.needDecide, async ({ params, body }) => {
    // A Review item is settled by Accept or Send back (the note is required), so it goes through the results service first.
    // Send back starts a run, so the limits are asked first (409 "over-limit", then the page asks and sends startAnyway).
    const review = await results.decideNeed(params.id, body.decision, body.note, (agentId) => limits.gateOwner(agentId, body?.startAnyway));
    // A line an agent suggested for a project: Keep adds it to the Learned notes, Discard drops it (server/projects.ts).
    const memory = review ? undefined : await projects.decideNeed(params.id, body.decision, body.text);
    return review ?? memory ?? runner.decide(params.id, body.decision, body.note);
  })
  .add(ROUTES.needSnooze, ({ params, body }) => runner.snooze(params.id, body?.until))
  .add(ROUTES.jobs, () => ({ items: snapshotJobs() }))
  // The Switchboard's hands-on moves. Each goes through the dispatcher, so the start rules and Needs you still apply.
  .add(ROUTES.jobReassign, ({ params, body }) => moved(jobs.reassign(params.id, need(body?.agentId, 'agentId'))))
  .add(ROUTES.jobPromote, ({ params }) => moved(jobs.promote(params.id)))
  .add(ROUTES.jobStartNow, ({ params }) => moved(jobs.startNow(params.id)))
  // Chains from Home: the owner's own build, so the steps start as their own words would (change agents still wait for Apply).
  .add(ROUTES.jobChains, () => ({ items: snapshotChains() }))
  .add(ROUTES.jobChainCreate, ({ body }) => chained(jobs.createChain({ name: body?.name, steps: body?.steps, handoff: body?.handoff, draft: body?.draft === true })))
  .add(ROUTES.jobChainStart, ({ params }) => chained(jobs.startChain(params.id)))
  .add(ROUTES.jobChainPause, ({ params, body }) => chained(jobs.pauseChain(params.id, body?.paused !== false)))
  .add(ROUTES.jobChainCancel, async ({ params }) => chained(await jobs.cancelChain(params.id)))
  .add(ROUTES.jobChainAppend, ({ params, body }) => chained(jobs.appendStep(params.id, body)))

  .add(ROUTES.tasksList, () => ({ items: tasks.list() }))
  .add(ROUTES.tasksCreate, async ({ body }) => {
    const attachments = attachmentIds(body.attachments);
    projectIdOf(body.projectId);
    if (body.start && typeof body.agentId === 'string' && body.agentId) limits.gateOwner(body.agentId, body.startAnyway); // asked before the task is made
    const task = await tasks.create({ ...body, title: need(body.title, 'title'), ...(attachments ? { attachments } : {}) });
    if (body.start && task.agentId) {
      // The task exists now: a start that fails is reported with it, never as "not added", so a retry does not add it twice.
      try {
        const run = await runner.start({
          agentId: task.agentId,
          prompt: [task.title, task.description].filter(Boolean).join('\n\n'),
          title: task.title,
          taskId: task.id,
          folder: task.folder,
          origin: 'manual',
        });
        return { task, run };
      } catch (err) {
        const startError = err instanceof HttpError ? err.message : 'The agent could not start.';
        log.warn(`Task added, but its agent did not start: ${startError}`);
        return { task, startError };
      }
    }
    return { task };
  })
  .add(ROUTES.tasksUpdate, async ({ params, body }) => {
    const attachments = attachmentIds(body?.attachments);
    projectIdOf(body?.projectId);
    const task = await tasks.update(params.id, { ...body, ...(attachments ? { attachments } : {}) });
    await results.onTaskChanged(params.id);
    return task;
  })
  .add(ROUTES.tasksRemove, async ({ params }) => {
    // Never delete a task an agent is still working on: its run would lose the page it reports to.
    const open = runner.list().filter((r) => r.taskId === params.id && isOpenRun(r));
    if (open.length) throw new HttpError(409, `An agent is still working on this task. Stop ${open.length === 1 ? 'that run' : 'those runs'} first, then delete the task.`);
    const removed = await tasks.remove(params.id);
    await results.onTaskRemoved(params.id);
    return removed;
  })
  .add(ROUTES.resultAccept, ({ params }) => results.accept(params.id))
  .add(ROUTES.resultSendBack, ({ params, body }) => results.sendBack(params.id, body?.note, (agentId) => limits.gateOwner(agentId, body?.startAnyway)))
  .add(ROUTES.resultRetry, ({ params, body }) => results.retry(params.id, (agentId) => limits.gateOwner(agentId, body?.startAnyway)))
  .add(ROUTES.runSaveAsTask, ({ params }) => results.saveAsTask(params.id))
  .add(ROUTES.tasksPostUpdate, ({ params }) => tasks.postUpdate(params.id))
  .add(ROUTES.tasksRefresh, async () => {
    await tasks.refresh();
    return { items: tasks.list() };
  })
  .add(ROUTES.taskLists, ({ body }) => tasks.changeLists(body ?? {}))
  .add(ROUTES.notionSources, async () => ({ items: await tasks.notionSources() }))
  .add(ROUTES.notionInspect, ({ body }) => tasks.notionInspect(need(body?.dataSourceId, 'dataSourceId')))
  .add(ROUTES.notionConnect, ({ body }) => tasks.notionConnect(body ?? {}))
  .add(ROUTES.notionDisconnect, () => tasks.notionDisconnect())

  .add(ROUTES.projects, () => ({ items: projects.list() }))
  .add(ROUTES.projectGet, ({ params }) => projectWithHistory(params.id))
  .add(ROUTES.projectCreate, async ({ body }) => projectWithHistory((await projects.create(body)).id))
  .add(ROUTES.projectUpdate, async ({ params, body }) => projectWithHistory((await projects.update(params.id, body)).id))
  .add(ROUTES.projectVersions, ({ params }) => ({ items: projects.versions(params.id) }))
  .add(ROUTES.projectVersion, ({ params }) => projects.version(params.id, params.version))
  .add(ROUTES.projectRestore, async ({ params, body }) => projectWithHistory((await projects.restore(params.id, body?.version)).id))
  .add(ROUTES.schedules, () => ({ items: schedules.list(), autopilot: settings.autopilot }))
  .add(ROUTES.scheduleCreate, ({ body }) => schedules.create(body))
  .add(ROUTES.scheduleUpdate, ({ params, body }) => schedules.update(params.id, body))
  .add(ROUTES.scheduleRemove, async ({ params }) => {
    await schedules.remove(params.id);
    return { ok: true };
  })
  .add(ROUTES.scheduleRunNow, ({ params, body }) => schedules.runNow(params.id, { startAnyway: body?.startAnyway === true }))
  .add(ROUTES.alerts, () => alerts.view())
  .add(ROUTES.alertsUpdate, ({ body }) => alerts.update(body))
  .add(ROUTES.alertChannelAdd, ({ body }) => alerts.addChannel(body))
  .add(ROUTES.alertChannelUpdate, ({ params, body }) => alerts.updateChannel(params.id, body))
  .add(ROUTES.alertChannelRemove, ({ params }) => alerts.removeChannel(params.id))
  .add(ROUTES.alertChannelTest, ({ params }) => alerts.test(params.id))
  .add(ROUTES.reports, () => ({ items: reports.list() }))
  .add(ROUTES.reportMake, () => reports.make())
  .add(ROUTES.spend, () => {
    const now = new Date();
    return { ...limits.spend(), dayEnds: nextDayStart(now).toISOString(), monthEnds: nextMonthStart(now).toISOString() };
  })

  .add(ROUTES.triage, ({ body }) => orchestrator.triage(body ?? {}))
  // The agent is chosen inside, so the limits are asked there (server/orchestrator.ts startFromCommand), once its own limit is known.
  .add(ROUTES.command, ({ body }) => orchestrator.command(need(body.text, 'text'), attachmentIds(body.attachments), body?.startAnyway === true))
  .add(ROUTES.requestsList, () => ({ items: requests.list() }))
  .add(ROUTES.requestUpdate, async ({ params, body }) => {
    const id = requestId(params.id);
    const current = requests.get(id);
    if (!current) throw new HttpError(404, 'No such request');
    const status = body?.status;
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 1500) : '';
    if (status === undefined && !note) throw new HttpError(400, 'Send a status or a note');
    if (status !== undefined && !(REQUEST_STATUSES as readonly string[]).includes(String(status))) {
      throw new HttpError(400, 'Status must be one of: ' + REQUEST_STATUSES.join(', '));
    }
    // A status change writes its own fixed sentence. A note is what you typed for the person and appears on their status page.
    let result = current;
    if (status !== undefined) result = await requests.update(id, { status: status as RequestStatus });
    if (note) result = requests.addUpdate(current.ref, note);
    return result;
  })
  .add(ROUTES.requestDeskLink, () => {
    requestDesk.newLink();
    audit.record('requestdesk.link-changed', currentActor(), 'The request form link was replaced. The old link no longer works.');
    pushStatus();
    return requestDesk.info();
  })
  .add(ROUTES.requestTriage, ({ params, body }) => {
    // Triage the owner presses is a start of their own: over a limit it asks "Start anyway?" and an override is audited.
    limits.gateOwner(SERVICE_DESK_ID, body?.startAnyway);
    return serviceDesk.triage(requestId(params.id), true);
  })
  .add(ROUTES.chainStart, ({ params, body }) => orchestrator.startChain(params.id, { ...(body ?? {}), attachments: attachmentIds(body?.attachments) }))

  .add(ROUTES.sessions, () => ({ items: sessions.list() }))
  .add(ROUTES.sessionContinue, async ({ params, body }) => {
    const s = sessions.list().find((x) => x.id === params.id);
    if (!s) throw new HttpError(404, 'No such session');
    limits.gateOwner(body.agentId || 'builder', body.startAnyway);
    return runner.start({
      agentId: body.agentId || 'builder',
      prompt: need(body.prompt, 'prompt'),
      title: `Continue: ${s.title}`,
      folder: s.folder,
      resumeSessionId: s.id,
      origin: 'session',
    });
  })
  .add(ROUTES.sessionsHook, async ({ body }) => {
    if (body.install) await sessions.installHook();
    else await sessions.uninstallHook();
    return sessions.hookStatus();
  })
  .add(ROUTES.vscodeFolders, async () => ({ items: await vscode.folders() }))
  .add(ROUTES.openFolder, async ({ body }) => {
    await vscode.open(need(body.folder, 'folder'));
    return { ok: true };
  })

  .add(ROUTES.claudeUsageRefresh, async () => {
    const r = await usage.manual();
    if (!r.ok) throw new HttpError(429, r.why);
    return claudeStatus();
  })

  .add(ROUTES.connection, () => connection.get())
  .add(ROUTES.connectionRefresh, () => connection.refresh())

  .add(ROUTES.uploadsList, () => ({ items: uploads.list() }))
  .add(ROUTES.uploadsRemove, async ({ params }) => {
    await uploads.remove(params.id);
    return { ok: true };
  })
  .add(ROUTES.uploadsRaw, ({ params, res }) => serveUploadRaw(uploads, params.id, res))

  .add(ROUTES.audit, async ({ query, res }) => {
    const q = {
      from: query.get('from') ?? undefined,
      to: query.get('to') ?? undefined,
      kind: query.get('kind') ?? undefined,
      limit: Number(query.get('limit')) || undefined,
    };
    const format = query.get('format');
    if (format === 'csv' || format === 'jsonl') {
      const items = await audit.read({ ...q, all: true }); // a download is the whole trail, never cut short
      const csv = format === 'csv';
      res.writeHead(200, {
        'Content-Type': csv ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': `attachment; filename="dashed-activity-${localDate(new Date())}.${format}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(csv ? auditToCsv(items) : auditToJsonl(items));
      return RAW;
    }
    return { items: await audit.read(q) };
  })
  .add(ROUTES.noticeDismiss, ({ params }) => {
    if (!notices.dismiss(params.id)) throw new HttpError(404, 'That notice is already gone.');
    return { ok: true };
  })
  .add(ROUTES.backups, () => ({ items: backups.list() }))
  .add(ROUTES.backupNow, () => backups.makeNow(currentActor('you')))

  .add(ROUTES.settingsGet, () => settings)
  .add(ROUTES.settingsUpdate, async ({ body }) => {
    const picked = pickSettings(body);
    if ('houseRulesFile' in picked) {
      const checked = checkHouseRulesFile(picked.houseRulesFile);
      if (!checked.ok) throw new HttpError(400, checked.error);
      picked.houseRulesFile = checked.value;
    }
    if ('requestDesk' in picked) {
      // The main port and Vite's dev port are Dashed's own. PORT + 1 is the form's own default, so it is not reserved here.
      const checked = checkRequestDesk(picked.requestDesk, settings.requestDesk, [PORT, PORT + 2]);
      if (!checked.ok) throw new HttpError(400, checked.error);
      picked.requestDesk = checked.value;
    }
    if ('limits' in picked) {
      const checked = checkLimits(picked.limits, settings.limits);
      if (!checked.ok) throw new HttpError(400, checked.error);
      picked.limits = checked.value;
    }
    if ('roots' in picked) {
      const roots = rootsFromInput(picked.roots);
      if (!roots.ok) throw new HttpError(400, roots.error);
    }
    const prev = settings;
    const next: Settings = { ...settings, ...picked };
    next.roots = (next.roots ?? []).filter((r) => typeof r === 'string' && isAbsolutePath(r) && exists(r)).map(canonical);
    if (!next.roots.length) next.roots = defaultRoots();
    next.concurrency = clampInt(next.concurrency, 1, 12, DEFAULT_SETTINGS.concurrency);
    next.perAgentSessions = clampInt(next.perAgentSessions, 1, 8, DEFAULT_SETTINGS.perAgentSessions);
    next.keepAutoContinueLimit = clampInt(next.keepAutoContinueLimit, 5, 200, DEFAULT_SETTINGS.keepAutoContinueLimit);
    next.keepWorkingDefault = typeof next.keepWorkingDefault === 'boolean' ? next.keepWorkingDefault : DEFAULT_SETTINGS.keepWorkingDefault;
    next.uploadMaxMb = clampInt(next.uploadMaxMb, 1, 4096, DEFAULT_SETTINGS.uploadMaxMb);
    next.approvalTtlHours = Math.min(72, Math.max(1, Number(next.approvalTtlHours) || 8));
    next.houseRulesFile = typeof next.houseRulesFile === 'string' ? next.houseRulesFile : '';
    next.useAllMcpServers = typeof next.useAllMcpServers === 'boolean' ? next.useAllMcpServers : DEFAULT_SETTINGS.useAllMcpServers;
    next.claudeAiConnectors = typeof next.claudeAiConnectors === 'boolean' ? next.claudeAiConnectors : DEFAULT_SETTINGS.claudeAiConnectors;
    next.billing = next.billing === 'apiKey' || next.billing === 'subscription' ? next.billing : DEFAULT_SETTINGS.billing;
    next.welcomeDone = typeof next.welcomeDone === 'boolean' ? next.welcomeDone : settings.welcomeDone;
    // Only true and false switch these: the text "false" must never turn Autopilot on.
    next.autopilot = typeof next.autopilot === 'boolean' ? next.autopilot : settings.autopilot;
    // Switching Autopilot on never runs anything at once: remember when, so the scheduler does not catch up a slot that had already passed.
    delete next.autopilotOnAt;
    if (next.autopilot) {
      if (!prev.autopilot) next.autopilotOnAt = new Date().toISOString();
      else if (prev.autopilotOnAt) next.autopilotOnAt = prev.autopilotOnAt;
    }
    next.notifications = typeof next.notifications === 'boolean' ? next.notifications : settings.notifications;
    next.notifyRuns = typeof next.notifyRuns === 'boolean' ? next.notifyRuns : settings.notifyRuns === true;
    next.workDays = Array.isArray(next.workDays)
      ? [...new Set(next.workDays.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
      : settings.workDays;
    settings = next;
    setHouseRulesFile(settings.houseRulesFile); // a new file or new text: the next run reads it fresh
    try {
      await settingsSaver.save(next);
    } catch (err) {
      setHouseRulesFile(settings.houseRulesFile); // the settings are back to the last saved copy
      throw err;
    }
    recordSettingsChange(prev, settings);
    bus.emit({ t: 'settings', settings });
    runner.kick?.(); // a higher limit starts waiting sessions now, not at the next run end
    if ('limits' in picked) {
      // Raised (or switched off) limits let held work go within moments, not at the next minute's tick, and the owner is told.
      const waiting = runner.needs().filter((n) => n.kind === 'held' && n.status === 'pending').length > 0 || runner.list().some((r) => r.status === 'queued' && r.currentStep?.startsWith('Held: '));
      if (waiting && limits.check('autopilot').ok) {
        limits.tick();
        void schedules.tick().catch((err) => log.warn('Could not look at held schedules after a limit changed', err instanceof Error ? err.message : String(err)));
        bus.emit({ t: 'toast', level: 'info', text: 'Held work is starting.' });
      }
    }
    if ('requestDesk' in picked) {
      await requestDesk.apply(); // starts, stops or moves the form listener; a port that is taken shows as a message in Settings
      pushStatus();
    }
    return settings;
  })

  .add(ROUTES.hookSession, ({ body }) => {
    sessions.onHook(body);
    return { ok: true };
  });

function requestId(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'Not a request id');
  return n;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function pickSettings(body: Record<string, unknown>): Partial<Settings> {
  const out: Partial<Settings> = {};
  const keys: (keyof Settings)[] = [
    'autopilot',
    'triageTime',
    'workDays',
    'concurrency',
    'perAgentSessions',
    'keepWorkingDefault',
    'keepAutoContinueLimit',
    'uploadMaxMb',
    'routerModel',
    'chiefModel',
    'roots',
    'approvalTtlHours',
    'notifications',
    'notifyRuns',
    'houseRulesFile',
    'useAllMcpServers',
    'claudeAiConnectors',
    'billing',
    'requestDesk',
    'limits',
    'welcomeDone',
  ];
  for (const k of keys) if (k in body) (out as Record<string, unknown>)[k] = body[k];
  if (out.triageTime && !/^\d{2}:\d{2}$/.test(String(out.triageTime))) delete out.triageTime;
  return out;
}

// ---------------------------------------------------------------- server

let vite: Awaited<ReturnType<typeof import('vite').createServer>> | undefined;
if (DEV) {
  const { createServer } = await import('vite');
  vite = await createServer({
    configFile: path.join(PROJECT_DIR, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: { port: PORT + 2, host: '127.0.0.1' } },
    appType: 'spa',
  });
}

// Every route runs as "you" in the audit trail; a timer or an agent tool sets its own name.
api.wrapAll((handler) => (ctx) => runAs('you', () => handler(ctx)));

const server = createApp({
  port: PORT,
  router: api,
  health: () => ({ version: VERSION, uptimeSec: Math.round(process.uptime()), writable: store.health().writable, ...(store.health().failing ? { failing: store.health().failing } : {}) }),
  session: sessionKeys,
  hookToken,
  pairing,
  stop: { token: stopToken, onStop: () => void shutdown('stop request') },
  // Other browsers' event streams were opened with the old key: drop them so they reconnect and find they are locked.
  onSessionRotated: () => bus.closeAll(),
  onEvents: (req, res) => bus.attach(req, res),
  onUpload: (req, name) => uploads.save(req, name),
  vite,
  staticDir: DIST_DIR,
  log,
});

/** The copy already on PORT answers /api/health with the id made from the stop.token it wrote in this data folder. */
async function runningDashedIsOurs(): Promise<boolean> {
  try {
    const token = fs.readFileSync(path.join(DATA_DIR, 'stop.token'), 'utf8').trim();
    if (!token) return false;
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const body = (await res.json()) as { id?: unknown };
    return body?.id === healthId(token);
  } catch {
    return false;
  }
}

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    // Whatever holds the port must prove it is this Dashed (its health id comes from stop.token) before anything is said or
    // opened. Anything else is a different program: say so plainly and exit with code 3, which npm start reports at once.
    void runningDashedIsOurs().then((ours) => {
      if (!ours) {
        log.error(`Port ${PORT} is used by another program. Set DASHED_PORT to another port.`);
        console.error(`Port ${PORT} is used by another program. Set DASHED_PORT to another port.`);
        setTimeout(() => process.exit(3), 300);
        return;
      }
      // --no-open means never open a browser, also when another Dashed already holds the port.
      log.warn(`Dashed is already running on port ${PORT}.${NO_OPEN ? '' : ' Opening it.'}`);
      // The launch link carries the session key: it is opened only because the program on the port proved it is this Dashed.
      if (!NO_OPEN) openBrowser(sessionKeys.launchUrl());
      setTimeout(() => process.exit(0), 500);
    });
    return;
  }
  log.error('Server error', err);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', async () => {
  log.info(`Dashed ${DEV ? '(dev) ' : ''}is running at http://127.0.0.1:${PORT}`);
  log.info(`Data folder: ${DATA_DIR}`);
  // The session hook (scripts/session-hook.mjs) reads this to find the running Dashed.
  try {
    fs.writeFileSync(path.join(DATA_DIR, 'port'), String(PORT), 'utf8');
  } catch (err) {
    log.warn('Dashed could not write its port file, so the session hook falls back to the default port.', err);
  }
  // npm run stop and npm run status read these two. The pid is the fallback when a graceful stop does not finish.
  try {
    fs.writeFileSync(path.join(DATA_DIR, 'pid'), String(process.pid), 'utf8');
    fs.writeFileSync(path.join(DATA_DIR, 'stop.token'), stopToken, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    log.warn('Dashed could not write its pid or stop token file, so npm run stop may have to end it the hard way.', err);
  }
  try {
    await runner.recover();
// A chain a restart stopped was saved before the results listener existed: give its task the failed result now.
for (const c of orchestrator.chainRuns()) if (c.status === 'stopped' && c.taskId) void results.attachChain(c).catch(() => undefined);
  } catch (err) {
    log.error('Recovery after restart failed', err);
  }
  jobs.start(); // after recovery, so jobs whose runs were interrupted are settled first
  // The daily backup: when the newest is over 24 hours old (or there is none), at start and then every 6 hours while running.
  void backups.autoIfDue();
  setInterval(() => void backups.autoIfDue(), 6 * 3600_000).unref();
  tasks.start();
  serviceDesk.start();
  requests.start();
  await requestDesk.apply();
  sessions.start();
  orchestrator.start();
  // Not with the scripted runner (demo and tests): it has no Claude Code to ask.
  if (!scriptedRunner()) usage.start();
  if (!NO_OPEN) openBrowser(sessionKeys.launchUrl());
});

function openBrowser(url: string): void {
  try {
    openUrl(url);
  } catch {
    log.info(`Open this link to use Dashed: ${url.replace(/k=[a-f0-9]+/, 'k=…')} (full link in ${path.join(DATA_DIR, 'launch.url')})`);
  }
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Shutting down (${signal})`);
  // A stop that hangs (a run that will not end, a full disk) must not leave Dashed half-running for ever.
  setTimeout(() => {
    log.error('Shutdown took longer than 20 seconds, so Dashed is exiting now.');
    process.exit(1);
  }, 20_000).unref();
  for (const stop of [() => usage.stop(), () => pairing.stop(), () => jobs.stop(), () => orchestrator.stop(), () => tasks.stop(), () => requests.stop(), () => sessions.stop()]) {
    try {
      stop();
    } catch {
      /* keep going */
    }
  }
  try {
    releaseSchedulerLock(dataPath('scheduler.lock'));
    await runner.shutdown();
  } catch (err) {
    log.error('Runner shutdown failed', err);
  }
  await requestDesk.stop().catch(() => undefined);
  await limits.stop().catch(() => undefined); // the spending ledger, with the turns that just ended
  await audit.flush().catch(() => undefined);
  await store.flush();
  // launch.url holds the sign-in key; it is written again at the next start.
  fs.rmSync(path.join(DATA_DIR, 'launch.url'), { force: true });
  try {
    const portFile = path.join(DATA_DIR, 'port');
    if (fs.readFileSync(portFile, 'utf8').trim() === String(PORT)) fs.rmSync(portFile, { force: true });
  } catch {
    /* no port file: nothing to remove */
  }
  for (const [name, value] of [['pid', String(process.pid)], ['stop.token', stopToken]] as const) {
    try {
      const file = path.join(DATA_DIR, name);
      if (safeEqual(fs.readFileSync(file, 'utf8').trim(), value)) fs.rmSync(file, { force: true });
    } catch {
      /* not there: nothing to remove */
    }
  }
  bus.closeAll();
  server.close();
  await vite?.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Mac and Linux: closing the terminal sends SIGHUP. Claude processes lead their own process group now, so without this they would outlive Dashed.
process.on('SIGHUP', () => void shutdown('SIGHUP'));
process.on('unhandledRejection', (err) => log.error('Unhandled rejection', err));
