// FEAT-014 / STORY-128 UI-CR161-v2 design gate. Design-only: no software IPC, user DB, credentials, or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const run = process.env.CR161_DESIGN_RUN || `20261220-${new Date().toISOString().replace(/[-:.TZ]/g, '')}`;
const outDir = path.resolve(`docs/Test/screenshots/cr161-v2-design-${run}`);
const resultPath = path.resolve(`docs/Test/cr161-v2-design-results-${run}.json`);
assert.ok(!fs.existsSync(outDir), `refuse to overwrite ${outDir}`);
assert.ok(!fs.existsSync(resultPath), `refuse to overwrite ${resultPath}`);
fs.mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=model-routing-cr161';
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
assert.ok(edge, 'Edge required');
const browser = await chromium.launch({ executablePath: edge, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [], screenshots = [], errors = [];
const check = (label, condition) => { assert.ok(condition, `FAIL: ${label}`); checks.push(label); };
const cases = [
  { id: 'list', scene: 'default' },
  { id: 'edit', scene: 'drawer-tiers' },
  { id: 'rules', scene: 'drawer-rules' },
  { id: 'simulator', scene: 'drawer-simulator' },
  { id: 'error', scene: 'drawer-error' },
  { id: 'unsaved', scene: 'unsaved' },
];
const sizes = [{ id: '1440x900', width: 1440, height: 900 }, { id: '900x900', width: 900, height: 900 }, { id: '390x844', width: 390, height: 844 }];
async function capture({ page, viewport, theme, scenario }) {
  const file = path.join(outDir, `${viewport.id}-${theme}-${scenario.id}.png`);
  await page.screenshot({ path: file });
  screenshots.push({ viewport: viewport.id, theme, scenario: scenario.id, path: file });
}
try {
  for (const viewport of sizes) for (const theme of ['light', 'dark']) for (const scenario of cases) {
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
    page.on('pageerror', e => errors.push(`${viewport.id}/${theme}/${scenario.id}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${viewport.id}/${theme}/${scenario.id}: ${m.text()}`); });
    await page.goto(`${entry}&scene=${scenario.scene}&theme=${theme}`, { waitUntil: 'load' });
    await page.waitForSelector('.set-modal');
    const shell = await page.locator('.set-modal').evaluate(e => ({ width: Math.round(e.getBoundingClientRect().width), height: Math.round(e.getBoundingClientRect().height) }));
    const expectedWidth = Math.min(1040, viewport.width - 32);
    const expectedHeight = Math.min(700, viewport.height - 40);
    check(`${viewport.id} ${theme} ${scenario.id}: CR168 shell ${expectedWidth}x${expectedHeight}`, Math.abs(shell.width - expectedWidth) <= 1 && Math.abs(shell.height - expectedHeight) <= 1);
    if (viewport.width > 820) {
      const navWidth = await page.locator('.set-nav').evaluate(e => Math.round(e.getBoundingClientRect().width));
      check(`${viewport.id} ${theme} ${scenario.id}: inherited nav 224px`, navWidth === 224);
    }
    if (viewport.width === 900) {
      const stageXPadding = await page.locator('.stage').evaluate(e => {
        const s = getComputedStyle(e);
        return parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
      });
      check(`900 ${theme} ${scenario.id}: stage uses vertical padding only`, stageXPadding === 0);
    }
    if (scenario.id !== 'list') check(`${viewport.id} ${theme} ${scenario.id}: drawer visible`, await page.locator('.route-drawer').isVisible());
    if (scenario.id === 'error') check(`${viewport.id} ${theme} error: save-failure message visible and draft remains`, await page.locator('#drawer-error').isVisible() && await page.locator('.dirty-dot').isVisible());
    if (scenario.id === 'error') check(`${viewport.id} ${theme} error: edited draft value is retained`, await page.locator('[data-draft-field="name"]').inputValue() === '日常编码智能路由（草稿）' && await page.evaluate(() => window.__CR161__.state.draft.name === '日常编码智能路由（草稿）'));
    if (scenario.id === 'unsaved') check(`${viewport.id} ${theme} unsaved: close confirmation visible`, await page.locator('#confirm-overlay').isVisible());
    if (scenario.id === 'rules') {
      for (const preset of ['eco', 'balanced', 'quality']) {
        await page.locator(`[data-set-preset="${preset}"]`).click();
        check(`${viewport.id} ${theme}: sensitivity preset ${preset} updates draft`, await page.evaluate(id => window.__CR161__.state.draft.classifier.preset === id, preset));
      }
    }
    if (viewport.width === 390 && scenario.id !== 'list') {
      const tabs = page.locator('.drawer-subtabs');
      const dims = await tabs.evaluate(e => ({ scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, items: [...e.querySelectorAll('.drawer-subtab')].map(x => ({ text: x.innerText.trim(), scrollWidth: x.scrollWidth, clientWidth: x.clientWidth, visible: getComputedStyle(x).display !== 'none' })) }));
      check(`390 ${theme} ${scenario.id}: all three task tabs visible and untruncated`, dims.items.length === 3 && dims.items.every(x => x.visible && x.scrollWidth <= x.clientWidth + 1) && dims.scrollWidth <= dims.clientWidth + 1);
      check(`390 ${theme} ${scenario.id}: page has no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    if (scenario.id === 'simulator' && viewport.width === 390) {
      check(`390 ${theme}: simulator controls visible`, await page.getByLabel('模拟提示词').isVisible());
      const receipts = await page.evaluate(() => window.__CR161_RUST_RECEIPTS__.receipts.map(r => ({ label: r.label, prompt: r.prompt, signals: r.signals })));
      check(`390 ${theme}: exactly four Rust receipt samples available`, receipts.length === 4);
      for (const receipt of receipts) {
        await page.locator('.sim-chip').filter({ hasText: receipt.label }).click();
        const matched = await page.evaluate(() => window.__CR161__.simulateRoute(window.__CR161__.state.draft, window.__CR161__.state.sim));
        check(`390 ${theme}: ${receipt.label} matches exact Rust receipt with protocol any`, !matched.unknown && matched.receiptLabel === receipt.label && await page.evaluate(expected => {
          const s = window.__CR161__.state.sim;
          return s.protocol === 'any' && s.prompt === expected.prompt && Number(s.tokens) === Number(expected.signals.estimatedTokens) && Boolean(s.hasImage) === Boolean(expected.signals.hasImage) && Boolean(s.hasTools) === Boolean(expected.signals.hasTools) && Number(s.toolErrors) === Number(expected.signals.recentToolErrors) && expected.signals.protocol === null;
        }, receipt));
      }
      const matchedShot = path.join(outDir, `390x844-${theme}-simulator-protocol-any-matched.png`);
      await page.screenshot({ path: matchedShot });
      screenshots.push({ viewport: '390x844', theme, scenario: 'simulator-protocol-any-matched', path: matchedShot });
      const drawerScroller = page.locator('.drawer-scroll');
      await drawerScroller.evaluate(e => { e.scrollTop = e.scrollHeight; });
      await page.waitForTimeout(100);
      check(`390 ${theme}: matched simulator result card is visible in the narrow viewport`, await page.locator('.sim-result').evaluate(e => {
        const r = e.getBoundingClientRect();
        const host = document.querySelector('.drawer-scroll').getBoundingClientRect();
        return r.top >= host.top && r.bottom <= host.bottom;
      }));
      const resultShot = path.join(outDir, `390x844-${theme}-simulator-protocol-any-result.png`);
      await page.screenshot({ path: resultShot });
      screenshots.push({ viewport: '390x844', theme, scenario: 'simulator-protocol-any-result', path: resultShot });
      await page.getByLabel('模拟客户端协议').selectOption('openai');
      check(`390 ${theme}: protocol-specific input cannot reuse protocol-any receipt`, await page.locator('.sim-result').innerText().then(t => t.includes('结果未知')));
      await page.getByLabel('模拟客户端协议').selectOption('any');
      await page.getByLabel('模拟提示词').fill('本次未取证的自定义输入');
      check(`390 ${theme}: unreceipted input reports unknown without scoring`, await page.locator('.sim-result').innerText().then(t => t.includes('结果未知') && t.includes('评分/档位/候选未计算')));
      await page.locator('.drawer-subtab[data-dtab="rules"]').click();
      check(`390 ${theme}: rules step directly reachable`, await page.locator('.rule-card').count() > 0);
      await page.locator('.drawer-subtab[data-dtab="tiers"]').click();
      check(`390 ${theme}: edit step directly reachable`, await page.locator('.tier-switcher').isVisible());
    }
    await capture({ page, viewport, theme, scenario });
    if (viewport.width === 390 && scenario.id === 'edit') {
      await page.locator('[data-draft-field="name"]').fill('窄屏编辑中的草稿');
      check(`390 ${theme}: edited draft shows dirty state`, await page.locator('.dirty-dot').isVisible() && await page.evaluate(() => window.__CR161__.state.draft.name === '窄屏编辑中的草稿'));
      const editShot = path.join(outDir, `390x844-${theme}-edited-draft.png`);
      await page.screenshot({ path: editShot });
      screenshots.push({ viewport: '390x844', theme, scenario: 'edited-draft', path: editShot });
    }
    await page.close();
  }

  // Interactive wheel-only UI-SCROLL-001 check at the design baseline.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(`scroll: ${e.message}`));
  await page.goto(`${entry}&scene=default&theme=light`, { waitUntil: 'load' });
  const route = page.locator('.route-scroll');
  const routeCanScroll = await route.evaluate(e => e.scrollHeight > e.clientHeight);
  check('UI-SCROLL-001 design: route list has real overflow', routeCanScroll);
  await route.evaluate(e => { e.scrollTop = 0; }); await page.waitForTimeout(850);
  check('UI-SCROLL-001 design: route list initially hidden', !(await route.evaluate(e => e.classList.contains('scrollbar-active'))));
  await route.hover(); await page.waitForTimeout(100);
  check('UI-SCROLL-001 design: hover does not reveal route scrollbar', !(await route.evaluate(e => e.classList.contains('scrollbar-active'))));
  await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  check('UI-SCROLL-001 design: real wheel reveals route scrollbar', await route.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(350); await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  check('UI-SCROLL-001 design: consecutive wheel keeps route scrollbar active', await route.evaluate(e => e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(850);
  check('UI-SCROLL-001 design: route scrollbar hides after stop', !(await route.evaluate(e => e.classList.contains('scrollbar-active'))));
  await page.locator('.rgroup-card').first().locator('.tier-lane.medium').click();
  const drawer = page.locator('.drawer-scroll');
  await drawer.evaluate(e => { e.scrollTop = 0; }); await page.waitForTimeout(850);
  check('UI-SCROLL-001 design: drawer initially hidden', !(await drawer.evaluate(e => e.classList.contains('scrollbar-active'))));
  await drawer.hover(); await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  check('UI-SCROLL-001 design: drawer wheel reveals only drawer', await drawer.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')) && !(await route.evaluate(e => e.classList.contains('scrollbar-active'))));
  await page.waitForTimeout(350); await page.mouse.wheel(0, 180); await page.waitForTimeout(100);
  check('UI-SCROLL-001 design: consecutive wheel keeps drawer scrollbar active', await drawer.evaluate(e => e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(850);
  check('UI-SCROLL-001 design: drawer hides after stop', !(await drawer.evaluate(e => e.classList.contains('scrollbar-active'))));
  const memberSelect = page.locator('#add-tier-model-medium');
  for (let i = 0; i < 6; i++) {
    const value = await memberSelect.locator('option:not([value=""]):not(:disabled)').first().getAttribute('value');
    check(`UI-SCROLL-001 member fixture ${i + 1}: another available member exists`, Boolean(value));
    await memberSelect.selectOption(value);
    await page.locator('[data-mem-add="tier:medium"]').click();
  }
  const memberList = page.locator('.member-list[aria-label="中难度模型成员"]');
  check('UI-SCROLL-001 member list has actual overflow', await memberList.evaluate(e => e.scrollHeight > e.clientHeight));
  await memberList.evaluate(e => { e.scrollTop = 0; }); await page.waitForTimeout(850);
  check('UI-SCROLL-001 member list initially hidden', !(await memberList.evaluate(e => e.classList.contains('scrollbar-active'))));
  await memberList.hover(); await page.mouse.wheel(0, 160); await page.waitForTimeout(100);
  check('UI-SCROLL-001 member wheel reveals only nested member list', await memberList.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')) && !(await drawer.evaluate(e => e.classList.contains('scrollbar-active'))) && !(await route.evaluate(e => e.classList.contains('scrollbar-active'))));
  await page.waitForTimeout(850);
  check('UI-SCROLL-001 member list hides after stop', !(await memberList.evaluate(e => e.classList.contains('scrollbar-active'))));
  await page.screenshot({ path: path.join(outDir, 'scroll-drawer-idle.png') });
  await page.close();

  // Repeat actual wheel sequences in the 390px narrow layout under both themes.
  for (const theme of ['light', 'dark']) {
    const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
    narrow.on('pageerror', e => errors.push(`390 scroll ${theme}: ${e.message}`));
    await narrow.goto(`${entry}&scene=default&theme=${theme}`, { waitUntil: 'load' });
    const narrowRoute = narrow.locator('.route-scroll');
    check(`UI-SCROLL-001 390 ${theme}: route list has actual overflow`, await narrowRoute.evaluate(e => e.scrollHeight > e.clientHeight));
    await narrowRoute.evaluate(e => { e.scrollTop = 0; }); await narrow.waitForTimeout(850);
    check(`UI-SCROLL-001 390 ${theme}: route initially hidden`, !(await narrowRoute.evaluate(e => e.classList.contains('scrollbar-active'))));
    await narrowRoute.hover(); await narrow.mouse.wheel(0, 180); await narrow.waitForTimeout(100);
    check(`UI-SCROLL-001 390 ${theme}: real wheel reveals route scrollbar`, await narrowRoute.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')));
    await narrow.waitForTimeout(350); await narrow.mouse.wheel(0, 180); await narrow.waitForTimeout(100);
    check(`UI-SCROLL-001 390 ${theme}: continuous wheel keeps route active`, await narrowRoute.evaluate(e => e.classList.contains('scrollbar-active')));
    await narrow.waitForTimeout(850);
    check(`UI-SCROLL-001 390 ${theme}: route hides 700ms after stop`, !(await narrowRoute.evaluate(e => e.classList.contains('scrollbar-active'))));
    await narrow.locator('.rgroup-card').first().locator('.tier-lane.medium').click();
    const narrowDrawer = narrow.locator('.drawer-scroll');
    await narrowDrawer.evaluate(e => { e.scrollTop = 0; }); await narrow.waitForTimeout(850);
    check(`UI-SCROLL-001 390 ${theme}: drawer initially hidden`, !(await narrowDrawer.evaluate(e => e.classList.contains('scrollbar-active'))));
    await narrowDrawer.hover(); await narrow.mouse.wheel(0, 180); await narrow.waitForTimeout(100);
    check(`UI-SCROLL-001 390 ${theme}: drawer wheel activates only drawer`, await narrowDrawer.evaluate(e => e.scrollTop > 0 && e.classList.contains('scrollbar-active')) && !(await narrowRoute.evaluate(e => e.classList.contains('scrollbar-active'))));
    const activeShot = path.join(outDir, `390x844-${theme}-scroll-drawer-active.png`);
    await narrow.screenshot({ path: activeShot });
    screenshots.push({ viewport: '390x844', theme, scenario: 'scroll-drawer-active', path: activeShot });
    await narrow.waitForTimeout(850);
    check(`UI-SCROLL-001 390 ${theme}: drawer hides 700ms after stop`, !(await narrowDrawer.evaluate(e => e.classList.contains('scrollbar-active'))));
    const idleShot = path.join(outDir, `390x844-${theme}-scroll-drawer-idle.png`);
    await narrow.screenshot({ path: idleShot });
    screenshots.push({ viewport: '390x844', theme, scenario: 'scroll-drawer-idle', path: idleShot });
    await narrow.close();
  }
  check('zero page errors or console errors', errors.length === 0);
  const result = { task: 'FEAT-014 / STORY-128 / UI-CR161-v2 design verification', run, version: 'UI-CR161-v2 inheriting UI-CR168-v1', browser: browser.version(), passed: checks.length, checks, errors, screenshots, visualReview: 'pending human visual review', scope: 'design prototype only; no software/database/provider access', scrollbar: { version: 'UI-CR049-v1 / UI-SCROLL-001', idleMs: 700, wheelSequences: ['route-scroll', 'drawer-scroll', 'member-list'] } };
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  console.log(`CR161-v2 design checks ${checks.length}/${checks.length}; screenshots=${screenshots.length}; errors=${errors.length}; result=${resultPath}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
