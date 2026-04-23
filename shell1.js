/**
 * Playwright Interactive REPL
 * ─────────────────────────────────────────────────────────────────
 * node shell1.js
 *
 * Type any Playwright command. Browser stays open. Instant feedback.
 * No timeouts unless YOU set one.
 *
 * EXAMPLES:
 *   await page.goto('https://example.com')
 *   await page.getByRole('button', { name: 'Login' }).click()
 *   await page.getByTestId('heading')
 *   await page.locator('.btn-primary').fill('hello')
 *   await page.getByLabel('Email').fill('test@test.com')
 *   //button[@type='submit']                        ← XPath, auto-detected
 *   .my-class                                       ← CSS, auto-detected
 *   #my-id                                          ← CSS, auto-detected
 *
 * SET TIMEOUT (default is instant — 0ms):
 *   timeout 3000     ← wait up to 3s before saying not found
 *   timeout 0        ← back to instant
 *
 * OTHER COMMANDS:
 *   url              ← show current page URL
 *   reload           ← reload the page
 *   history          ← show commands you ran
 *   load <file>      ← load a recorded spec for step-through replay
 *   step             ← run next loaded step
 *   run              ← run all remaining loaded steps
 *   reset            ← restart from step 1
 *   save             ← save session history as a spec file
 *   help             ← show this help
 *   quit             ← exit
 * ─────────────────────────────────────────────────────────────────
 */

const { chromium } = require('playwright');
const { expect }   = require('@playwright/test');
const readline     = require('readline');

// Runs ANY expression with full async + expect support
async function run(expr, page) {
  const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
  const fn = new AsyncFn('page', 'expect', `return ${expr}`);
  return fn(page, expect);
}

let currentTimeout = 0; // ms — 0 means instant, no waiting
const history = [];

// ── figure out if input is a raw selector (CSS/XPath) or Playwright code ─────

function isRawSelector(s) {
  if (s.startsWith('//') || s.startsWith('(//')) return 'xpath';
  if (/^await\s/.test(s))   return false;
  if (s.startsWith('page.')) return false;
  if (/^getBy[A-Z]/.test(s)) return false;
  if (s.startsWith('locator(')) return false;
  // looks like CSS
  if (s.startsWith('#') || s.startsWith('.') || /^[a-z]/i.test(s) && !s.includes('(')) return 'css';
  return false;
}

// ── run a raw selector — just validate, no action ────────────────────────────

async function runSelector(page, raw, type) {
  const selector = type === 'xpath' ? `xpath=${raw}` : raw;
  const locator  = page.locator(selector);

  let count;
  try {
    count = await locator.count();
  } catch (e) {
    console.log(`\n  ❌  Error: ${e.message}\n`);
    return;
  }

  await printLocatorResult(locator, count, raw);
}

