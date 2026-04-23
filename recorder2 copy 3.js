/**
 * Playwright Locator Recorder — v8
 *
 * node recorder2.js https://your-site.com
 *
 * Everything is controlled from the floating panel in the browser.
 * Terminal works as a secondary fallback — you never need to switch.
 *
 * RECORDING panel controls:
 *   Mode buttons: Click | Assert Visible | Assert Text | Assert Enabled | Wait-For
 *   Wait buttons: 1s | 3s | 10s | Custom
 *   Action: Pause | Done | Cancel
 *
 * REPLAY panel controls (one step at a time):
 *   ▶ Execute | ⏭ Skip | 🔧 Force-Fix
 *   ⏱ 1s | ⏱ 3s | ⏱ 10s | ⏱ Custom wait
 *   ↩ Restart | ✖ Quit
 *   File upload: text field appears when file chooser opens
 *
 * Terminal shortcuts (backup):
 *   Recording: 1 3 4 5 | wait <ms> | wait-for | pause | resume | done | cancel
 *   Replay:    Enter=execute | s=skip | f=force | w <ms>=wait | r=restart | q=quit
 */

const { chromium } = require('playwright');
const { expect }   = require('@playwright/test');
const { spawnSync } = require('child_process');
const readline      = require('readline');
const fs            = require('fs');

const url = process.argv[2];
if (!url) { console.log('\nUsage: node recorder2.js https://your-site.com\n'); process.exit(1); }

// Prevent stray promise rejections (e.g. from closed browser mid-eval) from killing the process
process.on('unhandledRejection', (err) => {
  const msg = (err?.message || String(err)).split('\n')[0];
  if (msg.includes('Target page') || msg.includes('browser has been closed') || msg.includes('context or browser')) return;
  console.error('  ⚠️  Unhandled rejection:', msg);
});

const STEPS_FILE   = 'recording-steps.json';
// Reused everywhere to evaluate locator expressions from strings
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const STEP_TIMEOUT = 30000;

// Global command router — set by whichever mode is active
global.__cmdHandler     = null;
global.__filePathResolve = null;
global.__blockTerminal  = false; // true while file chooser is using terminal stdin

const rl  = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ─── helpers ──────────────────────────────────────────────────────────────────

