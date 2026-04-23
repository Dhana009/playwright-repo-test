// Recording mode orchestrator. Owns state.cmdHandler + state.onCapture while active.

const state = require('./state');
const { EMPTY_DATA } = require('./util');
const { panelEval, panelSetStatus } = require('./panel-api');
const { findBestLocator } = require('./locator/find');
const { buildCandidates } = require('./locator/candidates');

// Build a recording step from an agentic-intent {action, locator, params} entry.
function buildIntentStep(s, best) {
  const p = s.params || {};
  switch (s.action) {
    case 'fill':             return { mode: 'fill', fillVal: p.fillVal || '', data: EMPTY_DATA(), best };
    case 'upload':           return { mode: 'upload', filePath: p.filePath || '', data: EMPTY_DATA(), best };
    case 'selectOption':     return { mode: 'selectOption', selectVal: p.selectVal || '', data: EMPTY_DATA(), best };
    case 'assert-text':      return { mode: 'assert-text', data: { ...EMPTY_DATA(), text: p.text || '' }, best };
    case 'assert-value':     return { mode: 'assert-value', expectedValue: p.expectedValue || '', data: EMPTY_DATA(), best };
    case 'assert-count':     return { mode: 'assert-count', expectedCount: p.expectedCount ?? 0, data: EMPTY_DATA(), best };
    case 'assert-checked':   return { mode: 'assert-checked', expectedChecked: p.expectedChecked !== false, data: EMPTY_DATA(), best };
    case 'wait-for-element': return { mode: 'wait-for-element', timeoutMs: p.timeoutMs || 60000, data: EMPTY_DATA(), best };
    case 'press':            return { mode: 'press', key: p.key || 'Enter', data: EMPTY_DATA(), best: null };
    case 'assert-visible':
    case 'assert-hidden':
    case 'assert-enabled':
    case 'assert-disabled':
    case 'assert-editable':
    case 'assert-focused':
    case 'assert-empty':
    case 'assert-inviewport':
    case 'hover':
    case 'dblclick':
    case 'rightclick':
    case 'scroll':
    case 'focus':            return { mode: s.action, data: EMPTY_DATA(), best };
    case 'click':            return { mode: 'click', data: EMPTY_DATA(), best };
    default: return null;
  }
}

