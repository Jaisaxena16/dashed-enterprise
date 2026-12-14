// The live event stream (Server-Sent Events). Every event gets an id "<bootId>:<seq>".
// A reconnecting tab sends Last-Event-ID: if it is from this boot and still in the ring buffer,
// the missed events are replayed; otherwise the tab gets a fresh snapshot.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerEvent, Snapshot } from '../shared/api.ts';
import { redactDeep, redactSecretsDeep } from './redact.ts';

/**
 * What leaves the server on the event stream. Everything loses personal data as well as keys, except requests: the sender's
 * name, address and phone are what the owner needs to answer them, so those lose keys only.
 */
export function redactEvent(event: ServerEvent): ServerEvent {
  if (event.t === 'request') return redactSecretsDeep(event);
  if (event.t === 'requests') return redactSecretsDeep(event);
  if (event.t === 'snapshot') {
    const { requests, ...rest } = event.snapshot;
    return { t: 'snapshot', snapshot: { ...redactDeep(rest), requests: redactSecretsDeep(requests) } as Snapshot };
  }
  return redactDeep(event);
}

interface Frame {
  seq: number;
  id: string;
  data: string;
}

export class Bus {
  readonly bootId = randomUUID().slice(0, 8);
  private seq = 0;
  private ring: Frame[] = [];
  private clients = new Set<ServerResponse>();
  private listeners = new Set<(e: ServerEvent) => void>();
  private snapshotProvider: () => Snapshot = () => {
    throw new Error('snapshot provider not set');
  };

  setSnapshotProvider(fn: () => Snapshot): void {
    this.snapshotProvider = fn;
  }

  get currentSeq(): number {
    return this.seq;
  }

  /** Browsers connected to the event stream right now (the usage card refreshes more often while any are). */
  get clientCount(): number {
    return this.clients.size;
  }

  /** In-process subscribers (the orchestrator listens for finished runs, for example). */
  on(fn: (e: ServerEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event: ServerEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        /* a listener must never break the stream */
      }
    }
    const seq = ++this.seq;
    const id = `${this.bootId}:${seq}`;
    const data = JSON.stringify(redactEvent(event));
    const frame: Frame = { seq, id, data };
    this.ring.push(frame);
    if (this.ring.length > 1500) this.ring.splice(0, this.ring.length - 1500);
    for (const res of this.clients) write(res, frame);
  }

  attach(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1500\n\n');

    const last = String(req.headers['last-event-id'] ?? '');
    const [boot, seqText] = last.split(':');
    const lastSeq = Number(seqText);
    const oldest = this.ring[0]?.seq ?? this.seq + 1;
    if (boot === this.bootId && Number.isFinite(lastSeq) && lastSeq >= oldest - 1) {
      for (const f of this.ring) if (f.seq > lastSeq) write(res, f);
    } else {
      this.sendSnapshot(res);
    }

    this.clients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* closed */
      }
    }, 15_000);
    const close = () => {
      clearInterval(ping);
      this.clients.delete(res);
    };
    req.on('close', close);
    res.on('error', close);
  }

  private sendSnapshot(res: ServerResponse): void {
    let snapshot: Snapshot;
    try {
      snapshot = this.snapshotProvider();
    } catch (err) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: String(err) })}\n\n`);
      return;
    }
    const frame: Frame = {
      seq: this.seq,
      id: `${this.bootId}:${this.seq}`,
      data: JSON.stringify(redactEvent({ t: 'snapshot', snapshot } satisfies ServerEvent)),
    };
    write(res, frame);
  }

  closeAll(): void {
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
  }
}

function write(res: ServerResponse, f: Frame): void {
  try {
    res.write(`id: ${f.id}\ndata: ${f.data}\n\n`);
  } catch {
    /* client went away */
  }
}
