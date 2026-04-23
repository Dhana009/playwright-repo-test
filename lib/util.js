// Pure helpers — no deps, no side effects.

function esc(s) {
  return (s || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"');
}

function normalizeFilePath(raw) {
  let p = (raw || '').trim();
  if (p.startsWith('file://')) p = p.slice(7);
  try { p = decodeURIComponent(p); } catch (_) {}
  return p;
}

function EMPTY_DATA() {
  return {
    tag: '', id: '', className: '', testid: '', text: '', placeholder: '',
    ariaLabel: '', role: '', inputType: '', name: '', href: '',
    dataAttrs: {}, siblingIndex: -1, parents: [], absoluteXPath: '',
  };
}

function slugify(name) {
  return ((name || 'session').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)) || 'session';
}

module.exports = { esc, normalizeFilePath, EMPTY_DATA, slugify };
