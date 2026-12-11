// Dashed's own dropdowns: the owner asked for drop-downs that look better than the
// Windows list a native <select> opens, which cannot be styled. Three controls share one menu:
// - Select: one value. A white pill (44 px, hairline, chevron) that opens a white card of 44 px rows; the chosen row
//   has the light orange tint and a check. A search field sits at the top when there are more than 8 rows.
// - MultiSelect: several values (skills, MCP servers), the same card with a check per row; it stays open while you pick.
// - Suggest: a text field with suggestions under it (a folder, a department): free text, the list only helps.
// The menu flips above the field when there is no room below and never leaves the screen; on a phone it rises as a
// bottom sheet with 52 px rows. Keyboard and screen readers follow the ARIA combobox and listbox patterns: arrows,
// Home and End, Page Up and Down, typeahead, Enter or Space, Escape (closes only the menu), and focus goes back to the
// field. The menu is portalled to <body> (dialogs clip their content), and the field's wrapper owns it (aria-owns) so a
// screen reader keeps it inside the open dialog. Pure rules: ui/selectLogic.ts.
import { createPortal } from 'react-dom';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { cx, useEscape } from './kit.tsx';
import { SEARCH_FROM, filterOptions, moveActive, placeMenu, typeahead, type MenuPlace, type MoveKey, type PickOption } from './selectLogic.ts';
import './select.css';

export interface SelectOption<T extends string = string> extends PickOption {
  value: T;
  /** A leading icon or agent mark, shown in the row and (for the chosen row) in the field. */
  icon?: ReactNode;
}

const PHONE = '(max-width: 767.98px)';
const ROW = 44;
const MOVE_KEYS = new Set<string>(['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']);

