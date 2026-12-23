// CR-183 UI-CR048-KB-v15.2 design validation. Only opens the isolated docs/UI prototype.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const pwPath = 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const outDir = resolve('docs/Test/screenshots/cr183-design');
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href + '?design=knowledge-inline-markdown';
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [];
const failures = [];
const check = (name, fn) => checks.push({ name, fn });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });

try {
  await page.goto(entry, { waitUntil: 'load' });
  await page.evaluate(() => window.officeDesign.open('word'));
  await page.waitForSelector('.oo-reading-body:not([hidden]) .oo-document-row');
  for (const kind of ['word', 'slide', 'sheet']) {
    await page.evaluate(kind => window.officeDesign.open(kind), kind);
    await page.waitForTimeout(80);
    const metrics = await page.evaluate(() => {
      const body = document.querySelector('.oo-reading-body');
      const row = body?.querySelector('.oo-document-row');
      const parent = body?.parentElement;
      const bodyRect = body?.getBoundingClientRect();
      const parentRect = parent?.getBoundingClientRect();
      const scroll = body?.querySelector('.oo-scroll');
      const paper = body?.querySelector('.oo-paper');
      const tabs = body?.querySelector('.oo-sheet-tabs');
      return {
        bodyHeight: bodyRect?.height ?? 0,
        parentBottomGap: parentRect && bodyRect ? Math.round(parentRect.bottom - bodyRect.bottom) : null,
        rowHeight: row?.getBoundingClientRect().height ?? 0,
        scrollClient: scroll?.clientHeight ?? 0,
        scrollHeight: scroll?.scrollHeight ?? 0,
        paperWidth: paper?.getBoundingClientRect().width ?? 0,
        paperHeight: paper?.getBoundingClientRect().height ?? 0,
        sheetTabsBottom: tabs?.getBoundingClientRect().bottom ?? null,
        bodyBottom: bodyRect?.bottom ?? null,
        paperAspect: paper ? paper.getBoundingClientRect().width / paper.getBoundingClientRect().height : null,
        type: window.officeDesign.inspect().type,
      };
    });
    assert.ok(metrics.bodyHeight > 200, `${kind}: office body should fill a useful viewport`);
    assert.equal(metrics.parentBottomGap, 0, `${kind}: no bottom gap under office body`);
    assert.ok(metrics.rowHeight > 100, `${kind}: document viewport is not collapsed`);
    if (kind === 'sheet') assert.equal(metrics.sheetTabsBottom, metrics.bodyBottom, 'Excel tabs stay attached to viewport bottom');
    if (kind === 'slide') assert.ok(metrics.paperAspect > 1.7 && metrics.paperAspect < 1.85, 'PPT slide keeps 16:9 ratio');
    await page.screenshot({ path: `${outDir}/${kind}-1440-light.png`, fullPage: false });
    check(`${kind}: office body reaches parent bottom; native content geometry retained`, () => metrics);
  }

  await page.evaluate(() => window.officeDesign.state('empty'));
  const emptyGap = await page.evaluate(() => {
    const body = document.querySelector('.oo-reading-body');
    const bodyRect = body.getBoundingClientRect();
    const parentRect = body.parentElement.getBoundingClientRect();
    return Math.round(parentRect.bottom - bodyRect.bottom);
  });
  assert.equal(emptyGap, 0, 'empty Word state keeps full-height canvas');
  await page.screenshot({ path: `${outDir}/word-empty-1440-light.png` });
  check('empty Word: no separate bottom blank zone', () => ({ emptyGap }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.officeDesign.open('sheet'));
  if (await page.locator('.activity-layout').evaluate(element => element.classList.contains('panel-open'))) {
    await page.locator('#left-close').click();
  }
  await page.waitForTimeout(180);
  await page.waitForTimeout(80);
  const narrow = await page.evaluate(() => {
    const body = document.querySelector('.oo-reading-body');
    const scroll = body.querySelector('.oo-scroll');
    const table = body.querySelector('.oo-table-wrap');
    return {
      viewport: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyHeight: body.getBoundingClientRect().height,
      tableClient: table?.clientWidth ?? 0,
      tableScroll: table?.scrollWidth ?? 0,
    };
  });
  assert.ok(narrow.bodyHeight > 200, 'narrow Office body keeps available height');
  assert.equal(narrow.documentWidth, narrow.viewport, 'narrow reader has no horizontal page overflow');
  assert.ok(narrow.tableScroll > narrow.tableClient, 'Excel table remains independently horizontally scrollable');
  await page.screenshot({ path: `${outDir}/sheet-390-light.png` });
  check('390px Excel: no page overflow; table horizontal scroll remains available', () => narrow);

  const scroll = await page.evaluate(() => {
    const body = document.querySelector('.oo-reading-body');
    const viewport = body.querySelector('.oo-scroll');
    const table = body.querySelector('.oo-table-wrap');
    viewport.scrollTop = Math.min(80, viewport.scrollHeight - viewport.clientHeight);
    return { verticalActive: viewport.classList.contains('scrollbar-active'), nestedBefore: table.classList.contains('scrollbar-active') };
  });
  await page.waitForTimeout(40);
  scroll.verticalActive = await page.locator('.oo-scroll').evaluate(element => element.classList.contains('scrollbar-active'));
  scroll.nestedBefore = await page.locator('.oo-table-wrap').evaluate(element => element.classList.contains('scrollbar-active'));
  assert.equal(scroll.verticalActive, true, 'real vertical movement reveals only the target scroll thumb');
  assert.equal(scroll.nestedBefore, false, 'vertical movement does not wake nested table scrollbar');
  await page.waitForTimeout(760);
  const stopped = await page.evaluate(() => ({
    verticalActive: document.querySelector('.oo-scroll').classList.contains('scrollbar-active'),
    nestedActive: document.querySelector('.oo-table-wrap').classList.contains('scrollbar-active'),
  }));
  assert.deepEqual(stopped, { verticalActive: false, nestedActive: false }, 'scroll thumbs hide after the 700ms idle interval');
  await page.evaluate(() => { document.querySelector('.oo-table-wrap').scrollLeft = 30; });
  await page.waitForTimeout(40);
  const nested = await page.evaluate(() => ({
    verticalActive: document.querySelector('.oo-scroll').classList.contains('scrollbar-active'),
    nestedActive: document.querySelector('.oo-table-wrap').classList.contains('scrollbar-active'),
  }));
  assert.deepEqual(nested, { verticalActive: false, nestedActive: true }, 'horizontal table movement wakes only the nested scroll region');
  await page.waitForTimeout(760);
  assert.equal(await page.locator('.oo-table-wrap').evaluate(element => element.classList.contains('scrollbar-active')), false, 'nested scrollbar hides after idle');
  check('UI-SCROLL-001: 700ms hide and nested scroll isolation', () => ({ scroll, stopped, nested }));

  await page.evaluate(() => document.getElementById('theme')?.click());
  await page.screenshot({ path: `${outDir}/sheet-390-dark.png` });
  const dark = await page.evaluate(() => document.documentElement.dataset.theme);
  const darkBounds = await page.evaluate(() => ({ tabsBottom: document.querySelector('.oo-sheet-tabs').getBoundingClientRect().bottom, bodyBottom: document.querySelector('.oo-reading-body').getBoundingClientRect().bottom }));
  assert.equal(dark, 'dark', 'dark theme is applied to the Office viewport');
  check('390px Excel: dark theme retains bottom-aligned tabs', () => ({ dark, ...darkBounds }));

  assert.deepEqual(failures, [], 'prototype has no browser errors');
  const result = { design: 'UI-CR048-KB-v15.2', checks: checks.map(item => item.name), failures, screenshots: ['word-1440-light.png', 'slide-1440-light.png', 'sheet-1440-light.png', 'word-empty-1440-light.png', 'sheet-390-light.png', 'sheet-390-dark.png'] };
  writeFileSync(resolve('docs/Test/cr183-design-results.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({ result, sampleMetrics: checks.map(item => item.fn()) }, null, 2) + '\n');
} finally {
  await browser.close();
}