function esc(s) {
  return (s||'')
    .replace(/\\/g,'\\\\')
    .replace(/\r/g,'\\r')
    .replace(/\n/g,'\\n')   // prevents unterminated string in generated test
    .replace(/'/g,"\\'")
    .replace(/"/g,'\\"');
}

function normalizeFilePath(raw) {
  let p = (raw || '').trim();
  if (p.startsWith('file://')) p = p.slice(7);
  try { p = decodeURIComponent(p); } catch(_) {}
  return p;
}

const EMPTY_DATA = () => ({
  tag:'',id:'',className:'',testid:'',text:'',placeholder:'',
  ariaLabel:'',role:'',inputType:'',name:'',href:'',
  dataAttrs:{},siblingIndex:-1,parents:[],absoluteXPath:''
});

// ─── Panel helpers (Node → Browser) ──────────────────────────────────────────

async function panelEval(page, fn, ...args) {
  try { await page.evaluate(fn, ...args); } catch(_) {}
}

// Switch the panel between 'record' and 'replay' modes
async function panelSetMode(page, mode) {
  await panelEval(page, (m) => { if (window.__recSetMode) window.__recSetMode(m); }, mode);
}

// Update the replay step display
async function panelSetStep(page, info) {
  await panelEval(page, (i) => { if (window.__recSetReplayStep) window.__recSetReplayStep(i); }, info);
}

// Set the status line inside the panel
async function panelSetStatus(page, text) {
  await panelEval(page, (t) => { if (window.__recSetStatus) window.__recSetStatus(t); }, text);
}

// Show or hide the file-chooser input in the panel
async function panelShowFileChooser(page, show, hint = '') {
  await panelEval(page, ({show, hint}) => { if (window.__recShowFileChooser) window.__recShowFileChooser(show, hint); }, {show, hint});
}

// ─── Locator finder ───────────────────────────────────────────────────────────

async function findBestLocator(page, data, force = false) {
  const candidates = buildCandidates(data);
  const valid = [];

  for (const c of candidates) {
    try {
      const F   = AsyncFunction;
      const loc = await new F('page', `return ${c.expr}`)(page);
      const total = await loc.count();
      if (total === 0) continue;
      const visLoc   = loc.filter({ visible: true });
      const visCount = await visLoc.count();
      if (visCount === 1) {
        const enabled = await visLoc.isEnabled().catch(() => false);
        valid.push({ ...c, expr:`${c.expr}.filter({ visible: true })`, total, visCount, enabled });
      } else if (visCount > 1) {
        const firstLoc  = visLoc.first();
        const isEnabled = await firstLoc.isEnabled().catch(() => false);
        const tag = (await firstLoc.evaluate(el => el.tagName).catch(() => '')).toLowerCase();
        if (force || ['div','p','span','h1','h2','h3','h4','label','td','th','li','dt','dd'].includes(tag)) {
          valid.push({ ...c, expr:`${c.expr}.filter({ visible: true }).first()`, total, visCount:1, enabled:isEnabled, usedFirst:true });
        }
      }
    } catch(_) {}
  }

  if (valid.length > 0) return valid.sort((a,b) => a.p - b.p)[0];
  if (!force) return null;

  // Force pass 2: any element, .first()
  for (const c of candidates) {
    try {
      const F   = AsyncFunction;
      const loc = await new F('page', `return ${c.expr}`)(page);
      const cnt = await loc.count();
      if (cnt === 0) continue;
      const suffix  = cnt > 1 ? '.first()' : '';
      const enabled = await (cnt > 1 ? loc.first() : loc).isEnabled().catch(() => false);
      valid.push({ ...c, expr:`${c.expr}${suffix}`, total:cnt, visCount:0, enabled, forced:true, label:`${c.label}[forced]` });
      break;
    } catch(_) {}
  }

  // Force pass 3: absolute XPath
  if (valid.length === 0 && data?.absoluteXPath) {
    const expr = `page.locator('xpath=${data.absoluteXPath}')`;
    try {
      const F   = AsyncFunction;
      const loc = await new F('page', `return ${expr}`)(page);
      const cnt = await loc.count();
      if (cnt > 0) {
        valid.push({ p:99, label:'forced-absoluteXPath', expr:`${expr}${cnt>1?'.first()':''}`, total:cnt, visCount:0, enabled:false, forced:true });
      }
    } catch(_) {}
  }

  // Phase 5: LLM fallback — only when all deterministic strategies failed
  if (valid.length === 0 && force && process.env.OPENAI_API_KEY) {
    await panelSetStatus(page, '🤖 All strategies failed — invoking LLM fallback...');
    const llmResult = await llmHealLocator(page, data);
    if (llmResult) return llmResult;
  }

  return valid.sort((a,b) => a.p - b.p)[0] || null;
}

// ─── LLM FALLBACK ─────────────────────────────────────────────────────────────

async function llmHealLocator(page, data) {
  try {
    const domCtx = await page.evaluate((xpath) => {
      try {
        const el = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
        return el?.parentElement?.outerHTML?.substring(0, 1500) || el?.outerHTML?.substring(0, 800) || null;
      } catch(_) { return null; }
    }, data.absoluteXPath || '').catch(() => null);
    if (!domCtx) return null;

    const { OpenAI } = require('openai');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const resp = await client.chat.completions.create({
      model: process.env.REC_LLM_MODEL || 'gpt-4o-mini',
      messages: [{ role: 'user', content:
        `Return ONLY a valid Playwright locator expression (e.g. page.getByTestId('x') or page.locator('y')) that uniquely targets the element below. No explanation, no markdown.\n\nElement: tag=${data.tag}, testid="${data.testid}", text="${(data.text||'').substring(0,60)}", aria="${data.ariaLabel}", placeholder="${data.placeholder}"\nDOM:\n${domCtx}`
      }],
      max_tokens: 100,
    }).catch(() => null);

    // Track token usage
    const usage = resp?.usage;
    if (usage) {
      global.__llmTokens = global.__llmTokens || { input: 0, output: 0, calls: 0 };
      global.__llmTokens.input  += usage.prompt_tokens     || 0;
      global.__llmTokens.output += usage.completion_tokens || 0;
      global.__llmTokens.calls++;
      const cost = ((global.__llmTokens.input * 0.15) + (global.__llmTokens.output * 0.60)) / 1e6;
      console.log(`  🤖 LLM call #${global.__llmTokens.calls}: ${usage.prompt_tokens}in/${usage.completion_tokens}out — session total: ${global.__llmTokens.input}in/${global.__llmTokens.output}out ($${cost.toFixed(5)})`);
    }

    const expr = (resp?.choices?.[0]?.message?.content || '').trim().replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '');
    if (!expr.startsWith('page.')) return null;

    const F = AsyncFunction;
    const loc = await new F('page', `return ${expr}`)(page);
    const cnt = await loc.count();
    if (cnt > 0) {
      const finalExpr = cnt > 1 ? `${expr}.first()` : expr;
      console.log(`  🤖 LLM healed: ${finalExpr}`);
      // Update panel with token stats
      try {
        if (global.__llmTokens) {
          const cost = ((global.__llmTokens.input * 0.15) + (global.__llmTokens.output * 0.60)) / 1e6;
          await page.evaluate(({calls, cost}) => {
            const el = document.getElementById('__rec_llm_stats');
            if (el) el.textContent = `🤖 LLM: ${calls} call${calls>1?'s':''} | $${cost.toFixed(5)}`;
          }, { calls: global.__llmTokens.calls, cost }).catch(()=>{});
        }
      } catch(_) {}
      return { p: 98, label: 'llm-healed', expr: finalExpr, total: cnt, visCount: 0, enabled: false };
    }
  } catch(_) {}
  return null;
}

function buildCandidates(d = {}) {
  const o = [];
  const { tag='div',id,className,testid,text,placeholder,ariaLabel,
          role,inputType,name,dataAttrs,siblingIndex,parents,absoluteXPath } = d;

  if (testid) {
    o.push({p:1,   label:'getByTestId',      expr:`page.getByTestId('${esc(testid)}')`});
    o.push({p:1,   label:'CSS [testid]',     expr:`page.locator('[data-testid="${esc(testid)}"]')`});
    o.push({p:1.5, label:'pierce testid',    expr:`page.locator('css:light=[data-testid="${esc(testid)}"]')`});
  }
  if (ariaLabel) {
    o.push({p:2,   label:'getByLabel',       expr:`page.getByLabel('${esc(ariaLabel)}')`});
    o.push({p:2,   label:'CSS aria-label',   expr:`page.locator('[aria-label="${esc(ariaLabel)}"]')`});
    o.push({p:2.5, label:'pierce aria-label',expr:`page.locator('css:light=[aria-label="${esc(ariaLabel)}"]')`});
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
  const row = (parents||[]).find(p => p.tag === 'tr');
  if (row && (tag === 'td' || tag === 'th')) {
    const rowIdx = row.childIndex >= 0 ? row.childIndex + 1 : 1;
    const table  = (parents||[]).find(p => p.tag === 'table');
    if (table?.id) o.push({p:7, label:'table cell', expr:`page.locator('#${table.id} tr:nth-child(${rowIdx}) ${tag}:nth-child(${siblingIndex+1})')`});
  }
  if (className) {
    const skip = new Set(['active','selected','disabled','hover','focus','open','show','visible','hidden','__rec_h','__rec_hover']);
    const cls  = className.split(/\s+/).filter(c => c.length > 2 && !skip.has(c) && !c.startsWith('__rec'));
    cls.slice(0,3).forEach(c => o.push({p:8, label:`CSS .${c}`, expr:`page.locator('.${c}')`}));
    if (cls.length >= 2) o.push({p:8, label:'CSS multi-class', expr:`page.locator('.${cls[0]}.${cls[1]}')`});
  }
  if (text && text.length > 1 && text.length < 30 && !/\d{1,2}[:/]\d{2}/.test(text) && !/^\d+$/.test(text)) {
    o.push({p:9, label:'getByText',    expr:`page.getByText('${esc(text)}', { exact: true })`});
    o.push({p:9, label:'CSS has-text', expr:`page.locator('${tag}:has-text("${esc(text)}")')`});
  }
  if (parents && parents.length > 0) {
    const par = parents[0];
    if (par.id) {
      o.push({p:10, label:'CSS parent#id child',  expr:`page.locator('#${par.id} ${tag}')`});
      o.push({p:10, label:'rel XPath parent#id', expr:`page.locator('xpath=//*[@id="${par.id}"]//${tag}')`});
    }
    if (par.testid) {
      o.push({p:10, label:'CSS p.testid child',  expr:`page.locator('[data-testid="${par.testid}"] ${tag}')`});
      o.push({p:10, label:'rel XPath p.testid',  expr:`page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')`});
    }
    if (siblingIndex >= 0 && par.className) {
      const pc = par.className.split(/\s+/).find(c => c.length > 2);
      if (pc) o.push({p:10, label:'CSS nth-child', expr:`page.locator('.${pc} > ${tag}:nth-child(${siblingIndex+1})')`});
    }
  }
  if (absoluteXPath) o.push({p:11, label:'absolute XPath', expr:`page.locator('xpath=${absoluteXPath}')`});
  if (inputType)     o.push({p:11, label:'CSS tag+type',   expr:`page.locator('${tag}[type="${inputType}"]')`});
  return o;
}

// ─── Execute one step ─────────────────────────────────────────────────────────

async function executeStep(page, s) {
  if (s.mode === 'dialog' || s.mode === 'wait-marker') return;
  if (s.mode === 'wait') { await page.waitForTimeout(s.ms || 2000); return; }
  // Smart waits — no locator needed
  if (s.mode === 'wait-for-text') {
    await expect(page.locator('body')).toContainText(s.text||'', {timeout: s.timeoutMs||60000}); return;
  }
  if (s.mode === 'wait-for-url') {
    await page.waitForURL(s.urlPattern||'**', {timeout: s.timeoutMs||60000}); return;
  }
  if (!s.best) return;
  const F   = AsyncFunction;
  const loc = await new F('page', `return ${s.best.expr}`)(page);
  const T   = s.timeoutMs || STEP_TIMEOUT;
  switch (s.mode) {
    case 'fill':
      if (s.data?.tag === 'select') await loc.selectOption(s.fillVal||'', {timeout:T});
      else await loc.fill(s.fillVal||'', {timeout:T});
      break;
    case 'check':
      if (s.checked) await loc.check({timeout:T}); else await loc.uncheck({timeout:T}); break;
    case 'upload':
      await loc.setInputFiles(s.filePath||'', {timeout:T}); break;
    case 'assert-visible':
      await expect(loc).toBeVisible({timeout:T}); break;
    case 'wait-for-element':
      await expect(loc).toBeVisible({timeout:T}); break;
    case 'assert-text':
      await expect(loc).toContainText((s.data?.text||'').trim().substring(0,80), {timeout:T}); break;
    case 'assert-enabled':
      await expect(loc).toBeEnabled({timeout:T}); break;
    case 'assert-extract': {
      const txt = await loc.textContent({timeout:T});
      expect(txt?.trim()).toContain(s.expectedText||'');
      break;
    }
    default:
      await loc.click({timeout:T});
      await page.waitForTimeout(600);
  }
}

// ─── INJECT (panel + capture) ─────────────────────────────────────────────────

async function injectCapture(context, onCapture) {
  await context.exposeBinding('__recClick',    (src, d)   => onCapture({...d, _event:'click',  _frameUrl: src.frame.url()}));
  await context.exposeBinding('__recFill',     (src, d)   => onCapture({...d, _event:'fill',   _frameUrl: src.frame.url(), fillVal:d.fillValue}));
  await context.exposeBinding('__recCheck',    (src, d)   => onCapture({...d, _event:'check',  _frameUrl: src.frame.url()}));
  await context.exposeBinding('__recCmd',      (_s, cmd) => { if (global.__cmdHandler) global.__cmdHandler(cmd); });
  await context.exposeBinding('__recFilePath', (_s, raw) => {
    const p = normalizeFilePath(raw);
    if (global.__filePathResolve) { global.__filePathResolve(p); global.__filePathResolve = null; }
  });

  await context.addInitScript(() => {
    // ── State ──────────────────────────────────────────────────────────────
    let currentMode = 'record'; // 'record' | 'replay'
    let tip = null, hoverEl = null;
    let reviewMarked = new Set();

    // ── CSS ────────────────────────────────────────────────────────────────
    function injectStyles() {
      if (document.getElementById('__rec_styles')) return;
      const s = document.createElement('style');
      s.id = '__rec_styles';
      s.textContent = `
        #__rec_panel {
          position:fixed; top:12px; right:12px; z-index:2147483647;
          background:#0d1b2a; color:#e0e6f0; font:12px/1.5 'Courier New',monospace;
          border-radius:10px; box-shadow:0 6px 32px rgba(0,0,0,0.75),0 0 0 1px rgba(30,58,95,0.8);
          padding:0; width:360px; min-width:280px; max-width:600px; user-select:none;
          border:1px solid #1e3a5f; overflow:hidden;
        }
        #__rec_panel * { box-sizing:border-box; }
        #__rec_header {
          display:flex; align-items:center; gap:8px; padding:8px 12px 6px;
          background:#0a1520; border-radius:10px 10px 0 0; cursor:move;
          border-bottom:1px solid #1e3a5f;
        }
        #__rec_blink {
          width:9px; height:9px; border-radius:50%; background:#f44336;
          animation:__rec_blink 1s infinite; flex-shrink:0;
        }
        @keyframes __rec_blink { 0%,100%{opacity:1} 50%{opacity:0.15} }
        #__rec_mode_label { font-weight:bold; font-size:11px; letter-spacing:1px; color:#90caf9; }
        #__rec_step_counter { margin-left:auto; font-size:11px; color:#546e7a; }
        #__rec_status_bar {
          padding:4px 12px; font-size:11px; background:#0f2030; color:#80cbc4;
          border-bottom:1px solid #1e3a5f; min-height:22px;
          white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
          transition:color 0.2s;
        }
        /* ── Record mode ── */
        #__rec_log {
          background:#071320; margin:8px; border-radius:4px;
          padding:4px 6px; font-size:10px; min-height:32px; max-height:80px;
          overflow-y:auto; color:#78909c; word-break:break-all;
        }
        #__rec_log div { margin-bottom:1px; }
        /* ── Replay mode ── */
        #__rec_replay_info {
          margin:8px; background:#071320; border-radius:4px; padding:6px 8px;
          font-size:11px; display:none;
        }
        #__rec_replay_info .ri-label { color:#546e7a; font-size:10px; margin-top:4px; }
        #__rec_replay_info .ri-val   { color:#b0bec5; word-break:break-all; }
        #__rec_replay_info .ri-locator { color:#64b5f6; font-size:10px; word-break:break-all; margin-top:2px; }
        #__rec_status_step { font-size:12px; font-weight:bold; }
        /* ── Buttons shared ── */
        .rec-btn-row { display:flex; gap:4px; padding:0 8px 4px; flex-wrap:wrap; }
        .rec-btn {
          background:#142338; color:#b0bec5; border:1px solid #1e3a5f;
          border-radius:4px; padding:3px 7px; cursor:pointer; font:11px monospace;
          flex:1 1 auto; text-align:center; transition:background 0.12s;
          white-space:nowrap;
        }
        .rec-btn:hover  { background:#1e3a5f; }
        .rec-btn.active { background:#1565c0; border-color:#42a5f5; color:#fff; }
        .rec-btn.green  { background:#1b5e20; border-color:#43a047; color:#a5d6a7; }
        .rec-btn.green:hover  { background:#2e7d32; }
        .rec-btn.yellow { background:#4e3b00; border-color:#f9a825; color:#ffe082; }
        .rec-btn.yellow:hover { background:#6d4c00; }
        .rec-btn.red    { background:#4a0e0e; border-color:#c62828; color:#ef9a9a; }
        .rec-btn.red:hover    { background:#6d1515; }
        .rec-btn.blue   { background:#0d2a4a; border-color:#1565c0; color:#90caf9; }
        .rec-btn.blue:hover   { background:#1565c0; }
        .rec-divider { height:1px; background:#1e3a5f; margin:4px 8px; }
        /* ── File chooser ── */
        #__rec_file_chooser {
          display:none; margin:0 8px 4px; background:#071320;
          border:1px solid #f9a825; border-radius:4px; padding:6px;
        }
        #__rec_file_chooser .fc-label { color:#ffe082; font-size:10px; margin-bottom:4px; }
        #__rec_file_input {
          width:100%; background:#0a1a2e; border:1px solid #1e3a5f; border-radius:3px;
          color:#e0e6f0; font:11px monospace; padding:4px 6px; margin-bottom:4px;
        }
        /* ── Startup overlay ── */
        #__rec_startup_section {
          display:none; padding:6px 8px 8px;
        }
        #__rec_startup_info {
          color:#90caf9; font-size:11px; text-align:center; margin-bottom:6px;
          padding:4px; background:#071320; border-radius:4px;
        }
        /* ── Review section ── */
        #__rec_review_section { display:none; padding:0 8px 8px; }
        #__rec_review_title {
          color:#90caf9; font-size:11px; font-weight:bold; margin:4px 0;
        }
        #__rec_review_list {
          max-height:140px; overflow-y:auto; background:#071320; border-radius:4px;
          padding:4px; margin-bottom:6px;
        }
        .review-item {
          display:flex; align-items:center; gap:4px; padding:2px 4px;
          border-radius:3px; font-size:10px; color:#b0bec5;
        }
        .review-item:hover { background:#0d2a4a; }
        .review-item.marked { background:#4a0e0e; color:#ef9a9a; }
        .review-item.marked .ri-text { text-decoration:line-through; }
        .ri-trash {
          background:none; border:none; color:#546e7a; cursor:pointer;
          font-size:11px; padding:0 2px; flex-shrink:0; line-height:1;
        }
        .review-item.marked .ri-trash { color:#ef9a9a; }
        .ri-text { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        /* ── Resize handles ── */
        .rec-resize-handle {
          position:absolute; width:12px; height:12px; z-index:2147483648;
          background:transparent;
        }
        .rec-resize-se { bottom:0; right:0; cursor:se-resize; background:rgba(30,58,95,0.6); border-radius:0 0 10px 0; }
        .rec-resize-sw { bottom:0; left:0;  cursor:sw-resize; background:rgba(30,58,95,0.6); border-radius:0 0 0 10px; }
        .rec-resize-ne { top:0;   right:0;  cursor:ne-resize; }
        .rec-resize-s  { bottom:0; left:12px; right:12px; height:6px; cursor:s-resize; background:rgba(30,58,95,0.4); }
        /* ── Session list (startup) ── */
        #__rec_session_items {
          max-height:120px; overflow-y:auto; background:#071320;
          border-radius:4px; padding:3px; margin-bottom:4px;
        }
        .session-item {
          display:flex; align-items:center; gap:4px; padding:3px 5px;
          border-radius:3px; font-size:10px; color:#b0bec5; cursor:pointer;
        }
        .session-item:hover { background:#0d2a4a; }
        .session-item.selected { background:#0d2a4a; border:1px solid #1565c0; }
        .si-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .si-count { color:#546e7a; flex-shrink:0; font-size:9px; margin-right:2px; }
        .si-del { background:none; border:none; color:#2e4050; cursor:pointer; font-size:10px; padding:0 2px; flex-shrink:0; line-height:1; }
        .si-del:hover { color:#ef9a9a; }
        /* ── Save-as section ── */
        #__rec_saveas_section { display:none; padding:6px 8px 8px; }
        #__rec_saveas_label { color:#90caf9; font-size:11px; font-weight:bold; margin-bottom:4px; }
        #__rec_saveas_name {
          display:block; width:100%; background:#0a1a2e; border:1px solid #1e3a5f;
          border-radius:3px; color:#e0e6f0; font:11px monospace; padding:3px 6px; margin-bottom:4px;
        }
        /* ── History list ── */
        .hist-item {
          display:flex; align-items:center; gap:3px; padding:1px 2px;
          color:#546e7a; font-size:10px;
        }
        .hist-item .hi-trash {
          background:none; border:none; color:#2e4050; cursor:pointer;
          font-size:10px; padding:0 1px; flex-shrink:0; line-height:1;
        }
        .hist-item .hi-trash:hover { color:#ef9a9a; }
        .hi-text { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        /* ── Tooltip ── */
        .__rec_h { outline:2px solid #2979ff!important; outline-offset:2px!important;
          background:rgba(41,121,255,0.07)!important; cursor:crosshair!important; }
        #__rec_tip { position:fixed; bottom:16px; left:50%; transform:translateX(-50%);
          background:#0d1b2a; color:#e0e6f0; font:12px/1.4 monospace; padding:5px 12px;
          border-radius:6px; z-index:2147483646; pointer-events:none; white-space:nowrap;
          max-width:90vw; overflow:hidden; text-overflow:ellipsis; border:1px solid #1e3a5f; }
      `;
      document.head.appendChild(s);
    }

    // ── Panel HTML ─────────────────────────────────────────────────────────
    function injectPanel() {
      if (document.getElementById('__rec_panel')) return;
      injectStyles();
      const panel = document.createElement('div');
      panel.id = '__rec_panel';
      panel.innerHTML = `
        <div id="__rec_header">
          <span id="__rec_blink"></span>
          <span id="__rec_mode_label">REC</span>
          <span id="__rec_step_counter">step 0</span>
        </div>
        <div id="__rec_status_bar">Ready</div>

        <!-- RECORD mode: log -->
        <div id="__rec_log"><div style="color:#37474f">No steps yet</div></div>

        <!-- REPLAY mode: step info -->
        <div id="__rec_replay_info">
          <div id="__rec_replay_step_header" style="color:#90caf9;font-weight:bold;margin-bottom:4px"></div>
          <div class="ri-label">Type</div>   <div class="ri-val"  id="ri_type"></div>
          <div class="ri-label">Element</div><div class="ri-val"  id="ri_preview"></div>
          <div class="ri-label">Locator</div><div class="ri-locator" id="ri_locator"></div>
          <div style="margin-top:4px;font-weight:bold" id="ri_status"></div>
          <div class="ri-label" style="margin-top:6px">Override Locator</div>
          <div style="display:flex;gap:4px;margin-top:2px">
            <input type="text" id="__rec_locator_override" placeholder="page.locator('...')" style="flex:1;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:10px monospace;padding:3px 5px;">
            <button class="rec-btn blue" id="__rec_btn_apply_locator" style="flex:0 0 auto;padding:3px 7px;font-size:10px">Apply</button>
          </div>
          <div id="__rec_llm_stats" style="margin-top:4px;font-size:10px;color:#546e7a;text-align:right"></div>
        </div>

        <!-- FILE CHOOSER input -->
        <div id="__rec_file_chooser">
          <div class="fc-label">📁 FILE CHOOSER — paste local path (file:// and %20 auto-fixed)</div>
          <input type="text" id="__rec_file_input" placeholder="/Users/you/Downloads/file.pdf">
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn green" id="__rec_btn_setfile">Set File</button>
            <button class="rec-btn red"   id="__rec_btn_cancelfile">Cancel Upload</button>
          </div>
        </div>

        <!-- STARTUP section (shown when saved sessions exist) -->
        <div id="__rec_startup_section">
          <div id="__rec_startup_info" style="color:#90caf9;font-size:10px;text-align:center;padding:3px 4px;background:#071320;border-radius:4px;margin-bottom:4px;">Sessions</div>
          <div id="__rec_session_items"></div>
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn blue" id="__rec_btn_startup_record">● Record New</button>
            <button class="rec-btn red"  id="__rec_btn_startup_quit">✖ Quit</button>
          </div>
        </div>

        <!-- SAVE-AS section (shown after recording completes) -->
        <div id="__rec_saveas_section">
          <div id="__rec_saveas_label">💾 Save recording as:</div>
          <input type="text" id="__rec_saveas_name" placeholder="e.g. login-flow">
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn green" id="__rec_btn_saveas_save">💾 Save</button>
            <button class="rec-btn" id="__rec_btn_saveas_skip">Skip</button>
          </div>
        </div>

        <!-- REVIEW section -->
        <div id="__rec_review_section">
          <div id="__rec_review_title">Review Steps</div>
          <div id="__rec_review_list"></div>
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn green" id="__rec_btn_review_keep">✅ Keep All</button>
            <button class="rec-btn red"   id="__rec_btn_review_remove">🗑 Remove Marked</button>
          </div>
        </div>

        <!-- SESSION control (shown after test run) -->
        <div id="__rec_session_section" style="display:none;padding:6px 8px 8px;">
          <div id="__rec_session_info" style="color:#90caf9;font-size:11px;text-align:center;margin-bottom:6px;padding:4px;background:#071320;border-radius:4px;"></div>
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn green" id="__rec_btn_session_replay">↩ Replay</button>
            <button class="rec-btn blue"  id="__rec_btn_session_record">● Record New</button>
            <button class="rec-btn red"   id="__rec_btn_session_close">✖ Close</button>
          </div>
        </div>

        <div class="rec-divider"></div>

        <!-- RECORD mode buttons -->
        <div id="__rec_record_section">
          <div class="rec-btn-row">
            <button class="rec-btn active" data-mode="click">Click</button>
            <button class="rec-btn" data-mode="assert-visible">Assert Vis</button>
            <button class="rec-btn" data-mode="assert-text">Assert Txt</button>
            <button class="rec-btn" data-mode="assert-enabled">Assert En</button>
            <button class="rec-btn" data-mode="assert-extract">Extract Txt</button>
          </div>
          <div class="rec-btn-row">
            <button class="rec-btn blue" data-wait="1000">⏱ 1s</button>
            <button class="rec-btn blue" data-wait="3000">⏱ 3s</button>
            <button class="rec-btn blue" data-wait="10000">⏱ 10s</button>
            <button class="rec-btn blue" id="__rec_btn_customwait">⏱ ?</button>
          </div>
          <div class="rec-btn-row">
            <button class="rec-btn blue" data-mode="wait-for">Wait Elem</button>
            <button class="rec-btn blue" id="__rec_btn_wait_text">Wait Text</button>
            <button class="rec-btn blue" id="__rec_btn_wait_url">Wait URL</button>
          </div>
          <!-- Smart wait input — shown when Wait Text or Wait URL is clicked -->
          <div id="__rec_smartwait_row" style="display:none;padding:0 8px 4px;display:none;">
            <input type="text" id="__rec_smartwait_value"
              style="width:calc(100% - 54px);background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;"
              placeholder="text or URL pattern...">
            <button class="rec-btn green" id="__rec_btn_smartwait_set" style="margin-left:2px;padding:2px 6px;">✓</button>
          </div>
          <div class="rec-btn-row">
            <button class="rec-btn yellow" id="__rec_btn_pause">Pause</button>
            <button class="rec-btn green"  id="__rec_btn_done">Done</button>
            <button class="rec-btn red"    id="__rec_btn_cancel">Cancel</button>
          </div>
        </div>

        <!-- REPLAY mode buttons -->
        <div id="__rec_replay_section" style="display:none">
          <div class="rec-btn-row">
            <button class="rec-btn"        id="__rec_btn_back">◀ Back</button>
            <button class="rec-btn green"  id="__rec_btn_execute">▶ Execute</button>
            <button class="rec-btn red"    id="__rec_btn_stop">⏹ Stop</button>
            <button class="rec-btn"        id="__rec_btn_skip">⏭ Skip</button>
            <button class="rec-btn blue"   id="__rec_btn_force">🔧 Force-Fix</button>
          </div>
          <div class="rec-btn-row">
            <button class="rec-btn blue" data-replay-wait="1000">⏱ 1s</button>
            <button class="rec-btn blue" data-replay-wait="3000">⏱ 3s</button>
            <button class="rec-btn blue" data-replay-wait="10000">⏱ 10s</button>
            <button class="rec-btn blue" id="__rec_btn_customreplaywait">⏱ ?</button>
            <button class="rec-btn blue" id="__rec_btn_addstep">➕ Add</button>
          </div>
          <div class="rec-btn-row" style="border-top:1px solid #0d2744;padding-top:3px;align-items:center;">
            <span style="font-size:10px;color:#546e7a;flex:0 0 auto;">Timeout:</span>
            <button class="rec-btn" data-timeout="15000">15s</button>
            <button class="rec-btn active" data-timeout="30000">30s</button>
            <button class="rec-btn" data-timeout="60000">60s</button>
            <input type="number" id="__rec_timeout_custom_val" min="5" max="300" placeholder="s"
              style="width:34px;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:10px monospace;padding:2px 3px;text-align:center;flex:0 0 auto;">
            <button class="rec-btn" id="__rec_btn_customtimeout" style="flex:0 0 auto;padding:2px 6px;">Set</button>
          </div>
          <!-- Add-step form (hidden by default) -->
          <div id="__rec_addstep_form" style="display:none;margin:2px 8px 4px;background:#071320;border:1px solid #1565c0;border-radius:4px;padding:6px;">
            <div style="color:#90caf9;font-size:10px;margin-bottom:4px;">Add Step After Current</div>
            <select id="__rec_addstep_type" style="width:100%;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px;margin-bottom:4px;">
              <option value="wait">⏱ Wait (ms)</option>
              <option value="click">Click (capture)</option>
              <option value="assert-visible">Assert Visible (capture)</option>
              <option value="assert-text">Assert Text (capture)</option>
            </select>
            <input type="number" id="__rec_addstep_ms" placeholder="e.g. 2000" style="display:block;width:100%;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;margin-bottom:4px;">
            <div id="__rec_capture_row" style="display:none;margin-bottom:4px;">
              <button class="rec-btn blue" id="__rec_btn_capture_next" style="width:100%">📍 Capture Next Click</button>
            </div>
            <div class="rec-btn-row" style="padding:0">
              <button class="rec-btn green" id="__rec_btn_addstep_insert">Insert</button>
              <button class="rec-btn red"   id="__rec_btn_addstep_cancel">Cancel</button>
            </div>
          </div>
          <!-- Step history -->
          <div id="__rec_history_list" style="display:none;max-height:80px;overflow-y:auto;margin:2px 8px 0;background:#071320;border-radius:4px;padding:2px 4px;">
            <div style="color:#37474f;font-size:10px;font-style:italic">No steps yet</div>
          </div>
          <div class="rec-btn-row">
            <button class="rec-btn blue"   id="__rec_btn_manual">🛠 Fix Manually</button>
            <button class="rec-btn yellow" id="__rec_btn_restart">↩ Restart</button>
            <button class="rec-btn red"    id="__rec_btn_quit">✖ Quit</button>
          </div>
        </div>
        <div class="rec-resize-handle rec-resize-se" data-dir="se"></div>
        <div class="rec-resize-handle rec-resize-sw" data-dir="sw"></div>
        <div class="rec-resize-handle rec-resize-ne" data-dir="ne"></div>
        <div class="rec-resize-handle rec-resize-s"  data-dir="s"></div>
      `;
      document.body.appendChild(panel);

      // Drag
      const header = panel.querySelector('#__rec_header');
      let dx=0,dy=0,drag=false;
      header.addEventListener('mousedown', e => { drag=true; dx=e.clientX-panel.offsetLeft; dy=e.clientY-panel.offsetTop; e.preventDefault(); });
      document.addEventListener('mousemove', e => { if(!drag)return; panel.style.left=(e.clientX-dx)+'px'; panel.style.top=(e.clientY-dy)+'px'; panel.style.right='auto'; });
      document.addEventListener('mouseup', () => { drag=false; resizing=false; });

      // Resize
      let resizing=false, resizeDir='', rsX=0, rsY=0, rsW=0, rsH=0;
      panel.querySelectorAll('.rec-resize-handle').forEach(handle => {
        handle.addEventListener('mousedown', e => {
          e.preventDefault(); e.stopPropagation();
          resizing=true; resizeDir=handle.dataset.dir;
          rsX=e.clientX; rsY=e.clientY;
          rsW=panel.offsetWidth; rsH=panel.offsetHeight;
        });
      });
      document.addEventListener('mousemove', e => {
        if (!resizing) return;
        const dx=e.clientX-rsX, dy=e.clientY-rsY;
        if (resizeDir.includes('e')) panel.style.width  = Math.max(280, rsW+dx)+'px';
        if (resizeDir.includes('s')) panel.style.height = Math.max(200, rsH+dy)+'px';
        if (resizeDir.includes('w')) panel.style.width  = Math.max(280, rsW-dx)+'px';
      });

      // Mode buttons (record)
      panel.querySelectorAll('.rec-btn[data-mode]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          const m = btn.dataset.mode;
          if (m === 'wait-for') {
            panel.querySelectorAll('.rec-btn[data-mode]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            if (window.__recCmd) window.__recCmd('mode:wait-for');
            return;
          }
          panel.querySelectorAll('.rec-btn[data-mode]').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          if (window.__recCmd) window.__recCmd('mode:' + m);
        });
      });

      // Wait presets (record)
      panel.querySelectorAll('.rec-btn[data-wait]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          if (window.__recCmd) window.__recCmd('wait:' + btn.dataset.wait);
        });
      });
      panel.querySelector('#__rec_btn_customwait').addEventListener('click', e => {
        e.stopPropagation();
        const ms = prompt('Wait how many milliseconds?', '2000');
        if (ms && !isNaN(parseInt(ms)) && window.__recCmd) window.__recCmd('wait:' + parseInt(ms));
      });

      // Smart wait buttons (Wait Text / Wait URL)
      let smartWaitMode = null;
      const smartWaitRow = panel.querySelector('#__rec_smartwait_row');
      const smartWaitInput = panel.querySelector('#__rec_smartwait_value');
      const showSmartWait = (mode, placeholder) => {
        smartWaitMode = mode;
        smartWaitRow.style.display = 'block';
        smartWaitInput.placeholder = placeholder;
        smartWaitInput.value = '';
        smartWaitInput.focus();
      };
      panel.querySelector('#__rec_btn_wait_text').addEventListener('click', e => {
        e.stopPropagation(); showSmartWait('text', 'Text to wait for...');
      });
      panel.querySelector('#__rec_btn_wait_url').addEventListener('click', e => {
        e.stopPropagation(); showSmartWait('url', 'URL pattern, e.g. **/results**');
      });
      panel.querySelector('#__rec_btn_smartwait_set').addEventListener('click', e => {
        e.stopPropagation();
        const val = smartWaitInput.value.trim();
        if (!val || !smartWaitMode) return;
        smartWaitRow.style.display = 'none';
        if (window.__recCmd) window.__recCmd('mode:wait-for-' + smartWaitMode + ':' + encodeURIComponent(val));
        smartWaitMode = null;
      });
      smartWaitInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_smartwait_set').click(); }
        if (e.key === 'Escape') { e.stopPropagation(); smartWaitRow.style.display = 'none'; smartWaitMode = null; }
      });

      // Pause/Done/Cancel (record)
      let paused=false;
      panel.querySelector('#__rec_btn_pause').addEventListener('click', e => {
        e.stopPropagation(); paused=!paused;
        panel.querySelector('#__rec_btn_pause').textContent = paused ? '▶ Resume' : 'Pause';
        if (window.__recCmd) window.__recCmd(paused ? 'pause' : 'resume');
      });
      panel.querySelector('#__rec_btn_done').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('done');
      });
      panel.querySelector('#__rec_btn_cancel').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('cancel');
      });

      // Replay buttons
      panel.querySelector('#__rec_btn_back').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:back');
      });
      panel.querySelector('#__rec_btn_execute').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:next');
      });
      panel.querySelector('#__rec_btn_skip').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:skip');
      });
      panel.querySelector('#__rec_btn_stop').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:stop');
      });
      panel.querySelector('#__rec_btn_force').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:force');
      });
      panel.querySelector('#__rec_btn_restart').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:restart');
      });
      panel.querySelector('#__rec_btn_quit').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:quit');
      });
      panel.querySelectorAll('.rec-btn[data-replay-wait]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          if (window.__recCmd) window.__recCmd('replay:wait:' + btn.dataset.replayWait);
        });
      });
      panel.querySelector('#__rec_btn_customreplaywait').addEventListener('click', e => {
        e.stopPropagation();
        const ms = prompt('Insert wait — how many milliseconds?', '2000');
        if (ms && !isNaN(parseInt(ms)) && window.__recCmd) window.__recCmd('replay:wait:' + parseInt(ms));
      });

      // Timeout preset buttons
      panel.querySelectorAll('.rec-btn[data-timeout]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          panel.querySelectorAll('.rec-btn[data-timeout]').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          if (window.__recCmd) window.__recCmd('replay:timeout:' + btn.dataset.timeout);
        });
      });
      panel.querySelector('#__rec_btn_customtimeout').addEventListener('click', e => {
        e.stopPropagation();
        const input = panel.querySelector('#__rec_timeout_custom_val');
        const sec = parseInt(input?.value || '0');
        if (sec > 0) {
          panel.querySelectorAll('.rec-btn[data-timeout]').forEach(b => b.classList.remove('active'));
          panel.querySelector('#__rec_btn_customtimeout').classList.add('active');
          if (window.__recCmd) window.__recCmd('replay:timeout:' + (sec * 1000));
        }
      });
      panel.querySelector('#__rec_timeout_custom_val')?.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_customtimeout').click(); }
        e.stopPropagation();
      });

      // Add Step form
      const addstepForm = panel.querySelector('#__rec_addstep_form');
      const addstepType = panel.querySelector('#__rec_addstep_type');
      const addstepMs   = panel.querySelector('#__rec_addstep_ms');
      const captureRow  = panel.querySelector('#__rec_capture_row');
      const toggleAddForm = (show) => { addstepForm.style.display = show ? 'block' : 'none'; };
      const syncAddType   = () => {
        const v = addstepType.value;
        addstepMs.style.display   = v === 'wait' ? 'block' : 'none';
        captureRow.style.display  = v !== 'wait' ? 'block' : 'none';
      };
      panel.querySelector('#__rec_btn_addstep').addEventListener('click', e => {
        e.stopPropagation();
        const visible = addstepForm.style.display !== 'none';
        toggleAddForm(!visible);
        if (!visible) syncAddType();
      });
      addstepType.addEventListener('change', e => { e.stopPropagation(); syncAddType(); });
      panel.querySelector('#__rec_btn_addstep_cancel').addEventListener('click', e => {
        e.stopPropagation(); toggleAddForm(false);
        if (window.__recCmd) window.__recCmd('replay:addstep:cancel');
      });
      panel.querySelector('#__rec_btn_addstep_insert').addEventListener('click', e => {
        e.stopPropagation();
        const type = addstepType.value;
        if (type === 'wait') {
          const ms = parseInt(addstepMs.value) || 2000;
          toggleAddForm(false);
          if (window.__recCmd) window.__recCmd('replay:addstep:' + JSON.stringify({ mode:'wait', ms }));
        }
        // click/assert capture handled via capture button
      });
      panel.querySelector('#__rec_btn_capture_next').addEventListener('click', e => {
        e.stopPropagation();
        const type = addstepType.value;
        toggleAddForm(false);
        if (window.__recCmd) window.__recCmd('replay:addstep-capture:' + type);
      });

      // File chooser
      panel.querySelector('#__rec_btn_setfile').addEventListener('click', e => {
        e.stopPropagation();
        const val = panel.querySelector('#__rec_file_input').value.trim();
        if (val && window.__recFilePath) window.__recFilePath(val);
      });
      panel.querySelector('#__rec_file_input').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_setfile').click(); }
      });
      panel.querySelector('#__rec_btn_cancelfile').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recFilePath) window.__recFilePath('__CANCEL__');
      });

      // Startup buttons
      panel.querySelector('#__rec_btn_startup_record').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('startup:record-new');
      });
      panel.querySelector('#__rec_btn_startup_quit').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('startup:q');
      });

      // Save-as buttons
      panel.querySelector('#__rec_btn_saveas_save').addEventListener('click', e => {
        e.stopPropagation();
        const name = panel.querySelector('#__rec_saveas_name').value.trim();
        if (name && window.__recCmd) window.__recCmd('saveas:' + encodeURIComponent(name));
      });
      panel.querySelector('#__rec_btn_saveas_skip').addEventListener('click', e => {
        e.stopPropagation();
        if (window.__recCmd) window.__recCmd('saveas:skip');
      });
      panel.querySelector('#__rec_saveas_name').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_saveas_save').click(); }
        else e.stopPropagation();
      });

      // Review buttons
      panel.querySelector('#__rec_btn_review_keep').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('review:confirm');
      });
      panel.querySelector('#__rec_btn_review_remove').addEventListener('click', e => {
        e.stopPropagation();
        if (reviewMarked.size === 0) { if (window.__recCmd) window.__recCmd('review:confirm'); return; }
        if (window.__recCmd) window.__recCmd('review:remove:' + Array.from(reviewMarked).sort((a,b)=>a-b).join(','));
      });

      // Locator override (replay)
      panel.querySelector('#__rec_btn_apply_locator').addEventListener('click', e => {
        e.stopPropagation();
        const val = panel.querySelector('#__rec_locator_override').value.trim();
        if (val && window.__recCmd) window.__recCmd('replay:setlocator:' + encodeURIComponent(val));
      });
      panel.querySelector('#__rec_locator_override').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_apply_locator').click(); }
      });

      // Fix Manually
      panel.querySelector('#__rec_btn_manual').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:manual');
      });

      // Session buttons
      panel.querySelector('#__rec_btn_session_replay').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:replay');
      });
      panel.querySelector('#__rec_btn_session_record').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:record');
      });
      panel.querySelector('#__rec_btn_session_close').addEventListener('click', e => {
        e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:close');
      });
    }

    // ── Public API (called from Node via page.evaluate) ────────────────────

    window.__recSetMode = function(mode) {
      currentMode = mode;
      const recSection    = document.getElementById('__rec_record_section');
      const repSection    = document.getElementById('__rec_replay_section');
      const log           = document.getElementById('__rec_log');
      const replayInfo    = document.getElementById('__rec_replay_info');
      const modeLabel     = document.getElementById('__rec_mode_label');
      const blink         = document.getElementById('__rec_blink');
      if (!recSection) return;
      if (mode === 'replay') {
        recSection.style.display  = 'none';
        repSection.style.display  = 'block';
        log.style.display         = 'none';
        replayInfo.style.display  = 'block';
        modeLabel.textContent     = '▶ REPLAY';
        modeLabel.style.color     = '#a5d6a7';
        blink.style.background    = '#43a047';
        blink.style.animationName = 'none';
      } else if (mode === 'idle') {
        recSection.style.display  = 'none';
        repSection.style.display  = 'none';
        log.style.display         = 'none';
        replayInfo.style.display  = 'none';
        modeLabel.textContent     = '⏸';
        modeLabel.style.color     = '#546e7a';
        blink.style.background    = '#546e7a';
        blink.style.animationName = 'none';
      } else {
        recSection.style.display  = 'block';
        repSection.style.display  = 'none';
        log.style.display         = 'block';
        replayInfo.style.display  = 'none';
        modeLabel.textContent     = 'REC';
        modeLabel.style.color     = '#90caf9';
        blink.style.background    = '#f44336';
        blink.style.animationName = '__rec_blink';
      }
    };

    window.__recSetReplayStep = function(info) {
      // info: { stepNum, total, type, preview, locator, statusIcon, statusText, locked }
      const h = document.getElementById('__rec_replay_step_header');
      if (h) h.textContent = `Step ${info.stepNum} / ${info.total}`;
      document.getElementById('__rec_step_counter').textContent = `${info.stepNum}/${info.total}`;
      const set = (id, val) => { const el=document.getElementById(id); if(el) el.textContent=val||''; };
      set('ri_type',    info.type || '');
      set('ri_preview', info.preview || '');
      set('ri_locator', info.locator || '(none)');
      set('ri_status',  (info.statusIcon||'') + ' ' + (info.statusText||''));
      // disable Execute button when no locator
      const execBtn = document.getElementById('__rec_btn_execute');
      if (execBtn) {
        execBtn.disabled = !!info.locked;
        execBtn.style.opacity = info.locked ? '0.4' : '1';
      }
      // disable Back button at step 1
      const backBtn = document.getElementById('__rec_btn_back');
      if (backBtn) {
        backBtn.disabled = !!info.isFirst;
        backBtn.style.opacity = info.isFirst ? '0.4' : '1';
      }
      // pre-fill locator override with current locator
      const overrideInput = document.getElementById('__rec_locator_override');
      if (overrideInput) overrideInput.value = info.locator || '';
    };

    window.__recSetStatus = function(text) {
      const bar = document.getElementById('__rec_status_bar');
      if (!bar) return;
      bar.textContent = text || '';
      const t = text || '';
      if (t.startsWith('✅') || t.startsWith('🔧')) bar.style.color = '#4caf50';
      else if (t.startsWith('❌'))                   bar.style.color = '#ef5350';
      else if (t.startsWith('⚠️'))                  bar.style.color = '#ff9800';
      else if (t.startsWith('⏳') || t.startsWith('🛠') || t.startsWith('▶')) bar.style.color = '#ffd54f';
      else                                           bar.style.color = '#80cbc4';
    };

    window.__recShowFileChooser = function(show, hint) {
      const fc = document.getElementById('__rec_file_chooser');
      if (!fc) return;
      fc.style.display = show ? 'block' : 'none';
      if (show) {
        const inp = document.getElementById('__rec_file_input');
        if (inp) { inp.value = ''; inp.focus(); }
        if (hint) document.querySelector('#__rec_file_chooser .fc-label').textContent = hint;
        document.getElementById('__rec_status_bar').textContent = '📁 File chooser open — paste path below';
      }
    };

    window.__recAddHistory = function(entry) {
      // entry: { stepIdx, stepNum, icon, type, preview }
      const list = document.getElementById('__rec_history_list');
      if (!list) return;
      list.style.display = 'block';
      // Remove placeholder
      const placeholder = list.querySelector('[style*="italic"]');
      if (placeholder) placeholder.remove();
      const row = document.createElement('div');
      row.className = 'hist-item';
      row.dataset.stepIdx = entry.stepIdx;
      row.innerHTML = `<button class="hi-trash" data-stepidx="${entry.stepIdx}">🗑</button><span class="hi-text">${entry.icon} [${entry.stepNum}] ${entry.type} — ${entry.preview}</span>`;
      row.querySelector('.hi-trash').addEventListener('click', ev => {
        ev.stopPropagation();
        const n = parseInt(ev.currentTarget.dataset.stepidx);
        row.remove();
        if (window.__recCmd) window.__recCmd('replay:remove:' + n);
      });
      list.appendChild(row);
      // Keep max 8 entries
      while (list.children.length > 8) list.removeChild(list.firstChild);
      list.scrollTop = list.scrollHeight;
    };

    window.__recShowSession = function(show, info) {
      const sec    = document.getElementById('__rec_session_section');
      const recSec = document.getElementById('__rec_record_section');
      const log    = document.getElementById('__rec_log');
      const divider = document.querySelector('.rec-divider');
      if (!sec) return;
      sec.style.display = show ? 'block' : 'none';
      if (recSec) recSec.style.display = show ? 'none' : 'block';
      if (log)    log.style.display    = show ? 'none' : 'block';
      if (divider) divider.style.display = show ? 'none' : 'block';
      if (show && info) {
        const el = document.getElementById('__rec_session_info');
        if (el) el.textContent = info;
      }
    };

    window.__recShowStartup = function(show, info) {
      const sec    = document.getElementById('__rec_startup_section');
      const recSec = document.getElementById('__rec_record_section');
      const log    = document.getElementById('__rec_log');
      const divider = document.querySelector('.rec-divider');
      if (!sec) return;
      sec.style.display = show ? 'block' : 'none';
      if (recSec) recSec.style.display = show ? 'none' : 'block';
      if (log)    log.style.display    = show ? 'none' : 'block';
      if (divider) divider.style.display = show ? 'none' : 'block';
      if (show && info) {
        const el = document.getElementById('__rec_startup_info');
        if (el) el.textContent = info;
      }
    };

    window.__recShowSessionList = function(sessions) {
      const container = document.getElementById('__rec_session_items');
      if (!container) return;
      container.innerHTML = '';
      if (!sessions || sessions.length === 0) {
        container.innerHTML = '<div style="color:#37474f;font-size:10px;font-style:italic;padding:4px">No saved sessions — record one!</div>';
        return;
      }
      sessions.forEach(s => {
        const row = document.createElement('div');
        row.className = 'session-item';
        row.dataset.slug = s.slug;
        row.innerHTML = `<span class="si-name" title="${s.slug}">${s.name || s.slug}</span><span class="si-count">${s.stepCount} steps</span><button class="si-del" title="Delete">🗑</button>`;
        row.addEventListener('click', e => {
          if (e.target.classList.contains('si-del')) return;
          e.stopPropagation();
          container.querySelectorAll('.session-item').forEach(r => r.classList.remove('selected'));
          row.classList.add('selected');
          if (window.__recCmd) window.__recCmd('startup:load:' + s.slug);
        });
        row.querySelector('.si-del').addEventListener('click', e => {
          e.stopPropagation();
          if (window.__recCmd) window.__recCmd('startup:delete:' + s.slug);
        });
        container.appendChild(row);
      });
    };

    window.__recShowSaveAs = function(defaultName) {
      const sec    = document.getElementById('__rec_saveas_section');
      const recSec = document.getElementById('__rec_record_section');
      const log    = document.getElementById('__rec_log');
      if (!sec) return;
      if (recSec) recSec.style.display = 'none';
      if (log)    log.style.display    = 'none';
      sec.style.display = 'block';
      const inp = document.getElementById('__rec_saveas_name');
      if (inp) { inp.value = defaultName || ''; setTimeout(() => inp.focus(), 50); }
    };

    window.__recHideSaveAs = function() {
      const sec = document.getElementById('__rec_saveas_section');
      if (sec) sec.style.display = 'none';
    };

    window.__recShowReview = function(steps) {
      const sec = document.getElementById('__rec_review_section');
      if (!sec) return;
      if (steps === false) { sec.style.display = 'none'; return; }
      reviewMarked = new Set();
      const list = document.getElementById('__rec_review_list');
      if (!list) return;
      list.innerHTML = '';
      (steps || []).forEach((s, idx) => {
        const row = document.createElement('div');
        row.className = 'review-item';
        const icon = s.mode === 'wait' ? '⏱' : s.best ? '✅' : '⚠️';
        const modeLabel = s.mode === 'wait'
          ? `wait ${s.ms}ms`
          : s.mode === 'fill' ? `fill("${(s.fillVal||'').substring(0,12)}")` : s.mode;
        const preview = (s.data?.text || s.data?.placeholder || s.data?.tag || '?').substring(0,28).replace(/\n/g,' ');
        row.innerHTML = `<button class="ri-trash" data-idx="${idx}">🗑</button><span class="ri-text">${icon} [${idx+1}] ${modeLabel} — ${preview}</span>`;
        row.querySelector('.ri-trash').addEventListener('click', e => {
          e.stopPropagation();
          const i = parseInt(e.currentTarget.dataset.idx);
          if (reviewMarked.has(i)) { reviewMarked.delete(i); row.classList.remove('marked'); }
          else { reviewMarked.add(i); row.classList.add('marked'); }
        });
        list.appendChild(row);
      });
      sec.style.display = 'block';
      const bar = document.getElementById('__rec_status_bar');
      if (bar) bar.textContent = `Review — ${steps.length} step${steps.length===1?'':'s'}. Mark to remove, then confirm.`;
    };

    window.__recUpdatePanel = function(stepNum, logEntry) {
      document.getElementById('__rec_step_counter').textContent = 'step ' + stepNum;
      const log = document.getElementById('__rec_log');
      if (log) {
        const div = document.createElement('div');
        div.textContent = logEntry;
        log.appendChild(div);
        while (log.children.length > 10) log.removeChild(log.firstChild);
        log.scrollTop = log.scrollHeight;
      }
      document.getElementById('__rec_status_bar').textContent = `[${stepNum}] ${logEntry}`;
    };

    // ── Tooltip ────────────────────────────────────────────────────────────
    function injectTooltip() {
      if (document.getElementById('__rec_tip')) return;
      tip = document.createElement('div');
      tip.id = '__rec_tip'; tip.style.display = 'none';
      document.body.appendChild(tip);
    }

    function init() { injectTooltip(); injectPanel(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    // ── Element helpers ────────────────────────────────────────────────────
    function getPreview(el) {
      const tag=el.tagName.toLowerCase(), id=el.id?`#${el.id}`:'';
      const tid=el.getAttribute('data-testid')?`[testid="${el.getAttribute('data-testid')}"]`:'';
      const cls=typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\s+/).slice(0,2).join('.'):'';
      return `<${tag}${id||tid||cls}> ${(el.innerText||'').trim().substring(0,40)}`;
    }
    function getParents(el) {
      const a=[]; let c=el.parentElement;
      for(let i=0;i<4&&c&&c.tagName!=='BODY';i++){
        a.push({tag:c.tagName.toLowerCase(),id:c.id||'',className:typeof c.className==='string'?c.className:'',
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
      return{tag:el.tagName.toLowerCase(),id:el.id||'',className:typeof el.className==='string'?el.className:'',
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
      setTimeout(()=>el.setAttribute('style',p),900);
    }

    // ── Event listeners ────────────────────────────────────────────────────
    document.addEventListener('mouseover',e=>{
      const el=e.target;
      if(el.closest('#__rec_panel')||el.id==='__rec_tip')return;
      if(hoverEl&&hoverEl!==el)hoverEl.classList.remove('__rec_h');
      hoverEl=el; el.classList.add('__rec_h');
      if(!tip)injectTooltip();
      if(tip){tip.textContent=getPreview(el);tip.style.display='block';}
    },true);
    document.addEventListener('mouseout',e=>{
      if(e.target.closest&&e.target.closest('#__rec_panel'))return;
      e.target.classList.remove('__rec_h');
      if(tip)tip.style.display='none';
    },true);
    document.addEventListener('click',e=>{
      if(typeof window.__recClick!=='function')return;
      const el=e.target;
      if(el.closest('#__rec_panel')||el.id==='__rec_tip')return;
      window.__recClick(elData(el));
      flash(el,'#00e676','rgba(0,230,118,0.12)');
    },true);
    document.addEventListener('change',e=>{
      const el=e.target;
      // Never capture events from the recorder panel itself
      if(el.closest('#__rec_panel'))return;
      const tag=el.tagName.toLowerCase();
      if(!['input','textarea','select'].includes(tag))return;
      // file inputs always give C:\fakepath\... — handled via filechooser event in Node
      if(el.type==='file')return;
      if(el.type==='checkbox'||el.type==='radio'){
        if(typeof window.__recCheck!=='function')return;
        const d=elData(el); d.checked=el.checked; d.fillValue=el.value;
        window.__recCheck(d); flash(el,'#ce93d8','rgba(206,147,216,0.15)'); return;
      }
      if(typeof window.__recFill!=='function')return;
      const d=elData(el);
      d.fillValue=tag==='select'?(el.options[el.selectedIndex]?.value||el.value):el.value;
      window.__recFill(d); flash(el,'#ffd600','rgba(255,214,0,0.12)');
    },true);
  });
}

// ─── RECORD ───────────────────────────────────────────────────────────────────

let steps_ref   = [];
let stepNum_ref = { n: 1 };

function doRecord(page) {
  let mode='click', paused=false, waitForMode=false;
  const steps=[];
  steps_ref   = steps;
  stepNum_ref.n = 1;
  let stepNum = 1;
  let resolveRecord = null;

  const modeMap = {click:'1:click','assert-visible':'3:assert-vis','assert-text':'4:assert-txt','assert-enabled':'5:assert-en'};
  const modeStr = () => waitForMode ? 'wait-for' : (modeMap[mode]||mode);

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  RECORDING — use the blue panel in the browser.');
  console.log('  Terminal shortcuts (backup):');
  console.log('    1 3 4 5   — switch mode');
  console.log('    wait 3000 — insert 3s wait step');
  console.log('    wait-for  — next click = assert-visible');
  console.log('    pause / resume / done / cancel');
  console.log('════════════════════════════════════════════════════════\n');

  global.__cmdHandler = (cmd) => {
    const c = (cmd||'').trim().toLowerCase();

    if (c === 'cancel') {
      if (resolveRecord) { resolveRecord(null); resolveRecord=null; }
      return;
    }
    if (c === 'done') {
      if (resolveRecord) { resolveRecord(steps); resolveRecord=null; }
      return;
    }
    if (c === 'pause')  { paused=true;  panelEval(page, () => { window.__recSetStatus && window.__recSetStatus('⏸ Paused — click Resume to continue'); }); return; }
    if (c === 'resume') { paused=false; panelEval(page, () => { window.__recSetStatus && window.__recSetStatus('▶ Recording...'); }); return; }

    // Wait from panel or terminal
    const waitMatch = c.match(/^wait:(\d+)$/);
    if (waitMatch) {
      const ms = parseInt(waitMatch[1]);
      steps.push({ mode:'wait', ms, data: EMPTY_DATA(), best: null });
      console.log(`  [${String(stepNum).padStart(2)}] ⏱  wait ${ms}ms`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] ⏱ wait ${ms}ms` });
      stepNum++; stepNum_ref.n = stepNum;
      return;
    }

    // Smart waits: wait-for-text and wait-for-url create steps immediately
    if (c.startsWith('mode:wait-for-text:') || c.startsWith('mode:wait-for-url:')) {
      const isText = c.startsWith('mode:wait-for-text:');
      const raw = c.slice(isText ? 'mode:wait-for-text:'.length : 'mode:wait-for-url:'.length);
      const val = decodeURIComponent(raw);
      if (!val) return;
      const stepMode = isText ? 'wait-for-text' : 'wait-for-url';
      const stepData = isText ? { text: val, timeoutMs: 60000, data: EMPTY_DATA(), best: null }
                               : { urlPattern: val, timeoutMs: 60000, data: EMPTY_DATA(), best: null };
      steps.push({ mode: stepMode, ...stepData });
      const preview = `"${val.substring(0, 40)}"`;
      console.log(`  [${String(stepNum).padStart(2)}] ⏳ ${stepMode}: ${preview}`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] ⏳ ${stepMode}: ${val.substring(0, 30)}` });
      stepNum++; stepNum_ref.n = stepNum;
      return;
    }

    if (c.startsWith('mode:')) {
      const newMode = c.slice(5);
      if (newMode === 'wait-for') { waitForMode = true; return; }
      if (['click','assert-visible','assert-text','assert-enabled','assert-extract'].includes(newMode)) {
        mode = newMode; waitForMode = false;
      }
    }
  };

  global.__onCapture = async (data) => {
    if (paused) return;

    const eventType = data._event;
    let effectiveMode;
    if (eventType === 'fill')       effectiveMode = 'fill';
    else if (eventType === 'check') effectiveMode = 'check';
    else if (waitForMode)           effectiveMode = 'wait-for-element';
    else                            effectiveMode = mode;
    if (waitForMode) waitForMode = false;

    await panelSetStatus(page, `Validating step ${stepNum}...`);

    const best = await findBestLocator(page, data);

    const preview = (data.text||data.placeholder||`<${data.tag}>`).substring(0,40).replace(/\n/g,' ');
    let modeIcon;
    if (effectiveMode==='fill')           modeIcon=`fill("${(data.fillVal||'').substring(0,12)}")`;
    else if (effectiveMode==='check')     modeIcon=`${data.checked?'check':'uncheck'}`;
    else if (effectiveMode==='assert-extract') modeIcon=`extract("${(data.text||'').substring(0,20)}")`;
    else if (effectiveMode==='wait-for-element') modeIcon='wait-for-element';
    else modeIcon=effectiveMode;

    if (best) {
      console.log(`  [${String(stepNum).padStart(2)}] ✅ ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       ${best.expr}`);
    } else {
      console.log(`  [${String(stepNum).padStart(2)}] ⚠️  ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       no unique locator — will fix on replay`);
    }

    const stepEntry = { mode:effectiveMode, data, best };
    if (effectiveMode==='fill')           stepEntry.fillVal = data.fillVal||'';
    if (effectiveMode==='check')          { stepEntry.checked=data.checked; stepEntry.fillValue=data.fillValue||''; }
    if (effectiveMode==='assert-extract') stepEntry.expectedText = (data.text||'').trim().substring(0,200);
    if (effectiveMode==='wait-for-element') stepEntry.timeoutMs = 60000;
    steps.push(stepEntry);

    const logEntry = `[${stepNum}] ${modeIcon.substring(0,18)} — ${preview.substring(0,28)}`;
    try { await page.evaluate(({n, log}) => { window.__recUpdatePanel && window.__recUpdatePanel(n, log); }, { n:stepNum, log:logEntry }); } catch(_) {}

    stepNum++; stepNum_ref.n = stepNum;
    if (eventType!=='fill' && eventType!=='check') mode='click';
    await panelSetStatus(page, `[${stepNum-1}] ${logEntry}`);
  };

  function cleanup() {
    rl.removeListener('line', terminalHandler);
    global.__cmdHandler = null;
    global.__onCapture  = null;
  }

  const terminalHandler = (line) => {
    if (global.__blockTerminal) return;
    const raw = line.trim();
    const cmd = raw.toLowerCase();
    const waitMatch = cmd.match(/^wait\s+(\d+)$/);
    if (waitMatch) { global.__cmdHandler && global.__cmdHandler('wait:' + waitMatch[1]); return; }
    if (cmd === 'wait-for') { global.__cmdHandler && global.__cmdHandler('mode:wait-for'); return; }
    const numMap = {'1':'click','3':'assert-visible','4':'assert-text','5':'assert-enabled'};
    const resolved = numMap[cmd] || cmd;
    if (['click','assert-visible','assert-text','assert-enabled'].includes(resolved)) {
      global.__cmdHandler && global.__cmdHandler('mode:' + resolved); return;
    }
    if (['done','cancel','pause','resume'].includes(resolved)) {
      global.__cmdHandler && global.__cmdHandler(resolved); return;
    }
  };
  rl.on('line', terminalHandler);

  return new Promise(resolve => {
    resolveRecord = (result) => { cleanup(); resolve(result); };
  });
}
// cleanup() is now always called through resolveRecord, eliminating the listener leak.