async function runExpression(page, raw) {
  let expr = raw.trim().replace(/;$/, '');

  // ── expect(...) assertion ─────────────────────────────────────────────────
  // e.g. expect(page.locator('#x')).toBeVisible()
  //      expect(page.locator('#x')).toContainText('hello')
  if (expr.startsWith('expect(') || expr.startsWith('await expect(')) {
    try {
      const withTimeout = expr.replace(
        /\.(toBeVisible|toBeEnabled|toBeDisabled|toBeChecked|toContainText|toHaveText|toHaveValue|toHaveCount|toBeHidden)\s*\(([^)]*)\)/g,
        (match, assertion, args) => {
          if (args.includes('timeout')) return match;
          const sep = args.trim() ? ', ' : '';
          return `.${assertion}(${args}${sep}{ timeout: ${currentTimeout || 5000} })`;
        }
      );
      const start = Date.now();
      await run(withTimeout.replace(/^await\s+/, ''), page);
      console.log(`\n  ✅  assertion passed  (${Date.now() - start}ms)\n`);
    } catch (e) {
      const msg = e.message.split('\n')[0];
      console.log(`\n  ❌  assertion FAILED: ${msg}\n`);
    }
    return;
  }

  // ── locator-only (no action) — validate it ───────────────────────────────
  const actionPattern = /\.(click|fill|type|check|uncheck|press|selectOption|hover|focus|tap|dblclick|clear|waitFor|screenshot)\s*\(/;
  const isLocatorOnly = !actionPattern.test(expr);

  if (isLocatorOnly) {
    let locator;
    try {
      const locatorExpr = expr.replace(/^await\s+/, '');
      locator = await run(locatorExpr, page);
    } catch (e) {
      console.log(`\n  ❌  Syntax error: ${e.message}\n`);
      return;
    }
    let count;
    try { count = await locator.count(); }
    catch (e) { console.log(`\n  ❌  Error: ${e.message}\n`); return; }
    await printLocatorResult(locator, count, expr);
    return;
  }

  // ── action — execute it ──────────────────────────────────────────────────
  let execExpr = expr.replace(/^await\s+/, '');

  // inject timeout into action calls
  execExpr = execExpr.replace(
    /\.(click|fill|check|uncheck|hover|focus|tap|dblclick|press|selectOption|clear)\s*\(([^)]*)\)/g,
    (match, action, args) => {
      if (args.includes('timeout')) return match;
      const sep = args.trim() ? ', ' : '';
      return `.${action}(${args}${sep}{ timeout: ${currentTimeout || 30000} })`;
    }
  );

  if (execExpr.includes('page.goto')) {
    execExpr = execExpr.replace(
      /page\.goto\s*\(([^)]+)\)/,
      (match, args) => {
        if (args.includes('waitUntil')) return match;
        return `page.goto(${args.trimEnd().replace(/,?\s*$/, '')}, { waitUntil: 'domcontentloaded', timeout: ${currentTimeout || 30000} })`;
      }
    );
  }

  try {
    const start = Date.now();
    await run(execExpr, page);
    const ms = Date.now() - start;
    const actionMatch = execExpr.match(/\.(click|fill|type|check|uncheck|press|selectOption|hover|focus|tap|dblclick|clear|goto|reload|waitFor)\s*\(/);
    const action = actionMatch ? actionMatch[1] : 'done';
    console.log(action === 'goto'
      ? `\n  ✅  navigated → ${page.url()}  (${ms}ms)\n`
      : `\n  ✅  ${action} done  (${ms}ms)\n`);
  } catch (e) {
    const msg = e.message.split('\n')[0];
    if (msg.includes('Timeout') || msg.includes('timeout')) {
      console.log(`\n  ❌  TIMEOUT (${currentTimeout}ms) — element not found or not ready\n`);
    } else {
      console.log(`\n  ❌  FAILED: ${msg}\n`);
    }
  }
}

// ── print locator validation result ──────────────────────────────────────────

