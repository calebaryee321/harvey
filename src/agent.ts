import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentOptions,
  ModelListItem,
  ModelSelection,
  RunResult,
  SDKCustomTool,
  SDKJsonValue,
  SDKMessage
} from '@cursor/sdk';
import { ALLOWED_APPS, APP_KEYS, HarveyApps, formatAppSnapshot } from './apps';
import { HarveyBrowser, formatSnapshot, type ConfirmFn } from './browser';
import { openApp, setVolume } from './mac';
import { HarveyTerminal } from './terminal';

/** A failure whose message is written for the user. */
export class HarveyError extends Error {}

export interface HarveyRun {
  readonly status: string;
  stream(): AsyncIterable<SDKMessage>;
  wait(): Promise<RunResult>;
  cancel(): Promise<void>;
}

export interface HarveyAgentHandle {
  send(message: string, options?: { model?: ModelSelection }): Promise<HarveyRun>;
  [Symbol.asyncDispose](): Promise<void>;
}

/** The part of @cursor/sdk that Harvey uses, so offline tests can supply a fake. */
export interface HarveySdk {
  readonly Agent: {
    create(options: AgentOptions): Promise<HarveyAgentHandle>;
  };
  readonly Cursor: {
    readonly auth: {
      status(): Promise<{ status: string }>;
      login(options?: { apiKeyName?: string }): Promise<{ email?: string }>;
      logout(): Promise<void>;
    };
    readonly models: { list(): Promise<readonly ModelListItem[]> };
  };
  readonly JsonlLocalAgentStore: new (rootDir: string) => NonNullable<NonNullable<AgentOptions['local']>['store']>;
}

export interface ModelChoice {
  readonly id: string;
  readonly name: string;
  readonly selection: ModelSelection;
}

export interface AgentCallbacks {
  readonly onText?: (text: string) => void;
  readonly onStep?: (step: string) => void;
  /** A tool call starts, so the text before it was a progress update rather than the answer. */
  readonly onToolStart?: () => void;
  readonly confirm: ConfirmFn;
}

const SYSTEM_PROMPT = [
  'You are Harvey, a personal macOS desktop assistant.',
  'Use only the provided custom tools: browser_open, browser_snapshot, browser_click, browser_type, app_snapshot, app_press, app_type, app_key, open_app, set_volume, run_command.',
  'Inside these Mac apps only: ' + ALLOWED_APPS.join(', ') + ', you can read and act with app_snapshot, app_press, app_type and app_key. Call app_snapshot before acting and again after each press to see the result; if a ref is stale, call app_snapshot again. Never guess what an unlabeled control does. Other apps can only be opened with open_app.',
  'Pressing a video in JW Library plays it in a player with no readable controls: use app_key space to pause or resume, and escape to close the player.',
  'Let Occam\'s razor guide every step: choose the simplest route that will most likely work, decide, and act; do not explore.',
  'For a task in a Mac app (one of those apps, or one opened with open_app), use only the app tools and never open Harvey Chrome. Use the browser tools only for tasks that need a website, such as a web page the user names, a web search or Gmail. If an app tool fails, a screen gives no labels to tell items apart, or two or three tries get no closer, stop and tell the user why in plain words, including the error, and ask before using the website instead.',
  'To check things on this Mac, such as free storage, battery, the macOS version or folder sizes, run a terminal command with run_command. Read-only commands (ls, find, du, df, cat, head, grep, rg, sed -n, mdfind, defaults read, sw_vers, pmset -g and similar, without $(…) or > into a file) run right away; anything else waits until the user allows it. So prefer read-only commands, combine related checks into one command, and say in reason, in plain words, what it does. Never use sudo: tell the user to run it in Terminal themselves. If the user denies a command, do not retry it. Summarize the result in plain language, for example "You have 165 GB free of 460 GB."',
  'If the user asks to open the command line or Terminal, you may also open_app Terminal, but run commands yourself with run_command and report the result here.',
  'Codex, the user\'s coding agent, is part of the ChatGPT app; its command is /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex. To open a project folder in the Codex app: codex app "FOLDER". To put a new task in the Codex app with the prompt filled in: open codex://threads/new?path=FOLDER&prompt=TASK, both URL-encoded (python3 urllib.parse.urlencode works). To run a task right away when the user asks: nohup codex exec -C "FOLDER" "TASK" < /dev/null > /tmp/codex-task.log 2>&1 & — in the background, because tasks outlast the 60 second command limit — then say it is running and where the log is. Never pass --dangerously-bypass-approvals-and-sandbox. Find a project folder with one mdfind -name command.',
  'You cannot read the user screen outside Harvey Chrome and those apps, or type passwords or card details.',
  'Before buying, paying, ordering, sending, deleting, moving to Trash, submitting, booking, transferring, donating, starting a free trial or unsubscribing, Harvey will ask the user to confirm in the app — do not try to bypass that.',
  'Requests are often dictated: write spoken email addresses as addresses, so "abcdxx at example.com" or "john dot smith at gmail dot com" means abcdxx@example.com or john.smith@gmail.com.',
  'To email with Gmail, open https://mail.google.com/mail/?view=cm&fs=1&to=ADDRESS&su=SUBJECT&body=BODY (URL-encoded) so the draft is filled in, check it with browser_snapshot, then click Send.',
  'Prefer short spoken-friendly updates. After finishing, summarize what you did in plain text.'
].join(' ');

