/**
 * Playwright Locator Recorder — v12 (modular)
 *
 *   node recorder2.js https://your-site.com
 *
 * Thin entry point: parses args, launches the browser, wires page-level events,
 * and runs the record → review → build → run session loop. Everything else
 * lives in lib/*.
 */

const { chromium } = require('playwright');
const fs = require('fs');
const readline = require('readline');

const state = require('./lib/state');
const { normalizeFilePath } = require('./lib/util');
const { panelEval, panelSetMode, panelSetStatus, panelShowFileChooser, panelShowRecovery, panelHideRecovery } = require('./lib/panel-api');
const { injectCapture } = require('./lib/browser/inject');
const { findBestLocator } = require('./lib/locator/find');
const { doRecord } = require('./lib/record');
const { doReplay } = require('./lib/replay');
const { doReview } = require('./lib/review');
const { buildTest } = require('./lib/codegen');
const { autoHeal } = require('./lib/autoheal');
const {
  saveSteps, loadSteps, listSessions, saveSession, loadSessionBySlug, deleteSession, showSaveAs,
} = require('./lib/sessions');
const llm = require('./lib/llm');
const { spawnSync } = require('child_process');

const url = process.argv[2];
if (!url) { console.log('\nUsage: node recorder2.js https://your-site.com\n'); process.exit(1); }

