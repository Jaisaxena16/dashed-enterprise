// Project memory (F5). A project is a Markdown page in DATA_DIR/projects/<id>.md: a small header (name, the work folders and
// task categories it covers) and the owner's notes. Every save keeps the page as it was in DATA_DIR/projects/<id>/versions/ (the
// last 20), so nothing the owner wrote is lost and any version can come back.
//
// Runs whose task, category or working folder match a project get the notes in their prompt (shared/projects.ts caps them).
// Agents can never write to a page. They can only propose one plain line for the Learned section with remember_for_project; that
// makes a Needs you item, and the line is added only when the owner keeps it. A run from an untrusted origin may propose too,
// and its proposal is held to the same rule: nothing reaches a page without the owner's yes.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './store.ts';
import { currentActor } from './audit.ts';
import type { AuditKind } from './audit.ts';
import type { BaseDeps, Runner, Tasks } from './contracts.ts';
import { HttpError } from './http.ts';
import { canonical, ensureDir, pathInside, sameOrInside } from './paths.ts';
import { redact } from './redact.ts';
import {
  MAX_PENDING_PER_RUN,
  VERSIONS_KEPT,
  appendLearned,
  checkProjectInput,
  cleanMemoryText,
  isProjectId,
  isVersionId,
  learnedLine,
  matchProjects,
  projectFromMarkdown,
  projectIdFor,
  projectNotesBlock,
  projectToMarkdown,
  summarize,
  versionIdFor,
  versionTime,
} from '../shared/projects.ts';
import type { Project, ProjectInput, ProjectSummary, ProjectVersion } from '../shared/projects.ts';
import type { Decision, NeedItem, Run } from '../shared/types.ts';

const MAX_PROJECTS = 200;

export interface ProjectsDeps extends Pick<BaseDeps, 'bus' | 'log' | 'settings'> {
  /** DATA_DIR/projects. */
  dir: string;
  runner: Pick<Runner, 'get' | 'needs' | 'decide' | 'raiseNeed'>;
  tasks: Pick<Tasks, 'get'>;
  audit: { record(kind: AuditKind, actor: string, summary: string, ids?: Record<string, string | number>, data?: Record<string, unknown>): void };
  /** The clock (tests move it). */
  now?: () => Date;
}

export interface ProposeInput {
  runId: string;
  agentId: string;
  agentName: string;
  /** The project's name or id, as the agent wrote it. */
  project: string;
  text: string;
  /** The run came from text Dashed did not get from the owner. Held to the same rule; the item says so. */
  untrusted?: boolean;
}

export interface Projects {
  list(): ProjectSummary[];
  /** The whole project, or undefined. */
  get(id: string): Project | undefined;
  create(body: unknown): Promise<Project>;
  update(id: string, body: unknown): Promise<Project>;
  versions(id: string): ProjectVersion[];
  /** One earlier copy: when it was kept, and the project as it was then. */
  version(id: string, versionId: string): Project & { versionId: string };
  restore(id: string, versionId: string): Promise<Project>;
  /** The notes block for a run's prompt, or '' when no project matches. */
  notesFor(run: Pick<Run, 'taskId' | 'folder'>): string;
  /** The names of the projects whose notes a run gets. */
  matchesFor(run: Pick<Run, 'taskId' | 'folder'>): Project[];
  count(): number;
  /** An agent suggests a line. Never writes; raises a Needs you item. */
  propose(input: ProposeInput): { ok: true; message: string } | { ok: false; message: string };
  /**
   * The owner answers a memory item (Keep = allow, Discard = deny or dismiss). `text` is the line as the owner edited it.
   * Returns undefined for an item that is not a memory item.
   */
  decideNeed(needId: string, decision: Decision, text?: unknown): Promise<NeedItem | undefined>;
}

const bad = (m: string): HttpError => new HttpError(400, m);