// ─── REPLAY — event-driven, panel is primary ──────────────────────────────────

async function doReplay(savedSteps, page) {
  const steps = savedSteps.map(s => ({...s}));
  let i = 0;
  let fixCount = 0;
  let shouldRestart = false;
  let stepTimeout = STEP_TIMEOUT; // configurable via timeout buttons in panel

  // Switch panel to replay mode
  await panelSetMode(page, 'replay');
  console.log('\n════════════════════════════════════════════════════════');
  console.log('  REPLAY — use the panel buttons in the browser.');
  console.log('  Terminal backup: Enter=execute  s=skip  f=force  w<ms>=wait  r=restart  q=quit');
  console.log('════════════════════════════════════════════════════════\n');

  // Command channel: panel buttons OR terminal both write here
  let _cmdResolve = null;
  const waitForCmd = () => new Promise(resolve => { _cmdResolve = resolve; });
  const sendCmd    = (cmd) => {
    if (cmd === 'replay:stop') {
      if (global.__stopResolve) { global.__stopResolve(); global.__stopResolve = null; }
      return;
    }
    if (_cmdResolve) { const r=_cmdResolve; _cmdResolve=null; r(cmd); }
  };

  global.__cmdHandler = sendCmd;

  // Terminal handler for replay
  const termHandler = (line) => {
    if (global.__blockTerminal) return;
    const t = line.trim().toLowerCase();
    const wm = t.match(/^w\s*(\d+)$/);
    if (wm) { sendCmd('replay:wait:' + wm[1]); return; }
    const map = { '':' replay:next', 's':'replay:skip', 'f':'replay:force', 'r':'replay:restart', 'q':'replay:quit' };
    const mapped = map[t];
    if (mapped !== undefined) sendCmd(mapped.trim()); else sendCmd('replay:next');
  };
  rl.on('line', termHandler);

  const cleanup = () => {
    rl.removeListener('line', termHandler);
    global.__cmdHandler = null;
  };

  while (i < steps.length) {
    const s = steps[i];
    const total = steps.length;

    // ── wait step ──────────────────────────────────────────────────────────
    if (s.mode === 'wait') {
      await panelSetStep(page, {
        stepNum:i+1, total, type:'wait', preview:`${s.ms}ms`,
        locator:'', statusIcon:'⏱', statusText:`${s.ms}ms pause`, isFirst: i===0
      });
      await panelSetStatus(page, `Step ${i+1}/${total} — wait step. Execute or Skip.`);
      console.log(`\n  ─── Step ${i+1}/${total}: wait ${s.ms}ms ───`);
      const cmd = await waitForCmd();
      if (cmd === 'replay:quit') break;
      if (cmd === 'replay:restart') { i=0; shouldRestart=true; break; }
      if (cmd === 'replay:back') { if (i > 0) i--; continue; }
      if (cmd.startsWith('replay:remove:')) {
        const n = parseInt(cmd.slice('replay:remove:'.length));
        if (!isNaN(n) && n >= 0 && n < steps.length) {
          steps.splice(n, 1);
          if (n < i) i--;
          else if (n === i) i = Math.max(0, i - 1);
          await panelSetStatus(page, `🗑 Removed step ${n+1}`);
        }
        continue;
      }
      if (cmd !== 'replay:skip') {
        await panelSetStatus(page, `⏱ Waiting ${s.ms}ms...`);
        await page.waitForTimeout(s.ms);
        await panelSetStatus(page, `✅ Waited ${s.ms}ms`);
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'✅', type:'wait', preview:`${s.ms}ms` });
      } else {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'⏭', type:'wait', preview:`${s.ms}ms` });
      }
      i++; continue;
    }

    // ── dialog step ────────────────────────────────────────────────────────
    if (s.mode === 'dialog') {
      await panelSetStatus(page, `Step ${i+1}/${total} — dialog (auto-accept)`);
      i++; continue;
    }

    // ── smart waits (wait-for-text / wait-for-url — no locator needed) ─────
    if (s.mode === 'wait-for-text' || s.mode === 'wait-for-url') {
      const smartPreview = s.mode === 'wait-for-text'
        ? `"${(s.text||'').substring(0,40)}"` : `URL: ${(s.urlPattern||'').substring(0,40)}`;
      const smartLabel = s.mode === 'wait-for-text'
        ? `body contains "${(s.text||'').substring(0,30)}"` : `waitForURL(${(s.urlPattern||'').substring(0,30)})`;
      await panelSetStep(page, {
        stepNum:i+1, total, type:s.mode, preview:smartPreview,
        locator:smartLabel, statusIcon:'⏳', statusText:`ready — ${Math.round((s.timeoutMs||60000)/1000)}s timeout`, isFirst:i===0
      });
      await panelSetStatus(page, `Step ${i+1}/${total} — ${s.mode}. Execute or Skip.`);
      const cmd = await waitForCmd();
      if (cmd === 'replay:quit')    { break; }
      if (cmd === 'replay:restart') { i=0; shouldRestart=true; break; }
      if (cmd === 'replay:back')    { if (i > 0) i--; continue; }
      if (cmd.startsWith('replay:remove:')) {
        const n = parseInt(cmd.slice('replay:remove:'.length));
        if (!isNaN(n) && n >= 0 && n < steps.length) { steps.splice(n,1); if(n<i)i--; else if(n===i)i=Math.max(0,i-1); }
        continue;
      }
      if (cmd !== 'replay:skip') {
        let tickElapsed = 0;
        const timeoutSecs = Math.round((s.timeoutMs||60000) / 1000);
        const ticker = setInterval(() => {
          tickElapsed++;
          panelSetStatus(page, `⏳ Step ${i+1}/${total} — waiting... ${Math.max(0,timeoutSecs-tickElapsed)}s left`).catch(()=>{});
        }, 1000);
        try {
          if (!s.timeoutMs) s.timeoutMs = stepTimeout;
          await executeStep(page, s);
          clearInterval(ticker);
          await panelSetStatus(page, `✅ Step ${i+1}/${total} done`);
          await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
            { stepIdx:i, stepNum:i+1, icon:'✅', type:s.mode, preview:smartPreview.substring(0,30) });
        } catch(e) {
          clearInterval(ticker);
          const msg = e.message.split('\n')[0].substring(0,80);
          await panelSetStatus(page, `❌ Step ${i+1} failed: ${msg}`);
          await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview:smartPreview,
            locator:smartLabel, statusIcon:'❌', statusText:'timeout — retry or skip', locked:false, isFirst:i===0 });
          const cmd3 = await waitForCmd();
          if (cmd3 === 'replay:quit')    { break; }
          if (cmd3 === 'replay:restart') { i=0; shouldRestart=true; break; }
          if (cmd3 !== 'replay:skip') continue;
        }
      } else {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'⏭', type:s.mode, preview:smartPreview.substring(0,30) });
      }
      i++; continue;
    }

    // ── normal step ────────────────────────────────────────────────────────
    const preview = (s.data?.text||s.data?.placeholder||`<${s.data?.tag||'?'}>`).substring(0,50).replace(/\n/g,' ');
    console.log(`\n  ─── Step ${i+1}/${total}: ${s.mode} — ${preview.substring(0,40)} ───`);

    // Validate current locator
    let locatorOk = false;
    let statusIcon = '⚠️', statusText = 'no locator saved';

    if (s.best?.expr) {
      await panelSetStatus(page, `Step ${i+1}/${total} — checking locator...`);
      try {
        const F   = AsyncFunction;
        const loc = await new F('page', `return ${s.best.expr}`)(page);
        const cnt = await loc.count();
        locatorOk  = cnt > 0;
        statusIcon = locatorOk ? '✅' : '❌';
        statusText = locatorOk ? `found (${cnt} match${cnt>1?'es':''})` : 'not found on page';
      } catch(e) {
        statusIcon = '❌'; statusText = `error: ${e.message.split('\n')[0].substring(0,60)}`;
      }
    }

    // Auto-search for fix if broken
    if (!locatorOk && s.data) {
      await panelSetStatus(page, `Step ${i+1}/${total} — searching alternative locators...`);
      if (process.env.OPENAI_API_KEY) await panelSetStatus(page, `Step ${i+1}/${total} — trying all strategies (LLM fallback available)...`);
      let newBest = await findBestLocator(page, s.data, false);
      const forced = !newBest;
      if (!newBest) newBest = await findBestLocator(page, s.data, true);
      if (newBest) {
        console.log(`  ★ Auto-fix${forced?' [force]':''}: ${newBest.expr}`);
        s.best = newBest; locatorOk = true; fixCount++;
        statusIcon = '🔧'; statusText = `fixed${forced?' (forced)':''}: ${newBest.expr.substring(0,50)}`;
      } else {
        statusText = 'no locator found — use Force-Fix or Skip';
      }
    }

    await panelSetStep(page, {
      stepNum:i+1, total, type:s.mode, preview,
      locator: s.best?.expr || '',
      statusIcon, statusText,
      locked: !locatorOk,
      isFirst: i === 0
    });
    await panelSetStatus(page, `Step ${i+1}/${total} — ${statusIcon} ${statusText}`);

    // Wait for user command
    const cmd = await waitForCmd();

    if (cmd === 'replay:quit')    { break; }
    if (cmd === 'replay:restart') { i=0; shouldRestart=true; break; }

    if (cmd === 'replay:back') {
      if (i > 0) i--;
      continue;
    }

    if (cmd.startsWith('replay:remove:')) {
      const n = parseInt(cmd.slice('replay:remove:'.length));
      if (!isNaN(n) && n >= 0 && n < steps.length) {
        steps.splice(n, 1);
        if (n < i) i--;
        else if (n === i) i = Math.max(0, i - 1);
        await panelSetStatus(page, `🗑 Removed step ${n+1}. ${steps.length} remaining.`);
        console.log(`  🗑 Removed step ${n+1}`);
      }
      continue;
    }

    if (cmd.startsWith('replay:addstep:')) {
      const payload = cmd.slice('replay:addstep:'.length);
      if (payload !== 'cancel') {
        try {
          const newStep = JSON.parse(payload);
          if (newStep.mode === 'wait') newStep.data = EMPTY_DATA();
          if (!newStep.best) newStep.best = null;
          steps.splice(i + 1, 0, newStep);
          await panelSetStatus(page, `➕ Added ${newStep.mode} step at position ${i+2}`);
          console.log(`  ➕ Added ${newStep.mode} step at ${i+2}`);
        } catch(_) {}
      }
      continue;
    }

    if (cmd.startsWith('replay:addstep-capture:')) {
      const captureMode = cmd.slice('replay:addstep-capture:'.length);
      await panelSetStatus(page, `📍 Click any element to add "${captureMode}" step...`);
      console.log(`  📍 Waiting for click to capture "${captureMode}" step...`);
      let captureResolved = false;
      const capturedData = await new Promise(resolve => {
        global.__onCapture = (data) => {
          if (captureResolved) return;
          captureResolved = true; global.__onCapture = null; resolve(data);
        };
        const prevHandler = global.__cmdHandler;
        global.__cmdHandler = (innerCmd) => {
          if (innerCmd === 'replay:addstep:cancel') {
            captureResolved = true; global.__onCapture = null;
            global.__cmdHandler = prevHandler; resolve(null);
          } else { prevHandler && prevHandler(innerCmd); }
        };
      });
      global.__cmdHandler = sendCmd;
      if (capturedData) {
        const best = await findBestLocator(page, capturedData);
        const newStep = { mode: captureMode, data: capturedData, best };
        steps.splice(i + 1, 0, newStep);
        const pr = (capturedData.text||capturedData.placeholder||capturedData.tag||'?').substring(0,30);
        await panelSetStatus(page, `✅ Added ${captureMode}: ${pr}`);
        console.log(`  ➕ Added ${captureMode}: ${pr}`);
      } else {
        await panelSetStatus(page, 'Add step cancelled');
      }
      continue;
    }

    if (cmd.startsWith('replay:setlocator:')) {
      const newExpr = decodeURIComponent(cmd.slice('replay:setlocator:'.length));
      s.best = { p: 0, label: 'manual-override', expr: newExpr };
      locatorOk = true;
      console.log(`  ✏️  Locator override: ${newExpr}`);
      await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview,
        locator:newExpr, statusIcon:'✏️', statusText:'manual override — click Execute', locked:false, isFirst:i===0 });
      await panelSetStatus(page, `✏️ Locator set: ${newExpr.substring(0,50)}`);
      continue;
    }

    if (cmd === 'replay:manual') {
      console.log('  🛠 Fix Manually — click target element in browser to capture locator, then Execute.');
      await panelSetStatus(page, '🛠 Fix Manually — click element to capture locator, or type override, then Execute');
      await panelEval(page, (txt) => {
        const b = document.getElementById('__rec_btn_execute');
        if (b) { b.textContent = '▶ Continue'; b.disabled = false; b.style.opacity = '1'; }
        if (window.__recSetStatus) window.__recSetStatus(txt);
      }, '🛠 Fix Manually — click element OR type locator override, then Continue');

      // Enable click capture so clicking an element finds its locator
      const prevCapture = global.__onCapture;
      global.__onCapture = async (data) => {
        await panelSetStatus(page, '🔍 Finding locator for clicked element...');
        const newBest = await findBestLocator(page, data, false) || await findBestLocator(page, data, true);
        if (newBest) {
          s.best = newBest; locatorOk = true; fixCount++;
          await panelEval(page, (expr) => {
            const inp = document.getElementById('__rec_locator_override');
            if (inp) inp.value = expr;
          }, newBest.expr);
          await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview,
            locator:newBest.expr, statusIcon:'🔧', statusText:'locator captured — click Continue', locked:false, isFirst:i===0 });
          await panelSetStatus(page, `🔧 Locator found: ${newBest.expr.substring(0,50)} — click Continue`);
        } else {
          await panelSetStatus(page, '⚠️ No unique locator found — try another element or type override');
        }
      };

      const manualCmd = await waitForCmd();
      global.__onCapture = prevCapture; // restore

      await panelEval(page, () => {
        const b = document.getElementById('__rec_btn_execute'); if (b) b.textContent = '▶ Execute';
      });
      if (manualCmd === 'replay:quit')    { break; }
      if (manualCmd === 'replay:restart') { i=0; shouldRestart=true; break; }
      if (manualCmd === 'replay:skip') {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'⏭', type:s.mode, preview:preview.substring(0,30) });
        i++; continue;
      }
      if (manualCmd === 'replay:back') { if (i > 0) i--; continue; }
      // replay:next or any other → fall through to execute
    }

    if (cmd === 'replay:skip') {
      console.log(`  ⏭  Step ${i+1} skipped`);
      await panelSetStatus(page, `⏭ Step ${i+1} skipped`);
      await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
        { stepIdx:i, stepNum:i+1, icon:'⏭', type:s.mode, preview:preview.substring(0,30) });
      i++; continue;
    }

    if (cmd.startsWith('replay:timeout:')) {
      const ms = parseInt(cmd.slice('replay:timeout:'.length)) || STEP_TIMEOUT;
      stepTimeout = ms;
      await panelSetStatus(page, `⏱ Timeout set to ${Math.round(ms/1000)}s`);
      console.log(`  ⏱ Step timeout set to ${Math.round(ms/1000)}s`);
      continue;
    }

    if (cmd.startsWith('replay:wait:')) {
      const ms = parseInt(cmd.split(':')[2]) || 2000;
      steps.splice(i, 0, { mode:'wait', ms, data:EMPTY_DATA(), best:null });
      await panelSetStatus(page, `⏱ Inserted wait(${ms}ms) — executing it now`);
      await page.waitForTimeout(ms);
      continue;
    }

    if (cmd === 'replay:force') {
      await panelSetStatus(page, `🔧 Force-fixing locator...`);
      const forced = await findBestLocator(page, s.data, true);
      if (forced) {
        console.log(`  ★ Force-fixed: ${forced.expr}`);
        s.best = forced; locatorOk = true; fixCount++;
        await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview,
          locator:forced.expr, statusIcon:'🔧', statusText:`force-fixed`, locked:false, isFirst:i===0 });
        await panelSetStatus(page, `🔧 Fixed: ${forced.expr.substring(0,50)}`);
      } else {
        await panelSetStatus(page, `❌ Force-fix failed — try Skip`);
        console.log(`  ❌ Force-fix: nothing worked`);
      }
      const cmd2 = await waitForCmd();
      if (cmd2 === 'replay:quit')    { break; }
      if (cmd2 === 'replay:restart') { i=0; shouldRestart=true; break; }
      if (cmd2 === 'replay:skip' || !locatorOk) {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'⏭', type:s.mode, preview:preview.substring(0,30) });
        i++; continue;
      }
    }

    // Execute with live ticker and Stop support (Promise.race with stop-promise)
    if (s.best && locatorOk) {
      if (!s.timeoutMs) s.timeoutMs = stepTimeout;
      await panelSetStatus(page, `▶ Executing step ${i+1}/${total}...`);
      let tickElapsed = 0;
      const timeoutSecs = Math.round(s.timeoutMs / 1000);
      const stopPromise = new Promise(resolve => { global.__stopResolve = resolve; });
      const ticker = setInterval(() => {
        tickElapsed++;
        const left = Math.max(0, timeoutSecs - tickElapsed);
        const msg = tickElapsed < 4
          ? `▶ Executing step ${i+1}/${total}...`
          : tickElapsed < 10
          ? `⏳ Step ${i+1}/${total} — waiting... (${left}s left) — ⏹ to stop`
          : `⏳ Step ${i+1}/${total} — still waiting... ${left}s left — ⏹ to stop`;
        panelSetStatus(page, msg).catch(() => {});
      }, 1000);
      let execErr = null;
      const raceResult = await Promise.race([
        executeStep(page, s).then(() => 'done').catch(e => { execErr = e; return 'error'; }),
        stopPromise.then(() => 'stopped')
      ]);
      clearInterval(ticker);
      global.__stopResolve = null;

      if (raceResult === 'stopped') {
        await panelSetStatus(page, '⏹ Stopped — ◀ Back | ▶ Retry | ⏭ Skip');
        await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview,
          locator:s.best?.expr||'', statusIcon:'⏹', statusText:'stopped — Back / Retry / Skip', locked:false, isFirst:i===0 });
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'⏹', type:s.mode, preview:preview.substring(0,30) });
        const sc = await waitForCmd();
        if (sc === 'replay:quit')    { break; }
        if (sc === 'replay:restart') { i=0; shouldRestart=true; break; }
        if (sc === 'replay:back')    { if (i>0) i--; continue; }
        if (sc === 'replay:skip')    { i++; continue; }
        continue; // Execute → retry same step
      } else if (raceResult === 'done') {
        await panelSetStatus(page, `✅ Step ${i+1}/${total} done`);
        console.log(`  ✅ Step ${i+1} executed`);
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'✅', type:s.mode, preview:preview.substring(0,30) });
      } else {
        const msg = (execErr?.message||'error').split('\n')[0].substring(0,80);
        await panelSetStatus(page, `❌ Step ${i+1} failed: ${msg}`);
        console.log(`  ❌ Step ${i+1} failed: ${msg}`);
        await panelSetStep(page, { stepNum:i+1, total, type:s.mode, preview,
          locator:s.best?.expr, statusIcon:'❌', statusText:'exec error — retry or skip', locked:false, isFirst:i===0 });
        const cmd3 = await waitForCmd();
        if (cmd3 === 'replay:quit')    { break; }
        if (cmd3 === 'replay:restart') { i=0; shouldRestart=true; break; }
        if (cmd3 !== 'replay:skip') continue; // retry
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx:i, stepNum:i+1, icon:'❌', type:s.mode, preview:preview.substring(0,30) });
      }
    } else {
      await panelSetStatus(page, `⚠️ Step ${i+1} — no locator, skipping`);
    }

    i++;
    if (shouldRestart) break;
  }

  cleanup();
  if (shouldRestart) return doReplay(steps, page); // restart from step 1

  if (fixCount > 0) console.log(`\n  ✅  ${fixCount} locator(s) fixed during replay`);
  await panelSetMode(page, 'idle'); // wait for session section to take over
  return steps;
}

