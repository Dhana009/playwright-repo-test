// Node-side injector.
// Registers context-level exposeBindings (so they're available in new tabs + iframes)
// and adds the browser-side panel script via addInitScript.

const state = require('../state');
const { normalizeFilePath } = require('../util');
const { panelScript } = require('./panel-script');
const llm = require('../llm');

async function injectCapture(context, onCapture) {
  await context.exposeBinding('__recClick', (src, d) =>
    onCapture({ ...d, _event: 'click', _frameUrl: src.frame.url() }));
  await context.exposeBinding('__recFill', (src, d) =>
    onCapture({ ...d, _event: 'fill', _frameUrl: src.frame.url(), fillVal: d.fillValue }));
  await context.exposeBinding('__recCheck', (src, d) =>
    onCapture({ ...d, _event: 'check', _frameUrl: src.frame.url() }));
  await context.exposeBinding('__recSelect', (src, d) =>
    onCapture({ ...d, _event: 'select', _frameUrl: src.frame.url() }));
  await context.exposeBinding('__recCmd', async (src, cmd) => {
    // Global pre-handler: llm:* commands are routed to the LLM module so they
    // work regardless of whether the active mode is record/replay/review/startup.
    if (typeof cmd === 'string' && cmd.startsWith('llm:')) {
      try { await llm.handleCmd(src.page, cmd); } catch (e) {
        console.error('  ⚠️  LLM cmd error:', e.message);
      }
      return;
    }
    if (process.env.REC_DEBUG) console.log(`  [cmd] ${cmd}`);
    if (state.cmdHandler) {
      state.cmdHandler(cmd);
    } else {
      // Buffer commands that arrive before the active mode installs its handler.
      // The state setter drains this buffer synchronously when cmdHandler is assigned.
      state._pendingCmds.push(cmd);
    }
  });
  await context.exposeBinding('__recFilePath', (_s, raw) => {
    const p = normalizeFilePath(raw);
    if (state.filePathResolve) { state.filePathResolve(p); state.filePathResolve = null; }
  });

  await context.addInitScript(panelScript);
}

module.exports = { injectCapture };
