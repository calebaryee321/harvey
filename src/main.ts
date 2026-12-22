import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { chmodSync, mkdirSync, unlinkSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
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
import { LocalBrain, type LocalOutcome, type RunTool } from './brain';
import { HarveyBrowser, oneAtATime, type ConfirmRequest } from './browser';
import { LocalListener, isStopCommand, parseConfirmReply } from './listen';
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
  readonly pendingConfirm: ConfirmRequest | null;
  readonly confirmByVoice: boolean;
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
let pendingConfirm: ConfirmRequest | null = null;
let confirmByVoice = false;
let confirmResolver: ((accepted: boolean) => void) | undefined;
let socketServer: Server | undefined;
let conversation = false;
let voice: VoiceState = 'off';
let heard = '';
let voiceTurn = false;
let openAtLogin = false;
const speech = new LocalSpeech();
const listener = new LocalListener();
const askConfirm = oneAtATime(showConfirm);
// One Chrome window for both brains.
const browser = new HarveyBrowser({ confirm: askConfirm });
const apps = new HarveyApps(askConfirm);
const terminal = new HarveyTerminal(askConfirm, text => push('output', text));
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
    confirmByVoice,
    openAtLogin,
    loginItemAvailable: app.isPackaged
  };
  window?.webContents.send('harvey:state', state);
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

function answerConfirm(text: string): void {
  const reply = parseConfirmReply(text);
  if (reply === 'no' || (reply === 'yes' && confirmByVoice)) {
    confirmResolver?.(reply === 'yes');
    return;
  }
  status = reply === 'yes'
    ? 'This one needs a click on ' + (pendingConfirm?.command ? 'Allow' : 'Confirm') + '. Or say cancel.'
    : 'Say yes or no, or use the buttons.';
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
  if (!listener.supported) return;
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
      else if (confirmResolver) answerConfirm(text);
      else if (isStopCommand(text)) stop();
      else if (text) void handleSend(text, true);
      else {
        status = 'Didn’t hear anything.';
        publish();
      }
    }
  });
}

