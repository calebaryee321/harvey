import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions, ModelListItem, ModelSelection, RunResult, SDKMessage } from '@cursor/sdk';
import {
  HarveyError,
  HarveySession,
  createHarveyTools,
  listModels,
  requireNode,
  type HarveyRun,
  type HarveySdk
} from '../src/agent';
import { HarveyApps } from '../src/apps';
import { HarveyBrowser } from '../src/browser';
import { HarveyTerminal } from '../src/terminal';

const event = (fields: object) => ({ agent_id: 'agent-1', run_id: 'run-1', ...fields }) as unknown as SDKMessage;
const text = (value: string) => event({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: value }] }
});
const ready = event({ type: 'system', subtype: 'init', tools: [] });

class FakeRun implements HarveyRun {
  status = 'running';
  cancelled = 0;

  constructor(private readonly events: SDKMessage[], private readonly outcome: Omit<RunResult, 'id'>) {}

  async *stream(): AsyncGenerator<SDKMessage> {
    for (const item of this.events) {
      if (this.status !== 'running') return;
      yield item;
    }
  }

  async wait(): Promise<RunResult> {
    if (this.status === 'running') this.status = this.outcome.status;
    return { id: 'run-1', ...this.outcome, status: this.status as RunResult['status'] };
  }

  async cancel(): Promise<void> {
    this.cancelled++;
    this.status = 'cancelled';
  }
}

function fakeSdk(run: FakeRun, catalog: ModelListItem[] = [{ id: 'model-a', displayName: 'Model A' }], status = 'logged-in') {
  const seen = {
    listed: 0,
    options: [] as AgentOptions[],
    prompts: [] as string[],
    sendModels: [] as (ModelSelection | undefined)[],
    folderDuringRun: false,
    rulesDuringRun: '',
    disposed: 0
  };
  const sdk: HarveySdk = {
    Agent: {
      create: async options => {
        seen.options.push(options);
        seen.folderDuringRun = existsSync(options.local!.cwd!);
        seen.rulesDuringRun = readFileSync(join(options.local!.cwd!, 'AGENTS.md'), 'utf8');
        return {
          send: async (prompt, options) => {
            seen.prompts.push(prompt);
            seen.sendModels.push(options?.model);
            return run;
          },
          [Symbol.asyncDispose]: async () => { seen.disposed++; }
        };
      }
    },
    Cursor: {
      auth: {
        status: async () => ({ status }),
        login: async () => ({ email: 'user@example.com' }),
        logout: async () => undefined
      },
      models: {
        list: async () => {
          seen.listed++;
          return catalog;
        }
      }
    },
    JsonlLocalAgentStore: class {
      constructor(readonly rootDir: string) {}
    } as unknown as HarveySdk['JsonlLocalAgentStore']
  };
  return { sdk, seen };
}

test('signed out, model list explains how to sign in', async () => {
  const { sdk, seen } = fakeSdk(new FakeRun([], { status: 'finished' }), undefined, 'logged-out');
  await assert.rejects(
    () => listModels(sdk),
    (error: Error) => error instanceof HarveyError && /Sign in to Grok Build/.test(error.message)
  );
  assert.equal(seen.listed, 0);
});

test('every model and variant becomes a picker choice', async () => {
  const { sdk } = fakeSdk(new FakeRun([], { status: 'finished' }), [
    { id: 'model-a', displayName: 'Model A' },
    {
      id: 'model-b',
      displayName: 'Model B',
      variants: [
        { displayName: 'High', params: [{ id: 'effort', value: 'high' }] },
        { displayName: 'Max', params: [{ id: 'effort', value: 'max' }] }
      ]
    },
    {
      id: 'model-c',
      displayName: 'Model C',
      variants: [
        { displayName: 'Model C', params: [{ id: 'effort', value: 'low' }, { id: 'fast', value: 'false' }] },
        { displayName: 'Model C', params: [{ id: 'effort', value: 'low' }, { id: 'fast', value: 'true' }] },
        { displayName: 'Model C Mini', params: [{ id: 'effort', value: 'mini' }] }
      ]
    }
  ]);
  const models = await listModels(sdk);
  assert.deepEqual(models.map(model => [model.id, model.name]), [
    ['model-a', 'Model A'],
    ['model-b · effort=high', 'Model B · High'],
    ['model-b · effort=max', 'Model B · Max'],
    ['model-c · effort=low · fast=false', 'Model C (low)'],
    ['model-c · effort=low · fast=true', 'Model C (low, fast)'],
    ['model-c · effort=mini', 'Model C Mini']
  ]);
});

