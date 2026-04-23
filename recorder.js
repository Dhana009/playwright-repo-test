/**
 * Playwright Locator Recorder
 * ─────────────────────────────────────────────────────────────────
 * STEP 1: Record  — click elements in browser, captures raw DOM data
 * STEP 2: Review  — see your recorded steps, remove unwanted ones
 * STEP 3: Analyse — generates ALL possible locators, validates each
 *                   falls back to XPath/CSS if nothing else works
 * STEP 4: Output  — confirmed locators ready for your POM
 *
 * Usage:  node recorder.js https://your-site.com
 *
 * During recording type:
 *   done     stop recording, go to review
 *   cancel   exit
 */

const { chromium } = require('playwright');
const { expect }   = require('@playwright/test');
const readline     = require('readline');
const fs           = require('fs');

const url = process.argv[2];
if (!url) {
  console.log('\nUsage: node recorder.js https://your-site.com\n');
  process.exit(1);
}

const rl  = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ── inject capture using exposeBinding (survives navigations) ─────────────────

async function injectCapture(context, onCapture) {
  await context.exposeBinding('__recordClick', (_source, data) => {
    onCapture(data);
  });

  await context.addInitScript(() => {
    document.addEventListener('click', function (e) {
      if (typeof window.__recordClick !== 'function') return;

      const el = e.target;

      const parents = [];
      let cur = el.parentElement;
      for (let i = 0; i < 4 && cur && cur.tagName !== 'BODY'; i++) {
        parents.push({
          tag       : cur.tagName.toLowerCase(),
          id        : cur.id || '',
          className : typeof cur.className === 'string' ? cur.className : '',
          testid    : cur.getAttribute('data-testid') || '',
          childIndex: Array.from(cur.children).indexOf(el),
        });
        cur = cur.parentElement;
      }

      const dataAttrs = {};
      for (const attr of el.attributes) {
        if (attr.name.startsWith('data-')) dataAttrs[attr.name] = attr.value;
      }

      const siblingIndex = el.parentElement
        ? Array.from(el.parentElement.children).indexOf(el) : -1;

      function absXPath(node) {
        if (node.id) return '//*[@id="' + node.id + '"]';
        const parts = [];
        let n = node;
        while (n && n.nodeType === 1) {
          let idx = 1, sib = n.previousElementSibling;
          while (sib) { if (sib.tagName === n.tagName) idx++; sib = sib.previousElementSibling; }
          parts.unshift(n.tagName.toLowerCase() + (idx > 1 ? '[' + idx + ']' : ''));
          n = n.parentElement;
        }
        return '/' + parts.join('/');
      }

      window.__recordClick({
        tag          : el.tagName.toLowerCase(),
        id           : el.id || '',
        className    : typeof el.className === 'string' ? el.className : '',
        testid       : el.getAttribute('data-testid') || el.getAttribute('data-test-id') || el.getAttribute('data-qa') || '',
        text         : (el.innerText || el.textContent || '').trim().substring(0, 100),
        placeholder  : el.getAttribute('placeholder') || '',
        ariaLabel    : el.getAttribute('aria-label') || '',
        role         : el.getAttribute('role') || '',
        inputType    : el.getAttribute('type') || '',
        name         : el.getAttribute('name') || '',
        href         : el.getAttribute('href') || '',
        dataAttrs    : dataAttrs,
        siblingIndex : siblingIndex,
        parents      : parents,
        absoluteXPath: absXPath(el),
      });

      const prev = el.getAttribute('style') || '';
      el.setAttribute('style', prev + ';outline:3px solid #00e676!important;outline-offset:2px');
      setTimeout(() => el.setAttribute('style', prev), 800);

    }, true);
  });
}

// ── generate all locator candidates from captured data ────────────────────────

