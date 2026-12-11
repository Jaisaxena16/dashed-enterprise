// Attach files: a paperclip button, drop anywhere on the owning box, paste from the clipboard, and one chip per file
// with its own progress, ready check, error and remove button. A composer calls useAttach() once, puts <AttachDrop>
// around its box, <AttachButton> where the paperclip belongs and <AttachChips> where the chips go, and sends
// attach.field with its request. Submit waits while attach.busy (BUSY_TITLE is the button title).
// Removing a chip only drops it from the request: the upload stays in the store, because it may be attached elsewhere.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, File as FileIcon, FileArchive, FileAudio, FileSpreadsheet, FileText, FileVideo, Image as ImageIcon, Paperclip, RotateCcw, X, type LucideIcon } from 'lucide-react';
import { uploadFile } from '../api.ts';
import { IconButton, cx } from './kit.tsx';
import { useDashed } from '../store.ts';
import {
  MAX_ATTACHMENTS,
  attachmentsField,
  chipsReducer,
  guessKind,
  isUploading,
  kindIcon,
  pastedName,
  pasteAttachesFiles,
  readyIds,
  sizeLabel,
  tooLargeMessage,
  type Chip,
  type ChipAction,
  type ChipOrigin,
  type KindIcon,
} from './attachLogic.ts';
import './attach.css';

/** Chips spring in with exactly these values. */
export const CHIP_SPRING = { type: 'spring', stiffness: 500, damping: 32 } as const;

export const ICONS: Record<KindIcon, LucideIcon> = {
  FileText,
  Image: ImageIcon,
  FileSpreadsheet,
  FileArchive,
  FileAudio,
  FileVideo,
  File: FileIcon,
};

export interface AttachApi {
  chips: Chip[];
  /** Ready upload ids, in order. */
  ids: string[];
  /** The request field: the ids, or undefined when nothing is attached. */
  field: string[] | undefined;
  /** True while a file is still sending. */
  busy: boolean;
  dragging: boolean;
  /** A short sentence when something was left out, such as the 20 file limit. */
  note: string;
  addFiles: (files: File[], origin?: ChipOrigin) => void;
  remove: (key: string) => void;
  retry: (key: string) => void;
  /** Empty the list (after a send), or replace it with ready chips (editing a task). */
  reset: (chips?: Chip[]) => void;
  /** Add loaded chips (a task's existing files) without discarding what the person already added or aborting uploads. */
  merge: (chips: Chip[]) => void;
  setDragging: (v: boolean) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

const message = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'The file could not be uploaded.');

