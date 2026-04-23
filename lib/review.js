// Review phase — dedupe automatic artifacts, then let user mark-to-remove via panel.

const state = require('./state');
const { panelEval } = require('./panel-api');
const { showSaveAs } = require('./sessions');

async function doReview(steps, page) {
  // Deduplicate (same heuristic as before).
  const deduped = [];
  for (let i = 0; i < steps.length; i++) {
    const cur = steps[i], next = steps[i + 1];
    if (cur.mode === 'wait') { deduped.push(cur); continue; }
    if (cur.mode === 'fill' && (cur.data?.id === '__rec_file_input' || cur.data?.placeholder === '/Users/you/Downloads/file.pdf')) continue;
    if (cur.mode === 'fill' && (cur.fillVal || '').startsWith('C:\\fakepath\\')) continue;
    const sameEl = next && cur.data?.absoluteXPath && cur.data.absoluteXPath === next.data?.absoluteXPath;
    if (cur.mode === 'click' && sameEl && (next.mode === 'fill' || next.data?._event === 'fill')) continue;
    if (cur.mode === 'click' && sameEl && next.mode === 'click') continue;
    deduped.push(cur);
  }
  if (deduped.length < steps.length) console.log(`\n  Auto-removed ${steps.length - deduped.length} redundant step(s)`);

  let current = [...deduped];

  const serialize = (arr) => arr.map(s => ({
    mode: s.mode, fillVal: s.fillVal || '', checked: !!s.checked, ms: s.ms || 0,
    best: s.best ? { expr: s.best.expr } : null,
    data: { tag: s.data?.tag || '?', text: s.data?.text || '', placeholder: s.data?.placeholder || '' },
  }));

  await panelEval(page, (ss) => { if (window.__recShowReview) window.__recShowReview(ss); }, serialize(current));

  console.log('\n════════════════════════════════════════════════════════');
  console.log('  REVIEW — use the browser panel to mark steps for removal');
  current.forEach((s, i) => {
    if (s.mode === 'wait') { console.log(`  [${String(i + 1).padStart(2)}] ⏱  wait ${s.ms}ms`); return; }
    const p = (s.data?.text || s.data?.placeholder || `<${s.data?.tag || '?'}>`).substring(0, 40).replace(/\n/g, ' ');
    const ml = s.mode === 'fill' ? `fill("${s.fillVal}")` : s.mode === 'check' ? `${s.checked ? 'check' : 'uncheck'}` : s.mode;
    console.log(`  [${String(i + 1).padStart(2)}] ${s.best ? '✅' : '⚠️ '} ${ml.padEnd(22)} ${p}`);
  });
  console.log('════════════════════════════════════════════════════════\n');

  let _reviewResolve = null;
  const waitForReviewCmd = () => new Promise(resolve => { _reviewResolve = resolve; });
  const sendReviewCmd    = (cmd) => { if (_reviewResolve) { const r = _reviewResolve; _reviewResolve = null; r(cmd); } };
  state.cmdHandler = sendReviewCmd;

  while (true) {
    const cmd = await waitForReviewCmd();

    if (cmd === 'review:confirm') break;

    if (cmd.startsWith('review:save-selected:')) {
      const indices = cmd.slice('review:save-selected:'.length)
        .split(',').map(n => parseInt(n)).filter(n => !isNaN(n) && n >= 0 && n < current.length);
      if (indices.length > 0) {
        const selected = indices.map(i => current[i]);
        state.cmdHandler = null;
        await showSaveAs(selected, page);
        state.cmdHandler = sendReviewCmd;
      }
      continue;
    }

    if (cmd.startsWith('review:remove:')) {
      const indices = cmd.slice('review:remove:'.length)
        .split(',').map(n => parseInt(n)).filter(n => !isNaN(n) && n >= 0 && n < current.length);
      if (indices.length > 0) {
        const rem = new Set(indices);
        current = current.filter((_, i) => !rem.has(i));
        console.log(`  Removed ${indices.length} step(s). ${current.length} remaining.`);
        await panelEval(page, (ss) => { if (window.__recShowReview) window.__recShowReview(ss); }, serialize(current));
      }
      state.cmdHandler = sendReviewCmd;
      continue;
    }
  }

  state.cmdHandler = null;
  await panelEval(page, () => { if (window.__recShowReview) window.__recShowReview(false); });
  return current;
}

module.exports = { doReview };
