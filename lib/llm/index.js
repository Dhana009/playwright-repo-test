// Unified LLM layer — multi-provider (OpenAI + Anthropic + Ollama).
// Entry points:
//   - healLocator(page, data)   — used by lib/locator/heal.js
//   - handleCmd(page, cmd)      — routes llm:* commands from the browser panel
//   - pushBadge(page)           — refresh badge state in the panel
//
// Every failure path communicates via panel helpers (`window.__recLLM*`) so
// the user always has a recovery option — no silent dead ends.

const state = require('../state');
const { getConfig, setConfig, getProviderInfo, KNOWN_MODELS, CONFIG_FILE } = require('./config');
const openai    = require('./openai');
const anthropic = require('./anthropic');
const ollama    = require('./ollama');
const lmstudio  = require('./lmstudio');
const { proposeLocatorFromIntent } = require('./intent');

function adapterFor(provider) {
  if (provider === 'anthropic') return anthropic;
  if (provider === 'ollama')    return ollama;
  if (provider === 'lmstudio')  return lmstudio;
  return openai;
}

function argsFor(cfg) {
  if (cfg.provider === 'ollama')   return { url: cfg.ollamaUrl,   model: cfg.model };
  if (cfg.provider === 'lmstudio') return { url: cfg.lmstudioUrl, model: cfg.model };
  return { key: cfg.keys?.[cfg.provider] || '', model: cfg.model };
}

// Rough cost estimate per 1M tokens — used only to display a running total.
const COST = {
  openai:    { in: 0.15, out: 0.60 },
  anthropic: { in: 0.80, out: 4.00 },
  ollama:    { in: 0,    out: 0    },
  lmstudio:  { in: 0,    out: 0    },
};

function estimateCost(provider, tokens) {
  const c = COST[provider] || { in: 0, out: 0 };
  return ((tokens.input * c.in) + (tokens.output * c.out)) / 1e6;
}

// ── Runtime form buffer (what the user typed into the config UI before Save) ──
let formBuffer = null;
function initBuffer() {
  const cfg = getConfig();
  formBuffer = {
    provider: cfg.provider,
    model:    cfg.model,
    keys:     { ...cfg.keys },
    ollamaUrl:cfg.ollamaUrl,
  };
  return formBuffer;
}

// ── Badge + panel plumbing ───────────────────────────────────────────────
async function pushBadge(page) {
  if (!page) return;
  try {
    const info = getProviderInfo();
    const cost = estimateCost(info.provider, state.llmTokens);
    // Retry up to ~1.5s if the panel hook isn't registered yet (startup race).
    for (let i = 0; i < 8; i++) {
      const applied = await page.evaluate(({ info, tokens, cost }) => {
        if (window.__recUpdateLLMBadge) { window.__recUpdateLLMBadge(info, tokens, cost); return true; }
        return false;
      }, { info, tokens: state.llmTokens, cost }).catch(() => false);
      if (applied) return;
      await new Promise(r => setTimeout(r, 200));
    }
  } catch (_) {}
}

async function pushConfigForm(page, extra = {}) {
  if (!page) return;
  const buf = formBuffer || initBuffer();
  const info = getProviderInfo({ ...getConfig(), ...buf, keys: buf.keys });
  const keyMasked = buf.keys?.[buf.provider]
    ? '●●●●' + String(buf.keys[buf.provider]).slice(-4)
    : '';
  const payload = {
    provider: buf.provider,
    model:    buf.model,
    ollamaUrl:buf.ollamaUrl,
    hasKey:   !!(buf.keys && buf.keys[buf.provider]),
    keyMasked,
    configPath: CONFIG_FILE,
    knownModels: KNOWN_MODELS[buf.provider] || [],
    ...extra,
  };
  await page.evaluate((p) => { if (window.__recShowLLMConfig) window.__recShowLLMConfig(p); }, payload).catch(() => {});
}

