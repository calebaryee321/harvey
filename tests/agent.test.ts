import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions, ModelListItem, ModelSelection, RunResult, SDKCustomTool, SDKMessage } from '@cursor/sdk';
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
import { Approvals, type Approval } from '../src/approvals';
import { HarveyBrowser } from '../src/browser';
import { HarveyTerminal } from '../src/terminal';

const event = (fields: object) => ({ agent_id: 'agent-1', run_id: 'run-1', ...fields }) as unknown as SDKMessage;
const text = (value: string) => event({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: value }] }
});
const ready = event({ type: 'system', subtype: 'init', tools: [] });
const TOOL_NAMES = [
  'app_key', 'app_press', 'app_snapshot', 'app_type', 'browser_click', 'browser_open',
  'browser_snapshot', 'browser_type', 'open_app', 'run_command', 'set_volume'
];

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
    sendTools: [] as Record<string, SDKCustomTool>[],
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
            seen.sendModels.push(options.model);
            seen.sendTools.push(options.local.customTools);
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
  assert.match(seen.rulesDuringRun, /Only the exact commands "df -h \/" and "pmset -g batt" run immediately/);
  assert.match(seen.rulesDuringRun, /separate click to share the previewed output with Grok Build/);
  assert.match(seen.rulesDuringRun, /includeText/);
  assert.match(seen.rulesDuringRun, /Let Occam's razor guide every step: choose the simplest route that will most likely work, decide, and act/);
  assert.match(seen.rulesDuringRun, /open codex:\/\/threads\/new\?path=FOLDER&prompt=TASK/);
  assert.match(seen.rulesDuringRun, /nohup codex exec -C "FOLDER" "TASK" < \/dev\/null > \/tmp\/codex-task\.log 2>&1 &/);
  assert.equal(options.local!.enableAgentRetries, false);
  assert.equal(options.local!.customTools, undefined, 'no callbacks shared across turns');
  assert.deepEqual(Object.keys(seen.sendTools[0]).sort(), TOOL_NAMES);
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
  const run = new FakeRun([], { status: 'finished' });
  const { sdk, seen } = fakeSdk(run);
  run.stream = async function* () {
    yield ready;
    const appSnapshot = seen.sendTools[0].app_snapshot;
    await assert.rejects(() => Promise.resolve(appSnapshot.execute({ app: 'JW Library' }, {})), { message: denied });
  };
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    { confirm: async () => true },
    new HarveyBrowser({ headless: true, userDataDir: profile, confirm: async () => true }),
    apps
  );

  try {
    await session.send('Find a video about anxiety in JW Library');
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
  const run = new FakeRun([ready, text('ok')], { status: 'finished' });
  const { sdk, seen } = fakeSdk(run);
  const variant = { id: 'model-b', params: [{ id: 'effort', value: 'high' }] };
  const session = new HarveySession(
    sdk,
    { id: 'model-a' },
    { confirm: async () => true },
    new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-agent-follow-' + Date.now()), confirm: async () => true })
  );

  try {
    await session.send('Set volume to 30');
    session.setModel({ id: 'model-b' });
    run.status = 'running';
    await session.send('A bit louder');
    session.setModel(variant);
    run.status = 'running';
    run.wait = async () => ({ id: 'run-3', status: 'error' });
    await assert.rejects(session.send('A bit quieter'), /could not complete/);
  } finally {
    await session.dispose();
  }

  assert.equal(seen.options.length, 1);
  assert.deepEqual(seen.options[0].tools, ['mcp']);
  assert.equal(seen.options[0].local!.enableAgentRetries, false);
  assert.deepEqual(seen.sendTools.map(tools => Object.keys(tools).sort()), [TOOL_NAMES, TOOL_NAMES, TOOL_NAMES]);
  assert.notEqual(seen.sendTools[0].run_command.execute, seen.sendTools[1].run_command.execute);
  assert.deepEqual(seen.prompts, ['Set volume to 30', 'A bit louder', 'A bit quieter']);
  assert.deepEqual(seen.sendModels, [{ id: 'model-a' }, { id: 'model-b' }, variant], 'no retry or fallback on a failed switch');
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

test('createHarveyTools exposes the eleven Harvey tools; snapshot text is opt-in', async () => {
  const browser = new HarveyBrowser({ headless: true, userDataDir: join(tmpdir(), 'harvey-tools-' + Date.now()), confirm: async () => true });
  const apps = new HarveyApps(async () => true);
  const flags: boolean[] = [];
  browser.snapshot = async (includeText = false) => {
    flags.push(includeText);
    return { title: '', url: '', elements: [], text: '' };
  };
  apps.snapshot = async (app, includeText = false) => {
    flags.push(includeText);
    return { app, window: '', elements: [], text: '' };
  };
  const tools = createHarveyTools(browser, apps, new HarveyTerminal(async () => false));
  assert.deepEqual(Object.keys(tools).sort(), TOOL_NAMES);
  for (const tool of [tools.browser_snapshot, tools.app_snapshot]) {
    await tool.execute({ app: 'Finder' }, {});
    await tool.execute({ app: 'Finder', includeText: 'true' }, {});
    await tool.execute({ app: 'Finder', includeText: true }, {});
  }
  assert.deepEqual(flags, [false, false, true, false, false, true]);
});

test('Stop during agent creation never sends the stopped prompt', async () => {
  const { sdk, seen } = fakeSdk(new FakeRun([], { status: 'finished' }));
  const session = new HarveySession(sdk, { id: 'model-a' }, { confirm: async () => false });
  const first = session.send('first');
  await session.stop();
  await first;
  await session.dispose();
  assert.deepEqual(seen.prompts, []);
  assert.equal(seen.disposed, 1);
});

test('Stop, New chat and disposal invalidate active, queued and late SDK approvals', async () => {
  for (const end of ['stop', 'newChat', 'dispose'] as const) {
    const cards: Approval[] = [];
    const approvals = new Approvals(card => cards.push(card), () => undefined);
    const run = new FakeRun([], { status: 'finished' });
    const { sdk, seen } = fakeSdk(run);
    const session = new HarveySession(sdk, { id: 'model-a' }, { confirm: approvals.ask });
    const args = { command: 'pwd', reason: 'Current directory' };
    run.stream = async function* () {
      yield ready;
      const tool = seen.sendTools[0].run_command;
      const active = tool.execute(args, {});
      const queued = tool.execute(args, {});
      await Promise.resolve();
      assert.equal(cards.length, 1);
      await session[end]();
      await Promise.all([active, queued]);
      assert.equal(cards.length, 1);
      await assert.rejects(async () => tool.execute(args, {}), /cancelled/);
    };
    try {
      await session.send('first');
    } finally {
      await session.dispose();
    }
    assert.equal(run.cancelled, 1);
    assert.equal(seen.disposed, 1);
  }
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
