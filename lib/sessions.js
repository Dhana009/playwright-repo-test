// Save / load / list / delete recorded sessions.
// Named sessions live in ./sessions/<slug>.json. The default recording (kept
// for backward compat) lives at ./recording-steps.json.

const fs = require('fs');
const state = require('./state');
const { slugify } = require('./util');
const { panelEval, panelSetStatus, panelShowRecovery, panelHideRecovery } = require('./panel-api');

function saveSteps(steps) {
  try {
    fs.writeFileSync(state.STEPS_FILE, JSON.stringify(steps, null, 2));
    console.log(`\n  💾  Saved ${steps.length} step(s) → ${state.STEPS_FILE}`);
  } catch (e) { console.log(`  ⚠️  Cannot save: ${e.message}`); }
}

function loadSteps() {
  try { const r = JSON.parse(fs.readFileSync(state.STEPS_FILE, 'utf8')); return Array.isArray(r) ? r : null; }
  catch (_) { return null; }
}

function ensureSessionsDir() {
  if (!fs.existsSync(state.SESSIONS_DIR)) fs.mkdirSync(state.SESSIONS_DIR, { recursive: true });
}

function listSessions() {
  try {
    ensureSessionsDir();
    return fs.readdirSync(state.SESSIONS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          const p = `${state.SESSIONS_DIR}/${f}`;
          const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
          const steps = Array.isArray(raw) ? raw : [];
          const mtime = fs.statSync(p).mtime;
          const slug = f.slice(0, -5);
          return { name: slug.replace(/-/g, ' '), slug, stepCount: steps.length, mtime, path: p };
        } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_) { return []; }
}

function saveSession(name, steps) {
  ensureSessionsDir();
  const slug = slugify(name);
  const p = `${state.SESSIONS_DIR}/${slug}.json`;
  try {
    fs.writeFileSync(p, JSON.stringify(steps, null, 2));
  } catch (e) {
    // Dead-end #13: disk full / permission error — return error object instead of crashing
    console.log(`  ❌ Cannot save "${slug}": ${e.message}`);
    return { error: e.message, slug };
  }
  saveSteps(steps);
  console.log(`  💾 Saved session "${slug}" → ${p}  (${steps.length} steps)`);
  return slug;
}

function loadSessionBySlug(slug) {
  const p = `${state.SESSIONS_DIR}/${slug}.json`;
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(raw) ? raw : { error: 'not-array', path: p };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return { error: e.message, path: p };
  }
}

function deleteSession(slug) {
  try { fs.unlinkSync(`${state.SESSIONS_DIR}/${slug}.json`); console.log(`  🗑 Deleted session "${slug}"`); }
  catch (_) {}
}

async function showSaveAs(steps, page) {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const defaultName = `session-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

  await panelSetStatus(page, '✅ Recording done — save this session?');
  await panelEval(page, (name) => { if (window.__recShowSaveAs) window.__recShowSaveAs(name); }, defaultName);

  const choice = await new Promise(resolve => {
    let resolved = false;
    state.cmdHandler = (cmd) => {
      if (resolved) return;
      if (cmd.startsWith('saveas:')) { resolved = true; state.cmdHandler = null; resolve(cmd.slice('saveas:'.length)); }
    };
  });

  await panelEval(page, () => { if (window.__recHideSaveAs) window.__recHideSaveAs(); });

  if (choice !== 'skip') {
    const name = decodeURIComponent(choice);
    const slug = slugify(name);
    const existingPath = `${state.SESSIONS_DIR}/${slug}.json`;

    // ── Dead-end #12: Slug collision — don't silently overwrite ──
    if (fs.existsSync(existingPath)) {
      await panelSetStatus(page, `⚠️ Session "${slug}" already exists — Overwrite, Rename, or Cancel?`);
      await panelShowRecovery(page, ['overwrite', 'rename', 'cancel-save']);

      const collisionChoice = await new Promise(resolve => {
        let resolved = false;
        state.cmdHandler = (cmd) => {
          if (resolved) return;
          if (['saveas:overwrite', 'saveas:rename-prompt', 'saveas:cancel'].includes(cmd)) {
            resolved = true; state.cmdHandler = null; resolve(cmd);
          }
        };
      });
      await panelHideRecovery(page);

      if (collisionChoice === 'saveas:cancel') {
        saveSteps(steps);
        await panelSetStatus(page, `✅ Saved ${steps.length} steps (default, session not named)`);
        return steps;
      }
      if (collisionChoice === 'saveas:rename-prompt') {
        // Re-show save-as with same default so user can type a new name
        await panelEval(page, (n) => { if (window.__recShowSaveAs) window.__recShowSaveAs(n); }, `${slug}-2`);
        const newChoice = await new Promise(resolve => {
          let resolved = false;
          state.cmdHandler = (cmd) => {
            if (resolved) return;
            if (cmd.startsWith('saveas:')) { resolved = true; state.cmdHandler = null; resolve(cmd.slice('saveas:'.length)); }
          };
        });
        await panelEval(page, () => { if (window.__recHideSaveAs) window.__recHideSaveAs(); });
        if (newChoice !== 'skip') {
          const newName = decodeURIComponent(newChoice);
          const r2 = saveSession(newName, steps);
          if (r2?.error) {
            await panelSetStatus(page, `❌ Cannot save: ${r2.error} — free disk space or try a different name`);
          } else {
            await panelSetStatus(page, `💾 Saved as "${slugify(newName)}" — ${steps.length} steps`);
          }
        } else {
          saveSteps(steps);
          await panelSetStatus(page, `✅ Saved ${steps.length} steps (default)`);
        }
        return steps;
      }
      // 'saveas:overwrite' — fall through to save
    }

    const r = saveSession(name, steps);
    if (r?.error) {
      await panelSetStatus(page, `❌ Cannot save "${slug}": ${r.error} — free disk space or try a different name`);
    } else {
      await panelSetStatus(page, `💾 Saved as "${slug}" — ${steps.length} steps`);
    }
  } else {
    saveSteps(steps);
    await panelSetStatus(page, `✅ Saved ${steps.length} steps (default)`);
  }
  return steps;
}

module.exports = {
  saveSteps, loadSteps,
  ensureSessionsDir, listSessions, saveSession, loadSessionBySlug, deleteSession,
  showSaveAs,
};
