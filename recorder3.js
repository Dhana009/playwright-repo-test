/**
 * Playwright Locator Recorder — v5
 *
 * NEW: wait commands + file upload support
 *   wait 40          → inserts a 40-second pause
 *   wait for <text>  → waits until element with that text is visible
 *   upload           → triggers file upload dialog helper
 */

const { chromium } = require('playwright');
const { expect } = require('@playwright/test');
const { spawnSync } = require('child_process');
const readline = require('readline');
const fs = require('fs');

const url = process.argv[2];
if (!url) { console.log('\nUsage: node recorder2.js https://your-site.com\n'); process.exit(1); }

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ─── helpers ──────────────────────────────────────────────────────────────────

function esc(s) {
    return (s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"');
}

async function findBestLocator(page, data) {
    const candidates = buildCandidates(data);
    const valid = [];

    for (const c of candidates) {
        try {
            const F = Object.getPrototypeOf(async function () { }).constructor;
            const loc = await new F('page', `return ${c.expr}`)(page);
            const total = await loc.count();
            if (total === 0) continue;

            const visLoc = loc.filter({ visible: true });
            const visCount = await visLoc.count();

            if (visCount === 1) {
                const enabled = await visLoc.isEnabled().catch(() => false);
                const finalExpr = `${c.expr}.filter({ visible: true })`;
                valid.push({ ...c, expr: finalExpr, total, visCount, enabled });
            } else if (visCount > 1) {
                const firstLoc = visLoc.first();
                const isEnabled = await firstLoc.isEnabled().catch(() => false);
                const tag = (await firstLoc.evaluate(el => el.tagName).catch(() => '')).toLowerCase();
                if (['div', 'p', 'span', 'h1', 'h2', 'h3', 'h4', 'label'].includes(tag)) {
                    const finalExpr = `${c.expr}.filter({ visible: true }).first()`;
                    valid.push({ ...c, expr: finalExpr, total, visCount: 1, enabled: isEnabled, usedFirst: true });
                }
            }
        } catch (_) { }
    }

    return valid.sort((a, b) => a.p - b.p)[0] || null;
}

function buildCandidates(d) {
    const o = [];
    const { tag, id, className, testid, text, placeholder, ariaLabel,
        role, inputType, name, dataAttrs, siblingIndex, parents, absoluteXPath } = d;

    if (testid) {
        o.push({ p: 1, label: 'getByTestId', expr: `page.getByTestId('${esc(testid)}')` });
        o.push({ p: 1, label: 'CSS [testid]', expr: `page.locator('[data-testid="${esc(testid)}"]')` });
    }
    if (ariaLabel) {
        o.push({ p: 2, label: 'getByLabel', expr: `page.getByLabel('${esc(ariaLabel)}')` });
        o.push({ p: 2, label: 'CSS aria-label', expr: `page.locator('[aria-label="${esc(ariaLabel)}"]')` });
    }
    const roleMap = {
        button: 'button', a: 'link', input: 'textbox', textarea: 'textbox',
        select: 'combobox', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading'
    };
    const rr = role || roleMap[tag];
    if (rr && (ariaLabel || text))
        o.push({ p: 3, label: 'getByRole', expr: `page.getByRole('${rr}', { name: '${esc((ariaLabel || text).substring(0, 60))}' })` });
    if (placeholder) {
        o.push({ p: 4, label: 'getByPlaceholder', expr: `page.getByPlaceholder('${esc(placeholder)}')` });
        o.push({ p: 4, label: 'CSS placeholder', expr: `page.locator('[placeholder="${esc(placeholder)}"]')` });
    }
    if (id) {
        o.push({ p: 5, label: 'CSS #id', expr: `page.locator('#${id}')` });
        o.push({ p: 5, label: 'XPath @id', expr: `page.locator('xpath=//*[@id="${id}"]')` });
    }
    if (name) {
        o.push({ p: 6, label: 'CSS [name]', expr: `page.locator('${tag}[name="${esc(name)}"]')` });
        o.push({ p: 6, label: 'XPath @name', expr: `page.locator('xpath=//${tag}[@name="${esc(name)}"]')` });
    }
    for (const [a, v] of Object.entries(dataAttrs || {})) {
        if (['data-testid', 'data-test-id', 'data-qa'].includes(a)) continue;
        o.push({ p: 7, label: `CSS ${a}`, expr: `page.locator('[${a}="${esc(v)}"]')` });
        o.push({ p: 7, label: `XPath ${a}`, expr: `page.locator('xpath=//${tag}[@${a}="${esc(v)}"]')` });
    }
    if (className) {
        const skip = new Set(['active', 'selected', 'disabled', 'hover', 'focus', 'open', 'show', 'visible', 'hidden',
            '__rec_h', '__rec_hover']);
        const cls = className.split(/\s+/).filter(c => c.length > 2 && !skip.has(c) && !c.startsWith('__rec'));
        cls.slice(0, 3).forEach(c => o.push({ p: 8, label: `CSS .${c}`, expr: `page.locator('.${c}')` }));
        if (cls.length >= 2)
            o.push({ p: 8, label: 'CSS multi-class', expr: `page.locator('.${cls[0]}.${cls[1]}')` });
    }
    if (text && text.length > 1 && text.length < 30 && !/\d{1,2}[:/]\d{2}/.test(text) && !/^\d+$/.test(text)) {
        o.push({ p: 9, label: 'getByText', expr: `page.getByText('${esc(text)}', { exact: true })` });
        o.push({ p: 9, label: 'CSS has-text', expr: `page.locator('${tag}:has-text("${esc(text)}")')` });
    }
    if (parents && parents.length > 0) {
        const par = parents[0];
        if (par.id) {
            o.push({ p: 10, label: 'rel XPath parent#id', expr: `page.locator('xpath=//*[@id="${par.id}"]//${tag}')` });
            o.push({ p: 10, label: 'CSS parent#id child', expr: `page.locator('#${par.id} ${tag}')` });
        }
        if (par.testid) {
            o.push({ p: 10, label: 'rel XPath p.testid', expr: `page.locator('xpath=//*[@data-testid="${par.testid}"]//${tag}')` });
            o.push({ p: 10, label: 'CSS p.testid child', expr: `page.locator('[data-testid="${par.testid}"] ${tag}')` });
        }
        if (siblingIndex >= 0 && par.className) {
            const pc = par.className.split(/\s+/).find(c => c.length > 2);
            if (pc) o.push({ p: 10, label: 'CSS nth-child', expr: `page.locator('.${pc} > ${tag}:nth-child(${siblingIndex + 1})')` });
        }
    }
    if (absoluteXPath)
        o.push({ p: 11, label: 'absolute XPath', expr: `page.locator('xpath=${absoluteXPath}')` });
    if (inputType)
        o.push({ p: 11, label: 'CSS tag+type', expr: `page.locator('${tag}[type="${inputType}"]')` });

    return o;
}

// ─── INJECT ───────────────────────────────────────────────────────────────────

async function injectCapture(context, onCapture) {
    await context.exposeBinding('__recClick', (_s, d) => onCapture({ ...d, _event: 'click' }));
    await context.exposeBinding('__recFill', (_s, d) => onCapture({ ...d, _event: 'fill', fillVal: d.fillValue }));

    await context.addInitScript(() => {
        let tip = null, hoverEl = null;

        function injectUI() {
            if (document.getElementById('__rec_tip')) return;
            const s = document.createElement('style');
            s.textContent = `
        .__rec_h{outline:2px solid #2979ff!important;outline-offset:2px!important;
          background:rgba(41,121,255,0.07)!important;cursor:crosshair!important;}
        #__rec_tip{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);
          background:#1a237e;color:#fff;font:13px/1.4 monospace;padding:6px 14px;
          border-radius:6px;z-index:2147483647;pointer-events:none;white-space:nowrap;
          max-width:90vw;overflow:hidden;text-overflow:ellipsis;}
      `;
            document.head.appendChild(s);
            tip = document.createElement('div');
            tip.id = '__rec_tip'; tip.style.display = 'none';
            document.body.appendChild(tip);
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectUI);
        else injectUI();

        function getPreview(el) {
            const tag = el.tagName.toLowerCase(), id = el.id ? `#${el.id}` : '';
            const tid = el.getAttribute('data-testid') ? `[testid="${el.getAttribute('data-testid')}"]` : '';
            const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
            return `<${tag}${id || tid || cls}> ${(el.innerText || '').trim().substring(0, 40)}`;
        }
        function getParents(el) {
            const a = []; let c = el.parentElement;
            for (let i = 0; i < 4 && c && c.tagName !== 'BODY'; i++) {
                a.push({
                    tag: c.tagName.toLowerCase(), id: c.id || '',
                    className: typeof c.className === 'string' ? c.className : '',
                    testid: c.getAttribute('data-testid') || '', childIndex: Array.from(c.children).indexOf(el)
                });
                c = c.parentElement;
            }
            return a;
        }
        function getDataAttrs(el) { const d = {}; for (const a of el.attributes) if (a.name.startsWith('data-')) d[a.name] = a.value; return d; }
        function absXPath(n) {
            if (n.id) return '//*[@id="' + n.id + '"]';
            const p = []; let x = n;
            while (x && x.nodeType === 1) {
                let idx = 1, s = x.previousElementSibling;
                while (s) { if (s.tagName === x.tagName) idx++; s = s.previousElementSibling; }
                p.unshift(x.tagName.toLowerCase() + (idx > 1 ? '[' + idx + ']' : '')); x = x.parentElement;
            }
            return '/' + p.join('/');
        }
        function elData(el) {
            return {
                tag: el.tagName.toLowerCase(), id: el.id || '',
                className: typeof el.className === 'string' ? el.className : '',
                testid: el.getAttribute('data-testid') || el.getAttribute('data-test-id') || el.getAttribute('data-qa') || '',
                text: (el.innerText || el.textContent || '').trim().substring(0, 100),
                placeholder: el.getAttribute('placeholder') || '', ariaLabel: el.getAttribute('aria-label') || '',
                role: el.getAttribute('role') || '', inputType: el.getAttribute('type') || '',
                name: el.getAttribute('name') || '', href: el.getAttribute('href') || '',
                dataAttrs: getDataAttrs(el),
                siblingIndex: el.parentElement ? Array.from(el.parentElement.children).indexOf(el) : -1,
                parents: getParents(el), absoluteXPath: absXPath(el)
            };
        }
        function flash(el, color, bg) {
            const p = el.getAttribute('style') || '';
            el.classList.remove('__rec_h');
            el.setAttribute('style', p + `;outline:3px solid ${color}!important;background:${bg}!important`);
            setTimeout(() => el.setAttribute('style', p), 1000);
        }

        document.addEventListener('mouseover', e => {
            const el = e.target; if (el.id === '__rec_tip') return;
            if (hoverEl && hoverEl !== el) hoverEl.classList.remove('__rec_h');
            hoverEl = el; el.classList.add('__rec_h');
            if (!tip) injectUI();
            if (tip) { tip.textContent = getPreview(el); tip.style.display = 'block'; }
        }, true);
        document.addEventListener('mouseout', e => {
            e.target.classList.remove('__rec_h');
            if (tip) tip.style.display = 'none';
        }, true);

        document.addEventListener('click', e => {
            if (typeof window.__recClick !== 'function') return;
            const el = e.target; if (el.id === '__rec_tip') return;

            const d = elData(el);

            // ── detect file-chooser trigger ──────────────────────────────────────
            // Case 1: clicked directly on input[type=file]
            if (el.tagName === 'INPUT' && el.type === 'file') { d._isFileInput = true; }
            // Case 2: clicked container that wraps a hidden input[type=file]
            const hiddenInput = el.querySelector && el.querySelector('input[type="file"]');
            if (hiddenInput) { d._isFileInput = true; }
            // Case 3: ancestor (up to 5 levels) contains a file input
            if (!d._isFileInput) {
                let p = el.parentElement;
                for (let i = 0; i < 5 && p; i++) {
                    if (p.querySelector && p.querySelector('input[type="file"]')) { d._isFileInput = true; break; }
                    p = p.parentElement;
                }
            }

            // ── walk up from span/icon to real clickable ancestor ────────────────
            // e.g. <span id="btnUploadText"> → <button id="btnUpload">
            if (!d._isFileInput && ['SPAN', 'I', 'SVG', 'IMG', 'EM', 'STRONG'].includes(el.tagName)) {
                let p = el.parentElement;
                for (let i = 0; i < 5 && p && p.tagName !== 'BODY'; i++) {
                    const t = p.tagName.toLowerCase();
                    if (p.id || t === 'button' || t === 'a' || p.getAttribute('role') === 'button') {
                        d._bubbledTo = elData(p);
                        break;
                    }
                    p = p.parentElement;
                }
            }

            window.__recClick(d);
            flash(el, '#00e676', 'rgba(0,230,118,0.12)');
        }, true);

        document.addEventListener('change', e => {
            if (typeof window.__recFill !== 'function') return;
            const el = e.target;
            const tag = el.tagName.toLowerCase();
            if (!['input', 'textarea', 'select'].includes(tag)) return;
            if (el.type === 'checkbox' || el.type === 'radio') return;
            const d = elData(el);
            d.fillValue = tag === 'select' ? (el.options[el.selectedIndex]?.value || el.value) : el.value;
            window.__recFill(d);
            flash(el, '#ffd600', 'rgba(255,214,0,0.12)');
        }, true);
    });
}

// ─── RECORD ───────────────────────────────────────────────────────────────────

function doRecord(page) {
    let mode = 'click', fillVal = '', paused = false;
    const steps = [];
    let stepNum = 1;

    const modeStr = () => mode === 'fill' ? `2:fill("${fillVal || '?'}")` :
        { click: '1:click', 'assert-visible': '3:assert-visible', 'assert-text': '4:assert-text', 'assert-enabled': '5:assert-enabled' }[mode] || mode;
    const prompt = () => process.stdout.write(`  [${modeStr()}] > `);

    console.log('\n════════════════════════════════════════════════════════');
    console.log('  RECORDING  (blue hover | green=click | yellow=fill)');
    console.log('  1:click  2:fill  3:assert-visible  4:assert-text  5:assert-enabled');
    console.log('  6:upload             → record a file upload step');
    console.log('  wait 40              → insert a fixed wait (seconds)');
    console.log('  wait for <text>      → wait until element with text is visible');
    console.log('  pause / resume / done / cancel');
    console.log('════════════════════════════════════════════════════════\n');

    global.__onCapture = async (data) => {
        if (paused) return;

        // ── AUTO-DETECT: file input click → convert to upload step ──────────────
        if (data._isFileInput) {
            process.stdout.write('\r\x1b[K');
            console.log(`  [${String(stepNum).padStart(2)}] 📎 [file-upload detected]`);
            console.log(`       This click opens a file chooser.`);

            // Find the best locator for the trigger element (the container/button, not the hidden input)
            const triggerData = data;
            const best = await findBestLocator(page, triggerData);
            const btnExpr = best
                ? best.expr.replace('.filter({ visible: true })', '') // use raw expr for clicking
                : `page.locator('#uploadArea')`; // fallback

            console.log(`       trigger: ${btnExpr}`);

            const filePath = await ask(`\n  📎 File path to upload (e.g. /Users/me/resume.pdf):\n  > `);
            const trimmed = filePath.trim();

            if (!trimmed) { console.log('  ⚠️  No file — skipped.\n'); prompt(); return; }

            console.log(`  [${String(stepNum).padStart(2)}] ✅ [upload]               ${trimmed.split('/').pop()}`);
            console.log(`       button: ${btnExpr}\n`);

            steps.push({ mode: 'upload', filePath: trimmed, btnExpr, data: triggerData, best });
            stepNum++;
            prompt();
            return;
        }

        // ── AUTO-DETECT: span/icon click → use bubbled-up ancestor locator ──────
        const effectiveData = (data._bubbledTo && !data._bubbledTo.id === false)
            ? { ...data._bubbledTo, _event: data._event }
            : data;

        const effectiveMode = data._event === 'fill' ? 'fill' : mode;
        const effectiveFill = data._event === 'fill' ? (data.fillVal || '') : fillVal;

        process.stdout.write('\r\x1b[K');
        process.stdout.write(`  validating step ${stepNum}...`);

        const best = await findBestLocator(page, effectiveData);

        process.stdout.write('\r\x1b[K');

        const preview = (effectiveData.text || effectiveData.placeholder || `<${effectiveData.tag}>`).substring(0, 40).replace(/\n/g, ' ');
        const modeIcon = effectiveMode === 'fill' ? `[2] fill("${effectiveFill}")` : `[${modeStr()}]`;

        if (best) {
            console.log(`  [${String(stepNum).padStart(2)}] ✅ ${modeIcon.padEnd(22)} ${preview}`);
            console.log(`       locator: ${best.expr}`);
            if (data._bubbledTo && effectiveData !== data)
                console.log(`       (bubbled from <${data.tag}> → <${effectiveData.tag}#${effectiveData.id || '?'}>)`);
        } else {
            // last resort: if we have a bubbledTo with an id, use it directly
            const fallback = data._bubbledTo?.id
                ? { expr: `page.locator('#${data._bubbledTo.id}').filter({ visible: true })` }
                : null;
            if (fallback) {
                console.log(`  [${String(stepNum).padStart(2)}] ✅ ${modeIcon.padEnd(22)} ${preview}`);
                console.log(`       locator: ${fallback.expr}`);
                console.log(`       (resolved via parent #${data._bubbledTo.id})`);
                steps.push({ mode: effectiveMode, fillVal: effectiveFill, data: effectiveData, best: fallback });
                stepNum++;
                if (data._event !== 'fill') { mode = 'click'; fillVal = ''; }
                console.log('');
                prompt();
                return;
            }
            console.log(`  [${String(stepNum).padStart(2)}] ⚠️  ${modeIcon.padEnd(22)} ${preview}`);
            console.log(`       NO UNIQUE VISIBLE LOCATOR — element may need parent context`);
        }

        steps.push({ mode: effectiveMode, fillVal: effectiveFill, data: effectiveData, best });
        stepNum++;

        if (data._event !== 'fill') { mode = 'click'; fillVal = ''; }
        console.log('');
        prompt();
    };

    prompt();

    return new Promise(resolve => {
        const h = async (line) => {
            const cmd = line.trim();
            const cmdLow = cmd.toLowerCase();

            // ── cancel / done ─────────────────────────────────────────────────────
            if (cmdLow === 'cancel') { rl.removeListener('line', h); global.__onCapture = null; resolve(null); return; }
            if (cmdLow === 'done') { rl.removeListener('line', h); global.__onCapture = null; resolve(steps); return; }
            if (cmdLow === 'pause') { paused = true; console.log('  ⏸  PAUSED'); prompt(); return; }
            if (cmdLow === 'resume') { paused = false; console.log('  ▶️  RECORDING'); prompt(); return; }

            // ── wait <seconds> ────────────────────────────────────────────────────
            // e.g.  "wait 40"  or  "wait 5.5"
            const waitFixed = cmdLow.match(/^wait\s+(\d+(\.\d+)?)$/);
            if (waitFixed) {
                const secs = parseFloat(waitFixed[1]);
                const ms = Math.round(secs * 1000);
                console.log(`  [${String(stepNum).padStart(2)}] ⏳ wait ${secs}s`);
                steps.push({ mode: 'wait-fixed', ms, data: null, best: null });
                stepNum++;
                console.log('');
                prompt();
                return;
            }

            // ── wait for <text/selector> ──────────────────────────────────────────
            // e.g.  "wait for Upload successful!"
            //       "wait for #result"
            //       "wait for .spinner" (disappear = not supported here, use "wait for" only for appear)
            const waitFor = cmd.match(/^[Ww]ait\s+[Ff]or\s+(.+)$/);
            if (waitFor) {
                const target = waitFor[1].trim();
                console.log(`  [${String(stepNum).padStart(2)}] ⏳ wait for visible: "${target}"`);

                // also actually wait right now so recorder state stays in sync
                try {
                    process.stdout.write('  (waiting in browser...) ');
                    // detect CSS selector vs plain text
                    const isCssSel = /^[#.\[:]/.test(target) || /^[a-z]+[#.\[:]/i.test(target);
                    if (isCssSel) {
                        await page.locator(target).filter({ visible: true }).waitFor({ state: 'visible', timeout: 60000 });
                    } else {
                        await page.getByText(target, { exact: false }).first().waitFor({ state: 'visible', timeout: 60000 });
                    }
                    process.stdout.write('✅ visible!\n');
                } catch (e) {
                    process.stdout.write(`⚠️  timed out (step recorded anyway)\n`);
                }

                steps.push({ mode: 'wait-for', waitTarget: target, data: null, best: null });
                stepNum++;
                console.log('');
                prompt();
                return;
            }

            // ── upload ────────────────────────────────────────────────────────────
            const numMap = { '1': 'click', '2': 'fill', '3': 'assert-visible', '4': 'assert-text', '5': 'assert-enabled', '6': 'upload' };
            const resolved = numMap[cmdLow] || cmdLow;

            if (resolved === 'upload' || cmdLow === '6') {
                console.log('  📎  UPLOAD MODE');
                console.log('      Steps:');
                console.log('        1. Enter the locator of the BUTTON/AREA that opens the file dialog');
                console.log('        2. Enter your file path');
                console.log('      The recorder will click the button + intercept the file chooser.\n');

                const btnHint = await ask('  Button locator (e.g. #btnUpload, #uploadArea, "Choose file"): ');
                const filePath = await ask('  File path (e.g. /Users/me/resume.pdf): ');
                const trimmed = filePath.trim();
                const btn = btnHint.trim();

                if (!trimmed) { console.log('  ⚠️  No file path provided — skipped.'); prompt(); return; }

                // Resolve the button locator expression
                let btnExpr = null;
                if (btn) {
                    if (btn.startsWith('#') || btn.startsWith('.') || btn.startsWith('[') || btn.startsWith('xpath=')) {
                        btnExpr = `page.locator(${JSON.stringify(btn)})`;
                    } else if (btn.startsWith('page.')) {
                        btnExpr = btn; // already a full expression
                    } else {
                        // treat as visible text
                        btnExpr = `page.getByText(${JSON.stringify(btn)}, { exact: false }).first()`;
                    }
                }

                // Actually perform the upload live in the recorder browser so state is correct
                let uploadWorked = false;
                if (btnExpr) {
                    try {
                        process.stdout.write('  (triggering file chooser in browser...) ');
                        const F = Object.getPrototypeOf(async function () { }).constructor;

                        const [fileChooser] = await Promise.all([
                            page.waitForEvent('filechooser', { timeout: 10000 }),
                            new F('page', `return ${btnExpr}`)(page).then(loc => loc.click())
                        ]);
                        await fileChooser.setFiles(trimmed);
                        uploadWorked = true;
                        process.stdout.write('✅ upload triggered!\n');
                    } catch (e) {
                        process.stdout.write(`⚠️  could not trigger live (${e.message.split('\n')[0]})\n`);
                        // fall back: try direct setInputFiles on hidden input
                        try {
                            process.stdout.write('  (trying direct setInputFiles on hidden input...) ');
                            await page.locator('input[type="file"]').first().evaluate(el => { el.style.display = 'block'; });
                            await page.locator('input[type="file"]').first().setInputFiles(trimmed);
                            uploadWorked = true;
                            process.stdout.write('✅\n');
                        } catch (e2) {
                            process.stdout.write(`⚠️  also failed: ${e2.message.split('\n')[0]}\n`);
                        }
                    }
                }

                const fname = trimmed.split('/').pop();
                if (btnExpr) {
                    console.log(`  [${String(stepNum).padStart(2)}] ${uploadWorked ? '✅' : '⚠️ '} [upload]               ${fname}`);
                    console.log(`       button: ${btnExpr}`);
                } else {
                    console.log(`  [${String(stepNum).padStart(2)}] ⚠️  [upload]               ${fname}`);
                    console.log(`       NO BUTTON LOCATOR — will attempt input[type="file"] directly`);
                }

                steps.push({
                    mode: 'upload',
                    filePath: trimmed,
                    btnExpr,
                    data: null,
                    best: btnExpr ? { expr: btnExpr } : null
                });
                stepNum++;
                console.log('');
                prompt();
                return;
            }

            if (['click', 'assert-visible', 'assert-text', 'assert-enabled'].includes(resolved)) {
                mode = resolved; fillVal = ''; console.log(`  mode: ${mode}`); prompt(); return;
            }
            if (resolved === 'fill') {
                mode = 'fill';
                const v = await ask('  Value to fill: ');
                fillVal = v.trim(); console.log(`  mode: fill("${fillVal}")`); prompt(); return;
            }
            prompt();
        };
        rl.on('line', h);
    });
}

// ─── REVIEW ───────────────────────────────────────────────────────────────────

async function doReview(steps) {
    const deduped = [];
    for (let i = 0; i < steps.length; i++) {
        const cur = steps[i], next = steps[i + 1];
        // never deduplicate wait/upload steps
        if (cur.mode === 'wait-fixed' || cur.mode === 'wait-for' || cur.mode === 'upload') { deduped.push(cur); continue; }
        const sameEl = next && cur.data && next.data && cur.data.absoluteXPath === next.data.absoluteXPath;
        if (cur.mode === 'click' && sameEl && (next.mode === 'fill' || next.data?._event === 'fill')) continue;
        if (cur.mode === 'click' && sameEl && next.mode === 'click') continue;
        deduped.push(cur);
    }
    if (deduped.length < steps.length)
        console.log(`\n  Auto-removed ${steps.length - deduped.length} redundant step(s)`);

    console.log('\n════════════════════════════════════════════════════════');
    console.log('  REVIEW\n');
    deduped.forEach((s, i) => {
        if (s.mode === 'wait-fixed') {
            console.log(`  [${String(i + 1).padStart(2)}] ⏳ wait ${s.ms / 1000}s`);
            return;
        }
        if (s.mode === 'wait-for') {
            console.log(`  [${String(i + 1).padStart(2)}] ⏳ wait for "${s.waitTarget}"`);
            return;
        }
        if (s.mode === 'upload') {
            const fname = (s.filePath || '').split('/').pop();
            const ok = s.btnExpr ? '✅' : '⚠️ ';
            console.log(`  [${String(i + 1).padStart(2)}] ${ok} upload                   ${fname}`);
            if (s.btnExpr) console.log(`       button: ${s.btnExpr}`);
            else console.log(`       NO BUTTON — will use input[type="file"] directly`);
            return;
        }
        const p = (s.data.text || s.data.placeholder || `<${s.data.tag}>`).substring(0, 40).replace(/\n/g, ' ');
        const ml = s.mode === 'fill' ? `fill("${s.fillVal}")` : s.mode;
        const ok = s.best ? '✅' : '⚠️ ';
        console.log(`  [${String(i + 1).padStart(2)}] ${ok} ${ml.padEnd(24)} ${p}`);
        if (s.best) console.log(`       ${s.best.expr}`);
        else console.log(`       NO LOCATOR — will be skipped`);
    });

    console.log('\n  Numbers to REMOVE (e.g. "2 4"), or Enter to keep all:\n');
    const input = (await ask('  remove> ')).trim();
    if (!input) return deduped;
    const rem = new Set(input.split(/[\s,]+/).map(n => parseInt(n) - 1).filter(n => !isNaN(n)));
    return deduped.filter((_, i) => !rem.has(i));
}

// ─── GENERATE TEST ────────────────────────────────────────────────────────────

function buildTest(steps, targetUrl) {
    const lines = [
        `// Auto-generated Playwright test — ${new Date().toLocaleString()}`,
        `// Page: ${targetUrl}`,
        ``,
        `const { test, expect } = require('@playwright/test');`,
        `const path = require('path');`,
        ``,
        `// Locator alternatives for self-healing`,
        `const LOCATOR_MAP = ${JSON.stringify(
            Object.fromEntries(steps.map((s, i) => [
                `step${i + 1}`,
                s.data ? buildCandidates(s.data).map(c => c.expr) : []
            ])),
            null, 2
        )};`,
        ``,
        `test('recorded user flow', async ({ page }) => {`,
        `  await page.goto('${targetUrl}', { waitUntil: 'domcontentloaded' });`,
        ``
    ];

    steps.forEach((s, idx) => {
        // ── wait fixed ──────────────────────────────────────────────────────────
        if (s.mode === 'wait-fixed') {
            lines.push(`  // step ${idx + 1}: wait ${s.ms / 1000}s`);
            lines.push(`  await page.waitForTimeout(${s.ms});`);
            lines.push('');
            return;
        }

        // ── wait for element ────────────────────────────────────────────────────
        if (s.mode === 'wait-for') {
            lines.push(`  // step ${idx + 1}: wait for visible — "${s.waitTarget}"`);
            const isCssSel = /^[#.\[:]/.test(s.waitTarget) || /^[a-z]+[#.\[:]/i.test(s.waitTarget);
            if (isCssSel) {
                lines.push(`  await page.locator(${JSON.stringify(s.waitTarget)}).filter({ visible: true }).waitFor({ state: 'visible', timeout: 60000 });`);
            } else {
                lines.push(`  await page.getByText(${JSON.stringify(s.waitTarget)}, { exact: false }).first().waitFor({ state: 'visible', timeout: 60000 });`);
            }
            lines.push('');
            return;
        }

        // ── upload ───────────────────────────────────────────────────────────────
        if (s.mode === 'upload') {
            const fname = (s.filePath || '').split('/').pop();
            const next = steps[idx + 1];
            lines.push(`  // step ${idx + 1}: upload file — ${fname}`);
            lines.push(`  // NOTE: update the file path below to match your test environment`);
            if (s.btnExpr) {
                lines.push(`  const [fileChooser${idx + 1}] = await Promise.all([`);
                lines.push(`    page.waitForEvent('filechooser'),`);
                lines.push(`    ${s.btnExpr}.click(),`);
                lines.push(`  ]);`);
                lines.push(`  await fileChooser${idx + 1}.setFiles(${JSON.stringify(s.filePath)});`);
            } else {
                lines.push(`  await page.locator('input[type="file"]').first().setInputFiles(${JSON.stringify(s.filePath)});`);
            }
            if (next?.mode === 'wait-for' || next?.mode === 'wait-fixed') {
                // handled by next step
            } else if (next?.best) {
                lines.push(`  await expect(${next.best.expr}).toBeVisible({ timeout: 30000 });`);
            } else {
                lines.push(`  await page.waitForTimeout(3000); // wait for upload response`);
            }
            lines.push('');
            return;
        }

        // ── normal click / fill / assert ─────────────────────────────────────────
        const preview = (s.data.text || s.data.placeholder || s.data.tag).substring(0, 40).replace(/\n/g, ' ');
        lines.push(`  // step ${idx + 1}: ${preview}`);

        if (!s.best) {
            lines.push(`  // ⚠️  NO LOCATOR — skipped`);
        } else {
            const loc = s.best.expr;
            const next = steps[idx + 1];

            switch (s.mode) {
                case 'fill':
                    lines.push(s.data.tag === 'select'
                        ? `  await ${loc}.selectOption('${esc(s.fillVal || '')}');`
                        : `  await ${loc}.fill('${esc(s.fillVal || '')}');`);
                    break;
                case 'assert-visible':
                    lines.push(`  await expect(${loc}).toBeVisible({ timeout:10000 });`); break;
                case 'assert-text':
                    lines.push(`  await expect(${loc}).toContainText('${esc((s.data.text || '').trim().substring(0, 80))}', { timeout:10000 });`); break;
                case 'assert-enabled':
                    lines.push(`  await expect(${loc}).toBeEnabled({ timeout:10000 });`); break;
                default:
                    lines.push(`  await ${loc}.click({ timeout:10000 });`);
                    if (next?.mode === 'wait-fixed' || next?.mode === 'wait-for') {
                        // handled by next step
                    } else if (next?.best) {
                        lines.push(`  await expect(${next.best.expr}).toBeVisible({ timeout:15000 });`);
                    } else {
                        lines.push(`  await page.waitForTimeout(2500); // wait for transition`);
                    }
            }
        }
        lines.push('');
    });

    lines.push('});');
    return lines.join('\n');
}

// ─── RUN TEST ─────────────────────────────────────────────────────────────────

function runTest(file) {
    const r = spawnSync('npx', ['playwright', 'test', file, '--headed', '--reporter=line'],
        { stdio: 'inherit', timeout: 300000 }); // increased timeout for slow uploads
    return r.status === 0;
}

// ─── SELF-HEAL ────────────────────────────────────────────────────────────────

async function autoHeal(specFile, targetUrl) {
    console.log('\n════════════════════════════════════════════════════════');
    console.log('  AUTO-HEAL — replaying flow to find and fix failures\n');

    const code = fs.readFileSync(specFile, 'utf8');
    const mapMatch = code.match(/const LOCATOR_MAP = (\{[\s\S]*?\});/);
    if (!mapMatch) { console.log('  ❌  No LOCATOR_MAP found.\n'); return false; }

    const locatorMap = JSON.parse(mapMatch[1]);
    const stepRegex = /\/\/ step (\d+): (.+)\n\s+(await [^\n]+)/g;
    const steps = [], healed = {};
    let m;
    while ((m = stepRegex.exec(code)) !== null)
        steps.push({ num: parseInt(m[1]), label: m[2], line: m[3].trim() });

    const healBrowser = await chromium.launch({ headless: true });
    const healContext = await healBrowser.newContext();
    const page = await healContext.newPage();

    try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
        console.log('  ❌  Could not navigate:', e.message);
        await healBrowser.close();
        return false;
    }

    try {
        for (const step of steps) {
            const key = `step${step.num}`;
            const exprs = locatorMap[key] || [];
            process.stdout.write(`  Step ${String(step.num).padStart(2)}: ${step.label.substring(0, 38).padEnd(38)} `);

            let ok = false;
            try {
                const F = Object.getPrototypeOf(async function () { }).constructor;
                await Promise.race([
                    new F('page', 'expect', step.line.replace(/^await\s+/, ''))(page, expect),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))
                ]);
                console.log('✅'); ok = true;
            } catch (_) { }

            if (ok) continue;
            console.log('❌');

            let fixed = null;
            for (const expr of exprs) {
                try {
                    const F = Object.getPrototypeOf(async function () { }).constructor;
                    const loc = await new F('page', `return ${expr}`)(page);
                    const vis = await loc.filter({ visible: true }).count();
                    if (vis === 1) {
                        const finalExpr = (await loc.count()) > 1
                            ? `${expr}.filter({ visible: true })`
                            : expr;
                        const actionPart = step.line.replace(/^await\s+/, '').replace(/page\.(getBy\S+|locator)\([^)]*\)/, '@@');
                        fixed = { expr: finalExpr, newLine: `await ${finalExpr}${actionPart.replace('@@', '')}` };
                        console.log(`       ★ healed → ${finalExpr}`);
                        break;
                    }
                } catch (_) { }
            }

            if (fixed) healed[key] = { ...fixed, stepNum: step.num, original: step.line };
            else console.log(`       ⚠️  no alternative worked`);
        }
    } catch (healErr) {
        console.error('  Heal error:', healErr.message);
    } finally {
        try { await healBrowser.close(); } catch (_) { }
    }

    if (!Object.keys(healed).length) {
        console.log('\n  ⚠️  Nothing could be healed — re-record the failing steps.\n');
        return false;
    }

    let healedCode = code;
    for (const [, h] of Object.entries(healed)) {
        const n = h.stepNum;
        healedCode = healedCode.replace(
            new RegExp(`(  // step ${n}: [^\\n]*\\n  )(await [^\\n]+)`),
            (_, cmt) => `${cmt}${h.newLine}`
        );
    }

    fs.writeFileSync(specFile, healedCode);
    console.log(`\n  ✅  Fixed ${Object.keys(healed).length} step(s) — saved to ${specFile}\n`);
    return true;
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
    console.log('\nLaunching browser...');
    const browser = await chromium.launch({ headless: false });
    const context = await browser.newContext();
    const page = await context.newPage();

    await injectCapture(context, (data) => {
        if (global.__onCapture) global.__onCapture(data);
    });

    console.log(`Going to ${url}...\n`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

    try {
        const steps = await doRecord(page);
        if (!steps || !steps.length) { console.log('\n  Nothing recorded.\n'); await browser.close(); rl.close(); return; }

        const confirmed = await doReview(steps);
        if (!confirmed.length) { console.log('\n  Nothing to run.\n'); await browser.close(); rl.close(); return; }

        const specFile = 'generated-test.spec.js';
        const code = buildTest(confirmed, url);
        fs.writeFileSync(specFile, code);
        console.log('\n════════════════════════════════════════════════════════');
        console.log(`  TEST GENERATED: ${specFile}`);
        console.log('════════════════════════════════════════════════════════\n');
        console.log(code);

        console.log('\n════════════════════════════════════════════════════════');
        console.log('  RUNNING TEST');
        console.log('════════════════════════════════════════════════════════\n');
        const passed = runTest(specFile);

        if (passed) {
            console.log('\n  ✅  ALL STEPS PASSED\n');
        } else {
            console.log('\n  ❌  Test failed — starting auto-heal...');
            const healed = await autoHeal(specFile, url);
            if (healed) {
                console.log('  Re-running healed test...\n');
                const passedAfter = runTest(specFile);
                console.log(passedAfter ? '\n  ✅  HEALED AND PASSING\n' : '\n  ⚠️  Still failing — re-record those steps.\n');
            }
        }

        console.log(`  Run again: npx playwright test ${specFile} --headed\n`);

    } catch (e) {
        console.error('\nError:', e.message, '\n', e.stack);
    } finally {
        try { await browser.close(); } catch (_) { }
        rl.close();
    }
})();