// ─── REVIEW ───────────────────────────────────────────────────────────────────

async function doReview(steps, page) {
  // Deduplicate (same logic as before)
  const deduped = [];
  for (let i=0; i<steps.length; i++) {
    const cur=steps[i], next=steps[i+1];
    if (cur.mode==='wait') { deduped.push(cur); continue; }
    if (cur.mode==='fill' && (cur.data?.id==='__rec_file_input' || cur.data?.placeholder==='/Users/you/Downloads/file.pdf')) continue;
    if (cur.mode==='fill' && (cur.fillVal||'').startsWith('C:\\fakepath\\')) continue;
    const sameEl = next && cur.data?.absoluteXPath && cur.data.absoluteXPath===next.data?.absoluteXPath;
    if (cur.mode==='click' && sameEl && (next.mode==='fill'||next.data?._event==='fill')) continue;
    if (cur.mode==='click' && sameEl && next.mode==='click') continue;
    deduped.push(cur);
  }
  if (deduped.length < steps.length) console.log(`\n  Auto-removed ${steps.length-deduped.length} redundant step(s)`);

  let current = [...deduped];

  // Serialize steps for the panel (only essential fields)
  const serialize = (arr) => arr.map(s => ({
    mode: s.mode, fillVal: s.fillVal||'', checked: !!s.checked, ms: s.ms||0,
    best: s.best ? { expr: s.best.expr } : null,
    data: { tag: s.data?.tag||'?', text: s.data?.text||'', placeholder: s.data?.placeholder||'' }
  }));

  // Show review section in panel
  await panelEval(page, (ss) => { if (window.__recShowReview) window.__recShowReview(ss); }, serialize(current));

  // Also print to terminal as reference
  console.log('\n════════════════════════════════════════════════════════');
  console.log('  REVIEW — use the browser panel to mark steps for removal');
  current.forEach((s,i) => {
    if (s.mode==='wait') { console.log(`  [${String(i+1).padStart(2)}] ⏱  wait ${s.ms}ms`); return; }
    const p=(s.data?.text||s.data?.placeholder||`<${s.data?.tag||'?'}>`).substring(0,40).replace(/\n/g,' ');
    const ml = s.mode==='fill'?`fill("${s.fillVal}")`:s.mode==='check'?`${s.checked?'check':'uncheck'}`:s.mode;
    console.log(`  [${String(i+1).padStart(2)}] ${s.best?'✅':'⚠️ '} ${ml.padEnd(22)} ${p}`);
  });
  console.log('════════════════════════════════════════════════════════\n');

  // Set up panel-driven command handler
  let _reviewResolve = null;
  const waitForReviewCmd = () => new Promise(resolve => { _reviewResolve = resolve; });
  const sendReviewCmd    = (cmd) => { if (_reviewResolve) { const r=_reviewResolve; _reviewResolve=null; r(cmd); } };
  global.__cmdHandler = sendReviewCmd;

  while (true) {
    const cmd = await waitForReviewCmd();

    if (cmd === 'review:confirm') break;

    if (cmd.startsWith('review:remove:')) {
      const indices = cmd.slice('review:remove:'.length)
        .split(',').map(n=>parseInt(n)).filter(n=>!isNaN(n)&&n>=0&&n<current.length);
      if (indices.length > 0) {
        const rem = new Set(indices);
        current = current.filter((_,i) => !rem.has(i));
        console.log(`  Removed ${indices.length} step(s). ${current.length} remaining.`);
        await panelEval(page, (ss) => { if (window.__recShowReview) window.__recShowReview(ss); }, serialize(current));
      }
      global.__cmdHandler = sendReviewCmd; // re-arm after removal
      continue;
    }
  }

  global.__cmdHandler = null;
  await panelEval(page, () => { if (window.__recShowReview) window.__recShowReview(false); });
  return current;
}

