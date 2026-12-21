import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { LocalListener, parseConfirmReply, type ListenEvents } from '../src/listen';
import { spokenReply } from '../src/speech';

/** Stands in for the native helper: write JSON lines, then exit. */
class FakeHelper extends EventEmitter {
  readonly stdout = new PassThrough();
  killed = false;

  print(...events: object[]): void {
    for (const event of events) this.stdout.write(JSON.stringify(event) + '\n');
  }

  exit(code: number): void {
    this.stdout.once('end', () => this.emit('close', code));
    this.stdout.end();
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

// Any existing file works as the helper path because spawning is faked.
const EXISTING = process.execPath;

function session(helperPath = EXISTING) {
  const fake = new FakeHelper();
  let spawned = 0;
  const listener = new LocalListener(helperPath, () => {
    spawned++;
    return fake as unknown as ChildProcess;
  });
  const log: string[] = [];
  const ended: { text: string; error?: string }[] = [];
  const done = new Promise<{ text: string; error?: string }>(resolve => {
    const events: ListenEvents = {
      onListening: () => log.push('listening'),
      onPartial: text => log.push('partial: ' + text),
      onEnd: (text, error) => {
        ended.push({ text, error });
        resolve({ text, error });
      }
    };
    listener.listen(events);
  });
  return { fake, listener, log, ended, done, spawned: () => spawned };
}

test('listener streams partial words and ends with the final text', async () => {
  const { fake, log, done } = session();
  fake.print(
    { type: 'listening' },
    { type: 'partial', text: 'Order more' },
    { type: 'partial', text: 'Order more paper towels' },
    { type: 'final', text: 'Order more paper towels.' }
  );
  fake.exit(0);
  assert.deepEqual(await done, { text: 'Order more paper towels.', error: undefined });
  assert.deepEqual(log, ['listening', 'partial: Order more', 'partial: Order more paper towels']);
});

test('a missing helper ends with an actionable error and spawns nothing', async () => {
  const { done, spawned } = session(join(tmpdir(), 'harvey-listen-missing'));
  const result = await done;
  assert.equal(result.text, '');
  assert.match(result.error ?? '', /voice helper is missing.*npm run build/i);
  assert.equal(spawned(), 0);
});

test('helper errors reach the user', async () => {
  const { fake, done } = session();
  fake.print({ type: 'error', message: 'Microphone access is off.' });
  fake.exit(1);
  assert.deepEqual(await done, { text: '', error: 'Microphone access is off.' });
});

test('unexpected helper output stops the helper with an error', async () => {
  const { fake, done } = session();
  fake.stdout.write('not json\n');
  const result = await done;
  assert.match(result.error ?? '', /unexpected output/i);
  assert.equal(fake.killed, true);
});

test('stop ends the session without reporting a result', async () => {
  const { fake, listener, ended } = session();
  listener.stop();
  assert.equal(fake.killed, true);
  fake.print({ type: 'final', text: 'too late' });
  fake.exit(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ended, []);
});

test('only exact short answers count as yes', () => {
  for (const text of ['Yes.', 'yes please', 'Yeah!', 'Confirm.', 'Do it.', 'Go ahead']) {
    assert.equal(parseConfirmReply(text), 'yes', text);
  }
  for (const text of ['', 'Yes, place the order and also buy socks.', 'I said yes to her', 'okay', 'sure', 'what?']) {
    assert.equal(parseConfirmReply(text), null, text);
  }
});

test('no, cancel and stop count as no', () => {
  for (const text of ['No.', 'Nope', 'Cancel.', 'cancel it', 'Stop!', 'Don’t.', 'Do not do that', 'Never mind']) {
    assert.equal(parseConfirmReply(text), 'no', text);
  }
});

test('spoken replies keep whole sentences up to about 400 characters', () => {
  assert.equal(spokenReply('  Done.\n Volume is 30.  '), 'Done. Volume is 30.');

  const sentence = 'I added the paper towels to your cart and checked the price. ';
  const long = sentence.repeat(10);
  const spoken = spokenReply(long);
  assert.ok(spoken.length <= 400, String(spoken.length));
  assert.ok(spoken.endsWith('price.'));
  assert.ok(spoken.length > 300);

  const runOn = 'word '.repeat(120);
  const cut = spokenReply(runOn);
  assert.ok(cut.endsWith('word…'));
  assert.ok(cut.length <= 401);
});