export function useAttach(opts: { initial?: Chip[]; onChange?: (ids: string[]) => void } = {}): AttachApi {
  const [chips, setChips] = useState<Chip[]>(opts.initial ?? []);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState('');
  const latest = useRef(chips);
  const files = useRef(new Map<string, File>());
  const aborts = useRef(new Map<string, AbortController>());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const seq = useRef(0);
  const onChange = useRef(opts.onChange);
  useEffect(() => {
    onChange.current = opts.onChange;
  });

  // The list is updated here, then handed to React, so two drops in one breath still count the 20 file limit right.
  const apply = useCallback((a: ChipAction) => {
    latest.current = chipsReducer(latest.current, a);
    setChips(latest.current);
  }, []);

  const send = useCallback(
    (key: string) => {
      const file = files.current.get(key);
      if (!file) return;
      // Over the limit: say so now, in the server's own words, instead of sending it to be cut off mid-stream.
      const tooLarge = tooLargeMessage(file.size, useDashed.getState().settings?.uploadMaxMb ?? 500);
      if (tooLarge) {
        apply({ type: 'fail', key, error: tooLarge });
        return;
      }
      const ctl = new AbortController();
      aborts.current.set(key, ctl);
      uploadFile(file, (progress) => apply({ type: 'progress', key, progress }), ctl.signal).then(
        (upload) => {
          aborts.current.delete(key);
          files.current.delete(key);
          if (latest.current.some((c) => c.key === key)) apply({ type: 'done', key, upload });
        },
        (err) => {
          aborts.current.delete(key);
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (latest.current.some((c) => c.key === key)) apply({ type: 'fail', key, error: message(err) });
        },
      );
    },
    [apply],
  );

  const addFiles = useCallback(
    (list: File[], origin: ChipOrigin = 'pick') => {
      if (!list.length) return;
      const room = Math.max(0, MAX_ATTACHMENTS - latest.current.length);
      const take = list.slice(0, room);
      setNote(take.length < list.length ? `You can attach up to ${MAX_ATTACHMENTS} files. The rest were left out.` : '');
      const made: Chip[] = take.map((f) => {
        seq.current += 1;
        const name = origin === 'paste' ? pastedName(f, seq.current) : f.name || 'file';
        const key = `f${Date.now().toString(36)}${seq.current.toString(36)}`;
        files.current.set(key, name === f.name ? f : new File([f], name, { type: f.type }));
        return { key, name, size: f.size, kind: guessKind(name, f.type), status: 'uploading', progress: 0, origin };
      });
      if (!made.length) return;
      apply({ type: 'add', chips: made });
      for (const c of made) send(c.key);
    },
    [apply, send],
  );

  const remove = useCallback(
    (key: string) => {
      aborts.current.get(key)?.abort();
      aborts.current.delete(key);
      files.current.delete(key);
      setNote('');
      apply({ type: 'remove', key });
    },
    [apply],
  );

  const retry = useCallback(
    (key: string) => {
      apply({ type: 'retry', key });
      send(key);
    },
    [apply, send],
  );

  const reset = useCallback(
    (next?: Chip[]) => {
      for (const c of aborts.current.values()) c.abort();
      aborts.current.clear();
      files.current.clear();
      setNote('');
      apply({ type: 'reset', chips: next });
    },
    [apply],
  );

  const merge = useCallback((loaded: Chip[]) => apply({ type: 'merge', chips: loaded }), [apply]);

  // Closing the box cancels anything still sending.
  useEffect(() => {
    const open = aborts.current;
    return () => {
      for (const c of open.values()) c.abort();
    };
  }, []);

  const ids = readyIds(chips);
  const idsKey = ids.join(',');
  useEffect(() => {
    onChange.current?.(idsKey ? idsKey.split(',') : []);
  }, [idsKey]);

  return { chips, ids, field: attachmentsField(chips), busy: isUploading(chips), dragging, note, addFiles, remove, retry, reset, merge, setDragging, inputRef };
}

// ---------------------------------------------------------------- the paperclip

export function AttachButton({ attach, className, label = 'Attach files' }: { attach: AttachApi; className?: string; label?: string }) {
  const full = attach.chips.length >= MAX_ATTACHMENTS;
  return (
    <>
      <IconButton
        icon={Paperclip}
        label={full ? `You can attach up to ${MAX_ATTACHMENTS} files` : label}
        className={cx('attach-btn', attach.chips.length > 0 && 'has-files', className)}
        disabled={full}
        onClick={() => attach.inputRef.current?.click()}
      />
      <input
        ref={attach.inputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          attach.addFiles(picked, 'pick');
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------- the owning box: drop and paste

const isFileDrag = (e: globalThis.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
/** A file dropped outside every box would make the browser open it and leave the page. One shared guard while any box is mounted. */
const guard = (e: globalThis.DragEvent) => {
  if (isFileDrag(e)) e.preventDefault();
};
let mounted = 0;
function useWindowDropGuard(): void {
  useEffect(() => {
    if (mounted++ === 0) {
      window.addEventListener('dragover', guard);
      window.addEventListener('drop', guard);
    }
    return () => {
      if (--mounted === 0) {
        window.removeEventListener('dragover', guard);
        window.removeEventListener('drop', guard);
      }
    };
  }, []);
}

/** Wrap the whole composer or form. While files are dragged over it, a dashed outline says where to let go. */
export function AttachDrop({ attach, className, children, onKeyDownCapture, ref, ...rest }: { attach: AttachApi; children: ReactNode; ref?: Ref<HTMLDivElement> } & HTMLAttributes<HTMLDivElement>) {
  useWindowDropGuard();
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const { setDragging, addFiles, dragging } = attach;
  const stop = useCallback(() => {
    depth.current = 0;
    setDragging(false);
  }, [setDragging]);

  // Escape cancels the outline even when the drag was started elsewhere.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') stop();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('dragend', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('dragend', stop);
      window.removeEventListener('drop', stop);
    };
  }, [dragging, stop]);

  return (
    <div
      {...rest}
      ref={ref}
      className={cx('attach-drop', dragging && 'is-dragging', className)}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        stop();
        addFiles(Array.from(e.dataTransfer.files), 'drop');
      }}
      onPaste={(e: ClipboardEvent<HTMLDivElement>) => {
        const clip = e.clipboardData;
        // Text on the clipboard wins: Excel, Word and Outlook add a picture beside the text, and that must paste as text.
        if (!pasteAttachesFiles({ files: clip?.files, text: clip?.getData('text/plain') })) return;
        const pasted = Array.from(clip?.files ?? []);
        e.preventDefault();
        addFiles(pasted, 'paste');
      }}
      onKeyDownCapture={(e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape' && dragging) {
          e.stopPropagation();
          stop();
        }
        onKeyDownCapture?.(e);
      }}
    >
      {children}
      <AnimatePresence>
        {dragging ? (
          <motion.div
            key="hint"
            className="attach-drop__hint"
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.14 }}
          >
            <Paperclip aria-hidden />
            <span>Drop files to attach</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

