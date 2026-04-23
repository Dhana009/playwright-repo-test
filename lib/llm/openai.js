// OpenAI adapter — native fetch, no SDK required.

async function complete({ prompt, model, key, maxTokens = 100, timeoutMs = 10000 }) {
  if (!key) return { ok: false, error: 'No OpenAI API key configured' };

  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);

  // Determine the correct token limit parameter name for this model.
  // Legacy models (gpt-3.5, gpt-4 base, gpt-4-turbo) use max_tokens.
  // Modern models (gpt-4o*, gpt-4.1*, gpt-4.5*, o1/o3/o4*) use max_completion_tokens.
  // Unknown/future models: omit the param entirely to avoid 400 errors.
  let tokenParam = null;
  if (model) {
    if (/^gpt-3\.5|^gpt-4-turbo|^gpt-4$|^gpt-4\//.test(model)) tokenParam = 'max_tokens';
    else if (/^gpt-[0-9]|^o[0-9]|^chatgpt/.test(model)) tokenParam = 'max_completion_tokens';
    // else: unknown model — omit token param, use provider default
  }

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        [tokenParam]: maxTokens,
      }),
    });

    if (!res.ok) {
      let errMsg = res.statusText;
      try {
        const body = await res.json();
        errMsg = body?.error?.message || JSON.stringify(body).substring(0, 200);
      } catch (_) {
        errMsg = await res.text().catch(() => res.statusText);
      }
      return { ok: false, status: res.status, error: `OpenAI ${res.status}: ${errMsg.substring(0, 300)}` };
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

async function testConnection({ key, model, timeoutMs = 8000 }) {
  const r = await complete({ prompt: 'Reply with OK', model, key, maxTokens: 16, timeoutMs });
  if (r.ok) return { ok: true };
  return { ok: false, error: r.error };
}

async function listModels({ key, timeoutMs = 8000 }) {
  if (!key) return { ok: false, error: 'No key' };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      signal: ctl.signal,
      headers: { 'Authorization': `Bearer ${key}` },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const ids = (data?.data || [])
      .map(m => m.id)
      .filter(id => /^(gpt-|o[0-9]|chatgpt)/i.test(id))
      .sort();
    return { ok: true, models: ids };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Timeout' : e.message };
  } finally { clearTimeout(t); }
}

module.exports = { complete, testConnection, listModels };
