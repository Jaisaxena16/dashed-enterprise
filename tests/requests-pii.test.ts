// SEC-04: the owner sees the request sender's real name and address (the owner needs them to reply), and a note the owner types
// keeps its phone numbers. Keys and tokens are still hidden everywhere.
// Run: npx tsx --test tests/requests-pii.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import type { ServerEvent, Snapshot } from '../shared/api.ts';
import { Bus, redactEvent } from '../server/events.ts';
import { JsonStore } from '../server/store.ts';
import { createRequests } from '../server/integrations/requests.ts';
import { redactSecretsDeep } from '../server/redact.ts';

test('redactSecretsDeep hides keys and leaves emails and phone numbers', () => {
  const out = redactSecretsDeep({ a: 'mail pat@example.com or 0412 345 678', b: ['key sk-ant-abcdefghijklmnopqrstuvwx'], n: 4 });
  assert.equal(out.a, 'mail pat@example.com or 0412 345 678');
  assert.ok(!JSON.stringify(out).includes('sk-ant-abcdefghijklmnopqrstuvwx'));
  assert.equal(out.n, 4);
});

test('redactEvent keeps the sender on request events and in the snapshot, and still hides personal data elsewhere', () => {
  const request = { ref: 'REQ-0001', name: 'Pat Example', email: 'pat@example.com', title: 'Help 0412 345 678' };
  const sent = redactEvent({ t: 'request', request } as unknown as ServerEvent) as unknown as { request: typeof request };
  assert.equal(sent.request.email, 'pat@example.com');
  assert.equal(sent.request.name, 'Pat Example');
  const list = redactEvent({ t: 'requests', requests: [request] } as unknown as ServerEvent) as unknown as { requests: (typeof request)[] };
  assert.equal(list.requests[0].email, 'pat@example.com');
  const snap = redactEvent({ t: 'snapshot', snapshot: { requests: [request], tasks: [{ title: 'Email pat@example.com' }] } as unknown as Snapshot }) as unknown as {
    snapshot: { requests: (typeof request)[]; tasks: { title: string }[] };
  };
  assert.equal(snap.snapshot.requests[0].email, 'pat@example.com');
  assert.equal(snap.snapshot.tasks[0].title, 'Email [email]@example.com');
  const other = redactEvent({ t: 'toast', level: 'info', text: 'Mail pat@example.com' } as ServerEvent) as unknown as { text: string };
  assert.equal(other.text, 'Mail [email]@example.com');
});

test("the owner's note keeps a phone number the owner typed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-pii-'));
  try {
    const bus = new Bus();
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const r = createRequests({ store: new JsonStore(dir), bus, log: quiet, settings: () => DEFAULT_SETTINGS });
    const made = r.create({
      name: 'Alex Example',
      email: 'alex@example.com',
      area: 'automations',
      kind: 'broke',
      urgency: 'blocking',
      title: 'Booking email did not send',
      details: { doing: 'Booking', happened: 'Nothing', when: 'today' },
    });
    const updated = r.addUpdate(made.request.ref, 'Ring me on 0412 345 678 and I will sort it. Key sk-ant-abcdefghijklmnopqrstuvwx');
    const text = JSON.stringify(updated.timeline ?? updated);
    assert.ok(text.includes('0412 345 678'), text);
    assert.ok(!text.includes('sk-ant-abcdefghijklmnopqrstuvwx'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