// ─── BUILD TEST ───────────────────────────────────────────────────────────────

function buildTest(steps, targetUrl) {
  const lines = [
    `// Auto-generated Playwright test — ${new Date().toLocaleString()}`,
    `// Page: ${targetUrl}`,``,
    `const { test, expect } = require('@playwright/test');`,``,
    `const LOCATOR_MAP = ${JSON.stringify(
      Object.fromEntries(steps.map((s,i) => [`step${i+1}`, buildCandidates(s.data||{}).map(c=>c.expr)])),null,2
    )};`,``,
    `test('recorded user flow', async ({ page }) => {`,
    `  await page.goto('${targetUrl}', { waitUntil: 'domcontentloaded' });`,``
  ];

  // Pre-compute which upload steps are "paired" with a triggering click step.
  // A paired upload means the click opens a file chooser dialog; we emit
  // Promise.all([waitForEvent('filechooser'), click()]) and skip the upload step separately.
  const pairedUploadIndices = new Set();
  for (let idx = 0; idx < steps.length; idx++) {
    const s = steps[idx];
    // Only regular clicks (not hidden file inputs) can trigger a file chooser
    const isClickable = !s.mode || s.mode === 'click';
    if (!isClickable || s.data?.inputType === 'file') continue;
    // Find the next meaningful step (skip waits and hidden-file-input clicks)
    for (let j = idx + 1; j < steps.length; j++) {
      if (steps[j].mode === 'wait') continue;
      if (steps[j].mode === 'click' && steps[j].data?.inputType === 'file') continue;
      if (steps[j].mode === 'upload') pairedUploadIndices.add(j);
      break;
    }
  }

  let fcCounter = 0;

  steps.forEach((s,idx) => {
    if (s.mode==='wait') { lines.push(`  // step ${idx+1}: wait`,`  await page.waitForTimeout(${s.ms});`,``); return; }
    // Smart waits — no locator
    if (s.mode==='wait-for-text') {
      lines.push(`  // step ${idx+1}: wait for text`,`  await expect(page.locator('body')).toContainText('${esc(s.text||'')}',{timeout:${s.timeoutMs||60000}});`,``); return;
    }
    if (s.mode==='wait-for-url') {
      lines.push(`  // step ${idx+1}: wait for URL`,`  await page.waitForURL('${esc(s.urlPattern||'')}',{timeout:${s.timeoutMs||60000}});`,``); return;
    }
    // Skip paired upload steps — already emitted by the preceding click
    if (s.mode === 'upload' && pairedUploadIndices.has(idx)) return;

    const preview=(s.data?.text||s.data?.placeholder||s.data?.tag||'?').substring(0,40).replace(/\n/g,' ');
    lines.push(`  // step ${idx+1}: ${preview}`);
    if (s.mode==='dialog') { lines.push(`  page.on('dialog', d => d.accept());`,``); return; }
    if (!s.best) { lines.push(`  // ⚠️  NO LOCATOR`,``); return; }
    const loc=s.best.expr; const T=s.timeoutMs||30000;
    switch(s.mode) {
      case 'fill':
        lines.push(s.data?.tag==='select'
          ?`  await ${loc}.selectOption('${esc(s.fillVal||'')}');`
          :`  await ${loc}.fill('${esc(s.fillVal||'')}');`); break;
      case 'check':
        lines.push(s.checked?`  await ${loc}.check({timeout:${T}});`:`  await ${loc}.uncheck({timeout:${T}});`); break;
      case 'upload':
        lines.push(`  await ${loc}.setInputFiles('${esc(s.filePath||'')}');`); break;
      case 'assert-visible':
      case 'wait-for-element': lines.push(`  await expect(${loc}).toBeVisible({timeout:${T}});`); break;
      case 'assert-text':      lines.push(`  await expect(${loc}).toContainText('${esc((s.data?.text||'').trim().substring(0,80))}',{timeout:${T}});`); break;
      case 'assert-enabled':   lines.push(`  await expect(${loc}).toBeEnabled({timeout:${T}});`); break;
      case 'assert-extract':   lines.push(`  expect((await ${loc}.textContent({timeout:${T}}))?.trim()).toContain('${esc(s.expectedText||'')}');`); break;
      default: {
        // Skip clicks on hidden file inputs — they can't be clicked;
        // the upload step that follows uses setInputFiles and handles it directly.
        if (s.data?.inputType === 'file') { lines.push(`  // step skipped: file input click (handled by upload step)`); break; }

        // Check if next meaningful step is a paired upload → emit Promise.all pattern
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
          lines.push(`  await ${fc}.setFiles('${esc(pairedUpload.filePath||'')}');`);
        } else {
          lines.push(`  await ${loc}.click({timeout:${T}});`);
          const nextReal=steps.slice(idx+1).find(x=>x.mode!=='wait'&&x.best);
          lines.push(nextReal?.best
            ?`  await expect(${nextReal.best.expr}).toBeVisible({timeout:${T}});`
            :`  await page.waitForTimeout(2500);`);
        }
        break;
      }
    }
    lines.push('');
  });
  lines.push('});');
  return lines.join('\n');
}

