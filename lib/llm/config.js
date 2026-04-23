// LLM config store — .recorder-llm.json at project root, overridable by env vars.
//
// Shape on disk:
//   { provider: 'openai'|'anthropic'|'ollama',
//     model:    'gpt-4o-mini',
//     keys:     { openai: 'sk-...', anthropic: 'sk-ant-...' },
//     ollamaUrl:'http://localhost:11434' }
//
// Env overrides (never written back): OPENAI_API_KEY, ANTHROPIC_API_KEY,
// REC_LLM_PROVIDER, REC_LLM_MODEL, OLLAMA_URL.

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(process.cwd(), '.recorder-llm.json');

const DEFAULT_MODELS = {
  openai:    'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5-20251001',
  ollama:    'llama3.2',
  lmstudio:  'auto',
};

const KNOWN_MODELS = {
  openai:    [
    'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano',
    'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano',
    'gpt-4o', 'gpt-4o-mini',
    'gpt-4-turbo', 'gpt-4',
    'gpt-3.5-turbo',
  ],
  anthropic: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6', 'claude-opus-4-7'],
  ollama:    ['llama3.2', 'llama3.1', 'qwen2.5', 'mistral'],
  lmstudio:  ['auto'], // populated live from /v1/models
};

function defaults() {
  return {
    provider:     'openai',
    model:        DEFAULT_MODELS.openai,
    keys:         { openai: '', anthropic: '' },
    ollamaUrl:    'http://localhost:11434',
    lmstudioUrl:  'http://localhost:1234/v1',
  };
}

function readFile() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return null;
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) { return null; }
}

function writeFile(cfg) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function getConfig() {
  const file = readFile();
  const merged = { ...defaults(), ...(file || {}) };
  merged.keys = { ...defaults().keys, ...(file?.keys || {}) };

  // Env overrides — runtime only, never written back
  if (process.env.OPENAI_API_KEY)    merged.keys.openai    = process.env.OPENAI_API_KEY;
  if (process.env.ANTHROPIC_API_KEY) merged.keys.anthropic = process.env.ANTHROPIC_API_KEY;
  if (process.env.REC_LLM_PROVIDER)  merged.provider       = process.env.REC_LLM_PROVIDER;
  if (process.env.REC_LLM_MODEL)     merged.model          = process.env.REC_LLM_MODEL;
  if (process.env.OLLAMA_URL)        merged.ollamaUrl      = process.env.OLLAMA_URL;
  if (process.env.LMSTUDIO_URL)      merged.lmstudioUrl    = process.env.LMSTUDIO_URL;

  if (!merged.model && DEFAULT_MODELS[merged.provider]) merged.model = DEFAULT_MODELS[merged.provider];
  return merged;
}

function setConfig(partial) {
  const file = readFile() || {};
  const next = { ...defaults(), ...file, ...partial };
  if (partial.keys) next.keys = { ...(file.keys || {}), ...partial.keys };
  return writeFile(next);
}

function isConfigured(cfg = getConfig()) {
  if (cfg.provider === 'ollama')    return !!cfg.ollamaUrl;
  if (cfg.provider === 'lmstudio')  return !!cfg.lmstudioUrl;
  return !!(cfg.keys && cfg.keys[cfg.provider]);
}

function getProviderInfo(cfg = getConfig()) {
  return {
    provider: cfg.provider,
    model:    cfg.model,
    configured: isConfigured(cfg),
    hasKey:   !!(cfg.keys && cfg.keys[cfg.provider]),
    ollamaUrl: cfg.ollamaUrl,
    keyMasked: cfg.keys && cfg.keys[cfg.provider]
      ? '●●●●' + String(cfg.keys[cfg.provider]).slice(-4)
      : '',
  };
}

module.exports = {
  CONFIG_FILE,
  DEFAULT_MODELS,
  KNOWN_MODELS,
  defaults,
  getConfig,
  setConfig,
  isConfigured,
  getProviderInfo,
};