// ---------------------------------------------------------------- the chips

function ChipView({ chip, attach }: { chip: Chip; attach: AttachApi }) {
  const Icon = ICONS[kindIcon(chip.kind, chip.name)];
  const from = chip.origin === 'drop' ? { y: 10 } : chip.origin === 'load' ? { y: 0 } : { x: -10 };
  return (
    <motion.li
      layout="position"
      className={cx('attach-chip', `is-${chip.status}`)}
      title={chip.error}
      initial={{ opacity: 0, scale: 0.94, ...from }}
      animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.14 } }}
      transition={CHIP_SPRING}
    >
      {chip.status === 'uploading' ? (
        <motion.span className="attach-chip__fill" aria-hidden initial={false} animate={{ scaleX: chip.progress }} transition={{ duration: 0.18, ease: 'easeOut' }} />
      ) : null}
      <span className="attach-chip__main">
        <Icon className="attach-chip__icon" aria-hidden />
        <span className="attach-chip__name">{chip.name}</span>
        <span className="attach-chip__size num">{chip.status === 'uploading' ? `${Math.round(chip.progress * 100)}%` : sizeLabel(chip.size)}</span>
        {chip.status === 'ready' ? (
          <motion.span className="attach-chip__check" role="img" aria-label="Ready" initial={{ scale: 0.3, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={CHIP_SPRING}>
            <Check aria-hidden />
          </motion.span>
        ) : null}
        {chip.status === 'error' ? (
          <button type="button" className="attach-chip__retry" aria-label={`Try again: ${chip.name}`} onClick={() => attach.retry(chip.key)}>
            <RotateCcw aria-hidden />
            Try again
          </button>
        ) : null}
        <button type="button" className="attach-chip__remove" aria-label={`Remove ${chip.name}`} title={`Remove ${chip.name}`} onClick={() => attach.remove(chip.key)}>
          <X aria-hidden />
        </button>
      </span>
      {chip.status === 'uploading' ? <span className="fx-sr">Uploading {chip.name}</span> : null}
      {chip.status === 'error' && chip.error ? <span className="attach-chip__error">{chip.error}</span> : null}
    </motion.li>
  );
}

export function AttachChips({ attach, className }: { attach: AttachApi; className?: string }) {
  if (!attach.chips.length && !attach.note) return null;
  return (
    <div className={cx('attach-chips', className)}>
      <ul className="attach-chips__list" aria-label="Attached files" aria-live="polite">
        <AnimatePresence initial={false} mode="popLayout">
          {attach.chips.map((c) => (
            <ChipView key={c.key} chip={c} attach={attach} />
          ))}
        </AnimatePresence>
      </ul>
      {attach.note ? (
        <p className="attach-chips__note" role="status">
          {attach.note}
        </p>
      ) : null}
    </div>
  );
}

/** The paperclip and the chips together, for a box that has room for both in one place. */
export function Attach({ attach, className }: { attach: AttachApi; className?: string }) {
  return (
    <div className={cx('attach', className)}>
      <AttachButton attach={attach} />
      <AttachChips attach={attach} />
    </div>
  );
}