// ─── RUN TEST ─────────────────────────────────────────────────────────────────

function runTest(file) {
  const r = spawnSync('npx',['playwright','test',file,'--headed','--reporter=line'],
    {stdio:'inherit',timeout:120000});
  return r.status===0;
}

// ─── AUTO-HEAL ────────────────────────────────────────────────────────────────

async function autoHeal(specFile, targetUrl) {
  console.log('\n════════════════════════════════════════════════════════');
  console.log('  AUTO-HEAL\n');
  const code=fs.readFileSync(specFile,'utf8');
  const mapMatch=code.match(/const LOCATOR_MAP = (\{[\s\S]*?\});/);
  if (!mapMatch) { console.log('  No LOCATOR_MAP.\n'); return false; }
  const locatorMap=JSON.parse(mapMatch[1]);
  const stepRegex=/\/\/ step (\d+): (.+)\n\s+(await [^\n]+)/g;
  const steps=[]; const healed={}; let m;
  while((m=stepRegex.exec(code))!==null)
    steps.push({num:parseInt(m[1]),label:m[2],line:m[3].trim()});

  const hb=await chromium.launch({headless:true});
  const hc=await hb.newContext(); const hp=await hc.newPage();
  try { await hp.goto(targetUrl,{waitUntil:'domcontentloaded',timeout:30000}); }
  catch(e) { console.log('  ❌  Cannot navigate:',e.message); await hb.close(); return false; }

  try { for (const step of steps) {
    // Skip recorder-panel artifact steps and pure wait steps (nothing to heal there)
    if (step.line.includes('__rec_file_input') || step.line.includes('__rec_file_chooser') ||
        step.line.includes('waitForTimeout')) {
      console.log(`  Step ${String(step.num).padStart(2)}: (skipped — artifact or wait)`);
      continue;
    }
    const key=`step${step.num}`; const exprs=locatorMap[key]||[];
    process.stdout.write(`  Step ${String(step.num).padStart(2)}: ${step.label.substring(0,38).padEnd(38)} `);
    let ok=false;
    try {
      const F=AsyncFunction;
      const timeout = new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),8000));
      await Promise.race([
        new F('page','expect',step.line.replace(/^await\s+/,''))(hp,expect).catch(e=>{ throw e; }),
        timeout
      ]);
      console.log('✅'); ok=true;
    } catch(_) {}
    if (!ok && !hp.isClosed?.()) { /* continue to heal */ }
    if (ok) continue; console.log('❌');
    let fixed=null;
    for (const expr of exprs) {
      try {
        const F=AsyncFunction;
        const loc=await new F('page',`return ${expr}`)(hp);
        const vis=await loc.filter({visible:true}).count();
        if (vis===1) {
          const fe=(await loc.count())>1?`${expr}.filter({ visible: true })`:expr;
          const ap=step.line.replace(/^await\s+/,'').replace(/page\.(getBy\S+|locator)\([^)]*\)/,'@@');
          fixed={expr:fe,newLine:`await ${fe}${ap.replace('@@','')}`};
          console.log(`       ★ healed → ${fe}`); break;
        }
      } catch(_) {}
    }
    if (!fixed) {
      for (const expr of exprs) {
        try {
          const F=AsyncFunction;
          const loc=await new F('page',`return ${expr}`)(hp);
          const total=await loc.count();
          if (total>0) {
            const fe=total>1?`${expr}.first()`:expr;
            const ap=step.line.replace(/^await\s+/,'').replace(/page\.(getBy\S+|locator)\([^)]*\)/,'@@');
            fixed={expr:fe,newLine:`await ${fe}${ap.replace('@@','')}`};
            console.log(`       ★ force-healed → ${fe}`); break;
          }
        } catch(_) {}
      }
    }
    if (fixed) healed[key]={...fixed,stepNum:step.num,original:step.line};
    else console.log(`       ⚠️  nothing worked`);
  } } catch(he) { console.error('  Heal error:',he.message); }
  finally { try { await hb.close(); } catch(_) {} }

  if (!Object.keys(healed).length) { console.log('\n  Nothing healed.\n'); return false; }
  let hc2=code;
  for (const [,h] of Object.entries(healed)) {
    hc2=hc2.replace(new RegExp(`(  // step ${h.stepNum}: [^\\n]*\\n  )(await [^\\n]+)`),(_,cmt)=>`${cmt}${h.newLine}`);
  }
  fs.writeFileSync(specFile,hc2);
  console.log(`\n  ✅  Fixed ${Object.keys(healed).length} step(s)\n`);
  return true;
}

