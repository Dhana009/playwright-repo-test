// Builds a compact semantic outline of the current page for LLM prompts.
// Each line is prefixed with [NN] so Stage-1 can reference elements by index.
// More token-efficient than dumping raw outerHTML.

const MAX_LINES = 80;

async function buildPageOutline(page) {
  return page.evaluate((maxLines) => {
    const lines = [];

    function textOf(el) {
      return (el.getAttribute('aria-label') ||
              el.getAttribute('placeholder') ||
              (el.innerText || '').trim().replace(/\s+/g, ' '))
        .substring(0, 40);
    }

    function addEl(el, depth) {
      if (lines.length >= maxLines) return;
      const indent = '  '.repeat(depth);
      const tag = el.tagName.toLowerCase();
      const testid = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || '';
      const role = el.getAttribute('role') || tag;
      const name = textOf(el);
      const id = el.id ? `#${el.id}` : '';
      const tidStr = testid ? ` [testid="${testid}"]` : '';
      const nameStr = name ? ` "${name}"` : '';
      const idx = lines.length + 1;
      lines.push(`[${String(idx).padStart(2)}] ${indent}<${role}${id}${tidStr}${nameStr}>`);
    }

    // Headings give structure context
    document.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
      if (lines.length >= maxLines) return;
      const text = (h.innerText || '').trim().substring(0, 60);
      if (text) {
        const idx = lines.length + 1;
        lines.push(`[${String(idx).padStart(2)}] ${h.tagName.toLowerCase()}: "${text}"`);
      }
    });

    if (lines.length) lines.push('---');

    // Landmark sections
    const landmarks = document.querySelectorAll(
      'header,nav,main,footer,section,article,[role="main"],[role="navigation"],[role="banner"]'
    );
    landmarks.forEach(lm => {
      if (lines.length >= maxLines) return;
      const tag = lm.tagName.toLowerCase();
      const label = lm.getAttribute('aria-label') || lm.getAttribute('aria-labelledby') || '';
      const idx = lines.length + 1;
      lines.push(`[${String(idx).padStart(2)}] [${tag}${label ? ` "${label}"` : ''}]`);

      lm.querySelectorAll('a,button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="option"],[tabindex]').forEach(el => {
        if (lines.length >= maxLines) return;
        const rect = el.getBoundingClientRect();
        if (!rect.width && !rect.height) return;
        addEl(el, 1);
      });
    });

    // Interactive elements NOT inside a landmark
    if (lines.length < maxLines) {
      document.querySelectorAll('button,a,input,select,textarea').forEach(el => {
        if (lines.length >= maxLines) return;
        if (el.closest('header,nav,main,footer,section,article')) return;
        const rect = el.getBoundingClientRect();
        if (!rect.width && !rect.height) return;
        addEl(el, 0);
      });
    }

    return lines.join('\n');
  }, MAX_LINES).catch(() => '');
}

// Extract the raw text of a specific line by index (1-based).
// Used by Stage-2 to get the element snippet for the focused prompt.
function getOutlineLine(outline, lineNum) {
  if (!outline || !lineNum) return '';
  const lines = outline.split('\n');
  return lines.find(l => l.startsWith(`[${String(lineNum).padStart(2)}]`) || l.startsWith(`[${lineNum}]`)) || '';
}

module.exports = { buildPageOutline, getOutlineLine };
