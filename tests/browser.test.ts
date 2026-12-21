import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarveyBrowser, type ConfirmRequest } from '../src/browser';

async function serveFixtures(): Promise<{ base: string; close: () => Promise<void> }> {
  const root = join(process.cwd(), 'tests', 'fixtures');
  const server: Server = createServer((req, res) => {
    const name = (req.url ?? '/').replace(/^\//, '') || 'shop.html';
    try {
      const body = readFileSync(join(root, name));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('missing');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind fixture server.');
  return {
    base: 'http://127.0.0.1:' + address.port + '/',
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

async function withBrowser(
  confirm: (request: ConfirmRequest) => Promise<boolean>,
  body: (browser: HarveyBrowser, base: string) => Promise<void>
): Promise<void> {
  const fixtures = await serveFixtures();
  const dir = mkdtempSync(join(tmpdir(), 'harvey-browser-'));
  const browser = new HarveyBrowser({ userDataDir: dir, headless: true, confirm });
  try {
    await body(browser, fixtures.base);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
    await fixtures.close();
  }
}

test('snapshot lists interactive elements with refs', async () => {
  await withBrowser(async () => true, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const snap = await browser.snapshot();
    assert.match(snap.title, /Harvey Shop Fixture/);
    assert.ok(snap.elements.length >= 4);
    const labels = snap.elements.map(el => el.name);
    assert.ok(labels.some(name => /Add to Cart/i.test(name)));
    assert.ok(labels.some(name => /Place your order/i.test(name)));
    assert.ok(snap.elements.every(el => /^e\d+$/.test(el.ref)));
  });
});

test('Add to Cart clicks without confirmation', async () => {
  let asked = 0;
  await withBrowser(async () => { asked++; return true; }, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const snap = await browser.snapshot();
    const add = snap.elements.find(el => /Add to Cart/i.test(el.name));
    assert.ok(add);
    const result = await browser.click(add!.ref);
    assert.match(result, /Clicked Add to Cart/i);
    assert.equal(asked, 0);
  });
});

test('Place your order waits for confirmation, needs a click, and skips when declined', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return false; }, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const snap = await browser.snapshot();
    const order = snap.elements.find(el => /Place your order/i.test(el.name));
    assert.ok(order);
    const result = await browser.click(order!.ref);
    assert.match(result, /cancelled/i);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].message, /Place your order/i);
    assert.equal(prompts[0].voiceApproval, false);

    const after = await browser.snapshot();
    assert.match(after.text, /idle/);
  });
});

test('Send message confirmation may be approved by voice', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return true; }, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const snap = await browser.snapshot();
    const send = snap.elements.find(el => /Send message/i.test(el.name));
    assert.ok(send);
    assert.match(await browser.click(send!.ref), /Clicked Send message/i);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].voiceApproval, true);
    assert.match((await browser.snapshot()).text, /sent/);
  });
});

test('submitting a form with card fields needs a click', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return false; }, async (browser, base) => {
    await browser.open(base + 'form.html');
    const snap = await browser.snapshot();
    const email = snap.elements.find(el => el.type === 'email');
    assert.ok(email);
    assert.match(await browser.type(email!.ref, 'me@example.com', true), /cancelled/i);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].voiceApproval, false);
  });
});

test('typing into card or password fields is refused', async () => {
  await withBrowser(async () => true, async (browser, base) => {
    await browser.open(base + 'form.html');
    const snap = await browser.snapshot();
    const card = snap.elements.find(el => /card/i.test(el.name) || el.ref === 'e1');
    const password = snap.elements.find(el => el.type === 'password');
    assert.ok(card, 'expected a card field in snapshot');
    assert.ok(password, 'expected a password field in snapshot');

    await assert.rejects(() => browser.type(card!.ref, '4111111111111111'), /sensitive field/i);
    await assert.rejects(() => browser.type(password!.ref, 'secret'), /sensitive field/i);
  });
});

test('browser_open rejects non-http URLs', async () => {
  await withBrowser(async () => true, async browser => {
    await assert.rejects(() => browser.open('file:///etc/passwd'), /http and https/i);
    await assert.rejects(() => browser.open('javascript:alert(1)'), /http and https|Invalid URL/i);
  });
});
