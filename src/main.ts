import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  HarveyError,
  HarveySession,
  authStatus,
  createHarveyTools,
  listModels,
  loadSdk,
  signIn,
  type HarveySdk,
  type ModelChoice
} from './agent';
import { HarveyApps } from './apps';
import { Approvals, spokenQuestion, toolTurn, type Approval } from './approvals';
import { LocalBrain, type LocalOutcome, type RunTool } from './brain';
import { HarveyBrowser } from './browser';
import { startSiri, trustedDocument, trustedSender, UI_URL } from './host';
import { LocalListener, isStopCommand, isVoiceDecline } from './listen';
import { parseQuickCommand, runQuickCommand } from './quick';
import { LocalSpeech, spokenReply } from './speech';
import { quitAll, stopAll } from './stop';
import { HarveyTerminal } from './terminal';

// When the Terminal that ran `npm start` closes, stdout/stderr point at a dead terminal and any
// console write (including Node warnings) fails with EIO or EPIPE. Drop those instead of crashing.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EIO' && error.code !== 'EPIPE') throw error;
  });
}

interface ThreadItem {
  readonly kind: 'user' | 'assistant' | 'step' | 'output' | 'error';
  readonly text: string;
}

type VoiceState = 'off' | 'starting' | 'listening';

interface UiState {
  readonly auth: string;
  readonly models: readonly { id: string; name: string }[];
  readonly modelId: string;
  readonly busy: boolean;
  readonly speak: boolean;
  readonly speakSupported: boolean;
  readonly conversation: boolean;
  readonly voiceSupported: boolean;
  readonly voice: VoiceState;
  readonly heard: string;
  readonly status: string;
  readonly thread: readonly ThreadItem[];
  readonly pendingConfirm: Approval | null;
  readonly openAtLogin: boolean;
  /** Only Harvey.app can be a login item, never the Electron binary `npm start` runs. */
  readonly loginItemAvailable: boolean;
}

const SUPPORT = join(homedir(), 'Library', 'Application Support', 'Harvey');
const SOCKET_PATH = join(SUPPORT, 'harvey.sock');
const SETTINGS_PATH = join(SUPPORT, 'settings.json');

let window: BrowserWindow | undefined;
let sdk: HarveySdk | undefined;
let session: HarveySession | undefined;
let models: ModelChoice[] = [];
let modelId = '';
let busy = false;
let speak = false;
let status = 'Starting…';
let auth = 'unknown';
let thread: ThreadItem[] = [];
/** Stop starts a new turn number, so the stopped turn's late result is neither shown nor spoken. */
let turn = 0;
let pendingConfirm: Approval | null = null;
let resetting = false;
let socketServer: Server | undefined;
let conversation = false;
let voice: VoiceState = 'off';
let heard = '';
let voiceTurn = false;
let openAtLogin = false;
const speech = new LocalSpeech();
const listener = new LocalListener();
const approvals = new Approvals(showConfirm, hideConfirm);
// One Chrome window for both brains.
const browser = new HarveyBrowser({ confirm: approvals.ask });
const apps = new HarveyApps(approvals.ask);
const terminal = new HarveyTerminal(approvals.ask, text => {
  if (toolTurn.getStore()?.aborted === false) push('output', text);
});
const localTools = createHarveyTools(browser, apps, terminal);
const brain = new LocalBrain(brainNotice);

function push(kind: ThreadItem['kind'], text: string): void {
  const last = thread[thread.length - 1];
  if (kind === 'assistant' && last?.kind === 'assistant') {
    thread = [...thread.slice(0, -1), { kind, text: last.text + text }];
  } else {
    thread = [...thread, { kind, text }];
  }
  publish();
}

function publish(): void {
  const state: UiState = {
    auth,
    models: models.map(model => ({ id: model.id, name: model.name })),
    modelId,
    busy,
    speak,
    speakSupported: speech.supported,
    conversation,
    voiceSupported: listener.supported,
    voice,
    heard,
    status,
    thread,
    pendingConfirm,
    openAtLogin,
    loginItemAvailable: app.isPackaged
  };
  const contents = window?.webContents;
  if (trustedDocument(contents)) contents.send('harvey:state', state);
}

