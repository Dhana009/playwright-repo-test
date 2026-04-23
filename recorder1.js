/**
 * Playwright Locator Recorder — Full System
 * Record → Review → Analyse → Generate Test + Self-Heal
 *
 * Usage:
 *   Record:  node recorder.js https://your-site.com
 *   Heal:    node recorder.js --heal generated-test.spec.js https://your-site.com
 *
 * Commands during recording:
 *   click          record a click (default)
 *   fill           record fill (prompts for value)
 *   assert-visible assert element is visible
 *   assert-text    assert element contains its text
 *   assert-enabled assert element is enabled
 *   done           finish recording
 *   cancel         exit
 */

const { chromium } = require('playwright');
const { expect }   = require('@playwright/test');
const readline     = require('readline');
const fs           = require('fs');

const args     = process.argv.slice(2);
const isHeal   = args[0] === '--heal';
const url      = isHeal ? args[2] : args[0];
const healFile = isHeal ? args[1] : null;

if (!url) {
  console.log('\nUsage:');
  console.log('  Record: node recorder.js https://your-site.com');
  console.log('  Heal:   node recorder.js --heal generated-test.spec.js https://your-site.com\n');
  process.exit(1);
}

const rl  = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ─── inject capture via exposeBinding + addInitScript ────────────────────────

async function injectCapture(context, onCapture) {
  await context.exposeBinding('__recordClick', (_src, data) => onCapture(data));

  await context.addInitScript(() => {

    // ── hover highlighter (like codegen) ─────────────────────────────────────
    let __hoverEl = null;
    let __hoverPrev = '';

    // inject tooltip + highlight overlay styles once
    const style = document.createElement('style');
    style.id = '__recorder_style';
    style.textContent = `
      .__rec_hover {
        outline: 2px solid #2979ff !important;
        outline-offset: 2px !important;
        background: rgba(41,121,255,0.07) !important;
        cursor: crosshair !important;
      }
      #__rec_tooltip {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        background: #1a237e;
        color: #fff;
        font: 13px/1.4 monospace;
        padding: 6px 14px;
        border-radius: 6px;
        z-index: 999999;
        pointer-events: none;
        white-space: nowrap;
        max-width: 90vw;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 2px 8px rgba(0,0,0,0.4);
      }
    `;
    document.head
      ? document.head.appendChild(style)
      : document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));

    // tooltip element
    const tooltip = document.createElement('div');
    tooltip.id = '__rec_tooltip';
    tooltip.style.display = 'none';
    document.body
      ? document.body.appendChild(tooltip)
      : document.addEventListener('DOMContentLoaded', () => document.body.appendChild(tooltip));

    function getPreview(el) {
      const tag  = el.tagName.toLowerCase();
      const id   = el.id ? `#${el.id}` : '';
      const tid  = el.getAttribute('data-testid') ? `[data-testid="${el.getAttribute('data-testid')}"]` : '';
      const text = (el.innerText||'').trim().substring(0,40);
      const cls  = typeof el.className==='string' && el.className
        ? '.'+el.className.trim().split(/\s+/).slice(0,2).join('.') : '';
      return `<${tag}${id||tid||cls}>${text ? ` "${text}"` : ''}`;
    }

    document.addEventListener('mouseover', function(e) {
      const el = e.target;
      if (el.id === '__rec_tooltip' || el.id === '__recorder_style') return;

      // remove from previous
      if (__hoverEl && __hoverEl !== el) {
        __hoverEl.classList.remove('__rec_hover');
        try { __hoverEl.setAttribute('style', __hoverPrev); } catch(_){}
      }

      __hoverEl   = el;
      __hoverPrev = el.getAttribute('style') || '';
      el.classList.add('__rec_hover');

      tooltip.textContent = getPreview(el);
      tooltip.style.display = 'block';
    }, true);

    document.addEventListener('mouseout', function(e) {
      const el = e.target;
      el.classList.remove('__rec_hover');
      tooltip.style.display = 'none';
    }, true);

    // ── click capture ─────────────────────────────────────────────────────────
    document.addEventListener('click', function(e) {
      if (typeof window.__recordClick !== 'function') return;
      const el = e.target;
      if (el.id === '__rec_tooltip') return;

      const parents = [];
      let cur = el.parentElement;
      for (let i = 0; i < 4 && cur && cur.tagName !== 'BODY'; i++) {
        parents.push({
          tag: cur.tagName.toLowerCase(), id: cur.id||'',
          className: typeof cur.className==='string' ? cur.className : '',
          testid: cur.getAttribute('data-testid')||'',
          childIndex: Array.from(cur.children).indexOf(el)
        });
        cur = cur.parentElement;
      }

      const dataAttrs = {};
      for (const a of el.attributes)
        if (a.name.startsWith('data-')) dataAttrs[a.name] = a.value;

      function absXPath(n) {
        if (n.id) return '//*[@id="'+n.id+'"]';
        const p=[]; let x=n;
        while(x&&x.nodeType===1){
          let idx=1,s=x.previousElementSibling;
          while(s){if(s.tagName===x.tagName)idx++;s=s.previousElementSibling;}
          p.unshift(x.tagName.toLowerCase()+(idx>1?'['+idx+']':''));
          x=x.parentElement;
        }
        return '/'+p.join('/');
      }

      window.__recordClick({
        tag:el.tagName.toLowerCase(), id:el.id||'',
        className:typeof el.className==='string'?el.className:'',
        testid:el.getAttribute('data-testid')||el.getAttribute('data-test-id')||el.getAttribute('data-qa')||'',
        text:(el.innerText||el.textContent||'').trim().substring(0,100),
        placeholder:el.getAttribute('placeholder')||'',
        ariaLabel:el.getAttribute('aria-label')||'',
        role:el.getAttribute('role')||'',
        inputType:el.getAttribute('type')||'',
        name:el.getAttribute('name')||'',
        href:el.getAttribute('href')||'',
        dataAttrs,
        siblingIndex:el.parentElement?Array.from(el.parentElement.children).indexOf(el):-1,
        parents,
        absoluteXPath:absXPath(el)
      });

      // green flash on capture
      el.classList.remove('__rec_hover');
      const prev = el.getAttribute('style')||'';
      el.setAttribute('style', prev+';outline:3px solid #00e676!important;outline-offset:2px;background:rgba(0,230,118,0.12)!important');
      setTimeout(()=>el.setAttribute('style',prev), 1000);
    }, true);
  });
}

