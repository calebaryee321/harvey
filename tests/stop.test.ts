import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { LocalListener } from '../src/listen';
import { LocalSpeech } from '../src/speech';
import { stopAll } from '../src/stop';

/** Stands in for `say` and the listen helper. Like a real process, it reports close after a kill. */
class FakeProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.emit('close', null);
    return true;
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

/** Harvey mid-turn: speaking, listening, running Grok Build and the on-device model, with a confirmation open. */
async function busyHarvey() {
  const voice = new FakeProcess();
  const speech = new LocalSpeech((() => voice) as unknown as typeof spawn);
  const speechEnded: string[] = [];
  speech.speak('Here is what I found.', message => speechEnded.push(message));

  const mic = new FakeProcess();
  const listener = new LocalListener(process.execPath, () => mic as unknown as ChildProcess);
  const heard: string[] = [];
  listener.listen({ onListening: () => undefined, onPartial: () => undefined, onEnd: text => heard.push(text) });
  mic.stdout.write(JSON.stringify({ type: 'listening' }) + '\n');
  await flush();

  let answer: (accepted: boolean) => void = () => undefined;
  const confirmation = new Promise<boolean>(resolve => { answer = resolve; });
  const session = { running: true, stop: async () => { session.running = false; } };
  const brain = { asking: true, cancel: () => { brain.asking = false; } };
  const browser = { outlined: true, clearTarget: async () => { browser.outlined = false; } };
  const parts = { speech, listener, brain, session, browser, cancelConfirm: () => answer(false) };
  return { parts, voice, mic, speechEnded, heard, confirmation };
}

test('stop ends the turn, answers the confirmation with Cancel, and silences speech and listening', async () => {
  const harvey = await busyHarvey();
  await stopAll(harvey.parts);
  await flush();

  assert.equal(await harvey.confirmation, false);
  assert.equal(harvey.parts.session.running, false);
  assert.equal(harvey.parts.brain.asking, false);
  assert.equal(harvey.parts.browser.outlined, false);
  assert.equal(harvey.voice.killed, true);
  assert.equal(harvey.mic.killed, true);
  assert.deepEqual(harvey.speechEnded, [], 'no speech-ended follow-up, such as listening again in Conversation mode');
  assert.deepEqual(harvey.heard, [], 'nothing heard becomes a request');
});

test('stop while idle does nothing harmful', async () => {
  const harvey = await busyHarvey();
  await stopAll(harvey.parts);
  await stopAll({ ...harvey.parts, session: undefined });
  assert.equal(await harvey.confirmation, false);
});

test('a failing run cancel reaches the caller, and the outline still goes', async () => {
  const harvey = await busyHarvey();
  const session = { stop: async () => { throw new Error('network down'); } };
  await assert.rejects(() => stopAll({ ...harvey.parts, session }), /network down/);
  assert.equal(harvey.parts.browser.outlined, false);
  assert.equal(await harvey.confirmation, false);
});
