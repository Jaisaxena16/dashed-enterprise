// Notion data source schema: parsing, the auto-mapper, mapping checks and the lists a mapping produces. Pure, so the
// auto-mapper can be tested on sample schemas without any request.
import type { NotionField, NotionProps, StatusRole, TaskOption, TaskStatusDef } from '../../shared/types.ts';
import { LIMITS, NOTION_FIELDS, NOTION_FIELD_LABEL, NOTION_FIELD_TYPES, checkOptions, checkStatuses, guessRoles, type Checked } from '../../shared/tasks.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export interface SchemaProp {
  id: string;
  name: string;
  type: string;
  options: { id: string; name: string }[];
  /** A number property's format, such as "percent". */
  format?: string;
}
export type Schema = Map<string, SchemaProp>;

export function parseSchema(dataSource: unknown): Schema {
  const out: Schema = new Map();
  for (const [key, raw] of Object.entries(obj(obj(dataSource).properties))) {
    const p = obj(raw);
    const type = str(p.type);
    const name = str(p.name) || key;
    const options = arr(obj(p[type]).options)
      .map((o) => ({ id: str(obj(o).id), name: str(obj(o).name) }))
      .filter((o) => o.id && o.name);
    const format = type === 'number' ? str(obj(p.number).format) || undefined : undefined;
    if (str(p.id)) out.set(name, { id: str(p.id), name, type, options, ...(format ? { format } : {}) });
  }
  return out;
}

const NAME_HINT: Record<NotionField, RegExp> = {
  title: /./,
  status: /status|stage|state/i,
  priority: /priorit|urgen|importance/i,
  category: /categor|department|dept|area|team|type|group/i,
  assignees: /assign|owner|people|who|lead/i,
  due: /due|deadline|target|end|finish/i,
  progress: /progress|percent|complete|done|%/i,
  notes: /note/i,
  description: /descr|summary|detail|about/i,
  outstanding: /outstanding|resource|blocker|remaining|to.?do|needs/i,
};

/**
 * Guesses which property carries each field: by type first, then by name. A property is used for one field only.
 * Anything it cannot place stays unmapped (the person can choose it by hand).
 */
export function autoMap(schema: Schema): NotionProps {
  const all = [...schema.values()];
  const props: NotionProps = {};
  const used = new Set<string>();
  const take = (field: NotionField, p: SchemaProp | undefined) => {
    if (!p) return;
    props[field] = p.name;
    used.add(p.name);
  };
  const free = (types: readonly string[]) => all.filter((p) => !used.has(p.name) && types.includes(p.type));
  const byName = (field: NotionField, types: readonly string[]) => free(types).find((p) => NAME_HINT[field].test(p.name));

  take('title', all.find((p) => p.type === 'title'));
  take('status', byName('status', ['status', 'select']) ?? free(['status'])[0]);
  take('due', byName('due', ['date']) ?? free(['date'])[0]);
  take('priority', byName('priority', ['select']));
  take('category', byName('category', ['select']));
  take('assignees', byName('assignees', ['people']) ?? free(['people'])[0] ?? byName('assignees', ['multi_select']));
  take('progress', byName('progress', ['number', 'formula']));
  take('notes', byName('notes', ['rich_text']));
  take('description', byName('description', ['rich_text']));
  take('outstanding', byName('outstanding', ['rich_text']));
  return props;
}

/** A mapping the person chose: every property must exist, suit its field, and serve one field only. */
export function checkMapping(schema: Schema, input: unknown): Checked<NotionProps> {
  const o = obj(input);
  const out: NotionProps = {};
  const used = new Map<string, NotionField>();
  for (const field of NOTION_FIELDS) {
    const name = o[field];
    if (name === undefined || name === null || name === '') continue;
    if (typeof name !== 'string') return { ok: false, error: `The ${NOTION_FIELD_LABEL[field].toLowerCase()} mapping must be a property name.` };
    const p = schema.get(name);
    if (!p) return { ok: false, error: `The source has no property called "${name.slice(0, 60)}".` };
    if (!NOTION_FIELD_TYPES[field].includes(p.type)) {
      return { ok: false, error: `"${p.name}" cannot hold ${NOTION_FIELD_LABEL[field].toLowerCase()}. Choose a ${NOTION_FIELD_TYPES[field].join(' or ').replace(/_/g, ' ')} property.` };
    }
    const prev = used.get(p.name);
    if (prev) return { ok: false, error: `"${p.name}" is chosen for ${NOTION_FIELD_LABEL[prev].toLowerCase()} and ${NOTION_FIELD_LABEL[field].toLowerCase()}. Each property can serve one field.` };
    used.set(p.name, field);
    out[field] = p.name;
  }
  if (!out.title) return { ok: false, error: 'Choose the property that holds the task title.' };
  return { ok: true, value: out };
}

export interface DerivedLists {
  statuses?: TaskStatusDef[];
  priorities?: TaskOption[];
  categories?: TaskOption[];
}

/**
 * The lists a mapping produces: the options of the mapped status, priority and category properties. A field that is not
 * mapped produces no list, so the person's own list stays for it. Roles come from `roles` (by option id) or a guess.
 */
export function listsFromSchema(schema: Schema, props: NotionProps, roles: Record<string, StatusRole> = {}): Checked<DerivedLists> {
  const out: DerivedLists = {};
  const sp = props.status ? schema.get(props.status) : undefined;
  if (sp) {
    const guessed = guessRoles(sp.options.map((o) => o.name));
    const list = sp.options.map((o, i) => ({ id: o.id, label: o.name, role: roles[o.id] ?? guessed[i] }));
    const c = checkStatuses(list, false);
    if (!c.ok) return { ok: false, error: `The ${sp.name} property in Notion does not suit Dashed. ${c.error}` };
    out.statuses = c.value;
  }
  for (const [field, key] of [['priority', 'priorities'], ['category', 'categories']] as const) {
    const p = props[field] ? schema.get(props[field] as string) : undefined;
    if (!p) continue;
    const c = checkOptions(p.options.map((o) => ({ id: o.id, label: o.name })), field);
    if (!c.ok) return { ok: false, error: `The ${p.name} property in Notion does not suit Dashed. ${c.error}` };
    out[key] = c.value;
  }
  return { ok: true, value: out };
}

export const CAPS_NOTE = `Dashed handles up to ${LIMITS.statuses} statuses, ${LIMITS.priorities} priorities and ${LIMITS.categories} categories.`;
