/**
 * Playwright Locator Recorder — v4 (clean rewrite)
 *
 * KEY INSIGHT: validate locators IMMEDIATELY when you click,
 * while the page is in the exact state needed. Not on fresh reload.
 *
 * node recorder.js https://your-site.com
 */

const { chromium } = require('playwright');
const { expect }   = require('@playwright/test');
const { spawnSync } = require('child_process');
const readline      = require('readline');
const fs            = require('fs');

const url = process.argv[2];
if (!url) { console.log('\nUsage: node recorder.js https://your-site.com\n'); process.exit(1); }

const rl  = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ─── helpers ──────────────────────────────────────────────────────────────────

function esc(s) {
  return (s||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/"/g,'\\"');
}

// Validate: count visible matches. Returns best expr or null.
async function findBestLocator(page, data) {
  const candidates = buildCandidates(data);
  const valid = [];

  for (const c of candidates) {
    try {
      const F   = Object.getPrototypeOf(async function(){}).constructor;
      const loc = await new F('page', `return ${c.expr}`)(page);
      const total = await loc.count();
      if (total === 0) continue;

      // count only visible ones
      const visLoc  = loc.filter({ visible: true });
      const visCount = await visLoc.count();

      if (visCount === 1) {
        const enabled = await visLoc.isEnabled().catch(() => false);
        const finalExpr = `${c.expr}.filter({ visible: true })`;
        valid.push({ ...c, expr: finalExpr, total, visCount, enabled });
      } else if (visCount > 1) {
        // multiple visible matches — try .first() as last resort
        // this is better than nothing for unique-in-context elements
        const firstLoc = visLoc.first();
        const isEnabled = await firstLoc.isEnabled().catch(() => false);
        // only use .first() for non-interactive elements (headings, labels, divs)
        // never for inputs/buttons where .first() could pick the wrong one
        const tag = (await firstLoc.evaluate(el => el.tagName).catch(()=>'')) .toLowerCase();
        if (['div','p','span','h1','h2','h3','h4','label'].includes(tag)) {
          const finalExpr = `${c.expr}.filter({ visible: true }).first()`;
          valid.push({ ...c, expr: finalExpr, total, visCount:1, enabled:isEnabled, usedFirst:true });
        }
      }
    } catch(_) {}
  }

  // return best (lowest priority number)
  return valid.sort((a,b) => a.p - b.p)[0] || null;
}

function buildCandidates(d) {
  const o = [];
  const { tag,id,className,testid,text,placeholder,ariaLabel,
          role,inputType,name,dataAttrs,siblingIndex,parents,absoluteXPath } = d;

  if (testid) {
    o.push({p:1, label:'getByTestId',     expr:`page.getByTestId('${esc(testid)}')`});
    o.push({p:1, label:'CSS [testid]',    expr:`page.locator('[data-testid="${esc(testid)}"]')`});
  }
  if (ariaLabel) {
    o.push({p:2, label:'getByLabel',      expr:`page.getByLabel('${esc(ariaLabel)}')`});
    o.push({p:2, label:'CSS aria-label',  expr:`page.locator('[aria-label="${esc(ariaLabel)}"]')`});
  }
  const roleMap = {button:'button',a:'link',input:'textbox',textarea:'textbox',
    select:'combobox',h1:'heading',h2:'heading',h3:'heading',h4:'heading',h5:'heading',h6:'heading'};
  const rr = role || roleMap[tag];
  if (rr && (ariaLabel||text))
    o.push({p:3, label:'getByRole', expr:`page.getByRole('${rr}', { name: '${esc((ariaLabel||text).substring(0,60))}' })`});
  if (placeholder) {
    o.push({p:4, label:'getByPlaceholder', expr:`page.getByPlaceholder('${esc(placeholder)}')`});
    o.push({p:4, label:'CSS placeholder',  expr:`page.locator('[placeholder="${esc(placeholder)}"]')`});
  }
  if (id) {
    o.push({p:5, label:'CSS #id',   expr:`page.locator('#${id}')`});
    o.push({p:5, label:'XPath @id', expr:`page.locator('xpath=//*[@id="${id}"]')`});
  }
  if (name) {
    o.push({p:6, label:'CSS [name]',  expr:`page.locator('${tag}[name="${esc(name)}"]')`});
    o.push({p:6, label:'XPath @name', expr:`page.locator('xpath=//${tag}[@name="${esc(name)}"]')`});
  }
  for (const [a,v] of Object.entries(dataAttrs||{})) {
    if (['data-testid','data-test-id','data-qa'].includes(a)) continue;
    o.push({p:7, label:`CSS ${a}`,   expr:`page.locator('[${a}="${esc(v)}"]')`});
    o.push({p:7, label:`XPath ${a}`, expr:`page.locator('xpath=//${tag}[@${a}="${esc(v)}"]')`});
  }
  if (className) {
    const skip = new Set(['active','selected','disabled','hover','focus','open','show','visible','hidden',
      '__rec_h','__rec_hover']); // exclude our own recorder classes
    const cls  = className.split(/\s+/).filter(c => c.length > 2 && !skip.has(c) && !c.startsWith('__rec'));
    cls.slice(0,3).forEach(c => o.push({p:8, label:`CSS .${c}`, expr:`page.locator('.${c}')`}));
    if (cls.length >= 2)
      o.push({p:8, label:'CSS multi-class', expr:`page.locator('.${cls[0]}.${cls[1]}')`});
  }
  if (text && text.length > 1 && text.length < 30 && !/\d{1,2}[:/]\d{2}/.test(text) && !/^\d+$/.test(text)) {
    o.push({p:9, label:'getByText',    expr:`page.getByText('${esc(text)}', { exact: true })`});
    o.push({p:9, label:'CSS has-text', expr:`page.locator('${tag}:has-text("${esc(text)}")')`});
  }
  if (parents && parents.length > 0) {
    const par = parents[0];
    if (par.id) {
      o.push({p:10, label:'rel XPath parent#id', expr:`page.locator('xpath=//*[@id="${par.id}"]//${tag}')`});
      o.push({p:10, label:'CSS parent#id child',  expr:`page.locator('#${par.id} ${tag}')`});
    }
    if (par.testid) {
      o.push({p:10, label:'rel XPath p.testid',   expr:`page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')`});
      o.push({p:10, label:'CSS p.testid child',   expr:`page.locator('[data-testid="${par.testid}"] ${tag}')`});
    }
    if (siblingIndex >= 0 && par.className) {
      const pc = par.className.split(/\s+/).find(c => c.length > 2);
      if (pc) o.push({p:10, label:'CSS nth-child', expr:`page.locator('.${pc} > ${tag}:nth-child(${siblingIndex+1})')`});
    }
  }
  if (absoluteXPath)
    o.push({p:11, label:'absolute XPath', expr:`page.locator('xpath=${absoluteXPath}')`});
  if (inputType)
    o.push({p:11, label:'CSS tag+type', expr:`page.locator('${tag}[type="${inputType}"]')`});

  return o;
}

// ─── INJECT ───────────────────────────────────────────────────────────────────

async function injectCapture(context, onCapture) {
  await context.exposeBinding('__recClick', (_s, d) => onCapture({...d, _event:'click'}));
  await context.exposeBinding('__recFill',  (_s, d) => onCapture({...d, _event:'fill', fillVal:d.fillValue}));

  await context.addInitScript(() => {
    let tip = null, hoverEl = null;

    function injectUI() {
      if (document.getElementById('__rec_tip')) return;
      const s = document.createElement('style');
      s.textContent = `
        .__rec_h{outline:2px solid #2979ff!important;outline-offset:2px!important;
          background:rgba(41,121,255,0.07)!important;cursor:crosshair!important;}
        #__rec_tip{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);
          background:#1a237e;color:#fff;font:13px/1.4 monospace;padding:6px 14px;
          border-radius:6px;z-index:2147483647;pointer-events:none;white-space:nowrap;
          max-width:90vw;overflow:hidden;text-overflow:ellipsis;}
      `;
      document.head.appendChild(s);
      tip = document.createElement('div');
      tip.id = '__rec_tip'; tip.style.display = 'none';
      document.body.appendChild(tip);
    }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', injectUI);
    else injectUI();

    function getPreview(el) {
      const tag=el.tagName.toLowerCase(), id=el.id?`#${el.id}`:'';
      const tid=el.getAttribute('data-testid')?`[testid="${el.getAttribute('data-testid')}"]`:'';
      const cls=typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\s+/).slice(0,2).join('.'):'';
      return `<${tag}${id||tid||cls}> ${(el.innerText||'').trim().substring(0,40)}`;
    }
    function getParents(el) {
      const a=[]; let c=el.parentElement;
      for(let i=0;i<4&&c&&c.tagName!=='BODY';i++){
        a.push({tag:c.tagName.toLowerCase(),id:c.id||'',
          className:typeof c.className==='string'?c.className:'',
          testid:c.getAttribute('data-testid')||'',childIndex:Array.from(c.children).indexOf(el)});
        c=c.parentElement;
      }
      return a;
    }
    function getDataAttrs(el){const d={};for(const a of el.attributes)if(a.name.startsWith('data-'))d[a.name]=a.value;return d;}
    function absXPath(n){
      if(n.id)return'//*[@id="'+n.id+'"]';
      const p=[];let x=n;
      while(x&&x.nodeType===1){let idx=1,s=x.previousElementSibling;
        while(s){if(s.tagName===x.tagName)idx++;s=s.previousElementSibling;}
        p.unshift(x.tagName.toLowerCase()+(idx>1?'['+idx+']':''));x=x.parentElement;}
      return'/'+p.join('/');
    }
    function elData(el){
      return{tag:el.tagName.toLowerCase(),id:el.id||'',
        className:typeof el.className==='string'?el.className:'',
        testid:el.getAttribute('data-testid')||el.getAttribute('data-test-id')||el.getAttribute('data-qa')||'',
        text:(el.innerText||el.textContent||'').trim().substring(0,100),
        placeholder:el.getAttribute('placeholder')||'',ariaLabel:el.getAttribute('aria-label')||'',
        role:el.getAttribute('role')||'',inputType:el.getAttribute('type')||'',
        name:el.getAttribute('name')||'',href:el.getAttribute('href')||'',
        dataAttrs:getDataAttrs(el),
        siblingIndex:el.parentElement?Array.from(el.parentElement.children).indexOf(el):-1,
        parents:getParents(el),absoluteXPath:absXPath(el)};
    }
    function flash(el,color,bg){
      const p=el.getAttribute('style')||'';
      el.classList.remove('__rec_h');
      el.setAttribute('style',p+`;outline:3px solid ${color}!important;background:${bg}!important`);
      setTimeout(()=>el.setAttribute('style',p),1000);
    }

    document.addEventListener('mouseover',e=>{
      const el=e.target;if(el.id==='__rec_tip')return;
      if(hoverEl&&hoverEl!==el)hoverEl.classList.remove('__rec_h');
      hoverEl=el;el.classList.add('__rec_h');
      if(!tip)injectUI();
      if(tip){tip.textContent=getPreview(el);tip.style.display='block';}
    },true);
    document.addEventListener('mouseout',e=>{
      e.target.classList.remove('__rec_h');
      if(tip)tip.style.display='none';
    },true);

    document.addEventListener('click',e=>{
      if(typeof window.__recClick!=='function')return;
      const el=e.target;if(el.id==='__rec_tip')return;
      window.__recClick(elData(el));
      flash(el,'#00e676','rgba(0,230,118,0.12)');
    },true);

    document.addEventListener('change',e=>{
      if(typeof window.__recFill!=='function')return;
      const el=e.target;
      const tag=el.tagName.toLowerCase();
      if(!['input','textarea','select'].includes(tag))return;
      if(el.type==='checkbox'||el.type==='radio')return;
      const d=elData(el);
      d.fillValue=tag==='select'?(el.options[el.selectedIndex]?.value||el.value):el.value;
      window.__recFill(d);
      flash(el,'#ffd600','rgba(255,214,0,0.12)');
    },true);
  });
}