test('a turn runs with tools [mcp], retries off, Harvey custom tools, then removes the folder', async () => {
  const run = new FakeRun([ready, text('Opened the page.')], { status: 'finished' });
  const { sdk, seen } = fakeSdk(run);
  const steps: string[] = [];
  const texts: string[] = [];
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    {
      confirm: async () => true,
      onStep: step => steps.push(step),
      onText: chunk => texts.push(chunk)
    },
    new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-unused-' + Date.now()), confirm: async () => true })
  );

  try {
    await session.send('Open example.com');
  } finally {
    await session.dispose();
  }

  assert.deepEqual(texts, ['Opened the page.']);
  assert.deepEqual(seen.prompts, ['Open example.com']);
  const [options] = seen.options;
  const folder = options.local!.cwd!;
  assert.deepEqual(options.tools, ['mcp']);
  assert.equal(options.systemPrompt, undefined);
  assert.deepEqual(options.local!.settingSources, ['project']);
  assert.match(seen.rulesDuringRun, /You are Harvey/);
  assert.match(seen.rulesDuringRun, /Inside these Mac apps only: JW Library, Music, Finder/);
  assert.match(seen.rulesDuringRun, /run a terminal command with run_command\. Read-only commands .* run right away; anything else waits until the user allows it/);
  assert.match(seen.rulesDuringRun, /Let Occam's razor guide every step: choose the simplest route that will most likely work, decide, and act/);
  assert.match(seen.rulesDuringRun, /open codex:\/\/threads\/new\?path=FOLDER&prompt=TASK/);
  assert.match(seen.rulesDuringRun, /nohup codex exec -C "FOLDER" "TASK" < \/dev\/null > \/tmp\/codex-task\.log 2>&1 &/);
  assert.equal(options.local!.enableAgentRetries, false);
  assert.ok(options.local!.customTools);
  assert.deepEqual(Object.keys(options.local!.customTools!).sort(), [
    'app_key',
    'app_press',
    'app_snapshot',
    'app_type',
    'browser_click',
    'browser_open',
    'browser_snapshot',
    'browser_type',
    'open_app',
    'run_command',
    'set_volume'
  ]);
  assert.ok(folder.startsWith(join(tmpdir(), 'harvey-grok-build-')), folder);
  assert.equal(seen.folderDuringRun, true);
  assert.equal(existsSync(folder), false);
  assert.equal(seen.disposed, 1);
  assert.equal(run.cancelled, 0);
});

test('the text written before a tool call is reported as a progress update', async () => {
  const toolStart = event({ type: 'tool_call', call_id: 'call-1', name: 'mcp', status: 'running', args: {} });
  const run = new FakeRun([ready, text('Opening JW Library.'), toolStart, text('It is playing.')], { status: 'finished' });
  const { sdk } = fakeSdk(run);
  const seen: string[] = [];
  const session = new HarveySession(sdk, { id: 'model-a' }, {
    confirm: async () => true,
    onText: chunk => seen.push('text: ' + chunk),
    onStep: step => seen.push('step: ' + step),
    onToolStart: () => seen.push('tool start')
  }, new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-progress-' + Date.now()), confirm: async () => true }));

  try {
    await session.send('Play something');
  } finally {
    await session.dispose();
  }

  assert.deepEqual(seen, ['text: Opening JW Library.', 'tool start', 'step: Running mcp…', 'text: It is playing.']);
});

test('a JW Library task gets app-only rules, and a failed app tool reports its error without launching Chrome', async () => {
  const profile = join(tmpdir(), 'harvey-agent-app-only-' + Date.now());
  const denied = 'Harvey can\'t control apps yet: turn on Harvey (Electron when started with npm start) in System Settings › Privacy & Security › Accessibility, then try again.';
  const apps = new HarveyApps(async () => true, async () => JSON.stringify({ error: denied }));
  const { sdk, seen } = fakeSdk(new FakeRun([ready, text('I can’t control JW Library yet.')], { status: 'finished' }));
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    { confirm: async () => true },
    new HarveyBrowser({ headless: true, userDataDir: profile, confirm: async () => true }),
    apps
  );

  try {
    await session.send('Find a video about anxiety in JW Library');
    const appSnapshot = seen.options[0].local!.customTools!.app_snapshot;
    await assert.rejects(() => Promise.resolve(appSnapshot.execute({ app: 'JW Library' }, {})), { message: denied });
  } finally {
    await session.dispose();
  }

  assert.match(seen.rulesDuringRun, /For a task in a Mac app \(one of those apps, or one opened with open_app\), use only the app tools and never open Harvey Chrome\./);
  assert.match(seen.rulesDuringRun, /If an app tool fails, .* stop and tell the user why in plain words, including the error, and ask before using the website instead\./);
  assert.doesNotMatch(seen.rulesDuringRun, /website in Harvey Chrome/);
  // HarveyBrowser creates its profile folder right before launching Chrome.
  assert.equal(existsSync(profile), false);
});