async function pushStatus(page, kind, text, recovery) {
  if (!page) return;
  await page.evaluate(({ kind, text, recovery }) => {
    if (window.__recLLMStatus) window.__recLLMStatus(kind, text, recovery || null);
  }, { kind, text, recovery }).catch(() => {});
}

// ── Main locator healing — replaces the old heal.js OpenAI-only call ────
async function healLocator(page, data) {
  const cfg = getConfig();
  if (!cfg.keys && cfg.provider !== 'ollama') return null;
  const adapter = adapterFor(cfg.provider);
  const { model } = cfg;
  const extra = argsFor(cfg);

  const domCtx = await page.evaluate((xpath) => {
    try {
      const el = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      return el?.parentElement?.outerHTML?.substring(0, 1500)
          || el?.outerHTML?.substring(0, 800) || null;
    } catch (_) { return null; }
  }, data.absoluteXPath || '').catch(() => null);
  if (!domCtx) return null;

  const prompt =
    `Return ONLY a valid Playwright locator expression (e.g. page.getByTestId('x') or page.locator('y')) that uniquely targets the element below. No explanation, no markdown.\n\n` +
    `Element: tag=${data.tag}, testid="${data.testid}", text="${(data.text || '').substring(0, 60)}", aria="${data.ariaLabel}", placeholder="${data.placeholder}"\n` +
    `DOM:\n${domCtx}`;

  const r = await adapter.complete({ prompt, model, maxTokens: 100, timeoutMs: 12000, ...extra });

  if (!r.ok) {
    console.log(`  🤖 LLM error (${cfg.provider}/${model}): ${r.error}`);
    await pushStatus(page, 'error',
      `⚠️ LLM error (${cfg.provider}): ${r.error.substring(0, 80)}`,
      ['retry', 'change-provider', 'configure', 'skip-llm']);
    return null;
  }

  // Usage tracking
  if (r.usage) {
    state.llmTokens.input  += r.usage.input  || 0;
    state.llmTokens.output += r.usage.output || 0;
    state.llmTokens.calls++;
    const cost = estimateCost(cfg.provider, state.llmTokens);
    console.log(`  🤖 LLM call #${state.llmTokens.calls} (${cfg.provider}/${model}): ${r.usage.input}in/${r.usage.output}out — total $${cost.toFixed(5)}`);
    await pushBadge(page);
  }

  const expr = (r.text || '').replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
  if (!expr.startsWith('page.')) return null;

  try {
    const F = state.AsyncFunction;
    const loc = await new F('page', `return ${expr}`)(page);
    const cnt = await loc.count();
    if (cnt > 0) {
      const finalExpr = cnt > 1 ? `${expr}.first()` : expr;
      console.log(`  🤖 LLM healed: ${finalExpr}`);
      return { p: 98, label: `llm-healed (${cfg.provider})`, expr: finalExpr, total: cnt, visCount: 0, enabled: false };
    }
  } catch (_) {}
  return null;
}

// ── Shared LLM call helper ────────────────────────────────────────────────
async function callLLM({ prompt, maxTokens = 300, timeoutMs = 12000 }) {
  const cfg = getConfig();
  const adapter = adapterFor(cfg.provider);
  const args = argsFor(cfg);
  const r = await adapter.complete({ prompt, model: cfg.model, maxTokens, timeoutMs, ...args });
  if (r.usage) {
    state.llmTokens.input  += r.usage.input  || 0;
    state.llmTokens.output += r.usage.output || 0;
    state.llmTokens.calls++;
  }
  return r;
}