// ─── RECORD: capture + validate immediately ───────────────────────────────────

function doRecord(page) {
  let mode='click', fillVal='', paused=false;
  const steps=[];
  let stepNum=1;

  const modeStr = () => mode==='fill' ? `2:fill("${fillVal||'?'}")` :
    {click:'1:click','assert-visible':'3:assert-visible','assert-text':'4:assert-text','assert-enabled':'5:assert-enabled'}[mode]||mode;
  const prompt  = () => process.stdout.write(`  [${modeStr()}] > `);

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  RECORDING  (blue hover | green=click | yellow=fill)');
  console.log('  1:click  2:fill  3:assert-visible  4:assert-text  5:assert-enabled');
  console.log('  pause / resume / done / cancel');
  console.log('════════════════════════════════════════════════════════\n');

  // This callback fires immediately on each click/fill in browser
  // We validate the locator RIGHT NOW while the page is in the correct state
  global.__onCapture = async (data) => {
    if (paused) return;

    const effectiveMode = data._event==='fill' ? 'fill' : mode;
    const effectiveFill = data._event==='fill' ? (data.fillVal||'') : fillVal;

    process.stdout.write('\r\x1b[K');
    process.stdout.write(`  validating step ${stepNum}...`);

    // VALIDATE NOW — page is in the right state
    const best = await findBestLocator(page, data);

    process.stdout.write('\r\x1b[K');

    const preview = (data.text||data.placeholder||`<${data.tag}>`).substring(0,40).replace(/\n/g,' ');
    const modeIcon = effectiveMode==='fill' ? `[2] fill("${effectiveFill}")` : `[${modeStr()}]`;

    if (best) {
      console.log(`  [${String(stepNum).padStart(2)}] ✅ ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       locator: ${best.expr}`);
    } else {
      console.log(`  [${String(stepNum).padStart(2)}] ⚠️  ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       NO UNIQUE VISIBLE LOCATOR — element may need parent context`);
    }

    steps.push({ mode:effectiveMode, fillVal:effectiveFill, data, best });
    stepNum++;

    if (data._event!=='fill') { mode='click'; fillVal=''; }
    console.log('');
    prompt();
  };

  prompt();

  return new Promise(resolve => {
    const h = async (line) => {
      const cmd = line.trim().toLowerCase();
      if (cmd==='cancel') { rl.removeListener('line',h); global.__onCapture=null; resolve(null); return; }
      if (cmd==='done')   { rl.removeListener('line',h); global.__onCapture=null; resolve(steps); return; }
      if (cmd==='pause')  { paused=true;  console.log('  ⏸  PAUSED'); prompt(); return; }
      if (cmd==='resume') { paused=false; console.log('  ▶️  RECORDING'); prompt(); return; }

      const numMap={'1':'click','2':'fill','3':'assert-visible','4':'assert-text','5':'assert-enabled'};
      const resolved = numMap[cmd]||cmd;

      if (['click','assert-visible','assert-text','assert-enabled'].includes(resolved)) {
        mode=resolved; fillVal=''; console.log(`  mode: ${mode}`); prompt(); return;
      }
      if (resolved==='fill') {
        mode='fill';
        const v = await ask('  Value to fill: ');
        fillVal=v.trim(); console.log(`  mode: fill("${fillVal}")`); prompt(); return;
      }
      prompt();
    };
    rl.on('line', h);
  });
}