async function printLocatorResult(locator, count, label) {
  if (count === 0) {
    // If timeout > 0, wait and retry once
    if (currentTimeout > 0) {
      console.log(`\n  ⏳  Not found yet, waiting up to ${currentTimeout}ms...`);
      try {
        await locator.first().waitFor({ state: 'attached', timeout: currentTimeout });
        count = await locator.count();
      } catch {
        console.log(`  ❌  NOT FOUND — still 0 elements after ${currentTimeout}ms\n`);
        return;
      }
    } else {
      console.log(`\n  ❌  NOT FOUND — 0 elements matched\n`);
      return;
    }
  }

  if (count > 1) {
    console.log(`\n  ⚠️   AMBIGUOUS — ${count} elements matched (need exactly 1)`);
    const show = Math.min(count, 4);
    for (let i = 0; i < show; i++) {
      const el     = locator.nth(i);
      const tag    = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '?');
      const text   = (await el.innerText().catch(() => '')).trim().substring(0, 50);
      const id     = await el.getAttribute('id').catch(() => '');
      const testid = await el.getAttribute('data-testid').catch(() => '');
      console.log(`     [${i}] <${tag}>${id ? ` #${id}` : ''}${testid ? ` [data-testid="${testid}"]` : ''}${text ? ` "${text}"` : ''}`);
    }
    if (count > 4) console.log(`     ... and ${count - 4} more`);
    console.log('');
    return;
  }

  // exactly 1
  const el       = locator.first();
  const tag      = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '?');
  const elType   = await el.getAttribute('type').catch(() => '');
  const text     = (await el.innerText().catch(() => '')).trim().substring(0, 60);
  const id       = await el.getAttribute('id').catch(() => '');
  const testid   = await el.getAttribute('data-testid').catch(() => '');
  const ph       = await el.getAttribute('placeholder').catch(() => '');
  const visible  = await el.isVisible().catch(() => false);
  const enabled  = await el.isEnabled().catch(() => false);

  console.log(`\n  ✅  FOUND — 1 match`);
  console.log(`     tag      <${tag}${elType ? ` type="${elType}"` : ''}>`);
  if (text)   console.log(`     text     "${text}"`);
  if (id)     console.log(`     id       "${id}"`);
  if (testid) console.log(`     testid   "${testid}"`);
  if (ph)     console.log(`     ph       "${ph}"`);
  console.log(`     visible  ${visible ? '✅ yes' : '❌ no'}`);
  console.log(`     enabled  ${enabled ? '✅ yes' : '❌ no'}`);
  console.log('');

  // highlight in browser
  await el.evaluate(e => {
    const prev = e.getAttribute('style') || '';
    e.setAttribute('style', prev + ';outline:3px solid #e53935!important;outline-offset:3px;background:rgba(229,57,53,0.08)!important');
    setTimeout(() => e.setAttribute('style', prev), 3000);
  }).catch(() => {});
}

