/**
 * Playwright Interactive REPL
 * ─────────────────────────────────────────────────────────────────
 * node shell.js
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
 *   help             ← show this help
 *   quit             ← exit
 * ─────────────────────────────────────────────────────────────────
 */

const { chromium } = require('playwright');
const readline = require('readline');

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

// ── run a full playwright expression ─────────────────────────────────────────

async function runExpression(page, raw) {
  // strip trailing semicolon
  let expr = raw.trim().replace(/;$/, '');

  // Check if this is a locator-only expression (no action at the end)
  // e.g. "await page.getByTestId('x')" with no .click() etc.
  const actionPattern = /\.(click|fill|type|check|uncheck|press|selectOption|hover|focus|tap|dblclick|clear|waitFor|screenshot)\s*\(/;
  const isLocatorOnly = !actionPattern.test(expr);

  if (isLocatorOnly) {
    // Just validate — check count, visibility, etc.
    let locatorExpr = expr.replace(/^await\s+/, '').replace(/^page\./, '');

    let locator;
    try {
      if (locatorExpr.startsWith('page.')) {
        locator = eval(locatorExpr);
      } else {
        locator = eval(`page.${locatorExpr}`);
      }
    } catch (e) {
      console.log(`\n  ❌  Syntax error: ${e.message}\n`);
      return;
    }

    let count;
    try {
      count = await locator.count();
    } catch (e) {
      console.log(`\n  ❌  Error: ${e.message}\n`);
      return;
    }

    await printLocatorResult(locator, count, expr);
    return;
  }

  // Has an action — actually execute it, but with our timeout
  // Inject timeout into the action if not already set
  let execExpr = expr;

  // For actions that accept options, inject timeout
  execExpr = execExpr.replace(
    /\.(click|fill|check|uncheck|hover|focus|tap|dblclick|press|selectOption|clear)\s*\(([^)]*)\)/g,
    (match, action, args) => {
      const hasTimeout = args.includes('timeout');
      if (hasTimeout) return match;
      const newArgs = args.trim()
        ? args.trimEnd().replace(/,?\s*$/, '') + `, { timeout: ${currentTimeout} }`
        : `{ timeout: ${currentTimeout} }`;
      return `.${action}(${newArgs})`;
    }
  );

  // page.goto needs waitUntil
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
    await eval(execExpr);
    const ms = Date.now() - start;

    // figure out what action was taken
    const actionMatch = execExpr.match(/\.(click|fill|type|check|uncheck|press|selectOption|hover|focus|tap|dblclick|clear|goto|reload|waitFor)\s*\(/);
    const action = actionMatch ? actionMatch[1] : 'done';

    if (action === 'goto') {
      console.log(`\n  ✅  navigated → ${page.url()}  (${ms}ms)\n`);
    } else if (action === 'fill' || action === 'type') {
      console.log(`\n  ✅  ${action} done  (${ms}ms)\n`);
    } else {
      console.log(`\n  ✅  ${action} done  (${ms}ms)\n`);
    }
  } catch (e) {
    const msg = e.message.split('\n')[0]; // first line only, cleaner
    if (msg.includes('Timeout') || msg.includes('timeout')) {
      console.log(`\n  ❌  TIMEOUT (${currentTimeout}ms) — element not found or not ready`);
      console.log(`     ${msg.substring(0, 120)}\n`);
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