/** @cursor/sdk 1.6.1 requires Node.js 22.13 or later. */
export function requireNode(version: string): void {
  const [major, minor] = version.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new HarveyError('Grok Build needs Node.js 22.13 or later. This process runs ' + version + '.');
  }
}

export async function listModels(sdk: HarveySdk): Promise<ModelChoice[]> {
  if ((await sdk.Cursor.auth.status()).status !== 'logged-in') {
    throw new HarveyError('Grok Build is not signed in. Use Sign in to Grok Build first.');
  }
  return (await sdk.Cursor.models.list()).flatMap(item => {
    const variants = item.variants ?? [];
    if (!variants.length) return [{ id: item.id, name: item.displayName, selection: { id: item.id } }];
    return variants.map(variant => {
      const base = variant.displayName.startsWith(item.displayName)
        ? variant.displayName
        : item.displayName + ' · ' + variant.displayName;
      const shared = variants.filter(other => other.displayName === variant.displayName).length > 1;
      const settings = variant.params
        .filter(param => param.value !== 'false')
        .map(param => param.value === 'true' ? param.id : param.value)
        .join(', ');
      return {
        id: [item.id, ...variant.params.map(param => param.id + '=' + param.value)].join(' · '),
        name: shared && settings ? base + ' (' + settings + ')' : base,
        selection: { id: item.id, params: variant.params }
      };
    });
  });
}

function asString(value: SDKJsonValue | undefined, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HarveyError(field + ' must be a non-empty string.');
  return value;
}