// ── main ──────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nLaunching browser...\n');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page    = await context.newPage();

  console.log('────────────────────────────────────────────────────────');
  console.log('  Playwright Shell — type any command or locator');
  console.log('  timeout: instant (type "timeout 3000" to change)');
  console.log('  type "help" for examples');
  console.log('────────────────────────────────────────────────────────\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const prompt = () => process.stdout.write(`[${currentTimeout}ms] > `);
  prompt();

  rl.on('line', async (raw) => {
    const line = raw.trim();
    if (!line) { prompt(); return; }

    history.push(line);

    // ── built-in commands ──
    if (line === 'quit' || line === 'exit') {
      await browser.close(); process.exit(0);

    } else if (line === 'help') {
      console.log(`
  LOCATOR VALIDATION (no action, just check):
    await page.getByTestId('my-id')
    await page.getByRole('button', { name: 'Login' })
    await page.getByLabel('Email')
    await page.getByText('Submit')
    await page.getByPlaceholder('Search...')
    await page.locator('#my-id')
    await page.locator('.my-class')
    #my-id                                  ← CSS shorthand
    .my-class                               ← CSS shorthand
    //button[@type='submit']                ← XPath shorthand

  ACTIONS (actually runs them):
    await page.goto('https://example.com')
    await page.getByRole('button', { name: 'Login' }).click()
    await page.getByLabel('Email').fill('test@test.com')
    await page.getByRole('textbox').press('Enter')
    await page.locator('select#country').selectOption('US')

  TIMEOUT CONTROL:
    timeout 0        instant — fails immediately if not found (default)
    timeout 3000     wait 3 seconds before failing
    timeout 10000    wait 10 seconds

  STEP-THROUGH REPLAY:
    load <file>          load a recorded spec for step-through replay
    step                 run next loaded step
    run                  run all remaining loaded steps
    reset                restart from step 1

  SESSION:
    save                 save session history as a spec file

  OTHER:
    url              show current URL
    reload           reload page
    history          show command history
    quit             exit
`);

    } else if (line === 'url') {
      console.log(`\n  ${page.url()}\n`);

    } else if (line === 'reload') {
      await page.reload({ waitUntil: 'domcontentloaded' });
      console.log('\n  reloaded\n');

    } else if (line === 'history') {
      console.log('');
      history.slice(0, -1).forEach((h, i) => console.log(`  ${String(i + 1).padStart(3)}  ${h}`));
      console.log('');

    } else if (line.startsWith('timeout ')) {
      const val = parseInt(line.slice(8).trim());
      if (isNaN(val) || val < 0) {
        console.log('\n  Usage: timeout <ms>  e.g. timeout 3000\n');
      } else {
        currentTimeout = val;
        console.log(`\n  timeout set to ${val}ms${val === 0 ? ' (instant)' : ''}\n`);
      }

    } else if (line.startsWith('load ')) {
      const fname = line.slice(5).trim();
      try {
        const code = require('fs').readFileSync(fname, 'utf8');
        const match = code.match(/test\([^,]+,\s*async[^{]*\{([\s\S]*)\}\s*\)\s*;?\s*$/);
        if (!match) { console.log('\n  ❌  Could not parse test file — expected test(...) wrapper\n'); }
        else {
          const allSteps = match[1].trim().split('\n')
            .map(l => l.trim())
            .filter(l => l && !l.startsWith('//') && !l.startsWith('const LOCATOR'));
          global.__steps = allSteps;
          global.__stepIdx = 0;
          console.log(`\n  Loaded ${allSteps.length} steps from ${fname}`);
          console.log(`  Commands: "step" (one at a time) | "run" (all remaining) | "reset" (back to start)\n`);
        }
      } catch(e) { console.log(`\n  ❌  ${e.message}\n`); }

    } else if (line === 'step') {
      if (!global.__steps?.length) { console.log('\n  No steps loaded. Use: load <file>\n'); }
      else {
        const s = global.__steps[global.__stepIdx];
        if (s === undefined) { console.log(`\n  All ${global.__steps.length} steps done. Use "reset" to replay.\n`); }
        else {
          console.log(`\n  [${global.__stepIdx + 1}/${global.__steps.length}] ${s}`);
          global.__stepIdx++;
          await runExpression(page, s);
        }
      }

    } else if (line === 'run') {
      if (!global.__steps?.length) { console.log('\n  No steps loaded. Use: load <file>\n'); }
      else {
        while (global.__stepIdx < global.__steps.length) {
          const s = global.__steps[global.__stepIdx];
          console.log(`\n  [${global.__stepIdx + 1}/${global.__steps.length}] ${s}`);
          global.__stepIdx++;
          await runExpression(page, s);
        }
        console.log('\n  All steps complete.\n');
      }

    } else if (line === 'reset') {
      global.__stepIdx = 0;
      console.log(`\n  Reset to step 1 of ${global.__steps?.length || 0}\n`);

    } else if (line === 'save') {
      const skip = new Set(['save','history','url','reload','help','quit','exit','step','run','reset']);
      const cmds = history.slice(0,-1).filter(h => !skip.has(h) && !h.startsWith('load ') && !h.startsWith('timeout '));
      if (!cmds.length) { console.log('\n  Nothing to save.\n'); }
      else {
        const fname = `session-${Date.now()}.spec.js`;
        const body = cmds.map(c => `  ${c.replace(/;?$/, ';')}`).join('\n');
        require('fs').writeFileSync(fname,
          `const { test, expect } = require('@playwright/test');\n\ntest('recorded session', async ({ page }) => {\n${body}\n});\n`);
        console.log(`\n  Saved ${cmds.length} commands to ${fname}\n`);
      }

    } else {
      // ── locator or playwright expression ──
      const selectorType = isRawSelector(line);
      if (selectorType) {
        await runSelector(page, line, selectorType);
      } else {
        await runExpression(page, line);
      }
    }

    prompt();
  });
})();
