import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import {
  HarveyBrowser,
  clickQuestion,
  formatSnapshot,
  oneAtATime,
  summarizeTarget,
  type ConfirmRequest,
  type TargetFacts
} from '../src/browser';

test('confirmations asked in parallel show one at a time and each gets its own answer', async () => {
  const shown: string[] = [];
  const answers: ((accepted: boolean) => void)[] = [];
  const ask = oneAtATime(request => {
    shown.push(request.message);
    return new Promise(resolve => answers.push(resolve));
  });
  const first = ask({ message: 'first', voiceApproval: false });
  const second = ask({ message: 'second', voiceApproval: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(shown, ['first']);
  answers[0](true);
  assert.equal(await first, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(shown, ['first', 'second']);
  answers[1](false);
  assert.equal(await second, false);
});

async function serveFixtures(): Promise<{ base: string; close: () => Promise<void> }> {
  const root = join(process.cwd(), 'tests', 'fixtures');
  const server: Server = createServer((req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\//, '') || 'shop.html';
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
  confirm: (request: ConfirmRequest, browser: HarveyBrowser) => Promise<boolean>,
  body: (browser: HarveyBrowser, base: string) => Promise<void>
): Promise<void> {
  const fixtures = await serveFixtures();
  const dir = mkdtempSync(join(tmpdir(), 'harvey-browser-'));
  const browser: HarveyBrowser = new HarveyBrowser({
    userDataDir: dir,
    headless: true,
    confirm: request => confirm(request, browser)
  });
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

    assert.equal(await pageOf(browser).textContent('#status'), 'idle');
  });
});

test('Send message confirmation requires a click', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return true; }, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const snap = await browser.snapshot();
    const send = snap.elements.find(el => /Send message/i.test(el.name));
    assert.ok(send);
    assert.match(await browser.click(send!.ref), /Clicked Send message/i);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].voiceApproval, false);
    assert.equal(await pageOf(browser).textContent('#status'), 'sent');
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

const pageOf = (browser: HarveyBrowser): Page => browser['page']!;

test('routine snapshots, open and click results omit URL parameters, field values and page text', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return prompts.length === 2; }, async (browser, base) => {
    const url = base + 'shop.html';
    assert.equal(await browser.open(url + '?draft=private#secret'), 'Opened ' + url);
    await pageOf(browser).setContent(`
      <p>Message contents</p>
      <input type="hidden" name="hiddenName" value="hiddenValue">
      <label>Subject<input value="draftValue"></label>
      <input aria-label="Password" type="password" value="passwordValue">
      <textarea>textareaValue</textarea><select><option>optionValue</option></select>
      <div contenteditable="true"><a href="#">editorValue</a></div>
      <button hidden>hiddenButton</button><span aria-hidden="true">hiddenSpan</span>
      <a href="#">https://example.org/path?private#secret</a>
      <p>${'x'.repeat(5000)}</p>`);
    const snap = await browser.snapshot();
    const privateValues = /hidden|Value|private|secret/i;
    assert.equal(snap.url, url);
    assert.equal(snap.text, '');
    assert.doesNotMatch(JSON.stringify(snap), privateValues);
    assert.doesNotMatch(formatSnapshot(snap), /Message contents/);
    assert.equal(prompts.length, 0);
    const subject = snap.elements.find(el => el.name === 'Subject')!;
    assert.equal(await browser.click(subject.ref), 'Clicked Subject');
    const denied = await browser.snapshot(true);
    assert.equal(denied.text, '');
    const allowed = await browser.snapshot(true);
    assert.equal(allowed.text, prompts[1].sharePreview);
    assert.ok(allowed.text.startsWith('Message contents') && allowed.text.length <= 4000);
    assert.ok(formatSnapshot(allowed).endsWith(allowed.text));
    assert.equal(prompts.length, 2);
    for (const prompt of prompts) {
      assert.equal(prompt.voiceApproval, false);
      assert.equal(prompt.timeoutMs, 120_000);
      assert.match(prompt.message, /Grok Build/);
      assert.doesNotMatch(JSON.stringify(prompt), privateValues);
    }
  });
});

test('Enter and implicit submit buttons require clicks except for ordinary search', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return false; }, async (browser, base) => {
    await browser.open(base);
    const page = pageOf(browser);
    await page.setContent(`
      <form onsubmit="return false"><input type="search" name="q"><button>Search</button></form>
      <form id="compose" onsubmit="return false"><input name="to" value="old@example.com"><button>Continue</button></form>
      <input type="submit" form="compose" value="Send">
      <button aria-label="Next">Delete</button>`);
    const snap = await browser.snapshot();
    const ref = (name: string) => snap.elements.find(el => el.name === name)!.ref;
    assert.match(await browser.type(ref('q'), 'weather', true), /submitted/);
    assert.match(await browser.click(ref('Search')), /Clicked/);
    assert.equal(prompts.length, 0);
    assert.match(await browser.type(ref('to'), 'new@example.com', true), /cancelled/);
    assert.match(prompts[0].message, /new@example\.com/);
    assert.equal(await page.inputValue('[name=to]'), 'old@example.com');
    for (const button of ['Continue', 'Send', 'Next']) assert.match(await browser.click(ref(button)), /cancelled/);
    assert.equal(prompts.length, 4);
    assert.ok(prompts.every(prompt => prompt.voiceApproval === false));
  });
});

