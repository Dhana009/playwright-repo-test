// Shared mutable state — replaces global.__* from the monolith.
// Modules mutate fields on this object instead of polluting the global namespace.

const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;

const state = {
  // Command routing — set by whichever mode (record/replay/review/startup) is active.
  // Commands that arrive before a handler is set are buffered here and drained
  // synchronously when the next handler is assigned via setCmdHandler().
  _cmdHandler: null,
  _pendingCmds: [],
  get cmdHandler() { return this._cmdHandler; },
  set cmdHandler(fn) {
    this._cmdHandler = fn;
    if (fn && this._pendingCmds.length) {
      const pending = this._pendingCmds.splice(0);
      for (const cmd of pending) {
        try { fn(cmd); } catch (_) {}
      }
    }
  },

  // Capture callback — set during recording (and during Fix Manually) to receive clicks/fills/checks.
  onCapture: null,

  // Resolves when the replay Stop button is pressed — used by Promise.race in doReplay.
  stopResolve: null,

  // Resolves when the user submits a file path from the panel file-chooser.
  filePathResolve: null,

  // True while the file chooser owns the terminal stdin (prevents double-capturing "cancel").
  blockTerminal: false,

  // LLM usage counters — accumulated across the session.
  llmTokens: { input: 0, output: 0, calls: 0 },

  // Currently-recording steps reference + step number counter — read by the dialog/filechooser
  // handlers in the main entry.
  stepsRef: [],
  stepNumRef: { n: 1 },

  // Readline interface — owned by the entry file, exposed so submodules can add/remove listeners.
  rl: null,

  // Constants.
  STEP_TIMEOUT: 30000,
  STEPS_FILE: 'recording-steps.json',
  SESSIONS_DIR: 'sessions',
  AsyncFunction,
};

module.exports = state;
