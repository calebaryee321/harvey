import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

test('command and full plain-text preview have distinct click decisions in the renderer', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 640 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    Object.assign(window, {
      harvey: {
        ready() {},
        onState: (update: (state: unknown) => void) => {
          window.addEventListener('state', event => update({ busy: true, pendingConfirm: (event as CustomEvent).detail }));
        },
        confirm: (id: string, answer: boolean) => { document.body.dataset.decision = JSON.stringify([id, answer]); }
      }
    });
  });
  await page.goto(pathToFileURL('ui/index.html').href);
  const show = (detail: object) => page.evaluate(value => window.dispatchEvent(new CustomEvent('state', { detail: value })), detail);
  const decision = () => page.locator('body').getAttribute('data-decision');
  await show({ id: 'run', command: { text: 'pwd' } });
  assert.equal(await page.locator('#confirm button').count(), 2);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.equal(await decision(), '["run",true]');
  const sharePreview = '<b>literal text</b>\n'.repeat(300) + 'last line';
  await show({ id: 'output', sharePreview });
  assert.match(await page.locator('#confirm-heading').innerText(), /Grok Build/);
  const preview = page.locator('#confirm-preview');
  assert.equal(await preview.textContent(), sharePreview);
  assert.equal(await preview.evaluate(el => el.childElementCount === 0 && el.scrollHeight > el.clientHeight), true);
  await page.locator('#confirm-yes').evaluate(el => (el as HTMLButtonElement).click());
  assert.equal(await decision(), '["run",true]', 'scripted clicks are ignored');
  await page.getByRole('button', { name: 'Decline' }).click();
  assert.equal(await decision(), '["output",false]');
  await show({ id: 'snapshot', sharePreview: 'Some text' });
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  assert.equal(await decision(), '["snapshot",true]');
});
