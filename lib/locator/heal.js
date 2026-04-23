// Thin shim — the actual multi-provider implementation lives in lib/llm.
// Kept as a module so existing callers (find.js) don't need to change imports.

const llm = require('../llm');

async function llmHealLocator(page, data) {
  return llm.healLocator(page, data);
}

module.exports = { llmHealLocator };