// ─── SAVE / LOAD ──────────────────────────────────────────────────────────────

function saveSteps(steps) {
  try { fs.writeFileSync(STEPS_FILE,JSON.stringify(steps,null,2)); console.log(`\n  💾  Saved ${steps.length} step(s) → ${STEPS_FILE}`); }
  catch(e) { console.log(`  ⚠️  Cannot save: ${e.message}`); }
}
function loadSteps() {
  try { const r=JSON.parse(fs.readFileSync(STEPS_FILE,'utf8')); return Array.isArray(r)?r:null; }
  catch(_) { return null; }
}

// ─── SESSION MANAGEMENT ───────────────────────────────────────────────────────

const SESSIONS_DIR = 'sessions';

function ensureSessionsDir() {
  if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

function slugify(name) {
  return ((name||'session').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)) || 'session';
}

function listSessions() {
  try {
    ensureSessionsDir();
    return fs.readdirSync(SESSIONS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          const p = `${SESSIONS_DIR}/${f}`;
          const raw = JSON.parse(fs.readFileSync(p,'utf8'));
          const steps = Array.isArray(raw) ? raw : [];
          const mtime = fs.statSync(p).mtime;
          const slug = f.slice(0,-5);
          return { name: slug.replace(/-/g,' '), slug, stepCount: steps.length, mtime, path: p };
        } catch(_) { return null; }
      })
      .filter(Boolean)
      .sort((a,b) => b.mtime - a.mtime);
  } catch(_) { return []; }
}

function saveSession(name, steps) {
  ensureSessionsDir();
  const slug = slugify(name);
  const p = `${SESSIONS_DIR}/${slug}.json`;
  fs.writeFileSync(p, JSON.stringify(steps,null,2));
  saveSteps(steps); // also update default recording-steps.json
  console.log(`  💾 Saved session "${slug}" → ${p}  (${steps.length} steps)`);
  return slug;
}

function loadSessionBySlug(slug) {
  try {
    const p = `${SESSIONS_DIR}/${slug}.json`;
    const raw = JSON.parse(fs.readFileSync(p,'utf8'));
    return Array.isArray(raw) ? raw : null;
  } catch(_) { return null; }
}

function deleteSession(slug) {
  try { fs.unlinkSync(`${SESSIONS_DIR}/${slug}.json`); console.log(`  🗑 Deleted session "${slug}"`); }
  catch(_) {}
}

