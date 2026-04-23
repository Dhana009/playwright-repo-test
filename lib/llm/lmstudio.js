// LM Studio adapter — OpenAI-compatible local API.
// Base URL defaults to http://localhost:1234/v1.
// No real API key needed; LM Studio ignores it.

async function complete({ prompt, model, url = 'http://localhost:1234/v1', maxTokens = 200, timeoutMs = 30000 }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);

  try {
    const res = await fetch(`${url}/chat/completions`, {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer lmstudio',
      },
      body: JSON.stringify({
        model: model || 'auto',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature: 0.1,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, status: res.status,
        error: `LMStudio ${res.status}: ${body.substring(0, 200) || res.statusText}` };
    }

    const data = await res.json();
    const text = (data?.choices?.[0]?.message?.content || '').trim();
    const usage = {
      input:  data?.usage?.prompt_tokens     || 0,
      output: data?.usage?.completion_tokens || 0,
    };
    return { ok: true, text, usage };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? `Timeout after ${timeoutMs}ms` : e.message };
  } finally { clearTimeout(t); }
}

async function testConnection({ url = 'http://localhost:1234/v1', timeoutMs = 8000 } = {}) {
  const r = await complete({ prompt: 'Reply with OK', model: 'auto', url, maxTokens: 5, timeoutMs });
  if (r.ok) return { ok: true };
  return { ok: false, error: r.error };
}

async function listModels({ url = 'http://localhost:1234/v1', timeoutMs = 8000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}/models`, {
      signal: ctl.signal,
      headers: { 'Authorization': 'Bearer lmstudio' },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const ids = (data?.data || []).map(m => m.id).sort();
    return { ok: true, models: ids };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Timeout' : e.message };
  } finally { clearTimeout(t); }
}

module.exports = { complete, testConnection, listModels };