/** Only through `askConfirm`, which queues requests, so no card is on screen when this runs. */
function showConfirm(request: ConfirmRequest): Promise<boolean> {
  // A tool still preparing its question, or queued behind another card, when Stop came must not ask afterwards.
  if (!busy) return Promise.resolve(false);
  // Words spoken before the question must not answer it.
  stopListening();
  pendingConfirm = request;
  confirmByVoice = request.voiceApproval;
  status = 'Waiting for confirmation…';
  publish();
  if ((voiceTurn || speak) && speech.supported) {
    const listen = voiceTurn || conversation;
    const allow = request.command ? 'Allow' : 'Confirm';
    const hint = !listen ? '' : request.voiceApproval ? ' Say yes or no.' : ' Click ' + allow + ' to go ahead, or say cancel.';
    const question = request.command ? 'Harvey needs permission to run a command.' : request.message;
    speakThen(question + hint, () => {
      if (listen && confirmResolver) startListening();
    });
  }
  return new Promise(resolve => {
    const timer = request.timeoutMs === undefined ? undefined : setTimeout(() => confirmResolver?.(false), request.timeoutMs);
    confirmResolver = accepted => {
      clearTimeout(timer);
      pendingConfirm = null;
      confirmResolver = undefined;
      speech.stop();
      stopListening();
      status = accepted ? 'Confirmed.' : 'Cancelled.';
      publish();
      resolve(accepted);
    };
  });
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

async function ensureSession(): Promise<HarveySession> {
  const current = await ensureSdk();
  const choice = selectedModel();
  if (!session) {
    session = new HarveySession(current, choice.selection, {
      confirm: askConfirm,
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
  if (!prompt) return;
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
      push('assistant', reply);
      brain.remember(prompt, reply);
    } else {
      const local = await askOnDevice(prompt);
      if (local.kind === 'reply') {
        push('assistant', local.text);
      } else if (local.kind === 'escalate') {
        push('step', local.note ? 'Grok Build (' + local.note + ')' : 'Grok Build');
        const active = await ensureSession();
        if (current !== turn) return;
        await active.send(prompt);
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
  turn++;
  void stopAll({ speech, listener, brain, session, browser, cancelConfirm: () => confirmResolver?.(false) }).catch(error => {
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

function showWindow(): void {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  app.show();
  window.show();
  window.focus();
  window.webContents.send('harvey:focus-input');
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
  mkdirSync(SUPPORT, { recursive: true });
  if (existsSync(SOCKET_PATH)) {
    try { unlinkSync(SOCKET_PATH); } catch { /* replace stale socket */ }
  }
  socketServer = createServer(socket => {
    let body = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => { body += chunk; });
    socket.on('end', () => {
      const text = body.trim();
      if (!text) return;
      showWindow();
      void handleSend(text, true);
    });
  });
  socketServer.listen(SOCKET_PATH, () => {
    chmodSync(SOCKET_PATH, 0o600);
  });
  socketServer.on('error', error => {
    status = 'Socket error: ' + (error instanceof Error ? error.message : String(error));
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
  void window.loadFile(join(__dirname, '..', '..', 'ui', 'index.html'));
}

function wireIpc(): void {
  ipcMain.on('harvey:ready', () => {
    void refreshAuthAndModels().catch(error => {
      status = error instanceof Error ? error.message : String(error);
      publish();
    });
    publish();
  });
  ipcMain.on('harvey:send', (_event, text: unknown) => {
    if (typeof text !== 'string') return;
    void handleSend(text);
  });
  ipcMain.on('harvey:stop', stop);
  ipcMain.on('harvey:new-chat', () => {
    speech.stop();
    stopListening();
    brain.reset();
    terminal.newChat();
    void (async () => {
      await session?.newChat();
      await browser.close();
      session = undefined;
      thread = [];
      status = 'New chat.';
      busy = false;
      publish();
    })();
  });
  ipcMain.on('harvey:sign-in', () => {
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
  ipcMain.on('harvey:set-model', (_event, id: unknown) => {
    if (typeof id !== 'string') return;
    if (!models.some(model => model.id === id)) return;
    modelId = id;
    session?.setModel(selectedModel().selection);
    writeFileSync(SETTINGS_PATH, JSON.stringify({ modelId }) + '\n');
    publish();
  });
  ipcMain.on('harvey:set-speak', (_event, enabled: unknown) => {
    speak = enabled === true && speech.supported;
    if (!speak) speech.stop();
    publish();
  });
  ipcMain.on('harvey:set-conversation', (_event, enabled: unknown) => {
    conversation = enabled === true && listener.supported;
    publish();
  });
  ipcMain.on('harvey:set-open-at-login', (_event, enabled: unknown) => {
    if (!app.isPackaged || typeof enabled !== 'boolean') return;
    app.setLoginItemSettings({ openAtLogin: enabled });
    const settings = app.getLoginItemSettings();
    openAtLogin = settings.openAtLogin;
    if (settings.status === 'requires-approval') status = 'Allow Harvey in System Settings › General › Login Items.';
    else if (openAtLogin !== enabled) status = 'Could not change Open at login. Use System Settings › General › Login Items.';
    publish();
  });
  ipcMain.on('harvey:listen', toggleListening);
  ipcMain.on('harvey:confirm', (_event, answer: unknown) => {
    if (!confirmResolver) return;
    if (answer === 'all') {
      if (!pendingConfirm?.command) return;
      terminal.allowAllInChat();
      push('step', 'Commands allowed for the rest of this chat. Risky ones, and ones touching passwords or keys, still ask.');
    }
    confirmResolver(answer === true || answer === 'all');
  });
  ipcMain.on('harvey:hide', () => app.hide());
  ipcMain.on('harvey:quit', () => app.quit());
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
    socketPath: SOCKET_PATH,
    cancelConfirm: () => confirmResolver?.(false)
  }).then(() => app.exit(0), (error: unknown) => {
    console.error(error);
    app.exit(1);
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
