// Browser walkthrough against astro preview + wrangler dev + mock provider.
// Usage: node tests/e2e/walkthrough.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // pre-installed globally
const out = process.argv[2] || '.';
const URL = 'http://localhost:4321/jobstead-web/';
const b = await chromium.launch();
const errors = [];
async function run(name, opts) {
  const ctx = await b.newContext({ ...opts, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await p.route('https://fonts.**', (r) => r.abort());
  await p.goto(URL);
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${out}/${name}-home.png`, fullPage: true });
  await p.getByRole('link', { name: /Try Jobstead now/ }).click();
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${out}/${name}-chat-empty.png` });
  await p.locator('#composer-input').fill('Should I apply? Senior Product Designer at Northwind Health.');
  await p.keyboard.press('Control+Enter');
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${out}/${name}-consent.png` });
  await p.getByLabel('I understand and agree to this processing.').check();
  await p.getByRole('button', { name: 'Agree and continue' }).click();
  await p.waitForTimeout(1500);
  await p.locator('#composer-input').fill('Yes, tailor my resume.');
  await p.getByRole('button', { name: /^Send/ }).click();
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${out}/${name}-conversation.png` });
  await p.getByRole('button', { name: 'I applied' }).click();
  await p.waitForTimeout(500);
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Download my file' }).first().click();
  const d = await dl;
  console.log(name, 'downloaded', d.suggestedFilename());
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${out}/${name}-downloaded.png` });
  await p.getByRole('button', { name: /Close preview/ }).click();
  await p.locator('#composer-input').fill('One more question');
  await p.getByRole('button', { name: /^Send/ }).click();
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${out}/${name}-limit.png` });
  await p.getByRole('button', { name: 'Menu' }).click();
  await p.waitForTimeout(200);
  await p.screenshot({ path: `${out}/${name}-menu.png` });
  await ctx.close();
}
await run('desk', { viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
await run('phone', { viewport: { width: 390, height: 820 }, colorScheme: 'dark', isMobile: true, hasTouch: true });
console.log(errors.length ? errors.join('\n') : 'no page errors');
await b.close();
