// Generate a Playwright test file from recorded steps.

const { esc } = require('./util');
const { buildCandidates } = require('./locator/candidates');

function buildTest(steps, targetUrl) {
  const lines = [
    `// Auto-generated Playwright test — ${new Date().toLocaleString()}`,
    `// Page: ${targetUrl}`,``,
    `const { test, expect } = require('@playwright/test');`,``,
    `const LOCATOR_MAP = ${JSON.stringify(
      Object.fromEntries(steps.map((s, i) => [`step${i + 1}`, buildCandidates(s.data || {}).map(c => c.expr)])), null, 2
    )};`,``,
    `test('recorded user flow', async ({ page }) => {`,
    `  await page.goto('${targetUrl}', { waitUntil: 'domcontentloaded' });`,``,
  ];

  // Pre-compute which upload steps are paired with a triggering click.
  const pairedUploadIndices = new Set();
  for (let idx = 0; idx < steps.length; idx++) {
    const s = steps[idx];
    const isClickable = !s.mode || s.mode === 'click';
    if (!isClickable || s.data?.inputType === 'file') continue;
    for (let j = idx + 1; j < steps.length; j++) {
      if (steps[j].mode === 'wait') continue;
      if (steps[j].mode === 'click' && steps[j].data?.inputType === 'file') continue;
      if (steps[j].mode === 'upload') pairedUploadIndices.add(j);
      break;
    }
  }

  let fcCounter = 0;

  steps.forEach((s, idx) => {
    if (s.mode === 'wait') {
      if (s._autoWait) { lines.push(`  await page.waitForLoadState('${s._autoWait}');`, ``); return; }
      lines.push(`  // step ${idx + 1}: wait`, `  await page.waitForTimeout(${s.ms});`, ``); return;
    }
    if (s.mode === 'wait-for-text') {
      lines.push(`  // step ${idx + 1}: wait for text`, `  await expect(page.locator('body')).toContainText('${esc(s.text || '')}',{timeout:${s.timeoutMs || 60000}});`, ``);
      return;
    }
    if (s.mode === 'wait-for-url') {
      lines.push(`  // step ${idx + 1}: wait for URL`, `  await page.waitForURL('${esc(s.urlPattern || '')}',{timeout:${s.timeoutMs || 60000}});`, ``);
      return;
    }
    if (s.mode === 'assert-url') {
      lines.push(`  // step ${idx + 1}: assert URL`, `  await expect(page).toHaveURL('${esc(s.urlPattern || '')}',{timeout:${s.timeoutMs || 30000}});`, ``);
      return;
    }
    if (s.mode === 'assert-title') {
      lines.push(`  // step ${idx + 1}: assert title`, `  await expect(page).toHaveTitle('${esc(s.titlePattern || '')}',{timeout:${s.timeoutMs || 30000}});`, ``);
      return;
    }
    if (s.mode === 'upload' && pairedUploadIndices.has(idx)) return;

    const preview = (s.data?.text || s.data?.placeholder || s.data?.tag || '?').substring(0, 40).replace(/\n/g, ' ');
    lines.push(`  // step ${idx + 1}: ${preview}`);
    if (s.mode === 'dialog') { lines.push(`  page.on('dialog', d => d.accept());`, ``); return; }
    if (!s.best) { lines.push(`  // ⚠️  NO LOCATOR`, ``); return; }
    const loc = s.best.expr; const T = s.timeoutMs || 30000;
    switch (s.mode) {
      case 'fill':
        lines.push(s.data?.tag === 'select'
          ? `  await ${loc}.selectOption('${esc(s.fillVal || '')}');`
          : `  await ${loc}.fill('${esc(s.fillVal || '')}');`);
        break;
      case 'check':
        lines.push(s.checked ? `  await ${loc}.check({timeout:${T}});` : `  await ${loc}.uncheck({timeout:${T}});`);
        break;
      case 'upload':
        lines.push(`  await ${loc}.setInputFiles('${esc(s.filePath || '')}');`); break;
      case 'assert-visible':
      case 'wait-for-element': lines.push(`  await expect(${loc}).toBeVisible({timeout:${T}});`); break;
      case 'assert-text':      lines.push(`  await expect(${loc}).toContainText('${esc((s.data?.text || '').trim().substring(0, 80))}',{timeout:${T}});`); break;
      case 'assert-enabled':   lines.push(`  await expect(${loc}).toBeEnabled({timeout:${T}});`); break;
      case 'assert-extract':   lines.push(`  expect((await ${loc}.textContent({timeout:${T}}))?.trim()).toContain('${esc(s.expectedText || '')}');`); break;
      case 'hover':      lines.push(`  await ${loc}.hover({timeout:${T}});`); break;
      case 'dblclick':   lines.push(`  await ${loc}.dblclick({timeout:${T}});`); break;
      case 'rightclick': lines.push(`  await ${loc}.click({button:'right',timeout:${T}});`); break;
      case 'press':      lines.push(`  await page.keyboard.press('${esc(s.key || 'Enter')}');`); break;
      case 'scroll':     lines.push(`  await ${loc}.scrollIntoViewIfNeeded({timeout:${T}});`); break;
      case 'focus':          lines.push(`  await ${loc}.focus({timeout:${T}});`); break;
      case 'assert-hidden':  lines.push(`  await expect(${loc}).toBeHidden({timeout:${T}});`); break;
      case 'assert-value':   lines.push(`  await expect(${loc}).toHaveValue('${esc(s.expectedValue || '')}',{timeout:${T}});`); break;
      case 'assert-checked':
        lines.push(s.expectedChecked
          ? `  await expect(${loc}).toBeChecked({timeout:${T}});`
          : `  await expect(${loc}).not.toBeChecked({timeout:${T}});`);
        break;
      case 'assert-disabled':  lines.push(`  await expect(${loc}).toBeDisabled({timeout:${T}});`); break;
      case 'assert-editable':  lines.push(`  await expect(${loc}).toBeEditable({timeout:${T}});`); break;
      case 'assert-focused':   lines.push(`  await expect(${loc}).toBeFocused({timeout:${T}});`); break;
      case 'assert-empty':     lines.push(`  await expect(${loc}).toBeEmpty({timeout:${T}});`); break;
      case 'assert-count':      lines.push(`  await expect(${loc}).toHaveCount(${s.expectedCount ?? 0},{timeout:${T}});`); break;
      case 'assert-inviewport': lines.push(`  await expect(${loc}).toBeInViewport({timeout:${T}});`); break;
      case 'selectOption': lines.push(`  await ${loc}.selectOption('${esc(s.selectVal || '')}',{timeout:${T}});`); break;
      case 'type':         lines.push(`  await ${loc}.pressSequentially('${esc(s.typeText || '')}',{delay:50,timeout:${T}});`); break;
      case 'drag': {
        if (!s.sourceBest) { lines.push(`  // ⚠️  drag step missing source locator`); break; }
        lines.push(`  await ${s.sourceBest.expr}.dragTo(${loc},{timeout:${T}});`);
        break;
      }
      default: {
        if (s.data?.inputType === 'file') {
          lines.push(`  // step skipped: file input click (handled by upload step)`);
          break;
        }
        let pairedUpload = null;
        for (let j = idx + 1; j < steps.length; j++) {
          if (steps[j].mode === 'wait') continue;
          if (steps[j].mode === 'click' && steps[j].data?.inputType === 'file') continue;
          if (steps[j].mode === 'upload' && pairedUploadIndices.has(j)) pairedUpload = steps[j];
          break;
        }
        if (pairedUpload) {
          fcCounter++;
          const fc = `__fc${fcCounter}`;
          lines.push(`  const [${fc}] = await Promise.all([`);
          lines.push(`    page.waitForEvent('filechooser'),`);
          lines.push(`    ${loc}.click({timeout:${T}})`);
          lines.push(`  ]);`);
          lines.push(`  await ${fc}.setFiles('${esc(pairedUpload.filePath || '')}');`);
        } else {
          lines.push(`  await ${loc}.click({timeout:${T}});`);
          const nextReal = steps.slice(idx + 1).find(x => x.mode !== 'wait' && x.best);
          lines.push(nextReal?.best
            ? `  await expect(${nextReal.best.expr}).toBeVisible({timeout:${T}});`
            : `  await page.waitForTimeout(2500);`);
        }
        break;
      }
    }
    lines.push('');
  });
  lines.push('});');
  return lines.join('\n');
}

module.exports = { buildTest };