function doRecord(page) {
  let mode = 'click', paused = false, waitForMode = false;
  let dragSourceData = null, dragSourceBest = null; // drag two-click state
  let chainResolve = null; // resolves when user picks a chained locator
  const steps = [];
  state.stepsRef = steps;
  state.stepNumRef.n = 1;
  let stepNum = 1;
  let resolveRecord = null;

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  RECORDING — use the blue panel in the browser.');
  console.log('  Terminal shortcuts (backup):');
  console.log('    1 3 4 5   — switch mode');
  console.log('    wait 3000 — insert 3s wait step');
  console.log('    wait-for  — next click = assert-visible');
  console.log('    pause / resume / done / cancel');
  console.log('════════════════════════════════════════════════════════\n');

  state.cmdHandler = (cmd) => {
    const c = (cmd || '').trim().toLowerCase();

    // ── Dead-end #8: Cancel with steps — confirm before discarding ──
    if (c === 'cancel') {
      if (steps.length === 0) {
        // Nothing recorded — discard immediately
        if (resolveRecord) { resolveRecord(null); resolveRecord = null; }
        return;
      }
      panelEval(page, (n) => {
        window.__recShowRecovery && window.__recShowRecovery(['keep-recording', 'save-first', 'discard']);
        window.__recSetStatus && window.__recSetStatus(`⚠️ Discard ${n} step${n > 1 ? 's' : ''}? Choose below`);
      }, steps.length);
      return;
    }

    // ── Dead-end #7: Done with 0 steps — offer to keep recording ──
    if (c === 'done') {
      if (steps.length === 0) {
        panelEval(page, () => {
          window.__recShowRecovery && window.__recShowRecovery(['keep-recording', 'discard']);
          window.__recSetStatus && window.__recSetStatus('⚠️ No steps recorded — keep recording or discard?');
        });
        return;
      }
      if (resolveRecord) { resolveRecord(steps); resolveRecord = null; }
      return;
    }

    // Recovery commands from confirm dialogs
    if (c === 'record:keep-going') {
      panelEval(page, (n) => {
        window.__recHideRecovery && window.__recHideRecovery();
        window.__recSetStatus && window.__recSetStatus(`▶ Recording — ${n} step${n > 1 ? 's' : ''} so far`);
      }, steps.length);
      return;
    }
    if (c === 'record:discard') {
      panelEval(page, () => { window.__recHideRecovery && window.__recHideRecovery(); });
      if (resolveRecord) { resolveRecord(null); resolveRecord = null; }
      return;
    }
    if (c === 'record:save-first') {
      panelEval(page, () => { window.__recHideRecovery && window.__recHideRecovery(); });
      // Resolve with current steps — showSaveAs will be called by the entry
      if (resolveRecord) { resolveRecord(steps); resolveRecord = null; }
      return;
    }

    if (c === 'pause')  { paused = true;  panelEval(page, () => { window.__recSetStatus && window.__recSetStatus('⏸ Paused — click Resume to continue'); }); return; }
    if (c === 'resume') { paused = false; panelEval(page, () => { window.__recSetStatus && window.__recSetStatus('▶ Recording...'); }); return; }

    // Wait from panel or terminal
    const waitMatch = c.match(/^wait:(\d+)$/);
    if (waitMatch) {
      const ms = parseInt(waitMatch[1]);
      steps.push({ mode: 'wait', ms, data: EMPTY_DATA(), best: null });
      console.log(`  [${String(stepNum).padStart(2)}] ⏱  wait ${ms}ms`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] ⏱ wait ${ms}ms` });
      stepNum++; state.stepNumRef.n = stepNum;
      return;
    }

    // Smart waits: wait-for-text and wait-for-url create steps immediately
    if (c.startsWith('mode:wait-for-text:') || c.startsWith('mode:wait-for-url:')) {
      const isText = c.startsWith('mode:wait-for-text:');
      const raw = c.slice(isText ? 'mode:wait-for-text:'.length : 'mode:wait-for-url:'.length);
      const val = decodeURIComponent(raw);
      if (!val) return;
      const stepMode = isText ? 'wait-for-text' : 'wait-for-url';
      const stepData = isText
        ? { text: val, timeoutMs: 60000, data: EMPTY_DATA(), best: null }
        : { urlPattern: val, timeoutMs: 60000, data: EMPTY_DATA(), best: null };
      steps.push({ mode: stepMode, ...stepData });
      const preview = `"${val.substring(0, 40)}"`;
      console.log(`  [${String(stepNum).padStart(2)}] ⏳ ${stepMode}: ${preview}`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] ⏳ ${stepMode}: ${val.substring(0, 30)}` });
      stepNum++; state.stepNumRef.n = stepNum;
      return;
    }

    // Press key step: press:<key> — insert immediately, no click needed
    if (c.startsWith('mode:press:')) {
      const key = decodeURIComponent(c.slice('mode:press:'.length)) || 'Enter';
      steps.push({ mode: 'press', key, data: EMPTY_DATA(), best: null });
      console.log(`  [${String(stepNum).padStart(2)}] ⌨  press ${key}`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] ⌨ press ${key}` });
      stepNum++; state.stepNumRef.n = stepNum;
      return;
    }

    // Assert URL — capture page.url() immediately, no click needed
    if (c === 'record:capture-url') {
      page.url && (async () => {
        const url = page.url();
        steps.push({ mode: 'assert-url', urlPattern: url, timeoutMs: 30000, data: EMPTY_DATA(), best: null });
        console.log(`  [${String(stepNum).padStart(2)}] 🔗 assert-url: ${url.substring(0, 60)}`);
        panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
          { n: stepNum, log: `[${stepNum}] assert-url: ${url.substring(0, 40)}` });
        stepNum++; state.stepNumRef.n = stepNum;
      })();
      return;
    }

    // Assert Title — capture page.title() immediately, no click needed
    if (c === 'record:capture-title') {
      (async () => {
        const title = await page.title();
        steps.push({ mode: 'assert-title', titlePattern: title, timeoutMs: 30000, data: EMPTY_DATA(), best: null });
        console.log(`  [${String(stepNum).padStart(2)}] 📄 assert-title: "${title.substring(0, 50)}"`);
        panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
          { n: stepNum, log: `[${stepNum}] assert-title: ${title.substring(0, 30)}` });
        stepNum++; state.stepNumRef.n = stepNum;
      })();
      return;
    }

    // Chain builder: user selected a chained locator expression (empty = skip/no locator)
    if (c.startsWith('record:chain:')) {
      const raw = c.slice('record:chain:'.length);
      const expr = raw ? decodeURIComponent(raw) : null;
      if (chainResolve) { chainResolve(expr ? { p: 50, label: 'chained', expr } : null); chainResolve = null; }
      return;
    }

    // Chain builder: user dismissed — discard this capture entirely
    if (c === 'record:chain-cancel') {
      if (chainResolve) { chainResolve('__CANCEL__'); chainResolve = null; }
      return;
    }

    // Intent recovery: user chose "Pick Manually" — hide intent UI, let them click normally
    if (c === 'record:intent-manual') {
      panelEval(page, () => {
        if (window.__recHideIntentInput) window.__recHideIntentInput();
        if (window.__recHideRecovery) window.__recHideRecovery();
        window.__recSetStatus && window.__recSetStatus('▶ Click the element manually to capture it');
      });
      return;
    }

    // Intent recovery: user chose "Skip" — just dismiss and continue recording
    if (c === 'record:intent-skip') {
      panelEval(page, () => {
        if (window.__recHideIntentInput) window.__recHideIntentInput();
        if (window.__recHideRecovery) window.__recHideRecovery();
        window.__recSetStatus && window.__recSetStatus('⏭ Intent skipped — continue recording');
      });
      return;
    }

    // ── Agentic intent (v3): process LLM-returned step array one-by-one ──
    // Each step may need user input (file path for upload, value for fill).
    // When it does, we prompt via the panel and pause; the user's reply
    // comes back as 'intent:agentic-input:<encoded-value>' or 'intent:agentic-skip:'.
    if (c === 'intent:agentic-next:' || c === 'intent:agentic-skip:') {
      const arr = state._intentAgenticSteps;
      if (!arr) return;
      if (c === 'intent:agentic-skip:') state._intentAgenticIndex++;
      while (state._intentAgenticIndex < arr.length) {
        const i = state._intentAgenticIndex;
        const s = arr[i];
        const need = s.params && s.params.needsUserInput;
        if (need) {
          // Ask the user for the missing value; resume via intent:agentic-input:
          panelEval(page, (info) => {
            if (window.__recIntentAskInput) window.__recIntentAskInput(info);
          }, { index: i + 1, total: arr.length, action: s.action, field: need, locator: s.locator });
          return; // wait for user's reply
        }
        // No input needed — commit the step now
        const best = { p: 98, label: 'intent-llm', expr: s.locator, total: 1, visCount: 1, enabled: true };
        const step = buildIntentStep(s, best);
        if (step) {
          steps.push(step);
          const preview = `[${s.action}] ${s.locator.substring(0, 50)}`;
          console.log(`  [${String(stepNum).padStart(2)}] 🧠 ${preview}`);
          panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
            { n: stepNum, log: `[${stepNum}] 🧠 ${preview}` });
          stepNum++; state.stepNumRef.n = stepNum;
        }
        state._intentAgenticIndex++;
      }
      // Done with all steps
      state._intentAgenticSteps = null;
      state._intentAgenticIndex = 0;
      panelEval(page, () => {
        if (window.__recIntentInlineClose) window.__recIntentInlineClose();
        window.__recSetStatus && window.__recSetStatus(`✓ Intent: added step(s)`);
      });
      return;
    }

    if (c.startsWith('intent:agentic-input:')) {
      const val = decodeURIComponent(c.slice('intent:agentic-input:'.length));
      const arr = state._intentAgenticSteps;
      if (!arr) return;
      const i = state._intentAgenticIndex;
      const s = arr[i];
      if (!s) return;
      const field = s.params && s.params.needsUserInput;
      delete s.params.needsUserInput;
      if (field === 'filePath') s.params.filePath = val;
      else if (field === 'fillVal') s.params.fillVal = val;
      else if (field === 'text') s.params.text = val;
      else s.params[field] = val;
      const best = { p: 98, label: 'intent-llm', expr: s.locator, total: 1, visCount: 1, enabled: true };
      const step = buildIntentStep(s, best);
      if (step) {
        steps.push(step);
        const preview = `[${s.action}] ${s.locator.substring(0, 50)}`;
        console.log(`  [${String(stepNum).padStart(2)}] 🧠 ${preview}`);
        panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
          { n: stepNum, log: `[${stepNum}] 🧠 ${preview}` });
        stepNum++; state.stepNumRef.n = stepNum;
      }
      state._intentAgenticIndex++;
      // Resume emission
      setImmediate(() => state.cmdHandler && state.cmdHandler('intent:agentic-next:'));
      return;
    }

    // Intent-driven: user confirmed an LLM-proposed locator — add as a step.
    // v2: if state._intentInferred is set by the LLM intent:inspect-submit path,
    // use its mode + params directly (covers hover/wait-for-element/assert-* variants).
    // v1 legacy format: intent:add-step:<mode>:<encoded-expr>[:<encoded-value>]
    if (c.startsWith('intent:add-step:')) {
      const VALID_MODES_V1 = ['click', 'fill', 'assert-visible', 'assert-text'];
      const payload = c.slice('intent:add-step:'.length);
      const firstColon = payload.indexOf(':');
      let stepMode = 'click';
      let rest = payload;
      if (firstColon > 0 && VALID_MODES_V1.includes(payload.slice(0, firstColon))) {
        stepMode = payload.slice(0, firstColon);
        rest = payload.slice(firstColon + 1);
      }
      let expr = rest;
      let stepValue = '';
      if (stepMode === 'fill' || stepMode === 'assert-text') {
        const valColon = rest.lastIndexOf(':');
        if (valColon > 0) {
          const maybeVal = rest.slice(valColon + 1);
          const maybeExpr = rest.slice(0, valColon);
          const decodedMaybe = (() => { try { return decodeURIComponent(maybeExpr); } catch(_) { return null; } })();
          if (decodedMaybe && decodedMaybe.startsWith('page.')) {
            expr = maybeExpr;
            stepValue = (() => { try { return decodeURIComponent(maybeVal); } catch(_) { return maybeVal; } })();
          }
        }
      }
      const decodedExpr = (() => { try { return decodeURIComponent(expr); } catch(_) { return expr; } })().trim();
      if (!decodedExpr) return;

      // v2: LLM-inspect path stashed the inferred action — override v1 mode/params
      const inferred = state._intentInferred;
      if (inferred && inferred.mode) {
        stepMode = inferred.mode;
      }
      const p = (inferred && inferred.params) || {};
      state._intentInferred = null;

      const best = { p: 98, label: 'intent-llm', expr: decodedExpr, total: 1, visCount: 1, enabled: true };
      let step;
      switch (stepMode) {
        case 'fill':
          step = { mode: 'fill', fillVal: p.fillVal || stepValue, data: EMPTY_DATA(), best }; break;
        case 'assert-visible':
          step = { mode: 'assert-visible', data: EMPTY_DATA(), best }; break;
        case 'assert-text':
          step = { mode: 'assert-text', data: { ...EMPTY_DATA(), text: p.text || stepValue }, best }; break;
        case 'assert-hidden':
        case 'assert-enabled':
        case 'assert-disabled':
        case 'assert-editable':
        case 'assert-focused':
        case 'assert-empty':
        case 'assert-inviewport':
          step = { mode: stepMode, data: EMPTY_DATA(), best }; break;
        case 'assert-checked':
          step = { mode: 'assert-checked', expectedChecked: p.expectedChecked !== false, data: EMPTY_DATA(), best }; break;
        case 'assert-value':
          step = { mode: 'assert-value', expectedValue: p.expectedValue || '', data: EMPTY_DATA(), best }; break;
        case 'wait-for-element':
          step = { mode: 'wait-for-element', timeoutMs: p.timeoutMs || 60000, data: EMPTY_DATA(), best }; break;
        case 'hover':
        case 'dblclick':
        case 'rightclick':
        case 'scroll':
        case 'focus':
          step = { mode: stepMode, data: EMPTY_DATA(), best }; break;
        case 'press':
          step = { mode: 'press', key: p.key || 'Enter', data: EMPTY_DATA(), best: null }; break;
        default:
          step = { mode: 'click', data: EMPTY_DATA(), best };
      }
      steps.push(step);
      console.log(`  [${String(stepNum).padStart(2)}] 🧠 intent-${stepMode}  ${decodedExpr}`);
      panelEval(page, (e) => { window.__recUpdatePanel && window.__recUpdatePanel(e.n, e.log); },
        { n: stepNum, log: `[${stepNum}] 🧠 ${stepMode}: ${decodedExpr.substring(0, 30)}` });
      stepNum++; state.stepNumRef.n = stepNum;
      panelSetStatus(page, `[${stepNum - 1}] 🧠 Intent step added (${stepMode})`);
      return;
    }

    // Assert Count: count captured first, then user clicks target element
    if (c.startsWith('mode:assert-count:')) {
      const count = parseInt(c.slice('mode:assert-count:'.length), 10);
      if (isNaN(count)) return;
      state._pendingAssertCount = count;
      mode = 'assert-count';
      panelEval(page, (n) => {
        window.__recShowRecovery && window.__recShowRecovery([
          { cmd: 'record:cancel-capture', label: '✖ Cancel', cls: 'red' }
        ]);
        window.__recSetStatus && window.__recSetStatus(`⏳ Assert Count(${n}) — click the element to count`);
      }, count);
      return;
    }

    // Type text: text is captured first via inline input, then user clicks the target element
    if (c.startsWith('mode:type:')) {
      const text = decodeURIComponent(c.slice('mode:type:'.length));
      if (!text) return;
      state._pendingTypeText = text;
      mode = 'type';
      panelEval(page, (t) => {
        window.__recShowRecovery && window.__recShowRecovery([
          { cmd: 'record:cancel-capture', label: '✖ Cancel', cls: 'red' }
        ]);
        window.__recSetStatus && window.__recSetStatus(`⏳ Type "${t.substring(0, 20)}" — click the target field`);
      }, text);
      return;
    }

    if (c === 'record:cancel-capture') {
      mode = 'click';
      dragSourceData = null; dragSourceBest = null;
      state._pendingTypeText = null;
      state._pendingAssertCount = null;
      panelEval(page, () => {
        window.__recHideRecovery && window.__recHideRecovery();
        window.__recSetStatus && window.__recSetStatus('▶ Capture cancelled — mode reset to Click');
        const btns = document.querySelectorAll('.rec-btn[data-mode]');
        btns.forEach(b => b.classList.toggle('active', b.dataset.mode === 'click'));
      });
      return;
    }

    if (c.startsWith('mode:')) {
      const newMode = c.slice(5);
      if (newMode === 'wait-for') { waitForMode = true; return; }
      const clickCaptureModes = ['click', 'assert-visible', 'assert-text', 'assert-enabled', 'assert-extract',
        'hover', 'dblclick', 'rightclick', 'scroll', 'focus', 'drag',
        'assert-hidden', 'assert-value', 'assert-checked', 'assert-disabled',
        'assert-editable', 'assert-focused', 'assert-empty', 'assert-inviewport'];
      if (clickCaptureModes.includes(newMode)) {
        mode = newMode; waitForMode = false;
        dragSourceData = null; dragSourceBest = null;
        state._pendingAssertCount = null;
        // Show cancel button for capture-modes that need a click target
        if (['hover', 'dblclick', 'rightclick', 'scroll', 'focus',
             'assert-hidden', 'assert-value', 'assert-checked', 'assert-disabled',
             'assert-editable', 'assert-focused', 'assert-empty', 'assert-inviewport'].includes(newMode)) {
          panelEval(page, (m) => {
            window.__recShowRecovery && window.__recShowRecovery([
              { cmd: 'record:cancel-capture', label: '✖ Cancel', cls: 'red' }
            ]);
            window.__recSetStatus && window.__recSetStatus(`⏳ ${m} mode — click the target element`);
          }, newMode);
        }
        if (newMode === 'drag') {
          panelEval(page, () => {
            window.__recShowRecovery && window.__recShowRecovery([
              { cmd: 'record:cancel-capture', label: '✖ Cancel Drag', cls: 'red' }
            ]);
            window.__recSetStatus && window.__recSetStatus('⏳ Drag — click the SOURCE element');
          });
        }
      }
    }
  };

  state.onCapture = async (data) => {
    if (paused) return;

    const eventType = data._event;
    let effectiveMode;
    if (eventType === 'fill' && data.tag === 'select') effectiveMode = 'selectOption';
    else if (eventType === 'fill')  effectiveMode = 'fill';
    else if (eventType === 'check') effectiveMode = 'check';
    else if (waitForMode)           effectiveMode = 'wait-for-element';
    else                            effectiveMode = mode;
    if (waitForMode) waitForMode = false;

    // ── Drag: two-click capture ──
    if (effectiveMode === 'drag') {
      await panelSetStatus(page, `Validating drag source ${stepNum}...`);
      const sourceBest = await findBestLocator(page, data);
      dragSourceData = data;
      dragSourceBest = sourceBest;
      panelEval(page, () => {
        window.__recShowRecovery && window.__recShowRecovery([
          { cmd: 'record:cancel-capture', label: '✖ Cancel Drag', cls: 'red' }
        ]);
        window.__recSetStatus && window.__recSetStatus('⏳ Drag — source captured! Now click the TARGET element');
      });
      mode = 'drag-target';
      return;
    }
    if (effectiveMode === 'drag-target') {
      await panelSetStatus(page, `Validating drag target ${stepNum}...`);
      await panelEval(page, () => { window.__recHideRecovery && window.__recHideRecovery(); });
      const targetBest = await findBestLocator(page, data);
      const srcPreview = (dragSourceData.text || dragSourceData.placeholder || `<${dragSourceData.tag}>`).substring(0, 20).replace(/\n/g, ' ');
      const tgtPreview = (data.text || data.placeholder || `<${data.tag}>`).substring(0, 20).replace(/\n/g, ' ');
      console.log(`  [${String(stepNum).padStart(2)}] ↔  drag  ${srcPreview} → ${tgtPreview}`);
      const stepEntry = { mode: 'drag', sourceData: dragSourceData, sourceBest: dragSourceBest, data, best: targetBest };
      steps.push(stepEntry);
      const logEntry = `[${stepNum}] drag — ${srcPreview} → ${tgtPreview}`;
      try { await page.evaluate(({ n, log }) => { window.__recUpdatePanel && window.__recUpdatePanel(n, log); }, { n: stepNum, log: logEntry }); } catch (_) {}
      stepNum++; state.stepNumRef.n = stepNum;
      dragSourceData = null; dragSourceBest = null;
      mode = 'click';
      await panelSetStatus(page, `[${stepNum - 1}] ${logEntry}`);
      return;
    }

    await panelSetStatus(page, `Validating step ${stepNum}...`);
    await panelEval(page, () => { window.__recHideRecovery && window.__recHideRecovery(); });

    let best = await findBestLocator(page, data);

    // ── Chain Builder: no unique locator found — offer UI to compose one ──
    if (!best) {
      const candidates = buildCandidates(data).slice(0, 8).map(c => ({ label: c.label, expr: c.expr }));
      const preview0 = (data.text || data.placeholder || `<${data.tag}>`).substring(0, 40).replace(/\n/g, ' ');
      console.log(`  [${String(stepNum).padStart(2)}] 🔗 No unique locator for "${preview0}" — chain builder opened`);
      await panelSetStatus(page, `⚠️ No unique locator — use Chain Builder to refine`);
      await panelEval(page, (cands, prev) => {
        window.__recShowChainBuilder && window.__recShowChainBuilder(cands, prev);
      }, candidates, preview0);
      // Wait for user to pick (record:chain:<expr>), skip (null), or cancel step ('__CANCEL__')
      const chainResult = await new Promise(resolve => { chainResolve = resolve; });
      await panelEval(page, () => { window.__recHideChainBuilder && window.__recHideChainBuilder(); });
      if (chainResult === '__CANCEL__') {
        await panelSetStatus(page, '✖ Step cancelled');
        return;
      }
      best = chainResult; // may be null (skip = save without locator)
    }

    const preview = (data.text || data.placeholder || `<${data.tag}>`).substring(0, 40).replace(/\n/g, ' ');
    let modeIcon;
    if (effectiveMode === 'fill')               modeIcon = `fill("${(data.fillVal || '').substring(0, 12)}")`;
    else if (effectiveMode === 'check')         modeIcon = `${data.checked ? 'check' : 'uncheck'}`;
    else if (effectiveMode === 'assert-extract') modeIcon = `extract("${(data.text || '').substring(0, 20)}")`;
    else if (effectiveMode === 'wait-for-element') modeIcon = 'wait-for-element';
    else if (effectiveMode === 'hover')         modeIcon = 'hover';
    else if (effectiveMode === 'dblclick')      modeIcon = 'dblclick';
    else if (effectiveMode === 'rightclick')    modeIcon = 'rightclick';
    else if (effectiveMode === 'scroll')        modeIcon = 'scroll';
    else if (effectiveMode === 'focus')         modeIcon = 'focus';
    else if (effectiveMode === 'type')           modeIcon = `type("${(state._pendingTypeText || '').substring(0, 12)}")`;
    else if (effectiveMode === 'selectOption')   modeIcon = `select("${(data.fillValue || '').substring(0, 12)}")`;
    else if (effectiveMode === 'assert-hidden')  modeIcon = 'assert-hidden';
    else if (effectiveMode === 'assert-value')   modeIcon = `assert-val("${(data.currentValue || '').substring(0, 10)}")`;
    else if (effectiveMode === 'assert-checked') modeIcon = `assert-checked(${data.currentChecked})`;
    else if (effectiveMode === 'assert-disabled') modeIcon = 'assert-disabled';
    else if (effectiveMode === 'assert-editable') modeIcon = 'assert-editable';
    else if (effectiveMode === 'assert-focused')  modeIcon = 'assert-focused';
    else if (effectiveMode === 'assert-empty')    modeIcon = 'assert-empty';
    else if (effectiveMode === 'assert-count')      modeIcon = `assert-count(${state._pendingAssertCount ?? '?'})`;
    else if (effectiveMode === 'assert-inviewport') modeIcon = 'assert-inviewport';
    else modeIcon = effectiveMode;

    if (best) {
      console.log(`  [${String(stepNum).padStart(2)}] ✅ ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       ${best.expr}`);
    } else {
      console.log(`  [${String(stepNum).padStart(2)}] ⚠️  ${modeIcon.padEnd(22)} ${preview}`);
      console.log(`       no unique locator — will fix on replay`);
    }

    const stepEntry = { mode: effectiveMode, data, best };
    if (effectiveMode === 'fill')           stepEntry.fillVal = data.fillVal || '';
    if (effectiveMode === 'check')          { stepEntry.checked = data.checked; stepEntry.fillValue = data.fillValue || ''; }
    if (effectiveMode === 'assert-extract') stepEntry.expectedText = (data.text || '').trim().substring(0, 200);
    if (effectiveMode === 'wait-for-element') stepEntry.timeoutMs = 60000;
    if (effectiveMode === 'selectOption')    stepEntry.selectVal = data.fillValue || '';
    if (effectiveMode === 'type')           { stepEntry.typeText = state._pendingTypeText || ''; state._pendingTypeText = null; }
    if (effectiveMode === 'assert-value')   stepEntry.expectedValue = data.currentValue || '';
    if (effectiveMode === 'assert-checked') stepEntry.expectedChecked = data.currentChecked;
    if (effectiveMode === 'assert-count')   { stepEntry.expectedCount = state._pendingAssertCount ?? 0; state._pendingAssertCount = null; }
    steps.push(stepEntry);

    const logEntry = `[${stepNum}] ${modeIcon.substring(0, 18)} — ${preview.substring(0, 28)}`;
    try { await page.evaluate(({ n, log }) => { window.__recUpdatePanel && window.__recUpdatePanel(n, log); }, { n: stepNum, log: logEntry }); } catch (_) {}

    stepNum++; state.stepNumRef.n = stepNum;
    if (eventType !== 'fill' && eventType !== 'check' && eventType !== 'select') mode = 'click';
    await panelSetStatus(page, `[${stepNum - 1}] ${logEntry}`);

    // Phase 6c — auto-wait heuristic: after click, wait 500ms; if page is still loading insert implicit waitForLoadState
    if (effectiveMode === 'click' || effectiveMode === 'dblclick') {
      await new Promise(r => setTimeout(r, 500));
      const loading = await page.evaluate(() => document.readyState !== 'complete').catch(() => false);
      if (loading) {
        steps.push({ mode: 'wait', ms: 0, _autoWait: 'domcontentloaded', data: EMPTY_DATA(), best: null });
        console.log(`  [${String(stepNum).padStart(2)}] ⏳ auto-wait: page still loading — inserted waitForLoadState`);
        try { await page.evaluate(({ n, log }) => { window.__recUpdatePanel && window.__recUpdatePanel(n, log); }, { n: stepNum, log: `[${stepNum}] ⏳ auto-wait (page loading)` }); } catch (_) {}
        stepNum++; state.stepNumRef.n = stepNum;
      }
    }
  };

  function cleanup() {
    state.rl.removeListener('line', terminalHandler);
    state.cmdHandler = null;
    state.onCapture = null;
  }

  const terminalHandler = (line) => {
    if (state.blockTerminal) return;
    const raw = line.trim();
    const cmd = raw.toLowerCase();
    const waitMatch = cmd.match(/^wait\s+(\d+)$/);
    if (waitMatch) { state.cmdHandler && state.cmdHandler('wait:' + waitMatch[1]); return; }
    if (cmd === 'wait-for') { state.cmdHandler && state.cmdHandler('mode:wait-for'); return; }
    const numMap = { '1': 'click', '3': 'assert-visible', '4': 'assert-text', '5': 'assert-enabled' };
    const resolved = numMap[cmd] || cmd;
    if (['click', 'assert-visible', 'assert-text', 'assert-enabled'].includes(resolved)) {
      state.cmdHandler && state.cmdHandler('mode:' + resolved); return;
    }
    if (['done', 'cancel', 'pause', 'resume'].includes(resolved)) {
      state.cmdHandler && state.cmdHandler(resolved); return;
    }
  };
  state.rl.on('line', terminalHandler);

  return new Promise(resolve => {
    resolveRecord = (result) => { cleanup(); resolve(result); };
  });
}

module.exports = { doRecord };
