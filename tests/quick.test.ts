import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickCommand } from '../src/quick';

const installed = (name: string) => ['safari', 'music', 'google chrome'].includes(name.toLowerCase());

test('volume, mute and unmute phrasings run locally', () => {
  for (const text of ['Set the volume to 10', 'set volume to 10.', 'volume 10', 'Turn the volume to 10%', 'please set volume at 10 percent']) {
    assert.deepEqual(parseQuickCommand(text, installed), { kind: 'volume', level: 10 }, text);
  }
  assert.deepEqual(parseQuickCommand('Mute', installed), { kind: 'mute' });
  assert.deepEqual(parseQuickCommand('mute the sound!', installed), { kind: 'mute' });
  assert.deepEqual(parseQuickCommand('Unmute volume', installed), { kind: 'unmute' });
});

test('open runs locally only for installed apps', () => {
  assert.deepEqual(parseQuickCommand('Open Safari', installed), { kind: 'open', app: 'Safari' });
  assert.deepEqual(parseQuickCommand('launch the music', installed), { kind: 'open', app: 'music' });
  assert.deepEqual(parseQuickCommand('open Google Chrome', installed), { kind: 'open', app: 'Google Chrome' });
  for (const text of ['open amazon.com', 'open my Gmail drafts and send the one to Sam', 'open ../etc']) {
    assert.equal(parseQuickCommand(text, installed), null, text);
  }
});

test('anything else goes to the model', () => {
  for (const text of ['Find a quiet keyboard under $120', 'make it a bit louder', 'what is the volume?', 'set volume to loud']) {
    assert.equal(parseQuickCommand(text, installed), null, text);
  }
});