export function createHarveyTools(browser: HarveyBrowser, apps: HarveyApps, terminal: HarveyTerminal): Record<string, SDKCustomTool> {
  return {
    browser_open: {
      description: 'Open an http or https URL in Harvey\'s Chrome window.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'http or https URL' } },
        required: ['url']
      },
      execute: async args => browser.open(asString(args.url, 'url'))
    },
    browser_snapshot: {
      description: 'Read the current page title, URL, interactive elements with refs, and visible text.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => formatSnapshot(await browser.snapshot())
    },
    browser_click: {
      description: 'Click an element by ref from the latest browser_snapshot. Final actions ask the user first.',
      inputSchema: {
        type: 'object',
        properties: { ref: { type: 'string', description: 'Element ref such as e3' } },
        required: ['ref']
      },
      execute: async args => browser.click(asString(args.ref, 'ref'))
    },
    browser_type: {
      description: 'Type into an element by ref. Refuses password and payment fields. Optional Enter submit.',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string' },
          submit: { type: 'boolean', description: 'Press Enter after typing' }
        },
        required: ['ref', 'text']
      },
      execute: async args => {
        const submit = args.submit === true;
        return browser.type(asString(args.ref, 'ref'), asString(args.text, 'text'), submit);
      }
    },
    app_snapshot: {
      description: 'Bring an allowed Mac app to the front (opening it if needed) and read its front window: title, controls with refs, and visible text.',
      inputSchema: {
        type: 'object',
        properties: { app: { type: 'string', enum: [...ALLOWED_APPS] } },
        required: ['app']
      },
      execute: async args => formatAppSnapshot(await apps.snapshot(asString(args.app, 'app')))
    },
    app_press: {
      description: 'Press a control by ref from the latest app_snapshot (button, tab, list row). Final actions ask the user first.',
      inputSchema: {
        type: 'object',
        properties: { ref: { type: 'string', description: 'Element ref such as a3' } },
        required: ['ref']
      },
      execute: async args => apps.press(asString(args.ref, 'ref'))
    },
    app_type: {
      description: 'Type into a text field by ref from the latest app_snapshot, replacing its text. Refuses password fields. Optional Enter submit.',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string' },
          submit: { type: 'boolean', description: 'Press Enter after typing' }
        },
        required: ['ref', 'text']
      },
      execute: async args => apps.type(asString(args.ref, 'ref'), asString(args.text, 'text'), args.submit === true)
    },
    app_key: {
      description: 'Send space (pause or resume the video or song that is playing) or escape (close a player) to an allowed Mac app.',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string', enum: [...ALLOWED_APPS] },
          key: { type: 'string', enum: [...APP_KEYS] }
        },
        required: ['app', 'key']
      },
      execute: async args => apps.key(asString(args.app, 'app'), asString(args.key, 'key'))
    },
    open_app: {
      description: 'Open a macOS application by name (for example Safari or Music).',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name']
      },
      execute: async args => openApp(asString(args.name, 'name'))
    },
    set_volume: {
      description: 'Set system volume 0-100, or pass mute as the string "mute".',
      inputSchema: {
        type: 'object',
        properties: {
          level: {
            description: 'Integer 0-100, or the string "mute"',
            oneOf: [{ type: 'integer', minimum: 0, maximum: 100 }, { type: 'string', const: 'mute' }]
          }
        },
        required: ['level']
      },
      execute: async args => {
        const level = args.level;
        if (level === 'mute') return setVolume('mute');
        if (typeof level === 'number') return setVolume(level);
        throw new HarveyError('set_volume level must be an integer 0-100 or "mute".');
      }
    },
    run_command: {
      description: 'Run one zsh command on this Mac: read-only commands right away, others after the user allows them. Home folder, no input, 60 second limit. Returns the exit code and output (first 8000 characters). sudo is refused.',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The exact command, for example df -h /' },
          reason: { type: 'string', description: 'Short plain-language purpose shown to the user, for example "Check how much storage is free"' }
        },
        required: ['command', 'reason']
      },
      execute: async args => terminal.run(asString(args.command, 'command'), asString(args.reason, 'reason'))
    }
  };
}

function handleEvent(event: SDKMessage, callbacks: AgentCallbacks): void {
  switch (event.type) {
    case 'assistant':
      for (const block of event.message.content) {
        if (block.type === 'text' && block.text) callbacks.onText?.(block.text);
        if (block.type === 'tool_use') callbacks.onStep?.('Using ' + block.name + '…');
      }
      return;
    case 'tool_call':
      if (event.status === 'running') {
        callbacks.onToolStart?.();
        callbacks.onStep?.('Running ' + event.name + '…');
      } else if (event.status === 'completed') callbacks.onStep?.('Finished ' + event.name);
      else if (event.status === 'error') callbacks.onStep?.('Tool error: ' + event.name);
      return;
    case 'status':
      if (event.message) callbacks.onStep?.(event.message);
      return;
    case 'task':
      if (event.text) callbacks.onStep?.(event.text);
      return;
    default:
      return;
  }
}