// ─── generate all locator candidates ─────────────────────────────────────────

function esc(s){ return (s||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/"/g,'\\"'); }

function generateAll(d) {
  const o=[], {tag,id,className,testid,text,placeholder,ariaLabel,
    role,inputType,name,dataAttrs,siblingIndex,parents,absoluteXPath}=d;

  if(testid){
    o.push({p:1,label:'getByTestId',     expr:`page.getByTestId('${esc(testid)}')`});
    o.push({p:1,label:'CSS [testid]',    expr:`page.locator('[data-testid="${esc(testid)}"]')`});
  }
  if(ariaLabel){
    o.push({p:2,label:'getByLabel',      expr:`page.getByLabel('${esc(ariaLabel)}')`});
    o.push({p:2,label:'CSS aria-label',  expr:`page.locator('[aria-label="${esc(ariaLabel)}"]')`});
  }
  const roleMap={button:'button',a:'link',input:'textbox',textarea:'textbox',
    select:'combobox',h1:'heading',h2:'heading',h3:'heading',h4:'heading',h5:'heading',h6:'heading'};
  const rr=role||roleMap[tag];
  if(rr&&(ariaLabel||text))
    o.push({p:3,label:'getByRole',expr:`page.getByRole('${rr}', { name: '${esc((ariaLabel||text).substring(0,60))}' })`});
  if(placeholder){
    o.push({p:4,label:'getByPlaceholder',expr:`page.getByPlaceholder('${esc(placeholder)}')`});
    o.push({p:4,label:'CSS placeholder', expr:`page.locator('[placeholder="${esc(placeholder)}"]')`});
  }
  if(id){
    o.push({p:5,label:'CSS #id',  expr:`page.locator('#${id}')`});
    o.push({p:5,label:'XPath @id',expr:`page.locator('xpath=//*[@id="${id}"]')`});
  }
  if(name){
    o.push({p:6,label:'CSS [name]', expr:`page.locator('${tag}[name="${esc(name)}"]')`});
    o.push({p:6,label:'XPath @name',expr:`page.locator('xpath=//${tag}[@name="${esc(name)}"]')`});
  }
  for(const [a,v] of Object.entries(dataAttrs||{})){
    if(['data-testid','data-test-id','data-qa'].includes(a)) continue;
    o.push({p:7,label:`CSS ${a}`,  expr:`page.locator('[${a}="${esc(v)}"]')`});
    o.push({p:7,label:`XPath ${a}`,expr:`page.locator('xpath=//${tag}[@${a}="${esc(v)}"]')`});
  }
  if(className){
    const skip=new Set(['active','selected','disabled','hover','focus','open','show','visible','hidden']);
    const cls=className.split(/\s+/).filter(c=>c.length>2&&!skip.has(c));
    cls.slice(0,3).forEach(c=>o.push({p:8,label:`CSS .${c}`,expr:`page.locator('.${c}')`}));
    if(cls.length>=2) o.push({p:8,label:'CSS multi-class',expr:`page.locator('.${cls[0]}.${cls[1]}')`});
  }
  if(text&&text.length>1&&text.length<30&&!/\d{1,2}[:/]\d{2}/.test(text)&&!/^\d+$/.test(text)){
    o.push({p:9,label:'getByText',   expr:`page.getByText('${esc(text)}', { exact: true })`});
    o.push({p:9,label:'CSS has-text',expr:`page.locator('${tag}:has-text("${esc(text)}")')`});
  }
  if(parents&&parents.length>0){
    const par=parents[0];
    if(par.id){
      o.push({p:10,label:'rel XPath parent#id',expr:`page.locator('xpath=//*[@id="${par.id}"]//${tag}')`});
      o.push({p:10,label:'CSS parent#id child', expr:`page.locator('#${par.id} ${tag}')`});
    }
    if(par.testid){
      o.push({p:10,label:'rel XPath p.testid',  expr:`page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')`});
      o.push({p:10,label:'CSS p.testid child',  expr:`page.locator('[data-testid="${par.testid}"] ${tag}')`});
    }
    if(siblingIndex>=0&&par.className){
      const pc=par.className.split(/\s+/)[0];
      if(pc) o.push({p:10,label:'CSS nth-child',expr:`page.locator('.${pc} > ${tag}:nth-child(${siblingIndex+1})')`});
    }
  }
  if(absoluteXPath) o.push({p:11,label:'absolute XPath',expr:`page.locator('xpath=${absoluteXPath}')`});
  if(inputType)     o.push({p:11,label:'CSS tag+type',  expr:`page.locator('${tag}[type="${inputType}"]')`});
  return o;
}

// ─── validate ─────────────────────────────────────────────────────────────────

async function validate(page, expr){
  try{
    const F=Object.getPrototypeOf(async function(){}).constructor;
    const loc=await new F('page',`return ${expr}`)(page);
    const n=await loc.count();
    if(n===1) return {ok:true,count:n,
      visible:await loc.isVisible().catch(()=>false),
      enabled:await loc.isEnabled().catch(()=>false)};
    return {ok:false,count:n};
  }catch(e){return {ok:false,count:0,error:e.message.split('\n')[0]};}
}

async function highlight(page,expr){
  try{
    const F=Object.getPrototypeOf(async function(){}).constructor;
    const l=await new F('page',`return ${expr}`)(page);
    await l.first().evaluate(el=>{
      const p=el.getAttribute('style')||'';
      el.setAttribute('style',p+';outline:3px solid #e53935!important;outline-offset:3px;background:rgba(229,57,53,0.08)!important');
      setTimeout(()=>el.setAttribute('style',p),3000);
    });
  }catch(_){}
}

// ─── STEP 1: Record ───────────────────────────────────────────────────────────

function doRecord(){
  let mode='click', fillVal='';

  const modeLabel = () => {
    const labels = {
      'click':          '1:click',
      'fill':           `2:fill("${fillVal||'?'}")`,
      'assert-visible': '3:assert-visible',
      'assert-text':    '4:assert-text',
      'assert-enabled': '5:assert-enabled',
    };
    return labels[mode] || mode;
  };

  const printPrompt = () => {
    process.stdout.write(`  [${modeLabel()}]  > `);
  };

  console.log('\n────────────────────────────────────────────────────────');
  console.log('  RECORDING  (blue hover = focus, green flash = captured)');
  console.log('');
  console.log('  Press number THEN click element:');
  console.log('    1  →  click          (default)');
  console.log('    2  →  fill           (prompts for value)');
  console.log('    3  →  assert-visible');
  console.log('    4  →  assert-text');
  console.log('    5  →  assert-enabled');
  console.log('');
  console.log('  done / cancel');
  console.log('────────────────────────────────────────────────────────\n');

  const recorded=[];
  let stepNum=1;

  global.__onCapture=(data)=>{
    const step={...data,mode,fillVal};
    recorded.push(step);
    const preview=data.text
      ? `"${data.text.substring(0,45).replace(/\n/g,' ')}"`
      : data.placeholder ? `ph="${data.placeholder}"`
      : data.id ? `#${data.id}` : `<${data.tag}>`;
    const modeIcon = mode==='click'          ? '[1] click         '
                   : mode==='fill'           ? `[2] fill("${fillVal}")`
                   : mode==='assert-visible' ? '[3] assert:visible '
                   : mode==='assert-text'    ? '[4] assert:text    '
                   : mode==='assert-enabled' ? '[5] assert:enabled ' : mode;
    process.stdout.write('\r\x1b[K');
    console.log(`  [ ${String(stepNum).padStart(2)}] ${modeIcon.padEnd(26)} <${data.tag}> ${preview}`);
    stepNum++; mode='click'; fillVal='';
    console.log('');
    printPrompt();
  };

  printPrompt();

  return new Promise(resolve=>{
    const h=async(line)=>{
      const cmd=line.trim().toLowerCase();
      if(cmd==='cancel'){rl.removeListener('line',h);global.__onCapture=null;resolve(null);return;}
      if(cmd==='done'){rl.removeListener('line',h);global.__onCapture=null;resolve(recorded);return;}
      // number shortcuts
      const numMap = {'1':'click','2':'fill','3':'assert-visible','4':'assert-text','5':'assert-enabled'};
      const resolvedCmd = numMap[cmd] || cmd;

      if(['click','assert-visible','assert-text','assert-enabled'].includes(resolvedCmd)){
        mode=resolvedCmd; fillVal='';
        console.log(`  ✔ [${cmd}] mode: ${mode}`);
        printPrompt();
        return;
      }
      if(resolvedCmd==='fill'){
        mode='fill';
        const v=await ask('  Value to fill: ');
        fillVal=v.trim();
        console.log(`  ✔ [2] mode: fill("${fillVal}")`);
        printPrompt();
        return;
      }
      printPrompt();
    };
    rl.on('line',h);
  });
}

// ─── STEP 2: Review ───────────────────────────────────────────────────────────

async function doReview(recorded){
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  REVIEW\n');
  recorded.forEach((r,i)=>{
    const p=r.text?`"${r.text.substring(0,40)}"`:r.placeholder?`ph="${r.placeholder}"`:r.id?`#${r.id}`:`<${r.tag}>`;
    const ml=r.mode==='fill'?`fill("${r.fillVal}")`:r.mode;
    console.log(`  [${i+1}] ${ml.padEnd(22)} <${r.tag}> ${p}`);
  });
  console.log('\n  Numbers to REMOVE (e.g. "2 4"), Enter to keep all:\n');
  const input=(await ask('  remove> ')).trim();
  if(!input) return recorded;
  const rem=new Set(input.split(/[\s,]+/).map(n=>parseInt(n)-1).filter(n=>!isNaN(n)));
  const kept=recorded.filter((_,i)=>!rem.has(i));
  console.log(`\n  Kept ${kept.length} steps.\n`);
  return kept;
}

// ─── STEP 3: Analyse ──────────────────────────────────────────────────────────

async function doAnalyse(page, recorded){
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  ANALYSING...\n');
  const results=[];

  for(let i=0;i<recorded.length;i++){
    const data=recorded[i];
    const candidates=generateAll(data);
    const preview=(data.text||data.placeholder||`<${data.tag}>`).substring(0,40);
    console.log(`  Step ${i+1} [${data.mode}]: <${data.tag}> ${preview}`);
    console.log(`  Testing ${candidates.length} strategies...\n`);

    const valid=[];
    for(const c of candidates){
      const r=await validate(page,c.expr);
      console.log(`  ${r.ok?'✅':'❌'}  [P${c.p}] ${c.label.padEnd(24)} count:${r.count}  ${c.expr.substring(0,60)}`);
      if(r.ok) valid.push({...c,...r});
    }

    const best=valid.sort((a,b)=>a.p-b.p)[0]||null;
    if(best){
      console.log(`\n  ★ BEST [P${best.p}] ${best.label}: ${best.expr}`);
      console.log(`    visible:${best.visible?'✅':'❌'}  enabled:${best.enabled?'✅':'❌'}`);
      await highlight(page,best.expr);
    } else {
      console.log('\n  ⚠️  NO UNIQUE LOCATOR — element may be in iframe/shadow DOM');
      console.log(`  absoluteXPath: ${data.absoluteXPath}`);
    }
    console.log('\n'+'─'.repeat(54)+'\n');
    results.push({step:i+1,data,best,allValid:valid.sort((a,b)=>a.p-b.p)});
  }
  return results;
}

// ─── STEP 4: Generate test ────────────────────────────────────────────────────

function buildTest(results, targetUrl){
  const lines=[
    `// Auto-generated Playwright test — ${new Date().toLocaleString()}`,
    `// Page: ${targetUrl}`,
    `// Run:   npx playwright test generated-test.spec.js --headed`,
    `// Heal:  node recorder.js --heal generated-test.spec.js ${targetUrl}`,
    ``,
    `const { test, expect } = require('@playwright/test');`,
    ``,
    `// Locator alternatives per step — used by self-healer`,
    `const LOCATOR_MAP = ${JSON.stringify(
      Object.fromEntries(results.map(r=>[`step${r.step}`,r.allValid.map(v=>v.expr)])),
      null, 2
    )};`,
    ``,
    `test('recorded user flow', async ({ page }) => {`,
    `  await page.goto('${targetUrl}');`,
    ``
  ];

  results.forEach(r=>{
    const preview=(r.data.text||r.data.placeholder||r.data.tag).substring(0,40).replace(/\n/g,' ');
    lines.push(`  // step ${r.step}: ${preview}`);
    if(!r.best){
      lines.push(`  // ⚠️  NO LOCATOR FOUND — fix manually`);
      lines.push(`  // await page.locator('???').click();`);
    } else {
      const loc=r.best.expr;
      switch(r.data.mode){
        case 'fill':
          lines.push(`  await ${loc}.fill('${esc(r.data.fillVal||'')}');`); break;
        case 'assert-visible':
          lines.push(`  await expect(${loc}).toBeVisible();`); break;
        case 'assert-text':
          lines.push(`  await expect(${loc}).toContainText('${esc((r.data.text||'').trim().substring(0,80))}');`); break;
        case 'assert-enabled':
          lines.push(`  await expect(${loc}).toBeEnabled();`); break;
        default:
          lines.push(`  await ${loc}.click();`);
      }
    }
    lines.push('');
  });

  lines.push('});');
  return lines.join('\n');
}

async function doOutput(results, targetUrl){
  console.log('────────────────────────────────────────────────────────');
  console.log('  GENERATED TEST\n');
  const code=buildTest(results,targetUrl);
  console.log(code);
  fs.writeFileSync('generated-test.spec.js', code);
  console.log('\n  ✅  Saved: generated-test.spec.js');
  console.log('  Run:   npx playwright test generated-test.spec.js --headed');
  console.log('  Heal:  node recorder.js --heal generated-test.spec.js '+targetUrl+'\n');

  console.log('  All valid options per step:\n');
  results.forEach(r=>{
    const p=(r.data.text||r.data.placeholder||r.data.tag).substring(0,35);
    console.log(`  Step ${r.step} [${r.data.mode}] — ${p}`);
    if(!r.allValid.length){ console.log('    ⚠️  none'); }
    else r.allValid.forEach((v,i)=>console.log(`   ${i===0?'★':' '} [P${v.p}] ${v.label.padEnd(22)} ${v.expr}`));
    console.log('');
  });
}

// ─── SELF-HEAL ────────────────────────────────────────────────────────────────

async function doHeal(page, specFile){
  console.log('\n────────────────────────────────────────────────────────');
  console.log('  SELF-HEAL MODE');
  console.log('────────────────────────────────────────────────────────\n');

  const code=fs.readFileSync(specFile,'utf8');
  const mapMatch=code.match(/const LOCATOR_MAP = (\{[\s\S]*?\});/);
  if(!mapMatch){ console.log('  ❌  LOCATOR_MAP not found. Re-record to get a healable test.\n'); return; }
  const locatorMap=JSON.parse(mapMatch[1]);

  // extract steps: comment line then action line
  const stepRegex=/\/\/ step (\d+): (.+)\n\s+(await [^\n]+)/g;
  const steps=[]; let m;
  while((m=stepRegex.exec(code))!==null)
    steps.push({stepNum:parseInt(m[1]),label:m[2],line:m[3].trim()});

  let anyFailed=false;
  const healed={};

  for(const step of steps){
    const key=`step${step.stepNum}`;
    const allExprs=locatorMap[key]||[];
    process.stdout.write(`  Step ${step.stepNum}: ${step.label.substring(0,38).padEnd(38)} `);

    let ok=false;
    try{
      const F=Object.getPrototypeOf(async function(){}).constructor;
      await Promise.race([
        new F('page','expect',step.line.replace(/^await\s+/,''))(page,expect),
        new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),5000))
      ]);
      console.log('✅'); ok=true;
    }catch(_){}

    if(ok) continue;
    anyFailed=true;
    console.log('❌  trying alternatives...');

    let fixed=null;
    for(const expr of allExprs){
      const r=await validate(page,expr);
      if(r.ok){
        // rebuild the line replacing the locator expression
        const newLine=step.line.replace(/page\.(getBy\w+\([^)]*(?:\([^)]*\)[^)]*)*\)|locator\('[^']*'\)|locator\("[^"]*"\))/,
          expr.replace(/^page\./,'page.'));
        fixed={expr,newLine};
        console.log(`    ★ HEALED → ${expr}`);
        await highlight(page,expr);
        break;
      }
    }

    if(!fixed){
      console.log(`    ⚠️  all alternatives failed for step ${step.stepNum}`);
      console.log(`    → Re-run recorder.js to capture fresh locators`);
    } else {
      healed[key]={...fixed, original:step.line};
    }
  }

  if(!anyFailed){ console.log('\n  ✅  All steps passed — no healing needed!\n'); return; }
  if(!Object.keys(healed).length){
    console.log('\n  ⚠️  Some steps failed, no alternatives worked. Re-record.\n'); return;
  }

  let healedCode=code;
  for(const [key,h] of Object.entries(healed)){
    const n=key.replace('step','');
    healedCode=healedCode.replace(
      new RegExp(`(// step ${n}:[^\\n]*\\n\\s+)(await [^\\n]+)`),
      (_,comment)=>`${comment}${h.newLine} // healed`
    );
  }

  const outFile=specFile.replace('.spec.js','-healed.spec.js');
  fs.writeFileSync(outFile,healedCode);
  console.log(`\n  ✅  Healed test: ${outFile}`);
  console.log(`  Run: npx playwright test ${outFile} --headed\n`);
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async()=>{
  console.log('\nLaunching browser...');
  const browser=await chromium.launch({headless:false});
  const context=await browser.newContext();
  const page   =await context.newPage();

  await injectCapture(context,(data)=>{ if(global.__onCapture) global.__onCapture(data); });

  console.log(`Going to ${url}...\n`);
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});

  try{
    if(isHeal){
      if(!healFile||!fs.existsSync(healFile)){
        console.log(`\n  ❌  File not found: ${healFile}\n`);
        await browser.close(); rl.close(); return;
      }
      await doHeal(page,healFile);
    } else {
      const raw=await doRecord();
      if(!raw||!raw.length){ console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }
      const confirmed=await doReview(raw);
      if(!confirmed.length){ console.log('\n  Nothing to analyse.\n'); await browser.close(); rl.close(); return; }
      const results=await doAnalyse(page,confirmed);
      await doOutput(results,url);
    }
  }catch(e){ console.error('\nError:',e.message,'\n',e.stack); }

  await browser.close();
  rl.close();
})();