function usePhone(): boolean {
  const subscribe = useCallback((cb: () => void) => {
    const m = window.matchMedia(PHONE);
    m.addEventListener('change', cb);
    return () => m.removeEventListener('change', cb);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/** Keeps the menu under (or over) its field while the page scrolls or resizes. */
function usePlacement(open: boolean, anchor: React.RefObject<HTMLElement | null>, rows: number, withSearch: boolean, minWidth?: number): MenuPlace | null {
  const [place, setPlace] = useState<MenuPlace | null>(null);
  const measure = useCallback(() => {
    const el = anchor.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const wanted = Math.min(rows, 8) * ROW + 16 + (withSearch ? 56 : 0) + (rows === 0 ? 48 : 0);
    const next = placeMenu({ top: r.top, left: r.left, width: r.width, height: r.height }, wanted, { width: window.innerWidth, height: window.innerHeight }, { minWidth: minWidth ?? 220, maxWidth: 520 });
    setPlace((p) => (p && p.top === next.top && p.bottom === next.bottom && p.left === next.left && p.width === next.width && p.maxHeight === next.maxHeight && p.above === next.above ? p : next));
  }, [anchor, rows, withSearch, minWidth]);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);
  return open ? place : null;
}

/** Closes on a press outside the field and the menu (the press still lands where it was aimed). */
function useOutsidePress(open: boolean, inside: (t: Node) => boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  const within = useRef(inside);
  within.current = inside;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && !within.current(t)) latest.current();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
}

// ---------------------------------------------------------------- the menu card and its rows

function OptionRow<T extends string>({
  o,
  id,
  active,
  selected,
  multi,
  onPick,
  onHover,
}: {
  o: SelectOption<T>;
  id: string;
  active: boolean;
  selected: boolean;
  multi: boolean;
  onPick: () => void;
  onHover: () => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={o.disabled || undefined}
      title={o.title}
      className={cx('sel-opt', o.muted && 'is-muted', active && 'is-active', selected && 'is-selected', o.disabled && 'is-disabled', multi && 'sel-opt--multi')}
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={onHover}
      onClick={() => {
        if (!o.disabled) onPick();
      }}
    >
      {multi ? (
        <span className="sel-opt__box" aria-hidden>
          {selected ? <Check /> : null}
        </span>
      ) : null}
      {o.icon ? (
        <span className="sel-opt__icon" aria-hidden>
          {o.icon}
        </span>
      ) : null}
      <span className="sel-opt__text">
        <span className="sel-opt__label">{o.label}</span>
        {o.hint ? <span className="sel-opt__hint">{o.hint}</span> : null}
      </span>
      {!multi && selected ? <Check className="sel-opt__check" aria-hidden /> : null}
    </div>
  );
}

interface MenuProps<T extends string> {
  open: boolean;
  phone: boolean;
  place: MenuPlace | null;
  title: string;
  listId: string;
  menuRef: React.RefObject<HTMLDivElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
  options: SelectOption<T>[];
  active: number;
  isSelected: (v: T) => boolean;
  multi: boolean;
  label: string;
  onPick: (o: SelectOption<T>) => void;
  onHover: (i: number) => void;
  /** The search field, when there is one. */
  search?: ReactNode;
  empty: string;
  onClose: () => void;
  /** Keys pressed while the list itself has focus (the phone sheet). */
  onListKey?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  listFocusable: boolean;
  footer?: ReactNode;
}

function Menu<T extends string>(p: MenuProps<T>) {
  const optId = (i: number) => `${p.listId}-o${i}`;
  const list = (
    <div
      ref={p.listRef}
      id={p.listId}
      role="listbox"
      aria-label={p.label}
      aria-multiselectable={p.multi || undefined}
      tabIndex={p.listFocusable ? 0 : -1}
      aria-activedescendant={p.listFocusable && p.active >= 0 ? optId(p.active) : undefined}
      className="sel-list"
      onKeyDown={p.onListKey}
    >
      {p.options.length ? (
        p.options.map((o, i) => (
          <OptionRow
            key={o.value}
            o={o}
            id={optId(i)}
            active={i === p.active}
            selected={p.isSelected(o.value)}
            multi={p.multi}
            onPick={() => p.onPick(o)}
            onHover={() => p.onHover(i)}
          />
        ))
      ) : (
        <div className="sel-empty" role="presentation">
          {p.empty}
        </div>
      )}
    </div>
  );
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {p.open && p.phone ? (
        <div className="sel-layer" key="sheet">
          <motion.div className="sel-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} onClick={p.onClose} />
          <motion.div
            ref={p.menuRef}
            className="sel-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={p.title}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <div className="sel-sheet__head">
              <span className="sel-sheet__title">{p.title}</span>
              <button type="button" className="sel-sheet__close" onClick={p.onClose} aria-label="Close the list">
                <X aria-hidden />
              </button>
            </div>
            {p.search}
            {list}
            {p.footer}
          </motion.div>
        </div>
      ) : p.open && p.place ? (
        <motion.div
          key="menu"
          ref={p.menuRef}
          className={cx('sel-menu', p.place.above && 'is-above')}
          style={p.place.above ? { bottom: p.place.bottom, left: p.place.left, width: p.place.width, maxHeight: p.place.maxHeight } : { top: p.place.top, left: p.place.left, width: p.place.width, maxHeight: p.place.maxHeight }}
          initial={{ opacity: 0, y: p.place.above ? 6 : -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: p.place.above ? 4 : -4, scale: 0.98, transition: { duration: 0.12 } }}
          transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
        >
          {p.search}
          {list}
          {p.footer}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

// ---------------------------------------------------------------- Select and MultiSelect

interface BaseProps<T extends string> {
  options: SelectOption<T>[];
  /** Shown in the field when nothing (or something not in the list) is chosen. */
  placeholder?: string;
  /** The field's id, so a <label htmlFor> names it. */
  id?: string;
  /** A name when there is no visible label. */
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-labelledby'?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Search at the top of the menu. Defaults to on when there are more than 8 rows. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Class on the field (the pill). */
  className?: string;
  /** Class on the wrapper. */
  wrapClassName?: string;
  /** The menu is at least this wide (default 220 px). */
  menuMinWidth?: number;
  /** What the menu says when the search matches nothing. */
  emptyText?: string;
  /** "inline": a quiet field with no pill, for a value inside a sentence or a row. Still 44 px to touch. */
  variant?: 'pill' | 'inline';
}

export interface SelectProps<T extends string> extends BaseProps<T> {
  value: T;
  onChange: (value: T) => void;
  /** Overrides the chosen row's icon in the field. */
  leading?: ReactNode;
  /** Show no icon in the field (an avatar already sits beside it). */
  hideFieldIcon?: boolean;
}

export interface MultiSelectProps<T extends string> extends BaseProps<T> {
  value: T[];
  onChange: (value: T[]) => void;
  /** What the field shows (default: the chosen labels, or the placeholder). */
  children?: ReactNode;
}

type PickerProps<T extends string> = BaseProps<T> & {
  multi: boolean;
  values: T[];
  pick: (o: SelectOption<T>) => void;
  display: ReactNode;
  leading?: ReactNode;
  chosenLabel?: string;
  chosenTitle?: string;
  chosenMuted?: boolean;
};

function Picker<T extends string>(props: PickerProps<T>) {
  const { options, multi, values, disabled } = props;
  const phone = usePhone();
  const searchable = props.searchable ?? options.length > SEARCH_FROM;
  const uid = useId();
  const listId = `${uid}-list`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const typed = useRef({ text: '', at: 0 });

  const shown = useMemo(() => (searchable ? filterOptions(options, query) : options), [options, query, searchable]);
  const isSelected = useCallback((v: T) => values.includes(v), [values]);
  const place = usePlacement(open && !phone, triggerRef, shown.length, searchable, props.menuMinWidth);
  const name = props['aria-label'] ?? '';
  const title = name || props.placeholder || 'Choose';

  const openMenu = (at?: number) => {
    if (disabled) return;
    setQuery('');
    setOpen(true);
    const all = options;
    const chosen = all.findIndex((o) => values.includes(o.value) && !o.disabled);
    setActive(at ?? (chosen >= 0 ? chosen : moveActive(all, -1, 'Home')));
  };

  const close = useCallback((focusField = true) => {
    setOpen(false);
    setQuery('');
    if (focusField) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEscape(open, () => close(true));
  useOutsidePress(
    open,
    (t) => !!(triggerRef.current?.contains(t) || menuRef.current?.contains(t)),
    () => close(false),
  );

  // Focus: the search field on a wider screen, the list in the phone sheet; otherwise it stays on the field.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      if (searchable && !phone) searchRef.current?.focus({ preventScroll: true });
      else if (phone) listRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [open, searchable, phone]);

  // Keep the active row in sight.
  useEffect(() => {
    if (!open || active < 0) return;
    const el = document.getElementById(`${listId}-o${active}`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const choose = (o: SelectOption<T>) => {
    if (o.disabled) return;
    props.pick(o);
    if (!multi) close(true);
  };

  /** Arrows, Home and End, Page keys, Enter or Space, typeahead. Returns true when the key was used. */
  const navKey = (e: ReactKeyboardEvent, inSearch: boolean): boolean => {
    const k = e.key;
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        openMenu();
        return true;
      }
      if (k === 'Home' || k === 'End') {
        openMenu(moveActive(options, -1, k));
        return true;
      }
      if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && k !== ' ') {
        const now = Date.now();
        typed.current = { text: now - typed.current.at < 600 ? typed.current.text + k : k, at: now };
        const hit = typeahead(options, typed.current.text, options.findIndex((o) => values.includes(o.value)));
        openMenu(hit >= 0 ? hit : undefined);
        return true;
      }
      return false;
    }
    if (MOVE_KEYS.has(k)) {
      if (inSearch && (k === 'Home' || k === 'End')) return false; // the caret moves in the search field
      setActive((a) => moveActive(shown, a, k as MoveKey));
      return true;
    }
    if (k === 'Enter' || (k === ' ' && !inSearch && !(Date.now() - typed.current.at < 600 && typed.current.text))) {
      const o = shown[active];
      if (o) choose(o);
      else if (!multi) close(true);
      return true;
    }
    if (k === 'Tab') {
      close(false);
      triggerRef.current?.focus({ preventScroll: true }); // the Tab then moves on from the field
      return false;
    }
    if (!inSearch && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      typed.current = { text: now - typed.current.at < 600 ? typed.current.text + k : k, at: now };
      const hit = typeahead(shown, typed.current.text, active);
      if (hit >= 0) setActive(hit);
      return true;
    }
    return false;
  };

  const onFieldKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (navKey(e, false)) e.preventDefault();
  };
  const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (navKey(e, false)) e.preventDefault();
  };
  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (navKey(e, true)) e.preventDefault();
  };

  const optId = (i: number) => `${listId}-o${i}`;
  const fieldOwnsActive = open && !searchable && !phone;

  const search = searchable ? (
    <label className="sel-search">
      <Search aria-hidden />
      <input
        ref={searchRef}
        className="sel-search__input"
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 && shown[active] ? optId(active) : undefined}
        aria-label={`Search ${title.toLowerCase()}`}
        placeholder={props.searchPlaceholder ?? 'Search'}
        value={query}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          const q = e.target.value;
          setQuery(q);
          const next = filterOptions(options, q);
          const chosen = next.findIndex((o) => values.includes(o.value) && !o.disabled);
          setActive(q.trim() ? moveActive(next, -1, 'Home') : chosen >= 0 ? chosen : moveActive(next, -1, 'Home'));
        }}
        onKeyDown={onSearchKey}
      />
    </label>
  ) : undefined;

  return (
    <span className={cx('sel', props.variant === 'inline' && 'sel--inline', props.wrapClassName)} aria-owns={open ? listId : undefined}>
      <button
        ref={triggerRef}
        id={props.id}
        type="button"
        role="combobox"
        title={props.chosenTitle}
        className={cx('sel-field', props.chosenMuted && 'is-muted', open && 'is-open', props.invalid && 'is-invalid', props.className)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={props['aria-label']}
        aria-labelledby={props['aria-labelledby']}
        aria-describedby={props['aria-describedby']}
        aria-invalid={props.invalid || undefined}
        aria-activedescendant={fieldOwnsActive && active >= 0 && shown[active] ? optId(active) : undefined}
        disabled={disabled}
        onClick={() => (open ? close(true) : openMenu())}
        onKeyDown={onFieldKey}
      >
        {props.leading ? (
          <span className="sel-field__icon" aria-hidden>
            {props.leading}
          </span>
        ) : null}
        <span className={cx('sel-field__value', props.chosenLabel === undefined && 'is-placeholder')}>{props.display}</span>
        <ChevronDown className="sel-field__chev" aria-hidden />
      </button>
      <Menu
        open={open}
        phone={phone}
        place={place}
        title={title}
        listId={listId}
        menuRef={menuRef}
        listRef={listRef}
        options={shown}
        active={active}
        isSelected={isSelected}
        multi={multi}
        label={title}
        onPick={choose}
        onHover={setActive}
        search={search}
        empty={props.emptyText ?? (query ? `Nothing matches "${query}".` : 'Nothing to choose yet.')}
        onClose={() => close(true)}
        onListKey={phone ? onListKey : undefined}
        listFocusable={phone}
        footer={
          multi ? (
            <div className="sel-foot">
              <span className="sel-foot__count">{values.length ? `${values.length} chosen` : 'None chosen'}</span>
              <button type="button" className="sel-foot__done" onClick={() => close(true)}>
                Done
              </button>
            </div>
          ) : undefined
        }
      />
    </span>
  );
}