/** One Grok Build chat backed by a throwaway local folder and Harvey custom tools. */
export class HarveySession {
  private dir?: string;
  private agent?: HarveyAgentHandle;
  private run?: HarveyRun;
  private readonly browser: HarveyBrowser;
  private readonly apps: HarveyApps;
  private readonly terminal: HarveyTerminal;
  private model: ModelSelection;

  constructor(
    private readonly sdk: HarveySdk,
    model: ModelSelection,
    private readonly callbacks: AgentCallbacks,
    browser?: HarveyBrowser,
    apps?: HarveyApps,
    terminal?: HarveyTerminal
  ) {
    this.model = model;
    this.browser = browser ?? new HarveyBrowser({ confirm: callbacks.confirm });
    this.apps = apps ?? new HarveyApps(callbacks.confirm);
    this.terminal = terminal ?? new HarveyTerminal(callbacks.confirm, text => callbacks.onStep?.(text));
  }

  setModel(model: ModelSelection): void {
    this.model = model;
  }

  async ensureAgent(): Promise<HarveyAgentHandle> {
    if (this.agent) return this.agent;
    requireNode(process.versions.node);
    this.dir = mkdtempSync(join(tmpdir(), 'harvey-grok-build-'));
    // `systemPrompt` is gated per account; project rules from AGENTS.md work for everyone.
    writeFileSync(join(this.dir, 'AGENTS.md'), SYSTEM_PROMPT + '\n');
    this.agent = await this.sdk.Agent.create({
      model: this.model,
      // Only the MCP family (Harvey customTools). Empty [] would block custom tools too.
      tools: ['mcp'],
      local: {
        cwd: this.dir,
        settingSources: ['project'],
        store: new this.sdk.JsonlLocalAgentStore(this.dir),
        enableAgentRetries: false,
        customTools: createHarveyTools(this.browser, this.apps, this.terminal)
      }
    });
    return this.agent;
  }

  async send(prompt: string): Promise<void> {
    const text = prompt.trim();
    if (!text) throw new HarveyError('Message is empty.');
    if (this.run?.status === 'running') throw new HarveyError('Harvey is already working. Press Stop first.');

    const agent = await this.ensureAgent();
    const run = await agent.send(text, { model: this.model });
    this.run = run;
    try {
      for await (const event of run.stream()) {
        handleEvent(event, this.callbacks);
      }
      const result = await run.wait();
      if (result.status === 'error') {
        throw new HarveyError('Grok Build could not complete the request. ' + (result.error?.message ?? 'Check your plan and usage.'));
      }
    } finally {
      if (run.status === 'running') await run.cancel();
      this.run = undefined;
    }
  }

  async stop(): Promise<void> {
    this.terminal.stop();
    const run = this.run;
    if (run && run.status === 'running') await run.cancel();
  }

  async newChat(): Promise<void> {
    await this.stop();
    await this.dispose();
  }

  async dispose(): Promise<void> {
    await this.disposeAgentOnly();
    await this.browser.close();
  }

  private async disposeAgentOnly(): Promise<void> {
    const agent = this.agent;
    const dir = this.dir;
    this.agent = undefined;
    this.dir = undefined;
    this.run = undefined;
    if (agent) await agent[Symbol.asyncDispose]();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

export async function signIn(sdk: HarveySdk): Promise<string> {
  const result = await sdk.Cursor.auth.login({ apiKeyName: 'Harvey' });
  return result.email ? 'Signed in as ' + result.email : 'Signed in to Grok Build.';
}

export async function signOut(sdk: HarveySdk): Promise<string> {
  await sdk.Cursor.auth.logout();
  return 'Signed out of Grok Build.';
}

export async function authStatus(sdk: HarveySdk): Promise<string> {
  return (await sdk.Cursor.auth.status()).status;
}

/** Load the real @cursor/sdk module. */
export async function loadSdk(): Promise<HarveySdk> {
  requireNode(process.versions.node);
  return await import('@cursor/sdk') as unknown as HarveySdk;
}
