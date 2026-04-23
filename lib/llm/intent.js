// Intent-driven locator generator — v2.
//
// Two-stage loop:
//   Stage 1 — Understand: LLM reads numbered outline, identifies which line(s)
//             match the intent, may ask a clarifying question if ambiguous.
//   Stage 2 — Locate: LLM writes a Playwright locator for the specific element,
//             up to MAX_LOCATE_RETRIES attempts with rich failure feedback.
//
// Hallucination guard: string literals in proposed locator are verified to
// appear in the outline before burning a Playwright round-trip.
//
// Guess fallback: if all retries fail, one final "best guess" call ensures
// we never return a dead end — result is marked low-confidence.
//
// Emits overlay events (window.__recIntentLog, window.__recIntentAsk)
// so the full-screen overlay can show a live activity stream.

const state = require('../state');
const { getConfig, isConfigured } = require('./config');
const { buildPageOutline, getOutlineLine } = require('./outline');
const { validateLocator } = require('./validate');

const MAX_LOCATE_RETRIES = 5;

// ── Adapter resolution ────────────────────────────────────────────────────────

function adapterFor(provider) {
  if (provider === 'anthropic') return require('./anthropic');
  if (provider === 'ollama')    return require('./ollama');
  if (provider === 'lmstudio')  return require('./lmstudio');
  return require('./openai');
}

function argsFor(cfg) {
  if (cfg.provider === 'ollama')   return { url: cfg.ollamaUrl,   model: cfg.model };
  if (cfg.provider === 'lmstudio') return { url: cfg.lmstudioUrl, model: cfg.model };
  return { key: cfg.keys?.[cfg.provider] || '', model: cfg.model };
}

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

// ── Overlay event emitters ────────────────────────────────────────────────────

async function overlayLog(page, msg, type = 'info') {
  try {
    await page.evaluate(({ m, t }) => {
      if (window.__recIntentLog) window.__recIntentLog(m, t);
    }, { m: msg, t: type });
  } catch (_) {}
}

async function overlayAsk(page, question, choices) {
  try {
    await page.evaluate(({ q, c }) => {
      if (window.__recIntentAsk) window.__recIntentAsk(q, c);
    }, { q: question, c: choices });
  } catch (_) {}
}

async function pushBadgeCost(page, cost) {
  try {
    await page.evaluate((c) => {
      if (window.__recPushBadge) window.__recPushBadge(`🧠 $${c.toFixed(5)}`);
      if (window.__recIntentCost) window.__recIntentCost(c);
    }, cost);
  } catch (_) {}
}

// ── LLM call wrapper with token tracking ─────────────────────────────────────

async function llmCall(adapter, args, prompt, maxTokens, cfg) {
  const budget = cfg.maxSpendUSD || 0.50;
  const currentCost = estimateCost(cfg.provider, state.llmTokens);
  if (currentCost > budget) {
    return { ok: false, error: `LLM budget limit reached ($${currentCost.toFixed(4)})`, budgetExceeded: true };
  }

  const r = await adapter.complete({
    prompt,
    maxTokens,
    timeoutMs: 20000,
    ...args,
  });

  if (r.usage) {
    state.llmTokens.input  += r.usage.input  || 0;
    state.llmTokens.output += r.usage.output || 0;
    state.llmTokens.calls++;
  }

  return r;
}

// ── Hallucination guard ───────────────────────────────────────────────────────
// Extract quoted string literals from a locator expression and verify
// each one appears somewhere in the outline. Catches made-up testids/labels.

function hallucinationCheck(expr, outline) {
  if (!outline) return null;
  const outlineLower = outline.toLowerCase();
  const literals = [];
  const re = /['"]([^'"]{2,})['"]/g;
  let m;
  while ((m = re.exec(expr)) !== null) literals.push(m[1]);
  for (const lit of literals) {
    if (!outlineLower.includes(lit.toLowerCase())) {
      return `"${lit}" is not on this page — you invented it`;
    }
  }
  return null;
}

// ── Stage 1: Understand ───────────────────────────────────────────────────────

function buildStage1Prompt(intent, outline) {
  return (
    `You are analyzing a web page outline to find ONE element that matches a user's intent.\n` +
    `Output ONLY valid JSON. No prose, no markdown, no explanation.\n\n` +
    `USER INTENT: ${intent}\n\n` +
    `NUMBERED PAGE OUTLINE:\n${outline || '(not available)'}\n\n` +
    `Task: Identify which outline line best matches the user's intent.\n` +
    `Return JSON:\n` +
    `{ "match": <line number or null>, "confidence": <0-100>, "ambiguous": <true/false>, ` +
    `"question": "<clarifying question if ambiguous, else null>", ` +
    `"choices": ["<option A>", "<option B>"] or null, ` +
    `"snippet": "<the matched line text, verbatim>" }\n\n` +
    `Rules:\n` +
    `- If you clearly identify one match: set match=<lineNum>, confidence>=80, ambiguous=false\n` +
    `- If multiple elements could match: set ambiguous=true, write a short question and 2-3 choices\n` +
    `- If nothing matches: set match=null, confidence=0\n` +
    `- Only reference line numbers that exist in the outline above`
  );
}

