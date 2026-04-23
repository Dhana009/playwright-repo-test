// Headless auto-heal pass — runs after a generated test fails, attempts to rewrite
// each failing step's locator using LOCATOR_MAP candidates embedded in the spec.

const { chromium } = require('playwright');
const { expect } = require('@playwright/test');
const fs = require('fs');
const state = require('./state');

async function autoHeal(specFile, targetUrl) {
  console.log('\n════════════════════════════════════════════════════════');
  console.log('  AUTO-HEAL\n');
  const code = fs.readFileSync(specFile, 'utf8');
  const mapMatch = code.match(/const LOCATOR_MAP = (\{[\s\S]*?\});/);
  if (!mapMatch) { console.log('  No LOCATOR_MAP.\n'); return false; }
  const locatorMap = JSON.parse(mapMatch[1]);
  const stepRegex = /\/\/ step (\d+): (.+)\n\s+(await [^\n]+)/g;
  const steps = []; const healed = {}; let m;
  while ((m = stepRegex.exec(code)) !== null) {
    steps.push({ num: parseInt(m[1]), label: m[2], line: m[3].trim() });
  }

  const hb = await chromium.launch({ headless: true });
  const hc = await hb.newContext(); const hp = await hc.newPage();
  try { await hp.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
  catch (e) { console.log('  ❌  Cannot navigate:', e.message); await hb.close(); return false; }

  try {
    for (const step of steps) {
      if (step.line.includes('__rec_file_input') || step.line.includes('__rec_file_chooser') ||
          step.line.includes('waitForTimeout')) {
        console.log(`  Step ${String(step.num).padStart(2)}: (skipped — artifact or wait)`);
        continue;
      }
      const key = `step${step.num}`; const exprs = locatorMap[key] || [];
      process.stdout.write(`  Step ${String(step.num).padStart(2)}: ${step.label.substring(0, 38).padEnd(38)} `);
      let ok = false;
      try {
        const F = state.AsyncFunction;
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000));
        await Promise.race([
          new F('page', 'expect', step.line.replace(/^await\s+/, ''))(hp, expect).catch(e => { throw e; }),
          timeout,
        ]);
        console.log('✅'); ok = true;
      } catch (_) {}
      if (ok) continue; console.log('❌');
      let fixed = null;
      for (const expr of exprs) {
        try {
          const F = state.AsyncFunction;
          const loc = await new F('page', `return ${expr}`)(hp);
          const vis = await loc.filter({ visible: true }).count();
          if (vis === 1) {
            const fe = (await loc.count()) > 1 ? `${expr}.filter({ visible: true })` : expr;
            const ap = step.line.replace(/^await\s+/, '').replace(/page\.(getBy\S+|locator)\([^)]*\)/, '@@');
            fixed = { expr: fe, newLine: `await ${fe}${ap.replace('@@', '')}` };
            console.log(`       ★ healed → ${fe}`); break;
          }
        } catch (_) {}
      }
      if (!fixed) {
        for (const expr of exprs) {
          try {
            const F = state.AsyncFunction;
            const loc = await new F('page', `return ${expr}`)(hp);
            const total = await loc.count();
            if (total > 0) {
              const fe = total > 1 ? `${expr}.first()` : expr;
              const ap = step.line.replace(/^await\s+/, '').replace(/page\.(getBy\S+|locator)\([^)]*\)/, '@@');
              fixed = { expr: fe, newLine: `await ${fe}${ap.replace('@@', '')}` };
              console.log(`       ★ force-healed → ${fe}`); break;
            }
          } catch (_) {}
        }
      }
      if (fixed) healed[key] = { ...fixed, stepNum: step.num, original: step.line };
      else console.log(`       ⚠️  nothing worked`);
    }
  } catch (he) { console.error('  Heal error:', he.message); }
  finally { try { await hb.close(); } catch (_) {} }

  if (!Object.keys(healed).length) { console.log('\n  Nothing healed.\n'); return false; }
  let hc2 = code;
  for (const [, h] of Object.entries(healed)) {
    hc2 = hc2.replace(new RegExp(`(  // step ${h.stepNum}: [^\\n]*\\n  )(await [^\\n]+)`), (_, cmt) => `${cmt}${h.newLine}`);
  }
  fs.writeFileSync(specFile, hc2);
  console.log(`\n  ✅  Fixed ${Object.keys(healed).length} step(s)\n`);
  return true;
}

module.exports = { autoHeal };
