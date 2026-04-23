// Locator finder — tries every candidate from candidates.js against the live page.
// On force=true, falls back to .first() on any match, then absolute XPath, then LLM.

const state = require('../state');
const { buildCandidates } = require('./candidates');
const { llmHealLocator } = require('./heal');
const { panelSetStatus } = require('../panel-api');
const { isConfigured } = require('../llm/config');

async function findBestLocator(page, data, force = false) {
  const candidates = buildCandidates(data);
  const valid = [];

  for (const c of candidates) {
    try {
      const F = state.AsyncFunction;
      const loc = await new F('page', `return ${c.expr}`)(page);
      const total = await loc.count();
      if (total === 0) continue;
      const visLoc   = loc.filter({ visible: true });
      const visCount = await visLoc.count();
      if (visCount === 1) {
        const enabled = await visLoc.isEnabled().catch(() => false);
        valid.push({ ...c, expr: `${c.expr}.filter({ visible: true })`, total, visCount, enabled });
      } else if (visCount > 1) {
        const firstLoc  = visLoc.first();
        const isEnabled = await firstLoc.isEnabled().catch(() => false);
        const tag = (await firstLoc.evaluate(el => el.tagName).catch(() => '')).toLowerCase();
        if (force || ['div','p','span','h1','h2','h3','h4','label','td','th','li','dt','dd'].includes(tag)) {
          valid.push({ ...c, expr: `${c.expr}.filter({ visible: true }).first()`, total, visCount: 1, enabled: isEnabled, usedFirst: true });
        }
      }
    } catch (_) {}
  }

  if (valid.length > 0) return valid.sort((a, b) => a.p - b.p)[0];
  if (!force) return null;

  // Force pass 2: any element, .first()
  for (const c of candidates) {
    try {
      const F = state.AsyncFunction;
      const loc = await new F('page', `return ${c.expr}`)(page);
      const cnt = await loc.count();
      if (cnt === 0) continue;
      const suffix  = cnt > 1 ? '.first()' : '';
      const enabled = await (cnt > 1 ? loc.first() : loc).isEnabled().catch(() => false);
      valid.push({ ...c, expr: `${c.expr}${suffix}`, total: cnt, visCount: 0, enabled, forced: true, label: `${c.label}[forced]` });
      break;
    } catch (_) {}
  }

  // Force pass 3: absolute XPath
  if (valid.length === 0 && data?.absoluteXPath) {
    const expr = `page.locator('xpath=${data.absoluteXPath}')`;
    try {
      const F = state.AsyncFunction;
      const loc = await new F('page', `return ${expr}`)(page);
      const cnt = await loc.count();
      if (cnt > 0) {
        valid.push({ p: 99, label: 'forced-absoluteXPath', expr: `${expr}${cnt > 1 ? '.first()' : ''}`, total: cnt, visCount: 0, enabled: false, forced: true });
      }
    } catch (_) {}
  }

  // LLM fallback — only when all deterministic strategies failed
  if (valid.length === 0 && force && isConfigured()) {
    await panelSetStatus(page, '🤖 All strategies failed — invoking LLM fallback...');
    const llmResult = await llmHealLocator(page, data);
    if (llmResult) return llmResult;
  }

  return valid.sort((a, b) => a.p - b.p)[0] || null;
}

module.exports = { findBestLocator };
