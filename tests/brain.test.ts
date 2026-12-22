import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { LOCAL_TOOLS, LocalBrain, normalizeUrl, parseBrainLine, type RunTool } from '../src/brain';

type Message = Record<string, unknown>;

/** Stands in for native/brain.swift: collects Harvey's JSON lines and answers through `print`. */
class FakeBrain extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly received: Message[] = [];
  killed = false;
  private waiters: (() => void)[] = [];

  constructor() {
    super();
    let buffer = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        this.received.push(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  print(...events: object[]): void {
    for (const event of events) this.stdout.write(JSON.stringify(event) + '\n');
  }

  /** The next message of this type that Harvey sent. */
  async take(type: string): Promise<Message> {
    for (;;) {
      const index = this.received.findIndex(message => message.type === type);
      if (index >= 0) return this.received.splice(index, 1)[0];
      await new Promise<void>(resolve => this.waiters.push(resolve));
    }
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

function setup(options: { helper?: string; hungMs?: number } = {}) {
  const helpers: FakeBrain[] = [];
  const notices: string[] = [];
  const brain = new LocalBrain(message => notices.push(message), options.helper ?? EXISTING, () => {
    const fake = new FakeBrain();
    helpers.push(fake);
    return fake as unknown as ChildProcess;
  }, options.hungMs);
  return { brain, helpers, notices, helper: () => helpers[helpers.length - 1] };
}

const noTools: RunTool = async name => {
  throw new Error('unexpected tool ' + name);
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('helper lines parse into events; anything else is rejected', () => {
  assert.deepEqual(parseBrainLine('{"type":"ready","available":true}'), { type: 'ready', available: true, message: '' });
  assert.deepEqual(
    parseBrainLine('{"type":"tool","id":1,"call":"1-1","name":"set_volume","args":{"level":30}}'),
    { type: 'tool', id: 1, call: '1-1', name: 'set_volume', args: { level: 30 } }
  );
  assert.deepEqual(parseBrainLine('{"type":"reply","id":2,"text":"Done."}'), { type: 'reply', id: 2, text: 'Done.' });
  assert.deepEqual(parseBrainLine('{"type":"handoff","id":3}'), { type: 'handoff', id: 3 });
  assert.deepEqual(
    parseBrainLine('{"type":"error","id":4,"kind":"timeout","message":"slow"}'),
    { type: 'error', id: 4, kind: 'timeout', message: 'slow' }
  );
  for (const line of [
    'not json', 'null', '{"type":"ready"}', '{"type":"reply","text":"no id"}',
    '{"type":"tool","id":1,"call":"1-1","name":"open_app","args":[]}', '{"type":"other","id":1}'
  ]) {
    assert.equal(parseBrainLine(line), null, line);
  }
});

test('bare domains get https; everything else is left for the browser to check', () => {
  assert.equal(normalizeUrl('apple.com'), 'https://apple.com');
  assert.equal(normalizeUrl(' www.amazon.com/s?k=usb+c '), 'https://www.amazon.com/s?k=usb+c');
  assert.equal(normalizeUrl('apple.com:8080/store'), 'https://apple.com:8080/store');
  for (const url of ['https://apple.com', 'http://example.com/a', 'javascript:alert(1)', 'file:///etc/passwd', 'localhost:3000']) {
    assert.equal(normalizeUrl(url), url, url);
  }
});

test('a chat reply stays on the device', async () => {
  const { brain, helper } = setup();
  const answer = brain.ask('thanks!', noTools);
  assert.deepEqual(await helper().take('ask'), { type: 'ask', id: 1, text: 'thanks!' });
  helper().print({ type: 'reply', id: 1, text: 'You’re welcome.' });
  assert.deepEqual(await answer, { kind: 'reply', text: 'You’re welcome.' });
});

test('terminal and command line requests go to Grok Build without asking the device', async () => {
  const { brain, helpers } = setup();
  for (const text of [
    'Open the command line and check how much storage I have left',
    'use the terminal to check my disk space',
    'run a command to show my battery'
  ]) {
    assert.deepEqual(await brain.ask(text, noTools), { kind: 'escalate' }, text);
  }
  assert.equal(helpers.length, 0);
});

test('play, pause and watch requests go to Grok Build without asking the device', async () => {
  const { brain, helpers } = setup();
  for (const text of ['Play the first video in JW Library', 'pause the video', 'Resume', 'watch the broadcast', 'listen to the Bible reading']) {
    assert.deepEqual(await brain.ask(text, noTools), { kind: 'escalate' }, text);
  }
  assert.equal(helpers.length, 0);
});

test('tool calls run in Harvey and the result goes back to the model', async () => {
  const { brain, helper } = setup();
  const calls: unknown[] = [];
  const answer = brain.ask('go to apple.com', async (name, args) => {
    calls.push([name, args]);
    return 'Opened https://www.apple.com/';
  });
  await helper().take('ask');
  helper().print({ type: 'tool', id: 1, call: '1-1', name: 'browser_open', args: { url: 'apple.com' } });
  assert.deepEqual(await helper().take('tool_result'), { type: 'tool_result', call: '1-1', text: 'Opened https://www.apple.com/' });
  helper().print({ type: 'reply', id: 1, text: 'Apple.com is open.' });
  assert.deepEqual(await answer, { kind: 'reply', text: 'Apple.com is open.' });
  assert.deepEqual(calls, [['browser_open', { url: 'https://apple.com' }]]);
});

test('tool errors and tools outside the local set go back as text', async () => {
  assert.deepEqual(LOCAL_TOOLS, ['open_app', 'set_volume', 'browser_open']);
  const { brain, helper } = setup();
  const ran: string[] = [];
  const answer = brain.ask('open calculatorr', async name => {
    ran.push(name);
    throw new Error('Unable to find application named Calculatorr');
  });
  await helper().take('ask');
  helper().print({ type: 'tool', id: 1, call: '1-1', name: 'open_app', args: { name: 'Calculatorr' } });
  assert.equal((await helper().take('tool_result')).text, 'Error: Unable to find application named Calculatorr');
  for (const name of ['browser_click', 'browser_snapshot', 'app_snapshot', 'run_command', 'constructor']) {
    helper().print({ type: 'tool', id: 1, call: '1-2', name, args: {} });
    assert.match(String((await helper().take('tool_result')).text), /not available here.*hand_off/);
  }
  helper().print({ type: 'reply', id: 1, text: 'I couldn’t find an app called Calculatorr.' });
  assert.deepEqual(await answer, { kind: 'reply', text: 'I couldn’t find an app called Calculatorr.' });
  assert.deepEqual(ran, ['open_app']);
});

test('hand_off, refusals, empty replies and model errors go to Grok Build', async () => {
  const { brain, helper } = setup();
  const cases: [object, object][] = [
    [{ type: 'handoff' }, { kind: 'escalate' }],
    [{ type: 'reply', text: 'I’m sorry, I can’t check the weather.' }, { kind: 'escalate' }],
    [{ type: 'reply', text: 'I don’t have access to the internet.' }, { kind: 'escalate' }],
    [{ type: 'reply', text: '  ' }, { kind: 'escalate' }],
    [{ type: 'error', kind: 'timeout', message: 'slow' }, { kind: 'escalate', note: 'on-device model timed out' }],
    [{ type: 'error', kind: 'context', message: 'full' }, { kind: 'escalate', note: 'on-device chat was full, so it starts fresh' }],
    [{ type: 'error', kind: 'failed', message: 'boom' }, { kind: 'escalate', note: 'on-device model error' }]
  ];
  for (const [event, expected] of cases) {
    const answer = brain.ask('request', noTools);
    const ask = await helper().take('ask');
    helper().print({ ...event, id: ask.id });
    assert.deepEqual(await answer, expected, JSON.stringify(event));
  }
});

test('claims of work the device cannot do, or actions without a tool call, go to Grok Build', async () => {
  const { brain, helper } = setup();
  const opened = brain.ask('Open Gmail and email john.smith at gmail.com that the meeting moved', async () => 'Opened https://mail.google.com/');
  await helper().take('ask');
  helper().print({ type: 'tool', id: 1, call: '1-1', name: 'browser_open', args: { url: 'https://mail.google.com' } });
  await helper().take('tool_result');
  helper().print({ type: 'reply', id: 1, text: 'I have opened Gmail and composed an email to john.smith@gmail.com.' });
  assert.deepEqual(await opened, { kind: 'escalate' });

  const played = brain.ask('put on the first video in JW Library', async () => 'Opened JW Library');
  await helper().take('ask');
  helper().print({ type: 'tool', id: 2, call: '2-1', name: 'open_app', args: { name: 'JW Library' } });
  await helper().take('tool_result');
  helper().print({ type: 'reply', id: 2, text: 'JW Library is open and playing the first video.' });
  assert.deepEqual(await played, { kind: 'escalate' });

  for (const text of ['I have sent the email to abcdxx@example.com.', 'Safari has been opened.', 'The volume has been set to 30.']) {
    const answer = brain.ask('request', noTools);
    const ask = await helper().take('ask');
    helper().print({ type: 'reply', id: ask.id, text });
    assert.deepEqual(await answer, { kind: 'escalate' }, text);
  }
});

test('after an action ran, a failure reports it instead of repeating it in Grok Build', async () => {
  const { brain, helper } = setup();
  const answer = brain.ask('set the volume to 30', async () => 'Set system volume to 30.');
  await helper().take('ask');
  helper().print({ type: 'tool', id: 1, call: '1-1', name: 'set_volume', args: { level: 30 } });
  await helper().take('tool_result');
  helper().print({ type: 'error', id: 1, kind: 'timeout', message: 'slow' });
  assert.deepEqual(await answer, { kind: 'reply', text: 'Set system volume to 30.' });

  const handedOff = brain.ask('open amazon and find a keyboard', async () => 'Opened https://www.amazon.com/');
  await helper().take('ask');
  helper().print({ type: 'tool', id: 2, call: '2-1', name: 'browser_open', args: { url: 'https://www.amazon.com' } });
  await helper().take('tool_result');
  helper().print({ type: 'handoff', id: 2 });
  assert.deepEqual(await handedOff, { kind: 'escalate' });
});

test('an unavailable model shows one notice and requests skip the device', async () => {
  const { brain, helper, helpers, notices } = setup();
  brain.launch();
  helper().print({ type: 'ready', available: false, message: 'Apple Intelligence is off, so Harvey uses Grok Build for everything.' });
  helper().exit(0);
  await tick();
  assert.deepEqual(notices, ['Apple Intelligence is off, so Harvey uses Grok Build for everything.']);
  assert.equal(brain.usable, false);
  assert.deepEqual(await brain.ask('thanks', noTools), { kind: 'escalate' });
  assert.equal(helpers.length, 1);
});

test('a missing helper warns once with the fix and never spawns', async () => {
  const { brain, helpers, notices } = setup({ helper: join(tmpdir(), 'harvey-brain-missing') });
  brain.launch();
  assert.equal(brain.usable, false);
  assert.deepEqual(await brain.ask('thanks', noTools), { kind: 'escalate' });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /helper is missing.*npm run build/);
  assert.equal(helpers.length, 0);
});

test('a crash goes to Grok Build, warns once, and the next request restarts the helper', async () => {
  const { brain, helper, helpers, notices } = setup();
  const first = brain.ask('thanks', noTools);
  await helper().take('ask');
  helper().exit(1);
  assert.deepEqual(await first, { kind: 'escalate', note: 'on-device model stopped' });

  const second = brain.ask('thanks again', noTools);
  assert.equal(helpers.length, 2);
  await helper().take('ask');
  helper().stdout.write('not json\n');
  assert.deepEqual(await second, { kind: 'escalate', note: 'on-device model error' });
  assert.equal(helper().killed, true);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /helper stopped.*restarts the helper on the next request/);
});

test('a hung helper is killed and the request goes to Grok Build', async () => {
  const { brain, helper } = setup({ hungMs: 20 });
  assert.deepEqual(await brain.ask('thanks', noTools), { kind: 'escalate', note: 'on-device model stopped responding' });
  assert.equal(helper().killed, true);
});

test('Stop ends the request and late tool calls do nothing', async () => {
  const { brain, helper } = setup();
  const ran: string[] = [];
  const answer = brain.ask('open Safari', async name => {
    ran.push(name);
    return 'Opened Safari';
  });
  await helper().take('ask');
  brain.cancel();
  assert.deepEqual(await answer, { kind: 'stopped' });
  helper().print({ type: 'tool', id: 1, call: '1-1', name: 'open_app', args: { name: 'Safari' } });
  assert.deepEqual(await helper().take('tool_result'), { type: 'tool_result', call: '1-1', text: 'Error: this request was cancelled.' });
  assert.deepEqual(ran, []);
});

test('a tool already queued in the local helper cannot run after New chat', async () => {
  const { brain, helper } = setup();
  const calls: string[] = [];
  const answer = brain.ask('open Safari', async name => {
    calls.push(name);
    brain.reset();
    return 'Opened Safari';
  });
  await helper().take('ask');
  helper().print(
    { type: 'tool', id: 1, call: '1-1', name: 'open_app', args: { name: 'Safari' } },
    { type: 'tool', id: 1, call: '1-2', name: 'set_volume', args: { level: 50 } }
  );
  assert.deepEqual(await answer, { kind: 'stopped' });
  await helper().take('tool_result');
  assert.match(String((await helper().take('tool_result')).text), /cancelled/);
  assert.deepEqual(calls, ['open_app']);
});

test('prewarm, instant commands and New chat reach the helper', async () => {
  const { brain, helper, helpers } = setup();
  brain.prewarm();
  brain.remember('set volume to 30', 'Set system volume to 30.');
  brain.reset();
  await tick();
  assert.equal(helpers.length, 1);
  assert.deepEqual(helper().received, [
    { type: 'prewarm' },
    { type: 'note', text: 'set volume to 30', reply: 'Set system volume to 30.' },
    { type: 'reset' }
  ]);
});
