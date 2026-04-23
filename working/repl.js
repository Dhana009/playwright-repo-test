/**
 * LOCATOR REPL
 * ─────────────────────────────────────────────────────
 * node repl.js https://your-url.com
 *
 * Paste ANYTHING and it validates immediately:
 *
 *   await page.getByTestId('heading')              ← codegen output
 *   await page.getByRole('button', {name:'Login'}) ← codegen output
 *   page.getByLabel('Email')                       ← without await
 *   getByText('Submit')                            ← shorthand
 *   #my-id                                         ← CSS
 *   .my-class                                      ← CSS
 *   input[name="email"]                            ← CSS attribute
 *   //button[@type='submit']                       ← XPath
 *   (//div[@class='card'])[2]                      ← XPath index
 *
 * Commands:
 *   goto https://...   navigate to a new URL
 *   reload             reload current page
 *   url                show current page URL
 *   quit               exit
 * ─────────────────────────────────────────────────────
 */

const { chromium } = require('playwright');
const readline = require('readline');

const startUrl = process.argv[2];
if (!startUrl) {
  console.log('\nUsage: node repl.js https://your-url.com\n');
  process.exit(1);
}

// ── detect what kind of input this is ────────────────────────────────────────

function classifyInput(raw) {
  const s = raw.trim();

  // XPath — starts with // or (//
  if (s.startsWith('//') || s.startsWith('(//')) return 'xpath';

  // Full playwright await statement — e.g. await page.getBy... or await page.locator(...)
  if (s.startsWith('await ')) return 'playwright-await';

  // page.getBy... or page.locator(...)
  if (s.startsWith('page.')) return 'playwright-page';

  // getBy shorthand — getByRole, getByText, getByLabel, etc.
  if (/^getBy[A-Z]/.test(s)) return 'playwright-getby';

  // locator(...) shorthand
  if (s.startsWith('locator(')) return 'playwright-locator';

  // CSS — anything else is treated as CSS selector
  return 'css';
}

// ── build a Playwright locator from whatever was typed ───────────────────────

async function buildLocator(page, raw) {
  const s   = raw.trim();
  const type = classifyInput(s);

  try {
    switch (type) {
      case 'xpath':
        return page.locator(`xpath=${s}`);

      case 'css':
        return page.locator(s);

      case 'playwright-getby':
        // e.g. getByRole('button', { name: 'Login' })
        return eval(`page.${s}`);

      case 'playwright-locator':
        // e.g. locator('#email')
        return eval(`page.${s}`);

      case 'playwright-page':
        // e.g. page.getByTestId('heading')
        return eval(s);

      case 'playwright-await': {
        // e.g. await page.getByTestId('heading').click()
        // Strip the action (.click(), .fill(), .check(), etc.) — we only want the locator part
        let expr = s.replace(/^await\s+/, '');
        // Remove trailing action calls like .click(), .fill('x'), .type('x'), .check(), .press('Enter')
        expr = expr.replace(/\.(click|fill|type|check|uncheck|press|selectOption|hover|focus|tap|dblclick|dispatchEvent)\s*\([^)]*\)\s*;?\s*$/, '');
        // If still has page. prefix
        return eval(expr);
      }

      default:
        return page.locator(s);
    }
  } catch (e) {
    return { _error: e.message };
  }
}

// ── validate and print result ─────────────────────────────────────────────────

async function validate(page, raw) {
  const result = await buildLocator(page, raw);

  if (result && result._error) {
    console.log(`\n  ❌  Syntax error: ${result._error}\n`);
    return;
  }

  const locator = result;
  let count;

  try {
    count = await locator.count();
  } catch (e) {
    console.log(`\n  ❌  Playwright error: ${e.message}\n`);
    return;
  }

  if (count === 0) {
    console.log(`\n  ❌  NOT FOUND — 0 elements matched\n`);
    return;
  }

  if (count > 1) {
    console.log(`\n  ⚠️   AMBIGUOUS — ${count} elements matched (need exactly 1)`);
    const show = Math.min(count, 4);
    for (let i = 0; i < show; i++) {
      const el   = locator.nth(i);
      const tag  = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '?');
      const text = (await el.innerText().catch(() => '')).trim().substring(0, 50);
      const id   = await el.getAttribute('id').catch(() => '');
      const testid = await el.getAttribute('data-testid').catch(() => '');
      console.log(`     [${i}] <${tag}>${id ? ` #${id}` : ''}${testid ? ` [data-testid="${testid}"]` : ''}${text ? ` "${text}"` : ''}`);
    }
    if (count > 4) console.log(`     ... and ${count - 4} more`);
    console.log('');
    return;
  }

  // ✅ exactly 1
  const el      = locator.first();
  const tag     = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '?');
  const type    = await el.getAttribute('type').catch(() => '');
  const text    = (await el.innerText().catch(() => '')).trim().substring(0, 60);
  const id      = await el.getAttribute('id').catch(() => '');
  const testid  = await el.getAttribute('data-testid').catch(() => '');
  const ph      = await el.getAttribute('placeholder').catch(() => '');
  const visible = await el.isVisible().catch(() => '?');

  console.log(`\n  ✅  VALID — 1 match`);
  console.log(`     <${tag}${type ? ` type="${type}"` : ''}>`);
  if (text)    console.log(`     text        "${text}"`);
  if (id)      console.log(`     id          "${id}"`);
  if (testid)  console.log(`     data-testid "${testid}"`);
  if (ph)      console.log(`     placeholder "${ph}"`);
  console.log(`     visible     ${visible}`);
  console.log('');

  // highlight in browser for 3 seconds
  await el.evaluate(e => {
    const prev = e.getAttribute('style') || '';
    e.setAttribute('style', prev + ';outline:3px solid #e53935!important;outline-offset:3px;background:rgba(229,57,53,0.08)!important');
    setTimeout(() => e.setAttribute('style', prev), 3000);
  }).catch(() => {});
}

// ── main ──────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nLaunching browser...');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page    = await context.newPage();

  console.log(`Going to ${startUrl} ...`);
  try {
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (e) {
    console.log(`❌  Could not load: ${e.message}`);
    await browser.close();
    process.exit(1);
  }

  console.log('\n─────────────────────────────────────────────────────');
  console.log('  Paste any locator — codegen output, CSS, XPath, anything');
  console.log('  Commands: goto <url>  |  reload  |  url  |  quit');
  console.log('─────────────────────────────────────────────────────\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  process.stdout.write('> ');

  rl.on('line', async (raw) => {
    const line = raw.trim();
    if (!line) { process.stdout.write('> '); return; }

    if (line === 'quit' || line === 'exit') {
      await browser.close(); process.exit(0);
    } else if (line === 'reload') {
      await page.reload({ waitUntil: 'domcontentloaded' });
      console.log('  reloaded\n');
    } else if (line === 'url') {
      console.log(`  ${page.url()}\n`);
    } else if (line.startsWith('goto ')) {
      const u = line.slice(5).trim();
      try {
        await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 });
        console.log(`  navigated to ${page.url()}\n`);
      } catch (e) {
        console.log(`  ❌ ${e.message}\n`);
      }
    } else {
      await validate(page, line);
    }

    process.stdout.write('> ');
  });
})();