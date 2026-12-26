'use strict';
// Drives the real page in Chromium. Needs Playwright: npm install --no-save playwright
const { describe, before, after, test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function open(t, url = PAGE) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  await page.goto(url);
  return page;
}

async function bugs(page, wait = 1500) {
  await page.waitForFunction(() => /Running/.test(document.querySelector('#status').textContent));
  await page.waitForTimeout(wait);
  return page.$$eval('.issue', (rows) => rows.map((r) => r.textContent));
}

async function runCode(page, js) {
  await page.click('[data-tab=js]');
  await page.fill('textarea', js);
  await page.click('#run');
  return bugs(page);
}

async function ask(page, code) {
  await page.click('[data-panel=console]');
  await page.click('#clear');
  await page.fill('#prompt', code);
  await page.press('#prompt', 'Enter');
  return page.locator('.line.result, .line.error').first().textContent();
}

const has = (list, re) => assert.ok(list.some((t) => re.test(t)), `expected ${re} in:\n${list.join('\n')}`);

// Each test has its own browser context. Keep the number low: they all render on the CPU.
describe('playground', { concurrency: 3 }, () => {

for (const id of ['triangle', 'cube', 'texture', 'mouse']) {
  test(`example "${id}" runs with no findings`, async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', id);
    assert.deepEqual(await bugs(page), []);
  });
}

test('bug 1: undefined constant, wrong attribute name, missing program', async (t) => {
  const page = await open(t);
  await page.selectOption('#examples', 'bug-typos');
  const found = await bugs(page);
  has(found, /ARRAY_BUFER does not exist.*line 13.*ARRAY_BUFFER/);
  has(found, /Argument 1 of gl.bufferData is undefined.*line 13/);
  has(found, /Attribute "aColour" not found/);
  has(found, /Draw call without a program/);
});

test('bug 2: shader errors point to the shader line', async (t) => {
  const page = await open(t);
  await page.selectOption('#examples', 'bug-shader');
  const found = await bugs(page);
  has(found, /Input "vColor" has no matching.*Fragment shader, line 3/);
  has(found, /brightnes.*undeclared identifier.*Fragment shader, line 8/);
  has(found, /Write 1\.0 instead of 1/);
  assert.ok(!found.some((f) => /INVALID_/.test(f)), 'follow-on GL errors should be hidden');
});

test('bug 3: incomplete texture and unset uniform', async (t) => {
  const page = await open(t);
  await page.selectOption('#examples', 'bug-texture');
  const found = await bugs(page);
  has(found, /"uImage" is incomplete/);
  has(found, /"uBrightness" is never set/);
  has(found, /single flat color/);
});

test('GL errors, plain arrays, NaN and exceptions are located', async (t) => {
  const page = await open(t);
  const found = await runCode(page, [
    'gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(3), gl.STATIC_DRAW);',
    'gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());',
    'gl.bufferData(gl.ARRAY_BUFFER, [1, 2, 3], gl.STATIC_DRAW);',
    'gl.clearColor(0 / 0, 0, 0, 1);',
    'missingFunction();',
  ].join('\n'));
  has(found, /INVALID_OPERATION in gl.bufferData.*line 1/);
  has(found, /Plain array.*line 3/);
  has(found, /NaN.*line 4/);
  has(found, /missingFunction is not defined.*line 5/);
});

test('syntax errors are located', async (t) => {
  const page = await open(t);
  has(await runCode(page, 'let a = 1;\nlet b = ;'), /SyntaxError.*line 2/);
});

test('the program still sees its own GL errors', async (t) => {
  const page = await open(t);
  await runCode(page, 'gl.enable(12345); gl.enable(12345); console.log("code", gl.getError(), gl.getError());');
  assert.match(await page.textContent('#output'), /code 1280 0/);
});

test('console reaches top-level variables and shows errors', async (t) => {
  const page = await open(t);
  await runCode(page, 'const secret = { a: [1, 2] };');
  assert.equal(await ask(page, 'secret'), '{ a: [1, 2] }');
  assert.match(await ask(page, 'gl.getParameter(gl.VERSION)'), /WebGL 2/);
  assert.equal(await ask(page, 'gl.getError()'), '0 (NO_ERROR)');
  assert.match(await ask(page, 'nope'), /ReferenceError/);
});

test('an infinite loop is ended and the page stays usable', async (t) => {
  const page = await open(t);
  await page.fill('textarea', 'while (true) {}');
  await page.click('#run');
  await page.waitForFunction(() => /not responding/.test(document.querySelector('#status').textContent), null, { timeout: 15000 });
  assert.deepEqual(await runCode(page, 'console.log("back")'), []);
});

test('capturing a frame lists its calls', async (t) => {
  const page = await open(t);
  await page.selectOption('#examples', 'cube');
  await bugs(page, 500);
  await page.click('[data-panel=trace]');
  await page.click('#capture');
  await page.locator('#trace h3', { hasText: 'Frame' }).waitFor();
  assert.match(await page.textContent('#trace'), /gl\.drawElements\(TRIANGLES, 36, UNSIGNED_SHORT, 0\)/);
});

test('shared links load without running, in a sandbox', async (t) => {
  const page = await open(t);
  await page.fill('textarea', 'console.log("héllo ✓");');
  await page.click('#share');
  const url = page.url();
  assert.match(url, /#code=/);
  const other = await open(t, url);
  assert.equal(await other.inputValue('textarea'), 'console.log("héllo ✓");');
  assert.equal(await other.locator('iframe').count(), 0);
  await other.click('#run');
  await bugs(other, 500);
  assert.match(await other.textContent('#output'), /héllo ✓/);
  assert.equal(await other.getAttribute('iframe', 'sandbox'), 'allow-scripts');
});

});
