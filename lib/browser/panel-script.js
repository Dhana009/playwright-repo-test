// Browser-side script — injected into every page via context.addInitScript.
// Playwright serializes this function and runs it in the page, so NOTHING in here
// can reference Node modules, require(), or any Node-side state. Every value must
// be inlined (closures are lost on serialization).
//
// Pattern: this function contains the panel's CSS, HTML, and all event handlers.
// It exposes window.__recSetMode/Status/Step/Show*/AddHistory/... functions that
// Node calls via page.evaluate.

function panelScript() {
  // ── State ──────────────────────────────────────────────────────────────
  let currentMode = 'record'; // 'record' | 'replay' | 'idle'
  let tip = null, hoverEl = null;
  let reviewMarked = new Set();

  // ── CSS ────────────────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById('__rec_styles')) return;
    const s = document.createElement('style');
    s.id = '__rec_styles';
    s.textContent = `
      #__rec_panel {
        position:fixed; top:12px; right:12px; z-index:2147483647;
        background:#0d1b2a; color:#e0e6f0; font:12px/1.5 'Courier New',monospace;
        border-radius:10px; box-shadow:0 6px 32px rgba(0,0,0,0.75),0 0 0 1px rgba(30,58,95,0.8);
        padding:0; width:360px; min-width:280px; max-width:600px; user-select:none;
        border:1px solid #1e3a5f; overflow:hidden;
      }
      #__rec_panel * { box-sizing:border-box; }
      #__rec_header {
        display:flex; align-items:center; gap:8px; padding:8px 12px 6px;
        background:#0a1520; border-radius:10px 10px 0 0; cursor:move;
        border-bottom:1px solid #1e3a5f;
      }
      #__rec_blink {
        width:9px; height:9px; border-radius:50%; background:#f44336;
        animation:__rec_blink 1s infinite; flex-shrink:0;
      }
      @keyframes __rec_blink { 0%,100%{opacity:1} 50%{opacity:0.15} }
      #__rec_mode_label { font-weight:bold; font-size:11px; letter-spacing:1px; color:#90caf9; }
      #__rec_step_counter { margin-left:auto; font-size:11px; color:#546e7a; }
      #__rec_status_bar {
        padding:4px 12px; font-size:11px; background:#0f2030; color:#80cbc4;
        border-bottom:1px solid #1e3a5f; min-height:22px;
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
        transition:color 0.2s;
      }
      /* ── Record mode ── */
      #__rec_log {
        background:#071320; margin:8px; border-radius:4px;
        padding:4px 6px; font-size:10px; min-height:32px; max-height:80px;
        overflow-y:auto; color:#78909c; word-break:break-all;
      }
      #__rec_log div { margin-bottom:1px; }
      /* ── Replay mode ── */
      #__rec_replay_info {
        margin:8px; background:#071320; border-radius:4px; padding:6px 8px;
        font-size:11px; display:none;
      }
      #__rec_replay_info .ri-label { color:#546e7a; font-size:10px; margin-top:4px; }
      #__rec_replay_info .ri-val   { color:#b0bec5; word-break:break-all; }
      #__rec_replay_info .ri-locator { color:#64b5f6; font-size:10px; word-break:break-all; margin-top:2px; }
      #__rec_status_step { font-size:12px; font-weight:bold; }
      /* ── Buttons shared ── */
      .rec-btn-row { display:flex; gap:4px; padding:0 8px 4px; flex-wrap:wrap; }
      .rec-btn {
        background:#142338; color:#b0bec5; border:1px solid #1e3a5f;
        border-radius:4px; padding:3px 7px; cursor:pointer; font:11px monospace;
        flex:1 1 auto; text-align:center; transition:background 0.12s;
        white-space:nowrap;
      }
      .rec-btn:hover  { background:#1e3a5f; }
      .rec-btn.active { background:#1565c0; border-color:#42a5f5; color:#fff; }
      .rec-btn.green  { background:#1b5e20; border-color:#43a047; color:#a5d6a7; }
      .rec-btn.green:hover  { background:#2e7d32; }
      .rec-btn.yellow { background:#4e3b00; border-color:#f9a825; color:#ffe082; }
      .rec-btn.yellow:hover { background:#6d4c00; }
      .rec-btn.red    { background:#4a0e0e; border-color:#c62828; color:#ef9a9a; }
      .rec-btn.red:hover    { background:#6d1515; }
      .rec-btn.blue   { background:#0d2a4a; border-color:#1565c0; color:#90caf9; }
      .rec-btn.blue:hover   { background:#1565c0; }
      .rec-btn.purple { background:#2e1065; border-color:#6b21a8; color:#c084fc; }
      .rec-btn.purple:hover { background:#4c1d95; }
      .rec-divider { height:1px; background:#1e3a5f; margin:4px 8px; }
      /* ── Intent Overlay ── */
      #__rec_intent_overlay {
        display:none; position:fixed; inset:0; z-index:2147483647;
        background:rgba(0,0,0,0.82); align-items:center; justify-content:center;
      }
      #__rec_intent_overlay.open { display:flex; }
      #__rec_intent_card {
        background:#071320; border:1px solid #6b21a8; border-radius:8px;
        width:min(640px,94vw); max-height:90vh; display:flex; flex-direction:column;
        font:12px/1.5 monospace; color:#e0e6f0; overflow:hidden;
        box-shadow:0 8px 40px rgba(107,33,168,0.5);
      }
      #__rec_intent_card .io-header {
        display:flex; align-items:center; gap:6px;
        padding:8px 12px; border-bottom:1px solid #1e3a5f;
        background:#0a1a2e; flex-shrink:0;
      }
      #__rec_intent_card .io-title { flex:1; color:#c084fc; font-weight:bold; font-size:13px; }
      #__rec_intent_card .io-cost  { color:#546e7a; font-size:10px; }
      #__rec_intent_card .io-close {
        background:none; border:none; color:#546e7a; font-size:16px;
        cursor:pointer; padding:0 4px; line-height:1;
      }
      #__rec_intent_card .io-close:hover { color:#ef5350; }
      #__rec_intent_card .io-controls {
        display:flex; gap:6px; align-items:center; padding:8px 12px;
        border-bottom:1px solid #1e3a5f; flex-shrink:0; flex-wrap:wrap;
      }
      #__rec_intent_card .io-controls label { color:#90caf9; font-size:10px; }
      #__rec_intent_card .io-controls select,
      #__rec_intent_card .io-controls input[type=text] {
        background:#0a1a2e; border:1px solid #1e3a5f; border-radius:3px;
        color:#e0e6f0; font:11px monospace; padding:3px 6px;
      }
      #__rec_intent_card .io-controls select:focus,
      #__rec_intent_card .io-controls input[type=text]:focus { border-color:#6b21a8; outline:none; }
      #__rec_intent_card .io-textarea-row {
        display:flex; gap:6px; padding:8px 12px; border-bottom:1px solid #1e3a5f; flex-shrink:0;
      }
      #__rec_intent_input {
        flex:1; background:#0a1a2e; border:1px solid #6b21a8; border-radius:4px;
        color:#e0e6f0; font:12px monospace; padding:6px 8px; resize:none; height:54px;
        outline:none;
      }
      #__rec_intent_input:focus { border-color:#a855f7; }
      #__rec_intent_card .io-find-btn {
        align-self:flex-end; padding:6px 14px; white-space:nowrap;
      }
      #__rec_intent_log {
        flex:1; overflow-y:auto; padding:8px 12px; min-height:120px; max-height:280px;
        background:#040d18; font:10px/1.6 monospace;
      }
      #__rec_intent_log .il-line { display:flex; gap:6px; padding:1px 0; }
      #__rec_intent_log .il-info    { color:#90caf9; }
      #__rec_intent_log .il-success { color:#66bb6a; }
      #__rec_intent_log .il-warn    { color:#ffa726; }
      #__rec_intent_log .il-error   { color:#ef9a9a; }
      #__rec_intent_log .il-question{ color:#ce93d8; font-weight:bold; }
      #__rec_intent_ask {
        display:none; padding:8px 12px; background:#1a0a2e;
        border-top:1px solid #6b21a8; flex-shrink:0;
      }
      #__rec_intent_ask .ia-q  { color:#ce93d8; margin-bottom:6px; font-size:11px; }
      #__rec_intent_ask .ia-choices { display:flex; gap:6px; flex-wrap:wrap; }
      #__rec_intent_result_row {
        display:none; padding:8px 12px; background:#0d1f0d;
        border-top:1px solid #2e7d32; flex-shrink:0;
      }
      #__rec_intent_result_row .ir-expr {
        color:#a5d6a7; font:11px monospace; word-break:break-all; margin-bottom:6px;
      }
      #__rec_intent_result_row .ir-low { color:#ffa726; font-size:10px; margin-bottom:4px; }
      #__rec_intent_result_row .ir-actions { display:flex; gap:6px; }
      /* Config row inside overlay */
      #__rec_intent_config_row {
        display:none; padding:10px 12px; background:#071a30;
        border-top:1px solid #1e3a5f; flex-shrink:0; flex-direction:column; gap:8px;
      }
      #__rec_intent_config_row.open { display:flex; }
      #__rec_intent_config_row .icr-field { display:flex; flex-direction:column; gap:3px; }
      #__rec_intent_config_row .icr-field label { color:#90caf9; font-size:10px; }
      #__rec_intent_config_row .icr-field select,
      #__rec_intent_config_row .icr-field input {
        width:100%; box-sizing:border-box;
        background:#0a1a2e; border:1px solid #1e3a5f; border-radius:3px;
        color:#e0e6f0; font:12px monospace; padding:5px 8px;
      }
      #__rec_intent_config_row .icr-field input:focus,
      #__rec_intent_config_row .icr-field select:focus { border-color:#6b21a8; outline:none; }
      #__rec_intent_config_row .icr-btns { display:flex; gap:6px; align-items:center; margin-top:2px; }
      #__rec_intent_config_row .icr-btns span { font-size:10px; color:#90caf9; }
      /* ── File chooser ── */
      #__rec_file_chooser {
        display:none; margin:0 8px 4px; background:#071320;
        border:1px solid #f9a825; border-radius:4px; padding:6px;
      }
      #__rec_file_chooser .fc-label { color:#ffe082; font-size:10px; margin-bottom:4px; }
      #__rec_file_input {
        width:100%; background:#0a1a2e; border:1px solid #1e3a5f; border-radius:3px;
        color:#e0e6f0; font:11px monospace; padding:4px 6px; margin-bottom:4px;
      }
      /* ── Startup overlay ── */
      #__rec_startup_section {
        display:none; padding:6px 8px 8px;
      }
      #__rec_startup_info {
        color:#90caf9; font-size:11px; text-align:center; margin-bottom:6px;
        padding:4px; background:#071320; border-radius:4px;
      }
      /* ── Review section ── */
      #__rec_review_section { display:none; padding:0 8px 8px; }
      #__rec_review_title {
        color:#90caf9; font-size:11px; font-weight:bold; margin:4px 0;
      }
      #__rec_review_list {
        max-height:140px; overflow-y:auto; background:#071320; border-radius:4px;
        padding:4px; margin-bottom:6px;
      }
      .review-item {
        display:flex; align-items:center; gap:4px; padding:2px 4px;
        border-radius:3px; font-size:10px; color:#b0bec5;
      }
      .review-item:hover { background:#0d2a4a; }
      .review-item.marked { background:#4a0e0e; color:#ef9a9a; }
      .review-item.marked .ri-text { text-decoration:line-through; }
      .ri-trash {
        background:none; border:none; color:#546e7a; cursor:pointer;
        font-size:11px; padding:0 2px; flex-shrink:0; line-height:1;
      }
      .review-item.marked .ri-trash { color:#ef9a9a; }
      .ri-text { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      /* ── Resize handles ── */
      .rec-resize-handle {
        position:absolute; width:12px; height:12px; z-index:2147483648;
        background:transparent;
      }
      .rec-resize-se { bottom:0; right:0; cursor:se-resize; background:rgba(30,58,95,0.6); border-radius:0 0 10px 0; }
      .rec-resize-sw { bottom:0; left:0;  cursor:sw-resize; background:rgba(30,58,95,0.6); border-radius:0 0 0 10px; }
      .rec-resize-ne { top:0;   right:0;  cursor:ne-resize; }
      .rec-resize-s  { bottom:0; left:12px; right:12px; height:6px; cursor:s-resize; background:rgba(30,58,95,0.4); }
      /* ── Session list (startup) ── */
      #__rec_session_items {
        max-height:120px; overflow-y:auto; background:#071320;
        border-radius:4px; padding:3px; margin-bottom:4px;
      }
      .session-item {
        display:flex; align-items:center; gap:4px; padding:3px 5px;
        border-radius:3px; font-size:10px; color:#b0bec5; cursor:pointer;
      }
      .session-item:hover { background:#0d2a4a; }
      .session-item.selected { background:#0d2a4a; border:1px solid #1565c0; }
      .si-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .si-count { color:#546e7a; flex-shrink:0; font-size:9px; margin-right:2px; }
      .si-del { background:none; border:none; color:#2e4050; cursor:pointer; font-size:10px; padding:0 2px; flex-shrink:0; line-height:1; }
      .si-del:hover { color:#ef9a9a; }
      /* ── Save-as section ── */
      #__rec_saveas_section { display:none; padding:6px 8px 8px; }
      #__rec_saveas_label { color:#90caf9; font-size:11px; font-weight:bold; margin-bottom:4px; }
      #__rec_saveas_name {
        display:block; width:100%; background:#0a1a2e; border:1px solid #1e3a5f;
        border-radius:3px; color:#e0e6f0; font:11px monospace; padding:3px 6px; margin-bottom:4px;
      }
      /* ── History list ── */
      .hist-item {
        display:flex; align-items:center; gap:3px; padding:1px 2px;
        color:#546e7a; font-size:10px;
      }
      .hist-item .hi-trash {
        background:none; border:none; color:#2e4050; cursor:pointer;
        font-size:10px; padding:0 1px; flex-shrink:0; line-height:1;
      }
      .hist-item .hi-trash:hover { color:#ef9a9a; }
      .hi-text { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .hist-item .hi-unskip {
        background:none; border:1px solid #1565c0; color:#90caf9;
        cursor:pointer; font-size:10px; padding:0 3px; flex-shrink:0;
        line-height:1; border-radius:2px;
      }
      .hist-item .hi-unskip:hover { background:#1565c0; color:#fff; }
      /* ── Tooltip ── */
      .__rec_h { outline:2px solid #2979ff!important; outline-offset:2px!important;
        background:rgba(41,121,255,0.07)!important; cursor:crosshair!important; }
      #__rec_tip { position:fixed; bottom:16px; left:50%; transform:translateX(-50%);
        background:#0d1b2a; color:#e0e6f0; font:12px/1.4 monospace; padding:5px 12px;
        border-radius:6px; z-index:2147483646; pointer-events:none; white-space:nowrap;
        max-width:90vw; overflow:hidden; text-overflow:ellipsis; border:1px solid #1e3a5f; }
      /* ── Recovery bar (below status, above LLM badge) ── */
      #__rec_recovery_bar {
        display:none; padding:3px 8px; background:#0a1a2e;
        border-bottom:1px solid #1e3a5f;
      }
      #__rec_recovery_bar.show { display:block; }
      #__rec_recovery_bar .rec-btn-row { padding:0; }
      /* ── LLM badge ── */
      #__rec_llm_badge {
        display:flex; align-items:center; gap:6px;
        padding:4px 10px; background:#0a1520; color:#b0bec5;
        font-size:10px; cursor:pointer; border-bottom:1px solid #1e3a5f;
        transition:background 0.15s;
      }
      #__rec_llm_badge:hover { background:#13243a; }
      #__rec_llm_badge .lb-icon { font-size:12px; }
      #__rec_llm_badge .lb-provider { color:#90caf9; font-weight:bold; }
      #__rec_llm_badge .lb-status-ok  { color:#66bb6a; }
      #__rec_llm_badge .lb-status-bad { color:#ef9a9a; }
      #__rec_llm_badge .lb-usage { color:#546e7a; margin-left:auto; }
      #__rec_llm_badge .lb-gear {
        background:#142338; border:1px solid #1e3a5f; border-radius:3px;
        padding:1px 5px; color:#90caf9; font-size:10px;
      }
      #__rec_llm_badge:hover .lb-gear { background:#1e3a5f; }
      /* ── LLM config section ── */
      #__rec_llm_config {
        display:none; padding:8px 10px; background:#071320;
        border-bottom:1px solid #1e3a5f; font-size:11px;
      }
      #__rec_llm_config .llmc-title {
        color:#90caf9; font-weight:bold; font-size:11px;
        margin-bottom:6px; display:flex; align-items:center; gap:6px;
      }
      #__rec_llm_config .llmc-title .llmc-x {
        margin-left:auto; background:none; border:none; color:#546e7a;
        cursor:pointer; font-size:14px; padding:0 4px; line-height:1;
      }
      #__rec_llm_config .llmc-title .llmc-x:hover { color:#ef5350; }
      #__rec_llm_config label {
        display:block; color:#78909c; font-size:10px;
        margin:4px 0 2px;
      }
      #__rec_llm_config select,
      #__rec_llm_config input {
        width:100%; background:#0a1a2e; border:1px solid #1e3a5f;
        border-radius:3px; color:#e0e6f0; font:11px monospace;
        padding:4px 6px;
      }
      #__rec_llm_config select:focus,
      #__rec_llm_config input:focus { border-color:#42a5f5; outline:none; }
      #__rec_llm_config .llmc-key-row {
        display:flex; gap:4px; align-items:center;
      }
      #__rec_llm_config .llmc-key-row input { flex:1; }
      #__rec_llm_config .llmc-key-hint {
        color:#546e7a; font-size:9px; margin-top:2px;
      }
      #__rec_llm_config .llmc-actions {
        display:flex; gap:4px; margin-top:8px; flex-wrap:wrap;
      }
      #__rec_llm_config .llmc-actions .rec-btn { flex:1 1 auto; }
      #__rec_llm_status {
        margin-top:6px; padding:5px 8px; border-radius:3px;
        font-size:10px; min-height:18px; display:none;
        word-break:break-word;
      }
      #__rec_llm_status.info    { display:block; background:#0d2a4a; color:#90caf9; border:1px solid #1565c0; }
      #__rec_llm_status.success { display:block; background:#0d3a1f; color:#a5d6a7; border:1px solid #43a047; }
      #__rec_llm_status.error   { display:block; background:#3a0d0d; color:#ef9a9a; border:1px solid #c62828; }
      #__rec_llm_recovery {
        display:none; margin-top:6px;
      }
      #__rec_llm_recovery.show { display:flex; gap:4px; flex-wrap:wrap; }
      #__rec_llm_config .llmc-path {
        color:#37474f; font-size:9px; margin-top:6px; font-style:italic;
        word-break:break-all;
      }
      /* ── Steps overlay (replay) ── */
      .so-row {
        display:flex; align-items:center; gap:4px; padding:2px 2px;
        border-radius:3px; font-size:10px; color:#b0bec5; cursor:default;
      }
      .so-row:hover { background:#0d2a4a; }
      .so-row.so-current { background:#0d3a1f; color:#a5d6a7; }
      .so-drag { cursor:grab; color:#37474f; font-size:12px; padding:0 2px; flex-shrink:0; }
      .so-drag:hover { color:#90caf9; }
      .so-cb { flex-shrink:0; cursor:pointer; }
      .so-text { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .so-del { background:none; border:none; color:#2e4050; cursor:pointer; font-size:10px; padding:0 2px; flex-shrink:0; }
      .so-del:hover { color:#ef9a9a; }
      /* ── Review checkboxes ── */
      .ri-cb { flex-shrink:0; cursor:pointer; margin-right:2px; }
      /* ── Chain Builder ── */
      #__rec_chain_builder {
        display:none; margin:0 8px 6px; background:#071320;
        border:1px solid #f9a825; border-radius:4px; padding:6px 8px;
      }
      #__rec_chain_builder.show { display:block; }
      #__rec_chain_builder .cb-title {
        color:#ffe082; font-size:10px; font-weight:bold; margin-bottom:6px;
        display:flex; align-items:center; gap:6px;
      }
      #__rec_chain_builder label { display:block; color:#78909c; font-size:10px; margin:4px 0 2px; }
      #__rec_chain_builder select,
      #__rec_chain_builder input {
        width:100%; background:#0a1a2e; border:1px solid #1e3a5f;
        border-radius:3px; color:#e0e6f0; font:11px monospace; padding:3px 6px;
      }
      #__rec_chain_builder select:focus,
      #__rec_chain_builder input:focus { border-color:#f9a825; outline:none; }
      #__rec_chain_preview {
        margin-top:6px; padding:4px 6px; background:#0a1520;
        border:1px solid #1e3a5f; border-radius:3px;
        font:10px monospace; color:#90caf9; word-break:break-all; min-height:18px;
      }
    `;
    document.head.appendChild(s);
  }

  // ── Panel HTML ─────────────────────────────────────────────────────────
  function injectPanel() {
    if (document.getElementById('__rec_panel')) return;
    injectStyles();
    const panel = document.createElement('div');
    panel.id = '__rec_panel';
    panel.innerHTML = `
      <div id="__rec_header">
        <span id="__rec_blink"></span>
        <span id="__rec_mode_label">REC</span>
        <span id="__rec_step_counter">step 0</span>
      </div>
      <div id="__rec_status_bar">Ready</div>

      <!-- RECOVERY bar — shown on any failure with actionable buttons -->
      <div id="__rec_recovery_bar"></div>

      <!-- LLM badge — always visible, clickable to open config -->
      <div id="__rec_llm_badge" title="Click to configure LLM provider">
        <span class="lb-icon">🤖</span>
        <span class="lb-label">LLM:</span>
        <span class="lb-provider">loading...</span>
        <span class="lb-state">…</span>
        <span class="lb-usage"></span>
        <span class="lb-gear">⚙</span>
      </div>

      <!-- LLM config section — hidden until badge is clicked -->
      <div id="__rec_llm_config">
        <div class="llmc-title">
          <span>🤖 Configure LLM</span>
          <button class="llmc-x" id="__rec_btn_llm_close" title="Close">✖</button>
        </div>
        <label>Provider</label>
        <select id="__rec_llm_provider">
          <option value="openai">OpenAI (cloud, paid)</option>
          <option value="anthropic">Anthropic (cloud, paid)</option>
          <option value="ollama">Ollama (local, free)</option>
        </select>
        <label>Model</label>
        <select id="__rec_llm_model"></select>
        <div id="__rec_llm_custom_row" style="display:none;margin-top:6px">
          <input type="text" id="__rec_llm_custom_input" placeholder="Enter custom model name" style="width:100%;box-sizing:border-box;margin-bottom:4px">
          <div style="display:flex;gap:4px">
            <button class="rec-btn green" id="__rec_btn_llm_custom_ok">Use</button>
            <button class="rec-btn"       id="__rec_btn_llm_custom_cancel">Cancel</button>
          </div>
        </div>
        <div id="__rec_llm_key_section">
          <label id="__rec_llm_key_label">API Key</label>
          <div class="llmc-key-row">
            <input type="password" id="__rec_llm_key" placeholder="sk-...">
            <button class="rec-btn" id="__rec_btn_llm_show_key" title="Show/hide">👁</button>
            <button class="rec-btn red" id="__rec_btn_llm_clear_key" title="Clear stored key">🗑</button>
          </div>
          <div class="llmc-key-hint" id="__rec_llm_key_hint">Key is stored in .recorder-llm.json (gitignore it)</div>
        </div>
        <div id="__rec_llm_ollama_section" style="display:none">
          <label>Ollama URL</label>
          <input type="text" id="__rec_llm_ollama_url" placeholder="http://localhost:11434">
          <div class="llmc-key-hint">Install Ollama from ollama.com, then: <code>ollama pull llama3.2</code></div>
        </div>
        <div id="__rec_llm_status"></div>
        <div id="__rec_llm_recovery"></div>
        <div class="llmc-actions">
          <button class="rec-btn blue"  id="__rec_btn_llm_test">🔌 Test</button>
          <button class="rec-btn"       id="__rec_btn_llm_refresh">🔄 List Models</button>
          <button class="rec-btn green" id="__rec_btn_llm_save">💾 Save</button>
          <button class="rec-btn"       id="__rec_btn_llm_cancel">Cancel</button>
        </div>
        <div class="llmc-path" id="__rec_llm_config_path"></div>
      </div>

      <!-- CHAIN BUILDER — shown when no unique locator found during recording -->
      <div id="__rec_chain_builder">
        <div class="cb-title">🔗 Chain Builder — refine locator</div>
        <label>Base selector</label>
        <select id="__rec_chain_base"></select>
        <label>Filter (optional)</label>
        <input type="text" id="__rec_chain_filter" placeholder='.filter({hasText:"..."}) or leave blank'>
        <label>Disambiguate (optional)</label>
        <select id="__rec_chain_nth">
          <option value="">— none —</option>
          <option value=".first()">.first()</option>
          <option value=".last()">.last()</option>
          <option value=".nth(0)">.nth(0)</option>
          <option value=".nth(1)">.nth(1)</option>
          <option value=".nth(2)">.nth(2)</option>
          <option value=".nth(3)">.nth(3)</option>
        </select>
        <div id="__rec_chain_preview">—</div>
        <div class="rec-btn-row" style="padding:4px 0 0;gap:4px">
          <button class="rec-btn green" id="__rec_btn_chain_use">✓ Use This</button>
          <button class="rec-btn"       id="__rec_btn_chain_skip">Skip (no locator)</button>
          <button class="rec-btn red"   id="__rec_btn_chain_cancel">✖ Cancel step</button>
        </div>
      </div>

      <!-- RECORD mode: log -->
      <div id="__rec_log"><div style="color:#37474f">No steps yet</div></div>

      <!-- REPLAY mode: step info -->
      <div id="__rec_replay_info">
        <div id="__rec_replay_step_header" style="color:#90caf9;font-weight:bold;margin-bottom:4px"></div>
        <div class="ri-label">Type</div>   <div class="ri-val"  id="ri_type"></div>
        <div class="ri-label">Element</div><div class="ri-val"  id="ri_preview"></div>
        <div class="ri-label">Locator</div><div class="ri-locator" id="ri_locator"></div>
        <div style="margin-top:4px;font-weight:bold" id="ri_status"></div>
        <div class="ri-label" style="margin-top:6px">Override Locator</div>
        <div style="display:flex;gap:4px;margin-top:2px">
          <input type="text" id="__rec_locator_override" placeholder="page.locator('...')" style="flex:1;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:10px monospace;padding:3px 5px;">
          <button class="rec-btn blue" id="__rec_btn_apply_locator" style="flex:0 0 auto;padding:3px 7px;font-size:10px">Apply</button>
        </div>
        <div id="__rec_llm_stats" style="margin-top:4px;font-size:10px;color:#546e7a;text-align:right"></div>
        <!-- LLM explanation panel — shown after Ask LLM / Suggest Wait -->
        <div id="__rec_llm_explain" style="display:none;margin-top:6px;padding:5px 7px;background:#071320;border:1px solid #1565c0;border-radius:4px;">
          <div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;">
            <span id="__rec_llm_explain_title" style="font-size:10px;color:#90caf9;font-weight:bold;flex:1;">🤖 LLM</span>
            <button class="rec-btn" id="__rec_btn_llm_explain_copy" style="font-size:9px;padding:1px 5px;flex:0 0 auto;">📋 Copy</button>
            <button class="rec-btn" id="__rec_btn_llm_explain_dismiss" style="font-size:9px;padding:1px 5px;flex:0 0 auto;">✖</button>
          </div>
          <div id="__rec_llm_explain_text" style="font-size:10px;color:#b0bec5;word-break:break-word;white-space:pre-wrap;max-height:80px;overflow-y:auto;"></div>
          <div id="__rec_llm_explain_actions" style="display:none;margin-top:4px;"></div>
        </div>
      </div>

      <!-- FILE CHOOSER input -->
      <div id="__rec_file_chooser">
        <div class="fc-label">📁 FILE CHOOSER — paste local path (file:// and %20 auto-fixed)</div>
        <input type="text" id="__rec_file_input" placeholder="/Users/you/Downloads/file.pdf">
        <div class="rec-btn-row" style="padding:0">
          <button class="rec-btn green" id="__rec_btn_setfile">Set File</button>
          <button class="rec-btn red"   id="__rec_btn_cancelfile">Cancel Upload</button>
        </div>
      </div>

      <!-- STARTUP section (shown when saved sessions exist) -->
      <div id="__rec_startup_section">
        <div id="__rec_startup_info" style="color:#90caf9;font-size:10px;text-align:center;padding:3px 4px;background:#071320;border-radius:4px;margin-bottom:4px;">Sessions</div>
        <div id="__rec_session_items"></div>
        <div class="rec-btn-row" style="padding:0">
          <button class="rec-btn blue" id="__rec_btn_startup_record">● Record New</button>
          <button class="rec-btn red"  id="__rec_btn_startup_quit">✖ Quit</button>
        </div>
      </div>

      <!-- SAVE-AS section (shown after recording completes) -->
      <div id="__rec_saveas_section">
        <div id="__rec_saveas_label">💾 Save recording as:</div>
        <input type="text" id="__rec_saveas_name" placeholder="e.g. login-flow">
        <div class="rec-btn-row" style="padding:0">
          <button class="rec-btn green" id="__rec_btn_saveas_save">💾 Save</button>
          <button class="rec-btn" id="__rec_btn_saveas_skip">Skip</button>
        </div>
      </div>

      <!-- REVIEW section -->
      <div id="__rec_review_section">
        <div id="__rec_review_title">Review Steps</div>
        <div id="__rec_review_list"></div>
        <div class="rec-btn-row" style="padding:0">
          <button class="rec-btn green" id="__rec_btn_review_keep">✅ Keep All</button>
          <button class="rec-btn red"   id="__rec_btn_review_remove">🗑 Remove Marked</button>
          <button class="rec-btn blue"  id="__rec_btn_review_saveas">💾 Save Selected</button>
        </div>
      </div>

      <!-- SESSION control (shown after test run) -->
      <div id="__rec_session_section" style="display:none;padding:6px 8px 8px;">
        <div id="__rec_session_info" style="color:#90caf9;font-size:11px;text-align:center;margin-bottom:6px;padding:4px;background:#071320;border-radius:4px;"></div>
        <div class="rec-btn-row" style="padding:0">
          <button class="rec-btn green" id="__rec_btn_session_replay">↩ Replay</button>
          <button class="rec-btn blue"  id="__rec_btn_session_record">● Record New</button>
          <button class="rec-btn red"   id="__rec_btn_session_close">✖ Close</button>
        </div>
      </div>

      <div class="rec-divider"></div>

      <!-- RECORD mode buttons -->
      <div id="__rec_record_section">
        <div class="rec-btn-row">
          <button class="rec-btn active" data-mode="click">Click</button>
          <button class="rec-btn" data-mode="assert-visible">Assert Vis</button>
          <button class="rec-btn" data-mode="assert-text">Assert Txt</button>
          <button class="rec-btn" data-mode="assert-enabled">Assert En</button>
          <button class="rec-btn" data-mode="assert-extract">Extract Txt</button>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn" data-mode="hover">Hover</button>
          <button class="rec-btn" data-mode="dblclick">Dbl Click</button>
          <button class="rec-btn" data-mode="rightclick">Right Click</button>
          <button class="rec-btn" data-mode="scroll">Scroll To</button>
          <button class="rec-btn" data-mode="focus">Focus</button>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn" data-mode="drag">↔ Drag</button>
          <button class="rec-btn blue" id="__rec_btn_type_text">⌨ Type Text</button>
          <button class="rec-btn blue" id="__rec_btn_press_key">⌨ Press Key</button>
          <button class="rec-btn blue" data-wait="1000">⏱ 1s</button>
          <button class="rec-btn blue" data-wait="3000">⏱ 3s</button>
          <button class="rec-btn blue" data-wait="10000">⏱ 10s</button>
          <button class="rec-btn blue" id="__rec_btn_customwait">⏱ ?</button>
        </div>
        <!-- Type Text inline input -->
        <div id="__rec_typetext_row" style="display:none;padding:0 8px 4px;">
          <input type="text" id="__rec_typetext_value"
            style="width:calc(100% - 54px);background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;"
            placeholder="Text to type (pressSequentially)">
          <button class="rec-btn green" id="__rec_btn_typetext_set" style="margin-left:2px;padding:2px 6px;">✓</button>
        </div>
        <!-- Press Key inline input -->
        <div id="__rec_presskey_row" style="display:none;padding:0 8px 4px;">
          <input type="text" id="__rec_presskey_value"
            style="width:calc(100% - 54px);background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;"
            placeholder="e.g. Enter, Escape, Tab, ArrowDown">
          <button class="rec-btn green" id="__rec_btn_presskey_set" style="margin-left:2px;padding:2px 6px;">✓</button>
        </div>
        <!-- Tier-2 assertions (collapsible) -->
        <div class="rec-btn-row">
          <button class="rec-btn" data-mode="assert-hidden">Assert Hid</button>
          <button class="rec-btn" data-mode="assert-value">Assert Val</button>
          <button class="rec-btn" data-mode="assert-checked">Assert Chk</button>
          <button class="rec-btn" data-mode="assert-disabled">Assert Dis</button>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn" data-mode="assert-editable">Assert Edit</button>
          <button class="rec-btn" data-mode="assert-focused">Assert Foc</button>
          <button class="rec-btn" data-mode="assert-empty">Assert Emp</button>
          <button class="rec-btn blue" id="__rec_btn_assert_count">Assert Cnt</button>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn blue" id="__rec_btn_assert_url">Assert URL</button>
          <button class="rec-btn blue" id="__rec_btn_assert_title">Assert Title</button>
          <button class="rec-btn" data-mode="assert-inviewport">InViewport</button>
        </div>
        <!-- Assert Count inline input -->
        <div id="__rec_assertcount_row" style="display:none;padding:0 8px 4px;">
          <input type="number" id="__rec_assertcount_value" min="0" placeholder="expected count"
            style="width:calc(100% - 54px);background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;">
          <button class="rec-btn green" id="__rec_btn_assertcount_set" style="margin-left:2px;padding:2px 6px;">✓</button>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn blue" data-mode="wait-for">Wait Elem</button>
          <button class="rec-btn blue" id="__rec_btn_wait_text">Wait Text</button>
          <button class="rec-btn blue" id="__rec_btn_wait_url">Wait URL</button>
        </div>
        <!-- Smart wait input — shown when Wait Text or Wait URL is clicked -->
        <div id="__rec_smartwait_row" style="display:none;padding:0 8px 4px;display:none;">
          <input type="text" id="__rec_smartwait_value"
            style="width:calc(100% - 54px);background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;"
            placeholder="text or URL pattern...">
          <button class="rec-btn green" id="__rec_btn_smartwait_set" style="margin-left:2px;padding:2px 6px;">✓</button>
        </div>
        <!-- Intent-driven LLM locator row -->
        <div class="rec-btn-row">
          <button class="rec-btn purple" id="__rec_btn_intent">🧠 Intent</button>
        </div>
        <div id="__rec_intent_row" style="display:none;flex-direction:column;gap:4px;padding:4px 8px;">
          <div style="display:flex;gap:4px;align-items:center;">
            <button class="rec-btn purple" id="__rec_btn_intent_pick" style="padding:2px 6px;font-size:10px;">🎯 Pick element</button>
            <span id="__rec_intent_picked" style="flex:1;font:10px monospace;color:#c084fc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">(no element — describe only)</span>
            <button class="rec-btn" id="__rec_btn_intent_clear" style="padding:2px 6px;font-size:10px;" title="Clear picked element">✕</button>
          </div>
          <div style="display:flex;gap:4px;align-items:flex-start;">
            <textarea id="__rec_intent_value" rows="2"
              style="flex:1;background:#0a1a2e;border:1px solid #6b21a8;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:4px 6px;resize:vertical;"
              placeholder="Describe in plain English — e.g. 'wait for the success toast to appear' or 'click the third delete icon in this table'"></textarea>
            <div style="display:flex;flex-direction:column;gap:2px;">
              <button class="rec-btn purple" id="__rec_btn_intent_send" style="padding:2px 8px;font-size:11px;">▶ Submit</button>
              <button class="rec-btn" id="__rec_btn_intent_cancel" style="padding:2px 8px;font-size:10px;">Cancel</button>
            </div>
          </div>
        </div>
        <!-- Intent agentic status + inline input prompt -->
        <div id="__rec_intent_status" style="display:none;padding:4px 8px;background:#1a0a2e;border:1px solid #6b21a8;border-radius:4px;margin:0 8px 4px;font:10px monospace;color:#c084fc;word-break:break-all;"></div>
        <div id="__rec_intent_askinput" style="display:none;padding:4px 8px;background:#0a1a2e;border:1px solid #a855f7;border-radius:4px;margin:0 8px 4px;font:10px monospace;color:#e0e6f0;">
          <div id="__rec_intent_askinput_q" style="margin-bottom:4px;color:#c084fc;"></div>
          <div style="display:flex;gap:4px;">
            <input type="text" id="__rec_intent_askinput_v"
              style="flex:1;background:#0a1a2e;border:1px solid #6b21a8;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;">
            <button class="rec-btn green" id="__rec_btn_intent_askinput_ok" style="padding:2px 8px;font-size:10px;">OK</button>
            <button class="rec-btn" id="__rec_btn_intent_askinput_skip" style="padding:2px 8px;font-size:10px;">Skip</button>
          </div>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn yellow" id="__rec_btn_pause">Pause</button>
          <button class="rec-btn green"  id="__rec_btn_done">Done</button>
          <button class="rec-btn red"    id="__rec_btn_cancel">Cancel</button>
        </div>
      </div>

      <!-- REPLAY mode buttons -->
      <div id="__rec_replay_section" style="display:none">
        <div class="rec-btn-row">
          <button class="rec-btn"        id="__rec_btn_back">◀ Back</button>
          <button class="rec-btn green"  id="__rec_btn_execute">▶ Execute</button>
          <button class="rec-btn red"    id="__rec_btn_stop">⏹ Stop</button>
          <button class="rec-btn"        id="__rec_btn_skip">⏭ Skip</button>
          <button class="rec-btn blue"   id="__rec_btn_force">🔧 Force-Fix</button>
          <button class="rec-btn"        id="__rec_btn_steps_overlay">📋 Steps</button>
        </div>
        <!-- Steps overlay: full list with checkboxes + drag-to-reorder -->
        <div id="__rec_steps_overlay" style="display:none;margin:0 8px 4px;background:#071320;border:1px solid #1565c0;border-radius:4px;padding:4px 6px;">
          <div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;">
            <span style="font-size:10px;color:#90caf9;flex:1;font-weight:bold;">📋 All Steps</span>
            <button class="rec-btn blue" id="__rec_btn_overlay_saveas" style="font-size:9px;padding:2px 5px;flex:0 0 auto;">💾 Save Selected As</button>
            <button class="rec-btn" id="__rec_btn_overlay_close" style="font-size:9px;padding:2px 5px;flex:0 0 auto;">✖</button>
          </div>
          <div id="__rec_steps_list" style="max-height:160px;overflow-y:auto;"></div>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn blue" data-replay-wait="1000">⏱ 1s</button>
          <button class="rec-btn blue" data-replay-wait="3000">⏱ 3s</button>
          <button class="rec-btn blue" data-replay-wait="10000">⏱ 10s</button>
          <button class="rec-btn blue" id="__rec_btn_customreplaywait">⏱ ?</button>
          <button class="rec-btn blue" id="__rec_btn_addstep">➕ Add</button>
          <button class="rec-btn green" id="__rec_btn_save_uptohere" title="Save steps 1..current as a new session">💾 Save up to here</button>
        </div>
        <div class="rec-btn-row" style="border-top:1px solid #0d2744;padding-top:3px;align-items:center;">
          <span style="font-size:10px;color:#546e7a;flex:0 0 auto;">Timeout:</span>
          <button class="rec-btn" data-timeout="15000">15s</button>
          <button class="rec-btn active" data-timeout="30000">30s</button>
          <button class="rec-btn" data-timeout="60000">60s</button>
          <input type="number" id="__rec_timeout_custom_val" min="5" max="300" placeholder="s"
            style="width:34px;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:10px monospace;padding:2px 3px;text-align:center;flex:0 0 auto;">
          <button class="rec-btn" id="__rec_btn_customtimeout" style="flex:0 0 auto;padding:2px 6px;">Set</button>
        </div>
        <!-- Add-step form (hidden by default) -->
        <div id="__rec_addstep_form" style="display:none;margin:2px 8px 4px;background:#071320;border:1px solid #1565c0;border-radius:4px;padding:6px;">
          <div style="color:#90caf9;font-size:10px;margin-bottom:4px;">Add Step After Current</div>
          <select id="__rec_addstep_type" style="width:100%;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px;margin-bottom:4px;">
            <option value="wait">⏱ Wait (ms)</option>
            <option value="click">Click (capture)</option>
            <option value="assert-visible">Assert Visible (capture)</option>
            <option value="assert-text">Assert Text (capture)</option>
          </select>
          <input type="number" id="__rec_addstep_ms" placeholder="e.g. 2000" style="display:block;width:100%;background:#0a1a2e;border:1px solid #1e3a5f;border-radius:3px;color:#e0e6f0;font:11px monospace;padding:3px 6px;margin-bottom:4px;">
          <div id="__rec_capture_row" style="display:none;margin-bottom:4px;">
            <button class="rec-btn blue" id="__rec_btn_capture_next" style="width:100%">📍 Capture Next Click</button>
          </div>
          <div class="rec-btn-row" style="padding:0">
            <button class="rec-btn green" id="__rec_btn_addstep_insert">Insert</button>
            <button class="rec-btn red"   id="__rec_btn_addstep_cancel">Cancel</button>
          </div>
        </div>
        <!-- Step history -->
        <div id="__rec_history_list" style="display:none;max-height:80px;overflow-y:auto;margin:2px 8px 0;background:#071320;border-radius:4px;padding:2px 4px;">
          <div style="color:#37474f;font-size:10px;font-style:italic">No steps yet</div>
        </div>
        <div class="rec-btn-row">
          <button class="rec-btn blue"   id="__rec_btn_manual">🛠 Fix Manually</button>
          <button class="rec-btn yellow" id="__rec_btn_restart">↩ Restart</button>
          <button class="rec-btn red"    id="__rec_btn_quit">✖ Quit</button>
        </div>
      </div>
      <div class="rec-resize-handle rec-resize-se" data-dir="se"></div>
      <div class="rec-resize-handle rec-resize-sw" data-dir="sw"></div>
      <div class="rec-resize-handle rec-resize-ne" data-dir="ne"></div>
      <div class="rec-resize-handle rec-resize-s"  data-dir="s"></div>

      <!-- ══ INTENT OVERLAY ══════════════════════════════════════════════ -->
      <div id="__rec_intent_overlay">
        <div id="__rec_intent_card">

          <!-- Header -->
          <div class="io-header">
            <span class="io-title">🧠 Intent Mode</span>
            <span class="io-cost" id="__rec_intent_cost_display">$0.00000</span>
            <button id="__rec_intent_cfg_toggle" class="rec-btn blue" style="padding:2px 8px;font-size:10px;">⚙ Config</button>
            <button class="io-close" id="__rec_intent_overlay_close">✕</button>
          </div>

          <!-- Inline config row (hidden by default) -->
          <div id="__rec_intent_config_row">
            <div class="icr-field">
              <label>Provider</label>
              <select id="__rec_icr_provider">
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="ollama">Ollama</option>
                <option value="lmstudio">LM Studio</option>
              </select>
            </div>
            <div class="icr-field">
              <label>Model name — type directly or click List to pick</label>
              <input type="text" id="__rec_icr_model" placeholder="e.g. gpt-4.5-mini" autocomplete="off" spellcheck="false">
            </div>
            <div class="icr-field" id="__rec_icr_model_select_row" style="display:none">
              <label>Or pick from list</label>
              <select id="__rec_icr_model_select">
                <option value="">— select model —</option>
              </select>
            </div>
            <div class="icr-field" id="__rec_icr_key_row">
              <label>API Key</label>
              <input type="password" id="__rec_icr_key" placeholder="sk-...">
            </div>
            <div class="icr-field" id="__rec_icr_url_row" style="display:none">
              <label>Base URL</label>
              <input type="text" id="__rec_icr_url" placeholder="http://localhost:1234/v1">
            </div>
            <div class="icr-btns">
              <button class="rec-btn blue" id="__rec_icr_list">List Models</button>
              <button class="rec-btn blue" id="__rec_icr_test">Test</button>
              <button class="rec-btn green" id="__rec_icr_save">Save</button>
              <span id="__rec_icr_status"></span>
            </div>
          </div>

          <!-- Controls row: mode picker -->
          <div class="io-controls">
            <label>Mode:</label>
            <select id="__rec_io_mode">
              <option value="click">Click</option>
              <option value="fill">Fill</option>
              <option value="assert-visible">Assert visible</option>
              <option value="assert-text">Assert text</option>
            </select>
          </div>

          <!-- Textarea + Find button -->
          <div class="io-textarea-row">
            <textarea id="__rec_intent_input"
              placeholder="Describe the element in plain English&#10;e.g. &quot;Get Started button in the hero section&quot;"></textarea>
            <button class="rec-btn purple io-find-btn" id="__rec_io_find">▶ Find it</button>
          </div>

          <!-- Live activity log -->
          <div id="__rec_intent_log"><div class="il-line il-info">Ready — type your intent above and click ▶ Find it</div></div>

          <!-- Clarify question (hidden until LLM asks) -->
          <div id="__rec_intent_ask">
            <div class="ia-q" id="__rec_intent_ask_q"></div>
            <div class="ia-choices" id="__rec_intent_ask_choices"></div>
          </div>

          <!-- Result preview (hidden until locator found) -->
          <div id="__rec_intent_result_row">
            <div class="ir-low" id="__rec_ir_low" style="display:none">⚠ Low-confidence guess — verify before use</div>
            <div class="ir-expr" id="__rec_ir_expr"></div>
            <div class="ir-actions">
              <button class="rec-btn green" id="__rec_ir_confirm" style="flex:1">✓ Add Step</button>
              <button class="rec-btn yellow" id="__rec_ir_retry">🔁 Retry</button>
              <button class="rec-btn blue" id="__rec_ir_manual">🛠 Manual</button>
              <button class="rec-btn red" id="__rec_ir_skip">⏭ Skip</button>
            </div>
          </div>

        </div>
      </div>
      <!-- ══ END INTENT OVERLAY ══════════════════════════════════════════ -->
    `;
    document.body.appendChild(panel);

    // Drag
    const header = panel.querySelector('#__rec_header');
    let dx=0,dy=0,drag=false;
    header.addEventListener('mousedown', e => { drag=true; dx=e.clientX-panel.offsetLeft; dy=e.clientY-panel.offsetTop; e.preventDefault(); });
    document.addEventListener('mousemove', e => { if(!drag)return; panel.style.left=(e.clientX-dx)+'px'; panel.style.top=(e.clientY-dy)+'px'; panel.style.right='auto'; });
    document.addEventListener('mouseup', () => { drag=false; resizing=false; });

    // Resize
    let resizing=false, resizeDir='', rsX=0, rsY=0, rsW=0, rsH=0;
    panel.querySelectorAll('.rec-resize-handle').forEach(handle => {
      handle.addEventListener('mousedown', e => {
        e.preventDefault(); e.stopPropagation();
        resizing=true; resizeDir=handle.dataset.dir;
        rsX=e.clientX; rsY=e.clientY;
        rsW=panel.offsetWidth; rsH=panel.offsetHeight;
      });
    });
    document.addEventListener('mousemove', e => {
      if (!resizing) return;
      const dx=e.clientX-rsX, dy=e.clientY-rsY;
      if (resizeDir.includes('e')) panel.style.width  = Math.max(280, rsW+dx)+'px';
      if (resizeDir.includes('s')) panel.style.height = Math.max(200, rsH+dy)+'px';
      if (resizeDir.includes('w')) panel.style.width  = Math.max(280, rsW-dx)+'px';
    });

    // Mode buttons (record)
    panel.querySelectorAll('.rec-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const m = btn.dataset.mode;
        if (m === 'wait-for') {
          panel.querySelectorAll('.rec-btn[data-mode]').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          if (window.__recCmd) window.__recCmd('mode:wait-for');
          return;
        }
        panel.querySelectorAll('.rec-btn[data-mode]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (window.__recCmd) window.__recCmd('mode:' + m);
      });
    });

    // Wait presets (record)
    panel.querySelectorAll('.rec-btn[data-wait]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (window.__recCmd) window.__recCmd('wait:' + btn.dataset.wait);
      });
    });
    panel.querySelector('#__rec_btn_customwait').addEventListener('click', e => {
      e.stopPropagation();
      const ms = prompt('Wait how many milliseconds?', '2000');
      if (ms && !isNaN(parseInt(ms)) && window.__recCmd) window.__recCmd('wait:' + parseInt(ms));
    });

    // Smart wait buttons (Wait Text / Wait URL)
    let smartWaitMode = null;
    const smartWaitRow = panel.querySelector('#__rec_smartwait_row');
    const smartWaitInput = panel.querySelector('#__rec_smartwait_value');
    const showSmartWait = (mode, placeholder) => {
      smartWaitMode = mode;
      smartWaitRow.style.display = 'block';
      smartWaitInput.placeholder = placeholder;
      smartWaitInput.value = '';
      smartWaitInput.focus();
    };
    panel.querySelector('#__rec_btn_wait_text').addEventListener('click', e => {
      e.stopPropagation(); showSmartWait('text', 'Text to wait for...');
    });
    panel.querySelector('#__rec_btn_wait_url').addEventListener('click', e => {
      e.stopPropagation(); showSmartWait('url', 'URL pattern, e.g. **/results**');
    });
    panel.querySelector('#__rec_btn_smartwait_set').addEventListener('click', e => {
      e.stopPropagation();
      const val = smartWaitInput.value.trim();
      if (!val || !smartWaitMode) return;
      smartWaitRow.style.display = 'none';
      if (window.__recCmd) window.__recCmd('mode:wait-for-' + smartWaitMode + ':' + encodeURIComponent(val));
      smartWaitMode = null;
    });
    smartWaitInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_smartwait_set').click(); }
      if (e.key === 'Escape') { e.stopPropagation(); smartWaitRow.style.display = 'none'; smartWaitMode = null; }
    });

    // Assert Count inline input
    const assertCountRow = panel.querySelector('#__rec_assertcount_row');
    const assertCountInput = panel.querySelector('#__rec_assertcount_value');
    const assertCountSet = panel.querySelector('#__rec_btn_assertcount_set');
    const assertCountBtn = panel.querySelector('#__rec_btn_assert_count');
    assertCountBtn.addEventListener('click', e => {
      e.stopPropagation();
      const visible = assertCountRow.style.display !== 'none';
      assertCountRow.style.display = visible ? 'none' : 'block';
      if (!visible) { assertCountInput.value = ''; assertCountInput.focus(); }
    });
    const submitAssertCount = () => {
      const val = assertCountInput.value.trim();
      if (val === '' || isNaN(parseInt(val, 10))) { assertCountInput.focus(); return; }
      assertCountRow.style.display = 'none';
      if (window.__recCmd) window.__recCmd('mode:assert-count:' + parseInt(val, 10));
    };
    assertCountSet.addEventListener('click', e => { e.stopPropagation(); submitAssertCount(); });
    assertCountInput.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') submitAssertCount();
      if (e.key === 'Escape') { assertCountRow.style.display = 'none'; }
    });

    // Assert URL / Assert Title — instant capture, no click target
    panel.querySelector('#__rec_btn_assert_url').addEventListener('click', e => {
      e.stopPropagation();
      if (window.__recCmd) window.__recCmd('record:capture-url');
    });
    panel.querySelector('#__rec_btn_assert_title').addEventListener('click', e => {
      e.stopPropagation();
      if (window.__recCmd) window.__recCmd('record:capture-title');
    });

    // Chain Builder
    const chainBuilder  = panel.querySelector('#__rec_chain_builder');
    const chainBase     = panel.querySelector('#__rec_chain_base');
    const chainFilter   = panel.querySelector('#__rec_chain_filter');
    const chainNth      = panel.querySelector('#__rec_chain_nth');
    const chainPreview  = panel.querySelector('#__rec_chain_preview');

    const updateChainPreview = () => {
      const base   = chainBase.value || '';
      const filter = chainFilter.value.trim();
      const nth    = chainNth.value;
      let expr = base;
      if (filter) {
        // User can type raw .filter(...) or just text — auto-wrap plain text
        if (filter.startsWith('.filter(') || filter.startsWith('.nth(') || filter.startsWith('.first(') || filter.startsWith('.last(')) {
          expr += filter;
        } else {
          expr += `.filter({hasText:${JSON.stringify(filter)}})`;
        }
      }
      expr += nth;
      chainPreview.textContent = expr || '—';
    };

    chainBase.addEventListener('change',   e => { e.stopPropagation(); updateChainPreview(); });
    chainFilter.addEventListener('input',  e => { e.stopPropagation(); updateChainPreview(); });
    chainNth.addEventListener('change',    e => { e.stopPropagation(); updateChainPreview(); });
    chainFilter.addEventListener('keydown', e => { e.stopPropagation(); });

    panel.querySelector('#__rec_btn_chain_use').addEventListener('click', e => {
      e.stopPropagation();
      const expr = chainPreview.textContent;
      if (!expr || expr === '—') return;
      chainBuilder.classList.remove('show');
      if (window.__recCmd) window.__recCmd('record:chain:' + encodeURIComponent(expr));
    });
    panel.querySelector('#__rec_btn_chain_skip').addEventListener('click', e => {
      e.stopPropagation();
      chainBuilder.classList.remove('show');
      if (window.__recCmd) window.__recCmd('record:chain:'); // empty = null best, step saved without locator
    });
    panel.querySelector('#__rec_btn_chain_cancel').addEventListener('click', e => {
      e.stopPropagation();
      chainBuilder.classList.remove('show');
      if (window.__recCmd) window.__recCmd('record:chain-cancel');
    });

    window.__recShowChainBuilder = function(candidates, elementPreview) {
      chainBase.innerHTML = '';
      (candidates || []).forEach(c => {
        const o = document.createElement('option');
        o.value = c.expr; o.textContent = c.label + ': ' + c.expr.substring(0, 50);
        chainBase.appendChild(o);
      });
      // Also offer a blank custom option
      const custom = document.createElement('option');
      custom.value = ''; custom.textContent = '— custom (type in filter) —';
      chainBase.insertBefore(custom, chainBase.firstChild);
      chainFilter.value = '';
      chainNth.value = '';
      updateChainPreview();
      chainBuilder.classList.add('show');
      const title = chainBuilder.querySelector('.cb-title');
      if (title) title.textContent = `🔗 Chain Builder — "${(elementPreview||'').substring(0,30)}"`;
    };

    window.__recHideChainBuilder = function() {
      chainBuilder.classList.remove('show');
    };

    // Type Text inline input
    const typeTextRow = panel.querySelector('#__rec_typetext_row');
    const typeTextInput = panel.querySelector('#__rec_typetext_value');
    const typeTextSet = panel.querySelector('#__rec_btn_typetext_set');
    const typeTextBtn = panel.querySelector('#__rec_btn_type_text');
    typeTextBtn.addEventListener('click', e => {
      e.stopPropagation();
      const visible = typeTextRow.style.display !== 'none';
      typeTextRow.style.display = visible ? 'none' : 'block';
      if (!visible) { typeTextInput.value = ''; typeTextInput.focus(); }
    });
    const submitTypeText = () => {
      const text = typeTextInput.value;
      if (!text) { typeTextInput.focus(); return; }
      typeTextRow.style.display = 'none';
      if (window.__recCmd) window.__recCmd('mode:type:' + encodeURIComponent(text));
    };
    typeTextSet.addEventListener('click', e => { e.stopPropagation(); submitTypeText(); });
    typeTextInput.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') submitTypeText();
      if (e.key === 'Escape') { typeTextRow.style.display = 'none'; }
    });

    // Press Key inline input
    const pressKeyRow = panel.querySelector('#__rec_presskey_row');
    const pressKeyInput = panel.querySelector('#__rec_presskey_value');
    const pressKeySet = panel.querySelector('#__rec_btn_presskey_set');
    const pressKeyBtn = panel.querySelector('#__rec_btn_press_key');
    pressKeyBtn.addEventListener('click', e => {
      e.stopPropagation();
      const visible = pressKeyRow.style.display !== 'none';
      pressKeyRow.style.display = visible ? 'none' : 'block';
      if (!visible) { pressKeyInput.value = ''; pressKeyInput.focus(); }
    });
    const submitPressKey = () => {
      const key = pressKeyInput.value.trim();
      if (!key) { pressKeyInput.focus(); return; }
      pressKeyRow.style.display = 'none';
      if (window.__recCmd) window.__recCmd('mode:press:' + encodeURIComponent(key));
    };
    pressKeySet.addEventListener('click', e => { e.stopPropagation(); submitPressKey(); });
    pressKeyInput.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') submitPressKey();
      if (e.key === 'Escape') { pressKeyRow.style.display = 'none'; }
    });

    // Pause/Done/Cancel (record)
    let paused=false;
    panel.querySelector('#__rec_btn_pause').addEventListener('click', e => {
      e.stopPropagation(); paused=!paused;
      panel.querySelector('#__rec_btn_pause').textContent = paused ? '▶ Resume' : 'Pause';
      if (window.__recCmd) window.__recCmd(paused ? 'pause' : 'resume');
    });
    panel.querySelector('#__rec_btn_done').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('done');
    });
    panel.querySelector('#__rec_btn_cancel').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('cancel');
    });

    // ── Intent Overlay ────────────────────────────────────────────────────────
    let _intentPendingExpr = null;
    let _intentPendingMode = 'click';

    const intentOverlay   = panel.querySelector('#__rec_intent_overlay');
    const intentLog       = panel.querySelector('#__rec_intent_log');
    const intentInput     = panel.querySelector('#__rec_intent_input');
    const intentModeSel   = panel.querySelector('#__rec_io_mode');
    const intentResultRow = panel.querySelector('#__rec_intent_result_row');
    const intentAskDiv    = panel.querySelector('#__rec_intent_ask');
    const intentCfgRow    = panel.querySelector('#__rec_intent_config_row');

    function ioLog(msg, type) {
      const line = document.createElement('div');
      line.className = 'il-line il-' + (type || 'info');
      line.textContent = msg;
      intentLog.appendChild(line);
      intentLog.scrollTop = intentLog.scrollHeight;
    }

    function ioOpenOverlay() {
      intentOverlay.classList.add('open');
      intentLog.innerHTML = '<div class="il-line il-info">Ready — describe the element you want, then click ▶ Find it</div>';
      intentResultRow.style.display = 'none';
      intentAskDiv.style.display = 'none';
      _intentPendingExpr = null;
      setTimeout(() => intentInput.focus(), 60);
    }

    function ioCloseOverlay() {
      intentOverlay.classList.remove('open');
      intentCfgRow.classList.remove('open');
      if (window.__recCmd) window.__recCmd('llm:intent:cancel');
    }

    // ── Inline Intent (v2 — inspect-style) ──────────────────────────────────
    // Clicking 🧠 Intent toggles the inline row below the button (inspect + prompt).
    // The old full-screen overlay is still available as a fallback via ioOpenOverlay().
    const intentInlineRow    = panel.querySelector('#__rec_intent_row');
    const intentPromptArea   = panel.querySelector('#__rec_intent_value');
    const intentPickedLabel  = panel.querySelector('#__rec_intent_picked');
    let _intentInspectArmed  = false;
    let _intentPickedContext = null;

    function intentInlineReset() {
      _intentPickedContext = null;
      _intentInspectArmed = false;
      if (intentPickedLabel) intentPickedLabel.textContent = '(no element — describe only)';
      if (intentPromptArea) intentPromptArea.value = '';
    }
    function intentInlineOpen() {
      if (!intentInlineRow) return;
      intentInlineRow.style.display = 'flex';
      intentInlineReset();
      setTimeout(() => intentPromptArea && intentPromptArea.focus(), 60);
    }
    function intentInlineClose() {
      if (!intentInlineRow) return;
      intentInlineRow.style.display = 'none';
      intentInlineReset();
      _intentInspectArmed = false;
      document.documentElement.style.cursor = '';
      const sBox = document.getElementById('__rec_intent_status');
      if (sBox) { sBox.style.display = 'none'; sBox.textContent = ''; }
      const aBox = document.getElementById('__rec_intent_askinput');
      if (aBox) aBox.style.display = 'none';
    }

    // DevTools-style hover highlight for inspect mode. Reuses the existing .__rec_h class.
    function intentArmInspect() {
      _intentInspectArmed = true;
      document.documentElement.style.cursor = 'crosshair';
      if (intentPickedLabel) intentPickedLabel.textContent = '⏳ hover + click any element on the page...';
    }

    // Build the scope for agentic intent: element + up to 2 ancestors of outerHTML,
    // trimmed to ~8KB, plus a compact a11y snapshot of the same region.
    function intentBuildScope(el) {
      if (!el || el.nodeType !== 1) return { scopeHtml: '', a11yText: '', label: '(nothing picked)' };
      // Walk up at most 2 ancestors — stop at semantic boundaries
      let scopeEl = el;
      for (let i = 0; i < 2 && scopeEl.parentElement; i++) {
        const p = scopeEl.parentElement;
        if (p === document.body || p === document.documentElement) break;
        scopeEl = p;
      }
      let scopeHtml = '';
      try { scopeHtml = (scopeEl.outerHTML || '').slice(0, 8192); } catch (_) {}

      // Lightweight a11y-style walk over the scope: role/name/value/state for interesting nodes
      const lines = [];
      function roleOf(node) {
        const explicit = node.getAttribute && node.getAttribute('role');
        if (explicit) return explicit;
        const tag = node.tagName.toLowerCase();
        const roleMap = {
          a: 'link', button: 'button', input: 'textbox', textarea: 'textbox',
          select: 'combobox', nav: 'navigation', main: 'main', header: 'banner',
          footer: 'contentinfo', section: 'region', article: 'article',
          h1:'heading',h2:'heading',h3:'heading',h4:'heading',h5:'heading',h6:'heading',
          ul:'list',ol:'list',li:'listitem',form:'form',label:'label',img:'img',
          dialog:'dialog',table:'table',tr:'row',td:'cell',th:'columnheader',
        };
        if (tag === 'input') {
          const t = (node.getAttribute('type') || 'text').toLowerCase();
          if (t === 'checkbox') return 'checkbox';
          if (t === 'radio') return 'radio';
          if (t === 'submit' || t === 'button') return 'button';
          if (t === 'file') return 'button';
        }
        return roleMap[tag] || null;
      }
      function nameOf(node) {
        return (node.getAttribute && (
          node.getAttribute('aria-label') ||
          node.getAttribute('alt') ||
          node.getAttribute('title') ||
          node.getAttribute('placeholder')
        )) || (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      }
      function walk(node, depth) {
        if (!node || node.nodeType !== 1 || depth > 6) return;
        const role = roleOf(node);
        if (role) {
          const name = nameOf(node);
          const testid = node.getAttribute('data-testid');
          const extras = [];
          if (testid) extras.push(`testid=${testid}`);
          if (node.getAttribute('name')) extras.push(`name=${node.getAttribute('name')}`);
          if (node.disabled) extras.push('disabled');
          if (node.hidden) extras.push('hidden');
          lines.push(`${'  '.repeat(depth)}- ${role}${name ? ` "${name}"` : ''}${extras.length ? ` [${extras.join(',')}]` : ''}`);
        }
        for (const child of node.children) walk(child, depth + (role ? 1 : 0));
        if (lines.length > 120) return;
      }
      walk(scopeEl, 0);
      const a11yText = lines.join('\n').slice(0, 4096);

      const label = `<${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[data-testid=${el.getAttribute('data-testid')}]` : ''}> "${(el.innerText || el.textContent || '').trim().slice(0, 40)}"`;
      return { scopeHtml, a11yText, label };
    }

    // Intercept clicks during inspect mode BEFORE the recorder's own capture listener.
    document.addEventListener('click', (ev) => {
      if (!_intentInspectArmed) return;
      ev.preventDefault();
      ev.stopPropagation();
      const el = ev.target;
      _intentPickedContext = intentBuildScope(el);
      _intentInspectArmed = false;
      document.documentElement.style.cursor = '';
      if (intentPickedLabel) intentPickedLabel.textContent = '✓ ' + (_intentPickedContext.label || '(picked)');
      if (intentPromptArea) intentPromptArea.focus();
    }, true);

    panel.querySelector('#__rec_btn_intent').addEventListener('click', e => {
      e.stopPropagation();
      if (intentInlineRow && intentInlineRow.style.display === 'flex') {
        intentInlineClose();
      } else {
        intentInlineOpen();
      }
    });

    const btnPick = panel.querySelector('#__rec_btn_intent_pick');
    if (btnPick) btnPick.addEventListener('click', e => { e.stopPropagation(); intentArmInspect(); });

    const btnClear = panel.querySelector('#__rec_btn_intent_clear');
    if (btnClear) btnClear.addEventListener('click', e => {
      e.stopPropagation();
      _intentPickedContext = null;
      if (intentPickedLabel) intentPickedLabel.textContent = '(no element — describe only)';
    });

    const btnSend = panel.querySelector('#__rec_btn_intent_send');
    if (btnSend) btnSend.addEventListener('click', e => {
      e.stopPropagation();
      const prompt = (intentPromptArea && intentPromptArea.value || '').trim();
      if (!prompt) { intentPromptArea && intentPromptArea.focus(); return; }
      const ctx = _intentPickedContext || {};
      const payload = {
        prompt,
        scopeHtml: ctx.scopeHtml || '',
        a11yText: ctx.a11yText || '',
      };
      if (window.__recIntentInlineStatus) window.__recIntentInlineStatus('⏳ Sending to LLM...');
      if (window.__recCmd) {
        window.__recCmd('llm:intent:inspect-submit:' + encodeURIComponent(JSON.stringify(payload)));
      }
    });

    const btnCancel = panel.querySelector('#__rec_btn_intent_cancel');
    if (btnCancel) btnCancel.addEventListener('click', e => {
      e.stopPropagation();
      intentInlineClose();
      if (window.__recCmd) window.__recCmd('llm:intent:cancel');
    });

    if (intentPromptArea) {
      intentPromptArea.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); btnSend && btnSend.click(); }
        if (e.key === 'Escape') { e.preventDefault(); btnCancel && btnCancel.click(); }
      });
    }

    // Expose a hook for Node-side to close the inline row (e.g. after Add Step)
    window.__recIntentInlineClose = intentInlineClose;

    // Fallback: allow opening the old modal via a hidden helper (used if user wants legacy flow)
    window.__recIntentOpenLegacyModal = function() { ioOpenOverlay(); };

    // Close on X or backdrop
    panel.querySelector('#__rec_intent_overlay_close').addEventListener('click', e => {
      e.stopPropagation(); ioCloseOverlay();
    });
    intentOverlay.addEventListener('click', e => {
      if (e.target === intentOverlay) ioCloseOverlay();
    });

    // Esc closes overlay
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && intentOverlay.classList.contains('open')) ioCloseOverlay();
    });

    // Find it button
    panel.querySelector('#__rec_io_find').addEventListener('click', e => {
      e.stopPropagation();
      const val = intentInput.value.trim();
      if (!val) { intentInput.focus(); return; }
      const mode = intentModeSel ? intentModeSel.value : 'click';
      _intentPendingMode = mode;
      _intentPendingExpr = null;
      intentResultRow.style.display = 'none';
      intentAskDiv.style.display = 'none';
      intentLog.innerHTML = '';
      ioLog('Searching...', 'info');
      if (window.__recCmd) window.__recCmd('llm:intent:submit:' + mode + ':' + encodeURIComponent(val));
    });

    // Enter in textarea submits (Shift+Enter = newline)
    intentInput.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); panel.querySelector('#__rec_io_find').click(); }
    });

    // Result row buttons
    panel.querySelector('#__rec_ir_confirm').addEventListener('click', e => {
      e.stopPropagation();
      if (!_intentPendingExpr) return;
      let extra = '';
      if (_intentPendingMode === 'fill') {
        const v = window.prompt('Value to fill into this field:');
        if (v === null) return;
        extra = ':' + encodeURIComponent(v);
      } else if (_intentPendingMode === 'assert-text') {
        const v = window.prompt('Text to assert the element contains:');
        if (v === null) return;
        extra = ':' + encodeURIComponent(v);
      }
      if (window.__recCmd) window.__recCmd('intent:add-step:' + _intentPendingMode + ':' + encodeURIComponent(_intentPendingExpr) + extra);
      ioCloseOverlay();
    });
    panel.querySelector('#__rec_ir_retry').addEventListener('click', e => {
      e.stopPropagation();
      intentResultRow.style.display = 'none';
      intentAskDiv.style.display = 'none';
      intentLog.innerHTML = '';
      intentInput.focus();
    });
    panel.querySelector('#__rec_ir_manual').addEventListener('click', e => {
      e.stopPropagation();
      ioCloseOverlay();
      if (window.__recCmd) window.__recCmd('record:intent-manual');
    });
    panel.querySelector('#__rec_ir_skip').addEventListener('click', e => {
      e.stopPropagation();
      ioCloseOverlay();
      if (window.__recCmd) window.__recCmd('record:intent-skip');
    });

    // Inline config toggle
    panel.querySelector('#__rec_intent_cfg_toggle').addEventListener('click', e => {
      e.stopPropagation();
      intentCfgRow.classList.toggle('open');
      if (intentCfgRow.classList.contains('open')) _icrLoad();
    });

    // Inline config logic
    const icrProvider    = panel.querySelector('#__rec_icr_provider');
    const icrModel       = panel.querySelector('#__rec_icr_model');
    const icrModelSelect = panel.querySelector('#__rec_icr_model_select');
    const icrKey         = panel.querySelector('#__rec_icr_key');
    const icrUrl         = panel.querySelector('#__rec_icr_url');
    const icrKeyRow      = panel.querySelector('#__rec_icr_key_row');
    const icrUrlRow      = panel.querySelector('#__rec_icr_url_row');
    const icrStatus      = panel.querySelector('#__rec_icr_status');

    const icrModelSelectRow = panel.querySelector('#__rec_icr_model_select_row');

    // When dropdown selection changes, copy value to text input
    icrModelSelect.addEventListener('change', e => {
      e.stopPropagation();
      if (icrModelSelect.value) icrModel.value = icrModelSelect.value;
    });

    // List Models button — fetches from provider and populates dropdown
    panel.querySelector('#__rec_icr_list').addEventListener('click', e => {
      e.stopPropagation();
      icrStatus.textContent = '⏳ Listing models...';
      icrStatus.style.color = '#90caf9';
      if (window.__recCmd) window.__recCmd('llm:list-models');
    });

    function _icrLoad() {
      if (window.__recCmd) window.__recCmd('llm:get-config');
    }

    function _icrProviderChange() {
      const p = icrProvider.value;
      icrKeyRow.style.display = (p === 'ollama' || p === 'lmstudio') ? 'none' : 'flex';
      icrUrlRow.style.display = (p === 'ollama' || p === 'lmstudio') ? 'flex' : 'none';
      // Reset dropdown when provider changes
      icrModelSelectRow.style.display = 'none';
      icrModelSelect.innerHTML = '<option value="">— select model —</option>';
    }
    icrProvider.addEventListener('change', e => { e.stopPropagation(); _icrProviderChange(); });

    panel.querySelector('#__rec_icr_test').addEventListener('click', e => {
      e.stopPropagation();
      icrStatus.textContent = '⏳ Testing...';
      icrStatus.style.color = '#90caf9';
      if (window.__recCmd) window.__recCmd('llm:test');
    });

    panel.querySelector('#__rec_icr_save').addEventListener('click', e => {
      e.stopPropagation();
      const p = icrProvider.value;
      const payload = {
        provider: p,
        model: icrModel.value.trim(),
        key: icrKey.value.trim(),
        url: icrUrl.value.trim(),
      };
      if (window.__recCmd) window.__recCmd('llm:icr-save:' + encodeURIComponent(JSON.stringify(payload)));
    });

    // Called from Node when config is loaded (llm:get-config response)
    window.__recIntentConfigLoad = function(cfg) {
      icrProvider.value = cfg.provider || 'openai';
      icrModel.value    = cfg.model    || '';
      icrKey.value      = cfg.keyMasked || '';
      icrUrl.value      = cfg.url || '';
      _icrProviderChange();
    };

    // Called from Node when list-models returns — populate dropdown and show it
    window.__recIntentModelList = function(models) {
      icrModelSelect.innerHTML = '<option value="">— pick or type below —</option>';
      (models || []).forEach(m => {
        const o = document.createElement('option');
        o.value = m; o.textContent = m;
        if (m === icrModel.value) o.selected = true;
        icrModelSelect.appendChild(o);
      });
      icrModelSelectRow.style.display = models.length ? 'block' : 'none';
      icrStatus.textContent = models.length ? `${models.length} model(s) found` : 'No models found';
      icrStatus.style.color = '#66bb6a';
    };

    // Node calls this to update test/save status in config row
    window.__recIntentCfgStatus = function(msg, type) {
      icrStatus.textContent = msg;
      icrStatus.style.color = type === 'success' ? '#66bb6a' : type === 'error' ? '#ef9a9a' : '#90caf9';
    };

    // Called from Node side: activity log line
    window.__recIntentLog = function(msg, type) {
      ioLog(msg, type || 'info');
    };

    // Called from Node side: LLM wants clarification
    window.__recIntentAsk = function(question, choices) {
      const qEl  = panel.querySelector('#__rec_intent_ask_q');
      const cEl  = panel.querySelector('#__rec_intent_ask_choices');
      qEl.textContent = question;
      cEl.innerHTML = '';
      (choices || []).forEach(ch => {
        const btn = document.createElement('button');
        btn.className = 'rec-btn purple';
        btn.style.cssText = 'padding:2px 8px;font-size:10px;';
        btn.textContent = ch;
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          intentAskDiv.style.display = 'none';
          ioLog(`💬 You chose: "${ch}"`, 'info');
          if (window.__recCmd) window.__recCmd('llm:intent:clarify:' + encodeURIComponent(ch));
        });
        cEl.appendChild(btn);
      });
      intentAskDiv.style.display = 'block';
    };

    // Called from Node side: locator found (or low-confidence guess)
    window.__recIntentResult = function({ ok, expr, attempts, mode, lowConf }) {
      if (ok && expr) {
        _intentPendingExpr = expr;
        if (mode) _intentPendingMode = mode;
        intentAskDiv.style.display = 'none';
        const lowEl = panel.querySelector('#__rec_ir_low');
        if (lowEl) lowEl.style.display = lowConf ? 'block' : 'none';
        const exprEl = panel.querySelector('#__rec_ir_expr');
        if (exprEl) exprEl.textContent =
          `[${_intentPendingMode}] ${expr} (${attempts} attempt${attempts > 1 ? 's' : ''})`;
        // If the modal overlay is open, show result there; otherwise use inline block.
        const modalOpen = intentOverlay && intentOverlay.classList.contains('open');
        if (modalOpen) {
          intentResultRow.style.display = 'block';
        } else {
          const inlineBox = panel.querySelector('#__rec_intent_result');
          const inlineText = panel.querySelector('#__rec_intent_result_text');
          if (inlineText) inlineText.textContent =
            `[${_intentPendingMode}] ${expr}${lowConf ? ' ⚠ low-confidence' : ''}`;
          if (inlineBox) inlineBox.style.display = 'block';
        }
      } else {
        _intentPendingExpr = null;
        intentResultRow.style.display = 'none';
        const inlineBox = panel.querySelector('#__rec_intent_result');
        if (inlineBox) inlineBox.style.display = 'none';
      }
    };

    // ── Agentic intent: status + inline input prompt helpers ─────────────────
    const intentStatusBox   = panel.querySelector('#__rec_intent_status');
    const intentAskInputBox = panel.querySelector('#__rec_intent_askinput');
    const intentAskInputQ   = panel.querySelector('#__rec_intent_askinput_q');
    const intentAskInputV   = panel.querySelector('#__rec_intent_askinput_v');

    window.__recIntentInlineStatus = function(text) {
      if (!intentStatusBox) return;
      intentStatusBox.textContent = text || '';
      intentStatusBox.style.display = text ? 'block' : 'none';
    };
    window.__recIntentAgenticDone = function({ ok, count, error }) {
      if (!intentStatusBox) return;
      if (ok) {
        intentStatusBox.textContent = `✓ LLM returned ${count} step${count === 1 ? '' : 's'} — applying...`;
      } else {
        intentStatusBox.textContent = '❌ ' + (error || 'LLM could not produce steps') + ' — try rephrasing or use 🔧 Force-Fix';
      }
      intentStatusBox.style.display = 'block';
    };
    window.__recIntentAskInput = function({ index, total, action, field, locator }) {
      if (!intentAskInputBox || !intentAskInputQ || !intentAskInputV) return;
      const fieldLabel = field === 'filePath' ? 'file path' : field === 'fillVal' ? 'value to fill' : field;
      intentAskInputQ.textContent = `Step ${index}/${total} — ${action}: enter ${fieldLabel} for ${String(locator).slice(0, 60)}`;
      intentAskInputV.value = '';
      intentAskInputBox.style.display = 'block';
      setTimeout(() => intentAskInputV.focus(), 30);
    };

    const btnAskOk = panel.querySelector('#__rec_btn_intent_askinput_ok');
    if (btnAskOk) btnAskOk.addEventListener('click', e => {
      e.stopPropagation();
      const v = intentAskInputV ? intentAskInputV.value : '';
      if (intentAskInputBox) intentAskInputBox.style.display = 'none';
      if (window.__recCmd) window.__recCmd('intent:agentic-input:' + encodeURIComponent(v));
    });
    const btnAskSkip = panel.querySelector('#__rec_btn_intent_askinput_skip');
    if (btnAskSkip) btnAskSkip.addEventListener('click', e => {
      e.stopPropagation();
      if (intentAskInputBox) intentAskInputBox.style.display = 'none';
      if (window.__recCmd) window.__recCmd('intent:agentic-skip:');
    });
    if (intentAskInputV) intentAskInputV.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); btnAskOk && btnAskOk.click(); }
      if (e.key === 'Escape') { e.preventDefault(); btnAskSkip && btnAskSkip.click(); }
    });

    // Cost display update
    window.__recIntentCost = function(cost) {
      const el = panel.querySelector('#__rec_intent_cost_display');
      if (el) el.textContent = '$' + cost.toFixed(5);
    };

    // Called from Node: reset overlay to input state (retry)
    window.__recIntentOverlayReset = function() {
      intentResultRow.style.display = 'none';
      intentAskDiv.style.display = 'none';
      intentLog.innerHTML = '<div class="il-line il-info">Rephrase your intent and click ▶ Find it again</div>';
      intentInput.focus();
    };

    // Called from Node: close overlay
    window.__recIntentOverlayClose = function() {
      ioCloseOverlay();
    };

    // Legacy: keep __recHideIntentInput working
    window.__recHideIntentInput = function() {
      intentOverlay.classList.remove('open');
      _intentPendingExpr = null;
    };

    // Replay buttons
    panel.querySelector('#__rec_btn_back').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:back');
    });
    panel.querySelector('#__rec_btn_execute').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:next');
    });
    panel.querySelector('#__rec_btn_skip').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:skip');
    });
    panel.querySelector('#__rec_btn_stop').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:stop');
    });
    panel.querySelector('#__rec_btn_force').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:force');
    });
    panel.querySelector('#__rec_btn_restart').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:restart');
    });
    panel.querySelector('#__rec_btn_quit').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:quit');
    });
    panel.querySelectorAll('.rec-btn[data-replay-wait]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (window.__recCmd) window.__recCmd('replay:wait:' + btn.dataset.replayWait);
      });
    });
    panel.querySelector('#__rec_btn_customreplaywait').addEventListener('click', e => {
      e.stopPropagation();
      const ms = prompt('Insert wait — how many milliseconds?', '2000');
      if (ms && !isNaN(parseInt(ms)) && window.__recCmd) window.__recCmd('replay:wait:' + parseInt(ms));
    });

    // Timeout preset buttons
    panel.querySelectorAll('.rec-btn[data-timeout]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        panel.querySelectorAll('.rec-btn[data-timeout]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (window.__recCmd) window.__recCmd('replay:timeout:' + btn.dataset.timeout);
      });
    });
    panel.querySelector('#__rec_btn_customtimeout').addEventListener('click', e => {
      e.stopPropagation();
      const input = panel.querySelector('#__rec_timeout_custom_val');
      const sec = parseInt(input?.value || '0');
      if (sec > 0) {
        panel.querySelectorAll('.rec-btn[data-timeout]').forEach(b => b.classList.remove('active'));
        panel.querySelector('#__rec_btn_customtimeout').classList.add('active');
        if (window.__recCmd) window.__recCmd('replay:timeout:' + (sec * 1000));
      }
    });
    panel.querySelector('#__rec_timeout_custom_val')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_customtimeout').click(); }
      e.stopPropagation();
    });

    // Add Step form
    const addstepForm = panel.querySelector('#__rec_addstep_form');
    const addstepType = panel.querySelector('#__rec_addstep_type');
    const addstepMs   = panel.querySelector('#__rec_addstep_ms');
    const captureRow  = panel.querySelector('#__rec_capture_row');
    const toggleAddForm = (show) => { addstepForm.style.display = show ? 'block' : 'none'; };
    const syncAddType   = () => {
      const v = addstepType.value;
      addstepMs.style.display   = v === 'wait' ? 'block' : 'none';
      captureRow.style.display  = v !== 'wait' ? 'block' : 'none';
    };
    panel.querySelector('#__rec_btn_addstep').addEventListener('click', e => {
      e.stopPropagation();
      const visible = addstepForm.style.display !== 'none';
      toggleAddForm(!visible);
      if (!visible) syncAddType();
    });

    // "Save up to here" — serialize steps [0..current) as 0-indexed and send as replay:save-selected
    const btnSaveUpTo = panel.querySelector('#__rec_btn_save_uptohere');
    if (btnSaveUpTo) btnSaveUpTo.addEventListener('click', e => {
      e.stopPropagation();
      const counter = document.getElementById('__rec_step_counter');
      const text = counter ? counter.textContent : '';
      const m = /(\d+)\s*\/\s*(\d+)/.exec(text || '');
      if (!m) return;
      const cur = parseInt(m[1], 10); // 1-indexed step number shown to user
      if (!cur || cur < 1) return;
      // Save steps with 0-indexed ids 0..cur-1 (inclusive) — all steps up to AND including the current one
      const indices = [];
      for (let k = 0; k < cur; k++) indices.push(k);
      if (window.__recCmd) window.__recCmd('replay:save-selected:' + indices.join(','));
    });
    addstepType.addEventListener('change', e => { e.stopPropagation(); syncAddType(); });
    panel.querySelector('#__rec_btn_addstep_cancel').addEventListener('click', e => {
      e.stopPropagation(); toggleAddForm(false);
      if (window.__recCmd) window.__recCmd('replay:addstep:cancel');
    });
    panel.querySelector('#__rec_btn_addstep_insert').addEventListener('click', e => {
      e.stopPropagation();
      const type = addstepType.value;
      if (type === 'wait') {
        const ms = parseInt(addstepMs.value) || 2000;
        toggleAddForm(false);
        if (window.__recCmd) window.__recCmd('replay:addstep:' + JSON.stringify({ mode:'wait', ms }));
      }
      // click/assert capture handled via capture button
    });
    panel.querySelector('#__rec_btn_capture_next').addEventListener('click', e => {
      e.stopPropagation();
      const type = addstepType.value;
      toggleAddForm(false);
      if (window.__recCmd) window.__recCmd('replay:addstep-capture:' + type);
    });

    // File chooser
    panel.querySelector('#__rec_btn_setfile').addEventListener('click', e => {
      e.stopPropagation();
      const val = panel.querySelector('#__rec_file_input').value.trim();
      if (val && window.__recFilePath) window.__recFilePath(val);
    });
    panel.querySelector('#__rec_file_input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_setfile').click(); }
    });
    panel.querySelector('#__rec_btn_cancelfile').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recFilePath) window.__recFilePath('__CANCEL__');
    });

    // Startup buttons
    panel.querySelector('#__rec_btn_startup_record').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('startup:record-new');
    });
    panel.querySelector('#__rec_btn_startup_quit').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('startup:q');
    });

    // Save-as buttons
    panel.querySelector('#__rec_btn_saveas_save').addEventListener('click', e => {
      e.stopPropagation();
      const name = panel.querySelector('#__rec_saveas_name').value.trim();
      if (name && window.__recCmd) window.__recCmd('saveas:' + encodeURIComponent(name));
    });
    panel.querySelector('#__rec_btn_saveas_skip').addEventListener('click', e => {
      e.stopPropagation();
      if (window.__recCmd) window.__recCmd('saveas:skip');
    });
    panel.querySelector('#__rec_saveas_name').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_saveas_save').click(); }
      else e.stopPropagation();
    });

    // Review buttons
    panel.querySelector('#__rec_btn_review_keep').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('review:confirm');
    });
    panel.querySelector('#__rec_btn_review_remove').addEventListener('click', e => {
      e.stopPropagation();
      if (reviewMarked.size === 0) { if (window.__recCmd) window.__recCmd('review:confirm'); return; }
      if (window.__recCmd) window.__recCmd('review:remove:' + Array.from(reviewMarked).sort((a,b)=>a-b).join(','));
    });
    panel.querySelector('#__rec_btn_review_saveas').addEventListener('click', e => {
      e.stopPropagation();
      const checked = Array.from(panel.querySelectorAll('.ri-cb:checked')).map(cb => parseInt(cb.dataset.idx));
      if (checked.length === 0) {
        const bar = document.getElementById('__rec_status_bar');
        if (bar) bar.textContent = '⚠️ Select at least 1 step to save';
        return;
      }
      if (window.__recCmd) window.__recCmd('review:save-selected:' + checked.sort((a,b)=>a-b).join(','));
    });

    // Steps overlay (replay)
    const stepsOverlay = panel.querySelector('#__rec_steps_overlay');
    const stepsList    = panel.querySelector('#__rec_steps_list');
    panel.querySelector('#__rec_btn_steps_overlay').addEventListener('click', e => {
      e.stopPropagation();
      stepsOverlay.style.display = stepsOverlay.style.display === 'none' ? 'block' : 'none';
    });
    panel.querySelector('#__rec_btn_overlay_close').addEventListener('click', e => {
      e.stopPropagation(); stepsOverlay.style.display = 'none';
    });
    panel.querySelector('#__rec_btn_overlay_saveas').addEventListener('click', e => {
      e.stopPropagation();
      const checked = Array.from(stepsList.querySelectorAll('.so-cb:checked')).map(cb => parseInt(cb.dataset.idx));
      if (checked.length === 0) {
        const bar = document.getElementById('__rec_status_bar');
        if (bar) bar.textContent = '⚠️ Select at least 1 step to save';
        return;
      }
      if (window.__recCmd) window.__recCmd('replay:save-selected:' + checked.sort((a,b)=>a-b).join(','));
    });

    // LLM explain panel buttons
    const llmExplainPanel = panel.querySelector('#__rec_llm_explain');
    panel.querySelector('#__rec_btn_llm_explain_dismiss').addEventListener('click', e => {
      e.stopPropagation(); llmExplainPanel.style.display = 'none';
    });
    panel.querySelector('#__rec_btn_llm_explain_copy').addEventListener('click', e => {
      e.stopPropagation();
      const txt = panel.querySelector('#__rec_llm_explain_text').textContent;
      navigator.clipboard?.writeText(txt).catch(() => {});
    });
    panel.querySelector('#__rec_llm_explain_actions').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      e.stopPropagation();
      llmExplainPanel.style.display = 'none';
      if (window.__recCmd) window.__recCmd(btn.dataset.cmd);
    });

    window.__recShowLLMExplain = function(title, text, actions) {
      llmExplainPanel.style.display = 'block';
      const titleEl = document.getElementById('__rec_llm_explain_title');
      const textEl  = document.getElementById('__rec_llm_explain_text');
      const actEl   = document.getElementById('__rec_llm_explain_actions');
      if (titleEl) titleEl.textContent = title || '🤖 LLM';
      if (textEl)  textEl.textContent  = text  || '';
      if (actEl) {
        actEl.innerHTML = '';
        if (Array.isArray(actions) && actions.length) {
          actEl.style.display = 'flex';
          actEl.style.gap = '4px';
          actEl.style.flexWrap = 'wrap';
          actions.forEach(a => {
            const b = document.createElement('button');
            b.className = 'rec-btn blue'; b.style.fontSize = '9px'; b.style.flex = '1 1 auto';
            b.dataset.cmd = a.cmd; b.textContent = a.label;
            actEl.appendChild(b);
          });
        } else {
          actEl.style.display = 'none';
        }
      }
    };

    window.__recHideLLMExplain = function() {
      llmExplainPanel.style.display = 'none';
    };

    // Locator override (replay)
    panel.querySelector('#__rec_btn_apply_locator').addEventListener('click', e => {
      e.stopPropagation();
      const val = panel.querySelector('#__rec_locator_override').value.trim();
      if (val && window.__recCmd) window.__recCmd('replay:setlocator:' + encodeURIComponent(val));
    });
    panel.querySelector('#__rec_locator_override').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.stopPropagation(); panel.querySelector('#__rec_btn_apply_locator').click(); }
    });

    // Fix Manually
    panel.querySelector('#__rec_btn_manual').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('replay:manual');
    });

    // Session buttons
    panel.querySelector('#__rec_btn_session_replay').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:replay');
    });
    panel.querySelector('#__rec_btn_session_record').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:record');
    });
    panel.querySelector('#__rec_btn_session_close').addEventListener('click', e => {
      e.stopPropagation(); if (window.__recCmd) window.__recCmd('session:close');
    });

    // ── Recovery bar (delegated click handler) ──
    const recoveryBar = panel.querySelector('#__rec_recovery_bar');
    recoveryBar.addEventListener('click', e => {
      const btn = e.target.closest('button[data-cmd]');
      if (!btn) return;
      e.stopPropagation();
      const cmd = btn.dataset.cmd;
      recoveryBar.classList.remove('show');
      recoveryBar.innerHTML = '';
      if (window.__recCmd) window.__recCmd(cmd);
    });

    // ── LLM badge + config handlers ──
    const llmBadge     = panel.querySelector('#__rec_llm_badge');
    const llmConfig    = panel.querySelector('#__rec_llm_config');
    const llmProvider  = panel.querySelector('#__rec_llm_provider');
    const llmModel     = panel.querySelector('#__rec_llm_model');
    const llmKey       = panel.querySelector('#__rec_llm_key');
    const llmOllamaUrl = panel.querySelector('#__rec_llm_ollama_url');
    let llmLastAction  = null; // remembered for [Retry] recovery
    let llmSuppressChange = false; // avoid echo when Node pushes form state

    llmBadge.addEventListener('click', e => {
      e.stopPropagation();
      const visible = llmConfig.style.display === 'block';
      if (visible) {
        llmConfig.style.display = 'none';
        if (window.__recCmd) window.__recCmd('llm:hide');
      } else {
        if (window.__recCmd) window.__recCmd('llm:show');
      }
    });
    panel.querySelector('#__rec_btn_llm_close').addEventListener('click', e => {
      e.stopPropagation(); llmConfig.style.display = 'none';
      if (window.__recCmd) window.__recCmd('llm:hide');
    });
    panel.querySelector('#__rec_btn_llm_cancel').addEventListener('click', e => {
      e.stopPropagation(); llmConfig.style.display = 'none';
      if (window.__recCmd) window.__recCmd('llm:cancel');
    });
    llmProvider.addEventListener('change', e => {
      e.stopPropagation();
      if (llmSuppressChange) return;
      if (window.__recCmd) window.__recCmd('llm:set-provider:' + llmProvider.value);
    });
    const llmCustomRow   = panel.querySelector('#__rec_llm_custom_row');
    const llmCustomInput = panel.querySelector('#__rec_llm_custom_input');
    let llmPrevModel = '';
    window.__recSetPrevModel = v => { llmPrevModel = v; };

    llmModel.addEventListener('change', e => {
      e.stopPropagation();
      if (llmSuppressChange) return;
      if (llmModel.value === '__custom__') {
        llmModel.value = llmPrevModel; // revert dropdown immediately
        llmCustomInput.value = '';
        llmCustomRow.style.display = 'block';
        llmCustomInput.focus();
      } else {
        llmPrevModel = llmModel.value;
        if (window.__recCmd) window.__recCmd('llm:set-model:' + encodeURIComponent(llmModel.value));
      }
    });

    llmCustomInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.stopPropagation();
        const v = llmCustomInput.value.trim();
        if (v) {
          llmCustomRow.style.display = 'none';
          if (window.__recCmd) window.__recCmd('llm:set-model:' + encodeURIComponent(v));
        }
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        llmCustomRow.style.display = 'none';
      }
    });

    panel.querySelector('#__rec_btn_llm_custom_ok').addEventListener('click', e => {
      e.stopPropagation();
      const v = llmCustomInput.value.trim();
      if (v) {
        llmCustomRow.style.display = 'none';
        if (window.__recCmd) window.__recCmd('llm:set-model:' + encodeURIComponent(v));
      }
    });

    panel.querySelector('#__rec_btn_llm_custom_cancel').addEventListener('click', e => {
      e.stopPropagation();
      llmCustomRow.style.display = 'none';
    });
    llmKey.addEventListener('change', e => {
      e.stopPropagation();
      if (llmSuppressChange) return;
      // Only push when non-masked (user typed something, not the displayed ●●●●)
      if (llmKey.value && !llmKey.value.startsWith('●')) {
        if (window.__recCmd) window.__recCmd('llm:set-key:' + encodeURIComponent(llmKey.value));
      }
    });
    llmOllamaUrl.addEventListener('change', e => {
      e.stopPropagation();
      if (llmSuppressChange) return;
      if (window.__recCmd) window.__recCmd('llm:set-ollama-url:' + encodeURIComponent(llmOllamaUrl.value));
    });
    panel.querySelector('#__rec_btn_llm_show_key').addEventListener('click', e => {
      e.stopPropagation();
      llmKey.type = llmKey.type === 'password' ? 'text' : 'password';
    });
    panel.querySelector('#__rec_btn_llm_clear_key').addEventListener('click', e => {
      e.stopPropagation();
      llmKey.value = '';
      if (window.__recCmd) window.__recCmd('llm:clear-key');
    });
    panel.querySelector('#__rec_btn_llm_test').addEventListener('click', e => {
      e.stopPropagation(); llmLastAction = 'test';
      // Push any pending typed values first
      if (llmKey.value && !llmKey.value.startsWith('●')) {
        if (window.__recCmd) window.__recCmd('llm:set-key:' + encodeURIComponent(llmKey.value));
      }
      if (llmOllamaUrl.value) {
        if (window.__recCmd) window.__recCmd('llm:set-ollama-url:' + encodeURIComponent(llmOllamaUrl.value));
      }
      setTimeout(() => { if (window.__recCmd) window.__recCmd('llm:test'); }, 50);
    });
    panel.querySelector('#__rec_btn_llm_refresh').addEventListener('click', e => {
      e.stopPropagation(); llmLastAction = 'list-models';
      if (llmOllamaUrl.value) {
        if (window.__recCmd) window.__recCmd('llm:set-ollama-url:' + encodeURIComponent(llmOllamaUrl.value));
      }
      setTimeout(() => { if (window.__recCmd) window.__recCmd('llm:list-models'); }, 50);
    });
    panel.querySelector('#__rec_btn_llm_save').addEventListener('click', e => {
      e.stopPropagation(); llmLastAction = 'save';
      if (llmKey.value && !llmKey.value.startsWith('●')) {
        if (window.__recCmd) window.__recCmd('llm:set-key:' + encodeURIComponent(llmKey.value));
      }
      if (llmOllamaUrl.value) {
        if (window.__recCmd) window.__recCmd('llm:set-ollama-url:' + encodeURIComponent(llmOllamaUrl.value));
      }
      setTimeout(() => { if (window.__recCmd) window.__recCmd('llm:save'); }, 50);
    });

    // Recovery-row handler (delegated) — no dead ends on LLM errors
    panel.querySelector('#__rec_llm_recovery').addEventListener('click', e => {
      const btn = e.target.closest('button[data-recovery]');
      if (!btn) return;
      e.stopPropagation();
      const action = btn.dataset.recovery;
      const rec = panel.querySelector('#__rec_llm_recovery');
      rec.classList.remove('show'); rec.innerHTML = '';
      if (action === 'retry' && llmLastAction) {
        if (window.__recCmd) window.__recCmd('llm:' + llmLastAction);
      } else if (action === 'change-provider') {
        llmProvider.focus(); llmProvider.size = Math.min(3, llmProvider.options.length); setTimeout(() => llmProvider.size = 1, 3000);
      } else if (action === 'change-key') {
        llmKey.type = 'text'; llmKey.focus(); llmKey.select();
      } else if (action === 'change-url') {
        llmOllamaUrl.focus(); llmOllamaUrl.select();
      } else if (action === 'skip-llm') {
        if (window.__recCmd) window.__recCmd('llm:cancel');
        llmConfig.style.display = 'none';
      } else if (action === 'configure') {
        if (window.__recCmd) window.__recCmd('llm:show');
      }
    });

    // Expose a helper for other code to flip the suppress flag
    window.__recLLMSuppress = (v) => { llmSuppressChange = !!v; };
  }

  // ── Public API (called from Node via page.evaluate) ────────────────────

  window.__recSetMode = function(mode) {
    currentMode = mode;
    const recSection    = document.getElementById('__rec_record_section');
    const repSection    = document.getElementById('__rec_replay_section');
    const log           = document.getElementById('__rec_log');
    const replayInfo    = document.getElementById('__rec_replay_info');
    const modeLabel     = document.getElementById('__rec_mode_label');
    const blink         = document.getElementById('__rec_blink');
    if (!recSection) return;
    if (mode === 'replay') {
      recSection.style.display  = 'none';
      repSection.style.display  = 'block';
      log.style.display         = 'none';
      replayInfo.style.display  = 'block';
      modeLabel.textContent     = '▶ REPLAY';
      modeLabel.style.color     = '#a5d6a7';
      blink.style.background    = '#43a047';
      blink.style.animationName = 'none';
    } else if (mode === 'idle') {
      recSection.style.display  = 'none';
      repSection.style.display  = 'none';
      log.style.display         = 'none';
      replayInfo.style.display  = 'none';
      modeLabel.textContent     = '⏸';
      modeLabel.style.color     = '#546e7a';
      blink.style.background    = '#546e7a';
      blink.style.animationName = 'none';
    } else {
      recSection.style.display  = 'block';
      repSection.style.display  = 'none';
      log.style.display         = 'block';
      replayInfo.style.display  = 'none';
      modeLabel.textContent     = 'REC';
      modeLabel.style.color     = '#90caf9';
      blink.style.background    = '#f44336';
      blink.style.animationName = '__rec_blink';
    }
  };

  window.__recSetReplayStep = function(info) {
    const h = document.getElementById('__rec_replay_step_header');
    if (h) h.textContent = `Step ${info.stepNum} / ${info.total}`;
    document.getElementById('__rec_step_counter').textContent = `${info.stepNum}/${info.total}`;
    const set = (id, val) => { const el=document.getElementById(id); if(el) el.textContent=val||''; };
    set('ri_type',    info.type || '');
    set('ri_preview', info.preview || '');
    set('ri_locator', info.locator || '(none)');
    set('ri_status',  (info.statusIcon||'') + ' ' + (info.statusText||''));
    const execBtn = document.getElementById('__rec_btn_execute');
    if (execBtn) {
      execBtn.disabled = !!info.locked;
      execBtn.style.opacity = info.locked ? '0.4' : '1';
    }
    const backBtn = document.getElementById('__rec_btn_back');
    if (backBtn) {
      backBtn.disabled = !!info.isFirst;
      backBtn.style.opacity = info.isFirst ? '0.4' : '1';
    }
    const overrideInput = document.getElementById('__rec_locator_override');
    if (overrideInput) overrideInput.value = info.locator || '';
  };

  window.__recSetStatus = function(text) {
    const bar = document.getElementById('__rec_status_bar');
    if (!bar) return;
    bar.textContent = text || '';
    const t = text || '';
    if (t.startsWith('✅') || t.startsWith('🔧')) bar.style.color = '#4caf50';
    else if (t.startsWith('❌'))                   bar.style.color = '#ef5350';
    else if (t.startsWith('⚠️'))                  bar.style.color = '#ff9800';
    else if (t.startsWith('⏳') || t.startsWith('🛠') || t.startsWith('▶')) bar.style.color = '#ffd54f';
    else                                           bar.style.color = '#80cbc4';
  };

  window.__recShowFileChooser = function(show, hint) {
    const fc = document.getElementById('__rec_file_chooser');
    if (!fc) return;
    fc.style.display = show ? 'block' : 'none';
    if (show) {
      const inp = document.getElementById('__rec_file_input');
      if (inp) { inp.value = ''; inp.focus(); }
      if (hint) document.querySelector('#__rec_file_chooser .fc-label').textContent = hint;
      document.getElementById('__rec_status_bar').textContent = '📁 File chooser open — paste path below';
    }
  };

  window.__recAddHistory = function(entry) {
    const list = document.getElementById('__rec_history_list');
    if (!list) return;
    list.style.display = 'block';
    const placeholder = list.querySelector('[style*="italic"]');
    if (placeholder) placeholder.remove();
    const row = document.createElement('div');
    row.className = 'hist-item';
    row.dataset.stepIdx = entry.stepIdx;
    const unskipHtml = entry.icon === '⏭'
      ? `<button class="hi-unskip" data-stepidx="${entry.stepIdx}" title="Unskip — replay this step">↩</button>`
      : '';
    row.innerHTML = `<button class="hi-trash" data-stepidx="${entry.stepIdx}">🗑</button>${unskipHtml}<span class="hi-text">${entry.icon} [${entry.stepNum}] ${entry.type} — ${entry.preview}</span>`;
    row.querySelector('.hi-trash').addEventListener('click', ev => {
      ev.stopPropagation();
      const n = parseInt(ev.currentTarget.dataset.stepidx);
      row.remove();
      if (window.__recCmd) window.__recCmd('replay:remove:' + n);
    });
    const unskipEl = row.querySelector('.hi-unskip');
    if (unskipEl) {
      unskipEl.addEventListener('click', ev => {
        ev.stopPropagation();
        const n = parseInt(ev.currentTarget.dataset.stepidx);
        // Mark visually
        row.querySelector('.hi-text').style.color = '#90caf9';
        if (window.__recCmd) window.__recCmd('replay:unskip:' + n);
      });
    }
    list.appendChild(row);
    while (list.children.length > 8) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  };

  window.__recShowSession = function(show, info) {
    const sec    = document.getElementById('__rec_session_section');
    const recSec = document.getElementById('__rec_record_section');
    const log    = document.getElementById('__rec_log');
    const divider = document.querySelector('.rec-divider');
    if (!sec) return;
    sec.style.display = show ? 'block' : 'none';
    if (recSec) recSec.style.display = show ? 'none' : 'block';
    if (log)    log.style.display    = show ? 'none' : 'block';
    if (divider) divider.style.display = show ? 'none' : 'block';
    if (show && info) {
      const el = document.getElementById('__rec_session_info');
      if (el) el.textContent = info;
    }
  };

  window.__recShowStartup = function(show, info) {
    const sec    = document.getElementById('__rec_startup_section');
    const recSec = document.getElementById('__rec_record_section');
    const log    = document.getElementById('__rec_log');
    const divider = document.querySelector('.rec-divider');
    if (!sec) return;
    sec.style.display = show ? 'block' : 'none';
    if (recSec) recSec.style.display = show ? 'none' : 'block';
    if (log)    log.style.display    = show ? 'none' : 'block';
    if (divider) divider.style.display = show ? 'none' : 'block';
    if (show && info) {
      const el = document.getElementById('__rec_startup_info');
      if (el) el.textContent = info;
    }
  };

  window.__recShowSessionList = function(sessions) {
    const container = document.getElementById('__rec_session_items');
    if (!container) return;
    container.innerHTML = '';
    if (!sessions || sessions.length === 0) {
      container.innerHTML = '<div style="color:#37474f;font-size:10px;font-style:italic;padding:4px">No saved sessions — record one!</div>';
      return;
    }
    sessions.forEach(s => {
      const row = document.createElement('div');
      row.className = 'session-item';
      row.dataset.slug = s.slug;
      row.innerHTML = `<span class="si-name" title="${s.slug}">${s.name || s.slug}</span><span class="si-count">${s.stepCount} steps</span><button class="si-del" title="Delete">🗑</button>`;
      row.addEventListener('click', e => {
        if (e.target.classList.contains('si-del')) return;
        e.stopPropagation();
        container.querySelectorAll('.session-item').forEach(r => r.classList.remove('selected'));
        row.classList.add('selected');
        if (window.__recCmd) window.__recCmd('startup:load:' + s.slug);
      });
      row.querySelector('.si-del').addEventListener('click', e => {
        e.stopPropagation();
        if (window.__recCmd) window.__recCmd('startup:delete:' + s.slug);
      });
      container.appendChild(row);
    });
  };

  window.__recShowSaveAs = function(defaultName) {
    const sec    = document.getElementById('__rec_saveas_section');
    const recSec = document.getElementById('__rec_record_section');
    const log    = document.getElementById('__rec_log');
    if (!sec) return;
    if (recSec) recSec.style.display = 'none';
    if (log)    log.style.display    = 'none';
    sec.style.display = 'block';
    const inp = document.getElementById('__rec_saveas_name');
    if (inp) { inp.value = defaultName || ''; setTimeout(() => inp.focus(), 50); }
  };

  window.__recHideSaveAs = function() {
    const sec = document.getElementById('__rec_saveas_section');
    if (sec) sec.style.display = 'none';
  };

  window.__recShowReview = function(steps) {
    const sec = document.getElementById('__rec_review_section');
    if (!sec) return;
    if (steps === false) { sec.style.display = 'none'; return; }
    reviewMarked = new Set();
    const list = document.getElementById('__rec_review_list');
    if (!list) return;
    list.innerHTML = '';
    (steps || []).forEach((s, idx) => {
      const row = document.createElement('div');
      row.className = 'review-item';
      const icon = s.mode === 'wait' ? '⏱' : s.best ? '✅' : '⚠️';
      const modeLabel = s.mode === 'wait'
        ? `wait ${s.ms}ms`
        : s.mode === 'fill' ? `fill("${(s.fillVal||'').substring(0,12)}")` : s.mode;
      const preview = (s.data?.text || s.data?.placeholder || s.data?.tag || '?').substring(0,28).replace(/\n/g,' ');
      row.innerHTML = `<input type="checkbox" class="ri-cb" data-idx="${idx}" title="Select for slice-save"><button class="ri-trash" data-idx="${idx}">🗑</button><span class="ri-text">${icon} [${idx+1}] ${modeLabel} — ${preview}</span>`;
      row.querySelector('.ri-trash').addEventListener('click', e => {
        e.stopPropagation();
        const i = parseInt(e.currentTarget.dataset.idx);
        if (reviewMarked.has(i)) { reviewMarked.delete(i); row.classList.remove('marked'); }
        else { reviewMarked.add(i); row.classList.add('marked'); }
      });
      row.querySelector('.ri-cb').addEventListener('click', e => e.stopPropagation());
      list.appendChild(row);
    });
    sec.style.display = 'block';
    const bar = document.getElementById('__rec_status_bar');
    if (bar) bar.textContent = `Review — ${steps.length} step${steps.length===1?'':'s'}. Mark to remove, then confirm.`;
  };

  window.__recShowStepsList = function(steps, currentIdx) {
    const list = document.getElementById('__rec_steps_list');
    if (!list) return;
    list.innerHTML = '';
    let dragSrcIdx = null;
    (steps || []).forEach((s, idx) => {
      const row = document.createElement('div');
      row.className = 'so-row' + (idx === currentIdx ? ' so-current' : '');
      row.draggable = true;
      row.dataset.idx = idx;
      const icon = s.mode === 'wait' ? '⏱' : (s.best || s.mode === 'assert-url' || s.mode === 'assert-title' || s.mode === 'press') ? '✅' : '⚠️';
      const ml = s.mode === 'wait' ? `wait ${s.ms}ms`
        : s.mode === 'fill' ? `fill("${(s.fillVal||'').substring(0,10)}")`
        : s.mode;
      const prev = (s.data?.text || s.data?.placeholder || s.data?.tag || '').substring(0,22).replace(/\n/g,' ');
      row.innerHTML = `<span class="so-drag" title="Drag to reorder">⠿</span><input type="checkbox" class="so-cb" data-idx="${idx}"><span class="so-text">${icon} [${idx+1}] ${ml}${prev?' — '+prev:''}</span><button class="so-del" data-idx="${idx}" title="Remove step">🗑</button>`;
      row.querySelector('.so-cb').addEventListener('click', e => e.stopPropagation());
      row.querySelector('.so-del').addEventListener('click', e => {
        e.stopPropagation();
        if (window.__recCmd) window.__recCmd('replay:remove:' + idx);
        row.remove();
      });
      // drag-to-reorder
      row.addEventListener('dragstart', e => { dragSrcIdx = idx; e.dataTransfer.effectAllowed = 'move'; row.style.opacity = '0.4'; });
      row.addEventListener('dragend',   () => { row.style.opacity = '1'; dragSrcIdx = null; });
      row.addEventListener('dragover',  e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.style.background = '#0d2a4a'; });
      row.addEventListener('dragleave', () => { row.style.background = ''; });
      row.addEventListener('drop', e => {
        e.preventDefault(); row.style.background = '';
        const toIdx = idx;
        if (dragSrcIdx === null || dragSrcIdx === toIdx) return;
        if (window.__recCmd) window.__recCmd(`replay:reorder:${dragSrcIdx},${toIdx}`);
      });
      list.appendChild(row);
    });
  };

  window.__recUpdatePanel = function(stepNum, logEntry) {
    document.getElementById('__rec_step_counter').textContent = 'step ' + stepNum;
    const log = document.getElementById('__rec_log');
    if (log) {
      const div = document.createElement('div');
      div.textContent = logEntry;
      log.appendChild(div);
      while (log.children.length > 10) log.removeChild(log.firstChild);
      log.scrollTop = log.scrollHeight;
    }
    document.getElementById('__rec_status_bar').textContent = `[${stepNum}] ${logEntry}`;
  };

  // ── Recovery bar ──
  const RECOVERY_MAP = {
    'retry':          { cmd: 'replay:next',           label: '▶ Retry',          cls: 'green'  },
    'skip':           { cmd: 'replay:skip',           label: '⏭ Skip',           cls: ''       },
    'back':           { cmd: 'replay:back',           label: '◀ Back',           cls: ''       },
    'force-fix':      { cmd: 'replay:force',          label: '🔧 Force-Fix',     cls: 'blue'   },
    'fix-manually':   { cmd: 'replay:manual',         label: '🛠 Fix Manually',  cls: 'blue'   },
    'ask-llm':        { cmd: 'replay:ask-llm',        label: '🤖 Ask LLM',      cls: 'blue'   },
    'abort-save':     { cmd: 'replay:abort-save',     label: '✖ Abort→Save',    cls: 'yellow' },
    'quit':           { cmd: 'replay:quit',           label: '✖ Quit',           cls: 'red'    },
    'keep-recording': { cmd: 'record:keep-going',     label: '▶ Keep Recording', cls: 'green'  },
    'discard':        { cmd: 'record:discard',        label: '🗑 Discard',       cls: 'red'    },
    'save-first':     { cmd: 'record:save-first',     label: '💾 Save First',    cls: 'blue'   },
    'overwrite':      { cmd: 'saveas:overwrite',      label: '🔁 Overwrite',     cls: 'yellow' },
    'rename':         { cmd: 'saveas:rename-prompt',  label: '✏ Rename',         cls: ''       },
    'cancel-save':    { cmd: 'saveas:cancel',         label: '✖ Cancel',         cls: 'red'    },
    'heal-all':        { cmd: 'replay:heal-all',        label: '🤖 Re-heal All',    cls: 'blue'   },
    'skip-all':        { cmd: 'replay:skip-all',        label: '⏭ Skip All',        cls: ''       },
    'configure-llm':   { cmd: 'llm:show',               label: '⚙ Configure LLM',   cls: 'blue'   },
    'delete-corrupt':  { cmd: 'replay:delete-corrupt',  label: '🗑 Delete Corrupt',  cls: 'red'    },
    'pick-another':    { cmd: 'replay:pick-another',    label: '↩ Pick Another',    cls: ''       },
    'change-provider': { cmd: 'replay:change-provider', label: '🔄 Change Provider', cls: 'blue'   },
    'change-key':      { cmd: 'replay:change-key',      label: '🔑 Change Key',      cls: 'blue'   },
    'change-url':      { cmd: 'replay:change-url',      label: '🌐 Change URL',      cls: 'blue'   },
    'skip-llm':        { cmd: 'replay:skip-llm',        label: '⏭ Skip LLM',        cls: ''       },
    'intent-retry':    { cmd: 'llm:intent:retry',       label: '🔁 Retry Intent',    cls: 'purple' },
    'manual-pick':     { cmd: 'record:intent-manual',   label: '🛠 Pick Manually',   cls: 'blue'   },
    'skip-intent':     { cmd: 'record:intent-skip',     label: '⏭ Skip',             cls: ''       },
    'configure':       { cmd: 'llm:show',               label: '⚙ Configure LLM',   cls: 'blue'   },
  };

  window.__recShowRecovery = function(choices) {
    const bar = document.getElementById('__rec_recovery_bar');
    if (!bar) return;
    bar.innerHTML = '';
    if (!choices || !choices.length) { bar.classList.remove('show'); return; }
    const row = document.createElement('div');
    row.className = 'rec-btn-row';
    choices.forEach(c => {
      const meta = typeof c === 'string'
        ? (RECOVERY_MAP[c] || { cmd: c, label: c, cls: '' })
        : c;
      const btn = document.createElement('button');
      btn.className = 'rec-btn ' + (meta.cls || '');
      btn.dataset.cmd = meta.cmd;
      btn.textContent = meta.label;
      btn.style.flex = '1 1 auto';
      btn.style.fontSize = '10px';
      row.appendChild(btn);
    });
    bar.appendChild(row);
    bar.classList.add('show');
  };

  window.__recHideRecovery = function() {
    const bar = document.getElementById('__rec_recovery_bar');
    if (bar) { bar.classList.remove('show'); bar.innerHTML = ''; }
  };

  // ── LLM badge + config ──
  window.__recUpdateLLMBadge = function(info, tokens, cost) {
    const badge = document.getElementById('__rec_llm_badge');
    if (!badge) return;
    const prov = badge.querySelector('.lb-provider');
    const state = badge.querySelector('.lb-state');
    const usage = badge.querySelector('.lb-usage');
    if (prov)  prov.textContent  = info?.provider ? `${info.provider}${info.model ? ' / ' + info.model : ''}` : '—';
    if (state) {
      if (info?.configured) {
        state.className = 'lb-state lb-status-ok';
        state.textContent = '✓ ready';
      } else {
        state.className = 'lb-state lb-status-bad';
        state.textContent = info?.provider === 'ollama' ? 'local' : 'needs key';
      }
    }
    if (usage) {
      if (tokens && tokens.calls > 0) {
        usage.textContent = `${tokens.calls} call${tokens.calls === 1 ? '' : 's'}` +
          (cost > 0 ? ` · $${cost.toFixed(4)}` : '');
      } else {
        usage.textContent = '';
      }
    }
  };

  window.__recShowLLMConfig = function(payload) {
    const sec = document.getElementById('__rec_llm_config');
    if (!sec) return;
    if (window.__recLLMSuppress) window.__recLLMSuppress(true);
    try {
      const providerSel = document.getElementById('__rec_llm_provider');
      if (providerSel) providerSel.value = payload.provider || 'openai';

      // Populate model dropdown
      const modelSel = document.getElementById('__rec_llm_model');
      if (modelSel) {
        const opts = (payload.installedModels && payload.installedModels.length
          ? payload.installedModels
          : (payload.knownModels || []));
        // Always include current model
        const set = new Set(opts);
        if (payload.model) set.add(payload.model);
        modelSel.innerHTML = '';
        Array.from(set).forEach(m => {
          const o = document.createElement('option');
          o.value = m; o.textContent = m;
          if (m === payload.model) o.selected = true;
          modelSel.appendChild(o);
        });
        // Allow custom entry: append <custom> marker
        const custom = document.createElement('option');
        custom.value = '__custom__'; custom.textContent = '+ custom model…';
        modelSel.appendChild(custom);
        // Keep boot-section llmPrevModel in sync so Cancel reverts to correct value
        if (window.__recSetPrevModel) window.__recSetPrevModel(payload.model || '');
      }

      const keyInp = document.getElementById('__rec_llm_key');
      if (keyInp) {
        keyInp.type = 'password';
        keyInp.value = payload.keyMasked || '';
        keyInp.placeholder = payload.provider === 'openai' ? 'sk-...'
          : payload.provider === 'anthropic' ? 'sk-ant-...'
          : '';
      }

      const ollamaInp = document.getElementById('__rec_llm_ollama_url');
      if (ollamaInp) ollamaInp.value = payload.ollamaUrl || 'http://localhost:11434';

      const keySec    = document.getElementById('__rec_llm_key_section');
      const ollamaSec = document.getElementById('__rec_llm_ollama_section');
      if (payload.provider === 'ollama') {
        if (keySec)    keySec.style.display    = 'none';
        if (ollamaSec) ollamaSec.style.display = 'block';
      } else {
        if (keySec)    keySec.style.display    = 'block';
        if (ollamaSec) ollamaSec.style.display = 'none';
      }

      const path = document.getElementById('__rec_llm_config_path');
      if (path && payload.configPath) path.textContent = 'Saved to: ' + payload.configPath;

      sec.style.display = 'block';
    } finally {
      if (window.__recLLMSuppress) window.__recLLMSuppress(false);
    }

  };

  window.__recHideLLMConfig = function() {
    const sec = document.getElementById('__rec_llm_config');
    if (sec) sec.style.display = 'none';
    const status = document.getElementById('__rec_llm_status');
    if (status) { status.style.display = 'none'; status.className = ''; status.textContent = ''; }
    const rec = document.getElementById('__rec_llm_recovery');
    if (rec) { rec.classList.remove('show'); rec.innerHTML = ''; }
  };

  window.__recLLMStatus = function(kind, text, recovery) {
    const el = document.getElementById('__rec_llm_status');
    const rec = document.getElementById('__rec_llm_recovery');
    if (el) { el.className = kind || 'info'; el.textContent = text || ''; el.style.display = 'block'; }
    if (rec) {
      rec.innerHTML = '';
      if (Array.isArray(recovery) && recovery.length) {
        const LABELS = {
          'retry':           { icon: '🔁', text: 'Retry',         cls: 'blue'   },
          'change-provider': { icon: '🔀', text: 'Change provider', cls: ''     },
          'change-key':      { icon: '✏',  text: 'Change key',    cls: ''       },
          'change-url':      { icon: '🌐', text: 'Change URL',    cls: ''       },
          'skip-llm':        { icon: '⏭', text: 'Skip LLM',       cls: 'red'    },
          'configure':       { icon: '⚙',  text: 'Open config',   cls: 'blue'   },
        };
        recovery.forEach(a => {
          const meta = LABELS[a] || { icon: '•', text: a, cls: '' };
          const b = document.createElement('button');
          b.className = 'rec-btn ' + meta.cls;
          b.dataset.recovery = a;
          b.textContent = `${meta.icon} ${meta.text}`;
          b.style.flex = '1 1 auto';
          rec.appendChild(b);
        });
        rec.classList.add('show');
      } else {
        rec.classList.remove('show');
      }
    }
  };

  // ── Tooltip ────────────────────────────────────────────────────────────
  function injectTooltip() {
    if (document.getElementById('__rec_tip')) return;
    tip = document.createElement('div');
    tip.id = '__rec_tip'; tip.style.display = 'none';
    document.body.appendChild(tip);
  }

  function init() { injectTooltip(); injectPanel(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // ── Element helpers ────────────────────────────────────────────────────
  function getPreview(el) {
    const tag=el.tagName.toLowerCase(), id=el.id?`#${el.id}`:'';
    const tid=el.getAttribute('data-testid')?`[testid="${el.getAttribute('data-testid')}"]`:'';
    const cls=typeof el.className==='string'&&el.className?'.'+el.className.trim().split(/\s+/).slice(0,2).join('.'):'';
    return `<${tag}${id||tid||cls}> ${(el.innerText||'').trim().substring(0,40)}`;
  }
  function getParents(el) {
    const a=[]; let c=el.parentElement;
    for(let i=0;i<4&&c&&c.tagName!=='BODY';i++){
      a.push({tag:c.tagName.toLowerCase(),id:c.id||'',className:typeof c.className==='string'?c.className:'',
        testid:c.getAttribute('data-testid')||'',childIndex:Array.from(c.children).indexOf(el)});
      c=c.parentElement;
    }
    return a;
  }
  function getDataAttrs(el){const d={};for(const a of el.attributes)if(a.name.startsWith('data-'))d[a.name]=a.value;return d;}
  function absXPath(n){
    if(n.id)return'//*[@id="'+n.id+'"]';
    const p=[];let x=n;
    while(x&&x.nodeType===1){let idx=1,s=x.previousElementSibling;
      while(s){if(s.tagName===x.tagName)idx++;s=s.previousElementSibling;}
      p.unshift(x.tagName.toLowerCase()+(idx>1?'['+idx+']':''));x=x.parentElement;}
    return'/'+p.join('/');
  }
  function elData(el){
    return{tag:el.tagName.toLowerCase(),id:el.id||'',className:typeof el.className==='string'?el.className:'',
      testid:el.getAttribute('data-testid')||el.getAttribute('data-test-id')||el.getAttribute('data-qa')||'',
      text:(el.innerText||el.textContent||'').trim().substring(0,100),
      placeholder:el.getAttribute('placeholder')||'',ariaLabel:el.getAttribute('aria-label')||'',
      role:el.getAttribute('role')||'',inputType:el.getAttribute('type')||'',
      name:el.getAttribute('name')||'',href:el.getAttribute('href')||'',
      dataAttrs:getDataAttrs(el),
      currentValue:'value' in el ? String(el.value||'') : '',
      currentChecked:el.type==='checkbox'||el.type==='radio' ? !!el.checked : false,
      siblingIndex:el.parentElement?Array.from(el.parentElement.children).indexOf(el):-1,
      parents:getParents(el),absoluteXPath:absXPath(el)};
  }
  function flash(el,color,bg){
    const p=el.getAttribute('style')||'';
    el.classList.remove('__rec_h');
    el.setAttribute('style',p+`;outline:3px solid ${color}!important;background:${bg}!important`);
    setTimeout(()=>el.setAttribute('style',p),900);
  }

  // ── Event listeners ────────────────────────────────────────────────────
  document.addEventListener('mouseover',e=>{
    const el=e.target;
    if(el.closest('#__rec_panel')||el.id==='__rec_tip')return;
    if(hoverEl&&hoverEl!==el)hoverEl.classList.remove('__rec_h');
    hoverEl=el; el.classList.add('__rec_h');
    if(!tip)injectTooltip();
    if(tip){tip.textContent=getPreview(el);tip.style.display='block';}
  },true);
  document.addEventListener('mouseout',e=>{
    if(e.target.closest&&e.target.closest('#__rec_panel'))return;
    e.target.classList.remove('__rec_h');
    if(tip)tip.style.display='none';
  },true);
  document.addEventListener('click',e=>{
    if(typeof window.__recClick!=='function')return;
    const el=e.target;
    if(el.closest('#__rec_panel')||el.id==='__rec_tip')return;
    window.__recClick(elData(el));
    flash(el,'#00e676','rgba(0,230,118,0.12)');
  },true);
  document.addEventListener('change',e=>{
    const el=e.target;
    if(el.closest('#__rec_panel'))return;
    const tag=el.tagName.toLowerCase();
    if(!['input','textarea','select'].includes(tag))return;
    if(el.type==='file')return;
    if(el.type==='checkbox'||el.type==='radio'){
      if(typeof window.__recCheck!=='function')return;
      const d=elData(el); d.checked=el.checked; d.fillValue=el.value;
      window.__recCheck(d); flash(el,'#ce93d8','rgba(206,147,216,0.15)'); return;
    }
    if(typeof window.__recFill!=='function')return;
    const d=elData(el);
    d.fillValue=tag==='select'?(el.options[el.selectedIndex]?.value||el.value):el.value;
    window.__recFill(d); flash(el,'#ffd600','rgba(255,214,0,0.12)');
  },true);
}

module.exports = { panelScript };
