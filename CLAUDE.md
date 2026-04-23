# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

`recorder2.js` is a Playwright-based interactive E2E test recorder for `ikiq-stage.interviewkickstart.com`. It records user actions via a floating browser panel, validates locators live, replays/heals sessions, and generates runnable Playwright spec files. No test framework — it's a standalone Node.js CLI tool.

## Running

```bash
node recorder2.js https://ikiq-stage.interviewkickstart.com/resume-analysis

# With LLM:
OPENAI_API_KEY=sk-... node recorder2.js https://...
ANTHROPIC_API_KEY=sk-ant-... node recorder2.js https://...
```

Run the generated test:
```bash
npx playwright test generated-test.spec.js --headed
```

## Architecture

`recorder2.js` is the thin entry point (~400 lines). It launches the browser, wires page-level events (navigation, dialogs, file chooser), and drives the main session loop: **Record → Review → Build → Run → Replay**. All logic lives in `lib/`.

```
lib/state.js              — shared mutable singleton (cmdHandler, stepsRef, rl, etc.)
lib/panel-api.js          — Node→Browser bridge helpers (panelEval, panelSetMode, etc.)
lib/record.js             — doRecord() — recording orchestrator
lib/replay.js             — doReplay() — step-by-step replay orchestrator
lib/review.js             — doReview() — post-record dedup + slice-save UI
lib/execute.js            — executeStep() — one case per action mode
lib/codegen.js            — buildTest() — generates Playwright spec from steps
lib/autoheal.js           — autoHeal() — headless second-pass locator healer
lib/sessions.js           — list/load/save/delete sessions + showSaveAs
lib/locator/candidates.js — buildCandidates() — pure 12-strategy locator scoring
lib/locator/find.js       — findBestLocator() — validates candidates against live DOM
lib/locator/heal.js       — llmHealLocator() — LLM fallback when all 12 fail
lib/browser/inject.js     — injectCapture() — exposeBinding wrappers for context
lib/browser/panel-script.js — full browser IIFE (~1700 lines) injected into every page
lib/llm/index.js          — unified LLM layer: healLocator, explainError, suggestWait, batchHeal
lib/llm/config.js         — read/write .recorder-llm.json
lib/llm/openai.js         — OpenAI adapter (native fetch, no SDK)
lib/llm/anthropic.js      — Anthropic adapter (native fetch, no SDK)
lib/llm/ollama.js         — Ollama adapter (native fetch)
```

## Key Design Constraints

**Panel-first, terminal as fallback.** All user interaction happens through the injected browser panel (`lib/browser/panel-script.js`). The panel sends commands via `window.__recCmd(cmd)` which routes through `state.cmdHandler`. Terminal readline is a fallback only.

**No dead ends.** Every failure state must show at least one recovery button. There are 16 catalogued dead ends (see REQUIREMENTS.md). Adding a new failure path without a visible recovery option breaks the design contract.

**LLM as last resort.** The 12 deterministic locator strategies run first. LLM (`lib/llm/`) is only called when all 12 fail. Every LLM call has a 12s timeout; failures show `[Retry] [Skip LLM]` — never block silently.

**Shared mutable state via `lib/state.js`.** Modules mutate fields on the state singleton instead of using globals. `state.cmdHandler` is the active command handler — only one mode (record/replay/review/startup) owns it at a time.

**No npm SDK for LLM.** All three adapters (OpenAI, Anthropic, Ollama) use native `fetch` with no external dependencies.

## Session & File Layout

- `sessions/` — named sessions as JSON arrays (`{slug}.json`)
- `recording-steps.json` — default auto-save target
- `generated-test.spec.js` — output Playwright spec
- `.recorder-llm.json` — LLM config (gitignore this)

## Locator Priority Order

`buildCandidates()` scores 12 strategies: `data-testid` → `aria-label` → `role+name` → `placeholder` → visible text → `[name]` → `href` → `#id` → `data-*` → CSS class → relative XPath → `nth` fallback. Lower priority number = higher confidence. `findBestLocator()` runs each candidate against the live DOM to confirm uniqueness.

## LLM Configuration

Config stored in `.recorder-llm.json`. Env vars override: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `REC_LLM_PROVIDER`, `REC_LLM_MODEL`. Default models: OpenAI → `gpt-4o-mini`, Anthropic → `claude-haiku-4-5-20251001`, Ollama → local. Configure via the `⚙` badge in the panel UI — no terminal needed.
