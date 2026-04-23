// Replay orchestrator — Execute/Skip/Force-Fix/Back/Stop loop.
// Owns state.cmdHandler, state.onCapture (during Fix Manually), state.stopResolve.

const state = require('./state');
const { EMPTY_DATA } = require('./util');
const { panelEval, panelSetMode, panelSetStep, panelSetStatus, panelShowRecovery, panelHideRecovery } = require('./panel-api');
const { findBestLocator } = require('./locator/find');
const { executeStep } = require('./execute');
const { isConfigured } = require('./llm/config');
const { explainError, suggestWait, batchHeal } = require('./llm');
const { showSaveAs } = require('./sessions');

async function doReplay(savedSteps, page) {
  const steps = savedSteps.map(s => ({ ...s }));
  let i = 0;
  let fixCount = 0;
  let shouldRestart = false;
  let stepTimeout = state.STEP_TIMEOUT;
  let consecutiveSkips = 0;

  await panelSetMode(page, 'replay');

  // Helper: serialize steps for panel overlay (safe subset of each step)
  const serializeForOverlay = (arr, cur) => panelEval(page,
    (ss, ci) => { window.__recShowStepsList && window.__recShowStepsList(ss, ci); },
    arr.map(s => ({ mode: s.mode, ms: s.ms, fillVal: s.fillVal, best: s.best ? { expr: s.best.expr } : null,
      data: { text: s.data?.text || '', placeholder: s.data?.placeholder || '', tag: s.data?.tag || '' } })), cur
  ).catch(() => {});

  await serializeForOverlay(steps, 0);

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  REPLAY — use the panel buttons in the browser.');
  console.log('  Terminal backup: Enter=execute  s=skip  f=force  w<ms>=wait  r=restart  q=quit');
  console.log('════════════════════════════════════════════════════════\n');

  let _cmdResolve = null;
  const waitForCmd = () => new Promise(resolve => { _cmdResolve = resolve; });
  const sendCmd    = (cmd) => {
    if (cmd === 'replay:stop') {
      if (state.stopResolve) { state.stopResolve(); state.stopResolve = null; }
      return;
    }
    if (_cmdResolve) { const r = _cmdResolve; _cmdResolve = null; r(cmd); }
  };

  state.cmdHandler = sendCmd;

  const termHandler = (line) => {
    if (state.blockTerminal) return;
    const t = line.trim().toLowerCase();
    const wm = t.match(/^w\s*(\d+)$/);
    if (wm) { sendCmd('replay:wait:' + wm[1]); return; }
    const map = { '': ' replay:next', 's': 'replay:skip', 'f': 'replay:force', 'r': 'replay:restart', 'q': 'replay:quit' };
    const mapped = map[t];
    if (mapped !== undefined) sendCmd(mapped.trim()); else sendCmd('replay:next');
  };
  state.rl.on('line', termHandler);

  const cleanup = () => {
    state.rl.removeListener('line', termHandler);
    state.cmdHandler = null;
  };

  // Helper: hide recovery bar when we move on
  const clearRecovery = () => panelHideRecovery(page).catch(() => {});

  while (i < steps.length) {
    const s = steps[i];
    const total = steps.length;

    // ── wait step ──────────────────────────────────────────────────────────
    if (s.mode === 'wait') {
      await panelSetStep(page, {
        stepNum: i + 1, total, type: 'wait', preview: `${s.ms}ms`,
        locator: '', statusIcon: '⏱', statusText: `${s.ms}ms pause`, isFirst: i === 0,
      });
      await panelSetStatus(page, `Step ${i + 1}/${total} — wait step. Execute or Skip.`);
      console.log(`\n  ─── Step ${i + 1}/${total}: wait ${s.ms}ms ───`);
      const cmd = await waitForCmd();
      await clearRecovery();
      if (cmd === 'replay:quit') break;
      if (cmd === 'replay:restart') { i = 0; shouldRestart = true; break; }
      if (cmd === 'replay:back') { if (i > 0) i--; continue; }
      if (cmd.startsWith('replay:remove:')) {
        const n = parseInt(cmd.slice('replay:remove:'.length));
        if (!isNaN(n) && n >= 0 && n < steps.length) {
          steps.splice(n, 1);
          if (n < i) i--;
          else if (n === i) i = Math.max(0, i - 1);
          await panelSetStatus(page, `🗑 Removed step ${n + 1}`);
        }
        continue;
      }
      if (cmd !== 'replay:skip') {
        await panelSetStatus(page, `⏱ Waiting ${s.ms}ms...`);
        await page.waitForTimeout(s.ms);
        await panelSetStatus(page, `✅ Waited ${s.ms}ms`);
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '✅', type: 'wait', preview: `${s.ms}ms` });
        consecutiveSkips = 0;
      } else {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏭', type: 'wait', preview: `${s.ms}ms` });
        consecutiveSkips++;
      }
      i++; continue;
    }

    // ── dialog step ────────────────────────────────────────────────────────
    if (s.mode === 'dialog') {
      await panelSetStatus(page, `Step ${i + 1}/${total} — dialog (auto-accept)`);
      i++; continue;
    }

    // ── smart waits ────────────────────────────────────────────────────────
    if (s.mode === 'wait-for-text' || s.mode === 'wait-for-url') {
      const smartPreview = s.mode === 'wait-for-text'
        ? `"${(s.text || '').substring(0, 40)}"` : `URL: ${(s.urlPattern || '').substring(0, 40)}`;
      const smartLabel = s.mode === 'wait-for-text'
        ? `body contains "${(s.text || '').substring(0, 30)}"` : `waitForURL(${(s.urlPattern || '').substring(0, 30)})`;
      await panelSetStep(page, {
        stepNum: i + 1, total, type: s.mode, preview: smartPreview,
        locator: smartLabel, statusIcon: '⏳',
        statusText: `ready — ${Math.round((s.timeoutMs || 60000) / 1000)}s timeout`, isFirst: i === 0,
      });
      await panelSetStatus(page, `Step ${i + 1}/${total} — ${s.mode}. Execute or Skip.`);
      const cmd = await waitForCmd();
      await clearRecovery();
      if (cmd === 'replay:quit')    { break; }
      if (cmd === 'replay:restart') { i = 0; shouldRestart = true; break; }
      if (cmd === 'replay:back')    { if (i > 0) i--; continue; }
      if (cmd.startsWith('replay:remove:')) {
        const n = parseInt(cmd.slice('replay:remove:'.length));
        if (!isNaN(n) && n >= 0 && n < steps.length) { steps.splice(n, 1); if (n < i) i--; else if (n === i) i = Math.max(0, i - 1); }
        continue;
      }
      if (cmd !== 'replay:skip') {
        let tickElapsed = 0;
        const timeoutSecs = Math.round((s.timeoutMs || 60000) / 1000);
        const ticker = setInterval(() => {
          tickElapsed++;
          panelSetStatus(page, `⏳ Step ${i + 1}/${total} — waiting... ${Math.max(0, timeoutSecs - tickElapsed)}s left`).catch(() => {});
        }, 1000);
        try {
          if (!s.timeoutMs) s.timeoutMs = stepTimeout;
          await executeStep(page, s);
          clearInterval(ticker);
          await panelSetStatus(page, `✅ Step ${i + 1}/${total} done`);
          await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
            { stepIdx: i, stepNum: i + 1, icon: '✅', type: s.mode, preview: smartPreview.substring(0, 30) });
          consecutiveSkips = 0;
        } catch (e) {
          clearInterval(ticker);
          const msg = e.message.split('\n')[0].substring(0, 80);
          // Check for browser/page crash
          if (msg.includes('Target page') || msg.includes('browser has been closed') || msg.includes('context or browser')) {
            console.log(`\n  ⚠️  Browser/page closed at step ${i + 1}. Saving progress...`);
            cleanup(); return steps;
          }
          await panelSetStatus(page, `❌ Step ${i + 1} failed: ${msg}`);
          await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview: smartPreview,
            locator: smartLabel, statusIcon: '❌', statusText: 'timeout — pick a recovery', locked: false, isFirst: i === 0 });
          await panelShowRecovery(page, ['retry', 'skip', 'quit']);
          const cmd3 = await waitForCmd();
          await clearRecovery();
          if (cmd3 === 'replay:quit')    { break; }
          if (cmd3 === 'replay:restart') { i = 0; shouldRestart = true; break; }
          if (cmd3 !== 'replay:skip') continue;
        }
      } else {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: smartPreview.substring(0, 30) });
        consecutiveSkips++;
      }
      i++;
      if (await checkConsecutiveSkips()) break;
      continue;
    }

    // ── normal step ────────────────────────────────────────────────────────
    const preview = (s.data?.text || s.data?.placeholder || `<${s.data?.tag || '?'}>`).substring(0, 50).replace(/\n/g, ' ');
    console.log(`\n  ─── Step ${i + 1}/${total}: ${s.mode} — ${preview.substring(0, 40)} ───`);

    let locatorOk = false;
    let statusIcon = '⚠️', statusText = 'no locator saved';

    if (s.best?.expr) {
      await panelSetStatus(page, `Step ${i + 1}/${total} — checking locator...`);
      try {
        const F = state.AsyncFunction;
        const loc = await new F('page', `return ${s.best.expr}`)(page);
        const cnt = await loc.count();
        locatorOk  = cnt > 0;
        statusIcon = locatorOk ? '✅' : '❌';
        statusText = locatorOk ? `found (${cnt} match${cnt > 1 ? 'es' : ''})` : 'not found on page';
      } catch (e) {
        statusIcon = '❌'; statusText = `error: ${e.message.split('\n')[0].substring(0, 60)}`;
      }
    }

    if (!locatorOk && s.data) {
      const llmAvail = isConfigured();
      await panelSetStatus(page, `Step ${i + 1}/${total} — searching alternative locators${llmAvail ? ' (LLM available)' : ''}...`);
      let newBest = await findBestLocator(page, s.data, false);
      const forced = !newBest;
      if (!newBest) newBest = await findBestLocator(page, s.data, true);
      if (newBest) {
        console.log(`  ★ Auto-fix${forced ? ' [force]' : ''}: ${newBest.expr}`);
        s.best = newBest; locatorOk = true; fixCount++;
        statusIcon = '🔧'; statusText = `fixed${forced ? ' (forced)' : ''}: ${newBest.expr.substring(0, 50)}`;
      } else {
        statusText = 'no locator found — use Force-Fix, Fix Manually, or Ask LLM';
      }
    }

    await panelSetStep(page, {
      stepNum: i + 1, total, type: s.mode, preview,
      locator: s.best?.expr || '',
      statusIcon, statusText,
      locked: !locatorOk,
      isFirst: i === 0,
    });
    await panelSetStatus(page, `Step ${i + 1}/${total} — ${statusIcon} ${statusText}`);

    const cmd = await waitForCmd();
    await clearRecovery();

    if (cmd === 'replay:quit')    { break; }
    if (cmd === 'replay:restart') { i = 0; shouldRestart = true; break; }

    // ── Dead-end #1: Unskip ──
    if (cmd.startsWith('replay:unskip:')) {
      const n = parseInt(cmd.slice('replay:unskip:'.length));
      if (!isNaN(n) && n >= 0 && n < steps.length) {
        console.log(`  ↩ Unskipping step ${n + 1}`);
        await panelSetStatus(page, `↩ Jumping back to step ${n + 1} to replay it`);
        i = n;
      }
      continue;
    }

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
        await panelSetStatus(page, `🗑 Removed step ${n + 1}. ${steps.length} remaining.`);
        console.log(`  🗑 Removed step ${n + 1}`);
        await panelEval(page, (ss, ci) => { window.__recShowStepsList && window.__recShowStepsList(ss, ci); },
          steps.map(s => ({ mode: s.mode, ms: s.ms, fillVal: s.fillVal, best: s.best ? { expr: s.best.expr } : null, data: { text: s.data?.text || '', placeholder: s.data?.placeholder || '', tag: s.data?.tag || '' } })), i);
      }
      continue;
    }

    if (cmd.startsWith('replay:reorder:')) {
      const parts = cmd.slice('replay:reorder:'.length).split(',').map(Number);
      const [from, to] = parts;
      if (!isNaN(from) && !isNaN(to) && from !== to && from >= 0 && to >= 0 && from < steps.length && to < steps.length) {
        const [moved] = steps.splice(from, 1);
        steps.splice(to, 0, moved);
        if (i === from) i = to;
        else if (from < i && to >= i) i--;
        else if (from > i && to <= i) i++;
        await panelSetStatus(page, `↕ Moved step ${from + 1} → position ${to + 1}`);
        console.log(`  ↕ Reordered step ${from + 1} → ${to + 1}`);
        await panelEval(page, (ss, ci) => { window.__recShowStepsList && window.__recShowStepsList(ss, ci); },
          steps.map(s => ({ mode: s.mode, ms: s.ms, fillVal: s.fillVal, best: s.best ? { expr: s.best.expr } : null, data: { text: s.data?.text || '', placeholder: s.data?.placeholder || '', tag: s.data?.tag || '' } })), i);
      }
      continue;
    }

    if (cmd.startsWith('replay:save-selected:')) {
      const indices = cmd.slice('replay:save-selected:'.length)
        .split(',').map(n => parseInt(n)).filter(n => !isNaN(n) && n >= 0 && n < steps.length);
      if (indices.length > 0) {
        const selected = indices.map(n => steps[n]);
        const prevHandler = state.cmdHandler;
        state.cmdHandler = null;
        await showSaveAs(selected, page);
        state.cmdHandler = prevHandler;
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
          await panelSetStatus(page, `➕ Added ${newStep.mode} step at position ${i + 2}`);
          console.log(`  ➕ Added ${newStep.mode} step at ${i + 2}`);
        } catch (_) {}
      }
      continue;
    }

    if (cmd.startsWith('replay:addstep-capture:')) {
      const captureMode = cmd.slice('replay:addstep-capture:'.length);
      await panelSetStatus(page, `📍 Click any element to add "${captureMode}" step...`);
      console.log(`  📍 Waiting for click to capture "${captureMode}" step...`);
      let captureResolved = false;
      const capturedData = await new Promise(resolve => {
        state.onCapture = (data) => {
          if (captureResolved) return;
          captureResolved = true; state.onCapture = null; resolve(data);
        };
        const prevHandler = state.cmdHandler;
        state.cmdHandler = (innerCmd) => {
          if (innerCmd === 'replay:addstep:cancel') {
            captureResolved = true; state.onCapture = null;
            state.cmdHandler = prevHandler; resolve(null);
          } else { prevHandler && prevHandler(innerCmd); }
        };
      });
      state.cmdHandler = sendCmd;
      if (capturedData) {
        const best = await findBestLocator(page, capturedData);
        const newStep = { mode: captureMode, data: capturedData, best };
        steps.splice(i + 1, 0, newStep);
        const pr = (capturedData.text || capturedData.placeholder || capturedData.tag || '?').substring(0, 30);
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
      await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
        locator: newExpr, statusIcon: '✏️', statusText: 'manual override — click Execute', locked: false, isFirst: i === 0 });
      await panelSetStatus(page, `✏️ Locator set: ${newExpr.substring(0, 50)}`);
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

      const prevCapture = state.onCapture;
      state.onCapture = async (data) => {
        await panelSetStatus(page, '🔍 Finding locator for clicked element...');
        const newBest = await findBestLocator(page, data, false) || await findBestLocator(page, data, true);
        if (newBest) {
          s.best = newBest; locatorOk = true; fixCount++;
          await panelEval(page, (expr) => {
            const inp = document.getElementById('__rec_locator_override');
            if (inp) inp.value = expr;
          }, newBest.expr);
          await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
            locator: newBest.expr, statusIcon: '🔧', statusText: 'locator captured — click Continue', locked: false, isFirst: i === 0 });
          await panelSetStatus(page, `🔧 Locator found: ${newBest.expr.substring(0, 50)} — click Continue`);
        } else {
          await panelSetStatus(page, '⚠️ No unique locator found — try another element or type override');
        }
      };

      const manualCmd = await waitForCmd();
      state.onCapture = prevCapture;
      await clearRecovery();

      await panelEval(page, () => {
        const b = document.getElementById('__rec_btn_execute'); if (b) b.textContent = '▶ Execute';
      });
      if (manualCmd === 'replay:quit')    { break; }
      if (manualCmd === 'replay:restart') { i = 0; shouldRestart = true; break; }
      if (manualCmd === 'replay:skip') {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: preview.substring(0, 30) });
        consecutiveSkips++;
        i++;
        if (await checkConsecutiveSkips()) break;
        continue;
      }
      if (manualCmd === 'replay:back') { if (i > 0) i--; continue; }
    }

    if (cmd === 'replay:skip') {
      console.log(`  ⏭  Step ${i + 1} skipped`);
      await panelSetStatus(page, `⏭ Step ${i + 1} skipped — click ↩ in history to unskip`);
      await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
        { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: preview.substring(0, 30) });
      consecutiveSkips++;
      i++;
      if (await checkConsecutiveSkips()) break;
      continue;
    }

    if (cmd.startsWith('replay:timeout:')) {
      const ms = parseInt(cmd.slice('replay:timeout:'.length)) || state.STEP_TIMEOUT;
      stepTimeout = ms;
      await panelSetStatus(page, `⏱ Timeout set to ${Math.round(ms / 1000)}s`);
      console.log(`  ⏱ Step timeout set to ${Math.round(ms / 1000)}s`);
      continue;
    }

    if (cmd.startsWith('replay:wait:')) {
      const ms = parseInt(cmd.split(':')[2]) || 2000;
      steps.splice(i, 0, { mode: 'wait', ms, data: EMPTY_DATA(), best: null });
      await panelSetStatus(page, `⏱ Inserted wait(${ms}ms) — executing it now`);
      await page.waitForTimeout(ms);
      continue;
    }

    // ── Dead-end #3: Force-Fix with escalation ─────────────────────────────
    if (cmd === 'replay:force') {
      await panelSetStatus(page, `🔧 Force-fixing locator...`);
      const forced = await findBestLocator(page, s.data, true);
      if (forced) {
        console.log(`  ★ Force-fixed: ${forced.expr}`);
        s.best = forced; locatorOk = true; fixCount++;
        await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
          locator: forced.expr, statusIcon: '🔧', statusText: `force-fixed`, locked: false, isFirst: i === 0 });
        await panelSetStatus(page, `🔧 Fixed: ${forced.expr.substring(0, 50)}`);
      } else {
        // ── Dead end: Force-fix failed — escalate ──
        await panelSetStatus(page, `❌ Force-fix failed — all strategies exhausted. Pick a recovery:`);
        console.log(`  ❌ Force-fix: nothing worked`);
        const recoveryChoices = ['fix-manually', 'skip', 'quit'];
        if (isConfigured()) recoveryChoices.unshift('ask-llm');
        await panelShowRecovery(page, recoveryChoices);
      }
      const cmd2 = await waitForCmd();
      await clearRecovery();
      if (cmd2 === 'replay:quit')    { break; }
      if (cmd2 === 'replay:restart') { i = 0; shouldRestart = true; break; }
      if (cmd2 === 'replay:ask-llm') {
        if (!isConfigured()) {
          await panelSetStatus(page, '⚠️ LLM not configured — click the 🤖 badge to set it up first');
          await panelShowRecovery(page, ['configure-llm', 'fix-manually', 'skip']);
          const llmCmd = await waitForCmd();
          await clearRecovery();
          if (llmCmd === 'replay:quit') break;
          if (llmCmd === 'replay:skip' || !locatorOk) {
            await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
              { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: preview.substring(0, 30) });
            consecutiveSkips++;
            i++;
            if (await checkConsecutiveSkips()) break;
            continue;
          }
          continue;
        }
        // LLM configured — try heal
        await panelSetStatus(page, '🤖 Asking LLM to find locator...');
        const { llmHealLocator } = require('./locator/heal');
        const llmResult = await llmHealLocator(page, s.data);
        if (llmResult) {
          s.best = llmResult; locatorOk = true; fixCount++;
          await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
            locator: llmResult.expr, statusIcon: '🤖', statusText: 'LLM healed', locked: false, isFirst: i === 0 });
          await panelSetStatus(page, `🤖 LLM healed: ${llmResult.expr.substring(0, 50)} — click Execute`);
        } else {
          await panelSetStatus(page, '⚠️ LLM could not heal this locator');
          await panelShowRecovery(page, ['fix-manually', 'skip', 'quit']);
          const afterLLM = await waitForCmd();
          await clearRecovery();
          if (afterLLM === 'replay:quit') break;
          if (afterLLM === 'replay:skip' || !locatorOk) {
            await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
              { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: preview.substring(0, 30) });
            consecutiveSkips++;
            i++;
            if (await checkConsecutiveSkips()) break;
            continue;
          }
        }
        continue;
      }
      if (cmd2 === 'replay:skip' || !locatorOk) {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏭', type: s.mode, preview: preview.substring(0, 30) });
        consecutiveSkips++;
        i++;
        if (await checkConsecutiveSkips()) break;
        continue;
      }
    }

    // Execute with live ticker and Stop support
    if (s.best && locatorOk) {
      if (!s.timeoutMs) s.timeoutMs = stepTimeout;
      await panelSetStatus(page, `▶ Executing step ${i + 1}/${total}...`);
      let tickElapsed = 0;
      const timeoutSecs = Math.round(s.timeoutMs / 1000);
      const stopPromise = new Promise(resolve => { state.stopResolve = resolve; });
      const ticker = setInterval(() => {
        tickElapsed++;
        const left = Math.max(0, timeoutSecs - tickElapsed);
        const msg = tickElapsed < 4
          ? `▶ Executing step ${i + 1}/${total}...`
          : tickElapsed < 10
          ? `⏳ Step ${i + 1}/${total} — waiting... (${left}s left) — ⏹ to stop`
          : `⏳ Step ${i + 1}/${total} — still waiting... ${left}s left — ⏹ to stop`;
        panelSetStatus(page, msg).catch(() => {});
      }, 1000);
      let execErr = null;
      const raceResult = await Promise.race([
        executeStep(page, s).then(() => 'done').catch(e => { execErr = e; return 'error'; }),
        stopPromise.then(() => 'stopped'),
      ]);
      clearInterval(ticker);
      state.stopResolve = null;

      // ── Dead-end #14: Browser/page crash ──────────────────────────────────
      if (raceResult === 'error') {
        const msg = (execErr?.message || 'error').split('\n')[0];
        const isCrash = msg.includes('Target page') || msg.includes('browser has been closed') || msg.includes('context or browser');
        if (isCrash) {
          console.log(`\n  ⚠️  Browser/page closed at step ${i + 1}. Saving progress (${i} steps completed).`);
          cleanup();
          return steps;
        }
      }

      if (raceResult === 'stopped') {
        // ── Dead-end #2: Stop → full recovery row ─────────────────────────
        await panelSetStatus(page, '⏹ Stopped — choose a recovery:');
        await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
          locator: s.best?.expr || '', statusIcon: '⏹', statusText: 'stopped', locked: false, isFirst: i === 0 });
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏹', type: s.mode, preview: preview.substring(0, 30) });
        await panelShowRecovery(page, ['retry', 'back', 'skip', 'abort-save', 'quit']);
        const sc = await waitForCmd();
        await clearRecovery();
        if (sc === 'replay:quit')       { break; }
        if (sc === 'replay:restart')    { i = 0; shouldRestart = true; break; }
        if (sc === 'replay:abort-save') { console.log(`  ✖ Aborting — saving ${i} completed steps`); break; }
        if (sc === 'replay:back')       { if (i > 0) i--; continue; }
        if (sc === 'replay:skip')       { consecutiveSkips++; i++; if (await checkConsecutiveSkips()) break; continue; }
        continue; // retry = re-enter step
      } else if (raceResult === 'done') {
        await panelSetStatus(page, `✅ Step ${i + 1}/${total} done`);
        console.log(`  ✅ Step ${i + 1} executed`);
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '✅', type: s.mode, preview: preview.substring(0, 30) });
        consecutiveSkips = 0;
      } else {
        // ── Dead-end #4: Execute error — full recovery row ─────────────────
        const msg = (execErr?.message || 'error').split('\n')[0].substring(0, 80);
        await panelSetStatus(page, `❌ Step ${i + 1} failed: ${msg}`);
        console.log(`  ❌ Step ${i + 1} failed: ${msg}`);
        await panelSetStep(page, { stepNum: i + 1, total, type: s.mode, preview,
          locator: s.best?.expr, statusIcon: '❌', statusText: 'error — pick a recovery', locked: false, isFirst: i === 0 });

        const llmAvail = isConfigured();
        const recoveryChoices = ['retry', 'force-fix', 'fix-manually', 'skip', 'quit'];
        if (llmAvail) recoveryChoices.splice(3, 0, 'ask-llm',
          { cmd: 'replay:explain', label: '🤖 Explain', cls: 'blue' },
          { cmd: 'replay:suggest-wait', label: '🤖 Suggest Wait', cls: 'blue' });
        await panelShowRecovery(page, recoveryChoices);
        const cmd3 = await waitForCmd();
        await clearRecovery();

        if (cmd3 === 'replay:quit')    { break; }
        if (cmd3 === 'replay:restart') { i = 0; shouldRestart = true; break; }

        if (cmd3 === 'replay:explain') {
          await panelSetStatus(page, '🤖 Asking LLM to explain the failure...');
          await panelEval(page, () => { window.__recShowLLMExplain && window.__recShowLLMExplain('🤖 Explaining...', '⏳ Thinking...', []); });
          const pageTitle = await page.title().catch(() => '');
          const pageUrl   = page.url();
          const result = await explainError(page, { stepMode: s.mode, locatorExpr: s.best?.expr, errorMsg: msg, pageTitle, pageUrl });
          if (result.ok) {
            await panelEval(page, (title, text, actions) => {
              window.__recShowLLMExplain && window.__recShowLLMExplain(title, text, actions);
            }, '🤖 Explanation', result.text, [
              { cmd: 'replay:next',    label: '▶ Retry' },
              { cmd: 'replay:skip',   label: '⏭ Skip'  },
              { cmd: 'replay:manual', label: '🛠 Fix'   },
            ]);
            await panelSetStatus(page, '🤖 Explanation ready — see panel. Choose next action.');
          } else {
            await panelEval(page, () => { window.__recHideLLMExplain && window.__recHideLLMExplain(); });
            await panelSetStatus(page, `⚠️ LLM error: ${result.error?.substring(0, 60)}`);
            await panelShowRecovery(page, ['retry', 'fix-manually', 'skip', 'quit']);
          }
          continue; // stay on same step, let user decide via next cmd
        }

        if (cmd3 === 'replay:suggest-wait') {
          await panelSetStatus(page, '🤖 Asking LLM to suggest a wait strategy...');
          await panelEval(page, () => { window.__recShowLLMExplain && window.__recShowLLMExplain('🤖 Suggesting wait...', '⏳ Thinking...', []); });
          const pageUrl = page.url();
          const result = await suggestWait(page, { stepMode: s.mode, locatorExpr: s.best?.expr, errorMsg: msg, pageUrl });
          if (result.ok && result.expr) {
            // Parse the expression into a wait step
            const waitMs = result.expr.match(/waitForTimeout\((\d+)\)/)?.[1];
            const urlPat = result.expr.match(/waitForURL\(['"](.+)['"]\)/)?.[1];
            const loadState = result.expr.match(/waitForLoadState\(['"](.+)['"]\)/)?.[1];
            let newStep = null;
            if (waitMs)    newStep = { mode: 'wait', ms: parseInt(waitMs), data: EMPTY_DATA(), best: null };
            else if (urlPat)    newStep = { mode: 'wait-for-url', urlPattern: urlPat, timeoutMs: 30000, data: EMPTY_DATA(), best: null };
            else if (loadState) newStep = { mode: 'wait', ms: loadState === 'networkidle' ? 3000 : 1500, data: EMPTY_DATA(), best: null };
            if (newStep) {
              steps.splice(i, 0, newStep); // insert BEFORE current step
              await panelEval(page, (title, text, actions) => {
                window.__recShowLLMExplain && window.__recShowLLMExplain(title, text, actions);
              }, '🤖 Wait inserted', `Inserted: ${result.expr}\n\nClick ▶ Execute to run the wait, then the original step.`, [
                { cmd: 'replay:next', label: '▶ Execute Wait' },
              ]);
              await panelSetStatus(page, `🤖 Wait inserted before step ${i + 1} — click Execute`);
              console.log(`  🤖 Inserted wait step: ${result.expr}`);
            } else {
              await panelEval(page, (t, text) => { window.__recShowLLMExplain && window.__recShowLLMExplain(t, text, []); },
                '🤖 Suggestion', result.expr);
              await panelSetStatus(page, '🤖 LLM suggestion shown — apply manually if useful');
            }
          } else {
            await panelEval(page, () => { window.__recHideLLMExplain && window.__recHideLLMExplain(); });
            await panelSetStatus(page, `⚠️ LLM error: ${result.error?.substring(0, 60)}`);
            await panelShowRecovery(page, ['retry', 'skip', 'quit']);
          }
          continue;
        }

        if (cmd3 === 'replay:ask-llm') {
          await panelSetStatus(page, '🤖 Asking LLM to heal locator...');
          const { llmHealLocator } = require('./locator/heal');
          const llmResult = await llmHealLocator(page, s.data);
          if (llmResult) {
            s.best = llmResult; locatorOk = true; fixCount++;
            await panelSetStatus(page, `🤖 LLM healed — retrying step ${i + 1}...`);
            continue;
          } else {
            await panelSetStatus(page, '⚠️ LLM could not heal — try Fix Manually or Skip');
            await panelShowRecovery(page, ['fix-manually', 'skip', 'quit']);
            const cmd4 = await waitForCmd();
            await clearRecovery();
            if (cmd4 === 'replay:quit') break;
            if (cmd4 !== 'replay:skip') continue;
          }
        }
        if (cmd3 !== 'replay:skip') continue;
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '❌', type: s.mode, preview: preview.substring(0, 30) });
        consecutiveSkips++;
        i++;
        if (await checkConsecutiveSkips()) break;
        continue;
      }
    } else {
      await panelSetStatus(page, `⚠️ Step ${i + 1} — no locator, skipping`);
    }

    i++;
    if (shouldRestart) break;
  }

  cleanup();
  if (shouldRestart) return doReplay(steps, page);

  if (fixCount > 0) console.log(`\n  ✅  ${fixCount} locator(s) fixed during replay`);
  await panelSetMode(page, 'idle');
  return steps;

  // ── Dead-end #11: 3 consecutive skips — offer heal-all / skip-all / quit ──
  async function checkConsecutiveSkips() {
    if (consecutiveSkips < 3) return false;
    consecutiveSkips = 0;
    await panelSetStatus(page, '⚠️ 3 skips in a row — something may be wrong. Choose:');
    await panelShowRecovery(page, ['heal-all', 'skip-all', 'quit']);
    const choice = await waitForCmd();
    await clearRecovery();
    if (choice === 'replay:heal-all') {
      if (!isConfigured()) {
        await panelSetStatus(page, '⚠️ LLM not configured — use Force-Fix or Fix Manually per step');
        return false;
      }
      // Collect remaining steps that have no best locator
      const failedSteps = [];
      for (let j = i; j < steps.length; j++) {
        if (!steps[j].best && steps[j].data) failedSteps.push({ step: steps[j], idx: j });
      }
      if (failedSteps.length === 0) {
        await panelSetStatus(page, '✅ No unlocated steps remaining');
        return false;
      }
      await panelSetStatus(page, `🤖 Batch healing ${failedSteps.length} step(s)...`);
      console.log(`  🤖 Batch heal — ${failedSteps.length} step(s)`);
      const results = await batchHeal(page, failedSteps);
      let healed = 0;
      for (const { idx, healed: loc } of results) {
        if (loc) { steps[idx].best = loc; healed++; }
      }
      await panelSetStatus(page, `🤖 Batch heal done — ${healed}/${failedSteps.length} healed`);
      console.log(`  🤖 Batch heal complete: ${healed}/${failedSteps.length}`);
      return false;
    }
    if (choice === 'replay:skip-all') {
      console.log('  ⏭ Skipping all remaining steps');
      await panelSetStatus(page, '⏭ Skipping all remaining steps...');
      while (i < steps.length) {
        await panelEval(page, (e) => { window.__recAddHistory && window.__recAddHistory(e); },
          { stepIdx: i, stepNum: i + 1, icon: '⏭', type: steps[i].mode || '?', preview: '' });
        i++;
      }
      return true;
    }
    return true; // quit — break out of loop
  }
}

module.exports = { doReplay };
