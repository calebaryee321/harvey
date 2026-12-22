import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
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

test('execution and sharing the exact result require separate clicks with timeouts', async () => {
  const { terminal, prompts, reports } = setup();
  const result = await terminal.run('/bin/echo hello', 'Say hello');
  assert.equal(result, 'Exit code: 0\nstdout:\nhello');
  assert.deepEqual(prompts, [{
    message: 'Say hello',
    voiceApproval: false,
    command: { text: '/bin/echo hello', risky: false, credentials: false },
    timeoutMs: PERMISSION_TIMEOUT_MS
  }, {
    message: 'Share this command output with Grok Build?',
    voiceApproval: false,
    sharePreview: result,
    timeoutMs: PERMISSION_TIMEOUT_MS
  }]);
  assert.equal(PERMISSION_TIMEOUT_MS, 120_000);
  assert.deepEqual(reports, ['$ /bin/echo hello', result]);
});

test('automatic checks use system executables directly and return only the requested facts', async t => {
  const spawn = t.mock.method(childProcess, 'spawn');
  const { terminal, prompts, reports } = setup(false);
  const storage = await terminal.run('df -h /', 'Check storage');
  const battery = await terminal.run('pmset -g batt', 'Check battery');
  assert.match(storage, /^Storage: [\d.]+[KMGTPEBi]+ free of [\d.]+[KMGTPEBi]+\.$/);
  assert.match(battery, /^(?:Battery: (?:100|[1-9]?\d)%|Could not read battery level)\.$/);
  assert.deepEqual(spawn.mock.calls.map(call => call.arguments.slice(0, 2)), [
    ['/bin/df', ['-h', '/']],
    ['/usr/bin/pmset', ['-g', 'batt']]
  ]);
  assert.deepEqual(prompts, []);
  assert.deepEqual(reports, ['$ df -h /', storage, '$ pmset -g batt', battery]);
});

test('even the same read-only pipeline needs fresh approvals every time', async () => {
  const { terminal, prompts } = setup();
  const command = 'echo hello | tr a-z A-Z';
  const result = 'Exit code: 0\nstdout:\nHELLO';
  assert.equal(await terminal.run(command, 'Greet'), result);
  assert.equal(await terminal.run(command, 'Greet'), result);
  assert.deepEqual(prompts.map(prompt => prompt.command?.text ?? prompt.sharePreview), [command, result, command, result]);
});

test('credential warnings and exact command text survive denial', async () => {
  const { terminal, prompts, reports } = setup(false);
  const command = '  echo ~/.ssh/config\n';
  assert.equal(await terminal.run(command, 'Show a path'), DENIED);
  assert.deepEqual(prompts[0].command, { text: command, risky: false, credentials: true });
  assert.deepEqual(reports, []);
});

test('declining output sharing keeps stdout, stderr and status local', async () => {
  const reports: string[] = [];
  const terminal = new HarveyTerminal(async request => {
    if (request.command) return true;
    assert.equal(request.sharePreview, 'Exit code: 3\nstdout:\nlocal only\nstderr:\nprivate error');
    assert.equal(request.sharePreview, reports[1]);
    return false;
  }, text => reports.push(text));
  const result = await terminal.run('echo local only; echo private error >&2; exit 3', 'Test');
  assert.equal(result, 'The command ran. Its output was not shared with Grok Build.');
  assert.equal(reports[2], result);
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
  assert.match(await terminal.run('SUDO ls', 'List'), /^Not run: Harvey never runs sudo/);
  assert.deepEqual(prompts, []);
  assert.deepEqual(reports, []);
});

test('long output is cut at 8000 characters and says so', async () => {
  const { terminal, prompts } = setup();
  const result = await terminal.run('yes x | head -c 20000', 'Print a lot');
  assert.equal(prompts[1].sharePreview, result);
  assert.ok(result.startsWith('Exit code: 0\nstdout:\nx\nx\n'));
  assert.match(result, /\n\[Output truncated: showing the first 8000 of 20020 characters\.\]$/);
  assert.equal(result.indexOf('\n[Output truncated'), 8000);
});

test('output above the byte limit stays local even for multibyte characters', async () => {
  const { terminal, prompts } = setup();
  const result = await terminal.run('yes é | head -c 1200000', 'Test the output limit');
  assert.equal(result, 'Stopped: the command printed more than 1 MB.');
  assert.equal(prompts.length, 1);
});

test('a timed out command is killed without sharing partial output', async () => {
  const { terminal, prompts, reports } = setup(true, 300);
  const started = Date.now();
  const result = await terminal.run('echo partial; sleep 30; echo finished', 'Wait');
  assert.ok(Date.now() - started < 5000, 'returned after ' + (Date.now() - started) + ' ms');
  assert.equal(result, 'Stopped after 0.3 seconds: the command took too long.');
  assert.equal(reports[1], result + '\nstdout:\npartial');
  assert.equal(prompts.length, 1);
});

test('Stop invalidates execution approval before the command starts', async () => {
  const { terminal, reports } = setup();
  const pending = terminal.run('echo cancelled', 'Test');
  terminal.stop();
  assert.equal(await pending, 'Stopped by the user.');
  assert.deepEqual(reports, []);
  assert.equal(await terminal.run('echo next', 'Test'), 'Exit code: 0\nstdout:\nnext');
});

test('Stop invalidates a late share approval', async () => {
  const terminal = new HarveyTerminal(async request => {
    if (request.sharePreview) terminal.stop();
    return true;
  });
  assert.equal(await terminal.run('echo private', 'Test'), 'Stopped by the user.');
});

test('Stop kills a running command', async () => {
  const { terminal, prompts, reports } = setup();
  const started = Date.now();
  const pending = terminal.run('echo partial; sleep 30; echo finished', 'Wait');
  while (!reports.length) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 100));
  terminal.stop();
  assert.equal(await pending, 'Stopped by the user.');
  assert.equal(prompts.length, 1);
  assert.ok(Date.now() - started < 5000, 'returned after ' + (Date.now() - started) + ' ms');
});
