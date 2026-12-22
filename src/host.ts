import { isUtf8 } from 'node:buffer';
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UI_URL = pathToFileURL(join(__dirname, '..', '..', 'ui', 'index.html')).href;

interface Contents {
  isDestroyed(): boolean;
  getURL(): string;
  readonly mainFrame: { readonly url: string };
}

export function trustedDocument(contents: Contents | undefined): contents is Contents {
  return !!contents && !contents.isDestroyed() && contents.getURL() === UI_URL && contents.mainFrame.url === UI_URL;
}

export function trustedSender(contents: Contents | undefined, event: { sender: Contents; senderFrame: Contents['mainFrame'] | null }): boolean {
  return trustedDocument(contents) && event.sender === contents && event.senderFrame === contents.mainFrame;
}

export const SIRI_MAX_BYTES = 16 * 1024;
export const SIRI_TIMEOUT_MS = 5_000;

/** One UTF-8 prompt per connection, never an answer to a confirmation. */
export function startSiri(path: string, prompt: (text: string) => void, report: (message: string) => void): Server {
  let ready = false;
  const server = createServer(socket => {
    socket.on('error', () => {
      socket.destroy();
      report('Siri connection failed. Try the shortcut again.');
    });
    if (!ready) return socket.destroy();
    const chunks: Buffer[] = [];
    let bytes = 0;
    const timer = setTimeout(() => socket.destroy(), SIRI_TIMEOUT_MS);
    socket.once('close', () => clearTimeout(timer));
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > SIRI_MAX_BYTES) socket.destroy();
      else chunks.push(chunk);
    });
    socket.once('end', () => {
      if (socket.destroyed || !server.listening) return;
      const body = Buffer.concat(chunks);
      if (!isUtf8(body)) return;
      const text = body.toString().trim();
      if (text) prompt(text);
    });
  });
  const failed = (error: NodeJS.ErrnoException) => {
    ready = false;
    if (server.listening) server.close();
    report(`Siri socket unavailable (${error.code ?? 'unknown error'}). Check Harvey’s Application Support folder and restart Harvey.`);
  };
  server.on('error', failed);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (existing?.isSocket()) unlinkSync(path);
    server.listen(path, () => {
      try {
        chmodSync(path, 0o600);
        ready = true;
      } catch (error) {
        failed(error as NodeJS.ErrnoException);
      }
    });
  } catch (error) {
    failed(error as NodeJS.ErrnoException);
  }
  return server;
}