// ── 6a — Explain step failure ──────────────────────────────────────────────
async function explainError(page, { stepMode, locatorExpr, errorMsg, pageTitle, pageUrl }) {
  const domCtx = await page.evaluate(() =>
    document.body?.innerText?.substring(0, 800) || ''
  ).catch(() => '');

  const prompt =
    `A Playwright test step failed. Explain briefly WHY it failed and suggest ONE concrete fix.\n\n` +
    `Step mode: ${stepMode}\n` +
    `Locator: ${locatorExpr || '(none)'}\n` +
    `Error: ${errorMsg}\n` +
    `Page URL: ${pageUrl}\n` +
    `Page title: ${pageTitle}\n` +
    `Page text (first 800 chars):\n${domCtx}\n\n` +
    `Respond in 2-3 sentences max. Be specific.`;

  const r = await callLLM({ prompt, maxTokens: 200 });
  if (!r.ok) return { ok: false, error: r.error };
  await pushBadge(page);
  return { ok: true, text: (r.text || '').trim() };
}

// ── 6b — Suggest wait strategy ────────────────────────────────────────────
async function suggestWait(page, { stepMode, locatorExpr, errorMsg, pageUrl }) {
  const prompt =
    `A Playwright step (mode: ${stepMode}, locator: ${locatorExpr || 'none'}) failed with: "${errorMsg}".\n` +
    `Page URL: ${pageUrl}\n\n` +
    `Suggest ONE Playwright wait strategy to insert BEFORE the failing step. ` +
    `Reply with ONLY a valid JS expression, one of:\n` +
    `- page.waitForLoadState('networkidle')\n` +
    `- page.waitForLoadState('domcontentloaded')\n` +
    `- page.waitForURL('**pattern**')\n` +
    `- page.waitForTimeout(N)\n` +
    `No explanation. Just the expression.`;

  const r = await callLLM({ prompt, maxTokens: 60 });
  if (!r.ok) return { ok: false, error: r.error };
  await pushBadge(page);
  const expr = (r.text || '').replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
  return { ok: true, expr };
}

// ── 6d — Batch re-heal ────────────────────────────────────────────────────
async function batchHeal(page, failedSteps) {
  const results = [];
  for (const { step, idx } of failedSteps) {
    await page.evaluate((n) => {
      if (window.__recSetStatus) window.__recSetStatus(`🤖 Batch heal — step ${n}...`);
    }, idx + 1).catch(() => {});
    const result = await healLocator(page, step.data);
    results.push({ idx, healed: result });
  }
  return results;
}

// ── Agentic intent: scoped DOM + a11y → step array ──────────────────────────
// The LLM is given the live HTML + accessibility tree of a user-scoped region
// plus a natural-language intent (potentially multi-step), and returns a JSON
// array of steps {action, locator, params}. No retries, no validation gates —
// the scope + live DOM is ground truth. If the LLM returns malformed output,
// the caller falls back to force-fix.
const SUPPORTED_ACTIONS = [
  'click','fill','upload','hover','dblclick','rightclick','press','scroll','focus',
  'wait-for-element','selectOption',
  'assert-visible','assert-hidden','assert-text','assert-enabled','assert-disabled',
  'assert-checked','assert-value','assert-count','assert-inviewport',
  'assert-empty','assert-focused','assert-editable',
];