async function runStage1(adapter, args, intent, outline, cfg) {
  const prompt = buildStage1Prompt(intent, outline);
  const r = await llmCall(adapter, args, prompt, 200, cfg);
  if (!r.ok) return { ok: false, error: r.error, budgetExceeded: r.budgetExceeded };

  // Parse JSON from response
  let parsed;
  try {
    const cleaned = (r.text || '').replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
    // Extract first JSON object in case LLM added prose
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);
  } catch (_) {
    // Stage 1 failed to return valid JSON — skip straight to Stage 2 with full outline
    return { ok: true, match: null, confidence: 0, ambiguous: false, snippet: null, parseError: true };
  }

  return {
    ok: true,
    match:      parsed.match      || null,
    confidence: parsed.confidence || 0,
    ambiguous:  !!parsed.ambiguous,
    question:   parsed.question   || null,
    choices:    parsed.choices    || null,
    snippet:    parsed.snippet    || null,
  };
}

// ── Stage 2: Locate ───────────────────────────────────────────────────────────

const STRATEGY_HINTS = [
  '',
  'Try getByRole or getByLabel.',
  'Try getByTestId if any testid exists.',
  'Try getByText with the exact visible text.',
  'Try a CSS selector or page.locator().',
  'Last resort: use nth() or a more specific CSS path.',
];

function buildStage2Prompt(intent, elementSnippet, outline, previousAttempts, attempt) {
  const focusedContext = elementSnippet
    ? `TARGET ELEMENT (from page outline):\n${elementSnippet}\n\n`
    : `PAGE OUTLINE (find the element for this intent):\n${outline || '(not available)'}\n\n`;

  const prevLines = previousAttempts.length
    ? 'PREVIOUSLY TRIED (do NOT repeat — all failed):\n' +
      previousAttempts.map(a => `- ${a.expr}  → ${a.reason}`).join('\n') + '\n\n'
    : '';

  const strategyHint = STRATEGY_HINTS[attempt - 1] ? `HINT: ${STRATEGY_HINTS[attempt - 1]}\n\n` : '';

  return (
    `You generate ONE Playwright locator. Output: a single line starting with \`page.\`, no prose, no markdown.\n\n` +
    `USER INTENT: ${intent}\n\n` +
    focusedContext +
    prevLines +
    strategyHint +
    `Rules:\n` +
    `- Output exactly one line: page.getByRole(...) or page.locator(...)\n` +
    `- Must match EXACTLY 1 VISIBLE element on the current page\n` +
    `- Only use attribute values that appear in the TARGET ELEMENT above\n` +
    `- Prefer getByRole / getByTestId / getByLabel / getByText over CSS paths`
  );
}

function buildGuessPrompt(intent, outline, previousAttempts) {
  const tried = previousAttempts.map(a => `- ${a.expr}  → ${a.reason}`).join('\n');
  return (
    `You tried ${previousAttempts.length} locators and all failed. You must still produce a best guess.\n` +
    `Output ONE line starting with \`page.\` — your best guess, even if uncertain.\n\n` +
    `USER INTENT: ${intent}\n\n` +
    `PAGE OUTLINE:\n${outline || '(not available)'}\n\n` +
    `FAILED ATTEMPTS:\n${tried}\n\n` +
    `Pick the single closest match from the outline. One line only.`
  );
}

// ── Main exported function ────────────────────────────────────────────────────