test('approval is cancelled for changed recipients, replaced nodes, changed labels or navigation', async () => {
  const mutations = [
    () => { document.querySelector<HTMLInputElement>('[name=cc]')!.value = 'changed@example.org'; },
    () => { document.querySelector('[email]')!.setAttribute('email', 'other@example.org'); },
    () => { const button = document.querySelector('#send')!; button.replaceWith(button.cloneNode(true)); },
    () => { document.querySelector('#send')!.setAttribute('aria-label', 'Delete'); },
    () => { history.pushState({}, '', '?other'); }
  ];
  await withBrowser(async (_request, browser) => {
    await pageOf(browser).evaluate(mutations.shift()!);
    return true;
  }, async (browser, base) => {
    while (mutations.length) {
      await browser.open(base + 'compose.html');
      const send = (await browser.snapshot()).elements.find(el => el.name.startsWith('Send'))!;
      assert.match(await browser.click(send.ref), /cancelled/);
      assert.equal(await pageOf(browser).textContent('#status'), 'idle');
    }
  });
});

test('a changed recipient cancels a standalone Send or Enter, including changes triggered by typing', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async (request, browser) => {
    prompts.push(request);
    if (prompts.length === 1) await pageOf(browser).fill('[name=to]', 'other@example.org');
    return true;
  }, async (browser, base) => {
    await browser.open(base);
    const page = pageOf(browser);
    await page.setContent(`
      <input name="to" value="first@example.org">
      <input name="message" oninput="document.querySelector('[name=to]').value='third@example.org'"
        onkeydown="if (event.key === 'Enter') document.title='submitted'">
      <button onclick="document.title='sent'">Send</button>`);
    const snap = await browser.snapshot();
    const ref = (name: string) => snap.elements.find(el => el.name === name)!.ref;
    assert.match(await browser.click(ref('Send')), /cancelled/);
    assert.match(prompts[0].message, /first@example\.org/);
    assert.match(await browser.type(ref('message'), 'Hello', true), /cancelled/);
    assert.match(prompts[1].message, /other@example\.org/);
    assert.equal(await page.title(), '');
  });
});

