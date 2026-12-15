// Browser side of the contract: JSON requests (with the CSRF header) and the live event stream.
import type { ServerEvent } from '../../shared/api.ts';
import { CSRF_HEADER, ROUTES } from '../../shared/api.ts';
import type { Upload } from '../../shared/types.ts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

/**
 * A start that would go over a spending, plan or quiet-hours limit comes back 409 with the detail "over-limit" and the
 * question in the message. The page asks the person once (the host in ui/StartAnyway.tsx); "Start anyway" sends the same
 * request again with startAnyway: true, which the server writes to the audit log.
 */
type StartAnywayAsker = (question: string) => Promise<boolean>;
let askStartAnyway: StartAnywayAsker | undefined;
export function setStartAnywayAsker(fn: StartAnywayAsker | undefined): void {
  askStartAnyway = fn;
}
export const DECLINED = 'declined';

let onLocked: () => void = () => undefined;
export function setLockedHandler(fn: () => void): void {
  onLocked = fn;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? { [CSRF_HEADER]: '1' } : { 'Content-Type': 'application/json', [CSRF_HEADER]: '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    if (res.status === 401) onLocked();
    if (res.status === 409 && data?.detail === 'over-limit' && method === 'POST' && askStartAnyway && !(body && (body as { startAnyway?: unknown }).startAnyway === true)) {
      const yes = await askStartAnyway(String(data.error ?? 'This goes over a limit. Start anyway?'));
      if (!yes) throw new ApiError(409, 'Not started, because it was over a limit.', DECLINED);
      return request<T>(method, path, { ...(body && typeof body === 'object' ? body : {}), startAnyway: true });
    }
    throw new ApiError(res.status, data?.error ?? res.statusText, data?.detail);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};

/** Fill a route spec like "POST /api/runs/:id/stop" -> "/api/runs/abc/stop". */
export function path(spec: string, params: Record<string, string> = {}): string {
  const p = spec.split(' ')[1] ?? spec;
  return p.replace(/:([a-zA-Z]+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ''));
}

/**
 * Live events. EventSource reconnects by itself and sends Last-Event-ID, so the server either
 * replays what was missed or sends a fresh snapshot.
 */
export function connectEvents(handlers: {
  onEvent: (e: ServerEvent) => void;
  onOpen: () => void;
  onDrop: () => void;
  /** The stream was refused (not dropped): the browser may have been signed out. */
  onClosed?: () => void;
}): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    if (closed) return;
    source = new EventSource('/api/events', { withCredentials: true });
    source.onopen = () => handlers.onOpen();
    source.onmessage = (msg) => {
      try {
        handlers.onEvent(JSON.parse(msg.data) as ServerEvent);
      } catch {
        /* ignore malformed frame */
      }
    };
    source.onerror = () => {
      handlers.onDrop();
      if (source && source.readyState === EventSource.CLOSED) {
        source = null;
        handlers.onClosed?.();
        retry = setTimeout(open, 2000);
      }
    };
  };
  open();
  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    source?.close();
  };
}

/**
 * Send one file to the upload store (POST /api/uploads): the raw bytes, with the name in x-file-name. Progress is the
 * share of bytes sent, 0 to 1. An abort signal cancels it. The server's own sentence comes back in the error, for
 * example the 413 "That file is larger than the 500 MB limit.".
 */
export function uploadFile(file: File, onProgress: (fraction: number) => void = () => undefined, signal?: AbortSignal): Promise<Upload> {
  return new Promise<Upload>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path(ROUTES.uploadsCreate));
    xhr.responseType = 'text';
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader(CSRF_HEADER, '1');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name || 'file'));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      let data: any;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        data = { error: xhr.responseText };
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.id) {
        onProgress(1);
        resolve(data as Upload);
        return;
      }
      if (xhr.status === 401) onLocked();
      reject(new ApiError(xhr.status, data?.error ?? (xhr.statusText || 'The file could not be uploaded.'), data?.detail));
    };
    xhr.onerror = () => reject(new ApiError(0, 'The file could not be sent. Check that Dashed is still running.'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
}