async function proposeLocatorFromIntent(page, intent, clarificationAnswer) {
  const cfg = getConfig();
  if (!isConfigured(cfg)) {
    return { ok: false, error: 'LLM not configured — click ⚙ to add API key', fatal: true };
  }

  const adapter = adapterFor(cfg.provider);
  const args    = argsFor(cfg);

  let outline;
  try {
    outline = await buildPageOutline(page);
  } catch (_) { outline = ''; }

  const effectiveIntent = clarificationAnswer
    ? `${intent} — specifically: ${clarificationAnswer}`
    : intent;

  // ── Stage 1: Understand ────────────────────────────────────────────────────
  await overlayLog(page, `🔍 Stage 1: understanding "${effectiveIntent.substring(0, 50)}..."`, 'info');

  const s1 = await runStage1(adapter, args, effectiveIntent, outline, cfg);
  const newCostAfterS1 = estimateCost(cfg.provider, state.llmTokens);
  await pushBadgeCost(page, newCostAfterS1);

  if (!s1.ok) {
    if (s1.budgetExceeded) return { ok: false, error: s1.error };
    // Stage 1 LLM error — skip to Stage 2 with no focused element
    await overlayLog(page, `⚠️ Stage 1 error (${s1.error}) — proceeding with full outline`, 'warn');
  }

  if (s1.ok && s1.ambiguous && !clarificationAnswer) {
    // LLM wants to ask the user something
    const question = s1.question || 'Which element did you mean?';
    const choices  = s1.choices  || [];
    await overlayLog(page, `❓ ${question}`, 'question');
    await overlayAsk(page, question, choices);
    // Signal to the caller that we need a clarification answer before continuing
    return { ok: false, needsClarification: true, question, choices, intent };
  }

  const elementSnippet = s1.ok && s1.match ? getOutlineLine(outline, s1.match) : null;
  if (elementSnippet) {
    await overlayLog(page, `🎯 Stage 2: locating → ${elementSnippet.substring(0, 60)}`, 'info');
  } else {
    await overlayLog(page, `🎯 Stage 2: writing locator (no specific match — using full outline)`, 'info');
  }

  // ── Stage 2: Locate ────────────────────────────────────────────────────────
  const previousAttempts = [];

  for (let attempt = 1; attempt <= MAX_LOCATE_RETRIES; attempt++) {
    const prompt = buildStage2Prompt(effectiveIntent, elementSnippet, outline, previousAttempts, attempt);

    const r = await llmCall(adapter, args, prompt, 100, cfg);
    const newCost = estimateCost(cfg.provider, state.llmTokens);
    await pushBadgeCost(page, newCost);

    if (!r.ok) {
      await overlayLog(page, `  attempt ${attempt}: LLM error — ${r.error}`, 'error');
      if (r.budgetExceeded) return { ok: false, error: r.error };
      previousAttempts.push({ expr: '(error)', reason: r.error });
      continue;
    }

    const expr = (r.text || '').replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
    if (!expr.startsWith('page.')) {
      await overlayLog(page, `  attempt ${attempt}: bad output "${expr.substring(0, 40)}"`, 'warn');
      previousAttempts.push({ expr: expr || '(empty)', reason: 'not a valid page. expression' });
      continue;
    }

    // Hallucination guard
    const hallucination = hallucinationCheck(expr, outline);
    if (hallucination) {
      await overlayLog(page, `  attempt ${attempt}: ${expr.substring(0, 50)} → hallucinated (${hallucination})`, 'warn');
      previousAttempts.push({ expr, reason: hallucination });
      continue;
    }

    await overlayLog(page, `  attempt ${attempt}: ${expr.substring(0, 60)}`, 'info');

    const validation = await validateLocator(page, expr);
    if (!validation.ok) {
      await overlayLog(page, `    → eval error: ${validation.error}`, 'error');
      previousAttempts.push({ expr, reason: `eval error: ${validation.error}` });
      continue;
    }

    if (validation.count === 1 && validation.visible) {
      await overlayLog(page, `    → ✅ unique + visible`, 'success');
      console.log(`  🧠 Intent resolved: ${expr}`);
      return { ok: true, expr, count: 1, label: `intent (${cfg.provider})`, attempts: attempt };
    }

    let reason;
    if (validation.count === 0) {
      reason = 'matched 0 elements — selector found nothing';
    } else if (validation.count === 1 && !validation.visible) {
      reason = 'matched 1 but hidden — find a visible element';
    } else {
      // Sample what the ambiguous elements are
      let samples = '';
      try {
        samples = await page.evaluate((e) => {
          const F = (new Function('page', 'return 0')).constructor;
          // We can't eval here — just note the count
          return '';
        }, expr);
      } catch (_) {}
      reason = `matched ${validation.count} elements (need exactly 1)${samples}`;
    }
    await overlayLog(page, `    → ❌ ${reason}`, 'error');
    previousAttempts.push({ expr, reason });
  }

  // ── Guess fallback ─────────────────────────────────────────────────────────
  await overlayLog(page, `⚠️ All ${MAX_LOCATE_RETRIES} attempts failed — making best guess...`, 'warn');

  const guessPrompt = buildGuessPrompt(effectiveIntent, outline, previousAttempts);
  const gr = await llmCall(adapter, args, guessPrompt, 100, cfg);
  const finalCost = estimateCost(cfg.provider, state.llmTokens);
  await pushBadgeCost(page, finalCost);

  if (gr.ok) {
    const guessExpr = (gr.text || '').replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
    if (guessExpr.startsWith('page.')) {
      await overlayLog(page, `  guess: ${guessExpr.substring(0, 60)} (⚠ low-confidence)`, 'warn');
      return { ok: true, expr: guessExpr, count: -1, label: `intent-guess (${cfg.provider})`, lowConfidence: true, attempts: MAX_LOCATE_RETRIES + 1 };
    }
  }

  return { ok: false, error: `Could not find locator after ${MAX_LOCATE_RETRIES} attempts` };
}

module.exports = { proposeLocatorFromIntent };