test('follow-up turns reuse one agent and send the current model each time', async () => {
  const { sdk, seen } = fakeSdk(new FakeRun([ready, text('ok')], { status: 'finished' }));
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    { confirm: async () => true },
    new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-follow-' + Date.now()), confirm: async () => true })
  );

  try {
    await session.send('Set volume to 30');
    session.setModel({ id: 'model-b' });
    await session.send('A bit louder');
  } finally {
    await session.dispose();
  }

  assert.equal(seen.options.length, 1);
  assert.deepEqual(seen.prompts, ['Set volume to 30', 'A bit louder']);
  assert.deepEqual(seen.sendModels, [{ id: 'model-a' }, { id: 'model-b' }]);
  assert.equal(seen.disposed, 1);
});

test('Stop cancels the running Grok Build turn', async () => {
  const run = new FakeRun([ready, text('first'), text('second')], { status: 'finished' });
  const { sdk, seen } = fakeSdk(run);
  const texts: string[] = [];
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    {
      confirm: async () => true,
      onText: chunk => {
        texts.push(chunk);
        void session.stop();
      }
    },
    new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-stop-' + Date.now()), confirm: async () => true })
  );

  try {
    await session.send('prompt');
  } finally {
    await session.dispose();
  }

  assert.deepEqual(texts, ['first']);
  assert.ok(run.cancelled >= 1);
  assert.equal(seen.disposed, 1);
  assert.equal(existsSync(seen.options[0].local!.cwd!), false);
});

test('New chat disposes the agent and deletes the temporary folder', async () => {
  const run = new FakeRun([ready, text('hi')], { status: 'finished' });
  const { sdk, seen } = fakeSdk(run);
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    { confirm: async () => true },
    new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-new-' + Date.now()), confirm: async () => true })
  );

  await session.send('hello');
  const folder = seen.options[0].local!.cwd!;
  assert.equal(existsSync(folder), true);
  await session.newChat();
  assert.equal(seen.disposed, 1);
  assert.equal(existsSync(folder), false);
  await session.dispose();
});

test('createHarveyTools exposes the eleven Harvey tools', () => {
  const browser = new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-tools-' + Date.now()), confirm: async () => true });
  const tools = createHarveyTools(browser, new HarveyApps(async () => true), new HarveyTerminal(async () => false));
  assert.deepEqual(Object.keys(tools).sort(), [
    'app_key',
    'app_press',
    'app_snapshot',
    'app_type',
    'browser_click',
    'browser_open',
    'browser_snapshot',
    'browser_type',
    'open_app',
    'run_command',
    'set_volume'
  ]);
});

test('run_command passes the command and reason to the permission check', async () => {
  const browser = new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-tools-' + Date.now()), confirm: async () => true });
  const prompts: string[] = [];
  const terminal = new HarveyTerminal(async request => {
    prompts.push(request.message + ': ' + request.command?.text);
    return false;
  });
  const tools = createHarveyTools(browser, new HarveyApps(async () => true), terminal);
  assert.equal(await tools.run_command.execute({ command: 'open -a Terminal', reason: 'Open Terminal' }, {}), 'The user denied this command.');
  assert.deepEqual(prompts, ['Open Terminal: open -a Terminal']);
  await assert.rejects(() => Promise.resolve(tools.run_command.execute({ command: 'df -h /' }, {})), /reason must be a non-empty string/);
});

test('the SDK is refused on Node older than 22.13', () => {
  for (const version of ['20.18.1', '22.12.0']) assert.throws(() => requireNode(version), HarveyError, version);
  for (const version of ['22.13.0', '24.22.3']) assert.doesNotThrow(() => requireNode(version), version);
});