/**
 * Says the update Harvey just wrote before acting. Skipped while it is still talking (no backlog, no cut-off sentences),
 * while the mic is open (it would hear itself) and while a confirmation waits. The answer is spoken when the task ends.
 */
function speakProgress(): void {
  const last = thread[thread.length - 1];
  if (last?.kind !== 'assistant' || !(voiceTurn || speak) || !speech.supported) return;
  if (voice !== 'off' || pendingConfirm || speech.speaking) return;
  speech.speak(spokenReply(last.text));
}

function speakThen(text: string, next: () => void): void {
  speech.speak(text, message => {
    if (!message) {
      next();
      return;
    }
    status = message;
    publish();
  });
}

function voiceError(message: string): void {
  if (busy) {
    status = message;
    publish();
    return;
  }
  push('user', 'Voice');
  push('error', message);
}

function brainNotice(message: string): void {
  if (busy) {
    push('step', message);
    return;
  }
  push('user', 'On-device model');
  push('error', message);
}

function answerConfirm(id: string, text: string): void {
  if (pendingConfirm?.id !== id) return;
  if (isVoiceDecline(text)) {
    approvals.answer(id, false);
    return;
  }
  status = 'Click a button in Harvey, or say cancel.';
  publish();
  if (speech.supported) speech.speak(status);
}

function stopListening(): void {
  if (voice === 'off') return;
  listener.stop();
  voice = 'off';
  heard = '';
  publish();
}

/** Stops any speech first, so tapping the mic while Harvey talks interrupts it. Works while busy, for a spoken "stop". */
function startListening(): void {
  if (!listener.supported || quitting || resetting) return;
  const approvalId = pendingConfirm?.id;
  speech.stop();
  brain.prewarm();
  voice = 'starting';
  heard = '';
  publish();
  listener.listen({
    onListening: () => {
      voice = 'listening';
      publish();
    },
    onPartial: text => {
      heard = text;
      publish();
    },
    onEnd: (text, error) => {
      voice = 'off';
      heard = '';
      if (error) voiceError(error);
      else if (approvalId) answerConfirm(approvalId, text);
      else if (isStopCommand(text)) stop();
      else if (text) void handleSend(text, true);
      else {
        status = 'Didn’t hear anything.';
        publish();
      }
    }
  });
}

function showConfirm(request: Approval): void {
  // Words spoken before the question must not answer it.
  stopListening();
  pendingConfirm = request;
  status = 'Waiting for confirmation…';
  publish();
  if ((voiceTurn || speak) && speech.supported) {
    const listen = voiceTurn || conversation;
    const hint = listen ? ' Click to approve, or say cancel.' : ' Click to approve.';
    speakThen(spokenQuestion(request) + hint, () => {
      if (listen && pendingConfirm?.id === request.id) startListening();
    });
  }
}

function hideConfirm(accepted: boolean): void {
  pendingConfirm = null;
  speech.stop();
  stopListening();
  status = accepted ? 'Confirmed.' : 'Cancelled.';
  publish();
}

function savedModelId(): string {
  if (!existsSync(SETTINGS_PATH)) return '';
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'));
  } catch {
    throw new HarveyError('Could not read ' + SETTINGS_PATH + '. Delete it and pick a model again.');
  }
  const id = (saved as { modelId?: unknown } | null)?.modelId;
  return typeof id === 'string' ? id : '';
}

async function ensureSdk(): Promise<HarveySdk> {
  if (!sdk) sdk = await loadSdk();
  return sdk;
}

async function refreshAuthAndModels(): Promise<void> {
  const current = await ensureSdk();
  auth = await authStatus(current);
  if (auth !== 'logged-in') {
    models = [];
    modelId = '';
    status = 'Sign in to Grok Build to begin.';
    publish();
    return;
  }
  models = await listModels(current);
  if (!models.some(model => model.id === modelId)) {
    const saved = savedModelId();
    modelId = models.some(model => model.id === saved) ? saved : models[0]?.id ?? '';
  }
  status = models.length ? 'Ready.' : 'No models available on this account.';
  publish();
}

function selectedModel(): ModelChoice {
  const choice = models.find(model => model.id === modelId);
  if (!choice) throw new HarveyError('Choose a model first.');
  return choice;
}