/** One value from a list, in Dashed's own dropdown (a drop-in for a native <select>). */
export function Select<T extends string>({ value, onChange, leading, hideFieldIcon, ...rest }: SelectProps<T>) {
  const chosen = rest.options.find((o) => o.value === value);
  return (
    <Picker
      {...rest}
      multi={false}
      values={chosen ? [value] : []}
      pick={(o) => {
        if (o.value !== value) onChange(o.value);
      }}
      leading={hideFieldIcon ? undefined : (leading ?? chosen?.icon)}
      display={chosen?.label ?? rest.placeholder ?? 'Choose'}
      chosenLabel={chosen?.label}
      chosenTitle={chosen?.title}
      chosenMuted={chosen?.muted}
    />
  );
}

/** Several values from a long list, with search; it stays open while you pick. */
export function MultiSelect<T extends string>({ value, onChange, children, ...rest }: MultiSelectProps<T>) {
  const labels = rest.options.filter((o) => value.includes(o.value)).map((o) => o.label);
  return (
    <Picker
      {...rest}
      multi
      values={value}
      pick={(o) => onChange(value.includes(o.value) ? value.filter((v) => v !== o.value) : [...value, o.value])}
      display={children ?? (labels.length ? (labels.length > 2 ? `${labels.slice(0, 2).join(', ')} and ${labels.length - 2} more` : labels.join(', ')) : (rest.placeholder ?? 'Choose'))}
      chosenLabel={children || labels.length ? 'set' : undefined}
    />
  );
}