// ─── REVIEW ───────────────────────────────────────────────────────────────────

async function doReview(steps) {
  // deduplicate: click followed immediately by fill on same element → keep fill only
  const deduped = [];
  for (let i=0; i<steps.length; i++) {
    const cur=steps[i], next=steps[i+1];
    const sameEl = next && cur.data.absoluteXPath===next.data.absoluteXPath;
    if (cur.mode==='click' && sameEl && (next.mode==='fill'||next.data._event==='fill')) continue;
    if (cur.mode==='click' && sameEl && next.mode==='click') continue;
    deduped.push(cur);
  }
  if (deduped.length < steps.length)
    console.log(`\n  Auto-removed ${steps.length-deduped.length} redundant step(s)`);

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  REVIEW\n');
  deduped.forEach((s,i) => {
    const p = (s.data.text||s.data.placeholder||`<${s.data.tag}>`).substring(0,40).replace(/\n/g,' ');
    const ml = s.mode==='fill'?`fill("${s.fillVal}")`:s.mode;
    const ok = s.best ? '✅' : '⚠️ ';
    console.log(`  [${String(i+1).padStart(2)}] ${ok} ${ml.padEnd(24)} ${p}`);
    if (s.best) console.log(`       ${s.best.expr}`);
    else        console.log(`       NO LOCATOR — will be skipped`);
  });

  console.log('\n  Numbers to REMOVE (e.g. "2 4"), or Enter to keep all:\n');
  const input = (await ask('  remove> ')).trim();
  if (!input) return deduped;
  const rem = new Set(input.split(/[\s,]+/).map(n=>parseInt(n)-1).filter(n=>!isNaN(n)));
  return deduped.filter((_,i)=>!rem.has(i));
}

