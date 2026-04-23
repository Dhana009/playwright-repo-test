# recorder2.js — Requirements & Feature Reference

**Product:** recorder2.js — Playwright Interactive Recorder  
**Owner:** QA Engineering, Interview Kickstart  
**Target site:** ikiq-stage.interviewkickstart.com  
**Version:** v12 (modular, 16-module architecture)  
**Last updated:** 2026-04-17

---

## Problem Statement

Writing Playwright E2E tests by hand is slow. Locators break frequently as the frontend changes (React + MUI). Re-recording from scratch every time one locator breaks wastes hours. We need a smarter tool that records once, validates locators live, heals when they break, and is controlled entirely from the browser panel — never the terminal.

---

## Core Vision

1. **Record once** — click through the app naturally; every action is captured
2. **Validate immediately** — locators verified at click time while the page is in the right state
3. **Replay step-by-step** — debug interactively, skip bad steps, fix manually, reorder
4. **Auto-heal** — when locators break, try every strategy (testid → aria → role → text → XPath → LLM)
5. **LLM as last resort** — explain failures, suggest waits, batch-heal broken sessions; never block without it
6. **Generate clean test** — output a ready-to-run Playwright spec
7. **Never re-record** — one saved session is enough; heal it, don't throw it away
8. **No dead ends** — every failure state shows at least one recovery button

---

## Architecture

```
recorder2.js                    — entry (~390 lines): launch, events, session loop
lib/state.js                    — shared mutable state
lib/util.js                     — esc, normalizeFilePath, EMPTY_DATA, slugify
lib/panel-api.js                — Node→Browser bridges
lib/execute.js                  — executeStep — one case per mode
lib/record.js                   — doRecord — recording orchestrator
lib/replay.js                   — doReplay — replay orchestrator
lib/review.js                   — doReview — post-record review + slice-save
lib/codegen.js                  — buildTest — generates Playwright test file
lib/autoheal.js                 — autoHeal — headless second-pass locator healer
lib/sessions.js                 — list/load/save/delete + showSaveAs
lib/locator/candidates.js       — buildCandidates — pure locator scoring (12 strategies)
lib/locator/find.js             — findBestLocator — validates candidates against live DOM
lib/locator/heal.js             — llmHealLocator — LLM fallback heal
lib/browser/inject.js           — injectCapture — exposeBinding wrappers
lib/browser/panel-script.js     — full browser IIFE (~1700 lines)
lib/llm/index.js                — unified LLM layer (OpenAI / Anthropic / Ollama)
lib/llm/config.js               — read/write .recorder-llm.json
lib/llm/openai.js               — OpenAI adapter (native fetch, no SDK)
lib/llm/anthropic.js            — Anthropic adapter (native fetch, no SDK)
lib/llm/ollama.js               — Ollama adapter (native fetch)
```

---

## Recording — Actions

| Button | Mode | Generated Playwright |
|--------|------|----------------------|
| Click (default) | `click` | `await loc.click({timeout})` |
| Hover | `hover` | `await loc.hover({timeout})` |
| Double Click | `dblclick` | `await loc.dblclick({timeout})` |
| Right Click | `rightclick` | `await loc.click({button:'right',timeout})` |
| Scroll To | `scroll` | `await loc.scrollIntoViewIfNeeded({timeout})` |
| Focus | `focus` | `await loc.focus({timeout})` |
| ↔ Drag | `drag` | `await source.dragTo(target,{timeout})` — two-click: source then target |
| ⌨ Type Text | `type` | `await loc.pressSequentially(text,{delay:50,timeout})` — enter text, then click target |
| ⌨ Press Key | `press` | `await page.keyboard.press(key)` — inline key input, no click needed |
| fill (auto) | `fill` | `await loc.fill(value,{timeout})` — captured from input change events |
| check/uncheck (auto) | `check` | `await loc.check()` / `await loc.uncheck()` |
| select (auto) | `selectOption` | `await loc.selectOption(value,{timeout})` — auto-detected from `<select>` change |
| upload (auto) | `upload` | `await loc.setInputFiles(path)` — panel file chooser, 30s timeout then auto-skip |

### Wait Controls (recording)
| Button | Mode | Generated Playwright |
|--------|------|----------------------|
| ⏱ 1s / 3s / 10s / custom | `wait` | `await page.waitForTimeout(ms)` |
| ⏳ Wait For Element | `wait-for-element` | `await expect(loc).toBeVisible({timeout:60s})` |
| ⏳ Wait For Text | `wait-for-text` | `await expect(page.locator('body')).toContainText(text)` |
| ⏳ Wait For URL | `wait-for-url` | `await page.waitForURL(pattern)` |
| Auto-wait (Phase 6c) | `wait` + `_autoWait` | `await page.waitForLoadState('domcontentloaded')` — auto-inserted after click if page still loading after 500ms |

---

## Recording — Assertions

