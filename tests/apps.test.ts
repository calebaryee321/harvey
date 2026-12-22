import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarveyApps, formatAppSnapshot, helperRunner, type RunHelper } from '../src/apps';
import type { ConfirmRequest } from '../src/browser';

const SNAPSHOT = {
  app: 'JW Library',
  window: 'JW Library',
  elements: [
    { path: [0, 1], role: 'AXButton', label: 'Videos', enabled: true },
    { path: [0, 3, 0], role: 'AXButton', label: 'Play', enabled: true },
    { path: [0, 3, 1], role: 'AXButton', label: 'Delete', enabled: true },
    { path: [0, 3, 2], role: 'AXButton', label: 'Buy', enabled: false },
    { path: [0, 4], role: 'AXTextField', label: 'Search', value: 'psalms', enabled: true },
    { path: [0, 5], role: 'AXSecureTextField', label: 'Code', enabled: true },
    { path: [0, 6], role: 'AXTextField', label: 'Password', enabled: true }
  ],
  text: 'Featured Videos Morning Worship'
};

/** Stands in for native/apps.swift: records each JSON request and answers with canned stdout. */
function fakeHelper(answer: (request: Record<string, unknown>) => object | string = () => ({ done: true })) {
  const requests: Record<string, unknown>[] = [];
  const run: RunHelper = async raw => {
    const request = JSON.parse(raw) as Record<string, unknown>;
    requests.push(request);
    const reply = request.command === 'snapshot' ? SNAPSHOT : answer(request);
    return typeof reply === 'string' ? reply : JSON.stringify(reply) + '\n';
  };
  return { run, requests, actions: () => requests.filter(request => request.command !== 'snapshot') };
}

function setup(accept = true, answer?: Parameters<typeof fakeHelper>[0]) {
  const prompts: ConfirmRequest[] = [];
  const helper = fakeHelper(answer);
  const apps = new HarveyApps(async request => {
    prompts.push(request);
    return accept;
  }, helper.run);
  return { apps, prompts, ...helper };
}

const ref = (label: string) => 'a' + (SNAPSHOT.elements.findIndex(el => el.label === label) + 1);