// ─── GENERATE TEST ────────────────────────────────────────────────────────────

function buildTest(steps, targetUrl) {
  const lines = [
    `// Auto-generated Playwright test — ${new Date().toLocaleString()}`,
    `// Page: ${targetUrl}`,
    ``,
    `const { test, expect } = require('@playwright/test');`,
    ``,
    `// Locator alternatives for self-healing`,
    `const LOCATOR_MAP = ${JSON.stringify(
      Object.fromEntries(steps.map((s,i) => [`step${i+1}`, buildCandidates(s.data).map(c=>c.expr)])),
      null, 2
    )};`,
    ``,
    `test('recorded user flow', async ({ page }) => {`,
    `  await page.goto('${targetUrl}', { waitUntil: 'domcontentloaded' });`,
    ``
  ];

  steps.forEach((s, idx) => {
    const preview = (s.data.text||s.data.placeholder||s.data.tag).substring(0,40).replace(/\n/g,' ');
    lines.push(`  // step ${idx+1}: ${preview}`);

    if (!s.best) {
      lines.push(`  // ⚠️  NO LOCATOR — skipped`);
    } else {
      const loc  = s.best.expr;
      const next = steps[idx+1];

      switch(s.mode) {
        case 'fill':
          lines.push(s.data.tag==='select'
            ? `  await ${loc}.selectOption('${esc(s.fillVal||'')}');`
            : `  await ${loc}.fill('${esc(s.fillVal||'')}');`);
          break;
        case 'assert-visible':
          lines.push(`  await expect(${loc}).toBeVisible({ timeout:10000 });`); break;
        case 'assert-text':
          lines.push(`  await expect(${loc}).toContainText('${esc((s.data.text||'').trim().substring(0,80))}', { timeout:10000 });`); break;
        case 'assert-enabled':
          lines.push(`  await expect(${loc}).toBeEnabled({ timeout:10000 });`); break;
        default:
          lines.push(`  await ${loc}.click({ timeout:10000 });`);
          // after every click, wait for the next element to be visible
          if (next?.best) {
            // always wait for next step's element regardless of locator type
            // this is the most reliable way to handle modals and transitions
            lines.push(`  await expect(${next.best.expr}).toBeVisible({ timeout:15000 });`);
          } else {
            lines.push(`  await page.waitForTimeout(2500); // wait for transition`);
          }
      }
    }
    lines.push('');
  });

  lines.push('});');
  return lines.join('\n');
}