// Show save-as dialog in panel, wait for name or skip, then persist session.
async function showSaveAs(steps, page) {
  const now = new Date();
  const pad = n => String(n).padStart(2,'0');
  const defaultName = `session-${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

  await panelSetStatus(page, '✅ Recording done — save this session?');
  await panelEval(page, (name) => { if (window.__recShowSaveAs) window.__recShowSaveAs(name); }, defaultName);

  const choice = await new Promise(resolve => {
    let resolved = false;
    global.__cmdHandler = (cmd) => {
      if (resolved) return;
      if (cmd.startsWith('saveas:')) { resolved=true; global.__cmdHandler=null; resolve(cmd.slice('saveas:'.length)); }
    };
  });

  await panelEval(page, () => { if (window.__recHideSaveAs) window.__recHideSaveAs(); });

  if (choice !== 'skip') {
    const name = decodeURIComponent(choice);
    saveSession(name, steps);
    await panelSetStatus(page, `💾 Saved as "${slugify(name)}" — ${steps.length} steps`);
  } else {
    saveSteps(steps);
    await panelSetStatus(page, `✅ Saved ${steps.length} steps (default)`);
  }
  return steps;
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nLaunching browser...');
  const browser = await chromium.launch({headless:false});
  const context = await browser.newContext();
  const page    = await context.newPage();

  let isReplaying = false;

  await injectCapture(context, (data) => { if (global.__onCapture) global.__onCapture(data); });

  // Inject capture into new tabs automatically (exposeBinding + addInitScript are context-level)
  context.on('page', async (newPage) => {
    await newPage.waitForLoadState('domcontentloaded').catch(() => {});
    const navUrl = newPage.url();
    console.log(`  [new tab] → ${navUrl}`);
    await panelSetStatus(newPage, `New tab — ${isReplaying ? 'replay' : 'recording'} active`);
    if (isReplaying) await panelSetMode(newPage, 'replay').catch(() => {});
  });

  page.on('framenavigated', async frame => {
    if (frame!==page.mainFrame()) return;
    const navUrl=frame.url();
    if (navUrl!=='about:blank'&&navUrl!==url) console.log(`  [navigate] → ${navUrl}`);
    // Re-sync panel counter after new page loads
    setTimeout(async () => {
      try { await page.evaluate((n)=>{ if(window.__recSetStatus) window.__recSetStatus(`Recording — ${n-1} step${n-1===1?'':'s'} saved`); }, stepNum_ref.n); } catch(_) {}
    }, 900);
  });

  page.on('dialog', async dialog => {
    console.log(`\n  [dialog] ${dialog.type()}: "${dialog.message().substring(0,60)}"`);
    steps_ref.push({mode:'dialog',dialogType:dialog.type(),message:dialog.message(),best:null,
      data:{tag:'dialog',text:dialog.message(),absoluteXPath:'',placeholder:'',id:'',className:'',
        testid:'',ariaLabel:'',role:'',inputType:'',name:'',href:'',dataAttrs:{},siblingIndex:-1,parents:[]}});
    await dialog.accept();
  });

  // File chooser — shown in panel, terminal as fallback
  page.on('filechooser', async chooser => {
    global.__blockTerminal = true;
    await panelShowFileChooser(page, true,
      '📁 FILE CHOOSER — paste path (file:// and %20 auto-decoded)');

    console.log('\n  📁 File chooser — paste path in the browser panel, OR type here:');
    console.log('  (file:// and %20 are handled automatically. Type "cancel" to skip)\n');

    // Race: panel button OR terminal
    let resolved = false;
    const filePath = await new Promise(resolve => {
      // Panel sends path via __recFilePath binding
      global.__filePathResolve = (p) => {
        if (!resolved) { resolved=true; resolve(p); }
      };
      // Terminal fallback
      const termFileHandler = (line) => {
        if (resolved) return;
        const raw = line.trim();
        const p = raw.toLowerCase()==='cancel' ? '__CANCEL__' : normalizeFilePath(raw);
        resolved=true;
        rl.removeListener('line', termFileHandler);
        resolve(p);
      };
      rl.on('line', termFileHandler);
    });

    await panelShowFileChooser(page, false);
    global.__blockTerminal = false;
    global.__filePathResolve = null;

    if (filePath === '__CANCEL__') {
      console.log('  Upload skipped — recording continues.\n');
      await panelSetStatus(page, 'Upload skipped — recording continues');
      return;
    }

    try {
      await chooser.setFiles(filePath);
      console.log(`  ✅  File set: ${filePath}\n`);
      await panelSetStatus(page, `✅ File set: ${filePath.split('/').pop()}`);

      const inputEl = chooser.element();
      if (inputEl) {
        const data = await inputEl.evaluate(el => {
          function gda(e){const d={};for(const a of e.attributes)if(a.name.startsWith('data-'))d[a.name]=a.value;return d;}
          function axp(n){if(n.id)return'//*[@id="'+n.id+'"]';const p=[];let x=n;while(x&&x.nodeType===1){let idx=1,s=x.previousElementSibling;while(s){if(s.tagName===x.tagName)idx++;s=s.previousElementSibling;}p.unshift(x.tagName.toLowerCase()+(idx>1?'['+idx+']':''));x=x.parentElement;}return'/'+p.join('/');}
          function gp(e){const a=[];let c=e.parentElement;for(let i=0;i<4&&c&&c.tagName!=='BODY';i++){a.push({tag:c.tagName.toLowerCase(),id:c.id||'',className:typeof c.className==='string'?c.className:'',testid:c.getAttribute('data-testid')||'',childIndex:Array.from(c.children).indexOf(e)});c=c.parentElement;}return a;}
          return{tag:el.tagName.toLowerCase(),id:el.id||'',className:typeof el.className==='string'?el.className:'',
            testid:el.getAttribute('data-testid')||el.getAttribute('data-test-id')||el.getAttribute('data-qa')||'',
            text:(el.innerText||el.textContent||'').trim().substring(0,100),
            placeholder:el.getAttribute('placeholder')||'',ariaLabel:el.getAttribute('aria-label')||'',
            role:el.getAttribute('role')||'',inputType:el.getAttribute('type')||'',
            name:el.getAttribute('name')||'',href:el.getAttribute('href')||'',
            dataAttrs:gda(el),siblingIndex:el.parentElement?Array.from(el.parentElement.children).indexOf(el):-1,
            parents:gp(el),absoluteXPath:axp(el)};
        }).catch(()=>null);
        if (data) {
          const best = await findBestLocator(page, data);
          steps_ref.push({mode:'upload',filePath,data,best});
          console.log(`  [upload] recorded: ${filePath}\n`);
        }
      }
    } catch(e) {
      console.log(`  ❌  ${e.message}`);
      await panelSetStatus(page, `❌ File error: ${e.message.substring(0,60)}`);
    }
  });

  // LLM fallback visibility
  if (process.env.OPENAI_API_KEY) {
    console.log(`  🤖 LLM fallback: ✅ ${process.env.REC_LLM_MODEL||'gpt-4o-mini'} ready`);
  } else {
    console.log(`  🤖 LLM fallback: ❌ not configured (set OPENAI_API_KEY to enable)`);
  }

  console.log(`Going to ${url}...\n`);
  await page.goto(url, {waitUntil:'domcontentloaded', timeout:30000});

  try {
    let steps;

    // Wait for panel to initialise before showing startup UI
    await page.waitForFunction(() => !!document.getElementById('__rec_panel'), { timeout: 5000 }).catch(() => {});

    const sessions = listSessions();
    const saved    = loadSteps(); // backward-compat default recording

    const hasSavedData = sessions.length > 0 || !!saved;

    if (hasSavedData) {
      // Build a flat list: named sessions + default recording (if no named sessions)
      const listForPanel = sessions.length > 0
        ? sessions.map(s => ({ slug: s.slug, name: s.name, stepCount: s.stepCount }))
        : saved ? [{ slug: '__default__', name: 'default recording', stepCount: saved.length }] : [];

      const infoText = sessions.length > 0
        ? `${sessions.length} session${sessions.length!==1?'s':''} saved`
        : `1 default recording (${saved?.length||0} steps)`;

      console.log(`\n  Found ${infoText}`);
      console.log('  Use the browser panel. Terminal fallback: l=load-default  r=record  q=quit');

      await panelEval(page, ({info, list}) => {
        if (window.__recShowStartup) window.__recShowStartup(true, info);
        if (window.__recShowSessionList) window.__recShowSessionList(list);
      }, { info: infoText, list: listForPanel });

      // Startup loop — handles delete (which re-shows list) until load/record/quit
      let chosenSteps = null;
      let doRecordNew = false;

      while (true) {
        const choice = await new Promise(resolve => {
          let resolved = false;
          const termStartup = (line) => {
            if (resolved) return;
            const t = line.trim().toLowerCase();
            if (t === 'l') { resolved=true; rl.removeListener('line',termStartup); global.__cmdHandler=null; resolve('load:__default__'); }
            else if (t === 'r') { resolved=true; rl.removeListener('line',termStartup); global.__cmdHandler=null; resolve('record-new'); }
            else if (t === 'q') { resolved=true; rl.removeListener('line',termStartup); global.__cmdHandler=null; resolve('q'); }
          };
          global.__cmdHandler = (cmd) => {
            if (resolved) return;
            if ((cmd||'').startsWith('startup:')) { resolved=true; rl.removeListener('line',termStartup); global.__cmdHandler=null; resolve(cmd.slice('startup:'.length)); }
          };
          rl.on('line', termStartup);
        });

        if (choice === 'q') { await browser.close(); rl.close(); return; }

        if (choice === 'record-new' || choice === 'r') { doRecordNew = true; break; }

        if (choice.startsWith('load:')) {
          const slug = choice.slice('load:'.length);
          const loaded = slug === '__default__' ? saved : loadSessionBySlug(slug);
          if (loaded?.length) { chosenSteps = loaded; break; }
          await panelSetStatus(page, `⚠️ Session "${slug}" not found or empty`);
          continue;
        }

        if (choice.startsWith('delete:')) {
          const slug = choice.slice('delete:'.length);
          deleteSession(slug);
          // Refresh session list in panel
          const refreshed = listSessions().map(s => ({ slug: s.slug, name: s.name, stepCount: s.stepCount }));
          await panelEval(page, (list) => { if (window.__recShowSessionList) window.__recShowSessionList(list); }, refreshed);
          continue;
        }
      }

      await panelEval(page, () => { if (window.__recShowStartup) window.__recShowStartup(false); });

      if (doRecordNew) {
        await panelSetMode(page, 'record');
        steps = await doRecord(page);
        if (!steps?.length) { console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }
        steps = await showSaveAs(steps, page);
        await page.waitForTimeout(400);
      } else if (chosenSteps) {
        // Load session → replay mode
        isReplaying = true;
        steps = await doReplay(chosenSteps, page);
        isReplaying = false;
        if (!steps?.length) { console.log('\n  Nothing to work with.\n'); await browser.close(); rl.close(); return; }
        await panelSetStatus(page, `✅ Replay complete — ${steps.length} steps. Loading review...`);
        await page.waitForTimeout(600);
        saveSteps(steps);
      }
    } else {
      // No saved data → go directly to recording
      steps = await doRecord(page);
      if (!steps?.length) { console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }
      steps = await showSaveAs(steps, page);
      await page.waitForTimeout(400);
    }

    // ── Main flow loop — Review → Build → Run → Session choice (no restart needed) ──
    let flowSteps = steps;
    let continueLoop = true;

    while (continueLoop) {
      continueLoop = false;

      const confirmed = await doReview(flowSteps, page);
      if (!confirmed.length) { console.log('\n  Nothing to run.\n'); break; }

      const specFile = 'generated-test.spec.js';
      const code     = buildTest(confirmed, url);
      fs.writeFileSync(specFile, code);
      console.log('\n════════════════════════════════════════════════════════');
      console.log(`  TEST GENERATED: ${specFile}`);
      console.log('════════════════════════════════════════════════════════\n');
      console.log(code);

      console.log('\n════════════════════════════════════════════════════════');
      console.log('  RUNNING TEST');
      console.log('════════════════════════════════════════════════════════\n');
      const passed = runTest(specFile);

      let finalPassed = passed;
      if (passed) {
        console.log('\n  ✅  ALL STEPS PASSED\n');
      } else {
        console.log('\n  ❌  Test failed — starting auto-heal...');
        const healed = await autoHeal(specFile, url);
        if (healed) {
          console.log('  Re-running healed test...\n');
          finalPassed = runTest(specFile);
          console.log(finalPassed ? '\n  ✅  HEALED AND PASSING\n' : '\n  ⚠️  Still failing — use ↩ Replay to debug step by step.\n');
        }
      }

      console.log(`  Run again: npx playwright test ${specFile} --headed\n`);

      // Show session control — browser stays open until user decides
      const sessionInfo = finalPassed
        ? '✅ All steps passed — what next?'
        : '❌ Test failed — click ↩ Replay to debug step by step';
      await panelEval(page, ({info}) => { if (window.__recShowSession) window.__recShowSession(true, info); }, { info: sessionInfo });
      await panelSetStatus(page, sessionInfo);

      // Wait for user decision (Replay / Record New / Close)
      const sessionChoice = await new Promise(resolve => {
        let resolved = false;
        global.__cmdHandler = (cmd) => {
          if (resolved) return;
          if (['session:close','session:replay','session:record'].includes(cmd)) {
            resolved = true; global.__cmdHandler = null; resolve(cmd);
          }
        };
      });

      await panelEval(page, () => { if (window.__recShowSession) window.__recShowSession(false); });

      if (sessionChoice === 'session:replay') {
        console.log('\n  Replaying steps...\n');
        isReplaying = true;
        const replayedSteps = await doReplay(confirmed, page);
        isReplaying = false;
        if (replayedSteps?.length) { saveSteps(replayedSteps); flowSteps = replayedSteps; }
        continueLoop = true;

      } else if (sessionChoice === 'session:record') {
        console.log('\n  Starting new recording...\n');
        await panelSetMode(page, 'record');
        const newSteps = await doRecord(page);
        if (newSteps?.length) {
          const saved2 = await showSaveAs(newSteps, page);
          await page.waitForTimeout(400);
          flowSteps = saved2;
          continueLoop = true;
        }
      }
      // session:close → continueLoop stays false → loop exits
    }
  } catch(e) {
    console.error('\nError:', e.message, '\n', e.stack);
  } finally {
    global.__cmdHandler      = null;
    global.__onCapture       = null;
    global.__filePathResolve = null;
    global.__blockTerminal   = false;
    try { await browser.close(); } catch(_) {}
    rl.close();
  }
})();