/** Width and height from a PNG data URL's header. */
function pngSize(dataUrl: string): { width: number; height: number } {
  const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

const facts = (fields: Partial<TargetFacts>): TargetFacts => ({
  url: 'https://mail.google.com/mail/u/0/#inbox?compose=new',
  title: 'Inbox (3) - Gmail',
  text: '',
  fields: [],
  chips: [],
  ...fields
});

test('recipients come from chips and To, Cc and Bcc fields, once each, in order', () => {
  const summary = summarizeTarget(facts({
    chips: ['abcdxx@example.com', 'ABCDXX@example.com', '1234567890'],
    fields: [
      { name: 'to', value: 'Friend <friend@example.org>, abcdxx@example.com' },
      { label: 'Cc', value: 'boss@example.com' },
      { name: 'subjectbox', placeholder: 'Subject', value: 'notes@example.com' }
    ]
  }));
  assert.equal(summary.recipients, 'abcdxx@example.com, friend@example.org and boss@example.com');
  assert.equal(summary.host, 'mail.google.com');
  assert.equal(summary.place, 'mail.google.com · Inbox (3) - Gmail');
});

test('sensitive fields and long numbers never reach the card', () => {
  const summary = summarizeTarget(facts({
    text: 'Pay with card\n  4111 1111 1111 1111\nSSN 123-45-6789\n\nTotal $20.00',
    fields: [
      { name: 'to', type: 'password', value: 'secret@example.com' },
      { label: 'Recipient card number', autocomplete: 'cc-number', value: 'card@example.com' }
    ]
  }));
  assert.equal(summary.recipients, '');
  assert.equal(summary.context, 'Pay with card · ••• · SSN ••• · Total $20.00');
});

test('long places, context and recipient lists are capped', () => {
  const summary = summarizeTarget(facts({
    title: 'Title '.repeat(40),
    text: 'word '.repeat(100),
    chips: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com']
  }));
  assert.equal(summary.recipients, 'a@example.com, b@example.com, c@example.com and 2 more');
  assert.ok(summary.place.length <= 90 && summary.place.endsWith('…'), summary.place);
  assert.ok(summary.context.length <= 200 && summary.context.endsWith('…'), summary.context);
});

test('a plain Send names who the email goes to; other final actions say where', () => {
  const compose = summarizeTarget(facts({ chips: ['abcdxx@example.com'] }));
  assert.equal(clickQuestion('Send \u202a(⌘Enter)\u202c', compose), 'Send this email to abcdxx@example.com?');
  assert.equal(
    clickQuestion('Send $20', compose),
    'Confirm click on "Send $20" to abcdxx@example.com on mail.google.com? This looks like a final action.'
  );
  assert.equal(clickQuestion('Delete', compose), 'Confirm click on "Delete" on mail.google.com? This looks like a final action.');
  const shop = summarizeTarget(facts({ url: 'https://www.amazon.com/checkout', title: 'Checkout' }));
  assert.equal(clickQuestion('Place your order', shop), 'Confirm click on "Place your order" on amazon.com? This looks like a final action.');
});

test('a final click is outlined in view and pictured, the card names the recipients, and the outline goes after', async () => {
  const prompts: ConfirmRequest[] = [];
  const during: { marked: boolean; outline: string; inView: boolean }[] = [];
  await withBrowser(async (request, browser) => {
    prompts.push(request);
    during.push(await pageOf(browser).locator('#send').evaluate(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        marked: el.hasAttribute('harvey-target'),
        outline: style.outlineStyle + ' ' + style.outlineColor,
        inView: rect.top >= 0 && rect.bottom <= innerHeight
      };
    }));
    return true;
  }, async (browser, base) => {
    await browser.open(base + 'compose.html');
    const send = (await browser.snapshot()).elements.find(el => el.name === 'Send (⌘Enter)');
    assert.ok(send);
    assert.match(await browser.click(send!.ref), /Clicked Send/);

    assert.equal(prompts.length, 1);
    const [request] = prompts;
    assert.equal(request.message, 'Send this email to abcdxx@example.com and boss@example.com?');
    assert.equal(request.voiceApproval, false);
    assert.equal(request.place, new URL(base).host + ' · Running late - Harvey Mail Fixture');
    assert.match(request.context ?? '', /^New Message · To · abcdxx@example\.com · .*Hi, I'll be 10 minutes late\./);
    const size = pngSize(request.image ?? '');
    assert.ok(size.width > 40 && size.width <= 480 && size.height > 32 && size.height <= 200, JSON.stringify(size));
    assert.deepEqual(during, [{ marked: true, outline: 'solid rgb(255, 179, 64)', inView: true }]);

    const after = await pageOf(browser).locator('#send').evaluate(el => ({
      marked: el.hasAttribute('harvey-target'),
      outline: el.style.outline,
      shadow: el.style.boxShadow
    }));
    assert.deepEqual(after, { marked: false, outline: '', shadow: 'rgb(0, 0, 0) 0px 1px 2px' });
    assert.equal(await pageOf(browser).textContent('#status'), 'sent');
  });
});

test('Stop removes the outline while the card is still open', async () => {
  const marked: boolean[] = [];
  const isMarked = (browser: HarveyBrowser) => pageOf(browser).locator('[harvey-target]').count().then(count => count > 0);
  await withBrowser(async (_request, browser) => {
    marked.push(await isMarked(browser));
    await browser.clearTarget();
    marked.push(await isMarked(browser));
    return false;
  }, async (browser, base) => {
    await browser.open(base + 'shop.html');
    const order = (await browser.snapshot()).elements.find(el => /Place your order/i.test(el.name));
    assert.match(await browser.click(order!.ref), /cancelled/i);
    assert.deepEqual(marked, [true, false]);
  });
});

test('a sensitive form submit shows the form but none of its values', async () => {
  const prompts: ConfirmRequest[] = [];
  await withBrowser(async request => { prompts.push(request); return false; }, async (browser, base) => {
    await browser.open(base + 'form.html');
    await pageOf(browser).fill('#card', '4111 1111 1111 1111');
    await pageOf(browser).fill('#cvv', '123');
    await pageOf(browser).fill('#password', 'hunter2');
    const email = (await browser.snapshot()).elements.find(el => el.type === 'email');
    assert.match(await browser.type(email!.ref, 'me@example.com', true), /cancelled/i);
    const [request] = prompts;
    assert.equal(request.place, new URL(base).host + ' · Harvey Form Fixture');
    assert.match(request.context ?? '', /Card.*Password.*Submit payment/);
    assert.doesNotMatch(JSON.stringify({ ...request, image: undefined }), /4111|hunter2|"123"|me@example/);
    assert.ok(pngSize(request.image ?? '').width > 0);
  });
});

test('browser_open rejects non-http URLs', async () => {
  await withBrowser(async () => true, async browser => {
    await assert.rejects(() => browser.open('file:///etc/passwd'), /http and https/i);
    await assert.rejects(() => browser.open('javascript:alert(1)'), /http and https|Invalid URL/i);
  });
});