test('routine snapshots keep controls and disabled state without field values or free text', async () => {
  const { apps, requests, prompts } = setup();
  const snapshot = await apps.snapshot('jw library');
  assert.deepEqual(requests, [{ command: 'snapshot', app: 'JW Library', includeText: false }]);
  assert.equal(prompts.length, 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /psalms|Featured/);
  assert.equal(snapshot.app, 'JW Library');
  assert.deepEqual(snapshot.elements.map(el => el.ref), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  assert.equal(formatAppSnapshot(snapshot), [
    'App: JW Library',
    'Window: JW Library',
    'Elements:',
    '- [a1] Button "Videos"',
    '- [a2] Button "Play"',
    '- [a3] Button "Delete"',
    '- [a4] Button "Buy" disabled',
    '- [a5] TextField "Search"',
    '- [a6] SecureTextField "Code"',
    '- [a7] TextField "Password"'
  ].join('\n'));
});

test('sharing app text is opt-in, bounded to the exact preview and never includes editable values', async () => {
  const prompts: ConfirmRequest[] = [];
  const apps = new HarveyApps(async request => {
    prompts.push(request);
    return prompts.length === 2;
  }, async () => JSON.stringify({
    ...SNAPSHOT, window: 'https://example.org/folder?private#fragment', text: 'Private text '.repeat(400)
  }));
  const denied = await apps.snapshot('JW Library', true);
  assert.equal(denied.text, '');
  assert.doesNotMatch(formatAppSnapshot(denied), /Private text|psalms|\?|#/);
  const allowed = await apps.snapshot('JW Library', true);
  assert.equal(prompts.length, 2);
  assert.ok(allowed.text.startsWith('Private text') && allowed.text.length <= 4000);
  assert.equal(allowed.text, prompts[1].sharePreview);
  assert.ok(formatAppSnapshot(allowed).endsWith(allowed.text));
  for (const prompt of prompts) {
    assert.match(prompt.message, /Grok Build/);
    assert.equal(prompt.voiceApproval, false);
    assert.equal(prompt.timeoutMs, 120_000);
    assert.doesNotMatch(JSON.stringify(prompt), /psalms|\?private|#fragment/);
  }
});

test('apps outside the allowlist are refused before the helper runs', async () => {
  const { apps, requests } = setup();
  for (const name of ['Safari', 'Mail', 'Terminal', 'System Settings', '']) {
    await assert.rejects(() => apps.snapshot(name), /only control JW Library, Music, Finder/, name);
  }
  assert.equal(requests.length, 0);
});

test('play and navigation presses run at once with the snapshot target', async () => {
  const { apps, prompts, actions } = setup();
  await apps.snapshot('JW Library');
  assert.equal(await apps.press(ref('Play')), 'Pressed Play in JW Library');
  assert.equal(await apps.press(ref('Videos')), 'Pressed Videos in JW Library');
  assert.equal(prompts.length, 0);
  assert.deepEqual(actions()[0], {
    command: 'press', app: 'JW Library', window: 'JW Library', path: [0, 3, 0], role: 'AXButton', label: 'Play'
  });
});

test('final actions go through the confirmation gate first', async () => {
  const declined = setup(false);
  await declined.apps.snapshot('JW Library');
  assert.equal(await declined.apps.press(ref('Delete')), 'Press cancelled by user: Delete');
  assert.equal(declined.actions().length, 0);
  assert.equal(declined.prompts.length, 1);
  assert.match(declined.prompts[0].message, /"Delete" in JW Library/);
  assert.equal(declined.prompts[0].voiceApproval, false);
  assert.equal(declined.prompts[0].place, 'JW Library');
  assert.equal(declined.prompts[0].context, 'Button “Delete”');
  assert.equal(declined.prompts[0].image, undefined);

  const accepted = setup(true);
  await accepted.apps.snapshot('JW Library');
  await accepted.apps.press(ref('Buy'));
  assert.equal(accepted.prompts[0].voiceApproval, false);
  assert.equal(accepted.actions().length, 1);
});

test('the confirmation card names the app, its window and the control', async () => {
  const prompts: ConfirmRequest[] = [];
  const finder = { app: 'Finder', window: 'Downloads', elements: [{ path: [0, 2], role: 'AXButton', label: 'Move to Trash', enabled: true }], text: '' };
  const apps = new HarveyApps(async request => {
    prompts.push(request);
    return false;
  }, async raw => JSON.stringify(JSON.parse(raw).command === 'snapshot' ? finder : { done: true }));
  await apps.snapshot('Finder');
  assert.equal(await apps.press('a1'), 'Press cancelled by user: Move to Trash');
  assert.deepEqual(prompts, [{
    message: 'Confirm pressing "Move to Trash" in Finder? This looks like a final action.',
    voiceApproval: false,
    place: 'Finder · Downloads',
    context: 'Button “Move to Trash”'
  }]);
});

test('typing sends the text, and password or secure fields are refused', async () => {
  const { apps, actions, prompts } = setup();
  await apps.snapshot('JW Library');
  assert.equal(await apps.type(ref('Search'), 'Psalm 23', true), 'Typed and submitted into Search in JW Library');
  assert.deepEqual(actions()[0], {
    command: 'type', app: 'JW Library', window: 'JW Library', path: [0, 4], role: 'AXTextField', label: 'Search',
    text: 'Psalm 23', submit: true
  });
  await assert.rejects(() => apps.type(ref('Code'), '1234'), /sensitive field \(Code\)/);
  await assert.rejects(() => apps.type(ref('Password'), 'secret'), /sensitive field \(Password\)/);
  assert.equal(actions().length, 1);
  assert.equal(prompts.length, 0);
});

test('Enter is click-only outside search and the native recheck receives the approved window and default button', async () => {
  const prompts: ConfirmRequest[] = [];
  const actions: Record<string, unknown>[] = [];
  const apps = new HarveyApps(async request => {
    prompts.push(request);
    return prompts.length === 2;
  }, async raw => {
    const request = JSON.parse(raw);
    if (request.command === 'snapshot') return JSON.stringify({
      ...SNAPSHOT, window: 'New message', defaultButton: 'Send',
      elements: [{ path: [2], role: 'AXTextArea', label: 'Message', enabled: true }]
    });
    actions.push(request);
    return JSON.stringify({ error: 'The app changed since the last app_snapshot.' });
  });
  await apps.snapshot('JW Library');
  assert.match(await apps.type('a1', 'Hello', true), /cancelled/);
  assert.equal(actions.length, 0);
  assert.equal(prompts[0].voiceApproval, false);
  assert.match(prompts[0].context ?? '', /Send/);
  assert.equal(prompts[0].place, 'JW Library · New message');
  await assert.rejects(() => apps.type('a1', 'Hello', true), /app changed/);
  assert.deepEqual(actions, [{ command: 'type', app: 'JW Library', window: 'New message', defaultButton: 'Send',
    path: [2], role: 'AXTextArea', label: 'Message', text: 'Hello', submit: true }]);
});

test('app_key sends only space or escape to an allowed app', async () => {
  const { apps, requests } = setup();
  assert.equal(await apps.key('jw library', 'space'), 'Sent space to JW Library');
  assert.equal(await apps.key('Music', 'escape'), 'Sent escape to Music');
  assert.deepEqual(requests, [
    { command: 'key', app: 'JW Library', key: 'space' },
    { command: 'key', app: 'Music', key: 'escape' }
  ]);
  await assert.rejects(() => apps.key('JW Library', 'return'), /only sends space or escape/);
  await assert.rejects(() => apps.key('Safari', 'space'), /only control JW Library, Music, Finder/);
  assert.equal(requests.length, 2);

  const focused = 'Space would press or type into the focused control. Use app_press or app_type with its ref instead.';
  const refusing = setup(true, () => ({ error: focused }));
  await assert.rejects(() => refusing.apps.key('Finder', 'space'), { message: focused });
});

test('stale and unknown refs ask for a new snapshot', async () => {
  const stale = 'The app changed since the last app_snapshot. Call app_snapshot again and use the new refs.';
  const { apps } = setup(true, () => ({ error: stale }));
  await assert.rejects(() => apps.press('a2'), /Unknown app ref: a2\. Call app_snapshot first/);
  await apps.snapshot('JW Library');
  await assert.rejects(() => apps.press(ref('Play')), new RegExp(stale.replace(/\./g, '\\.')));
  await assert.rejects(() => apps.press('a99'), /Unknown app ref: a99/);
});

test('helper errors reach the model with the fix', async () => {
  const permission = 'Harvey can\'t control apps yet: turn on Harvey (Electron when started with npm start) in System Settings › Privacy & Security › Accessibility, then try again.';
  const { apps } = setup(true, () => ({ error: permission }));
  await apps.snapshot('JW Library');
  await assert.rejects(() => apps.press(ref('Play')), { message: permission });

  const garbled = setup(true, () => 'not json');
  await garbled.apps.snapshot('JW Library');
  await assert.rejects(() => garbled.apps.press(ref('Play')), /unexpected output.*npm run build/);

  const missing = new HarveyApps(async () => true, helperRunner(join(tmpdir(), 'harvey-apps-missing')));
  await assert.rejects(() => missing.snapshot('Music'), /helper is missing.*npm run build/);
});
