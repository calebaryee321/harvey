import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openApp, setVolume, unmute } from './mac';

/** A simple Mac command Harvey runs directly, without a Grok Build turn. */
export type QuickCommand =
  | { readonly kind: 'volume'; readonly level: number }
  | { readonly kind: 'mute' }
  | { readonly kind: 'unmute' }
  | { readonly kind: 'open'; readonly app: string };

const APP_FOLDERS = ['/Applications', '/System/Applications', '/System/Applications/Utilities', join(homedir(), 'Applications')];
const VOLUME = /^(?:(?:set|turn|change|put)\s+(?:the\s+)?)?volume\s+(?:(?:to|at)\s+)?(\d{1,3})\s*(?:%|percent)?$/i;
const MUTE = /^(un)?mute(?:\s+(?:the\s+)?(?:volume|sound|audio))?$/i;
const OPEN = /^(?:open|launch|start)\s+(?:the\s+|my\s+)?([a-z0-9][a-z0-9 .&'+-]{0,40})$/i;

export function isInstalledApp(name: string): boolean {
  return APP_FOLDERS.some(folder => existsSync(join(folder, name + '.app')));
}

/** Returns null for anything that needs the model, including apps that are not installed. */
export function parseQuickCommand(text: string, appExists: (name: string) => boolean = isInstalledApp): QuickCommand | null {
  const command = text.trim().replace(/[.!]+$/, '').replace(/^please\s+|\s+please$/gi, '');
  const volume = VOLUME.exec(command);
  if (volume) return { kind: 'volume', level: Number(volume[1]) };
  const mute = MUTE.exec(command);
  if (mute) return { kind: mute[1] ? 'unmute' : 'mute' };
  const open = OPEN.exec(command);
  if (open && appExists(open[1].trim())) return { kind: 'open', app: open[1].trim() };
  return null;
}

export function runQuickCommand(command: QuickCommand): Promise<string> {
  switch (command.kind) {
    case 'volume': return setVolume(command.level);
    case 'mute': return setVolume('mute');
    case 'unmute': return unmute();
    case 'open': return openApp(command.app);
  }
}
