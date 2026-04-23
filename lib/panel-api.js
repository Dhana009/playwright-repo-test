// Node → Browser bridges.
// All window.__rec* functions defined in the browser panel are reached through here.

async function panelEval(page, fn, ...args) {
  try { await page.evaluate(fn, ...args); } catch (_) {}
}

async function panelSetMode(page, mode) {
  await panelEval(page, (m) => { if (window.__recSetMode) window.__recSetMode(m); }, mode);
}

async function panelSetStep(page, info) {
  await panelEval(page, (i) => { if (window.__recSetReplayStep) window.__recSetReplayStep(i); }, info);
}

async function panelSetStatus(page, text) {
  await panelEval(page, (t) => { if (window.__recSetStatus) window.__recSetStatus(t); }, text);
}

async function panelShowFileChooser(page, show, hint = '') {
  await panelEval(page,
    ({ show, hint }) => { if (window.__recShowFileChooser) window.__recShowFileChooser(show, hint); },
    { show, hint });
}

// choices: array of string keys (from RECOVERY_MAP) or {cmd, label, cls} objects.
// Renders the recovery bar below the status bar so the user always has a way forward.
async function panelShowRecovery(page, choices) {
  await panelEval(page,
    (c) => { if (window.__recShowRecovery) window.__recShowRecovery(c); },
    choices);
}

async function panelHideRecovery(page) {
  await panelEval(page, () => { if (window.__recHideRecovery) window.__recHideRecovery(); });
}

module.exports = {
  panelEval,
  panelSetMode,
  panelSetStep,
  panelSetStatus,
  panelShowFileChooser,
  panelShowRecovery,
  panelHideRecovery,
};