// ---------------------------------------------------------------- Suggest (free text with suggestions)

export interface SuggestProps {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  id?: string;
  className?: string;
  placeholder?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  onBlur?: () => void;
  spellCheck?: boolean;
  maxLength?: number;
}

/** A text field with a styled list of suggestions under it (in place of a native <datalist>). Free text is fine. */
export function Suggest(props: SuggestProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const all = useMemo(() => [...new Set(props.suggestions.filter(Boolean))].map((s) => ({ value: s, label: s })), [props.suggestions]);
  // While the field holds exactly one suggestion (or nothing), show them all; otherwise the ones that match.
  const shown = useMemo(() => {
    const v = props.value.trim();
    if (!v || all.some((o) => o.value === v)) return all;
    return filterOptions(all, v);
  }, [all, props.value]);
  const place = usePlacement(open && shown.length > 0, inputRef, shown.length, false, 260);
  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);
  useEscape(open && shown.length > 0, close);
  useOutsidePress(open, (t) => !!(inputRef.current?.contains(t) || menuRef.current?.contains(t)), close);
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${listId}-o${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const pick = (o: PickOption) => {
    props.onChange(o.value);
    close();
    inputRef.current?.focus({ preventScroll: true });
  };
  const visible = open && shown.length > 0;
  return (
    <span className="sel sel--suggest" aria-owns={visible ? listId : undefined}>
      <input
        ref={inputRef}
        id={props.id}
        className={props.className ?? 'input'}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={listId}
        aria-activedescendant={visible && active >= 0 ? `${listId}-o${active}` : undefined}
        aria-label={props['aria-label']}
        aria-describedby={props['aria-describedby']}
        aria-invalid={props['aria-invalid']}
        value={props.value}
        placeholder={props.placeholder}
        spellCheck={props.spellCheck}
        maxLength={props.maxLength}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => props.onBlur?.()}
        onChange={(e) => {
          props.onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'PageDown' || e.key === 'PageUp') {
            e.preventDefault();
            if (!open) setOpen(true);
            setActive((a) => moveActive(shown, a, e.key as MoveKey));
          } else if (e.key === 'Enter' && visible && active >= 0 && shown[active]) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === 'Tab') {
            close();
          }
        }}
      />
      <Menu
        open={visible}
        phone={false}
        place={place}
        title={props['aria-label'] ?? 'Suggestions'}
        listId={listId}
        menuRef={menuRef}
        listRef={listRef}
        options={shown}
        active={active}
        isSelected={(v) => v === props.value}
        multi={false}
        label="Suggestions"
        onPick={pick}
        onHover={setActive}
        empty=""
        onClose={close}
        listFocusable={false}
      />
    </span>
  );
}
