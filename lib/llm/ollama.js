// Ollama adapter — native fetch to local Ollama server.

function trimSlash(u) { return (u || '').replace(/\/+$/, ''); }

async function complete({ prompt, model, url, maxTokens = 100, timeoutMs = 20000 }) {
  const base = trimSlash(url || 'http://localhost:11434');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);

  try {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        options: { num_predict: maxTokens },
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, status: res.status,
        error: `Ollama ${res.status}: ${body.substring(0, 200) || res.statusText}` };
    }

    const data = await res.json();
    const text = (data?.response || '').trim();
    const usage = {
      input:  data?.prompt_eval_count || 0,
      output: data?.eval_count        || 0,
    };
    return { ok: true, text, usage };
  } catch (e) {
    const msg = e.name === 'AbortError' ? `Timeout after ${timeoutMs}ms` : e.message;
    return { ok: false, error: msg.includes('ECONNREFUSED') || msg.includes('fetch failed')
      ? `Ollama unreachable at ${base} — is it running? (try: ollama serve)` : msg };
  } finally { clearTimeout(t); }
}

async function testConnection({ url, model, timeoutMs = 8000 }) {
  const base = trimSlash(url || 'http://localhost:11434');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/tags`, { signal: ctl.signal });
    if (!res.ok) return { ok: false, error: `Ollama ${res.status}` };
    const data = await res.json();
    const models = (data?.models || []).map(m => m.name);
    if (model && !models.includes(model) && !models.some(m => m.startsWith(model + ':'))) {
      return { ok: false,
        error: `Model "${model}" not installed. Available: ${models.join(', ') || '(none)'}. Run: ollama pull ${model}`,
        models };
    }
    return { ok: true, models };
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'Timeout' : e.message;
    return { ok: false, error: msg.includes('ECONNREFUSED') || msg.includes('fetch failed')
      ? `Cannot reach Ollama at ${base}` : msg };
  } finally { clearTimeout(t); }
}

async function listModels({ url, timeoutMs = 8000 }) {
  const r = await testConnection({ url, timeoutMs });
  if (!r.ok) return r;
  return { ok: true, models: r.models || [] };
}

module.exports = { complete, testConnection, listModels };