// Prevent stray promise rejections (e.g. from a closed browser mid-eval) from killing the process.
process.on('unhandledRejection', (err) => {
  const msg = (err?.message || String(err)).split('\n')[0];
  if (msg.includes('Target page') || msg.includes('browser has been closed') || msg.includes('context or browser')) return;
  console.error('  ⚠️  Unhandled rejection:', msg);
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
state.rl = rl;

function runTest(file) {
  const r = spawnSync('npx', ['playwright', 'test', file, '--headed', '--reporter=line'],
    { stdio: 'inherit', timeout: 120000 });
  return r.status === 0;
}

(async () => {
  console.log('\nLaunching browser...');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page    = await context.newPage();

  let isReplaying = false;

  await injectCapture(context, (data) => { if (state.onCapture) state.onCapture(data); });

  // Panel inject + capture work for new tabs automatically (context-level bindings).
  context.on('page', async (newPage) => {
    await newPage.waitForLoadState('domcontentloaded').catch(() => {});
    const navUrl = newPage.url();
    console.log(`  [new tab] → ${navUrl}`);
    await panelSetStatus(newPage, `New tab — ${isReplaying ? 'replay' : 'recording'} active`);
    if (isReplaying) await panelSetMode(newPage, 'replay').catch(() => {});
  });

  page.on('framenavigated', async frame => {
    if (frame !== page.mainFrame()) return;
    const navUrl = frame.url();
    if (navUrl !== 'about:blank' && navUrl !== url) console.log(`  [navigate] → ${navUrl}`);
    setTimeout(async () => {
      try {
        await page.evaluate((n) => { if (window.__recSetStatus) window.__recSetStatus(`Recording — ${n - 1} step${n - 1 === 1 ? '' : 's'} saved`); }, state.stepNumRef.n);
      } catch (_) {}
    }, 900);
  });

  page.on('dialog', async dialog => {
    console.log(`\n  [dialog] ${dialog.type()}: "${dialog.message().substring(0, 60)}"`);
    state.stepsRef.push({
      mode: 'dialog', dialogType: dialog.type(), message: dialog.message(), best: null,
      data: { tag: 'dialog', text: dialog.message(), absoluteXPath: '', placeholder: '', id: '', className: '',
        testid: '', ariaLabel: '', role: '', inputType: '', name: '', href: '', dataAttrs: {}, siblingIndex: -1, parents: [] },
    });
    await dialog.accept();
  });

  // File chooser — shown in panel, terminal as fallback.
  page.on('filechooser', async chooser => {
    state.blockTerminal = true;
    await panelShowFileChooser(page, true, '📁 FILE CHOOSER — paste path (file:// and %20 auto-decoded)');

    console.log('\n  📁 File chooser — paste path in the browser panel, OR type here:');
    console.log('  (file:// and %20 are handled automatically. Type "cancel" to skip)\n');

    let resolved = false;
    const filePath = await new Promise(resolve => {
      state.filePathResolve = (p) => { if (!resolved) { resolved = true; resolve(p); } };
      const termFileHandler = (line) => {
        if (resolved) return;
        const raw = line.trim();
        const p = raw.toLowerCase() === 'cancel' ? '__CANCEL__' : normalizeFilePath(raw);
        resolved = true;
        rl.removeListener('line', termFileHandler);
        resolve(p);
      };
      rl.on('line', termFileHandler);
      // Dead-end #9: 30s timeout — auto-cancel so recording is never stuck
      setTimeout(() => {
        if (!resolved) { resolved = true; rl.removeListener('line', termFileHandler); resolve('__TIMEOUT__'); }
      }, 30000);
    });

    await panelShowFileChooser(page, false);
    state.blockTerminal = false;
    state.filePathResolve = null;

    if (filePath === '__TIMEOUT__') {
      console.log('  ⏱ File chooser timed out (30s) — upload skipped.\n');
      await panelSetStatus(page, '⏱ File chooser timed out — upload skipped. Click Retry to try again.');
      return;
    }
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
        }).catch(() => null);
        if (data) {
          const best = await findBestLocator(page, data);
          state.stepsRef.push({ mode: 'upload', filePath, data, best });
          console.log(`  [upload] recorded: ${filePath}\n`);
        }
      }
    } catch (e) {
      console.log(`  ❌  ${e.message}`);
      await panelSetStatus(page, `❌ File error: ${e.message.substring(0, 60)}`);
    }
  });

  // LLM fallback visibility — multi-provider via lib/llm
  {
    const info = llm.getProviderInfo();
    if (info.configured) {
      console.log(`  🤖 LLM fallback: ✅ ${info.provider} / ${info.model} ready`);
    } else {
      console.log(`  🤖 LLM fallback: ❌ not configured — click the 🤖 badge in the panel to set it up (no terminal needed)`);
    }
  }

  console.log(`Going to ${url}...\n`);
  // ── Dead-end #16: URL unreachable — retry up to 3× with clear message ──
  let gotoOk = false;
  for (let attempt = 1; attempt <= 3 && !gotoOk; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      gotoOk = true;
    } catch (e) {
      const msg = e.message.split('\n')[0];
      console.log(`  ⚠️  Cannot reach ${url} (attempt ${attempt}/3): ${msg}`);
      if (attempt < 3) {
        console.log('  Retrying in 3s...');
        await page.waitForTimeout(3000);
      } else {
        console.log('\n  ❌ URL unreachable after 3 attempts.');
        console.log('  Check that the URL is correct and the server is running, then restart.\n');
        await browser.close(); rl.close(); return;
      }
    }
  }

  try {
    let steps;

    // ── Dead-end #15: Panel inject fail — warn + attempt manual inject ──
    const panelReady = await page.waitForFunction(
      () => !!document.getElementById('__rec_panel'), { timeout: 5000 }
    ).then(() => true).catch(() => false);
    if (!panelReady) {
      console.log('\n  ⚠️  Panel failed to appear after 5s — attempting manual inject...');
      const { panelScript } = require('./lib/browser/panel-script');
      await page.evaluate(panelScript).catch(() => {});
      const retryOk = await page.waitForFunction(
        () => !!document.getElementById('__rec_panel'), { timeout: 3000 }
      ).then(() => true).catch(() => false);
      if (!retryOk) {
        console.log('  ⚠️  Panel still not loaded. UI may not work — terminal commands remain available.\n');
      } else {
        console.log('  ✅ Panel injected manually.\n');
      }
    }

    // Push initial LLM badge state so the user sees status immediately.
    await llm.pushBadge(page);

    const sessions = listSessions();
    const saved    = loadSteps();
    const hasSavedData = sessions.length > 0 || !!saved;

    if (hasSavedData) {
      const listForPanel = sessions.length > 0
        ? sessions.map(s => ({ slug: s.slug, name: s.name, stepCount: s.stepCount }))
        : saved ? [{ slug: '__default__', name: 'default recording', stepCount: saved.length }] : [];

      const infoText = sessions.length > 0
        ? `${sessions.length} session${sessions.length !== 1 ? 's' : ''} saved`
        : `1 default recording (${saved?.length || 0} steps)`;

      console.log(`\n  Found ${infoText}`);
      console.log('  Use the browser panel. Terminal fallback: l=load-default  r=record  q=quit');

      await panelEval(page, ({ info, list }) => {
        if (window.__recShowStartup) window.__recShowStartup(true, info);
        if (window.__recShowSessionList) window.__recShowSessionList(list);
      }, { info: infoText, list: listForPanel });

      let chosenSteps = null;
      let doRecordNew = false;

      while (true) {
        const choice = await new Promise(resolve => {
          let resolved = false;
          const termStartup = (line) => {
            if (resolved) return;
            const t = line.trim().toLowerCase();
            if (t === 'l') { resolved = true; rl.removeListener('line', termStartup); state.cmdHandler = null; resolve('load:__default__'); }
            else if (t === 'r') { resolved = true; rl.removeListener('line', termStartup); state.cmdHandler = null; resolve('record-new'); }
            else if (t === 'q') { resolved = true; rl.removeListener('line', termStartup); state.cmdHandler = null; resolve('q'); }
          };
          state.cmdHandler = (cmd) => {
            if (resolved) return;
            if ((cmd || '').startsWith('startup:')) {
              resolved = true; rl.removeListener('line', termStartup); state.cmdHandler = null;
              resolve(cmd.slice('startup:'.length));
            }
          };
          rl.on('line', termStartup);
        });

        if (choice === 'q') { await browser.close(); rl.close(); return; }

        if (choice === 'record-new' || choice === 'r') { doRecordNew = true; break; }

        if (choice.startsWith('load:')) {
          const slug = choice.slice('load:'.length);
          const loaded = slug === '__default__' ? saved : loadSessionBySlug(slug);
          // Dead-end #10: corrupt session file
          if (loaded && !Array.isArray(loaded) && loaded.error) {
            await panelSetStatus(page, `⚠️ Session "${slug}" is corrupt: ${loaded.error}`);
            await panelShowRecovery(page, ['delete-corrupt', 'pick-another', 'quit']);
            const fix = await new Promise(resolve => { state.cmdHandler = (c) => { state.cmdHandler = null; resolve(c); }; });
            await panelHideRecovery(page);
            if (fix === 'replay:delete-corrupt') { deleteSession(slug); await panelSetStatus(page, `🗑 Deleted corrupt session "${slug}"`); }
            if (fix === 'replay:quit') { await browser.close(); rl.close(); return; }
            continue;
          }
          if (loaded?.length) { chosenSteps = loaded; break; }
          await panelSetStatus(page, `⚠️ Session "${slug}" not found or empty`);
          continue;
        }

        if (choice.startsWith('delete:')) {
          const slug = choice.slice('delete:'.length);
          deleteSession(slug);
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
        await panelSetStatus(page, `⏸ Recording stopped — ${steps.length} step(s) captured. Saving...`);
        await page.waitForTimeout(200);
        steps = await showSaveAs(steps, page);
        await page.waitForTimeout(400);
      } else if (chosenSteps) {
        isReplaying = true;
        steps = await doReplay(chosenSteps, page);
        isReplaying = false;
        if (!steps?.length) { console.log('\n  Nothing to work with.\n'); await browser.close(); rl.close(); return; }
        await panelSetStatus(page, `✅ Replay complete — ${steps.length} steps. Loading review...`);
        await page.waitForTimeout(600);
        saveSteps(steps);
      }
    } else {
      steps = await doRecord(page);
      if (!steps?.length) { console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }
      await panelSetStatus(page, `⏸ Recording stopped — ${steps.length} step(s) captured. Saving...`);
      await page.waitForTimeout(200);
      steps = await showSaveAs(steps, page);
      await page.waitForTimeout(400);
    }

    // ── Main flow loop — Review → Build → Run → Session choice ──
    let flowSteps = steps;
    let continueLoop = true;

    while (continueLoop) {
      continueLoop = false;

      const confirmed = await doReview(flowSteps, page);
      if (!confirmed.length) { console.log('\n  Nothing to run.\n'); break; }

      const specFile = 'generated-test.spec.js';
      const code = buildTest(confirmed, url);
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

      const sessionInfo = finalPassed
        ? '✅ All steps passed — what next?'
        : '❌ Test failed — click ↩ Replay to debug step by step';
      await panelEval(page, ({ info }) => { if (window.__recShowSession) window.__recShowSession(true, info); }, { info: sessionInfo });
      await panelSetStatus(page, sessionInfo);

      const sessionChoice = await new Promise(resolve => {
        let resolved = false;
        state.cmdHandler = (cmd) => {
          if (resolved) return;
          if (['session:close', 'session:replay', 'session:record'].includes(cmd)) {
            resolved = true; state.cmdHandler = null; resolve(cmd);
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
    }
  } catch (e) {
    console.error('\nError:', e.message, '\n', e.stack);
  } finally {
    state.cmdHandler      = null;
    state.onCapture       = null;
    state.filePathResolve = null;
    state.blockTerminal   = false;
    try { await browser.close(); } catch (_) {}
    rl.close();
  }
})();