function esc(s) {
  return (s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"');
}

function generateAllLocators(d) {
  const out = [];
  const { tag, id, className, testid, text, placeholder, ariaLabel,
          role, inputType, name, dataAttrs, siblingIndex, parents, absoluteXPath } = d;

  if (testid) {
    out.push({ p:1, label:'getByTestId',       expr:`page.getByTestId('${esc(testid)}')` });
    out.push({ p:1, label:'CSS [data-testid]', expr:`page.locator('[data-testid="${esc(testid)}"]')` });
  }
  if (ariaLabel) {
    out.push({ p:2, label:'getByLabel',        expr:`page.getByLabel('${esc(ariaLabel)}')` });
    out.push({ p:2, label:'CSS [aria-label]',  expr:`page.locator('[aria-label="${esc(ariaLabel)}"]')` });
  }
  const tagRoleMap = { button:'button',a:'link',input:'textbox',textarea:'textbox',
    select:'combobox',h1:'heading',h2:'heading',h3:'heading',h4:'heading',h5:'heading',h6:'heading' };
  const resolvedRole = role || tagRoleMap[tag];
  if (resolvedRole && (ariaLabel || text)) {
    out.push({ p:3, label:'getByRole', expr:`page.getByRole('${resolvedRole}', { name: '${esc((ariaLabel||text).substring(0,60))}' })` });
  }
  if (placeholder) {
    out.push({ p:4, label:'getByPlaceholder',  expr:`page.getByPlaceholder('${esc(placeholder)}')` });
    out.push({ p:4, label:'CSS [placeholder]', expr:`page.locator('[placeholder="${esc(placeholder)}"]')` });
  }
  if (id) {
    out.push({ p:5, label:'CSS #id',   expr:`page.locator('#${id}')` });
    out.push({ p:5, label:'XPath @id', expr:`page.locator('xpath=//*[@id="${id}"]')` });
  }
  if (name) {
    out.push({ p:6, label:'CSS [name]',   expr:`page.locator('${tag}[name="${esc(name)}"]')` });
    out.push({ p:6, label:'XPath @name',  expr:`page.locator('xpath=//${tag}[@name="${esc(name)}"]')` });
  }
  for (const [attr, val] of Object.entries(dataAttrs || {})) {
    if (['data-testid','data-test-id','data-qa'].includes(attr)) continue;
    out.push({ p:7, label:`CSS ${attr}`,   expr:`page.locator('[${attr}="${esc(val)}"]')` });
    out.push({ p:7, label:`XPath ${attr}`, expr:`page.locator('xpath=//${tag}[@${attr}="${esc(val)}"]')` });
  }
  if (className) {
    const skip = new Set(['active','selected','disabled','hover','focus','open','show','visible','hidden']);
    const cls  = className.split(/\s+/).filter(c => c.length > 2 && !skip.has(c));
    cls.slice(0,3).forEach(c => out.push({ p:8, label:`CSS .${c}`, expr:`page.locator('.${c}')` }));
    if (cls.length >= 2)
      out.push({ p:8, label:'CSS multi-class', expr:`page.locator('.${cls[0]}.${cls[1]}')` });
  }
  if (text && text.length > 1 && text.length < 30 && !/\d{1,2}[:/]\d{2}/.test(text) && !/^\d+$/.test(text)) {
    out.push({ p:9, label:'getByText',    expr:`page.getByText('${esc(text)}', { exact: true })` });
    out.push({ p:9, label:'CSS has-text', expr:`page.locator('${tag}:has-text("${esc(text)}")')` });
  }
  if (parents && parents.length > 0) {
    const par = parents[0];
    if (par.id) {
      out.push({ p:10, label:'rel XPath parent#id', expr:`page.locator('xpath=//*[@id="${par.id}"]//${tag}')` });
      out.push({ p:10, label:'CSS parent#id child',  expr:`page.locator('#${par.id} ${tag}')` });
    }
    if (par.testid) {
      out.push({ p:10, label:'rel XPath parent testid', expr:`page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')` });
      out.push({ p:10, label:'CSS parent testid child',  expr:`page.locator('[data-testid="${par.testid}"] ${tag}')` });
    }
    if (siblingIndex >= 0 && par.className) {
      const pCls = par.className.split(/\s+/)[0];
      if (pCls)
        out.push({ p:10, label:'CSS nth-child', expr:`page.locator('.${pCls} > ${tag}:nth-child(${siblingIndex+1})')` });
    }
  }
  if (absoluteXPath)
    out.push({ p:11, label:'absolute XPath', expr:`page.locator('xpath=${absoluteXPath}')` });
  if (inputType)
    out.push({ p:11, label:'CSS tag+type', expr:`page.locator('${tag}[type="${inputType}"]')` });

  return out;
}

// ── validate one locator ──────────────────────────────────────────────────────

async function validate(page, expr) {
  try {
    const F = Object.getPrototypeOf(async function(){}).constructor;
    const locator = await new F('page', `return ${expr}`)(page);
    const count   = await locator.count();
    if (count === 1) {
      return { ok:true, count,
               visible: await locator.isVisible().catch(()=>false),
               enabled: await locator.isEnabled().catch(()=>false) };
    }
    return { ok:false, count };
  } catch (e) {
    return { ok:false, count:0, error: e.message.split('\n')[0] };
  }
}

async function highlight(page, expr) {
  try {
    const F = Object.getPrototypeOf(async function(){}).constructor;
    const l = await new F('page', `return ${expr}`)(page);
    await l.first().evaluate(el => {
      const p = el.getAttribute('style')||'';
      el.setAttribute('style', p+';outline:3px solid #e53935!important;outline-offset:3px;background:rgba(229,57,53,0.08)!important');
      setTimeout(()=>el.setAttribute('style',p), 3000);
    });
  } catch(_){}
}

// ── STEP 1: Record ────────────────────────────────────────────────────────────

function doRecord() {
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  RECORDING — click any element in browser (green flash = captured)');
  console.log('  Type "done" to finish, "cancel" to exit');
  console.log('────────────────────────────────────────────────────────\n');

  const recorded = [];
  let stepNum    = 1;

  global.__onCapture = (data) => {
    recorded.push(data);
    const preview = data.text
      ? `"${data.text.substring(0,50)}"`
      : data.placeholder ? `placeholder="${data.placeholder}"`
      : data.id          ? `#${data.id}`
      : `<${data.tag}>`;
    process.stdout.write('\r\x1b[K');
    console.log(`  [${stepNum++}] captured <${data.tag}> ${preview}`);
    process.stdout.write('  > ');
  };

  process.stdout.write('  > ');

  return new Promise(resolve => {
    const handler = (line) => {
      const cmd = line.trim().toLowerCase();
      if (cmd === 'cancel') { rl.removeListener('line', handler); resolve(null); }
      else if (cmd === 'done') { rl.removeListener('line', handler); resolve(recorded); }
    };
    rl.on('line', handler);
  });
}

// ── STEP 2: Review ────────────────────────────────────────────────────────────

async function doReview(recorded) {
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  REVIEW — recorded steps');
  console.log('────────────────────────────────────────────────────────\n');
  recorded.forEach((r, i) => {
    const p = r.text ? `"${r.text.substring(0,50)}"` : r.placeholder ? `placeholder="${r.placeholder}"` : r.id ? `#${r.id}` : `<${r.tag}>`;
    console.log(`  [${i+1}] <${r.tag}> ${p}`);
  });
  console.log('\n  Numbers to REMOVE (e.g. "2 4"), or Enter to keep all:\n');
  const input = (await ask('  remove> ')).trim();
  if (!input) return recorded;
  const toRemove = new Set(input.split(/[\s,]+/).map(n=>parseInt(n)-1).filter(n=>!isNaN(n)));
  const kept = recorded.filter((_,i)=>!toRemove.has(i));
  console.log(`\n  Kept ${kept.length} steps.\n`);
  return kept;
}

// ── STEP 3: Analyse ───────────────────────────────────────────────────────────

async function doAnalyse(page, recorded) {
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  ANALYSING — testing all locator strategies...');
  console.log('────────────────────────────────────────────────────────\n');

  const results = [];

  for (let i = 0; i < recorded.length; i++) {
    const data       = recorded[i];
    const candidates = generateAllLocators(data);
    const preview    = (data.text||data.placeholder||`<${data.tag}>`).substring(0,40);

    console.log(`  Step ${i+1}: <${data.tag}> ${preview}`);
    console.log(`  Testing ${candidates.length} strategies...\n`);

    const valid = [], invalid = [];

    for (const c of candidates) {
      const r    = await validate(page, c.expr);
      const icon = r.ok ? '  ✅' : '  ❌';
      const cnt  = `count:${r.count}`;
      console.log(`${icon}  [P${c.p}] ${c.label.padEnd(26)} ${cnt.padEnd(9)} ${c.expr.substring(0,65)}`);
      (r.ok ? valid : invalid).push({ ...c, ...r });
    }

    const best = valid.sort((a,b)=>a.p-b.p)[0] || null;

    if (best) {
      console.log(`\n  ★  BEST → [P${best.p}] ${best.label}`);
      console.log(`     ${best.expr}`);
      console.log(`     visible:${best.visible?'✅':'❌'}  enabled:${best.enabled?'✅':'❌'}`);
      await highlight(page, best.expr);
    } else {
      console.log('\n  ⚠️  NO UNIQUE LOCATOR FOUND');
      console.log(`  absoluteXPath: ${data.absoluteXPath}`);
      console.log('  → May be inside iframe/shadow DOM, or fully dynamic content');
    }

    console.log('\n' + '─'.repeat(56) + '\n');
    results.push({ step:i+1, data, valid, invalid, best });
  }

  return results;
}

// ── STEP 4: Output ────────────────────────────────────────────────────────────

async function doOutput(results, targetUrl) {
  console.log('────────────────────────────────────────────────────────');
  console.log('  OUTPUT\n');

  const lines = [
    `// Auto-generated locators — ${new Date().toLocaleString()}`,
    `// Page: ${targetUrl}`,
    ``,
    `module.exports = {`,
  ];

  results.forEach(r => {
    const preview = (r.data.text||r.data.placeholder||r.data.tag).substring(0,40);
    lines.push(`  // step ${r.step}: ${preview}`);
    if (r.best) {
      lines.push(`  step${r.step}: (page) => page.${r.best.expr.replace(/^page\./,'')},`);
    } else {
      lines.push(`  step${r.step}: null, // ⚠️ no locator found — fix manually`);
    }
    lines.push('');
  });
  lines.push(`};`);

  console.log(lines.join('\n'));
  fs.writeFileSync('locators.js', lines.join('\n'));
  console.log('\n  ✅  Saved to locators.js\n');

  console.log('  All valid options per step:\n');
  results.forEach(r => {
    const preview = (r.data.text||r.data.placeholder||r.data.tag).substring(0,40);
    console.log(`  Step ${r.step} — ${preview}`);
    if (r.valid.length === 0) {
      console.log('    ⚠️  none found');
    } else {
      r.valid.forEach(v => {
        const star = v.expr === r.best?.expr ? '★' : ' ';
        console.log(`   ${star} [P${v.p}] ${v.label.padEnd(24)} ${v.expr}`);
      });
    }
    console.log('');
  });
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nLaunching browser...');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page    = await context.newPage();

  // inject BEFORE goto — survives all navigations automatically
  await injectCapture(context, (data) => {
    if (global.__onCapture) global.__onCapture(data);
  });

  console.log(`Going to ${url}...\n`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

  try {
    const raw = await doRecord();
    if (!raw || raw.length === 0) {
      console.log('\n  Nothing recorded.\n');
      await browser.close(); rl.close(); return;
    }

    const confirmed = await doReview(raw);
    if (confirmed.length === 0) {
      console.log('\n  Nothing to analyse.\n');
      await browser.close(); rl.close(); return;
    }

    const results = await doAnalyse(page, confirmed);
    await doOutput(results, url);

  } catch (e) {
    console.error('\nError:', e.message);
  }

  await browser.close();
  rl.close();
})();