function ensureSession(current: HarveySdk): HarveySession {
  const choice = selectedModel();
  if (!session) {
    session = new HarveySession(current, choice.selection, {
      confirm: approvals.ask,
      onText: text => push('assistant', text),
      onStep: step => push('step', step),
      onToolStart: speakProgress
    }, browser, apps, terminal);
  } else {
    session.setModel(choice.selection);
  }
  return session;
}

const runLocalTool: RunTool = async (name, args) => {
  push('step', 'Running ' + name + '…');
  const result = await localTools[name].execute(args, {});
  return typeof result === 'string' ? result : JSON.stringify(result);
};

/** The on-device model answers or hands the request to Grok Build (see src/brain.ts). */
async function askOnDevice(prompt: string): Promise<LocalOutcome> {
  if (!brain.usable) return { kind: 'escalate' };
  push('step', 'On-device');
  return brain.ask(prompt, runLocalTool);
}

/** Spoken requests (mic or Siri) always get a spoken reply; typed ones follow the Speak toggle. */
async function handleSend(text: string, spoken = false): Promise<void> {
  const prompt = text.trim();
  if (!prompt || quitting || resetting) return;
  if (busy) {
    status = 'Harvey is already working. Press Stop or say “stop” first.';
    publish();
    return;
  }
  stopListening();
  busy = true;
  voiceTurn = spoken;
  status = 'Working…';
  const current = ++turn;
  const start = thread.length;
  push('user', prompt);
  try {
    const quick = parseQuickCommand(prompt);
    if (quick) {
      const reply = await runQuickCommand(quick);
      if (current !== turn) return;
      push('assistant', reply);
      brain.remember(prompt, reply);
    } else {
      const local = await askOnDevice(prompt);
      if (current !== turn) return;
      if (local.kind === 'reply') {
        push('assistant', local.text);
      } else if (local.kind === 'escalate') {
        push('step', local.note ? 'Grok Build (' + local.note + ')' : 'Grok Build');
        const currentSdk = await ensureSdk();
        if (current !== turn) return;
        await ensureSession(currentSdk).send(prompt);
      }
    }
    if (current !== turn) return;
    status = 'Done.';
    const reply = thread.slice(start).reverse().find(item => item.kind === 'assistant');
    // While the mic is open (tapped during the turn), Harvey's own voice would be heard as a request.
    if (reply && (spoken || speak) && speech.supported && voice === 'off') {
      speakThen(spokenReply(reply.text), () => {
        if (conversation) startListening();
      });
    }
  } catch (error) {
    if (current !== turn) return;
    const message = error instanceof Error ? error.message : String(error);
    push('error', message);
    status = 'Error.';
  } finally {
    if (current === turn) {
      busy = false;
      publish();
    }
  }
}

/** Stop button, Option+Escape and a spoken "stop": ends the turn, a pending confirmation, speech, listening and the outline. */
function stop(): void {
  const stopped = ++turn;
  void stopAll({ speech, listener, brain, session, browser, cancelConfirm: () => approvals.cancel() }).catch(error => {
    if (turn !== stopped) return;
    status = 'Stop: ' + (error instanceof Error ? error.message : String(error));
    publish();
  });
  voice = 'off';
  heard = '';
  if (busy) push('error', 'Stopped.');
  status = 'Stopped.';
  busy = false;
  publish();
}

async function newChat(): Promise<void> {
  if (resetting) return;
  resetting = true;
  turn++;
  const previous = session;
  session = undefined;
  speech.stop();
  stopListening();
  brain.reset();
  approvals.cancel();
  thread = [];
  busy = false;
  status = 'Closing chat…';
  publish();
  try {
    if (previous) await previous.newChat();
    else await browser.close();
    status = 'New chat.';
  } catch (error) {
    status = 'New chat: ' + (error instanceof Error ? error.message : String(error));
  } finally {
    resetting = false;
    publish();
  }
}

function showWindow(): void {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  app.show();
  window.show();
  window.focus();
  if (trustedDocument(window.webContents)) window.webContents.send('harvey:focus-input');
}

function toggleWindow(): void {
  if (window?.isVisible() && window.isFocused()) app.hide();
  else showWindow();
}