| Button | Mode | Captured value | Generated Playwright |
|--------|------|----------------|----------------------|
| Assert Visible | `assert-visible` | — | `await expect(loc).toBeVisible()` |
| Assert Text | `assert-text` | element text | `await expect(loc).toContainText(text)` |
| Assert Enabled | `assert-enabled` | — | `await expect(loc).toBeEnabled()` |
| Assert Hidden | `assert-hidden` | — | `await expect(loc).toBeHidden()` |
| Assert Value | `assert-value` | `element.value` | `await expect(loc).toHaveValue(val)` |
| Assert Checked | `assert-checked` | `element.checked` | `await expect(loc).toBeChecked()` or `.not.toBeChecked()` |
| Assert Disabled | `assert-disabled` | — | `await expect(loc).toBeDisabled()` |
| Assert Editable | `assert-editable` | — | `await expect(loc).toBeEditable()` |
| Assert Focused | `assert-focused` | — | `await expect(loc).toBeFocused()` |
| Assert Empty | `assert-empty` | — | `await expect(loc).toBeEmpty()` |
| Assert Count | `assert-count` | inline number input | `await expect(loc).toHaveCount(N)` |
| Assert InViewport | `assert-inviewport` | — | `await expect(loc).toBeInViewport()` |
| Assert URL (instant) | `assert-url` | `page.url()` | `await expect(page).toHaveURL(url)` |
| Assert Title (instant) | `assert-title` | `page.title()` | `await expect(page).toHaveTitle(title)` |

---

## Locator Strategy

12 deterministic strategies in priority order:

| Priority | Strategy | Playwright |
|----------|----------|------------|
| 1 | `data-testid` | `getByTestId(id)` |
| 2 | `aria-label` | `getByLabel(label)` |
| 3 | `role + name` | `getByRole(role, {name})` |
| 4 | `placeholder` | `getByPlaceholder(ph)` |
| 5 | Visible text | `getByText(text, {exact})` |
| 6 | Input `name` | `locator('[name="..."]')` |
| 7 | `href` | `locator('a[href="..."]')` |
| 8 | `id` | `locator('#id')` |
| 9 | `data-*` attribute | `locator('[data-x="..."]')` |
| 10 | CSS class (stable) | `locator('.cls1.cls2')` |
| 11 | Relative XPath | `locator('xpath=...')` |
| 12 | `nth` fallback | `.nth(n)` |

### Locator Chain Builder

If no unique locator is found at record time, the Chain Builder opens automatically:
- Base selector dropdown (top 8 candidates by score)
- Optional `.filter({hasText: '...'})` input
- `.nth()` / `.first()` / `.last()` picker
- Live preview of the composed expression
- **Use This** → saves step with chained locator  
- **Skip** → saves step without locator (must fix at replay time)  
- **Cancel** → discards the step entirely

---

## LLM Integration

### Providers
| Provider | Default model | Auth |
|----------|--------------|------|
| OpenAI | `gpt-4o-mini` | `OPENAI_API_KEY` env or panel |
| Anthropic | `claude-haiku-4-5-20251001` | `ANTHROPIC_API_KEY` env or panel |
| Ollama | local model | URL (default `http://localhost:11434`) |

All adapters use native `fetch` — no npm SDK dependencies.

### Configuration
Stored in `.recorder-llm.json` (gitignored). Panel `⚙` badge opens inline config:
- Provider dropdown → model dropdown → API key field (masked)
- **Test Connection** — validates key/URL before saving
- **Save** — writes `.recorder-llm.json`; badge updates

Env vars override config file: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `REC_LLM_PROVIDER`, `REC_LLM_MODEL`.

### LLM Features

| Trigger | Function | Output |
|---------|----------|--------|
| Locator heal fails (replay) | `llmHealLocator()` | New locator expression |
| Step failure → 🤖 Explain | `explainError()` | 2-3 sentence diagnosis + fix |
| Step failure → 🤖 Suggest Wait | `suggestWait()` | Inserts wait step before failing step |
| 3 consecutive skips → 🤖 Re-heal All | `batchHeal()` | Heals all remaining unlocated steps |

Every LLM call has a 12s timeout with `[Retry] [Skip LLM]` recovery on failure.

---

## Replay Controls

| Control | Behaviour |
|---------|-----------|
| ▶ Next | Execute current step |
| ⏭ Skip | Skip; ↩ Unskip available in history |
| ◀ Back | Re-enter previous step |
| ⏸ Stop | Pause — Retry / Back / Skip / Abort→Save / Quit |
| ✖ Abort→Save | Exit replay, save completed steps to new session |
| ⏱ Timeout | Per-step timeout override |
| 📋 Steps | Full step-list overlay — drag-to-reorder, remove, Save Selected As |

### Step failure recovery
1. Retry
2. Force-Fix (re-runs all 12 strategies)
3. Fix Manually (type any locator expression)
4. 🤖 Ask LLM (locator heal)
5. 🤖 Explain (diagnosis)
6. 🤖 Suggest Wait (insert wait before step)
7. Skip
8. Quit

---

## Review Phase

After recording, before code generation:
- **Auto-deduplication**: removes click-before-fill pairs, consecutive same-element clicks, fake file paths
- **Checkbox per step** + `💾 Save Selected As` — exports any subset as a new named session
- **Mark for removal** — confirm to proceed with remaining steps

