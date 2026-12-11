import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primeEnvSecrets, redact, redactSecrets } from '../server/redact.ts';

// Fake key-shaped values are built at run time, so no key-shaped literal sits in the source for a
// secret scanner (or a reviewer) to mistake for a real one.
const FAKE_ANTHROPIC = ['sk', 'ant', 'abcdefghijklmnop1234'].join('-');
const FAKE_STRIPE = ['sk', 'live', '51HXYZabcdefghij'].join('_');

test('API keys, tokens and JWTs are redacted', () => {
  assert.equal(redactSecrets(`key ${FAKE_ANTHROPIC}`), 'key [anthropic-key]');
  assert.match(redactSecrets('Bearer eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4'), /\[jwt\]/);
  assert.equal(redactSecrets(`stripe ${FAKE_STRIPE}`), 'stripe [stripe-key]');
});

test('more secret key names are caught, including quoted values with spaces', () => {
  assert.equal(redactSecrets('token=abcdef123456'), 'token=[redacted]');
  assert.equal(redactSecrets('webhook_secret: whsec_1234567890'), 'webhook_secret: [redacted]');
  assert.equal(redactSecrets('private_key = "my long pass phrase"'), 'private_key = "[redacted]"');
  assert.equal(redactSecrets("password: 'correct horse battery staple'"), "password: '[redacted]'");
});

test('connection strings lose their password but keep the host', () => {
  assert.equal(redactSecrets('postgres://alex:hunter2secret@db.example.local:5432/app'), 'postgres://alex:[redacted]@db.example.local:5432/app');
});

test('tax file numbers are masked only when labelled', () => {
  assert.equal(redact('Client TFN 123 456 782 on file'), 'Client TFN [tfn] on file');
  assert.equal(redact('Tax file number: 123-456-782'), 'Tax file number: [tfn]');
  assert.equal(redact('Invoice 123456782 total'), 'Invoice 123456782 total');
});

test('environment secrets are redacted by value, including short ones and new name patterns', () => {
  primeEnvSecrets({ STRIPE_WEBHOOK: 'whk_valueABC', SERVICE_AUTH: 'svcauth9', HOME: '/home/x' } as NodeJS.ProcessEnv);
  assert.equal(redactSecrets('got whk_valueABC and svcauth9'), 'got [secret] and [secret]');
  assert.equal(redactSecrets('home is /home/x'), 'home is /home/x');
  primeEnvSecrets({} as NodeJS.ProcessEnv);
});

test('emails keep their domain and Australian phone numbers are masked', () => {
  assert.equal(redact('mail alex@example.com now'), 'mail [email]@example.com now');
  assert.equal(redact('call 0412 345 678'), 'call [mobile]');
});
