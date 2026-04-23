// Anthropic adapter — native fetch, no SDK required.

const API_VERSION = '2023-06-01';

async function complete({ prompt, model, key, maxTokens = 1024, timeoutMs = 10000 }) {
  // Anthropic requires max_tokens >= 1 but models like claude-haiku-4-5 error below 1024
  if (maxTokens < 1024) maxTokens = 1024;
  if (!key) return { ok: false, error: 'No Anthropic API key configured' };

  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         key,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, status: res.status,
        error: `Anthropic ${res.status}: ${body.substring(0, 200) || res.statusText}` };
    }

    const data = await res.json();
    const text = (data?.content?.[0]?.text || '').trim();
    const usage = {
      input:  data?.usage?.input_tokens  || 0,
      output: data?.usage?.output_tokens || 0,
    };
    return { ok: true, text, usage };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? `Timeout after ${timeoutMs}ms` : e.message };
  } finally { clearTimeout(t); }
}

async function testConnection({ key, model, timeoutMs = 8000 }) {
  const r = await complete({ prompt: 'Reply with OK', model, key, maxTokens: 10, timeoutMs });
  if (r.ok) return { ok: true };
  return { ok: false, error: r.error };
}

async function listModels(_args) {
  // Anthropic doesn't expose a public list-models endpoint on the same path.
  // Return the known catalogue so the UI can still populate the dropdown.
  const { KNOWN_MODELS } = require('./config');
  return { ok: true, models: KNOWN_MODELS.anthropic };
}

module.exports = { complete, testConnection, listModels };