function buildAgenticPrompt(userIntent, scopeHtml, a11yText) {
  return (
    `You are a Playwright test author. The user described what they want to happen in a specific region of a live web page. Emit the exact steps needed to accomplish their intent.\n\n` +
    `USER INTENT:\n${userIntent}\n\n` +
    `SCOPED REGION — live outerHTML of the element the user pointed at, plus up to 2 ancestors (this is ground truth):\n` +
    `${scopeHtml || '(empty)'}\n\n` +
    (a11yText ? `ACCESSIBILITY TREE FOR THIS REGION:\n${a11yText}\n\n` : '') +
    `Return ONLY a JSON array. No prose, no markdown fences. Each element is:\n` +
    `{ "action": <one of ${SUPPORTED_ACTIONS.join('|')}>, "locator": "<playwright expr starting with page.>", "params": { ... } }\n\n` +
    `Rules:\n` +
    `- The locator must start with "page." — e.g. page.getByRole('button',{name:'Submit'}) or page.getByTestId('x').\n` +
    `- Prefer getByRole / getByTestId / getByLabel / getByText over CSS selectors.\n` +
    `- Only reference attribute values that actually appear in the scoped region above.\n` +
    `- Include ALL steps the user described, in order. If they said "upload, then click, then wait" return three entries.\n` +
    `- For "upload" action, params must include { needsUserInput: "filePath" } — the user will supply the path.\n` +
    `- For "fill" action, if the user supplied a value (e.g. quoted), put it in params.fillVal. If not, params must include { needsUserInput: "fillVal" }.\n` +
    `- For "assert-text", put the expected text in params.text.\n` +
    `- For "press", put the key name in params.key.\n` +
    `- For "wait-for-element", optionally set params.timeoutMs (default 60000 is fine).\n` +
    `- For "selectOption", put the option value in params.selectVal.\n` +
    `- If an action needs nothing beyond a locator, params can be {}.\n` +
    `- Output JSON array only. No surrounding object, no explanation.`
  );
}

function parseStepsArray(raw) {
  if (!raw) return null;
  // Strip any code fences
  let cleaned = raw.replace(/```(?:json|javascript|js)?\s*/gi, '').replace(/```/g, '').trim();

  // Try: full doc is JSON already
  let arr = null;
  try { arr = JSON.parse(cleaned); } catch (_) {}

  // Try: find first top-level array in the text
  if (!Array.isArray(arr)) {
    const m = cleaned.match(/\[[\s\S]*\]/);
    if (m) { try { arr = JSON.parse(m[0]); } catch (_) {} }
  }

  // Try: object with a .steps array
  if (!Array.isArray(arr) && arr && typeof arr === 'object' && Array.isArray(arr.steps)) {
    arr = arr.steps;
  }

  // Last resort: object-wrapped response with a steps array found by substring
  if (!Array.isArray(arr)) {
    const m = cleaned.match(/"steps"\s*:\s*(\[[\s\S]*?\])/);
    if (m) { try { arr = JSON.parse(m[1]); } catch (_) {} }
  }

  if (!Array.isArray(arr) || arr.length === 0) return null;
  const out = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue;
    if (!SUPPORTED_ACTIONS.includes(s.action)) continue;
    if (s.action !== 'press' && !(typeof s.locator === 'string' && s.locator.startsWith('page.'))) continue;
    out.push({
      action: s.action,
      locator: s.locator || '',
      params:  (s.params && typeof s.params === 'object') ? s.params : {},
    });
  }
  return out.length ? out : null;
}

async function intentAgenticInterpret(page, { prompt, scopeHtml, a11yText }) {
  const cfg = getConfig();
  if (cfg.provider !== 'ollama' && !(cfg.keys && cfg.keys[cfg.provider])) {
    return { ok: false, fatal: true, error: 'LLM not configured — click ⚙ to add API key' };
  }
  const adapter = adapterFor(cfg.provider);
  const args = argsFor(cfg);

  // If no scope was picked, pull a whole-page snapshot so the LLM still has DOM to ground against.
  let effectiveScope = scopeHtml;
  let effectiveA11y  = a11yText;
  if (!effectiveScope || effectiveScope.length < 20) {
    try {
      const pageCtx = await page.evaluate(() => {
        const root = document.body || document.documentElement;
        return {
          html: (root.outerHTML || '').slice(0, 8192),
          title: document.title || '',
          url: location.href,
        };
      });
      effectiveScope = pageCtx.html;
      effectiveA11y  = effectiveA11y || `(no region picked — whole-page scope, url=${pageCtx.url}, title="${pageCtx.title}")`;
      console.log(`  🧠 Intent: no region picked, using whole-page scope (${effectiveScope.length} chars)`);
    } catch (e) {
      console.log(`  🧠 Intent: could not snapshot page — ${e.message}`);
    }
  }

  const promptText = buildAgenticPrompt(prompt, effectiveScope, effectiveA11y);
  console.log(`  🧠 Intent LLM call: ${cfg.provider}/${cfg.model}, scope=${(effectiveScope || '').length}c, a11y=${(effectiveA11y || '').length}c`);

  const r = await adapter.complete({
    prompt: promptText,
    maxTokens: 900,
    timeoutMs: 25000,
    ...args,
  });
  if (r.usage) {
    state.llmTokens.input  += r.usage.input  || 0;
    state.llmTokens.output += r.usage.output || 0;
    state.llmTokens.calls++;
  }
  if (!r.ok) {
    console.log(`  🧠 Intent LLM error: ${r.error}`);
    return { ok: false, error: `LLM error: ${r.error}` };
  }

  const raw = r.text || '';
  console.log(`  🧠 Intent LLM response (${raw.length} chars):\n${raw.substring(0, 600)}${raw.length > 600 ? '...' : ''}`);

  const steps = parseStepsArray(raw);
  if (!steps) {
    const snippet = raw.replace(/\s+/g, ' ').slice(0, 120);
    return { ok: false, error: `LLM returned unparseable output: "${snippet}"` };
  }
  return { ok: true, steps };
}

