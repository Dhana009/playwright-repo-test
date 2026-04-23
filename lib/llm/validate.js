// Validates a Playwright locator expression string against the live DOM.
// Returns { ok: true, count, expr } on success or { ok: false, error } on failure.

const state = require('../state');

async function validateLocator(page, expr) {
  if (!expr || !expr.startsWith('page.')) return { ok: false, error: 'not a page. expression' };
  // Strip markdown fences if LLM wrapped output
  const clean = expr.replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
  if (!clean.startsWith('page.')) return { ok: false, error: 'not a page. expression after cleanup' };
  try {
    const F = state.AsyncFunction;
    const loc = await new F('page', `return ${clean}`)(page);
    const count = await loc.count();
    let visible = null;
    if (count === 1) {
      try { visible = await loc.first().isVisible(); } catch (_) { visible = false; }
    }
    return { ok: true, count, visible, expr: clean };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { validateLocator };
