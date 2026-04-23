// Single-step runner used during replay. One case per mode.
// Phases 2/3 will add hover/dblclick/press/drag + toHaveValue/toBeChecked/etc.

const { expect } = require('@playwright/test');
const state = require('./state');

async function executeStep(page, s) {
  if (s.mode === 'dialog' || s.mode === 'wait-marker') return;
  if (s.mode === 'wait') {
    if (s._autoWait) { await page.waitForLoadState(s._autoWait, { timeout: 15000 }).catch(() => {}); return; }
    await page.waitForTimeout(s.ms || 2000); return;
  }

  // Page-level assertions — no locator needed
  if (s.mode === 'assert-url') {
    await expect(page).toHaveURL(s.urlPattern || '', { timeout: s.timeoutMs || 30000 });
    return;
  }
  if (s.mode === 'assert-title') {
    await expect(page).toHaveTitle(s.titlePattern || '', { timeout: s.timeoutMs || 30000 });
    return;
  }

  // Smart waits — no locator needed
  if (s.mode === 'wait-for-text') {
    await expect(page.locator('body')).toContainText(s.text || '', { timeout: s.timeoutMs || 60000 });
    return;
  }
  if (s.mode === 'wait-for-url') {
    await page.waitForURL(s.urlPattern || '**', { timeout: s.timeoutMs || 60000 });
    return;
  }

  if (!s.best) return;
  const F = state.AsyncFunction;
  const loc = await new F('page', `return ${s.best.expr}`)(page);
  const T = s.timeoutMs || state.STEP_TIMEOUT;

  switch (s.mode) {
    case 'fill':
      if (s.data?.tag === 'select') await loc.selectOption(s.fillVal || '', { timeout: T });
      else await loc.fill(s.fillVal || '', { timeout: T });
      break;
    case 'check':
      if (s.checked) await loc.check({ timeout: T });
      else           await loc.uncheck({ timeout: T });
      break;
    case 'upload':
      await loc.setInputFiles(s.filePath || '', { timeout: T });
      break;
    case 'assert-visible':
      await expect(loc).toBeVisible({ timeout: T });
      break;
    case 'wait-for-element':
      await expect(loc).toBeVisible({ timeout: T });
      break;
    case 'assert-text':
      await expect(loc).toContainText((s.data?.text || '').trim().substring(0, 80), { timeout: T });
      break;
    case 'assert-enabled':
      await expect(loc).toBeEnabled({ timeout: T });
      break;
    case 'assert-extract': {
      const txt = await loc.textContent({ timeout: T });
      expect(txt?.trim()).toContain(s.expectedText || '');
      break;
    }
    case 'hover':
      await loc.hover({ timeout: T });
      break;
    case 'dblclick':
      await loc.dblclick({ timeout: T });
      await page.waitForTimeout(400);
      break;
    case 'rightclick':
      await loc.click({ button: 'right', timeout: T });
      break;
    case 'press':
      await page.keyboard.press(s.key || 'Enter');
      break;
    case 'scroll':
      await loc.scrollIntoViewIfNeeded({ timeout: T });
      break;
    case 'focus':
      await loc.focus({ timeout: T });
      break;
    case 'assert-hidden':
      await expect(loc).toBeHidden({ timeout: T });
      break;
    case 'assert-value':
      await expect(loc).toHaveValue(s.expectedValue || '', { timeout: T });
      break;
    case 'assert-checked':
      if (s.expectedChecked) await expect(loc).toBeChecked({ timeout: T });
      else                   await expect(loc).not.toBeChecked({ timeout: T });
      break;
    case 'assert-disabled':
      await expect(loc).toBeDisabled({ timeout: T });
      break;
    case 'assert-editable':
      await expect(loc).toBeEditable({ timeout: T });
      break;
    case 'assert-focused':
      await expect(loc).toBeFocused({ timeout: T });
      break;
    case 'assert-empty':
      await expect(loc).toBeEmpty({ timeout: T });
      break;
    case 'assert-count':
      await expect(loc).toHaveCount(s.expectedCount ?? 0, { timeout: T });
      break;
    case 'assert-inviewport':
      await expect(loc).toBeInViewport({ timeout: T });
      break;
    case 'selectOption':
      await loc.selectOption(s.selectVal || '', { timeout: T });
      break;
    case 'type':
      await loc.pressSequentially(s.typeText || '', { delay: 50, timeout: T });
      break;
    case 'drag': {
      if (!s.sourceBest) break;
      const srcF = state.AsyncFunction;
      const srcLoc = await new srcF('page', `return ${s.sourceBest.expr}`)(page);
      await srcLoc.dragTo(loc, { timeout: T });
      break;
    }
    default:
      await loc.click({ timeout: T });
      await page.waitForTimeout(600);
  }
}

module.exports = { executeStep };
