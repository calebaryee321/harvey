import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  LocalListener,
  MAX_LISTEN_MS,
  NOTHING_HEARD,
  NO_SPEECH_MS,
  OPEN_PAUSE_MS,
  SENTENCE_PAUSE_MS,
  addResult,
  heardText,
  isStopCommand,
  parseConfirmReply,
  pauseAllowance,
  type ListenEvents
} from '../src/listen';
import { spokenReply } from '../src/speech';

/** Stands in for the native helper: write JSON lines, then exit. Harvey ends its stdin to ask for the result. */
class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;

  get finishRequested(): boolean {
    return this.stdin.writableEnded;
  }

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

const flush = () => new Promise(resolve => setImmediate(resolve));
const result = (text: string, final = false) => ({ type: 'result', text, final });

test('finalized segments are kept in order and only the volatile tail is replaced', () => {
  let heard = NOTHING_HEARD;
  heard = addResult(heard, 'Open', false);
  heard = addResult(heard, 'Open my Gmail', false);
  heard = addResult(heard, 'Open my Gmail.', true);
  heard = addResult(heard, ' And send an email to ab', false);
  assert.equal(heardText(heard), 'Open my Gmail. And send an email to ab');
  heard = addResult(heard, ' And send an email to ab xx at example.com.', true);
  heard = addResult(heard, ' Saying I', false);
  assert.equal(heardText(heard), 'Open my Gmail. And send an email to ab xx at example.com. Saying I');
  heard = addResult(heard, " Saying I'll be late.", true);
  assert.equal(heardText(heard), "Open my Gmail. And send an email to ab xx at example.com. Saying I'll be late.");
});

test('pauses are longer while the sentence is open or stops mid-phrase', () => {
  for (const text of ['Open my Gmail.', 'Set the volume to 30.', 'Send it to abcdxx at example.com.', 'Is it raining?']) {
    assert.equal(pauseAllowance(text), SENTENCE_PAUSE_MS, text);
  }
  for (const text of [
    'Open my Gmail',
    'Find a keyboard under $100',
    'Open my Gmail and',
    'Send an email to',
    'Send an email too.',
    'Send an email to abcdxx at example',
    'abcdxx at example dot',
    'abcdxx@',
    'Find a keyboard under $100,'
  ]) {
    assert.equal(pauseAllowance(text), OPEN_PAUSE_MS, text);
  }
});

test('listener streams the joined words and sends after a pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fake, log, done } = session();
  fake.print({ type: 'listening' }, result('Open my'), result('Open my Gmail'));
  await flush();
  t.mock.timers.tick(OPEN_PAUSE_MS - 1);
  fake.print(result('Open my Gmail.', true));
  await flush();
  t.mock.timers.tick(SENTENCE_PAUSE_MS - 1);
  assert.equal(fake.finishRequested, false, 'every result restarts the wait');
  t.mock.timers.tick(1);
  assert.equal(fake.finishRequested, true);
  fake.exit(0);
  assert.deepEqual(await done, { text: 'Open my Gmail.', error: undefined });
  assert.deepEqual(log, ['listening', 'partial: Open my', 'partial: Open my Gmail', 'partial: Open my Gmail.']);
});

test('an open sentence waits longer, and new words restart the wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fake, done } = session();
  fake.print({ type: 'listening' }, result('Open my Gmail.', true), result(' And send an email to'));
  await flush();
  t.mock.timers.tick(OPEN_PAUSE_MS - 1);
  assert.equal(fake.finishRequested, false);
  fake.print(result(' And send an email to abcdxx at example.com.'));
  await flush();
  t.mock.timers.tick(SENTENCE_PAUSE_MS - 1);
  assert.equal(fake.finishRequested, false);
  t.mock.timers.tick(1);
  assert.equal(fake.finishRequested, true);
  fake.print(result(' And send an email to abcdxx at example.com.', true));
  fake.exit(0);
  assert.equal((await done).text, 'Open my Gmail. And send an email to abcdxx at example.com.');
});

test('silence ends listening after 8 s', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fake, done } = session();
  fake.print({ type: 'listening' });
  await flush();
  t.mock.timers.tick(NO_SPEECH_MS - 1);
  assert.equal(fake.finishRequested, false);
  t.mock.timers.tick(1);
  assert.equal(fake.finishRequested, true);
  fake.exit(0);
  assert.deepEqual(await done, { text: '', error: undefined });
});

test('a session never runs past a minute', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fake } = session();
  fake.print({ type: 'listening' });
  let text = '';
  for (let second = 1; second < MAX_LISTEN_MS / 1000; second++) {
    text += ' word' + second;
    fake.print(result(text));
    await flush();
    t.mock.timers.tick(1000);
  }
  assert.equal(fake.finishRequested, false);
  t.mock.timers.tick(1000);
  assert.equal(fake.finishRequested, true);
});

test('finishing early sends what was heard so far', async () => {
  const { fake, listener, done } = session();
  fake.print({ type: 'listening' }, result('Send an email to'));
  await flush();
  listener.finish();
  assert.equal(fake.finishRequested, true);
  fake.print(result('Send an email to.', true));
  fake.exit(0);
  assert.equal((await done).text, 'Send an email to.');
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

test('stop cancels without a result, and its timers never fire', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { fake, listener, ended } = session();
  fake.print({ type: 'listening' }, result('Open my'));
  await flush();
  listener.stop();
  assert.equal(fake.killed, true);
  t.mock.timers.tick(MAX_LISTEN_MS);
  assert.equal(fake.finishRequested, false);
  fake.print(result('too late', true));
  fake.exit(0);
  await flush();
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

test('only a bare stop, stop it, cancel or never mind stops Harvey', () => {
  for (const text of ['Stop.', 'stop', 'Stop it!', 'Cancel.', 'Never mind.', 'Nevermind']) {
    assert.equal(isStopCommand(text), true, text);
  }
  for (const text of ['', 'Stop the music', 'Cancel my order', 'Don’t stop', 'Stop, stop, stop', 'Never mind, open Safari', 'No']) {
    assert.equal(isStopCommand(text), false, text);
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
