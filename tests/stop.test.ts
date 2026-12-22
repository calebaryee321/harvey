import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { LocalListener } from '../src/listen';
import { LocalSpeech } from '../src/speech';
import { quitAll, stopAll } from '../src/stop';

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

/** Harvey mid-turn plus what only quitting ends: a terminal command, the helper, the Siri socket, Chrome and the agent. */
async function quittingHarvey(sessionStop: () => Promise<void> = async () => undefined) {
  const harvey = await busyHarvey();
  const dir = mkdtempSync(join(tmpdir(), 'harvey-quit-'));
  const socketPath = join(dir, 'harvey.sock');
  const server = createServer().listen(socketPath);
  await once(server, 'listening');
  const ended = new Set<string>();
  const session = { stop: sessionStop, dispose: async () => { ended.add('agent'); } };
  const parts = {
    ...harvey.parts,
    session,
    brain: { cancel: () => undefined, stop: () => { ended.add('helper'); } },
    browser: { clearTarget: async () => undefined, close: async () => { ended.add('chrome'); } },
    terminal: { stop: () => { ended.add('command'); } },
    socket: { close: () => { server.close(); ended.add('socket server'); } }
  };
  return { harvey, parts, ended, socketPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('quit stops the turn, then ends the command, the helper, the socket, Chrome and the agent', async t => {
  const quit = await quittingHarvey();
  t.after(quit.cleanup);
  await quitAll(quit.parts);

  assert.equal(await quit.harvey.confirmation, false);
  assert.equal(quit.harvey.voice.killed, true);
  assert.equal(quit.harvey.mic.killed, true);
  assert.deepEqual([...quit.ended].sort(), ['agent', 'chrome', 'command', 'helper', 'socket server']);
  assert.equal(existsSync(quit.socketPath), false);
  await quitAll({ ...quit.parts, session: undefined });
});

test('a failing step on quit does not skip the rest, and every failure is reported', async t => {
  const quit = await quittingHarvey(async () => { throw new Error('network down'); });
  t.after(quit.cleanup);
  const parts = { ...quit.parts, browser: { ...quit.parts.browser, close: async () => { throw new Error('Chrome hung'); } } };
  await assert.rejects(() => quitAll(parts), (error: AggregateError) => {
    assert.deepEqual(error.errors.map((cause: Error) => cause.message), ['network down', 'Chrome hung']);
    return true;
  });
  assert.equal(existsSync(quit.socketPath), false);
  assert.ok(quit.ended.has('agent'), 'the agent is still disposed');
  assert.equal(await quit.harvey.confirmation, false);
});