---

## Session Management

Sessions stored as JSON arrays in `sessions/`. Default auto-save to `recording-steps.json`.

| Action | Recovery on failure |
|--------|---------------------|
| Save As (new name) | Slug collision → Overwrite / Rename / Cancel |
| Save As (disk error) | Error surfaced in panel status; no crash |
| Load session | Corrupt file → Delete Corrupt / Pick Another / Quit |
| Delete session | Immediate, no confirm |
| Slice-save | Checkbox steps in review or replay → Save Selected As |

---

## Dead-End Catalogue

Every blocking state shows at least one recovery option. All 16 known dead ends addressed:

| # | Dead end | Recovery shown |
|---|----------|---------------|
| 1 | Skip during replay | ↩ Unskip button on history row |
| 2 | Stop during replay | ✖ Abort→Save |
| 3 | Force-Fix fails | 🤖 Ask LLM / ✏ Fix Manually / ⏭ Skip / ✖ Quit |
| 4 | Execute error | 📋 Copy / 🤖 Explain / 🤖 Suggest Wait / 🛠 Fix Manually / ⏭ Skip / ✖ Quit |
| 5 | LLM not configured | ⚙ Configure LLM opens inline config |
| 6 | LLM auth fail / rate limit | ⚠️ message + Retry / Change Model / Skip LLM |
| 7 | Record: Done with 0 steps | [▶ Keep Recording] [✖ Discard] |
| 8 | Record: Cancel with steps | [🗑 Discard] [💾 Save First] [▶ Keep Recording] |
| 9 | File chooser — 30s timeout | ⏱ timed out — upload skipped, recording continues |
| 10 | Corrupt session file | [🗑 Delete Corrupt] [↩ Pick Another] [✖ Quit] |
| 11 | 3 consecutive skips | [🤖 Re-heal All] [⏭ Skip All] [✖ Quit] |
| 12 | Save-as slug collision | [🔁 Overwrite] [✏ Rename] [✖ Cancel] |
| 13 | Disk full / permission error | Error shown in panel status; recording not lost |
| 14 | Browser crash / page closed | Catch → [↻ Relaunch and resume] |
| 15 | Panel fails to inject | 500ms health checks; terminal fallback after 5s |
| 16 | Startup URL unreachable | [Retry] [Change URL] [Quit] |

---

## Generated Test Format

```js
// @ts-check
const { test, expect } = require('@playwright/test');

test('session-name', async ({ page }) => {
  await page.goto('https://ikiq-stage.interviewkickstart.com/resume-analysis');

  await page.getByTestId('upload-card').click({timeout:30000});
  await expect(page.getByRole('heading', {name:'Upload'})).toBeVisible({timeout:30000});
  await page.waitForLoadState('domcontentloaded');
  await page.getByLabel('Upload PDF').click({timeout:30000});
  // file chooser handled via setInputFiles in pairedUpload
  await page.locator('input[type="file"]').setInputFiles('/path/to/file.pdf');
  await expect(page).toHaveURL(/\/role\//,{timeout:30000});
  await expect(page.getByRole('heading')).toHaveCount(3,{timeout:30000});
});
```

Run with:
```bash
npx playwright test generated/session-name.spec.js
```

---

## Usage

```bash
node recorder2.js https://ikiq-stage.interviewkickstart.com/resume-analysis

# With LLM:
OPENAI_API_KEY=sk-... node recorder2.js https://...
# or configure in-panel (⚙ badge)
```

---

## Current Status (v12, 2026-04-17)

| Feature | Status |
|---------|--------|
| Record: click, fill, check, upload | ✅ Done |
| Record: hover, dblclick, rightclick, scroll, focus | ✅ Done |
| Record: drag (two-click), type (pressSequentially), selectOption | ✅ Done |
| Record: press key (inline input) | ✅ Done |
| Assertions: visible, text, enabled, hidden, value, checked, disabled, editable, focused, empty, count | ✅ Done |
| Assertions: inviewport, URL (instant), title (instant) | ✅ Done |
| Wait: fixed, for-element, for-text, for-url | ✅ Done |
| Auto-wait heuristic after click (Phase 6c) | ✅ Done |
| Browser panel — all controls | ✅ Done |
| Locator Chain Builder (record-time, when no unique locator) | ✅ Done |
| 12-strategy auto-heal | ✅ Done |
| LLM: OpenAI / Anthropic / Ollama (native fetch, no SDK) | ✅ Done |
| LLM: heal locator / explain failure / suggest wait / batch heal | ✅ Done |
| LLM config panel (badge + inline form + test connection) | ✅ Done |
| Session management (named sessions, list, load, delete) | ✅ Done |
| Slice-save (checkboxes in review + replay overlay) | ✅ Done |
| Replay overlay (drag-to-reorder, remove, Save Selected As) | ✅ Done |
| Dead-end hardening: all 16 catalogue items | ✅ Done |
| Generated Playwright test | ✅ Done |
| File chooser 30s timeout | ✅ Done |
| Corrupt session recovery | ✅ Done |
| Disk-full / permission error on save | ✅ Done |