// ─── RUN TEST ─────────────────────────────────────────────────────────────────

function runTest(file) {
  const r = spawnSync('npx', ['playwright','test',file,'--headed','--reporter=line'],
    { stdio:'inherit', timeout:120000 });
  return r.status === 0;
}

// ─── SELF-HEAL: replay flow, fix at failure point ─────────────────────────────

async function autoHeal(specFile, targetUrl) {
  console.log('\n════════════════════════════════════════════════════════');
  console.log('  AUTO-HEAL — replaying flow to find and fix failures\n');

  const code = fs.readFileSync(specFile,'utf8');
  const mapMatch = code.match(/const LOCATOR_MAP = (\{[\s\S]*?\});/);
  if (!mapMatch) { console.log('  ❌  No LOCATOR_MAP found.\n'); return false; }

  const locatorMap = JSON.parse(mapMatch[1]);
  const stepRegex  = /\/\/ step (\d+): (.+)\n\s+(await [^\n]+)/g;
  const steps=[], healed={};
  let m;
  while((m=stepRegex.exec(code))!==null)
    steps.push({num:parseInt(m[1]),label:m[2],line:m[3].trim()});

  // launch a fresh browser for healing
  const healBrowser = await chromium.launch({ headless:true }); // headless avoids conflicts with test runner
  const healContext = await healBrowser.newContext();
  const page        = await healContext.newPage();

  try {
    await page.goto(targetUrl, { waitUntil:'domcontentloaded', timeout:30000 });
  } catch(e) {
    console.log('  ❌  Could not navigate:', e.message);
    await healBrowser.close();
    return false;
  }

  try { for (const step of steps) {
    const key   = `step${step.num}`;
    const exprs = locatorMap[key]||[];
    process.stdout.write(`  Step ${String(step.num).padStart(2)}: ${step.label.substring(0,38).padEnd(38)} `);

    let ok=false;
    try {
      const F=Object.getPrototypeOf(async function(){}).constructor;
      await Promise.race([
        new F('page','expect',step.line.replace(/^await\s+/,''))(page,expect),
        new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),8000))
      ]);
      console.log('✅'); ok=true;
    } catch(_){}

    if (ok) continue;
    console.log('❌');

    // try alternatives — validate visible count right now in this state
    let fixed=null;
    for (const expr of exprs) {
      try {
        const F=Object.getPrototypeOf(async function(){}).constructor;
        const loc=await new F('page',`return ${expr}`)(page);
        const vis=await loc.filter({visible:true}).count();
        if (vis===1) {
          const finalExpr = (await loc.count())>1
            ? `${expr}.filter({ visible: true })`
            : expr;
          // rebuild action line
          const actionPart=step.line.replace(/^await\s+/,'').replace(/page\.(getBy\S+|locator)\([^)]*\)/,'@@');
          fixed={expr:finalExpr, newLine:`await ${finalExpr}${actionPart.replace('@@','')}`};
          console.log(`       ★ healed → ${finalExpr}`);
          break;
        }
      } catch(_){}
    }

    if (fixed) healed[key]={...fixed,stepNum:step.num,original:step.line};
    else console.log(`       ⚠️  no alternative worked`);
  } } catch(healErr) {
    console.error('  Heal error:', healErr.message);
  } finally {
    try { await healBrowser.close(); } catch(_) {}
  }

  if (!Object.keys(healed).length) {
    console.log('\n  ⚠️  Nothing could be healed — re-record the failing steps.\n');
    return false;
  }

  let healedCode=code;
  for (const [,h] of Object.entries(healed)) {
    const n=h.stepNum;
    healedCode=healedCode.replace(
      new RegExp(`(  // step ${n}: [^\\n]*\\n  )(await [^\\n]+)`),
      (_,cmt)=>`${cmt}${h.newLine}`
    );
  }

  fs.writeFileSync(specFile, healedCode);
  console.log(`\n  ✅  Fixed ${Object.keys(healed).length} step(s) — saved to ${specFile}\n`);
  return true;
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nLaunching browser...');
  const browser = await chromium.launch({ headless:false });
  const context = await browser.newContext();
  const page    = await context.newPage();

  await injectCapture(context, (data) => {
    if (global.__onCapture) global.__onCapture(data);
  });

  console.log(`Going to ${url}...\n`);
  await page.goto(url, { waitUntil:'domcontentloaded', timeout:30000 });

  try {
    // RECORD (validates each step immediately as you click)
    const steps = await doRecord(page);
    if (!steps||!steps.length) { console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }

    // REVIEW
    const confirmed = await doReview(steps);
    if (!confirmed.length) { console.log('\n  Nothing to run.\n'); await browser.close(); rl.close(); return; }

    // GENERATE
    const specFile = 'generated-test.spec.js';
    const code     = buildTest(confirmed, url);
    fs.writeFileSync(specFile, code);
    console.log('\n════════════════════════════════════════════════════════');
    console.log(`  TEST GENERATED: ${specFile}`);
    console.log('════════════════════════════════════════════════════════\n');
    console.log(code);

    // RUN
    console.log('\n════════════════════════════════════════════════════════');
    console.log('  RUNNING TEST');
    console.log('════════════════════════════════════════════════════════\n');
    const passed = runTest(specFile);

    if (passed) {
      console.log('\n  ✅  ALL STEPS PASSED\n');
    } else {
      console.log('\n  ❌  Test failed — starting auto-heal...');
      const healed = await autoHeal(specFile, url);
      if (healed) {
        console.log('  Re-running healed test...\n');
        const passedAfter = runTest(specFile);
        console.log(passedAfter ? '\n  ✅  HEALED AND PASSING\n' : '\n  ⚠️  Still failing — re-record those steps.\n');
      }
    }

    console.log(`  Run again: npx playwright test ${specFile} --headed\n`);

  } catch(e) {
    console.error('\nError:', e.message, '\n', e.stack);
  } finally {
    try { await browser.close(); } catch(_) {}
    rl.close();
  }
})();