/** Mic button and Option+J: start listening, or send what was heard so far. */
function toggleListening(): void {
  if (voice === 'off') startListening();
  else listener.finish();
}

function showAndListen(): void {
  showWindow();
  toggleListening();
}

function startSocket(): void {
  socketServer = startSiri(SOCKET_PATH, text => {
    if (busy || resetting || quitting) return;
    showWindow();
    void handleSend(text, true);
  }, message => {
    status = message;
    publish();
  });
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 420,
    height: 640,
    resizable: false,
    title: 'Harvey',
    alwaysOnTop: true,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = undefined; });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-frame-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void window.loadURL(UI_URL);
}

function wireIpc(): void {
  function on(channel: string, handler: (...args: unknown[]) => void): void {
    ipcMain.on('harvey:' + channel, (event, ...args: unknown[]) => {
      if (quitting || !trustedSender(window?.webContents, event) || args.length !== handler.length) return;
      handler(...args);
    });
  }
  on('ready', publish);
  on('send', text => {
    if (typeof text === 'string') void handleSend(text);
  });
  on('stop', stop);
  on('new-chat', () => void newChat());
  on('sign-in', () => {
    void (async () => {
      try {
        status = await signIn(await ensureSdk());
        await refreshAuthAndModels();
      } catch (error) {
        status = error instanceof Error ? error.message : String(error);
        publish();
      }
    })();
  });
  on('set-model', id => {
    if (typeof id !== 'string') return;
    if (!models.some(model => model.id === id)) return;
    try {
      writeFileSync(SETTINGS_PATH, JSON.stringify({ modelId: id }) + '\n');
    } catch {
      status = 'Cannot save the model. Check Harvey’s Application Support folder.';
      publish();
      return;
    }
    modelId = id;
    session?.setModel(selectedModel().selection);
    publish();
  });
  on('set-speak', enabled => {
    if (typeof enabled !== 'boolean') return;
    speak = enabled && speech.supported;
    if (!speak) speech.stop();
    publish();
  });
  on('set-conversation', enabled => {
    if (typeof enabled !== 'boolean') return;
    conversation = enabled && listener.supported;
    publish();
  });
  on('set-open-at-login', enabled => {
    if (!app.isPackaged || typeof enabled !== 'boolean') return;
    app.setLoginItemSettings({ openAtLogin: enabled });
    const settings = app.getLoginItemSettings();
    openAtLogin = settings.openAtLogin;
    if (settings.status === 'requires-approval') status = 'Allow Harvey in System Settings › General › Login Items.';
    else if (openAtLogin !== enabled) status = 'Could not change Open at login. Use System Settings › General › Login Items.';
    publish();
  });
  on('listen', toggleListening);
  on('confirm', (id, answer) => approvals.answer(id, answer));
  on('hide', () => app.hide());
  on('quit', () => app.quit());
}

app.whenReady().then(() => {
  if (app.isPackaged) openAtLogin = app.getLoginItemSettings().openAtLogin;
  wireIpc();
  createWindow();
  startSocket();
  brain.launch();
  const ok = globalShortcut.register('Alt+H', toggleWindow);
  if (!ok) {
    status = 'Could not register Option+H. Use the window or Siri shortcut.';
    publish();
  }
  if (!globalShortcut.register('Alt+J', showAndListen)) {
    status = 'Could not register Option+J. Use the mic button.';
    publish();
  }
  if (!globalShortcut.register('Alt+Escape', stop)) {
    status = 'Could not register Option+Escape. Use the Stop button or say “stop”.';
    publish();
  }
  void refreshAuthAndModels().catch(error => {
    status = error instanceof Error ? error.message : String(error);
    publish();
  });
});

let quitting = false;

/** The window is already gone here; Harvey exits once Chrome and the agent have closed. */
app.on('will-quit', event => {
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  // A stopped turn must not speak its late reply while Harvey shuts down.
  turn++;
  globalShortcut.unregisterAll();
  quitAll({
    speech, listener, brain, session, browser, terminal,
    socket: socketServer,
    cancelConfirm: () => approvals.cancel()
  }).then(() => app.exit(0), (error: unknown) => {
    console.error(error);
    app.exit(1);
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
