import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Approvals, spokenQuestion, toolTurn, type Approval } from '../src/approvals';
import { SIRI_MAX_BYTES, SIRI_TIMEOUT_MS, startSiri, trustedSender, UI_URL } from '../src/host';

test('IPC requires the live Harvey main frame and the exact local UI document', () => {
  const frame = { url: UI_URL };
  const contents = { mainFrame: frame, getURL: () => UI_URL, isDestroyed: () => false };
  const event = { sender: contents, senderFrame: frame };
  assert.equal(trustedSender(contents, event), true);
  assert.equal(trustedSender(undefined, event), false);
  assert.equal(trustedSender(contents, { ...event, sender: { ...contents } }), false);
  assert.equal(trustedSender(contents, { ...event, senderFrame: { ...frame } }), false);
  assert.equal(trustedSender(contents, { ...event, senderFrame: null }), false);
  contents.isDestroyed = () => true;
  assert.equal(trustedSender(contents, event), false);
  contents.isDestroyed = () => false;
  frame.url += '?other';
  assert.equal(trustedSender(contents, event), false);
  frame.url = UI_URL;
  contents.getURL = () => 'https://example.com/';
  assert.equal(trustedSender(contents, event), false);
});

test('approvals require one exact ID and boolean; previews are never read aloud', async () => {
  const cards: Approval[] = [];
  const answers: boolean[] = [];
  const approvals = new Approvals(card => cards.push(card), accepted => answers.push(accepted));
  const turn = new AbortController();
  const request = { message: 'private text', voiceApproval: false };
  const preview = { ...request, sharePreview: 'private text' };
  assert.equal(await approvals.ask(request), false, 'no originating tool turn');
  const first = toolTurn.run(turn.signal, approvals.ask, request);
  const second = toolTurn.run(turn.signal, approvals.ask, preview);
  await setImmediate();
  assert.equal(cards.length, 1);
  const id = cards[0].id;
  approvals.answer(id, 'all');
  approvals.answer(id, 1);
  approvals.answer(true, true);
  assert.deepEqual(answers, []);
  approvals.answer(id, true);
  assert.equal(await first, true);
  await setImmediate();
  assert.notEqual(cards[1].id, id);
  assert.equal(cards[1].sharePreview, preview.sharePreview);
  assert.match(spokenQuestion(cards[1]), /Grok Build/);
  assert.doesNotMatch(spokenQuestion(cards[1]), /private/);
  approvals.answer(id, true);
  assert.deepEqual(answers, [true]);
  approvals.answer(cards[1].id, false);
  assert.equal(await second, false);
});

test('queued and still-preparing requests stay cancelled after another turn starts', async () => {
  const cards: Approval[] = [];
  const approvals = new Approvals(card => cards.push(card), () => undefined);
  const turn = new AbortController();
  const request = { message: 'Confirm?', voiceApproval: false };
  const first = toolTurn.run(turn.signal, approvals.ask, request);
  const queued = toolTurn.run(turn.signal, approvals.ask, request);
  await setImmediate();
  const late = toolTurn.run(turn.signal, async () => {
    await setImmediate();
    return approvals.ask(request);
  });
  turn.abort();
  const next = toolTurn.run(new AbortController().signal, approvals.ask, request);
  assert.deepEqual(await Promise.all([first, queued]), [false, false]);
  assert.equal(await late, false, 'stale work does not wait for a new card');
  assert.equal(cards.length, 2);
  approvals.answer(cards[0].id, true);
  approvals.answer(cards[1].id, true);
  assert.equal(await next, true);
  assert.equal(cards.length, 2);
});

test('confirmation timeout declines only its own card', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cards: Approval[] = [];
  const approvals = new Approvals(card => cards.push(card), () => undefined);
  const turn = new AbortController();
  const pending = toolTurn.run(turn.signal, approvals.ask, { message: 'Confirm?', voiceApproval: false, timeoutMs: 50 });
  await setImmediate();
  t.mock.timers.tick(50);
  approvals.answer(cards[0].id, true);
  assert.equal(await pending, false);
});

test('Siri accepts bounded UTF-8 prompts only, expires unfinished requests and unlinks its 0600 socket', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'siri-'));
  const path = join(dir, 'h.sock');
  const prompts: string[] = [];
  const errors: string[] = [];
  const server = startSiri(path, text => prompts.push(text), error => errors.push(error));
  t.after(() => {
    if (server.listening) server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  for (const text of [' yes\n', 'cancel', ' ', Buffer.from([0xff]), 'é'.repeat(SIRI_MAX_BYTES / 2 + 1)]) {
    const client = createConnection(path);
    client.end(text);
    await once(client, 'close');
  }
  assert.deepEqual(prompts, ['yes', 'cancel'], 'these are ordinary prompts, not approval decisions');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const connected = once(server, 'connection');
  const client = createConnection(path);
  const [socket] = await connected as [Socket];
  client.write('partial');
  await once(socket, 'data');
  t.mock.timers.tick(SIRI_TIMEOUT_MS);
  await once(client, 'close');
  assert.deepEqual(prompts, ['yes', 'cancel']);
  assert.deepEqual(errors, []);
  server.close();
  await once(server, 'close');
  assert.equal(existsSync(path), false);
});

test('Siri startup failures report an actionable error without removing a conflicting file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'siri-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'not-a-directory');
  writeFileSync(file, '');
  const errors: string[] = [];
  const server = startSiri(join(file, 'h.sock'), () => assert.fail('unexpected prompt'), error => errors.push(error));
  assert.equal(server.listening, false);
  assert.match(errors[0], /Siri socket unavailable.*Application Support/);
  assert.equal(existsSync(file), true);
});