// ── Intent result handler (shared by submit + clarify paths) ─────────────────
async function _handleIntentResult(page, result, mode) {
  if (result.ok) {
    const lowConf = result.lowConfidence ? ' ⚠ low-confidence' : '';
    await page.evaluate(({ expr, attempts, mode, lowConf }) => {
      if (window.__recIntentResult) window.__recIntentResult({ ok: true, expr, attempts, mode, lowConf });
    }, { expr: result.expr, attempts: result.attempts, mode, lowConf }).catch(() => {});
  } else {
    if (result.fatal) {
      await pushStatus(page, 'error', `⚠️ ${result.error}`, ['configure']);
    } else {
      await pushStatus(page, 'error', `❌ ${result.error}`, ['intent-retry', 'manual-pick', 'skip-intent']);
    }
    await page.evaluate(() => {
      if (window.__recIntentResult) window.__recIntentResult({ ok: false });
    }).catch(() => {});
  }
}

// ── Panel command routing (llm:*) ─────────────────────────────────────────
async function handleCmd(page, cmd) {
  const rest = cmd.slice('llm:'.length);

  if (rest === 'show') {
    initBuffer();
    await pushConfigForm(page);
    return;
  }
  if (rest === 'hide' || rest === 'cancel') {
    formBuffer = null;
    await page.evaluate(() => { if (window.__recHideLLMConfig) window.__recHideLLMConfig(); }).catch(() => {});
    return;
  }

  if (rest.startsWith('set-provider:')) {
    const p = rest.slice('set-provider:'.length);
    if (!['openai', 'anthropic', 'ollama'].includes(p)) return;
    const buf = formBuffer || initBuffer();
    buf.provider = p;
    // When provider changes, default model if current one isn't in that provider's list
    const { DEFAULT_MODELS } = require('./config');
    const models = KNOWN_MODELS[p] || [];
    if (!models.includes(buf.model)) buf.model = DEFAULT_MODELS[p];
    await pushConfigForm(page);
    return;
  }
  if (rest.startsWith('set-model:')) {
    const buf = formBuffer || initBuffer();
    buf.model = decodeURIComponent(rest.slice('set-model:'.length));
    await pushConfigForm(page);
    return;
  }
  if (rest.startsWith('set-key:')) {
    const buf = formBuffer || initBuffer();
    const key = decodeURIComponent(rest.slice('set-key:'.length));
    buf.keys[buf.provider] = key;
    await pushConfigForm(page);
    return;
  }
  if (rest.startsWith('set-ollama-url:')) {
    const buf = formBuffer || initBuffer();
    buf.ollamaUrl = decodeURIComponent(rest.slice('set-ollama-url:'.length));
    await pushConfigForm(page);
    return;
  }
  if (rest === 'clear-key') {
    const buf = formBuffer || initBuffer();
    buf.keys[buf.provider] = '';
    await pushConfigForm(page);
    return;
  }

  if (rest === 'test') {
    const buf = formBuffer || initBuffer();
    await pushStatus(page, 'info', `⏳ Testing ${buf.provider} / ${buf.model}...`);
    const adapter = adapterFor(buf.provider);
    const args = buf.provider === 'ollama'    ? { url: buf.ollamaUrl,   model: buf.model }
               : buf.provider === 'lmstudio'  ? { url: buf.lmstudioUrl, model: buf.model }
               : { key: buf.keys[buf.provider] || '', model: buf.model };
    const r = await adapter.testConnection(args);
    if (r.ok) {
      await pushStatus(page, 'success', `✅ Connected — ${buf.provider} / ${buf.model} ready`);
      await page.evaluate((m) => { if (window.__recIntentCfgStatus) window.__recIntentCfgStatus('✅ ' + m, 'success'); }, `${buf.provider}/${buf.model} OK`).catch(() => {});
      if (r.models?.length && (buf.provider === 'ollama' || buf.provider === 'lmstudio')) {
        await pushConfigForm(page, { installedModels: r.models });
      }
    } else {
      await page.evaluate((e) => { if (window.__recIntentCfgStatus) window.__recIntentCfgStatus('❌ ' + e, 'error'); }, r.error).catch(() => {});
      await pushStatus(page, 'error',
        `⚠️ ${r.error}`,
        ['retry', 'change-provider', ...(buf.provider === 'ollama' ? ['change-url'] : ['change-key'])]);
    }
    return;
  }

  if (rest === 'list-models') {
    const buf = formBuffer || initBuffer();
    const adapter = adapterFor(buf.provider);
    const args = buf.provider === 'ollama'   ? { url: buf.ollamaUrl }
               : buf.provider === 'lmstudio' ? { url: buf.lmstudioUrl }
               : { key: buf.keys[buf.provider] || '' };
    const r = await adapter.listModels(args);
    if (r.ok) {
      await pushConfigForm(page, { installedModels: r.models || [] });
      // Also populate the overlay inline config dropdown
      await page.evaluate((m) => { if (window.__recIntentModelList) window.__recIntentModelList(m); }, r.models || []).catch(() => {});
      await pushStatus(page, 'success', `Found ${r.models?.length || 0} model${r.models?.length === 1 ? '' : 's'}`);
    } else {
      await pushStatus(page, 'error', `⚠️ Cannot list models: ${r.error}`,
        ['retry', 'change-provider', ...(buf.provider === 'ollama' ? ['change-url'] : ['change-key'])]);
    }
    return;
  }

  if (rest === 'save') {
    const buf = formBuffer || initBuffer();
    // Dead-end guard: if provider requires a key and it's missing, don't silently save
    if (buf.provider !== 'ollama' && !buf.keys[buf.provider]) {
      await pushStatus(page, 'error',
        `⚠️ ${buf.provider} needs an API key — paste it above first`,
        ['change-key', 'change-provider']);
      return;
    }
    const r = setConfig({
      provider: buf.provider,
      model:    buf.model,
      keys:     buf.keys,
      ollamaUrl:buf.ollamaUrl,
    });
    if (!r.ok) {
      await pushStatus(page, 'error', `⚠️ Cannot save config: ${r.error}`,
        ['retry']);
      return;
    }
    await pushStatus(page, 'success', `✅ Saved to .recorder-llm.json`);
    await pushBadge(page);
    formBuffer = null;
    setTimeout(() => {
      page.evaluate(() => { if (window.__recHideLLMConfig) window.__recHideLLMConfig(); }).catch(() => {});
    }, 1200);
    return;
  }

  // ── Intent-driven locator mode ───────────────────────────────────────────

  // Pending intent state for clarification round
  if (!state._intentPending) state._intentPending = null;

  if (rest.startsWith('intent:submit:')) {
    const payload = rest.slice('intent:submit:'.length);
    const VALID = ['click', 'fill', 'assert-visible', 'assert-text'];
    let mode = 'click';
    let intentRaw = payload;
    const firstColon = payload.indexOf(':');
    if (firstColon > 0) {
      const maybeMode = payload.slice(0, firstColon);
      if (VALID.includes(maybeMode)) {
        mode = maybeMode;
        intentRaw = payload.slice(firstColon + 1);
      }
    }
    const intent = decodeURIComponent(intentRaw).trim();
    if (!intent) return;

    state._intentPending = { intent, mode };

    const result = await proposeLocatorFromIntent(page, intent, null);
    await pushBadge(page);

    if (result.needsClarification) {
      // Overlay already showed the question via __recIntentAsk; wait for clarify command
      return;
    }

    await _handleIntentResult(page, result, mode);
    return;
  }

  // ── Agentic intent (v3) ─────────────────────────────────────────────────────
  // Payload: JSON { prompt, scopeHtml, a11yText }
  // The panel ships the outerHTML of the user-clicked region (+ 2 ancestors, trimmed
  // to 8KB) plus an a11y snapshot. LLM returns a JSON array of steps with
  // validated-against-the-scope locators. No retry loop: scope + live DOM is
  // ground truth. On malformed output, fall through to the existing force-fix UI.
  if (rest.startsWith('intent:inspect-submit:')) {
    let payload;
    try { payload = JSON.parse(decodeURIComponent(rest.slice('intent:inspect-submit:'.length))); }
    catch (_) {
      await pushStatus(page, 'error', '⚠️ Invalid intent payload');
      return;
    }
    const userPrompt = (payload.prompt || '').trim();
    if (!userPrompt) return;

    await page.evaluate(() => {
      if (window.__recIntentInlineStatus) window.__recIntentInlineStatus('🧠 LLM is reading the scoped DOM...');
    }).catch(() => {});

    const result = await intentAgenticInterpret(page, {
      prompt: userPrompt,
      scopeHtml: payload.scopeHtml || '',
      a11yText: payload.a11yText || '',
    });
    await pushBadge(page);

    if (!result.ok) {
      if (result.fatal) {
        await pushStatus(page, 'error', `⚠️ ${result.error}`, ['configure']);
      } else {
        await pushStatus(page, 'error', `❌ ${result.error}`);
      }
      await page.evaluate((err) => {
        if (window.__recIntentAgenticDone) window.__recIntentAgenticDone({ ok: false, error: err });
      }, result.error || 'unknown').catch(() => {});
      return;
    }

    // Stash steps for record.js to consume as it collects any user inputs.
    state._intentAgenticSteps = result.steps;
    state._intentAgenticIndex = 0;

    await page.evaluate((n) => {
      if (window.__recIntentAgenticDone) window.__recIntentAgenticDone({ ok: true, count: n });
    }, result.steps.length).catch(() => {});

    // Kick off sequential emission through record.js
    if (state.cmdHandler) state.cmdHandler('intent:agentic-next:');
    return;
  }

  // User clicked a clarification choice in the overlay
  if (rest.startsWith('intent:clarify:')) {
    const answer = decodeURIComponent(rest.slice('intent:clarify:'.length)).trim();
    const pending = state._intentPending;
    if (!pending) return;
    const { intent, mode } = pending;

    await page.evaluate((a) => {
      if (window.__recIntentLog) window.__recIntentLog(`💬 You chose: "${a}"`, 'info');
    }, answer).catch(() => {});

    const result = await proposeLocatorFromIntent(page, intent, answer);
    await pushBadge(page);

    if (result.needsClarification) {
      // Second ambiguity — surface recovery, don't loop forever
      await pushStatus(page, 'error', `Still ambiguous after clarification`, ['intent-retry', 'manual-pick', 'skip-intent']);
      return;
    }

    await _handleIntentResult(page, result, mode);
    return;
  }

  if (rest === 'intent:retry') {
    state._intentPending = null;
    await page.evaluate(() => {
      if (window.__recIntentOverlayReset) window.__recIntentOverlayReset();
      else {
        const row = document.getElementById('__rec_intent_row');
        if (row) row.style.display = 'flex';
        const inp = document.getElementById('__rec_intent_value');
        if (inp) { inp.select(); inp.focus(); }
        const resultRow = document.getElementById('__rec_intent_result');
        if (resultRow) resultRow.style.display = 'none';
        if (window.__recHideRecovery) window.__recHideRecovery();
      }
    }).catch(() => {});
    await pushStatus(page, 'info', '🧠 Rephrase your intent and try again');
    return;
  }

  if (rest === 'intent:cancel') {
    state._intentPending = null;
    await page.evaluate(() => {
      if (window.__recIntentOverlayClose) window.__recIntentOverlayClose();
      else if (window.__recHideIntentInput) window.__recHideIntentInput();
    }).catch(() => {});
    return;
  }

  // Overlay inline config: send current config to panel
  if (rest === 'get-config') {
    const cfg = getConfig();
    const buf = formBuffer || initBuffer();
    const keyMasked = buf.keys?.[buf.provider]
      ? '●●●●' + String(buf.keys[buf.provider]).slice(-4) : '';
    const url = buf.provider === 'lmstudio' ? (buf.lmstudioUrl || cfg.lmstudioUrl || '')
              : buf.provider === 'ollama'   ? (buf.ollamaUrl   || cfg.ollamaUrl   || '') : '';
    await page.evaluate((d) => {
      if (window.__recIntentConfigLoad) window.__recIntentConfigLoad(d);
    }, { provider: buf.provider, model: buf.model, keyMasked, url }).catch(() => {});
    return;
  }

  // Overlay inline config: save (provider/model/key/url in JSON payload)
  if (rest.startsWith('icr-save:')) {
    let payload;
    try { payload = JSON.parse(decodeURIComponent(rest.slice('icr-save:'.length))); } catch(_) { return; }
    const buf = formBuffer || initBuffer();
    buf.provider = payload.provider || buf.provider;
    buf.model    = payload.model    || buf.model;
    if (payload.key && payload.key && !payload.key.includes('●')) buf.keys[buf.provider] = payload.key;
    if (payload.url) {
      if (buf.provider === 'lmstudio') buf.lmstudioUrl = payload.url;
      else if (buf.provider === 'ollama') buf.ollamaUrl = payload.url;
    }
    formBuffer = buf;
    const r = setConfig(buf);
    await page.evaluate((msg) => {
      if (window.__recIntentCfgStatus) window.__recIntentCfgStatus(msg.text, msg.type);
    }, r.ok ? { text: '✅ Saved', type: 'success' } : { text: '❌ ' + r.error, type: 'error' }).catch(() => {});
    await pushBadge(page);
    return;
  }

  if (rest === 'reset') {
    // Wipe stored key for current provider only
    const buf = formBuffer || initBuffer();
    buf.keys[buf.provider] = '';
    const r = setConfig({ keys: buf.keys });
    if (!r.ok) {
      await pushStatus(page, 'error', `⚠️ Cannot clear: ${r.error}`, ['retry']);
      return;
    }
    await pushStatus(page, 'success', `✅ Key cleared for ${buf.provider}`);
    await pushConfigForm(page);
    await pushBadge(page);
    return;
  }
}

module.exports = {
  getConfig, setConfig, getProviderInfo,
  healLocator, explainError, suggestWait, batchHeal,
  proposeLocatorFromIntent,
  pushBadge, pushConfigForm, pushStatus,
  handleCmd, estimateCost,
};
