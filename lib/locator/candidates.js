// Pure locator-candidate generator — no page dep, no Playwright import.
// Given the DOM data captured by the browser panel, returns an array of
// priority-ranked Playwright locator expressions (strings) to try.

const { esc } = require('../util');

function buildCandidates(d = {}) {
  const o = [];
  const { tag = 'div', id, className, testid, text, placeholder, ariaLabel,
          role, inputType, name, dataAttrs, siblingIndex, parents, absoluteXPath } = d;

  if (testid) {
    o.push({ p: 1,   label: 'getByTestId',   expr: `page.getByTestId('${esc(testid)}')` });
    o.push({ p: 1,   label: 'CSS [testid]',  expr: `page.locator('[data-testid="${esc(testid)}"]')` });
    o.push({ p: 1.5, label: 'pierce testid', expr: `page.locator('css:light=[data-testid="${esc(testid)}"]')` });
  }
  if (ariaLabel) {
    o.push({ p: 2,   label: 'getByLabel',       expr: `page.getByLabel('${esc(ariaLabel)}')` });
    o.push({ p: 2,   label: 'CSS aria-label',   expr: `page.locator('[aria-label="${esc(ariaLabel)}"]')` });
    o.push({ p: 2.5, label: 'pierce aria-label',expr: `page.locator('css:light=[aria-label="${esc(ariaLabel)}"]')` });
  }
  const roleMap = {
    button: 'button', a: 'link', input: 'textbox', textarea: 'textbox',
    select: 'combobox', h1: 'heading', h2: 'heading', h3: 'heading',
    h4: 'heading', h5: 'heading', h6: 'heading',
  };
  const rr = role || roleMap[tag];
  if (rr && (ariaLabel || text)) {
    o.push({ p: 3, label: 'getByRole',
      expr: `page.getByRole('${rr}', { name: '${esc((ariaLabel || text).substring(0, 60))}' })` });
  }
  if (placeholder) {
    o.push({ p: 4, label: 'getByPlaceholder', expr: `page.getByPlaceholder('${esc(placeholder)}')` });
    o.push({ p: 4, label: 'CSS placeholder',  expr: `page.locator('[placeholder="${esc(placeholder)}"]')` });
  }
  if (id) {
    o.push({ p: 5, label: 'CSS #id',   expr: `page.locator('#${id}')` });
    o.push({ p: 5, label: 'XPath @id', expr: `page.locator('xpath=//*[@id="${id}"]')` });
  }
  if (name) {
    o.push({ p: 6, label: 'CSS [name]',  expr: `page.locator('${tag}[name="${esc(name)}"]')` });
    o.push({ p: 6, label: 'XPath @name', expr: `page.locator('xpath=//${tag}[@name="${esc(name)}"]')` });
  }
  for (const [a, v] of Object.entries(dataAttrs || {})) {
    if (['data-testid', 'data-test-id', 'data-qa'].includes(a)) continue;
    o.push({ p: 7, label: `CSS ${a}`,   expr: `page.locator('[${a}="${esc(v)}"]')` });
    o.push({ p: 7, label: `XPath ${a}`, expr: `page.locator('xpath=//${tag}[@${a}="${esc(v)}"]')` });
  }
  const row = (parents || []).find(p => p.tag === 'tr');
  if (row && (tag === 'td' || tag === 'th')) {
    const rowIdx = row.childIndex >= 0 ? row.childIndex + 1 : 1;
    const table  = (parents || []).find(p => p.tag === 'table');
    if (table?.id) {
      o.push({ p: 7, label: 'table cell',
        expr: `page.locator('#${table.id} tr:nth-child(${rowIdx}) ${tag}:nth-child(${siblingIndex + 1})')` });
    }
  }
  if (className) {
    const skip = new Set(['active', 'selected', 'disabled', 'hover', 'focus', 'open', 'show', 'visible', 'hidden', '__rec_h', '__rec_hover']);
    const cls  = className.split(/\s+/).filter(c => c.length > 2 && !skip.has(c) && !c.startsWith('__rec'));
    cls.slice(0, 3).forEach(c => o.push({ p: 8, label: `CSS .${c}`, expr: `page.locator('.${c}')` }));
    if (cls.length >= 2) {
      o.push({ p: 8, label: 'CSS multi-class', expr: `page.locator('.${cls[0]}.${cls[1]}')` });
    }
  }
  if (text && text.length > 1 && text.length < 30 && !/\d{1,2}[:/]\d{2}/.test(text) && !/^\d+$/.test(text)) {
    o.push({ p: 9, label: 'getByText',    expr: `page.getByText('${esc(text)}', { exact: true })` });
    o.push({ p: 9, label: 'CSS has-text', expr: `page.locator('${tag}:has-text("${esc(text)}")')` });
  }
  if (parents && parents.length > 0) {
    const par = parents[0];
    if (par.id) {
      o.push({ p: 10, label: 'CSS parent#id child', expr: `page.locator('#${par.id} ${tag}')` });
      o.push({ p: 10, label: 'rel XPath parent#id', expr: `page.locator('xpath=//*[@id="${par.id}"]//${tag}')` });
    }
    if (par.testid) {
      o.push({ p: 10, label: 'CSS p.testid child', expr: `page.locator('[data-testid="${par.testid}"] ${tag}')` });
      o.push({ p: 10, label: 'rel XPath p.testid', expr: `page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')` });
    }
    if (siblingIndex >= 0 && par.className) {
      const pc = par.className.split(/\s+/).find(c => c.length > 2);
      if (pc) o.push({ p: 10, label: 'CSS nth-child', expr: `page.locator('.${pc} > ${tag}:nth-child(${siblingIndex + 1})')` });
    }
  }
  if (absoluteXPath) o.push({ p: 11, label: 'absolute XPath', expr: `page.locator('xpath=${absoluteXPath}')` });
  if (inputType)     o.push({ p: 11, label: 'CSS tag+type',   expr: `page.locator('${tag}[type="${inputType}"]')` });
  return o;
}

module.exports = { buildCandidates };
