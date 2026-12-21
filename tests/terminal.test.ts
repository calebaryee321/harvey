import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfirmRequest } from '../src/browser';
import { DENIED, HarveyTerminal, PERMISSION_TIMEOUT_MS } from '../src/terminal';

function setup(accept = true, timeoutMs?: number) {
  const prompts: ConfirmRequest[] = [];
  const reports: string[] = [];
  const terminal = new HarveyTerminal(async request => {
    prompts.push(request);
    return accept;
  }, text => reports.push(text), timeoutMs);
  return { terminal, prompts, reports };
}

test('a denied command never runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harvey-terminal-'));
  const marker = join(dir, 'ran');
  try {
    const { terminal, prompts, reports } = setup(false);
    assert.equal(await terminal.run('touch ' + marker, 'Make a marker file'), DENIED);
    assert.equal(await terminal.run('rm -rf ' + dir, 'Delete the folder'), DENIED);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(dir), true);
    assert.deepEqual(prompts.map(prompt => prompt.command), [
      { text: 'touch ' + marker, risky: false, credentials: false },
      { text: 'rm -rf ' + dir, risky: true, credentials: false }
    ]);
    assert.deepEqual(reports, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an allowed command runs once, after the user sees the exact text and reason', async () => {
  const { terminal, prompts, reports } = setup();
  const result = await terminal.run('/bin/echo hello', 'Say hello');
  assert.equal(result, 'Exit code: 0\nstdout:\nhello');
  assert.deepEqual(prompts, [{
    message: 'Say hello',
    voiceApproval: false,
    command: { text: '/bin/echo hello', risky: false, credentials: false },
    timeoutMs: PERMISSION_TIMEOUT_MS
  }]);
  assert.equal(PERMISSION_TIMEOUT_MS, 120_000);
  assert.deepEqual(reports, ['$ /bin/echo hello', result]);
});

test('read-only commands run without asking and still show on the card', async () => {
  const { terminal, prompts, reports } = setup(false);
  const result = await terminal.run('echo hello | tr a-z A-Z', 'Say hello');
  assert.equal(result, 'Exit code: 0\nstdout:\nHELLO');
  assert.deepEqual(prompts, []);
  assert.deepEqual(reports, ['$ echo hello | tr a-z A-Z', result]);
});

test('Allow all skips the card until New chat; risky and credential commands still ask', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harvey-terminal-'));
  try {
    const { terminal, prompts } = setup(false);
    terminal.allowAllInChat();
    assert.equal(await terminal.run('/bin/echo hi', 'Greet'), 'Exit code: 0\nstdout:\nhi');
    assert.equal(await terminal.run('rm -rf ' + dir, 'Delete the folder'), DENIED);
    assert.equal(await terminal.run('/bin/echo ~/.ssh/config', 'Show a key path'), DENIED);
    assert.match(await terminal.run('sudo ls', 'List as root'), /^Not run: Harvey never runs sudo/);
    terminal.newChat();
    assert.equal(await terminal.run('/bin/echo hi', 'Greet'), DENIED);
    assert.equal(existsSync(dir), true);
    assert.deepEqual(prompts.map(prompt => prompt.command), [
      { text: 'rm -rf ' + dir, risky: true, credentials: false },
      { text: '/bin/echo ~/.ssh/config', risky: false, credentials: true },
      { text: '/bin/echo hi', risky: false, credentials: false }
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('commands start in the home folder and report the exit code and stderr', async () => {
  const { terminal } = setup();
  assert.equal(await terminal.run('pwd; echo oops >&2; exit 3', 'Test'), 'Exit code: 3\nstdout:\n' + homedir() + '\nstderr:\noops');
});

test('sudo is refused without asking', async () => {
  const { terminal, prompts, reports } = setup();
  const result = await terminal.run('sudo rm -rf /tmp/nothing', 'Clean up');
  assert.match(result, /^Not run: Harvey never runs sudo/);
  assert.match(result, /run it in Terminal themselves: sudo rm -rf \/tmp\/nothing$/);
  assert.deepEqual(prompts, []);
  assert.deepEqual(reports, []);
});

test('long output is cut at 8000 characters and says so', async () => {
  const { terminal } = setup();
  const result = await terminal.run('yes x | head -c 20000', 'Print a lot');
  assert.ok(result.startsWith('Exit code: 0\nstdout:\nx\nx\n'));
  assert.match(result, /\n\[Output truncated: showing the first 8000 of 20020 characters\.\]$/);
  assert.equal(result.indexOf('\n[Output truncated'), 8000);
});

test('a command that runs too long is killed, including the rest of its script', async () => {
  const { terminal } = setup(true, 300);
  const started = Date.now();
  const result = await terminal.run('sleep 30; echo finished', 'Wait');
  assert.ok(Date.now() - started < 5000, 'returned after ' + (Date.now() - started) + ' ms');
  assert.equal(result, 'Stopped after 0.3 seconds: the command took too long.\n(no output)');
});

test('Stop kills a running command', async () => {
  const { terminal, reports } = setup();
  const started = Date.now();
  const pending = terminal.run('sleep 30; echo finished', 'Wait');
  while (!reports.length) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 100));
  terminal.stop();
  assert.equal(await pending, 'Stopped by the user.\n(no output)');
  assert.ok(Date.now() - started < 5000, 'returned after ' + (Date.now() - started) + ' ms');
});