export function createProjects(deps: ProjectsDeps): Projects {
  const { dir, bus, log, runner, tasks, audit } = deps;
  const now = deps.now ?? (() => new Date());
  const cache = new Map<string, Project>();
  const queues = new Map<string, Promise<unknown>>();
  ensureDir(dir);

  // Folder matching runs on every turn of every run, so the real path of a folder is worked out once and kept for a short while
  // (a folder that is made, moved or linked later is picked up when the entry is old). Projects' own folders are checked at save.
  const canon = new Map<string, { path: string; at: number }>();
  const CANON_TTL_MS = 30_000;
  const CANON_MAX = 1000;
  function canonicalCached(folder: string): string {
    const t = Date.now();
    const hit = canon.get(folder);
    if (hit && t - hit.at < CANON_TTL_MS) return hit.path;
    if (canon.size >= CANON_MAX) canon.clear();
    const c = canonical(folder);
    canon.set(folder, { path: c, at: t });
    return c;
  }
  const insideCached = (child: string, parent: string): boolean => pathInside(canonicalCached(child), canonicalCached(parent));
  // The number of earlier versions per project, kept in memory: the snapshot is built on every change anywhere.
  const versionCounts = new Map<string, number>();
  const deciding = new Set<string>();

  const fileOf = (id: string): string => path.join(dir, `${id}.md`);
  const versionsDir = (id: string): string => path.join(dir, id, 'versions');

  /** A project id from a URL or a request: only ever the safe shape, so it can never leave the projects folder. */
  function mustId(id: unknown): string {
    if (!isProjectId(id)) throw new HttpError(404, 'There is no such project.');
    return id;
  }
  function mustProject(id: unknown): Project {
    const p = cache.get(mustId(id));
    if (!p) throw new HttpError(404, 'There is no such project.');
    return p;
  }

  // ---------------------------------------------------------------- reading

  function readFileText(file: string): string | undefined {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
  }

  /** Reads a project page. A damaged page is set aside as <id>.md.corrupt-<time> and the last good copy is used. */
  function load(id: string): Project | undefined {
    const file = fileOf(id);
    const text = readFileText(file);
    if (text === undefined) return undefined;
    const p = projectFromMarkdown(id, text);
    if (p) return p;
    const kept = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(file, kept);
    } catch {
      /* it stays where it is and is not used */
    }
    const back = readFileText(`${file}.bak`);
    const recovered = back === undefined ? undefined : projectFromMarkdown(id, back);
    log.warn(`The project page ${id}.md could not be read, so ${recovered ? 'the last good copy was used' : 'it was left out'}. The damaged file was kept as ${path.basename(kept)}.`);
    if (recovered) {
      try {
        fs.copyFileSync(`${file}.bak`, file);
      } catch {
        /* read from .bak next time */
      }
    }
    return recovered;
  }

  function loadAll(): void {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const m = /^(.+)\.md$/.exec(n);
      if (!m || !isProjectId(m[1])) continue;
      const p = load(m[1]);
      if (p) cache.set(p.id, p);
    }
  }
  loadAll();

  function versionFiles(id: string): string[] {
    const found = readVersionNames(id);
    versionCounts.set(id, found.length);
    return found;
  }
  function readVersionNames(id: string): string[] {
    try {
      return fs
        .readdirSync(versionsDir(id))
        .filter((n) => n.endsWith('.md') && isVersionId(n.slice(0, -3)))
        .map((n) => n.slice(0, -3))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  const list = (): ProjectSummary[] => [...cache.values()].sort((a, b) => a.name.localeCompare(b.name)).map((p) => summarize(p, versionCounts.get(p.id) ?? versionFiles(p.id).length));
  const publish = (): void => bus.emit({ t: 'projects', projects: list() });

  // ---------------------------------------------------------------- writing

  /** Runs `job` after every earlier change to the same project, so two quick changes never overwrite each other. */
  function serial<T>(id: string, job: () => Promise<T>): Promise<T> {
    const prev = queues.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    queues.set(id, next);
    const clean = () => {
      if (queues.get(id) === next) queues.delete(id);
    };
    next.then(clean, clean);
    return next;
  }

  async function keepVersion(prev: Project): Promise<void> {
    const text = projectToMarkdown(prev);
    const have = versionFiles(prev.id);
    // Same words as the newest copy: nothing new to keep.
    const newest = have[0] ? readFileText(path.join(versionsDir(prev.id), `${have[0]}.md`)) : undefined;
    if (newest === text) return;
    const at = now();
    let n = 0;
    let vid = versionIdFor(at, n);
    while (have.includes(vid)) vid = versionIdFor(at, ++n);
    await atomicWrite(path.join(versionsDir(prev.id), `${vid}.md`), text);
    const all = versionFiles(prev.id);
    for (const old of all.slice(VERSIONS_KEPT)) {
      try {
        fs.rmSync(path.join(versionsDir(prev.id), `${old}.md`), { force: true });
        fs.rmSync(path.join(versionsDir(prev.id), `${old}.md.bak`), { force: true });
      } catch {
        /* an old copy that cannot be removed now goes at the next save */
      }
    }
  }

  /** Saves a project: its earlier page goes into the versions first, then the new page is written. A failed save changes nothing. */
  async function commit(next: Project): Promise<Project> {
    const prev = cache.get(next.id);
    cache.set(next.id, next);
    try {
      if (prev) await keepVersion(prev);
      await atomicWrite(fileOf(next.id), projectToMarkdown(next));
    } catch (err) {
      if (prev) cache.set(next.id, prev);
      else cache.delete(next.id);
      log.warn('A project page could not be saved', err instanceof Error ? err.message : String(err));
      throw new HttpError(503, 'Dashed could not save the project. Check that the data folder can be written to, then try again.');
    }
    publish();
    return next;
  }

  /** Every folder must be a full path inside one of the work folders chosen in Settings. */
  function checkFolders(folders: string[]): string[] {
    if (!folders.length) return folders;
    const roots = (deps.settings().roots ?? []).filter((r) => typeof r === 'string' && r.trim());
    if (!roots.length) throw bad('Choose your work folders in Settings first, then pick the ones this project covers.');
    const out: string[] = [];
    for (const f of folders) {
      if (/^(\\\\|\/\/)/.test(f) || !path.isAbsolute(f)) throw bad(`"${f}" is not a full folder path. Pick the folders from your work folders.`);
      const c = canonical(f);
      if (!roots.some((r) => sameOrInside(c, r))) throw bad(`"${f}" is not inside one of your work folders. Add it in Settings first.`);
      // Kept in one plain form (no mixed slashes, no trailing one), so what the person sees is what is matched.
      const plain = path.resolve(f);
      if (!out.includes(plain)) out.push(plain);
    }
    return out;
  }

  const service: Projects = {
    list,
    count: () => cache.size,

    get(id) {
      if (!isProjectId(id)) return undefined;
      const p = cache.get(id);
      return p ? { ...p, folders: [...p.folders], categories: [...p.categories] } : undefined;
    },

    async create(body) {
      const r = checkProjectInput(body, true);
      if (!r.ok) throw bad(r.error);
      if (cache.size >= MAX_PROJECTS) throw bad(`You can have at most ${MAX_PROJECTS} projects.`);
      const v = r.value;
      const name = v.name as string;
      if ([...cache.values()].some((p) => p.name.toLowerCase() === name.toLowerCase())) throw bad('You already have a project with that name. Pick another name.');
      const folders = checkFolders(v.folders ?? []);
      const id = projectIdFor(name, cache.keys());
      return serial(id, async () => {
        const p = await commit({ id, name, folders, categories: v.categories ?? [], notes: v.notes ?? '', updatedAt: now().toISOString() });
        audit.record('project.created', currentActor(), `Created the project "${p.name}".`, { project: p.id });
        return { ...p };
      });
    },

    async update(idIn, body) {
      const id = mustId(idIn);
      const r = checkProjectInput(body, false);
      if (!r.ok) throw bad(r.error);
      const v = r.value;
      if (v.name !== undefined && [...cache.values()].some((p) => p.id !== id && p.name.toLowerCase() === (v.name as string).toLowerCase())) throw bad('You already have a project with that name. Pick another name.');
      const folders = v.folders !== undefined ? checkFolders(v.folders) : undefined;
      const base = (body as Record<string, unknown>).baseUpdatedAt;
      return serial(id, async () => {
        const cur = mustProject(id);
        // The editor sends the version it opened. If the page changed since (a line was kept from another screen), a save would
        // silently drop that change, so it is refused and the editor offers to reload.
        if (typeof base === 'string' && base !== cur.updatedAt) throw new HttpError(409, 'These notes changed since you opened them (a line may have been kept). Reload to see the new version, then make your change again.');
        const next: Project = {
          ...cur,
          ...(v.name !== undefined ? { name: v.name } : {}),
          ...(folders ? { folders } : {}),
          ...(v.categories !== undefined ? { categories: v.categories } : {}),
          ...(v.notes !== undefined ? { notes: v.notes } : {}),
        };
        if (projectToMarkdown({ ...next, updatedAt: '' }) === projectToMarkdown({ ...cur, updatedAt: '' })) return { ...cur };
        const p = await commit({ ...next, updatedAt: now().toISOString() });
        const changed = (['name', 'folders', 'categories', 'notes'] as const).filter((k) => v[k] !== undefined && JSON.stringify(v[k]) !== JSON.stringify(cur[k]));
        audit.record('project.updated', currentActor(), `Changed the project "${p.name}": ${changed.join(', ')}.`, { project: p.id }, { changed });
        return { ...p };
      });
    },

    versions(idIn) {
      const id = mustId(idIn);
      mustProject(id);
      return versionFiles(id).map((vid) => {
        const text = readFileText(path.join(versionsDir(id), `${vid}.md`)) ?? '';
        const p = projectFromMarkdown(id, text);
        return { id: vid, at: versionTime(vid), name: p?.name ?? '', size: text.length };
      });
    },

    version(idIn, versionId) {
      const id = mustId(idIn);
      mustProject(id);
      if (!isVersionId(versionId)) throw new HttpError(404, 'There is no such earlier version.');
      const text = readFileText(path.join(versionsDir(id), `${versionId}.md`));
      const p = text === undefined ? undefined : projectFromMarkdown(id, text);
      if (!p) throw new HttpError(404, 'There is no such earlier version.');
      return { ...p, versionId };
    },

    async restore(idIn, versionId) {
      const id = mustId(idIn);
      mustProject(id);
      if (!isVersionId(versionId)) throw new HttpError(404, 'There is no such earlier version.');
      return serial(id, async () => {
        const cur = mustProject(id);
        const old = service.version(id, versionId);
        // The same checks as a create or an edit. An old name that another project uses now gets " (restored)" added, and an old folder
        // that is no longer inside a work folder is left out, so a restore can never make two projects look the same or reach outside.
        let name = old.name;
        const taken = (n: string): boolean => [...cache.values()].some((q) => q.id !== id && q.name.toLowerCase() === n.toLowerCase());
        for (let i = 1; taken(name); i++) name = `${old.name.slice(0, 80)} (restored${i > 1 ? ` ${i}` : ''})`;
        const roots = (deps.settings().roots ?? []).filter((r) => typeof r === 'string' && r.trim());
        const folders = old.folders.filter((f) => path.isAbsolute(f) && roots.some((r) => sameOrInside(canonical(f), r)));
        // The page as it is now is kept first (commit does that), so a restore can be undone with another restore.
        const p = await commit({ id, name, folders, categories: old.categories, notes: old.notes, updatedAt: now().toISOString() });
        audit.record('project.restored', currentActor(), `Restored the project "${p.name}" to its version from ${versionTime(versionId)}.`, { project: id }, { version: versionId, replaced: cur.name, renamed: name !== old.name, foldersLeftOut: old.folders.length - folders.length });
        return { ...p };
      });
    },

    // ---------------------------------------------------------------- notes for a run

    matchesFor(run) {
      if (!cache.size) return [];
      const task = run.taskId ? tasks.get(run.taskId) : undefined;
      return matchProjects(
        [...cache.values()],
        { projectId: task?.projectId, category: task?.category, folder: run.folder },
        insideCached,
      );
    },

    notesFor(run) {
      return projectNotesBlock(service.matchesFor(run));
    },

    // ---------------------------------------------------------------- proposals

    propose(input) {
      const text = cleanMemoryText(redact(input.text));
      if (!text) return { ok: false, message: 'There was nothing to remember. Send one plain sentence.' };
      const wanted = String(input.project ?? '').trim().toLowerCase();
      const project = [...cache.values()].find((p) => p.id === wanted || p.name.toLowerCase() === wanted);
      if (!project) {
        const names = [...cache.values()].map((p) => p.name).slice(0, 20);
        return { ok: false, message: `There is no project with that name.${names.length ? ` The projects are: ${names.join(', ')}.` : ' There are no projects yet.'}` };
      }
      const open = runner.needs().filter((n) => n.kind === 'memory' && n.status === 'pending');
      if (open.some((n) => n.memory?.projectId === project.id && n.memory.text === text)) return { ok: true, message: 'That is already waiting for the owner to decide.' };
      if (open.filter((n) => n.runId === input.runId).length >= MAX_PENDING_PER_RUN) {
        return { ok: false, message: `You have already suggested ${MAX_PENDING_PER_RUN} lines that the owner has not decided on. Wait for them, and put what matters in your final answer.` };
      }
      const who = input.agentName || 'An agent';
      runner.raiseNeed({
        kind: 'memory',
        title: `${who} wants to remember for ${project.name}: ${text}`,
        risk: 'low',
        reason: input.untrusted
          ? 'This agent started from text Dashed did not get from you, so read the line with care. Nothing is saved unless you keep it.'
          : 'Nothing is saved unless you keep it. A kept line is added to the Learned notes of the project.',
        agentId: input.agentId,
        runId: input.runId,
        memory: { projectId: project.id, projectName: project.name, text, agent: who, ...(input.untrusted ? { untrusted: true } : {}) },
      });
      return { ok: true, message: 'The owner will decide whether to keep it. Carry on with your work.' };
    },

    async decideNeed(needId, decision, textIn) {
      const need = runner.needs().find((n) => n.id === needId);
      if (!need || need.kind !== 'memory') return undefined;
      if (need.status !== 'pending') return need;
      const mem = need.memory;
      const keep = decision === 'allow';
      if (!keep) {
        const done = await runner.decide(needId, decision === 'dismiss' ? 'dismiss' : 'deny');
        audit.record('memory.discarded', currentActor(), `Discarded a line proposed for the project "${mem?.projectName ?? 'unknown'}".`, { ...(need.agentId ? { agent: need.agentId } : {}), ...(need.runId ? { run: need.runId } : {}), ...(mem ? { project: mem.projectId } : {}) });
        return done;
      }
      if (!mem) throw bad('This item has no line to keep.');
      let text = mem.text;
      let edited = false;
      if (textIn !== undefined && textIn !== null) {
        if (typeof textIn !== 'string') throw bad('The line must be text.');
        text = cleanMemoryText(redact(textIn));
        if (!text) throw bad('Write the line to keep, or discard it.');
        edited = text !== mem.text;
      }
      const id = mustId(mem.projectId);
      if (!cache.has(id)) {
        await runner.decide(needId, 'dismiss', 'The project is gone.');
        throw new HttpError(404, 'That project is gone, so the item was cleared.');
      }
      // Two Keeps at once (a phone and a desktop) add one line: the second is refused while the first is being decided, and the
      // item is checked again inside the project's queue in case it was decided in between.
      if (deciding.has(needId)) throw new HttpError(409, 'This line is already being kept.');
      deciding.add(needId);
      try {
        await serial(id, async () => {
          const still = runner.needs().find((n) => n.id === needId);
          if (!still || still.status !== 'pending') return;
          const cur = mustProject(id);
          const run = need.runId ? runner.get(need.runId) : undefined;
          const line = learnedLine(text, now(), { agent: mem.agent || 'An agent', ...(run ? { runId: run.id } : {}), ...(mem.untrusted ? { untrusted: true } : {}) });
          // The same line is never written twice (a Keep that was saved but not recorded is safe to repeat).
          if (cur.notes.split(String.fromCharCode(10)).some((l) => l.trim() === line)) return;
          await commit({ ...cur, notes: appendLearned(cur.notes, line), updatedAt: now().toISOString() });
        });
      } finally {
        deciding.delete(needId);
      }
      const latest = runner.needs().find((n) => n.id === needId);
      if (latest && latest.status !== 'pending') return latest;
      const done = await runner.decide(needId, 'allow');
      audit.record('memory.kept', currentActor(), `Kept a line for the project "${mem.projectName}"${edited ? ' after editing it' : ''}.`, { ...(need.agentId ? { agent: need.agentId } : {}), ...(need.runId ? { run: need.runId } : {}), project: id }, { edited });
      return done;
    },
  };
  return service;
}

export type { ProjectInput };
