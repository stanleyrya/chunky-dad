// ============================================================================
// SCRIPTABLE ADAPTER - iOS ENVIRONMENT SPECIFIC CODE
// ============================================================================
// ⚠️  AI ASSISTANT WARNING: This file contains iOS/Scriptable ONLY code
//
// ✅ THIS FILE SHOULD CONTAIN:
// ✅ Scriptable APIs (Request, Calendar, FileManager, Alert, Notification)
// ✅ iOS-specific HTTP requests and calendar operations
// ✅ Scriptable-specific file operations and UI
//
// ❌ NEVER ADD THESE TO THIS FILE:
// ❌ Web APIs (fetch, DOMParser, localStorage, document, window)
// ❌ Business logic (that belongs in shared-core.js)
// ❌ Parsing logic (that belongs in parsers/)
//
// 📖 READ scripts/README.md BEFORE EDITING - Contains full architecture rules
// ============================================================================

/**
 * Author: Ryan Stanley (stanleyrya@gmail.com)
 * Tips: https://www.paypal.me/stanleyrya
 *
 * Class that can capture the time functions take in milliseconds then export them to a CSV.
 *
 * This is a minified version but it can be replaced with the full version here!
 * https://github.com/stanleyrya/scriptable-playground/tree/main/json-file-manager
 *
 * Usage:
 *  * wrap(fn, args): Wrap the function calls you want to monitor with this wrapper.
 *  * appendPerformanceDataToFile(relativePath): Use at the end of your script to write the metrics to the CSV file at the relative file path.
 */
class PerformanceDebugger {
  constructor() {
    this.performanceResultsInMillis = {};
  }
  async wrap(e, t, i) {
    const r = Date.now(),
      s = await e.apply(null, t),
      n = Date.now(),
      a = i || e.name;
    return ((this.performanceResultsInMillis[a] = n - r), s);
  }
  async appendPerformanceDataToFile(e) {
    const t = this.getFileManager(),
      i = this.getCurrentDir() + e,
      r = e.split("/");
    if (r > 1) {
      const e = r[r.length - 1],
        s = i.replace("/" + e, "");
      t.createDirectory(s, !0);
    }
    if (t.fileExists(i) && t.isDirectory(i))
      throw "Performance file is a directory, please delete!";
    let s,
      n,
      a = Object.getOwnPropertyNames(this.performanceResultsInMillis);
    if (t.fileExists(i)) {
      (console.log(
        "File exists, reading headers. To keep things easy we're only going to write to these headers.",
      ),
        await t.downloadFileFromiCloud(i),
        (n = t.readString(i)),
        (s = this.getFirstLine(n).split(",")));
    } else
      (console.log("File doesn't exist, using available headers."),
        (n = (s = a).toString()));
    n = n.concat("\n");
    for (const e of s)
      (this.performanceResultsInMillis[e] &&
        (n = n.concat(this.performanceResultsInMillis[e])),
        (n = n.concat(",")));
    ((n = n.slice(0, -1)), t.writeString(i, n));
  }
  getFirstLine(e) {
    var t = e.indexOf("\n");
    return (-1 === t && (t = void 0), e.substring(0, t));
  }
  getFileManager() {
    try {
      return FileManager.iCloud();
    } catch (e) {
      return FileManager.local();
    }
  }
  getCurrentDir() {
    const e = this.getFileManager(),
      t = module.filename;
    return t.replace(e.fileName(t, !0), "");
  }
}
const performanceDebugger = new PerformanceDebugger();

/**
 * Author: Ryan Stanley (stanleyrya@gmail.com)
 * Tips: https://www.paypal.me/stanleyrya
 *
 * Class that can write logs to the file system.
 *
 * This is a minified version but it can be replaced with the full version here!
 * https://github.com/stanleyrya/scriptable-playground/tree/main/file-logger
 *
 * Usage:
 *  * log(line): Adds the log line to the class' internal log buffer.
 *  * writeLogs(relativePath): Writes the stored logs to the relative file path.
 */
class FileLogger {
  constructor(options = {}) {
    this.entries = [];
    this.totalBytes = 0;
    this.maxLines = Number.isFinite(options.maxLines) ? options.maxLines : 8000;
    this.maxBytes = Number.isFinite(options.maxBytes)
      ? options.maxBytes
      : 1000000;
    this.captureMode = options.captureMode || "all";
    this.consoleWrapped = false;
    this.originalConsole = null;
  }

  configure(options = {}) {
    if (Number.isFinite(options.maxLines)) {
      this.maxLines = options.maxLines;
    }
    if (Number.isFinite(options.maxBytes)) {
      this.maxBytes = options.maxBytes;
    }
    if (typeof options.captureMode === "string") {
      this.captureMode = options.captureMode;
    }
  }

  get logs() {
    return this.getLogText({ mode: "full" });
  }

  log(line) {
    this.append("info", line);
  }

  warn(line) {
    this.append("warn", line);
  }

  error(line) {
    this.append("error", line);
  }

  captureConsole() {
    if (this.consoleWrapped) {
      return;
    }
    this.consoleWrapped = true;
    this.originalConsole = {
      log: typeof console.log === "function" ? console.log : null,
      warn: typeof console.warn === "function" ? console.warn : null,
      error: typeof console.error === "function" ? console.error : null,
    };

    // Debug channel: captured into the log file but NEVER echoed to the visible
    // console. shared-core routes full AI payload dumps here (SharedCore.logDebug)
    // so runs stay readable while the file log retains full detail.
    console.debug = (...args) => {
      const message = this.formatArgs(args);
      this.append("debug", message);
    };

    const callOriginal = (method, message) => {
      const original =
        this.originalConsole?.[method] || this.originalConsole?.log;
      if (typeof original === "function") {
        original.call(console, message);
      }
    };

    console.log = (...args) => {
      const message = this.formatArgs(args);
      this.append("info", message);
      callOriginal("log", message);
    };

    if (typeof console.warn === "function") {
      console.warn = (...args) => {
        const message = this.formatArgs(args);
        this.append("warn", message);
        callOriginal("warn", message);
      };
    }

    if (typeof console.error === "function") {
      console.error = (...args) => {
        const message = this.formatArgs(args);
        this.append("error", message);
        callOriginal("error", message);
      };
    }
  }

  // Scriptable gives every imported module its own console binding, so
  // captureConsole() above only sees THIS module's output. getConsoleTee()
  // hands out a sink the orchestrator can wire into the other modules'
  // consoles (via their __wireConsoleTee helpers) so their lines land in the
  // same run-log file with identical formatting and captureMode gating.
  getConsoleTee() {
    return (level, args) => this.append(level, this.formatArgs(args));
  }

  append(level, message) {
    const normalized = this.normalizeLevel(level);
    if (this.captureMode === "none") {
      return;
    }
    if (
      this.captureMode === "errors" &&
      (normalized === "info" || normalized === "debug")
    ) {
      return;
    }
    const line = this.formatEntry(normalized, message);
    const byteSize = line.length + 1;
    this.entries.push({ level: normalized, line, byteSize });
    this.totalBytes += byteSize;
    this.trimEntries();
  }

  formatEntry(level, message) {
    const safeMessage =
      typeof message === "string" ? message : this.formatArgs([message]);
    return `${new Date().toISOString()} [${level.toUpperCase()}] ${safeMessage}`;
  }

  formatArgs(args) {
    if (!Array.isArray(args) || args.length === 0) {
      return "";
    }
    return args.map((arg) => this.formatArg(arg)).join(" ");
  }

  formatArg(arg) {
    if (arg instanceof Error) {
      return arg.stack || arg.message || String(arg);
    }
    if (arg === null) return "null";
    if (arg === undefined) return "undefined";
    const argType = typeof arg;
    if (argType === "string") return arg;
    if (argType === "number" || argType === "boolean" || argType === "bigint") {
      return String(arg);
    }
    if (argType === "function") {
      return `[Function ${arg.name || "anonymous"}]`;
    }
    if (argType === "object") {
      try {
        return JSON.stringify(arg);
      } catch (e) {
        return String(arg);
      }
    }
    return String(arg);
  }

  normalizeLevel(level) {
    const normalized = String(level || "info").toLowerCase();
    if (normalized === "warn" || normalized === "warning") return "warn";
    if (normalized === "error") return "error";
    if (normalized === "debug") return "debug";
    return "info";
  }

  trimEntries() {
    const hasMaxLines = Number.isFinite(this.maxLines) && this.maxLines > 0;
    const hasMaxBytes = Number.isFinite(this.maxBytes) && this.maxBytes > 0;

    while (hasMaxLines && this.entries.length > this.maxLines) {
      const removed = this.entries.shift();
      this.totalBytes -= removed ? removed.byteSize : 0;
    }

    while (
      hasMaxBytes &&
      this.totalBytes > this.maxBytes &&
      this.entries.length > 0
    ) {
      const removed = this.entries.shift();
      this.totalBytes -= removed ? removed.byteSize : 0;
    }
  }

  getLogText(options = {}) {
    const mode = String(options.mode || "full").toLowerCase();
    if (mode === "summary" || mode === "none" || mode === "off") {
      return "";
    }

    let entries = this.entries;
    if (mode === "errors" || mode === "error") {
      entries = entries.filter(
        (entry) => entry.level === "error" || entry.level === "warn",
      );
    }

    if (
      Number.isFinite(options.maxLines) &&
      options.maxLines > 0 &&
      entries.length > options.maxLines
    ) {
      entries = entries.slice(-options.maxLines);
    }

    if (Number.isFinite(options.maxBytes) && options.maxBytes > 0) {
      let totalBytes = 0;
      const trimmed = [];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i];
        totalBytes += entry.byteSize;
        if (totalBytes > options.maxBytes) {
          break;
        }
        trimmed.push(entry);
      }
      entries = trimmed.reverse();
    }

    if (!entries.length) {
      return "";
    }

    return `${entries.map((entry) => entry.line).join("\n")}\n`;
  }

  writeLogs(relativePath, options = {}) {
    const fm = this.getFileManager();
    const fullPath = this.getCurrentDir() + relativePath;
    const pathParts = relativePath.split("/");

    if (pathParts.length > 1) {
      const fileName = pathParts[pathParts.length - 1];
      const dirPath = fullPath.replace("/" + fileName, "");
      try {
        fm.createDirectory(dirPath, true);
      } catch (dirErr) {
        console.log(
          `📱 FileLogger: Directory creation failed: ${dirErr.message}`,
        );
      }
    }

    if (fm.fileExists(fullPath) && fm.isDirectory(fullPath)) {
      throw new Error("Log file is a directory, please delete!");
    }

    const content = this.getLogText(options);
    try {
      fm.writeString(fullPath, content);
      console.log(`📱 Scriptable: Successfully wrote logs to ${fullPath}`);
    } catch (writeErr) {
      console.log(`📱 Scriptable: Failed to write logs: ${writeErr.message}`);
      throw writeErr;
    }
  }

  getFileManager() {
    try {
      return FileManager.iCloud();
    } catch (e) {
      return FileManager.local();
    }
  }

  getCurrentDir() {
    const fm = this.getFileManager();
    const filename = module.filename;
    return filename.replace(fm.fileName(filename, true), "");
  }
}
const logger = new FileLogger();
logger.captureConsole();

const DEFAULT_CAPTURE_LOG_MAX_LINES = 30000;
const DEFAULT_CAPTURE_LOG_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_DISPLAY_LOG_MAX_LINES = 12000;
// Captures: 1=scheme, 2=authority, 3=path, 4=query (without fragment).
const SIMPLE_URL_PARSE_REGEX =
  /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i;

// Byte budget for the one-read-per-URL-per-run memo (see getRunPageMemoKey).
// The phone has far less headroom than the Mac, so this is deliberately a
// quarter of the Node budget: enough for a venue run, never enough to matter.
const RUN_PAGE_MEMO_MAX_BYTES = 6 * 1024 * 1024;
const HEADER_LOGO_URL = "https://chunky.dad/favicons/logo-hero.png";
const HEADER_LOGO_CACHE_FILE = "logo-hero.png";
const HEADER_LOGO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// The header logo is drawn at ~50 CSS px. The cached source is 320x320 and
// 96,923 bytes — photo-like pixels in a lossless format, which inlines as a
// ~129 KB base64 data URI, by far the heaviest single non-card item on the
// page. Downscaled to 160 px (still 3x the drawn size, so it stays crisp on a
// 3x screen) and re-encoded as JPEG it costs ~16 KB instead. The re-encoded
// data URI is cached next to the PNG so it is built once, not once per page.
const HEADER_LOGO_INLINE_PX = 160;
const HEADER_LOGO_INLINE_CACHE_FILE = "logo-hero-inline.txt";
const { EventSchema: SharedEventSchema } = importModule("event-schema");
const { SharedCore } = importModule("shared-core");
const { RunLogSummary } = importModule("run-log-summary");
const { EventProvenance } = importModule("event-provenance");

if (
  !SharedEventSchema ||
  typeof SharedEventSchema.parseNotesIntoFields !== "function"
) {
  throw new Error(
    "ScriptableAdapter requires EventSchema to be loaded before adapter initialization",
  );
}

class ScriptableAdapter {
  constructor(config = {}) {
    this.config = {
      timeout: config.timeout || 30000,
      // Honest and reachable: a site owner who dislikes the traffic can find
      // out who we are instead of blocking an anonymous client.
      userAgent: config.userAgent || "chunky-dad-scraper/1.0 (+https://chunky.dad)",
      ...config,
    };

    // Store cities configuration for calendar mapping
    this.cities = config.cities || {};
    this.lastResults = null; // Store last results for calendar display

    // FileManager available for fallbacks
    this.fm = FileManager.iCloud();

    // Initialize directory paths — the data folder lives outside
    // Scriptable's own folder once the owner has moved it (resolveDataRoot).
    this.baseDir = ScriptableAdapter.resolveDataRoot(this.fm);
    this.runsDir = this.fm.joinPath(this.baseDir, "runs");
    this.logsDir = this.fm.joinPath(this.baseDir, "logs");
    this.metricsDir = this.fm.joinPath(this.baseDir, "metrics");
    this.storageDir = this.fm.joinPath(this.baseDir, "storage");
    this.pageStorageDir = this.fm.joinPath(this.storageDir, "pages");
    // Long-lived answers to lookups (see getAnswerCacheConfig).
    this.answerStorageDir = this.fm.joinPath(this.storageDir, "answers");
    this.cacheDir = this.fm.joinPath(this.baseDir, "cache");

    // Reuse a resolved run context (with automation overrides applied) when the
    // orchestrator hands one over; otherwise detect it fresh
    this.runtimeContext =
      config.runtime && typeof config.runtime === "object"
        ? { ...config.runtime }
        : this.getScriptableRuntimeContext();
    this.runStartedAt = new Date();
    this.warnCount = 0;
    this.lastExecutionActionCounts = null;
    // Per-event calendar write failures from the last executeCalendarActions
    // pass. Promoted into results.errors by presentRichResults — see
    // recordCalendarWriteFailures.
    this.lastExecutionFailures = [];
    // Bounded wait for on-demand iCloud downloads of saved-run artifacts
    // (run JSON on open, run log for the Run Logs section). The Mac scheduler
    // writes 1.5MB+ run files into the shared iCloud runs/ dir; on the phone
    // those exist as not-yet-downloaded placeholders and an unbounded
    // downloadFileFromiCloud on one mid-upload file hangs the whole screen.
    this.savedFileDownloadTimeoutMs = Number.isFinite(
      config.savedFileDownloadTimeoutMs,
    )
      ? config.savedFileDownloadTimeoutMs
      : 30000;
  }

  // ---------------------------------------------------------------------------
  // Saved-run browser file access (static: display-saved-run.js calls these
  // without constructing an adapter).
  //
  // THE RULE: list building NEVER downloads. Scriptable's listContents /
  // isDirectory / isFileDownloaded are metadata-only and safe on iCloud
  // placeholders; downloadFileFromiCloud BLOCKS until the file is local and
  // readString on a placeholder is version-dependent (fails or force-syncs) —
  // both are open-time operations, never enumeration-time ones. The
  // YYYYMMDD-HHMMSS.json filename already carries the list's primary label,
  // so a not-yet-synced run can appear in the list (marked as syncing) with
  // zero file reads.
  // ---------------------------------------------------------------------------
  static listSavedRunEntries(fm, runsDir) {
    const names = fm.listContents(runsDir) || [];
    const entries = [];
    const errors = [];
    for (const rawName of names) {
      let name = rawName;
      let placeholder = false;
      // Undownloaded iCloud items can surface as ".<name>.icloud" wrappers
      // depending on OS/Scriptable version — unwrap to the logical name.
      if (name.startsWith(".") && name.endsWith(".icloud")) {
        name = name.slice(1, -".icloud".length);
        placeholder = true;
      }
      if (!name.endsWith(".json")) continue;
      const filePath = fm.joinPath(runsDir, rawName);
      let isDir = false;
      try {
        isDir = fm.isDirectory(filePath);
      } catch (dirError) {
        errors.push({ file: name, error: dirError.message });
      }
      if (isDir) continue;
      let downloaded = !placeholder;
      if (downloaded) {
        try {
          if (typeof fm.isFileDownloaded === "function") {
            downloaded = fm.isFileDownloaded(filePath) === true;
          }
        } catch (_) {
          // Metadata probe failed — assume downloaded; open-time download is
          // bounded anyway.
        }
      }
      entries.push({
        runId: name.replace(/\.json$/, ""),
        timestamp: null,
        downloaded,
      });
    }
    entries.sort((a, b) => (b.runId || "").localeCompare(a.runId || ""));
    return { entries, errors };
  }

  // Bounded, single-file iCloud download for open-time use. Resolves
  // { ok: true } once local, { ok: false, timedOut: true } when the sync
  // outlasts timeoutMs (the underlying download keeps running in the
  // background — the raced promise is not cancelled, so a later reopen
  // usually finds the file already local), or { ok: false, error } when the
  // download itself rejects.
  static async downloadFileBounded(fm, filePath, timeoutMs = 30000) {
    try {
      if (
        typeof fm.isFileDownloaded === "function" &&
        fm.isFileDownloaded(filePath) === true
      ) {
        return { ok: true, timedOut: false };
      }
    } catch (_) {}

    const downloadPromise = Promise.resolve()
      .then(() => fm.downloadFileFromiCloud(filePath))
      .then(() => ({ ok: true, timedOut: false }))
      .catch((error) => ({
        ok: false,
        timedOut: false,
        error:
          error && error.message ? String(error.message) : String(error),
      }));

    let timerHandle = null;
    let timeoutPromise = null;
    if (typeof setTimeout !== "undefined") {
      timeoutPromise = new Promise((resolve) => {
        timerHandle = setTimeout(
          () => resolve({ ok: false, timedOut: true }),
          timeoutMs,
        );
      });
    } else if (typeof Timer !== "undefined") {
      timeoutPromise = new Promise((resolve) => {
        const timer = new Timer();
        timer.timeInterval = timeoutMs;
        timer.schedule(() => resolve({ ok: false, timedOut: true }));
        timerHandle = timer;
      });
    }

    // No timer facility (bare test double): degrade to an unbounded await —
    // real Scriptable always has Timer, Node always has setTimeout.
    const result = timeoutPromise
      ? await Promise.race([downloadPromise, timeoutPromise])
      : await downloadPromise;

    if (!result.timedOut && timerHandle) {
      if (typeof timerHandle.invalidate === "function") {
        timerHandle.invalidate(); // Scriptable Timer
      } else if (typeof clearTimeout !== "undefined") {
        clearTimeout(timerHandle);
      }
    }
    return result;
  }

  getScriptableRuntimeContext() {
    const runtime = {
      environment: "scriptable",
      type: "manual",
      trigger: "app",
      runsInWidget: false,
      runsInApp: false,
      runsInActionExtension: false,
      runsWithSiri: false,
      widgetFamily: null,
      widgetParameter: null,
      queryParameters: {},
      shortcutParameter: null,
      plainTexts: [],
    };

    try {
      if (typeof config !== "undefined") {
        runtime.runsInWidget = !!config.runsInWidget;
        runtime.runsInApp = !!config.runsInApp;
        runtime.runsInActionExtension = !!config.runsInActionExtension;
        runtime.runsWithSiri = !!config.runsWithSiri;
        runtime.widgetFamily = config.widgetFamily || null;
      }
      if (typeof args !== "undefined") {
        runtime.widgetParameter = args.widgetParameter || null;
        runtime.queryParameters = args.queryParameters || {};
        runtime.shortcutParameter = args.shortcutParameter || null;
        runtime.plainTexts = Array.isArray(args.plainTexts)
          ? args.plainTexts
          : [];
      }
    } catch (error) {
      console.log(
        `📱 Scriptable: Run context detection failed: ${error.message}`,
      );
    }

    if (runtime.runsInWidget) {
      runtime.trigger = "widget";
    } else if (runtime.runsInActionExtension) {
      runtime.trigger = "action-extension";
    } else if (runtime.runsWithSiri) {
      runtime.trigger = "siri";
    } else {
      runtime.trigger = runtime.runsInApp ? "app" : "unknown";
    }

    runtime.type =
      runtime.runsInWidget ||
      runtime.runsInActionExtension ||
      runtime.runsWithSiri
        ? "automated"
        : "manual";

    return runtime;
  }

  applyAutomationRunContext(runtimeContext, automationRun, automationOverride) {
    const updated = { ...(runtimeContext || {}) };
    const hasOverride =
      automationOverride !== null && automationOverride !== undefined;
    if (automationRun) {
      updated.type = "automated";
      if (
        !updated.trigger ||
        updated.trigger === "app" ||
        updated.trigger === "unknown"
      ) {
        updated.trigger = hasOverride ? "shortcut" : updated.trigger;
      }
    } else if (automationOverride === false) {
      updated.type = "manual";
    }
    updated.automationRun = automationRun === true;
    if (hasOverride) {
      updated.automationOverride = automationOverride;
    }
    return updated;
  }

  resolveRunContext(results) {
    const runtimeContext =
      this.runtimeContext || this.getScriptableRuntimeContext();
    const providedContext = results?.runContext || null;

    if (results?._isDisplayingSavedRun) {
      if (providedContext && providedContext.type === "display") {
        return providedContext;
      }
      return {
        type: "display",
        environment: runtimeContext.environment,
        trigger: "saved-run",
        original: results?._savedRunContext || providedContext || null,
      };
    }

    return providedContext || runtimeContext;
  }

  formatRunContext(runContext) {
    if (!runContext) return "Unknown";

    const typeValue = String(runContext.type || "manual");
    const label = typeValue.charAt(0).toUpperCase() + typeValue.slice(1);

    if (typeValue === "display") {
      if (runContext.original && runContext.original.type) {
        const originalType = runContext.original.type;
        const originalTrigger = runContext.original.trigger
          ? `/${runContext.original.trigger}`
          : "";
        return `${label} (original: ${originalType}${originalTrigger})`;
      }
      if (runContext.trigger) {
        return `${label} (${runContext.trigger})`;
      }
      return label;
    }

    if (runContext.trigger) {
      return `${label} (${runContext.trigger})`;
    }

    return label;
  }

  // Inlined header logo, memoized for the life of the adapter. Paging renders
  // the same chrome once per page, so this must never re-read, re-decode and
  // re-encode the image per page — and `undefined` vs `null` distinguishes
  // "not built yet" from "built, and there is no logo".
  async loadHeaderLogoData() {
    if (typeof this._headerLogoDataUri !== "undefined") {
      return this._headerLogoDataUri;
    }
    this._headerLogoDataUri = await this.buildHeaderLogoDataUri();
    return this._headerLogoDataUri;
  }

  // Build (or read back) the small inlined logo. Order:
  //   1. the cached data URI string — nothing is decoded or re-encoded.
  //   2. the cached/downloaded PNG, downscaled and re-encoded as PNG, cached.
  //   3. the full-size PNG data URI (old behaviour) if this device has no
  //      DrawContext — degrade heavier, never blank.
  //
  // PNG, not JPEG. Shrinking to 160 px is where essentially all of the byte
  // win comes from; switching the CODEC to JPEG on top of it saved another
  // ~28 KB of base64 and cost the logo its ALPHA CHANNEL, which JPEG does not
  // have — the transparent mark came back with a solid block behind it.
  // Measured on the real 320x320 cache/logo-hero.png:
  //   320px PNG  96,923 B -> ~129,231 B base64   transparent   (before #1631)
  //   160px JPEG 11,633 B ->  ~15,512 B base64   OPAQUE        (#1631's bug)
  //   160px PNG  33,105 B ->  ~44,140 B base64   transparent   (this)
  // ~3x smaller than the original and the background stays gone.
  async buildHeaderLogoDataUri() {
    const inlinePath = this.fm.joinPath(
      this.cacheDir,
      HEADER_LOGO_INLINE_CACHE_FILE,
    );
    try {
      if (this.fm.fileExists(inlinePath)) {
        const mtime = this.fm.modificationDate(inlinePath);
        if (mtime && Date.now() - mtime.getTime() < HEADER_LOGO_CACHE_TTL_MS) {
          const cached = this.fm.readString(inlinePath);
          // PNG ONLY — the codec is a correctness property here, not a size
          // choice, and this cache outlives the bug that wrote it. #1631
          // encoded the logo as JPEG, which has no alpha, so the transparent
          // mark came back with a white block behind it. #1632 switched the
          // encoder to PNG and the white block STAYED, because this read hits
          // first and hands back the JPEG string that is already on disk,
          // under a 7-day TTL, before any of the fixed code runs. Accepting
          // only the current codec makes every device carrying the bad cache
          // heal itself on its next run.
          if (typeof cached === "string" && cached.indexOf("data:image/png") === 0) {
            return cached;
          }
          if (typeof cached === "string" && cached.indexOf("data:image/") === 0) {
            console.log(
              `📱 Scriptable: Inline logo cache discarded — it holds ${cached.slice(11, cached.indexOf(";"))}, and only PNG keeps the logo's transparent background. Re-encoding.`,
            );
          }
        }
      }
    } catch (error) {
      console.log(
        `📱 Scriptable: Inline logo cache read failed: ${error.message}`,
      );
    }

    const logoImage = await this.loadHeaderLogoImage();
    if (!logoImage) return null;
    const scaled = this.downscaleImage(logoImage, HEADER_LOGO_INLINE_PX);
    const dataUri = this.imageToDataUri(scaled);
    if (!dataUri) return null;
    console.log(
      `📱 Scriptable: Header logo inlined at ${Math.round(ScriptableAdapter.utf8ByteLength(dataUri) / 1024)} KB (${HEADER_LOGO_INLINE_PX}px ${dataUri.indexOf("data:image/jpeg") === 0 ? "JPEG" : "PNG"})`,
    );
    try {
      if (!this.fm.fileExists(this.cacheDir)) {
        this.fm.createDirectory(this.cacheDir, true);
      }
      this.fm.writeString(inlinePath, dataUri);
    } catch (error) {
      console.log(
        `📱 Scriptable: Inline logo cache write failed: ${error.message}`,
      );
    }
    return dataUri;
  }

  // Redraw an Image at most `maxPx` on its longest side. Returns the original
  // image unchanged if it is already small enough or if the drawing globals
  // are missing (headless test/server runs), so callers never have to branch.
  downscaleImage(image, maxPx) {
    try {
      if (!image || !image.size) return image;
      if (
        typeof DrawContext === "undefined" ||
        typeof Size === "undefined" ||
        typeof Rect === "undefined"
      ) {
        return image;
      }
      const width = Number(image.size.width) || 0;
      const height = Number(image.size.height) || 0;
      if (width <= 0 || height <= 0) return image;
      if (width <= maxPx && height <= maxPx) return image;
      const scale = Math.min(maxPx / width, maxPx / height);
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const ctx = new DrawContext();
      ctx.size = new Size(targetW, targetH);
      // Points, not pixels: without this a 3x screen would redraw at 480 px
      // and the byte win would evaporate on exactly the devices that matter.
      ctx.respectScreenScale = false;
      // TRANSPARENT canvas. This was `opaque = true` plus a white fill, which
      // is what JPEG output required — and it is exactly what put a solid
      // background behind the logo. The output is PNG now, so the alpha
      // channel is kept and the header gradient shows through the mark.
      ctx.opaque = false;
      ctx.drawImageInRect(image, new Rect(0, 0, targetW, targetH));
      return ctx.getImage() || image;
    } catch (error) {
      console.log(`📱 Scriptable: Logo downscale failed: ${error.message}`);
      return image;
    }
  }

  // (imageToJpegDataUri lived here. Deleted rather than left unwired: its only
  // purpose was to encode the header logo as JPEG, and JPEG is what stripped
  // the logo's alpha channel. Leaving it around is an invitation to re-wire
  // the regression.)

  async loadHeaderLogoImage() {
    try {
      if (!this.fm.fileExists(this.cacheDir)) {
        this.fm.createDirectory(this.cacheDir, true);
      }
    } catch (error) {
      console.log(
        `📱 Scriptable: Logo cache dir setup failed: ${error.message}`,
      );
    }

    const cachePath = this.fm.joinPath(this.cacheDir, HEADER_LOGO_CACHE_FILE);
    try {
      if (this.fm.fileExists(cachePath)) {
        const mtime = this.fm.modificationDate(cachePath);
        if (mtime && Date.now() - mtime.getTime() < HEADER_LOGO_CACHE_TTL_MS) {
          return Image.fromFile(cachePath);
        }
      }
    } catch (error) {
      console.log(`📱 Scriptable: Logo cache read failed: ${error.message}`);
    }

    try {
      const request = new Request(HEADER_LOGO_URL);
      const image = await request.loadImage();
      this.fm.writeImage(cachePath, image);
      return image;
    } catch (error) {
      console.log(`📱 Scriptable: Logo download failed: ${error.message}`);
      return null;
    }
  }

  imageToDataUri(image) {
    if (!image) return null;
    try {
      const data = Data.fromPNG(image);
      return `data:image/png;base64,${data.toBase64String()}`;
    } catch (error) {
      console.log(
        `📱 Scriptable: Logo data conversion failed: ${error.message}`,
      );
      return null;
    }
  }

  sanitizeEventForRunSave(event) {
    if (!event || typeof event !== "object") return event;
    const seen = new WeakSet();

    try {
      return JSON.parse(
        JSON.stringify(event, (key, value) => {
          if (key === "_parserConfig" && value) {
            return {
              name: value.name,
              parser: value.parser,
              dryRun: value.dryRun,
              city: value.city,
              calendarSearchRangeDays: value.calendarSearchRangeDays,
              // The source's role travels with the record: the execute
              // path re-analyzes a saved run, and every aggregator rule
              // (SharedCore.isAggregatorRecord — discovery only, a finished
              // night never proposed as new) reads it from here.
              siteRole: value.siteRole,
            };
          }
          if (key === "_existingEvent" && value) {
            return {
              title: value.title,
              identifier: value.identifier,
              startDate: value.startDate,
              endDate: value.endDate,
              location: value.location,
              url: value.url,
            };
          }
          if (key === "_conflicts" && value && Array.isArray(value)) {
            return value.map((conflict) => ({
              title: conflict.title,
              startDate: conflict.startDate,
              endDate: conflict.endDate,
              identifier: conflict.identifier,
            }));
          }
          if (key === "calendar" && value && value.title && value.identifier) {
            return {
              title: value.title,
              identifier: value.identifier,
            };
          }
          if (typeof value === "function") {
            return undefined;
          }
          if (value && typeof value === "object") {
            if (seen.has(value)) {
              return undefined;
            }
            seen.add(value);
          }
          return value;
        }),
      );
    } catch (error) {
      console.log(
        `📱 Scriptable: Failed to serialize event "${event.title || event.name || "unknown"}": ${error.message}`,
      );
      return {
        title: event.title || event.name || "",
        startDate: event.startDate || null,
        endDate: event.endDate || null,
        location: event.location || event.venue || "",
        url: event.url || "",
        city: event.city || "",
        _action: event._action || null,
        _analysis: event._analysis || null,
        _mergeDiff: event._mergeDiff || null,
        _original: event._original || null,
      };
    }
  }

  sanitizeEventsForRunSave(events) {
    if (!Array.isArray(events)) return [];
    return events
      .map((event) => this.sanitizeEventForRunSave(event))
      .filter(Boolean);
  }

  // The top-level bearDroppedEvents list in a saved run exists only for the
  // saved-run audit display; the same entries are already persisted verbatim
  // under parserResults[].bearDroppedEvents for any other consumer. So this
  // copy is slimmed: `_`-prefixed working keys on the embedded event (notably
  // the ~1-2KB `_parserConfig` every drop carries) are dropped. Shallow
  // clones only — the live entries are still on screen and must not change.
  sanitizeDroppedEntriesForRunSave(entries) {
    if (!Array.isArray(entries)) return [];
    return entries.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const copy = { ...entry };
      delete copy._parserConfig;
      if (copy.event && typeof copy.event === "object") {
        const event = {};
        for (const key of Object.keys(copy.event)) {
          if (key.startsWith("_")) continue;
          event[key] = copy.event[key];
        }
        copy.event = event;
      }
      return copy;
    });
  }

  // parserResults[] in a saved run carried every raw record a second time
  // (events + bearDroppedEvents, each with its `_parserConfig`,
  // `_aiPrompts`, `_aiValidation`, `_fieldPriorities` working keys): 7.7MB
  // of the 12.3MB run 20260916-053541, and the phone downloads and parses
  // all of it before a reviewed execute can start. Nothing reads those
  // working keys back from a saved file — the results UI reads
  // analyzedEvents and the top-level bearDroppedEvents, the deck reads
  // events[].key, replay-run the public fields — so the saved copy keeps
  // the public fields only. Shallow copies: the live objects stay intact.
  sanitizeParserResultsForRunSave(parserResults) {
      if (!Array.isArray(parserResults)) return [];
      const publicFields = (event) => {
          if (!event || typeof event !== 'object') return event;
          const copy = {};
          for (const key of Object.keys(event)) {
              if (key.startsWith("_")) continue;
              copy[key] = event[key];
          }
          return copy;
      };
      return parserResults.map((result) => {
          if (!result || typeof result !== 'object') return result;
          const copy = { ...result };
          if (Array.isArray(copy.events)) copy.events = copy.events.map(publicFields);
          if (Array.isArray(copy.bearDroppedEvents)) copy.bearDroppedEvents = this.sanitizeDroppedEntriesForRunSave(copy.bearDroppedEvents);
          return copy;
      });
  }

  // Detect all-day events at save-time based on DateTime patterns
  isAllDayEvent(event) {
    if (!event || !event.startDate || !event.endDate) return false;

    const startDate = new Date(event.startDate);
    const endDate = new Date(event.endDate);

    // Check if start time is 00:00:00
    const isStartMidnight =
      startDate.getHours() === 0 &&
      startDate.getMinutes() === 0 &&
      startDate.getSeconds() === 0;

    // Check if end time is 23:59:59 (or 23:59:00)
    const isEndLateNight =
      endDate.getHours() === 23 &&
      (endDate.getMinutes() === 59 || endDate.getMinutes() === 0);

    // Check if it's the same day
    const isSameDay = startDate.toDateString() === endDate.toDateString();

    return isStartMidnight && isEndLateNight && isSameDay;
  }

  // Get calendar name for a city
  getCalendarName(city) {
    if (city && this.cities[city] && this.cities[city].calendar) {
      return this.cities[city].calendar;
    }
    // Fail closed (run 2026-07-31, Club Chub): the old fallback interpolated
    // the raw city string and produced "chunky-dad-wilton manors" — a target
    // with a space in it, naming a calendar that cannot exist. Every
    // unrecognized city now routes to the single unknown target instead, and
    // says so once per distinct city so the run shows the drop.
    const target = SharedCore.resolveCalendarTarget(this.cities, city);
    this.logUnrecognizedCalendarCity(target);
    return target.name;
  }

  // Additive, once per distinct unrecognized city (getCalendarName runs per
  // event; the same city must not spam the log).
  logUnrecognizedCalendarCity(target) {
    if (!target || target.recognized) return;
    if (!this._unrecognizedCalendarCities) {
      this._unrecognizedCalendarCities = new Set();
    }
    const key = target.requested || "(empty)";
    if (this._unrecognizedCalendarCities.has(key)) return;
    this._unrecognizedCalendarCities.add(key);
    console.log(
      `📱 Scriptable: ⚠️ Unrecognized city "${key}" has no configured calendar — routed to "${target.name}" (no calendar name is ever invented from a city string)`,
    );
  }

  // Get timezone for a city
  getTimezoneForCity(city) {
    if (city && this.cities[city] && this.cities[city].timezone) {
      return this.cities[city].timezone;
    }
    // NO FALLBACKS - throw error if timezone not found
    throw new Error(`No timezone configuration found for city: ${city}`);
  }

  // Get timezone for display purposes - falls back to UTC for unknown cities.
  // Use this instead of getTimezoneForCity in all display/rendering contexts so that
  // events with unresolved cities (e.g. city="unknown") still render rather than crashing.
  getTimezoneForCityOrUtc(city) {
    try {
      return this.getTimezoneForCity(city);
    } catch (e) {
      return "UTC";
    }
  }

  // HTTP Adapter Implementation
  getPageCacheConfig() {
    const pageCache = this.config.pageCache || {};
    const ttlDays = Number(pageCache.ttlDays);
    return {
      enabled: pageCache.enabled === true,
      ttlDays: Number.isFinite(ttlDays) && ttlDays > 0 ? ttlDays : 3,
    };
  }

  // The cache for answers that stay true much longer than a page does — a
  // geocoder's answer about an address (options.cacheTtlDays on fetchData).
  // Same envelope and key derivation as the page cache, in a directory of
  // its own (storage/answers) so the page cache's short prune never reaches
  // it. The Mac reads and writes the same directory.
  getAnswerCacheConfig(ttlDays) {
    const page = this.getPageCacheConfig();
    const days = Number(ttlDays);
    return {
      enabled: page.enabled && Number.isFinite(days) && days > 0,
      ttlDays: days,
      storageDir: this.answerStorageDir,
      // Kept while used: a read marks the entry (see touchAnswerOnRead), so
      // ttlDays counts from the last use.
      keepWhileUsed: true,
    };
  }

  // An answer that was just read is still in use: the file is written back
  // as it is (FileManager has no way to set a date), which moves its
  // modification date to now — at most once every LOOKUP_ANSWER_TOUCH_DAYS.
  // Age is then "time since last use", and the prune (dates alone) never
  // takes an answer a venue still needs. A failed touch is harmless.
  touchAnswerOnRead(cachePath, modifiedAt, rawText) {
    const days =
      typeof SharedCore !== "undefined" &&
      Number(SharedCore.LOOKUP_ANSWER_TOUCH_DAYS) > 0
        ? Number(SharedCore.LOOKUP_ANSWER_TOUCH_DAYS)
        : 7;
    const modifiedAtMs = modifiedAt ? modifiedAt.getTime() : NaN;
    if (
      !Number.isFinite(modifiedAtMs) ||
      Date.now() - modifiedAtMs < days * 24 * 60 * 60 * 1000 ||
      typeof rawText !== "string" ||
      rawText.length === 0
    ) {
      return false;
    }
    try {
      this.fm.writeString(cachePath, rawText);
      return true;
    } catch (_) {
      return false;
    }
  }

  // How long unused OCR/classification cache entries survive the end-of-run
  // prune. Reads the global `ocr` block threaded in by the orchestrator (the
  // same way pageCache is) — the single retention knob, everything else about
  // cache retention is fixed policy.
  getOcrCacheRetentionDays() {
    const raw = Number(this.config.ocr?.cacheRetentionDays);
    return Number.isFinite(raw) && raw > 0 ? raw : 90;
  }

  normalizePageCacheUrl(url) {
    try {
      const normalized = new URL(String(url));
      normalized.hash = "";
      normalized.protocol = normalized.protocol.toLowerCase();
      normalized.hostname = normalized.hostname.toLowerCase();

      const searchEntries = Array.from(normalized.searchParams.entries()).sort(
        ([leftKey, leftValue], [rightKey, rightValue]) => {
          if (leftKey === rightKey) {
            return leftValue.localeCompare(rightValue);
          }
          return leftKey.localeCompare(rightKey);
        },
      );

      normalized.search = "";
      searchEntries.forEach(([key, value]) =>
        normalized.searchParams.append(key, value),
      );

      return normalized.toString();
    } catch (_) {
      // Scriptable has no global URL, so this fallback is the ONLY path the
      // phone ever takes — every entry it writes was stored unnormalized while
      // the file NAME came from parsePageCacheUrl (hand-rolled, fragment-free).
      // Clean filename, dirty payload: run 20260829-083010 read a cache entry
      // keyed event__ensemble.json whose stored url was
      // ".../event/ensemble/#tribe-tickets__tickets-form", and that anchored
      // URL became ENSEMBLE's website all over again. At minimum the fragment
      // must go — it is never part of the page's identity, which is exactly
      // why the filename drops it.
      return String(url || "").trim().split("#")[0];
    }
  }

  parsePageCacheUrl(url) {
    const input = String(url || "").trim();
    if (!input) {
      return null;
    }

    try {
      return new URL(input);
    } catch (_) {}

    const match = input.match(SIMPLE_URL_PARSE_REGEX);
    if (!match) {
      return null;
    }

    const authority = String(match[2] || "").toLowerCase();
    let host = authority;
    const authSeparatorIndex = host.lastIndexOf("@");
    if (authSeparatorIndex >= 0) {
      host = host.slice(authSeparatorIndex + 1);
    }

    let hostname = host;
    if (host.startsWith("[")) {
      const ipv6EndIndex = host.indexOf("]");
      hostname = ipv6EndIndex > 0 ? host.slice(0, ipv6EndIndex + 1) : host;
    } else {
      hostname = host.split(":")[0] || "";
    }

    return {
      host,
      hostname,
      pathname: match[3] || "/",
      search: match[4] || "",
    };
  }

  sanitizePageCacheSegment(segment) {
    return (
      String(segment || "index")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "index"
    );
  }

  hashPageCacheValue(value) {
    // FNV-1a 32-bit hash for compact deterministic cache keys.
    let hash = 2166136261;
    const input = String(value || "");
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  getPageCachePathParts(url) {
    const normalizedUrl = this.normalizePageCacheUrl(url);
    const parsed = this.parsePageCacheUrl(normalizedUrl);

    if (parsed) {
      const hostDir = this.sanitizePageCacheSegment(
        parsed.host || parsed.hostname || "unknown-host",
      );
      const pathSegments = (parsed.pathname || "/")
        .split("/")
        .filter(Boolean)
        .map((segment) => this.sanitizePageCacheSegment(segment));

      let fileBase =
        pathSegments.length > 0 ? pathSegments.join("__") : "index";
      if (parsed.search) {
        fileBase += `--q-${this.hashPageCacheValue(parsed.search)}`;
      }
      if (fileBase.length > 120) {
        fileBase = `${fileBase.slice(0, 80)}--${this.hashPageCacheValue(fileBase)}`;
      }

      return {
        normalizedUrl,
        hostDir,
        fileName: `${fileBase}.json`,
      };
    }

    const fallbackName = `${this.hashPageCacheValue(normalizedUrl || url)}.json`;
    return {
      normalizedUrl,
      hostDir: "unknown-host",
      fileName: fallbackName,
    };
  }

  ensureDirectoryExists(path) {
    if (!this.fm.fileExists(path)) {
      this.fm.createDirectory(path, true);
    }
  }

  ensurePageCacheDir(hostDir, rootDir = this.pageStorageDir) {
    this.ensureDirectoryExists(this.baseDir);
    this.ensureDirectoryExists(this.storageDir);
    this.ensureDirectoryExists(rootDir);
    const hostDirPath = this.fm.joinPath(rootDir, hostDir);
    this.ensureDirectoryExists(hostDirPath);
    return hostDirPath;
  }

  async readCachedPage(url, pageCacheConfig) {
    if (!pageCacheConfig.enabled) {
      return null;
    }

    const { hostDir, fileName, normalizedUrl } =
      this.getPageCachePathParts(url);
    const hostDirPath = this.fm.joinPath(
      pageCacheConfig.storageDir || this.pageStorageDir,
      hostDir,
    );
    const cachePath = this.fm.joinPath(hostDirPath, fileName);

    try {
      if (!this.fm.fileExists(cachePath)) {
        return null;
      }

      const modifiedAt = this.fm.modificationDate(cachePath);
      const maxAgeMs = pageCacheConfig.ttlDays * 24 * 60 * 60 * 1000;
      if (modifiedAt && Date.now() - modifiedAt.getTime() > maxAgeMs) {
        return null;
      }

      try {
        await this.fm.downloadFileFromiCloud(cachePath);
      } catch (_) {}

      const rawCachedText = this.fm.readString(cachePath);
      const cached = JSON.parse(rawCachedText);
      const fetchState =
        typeof cached.fetchState === "string"
          ? cached.fetchState.toLowerCase()
          : "";
      if (
        fetchState === "failed" &&
        cached.failure &&
        cached.failure.nonRetryable === true
      ) {
        // A note that records "nothing answered" is about the network that
        // minute, not about the page: a miss, so the page is asked for again
        // (SharedCore.isTransportFailureNote). The Mac writes into this same
        // tree, so its notes are read here too.
        if (
          typeof SharedCore !== "undefined" &&
          typeof SharedCore.isTransportFailureNote === "function" &&
          SharedCore.isTransportFailureNote(cached)
        ) {
          console.log(
            `📱 Scriptable: Ignoring a cached connection failure for ${normalizedUrl} (noted ${cached.fetchedAt || "earlier"}) — nothing answered then, asking again`,
          );
          return null;
        }
        // A refusal (403/429) was about the client that minute, not the
        // page (SharedCore.isClientRefusalNote): a miss.
        if (
          typeof SharedCore !== "undefined" &&
          typeof SharedCore.isClientRefusalNote === "function" &&
          SharedCore.isClientRefusalNote(cached)
        ) {
          console.log(
            `📱 Scriptable: Ignoring a cached refusal for ${normalizedUrl} (noted ${cached.fetchedAt || "earlier"}) — that was about the client, asking again`,
          );
          return null;
        }
        const failureMessage =
          typeof cached.failure.error === "string"
            ? cached.failure.error
            : cached.failure.error &&
                typeof cached.failure.error.message === "string"
              ? cached.failure.error.message
              : `Cached non-retryable failure for ${normalizedUrl}`;
        const failureError = new Error(failureMessage);
        failureError.retryable = false;
        failureError.cachedFailure = true;
        if (Number.isFinite(cached.statusCode)) {
          failureError.statusCode = cached.statusCode;
        }
        throw failureError;
      }
      if (fetchState !== "downloaded") {
        return null;
      }
      if (
        !cached ||
        typeof cached.html !== "string" ||
        cached.html.length === 0
      ) {
        return null;
      }

      if (pageCacheConfig.keepWhileUsed === true) {
        this.touchAnswerOnRead(cachePath, modifiedAt, rawCachedText);
      }

      return {
        html: cached.html,
        // Entries already on disk were written before the fallback above
        // normalized anything, so heal them on read too rather than waiting
        // out the 3-day TTL — the cache key never included the fragment, so a
        // stored one is stale noise either way.
        url: this.normalizePageCacheUrl(cached.url || normalizedUrl),
        statusCode: cached.statusCode || 200,
        headers: cached.headers || {},
        fetchedAt: cached.fetchedAt || null,
        modifiedAtMs: modifiedAt ? modifiedAt.getTime() : null,
        cachePath,
      };
    } catch (error) {
      if (error?.cachedFailure) {
        throw error;
      }
      console.log(
        `📱 Scriptable: Page cache read failed for ${url}: ${error.message}`,
      );
      return null;
    }
  }

  // Hours below 24h ("5.3h"), days otherwise ("2.1d"); null when unknown.
  formatPageCacheAge(ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 0) {
      return null;
    }
    const hours = ageMs / (60 * 60 * 1000);
    return hours < 24 ? `${hours.toFixed(1)}h` : `${(hours / 24).toFixed(1)}d`;
  }

  // Cache hits were previously silent, hiding why a page showed stale content.
  logPageCacheHit(url, cachedPage, pageCacheConfig) {
    const fetchedAtMs = cachedPage.fetchedAt
      ? Date.parse(cachedPage.fetchedAt)
      : NaN;
    const baseMs = Number.isFinite(fetchedAtMs)
      ? fetchedAtMs
      : Number(cachedPage.modifiedAtMs);
    const age =
      Number.isFinite(baseMs) && baseMs > 0
        ? this.formatPageCacheAge(Date.now() - baseMs)
        : null;
    const agePart = age ? `age ${age}, ` : "";
    console.log(
      `📱 Scriptable: Page cache hit (${agePart}ttl ${pageCacheConfig.ttlDays}d) for ${url}`,
    );
  }

  async writeCachedPage(url, responseData, pageCacheConfig) {
    if (
      !pageCacheConfig.enabled ||
      !responseData ||
      typeof responseData.html !== "string" ||
      responseData.html.length === 0
    ) {
      return;
    }

    const { hostDir, fileName, normalizedUrl } =
      this.getPageCachePathParts(url);
    const hostDirPath = this.ensurePageCacheDir(
      hostDir,
      pageCacheConfig.storageDir || this.pageStorageDir,
    );
    const cachePath = this.fm.joinPath(hostDirPath, fileName);
    const payload = {
      url: normalizedUrl,
      fetchedAt: new Date().toISOString(),
      statusCode: responseData.statusCode || 200,
      headers: responseData.headers || {},
      fetchState: "downloaded",
      html: responseData.html,
    };

    try {
      this.fm.writeString(cachePath, JSON.stringify(payload, null, 2));
    } catch (error) {
      console.log(
        `📱 Scriptable: Page cache write failed for ${url}: ${error.message}`,
      );
    }
  }

  // ---------------------------------------------------------------------
  // Learned dead-end store persistence: dead-ends.json alongside the other
  // scraper storage. Shape: { "<url>": { firstSeen, lastSeen, misses } },
  // plus shared-core's reserved "::hosts" section for host-level bot-wall
  // stats (persisted opaquely here — Mac runs write the same file when the
  // shared storage root is active).
  // The semantics (skip/retry/prune) live in shared-core; the orchestrator
  // loads the store before the run and saves the updated store after it.
  // ---------------------------------------------------------------------
  getDeadEndsFilePath() {
    return this.fm.joinPath(this.baseDir, "dead-ends.json");
  }

  async loadDeadEnds() {
    const path = this.getDeadEndsFilePath();
    try {
      if (!this.fm.fileExists(path)) {
        return {};
      }
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const parsed = JSON.parse(this.fm.readString(path));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        console.log(
          "📱 Scriptable: Dead-end store has unexpected shape — starting with empty store",
        );
        return {};
      }
      return parsed;
    } catch (error) {
      // Corrupt or unreadable file must never break a run — the store is a
      // pure optimization and rebuilds itself over subsequent runs.
      console.log(
        `📱 Scriptable: Dead-end store read failed (${error.message}) — starting with empty store`,
      );
      return {};
    }
  }

  async saveDeadEnds(store) {
    if (!store || typeof store !== "object" || Array.isArray(store)) {
      return;
    }
    const path = this.getDeadEndsFilePath();
    try {
      this.ensureDirectoryExists(this.baseDir);
      this.fm.writeString(path, JSON.stringify(store, null, 2));
      console.log(
        `📱 Scriptable: ✓ Saved dead-end store (${Object.keys(store).length} entries) to ${path}`,
      );
    } catch (error) {
      console.log(
        `📱 Scriptable: Dead-end store write failed: ${error.message}`,
      );
    }
  }

  // ---------------------------------------------------------------------
  // Venue discovery queue persistence: bar-additions.json alongside the
  // other scraper storage, mirroring the dead-end store I/O (adapter owns
  // the file; corrupt/missing file → start fresh, never throw).
  //
  // GATHERING-ONLY BY DESIGN: this queue is written by results-UI taps and
  // read back ONLY to render the "Queued ✓" badge in the results UI.
  // NOTHING in the scraping pipeline reads it — no bars-data merging, no
  // provisional-curated entries, zero effect on any run behavior.
  // Promotion to data/bars/<city>.json happens out-of-band after
  // verification against independent references; this queue is
  // evidence-gathering only.
  //
  // Shape: { "<cityKey>|<normalized name>": { name, city, address,
  //   coordinates, signals: [...], website?, instagram?, sourceEvents: [...],
  //   firstSeen, lastSeen, timesSeen, runIds: [...] } }
  // ---------------------------------------------------------------------
  getBarAdditionsFilePath() {
    return this.fm.joinPath(this.baseDir, "bar-additions.json");
  }

  async loadBarAdditions() {
    const path = this.getBarAdditionsFilePath();
    try {
      if (!this.fm.fileExists(path)) {
        return {};
      }
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const parsed = JSON.parse(this.fm.readString(path));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        console.log(
          "📱 Scriptable: Venue queue has unexpected shape — starting with empty queue",
        );
        return {};
      }
      return parsed;
    } catch (error) {
      // Corrupt or unreadable file must never break the UI — the queue is
      // pure evidence and rebuilds itself over subsequent runs/taps.
      console.log(
        `📱 Scriptable: Venue queue read failed (${error.message}) — starting with empty queue`,
      );
      return {};
    }
  }

  async saveBarAdditions(queue) {
    if (!queue || typeof queue !== "object" || Array.isArray(queue)) {
      return;
    }
    const path = this.getBarAdditionsFilePath();
    try {
      this.ensureDirectoryExists(this.baseDir);
      this.fm.writeString(path, JSON.stringify(queue, null, 2));
      console.log(
        `📱 Scriptable: ✓ Saved venue queue (${Object.keys(queue).length} entries) to ${path}`,
      );
    } catch (error) {
      console.log(`📱 Scriptable: Venue queue write failed: ${error.message}`);
    }
  }

  // ---------------------------------------------------------------------
  // PERSISTENT MANUAL BEAR VERDICTS — bear-verdicts.json (adapter-owned
  // runtime DATA file, created on first tap). Written the MOMENT the owner
  // taps a verdict button in the results UI, so a verdict survives even when
  // the event is never written to the calendar (un-executed rescues used to
  // evaporate and the bear filter re-dropped MEAT RACK every Eagle LA run —
  // run 20260812-002001). Read at run start by the orchestrator and injected
  // into SharedCore (core.bearVerdicts), where a stored verdict outranks the
  // automatic cascade in both directions. The calendar-notes bearReview /
  // bearSource path is untouched — verdicts still land in notes when events
  // ARE written.
  //
  // Shape: { version: 1, verdicts: [ { verdict: 'bear'|'not_bear',
  //   stampedAt: ISO, title, venue, address, location, city } ] }
  // ---------------------------------------------------------------------
  getBearVerdictsFilePath() {
    return this.fm.joinPath(this.baseDir, "bear-verdicts.json");
  }

  // ---------------------------------------------------------------------
  // WRITTEN LEDGER — chunky-dad-scraper/written-ledger.json, phone-owned:
  // every approved row this phone wrote, by its review key, with when and
  // as what. A later execute skips an approval the ledger already shows
  // written (unless the approval is newer than that write — a re-approval
  // after an undo), and the deck reads the same file for its "written on
  // the phone" marks across runs. Before it, every execute re-analyzed
  // every approval ever made: 198 rows, 67 AI arbitrations, 64 s, to
  // write 24 (run 20260919-110239).
  // ---------------------------------------------------------------------
  getWrittenLedgerPath() {
    return this.fm.joinPath(this.baseDir, "written-ledger.json");
  }

  async loadWrittenLedger() {
    const path = this.getWrittenLedgerPath();
    const empty = { version: 1, entries: {} };
    try {
      if (!this.fm.fileExists(path)) return empty;
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const parsed = JSON.parse(this.fm.readString(path));
      const entries = parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object"
        ? parsed.entries
        : null;
      if (!entries) {
        console.log("📱 Scriptable: Written ledger has unexpected shape — starting empty");
        return empty;
      }
      return { version: 1, entries };
    } catch (error) {
      console.log(`📱 Scriptable: Written ledger read failed (${error.message}) — starting empty`);
      return empty;
    }
  }

  async recordWrittenLedger(ledger, rows, executedAt, runId) {
    const entries = ledger && ledger.entries && typeof ledger.entries === "object" ? ledger.entries : {};
    let recorded = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row.key !== "string" || !row.key) continue;
      entries[row.key] = { executedAt, action: row.action, title: row.title, runId: runId || null };
      recorded++;
    }
    if (recorded === 0) return 0;
    try {
      await this.ensureRelativeStorageDirs();
      this.fm.writeString(this.getWrittenLedgerPath(), JSON.stringify({ version: 1, updatedAt: executedAt, entries }));
      console.log(`📱 Scriptable: 🧾 Written ledger — ${recorded} row(s) recorded (${Object.keys(entries).length} total)`);
    } catch (error) {
      console.log(`📱 Scriptable: Written ledger not saved (${error.message}) — the next execute re-analyzes these rows`);
    }
    return recorded;
  }

  async loadBearVerdicts() {
    const path = this.getBearVerdictsFilePath();
    try {
      if (!this.fm.fileExists(path)) {
        return [];
      }
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const parsed = JSON.parse(this.fm.readString(path));
      const verdicts =
        parsed && !Array.isArray(parsed) && Array.isArray(parsed.verdicts)
          ? parsed.verdicts
          : Array.isArray(parsed)
            ? parsed
            : null;
      if (!verdicts) {
        console.log(
          "📱 Scriptable: Bear verdict store has unexpected shape — starting empty",
        );
        return [];
      }
      return verdicts.filter((entry) => entry && typeof entry === "object");
    } catch (error) {
      // Corrupt or unreadable file must never break the UI or a run — the
      // store rebuilds itself from future taps.
      console.log(
        `📱 Scriptable: Bear verdict store read failed (${error.message}) — starting empty`,
      );
      return [];
    }
  }

  async saveBearVerdicts(verdicts) {
    if (!Array.isArray(verdicts)) return;
    const path = this.getBearVerdictsFilePath();
    try {
      this.ensureDirectoryExists(this.baseDir);
      this.fm.writeString(
        path,
        JSON.stringify({ version: 1, verdicts }, null, 2),
      );
      console.log(
        `📱 Scriptable: ✓ Saved bear verdict store (${verdicts.length} entries) to ${path}`,
      );
    } catch (error) {
      console.log(
        `📱 Scriptable: Bear verdict store write failed: ${error.message}`,
      );
    }
  }

  // Upsert one tapped verdict into the persistent store and save IMMEDIATELY
  // (at tap time, never deferred to view dismissal). Identity is SharedCore's
  // verdict-store identity (title token family + fail-closed venue identity),
  // so a later tap on either card variant updates ONE entry: the opposite
  // direction overwrites (last tap wins), the same direction refreshes the
  // stamp.
  // festivals: the displayed run's own list (results.config.festivals). A
  // not-bear tapped on a night inside a bear run is stored with the run's
  // key, and keeps the keys of the not-bear it replaces (SharedCore
  // .withBearVerdictRunMarks) — the scraper keeps a party during a run
  // unless the not-bear was given inside it.
  async persistBearVerdictTap(event, verdict, tags = [], festivals = []) {
    if (!event || typeof event !== "object") return;
    const core = this.getIdentityCore();
    if (!core) {
      console.warn(
        "📱 Scriptable: Bear verdict not persisted (identity core failed to initialize)",
      );
      return;
    }
    const title = event.title || event.name || "";
    const venue = event.bar || event.venue || "";
    const key = core.getBearVerdictTitleKey(title, [venue]);
    if (!key) {
      console.log(
        `📱 Scriptable: Bear verdict for "${title || "Unknown"}" not persisted (no title identity)`,
      );
      return;
    }
    // tags (EventSchema.EVENT_TAGS) ride on bear and tagged verdicts; a
    // not_bear verdict carries none.
    const storedTags =
      verdict === "not_bear" ? [] : SharedEventSchema.storableEventTags(tags);
    let entry = {
      verdict,
      stampedAt: new Date().toISOString(),
      title: String(title),
      venue: String(venue),
      address: typeof event.address === "string" ? event.address : "",
      location: typeof event.location === "string" ? event.location : "",
      city: typeof event.city === "string" ? event.city : "",
      ...(storedTags.length > 0 ? { tags: storedTags } : {}),
    };
    const verdicts = await this.loadBearVerdicts();
    const index = verdicts.findIndex(
      (existing) =>
        existing &&
        core.getBearVerdictTitleKey(existing.title, [existing.venue]) === key &&
        core.bearVerdictPlaceMatches(
          { title: entry.title, bar: entry.venue, address: entry.address, location: entry.location, city: entry.city },
          existing,
        ),
    );
    entry = SharedCore.withBearVerdictRunMarks(
      entry,
      core.getBearRunKeyForEvent(event, festivals),
      index >= 0 ? [verdicts[index]] : [],
    );
    if (index >= 0) {
      verdicts[index] = entry;
    } else {
      verdicts.push(entry);
    }
    await this.saveBearVerdicts(verdicts);
    console.log(
      `📱 Scriptable: Bear verdict persisted — "${entry.title}" @ "${entry.venue}" → ${verdict}`,
    );
  }

  // ---------------------------------------------------------------------
  // OWNER DECISIONS — owner-decisions.json (WRITTEN BY THE MAC ONLY: the
  // tailnet server's swipe deck, tools/serve-results.js /review; this
  // adapter only ever reads it). Consumed by executeReviewedSavedRun, where
  // SharedCore.applyOwnerDecisions matches each fresh proposal against the
  // owner's approve/reject swipes. Same read discipline as the bear verdict
  // store: iCloud download first, either wrapper shape, empty on any fault.
  // ---------------------------------------------------------------------
  getOwnerDecisionsFilePath() {
    return this.fm.joinPath(this.baseDir, "owner-decisions.json");
  }

  // Pictures from the inbox the review server has put on the website
  // (inbox/published.json, Mac-only writer): inbox address → { url }. Read
  // by SharedCore.holdSharedPicturesBack so an approved card's picture is
  // written as its website address. Null when there is none.
  getPublishedPicturesFilePath() {
    return this.fm.joinPath(this.baseDir, "inbox/published.json");
  }

  async loadPublishedPictures() {
    const path = this.getPublishedPicturesFilePath();
    try {
      if (!this.fm.fileExists(path)) return null;
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const parsed = JSON.parse(this.fm.readString(path));
      return parsed && typeof parsed.pictures === "object" && parsed.pictures
        ? parsed.pictures
        : null;
    } catch (error) {
      console.log(
        `📱 Scriptable: Published pictures store read failed (${error.message}) — inbox pictures stay held back`,
      );
      return null;
    }
  }

  async loadOwnerDecisions() {
    const path = this.getOwnerDecisionsFilePath();
    try {
      if (!this.fm.fileExists(path)) {
        console.log(
          "📱 Scriptable: No owner decision store yet (owner-decisions.json) — nothing approved",
        );
        return [];
      }
      try {
        await this.fm.downloadFileFromiCloud(path);
      } catch (_) {}
      const decisions = ScriptableAdapter.parseOwnerDecisionStore(JSON.parse(this.fm.readString(path)));
      if (!decisions) {
        console.log(
          "📱 Scriptable: Owner decision store has unexpected shape — treating as empty",
        );
        return [];
      }
      return decisions;
    } catch (error) {
      console.log(
        `📱 Scriptable: Owner decision store read failed (${error.message}) — treating as empty`,
      );
      return [];
    }
  }

  // The decisions in a parsed store (either wrapper shape), or null when it
  // is not a store at all.
  static parseOwnerDecisionStore(parsed) {
    const decisions =
      parsed && !Array.isArray(parsed) && Array.isArray(parsed.decisions)
        ? parsed.decisions
        : Array.isArray(parsed)
          ? parsed
          : null;
    if (!decisions) return null;
    return decisions.filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof entry.key === "string" &&
        entry.key &&
        (entry.verdict === "approve" || entry.verdict === "reject"),
    );
  }

  // A store's stamp: how many decisions, and when the newest was made. The
  // deck's execute link carries the Mac's (tools/review-queue.js
  // decisionStoreStamp, same count and stamp).
  static describeOwnerDecisionStore(decisions) {
    const list = Array.isArray(decisions) ? decisions : [];
    let newest = "";
    for (const decision of list) {
      const stampedAt = decision && typeof decision.stampedAt === "string" ? decision.stampedAt : "";
      if (stampedAt > newest) newest = stampedAt;
    }
    return { count: list.length, newest };
  }

  // THE DECISIONS AN EXECUTE RUNS ON. iCloud delivers the Mac's store to
  // this phone minutes to hours late and says nothing about it: on
  // 2026-11-18 an execute four minutes after the swipes read a copy 72
  // decisions behind, and 79 approved removals were never seen. So, like
  // the run file: the Mac's own copy first (GET /review/decisions.json on
  // the server the execute link names), and the iCloud copy only when the
  // Mac does not answer — and then only when it is the store the deck
  // showed (the link's count and newest stamp). A copy that is not is a
  // refusal with its reason; an execute never runs on part of the
  // decisions. Read-only either way: the Mac is the store's only writer.
  // Returns { decisions, source: "mac" | "icloud", count, newest, refused, title, message, macNote }.
  async loadOwnerDecisionsForExecute(options = {}) {
    const origin = typeof options.macOrigin === "string" ? options.macOrigin.trim() : "";
    const expectedCount = Number.isInteger(options.expectedCount) && options.expectedCount >= 0 ? options.expectedCount : null;
    const expectedNewest = typeof options.expectedNewest === "string" ? options.expectedNewest.trim() : "";
    const said = expectedCount === null ? "the execute link named no decision count" : `the deck had ${expectedCount}${expectedNewest ? `, newest ${expectedNewest}` : ""}`;
    let macNote = "";
    if (!origin) {
      macNote = "the execute link carried no Mac address";
    } else if (!/^https:\/\//i.test(origin)) {
      macNote = `the Mac address is not https (${origin}) — not trusted`;
    } else if (typeof Request === "undefined") {
      macNote = "no network requests in this environment";
    } else {
      const url = `${origin}/review/decisions.json`;
      try {
        const startedAt = Date.now();
        const request = new Request(url);
        request.timeoutInterval = 30;
        const text = await request.loadString();
        const status = request.response && typeof request.response.statusCode === "number" ? request.response.statusCode : 200;
        const decisions = status === 200 && typeof text === "string" && text.trim() ? ScriptableAdapter.parseOwnerDecisionStore(JSON.parse(text)) : null;
        if (decisions) {
          const stamp = ScriptableAdapter.describeOwnerDecisionStore(decisions);
          console.log(
            `📱 Scriptable: 🗳️ Owner decisions from the Mac — ${stamp.count} decision(s)${stamp.newest ? `, newest ${stamp.newest}` : ""}, in ${Date.now() - startedAt}ms (${said}). iCloud's copy was not used.`,
          );
          return { decisions, source: "mac", ...stamp, refused: false, title: "", message: "", macNote: "" };
        }
        macNote = `the Mac answered ${status} with ${typeof text === "string" ? text.length : 0} characters — not a decision store`;
      } catch (error) {
        macNote = `asking the Mac for the decisions (${url}) failed: ${error.message}`;
      }
    }
    const decisions = await this.loadOwnerDecisions();
    const stamp = ScriptableAdapter.describeOwnerDecisionStore(decisions);
    const have = `${stamp.count} decision(s)${stamp.newest ? `, newest ${stamp.newest}` : ""}`;
    if (expectedCount === null) {
      console.log(
        `📱 Scriptable: 🗳️ Owner decisions from the phone's iCloud copy — ${have}. ${macNote}, and ${said}: how fresh this copy is cannot be checked.`,
      );
      return { decisions, source: "icloud", ...stamp, refused: false, title: "", message: "", macNote };
    }
    if (stamp.count === expectedCount && stamp.newest === expectedNewest) {
      console.log(
        `📱 Scriptable: 🗳️ Owner decisions from the phone's iCloud copy — ${have}, the same store the deck showed (${macNote}).`,
      );
      return { decisions, source: "icloud", ...stamp, refused: false, title: "", message: "", macNote };
    }
    const behind = stamp.count < expectedCount || stamp.newest < expectedNewest;
    const title = behind ? "Decisions out of date" : "Decisions do not match the deck";
    const message = [
      behind
        ? `This phone's copy of your decisions is out of date: it holds ${have}, and ${said}. iCloud has not delivered your latest swipes yet.`
        : `This phone's copy of your decisions is not the one the deck showed: it holds ${have}, and ${said}. A swipe was undone or the deck page is an old one.`,
      `The Mac could not hand over its copy either: ${macNote}.`,
      "Nothing was executed, and nothing was written or removed.",
      behind
        ? "Open the review deck over its https address and tap Execute again, or wait for iCloud to deliver owner-decisions.json (Files › iCloud Drive › chunky-dad-data) and try the link again."
        : "Reload the review deck over its https address and tap Execute again.",
    ].join("\n\n");
    console.log(
      `📱 Scriptable: 🛑 Execute refused — the phone's decision store (${have}) is not the deck's (${said}); ${macNote}. Nothing was executed.`,
    );
    return { decisions: [], source: "icloud", ...stamp, refused: true, title, message, macNote };
  }

  // Fold one tapped candidate into the queue object (caller persists).
  // Existing key → merge: bump lastSeen/timesSeen, union signals/runIds/
  // sourceEvents (runIds keep the 10 most recent, sourceEvents cap at 5),
  // keep the most complete address, fill website/instagram blanks only.
  // Returns the entry, or null when the candidate has no key.
  mergeBarAdditionEntry(queue, candidate, runId, nowIso) {
    const key =
      candidate && typeof candidate.key === "string" ? candidate.key : "";
    if (!key || !queue || typeof queue !== "object") return null;
    const signals = Array.isArray(candidate.signals) ? candidate.signals : [];
    const sourceEvents = Array.isArray(candidate.sourceEvents)
      ? candidate.sourceEvents
      : [];
    const runIdText = runId ? String(runId) : "";

    const existing = queue[key];
    if (!existing || typeof existing !== "object") {
      const entry = {
        name: candidate.name || "",
        city: candidate.city || "",
        address: candidate.address || "",
        coordinates: candidate.coordinates || "",
        signals: [...signals],
        sourceEvents: sourceEvents.slice(0, 5),
        firstSeen: nowIso,
        lastSeen: nowIso,
        timesSeen: 1,
        runIds: runIdText ? [runIdText] : [],
      };
      if (candidate.website) entry.website = candidate.website;
      if (candidate.instagram) entry.instagram = candidate.instagram;
      queue[key] = entry;
      return entry;
    }

    existing.lastSeen = nowIso;
    existing.timesSeen = (Number(existing.timesSeen) || 0) + 1;
    if (!Array.isArray(existing.signals)) existing.signals = [];
    for (const signal of signals) {
      if (!existing.signals.includes(signal)) existing.signals.push(signal);
    }
    if (!Array.isArray(existing.runIds)) existing.runIds = [];
    if (runIdText && !existing.runIds.includes(runIdText)) {
      existing.runIds.push(runIdText);
    }
    existing.runIds = existing.runIds.slice(-10);
    if (!Array.isArray(existing.sourceEvents)) existing.sourceEvents = [];
    const seenEventKeys = new Set(
      existing.sourceEvents.map(
        (event) => `${event && event.title}|${event && event.date}|${event && event.sourcePageUrl}`,
      ),
    );
    for (const event of sourceEvents) {
      if (existing.sourceEvents.length >= 5) break;
      const eventKey = `${event && event.title}|${event && event.date}|${event && event.sourcePageUrl}`;
      if (seenEventKeys.has(eventKey)) continue;
      seenEventKeys.add(eventKey);
      existing.sourceEvents.push(event);
    }
    if (
      SharedCore.isMoreCompleteVenueAddressStatic(
        candidate.address,
        existing.address,
      )
    ) {
      existing.address = candidate.address;
    }
    if (!existing.website && candidate.website) {
      existing.website = candidate.website;
    }
    if (!existing.instagram && candidate.instagram) {
      existing.instagram = candidate.instagram;
    }
    return existing;
  }

  // Stamp the saved run id into venue-queue entries tapped this session.
  // Queue taps happen while the results sheet is up. They used to run before
  // the run was saved at all, so results.savedRunId was null at queue-write
  // time and entries landed with runIds: []; the id is generated from the save
  // timestamp (saveRun → getRunId), so it could not simply be assigned earlier
  // without changing what a run id means. Now that the run is saved BEFORE the
  // sheet (persistRunSnapshot, phase "pre-ui") the id usually exists at tap
  // time and mergeBarAdditionEntry stamps it directly — but the id is still
  // minted by saveRun, and a pre-UI save that failed leaves taps unstamped, so
  // this backfill stays as the safety net: queueVenueCandidateAndReport records
  // which candidate keys it wrote and this pass — called right after the
  // post-review save confirms results.savedRunId — stamps the id into exactly
  // those entries. Already-stamped entries are skipped, so it is idempotent.
  // Fail open: any failure leaves entries as the tap wrote them.
  async backfillQueuedVenueRunIds(results) {
    try {
      const runId =
        results && results.savedRunId ? String(results.savedRunId) : "";
      const keys = Array.isArray(results && results._queuedVenueCandidateKeys)
        ? results._queuedVenueCandidateKeys
        : [];
      if (!runId || keys.length === 0) return;
      const queue = await this.loadBarAdditions();
      let stamped = 0;
      for (const key of keys) {
        const entry = queue[key];
        if (!entry || typeof entry !== "object") continue;
        if (!Array.isArray(entry.runIds)) entry.runIds = [];
        if (entry.runIds.includes(runId)) continue;
        entry.runIds.push(runId);
        entry.runIds = entry.runIds.slice(-10); // same cap as the tap merge
        stamped += 1;
      }
      if (stamped === 0) return;
      await this.saveBarAdditions(queue);
      console.log(
        `📱 Scriptable: Backfilled run id ${runId} into ${stamped} queued venue entr${stamped === 1 ? "y" : "ies"}`,
      );
    } catch (error) {
      console.warn(
        `📱 Scriptable: Venue-queue run id backfill failed: ${error.message}`,
      );
    }
  }

  extractHttpStatusCodeFromError(error) {
    const message =
      error && typeof error.message === "string" ? error.message : "";
    const match = message.match(/HTTP\s+(\d{3})/i);
    if (!match) {
      return null;
    }
    const statusCode = Number(match[1]);
    return Number.isFinite(statusCode) ? statusCode : null;
  }

  // ---------------------------------------------------------------------
  // NETWORK RESILIENCE — the run's one choke point
  // ---------------------------------------------------------------------
  // Every byte the scraper pulls goes through exactly three methods on this
  // adapter (fetchData / postJson / fetchImageAsBase64), so all three delegate
  // to withNetworkResilience and nothing else in the codebase grows a retry.
  // The POLICY — what counts as transient, how long to wait, when to stop the
  // run — lives in the platform-pure SharedCore.NetworkResilience; this method
  // supplies only the two things iOS owns: a real clock and a real timer.
  //
  // Lazily built so an adapter constructed for HTML rendering or a URL-input
  // preview pays nothing. The orchestrator hands the same instance to
  // SharedCore so the crawl loop can see the give-up verdict.
  getNetworkResilience() {
    if (this.networkResilience === undefined || this.networkResilience === null) {
      // isRetryableFailure is an instance method that touches no instance
      // state; this bare core exists only to reuse it. There is deliberately
      // no second classifier anywhere in this feature.
      const classifierCore = new SharedCore(this.config?.cities || {}, {
        eventSchema: SharedEventSchema,
      });
      this.networkResilience = new SharedCore.NetworkResilience({
        classifyRetryable: (error) => classifierCore.isRetryableFailure(error),
        sleep: (delayMs) => this.sleepForNetworkRetry(delayMs),
        now: () => Date.now(),
        log: (message) => console.log(message),
      });
    }
    return this.networkResilience;
  }

  // Same ladder the reverse-geocode rate limiter uses: setTimeout where it
  // exists, Scriptable's Timer otherwise, resolve immediately if neither does
  // (which is what makes this harmless under test doubles).
  sleepForNetworkRetry(delayMs) {
    return new Promise((resolve) => {
      if (typeof setTimeout !== "undefined") {
        setTimeout(resolve, delayMs);
      } else if (typeof Timer !== "undefined") {
        const timer = new Timer();
        timer.timeInterval = delayMs;
        timer.schedule(() => resolve());
      } else {
        resolve();
      }
    });
  }

  async withNetworkResilience(label, url, operation) {
    return this.getNetworkResilience().run(label, url, operation);
  }

  // Default maxDimension of 1024 matches what the OCR overflow-retry path uses:
  // first attempts at ~1568px reliably overflowed the vision model's context
  // (0 tokens, finish_reason "length") and only succeeded after retrying ≤1024,
  // so every large image paid a wasted round trip.
  // `imageMeta` (optional out-param, same convention as callAiGenerate's
  // diagnostics) receives the PRE-downscale pixel size. Callers measure the
  // bytes this returns, which are the shrunken rendition — without this the
  // real shape is lost and every OCR'd image records as <=maxDimension wide.
  async fetchImageAsBase64(url, timeoutSeconds = 30, maxDimension = 1024, imageMeta = null) {
    // A picture download is a request too: the never-requested hosts (the
    // social networks and their picture hosts — the core's one rule) are
    // refused before anything goes on the wire, and never retried.
    const neverReason = typeof SharedCore !== "undefined" && SharedCore.FetchPoliteness
      && typeof SharedCore.FetchPoliteness.neverRequestReason === "function"
      ? SharedCore.FetchPoliteness.neverRequestReason(url) : "";
    if (neverReason) {
      const refusal = new Error(`Failed to fetch image as base64: ${neverReason}`);
      refusal.retryable = false;
      throw refusal;
    }
    return this.withNetworkResilience("image download", url, () =>
      this.fetchImageAsBase64Once(url, timeoutSeconds, maxDimension, imageMeta),
    );
  }

  async fetchImageAsBase64Once(url, timeoutSeconds = 30, maxDimension = 1024, imageMeta = null) {
    let request = null;
    try {
      request = new Request(url);
      request.timeoutInterval = timeoutSeconds;
      let image = await request.loadImage();
      // Vision-model image tokens scale with pixel count, not file size. Oversized
      // images overflow the model context and come back as empty responses with
      // finish_reason "length", so cap the longest side before encoding.
      const width = image.size ? image.size.width : 0;
      const height = image.size ? image.size.height : 0;
      // Stamped for EVERY image, downscaled or not — the loaded image's own
      // size is the truth, and the caller should never have to guess whether
      // the bytes it gets back were resized.
      if (imageMeta && typeof imageMeta === "object"
          && Number.isFinite(width) && Number.isFinite(height)
          && width > 0 && height > 0) {
        imageMeta.originalWidth = Math.round(width);
        imageMeta.originalHeight = Math.round(height);
      }
      const longestSide = Math.max(width, height);
      if (maxDimension > 0 && longestSide > maxDimension) {
        const scale = maxDimension / longestSide;
        const newWidth = Math.max(1, Math.round(width * scale));
        const newHeight = Math.max(1, Math.round(height * scale));
        const context = new DrawContext();
        context.size = new Size(newWidth, newHeight);
        context.opaque = true;
        context.respectScreenScale = false;
        context.drawImageInRect(image, new Rect(0, 0, newWidth, newHeight));
        image = context.getImage();
        console.log(
          `📱 Scriptable: Downscaled image ${Math.round(width)}x${Math.round(height)} → ${newWidth}x${newHeight} for OCR: ${url}`,
        );
      }
      const jpegData = Data.fromJPEG(image);
      return jpegData.toBase64String();
    } catch (error) {
      const wrapped = new Error(
        `Failed to fetch image as base64: ${error.message}`,
      );
      // Ground truth about what actually happened, stamped where it is known.
      // If the request carries a response the host ANSWERED, so this is not a
      // connectivity failure — it is bytes that would not decode (94 of the 95
      // image failures across 241 run logs are "Cannot parse response to an
      // image" behind a perfectly healthy 200). The wrapper text above matches
      // isRetryableFailure's /failed to fetch/ pattern, so without this stamp
      // every one of them would buy minutes of pointless backoff.
      const responseStatus =
        request && request.response ? request.response.statusCode : null;
      if (Number.isFinite(responseStatus)) {
        wrapped.statusCode = responseStatus;
      }
      throw wrapped;
    }
  }

  // Per-pass tally of AI round trips (SharedCore.callAiGenerate reports
  // each), so the execute timing line says which pass the seconds went to.
  recordAiPass(label, ms) {
    const passes = this._aiPassStats || (this._aiPassStats = {});
    const entry = passes[label] || (passes[label] = { calls: 0, ms: 0 });
    entry.calls += 1;
    entry.ms += Number(ms) || 0;
  }

  async postJson(url, payload, options = {}) {
    // Per-run tally (calls, wall time) so an execute's timing line can say
    // how much of it was AI round trips.
    const stats = this._postJsonStats || (this._postJsonStats = { calls: 0, ms: 0 });
    const startedAt = Date.now();
    stats.calls += 1;
    try {
      return await this.withNetworkResilience("AI/POST request", url, () =>
        this.postJsonOnce(url, payload, options),
      );
    } finally {
      stats.ms += Date.now() - startedAt;
    }
  }

  // A non-2xx status the server ANSWERED with used to come back as
  // {ok: false} — a SUCCESSFUL operation as far as withNetworkResilience
  // could see, so a 503 from the local AI server (model loading, busy)
  // never engaged the #1643 retry ladder and the run degraded instead of
  // riding it out. Transient statuses (5xx/429 — the exact list
  // SharedCore.isRetryableHttpStatus keeps, the same one isRetryableFailure
  // classifies by) now THROW from inside the resilience-wrapped attempt
  // with `error.statusCode` stamped as ground truth; client rejections
  // (4xx) keep the {ok: false} return shape callers already branch on.
  throwIfRetryableHttpStatus(label, url, statusCode, responseText) {
    if (!Number.isFinite(statusCode)) return;
    if (statusCode >= 200 && statusCode < 300) return;
    if (!SharedCore.isRetryableHttpStatus(statusCode)) return;
    const error = new Error(`${label} failed: HTTP ${statusCode} from ${url}`);
    error.statusCode = statusCode;
    error.responseText = typeof responseText === "string" ? responseText : "";
    throw error;
  }

  async postJsonOnce(url, payload, options = {}) {
    let responseText;
    let statusCode;
    try {
      const request = new Request(url);
      request.method = "POST";
      request.headers = {
        "Content-Type": "application/json",
        ...options.headers,
      };
      request.body = JSON.stringify(payload);
      if (options.timeoutSeconds) {
        request.timeoutInterval = options.timeoutSeconds;
      }
      responseText = await request.loadString();
      statusCode = request.response ? request.response.statusCode : 200;
    } catch (error) {
      throw new Error(`POST request failed: ${error.message}`);
    }
    this.throwIfRetryableHttpStatus("POST request", url, statusCode, responseText);
    return {
      ok: statusCode >= 200 && statusCode < 300,
      status: statusCode,
      text: responseText,
    };
  }

  // Form-encoded POST (application/x-www-form-urlencoded) — the shape
  // WordPress admin-ajax endpoints expect; postJson sends a JSON body, which
  // admin-ajax ignores. Same resilience choke point as its siblings
  // (fetchData / postJson / fetchImageAsBase64): the round trip runs under
  // withNetworkResilience and nothing else grows a retry.
  //
  // options.cacheUrl (optional) keys the response into the page cache under a
  // stable synthetic URL: POST responses can never ride fetchData's GET-only
  // cache, so callers that replay a page's own AJAX call (calendar month
  // feeds) pass the synthetic URL they want the response remembered as —
  // same storage, same TTL as every cached page.
  async postForm(url, body, options = {}) {
    const pageCacheConfig = this.getPageCacheConfig();
    const cacheUrl =
      typeof options.cacheUrl === "string" && options.cacheUrl
        ? options.cacheUrl
        : null;
    // One read per URL per run reaches the replayed feeds too: a cacheUrl is
    // a stable synthetic name for one response, and two configured URLs of
    // one site replay exactly the same months.
    const memoKey = cacheUrl ? `POST ${cacheUrl}` : "";
    const memoized = this.readRunPageMemo(memoKey);
    if (memoized) {
      console.log(`📱 Scriptable: Feed already read this run — no re-read for ${cacheUrl}`);
      return { ok: true, status: memoized.statusCode || 200, text: memoized.html };
    }
    const canUseCache = pageCacheConfig.enabled && cacheUrl !== null;
    if (canUseCache) {
      const cachedPage = await this.readCachedPage(cacheUrl, pageCacheConfig);
      if (cachedPage) {
        this.logPageCacheHit(cacheUrl, cachedPage, pageCacheConfig);
        this.writeRunPageMemo(memoKey, cachedPage);
        return {
          ok: true,
          status: cachedPage.statusCode || 200,
          text: cachedPage.html,
        };
      }
    }
    // A form POST replays a site's own AJAX call against the site — paced,
    // budgeted and parked like any page request.
    const response = await this.withNetworkResilience("form POST", url, () =>
      this.runPolitely(url, options, () => this.postFormOnce(url, body, options)),
    );
    // options.isCacheableResponse: an answer the caller calls a refusal (a
    // 200 that says "nonce expired") is returned but never remembered.
    const worthKeeping =
      typeof options.isCacheableResponse !== "function" ||
      options.isCacheableResponse({ text: response && response.text, html: response && response.text }) !== false;
    if (
      response &&
      response.ok &&
      worthKeeping &&
      typeof response.text === "string" &&
      response.text.length > 0
    ) {
      if (canUseCache) {
        await this.writeCachedPage(
          cacheUrl,
          { html: response.text, url: cacheUrl, statusCode: response.status, headers: {} },
          pageCacheConfig,
        );
      }
      this.writeRunPageMemo(memoKey, { html: response.text, url: cacheUrl, statusCode: response.status });
    }
    return response;
  }

  async postFormOnce(url, body, options = {}) {
    let responseText;
    let statusCode;
    try {
      const request = new Request(url);
      request.method = "POST";
      request.headers = {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": this.config.userAgent,
        ...options.headers,
      };
      request.body = String(body == null ? "" : body);
      if (options.timeoutSeconds) {
        request.timeoutInterval = options.timeoutSeconds;
      }
      responseText = await request.loadString();
      statusCode = request.response ? request.response.statusCode : 200;
    } catch (error) {
      throw new Error(`Form POST request failed: ${error.message}`);
    }
    // Same transient-status contract as postJsonOnce: 5xx/429 throw into the
    // ladder, everything else keeps the {ok:false} shape.
    this.throwIfRetryableHttpStatus("Form POST request", url, statusCode, responseText);
    return {
      ok: statusCode >= 200 && statusCode < 300,
      status: statusCode,
      text: responseText,
    };
  }

  async saveFailureNote(url, error, metadata = {}) {
    if (metadata && metadata.retryable === true) {
      return false;
    }

    const { hostDir, fileName, normalizedUrl } =
      this.getPageCachePathParts(url);
    const hostDirPath = this.ensurePageCacheDir(hostDir);
    const cachePath = this.fm.joinPath(hostDirPath, fileName);
    const statusCode = Number.isFinite(metadata.statusCode)
      ? metadata.statusCode
      : this.extractHttpStatusCodeFromError(error);
    const payload = {
      url: normalizedUrl,
      fetchedAt: new Date().toISOString(),
      statusCode: Number.isFinite(statusCode) ? statusCode : null,
      headers: {},
      fetchState: "failed",
      failure: {
        nonRetryable: true,
        context: metadata.context || "crawl",
        error: error && error.message ? error.message : "Unknown error",
      },
    };

    this.fm.writeString(cachePath, JSON.stringify(payload, null, 2));
    console.log(
      `📱 Scriptable: 📝 Saved non-retryable failure cache entry to ${cachePath}`,
    );
    return true;
  }

  // ONE READ PER URL PER RUN — the Scriptable twin of WebAdapter's run page
  // memo (see its getRunPageMemoKey for the audit evidence and the bounds).
  // The disk cache makes a second read look cheap, which is exactly why
  // nothing ever counted them; the work behind each re-read is not cheap.
  getRunPageMemoKey(url, options) {
    if ((options && options.method ? String(options.method) : "GET").toUpperCase() !== "GET") return "";
    if (options && options.body) return "";
    if (options && typeof options.isCacheableResponse === "function") return "";
    try {
      return this.normalizePageCacheUrl(url) || String(url || "");
    } catch (_) {
      return String(url || "");
    }
  }

  readRunPageMemo(key) {
    if (!key || !this._runPageMemo) return null;
    const entry = this._runPageMemo.get(key);
    // A shallow copy: consumers may stamp their own fields on the response
    // object, and the disk cache handed each caller a fresh one.
    return entry ? { ...entry } : null;
  }

  writeRunPageMemo(key, responseData) {
    if (!key || !responseData || typeof responseData.html !== "string" || !responseData.html) return;
    if (!this._runPageMemo) {
      this._runPageMemo = new Map();
      this._runPageMemoBytes = 0;
    }
    if (this._runPageMemo.has(key)) return;
    const size = responseData.html.length;
    if (this._runPageMemoBytes + size > RUN_PAGE_MEMO_MAX_BYTES) {
      if (!this._runPageMemoFullLogged) {
        this._runPageMemoFullLogged = true;
        console.log(`📱 Scriptable: Run page memo full at ${this._runPageMemo.size} page(s) — later pages are re-read from the page cache as before`);
      }
      return;
    }
    this._runPageMemoBytes += size;
    this._runPageMemo.set(key, { ...responseData });
  }

  // The one gate every live page request passes through (per-host pacing,
  // 429/403 parking, per-run budget, robots.txt) — SharedCore.FetchPoliteness,
  // the same class the Mac adapter uses. Null when the config switches it off.
  getFetchPoliteness() {
    if (this._fetchPoliteness !== undefined) return this._fetchPoliteness;
    this._fetchPoliteness = null;
    const settings =
      this.config && this.config.politeness && typeof this.config.politeness === "object"
        ? this.config.politeness
        : null;
    // The orchestrator always hands a politeness object to a run's adapter
    // ({} = defaults). No key at all = an adapter built outside a run.
    if (!settings || settings.enabled === false) return null;
    if (typeof SharedCore === "undefined" || typeof SharedCore.FetchPoliteness !== "function") return null;
    this._fetchPoliteness = new SharedCore.FetchPoliteness({
      minHostGapMs: settings.minHostGapMs,
      maxCrawlDelayMs: settings.maxCrawlDelayMs,
      maxRequestsPerHost: settings.maxRequestsPerHost,
      robots: settings.robots,
      exemptHosts: Array.isArray(settings.exemptHosts)
        ? [...SharedCore.FetchPoliteness.DEFAULT_EXEMPT_HOSTS, ...settings.exemptHosts]
        : undefined,
      userAgentToken: String(this.config.userAgent || "").split("/")[0],
      sleep: (delayMs) => this.sleepForNetworkRetry(delayMs),
      now: () => Date.now(),
      log: (message) => console.log(message),
      fetchRobotsText: (robotsUrl) => this.fetchRobotsText(robotsUrl),
    });
    return this._fetchPoliteness;
  }

  // robots.txt through the page cache (and the failure-note cache for a
  // missing file), so a host is asked once per cache lifetime, not per run.
  async fetchRobotsText(robotsUrl) {
    try {
      const response = await this.fetchData(robotsUrl, {
        politenessBypass: true,
        headers: { Accept: "text/plain,*/*;q=0.5" },
      });
      return response && typeof response.html === "string" ? response.html : "";
    } catch (error) {
      const statusCode = this.extractHttpStatusCodeFromError(error);
      if (statusCode === 404 || statusCode === 410) {
        try {
          const pageCacheConfig = this.getPageCacheConfig();
          if (pageCacheConfig.enabled) {
            await this.writeCachedPage(
              robotsUrl,
              { html: `# no robots.txt (HTTP ${statusCode})\n`, url: robotsUrl, statusCode: 200, headers: {} },
              pageCacheConfig,
            );
          }
        } catch (_) {
          // Remembering the absence is a courtesy, never a failure.
        }
      }
      return "";
    }
  }

  async runPolitely(url, options, perform, kind = "page") {
    const gate = options && options.politenessBypass ? null : this.getFetchPoliteness();
    return gate ? gate.run(url, perform, { kind: options && options.apiCall ? "api" : kind }) : perform();
  }

  getFetchPolitenessSummary() {
    const gate = this._fetchPoliteness;
    return gate ? { text: gate.describeSummary(), ...gate.summary() } : null;
  }

  async fetchData(url, options = {}) {
    try {
      // options.fresh: the caller needs what the site says NOW (a form nonce,
      // a page behind a gate it just passed) — no memo, no disk cache on the
      // way in; the answer still refreshes both. Cookies need nothing here:
      // iOS keeps a site's cookies between this app's requests by itself.
      const wantsFresh = options.fresh === true;
      const memoKey = this.getRunPageMemoKey(url, options);
      const memoized = wantsFresh ? null : this.readRunPageMemo(memoKey);
      if (memoized) {
        console.log(`📱 Scriptable: Page already read this run — no re-read for ${url}`);
        return memoized;
      }
      // options.cacheTtlDays: the caller says how long the answer stays true
      // (a lookup, not a page) — read from and written to the answer cache
      // under that life.
      const answerCacheConfig =
        Number(options.cacheTtlDays) > 0
          ? this.getAnswerCacheConfig(options.cacheTtlDays)
          : null;
      const pageCacheConfig =
        answerCacheConfig && answerCacheConfig.enabled
          ? answerCacheConfig
          : this.getPageCacheConfig();
      const canUseCache =
        pageCacheConfig.enabled &&
        (options.method || "GET").toUpperCase() === "GET" &&
        !options.body;
      // Optional caller hook (options.isCacheableResponse): a response it
      // rejects is neither served from the disk cache nor written to it —
      // used by the geocode path so an empty Nominatim body can't poison a
      // venue for the whole TTL. Callers that don't pass it are unaffected.
      const isCacheableResponse = (responseData) =>
        typeof options.isCacheableResponse !== "function" ||
        options.isCacheableResponse(responseData) !== false;
      if (canUseCache && !wantsFresh) {
        const cachedPage = await this.readCachedPage(url, pageCacheConfig);
        if (cachedPage && isCacheableResponse(cachedPage)) {
          this.logPageCacheHit(url, cachedPage, pageCacheConfig);
          this.writeRunPageMemo(memoKey, cachedPage);
          return cachedPage;
        }
        // An answer still sitting in the page cache (written before answers
        // had a cache of their own) moves over instead of being asked for
        // again.
        if (pageCacheConfig.storageDir) {
          const inherited = await this.readCachedPage(
            url,
            this.getPageCacheConfig(),
          );
          if (inherited && isCacheableResponse(inherited)) {
            await this.writeCachedPage(url, inherited, pageCacheConfig);
            this.logPageCacheHit(url, inherited, this.getPageCacheConfig());
            this.writeRunPageMemo(memoKey, inherited);
            return inherited;
          }
        }
      }

      // Only the round trip is retried — the cache read above is not network
      // and must never be re-run (nor counted as a network success) just
      // because the fetch behind it needs another attempt.
      // The politeness gate sits INSIDE the retried operation: a retry after
      // a timeout is paced and counted like any request, and a 429/403 (or a
      // refusal by the gate itself) comes back stamped non-retryable, so the
      // ladder never re-sends it.
      const responseData = await this.withNetworkResilience(
        "page fetch",
        url,
        () => this.runPolitely(url, options, async () => {
          const request = new Request(url);
          request.method = options.method || "GET";
          request.headers = {
            "User-Agent": this.config.userAgent,
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            ...options.headers,
          };

          if (options.body) {
            request.body = options.body;
          }

          const response = await request.loadString();

          // Check response status
          const statusCode = request.response
            ? request.response.statusCode
            : 200;

          if (statusCode >= 400) {
            const failure = new Error(`HTTP ${statusCode} error from ${url}`);
            failure.statusCode = statusCode;
            const responseHeaders = request.response && request.response.headers ? request.response.headers : {};
            failure.retryAfter = responseHeaders["Retry-After"] || responseHeaders["retry-after"] || "";
            throw failure;
          }

          if (response && response.length > 0) {
            return {
              html: response,
              url: url,
              statusCode: statusCode,
              headers: request.response ? request.response.headers : {},
            };
          }
          console.error(`📱 Scriptable: ✗ Empty response from ${url}`);
          throw new Error(`Empty response from ${url}`);
        }),
      );

      if (canUseCache && isCacheableResponse(responseData)) {
        await this.writeCachedPage(url, responseData, pageCacheConfig);
      }
      this.writeRunPageMemo(memoKey, responseData);

      return responseData;
    } catch (error) {
      // Both of these carry decisions on the error object itself, so rewrapping
      // would erase them: cachedFailure carries `retryable: false`, and a
      // give-up carries the marker the crawl loop reads to stop the run.
      if (error?.cachedFailure || error?.networkGiveUp) {
        throw error;
      }
      // A refusal by the politeness gate never left the phone: a skip, said
      // as one, and its non-retryable stamp survives the rewrap.
      if (error && error.politeness) {
        console.log(`🚦 POLITE: skipped ${url} — ${error.message}`);
      } else {
        console.log(`📱 Scriptable: ✗ HTTP request failed for ${url}: ${error.message}`);
      }
      const wrapped = new Error(`HTTP request failed for ${url}: ${error.message}`);
      if (error && typeof error.retryable === "boolean") wrapped.retryable = error.retryable;
      if (error && error.politeness) wrapped.politeness = error.politeness;
      if (error && Number.isFinite(error.statusCode)) wrapped.statusCode = error.statusCode;
      throw wrapped;
    }
  }

  // ---------------------------------------------------------------------
  // Native reverse geocode via Scriptable's Location API (Apple's geocoding
  // service). Apple rate-limits reverse geocoding GLOBALLY across all
  // Scriptable users, so this path practices strict quota hygiene
  // (2026-07-16 run: ~50 calls in 6 seconds tripped the global limit and
  // every cross-check for the rest of the run silently degraded to
  // 'skipped'):
  //   1. In-memory memoization per run (successes AND failures), keyed by
  //      the coordinates rounded to 5 decimals (~1 m).
  //   2. Persistent placemark cache (reverse-geocode-cache.json alongside
  //      dead-ends.json), successes only, ~30-day TTL, pruned on save;
  //      corrupt file → empty cache, never throws.
  //   3. ≥500 ms pacing between actual Location.reverseGeocode calls
  //      (cache hits never wait).
  //   4. Circuit breaker: 3 consecutive failures stop native attempts for
  //      the rest of the run.
  // Returns the raw first placemark object (subThoroughfare/thoroughfare/
  // locality/postalCode/postalAddress keys — plus name/areasOfInterest when
  // Apple knows a POI at the point, which the geo-POI bar corroboration in
  // normalizers.js harvests; the raw object is persisted verbatim, so cached
  // entries carry those fields forward and pre-harvest entries without them
  // simply yield no POI names — fail open) or null. normalizers.js uses
  // this for the geocode-verification cross-check; all Scriptable API usage
  // stays in this adapter (pure-module rule).
  // ---------------------------------------------------------------------

  getReverseGeocodeCacheFilePath() {
    return this.fm.joinPath(this.baseDir, "reverse-geocode-cache.json");
  }

  // Lazy load-on-first-use; shape { "<lat5>,<lon5>": { placemark, ts } }.
  loadReverseGeocodeDiskCache() {
    if (this.reverseGeocodeDiskCache) {
      return this.reverseGeocodeDiskCache;
    }
    let cache = {};
    const path = this.getReverseGeocodeCacheFilePath();
    try {
      if (this.fm.fileExists(path)) {
        const parsed = JSON.parse(this.fm.readString(path));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          cache = parsed;
        }
      }
    } catch (error) {
      // Corrupt/unreadable cache must never break a run — it is a pure
      // optimization and rebuilds itself over subsequent runs.
      console.log(
        `📱 Scriptable: Reverse geocode cache read failed (${error.message}) — starting with empty cache`,
      );
      cache = {};
    }
    this.reverseGeocodeDiskCache = cache;
    return cache;
  }

  // Save after every write (paced native calls make this cheap) so a crash
  // never loses earned placemarks; stale entries are pruned on the way out.
  saveReverseGeocodeDiskCache() {
    const cache = this.reverseGeocodeDiskCache;
    if (!cache || typeof cache !== "object") {
      return;
    }
    const ttlMs = 30 * 24 * 60 * 60 * 1000;
    const cutoff = Date.now() - ttlMs;
    for (const key of Object.keys(cache)) {
      const entry = cache[key];
      const ts = entry && Number(entry.ts);
      if (!Number.isFinite(ts) || ts < cutoff) {
        delete cache[key];
      }
    }
    try {
      this.ensureDirectoryExists(this.baseDir);
      this.fm.writeString(
        this.getReverseGeocodeCacheFilePath(),
        JSON.stringify(cache),
      );
    } catch (error) {
      console.log(
        `📱 Scriptable: Reverse geocode cache write failed: ${error.message}`,
      );
    }
  }

  // Minimum spacing between actual Location.reverseGeocode calls — same
  // pattern as normalizers.js delayForRateLimit, kept inside the adapter
  // because the quota being protected is Apple's, not Nominatim's.
  async delayForReverseGeocodeRateLimit() {
    const minimumDelay = 500;
    const now = Date.now();
    const elapsed = now - (this.lastReverseGeocodeTime || 0);
    if (this.lastReverseGeocodeTime && elapsed < minimumDelay) {
      await this.sleepForReverseGeocode(minimumDelay - elapsed);
    }
    this.lastReverseGeocodeTime = Date.now();
  }

  sleepForReverseGeocode(delayMs) {
    return new Promise((resolve) => {
      if (typeof setTimeout !== "undefined") {
        setTimeout(resolve, delayMs);
      } else if (typeof Timer !== "undefined") {
        const timer = new Timer();
        timer.timeInterval = delayMs;
        timer.schedule(() => resolve());
      } else {
        resolve();
      }
    });
  }

  // Adapter self-description for normalizers' enforce mode: does this
  // platform structurally have Apple's reverse geocoding? True whenever the
  // Location API is present (the same typeof checks reverseGeocodePlacemark
  // gates on) — a rate-limited/down service still "supports" the capability,
  // which is exactly the case enforce mode must fail closed on.
  supportsReverseGeocode() {
    return (
      typeof Location !== "undefined" &&
      typeof Location.reverseGeocode === "function"
    );
  }

  async reverseGeocodePlacemark(lat, lon) {
    if (
      typeof Location === "undefined" ||
      typeof Location.reverseGeocode !== "function"
    ) {
      return null;
    }
    if (!this.reverseGeocodeCache) {
      this.reverseGeocodeCache = {};
    }
    const cacheKey = `${Number(lat).toFixed(5)},${Number(lon).toFixed(5)}`;
    if (
      Object.prototype.hasOwnProperty.call(this.reverseGeocodeCache, cacheKey)
    ) {
      return this.reverseGeocodeCache[cacheKey];
    }
    // Durable second layer: placemarks earned on earlier runs never spend
    // Apple quota again.
    const diskCache = this.loadReverseGeocodeDiskCache();
    const diskEntry = diskCache[cacheKey];
    if (
      diskEntry &&
      typeof diskEntry === "object" &&
      diskEntry.placemark &&
      typeof diskEntry.placemark === "object"
    ) {
      this.reverseGeocodeCache[cacheKey] = diskEntry.placemark;
      return diskEntry.placemark;
    }
    // Circuit breaker: once Apple's service proves unavailable this run,
    // stop burning the global quota on attempts that cannot succeed.
    if (this.reverseGeocodeCircuitOpen) {
      return null;
    }
    await this.delayForReverseGeocodeRateLimit();
    let mark = null;
    try {
      const placemarks = await Location.reverseGeocode(lat, lon);
      const first =
        Array.isArray(placemarks) && placemarks.length > 0
          ? placemarks[0]
          : null;
      mark = first && typeof first === "object" ? first : null;
      // The service answered (even with no placemark) — failures are only
      // consecutive when nothing succeeds in between.
      this.reverseGeocodeConsecutiveFailures = 0;
    } catch (error) {
      console.log(
        `📱 Scriptable: Native reverse geocode failed for ${lat},${lon}: ${error.message}`,
      );
      mark = null;
      this.reverseGeocodeConsecutiveFailures =
        (this.reverseGeocodeConsecutiveFailures || 0) + 1;
      if (this.reverseGeocodeConsecutiveFailures >= 3) {
        this.reverseGeocodeCircuitOpen = true;
        console.log(
          "📱 Scriptable: Apple reverse geocoding unavailable after 3 consecutive failures — skipping remaining lookups this run",
        );
      }
    }
    this.reverseGeocodeCache[cacheKey] = mark;
    if (mark) {
      // Failures/nulls are NEVER persisted — only real placemarks earn a
      // durable entry.
      diskCache[cacheKey] = { placemark: mark, ts: Date.now() };
      this.saveReverseGeocodeDiskCache();
    }
    return mark;
  }

  // Formatted "street, city, state zip" string built from the placemark hook
  // above, or null when nothing usable comes back. normalizers.js calls this
  // hook only when it exists (coords→address enrichment).
  async reverseGeocode(lat, lon) {
    const mark = await this.reverseGeocodePlacemark(lat, lon);
    if (!mark) {
      return null;
    }
    const postal =
      mark.postalAddress && typeof mark.postalAddress === "object"
        ? mark.postalAddress
        : {};
    const clean = (value) =>
      typeof value === "string" || typeof value === "number"
        ? String(value).trim()
        : "";
    let street = clean(postal.street);
    if (!street) {
      street = [clean(mark.subThoroughfare), clean(mark.thoroughfare)]
        .filter((part) => part.length > 0)
        .join(" ");
    }
    const city = clean(postal.city) || clean(mark.locality);
    const state = clean(postal.state) || clean(mark.administrativeArea);
    const zip = clean(postal.postalCode) || clean(mark.postalCode);
    const stateZip = [state, zip].filter((part) => part.length > 0).join(" ");
    const parts = [street, city, stateZip].filter(
      (part) => part.length > 0,
    );
    return parts.length > 0 ? parts.join(", ") : null;
  }

  hasNonEmptyValue(value) {
    if (value === null || value === undefined) return false;
    if (Array.isArray(value)) {
      return value.some((item) => this.hasNonEmptyValue(item));
    }
    return String(value).trim().length > 0;
  }

  parseBoolean(value) {
    if (value === null || value === undefined || value === "") return null;
    const normalized = String(value).toLowerCase().trim();
    if (["true", "1", "yes", "y", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "n", "off"].includes(normalized)) return false;
    return null;
  }

  getQueryValue(queryParameters, keys) {
    if (!queryParameters || typeof queryParameters !== "object") {
      return null;
    }
    for (const key of keys) {
      if (queryParameters[key] !== undefined && queryParameters[key] !== null) {
        const value = queryParameters[key];
        if (this.hasNonEmptyValue(value)) {
          return Array.isArray(value) ? value[0] : value;
        }
      }
    }
    return null;
  }

  getUrlInputPayload() {
    const queryParameters = this.runtimeContext?.queryParameters || {};
    if (!queryParameters || Object.keys(queryParameters).length === 0) {
      return null;
    }
    return this.buildInputPayloadFromQuery(queryParameters, "url-scheme");
  }

  buildInputPayloadFromQuery(queryParameters, source) {
    if (!queryParameters || typeof queryParameters !== "object") {
      return null;
    }

    const reservedKeys = new Set([
      "scriptname",
      "script",
      "action",
      "callback",
      "callbackurl",
      "xsuccess",
      "xerror",
      "xcancel",
      "xsource",
      "openeditor",
      "event",
      "eventjson",
      "payload",
      "data",
    ]);
    const hasEventFields = Object.entries(queryParameters).some(
      ([key, value]) => {
        const normalizedKey = String(key)
          .toLowerCase()
          .replace(/[\s\-_]/g, "");
        if (reservedKeys.has(normalizedKey)) {
          return false;
        }
        return this.hasNonEmptyValue(value);
      },
    );

    if (!hasEventFields) {
      return null;
    }

    return {
      queryParameters,
      receivedAt: new Date().toISOString(),
      source: source || "input",
    };
  }

  parseJsonValue(rawValue) {
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    if (typeof rawValue === "object") {
      return rawValue;
    }
    if (typeof rawValue !== "string") {
      return null;
    }
    const trimmed = rawValue.trim();
    if (!trimmed) {
      return null;
    }
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      return null;
    }
  }

  extractQueryParametersFromJson(jsonValue) {
    if (
      !jsonValue ||
      typeof jsonValue !== "object" ||
      Array.isArray(jsonValue)
    ) {
      return null;
    }

    if (
      jsonValue.queryParameters &&
      typeof jsonValue.queryParameters === "object"
    ) {
      return jsonValue.queryParameters;
    }
    if (jsonValue.query && typeof jsonValue.query === "object") {
      return jsonValue.query;
    }
    if (jsonValue.params && typeof jsonValue.params === "object") {
      return jsonValue.params;
    }
    if (jsonValue.event && typeof jsonValue.event === "object") {
      return jsonValue.event;
    }

    return jsonValue;
  }

  getJsonInputPayloadCandidates() {
    const candidates = [];
    const shortcutValue = this.runtimeContext?.shortcutParameter;
    const shortcutParsed = this.parseJsonValue(shortcutValue);
    const shortcutParameters =
      this.extractQueryParametersFromJson(shortcutParsed);
    if (shortcutParameters) {
      candidates.push({
        queryParameters: shortcutParameters,
        source: "shortcutParameter",
      });
    }

    const plainTexts = this.runtimeContext?.plainTexts;
    if (Array.isArray(plainTexts)) {
      for (const plainText of plainTexts) {
        const parsed = this.parseJsonValue(plainText);
        const queryParameters = this.extractQueryParametersFromJson(parsed);
        if (queryParameters) {
          candidates.push({
            queryParameters,
            source: "plainTexts",
          });
          break;
        }
      }
    }

    return candidates;
  }

  getJsonInputPayload() {
    const candidates = this.getJsonInputPayloadCandidates();
    for (const candidate of candidates) {
      const payload = this.buildInputPayloadFromQuery(
        candidate.queryParameters,
        candidate.source,
      );
      if (payload) {
        return payload;
      }
    }
    return null;
  }

  getParserNameFromParams(queryParameters) {
    if (!queryParameters || typeof queryParameters !== "object") {
      return null;
    }

    const parserName = this.getQueryValue(queryParameters, [
      "parserName",
      "parser",
      "parser_name",
    ]);

    if (!this.hasNonEmptyValue(parserName)) {
      return null;
    }

    return String(parserName).trim();
  }

  getParserNameOverrideFromQuery() {
    const queryParameters = this.runtimeContext?.queryParameters || {};
    return this.getParserNameFromParams(queryParameters);
  }

  getParserNameOverrideFromJson() {
    const candidates = this.getJsonInputPayloadCandidates();
    for (const candidate of candidates) {
      const parserName = this.getParserNameFromParams(
        candidate.queryParameters,
      );
      if (parserName) {
        return parserName;
      }
    }
    return null;
  }

  parseAutomationMode(value) {
    if (value === null || value === undefined || value === "") {
      return null;
    }
    const parsedBoolean = this.parseBoolean(value);
    if (parsedBoolean !== null) {
      return parsedBoolean;
    }
    const normalized = String(value).toLowerCase().trim();
    if (
      [
        "auto",
        "automated",
        "automation",
        "schedule",
        "scheduled",
        "cron",
      ].includes(normalized)
    ) {
      return true;
    }
    if (["manual", "interactive"].includes(normalized)) {
      return false;
    }
    return null;
  }

  getAutomationFlagFromParams(queryParameters) {
    if (!queryParameters || typeof queryParameters !== "object") {
      return null;
    }
    const automationValue = this.getQueryValue(queryParameters, [
      "automation",
      "automated",
      "auto",
      "runMode",
      "run_mode",
      "mode",
      "schedule",
      "scheduled",
    ]);
    return this.parseAutomationMode(automationValue);
  }

  getAutomationOverrideFromQuery() {
    const queryParameters = this.runtimeContext?.queryParameters || {};
    return this.getAutomationFlagFromParams(queryParameters);
  }

  getAutomationOverrideFromJson() {
    const candidates = this.getJsonInputPayloadCandidates();
    for (const candidate of candidates) {
      const automationOverride = this.getAutomationFlagFromParams(
        candidate.queryParameters,
      );
      if (automationOverride !== null) {
        return automationOverride;
      }
    }
    return null;
  }

  normalizeParserName(value) {
    return String(value || "")
      .trim()
      .toLowerCase();
  }

  buildParserNameOverrideConfig(parserName, config) {
    if (!config || !Array.isArray(config.parsers)) {
      throw new Error("Configuration missing parsers array");
    }

    const normalizedTarget = this.normalizeParserName(parserName);
    const matchingParser = config.parsers.find((parser) => {
      // Documentation-only template entries are never runnable, even by
      // explicit name — remove `template: true` from the entry to go live.
      if (parser && parser.template === true) return false;
      const name = parser && parser.name ? parser.name : "";
      return this.normalizeParserName(name) === normalizedTarget;
    });

    if (!matchingParser) {
      const availableParsers = config.parsers
        .filter((parser) => !(parser && parser.template === true))
        .map((parser) => (parser && parser.name ? parser.name : ""))
        .filter((name) => this.hasNonEmptyValue(name));
      const availableLabel =
        availableParsers.length > 0 ? availableParsers.join(", ") : "(none)";
      throw new Error(
        `Parser "${parserName}" not found in scraper-input.js. Available parsers: ${availableLabel}`,
      );
    }

    return {
      parserConfig: {
        ...matchingParser,
        enabled: true,
      },
    };
  }

  parseUrlInputOptions(queryParameters) {
    const options = {};

    const allowPastEventsValue = this.getQueryValue(queryParameters, [
      "allowPastEvents",
      "allow_past_events",
      "allowPast",
    ]);
    const allowPastEvents = this.parseBoolean(allowPastEventsValue);
    if (allowPastEvents !== null) {
      options.allowPastEvents = allowPastEvents;
    }

    const alwaysBearValue = this.getQueryValue(queryParameters, [
      "alwaysBear",
      "always_bear",
    ]);
    const alwaysBear = this.parseBoolean(alwaysBearValue);
    if (alwaysBear !== null) {
      options.alwaysBear = alwaysBear;
    }

    const dryRunValue = this.getQueryValue(queryParameters, [
      "dryRun",
      "dry_run",
    ]);
    const dryRun = this.parseBoolean(dryRunValue);
    if (dryRun !== null) {
      options.dryRun = dryRun;
    }

    const daysToLookAheadValue = this.getQueryValue(queryParameters, [
      "daysToLookAhead",
      "days_to_look_ahead",
      "days",
    ]);
    if (daysToLookAheadValue !== null && daysToLookAheadValue !== undefined) {
      const parsedDays = Number(daysToLookAheadValue);
      if (Number.isFinite(parsedDays)) {
        options.daysToLookAhead = parsedDays;
      }
    }

    const keyTemplate = this.getQueryValue(queryParameters, [
      "keyTemplate",
      "key_template",
      "keyFormat",
      "key_format",
    ]);
    if (this.hasNonEmptyValue(keyTemplate)) {
      options.keyTemplate = String(keyTemplate).trim();
    }

    return options;
  }

  buildUrlInputParserConfig(urlInput) {
    const queryParameters = urlInput?.queryParameters || {};
    const options = this.parseUrlInputOptions(queryParameters);
    const alwaysBear =
      typeof options.alwaysBear === "boolean" ? options.alwaysBear : true;

    const parserConfig = {
      name: "Scriptable URL Input",
      enabled: true,
      // "auto" resolves scriptable-input:// to the scriptable-input parser via URL
      // detection (an absent parser key would pin the default ai-web parser instead)
      parser: "auto",
      urls: ["scriptable-input://event"],
      alwaysBear: alwaysBear,
      allowPastEvents: options.allowPastEvents === true,
      urlDiscoveryDepth: 0,
      maxAdditionalUrls: 0,
      input: urlInput,
    };

    if (options.keyTemplate) {
      parserConfig.keyTemplate = options.keyTemplate;
    }

    return {
      parserConfig,
      configOverrides: options,
    };
  }

  // Configuration Loading
  async loadConfiguration() {
    try {
      const fm = FileManager.iCloud();
      const scriptableDir = fm.documentsDirectory();
      const parserNameFromQuery = this.getParserNameOverrideFromQuery();
      let parserNameOverride = parserNameFromQuery;
      let urlInput = null;
      const automationOverrideFromQuery = this.getAutomationOverrideFromQuery();
      const automationOverrideFromJson =
        automationOverrideFromQuery === null
          ? this.getAutomationOverrideFromJson()
          : null;
      const automationOverride =
        automationOverrideFromQuery !== null
          ? automationOverrideFromQuery
          : automationOverrideFromJson;
      const baseRuntimeContext =
        this.runtimeContext || this.getScriptableRuntimeContext();
      const automationRun =
        typeof automationOverride === "boolean"
          ? automationOverride
          : baseRuntimeContext.type === "automated";
      this.runtimeContext = this.applyAutomationRunContext(
        baseRuntimeContext,
        automationRun,
        automationOverride,
      );

      if (!parserNameOverride) {
        urlInput = this.getUrlInputPayload();
      }

      if (!parserNameOverride && !urlInput) {
        parserNameOverride = this.getParserNameOverrideFromJson();
      }

      if (!parserNameOverride && !urlInput) {
        urlInput = this.getJsonInputPayload();
      }

      const loadConfigFile = (
        fileName,
        moduleName,
        missingMessage,
        emptyMessage,
        options = {},
      ) => {
        const configPath = fm.joinPath(scriptableDir, fileName);

        if (!fm.fileExists(configPath)) {
          if (options.optional) {
            return null;
          }
          console.error(
            `📱 Scriptable: ✗ Configuration file not found at: ${configPath}`,
          );
          // List files in directory for debugging
          try {
            const files = fm.listContents(scriptableDir);
            console.log(
              `📱 Scriptable: Files in ${scriptableDir}: ${JSON.stringify(files)}`,
            );
          } catch (listError) {
            console.log(
              `📱 Scriptable: ✗ Failed to list directory contents: ${listError.message}`,
            );
          }
          throw new Error(missingMessage);
        }

        const configText = fm.readString(configPath);

        if (!configText || configText.trim().length === 0) {
          throw new Error(emptyMessage);
        }

        // Use importModule to load the JS configuration file
        const configModule = importModule(moduleName);
        return configModule || eval(configText);
      };

      let config = loadConfigFile(
        "scraper-input.js",
        "scraper-input",
        "Configuration file not found at iCloud Drive/Scriptable/scraper-input.js",
        "Configuration file is empty",
        { optional: Boolean(urlInput) && !parserNameOverride },
      );

      if (!config && urlInput) {
        const inputSource = urlInput.source || "input";
        const label = inputSource === "url-scheme" ? "URL" : inputSource;
        console.log(
          `📱 Scriptable: Using ${label} input without scraper-input.js`,
        );
        config = {
          config: {
            dryRun: true,
            daysToLookAhead: null,
          },
          parsers: [],
        };
      }

      const cities = loadConfigFile(
        "scraper-cities.js",
        "scraper-cities",
        "City configuration file not found at iCloud Drive/Scriptable/scraper-cities.js",
        "City configuration file is empty",
      );

      config.cities = cities;

      const bars = loadConfigFile(
        "scraper-bars.js",
        "scraper-bars",
        "Bars configuration file not found at iCloud Drive/Scriptable/scraper-bars.js",
        "Bars configuration file is empty",
        { optional: true },
      );

      config.bars = bars || {};

      const promoters = loadConfigFile(
        "scraper-promoters.js",
        "scraper-promoters",
        "Promoters configuration file not found at iCloud Drive/Scriptable/scraper-promoters.js",
        "Promoters configuration file is empty",
        { optional: true },
      );

      config.promoters = promoters || [];

      if (parserNameOverride) {
        const { parserConfig } = this.buildParserNameOverrideConfig(
          parserNameOverride,
          config,
        );
        config.parsers = [parserConfig];
        console.log(
          `📱 Scriptable: Parser override detected - running "${parserConfig.name}"`,
        );
      } else if (urlInput) {
        const { parserConfig, configOverrides } =
          this.buildUrlInputParserConfig(urlInput);
        config.parsers = [parserConfig];

        if (!config.config || typeof config.config !== "object") {
          config.config = { dryRun: true, daysToLookAhead: null };
        }
        if (typeof configOverrides.dryRun === "boolean") {
          config.config.dryRun = configOverrides.dryRun;
        }
        if (Number.isFinite(configOverrides.daysToLookAhead)) {
          config.config.daysToLookAhead = configOverrides.daysToLookAhead;
        }

        const inputSource = urlInput.source || "input";
        const label = inputSource === "url-scheme" ? "URL" : inputSource;
        console.log(
          `📱 Scriptable: ${label} input detected - using scriptable input parser`,
        );
      }

      // Validate configuration structure
      if (!config.parsers || !Array.isArray(config.parsers)) {
        throw new Error("Configuration missing parsers array");
      }

      if (!config.cities || typeof config.cities !== "object") {
        throw new Error("Configuration missing cities data");
      }

      const automationFilter =
        automationRun && !parserNameOverride && !urlInput;
      config.runtime = {
        ...this.runtimeContext,
        automationRun: automationRun === true,
        automationOverride,
        automationFilter,
      };
      if (automationRun) {
        const filterLabel = automationFilter ? "enabled" : "disabled";
        console.log(
          `📱 Scriptable: Automation run detected (schedule ${filterLabel})`,
        );
      }

      if (
        !parserNameOverride &&
        !urlInput &&
        this.shouldPresentParserPicker(config)
      ) {
        // Total captured before the selection replaces the array
        const parserPickerTotal = config.parsers.length;
        const picked = await this.presentParserPicker(config);
        config.parsers = this.applyParserPickerOutcome(
          config.parsers,
          picked,
          parserPickerTotal,
        );
      }

      this.applyLogConfig(config);

      return config;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Failed to load configuration: ${error.message}`,
      );
      throw new Error(`Configuration loading failed: ${error.message}`);
    }
  }

  // Standalone bars-config loader for the calendar reviewer: same file, same
  // module name, and the same optional semantics as loadConfiguration's
  // scraper-bars.js load above (the scraper reads it into config.bars). The
  // reviewer has no scraper-input.js run, so it loads bars directly; a
  // missing/empty/broken file degrades to {} — bar matching simply finds
  // nothing.
  async loadBarsConfiguration() {
    try {
      const fm = FileManager.iCloud();
      const scriptableDir = fm.documentsDirectory();
      const configPath = fm.joinPath(scriptableDir, "scraper-bars.js");
      if (!fm.fileExists(configPath)) {
        return {};
      }
      const configText = fm.readString(configPath);
      if (!configText || configText.trim().length === 0) {
        return {};
      }
      const configModule = importModule("scraper-bars");
      return configModule || eval(configText) || {};
    } catch (error) {
      console.log(
        `📱 Scriptable: Bars configuration load failed (${error.message}) — continuing without curated bar data`,
      );
      return {};
    }
  }

  // One bars URL → parsed JSON, or null on any failure (404, offline,
  // unparseable body). Bars URLs carry their own 1-day cache TTL — read that
  // cache first, keep fetchData's global-TTL cache out of the way, and write
  // back explicitly.
  async fetchRemoteBarsJson(url, barsCacheConfig) {
    try {
      let body = null;
      const cached = await this.readCachedPage(url, barsCacheConfig);
      if (cached && typeof cached.html === "string") {
        body = cached.html;
      } else {
        const responseData = await this.fetchData(url, {
          headers: { Accept: "application/json" },
          isCacheableResponse: () => false,
        });
        if (responseData && typeof responseData.html === "string") {
          body = responseData.html;
          await this.writeCachedPage(url, responseData, barsCacheConfig);
        }
      }
      return body ? JSON.parse(body) : null;
    } catch (error) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Recurring-series detection (merge safety). Scriptable exposes NO
  // recurrence reads on CalendarEvent, so occurrences of a series are
  // individually indistinguishable from normal events — a narrow search
  // window can see exactly ONE instance of a MONTHLY series and let it
  // masquerade as a normal event. Two adapter-side layers close the hole
  // when SharedCore's own signals (notes `recurrence:` key, identifier RID
  // patterns, multi-instance UID in the candidate set) have not fired:
  //   1. Published calendar ICS: CI publishes each calendar to
  //      https://chunky.dad/data/calendars/<cityKey>.ics with RRULEs intact,
  //      and the identifier suffix after the first colon IS the ICS UID
  //      verbatim — an authoritative series lookup.
  //   2. Fallback: ONE targeted wide-window identifier probe
  //      (CalendarEvent.between over now-35d..now+70d) — ≥2 instances
  //      sharing the matched identifier means a series.
  // Both layers fail open (any error → today's behavior) and cache per run.
  // ---------------------------------------------------------------------------

  // Fetch + light-scan the published calendar ICS for one city: Map of ICS
  // UID → has-RRULE, or null on any failure (callers fall back to the
  // wide-window probe). Uses the same page-cache machinery as the remote
  // bars fetch; the published file refreshes ~2-hourly, so a ~6h TTL
  // (0.25 days) keeps repeat runs cheap. Cached per run per city.
  async getPublishedRecurringUids(cityKey) {
    try {
      const key = String(cityKey || "").trim();
      if (!key) return null;
      if (!this._publishedRecurringUidsByCity) {
        this._publishedRecurringUidsByCity = {};
      }
      if (
        Object.prototype.hasOwnProperty.call(
          this._publishedRecurringUidsByCity,
          key,
        )
      ) {
        return this._publishedRecurringUidsByCity[key];
      }
      const body = await this.fetchPublishedCalendarIcsBody(key);
      const uids = body ? SharedCore.extractRecurringUidsFromIcs(body) : null;
      this._publishedRecurringUidsByCity[key] = uids;
      return uids;
    } catch (error) {
      return null;
    }
  }

  // One published-calendar ICS body fetch, shared by the UID scan and the
  // full-record parse (page-cached, so both consumers cost one request per
  // TTL). Null on any failure.
  async fetchPublishedCalendarIcsBody(cityKey) {
    try {
      const key = String(cityKey || "").trim();
      if (!key) return null;
      const url = `https://chunky.dad/data/calendars/${encodeURIComponent(key)}.ics`;
      const icsCacheConfig = {
        enabled: this.getPageCacheConfig().enabled,
        ttlDays: 0.25,
      };
      let body = null;
      const cached = await this.readCachedPage(url, icsCacheConfig);
      if (cached && typeof cached.html === "string") {
        body = cached.html;
      } else {
        const responseData = await this.fetchData(url, {
          headers: { Accept: "text/calendar" },
          isCacheableResponse: () => false,
        });
        if (responseData && typeof responseData.html === "string") {
          body = responseData.html;
          await this.writeCachedPage(url, responseData, icsCacheConfig);
        }
      }
      return body;
    } catch (error) {
      return null;
    }
  }

  // Targeted wide-window identifier probe (fallback layer): count calendar
  // instances sharing the matched identifier across now-35d..now+70d.
  // Decision logic is pure (SharedCore.resolveSeriesProbeDecision).
  async probeSeriesByWideWindow(identifier, cityKey, title) {
    try {
      const calendarName = this.getCalendarName(cityKey || "default");
      const calendar = await this.getOrCreateCalendar(calendarName);
      const now = new Date();
      const windowStart = new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000);
      const windowEnd = new Date(now.getTime() + 70 * 24 * 60 * 60 * 1000);
      const instances = await CalendarEvent.between(windowStart, windowEnd, [
        calendar,
      ]);
      const decision = SharedCore.resolveSeriesProbeDecision(
        instances,
        identifier,
      );
      // Cache the full decision (not just the boolean) so the honest-state
      // report can say HOW MANY instances the confirmed series has without a
      // second calendar read.
      if (!this._seriesProbeDecisions) this._seriesProbeDecisions = {};
      this._seriesProbeDecisions[String(identifier).trim()] = decision;
      if (decision.isSeries) {
        console.log(
          `🔁 RECURRING: series detected via wide-window identifier probe for "${title}" (${decision.instanceCount} instances)`,
        );
      }
      return decision.isSeries;
    } catch (error) {
      // Fail open — probe errors never change merge behavior.
      return false;
    }
  }

  // Cached wide-window probe decision ({ instanceCount, isSeries }) for an
  // identifier this run, or null. Reporting-only consumer: SharedCore's
  // series-match stamp reads the instance count off it.
  getSeriesProbeDecision(identifier) {
    const key =
      identifier === null || identifier === undefined
        ? ""
        : String(identifier).trim();
    if (!key || !this._seriesProbeDecisions) return null;
    return Object.prototype.hasOwnProperty.call(this._seriesProbeDecisions, key)
      ? this._seriesProbeDecisions[key]
      : null;
  }

  // Wide-window candidate fetch for the saved-series lookup (SharedCore
  // .findSavedSeriesMatch): every calendar event in the same now-anchored
  // window the identifier probe uses. The day-window getExistingEvents
  // search can legitimately return found=0 for a series the owner ALREADY
  // saved — a monthly series whose next instance is on a different day, a
  // weekly series saved last week — so the lookup needs the whole window,
  // cached per calendar per run. Read-only; fails open to null.
  async getWideWindowCalendarEvents(event) {
    try {
      const city = (event && event.city) || "default";
      const calendarName = this.getCalendarName(city);
      if (!this._wideWindowEventsByCalendar) {
        this._wideWindowEventsByCalendar = {};
      }
      if (
        Object.prototype.hasOwnProperty.call(
          this._wideWindowEventsByCalendar,
          calendarName,
        )
      ) {
        return this._wideWindowEventsByCalendar[calendarName];
      }
      let entry = null;
      try {
        const calendar = await this.getOrCreateCalendar(calendarName);
        const now = new Date();
        const windowStart = new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000);
        const windowEnd = new Date(now.getTime() + 70 * 24 * 60 * 60 * 1000);
        const instances = await CalendarEvent.between(windowStart, windowEnd, [
          calendar,
        ]);
        entry = {
          calendarName,
          events: Array.isArray(instances) ? instances : [],
        };
        console.log(
          `📱 Scriptable: Wide-window series lookup calendar="${calendarName}" window=${windowStart.toISOString()} → ${windowEnd.toISOString()} found=${entry.events.length}`,
        );
      } catch (error) {
        // Fail open (missing calendar, EventKit error): the lookup layer
        // simply has no candidates and the published-ICS fallback runs.
        entry = null;
      }
      this._wideWindowEventsByCalendar[calendarName] = entry;
      return entry;
    } catch (error) {
      return null;
    }
  }

  // Parsed published-calendar VEVENT records for one city (fallback layer of
  // the saved-series lookup). Same fetch/cache machinery as
  // getPublishedRecurringUids — the body is page-cached, so the two helpers
  // share one network fetch per run. Null on any failure (callers fail open).
  async getPublishedCalendarRecords(cityKey) {
    try {
      const key = String(cityKey || "").trim();
      if (!key) return null;
      if (!this._publishedCalendarRecordsByCity) {
        this._publishedCalendarRecordsByCity = {};
      }
      if (
        Object.prototype.hasOwnProperty.call(
          this._publishedCalendarRecordsByCity,
          key,
        )
      ) {
        return this._publishedCalendarRecordsByCity[key];
      }
      const body = await this.fetchPublishedCalendarIcsBody(key);
      const records = body ? SharedCore.parsePublishedCalendarIcs(body) : null;
      this._publishedCalendarRecordsByCity[key] = records;
      return records;
    } catch (error) {
      return null;
    }
  }

  // SharedCore calls this (when defined) after a scraped event merge-matched
  // an existing calendar event WITHOUT any series signal firing. Decision
  // ordering: published calendar ICS first (authoritative both ways — a UID
  // present WITHOUT an RRULE is confirmed NOT a series and skips the probe),
  // then the wide-window identifier probe. Cached per identifier per run;
  // fails open.
  async probeRecurringSeries(existingEvent, scrapedEvent = null) {
    try {
      const identifier =
        existingEvent && existingEvent.identifier
          ? String(existingEvent.identifier).trim()
          : "";
      if (!identifier) return false;
      if (!this._seriesProbeCache) this._seriesProbeCache = {};
      if (
        Object.prototype.hasOwnProperty.call(this._seriesProbeCache, identifier)
      ) {
        return this._seriesProbeCache[identifier];
      }
      const title =
        (existingEvent && existingEvent.title) ||
        (scrapedEvent && scrapedEvent.title) ||
        "Unknown";
      const cityKey =
        (scrapedEvent && scrapedEvent.city) ||
        (existingEvent && existingEvent.city) ||
        "";
      let decision = null;

      // Layer 1: published calendar ICS lookup.
      const uid = SharedCore.extractIcsUidFromIdentifier(identifier);
      if (uid) {
        const publishedUids = await this.getPublishedRecurringUids(cityKey);
        if (publishedUids instanceof Map && publishedUids.has(uid)) {
          if (publishedUids.get(uid) === true) {
            console.log(
              `🔁 RECURRING: series confirmed via published calendar ICS for "${title}"`,
            );
            decision = true;
          } else {
            decision = false;
          }
        }
      }

      // Layer 2 (fallback): wide-window identifier probe.
      if (decision === null) {
        decision = await this.probeSeriesByWideWindow(
          identifier,
          cityKey,
          title,
        );
      }
      this._seriesProbeCache[identifier] = decision === true;
      return this._seriesProbeCache[identifier];
    } catch (error) {
      console.warn(
        `📱 Scriptable: Recurring series probe failed (fail open): ${error.message}`,
      );
      return false;
    }
  }

  // Bar data merged on the website is the source of truth; the phone's local
  // scraper-bars.js copy goes stale the moment a bar edit lands. Try the
  // combined file FIRST — one fetch of data/scraper-bars.json covers every
  // city (the scraper can't know its cities before parsing assigns them, and
  // per-city fetching would mean ~45 requests with many 404s on a fresh
  // day) — and fall back to the per-city files (data/bars/<city>.json) when
  // the combined fetch fails. cityKeys is the array of cities to refresh, or
  // null for "all cities". Each remote-served city is a per-city UNION with
  // the local list (mergeRemoteAndLocalCityBars: remote wins for a shared
  // bar-name key, local-only bars are appended), local-only cities are kept
  // as fallback entries (per-city fetching is impossible without a city
  // list, so a combined failure returns the local bars unchanged). Any
  // per-city failure quietly keeps the local entry. Returns
  // { bars, counts } — counts feed the review UI's
  // freshness line (remote = cities served from website data, combined or
  // per-city; local = kept from the local file; unavailable = neither).
  // The bar-name identity key — mirrors SharedCore.normalizeBarNameKey
  // (shared-core is not importable from the adapter layer): lowercase, drop
  // a leading "the ", strip non-alphanumerics.
  normalizeRemoteBarNameKey(name) {
    return String(name || "")
      .toLowerCase()
      .replace(/^\s*the\s+/, "")
      .replace(/[^a-z0-9]/g, "");
  }

  // Per-city UNION of remote and local bar lists (mirrors tools/sync-bars.js
  // mergeBars semantics; curated-data-beats-derived, fail closed): remote
  // entries win for a shared bar-name key (freshest enrichment), local-only
  // entries are appended — a bar curated in the local scraper-bars.js must
  // survive until the site deploys it (run 20260724-122902: the wholesale
  // replace discarded the locally curated "Legacy" through a 1-day cache).
  // Nameless local entries have no identity key and are skipped.
  mergeRemoteAndLocalCityBars(remoteList, localList) {
    const merged = Array.isArray(remoteList) ? remoteList.slice() : [];
    const seenKeys = new Set(
      merged
        .map((bar) => this.normalizeRemoteBarNameKey(bar && bar.name))
        .filter(Boolean),
    );
    let appended = 0;
    for (const bar of Array.isArray(localList) ? localList : []) {
      const key = this.normalizeRemoteBarNameKey(bar && bar.name);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      merged.push(bar);
      appended += 1;
    }
    return { merged, appended };
  }

  async refreshRemoteBars(cityKeys, localBars) {
    const merged = {
      ...(localBars && typeof localBars === "object" ? localBars : {}),
    };
    const counts = { remote: 0, local: 0, unavailable: 0 };
    let localOnlyMerged = 0;
    const barsCacheConfig = {
      enabled: this.getPageCacheConfig().enabled,
      ttlDays: 1,
    };
    const combinedRaw = await this.fetchRemoteBarsJson(
      "https://chunky.dad/data/scraper-bars.json",
      barsCacheConfig,
    );
    // Same staleness rule as the promoter registry: a scraper-bars.js pulled
    // to the phone AFTER the cached site copy was fetched is the fresher
    // curation for shared bar names, until the cache expires.
    const barsCachedAt = this.getCachedPageFetchedAt(
      "https://chunky.dad/data/scraper-bars.json",
      barsCacheConfig,
    );
    const localBarsModifiedAt = this.getLocalModuleModifiedAt("scraper-bars.js");
    const localBarsAreNewer = Boolean(
      barsCachedAt && localBarsModifiedAt
        && localBarsModifiedAt.getTime() > barsCachedAt.getTime(),
    );
    if (localBarsAreNewer) {
      console.log(
        `📱 Scriptable: Bars data — local scraper-bars.js is newer than the cached site copy; local entries win`,
      );
    }
    // The combined file is an object keyed by city — an array (or any other
    // shape) is not usable and falls back to the per-city path.
    const combinedBars =
      combinedRaw &&
      typeof combinedRaw === "object" &&
      !Array.isArray(combinedRaw)
        ? combinedRaw
        : null;
    if (combinedBars) {
      const keys =
        cityKeys === null
          ? Object.keys({ ...merged, ...combinedBars })
          : Array.isArray(cityKeys)
            ? cityKeys.filter(Boolean)
            : [];
      for (const cityKey of keys) {
        if (Array.isArray(combinedBars[cityKey])) {
          const union = localBarsAreNewer
            ? this.mergeRemoteAndLocalCityBars(
                merged[cityKey],
                combinedBars[cityKey],
              )
            : this.mergeRemoteAndLocalCityBars(
                combinedBars[cityKey],
                merged[cityKey],
              );
          merged[cityKey] = union.merged;
          localOnlyMerged += union.appended;
          counts.remote += 1;
        } else if (merged[cityKey]) {
          counts.local += 1;
        } else {
          counts.unavailable += 1;
        }
      }
    } else if (cityKeys === null) {
      // No combined file and no city list to fetch per city — keep the local
      // bars and let the counts say so.
      counts.local = Object.keys(merged).length;
    } else {
      const keys = Array.isArray(cityKeys) ? cityKeys.filter(Boolean) : [];
      for (const cityKey of keys) {
        const url = `https://chunky.dad/data/bars/${encodeURIComponent(cityKey)}.json`;
        const parsed = await this.fetchRemoteBarsJson(url, barsCacheConfig);
        if (Array.isArray(parsed)) {
          const union = localBarsAreNewer
            ? this.mergeRemoteAndLocalCityBars(merged[cityKey], parsed)
            : this.mergeRemoteAndLocalCityBars(parsed, merged[cityKey]);
          merged[cityKey] = union.merged;
          localOnlyMerged += union.appended;
          counts.remote += 1;
        } else if (merged[cityKey]) {
          counts.local += 1;
        } else {
          counts.unavailable += 1;
        }
      }
    }
    console.log(
      `📱 Scriptable: Bars data — ${counts.remote} cities from chunky.dad, ${counts.local} from local file, ${counts.unavailable} unavailable`,
    );
    // Additive line (the freshness line above keeps its exact shape): how
    // many locally curated bars were appended to remote-served cities.
    if (localOnlyMerged > 0) {
      console.log(
        `📱 Scriptable: Bars data — merged ${localOnlyMerged} local-only bar(s)`,
      );
    }
    return { bars: merged, counts };
  }

  // Union of the remote and local promoter registries (mirrors
  // mergeRemoteAndLocalCityBars; curated-data-beats-derived, fail closed):
  // remote entries win for a shared promoter-name key (freshest curation),
  // local-only entries are appended so a locally curated promoter survives
  // until the site deploys it. Nameless entries have no identity key and are
  // skipped.
  mergeRemoteAndLocalPromoters(remoteList, localList) {
    const merged = Array.isArray(remoteList) ? remoteList.slice() : [];
    const seenKeys = new Set(
      merged
        .map((promoter) => this.normalizeRemoteBarNameKey(promoter && promoter.name))
        .filter(Boolean),
    );
    let appended = 0;
    for (const promoter of Array.isArray(localList) ? localList : []) {
      const key = this.normalizeRemoteBarNameKey(promoter && promoter.name);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      merged.push(promoter);
      appended += 1;
    }
    return { merged, appended };
  }


  // Modification time of a file in the Scriptable Documents directory, or null.
  // Used to decide whether a freshly PULLED local registry should outrank a
  // remote copy that is being served from cache.
  getLocalModuleModifiedAt(fileName) {
    try {
      const fm = FileManager.iCloud();
      const filePath = fm.joinPath(fm.documentsDirectory(), fileName);
      if (!fm.fileExists(filePath)) return null;
      const modifiedAt = fm.modificationDate(filePath);
      return modifiedAt instanceof Date && !Number.isNaN(modifiedAt.getTime())
        ? modifiedAt
        : null;
    } catch (_) {
      return null;
    }
  }

  // When was the cached copy of `url` fetched? Null when there is no cache
  // entry (i.e. the next read will hit the network and is authoritative).
  getCachedPageFetchedAt(url, pageCacheConfig) {
    try {
      if (!pageCacheConfig || !pageCacheConfig.enabled) return null;
      const { hostDir, fileName } = this.getPageCachePathParts(url);
      const cachePath = this.fm.joinPath(
        this.fm.joinPath(this.pageStorageDir, hostDir),
        fileName,
      );
      if (!this.fm.fileExists(cachePath)) return null;
      const modifiedAt = this.fm.modificationDate(cachePath);
      return modifiedAt instanceof Date && !Number.isNaN(modifiedAt.getTime())
        ? modifiedAt
        : null;
    } catch (_) {
      return null;
    }
  }

  // Curated promoter registry merged on the website is the source of truth;
  // the phone's local scraper-promoters.js copy goes stale the moment a
  // registry edit lands. One fetch of data/promoters.json (same fetch helper
  // and 1-day TTL cache as the bars refresh); any failure — offline, 404,
  // unparseable, non-array — quietly keeps the local registry. Returns
  // { promoters, counts } for the freshness log line.
  async refreshRemotePromoters(localPromoters) {
    const local = Array.isArray(localPromoters) ? localPromoters : [];
    const promotersCacheConfig = {
      enabled: this.getPageCacheConfig().enabled,
      ttlDays: 1,
    };
    const remoteRaw = await this.fetchRemoteBarsJson(
      "https://chunky.dad/data/promoters.json",
      promotersCacheConfig,
    );
    const remote = Array.isArray(remoteRaw) ? remoteRaw : null;
    if (!remote) {
      console.log(
        `📱 Scriptable: Promoters data — 0 from chunky.dad, ${local.length} local-only`,
      );
      return { promoters: local, counts: { remote: 0, localOnly: local.length } };
    }
    // A PULLED local registry outranks a remote copy served from a stale
    // cache. The remote list is normally the freshest curation, but it is
    // cached for a day — so after pulling a registry edit to the phone, the
    // older website copy kept winning for up to 24h (Goldiloxx favicon,
    // 2026-07-30: correct in the repo, live on the site, invisible on the
    // phone). A fresh network fetch has no cache entry, so it still wins.
    const cachedAt = this.getCachedPageFetchedAt(
      "https://chunky.dad/data/promoters.json",
      promotersCacheConfig,
    );
    const localModifiedAt = this.getLocalModuleModifiedAt("scraper-promoters.js");
    const localIsNewer = Boolean(
      cachedAt && localModifiedAt && localModifiedAt.getTime() > cachedAt.getTime(),
    );
    if (localIsNewer) {
      console.log(
        `📱 Scriptable: Promoters data — local scraper-promoters.js is newer than the cached site copy; local entries win`,
      );
    }
    const union = localIsNewer
      ? this.mergeRemoteAndLocalPromoters(local, remote)
      : this.mergeRemoteAndLocalPromoters(remote, local);
    // `appended` counts whichever list lost precedence, so report it as what
    // it actually is rather than always calling it "local-only".
    const localOnly = localIsNewer
      ? Math.max(0, union.merged.length - remote.length)
      : union.appended;
    console.log(
      `📱 Scriptable: Promoters data — ${remote.length} from chunky.dad, ${localOnly} local-only`,
    );
    return {
      promoters: union.merged,
      counts: { remote: remote.length, localOnly },
    };
  }

  // Curated festival dataset: data/festivals.json served from chunky.dad is
  // the phone's source (there is no local scraper-festivals module — the
  // repo file is the Node-side source). Same fetch helper and 1-day TTL
  // cache as bars/promoters; any failure — offline, 404, unparseable —
  // quietly keeps the injected local list. Union by key so an injected
  // local-only entry survives until the site serves it, remote wins for a
  // shared key. Returns { festivals, counts } for the freshness log line.
  async refreshRemoteFestivals(localFestivals) {
    const local = Array.isArray(localFestivals) ? localFestivals : [];
    const festivalsCacheConfig = {
      enabled: this.getPageCacheConfig().enabled,
      ttlDays: 1,
    };
    const remoteRaw = await this.fetchRemoteBarsJson(
      "https://chunky.dad/data/festivals.json",
      festivalsCacheConfig,
    );
    const remote =
      remoteRaw && Array.isArray(remoteRaw.festivals)
        ? remoteRaw.festivals
        : Array.isArray(remoteRaw)
          ? remoteRaw
          : null;
    if (!remote) {
      console.log(
        `📱 Scriptable: Festivals data — 0 from chunky.dad, ${local.length} local-only`,
      );
      return { festivals: local, counts: { remote: 0, localOnly: local.length } };
    }
    const festivalIdentityKey = (entry) =>
      String((entry && (entry.key || entry.name)) || "")
        .trim()
        .toLowerCase();
    const seen = new Set(remote.map(festivalIdentityKey).filter(Boolean));
    const merged = remote.slice();
    let localOnly = 0;
    for (const entry of local) {
      const key = festivalIdentityKey(entry);
      if (key && seen.has(key)) continue;
      merged.push(entry);
      localOnly += 1;
      if (key) seen.add(key);
    }
    console.log(
      `📱 Scriptable: Festivals data — ${remote.length} from chunky.dad, ${localOnly} local-only`,
    );
    return {
      festivals: merged,
      counts: { remote: remote.length, localOnly },
    };
  }

  // Get existing events for a specific event (called by shared-core)
  async getExistingEvents(event) {
    try {
      // Determine calendar name from city
      const city = event.city || "default";
      const calendarName = this.getCalendarName(city);
      const calendar = await this.getOrCreateCalendar(calendarName);

      const coerceDate = (value) => {
        if (!value) return null;
        if (value instanceof Date) {
          return isNaN(value.getTime()) ? null : value;
        }
        const parsed = new Date(value);
        return isNaN(parsed.getTime()) ? null : parsed;
      };

      const identifierRaw =
        event && (event.identifier || event.id)
          ? String(event.identifier || event.id).trim()
          : "";
      const hasIdentifier = Boolean(identifierRaw);

      // Parse dates from formatted event
      const startDate = coerceDate(event.startDate);
      const endDate = coerceDate(event.endDate || event.startDate);
      const searchStartDate = coerceDate(event.searchStartDate);
      const searchEndDate = coerceDate(event.searchEndDate);
      const dateCandidates = hasIdentifier
        ? [searchStartDate, searchEndDate].filter(Boolean)
        : [startDate, endDate].filter(Boolean);

      if (hasIdentifier && dateCandidates.length === 0) {
        console.log(
          "📱 Scriptable: Identifier search requires searchStartDate/searchEndDate",
        );
        return [];
      }

      if (dateCandidates.length === 0) {
        return [];
      }

      const identifierLabel = identifierRaw || "(none)";
      console.log(
        `📱 Scriptable: Existing event search (hasIdentifier=${hasIdentifier}) identifier="${identifierLabel}"`,
      );
      const wildcardMatchKey =
        typeof event.matchKey === "string" ? event.matchKey : "";
      const hasWildcardMatchKey = wildcardMatchKey.includes("*");
      const relatedHint = (() => {
        if (!hasWildcardMatchKey) return "";
        const fromMatchKey = wildcardMatchKey
          .split("|")[0]
          .replace(/\*/g, "")
          .trim()
          .toLowerCase();
        if (fromMatchKey) return fromMatchKey;
        const fromTitle = String(event.title || event.name || "")
          .toLowerCase()
          .trim();
        const firstWord = fromTitle.split(/\s+/).find(Boolean) || "";
        return firstWord;
      })();

      const configuredRangeDays = Number(
        event._parserConfig?.calendarSearchRangeDays || 0,
      );
      const rangeDays =
        Number.isFinite(configuredRangeDays) && configuredRangeDays > 0
          ? configuredRangeDays
          : 2;

      const buildWindow = (date, days) => {
        const start = new Date(date);
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - days);
        const end = new Date(date);
        end.setHours(23, 59, 59, 999);
        end.setDate(end.getDate() + days);
        return { start, end };
      };

      const dedupeEventsByIdentifier = (events) => {
        const list = Array.isArray(events) ? events : [];
        if (list.length === 0) return [];
        const seen = new Set();
        const deduped = [];
        list.forEach((existingEvent) => {
          if (!existingEvent) return;
          const identifier = this.getEventIdentifier(existingEvent);
          if (identifier && seen.has(identifier)) {
            return;
          }
          if (identifier) {
            seen.add(identifier);
          }
          deduped.push(existingEvent);
        });
        return deduped;
      };

      const classifyEventsForMatching = (events) => {
        const list = Array.isArray(events) ? events : [];
        const eventMetadata = list
          .map((existingEvent) => {
            if (!existingEvent) return null;
            const identity = this.getEventOverrideIdentity(existingEvent);
            const sourceUid = this.normalizeOverrideUid(
              identity.sourceUid || this.getEventUid(existingEvent),
            );
            const startDate =
              existingEvent.startDate instanceof Date
                ? existingEvent.startDate
                : new Date(existingEvent.startDate || 0);
            const eventDateKey = this.normalizeEventDate(startDate);
            const overrideDateKey = identity.recurrenceDateKey || eventDateKey;
            return {
              event: existingEvent,
              sourceUid,
              eventDateKey,
              isOverride: Boolean(identity.overrideKey),
              overrideDateKey,
            };
          })
          .filter(Boolean);

        const overridesByUidDate = new Set();
        eventMetadata.forEach((item) => {
          if (!item.isOverride || !item.sourceUid || !item.overrideDateKey) {
            return;
          }
          overridesByUidDate.add(
            `${item.sourceUid.toLowerCase()}::${item.overrideDateKey}`,
          );
        });

        // Flatten by shadowing source events when an override exists for same uid+date.
        // Keep all unrelated occurrences so recurring series can still match non-overridden dates.
        const flattened = eventMetadata
          .filter((item) => {
            if (item.isOverride) return true;
            if (!item.sourceUid || !item.eventDateKey) return true;
            const shadowKey = `${item.sourceUid.toLowerCase()}::${item.eventDateKey}`;
            return !overridesByUidDate.has(shadowKey);
          })
          .map((item) => item.event);

        return dedupeEventsByIdentifier(flattened);
      };

      // Keep the tighter, multi-window logic scoped to identifier-based edits only.
      // For normal scraper runs, use the original single-window approach.
      if (!hasIdentifier) {
        const earliestTime = Math.min(
          ...dateCandidates.map((date) => date.getTime()),
        );
        const latestTime = Math.max(
          ...dateCandidates.map((date) => date.getTime()),
        );
        const searchStart = new Date(earliestTime);
        searchStart.setHours(0, 0, 0, 0);
        const searchEnd = new Date(latestTime);
        searchEnd.setHours(23, 59, 59, 999);
        if (Number.isFinite(configuredRangeDays) && configuredRangeDays > 0) {
          searchStart.setDate(searchStart.getDate() - configuredRangeDays);
          searchEnd.setDate(searchEnd.getDate() + configuredRangeDays);
        }
        console.log(
          `📱 Scriptable: Existing event search window: ${searchStart.toISOString()} → ${searchEnd.toISOString()}`,
        );
        const existingEvents = await CalendarEvent.between(
          searchStart,
          searchEnd,
          [calendar],
        );
        console.log(
          `📱 Scriptable: Existing events found=${existingEvents.length}`,
        );
        if (relatedHint) {
          const relatedEvents = existingEvents.filter((existing) =>
            String(existing.title || "")
              .toLowerCase()
              .includes(relatedHint),
          );
          console.log(
            `📱 Scriptable: Related existing titles for "${relatedHint}"=${relatedEvents.length}`,
          );
          relatedEvents.slice(0, 3).forEach((existing, index) => {
            const startIso =
              existing.startDate instanceof Date &&
              !isNaN(existing.startDate.getTime())
                ? existing.startDate.toISOString()
                : String(existing.startDate || "(no date)");
            console.log(
              `📱 Scriptable: Related[${index + 1}] "${existing.title || "(no title)"}" @ ${startIso}`,
            );
          });
        }
        const flattenedEvents = classifyEventsForMatching(existingEvents);
        console.log(
          `📱 Scriptable: Existing events flattened=${flattenedEvents.length} (raw=${existingEvents.length})`,
        );
        return flattenedEvents;
      }

      // Identifier edit: only use the old visible date (pre-edit).
      const primaryDates = [searchStartDate, searchEndDate].filter(Boolean);

      const windowKeys = new Set();
      const windows = [];
      primaryDates.forEach((date) => {
        const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
        if (windowKeys.has(key)) return;
        windowKeys.add(key);
        windows.push(buildWindow(date, rangeDays));
      });

      console.log(
        `📱 Scriptable: Existing event search windows=${windows.length} rangeDays=${rangeDays}`,
      );

      const allEvents = [];
      for (const w of windows) {
        console.log(
          `📱 Scriptable: Window ${w.start.toISOString()} → ${w.end.toISOString()}`,
        );
        const slice = await CalendarEvent.between(w.start, w.end, [calendar]);
        if (Array.isArray(slice) && slice.length > 0) {
          allEvents.push(...slice);
        }
      }
      console.log(`📱 Scriptable: Existing events found=${allEvents.length}`);
      if (relatedHint) {
        const relatedEvents = allEvents.filter((existing) =>
          String(existing.title || "")
            .toLowerCase()
            .includes(relatedHint),
        );
        console.log(
          `📱 Scriptable: Related existing titles for "${relatedHint}"=${relatedEvents.length}`,
        );
        relatedEvents.slice(0, 3).forEach((existing, index) => {
          const startIso =
            existing.startDate instanceof Date &&
            !isNaN(existing.startDate.getTime())
              ? existing.startDate.toISOString()
              : String(existing.startDate || "(no date)");
          console.log(
            `📱 Scriptable: Related[${index + 1}] "${existing.title || "(no title)"}" @ ${startIso}`,
          );
        });
      }
      const flattenedEvents = classifyEventsForMatching(allEvents);
      console.log(
        `📱 Scriptable: Existing events flattened=${flattenedEvents.length} (raw=${allEvents.length})`,
      );
      return flattenedEvents;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Failed to get existing events: ${error.message}`,
      );
      return [];
    }
  }

  isEventRecurring(event) {
    if (!event || typeof event !== "object") return false;
    if (typeof event.isRecurring === "boolean") {
      return event.isRecurring;
    }
    if (
      typeof event.recurrenceRule === "string" &&
      event.recurrenceRule.trim().length > 0
    ) {
      return true;
    }
    if (
      Array.isArray(event.recurrenceRules) &&
      event.recurrenceRules.length > 0
    ) {
      return true;
    }
    const notes = String(event.notes || "").toLowerCase();
    if (notes.includes("recurrence:") || notes.includes("rrule")) {
      return true;
    }
    return false;
  }

  getEventIdentifier(event) {
    if (!event || typeof event !== "object") return "";
    const uid = this.getEventUid(event);
    const startDate =
      event.startDate instanceof Date
        ? event.startDate
        : new Date(event.startDate || 0);
    const startIso =
      startDate instanceof Date && !isNaN(startDate.getTime())
        ? startDate.toISOString()
        : "";
    const title = String(event.title || "")
      .trim()
      .toLowerCase();
    return [uid, startIso, title].join("|");
  }

  normalizeOverrideUid(value) {
    return SharedCore.normalizeOverrideUid(value);
  }

  normalizeOverrideRecurrenceId(value) {
    return SharedCore.normalizeOverrideRecurrenceId(value);
  }

  normalizeEventDate(dateInput) {
    return SharedCore.normalizeEventDate(dateInput);
  }

  buildOverrideKey(overrideUid, overrideRecurrenceId) {
    return SharedCore.buildOverrideKey(overrideUid, overrideRecurrenceId);
  }

  parseScriptableIdentifier(value) {
    if (!value) return { uid: null, recurrenceDate: null };
    const raw = String(value).trim();
    if (!raw) return { uid: null, recurrenceDate: null };
    const colonIndex = raw.indexOf(":");
    const afterColon = colonIndex >= 0 ? raw.slice(colonIndex + 1) : raw;
    const ridMatch = afterColon.match(/\/RID=(\d+)/i);
    const uid = ridMatch ? afterColon.slice(0, ridMatch.index) : afterColon;
    return {
      uid: uid && uid.length > 0 ? uid : null,
      recurrenceDate: null,
    };
  }

  parseNotesIntoFields(notes) {
    return SharedEventSchema.parseNotesIntoFields(notes);
  }

  getEventUid(event) {
    if (!event || typeof event !== "object") return "";
    const fields = this.parseNotesIntoFields(event.notes || "");
    const identifierInfo = this.parseScriptableIdentifier(
      event.identifier || "",
    );
    const uid =
      identifierInfo.uid ||
      this.normalizeOverrideUid(
        fields.uid || fields.identifier || fields.id || "",
      );
    return uid || "";
  }

  getEventOverrideIdentity(event) {
    if (!event || typeof event !== "object") {
      return {
        overrideUid: "",
        overrideRecurrenceId: "",
        overrideKey: "",
        sourceUid: "",
        recurrenceDateKey: "",
      };
    }
    const fields = this.parseNotesIntoFields(event.notes || "");
    const parsedIdentifier = this.parseScriptableIdentifier(
      event.identifier || "",
    );
    const sourceUid = this.normalizeOverrideUid(
      fields.uid ||
        fields.identifier ||
        fields.id ||
        parsedIdentifier.uid ||
        "",
    );
    const overrideUid = this.normalizeOverrideUid(
      fields.overrideUid || event.overrideUid || "",
    );
    const overrideRecurrenceId = this.normalizeOverrideRecurrenceId(
      fields.overrideRecurrenceId || event.overrideRecurrenceId || "",
    );
    const recurrenceDate =
      event.startDate instanceof Date
        ? event.startDate
        : new Date(event.startDate || 0);
    const recurrenceDateKey =
      recurrenceDate instanceof Date && !isNaN(recurrenceDate.getTime())
        ? this.normalizeEventDate(recurrenceDate)
        : "";
    return {
      overrideUid,
      overrideRecurrenceId,
      overrideKey: this.buildOverrideKey(overrideUid, overrideRecurrenceId),
      sourceUid,
      recurrenceDateKey,
    };
  }

  // Execute calendar actions determined by shared-core
  async executeCalendarActions(analyzedEvents, config) {
    this.lastExecutionFailures = [];
    if (!analyzedEvents || analyzedEvents.length === 0) {
      console.log("📱 Scriptable: No events to process");
      this.lastExecutionActionCounts = {
        create: 0,
        update: 0,
        skip: 0,
        failed: 0,
        processed: 0,
        analyzed: 0,
      };
      return 0;
    }

    try {
      console.log(
        `📱 Scriptable: Executing actions for ${analyzedEvents.length} events`,
      );

      const failedEvents = [];
      const actionCounts = { merge: [], skip: [], create: [] };
      const seriesKeysWritten = new Set();
      let processedCount = 0;

      for (const event of analyzedEvents) {
        try {
          const city = event.city || "default";
          const calendarName = this.getCalendarName(city);
          const calendar = await this.getOrCreateCalendar(calendarName);

          switch (event._action) {
            case "merge": {
              const overrideUid =
                typeof event.overrideUid === "string"
                  ? event.overrideUid.trim()
                  : "";
              const overrideRecurrenceId =
                typeof event.overrideRecurrenceId === "string"
                  ? event.overrideRecurrenceId.trim()
                  : "";
              const hasOverrideUid = overrideUid.length > 0;
              const hasOverrideRecurrenceId = overrideRecurrenceId.length > 0;

              if (hasOverrideUid !== hasOverrideRecurrenceId) {
                throw new Error(
                  "Override identity requires both overrideUid and overrideRecurrenceId",
                );
              }

              if (hasOverrideUid && hasOverrideRecurrenceId) {
                const targetOverrideKey = this.buildOverrideKey(
                  overrideUid,
                  overrideRecurrenceId,
                );
                const existingKey = this.normalizeOverrideUid(
                  event._existingKey || "",
                );
                if (existingKey && existingKey !== targetOverrideKey) {
                  console.log(
                    `📱 Scriptable: Override key mismatch "${event.title}" existing=${existingKey} target=${targetOverrideKey}`,
                  );
                }
              }

              actionCounts.merge.push(event.title);
              // An all-day record reaches the analysis as a plain VIEW
              // (SharedCore.viewStoredAllDayRecord); the write goes to the
              // live EventKit record behind it.
              const targetEvent = SharedCore.getNativeCalendarRecord(event._existingEvent);
              // The write mutates the LIVE EventKit record in place, and that
              // same object is what the saved run serializes as "what the
              // calendar had". A failed save leaves the mutation standing, so
              // the run JSON then reports the post-write payload as the
              // pre-write record — run 20260828-163440 recorded the NEW title
              // and a null end for a write that never landed, which reads as
              // "it saved and then reverted". Swap in a pre-write snapshot
              // (identifier included, so every downstream lookup still works)
              // and mutate only the live object from here on.
              event._existingEvent = this.snapshotCalendarRecord(targetEvent);

              // Apply the final merged values (event object already contains final values)
              // Note: Scriptable cannot read or write the native CalendarEvent.url field,
              // so URL data is stored exclusively as "website:" in notes.
              targetEvent.title = event.title;
              // THE SWITCH BEFORE THE DATES. A saved all-day record whose
              // event now states a time must stop being all-day BEFORE the
              // times are assigned: while the switch is on, EventKit keeps
              // whole days, so the new start and end are held at this
              // device's day bounds and stay there when the switch goes off
              // afterwards. EAGLE LA MR LEATHER 2027 CONTEST (9 Jan, Los
              // Angeles) was saved at 2027-01-09T05:00:00Z — Eastern midnight,
              // the evening of 8 Jan in its own city — after the 11-13 run
              // logged "the saved event is all-day; this run found a time".
              if (targetEvent.isAllDay === true && !SharedCore.isWholeDayEvent(event)) {
                targetEvent.isAllDay = false;
                console.log(
                  `📱 Scriptable: "${event.title}" was saved all-day and now has a time — all-day switched off before its times are written`,
                );
              }
              // Same typed-setter hazard as the create path below.
              targetEvent.startDate = this.toCalendarWriteDate(event.startDate);
              // Never CLEAR a stored end: EventKit rejects an endless event
              // outright ("No end date has been set."), losing the whole write.
              // shared-core keeps the calendar end when a scrape has none, so
              // this is the boundary backstop for any other producer.
              const resolvedEndDate = this.resolveCalendarWriteEndDate(event);
              if (resolvedEndDate === null || resolvedEndDate === undefined) {
                if (targetEvent.endDate) {
                  console.log(
                    `📱 Scriptable: ⚠️ "${event.title}" merged payload carries no endDate — keeping the calendar's stored end`,
                  );
                }
              } else {
                targetEvent.endDate = resolvedEndDate;
              }
              // All-day: the day(s) rebuilt at this device's midnight and
              // the switch set — or cleared, for an event that now has a time.
              if (this.applyAllDayToCalendarEvent(targetEvent, event)) {
                console.log(
                  `📱 Scriptable: "${event.title}" written as an all-day event`,
                );
              }
              targetEvent.location = event.location;
              targetEvent.notes = event.notes;

              await targetEvent.save();
              processedCount++;
              break;
            }

            case "conflict":
              actionCounts.skip.push(event.title);
              break;

            case "new":
              // A SERIES WRITE (deck-approved, stamp _seriesWrite): one
              // recurring event, or — in "report" mode — one log line saying
              // what would be written, and nothing else.
              if (event._seriesWrite === true) {
                const seriesKey = (event._ownerReviewApproved && event._ownerReviewApproved.key) || "";
                if (seriesKey && seriesKeysWritten.has(seriesKey)) {
                  // Another row of a series this execute just wrote.
                  event._seriesWriteOutcome = "duplicate";
                  actionCounts.skip.push(event.title);
                  break;
                }
                const outcome = await this.createSeriesCalendarEvent(event, calendar, config);
                event._seriesWriteOutcome = outcome;
                if (outcome === "created") {
                  if (seriesKey) seriesKeysWritten.add(seriesKey);
                  actionCounts.create.push(event.title);
                  processedCount++;
                } else {
                  actionCounts.skip.push(event.title);
                }
                break;
              }
              actionCounts.create.push(event.title);

              await this.createCalendarEvent(event, calendar);
              processedCount++;
              break;
          }
        } catch (error) {
          failedEvents.push({ title: event.title, error: error.message });
        }
      }

      // Log smart summary of actions and results
      const totalActions = Object.values(actionCounts).reduce(
        (sum, arr) => sum + arr.length,
        0,
      );
      if (totalActions > 0) {
        const actionSummary = [];
        if (actionCounts.create.length > 0)
          actionSummary.push(`${actionCounts.create.length} created`);
        if (actionCounts.merge.length > 0)
          actionSummary.push(`${actionCounts.merge.length} merged`);
        if (actionCounts.skip.length > 0)
          actionSummary.push(`${actionCounts.skip.length} skipped`);

        console.log(
          `📱 Scriptable: ✓ Processed ${processedCount} events: ${actionSummary.join(", ")}`,
        );
      }

      // Every per-event write failure, not just the first — these are the only
      // record that a calendar write was attempted and lost, and until now they
      // lived and died inside this function. See recordCalendarWriteFailures.
      this.lastExecutionFailures = failedEvents.slice();

      if (failedEvents.length > 0) {
        console.log(
          `📱 Scriptable: ✗ Failed to process ${failedEvents.length} events: ${failedEvents.map((f) => f.title).join(", ")}`,
        );
        // Log first error for debugging
        console.log(`📱 Scriptable: First error: ${failedEvents[0].error}`);
      }

      this.lastExecutionActionCounts = {
        create: actionCounts.create.length,
        update: actionCounts.merge.length,
        skip: actionCounts.skip.length,
        failed: failedEvents.length,
        processed: processedCount,
        analyzed: analyzedEvents.length,
      };

      return processedCount;
    } catch (error) {
      this.lastExecutionActionCounts = null;
      console.log(
        `📱 Scriptable: ✗ Calendar execution error: ${error.message}`,
      );
      throw new Error(`Calendar execution failed: ${error.message}`);
    }
  }

  // Promote per-event calendar write failures into results.errors.
  //
  // executeCalendarActions catches each failed write into a local array and
  // logged only the FIRST message, so the saved run JSON reported
  // `errors: []` alongside `calendarEvents: 0` — byte-identical to a run where
  // the user never pressed Execute. That false signal is exactly what hid the
  // wall-clock stringification bug: the run said nothing was attempted when in
  // fact every write had thrown. errors[] is persisted by saveRun and rendered
  // by the results UI, so failures now survive the session.
  recordCalendarWriteFailures(results) {
    const failures = Array.isArray(this.lastExecutionFailures)
      ? this.lastExecutionFailures
      : [];
    if (!results || failures.length === 0) return 0;
    if (!Array.isArray(results.errors)) results.errors = [];
    for (const failure of failures) {
      results.errors.push(
        `Calendar write failed for "${failure?.title || "unknown event"}": ${failure?.error || "unknown error"}`,
      );
    }
    // Consumed — promoting twice (success path, then the outer catch) must not
    // duplicate the entries.
    this.lastExecutionFailures = [];
    return failures.length;
  }

  // The endDate this adapter is willing to WRITE for an event.
  //
  // An INVERTED span (endDate strictly before startDate) is never written:
  // EventKit refuses to save it, the rejection lands in the caller's catch as
  // a "failed" event, and a real night is silently lost. Such an end is a
  // normalization artifact, not data (SharedCore.hasDegenerateEnd has said so
  // on the merge paths since those rules were written — the create path just
  // never consulted it), so it is discarded and the start is written instead.
  //
  // A ZERO-LENGTH span (endDate === startDate) is written through UNCHANGED,
  // deliberately. EKEvent has no way to represent "no end stated" — an end
  // date is mandatory — so `end === start` IS that statement on this platform,
  // and 48 of the 134 events analyzed on 2026-08-02 are exactly that case
  // (Eagle LA flyers reading "BAR OPENS 2PM" / "9PM EVERY SUNDAY" with no
  // closing time anywhere on the page). Inventing a duration would fabricate
  // data and dropping the event would lose a real night; both shapes are
  // instead surfaced report-only by SharedCore.getEventSanityFlags as
  // `end-not-after-start`.
  // A plain, pre-write copy of a live EventKit record, for the analyzed
  // event's `_existingEvent` slot. Carries exactly the fields the results UI,
  // the merge comparison and the saved-run serializer read off it —
  // `identifier` included, so series lookups and override-key checks keep
  // working — and nothing that the calendar write is about to mutate.
  snapshotCalendarRecord(record) {
    if (!record || typeof record !== "object") return record;
    return {
      title: record.title,
      identifier: record.identifier,
      startDate: record.startDate,
      endDate: record.endDate,
      location: record.location,
      notes: record.notes,
      url: record.url,
      ...this.describeStoredAllDay(record),
    };
  }

  // A calendar record's all-day state, as plain data: the switch itself and
  // the days it covers, read with THIS device's clock — EventKit hands an
  // all-day event back as the device's own midnight, so these are the days
  // the calendar shows. Empty for a timed record.
  describeStoredAllDay(record) {
    if (!record || record.isAllDay !== true) return {};
    // Days already read off the live record (an all-day view) are kept: the
    // view's own instants are the event's midnight, not this device's.
    if (typeof record.allDayStartDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(record.allDayStartDay)) {
      return {
        isAllDay: true,
        allDayStartDay: record.allDayStartDay,
        allDayEndDay:
          typeof record.allDayEndDay === "string" && record.allDayEndDay >= record.allDayStartDay
            ? record.allDayEndDay
            : record.allDayStartDay,
      };
    }
    const day = (value) => {
      const ms = SharedCore.toEpochMillis(value);
      if (ms === null) return "";
      const date = new Date(ms);
      const pad = (n) => String(n).padStart(2, "0");
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    };
    const startMs = SharedCore.toEpochMillis(record.startDate);
    let endMs = SharedCore.toEpochMillis(record.endDate);
    if (startMs === null) return { isAllDay: true };
    if (endMs === null || endMs < startMs) endMs = startMs;
    // An end exactly on a later local midnight is the exclusive end of the
    // day before.
    const end = new Date(endMs);
    if (endMs > startMs && end.getHours() === 0 && end.getMinutes() === 0 && end.getSeconds() === 0) endMs -= 1000;
    const startDay = day(startMs);
    const endDay = day(endMs);
    return { isAllDay: true, allDayStartDay: startDay, allDayEndDay: endDay >= startDay ? endDay : startDay };
  }

  // ALL-DAY ON THE CALENDAR. The event says it is a whole day — a real
  // all-day event (`allDay: true`) or an ordinary one whose time is not
  // known (`timeUnknown: true`), both derived from its dates by
  // SharedCore.applyAllDayConvention; the calendar has one switch for both,
  // the notes say which — and names its days in ITS OWN zone. EventKit stores an all-day event against the
  // DEVICE's day, so handing it the event's instants would put a London or
  // Tokyo day on the evening before (or a Los Angeles day correctly only by
  // luck) on a phone kept on Eastern time. The days are therefore read in
  // the event's zone and rebuilt at this device's own midnight, first day
  // 00:00:00 through last day 23:59:59, with the all-day switch on.
  //
  // Fails closed: with no zone, or dates that are not the all-day shape in
  // it, nothing is rebuilt and the record is written as the timed span the
  // event carries — logged, never guessed. Returns true when the record was
  // written as all-day.
  applyAllDayToCalendarEvent(target, event) {
    if (!target || !event) return false;
    // Both kinds of whole-day event — a real all-day one (`allDay`) and one
    // whose time is not known (`timeUnknown`) — are all-day on the calendar.
    const flagged = SharedCore.isWholeDayEvent(event);
    if (!flagged) {
      // A saved all-day record whose event now states a time is a timed
      // event: the switch goes off with the dates that replaced it.
      if (target.isAllDay === true) target.isAllDay = false;
      return false;
    }
    let timezone =
      typeof event.timezone === "string" && event.timezone.trim()
        ? event.timezone.trim()
        : "";
    if (!timezone) {
      try {
        timezone = this.getTimezoneForCity(event.city);
      } catch (_) {
        timezone = "";
      }
    }
    const days = timezone
      ? SharedCore.allDayDaysInZone(event.startDate, event.endDate, timezone)
      : null;
    if (!days) {
      console.log(
        `📱 Scriptable: ⚠️ "${event.title || "event"}" is marked as a whole-day event but its dates are not a whole day in ${timezone || "any known zone"} — written as the timed span it carries`,
      );
      if (target.isAllDay === true) target.isAllDay = false;
      return false;
    }
    const at = (dayKey, hours, minutes, seconds) => {
      const [year, month, day] = dayKey.split("-").map(Number);
      return new Date(year, month - 1, day, hours, minutes, seconds);
    };
    target.startDate = at(days.startDay, 0, 0, 0);
    target.endDate = at(days.endDay, 23, 59, 59);
    target.isAllDay = true;
    return true;
  }

  resolveCalendarWriteEndDate(event) {
    // Coerced, never `instanceof` — Scriptable hands every module its own Date
    // constructor, so a Date built in shared-core fails `instanceof Date` here.
    const startMs = SharedCore.toEpochMillis(event && event.startDate);
    const endMs = SharedCore.toEpochMillis(event && event.endDate);
    if (startMs !== null && endMs !== null && endMs < startMs) {
      console.log(
        `📱 Scriptable: ⚠️ "${event?.title || "event"}" endDate is before startDate — refusing to write an inverted span, writing the start instead`,
      );
      return this.toCalendarWriteDate(event.startDate);
    }
    // This method already knew the coercion hazard but still RETURNED the raw
    // value, so an ISO string walked straight into the typed EventKit setter.
    return this.toCalendarWriteDate(event.endDate);
  }

  // Last gate before a value reaches a typed EventKit setter.
  //
  // `CalendarEvent.startDate`/`.endDate` are native, typed properties: handing
  // them a string throws "Expected value of type Date but got value of type
  // string", the throw lands in executeCalendarActions' per-event catch, and
  // the night is silently lost (Dallas Eagle, 2026-08-02 — 1 good event, 0
  // written). Upstream is fixed (SharedCore.resolveWallClockDates no longer
  // stringifies cross-realm Dates), but the boundary must not depend on that:
  // every producer feeding this adapter is a different importModule realm.
  //
  // Real Dates pass through by IDENTITY — including cross-realm ones, which
  // the native bridge accepts because it reads the [[DateValue]] slot, not a
  // realm-local constructor. Only non-Dates are rebuilt, and anything
  // unparseable (or absent) is returned untouched so this stays fail-open and
  // never invents an instant.
  toCalendarWriteDate(value) {
    if (SharedCore.isDateLike(value)) return value;
    const ms = SharedCore.toEpochMillis(value);
    return ms === null ? value : new Date(ms);
  }

  // Helper method to create and save a calendar event
  // SERIES WRITE MODE: config.seriesWrites (global, like geocodeVerification)
  // — "report" (default): say what would be written, write nothing;
  // "enforce": write the recurring event; anything else: off. Read off the
  // run's config envelope (results.config.config on a saved run, or the
  // config itself).
  getSeriesWriteMode(config) {
    const candidates = [config && config.config, config];
    for (const candidate of candidates) {
      const raw = candidate && candidate.seriesWrites;
      const mode = typeof raw === "string" ? raw : raw && typeof raw.mode === "string" ? raw.mode : "";
      if (mode) return mode.trim().toLowerCase();
    }
    return "report";
  }

  // ONE RECURRING EVENT for a deck-approved series (owner, 2026-10-01,
  // after the phone's own probe: `addRecurrenceRule` + `save()` wrote a
  // weekly series and read its nights back). The rule is the one the page
  // stated (event.recurrenceRule, mirrored by SharedCore
  // .describeSeriesRuleSupport); it also rides in the notes as
  // `recurrence:` so no later run needs to read it back from EventKit —
  // Scriptable cannot. Fails closed: no rule the phone can express, no
  // calendar, or a save that yields no occurrence → nothing written, said
  // out loud. Never edits an existing series, never detaches a night.
  // Returns "created", "reported" or "withheld".
  async createSeriesCalendarEvent(event, calendar, config) {
    const rrule = String(event.recurrenceRule || event.recurrence || "").trim().toUpperCase();
    const title = event.title || "Unknown";
    const mode = this.getSeriesWriteMode(config);
    // Defence in depth: the gate already requires the deck's approval; so
    // does this, whoever calls it.
    if (!event._ownerReviewApproved) {
      console.log(`📱 Scriptable: 🔁 SERIES: "${title}" carries no owner approval — nothing written`);
      return "withheld";
    }
    const rule = rrule ? this.buildRecurrenceRule(rrule) : null;
    if (!rule) {
      console.log(`📱 Scriptable: 🔁 SERIES: "${title}" — rule "${rrule || "(none)"}" is not one the phone can write; nothing written`);
      return "withheld";
    }
    // The series' own zone: without it EventKit would float the nights
    // in whatever zone the phone is in.
    const core = this.getIdentityCore();
    const timezone = event.timezone || (core && typeof core.getCityTimezone === "function" ? core.getCityTimezone(event.city) : "") || "";
    if (!timezone) {
      console.log(`📱 Scriptable: 🔁 SERIES: "${title}" has no time zone — nothing written`);
      return "withheld";
    }
    const words = SharedCore.describeSeriesRuleInWords ? SharedCore.describeSeriesRuleInWords(rrule) : rrule;
    if (mode !== "enforce") {
      console.log(`📱 Scriptable: 🔁 SERIES (${mode}): would create "${title}" in ${calendar.title} — ${words} (${rrule}) from ${this.toCalendarWriteDate(event.startDate).toString()} ${timezone}; seriesWrites is "${mode}", so nothing is written — the series waits on the deck under "Series waiting to be saved" until its file is added to the calendar`);
      return "reported";
    }
    // Asked once more, uncached, right before the write: the calendar as
    // it is now, not as the run's lookup cached it.
    try {
      const startMs = this.toCalendarWriteDate(event.startDate).getTime();
      const nearby = await CalendarEvent.between(new Date(startMs - 35 * 86400000), new Date(startMs + 70 * 86400000), [calendar]);
      const saved = core && typeof core.matchesSavedSeriesIdentity === "function"
        ? nearby.find((candidate) => candidate && core.matchesSavedSeriesIdentity(event, candidate))
        : null;
      if (saved) {
        console.log(`📱 Scriptable: 🔁 SERIES: "${title}" — the calendar already holds "${saved.title}" on ${saved.startDate instanceof Date ? saved.startDate.toDateString() : saved.startDate}; nothing written`);
        return "withheld";
      }
    } catch (error) {
      console.log(`📱 Scriptable: 🔁 SERIES: "${title}" — could not read the calendar before writing (${error.message}); nothing written`);
      return "withheld";
    }
    const calendarEvent = new CalendarEvent();
    calendarEvent.title = title;
    calendarEvent.startDate = this.toCalendarWriteDate(event.startDate);
    calendarEvent.endDate = this.resolveCalendarWriteEndDate(event);
    calendarEvent.timeZone = timezone;
    calendarEvent.location = event.location;
    // The rule in the notes, whatever the notes carried: the doctrine's key.
    const notes = String(event.notes || "");
    calendarEvent.notes = /^recurrence:/m.test(notes) ? notes : `${notes ? `${notes}\n` : ""}recurrence: ${rrule}`;
    calendarEvent.calendar = calendar;
    calendarEvent.addRecurrenceRule(rule);
    await calendarEvent.save();
    // Read the nights back the way every later run will: the series is
    // real when its occurrences answer.
    let nights = 0;
    try {
      const from = new Date(calendarEvent.startDate.getTime() - 60000);
      const to = new Date(from.getTime() + 120 * 86400000);
      const seen = await CalendarEvent.between(from, to, [calendar]);
      nights = seen.filter((occurrence) => occurrence.identifier === calendarEvent.identifier).length;
    } catch (error) {
      console.log(`📱 Scriptable: 🔁 SERIES: could not read "${title}" back (${error.message})`);
    }
    console.log(`📱 Scriptable: 🔁 SERIES: created "${title}" in ${calendar.title} — ${words} (${rrule}); ${nights} occurrence(s) read back in the next 120 days; identifier ${calendarEvent.identifier}`);
    if (nights === 0) {
      console.log(`📱 Scriptable: ⚠️ SERIES: "${title}" saved but no occurrence answered — check the calendar by hand`);
    }
    return "created";
  }

  // RRULE → Scriptable RecurrenceRule, for exactly the shapes
  // SharedCore.describeSeriesRuleSupport allows; null for anything else.
  // Scriptable weekdays: 1 = Sunday … 7 = Saturday.
  buildRecurrenceRule(rrule) {
    const parts = SharedCore.parseRruleParts(rrule);
    const support = SharedCore.describeSeriesRuleSupport ? SharedCore.describeSeriesRuleSupport(rrule) : { supported: Boolean(parts) };
    if (!parts || !support.supported || typeof RecurrenceRule === "undefined") return null;
    const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
    const count = parts.COUNT ? Number(parts.COUNT) : null;
    const until = parts.UNTIL ? this.parseRruleUntil(parts.UNTIL) : null;
    if (parts.UNTIL && !until) return null;
    const weekday = { SU: 1, MO: 2, TU: 3, WE: 4, TH: 5, FR: 6, SA: 7 };
    const simple = (base) => {
      if (count) return RecurrenceRule[`${base}OccurrenceCount`](interval, count);
      if (until) return RecurrenceRule[`${base}EndDate`](interval, until);
      return RecurrenceRule[base](interval);
    };
    const complex = (base, days, monthDays, positions) => {
      if (base === "complexWeekly") {
        if (count) return RecurrenceRule.complexWeeklyOccurrenceCount(interval, days, positions, count);
        if (until) return RecurrenceRule.complexWeeklyEndDate(interval, days, positions, until);
        return RecurrenceRule.complexWeekly(interval, days, positions);
      }
      if (count) return RecurrenceRule.complexMonthlyOccurrenceCount(interval, days, monthDays, positions, count);
      if (until) return RecurrenceRule.complexMonthlyEndDate(interval, days, monthDays, positions, until);
      return RecurrenceRule.complexMonthly(interval, days, monthDays, positions);
    };
    try {
      if (parts.FREQ === "DAILY") return simple("daily");
      if (parts.FREQ === "WEEKLY") {
        const days = parts.BYDAY ? parts.BYDAY.split(",").map((day) => weekday[day]).filter(Boolean) : [];
        return days.length ? complex("complexWeekly", days, [], []) : simple("weekly");
      }
      if (parts.FREQ === "MONTHLY") {
        const match = parts.BYDAY ? parts.BYDAY.match(/^(-?[1-5])(SU|MO|TU|WE|TH|FR|SA)$/) : null;
        if (match) return complex("complexMonthly", [weekday[match[2]]], [], [Number(match[1])]);
        if (parts.BYMONTHDAY) return complex("complexMonthly", [], [Number(parts.BYMONTHDAY)], []);
        return simple("monthly");
      }
    } catch (error) {
      console.log(`📱 Scriptable: 🔁 SERIES: RecurrenceRule for "${rrule}" failed (${error.message})`);
      return null;
    }
    return null;
  }

  parseRruleUntil(value) {
    const match = String(value || "").match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!match) return null;
    const date = match[7] || !match[4]
      ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] || 23), Number(match[5] || 59), Number(match[6] || 59)))
      : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] || 0));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  async createCalendarEvent(event, calendar) {
    const calendarEvent = new CalendarEvent();
    calendarEvent.title = event.title;
    // Coerced at the boundary: these setters are typed and throw on a string.
    calendarEvent.startDate = this.toCalendarWriteDate(event.startDate);
    calendarEvent.endDate = this.resolveCalendarWriteEndDate(event);
    calendarEvent.location = event.location;
    calendarEvent.notes = event.notes;
    // Note: Scriptable cannot read or write CalendarEvent.url — URL is stored as "website:" in notes.
    calendarEvent.calendar = calendar;

    // An event that says it is all-day is written by its days (see
    // applyAllDayToCalendarEvent). The older shape test stays for records
    // that carry no flag: a span that is a whole day on THIS device's clock.
    const isAllDay =
      this.applyAllDayToCalendarEvent(calendarEvent, event) ||
      this.isAllDayEvent(event);
    if (isAllDay) {
      calendarEvent.isAllDay = true;
    }

    await calendarEvent.save();
    const allDayNote = isAllDay ? " (all-day)" : "";
    console.log(
      `📱 Scriptable: Created event "${event.title}" in ${calendar.title}${allDayNote}`,
    );
    return calendarEvent;
  }

  // Is this calendar title one of the CITY calendars in the configured city
  // list? The phone holds 49 calendars — city calendars, personal ones, and
  // curated datasets that are somebody else's database: "chunky-dad-festivals"
  // is the source data/festivals.json is generated from
  // (tools/process-festivals.js), and in August 2026 its "Bear Week
  // Provincetown" and "Bear Pride Chicago" umbrellas came back carrying the
  // scraper's own notes shape (`bar: Venue TBA / timezone / uid / favicon`),
  // timed at 21:00 in place of their all-day ranges. Whatever wrote them, no
  // scraper write may ever reach a calendar that is not a configured city
  // calendar, so the answer is derived from the cities config and nothing else
  // — never a name pattern, never a prefix.
  isConfiguredCityCalendar(calendarName) {
    const name = String(calendarName || "").trim();
    if (!name) return false;
    const cities =
      this.cities && typeof this.cities === "object" ? this.cities : {};
    // A config that names no calendars at all is not describing calendar
    // targets — unscoped, exactly as SharedCore.citiesConfigNamesCalendars says.
    if (!SharedCore.citiesConfigNamesCalendars(cities)) return true;
    return Object.values(cities).some(
      (cityConfig) => cityConfig && cityConfig.calendar === name,
    );
  }

  async getOrCreateCalendar(calendarName) {
    try {
      // Fail closed BEFORE the lookup: a target that is not a configured city
      // calendar is refused loudly, so a curated dataset calendar can never be
      // resolved into a write target even if one somehow got named.
      if (!this.isConfiguredCityCalendar(calendarName)) {
        const errorMsg = `Calendar "${calendarName}" is not a configured city calendar — the scraper only ever reads and writes the city calendars named in the cities config, never a curated dataset calendar (chunky-dad-festivals) or any other calendar on this phone.`;
        console.log(`📱 Scriptable: ✗ ${errorMsg}`);
        throw new Error(errorMsg);
      }
      // Try to find existing calendar
      const calendars = await Calendar.forEvents();
      let calendar = calendars.find((cal) => cal.title === calendarName);

      if (!calendar) {
        // NEVER create new calendars - throw error instead
        const errorMsg = `Calendar "${calendarName}" does not exist. Please create it manually first.`;
        console.log(`📱 Scriptable: ✗ ${errorMsg}`);
        throw new Error(errorMsg);
      }

      return calendar;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Failed to get calendar "${calendarName}": ${error.message}`,
      );
      throw error;
    }
  }

  // ==========================================================================
  // CALENDAR REVIEWER - calendar enumeration, plain-event mapping, fix
  // application, and the interactive findings UI. Nothing here writes to a
  // calendar except applyReviewFinding, and that only runs from the UI's
  // Apply buttons (see presentReviewResults).
  // ==========================================================================

  // Candidate calendars for review: explicit titles when configured,
  // otherwise every writable calendar whose title starts with "chunky-dad".
  async getReviewCalendars(configuredTitles = []) {
    const wanted = (Array.isArray(configuredTitles) ? configuredTitles : [])
      .map((title) => String(title || "").trim())
      .filter((title) => title.length > 0);
    const calendars = await Calendar.forEvents();
    const selected = (Array.isArray(calendars) ? calendars : []).filter(
      (calendar) => {
        const title = String(calendar?.title || "");
        if (wanted.length > 0) return wanted.includes(title);
        return (
          title.startsWith("chunky-dad") &&
          calendar.allowsContentModifications !== false
        );
      },
    );
    console.log(
      `🔎 REVIEW: Reviewing ${selected.length} calendar(s): ${selected.map((calendar) => calendar.title).join(", ") || "(none)"}`,
    );
    return selected;
  }

  // Fetch events over the review window and map them to the plain objects the
  // review core consumes. The live CalendarEvent objects are kept in
  // reviewEventIndex (by finding id) so applyReviewFinding can save them.
  async getReviewCalendarEvents(calendars, windowConfig = {}) {
    const coerceDays = (value, fallback) => {
      const days = Number(value);
      return Number.isFinite(days) && days >= 0 ? days : fallback;
    };
    const lookbackDays = coerceDays(windowConfig.lookbackDays, 365);
    const lookaheadDays = coerceDays(windowConfig.lookaheadDays, 365);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - lookbackDays);
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    end.setDate(end.getDate() + lookaheadDays);

    this.reviewEventIndex = {};
    const events = [];
    for (const calendar of Array.isArray(calendars) ? calendars : []) {
      const slice = await CalendarEvent.between(start, end, [calendar]);
      let mapped = 0;
      for (const item of Array.isArray(slice) ? slice : []) {
        if (!item) continue;
        const startIso =
          item.startDate instanceof Date && !isNaN(item.startDate.getTime())
            ? item.startDate.toISOString()
            : String(item.startDate || "");
        const id = String(
          item.identifier || `${calendar.title}|${item.title || ""}|${startIso}`,
        );
        // Recurring series surface one occurrence per identifier — reviewing
        // the same series once is enough (the fix saves through that object).
        if (this.reviewEventIndex[id]) continue;
        this.reviewEventIndex[id] = item;
        const fields = this.parseNotesIntoFields(item.notes || "");
        events.push({
          id,
          calendarTitle: calendar.title,
          title: item.title || "",
          startDate: item.startDate || null,
          location: typeof item.location === "string" ? item.location : "",
          address: typeof fields.address === "string" ? fields.address : "",
          bar: typeof fields.bar === "string" ? fields.bar : "",
          description:
            typeof fields.description === "string" ? fields.description : "",
        });
        mapped += 1;
      }
      console.log(
        `🔎 REVIEW: ${calendar.title} — fetched ${mapped} event(s) (${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)})`,
      );
    }
    return events;
  }

  // Replace or append a single `key: value` line in a notes blob without
  // reformatting the rest — manually created events can carry free text that
  // a full parse → format round-trip would drop.
  upsertNotesField(notes, fieldName, value) {
    const canonicalTarget = SharedEventSchema.canonicalizeEventKey(fieldName, {
      context: "notes",
    });
    const valueString = String(value);
    const formattedLine = `${fieldName}: ${
      SharedEventSchema.isUrlLikeField(fieldName, valueString)
        ? valueString
        : SharedEventSchema.escapeText(valueString)
    }`;
    const keyForLine = (line) => {
      const colonIndex = SharedEventSchema.findUnescaped(line, ":");
      if (colonIndex <= 0) return null;
      const key = SharedEventSchema.unescapeText(
        line.substring(0, colonIndex).trim(),
      );
      if (!key || !SharedEventSchema.isValidMetadataKey(key)) return null;
      return SharedEventSchema.canonicalizeEventKey(key, { context: "notes" });
    };
    const lines = String(notes || "").split("\n");
    const result = [];
    let replaced = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (!replaced && keyForLine(lines[i]) === canonicalTarget) {
        result.push(formattedLine);
        replaced = true;
        // Swallow continuation lines that belonged to the replaced value
        while (
          i + 1 < lines.length &&
          lines[i + 1].trim() &&
          keyForLine(lines[i + 1]) === null
        ) {
          i += 1;
        }
        continue;
      }
      result.push(lines[i]);
    }
    if (!replaced) {
      if (result.length === 1 && result[0].trim() === "") result.pop();
      result.push(formattedLine);
    }
    return result.join("\n");
  }

  // Apply one finding: mutate ONLY the fields in `proposed` on the matching
  // CalendarEvent (location string, or the address line inside notes), then
  // save. Returns { success, appliedFields?, message? }.
  async applyReviewFinding(finding) {
    try {
      const id = finding && finding.id ? String(finding.id) : "";
      const target =
        id && this.reviewEventIndex ? this.reviewEventIndex[id] : null;
      if (!target) {
        return { success: false, message: "calendar event not found" };
      }
      const proposed =
        finding.proposed && typeof finding.proposed === "object"
          ? finding.proposed
          : {};
      const appliedFields = [];
      // Provenance for applied fixes: the reviewer knows each finding's origin
      // (finding.source === 'bar-data' → curated; otherwise the geocode verdict
      // for a pin, or a reverse-geocoded address). Stamp the source ONLY for a
      // field this finding actually wrote.
      const isBarData = finding && finding.source === "bar-data";
      if (
        typeof proposed.location === "string" &&
        proposed.location.trim().length > 0
      ) {
        target.location = proposed.location.trim();
        appliedFields.push("location");
        const pinSource = isBarData
          ? "curated"
          : finding && finding.grade === "exact" && finding.crossCheck !== "fail"
            ? "geocoded-exact"
            : "geocoded-approx";
        target.notes = this.upsertNotesField(
          target.notes || "",
          "pinSource",
          pinSource,
        );
      }
      if (
        typeof proposed.address === "string" &&
        proposed.address.trim().length > 0
      ) {
        target.notes = this.upsertNotesField(
          target.notes || "",
          "address",
          proposed.address.trim(),
        );
        // Curated bar address vs a reverse-geocoded (inferred) one.
        target.notes = this.upsertNotesField(
          target.notes || "",
          "addressSource",
          isBarData ? "curated" : "inferred",
        );
        appliedFields.push("address");
      }
      if (appliedFields.length === 0) {
        return { success: false, message: "no proposed changes" };
      }
      await target.save();
      console.log(
        `🔎 REVIEW: Applied ${appliedFields.join(" + ")} to "${finding.eventTitle}" in ${finding.calendarTitle}`,
      );
      return { success: true, appliedFields };
    } catch (error) {
      console.log(
        `🔎 REVIEW: ✗ Failed to apply finding for "${finding?.eventTitle}": ${error.message}`,
      );
      return { success: false, message: error.message };
    }
  }

  // Resolve a UI action payload to the findings it targets. Only findings
  // with an unapplied proposal are actionable.
  selectReviewFindingsForAction(payload, findings) {
    const all = Array.isArray(findings) ? findings : [];
    const actionable = (finding) =>
      finding &&
      finding.proposed &&
      Object.keys(finding.proposed).length > 0 &&
      !finding._applied &&
      !finding._applyFailed;
    if (payload && payload.action === "apply") {
      const finding = all.find(
        (candidate) => candidate && String(candidate.id) === String(payload.id),
      );
      return finding && actionable(finding) ? [finding] : [];
    }
    if (payload && payload.action === "apply-bulk") {
      if (payload.mode === "missing-only") {
        return all.filter(
          (finding) =>
            actionable(finding) &&
            (finding.status === "missing-pin" ||
              finding.status === "missing-address"),
        );
      }
      return all.filter(actionable);
    }
    return [];
  }

  formatReviewDate(value) {
    const date = value instanceof Date ? value : new Date(value || NaN);
    return isNaN(date.getTime()) ? "" : date.toDateString();
  }

  // Coordinate pin block: coords + Apple Maps link + a collapsed OpenStreetMap
  // embed whose iframe src is only assigned on first expand (keeps the page
  // light; the OSM iframe is the page's only remote resource).
  buildReviewPinHtml(pinString, eventTitle) {
    const parts = String(pinString || "")
      .split(",")
      .map((part) => part.trim());
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    if (parts.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return "";
    }
    const appleUrl = `https://maps.apple.com/?ll=${lat},${lon}&q=${encodeURIComponent(String(eventTitle || "Event"))}`;
    const boxDegrees = 0.004; // ~400m viewport around the pin
    const embedUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${lon - boxDegrees},${lat - boxDegrees},${lon + boxDegrees},${lat + boxDegrees}&layer=mapnik&marker=${lat},${lon}`;
    return `
                <div class="pin-block">
                    <span class="pin-coords">📍 ${this.escapeHtml(`${lat}, ${lon}`)}</span>
                    <a class="pin-link" href="${this.escapeHtml(appleUrl)}"> ${this.textLinkLabelHtml("Apple Maps")}</a>
                    <details class="map-details" ontoggle="loadMapFrame(this)">
                        <summary>🗺️ Map preview</summary>
                        <iframe class="osm-frame" data-src="${this.escapeHtml(embedUrl)}"></iframe>
                    </details>
                </div>`;
  }

  buildReviewFindingCard(finding, statusMeta) {
    const meta = statusMeta[finding.status] || { icon: "❓", label: finding.status };
    const current = finding.current || {};
    const proposed = finding.proposed || {};
    const hasProposal = Object.keys(proposed).length > 0;
    const dateLabel = this.formatReviewDate(finding.startDate);
    const distanceBadge =
      typeof finding.distanceKm === "number" && finding.status === "pin-moved"
        ? `<span class="distance-badge">↔️ ${finding.distanceKm.toFixed(1)} km</span>`
        : "";

    const sideHtml = (label, values, extraClass) => {
      const rows = [];
      if (values.address) {
        rows.push(
          `<div class="review-field">🏠 ${this.escapeHtml(values.address)}</div>`,
        );
      }
      if (values.location) {
        rows.push(this.buildReviewPinHtml(values.location, finding.eventTitle));
      }
      if (rows.length === 0) return "";
      return `
                <div class="review-side ${extraClass}">
                    <div class="review-side-label">${label}</div>
                    ${rows.join("\n")}
                </div>`;
    };
    const currentSide = sideHtml("Current", current, "current");
    const proposedSide = hasProposal
      ? sideHtml("Proposed", proposed, "proposed")
      : "";

    return `
            <div class="event-card review-card" data-finding-id="${this.escapeHtml(String(finding.id))}" data-status="${this.escapeHtml(finding.status)}">
                <div class="review-chip-row">
                    <span class="status-chip status-${this.escapeHtml(finding.status)}">${meta.icon} ${this.escapeHtml(meta.label)}</span>
                    ${distanceBadge}
                </div>
                <div class="event-title">${this.escapeHtml(finding.eventTitle)}</div>
                ${dateLabel ? `<div class="review-meta">📅 ${this.escapeHtml(dateLabel)}</div>` : ""}
                ${finding.detail ? `<div class="review-detail">${this.escapeHtml(finding.detail)}</div>` : ""}
                ${currentSide || proposedSide ? `<div class="review-compare">${currentSide}${proposedSide}</div>` : ""}
                ${hasProposal ? `<div class="review-actions"><button class="apply-btn" onclick="applyFinding(this)">✅ Apply</button></div>` : ""}
            </div>`;
  }

  // Rich HTML for the reviewer findings UI. Same visual language as
  // generateRichHTML (colors, cards, chips, dark mode) but fully
  // self-contained: no external fonts/scripts — the OSM embed iframes are
  // the only remote resources, and they load on first expand.
  generateReviewHTML(findings, options = {}) {
    const list = Array.isArray(findings) ? findings : [];
    const isDarkMode =
      typeof Device !== "undefined" && Device.isUsingDarkAppearance();
    const summary = SharedCore.summarizeReviewFindings(list);
    const statusMeta = {
      ok: { icon: "✅", label: "Looks right" },
      "pin-moved": { icon: "📍", label: "Pin moved" },
      "missing-pin": { icon: "➕", label: "Missing pin" },
      "missing-address": { icon: "🏠", label: "Missing address" },
      unverified: { icon: "⚠️", label: "Unverified" },
      unpinnable: { icon: "🚫", label: "Won't geocode" },
      "no-data": { icon: "❓", label: "No location data" },
    };
    const statusOrder = [
      "pin-moved",
      "missing-pin",
      "missing-address",
      "unverified",
      "unpinnable",
      "no-data",
      "ok",
    ];

    // Group findings per calendar, preserving input order
    const byCalendar = new Map();
    list.forEach((finding) => {
      if (!finding) return;
      const key = finding.calendarTitle || "(unknown calendar)";
      if (!byCalendar.has(key)) byCalendar.set(key, []);
      byCalendar.get(key).push(finding);
    });

    const summaryChips = statusOrder
      .filter((status) => summary.byStatus[status])
      .map(
        (status) =>
          `<span class="summary-chip status-${status}">${statusMeta[status].icon} ${this.escapeHtml(statusMeta[status].label)}: ${summary.byStatus[status]}</span>`,
      )
      .join("\n");

    // Bars freshness line: where the curated bar data came from this run
    // (counts from refreshRemoteBars). Absent when the caller didn't refresh.
    const barDataCount = list.filter(
      (finding) => finding && finding.source === "bar-data",
    ).length;
    const barsFreshness =
      options.barsFreshness && typeof options.barsFreshness === "object"
        ? options.barsFreshness
        : null;
    const barsFreshnessLine = barsFreshness
      ? [
          barsFreshness.remote > 0
            ? `${barsFreshness.remote} ${barsFreshness.remote === 1 ? "city" : "cities"} live from chunky.dad`
            : "",
          barsFreshness.local > 0
            ? `${barsFreshness.local} local fallback`
            : "",
          barsFreshness.unavailable > 0
            ? `${barsFreshness.unavailable} without bar data`
            : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";

    const sections = [];
    for (const [calendarTitle, calendarFindings] of byCalendar) {
      const okFindings = calendarFindings.filter((f) => f.status === "ok");
      const attention = calendarFindings.filter((f) => f.status !== "ok");
      const okBlock =
        okFindings.length > 0
          ? `
                <details class="ok-details">
                    <summary>✅ ${okFindings.length} event${okFindings.length === 1 ? " looks" : "s look"} right</summary>
                    <ul class="ok-list">
                        ${okFindings
                          .map(
                            (f) =>
                              `<li>${this.escapeHtml(f.eventTitle)}${this.formatReviewDate(f.startDate) ? ` — ${this.escapeHtml(this.formatReviewDate(f.startDate))}` : ""}${f.source === "bar-data" ? ` <span class="ok-bar-note">🍺 ${this.escapeHtml(f.detail || "bar data")}</span>` : ""}</li>`,
                          )
                          .join("\n")}
                    </ul>
                </details>`
          : "";
      sections.push(`
            <div class="section">
                <div class="section-header">
                    <span class="section-icon">📅</span>
                    <span class="section-title">${this.escapeHtml(calendarTitle)}</span>
                    <span class="section-count">${attention.length} finding${attention.length === 1 ? "" : "s"}</span>
                </div>
                ${okBlock}
                ${attention.map((finding) => this.buildReviewFindingCard(finding, statusMeta)).join("\n")}
            </div>`);
    }

    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Calendar Reviewer</title>
    <style>
        :root {
            /* chunky.dad brand colors - light mode (matches the scraper UI) */
            --primary-color: #667eea;
            --secondary-color: #ff6b6b;
            --accent-color: #764ba2;
            --ok-color: #2ecc71;
            --warn-color: #f39c12;
            --text-primary: #333;
            --text-secondary: #666;
            --text-inverse: #ffffff;
            --background-primary: #ffffff;
            --background-light: #f8f9ff;
            --gradient-primary: linear-gradient(135deg, var(--primary-color) 0%, var(--accent-color) 100%);
            --border-color: rgba(102, 126, 234, 0.1);
            --card-shadow: 0 4px 15px rgba(0,0,0,0.08);
            --card-hover-shadow: 0 8px 25px rgba(102, 126, 234, 0.15);
        }

        ${
          isDarkMode
            ? `
        :root {
            /* Dark mode overrides for better bar/low-light readability */
            --primary-color: #8b9cf7;
            --secondary-color: #ff8a8a;
            --accent-color: #9575cd;
            --ok-color: #4cd98a;
            --warn-color: #ffb74d;
            --text-primary: #e0e0e0;
            --text-secondary: #b0b0b0;
            --text-inverse: #1a1a1a;
            --background-primary: #2d2d2d;
            --background-light: #1a1a1a;
            --gradient-primary: linear-gradient(135deg, var(--primary-color) 0%, var(--accent-color) 100%);
            --border-color: rgba(139, 156, 247, 0.2);
            --card-shadow: 0 4px 15px rgba(0,0,0,0.3);
            --card-hover-shadow: 0 8px 25px rgba(139, 156, 247, 0.25);
        }
        `
            : ""
        }

        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
            margin: 0;
            padding: 20px;
            padding-bottom: calc(90px + env(safe-area-inset-bottom));
            background-color: var(--background-light);
            color: var(--text-primary);
            line-height: 1.6;
        }

        a { color: var(--primary-color); text-decoration: none; }
        a:hover { color: var(--accent-color); text-decoration: underline; }

        .header {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            padding: 25px;
            border-radius: 15px;
            margin-bottom: 25px;
            box-shadow: 0 4px 15px rgba(0,0,0,0.1);
        }

        .header h1 { margin: 0; font-size: 26px; font-weight: 700; }
        .header-subtitle { font-size: 14px; opacity: 0.9; margin-top: 4px; }

        .header .stats { display: flex; gap: 30px; margin-top: 18px; }
        .stat { display: flex; flex-direction: column; text-align: center; }
        .stat-value { font-size: 30px; font-weight: 700; text-shadow: 0 2px 10px rgba(0,0,0,0.2); }
        .stat-label { font-size: 13px; opacity: 0.9; }

        .summary-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
        .bars-freshness { font-size: 12px; opacity: 0.85; margin-top: 10px; }
        .review-error-banner { background: #b3261e; color: #fff; font-size: 13px; font-weight: 600; padding: 10px 16px; }
        .ok-bar-note { opacity: 0.7; font-size: 12px; }
        .summary-chip {
            font-size: 12px;
            font-weight: 600;
            padding: 4px 12px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.18);
            border: 1px solid rgba(255, 255, 255, 0.3);
        }

        .section {
            background: var(--background-primary);
            border-radius: 15px;
            padding: 20px;
            margin-bottom: 20px;
            box-shadow: var(--card-shadow);
            border: 1px solid var(--border-color);
        }

        .section-header {
            display: flex;
            align-items: center;
            margin-bottom: 15px;
            padding-bottom: 12px;
            border-bottom: 2px solid var(--border-color);
        }
        .section-icon { font-size: 22px; margin-right: 10px; }
        .section-title { font-size: 18px; font-weight: 600; flex: 1; }
        .section-count {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            padding: 4px 12px;
            border-radius: 20px;
            font-size: 13px;
            font-weight: 600;
        }

        .ok-details {
            margin-bottom: 14px;
            font-size: 14px;
            color: var(--ok-color);
        }
        .ok-details summary { cursor: pointer; font-weight: 600; }
        .ok-list { color: var(--text-secondary); font-size: 13px; margin: 8px 0 0; }

        .event-card {
            background: var(--background-primary);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            padding: 16px;
            margin-bottom: 14px;
            box-shadow: var(--card-shadow);
        }

        .event-title { font-size: 17px; font-weight: 600; margin: 8px 0 2px; }
        .review-meta { font-size: 13px; color: var(--text-secondary); }
        .review-detail { font-size: 13px; color: var(--text-secondary); margin-top: 6px; font-style: italic; }

        .review-chip-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
        .status-chip {
            display: inline-block;
            padding: 4px 10px;
            border-radius: 15px;
            font-size: 12px;
            font-weight: 600;
            color: var(--text-inverse);
        }
        .status-chip.status-ok { background: var(--ok-color); }
        .status-chip.status-pin-moved { background: var(--warn-color); }
        .status-chip.status-missing-pin { background: var(--gradient-primary); }
        .status-chip.status-missing-address { background: var(--accent-color); }
        .status-chip.status-unverified { background: var(--warn-color); }
        .status-chip.status-unpinnable { background: var(--secondary-color); }
        .status-chip.status-no-data { background: var(--text-secondary); }

        .distance-badge {
            font-size: 12px;
            font-weight: 600;
            padding: 3px 10px;
            border-radius: 999px;
            border: 1px solid var(--warn-color);
            color: var(--warn-color);
        }

        .apply-state { font-size: 12px; font-weight: 600; }
        .apply-state.applied { color: var(--ok-color); }
        .apply-state.failed { color: var(--secondary-color); }

        .review-compare { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
        .review-side {
            flex: 1 1 220px;
            border: 1px solid var(--border-color);
            border-radius: 10px;
            padding: 10px 12px;
            font-size: 13px;
        }
        .review-side.proposed { border-color: var(--ok-color); }
        .review-side-label {
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            color: var(--text-secondary);
            margin-bottom: 6px;
        }
        .review-side.proposed .review-side-label { color: var(--ok-color); }
        .review-field { margin-bottom: 6px; overflow-wrap: anywhere; }

        .pin-block { margin-bottom: 6px; }
        .pin-coords { font-family: ui-monospace, Menlo, monospace; font-size: 12px; margin-right: 8px; }
        .pin-link { font-size: 12px; font-weight: 600; }
        .map-details { margin-top: 6px; font-size: 12px; }
        .map-details summary { cursor: pointer; color: var(--primary-color); font-weight: 600; }
        .osm-frame {
            width: 100%;
            height: 220px;
            border: 1px solid var(--border-color);
            border-radius: 10px;
            margin-top: 6px;
        }

        .review-actions { margin-top: 12px; }
        .apply-btn {
            padding: 8px 16px;
            font-size: 14px;
            font-weight: 600;
            background: var(--gradient-primary);
            color: var(--text-inverse);
            border: none;
            border-radius: 10px;
            cursor: pointer;
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }
        .apply-btn:disabled { opacity: 0.55; cursor: default; }

        .review-footer {
            position: fixed;
            left: 0;
            right: 0;
            bottom: 0;
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
            background: var(--background-primary);
            border-top: 1px solid var(--border-color);
            box-shadow: 0 -4px 15px rgba(0,0,0,0.1);
        }
        .footer-btn {
            flex: 1;
            padding: 12px 10px;
            font-size: 14px;
            font-weight: 600;
            border: 1px solid var(--primary-color);
            border-radius: 12px;
            background: var(--background-primary);
            color: var(--primary-color);
            cursor: pointer;
        }
        .footer-btn.primary {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            border: none;
        }
        .footer-btn:disabled { opacity: 0.5; cursor: default; }
    </style>
</head>
<body>
    <div class="header">
        <h1>🔎 Calendar Reviewer</h1>
        <div class="header-subtitle">Geocode check — nothing changes without an Apply tap</div>
        <div class="stats">
            <div class="stat">
                <span class="stat-value">${summary.findings}</span>
                <span class="stat-label">Events Reviewed</span>
            </div>
            <div class="stat">
                <span class="stat-value">${summary.ok}</span>
                <span class="stat-label">Look Right</span>
            </div>
            <div class="stat">
                <span class="stat-value">${summary.findings - summary.ok}</span>
                <span class="stat-label">Need Attention</span>
            </div>
        </div>
        ${summaryChips ? `<div class="summary-chips">${summaryChips}</div>` : ""}
        ${barDataCount > 0 ? `<div class="bars-freshness">🍺 ${barDataCount} event${barDataCount === 1 ? "" : "s"} verified against curated bar data${barsFreshnessLine ? ` — ${this.escapeHtml(barsFreshnessLine)}` : ""}</div>` : barsFreshnessLine ? `<div class="bars-freshness">🍺 Bars: ${this.escapeHtml(barsFreshnessLine)}</div>` : ""}
    </div>
    <div id="reviewErrorBanner" class="review-error-banner" style="display:none"></div>

    ${sections.join("\n") || '<div class="section">No events found in the review window.</div>'}

    <div class="review-footer">
        <button class="footer-btn" id="missingOnlyBtn" onclick="applyBulk('missing-only')">➕ Add missing only (<span id="missingOnlyCount">0</span>)</button>
        <button class="footer-btn primary" id="applyAllBtn" onclick="applyBulk('all')">✅ Apply all (<span id="applyAllCount">0</span>)</button>
    </div>

    <script>
        // Buttons signal native via a custom-scheme navigation that the
        // Scriptable side intercepts with shouldAllowRequest (set before
        // present()) — the battle-tested webview→native pattern. The nonce
        // makes each tap a distinct navigation so repeat/identical taps still
        // fire. No evaluateJavaScript is in the critical path.
        window.__reviewNonce = 0;
        window.onerror = function (message, source, line) {
            try {
                var banner = document.getElementById('reviewErrorBanner');
                if (banner) {
                    banner.style.display = 'block';
                    banner.textContent = '⚠️ UI error: ' + message + ' (line ' + line + ')';
                }
            } catch (ignore) {}
            return false;
        };
        function reviewSignal(action, id) {
            window.location.href = 'chunkyreview://act?a=' + encodeURIComponent(action) +
                '&id=' + encodeURIComponent(id || '') + '&n=' + (window.__reviewNonce++);
        }

        function pendingCards(missingOnly) {
            var cards = document.querySelectorAll('.review-card');
            var out = [];
            for (var i = 0; i < cards.length; i++) {
                var card = cards[i];
                if (card.getAttribute('data-applied')) continue;
                if (!card.querySelector('.apply-btn')) continue;
                var status = card.getAttribute('data-status');
                if (missingOnly && status !== 'missing-pin' && status !== 'missing-address') continue;
                out.push(card);
            }
            return out;
        }

        function updateFooterCounts() {
            var all = pendingCards(false).length;
            var missing = pendingCards(true).length;
            document.getElementById('applyAllCount').textContent = all;
            document.getElementById('missingOnlyCount').textContent = missing;
            document.getElementById('applyAllBtn').disabled = all === 0;
            document.getElementById('missingOnlyBtn').disabled = missing === 0;
        }

        function applyFinding(btn) {
            var card = btn.closest('.review-card');
            if (!card) return;
            btn.disabled = true;
            btn.textContent = '⏳ Applying…';
            reviewSignal('apply', card.getAttribute('data-finding-id'));
        }

        function applyBulk(mode) {
            var cards = pendingCards(mode === 'missing-only');
            for (var i = 0; i < cards.length; i++) {
                var btn = cards[i].querySelector('.apply-btn');
                if (btn) { btn.disabled = true; btn.textContent = '⏳ Queued…'; }
            }
            reviewSignal('apply-bulk', mode);
        }

        // Called from native after each applyReviewFinding completes.
        function markFindingApplied(id, ok, message) {
            var cards = document.querySelectorAll('.review-card');
            var card = null;
            for (var i = 0; i < cards.length; i++) {
                if (cards[i].getAttribute('data-finding-id') === id) { card = cards[i]; break; }
            }
            if (!card) return;
            card.setAttribute('data-applied', ok ? 'ok' : 'failed');
            var chip = card.querySelector('.apply-state');
            if (!chip) {
                chip = document.createElement('span');
                var row = card.querySelector('.review-chip-row');
                if (row) row.appendChild(chip);
            }
            chip.className = 'apply-state ' + (ok ? 'applied' : 'failed');
            chip.textContent = ok ? '✅ Applied' : ('❌ Failed' + (message ? ': ' + message : ''));
            var btn = card.querySelector('.apply-btn');
            if (btn) { btn.disabled = true; btn.textContent = ok ? '✅ Applied' : '❌ Failed'; }
            updateFooterCounts();
        }

        // Assign the OSM iframe src on first expand only — collapsed maps
        // cost nothing.
        function loadMapFrame(details) {
            if (!details.open) return;
            var frame = details.querySelector('iframe[data-src]');
            if (frame) {
                frame.src = frame.getAttribute('data-src');
                frame.removeAttribute('data-src');
            }
        }

        updateFooterCounts();
    </script>
</body>
</html>`;
  }

  // Parse a chunkyreview:// action URL into { a, id } without `new URL` (the
  // page sends "chunkyreview://act?a=apply&id=<finding>&n=<nonce>").
  parseReviewActionUrl(url) {
    const out = { a: "", id: "" };
    const text = String(url || "");
    const q = text.indexOf("?") >= 0 ? text.slice(text.indexOf("?") + 1) : "";
    q.split("&").forEach((pair) => {
      if (!pair) return;
      const eq = pair.indexOf("=");
      const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
      const rawVal = eq >= 0 ? pair.slice(eq + 1) : "";
      let key = rawKey;
      let val = rawVal;
      try {
        key = decodeURIComponent(rawKey);
        val = decodeURIComponent(rawVal);
      } catch (error) {
        /* keep raw */
      }
      out[key] = val;
    });
    return out;
  }

  async showReviewSummaryAlert(counts) {
    try {
      const alert = new Alert();
      alert.title = "Calendar Reviewer";
      const applied = `Applied ${counts.applied} fix${counts.applied === 1 ? "" : "es"}`;
      alert.message = counts.failed
        ? `${applied}, ${counts.failed} failed.`
        : `${applied}.`;
      alert.addAction("OK");
      await alert.present();
    } catch (error) {
      /* summary alert is best-effort */
    }
  }

  // Interactive findings UI. Unlike the scraper's static WebView.loadHTML, this
  // needs page buttons to trigger native calendar writes. The reliable
  // Scriptable pattern for that is shouldAllowRequest (NOT evaluateJavaScript,
  // which is unreliable on a presented web view — a 2026-07-17 device run
  // proved a callback/poll bridge dies silently): the handler is assigned
  // BEFORE present(), fires synchronously each time a button navigates to
  // chunkyreview://…, kicks off the native apply, and returns false to cancel
  // the navigation so the page stays put. Chip feedback via evaluateJavaScript
  // is fire-and-forget polish; the authoritative confirmation is the summary
  // Alert after dismissal.
  async presentReviewResults(findings, options = {}) {
    const list = Array.isArray(findings) ? findings : [];
    const html = this.generateReviewHTML(list, options);
    const webView = new WebView();

    const appliedCounts = { applied: 0, failed: 0 };
    const inFlight = [];

    // Handler first, THEN loadHTML — same ordering the results sheet needs.
    // This page happens not to navigate during its own load today, so it was
    // not implicated in the page-3 hang, but leaving the window open is how
    // that bug got written in the first place: any future beacon, redirect or
    // auto-submit fired from DOMContentLoaded would hit a WebView with no
    // handler and become a live main-frame navigation mid-load.
    webView.shouldAllowRequest = (request) => {
      const url = request && request.url ? String(request.url) : "";
      if (this.handOffMapsNavigation(url)) return false;
      if (url.indexOf("chunkyreview://") !== 0) {
        return true; // normal navigation (OSM map iframes, about:blank, …)
      }
      const params = this.parseReviewActionUrl(url);
      const payload =
        params.a === "apply-bulk"
          ? { action: "apply-bulk", mode: params.id }
          : { action: "apply", id: params.id };
      const targets = this.selectReviewFindingsForAction(payload, list);
      for (const finding of targets) {
        inFlight.push(this.applyReviewFindingAndReport(finding, webView, appliedCounts));
      }
      return false; // cancel the fake navigation; the page stays put
    };

    await webView.loadHTML(html);
    await webView.present(true); // blocks until the user dismisses the sheet
    await Promise.allSettled(inFlight);
    console.log(
      `🔎 REVIEW: UI closed — ${appliedCounts.applied} fix(es) applied, ${appliedCounts.failed} failed`,
    );
    if (appliedCounts.applied > 0 || appliedCounts.failed > 0) {
      await this.showReviewSummaryAlert(appliedCounts);
    }
    return appliedCounts;
  }

  // Apply one finding natively and (best-effort) reflect the result in the page.
  // Called fire-and-forget from shouldAllowRequest, which must return a bool
  // synchronously — so the await lives here, not in the handler.
  async applyReviewFindingAndReport(finding, webView, appliedCounts) {
    const result = await this.applyReviewFinding(finding);
    finding._applied = result.success === true;
    finding._applyFailed = result.success !== true;
    if (result.success) {
      appliedCounts.applied += 1;
    } else {
      appliedCounts.failed += 1;
    }
    const updateJs = `markFindingApplied(${JSON.stringify(String(finding.id))}, ${result.success === true}, ${JSON.stringify(result.message || "")})`;
    try {
      await webView.evaluateJavaScript(updateJs, false);
    } catch (error) {
      /* chip feedback is optional; the summary Alert is authoritative */
    }
  }

  // Display/Logging Adapter Implementation
  async logInfo(message) {
    console.log(message);
  }

  async logSuccess(message) {
    console.log(message);
  }

  async logWarn(message) {
    this.warnCount += 1;
    console.warn(message);
  }

  async logError(message) {
    console.error(message);
  }

  shouldSkipResultsUi(results) {
    const config = results?.config || {};
    const runContext = results?.runContext || this.resolveRunContext(results);
    if (results?._isDisplayingSavedRun || runContext?.type === "display") {
      return false;
    }
    // Widgets can never present WebViews/alerts
    if (runContext?.runsInWidget || this.runtimeContext?.runsInWidget) {
      return true;
    }
    // Any automation run (scheduled, Siri, or automation=true override) must not
    // block on UI — even when no parser is automationEnabled
    const automationRun =
      typeof config?.runtime?.automationRun === "boolean"
        ? config.runtime.automationRun
        : runContext?.type === "automated";
    return automationRun;
  }

  // Results Display - Enhanced with calendar preview and comparison
  async displayResults(results) {
    try {
      // Store results for use in other methods
      this.lastResults = results;

      const resolvedRunContext = this.resolveRunContext(results);
      results.runContext = resolvedRunContext;
      const runContextLabel = this.formatRunContext(resolvedRunContext);
      console.log(`📱 Scriptable: Run type: ${runContextLabel}`);

      // First show the enhanced display features in console for debugging
      await this.displayCalendarProperties(results);
      await this.compareWithExistingCalendars(results);
      await this.displayEnrichedEvents(results);

      // Show console summary
      console.log("\n" + "=".repeat(60));
      console.log("🐻 BEAR EVENT SCRAPER RESULTS");
      console.log("=".repeat(60));
      console.log(`Run Type: ${runContextLabel}`);

      console.log(
        `📊 Total Events Found: ${results.totalEvents} (all events from all sources)`,
      );
      console.log(
        `🐻 Raw Bear Events: ${results.rawBearEvents || "N/A"} (after bear filtering)`,
      );
      if (results.duplicatesRemoved > 0) {
        console.log(`🔄 Duplicates Removed: ${results.duplicatesRemoved}`);
        // Since the 2026-08-06 reorder dedup runs BEFORE the bear filter, so
        // rawBearEvents === bearEvents and the legacy "raw - dupes" subtraction
        // no longer describes the pipeline. Keep printing the legacy sentence
        // for old saved runs (where its arithmetic holds) and print the
        // new-order sentence otherwise.
        if (
          results.rawBearEvents - results.duplicatesRemoved ===
          results.bearEvents
        ) {
          console.log(
            `🐻 Final Bear Events: ${results.bearEvents} (${results.rawBearEvents} - ${results.duplicatesRemoved} dupes)`,
          );
        } else {
          console.log(
            `🐻 Final Bear Events: ${results.bearEvents} (${results.duplicatesRemoved} dupes removed before bear filtering)`,
          );
        }
      } else {
        console.log(
          `🐻 Final Bear Events: ${results.bearEvents} (no duplicates found)`,
        );
      }
      console.log(
        `📅 Added to Calendar: ${results.calendarEvents}${results.calendarEvents === 0 ? " (dry run/preview mode - no events written)" : ""}`,
      );

      // Show event actions summary if available
      const allEvents = this.getAllEventsFromResults(results);
      if (allEvents && allEvents.length > 0) {
        const bearReviewCount = allEvents.filter(
          (event) =>
            typeof event?.bearReview === "string" &&
            /^(unlikely|unsure)/i.test(event.bearReview.trim()),
        ).length;
        if (bearReviewCount > 0) {
          console.log(
            `🐻 ${bearReviewCount} event(s) flagged for bear review`,
          );
        }

        const intentCounts = this.countMetricsActions(allEvents);
        const writeCounts = this.countMetricsCalendarActions(allEvents);
        const hasIntentCounts = Object.values(intentCounts).some(
          (count) => count > 0,
        );
        const hasWriteCounts = Object.values(writeCounts).some(
          (count) => count > 0,
        );

        if (hasIntentCounts) {
          console.log("\n🎯 Intent Actions:");
          if (intentCounts.new > 0)
            console.log(`   ➕ NEW: ${intentCounts.new}`);
          if (intentCounts.merge > 0)
            console.log(`   🔄 MERGE: ${intentCounts.merge}`);
          if (intentCounts.conflict > 0)
            console.log(`   ⚠️ CONFLICT: ${intentCounts.conflict}`);
          if (intentCounts.missing_calendar > 0)
            console.log(
              `   ❌ MISSING_CALENDAR: ${intentCounts.missing_calendar}`,
            );
          if (intentCounts.other > 0)
            console.log(`   ❓ OTHER: ${intentCounts.other}`);
        }

        if (hasWriteCounts) {
          console.log("\n📝 Calendar Write Plan:");
          if (writeCounts.create > 0)
            console.log(`   ➕ CREATE: ${writeCounts.create}`);
          if (writeCounts.update > 0)
            console.log(`   🔄 UPDATE: ${writeCounts.update}`);
          if (writeCounts.skip > 0)
            console.log(`   ⏭️ SKIP: ${writeCounts.skip}`);
          if (writeCounts.other > 0)
            console.log(`   ❓ OTHER: ${writeCounts.other}`);
        }
      }

      if (results.errors.length > 0) {
        console.log(`❌ Errors: ${results.errors.length}`);
        results.errors.forEach((error) => console.log(`   • ${error}`));
      }

      // Permanently-gone crawl targets (HTTP 404/410) are reported separately
      // from errors on purpose — they are facts about the web, not run faults,
      // and counting them as errors kept a standing "errors: 7" on runs where
      // nothing was wrong. Still surfaced in full (flag, don't drop).
      if (Array.isArray(results.permanentlyGone) && results.permanentlyGone.length > 0) {
        console.log(`🪦 Permanently gone (404/410): ${results.permanentlyGone.length}`);
        results.permanentlyGone.forEach((entry) => console.log(`   • ${entry}`));
      }

      console.log("\n📋 Parser Results:");
      results.parserResults.forEach((result) => {
        console.log(`   • ${result.name}: ${result.bearEvents} bear events`);
      });

      if (results.discoveredVenueSummary) {
        console.log("\n" + results.discoveredVenueSummary);
      }

      if (results.foreignOrgCrawlSummary) {
        console.log("\n" + results.foreignOrgCrawlSummary);
      }

      console.log("\n" + "=".repeat(60));

      // Persist this run for later display (skip when showing saved runs)
      const hasAnalyzedEvents = Array.isArray(results?.analyzedEvents);
      const parserConfigs = results?.config?.parsers || [];
      const runtimeForSave =
        results?.config?.runtime || results?.runContext || {};
      const automationRunForSave =
        Boolean(runtimeForSave.automationRun) ||
        runtimeForSave.type === "automated";
      // Only apply the automationEnabled filter when the schedule filter was
      // actually in effect — override runs (parserName/url input + automation=true)
      // run other parsers and must still be saved for audit/metrics
      const automationFilterForSave =
        automationRunForSave && runtimeForSave.automationFilter !== false;
      const activeParsers = parserConfigs.filter((parser) => {
        // Template entries are never runnable in any mode (mirrors the
        // template-entry check in SharedCore.evaluateAutomationForParser)
        if (parser && parser.template === true) return false;
        if (automationFilterForSave) {
          // Mirrors SharedCore.evaluateAutomationForParser: automationEnabled
          // defaults to true, only an explicit false opts out
          return Boolean(parser) && parser.automationEnabled !== false;
        }
        return parser?.enabled !== false;
      });
      const hasActiveParsers = activeParsers.length > 0;
      // Zero parsers PROCESSED is different from zero events found. Each
      // parser that actually ran pushed an entry onto results.parserResults
      // (SharedCore.processEvents does this unconditionally per processed
      // parser, even for 0-event and discovery-only results) — so an empty
      // parserResults means the run never did anything: start pressed and
      // closed, picker cancelled, or every parser skipped. Those runs used
      // to save a junk run file AND pop the results sheet. A run that
      // processed parsers and found 0 events still has parserResults entries
      // and MUST still save (audit doctrine: no silent partial/empty holes).
      const hasProcessedParsers =
        Array.isArray(results?.parserResults) &&
        results.parserResults.length > 0;
      const suppressEmptyRun =
        !results?._isDisplayingSavedRun && !hasProcessedParsers;
      const shouldSaveRun =
        !results?._isDisplayingSavedRun &&
        hasAnalyzedEvents &&
        hasActiveParsers &&
        hasProcessedParsers;
      const retentionDays = 30;

      // ------------------------------------------------------------------
      // SAVE BEFORE SHOWING. The run JSON and its log are written HERE, above
      // the results sheet, and rewritten below it.
      //
      // They used to be written only after the sheet came down, which meant
      // any failure at the UI stage destroyed the entire run: every scraped
      // event, every AI call's output, the whole log. That is not theory — a
      // BEEFMINCE run ended with "Presenting results UI..." as its last line
      // ever logged and had to be force-quit, and there was no run JSON left
      // to diagnose it from. A UI failure must cost the REVIEW, never the
      // DATA.
      //
      // The second write below lands on the SAME file (see
      // persistRunSnapshot): the id minted here is reused, so post-review
      // state — bear overrides, executed calendar actions, calendarEvents,
      // errors raised during the review — updates this run instead of
      // creating a second one.
      // ------------------------------------------------------------------
      if (shouldSaveRun) {
        await this.persistRunSnapshot(results, { phase: "pre-ui" });
      }

      const shouldSkipUi = this.shouldSkipResultsUi(results);
      if (suppressEmptyRun) {
        // Nothing ran — nothing to review. Saved-run display is exempt above
        // (an explicitly requested saved run always presents).
        console.log(
          "📱 Scriptable: Zero parsers processed this run — skipping run save and results UI",
        );
      } else if (!shouldSkipUi) {
        // Present rich UI display (may update results.calendarEvents if user executes)
        await this.presentRichResults(results);
      } else {
        console.log("📱 Scriptable: Skipping results UI (automation run)");
      }

      if (shouldSaveRun) {
        await this.persistRunSnapshot(results, { phase: "post-ui" });
        // Cleanup old JSON runs
        await this.cleanupOldFiles("chunky-dad-scraper/runs", {
          maxAgeDays: retentionDays,
          keep: (name) => !name.endsWith(".json"),
        });
      } else {
        const reason = results?._isDisplayingSavedRun
          ? "display mode"
          : !hasProcessedParsers
            ? "zero parsers processed"
            : !hasActiveParsers
              ? automationFilterForSave
                ? "no automation-enabled parsers"
                : "no enabled parsers"
              : "missing analyzed events";
        console.log(`📱 Scriptable: Skipping run save (${reason})`);
      }

      // Log, metrics and cache prunes — shared with the reviewed-run execute
      // path (runPostRunHousekeeping), skipped for a saved-run redisplay.
      if (!results?._isDisplayingSavedRun) {
        await this.runPostRunHousekeeping(results, retentionDays);
        // Every phone run leaves the Mac a fresh picture of the calendars
        // it touched (whether or not anything was written).
        await this.writeCalendarSnapshots(this.collectSnapshotCities(results));
      } else {
        console.log("📱 Scriptable: Skipping log write (display mode)");
      }
    } catch (error) {
      console.log(`📱 Scriptable: Error displaying results: ${error.message}`);
    }
  }

  // Error handling with user-friendly alerts
  async showError(title, message) {
    try {
      const alert = new Alert();
      alert.title = title;
      alert.message = message;
      alert.addAction("OK");
      await alert.present();
    } catch (error) {
      console.log(`Failed to show error alert: ${error.message}`);
    }
  }

  // Enhanced Display Methods
  async displayCalendarProperties(results) {
    console.log("\n" + "=".repeat(60));
    console.log("📅 CALENDAR SUMMARY");
    console.log("=".repeat(60));

    // Get all events from all parser results
    const allEvents = this.getAllEventsFromResults(results);
    if (!allEvents || !allEvents.length) {
      console.log("❌ No event data available for preview");
      return;
    }

    // Get available calendars for comparison
    const availableCalendars = await Calendar.forEvents();

    // Get unique calendars needed
    const calendarsNeeded = new Map();
    allEvents.forEach((event) => {
      const calendarName = this.getCalendarNameForDisplay(event);
      if (!calendarsNeeded.has(calendarName)) {
        const exists = availableCalendars.find(
          (cal) => cal.title === calendarName,
        );
        calendarsNeeded.set(calendarName, {
          name: calendarName,
          exists: !!exists,
          calendar: exists,
          eventCount: 0,
        });
      }
      calendarsNeeded.get(calendarName).eventCount++;
    });

    // Show calendar summary
    console.log(`\n📊 Events: ${allEvents.length}`);
    console.log(`📅 Calendars needed: ${calendarsNeeded.size}`);
    for (const [name, info] of calendarsNeeded) {
      if (info.exists) {
        console.log(`   ✅ ${name} (${info.eventCount} events)`);
      } else {
        console.log(
          `   ❌ ${name} (${info.eventCount} events) - create manually`,
        );
      }
    }

    console.log("\n" + "=".repeat(60));
  }

  async compareWithExistingCalendars(results) {
    console.log("\n" + "=".repeat(60));
    console.log("🔍 CALENDAR COMPARISON & CONFLICT CHECK");
    console.log("=".repeat(60));

    // Get all events from all parser results
    const allEvents = this.getAllEventsFromResults(results);
    if (!allEvents || !allEvents.length) {
      console.log("❌ No events to compare");
      return;
    }

    const availableCalendars = await Calendar.forEvents();
    const summary = { checked: 0, missing: 0, duplicates: 0, conflicts: 0 };
    const missingCalendars = new Map();

    for (const event of allEvents) {
      summary.checked++;
      const calendarName = this.getCalendarNameForDisplay(event);
      const calendar = availableCalendars.find(
        (cal) => cal.title === calendarName,
      );

      if (!calendar) {
        summary.missing++;
        missingCalendars.set(
          calendarName,
          (missingCalendars.get(calendarName) || 0) + 1,
        );
        // Mark event as missing calendar for display
        event._action = "missing_calendar";
        event._analysis = {
          action: "missing_calendar",
          reason: `Calendar "${calendarName}" does not exist`,
          calendarName: calendarName,
        };
        continue;
      }

      try {
        // Check for existing events in the time range
        // Ensure dates are Date objects (may be strings from saved runs)
        const startDate =
          typeof event.startDate === "string"
            ? new Date(event.startDate)
            : event.startDate;
        const endDate =
          typeof (event.endDate || event.startDate) === "string"
            ? new Date(event.endDate || event.startDate)
            : event.endDate || event.startDate;

        const searchStart = new Date(startDate);
        const searchEnd = new Date(endDate);
        searchEnd.setDate(searchEnd.getDate() + 30); // Look ahead a month

        const existingEvents = await CalendarEvent.between(
          searchStart,
          searchEnd,
          [calendar],
        );

        // AN EVENT IS NOT A DUPLICATE OF ITSELF.
        //
        // This check runs AFTER analysis, so an event that matched something
        // in the calendar carries the record it matched in `_existingEvent`.
        // That record is the merge target — the thing this run is about to
        // UPDATE — and it is same-title, same-minute by construction, which is
        // exactly the test below. Counting it made every successful merge
        // report itself as a duplicate and as a time conflict with itself:
        // BEEFMINCE on 2026-08-05 logged "15 events, 0 missing, 15 duplicates,
        // 15 conflicts" for 15 events that each had exactly one calendar twin,
        // while the write plan for the same run read "UPDATE: 15, CREATE: 0".
        // Nothing was duplicated; the report was.
        //
        // A REAL second copy still shows up, because only the one matched
        // record is excluded — two twins leave one behind.
        const matchedIdentifier =
          event._existingEvent && event._existingEvent.identifier
            ? String(event._existingEvent.identifier)
            : null;
        const isMergeTarget = (existing) =>
          matchedIdentifier !== null &&
          existing &&
          existing.identifier &&
          String(existing.identifier) === matchedIdentifier;

        // Check for exact duplicates
        const duplicates = existingEvents.filter((existing) => {
          if (isMergeTarget(existing)) return false;
          const titleMatch = existing.title === (event.title || event.name);
          const timeMatch =
            Math.abs(existing.startDate.getTime() - startDate.getTime()) <
            60000; // Within 1 minute
          return titleMatch && timeMatch;
        });

        if (duplicates.length > 0) {
          summary.duplicates += duplicates.length;
          const timezone = this.getTimezoneForCity(event.city);
          const sampleDup = duplicates[0];
          const dupLocalTime = sampleDup.startDate.toLocaleString("en-US", {
            timeZone: timezone,
          });
          const dupUtcTime = sampleDup.startDate.toLocaleString("en-US", {
            timeZone: "UTC",
          });
          console.log(
            `⚠️  ${event.title || event.name} → ${duplicates.length} duplicate(s) in ${calendarName}`,
          );
          console.log(
            `   Example: "${sampleDup.title}" at ${dupLocalTime} (UTC: ${dupUtcTime})`,
          );
        }

        // Check for time conflicts (overlapping events)
        // Same exclusion: the record this event is merging INTO overlaps it
        // completely, which is the whole point of a merge, not a clash.
        const conflicts = existingEvents.filter((existing) => {
          if (isMergeTarget(existing)) return false;
          const existingStart = existing.startDate.getTime();
          const existingEnd = existing.endDate.getTime();
          const newStart = startDate.getTime();
          const newEnd = endDate.getTime();

          // Check for overlap
          return newStart < existingEnd && newEnd > existingStart;
        });

        if (conflicts.length > 0) {
          summary.conflicts += conflicts.length;
          console.log(
            `⏰ ${event.title || event.name} → ${conflicts.length} time conflict(s) in ${calendarName}`,
          );
          const timezone = this.getTimezoneForCity(event.city);
          const shownConflicts = conflicts.slice(0, 2);
          shownConflicts.forEach((conflict) => {
            const conflictLocalStart = conflict.startDate.toLocaleString(
              "en-US",
              { timeZone: timezone },
            );
            const conflictLocalEnd = conflict.endDate.toLocaleString("en-US", {
              timeZone: timezone,
            });
            const conflictUtcStart = conflict.startDate.toLocaleString(
              "en-US",
              { timeZone: "UTC" },
            );
            const conflictUtcEnd = conflict.endDate.toLocaleString("en-US", {
              timeZone: "UTC",
            });
            const shouldMerge = this.shouldMergeTimeConflict(conflict, event);
            const mergeNote = shouldMerge ? "merge" : "no merge";
            console.log(
              `   - "${conflict.title}": ${conflictLocalStart} - ${conflictLocalEnd} (UTC: ${conflictUtcStart} - ${conflictUtcEnd}) (${mergeNote})`,
            );
          });
          if (conflicts.length > shownConflicts.length) {
            console.log(
              `   ...and ${conflicts.length - shownConflicts.length} more`,
            );
          }
        }
      } catch (error) {
        console.error(
          `❌ Failed to check calendar "${calendarName}": ${error}`,
        );
      }
    }

    if (missingCalendars.size > 0) {
      const missingList = Array.from(missingCalendars.entries())
        .map(([name, count]) => `${name} (${count})`)
        .join(", ");
      console.log(`❌ Missing calendars: ${missingList}`);
    }

    console.log(
      `✅ Calendar check complete: ${summary.checked} events, ${summary.missing} missing, ${summary.duplicates} duplicates, ${summary.conflicts} conflicts`,
    );
    console.log("\n" + "=".repeat(60));
  }

  async displayAvailableCalendars(results) {
    console.log("\n" + "=".repeat(60));
    console.log("📅 CALENDAR STATUS");
    console.log("=".repeat(60));

    try {
      const availableCalendars = await Calendar.forEvents();

      if (availableCalendars.length === 0) {
        console.log("❌ No calendars found or failed to load");
        return;
      }

      // Get all events to see which calendars we need
      const allEvents = this.getAllEventsFromResults(this.lastResults);
      const neededCalendars = new Set();
      allEvents.forEach((event) => {
        const calendarName = this.getCalendarNameForDisplay(event);
        neededCalendars.add(calendarName);
      });

      console.log(`📊 Calendars needed for events: ${neededCalendars.size}`);

      // Show only the calendars we need and their status
      const foundCalendars = [];
      const missingCalendars = [];

      neededCalendars.forEach((calendarName) => {
        const exists = availableCalendars.find(
          (cal) => cal.title === calendarName,
        );
        if (exists) {
          foundCalendars.push(calendarName);
        } else {
          missingCalendars.push(calendarName);
        }
      });

      if (foundCalendars.length > 0) {
        console.log(`\n✅ Found calendars (${foundCalendars.length}):`);
        foundCalendars.forEach((cal) => console.log(`   • ${cal}`));
      }

      if (missingCalendars.length > 0) {
        console.log(
          `\n❌ Missing calendars (${missingCalendars.length}) - create manually:`,
        );
        missingCalendars.forEach((cal) => console.log(`   • ${cal}`));
      }
    } catch (error) {
      console.error(`❌ Failed to load calendars: ${error}`);
    }

    console.log("\n" + "=".repeat(60));
  }

  async displayEnrichedEvents(results) {
    console.log("\n" + "=".repeat(60));
    console.log("🐻 ENRICHED EVENT INFORMATION");
    console.log("=".repeat(60));

    // Get all events from all parser results
    const allEvents = this.getAllEventsFromResults(results);
    if (!allEvents || !allEvents.length) {
      console.log("❌ No events to display");
      return;
    }

    // Group events by intent action type (display intent can differ from write action)
    const eventsByAction = {
      new: [],
      merge: [],
      conflict: [],
      missing_calendar: [],
      series_match: [],
      festival_match: [],
      other: [],
    };

    allEvents.forEach((event) => {
      const action = this.normalizeIntentAction(event) || "other";
      if (eventsByAction[action]) {
        eventsByAction[action].push(event);
      } else {
        eventsByAction.other.push(event);
      }
    });

    // Show summary by action type
    console.log(`\n📊 Event Actions Summary:`);
    console.log(`   ➕ New: ${eventsByAction.new.length} events`);
    console.log(`   🔀 Merge: ${eventsByAction.merge.length} events`);
    console.log(`   ⚠️  Conflict: ${eventsByAction.conflict.length} events`);
    console.log(
      `   ❌ Missing Calendar: ${eventsByAction.missing_calendar.length} events`,
    );
    // Additive bucket (line only when non-zero, same rule as Other): series
    // the run matched to an already-saved series and withheld — these are
    // deliberately NOT counted toward ➕ New, which is exactly the claim
    // that kept re-offering already-saved series for import.
    if (eventsByAction.series_match.length > 0) {
      console.log(
        `   🔁 Series match: ${eventsByAction.series_match.length} events (already saved — withheld)`,
      );
    }
    // Additive bucket, same rule (line only when non-zero): scraped records
    // matching a curated festival — the curated dataset renders these, so
    // they are withheld, never counted toward ➕ New.
    if (eventsByAction.festival_match.length > 0) {
      console.log(
        `   🎪 Festival match: ${eventsByAction.festival_match.length} events (curated festival — withheld)`,
      );
    }
    if (eventsByAction.other.length > 0) {
      console.log(`   ❓ Other: ${eventsByAction.other.length} events`);
    }
    // REPORT-ONLY sanity flags (SharedCore.getEventSanityFlags): count line
    // only when something is flagged — flags never change any action above.
    const sanityFlaggedCount = allEvents.filter(
      (event) =>
        Array.isArray(event?._sanityFlags) && event._sanityFlags.length > 0,
    ).length;
    if (sanityFlaggedCount > 0) {
      console.log(`   ⚠️ Sanity flags: ${sanityFlaggedCount} event(s)`);
    }
    // Same shape, same rule (line only when non-zero) for the two series
    // authority states — a headless run must not be the only place these are
    // invisible. Overrides ARE written (as one dated occurrence); proposals
    // are never written and belong to the owner.
    const overrideCount = allEvents.filter((event) =>
      this.isSingleOccurrenceOverride(event),
    ).length;
    if (overrideCount > 0) {
      console.log(
        `   🗓️ Single-occurrence overrides: ${overrideCount} event(s)`,
      );
    }
    const proposalCount = this.collectSeriesChangeProposals({
      analyzedEvents: allEvents,
    }).length;
    if (proposalCount > 0) {
      console.log(
        `   📐 Series-change proposals: ${proposalCount} (not written — owner decides)`,
      );
    }
    // Additive line, same rule (only when non-zero): report-only hygiene
    // checklist — never a write, never a delete.
    const hygieneCount = this.getCalendarHygieneFindings(results).length;
    if (hygieneCount > 0) {
      console.log(
        `   🧹 Calendar hygiene: ${hygieneCount} event(s) look superseded by saved series (report-only — deletion stays manual)`,
      );
    }

    const detailedActions = ["merge", "conflict"];
    const actionsToShow = detailedActions.filter(
      (action) => eventsByAction[action].length > 0,
    );
    if (actionsToShow.length === 0 && eventsByAction.new.length > 0) {
      actionsToShow.push("new");
    }

    actionsToShow.forEach((action) => {
      const events = eventsByAction[action];
      if (!events || events.length === 0) return;

      console.log(
        `\n${action.toUpperCase()} Events (showing 1 of ${events.length}):`,
      );
      console.log("─".repeat(50));

      const event = events[0];
      console.log(`• ${event.title || event.name}`);
      console.log(
        `  📍 ${event.venue || event.bar || "TBD"} | 📱 ${this.getCalendarNameForDisplay(event)}`,
      );
      console.log(
        `  🎯 Intent: ${this.formatIntentActionLabel(this.normalizeIntentAction(event))} | 📝 Write: ${this.formatWriteActionLabel(this.getWriteActionFromEvent(event))}`,
      );
      const eventDateForDisplay = new Date(event.startDate);
      // Get timezone from city configuration instead of expecting it on the event
      const timezone = this.getTimezoneForCityOrUtc(event.city);
      const localDateTime = eventDateForDisplay.toLocaleString("en-US", {
        timeZone: timezone,
      });
      const utcDateTime = eventDateForDisplay.toLocaleString("en-US", {
        timeZone: "UTC",
      });
      console.log(`  📅 ${localDateTime} (UTC: ${utcDateTime})`);

      if (action === "merge" && event._mergeDiff) {
        console.log(
          `  🔀 Merge: ${event._mergeDiff.preserved.length} preserved, ${event._mergeDiff.updated.length} updated, ${event._mergeDiff.added.length} added`,
        );
      } else if (action === "conflict" && event._analysis?.reason) {
        console.log(`  ⚠️  Reason: ${event._analysis.reason}`);
      }
      // Additive adjacent line — report-only sanity flags never alter the
      // Intent/Write line above.
      if (Array.isArray(event._sanityFlags) && event._sanityFlags.length > 0) {
        console.log(
          `  ⚠️ Sanity: ${event._sanityFlags.map((flag) => flag.code).join(", ")}`,
        );
      }
      // Additive adjacent lines, same rule: which night an override replaces,
      // and the schedule change this run refused to write.
      if (this.isSingleOccurrenceOverride(event)) {
        const occurrenceLabel = this.getOverrideOccurrenceLabel(event);
        console.log(
          `  🗓️ Override: single occurrence${occurrenceLabel ? ` — ${occurrenceLabel}` : ""} (series not modified)`,
        );
      }
      const sampleProposal = this.getSeriesChangeProposal(event);
      if (sampleProposal) {
        console.log(
          `  📐 Series-change proposal (not written): ${sampleProposal.field || "recurrence"} ${sampleProposal.current || "—"} → ${sampleProposal.proposed || "—"}`,
        );
      }
    });

    console.log("\n" + "=".repeat(60));
  }

  async displaySummaryAndActions(results) {
    console.log("\n" + "=".repeat(60));
    console.log("📊 SUMMARY & RECOMMENDED ACTIONS");
    console.log("=".repeat(60));

    // Get all events from all parser results
    const allEvents = this.getAllEventsFromResults(results);
    if (!allEvents || !allEvents.length) {
      console.log("❌ No event data available for summary");
      return;
    }

    const summary = {
      totalEvents: allEvents.length,
      cities: [...new Set(allEvents.map((e) => e.city).filter(Boolean))],
      calendarsNeeded: [
        ...new Set(allEvents.map((e) => this.getCalendarNameForDisplay(e))),
      ],
      timezones: [...new Set(allEvents.map((e) => e.timezone).filter(Boolean))],
    };

    console.log(`📊 Events: ${summary.totalEvents} total`);

    if (summary.cities.length > 0) {
      console.log(`\n🌍 Cities: ${summary.cities.join(", ")}`);
    }

    console.log(`📅 Calendars needed: ${summary.calendarsNeeded.length}`);
    try {
      const availableCalendars = await Calendar.forEvents();
      summary.calendarsNeeded.forEach((cal) => {
        const exists = availableCalendars.find((c) => c.title === cal);
        console.log(`   - "${cal}" ${exists ? "(exists)" : "(will create)"}`);
      });
    } catch (error) {
      summary.calendarsNeeded.forEach((cal) => {
        console.log(`   - "${cal}" (status unknown)`);
      });
    }

    if (summary.timezones.length > 0) {
      console.log(`\n🕐 Timezones: ${summary.timezones.join(", ")}`);
    }

    // Show action breakdown if events have been analyzed
    const actionsCount = {
      new: 0,
      merge: 0,
      conflict: 0,
      missing_calendar: 0,
      series_match: 0,
      other: 0,
    };

    let hasActions = false;
    allEvents.forEach((event) => {
      const action = this.normalizeIntentAction(event);
      if (!action) return;
      hasActions = true;
      if (actionsCount.hasOwnProperty(action)) {
        actionsCount[action]++;
      } else {
        actionsCount.other++;
      }
    });

    if (hasActions) {
      console.log(`\n🎯 Event Actions Analysis:`);
      Object.entries(actionsCount).forEach(([action, count]) => {
        if (count > 0) {
          const actionIcon =
            {
              new: "➕",
              merge: "🔄",
              conflict: "⚠️",
              missing_calendar: "❌",
              series_match: "🔁",
              other: "❓",
            }[action] || "❓";

          console.log(
            `   ${actionIcon} ${action.toUpperCase()}: ${count} events`,
          );
        }
      });
    }

    // Add explanation about deduplication if relevant
    if (results.duplicatesRemoved > 0) {
      console.log(`\n💡 About Deduplication:`);
      console.log(
        `   Some venues (like Bearracuda) have events listed on multiple platforms`,
      );
      console.log(
        `   (e.g., both Bearracuda.com and Eventbrite). The scraper finds both`,
      );
      console.log(
        `   versions but removes duplicates to avoid calendar clutter.`,
      );
      console.log(
        `   This is working correctly - ${results.duplicatesRemoved} duplicates were removed.`,
      );
    }

    console.log(`\n🎯 Recommended Actions:`);
    console.log(`   1. Review calendar properties above`);
    console.log(`   2. Check for conflicts in comparison section`);
    console.log(`   3. Verify calendar permissions and settings`);
    console.log(`   4. Set dryRun: false in config to actually add events`);

    console.log("\n" + "=".repeat(60));
  }

  async displayFullEventObjects(results) {
    console.log("\n" + "=".repeat(60));
    console.log("🔍 FULL EVENT OBJECTS (DEBUG)");
    console.log("=".repeat(60));

    const allEvents = this.getAllEventsFromResults(results);
    if (!allEvents || !allEvents.length) {
      console.log("❌ No events to display");
      return;
    }

    // Group events by action type
    const eventsByAction = {};
    allEvents.forEach((event) => {
      const action = event._action || "unprocessed";
      if (!eventsByAction[action]) {
        eventsByAction[action] = [];
      }
      eventsByAction[action].push(event);
    });

    // Display events grouped by action
    Object.entries(eventsByAction).forEach(([action, events]) => {
      console.log(
        `\n━━━ ${action.toUpperCase()} EVENTS (${events.length}) ━━━`,
      );

      events.forEach((event, index) => {
        console.log(
          `\n[${action.toUpperCase()} ${index + 1}/${events.length}] ${event.title || event.name}`,
        );
        console.log("─".repeat(60));

        // Create a clean object for logging (remove circular references)
        const cleanEvent = JSON.parse(
          JSON.stringify(
            event,
            (key, value) => {
              // Skip internal fields that might have circular references
              if (key === "_parserConfig" && value) {
                return { name: value.name, parser: value.parser };
              }
              if (key === "_existingEvent" && value) {
                return {
                  title: value.title,
                  identifier: value.identifier,
                  startDate: value.startDate,
                  endDate: value.endDate,
                  notesLength: value.notes ? value.notes.length : 0,
                };
              }
              if (key === "_conflicts" && value && Array.isArray(value)) {
                return value.map((c) => ({
                  title: c.title,
                  startDate: c.startDate,
                  identifier: c.identifier,
                }));
              }
              if (key === "placeId") {
                return undefined; // Hide placeId from debug display
              }
              if (typeof value === "function") {
                return "[Function]";
              }
              return value;
            },
            2,
          ),
        );

        console.log(JSON.stringify(cleanEvent, null, 2));
      });
    });

    console.log("\n" + "=".repeat(60));
  }

  // Rich UI presentation using WebView with HTML
  async presentRichResults(results) {
    try {
      // Present using an instance WebView so page buttons can signal native
      // via shouldAllowRequest (assigned BEFORE present() — the reliable
      // webview→native pattern, see presentReviewResults). Currently used by
      // the discovered-venue "Copy parser entry" buttons (chunkyscrape://).
      const venueEntrySnippets = this.collectVenueEntrySnippets(results);
      // ------------------------------------------------------------------
      // EVERYTHING THE OWNER TAPPED LIVES OUT HERE, ABOVE THE PAGING LOOP.
      //
      // A large run is now shown a page at a time, and each page is its own
      // present() cycle. If this state were per-page it would be silently
      // discarded every time the sheet re-opened — the owner's page-1 bear
      // verdicts would vanish when page 2 appeared, and he would have no way
      // to tell. Overrides accumulate across every page and are applied ONCE,
      // after the last page is dismissed.
      // ------------------------------------------------------------------
      // Manual bear/not-bear override taps recorded during the WebView session,
      // applied after dismissal. Keyed by namespaced card id ("k<i>" kept /
      // "d<i>" dropped) so repeat taps stay idempotent and the two directions
      // on one card overwrite each other instead of stacking.
      const bearOverridePending = {
        markedBear: {},
        markedNotBear: {},
        keptMarkedBear: {},
      };
      // Venue-queue taps this session: candidate index → timesSeen after the
      // write. Repeat taps re-flash feedback without re-writing the queue.
      const venueQueueTaps = {};
      // Execute-from-saved-run tap (saved-run display only). Like the bear
      // overrides above, the tap only ARMS execution — the writes themselves
      // happen after the last sheet is dismissed, behind a mandatory fresh
      // live-calendar re-analysis and an explicit confirmation alert (stale
      // saved intents are never written; see executeSavedRunWrites).
      const savedRunExecuteState = { requested: false };

      // Paging state. `pendingPage` is what happens after this page's sheet is
      // dismissed: a page number to open next, or null for "done".
      //
      // THE DEFAULT IS ADVANCE, NOT FINISH. It used to be the other way round:
      // a plain swipe-down meant "done", so getting to page 2 cost a tap, and
      // so did stopping at the end — two taps per page for the one behaviour
      // everybody actually wants. Now dismissing the sheet just moves on, the
      // last page's dismissal finishes on its own, and the only tap left is
      // the explicit one: "✅ Done reviewing" to stop early, or "← Page N-1"
      // to go back (a swipe can only go forward).
      let currentPage = 1;
      let pendingPage = null;
      let pageCount = 1;
      let presentedPages = 0;

      for (;;) {
        pendingPage = null;
        // A throw inside this loop must NOT unwind past the override
        // application below. Before paging there was one render and one
        // present, and no tap could exist before them, so a throw cost
        // nothing. Now a failed page 2 would silently discard every verdict
        // the owner recorded on page 1 and skip the execute prompt entirely.
        // A page that fails ends PAGING; it does not end the review.
        try {
          // Generate HTML for rich display (before the presenting log so the
          // size line lands next to it — WebView.loadHTML fails SILENTLY with a
          // white screen past ~1 MB, so the size must be in the log by itself)
          const html = await this.generateRichHTML(results, {
            target: "scriptable",
            page: currentPage,
          });
          pageCount = this.getResultsPageCount();
          if (currentPage > pageCount) currentPage = pageCount;
          console.log(
            `📱 Scriptable: Results HTML size: ${Math.round(html.length / 1024)} KB`,
          );
          // The line above counts UTF-16 code units; WebKit holds UTF-8 bytes,
          // and the difference on a page this size is tens of KB.
          console.log(
            `📱 Scriptable: Results HTML size (UTF-8 bytes): ${Math.round(ScriptableAdapter.utf8ByteLength(html) / 1024)} KB`,
          );
          if (pageCount > 1) {
            console.log(
              `📱 Scriptable: 📄 Presenting results page ${currentPage} of ${pageCount} — taps on every page are kept and applied once, after the last one.`,
            );
            // Armed BEFORE present(), so a sheet dismissed with no tap at all
            // advances instead of ending the review. shouldAllowRequest only
            // ever overrides this (a jump-back, or an explicit finish).
            pendingPage = currentPage < pageCount ? currentPage + 1 : null;
            console.log(
              pendingPage
                ? `📱 Scriptable: 📄 Swiping this sheet down opens page ${pendingPage} — no tap needed. Tap "Done reviewing" instead to stop here.`
                : "📱 Scriptable: 📄 Last page — swiping this sheet down finishes the review and applies every tap.",
            );
          }
          console.log("📱 Scriptable: Presenting results UI...");

          // Liveness beacons the page fires on DOM-ready and after first paint.
          // present() resolves the same way whether WebKit rendered the page or
          // silently killed its content process, so this array — and above all
          // its emptiness — is the only evidence of which one happened.
          // Per PAGE, so one bad page in a run is still visible as a bad page.
          const pageBeacons = [];
          const webView = new WebView();
          // THE HANDLER GOES ON BEFORE loadHTML, NOT AFTER.
          //
          // The page fires its first beacon from DOMContentLoaded — i.e. WHILE
          // loadHTML is still running. With the handler installed afterwards,
          // that beacon met a WebView with no shouldAllowRequest at all, so
          // `return false` below never ran and the `chunkyscrape://` assignment
          // went through as a REAL main-frame navigation to an unknown scheme,
          // started on top of a main frame that had not finished loading.
          //
          // The proof is an absence: across every run ever logged the page sent
          // a `dom-ready` beacon and the log recorded 11 `painted`, 11
          // `interacted` and ZERO `dom-ready`. Not one arrived. Whether that
          // stray navigation is survivable is a race with the rest of the load,
          // which is why it cost a page only sometimes — BEEFMINCE page 3 hung
          // with no sheet, no beacon and no further log lines while pages 1 and
          // 2 of the same run rendered.
          webView.shouldAllowRequest = (request) => {
            const url = request && request.url ? String(request.url) : "";
            if (this.handOffMapsNavigation(url)) return false;
            if (url.indexOf("chunkyscrape://") !== 0) {
              return true; // normal navigation (links, about:blank, …)
            }
            const params = this.parseReviewActionUrl(url);
            if (params.a === "page" || params.a === "page-done") {
              // Arm the next page (or "finish"). Nothing can dismiss a presented
              // WebView from native, so the sheet's own swipe-down is what hands
              // control back here; the page already told the owner that on tap.
              const requested = Number(params.id);
              pendingPage =
                params.a === "page-done" ||
                !Number.isFinite(requested) ||
                requested < 1 ||
                requested > pageCount
                  ? null
                  : requested;
              console.log(
                pendingPage
                  ? `📱 Scriptable: 📄 Page ${pendingPage} armed — swipe down to open it (taps so far are kept).`
                  : "📱 Scriptable: 📄 Review marked done — swipe down to apply taps and continue.",
              );
            } else if (params.a === "copy-venue") {
              const snippet = venueEntrySnippets[params.id];
              if (typeof snippet === "string" && snippet.length > 0) {
                // Fire-and-forget: the handler must return a bool synchronously
                this.copyVenueEntryAndReport(snippet, params.id, webView);
              }
            } else if (params.a === "mark-bear" || params.a === "mark-not-bear") {
              // Fire-and-forget: records the override natively; the page gets
              // best-effort "Marked ✓" feedback via evaluateJavaScript.
              this.recordBearOverrideAndReport(
                params.a,
                params.id,
                results,
                bearOverridePending,
                webView,
              );
            } else if (params.a === "execute-run") {
              // Fire-and-forget: arms saved-run execution (performed after
              // dismissal, behind live re-analysis + confirmation); the page
              // gets best-effort "Armed ✓" feedback via evaluateJavaScript.
              this.recordSavedRunExecuteRequest(
                results,
                savedRunExecuteState,
                webView,
              );
            } else if (params.a === "queue-venue") {
              // Fire-and-forget: appends the candidate to the gathering-only
              // bar-additions queue; the page gets best-effort "Queued ✓"
              // feedback via evaluateJavaScript.
              this.queueVenueCandidateAndReport(
                params.id,
                results,
                venueQueueTaps,
                webView,
              );
            } else if (params.a === "open-url") {
              // Fire-and-forget: opens the registered map verify link in Safari
              // ON TOP of the results sheet (the WebView never navigates).
              this.openMapVerifyUrl(params.id);
            } else if (params.a === "export-ics") {
              // Fire-and-forget: builds the recurring event's ICS natively and
              // hands it to DocumentPicker/ShareSheet (the WebView never
              // navigates; recurring series are export-only, never auto-written).
              // `results` rides along so the minted uid lands on the run's
              // UID ledger (results.icsExports, persisted post-UI).
              this.exportRecurringEventIcs(params.id, results);
            } else if (params.a === "export-ics-batch") {
              // Fire-and-forget: ONE .ics for the whole calendar's batch of
              // new-series exports (same handoff ladder, same export-only
              // doctrine — the import is the owner's channel, now batch-capable).
              this.exportCalendarBatchIcs(params.id, results);
            } else if (params.a === "copy-logs") {
              // Fire-and-forget: the run log is no longer embedded in the page,
              // so 📋 Copy / 📋 Compact ask native for it here.
              this.copyRunLogAndReport(params.id, webView);
            } else if (params.a === "ai-prompts") {
              // Fire-and-forget: native owns the prompt bodies and presents the
              // picker on top of the sheet (same pattern as Safari/DocumentPicker).
              this.presentAiPromptPickerAndCopy(webView);
            } else if (params.a === "beacon") {
              this.recordResultsPageBeacon(params.id, params.d, pageBeacons);
            }
            // Checkpoint the log while the sheet is still up. Every branch
            // above has already logged its line by the time we reach here: the
            // synchronous ones directly, and the fire-and-forget ones because
            // the prologue of an un-awaited async call runs inline, up to its
            // first await — which in each of them is after the console.log.
            // This handler must still return a bool synchronously, and
            // flushLogCheckpoint is sync and never throws.
            this.flushLogCheckpoint(results, {
              force: ScriptableAdapter.LOG_CHECKPOINT_FORCED_ACTIONS.has(
                params.a,
              ),
            });
            return false; // cancel the fake navigation; the page stays put
          };
          await webView.loadHTML(html);
          // Splits the two places a page can hang. Until now the last line on
          // disk was "Presenting results UI..." for BOTH "loadHTML never came
          // back" and "present() never came back", because nothing was logged
          // between them — so a force-quit left no way to tell which one ate
          // the run. This line is that way.
          console.log(
            `📱 Scriptable: 📥 Page document handed to WebKit (loadHTML returned) — anything after this is present().`,
          );
          // If the page could not be shed under the render ceiling, say so through
          // the ONE channel that survives a document WebKit refuses to run: a
          // native Alert, raised before the sheet, not a banner buried inside it.
          await this.warnResultsPageUnrenderable();
          // LAST CHANCE BEFORE THE CLIFF. present() is where the run hangs: no
          // sheet, no return, force-quit. Forced past the throttle so the page
          // sizes, the paging lines and "Presenting results UI..." are on disk
          // before control leaves for WebKit — after this, only the
          // shouldAllowRequest handler above can write anything.
          this.flushLogCheckpoint(results, { force: true });
          await webView.present(true);
          presentedPages += 1;
          // The page's own account of whether it ever rendered. Logged AFTER the
          // sheet closes so a blank review leaves a different trace than a real one.
          if (pageCount > 1) {
            console.log(
              `📱 Scriptable: 📄 Page ${currentPage} of ${pageCount} dismissed.`,
            );
          }
          this.reportResultsPageLiveness(pageBeacons);
          // The verdict line is the whole point — put it on disk before the
          // NEXT page gets its chance to hang. Forced: one write per page.
          this.flushLogCheckpoint(results, { force: true });

          if (pendingPage === null || pendingPage === currentPage) break;
          currentPage = pendingPage;
          // Runaway guard: a page can only be re-armed so many times before
          // something is wrong, and an unbounded loop would trap the run.
          if (presentedPages > pageCount * 20) {
            console.log(
              "📱 Scriptable: 📄 Stopping the results pager — too many page presentations for this run.",
            );
            break;
          }
        } catch (pageError) {
          console.log(
            `📱 Scriptable: ✗ Failed to present results page ${currentPage}: ${pageError.message}`,
          );
          if (presentedPages === 0) throw pageError;
          // Pages already reviewed carry real verdicts. Stop paging and fall
          // through to apply them and ask about execution — losing the rest
          // of the pages is recoverable, losing the owner's taps is not.
          console.log(
            "📱 Scriptable: 📄 Ending paging early — every tap recorded so far is still applied below.",
          );
          break;
        }
      }
      if (pageCount > 1) {
        console.log(
          `📱 Scriptable: 📄 Results paging finished after ${presentedPages} page view(s) across ${pageCount} page(s) — applying every tap now, once.`,
        );
      }

      // Apply recorded overrides: marked-bear drops get the same calendar prep
      // as normally kept events and join the write plan; marked-not-bear events
      // are adjusted in the plan into hidden tombstones.
      const bearOverrideCounts = await this.applyPendingBearOverrides(
        results,
        bearOverridePending,
      );
      // Paging is over but appendLogSummary is still a calendar-execution
      // prompt away — another native UI, another chance to stall. Forced, so
      // what the overrides actually did survives that too.
      this.flushLogCheckpoint(results, { force: true });

      // EXECUTE FROM SAVED RUN. Saved-run display skips the live execution
      // prompt below on purpose — execution of a saved run happens ONLY here,
      // behind the explicit affordance the owner tapped, and never from the
      // run's stale saved intents: executeSavedRunWrites re-analyzes the
      // events against the LIVE calendar and confirms the FRESH plan first.
      if (results?._isDisplayingSavedRun && savedRunExecuteState.requested) {
        await this.executeSavedRunWrites(results);
        this.flushLogCheckpoint(results, { force: true });
      }

      // After displaying results, prompt for calendar execution if we have analyzed events
      // Don't prompt when displaying saved runs (they should use isDryRun override instead)
      // This sits OUTSIDE the paging loop on purpose: the owner is asked to
      // execute exactly once, after he has finished paging — never once per
      // page, and never before his last page's taps have been applied above.
      if (
        results.analyzedEvents &&
        results.analyzedEvents.length > 0 &&
        !results.calendarEvents &&
        !results._isDisplayingSavedRun
      ) {
        // Check if we have any events from non-dry-run parsers
        const eventsFromActiveParsers = SharedCore.filterEventsForExecution(
          results.analyzedEvents,
        );
        // Big-drift merges never reach the execute prompt (shared-core
        // assessMergeDrift): they wait on the deck, where the card shows
        // what would change and the owner decides.
        const bigDriftWithheld = results.analyzedEvents.filter((event) =>
          SharedCore.isBigDriftWithheld(event),
        );
        if (bigDriftWithheld.length > 0) {
          console.log(
            `📱 Scriptable: 🧭 ${bigDriftWithheld.length} big-drift merge${bigDriftWithheld.length === 1 ? "" : "s"} withheld from the execute prompt — decide on the deck: ${bigDriftWithheld.map((event) => `"${event.title || "Unknown"}"`).join(", ")}`,
          );
        }

        const globalDryRun = results.config?.config?.dryRun;
        const hasActiveEvents = eventsFromActiveParsers.length > 0;
        // The interactive path is where the phone actually writes the calendar
        // (the orchestrator only writes headless), so the truncated-run refusal
        // has to be repeated here or a half-scraped run could still be saved
        // with one tap. The results sheet above has already been shown.
        const networkTruncated = Boolean(results.networkTruncated);

        if (!globalDryRun && !networkTruncated && hasActiveEvents) {
          console.log(
            `📱 Scriptable: Prompting for calendar execution (${eventsFromActiveParsers.length} events)`,
          );
          const executedCount = await this.promptForCalendarExecution(
            eventsFromActiveParsers,
            results.config,
            bearOverrideCounts,
          );
          results.calendarEvents = executedCount;
          // Writes that threw are run faults — surface them in the saved run
          // JSON instead of leaving `errors: []` next to `calendarEvents: 0`.
          this.recordCalendarWriteFailures(results);
        } else if (networkTruncated) {
          console.log(
            `📱 Scriptable: 🛑 Skipping execution prompt — this run was TRUNCATED by network loss (${results.networkTruncated.idleSeconds}s unreachable). Nothing will be written to the calendar; rerun with service.`,
          );
        } else {
          const reason = globalDryRun ? "global dry run" : "no active events";
          console.log(`📱 Scriptable: Skipping execution prompt (${reason})`);
        }
      } else {
        console.log(
          "📱 Scriptable: Skipping execution prompt (conditions not met)",
        );
      }
    } catch (error) {
      // A throw out of the execution prompt must not swallow the per-event
      // write failures recorded before it.
      this.recordCalendarWriteFailures(results);
      console.log(
        `📱 Scriptable: ✗ Failed to present rich UI: ${error.message}`,
      );
    }
  }

  // Generate rich HTML for WebView display.
  //
  // options:
  //   target: "scriptable" (default) | "web"
  //     "web" is the desktop/server flow (tools/serve-results.js). Safari has
  //     no loadHTML size cliff, so that flow renders EVERY event on ONE page
  //     and sheds nothing — the paging and the shed ladder below are both
  //     Scriptable-only defences against a WebKit limit desktop does not have.
  //   page: 1-based page number for the Scriptable flow.
  //
  // Side effect: this.getResultsPageCount() reports how many pages the last
  // render planned, so presentRichResults can drive the paging loop.
  async generateRichHTML(results, options = {}) {
    // Fresh per-render registry for the open-url bridge: every map verify
    // link rendered below registers its real URL natively and embeds only
    // the returned id, so ids in this HTML always match the handler's map.
    this.resetMapVerifyUrls();
    // Same per-render pattern for the recurring-ICS export bridge: each
    // recurring card registers its event natively and embeds only the id.
    this.resetIcsExportEvents();
    const allEvents = this.getAllEventsFromResults(results);
    // Per-render payload budget: every card's debug JSON gets an equal share
    // of one document-wide constant, so page size stops scaling with the
    // number of events (see buildBudgetedEventJson).
    const budgetedCardCount = Array.isArray(allEvents) ? allEvents.length : 0;
    this._eventJsonBudgetReport = [];
    this._eventJsonBudgetBytes =
      this.computeEventJsonBudgetBytes(budgetedCardCount);
    // Same construction for the two merge diff renderings, but shared out
    // over the cards that actually RENDER a diff (only merges carry
    // _original) and over both renderings each of those cards emits — so a
    // run full of brand-new events never shrinks the allowance of the few
    // merges the owner has to adjudicate.
    const diffClaimCount =
      2 *
      Math.max(
        1,
        (Array.isArray(allEvents) ? allEvents : []).filter(
          (event) => event && event._original,
        ).length,
      );
    this._mergeDiffBudgetReport = [];
    this._mergeDiffRemainingBytes =
      ScriptableAdapter.MERGE_DIFF_TOTAL_BUDGET_BYTES;
    this._mergeDiffPerCardBytes = Math.min(
      Math.floor(
        ScriptableAdapter.MERGE_DIFF_TOTAL_BUDGET_BYTES / diffClaimCount,
      ),
      ScriptableAdapter.MERGE_DIFF_MAX_PER_CARD_BYTES,
    );
    const availableCalendars = await Calendar.forEvents();

    // Detect dark mode for better bar/low-light readability
    const isDarkMode = Device.isUsingDarkAppearance();
    const runContextLabel = this.formatRunContext(
      results.runContext || this.resolveRunContext(results),
    );
    const runIdLabel = results.savedRunId || results.sourceRunId || null;
    const runMetaLabel = runIdLabel
      ? `Run: ${runContextLabel} | ID: ${runIdLabel}`
      : `Run: ${runContextLabel}`;
    // Run identity handed to each event card's provenance/export-issue section
    const provenanceRunInfo = { runId: runIdLabel };
    const shouldShowLogs = results?._isDisplayingSavedRun === true;
    const runLogInfo = shouldShowLogs
      ? await this.loadRunLogsForDisplay(results)
      : null;
    const runPromptInfo = shouldShowLogs
      ? this.loadAiPromptsForDisplay(results, runLogInfo)
      : null;
    const logSectionHtml = shouldShowLogs
      ? this.buildRunLogSectionHtml(runLogInfo, runPromptInfo)
      : "";
    // EXECUTE FROM SAVED RUN — the explicit affordance. Rendered only for
    // phone saved-run displays ("" everywhere else), and hoisted so every
    // page of a paged run carries the same section.
    const savedRunExecuteSectionHtml = this.buildSavedRunExecuteSectionHtml(
      results,
      options,
    );
    // Per-render sources the Run Logs buttons read natively on tap. Always
    // called, so a live run clears whatever a previous saved-run render left.
    this.registerRunLogCopySources(runLogInfo, runPromptInfo);
    // Still parsed — the one-line run-health badge in the header is derived
    // from it. The two big "What Happened" / "What We Did" sections it used to
    // render are gone: the owner never used them.
    const runInsights = this.loadRunInsightsForDisplay(results, runLogInfo);
    const runHealthBadgeHtml = this.buildRunHealthBadgeHtml(
      runInsights,
      results,
    );
    const networkTruncationBannerHtml =
      this.buildNetworkTruncationBannerHtml(results);
    const headerLogoData = await this.loadHeaderLogoData();
    const headerLogoSrc = headerLogoData || HEADER_LOGO_URL;
    // Async section (reads the gathering-only venue queue for badge state),
    // pre-rendered here because the template below is synchronous.
    const newVenueSectionHtml =
      await this.generateNewVenueCandidateSection(results);

    // Per-run image reuse census for the venue-placeholder badge: the same
    // image URL on 3+ cards in one run is a venue's generic tile (e.g. Eagle
    // LA's MORE-INFO-Coming-Soon poster on 11 events), not any event's own
    // artwork. Pure URL counting across kept AND dropped cards — the tile
    // does not care which side of the bear check an event landed on — and no
    // filename/domain matching, ever. generateEventCard feature-detects the
    // map, so standalone card renders (tests, other callers) badge nothing.
    const imageUseCounts = new Map();
    const countImageUse = (candidate) => {
      const url =
        candidate && typeof candidate.image === "string"
          ? candidate.image.trim()
          : "";
      if (!url) return;
      imageUseCounts.set(url, (imageUseCounts.get(url) || 0) + 1);
    };
    allEvents.forEach(countImageUse);
    (Array.isArray(results.bearDroppedEvents)
      ? results.bearDroppedEvents
      : []
    ).forEach((entry) => countImageUse(entry && entry.event));
    this._repeatedImageCounts = imageUseCounts;
    const repeatedImageUrls = [...imageUseCounts].filter(
      ([, count]) => count >= 3,
    );
    if (repeatedImageUrls.length > 0) {
      console.log(
        `📱 Scriptable: 🖼️ ${repeatedImageUrls.length} image URL(s) appear on 3+ cards this run — badged as venue placeholder: ${repeatedImageUrls
          .map(([url, count]) => `${count}x ${url}`)
          .join(", ")}`,
      );
    }

    // Group events by intent actions (intent can differ from write action for overrides).
    // Each entry keeps its index into allEvents — which IS the index into
    // results.analyzedEvents (getAllEventsFromResults preserves order) — so a
    // card's bear-verdict buttons address the right event over the bridge.
    // Wave 6 splits two more piles out of the actionable sections so records
    // the run will NOT write stop reading as actionable bugs:
    //   saved    — already in the calendar (series match / merge no-op)
    //   withheld — visible but never written (recurring export / span fully
    //              past / junk title), reason chip on the card headline
    const newEvents = [];
    const mergeEvents = [];
    const conflictEvents = [];
    const savedEvents = [];
    const withheldEvents = [];

    allEvents.forEach((event, index) => {
      const entry = { event, index };
      const intent = this.normalizeIntentAction(event);
      // Conflicts stay in the review pile whatever else is true of them —
      // requiring review outranks the saved/withheld shelves.
      if (intent === "conflict" || intent === "missing_calendar") {
        conflictEvents.push(entry);
        return;
      }
      const placement = this.classifyEventForResultsSection(event);
      if (placement.section === "saved") {
        // A series-matched event matched an existing record — its card
        // belongs with the already-saved pile, never in the New section
        // whose framing is what re-offered saved series.
        savedEvents.push({ ...entry, sectionReason: placement.reason });
        return;
      }
      if (placement.section === "withheld") {
        withheldEvents.push({ ...entry, sectionReason: placement.reason });
        return;
      }
      if (intent === "merge") {
        mergeEvents.push(entry);
        return;
      }
      // "new" and the no-analysis fallback both land in the New pile.
      newEvents.push(entry);
    });

    // Kept events are, by definition, the cascade's "bear" verdicts: their
    // cards show that verdict active with a one-tap "Mark as not bear" beside
    // it. Saved-run display renders the verdict read-only (no execution).
    //
    // EXCEPT on the phone when the persistent verdict store is available
    // (feature-detected): review-then-execute is the whole point of opening a
    // Mac-scheduled run on the phone, so verdict taps in saved-run display
    // stay LIVE and persist to the store at tap time exactly like a live run
    // (recordBearOverrideAndReport → persistBearVerdictTap). The web target
    // has no chunkyscrape:// bridge and stays read-only. The flag is stashed
    // per-render so buildBearDroppedCards agrees, while direct callers (and
    // web renders) keep the read-only default.
    const savedRunVerdictTapsEnabled =
      results?._isDisplayingSavedRun === true &&
      options.target !== "web" &&
      typeof this.persistBearVerdictTap === "function";
    this._savedRunVerdictTapsEnabled = savedRunVerdictTapsEnabled;
    const keptCardsInteractive =
      results?._isDisplayingSavedRun !== true || savedRunVerdictTapsEnabled;
    const keptCard = (entry) => {
      // Duplicate-folding stamp (feature-detected, never required): a record
      // an upstream pass marked as the duplicate of a kept card renders as a
      // one-liner pointing at the kept card, not as a second full card.
      const foldedLine = this.buildDuplicateFoldedLineHtml(entry.event);
      if (foldedLine) return foldedLine;
      return this.generateEventCard(entry.event, provenanceRunInfo, {
        bearIdx: `k${entry.index}`,
        bearVerdict: "bear",
        interactive: keptCardsInteractive,
        sectionReason: entry.sectionReason || "",
      });
    };

    // Every card is built EXACTLY ONCE, up front, and the page template below
    // only ever slices these arrays. generateEventCard is not a pure function
    // — it registers map-verify/ICS-export ids natively and draws down the
    // shared merge-diff byte budget — so building a card twice would both
    // double-charge the budget and make the second render differ from the
    // first. Assembling a second page must never re-run it.
    const newCards = newEvents.map(keptCard);
    const mergeCards = mergeEvents.map(keptCard);
    const conflictCards = conflictEvents.map(keptCard);
    const savedCards = savedEvents.map(keptCard);
    const withheldCards = withheldEvents.map(keptCard);
    // Per-calendar batch export controls for the Withheld header — built
    // ONCE, after the cards (card build order owns the per-event export ids;
    // batch ids follow), and reused verbatim on every page like the other
    // hoisted section HTML.
    const withheldBatchIcsControlsHtml =
      this.buildWithheldBatchIcsControlsHtml(withheldEvents);
    const droppedCards = this.buildBearDroppedCards(results);
    // Same rule for the non-card sections: hoisted out of the template so
    // they are generated once and reused verbatim on every page.
    const proposalSectionHtml =
      this.generateSeriesChangeProposalSection(results);
    const hygieneSectionHtml = this.generateCalendarHygieneSection(results);
    const discoveredVenueSectionHtml =
      this.generateDiscoveredVenueSection(results);
    const discoverySectionHtml = this.generateDiscoverySection(results);

    const buildPage = (view) => `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Bear Event Scraper Results</title>
    <style>
        :root {
            /* Typography. NOTHING here may be a network request: WKWebView
               blocks first paint on an external stylesheet, so the Google
               Fonts stylesheet element that used to sit above this style
               block turned any stalled/blocked/slow font fetch into a white
               screen for as long as the request took to time out —
               indistinguishable from a crash. The system stack is already
               installed on the device, costs zero bytes and zero requests,
               and paints immediately. */
            --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;

            /* chunky.dad brand colors - light mode */
            --primary-color: #667eea;
            --secondary-color: #ff6b6b;
            --accent-color: #764ba2;
            --text-primary: #333;
            --text-secondary: #666;
            --text-inverse: #ffffff;
            --background-primary: #ffffff;
            --background-light: #f8f9ff;
            --gradient-primary: linear-gradient(135deg, var(--primary-color) 0%, var(--accent-color) 100%);
            --border-color: rgba(102, 126, 234, 0.1);
            --card-shadow: 0 4px 15px rgba(0,0,0,0.08);
            --card-hover-shadow: 0 8px 25px rgba(102, 126, 234, 0.15);
        }

        ${
          isDarkMode
            ? `
        :root {
            /* Dark mode overrides for better bar/low-light readability */
            --primary-color: #8b9cf7;
            --secondary-color: #ff8a8a;
            --accent-color: #9575cd;
            --text-primary: #e0e0e0;
            --text-secondary: #b0b0b0;
            --text-inverse: #1a1a1a;
            --background-primary: #2d2d2d;
            --background-light: #1a1a1a;
            --gradient-primary: linear-gradient(135deg, var(--primary-color) 0%, var(--accent-color) 100%);
            --border-color: rgba(139, 156, 247, 0.2);
            --card-shadow: 0 4px 15px rgba(0,0,0,0.3);
            --card-hover-shadow: 0 8px 25px rgba(139, 156, 247, 0.25);
        }
        `
            : ""
        }
        
        body {
            font-family: var(--font-sans);
            margin: 0;
            padding: 20px;
            background-color: var(--background-light);
            color: var(--text-primary);
            line-height: 1.6;
        }
        
        /* Global link styles */
        a {
            color: var(--primary-color);
            text-decoration: none;
            transition: color 0.2s ease;
        }
        
        a:hover {
            color: var(--accent-color);
            text-decoration: underline;
        }
        
        /* Compact header: logo + ONE informative line (run/id/counts). */
        .header {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            padding: 12px 16px;
            border-radius: 12px;
            margin-bottom: 14px;
            box-shadow: 0 4px 15px rgba(0,0,0,0.1);
            position: relative;
            overflow: hidden;
        }

        .header::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: radial-gradient(circle at 30% 70%, rgba(255, 255, 255, 0.1) 0%, transparent 50%),
                        radial-gradient(circle at 70% 30%, rgba(255, 255, 255, 0.05) 0%, transparent 50%);
            pointer-events: none;
        }
        
        .header-content {
            position: relative;
            z-index: 1;
            display: flex;
            align-items: center;
            gap: 12px;
        }

        .header-logo {
            width: 40px;
            height: 40px;
            border-radius: 10px;
            display: block;
            flex-shrink: 0;
        }

        .header-line {
            display: flex;
            flex-wrap: wrap;
            align-items: baseline;
            gap: 2px 10px;
            min-width: 0;
            line-height: 1.35;
        }

        .header-name {
            font-size: 15px;
            font-weight: 700;
        }

        .header-run-context {
            font-size: 11px;
            font-weight: 500;
            opacity: 0.85;
        }

        .header-counts {
            font-size: 12px;
            font-weight: 500;
            opacity: 0.95;
        }

        .header-counts .stat-value {
            font-weight: 700;
        }

        .header-health-badge {
            display: inline-block;
            font-size: 11px;
            font-weight: 600;
            padding: 2px 8px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.15);
            border: 1px solid rgba(255, 255, 255, 0.25);
        }

        .header-health-badge.warn {
            background: rgba(254, 202, 87, 0.25);
            border-color: rgba(254, 202, 87, 0.6);
        }
        
        .disclaimer {
            background: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 8px;
            padding: 15px;
            margin: 20px 0;
            text-align: center;
        }
        
        .disclaimer-content {
            color: var(--text-inverse);
            font-size: 14px;
            font-weight: 500;
            opacity: 0.9;
        }
        
        /* Compact controls bar: toggles + search + small action buttons in
           one row (the two toggle cards and the full-width slab buttons are
           gone). */
        .controls-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px 12px;
            background: var(--background-primary);
            border-radius: 10px;
            padding: 8px 12px;
            margin-bottom: 14px;
            box-shadow: var(--card-shadow);
            border: 1px solid var(--border-color);
        }

        .mini-toggle {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-size: 12px;
            font-weight: 500;
            color: var(--text-primary);
            cursor: pointer;
            -webkit-user-select: none;
            user-select: none;
        }

        .controls-search {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex: 1;
            min-width: 130px;
        }

        .controls-search input {
            flex: 1;
            min-width: 70px;
            padding: 5px 8px;
            border: 1px solid var(--border-color);
            border-radius: 6px;
            font-size: 12px;
            outline: none;
            font-family: var(--font-sans);
            background: var(--background-primary);
            color: var(--text-primary);
        }

        .action-buttons {
            display: flex;
            gap: 6px;
            margin-left: auto;
        }

        .mini-btn {
            padding: 4px 10px;
            font-size: 12px;
            font-weight: 600;
            background: var(--primary-color);
            color: var(--text-inverse);
            border: none;
            border-radius: 6px;
            cursor: pointer;
            font-family: var(--font-sans);
        }

        .mini-btn-quiet {
            background: var(--background-light);
            color: var(--text-secondary);
            border: 1px solid var(--border-color);
        }

        .section {
            background: var(--background-primary);
            border-radius: 15px;
            padding: 25px;
            margin-bottom: 20px;
            box-shadow: var(--card-shadow);
            border: 1px solid var(--border-color);
        }
        
        .section-header {
            display: flex;
            align-items: center;
            margin-bottom: 20px;
            padding-bottom: 15px;
            border-bottom: 2px solid var(--border-color);
        }
        
        .section-icon {
            font-size: 24px;
            margin-right: 10px;
        }
        
        .section-title {
            font-size: 20px;
            font-weight: 600;
            flex: 1;
        }
        
        .section-count {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            padding: 4px 12px;
            border-radius: 20px;
            font-size: 14px;
            font-weight: 600;
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }

        .log-copy-btn {
            margin-left: 10px;
            padding: 4px 10px;
            font-size: 12px;
            background: var(--primary-color);
            color: var(--text-inverse);
            border: none;
            border-radius: 8px;
            cursor: pointer;
            font-family: var(--font-sans);
            font-weight: 500;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }

        .log-copy-btn:hover {
            transform: translateY(-1px);
        }
        
        .event-card {
            background: var(--background-primary);
            border: 1px solid var(--border-color);
            border-radius: 12px;
            padding: 12px 14px;
            margin-bottom: 10px;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
            box-shadow: var(--card-shadow);
        }

        .event-card:hover {
            box-shadow: var(--card-hover-shadow);
            transform: translateY(-3px);
            border-color: var(--border-color);
        }

        /* Dropped-as-non-bear cards reuse the normal card so they read as real
           events; the accent stripe is the only visual difference. */
        .event-card.bear-dropped-card {
            border-left: 4px solid var(--secondary-color);
        }

        /* Wave 7 — dense default face: thumbnail + title + full date line +
           route line all visible with no tap, shrunk type/spacing instead of
           hidden content. The expander below holds only secondary material. */
        .event-headline {
            margin-bottom: 6px;
        }

        .event-headline-badges {
            margin-bottom: 4px;
        }

        .event-headline-main {
            display: flex;
            /* wrap so an expanded thumbnail can take a full-width row of its
               own (round 4: tap the image to enlarge it). The collapsed thumb
               is a fixed 64px slot, so nothing wraps in the default state. */
            flex-wrap: wrap;
            gap: 10px;
            align-items: flex-start;
        }

        .event-headline-body {
            /* Round 5 (owner: "Can the image still be to the left of the
               title... It was much better before at saving space"): basis 0,
               NOT auto. With the wrapping container round 4 added, an auto
               basis sized this block from its content, so any long
               title/date line wrapped the WHOLE block below the thumb and
               the image sat on top of the card. Basis 0 always shares the
               row with the fixed 64px thumb — image left, text right. */
            flex: 1 1 0;
            min-width: 0;
        }

        /* Default-visible thumbnail: fixed small vertical slot, object-fit
           cover — a giant poster can never blow up the card height. */
        .event-thumb {
            flex: 0 0 auto;
            cursor: pointer;
        }

        .event-thumb img {
            display: block;
            width: 64px;
            height: 88px;
            object-fit: cover;
            border-radius: 8px;
            border: 1px solid var(--border-color);
        }

        /* Tap-to-enlarge (owner: "Can the image get bigger when we press it
           too? Like description"): same in-page toggle pattern as the
           description clamp — toggleThumbSize flips this class, a second tap
           shrinks back. Expanded, the thumb takes a full-width row and the
           poster renders whole (contain, bounded height). */
        .event-thumb.thumb-expanded {
            flex: 1 1 100%;
            width: 100%;
            /* Round 6 (owner): the full-width breakout row renders ABOVE the
               title block — the thumb is first in the DOM, so the expanded
               state simply keeps DOM order (order: -1 pins it ahead of the
               text even if siblings ever gain explicit orders). Tapping
               again removes the class and the thumb returns to the compact
               left slot. */
            order: -1;
        }

        .event-thumb.thumb-expanded img {
            width: 100%;
            height: auto;
            max-height: 70vh;
            object-fit: contain;
        }

        .event-thumb.thumb-expanded .event-thumb-badge {
            max-width: none;
        }

        .venue-placeholder-thumb img {
            filter: grayscale(1);
            opacity: 0.5;
        }

        .event-thumb-badge {
            max-width: 64px;
            font-size: 9px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-top: 2px;
            line-height: 1.2;
        }

        .event-headline-meta {
            display: flex;
            flex-wrap: wrap;
            gap: 4px 12px;
            font-size: 13px;
            color: var(--text-primary);
            margin-top: 2px;
        }

        /* Atomic datetime halves (owner: "can it magically move the whole
           end date to the next line?"): each start/end datetime is one
           nowrap unit, so a narrow screen breaks at the separator and the
           whole end datetime jumps to the next line instead of splitting
           after the date. */
        .dt-nowrap {
            white-space: nowrap;
        }

        /* UTC verification, folded from the old debug expander onto the date
           area of the face — smaller, muted, no block of its own. */
        .event-headline-utc {
            font-size: 10px;
            color: var(--text-secondary);
        }

        /* Target-calendar chip, folded from the old debug expander into the
           face badges row. */
        .calendar-chip {
            display: inline-block;
            font-size: 10px;
            font-weight: 600;
            padding: 2px 7px;
            border-radius: 10px;
            margin: 2px;
            background: var(--background-light);
            color: var(--text-secondary);
            border: 1px solid var(--border-color);
        }

        .no-end-note {
            color: var(--text-secondary);
            font-style: italic;
        }

        /* Compact route line: bar • short address • pin link. */
        .event-route-line {
            font-size: 12px;
            color: var(--text-secondary);
            margin-top: 3px;
            word-break: break-word;
        }

        .route-sep {
            opacity: 0.6;
        }

        /* Every route-line part is a tappable bridge link (owner: "make the
           bar, address, and coordinates be links"). */
        .event-route-line .map-verify-link {
            color: var(--primary-color);
            text-decoration: none;
        }

        /* Compact write tag on the face (the expander's "Intent … • Write …"
           note, compressed to a badge). */
        .badge-write {
            background: var(--background-light);
            color: var(--text-secondary);
            border: 1px solid var(--border-color);
        }

        .badge-write::before {
            content: "✍️ ";
        }

        /* One muted line standing in for all the merge rows that changed
           nothing (owner: the merge section should just be the changes). */
        .merge-noop-summary td {
            font-size: 11px;
            color: var(--text-secondary);
            font-style: italic;
        }

        .headline-reason-chip {
            display: inline-block;
            font-size: 11px;
            font-weight: 600;
            padding: 3px 8px;
            border-radius: 10px;
            margin: 2px;
            background: var(--background-light);
            color: var(--text-secondary);
            border: 1px solid var(--border-color);
        }

        /* Face controls: bear verdict pill + the event-builder icon side by
           side (owner: "Event builder top right? Or next to bear verdict?"). */
        .event-face-controls {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            margin: 2px 0 4px;
        }

        /* Description on the face, CSS-clamped; tapping toggles the clamp
           (owner: "Description starts smaller and I can tap to expand it"). */
        .event-desc {
            font-size: 13px;
            color: var(--text-primary);
            margin: 4px 0;
            white-space: pre-line;
            cursor: pointer;
        }

        .event-desc.clamped {
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
        }

        /* Side-by-side link chips with meaningful labels (owner: "Instagram,
           tickets, etc., links are side by side? And show the actual link
           name? Plus btw we're missing some links like gmaps"). */
        .event-links-row {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            margin: 6px 0;
        }

        .event-link-chip {
            display: inline-block;
            font-size: 12px;
            font-weight: 500;
            padding: 3px 9px;
            border-radius: 12px;
            background: var(--background-light);
            border: 1px solid var(--border-color);
            color: var(--primary-color);
            text-decoration: none;
            max-width: 60vw;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        /* ONE container style for the card's collapsible subsections (owner:
           "Calendar notes preview … look weird compared to merge comparison
           … it's like they have an extra container around them"). */
        .card-subsection {
            margin-top: 10px;
            border: 1px solid var(--border-color);
            border-radius: 10px;
            padding: 8px 10px;
            background: var(--background-primary);
        }

        .card-subsection > summary,
        .card-subsection-title {
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
            color: var(--primary-color);
            -webkit-user-select: none;
            user-select: none;
        }

        /* Truthful diff-state chip on the merge comparison header. */
        .merge-diff-chip {
            font-size: 12px;
            font-weight: 600;
            margin-left: 8px;
        }

        .merge-diff-none {
            color: var(--text-secondary);
        }

        .merge-diff-changed {
            color: #ff9500;
        }

        /* Line view's collapsed no-op rows summary. */
        .line-noop-summary {
            color: var(--text-secondary);
            font-style: italic;
        }

        /* Round 4: the per-card debug expander is dissolved — UTC and the
           calendar target live on the face, provenance rows fold into the
           merge table, and the raw JSON stays embedded (hidden) for Raw mode
           and the copy button. */

        .duplicate-folded-line {
            font-size: 12px;
            color: var(--text-secondary);
            padding: 6px 12px;
            margin-bottom: 8px;
            border-left: 3px solid var(--border-color);
            background: var(--background-light);
            border-radius: 6px;
        }

        .section-blurb {
            font-size: 12px;
            color: var(--text-secondary);
            margin-bottom: 12px;
        }

        /* Collapsed dropped pile: the summary row doubles as the section
           header, chevron on the right so the count chip stays put. */
        .bear-dropped-details > summary {
            display: flex;
            align-items: center;
            cursor: pointer;
            padding-bottom: 15px;
            border-bottom: 2px solid var(--border-color);
            margin-bottom: 20px;
            list-style: none;
        }

        .bear-dropped-details > summary::-webkit-details-marker {
            display: none;
        }

        .bear-dropped-details > summary::after {
            content: "▸";
            margin-left: 8px;
            color: var(--text-secondary);
        }

        .bear-dropped-details[open] > summary::after {
            content: "▾";
        }

        .bear-dropped-hint {
            font-size: 12px;
            color: var(--text-secondary);
            margin-left: 10px;
        }

        /* Venue placeholder tile: greyed, badged, still viewable in full. */
        .venue-placeholder-image .image-container img {
            filter: grayscale(1);
            opacity: 0.5;
        }

        .venue-placeholder-badge {
            font-size: 11px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-bottom: 4px;
        }

        /* Bear verdict: both directions on every card, active one filled.
           Wave 7 shrinks it to an icon-scale inline toggle (owner feedback:
           "bear verdict takes up too much space") — same handlers, same
           ids, the button words visually hidden, not removed. */
        .bear-verdict-row {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            flex-wrap: wrap;
            margin: 0 0 6px 0;
            padding: 2px 8px;
            background: var(--background-light);
            border: 1px solid var(--border-color);
            border-radius: 999px;
        }

        .bear-verdict-label {
            font-size: 9px;
            font-weight: 600;
            letter-spacing: 0.06em;
            text-transform: uppercase;
            color: var(--text-secondary);
        }

        .bear-verdict-btn {
            font-family: var(--font-sans);
            font-size: 14px;
            line-height: 1;
            font-weight: 600;
            padding: 3px 8px;
            border-radius: 999px;
            border: 1px solid var(--border-color);
            background: var(--background-primary);
            color: var(--text-secondary);
            cursor: pointer;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }

        /* Accessible words for the icon toggle, off-screen not deleted. */
        .bear-verdict-btn-text {
            position: absolute;
            width: 1px;
            height: 1px;
            overflow: hidden;
            clip: rect(0 0 0 0);
            white-space: nowrap;
        }

        .bear-verdict-btn:hover:not(:disabled) {
            transform: translateY(-1px);
            border-color: var(--primary-color);
            color: var(--text-primary);
        }

        .bear-verdict-btn.is-active {
            border-color: transparent;
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
        }

        .bear-verdict-btn[data-bear-act="mark-bear"].is-active {
            background: #34c759;
        }

        .bear-verdict-btn[data-bear-act="mark-not-bear"].is-active {
            background: var(--secondary-color);
        }

        .bear-verdict-btn:disabled {
            cursor: default;
            opacity: 0.75;
        }

        .bear-verdict-note {
            font-size: 11px;
            color: var(--text-secondary);
            flex: 1 1 100%;
        }

        .event-title {
            font-size: 16px;
            font-weight: 600;
            margin-bottom: 2px;
            color: var(--text-primary);
            line-height: 1.3;
            font-family: var(--font-sans);
        }

        /* ONE row format for field data: merge decisions, provenance and the
           calendar-notes preview all render this table (field | value |
           source/outcome | reason). */
        .field-rows-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 11px;
            table-layout: fixed;
        }

        .field-rows-table th {
            text-align: left;
            font-size: 10px;
            text-transform: uppercase;
            letter-spacing: 0.04em;
            color: var(--text-secondary);
            padding: 4px 6px;
            border-bottom: 1px solid var(--border-color);
        }

        .field-rows-table td {
            padding: 4px 6px;
            border-bottom: 1px solid var(--border-color);
            vertical-align: top;
            word-break: break-word;
        }

        .field-rows-table th:nth-child(1),
        .field-row-field { width: 20%; }
        .field-rows-table th:nth-child(2),
        .field-row-value { width: 38%; }
        .field-rows-table th:nth-child(3),
        .field-row-source { width: 22%; }
        .field-rows-table th:nth-child(4),
        .field-row-reason { width: 20%; color: var(--text-secondary); }

        .field-row-field small {
            color: var(--text-secondary);
        }

        .field-row-was {
            font-size: 10px;
            color: var(--text-secondary);
            margin-top: 2px;
        }

        .field-row-missing {
            color: var(--text-secondary);
        }

        /* The merge table's two-column change rows: field | calendar has →
           would become, with the merge's reason as a line under the values. */
        .change-table th:nth-child(1),
        .change-table .field-row-field { width: 26%; }
        .change-table th:nth-child(2),
        .field-row-change { width: 74%; }
        .change-was, .change-scraped { font-size: 10px; color: var(--text-secondary); }
        .change-scraped { font-style: italic; }
        .change-now { font-weight: 600; }
        .change-note { font-weight: 400; font-size: 10px; color: var(--text-secondary); }
        .change-why { font-size: 10px; color: var(--text-secondary); margin-top: 2px; }
        .change-warn .change-why { color: #ff3b30; }
        .merge-bookkeeping-summary td { color: var(--text-secondary); font-style: italic; }

        .field-row-flow {
            opacity: 0.7;
        }
        
        .event-details {
            display: flex;
            flex-direction: column;
            gap: 8px;
            font-size: 14px;
            color: var(--text-secondary);
            font-family: var(--font-sans);
        }
        
        .event-detail {
            display: flex;
            align-items: flex-start;
            gap: 8px;
        }
        
        .event-detail span:first-child {
            font-size: 16px;
            min-width: 24px;
            text-align: center;
        }
        
        .event-metadata {
            background: var(--background-primary);
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 10px;
            margin-top: 10px;
            font-size: 13px;
        }
        
        .metadata-item {
            display: flex;
            margin-bottom: 5px;
        }
        
        .metadata-label {
            font-weight: 500;
            margin-right: 8px;
            color: var(--text-secondary);
            min-width: 80px;
        }
        
        .action-badge {
            display: inline-block;
            padding: 4px 10px;
            border-radius: 15px;
            font-size: 12px;
            font-weight: 500;
            margin-bottom: 10px;
        }
        
        .badge-new {
            background: var(--gradient-primary);
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }
        
        .badge-new::before {
            content: "➕ ";
        }
        
        .badge-merge {
            background: linear-gradient(45deg, var(--primary-color), var(--secondary-color));
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }
        
        .badge-merge::before {
            content: "🔀 ";
        }
        
        .badge-conflict {
            background: var(--secondary-color);
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(255, 107, 107, 0.3);
        }
        
        .badge-conflict::before {
            content: "⚠️ ";
        }
        
        .badge-warning {
            background: var(--secondary-color);
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(255, 107, 107, 0.3);
        }
        
        .badge-warning::before {
            content: "⚠️ ";
        }
        
        .badge-error {
            background: var(--secondary-color);
            color: var(--text-inverse);
            box-shadow: 0 2px 8px rgba(255, 107, 107, 0.3);
        }
        
        .badge-error::before {
            content: "❌ ";
        }

        .write-action-note {
            margin: -4px 0 10px;
            font-size: 12px;
            color: var(--text-secondary);
        }
        
        .conflict-info {
            background: ${isDarkMode ? "rgba(255, 193, 7, 0.1)" : "#fff3cd"};
            border: 1px solid ${isDarkMode ? "rgba(255, 193, 7, 0.3)" : "#ffeaa7"};
            border-radius: 8px;
            padding: 10px;
            margin-top: 10px;
            font-size: 13px;
            color: ${isDarkMode ? "#ffc107" : "#856404"};
        }
        
        .existing-info {
            background: ${isDarkMode ? "rgba(23, 162, 184, 0.1)" : "#d1ecf1"};
            border: 1px solid ${isDarkMode ? "rgba(23, 162, 184, 0.3)" : "#bee5eb"};
            border-radius: 8px;
            padding: 10px;
            margin-top: 10px;
            font-size: 13px;
            color: ${isDarkMode ? "#17a2b8" : "#0c5460"};
        }
        
        .empty-state {
            text-align: center;
            padding: 40px;
            color: var(--text-secondary);
            font-family: var(--font-sans);
        }
        
        .error-item {
            background: rgba(255, 107, 107, 0.1);
            border: 1px solid rgba(255, 107, 107, 0.3);
            border-radius: 12px;
            padding: 15px;
            margin-bottom: 10px;
            font-size: 14px;
            color: var(--secondary-color);
            font-family: var(--font-sans);
            font-weight: 500;
        }
        
        .calendar-status {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 10px;
            background: #f0f0f0;
            border-radius: 8px;
            margin-bottom: 10px;
        }
        
        .status-icon {
            font-size: 20px;
        }
        
        .notes-preview {
            background: ${isDarkMode ? "#242424" : "#f8f8f8"};
            border-left: 3px solid var(--primary-color);
            padding: 12px;
            margin-top: 10px;
            font-size: 13px;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            line-height: 1.6;
            max-height: 280px;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            color: var(--text-primary);
        }
        
        .diff-view {
            border: 1px solid var(--border-color);
            border-radius: 8px;
            background: var(--background-primary);
            position: relative;
        }

        /* Shared chrome that used to be repeated as an inline style="" on
           every copy button, every merge-table cell and every line-diff row.
           At ~200 bytes a copy and ~2400 table cells per big run that
           repetition alone was ~300 KB of the 3198 KB page. */
        .copy-json-btn {
            padding: 4px 8px;
            font-size: 11px;
            background: var(--primary-color);
            color: var(--text-inverse);
            border: none;
            border-radius: 8px;
            cursor: pointer;
            font-family: var(--font-sans);
            font-weight: 500;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
        }

        .raw-json {
            font-size: 11px;
            background: #333;
            color: #fff;
            padding: 10px;
            border-radius: 5px;
            overflow-x: auto;
        }

        .payload-cap-note {
            font-size: 11px;
            color: var(--warn-color);
            margin-bottom: 6px;
            line-height: 1.5;
        }

        .cmp-table {
            width: 100%;
            font-size: 12px;
            border-collapse: collapse;
            table-layout: auto;
        }

        .cmp-table th,
        .cmp-table td {
            padding: 5px;
            border-bottom: 1px solid var(--border-color);
            word-wrap: break-word;
            overflow-wrap: break-word;
            word-break: break-word;
            color: var(--text-primary);
            text-align: left;
        }

        .cmp-table th { vertical-align: bottom; }
        .cmp-table td.cmp-field { vertical-align: top; }
        .cmp-table td.cmp-field small { color: var(--text-secondary); }
        .cmp-table th.cmp-flow,
        .cmp-table td.cmp-flow {
            text-align: center;
            font-size: 16px;
            color: var(--primary-color);
            word-break: normal;
        }
        .cmp-table td.cmp-result { text-align: center; }

        .notes-line { margin: 2px 0; }
        .notes-line strong { color: #666; }

        /* "…+N chars" affordance on a truncated diff value. */
        .cmp-more {
            color: var(--text-secondary);
            font-size: 10px;
            white-space: nowrap;
        }

        .notes-preview strong {
            font-weight: 600;
            color: var(--text-primary);
        }
        
        details {
            background: ${isDarkMode ? "rgba(255, 255, 255, 0.05)" : "rgba(255, 255, 255, 0.5)"};
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 5px;
            transition: all 0.2s ease;
        }
        
        details summary {
            padding: 5px 10px;
            font-weight: 500;
            user-select: none;
            outline: none;
            list-style: none;
        }
        
        details summary::-webkit-details-marker {
            display: none;
        }
        
        details summary:before {
            content: '▶';
            display: inline-block;
            margin-right: 5px;
            transition: transform 0.2s ease;
        }
        
        details[open] summary:before {
            transform: rotate(90deg);
        }
        
        details summary:hover {
            background: ${isDarkMode ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.05)"};
            border-radius: 5px;
        }
        
        details[open] {
            background: ${isDarkMode ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.8)"};
        }
        
        details[open] summary {
            border-bottom: 1px solid var(--border-color);
            margin-bottom: 10px;
        }

        /* Event description styling for readability */
        .event-description {
            background: ${isDarkMode ? "rgba(102, 126, 234, 0.12)" : "#f0f8ff"};
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 8px;
            margin-top: 8px;
            color: var(--text-primary);
        }

        /* Cleaner, larger image presentation */
        .event-image {
            margin: 10px 0 12px 0;
            text-align: center;
        }
        .event-image img {
            width: 100%;
            max-width: 560px;
            max-height: 340px;
            height: auto;
            border-radius: 12px;
            object-fit: cover;
            box-shadow: 0 4px 12px ${isDarkMode ? "rgba(0,0,0,0.35)" : "rgba(0,0,0,0.15)"};
            border: 2px solid var(--border-color);
            transition: transform 0.2s ease;
        }
        .event-image img:hover { transform: scale(1.01); }

        /* Line-by-line diff styling - dark-mode friendly */
        .diff-line { 
            padding: 6px 8px; 
            margin: 3px 0; 
            border-left: 3px solid; 
            border-radius: 4px; 
            font-family: 'SF Mono', Monaco, 'Courier New', monospace;
            word-wrap: break-word;
            overflow-wrap: break-word;
            word-break: break-all;
            max-width: 100%;
            overflow-x: auto;
        }
        .diff-meta { color: var(--text-secondary); font-size: 10px; }
        .diff-header { color: var(--text-secondary); font-size: 11px; margin-bottom: 4px; font-weight: bold; }
        .diff-sep { border-top: 1px solid var(--border-color); margin: 8px 0 4px 0; }
        .diff-added {
            background: ${isDarkMode ? "rgba(52, 208, 88, 0.12)" : "#e6ffec"};
            border-left-color: #34d058;
            color: ${isDarkMode ? "#c8facc" : "#166534"};
        }
        .diff-removed {
            background: ${isDarkMode ? "rgba(215, 58, 73, 0.14)" : "#ffeef0"};
            border-left-color: #d73a49;
            color: ${isDarkMode ? "#ffb3ba" : "#7f1d1d"};
        }
        .diff-context {
            background: ${isDarkMode ? "rgba(255, 193, 7, 0.12)" : "#fff3cd"};
            border-left-color: #ffc107;
            color: ${isDarkMode ? "#ffe08a" : "#7a5e00"};
        }
        .diff-same {
            background: ${isDarkMode ? "rgba(3, 102, 214, 0.14)" : "#f1f8ff"};
            border-left-color: #0366d6;
            color: ${isDarkMode ? "#9ecbff" : "#0b3e86"};
        }
        .diff-ignored {
            background: ${isDarkMode ? "rgba(219, 171, 9, 0.16)" : "#fff5b4"};
            border-left-color: #dbab09;
            color: ${isDarkMode ? "#ffe79a" : "#7a5e00"};
        }
        .diff-merged {
            background: ${isDarkMode ? "rgba(52, 208, 88, 0.14)" : "#e6ffec"};
            border-left-color: #34d058;
            color: ${isDarkMode ? "#bbf7d0" : "#166534"};
        }
        
        /* Responsive Design */
        @media (max-width: 768px) {
            body {
                padding: 10px;
            }
            
            .header {
                padding: 10px 12px;
                margin-bottom: 12px;
            }

            .header-logo {
                width: 36px;
                height: 36px;
            }

            .section {
                padding: 15px;
            }
            
            .event-card {
                margin-bottom: 15px;
            }
            
            .event-title {
                font-size: 16px;
            }
            
            .event-detail {
                font-size: 13px;
                padding: 6px 0;
            }
            
            .raw-display {
                font-size: 11px;
                max-height: 200px;
            }
            
            .diff-view {
                padding: 8px !important;
            }
        }
        
        @media (max-width: 480px) {
            .diff-view {
                padding: 6px !important;
            }
        }
        
        details pre {
            margin: 0;
            font-family: 'SF Mono', Monaco, 'Courier New', monospace;
        }
        
        .coordinates {
            font-family: monospace;
            font-size: 12px;
            color: var(--text-secondary);
        }
        
        .raw-display {
            display: none;
            background: ${isDarkMode ? "#1e1e1e" : "#f8f8f8"};
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 15px;
            margin-top: 10px;
            font-family: monospace;
            font-size: 12px;
            line-height: 1.4;
            white-space: pre-wrap;
            max-height: 300px;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            color: var(--text-primary);
        }

        .log-details {
            margin-top: 10px;
        }

        .discovery-output {
            background: ${isDarkMode ? "#1e1e1e" : "#f8f8f8"};
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 12px;
            font-family: monospace;
            font-size: 12px;
            line-height: 1.5;
            white-space: pre-wrap;
            max-height: 300px;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            color: var(--text-primary);
        }

        .disc-tab-btn {
            padding: 4px 12px;
            background: var(--background-light);
            border: 1px solid var(--border-color);
            border-radius: 6px;
            font-size: 12px;
            cursor: pointer;
            font-family: var(--font-sans);
            color: var(--text-primary);
            transition: all 0.2s ease;
        }

        .disc-tab-btn.disc-tab-active {
            background: var(--primary-color);
            color: var(--text-inverse);
            border-color: var(--primary-color);
        }

        .log-empty {
            color: var(--text-secondary);
            font-size: 14px;
        }

        /* Injected by applyResultsHtmlSizeGuard when the page is over budget. */
        .results-size-warning {
            margin: 0;
            padding: 12px 16px;
            background: ${isDarkMode ? "rgba(255, 204, 128, 0.15)" : "rgba(239, 108, 0, 0.12)"};
            color: ${isDarkMode ? "#ffcc80" : "#ef6c00"};
            font-size: 13px;
            line-height: 1.5;
            font-weight: 600;
        }

        /* Per-event provenance section (built by event-provenance.js) */
        /* Round 4: the 🔍 Provenance section is dissolved into the merge
           table; only the export-issue control (now on the card actions row)
           keeps its classes — the exportProvenanceIssue handler walks them. */
        .provenance-export {
            margin-top: 10px;
        }

        /* Round 4: the export control rides the card actions row — no top
           margin there, and its reveal area may take the full row width. */
        .event-actions-row .provenance-export {
            margin-top: 0;
        }

        .event-actions-row .provenance-export-area {
            min-width: 260px;
        }

        .provenance-export-btn {
            padding: 4px 10px;
            font-size: 11px;
            background: var(--primary-color);
            color: var(--text-inverse);
            border: none;
            border-radius: 8px;
            cursor: pointer;
            font-family: var(--font-sans);
            font-weight: 500;
        }

        .provenance-export-text {
            width: 100%;
            box-sizing: border-box;
            margin-top: 8px;
            font-family: monospace;
            font-size: 10px;
            background: var(--background-light);
            color: var(--text-primary);
            border: 1px solid var(--border-color);
            border-radius: 8px;
            padding: 8px;
        }

        .provenance-export-status {
            font-size: 11px;
            font-weight: 600;
            color: var(--primary-color);
            margin-top: 4px;
        }

        .event-card.raw-mode .event-details,
        .event-card.raw-mode .event-metadata,
        .event-card.raw-mode .existing-info,
        .event-card.raw-mode .conflict-info,
        .event-card.raw-mode details:not(.raw-json-details) {
            display: none !important;
        }
        
        .event-card.raw-mode .raw-display {
            display: block;
        }
        
        .event-card.raw-mode {
            background: #1e1e1e;
            border-color: #333;
        }
        
        .event-card.raw-mode .event-title {
            color: #fff;
            font-family: monospace;
            font-size: 14px;
        }
        
        .event-card.raw-mode .action-badge {
            background: #333;
            border: 1px solid #555;
        }
    </style>
</head>
<body>
    ${networkTruncationBannerHtml}
    <!-- Compact header (owner: "The main title card at the top is HUGE for
         what it shows … Don't remove the cool logo though!"): the logo stays,
         shrunk inline, and the text is ONE informative line — run context/id,
         then the three counts that used to be giant stat tiles. The counts
         keep their .stat-value spans because the page's copyRawOutput /
         exportAsJSON read them by that class. -->
    <div class="header">
        <div class="header-content">
            <img src="${headerLogoSrc}"
                 alt="chunky.dad logo" class="header-logo">
            <div class="header-line">
                <span class="header-name">chunky.dad</span>
                <span class="header-run-context">${runMetaLabel}</span>
                <span class="header-counts"><span class="stat-value">${results.totalEvents}</span> found · <span class="stat-value">${results.bearEvents}</span> bear${results.duplicatesRemoved > 0 ? ` (−${results.duplicatesRemoved} dupes)` : ""} · <span class="stat-value">${results.calendarEvents}</span> calendar action${results.calendarEvents === 1 ? "" : "s"}${results.calendarEvents === 0 ? " (dry run)" : ""}</span>
                ${runHealthBadgeHtml}
            </div>
        </div>
    </div>

    <!-- One compact controls bar (owner: "The buttons take up almost the
         whole screen which is crazy"): the two toggle cards and the two
         full-width slab buttons collapse into small inline controls. Same
         ids and onclick handlers as before — only the chrome shrank. -->
    <div class="controls-bar">
        <label class="mini-toggle" title="Raw display mode"><input type="checkbox" id="displayToggle" onchange="toggleDisplayMode()"><span class="mini-toggle-label">Raw</span></label>
        <label class="mini-toggle" title="Show images"><input type="checkbox" id="sfwToggle" onchange="toggleImages()" checked><span class="mini-toggle-label">Images</span></label>
        <span class="controls-search">🔍<input type="text" id="searchInput" placeholder="Search events..." onkeyup="filterEvents()"><button onclick="clearSearch()" class="mini-btn mini-btn-quiet" title="Clear search">✕</button></span>
        <div class="action-buttons">
            <button onclick="copyRawOutput()" class="mini-btn" title="Copy raw output">📋 Raw</button>
            <button onclick="exportAsJSON()" class="mini-btn" title="Copy JSON export">📄 JSON</button>
        </div>
    </div>

    ${savedRunExecuteSectionHtml}
    ${view.pagerTopHtml}${
      view.newCards.length > 0
        ? `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">✨</span>
            <span class="section-title">New Events to Add</span>
            <span class="section-count">${view.newCountLabel}</span>
        </div>
        ${view.newCards.join("")}
    </div>
    `
        : ""
    }
    
    ${
      view.mergeCards.length > 0
        ? `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">🔀</span>
            <span class="section-title">Events to Merge (Adding Info)</span>
            <span class="section-count">${view.mergeCountLabel}</span>
        </div>
        ${view.mergeCards.join("")}
    </div>
    `
        : ""
    }
    
    ${
      view.conflictCards.length > 0
        ? `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">⚠️</span>
                            <span class="section-title">Events Requiring Review</span>
            <span class="section-count">${view.conflictCountLabel}</span>
        </div>
        ${view.conflictCards.join("")}
    </div>
    `
        : ""
    }

    ${
      view.savedCards.length > 0
        ? `
    <div class="section">
        <details class="bear-dropped-details saved-noop-details">
            <summary class="bear-dropped-summary">
                <span class="section-icon">✅</span>
                <span class="section-title">Already Saved (No Action)</span>
                <span class="section-count">${view.savedCountLabel}</span>
                <span class="bear-dropped-hint">collapsed — tap to review</span>
            </summary>
            <div class="section-blurb">These matched what the calendar already has — a saved series, or a merge with nothing new to add. Nothing will be written.</div>
            ${view.savedCards.join("")}
        </details>
    </div>
    `
        : ""
    }

    ${
      view.withheldCards.length > 0
        ? `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">⏸️</span>
            <span class="section-title">Withheld (Not Written)</span>
            ${withheldBatchIcsControlsHtml}
            <span class="section-count">${view.withheldCountLabel}</span>
        </div>
        <div class="section-blurb">Kept visible but never written this run — each card's headline chip says why (recurring series save via ICS, span fully past, junk title).</div>
        ${view.withheldCards.join("")}
    </div>
    `
        : ""
    }

    ${
      results.errors && results.errors.length > 0
        ? `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">❌</span>
            <span class="section-title">Errors</span>
            <span class="section-count">${results.errors.length}</span>
        </div>
        ${results.errors
          .map(
            (error) => `
            <div class="error-item">${this.escapeHtml(error)}</div>
        `,
          )
          .join("")}
    </div>
    `
        : ""
    }
    
    ${
      allEvents.length === 0 &&
      !results.parserResults?.some((r) => r.discoveryOnly)
        ? `
    <div class="section">
        <div class="empty-state">
            <div style="font-size: 48px; margin-bottom: 20px;">🔍</div>
            <div>No events found to process</div>
        </div>
    </div>
    `
        : ""
    }

    ${proposalSectionHtml}${hygieneSectionHtml}${view.droppedSectionHtml}

    ${discoveredVenueSectionHtml}

    ${newVenueSectionHtml}

    ${discoverySectionHtml}

    ${logSectionHtml}
    ${view.pagerBottomHtml}
    <script>
        // Discovered-venue copy buttons signal native via a custom-scheme
        // navigation intercepted by shouldAllowRequest (set before present()) —
        // the same battle-tested webview→native pattern as the review UI. The
        // nonce makes each tap a distinct navigation so repeat taps still fire.
        // The snippet text itself stays native-side, keyed by venue index.
        window.__venueCopyNonce = 0;
        function copyVenueEntry(btn) {
            var venueIndex = btn ? (btn.getAttribute('data-venue-index') || '') : '';
            window.location.href = 'chunkyscrape://act?a=copy-venue&id=' +
                encodeURIComponent(venueIndex) + '&n=' + (window.__venueCopyNonce++);
        }
        function markVenueEntryCopied(venueIndex) {
            try {
                var btn = document.querySelector('.venue-copy-btn[data-venue-index="' + venueIndex + '"]');
                if (btn) {
                    btn.textContent = '✅ Copied!';
                    setTimeout(function () { btn.textContent = '📋 Copy parser entry'; }, 2000);
                }
            } catch (ignore) {}
        }

        // Manual bear/not-bear override buttons use the same chunkyscrape://
        // navigation bridge (shouldAllowRequest, set before present()); the
        // per-tap nonce keeps repeat taps firing as distinct navigations.
        window.__bearOverrideNonce = 0;
        function markBearOverride(btn) {
            var idx = btn ? (btn.getAttribute('data-bear-idx') || '') : '';
            var act = btn ? (btn.getAttribute('data-bear-act') || '') : '';
            if (act !== 'mark-bear' && act !== 'mark-not-bear') return;
            window.location.href = 'chunkyscrape://act?a=' + encodeURIComponent(act) +
                '&id=' + encodeURIComponent(idx) + '&n=' + (window.__bearOverrideNonce++);
        }
        // Feedback flips which of the card's two verdict buttons reads as
        // active, so the tile always shows the verdict that will be saved.
        function markBearOverrideDone(idx, act) {
            try {
                var buttons = document.querySelectorAll('.bear-override-btn[data-bear-idx="' + idx + '"]');
                for (var i = 0; i < buttons.length; i++) {
                    var isTapped = buttons[i].getAttribute('data-bear-act') === act;
                    if (isTapped) {
                        buttons[i].classList.add('is-active');
                    } else {
                        buttons[i].classList.remove('is-active');
                    }
                }
                var row = buttons.length > 0 ? buttons[0].closest('.bear-verdict-row') : null;
                if (row) {
                    row.setAttribute('data-bear-verdict', act === 'mark-bear' ? 'bear' : 'not-bear');
                    var note = row.querySelector('.bear-verdict-note');
                    if (!note) {
                        note = document.createElement('span');
                        note.className = 'bear-verdict-note';
                        row.appendChild(note);
                    }
                    note.textContent = act === 'mark-bear' ? 'Marked as bear ✓ (applied when you close this view)' : 'Marked as not bear ✓ (applied when you close this view)';
                }
            } catch (ignore) {}
        }

        // "Execute this run's writes" (saved-run display only) uses the same
        // chunkyscrape:// navigation bridge. The tap only ARMS execution —
        // the writes happen native-side AFTER this sheet is dismissed, behind
        // a fresh live-calendar re-analysis and an explicit confirmation.
        window.__savedRunExecNonce = 0;
        function requestSavedRunExecute(btn) {
            window.location.href = 'chunkyscrape://act?a=execute-run&n=' +
                (window.__savedRunExecNonce++);
        }
        function markSavedRunExecuteArmed() {
            try {
                var btn = document.getElementById('saved-run-execute-btn');
                if (btn) {
                    btn.textContent = '✅ Armed — swipe this sheet down to re-analyze against the live calendar and confirm';
                }
            } catch (ignore) {}
        }

        // "Queue for bars data" buttons use the same chunkyscrape://
        // navigation bridge (shouldAllowRequest, set before present()); the
        // per-tap nonce keeps repeat taps firing as distinct navigations.
        window.__venueQueueNonce = 0;
        function queueVenueCandidate(btn) {
            var idx = btn ? (btn.getAttribute('data-nvq-index') || '') : '';
            window.location.href = 'chunkyscrape://act?a=queue-venue&id=' +
                encodeURIComponent(idx) + '&n=' + (window.__venueQueueNonce++);
        }
        function markVenueCandidateQueued(idx, timesSeen) {
            try {
                var btn = document.querySelector('.venue-queue-btn[data-nvq-index="' + idx + '"]');
                if (btn) {
                    btn.textContent = 'Queued ✓ (seen ' + timesSeen + ' times)';
                    btn.disabled = true;
                }
            } catch (ignore) {}
        }

        // Map verify links: a plain https href would navigate this WebView
        // away (shouldAllowRequest returns true for normal URLs), so the
        // links route through the same chunkyscrape:// bridge — native looks
        // the real URL up by id and opens Safari ON TOP of the results
        // sheet. Per-tap nonce keeps repeat taps firing as distinct
        // navigations; returning false cancels the default '#' navigation.
        window.__mapVerifyNonce = 0;
        function openMapVerify(el) {
            var id = el ? (el.getAttribute('data-map-url-id') || '') : '';
            window.location.href = 'chunkyscrape://act?a=open-url&id=' +
                encodeURIComponent(id) + '&n=' + (window.__mapVerifyNonce++);
            return false;
        }

        // "Save recurring (.ics)" buttons ride the same chunkyscrape://
        // navigation bridge (shouldAllowRequest, set before present()); the
        // ICS itself is built native-side from the registered event — only
        // the integer id travels. Per-tap nonce keeps repeat taps firing.
        window.__icsExportNonce = 0;
        function exportRecurringIcs(btn) {
            var id = btn ? (btn.getAttribute('data-ics-export-id') || '') : '';
            window.location.href = 'chunkyscrape://act?a=export-ics&id=' +
                encodeURIComponent(id) + '&n=' + (window.__icsExportNonce++);
        }

        // "💾 ICS (N)" section-header buttons: the whole calendar's batch of
        // new-series exports as ONE .ics, same bridge, same nonce pattern —
        // the batch is built native-side from the registered id.
        function exportBatchIcs(btn) {
            var id = btn ? (btn.getAttribute('data-ics-batch-id') || '') : '';
            window.location.href = 'chunkyscrape://act?a=export-ics-batch&id=' +
                encodeURIComponent(id) + '&n=' + (window.__icsExportNonce++);
        }

        // Inline OSM map toggle — pure page JS, no bridge. Lazy by design:
        // the iframe src is only assigned on the FIRST tap (no map tiles
        // load until asked), later taps just show/hide the already-loaded
        // frame. OpenStreetMap embed because it is keyless and matches the
        // Nominatim geocoding stack the scraper already uses; Google Maps
        // embeds require an API key.
        function toggleCandidateMap(btn) {
            try {
                var target = document.getElementById(btn.getAttribute('data-map-target') || '');
                if (!target) return;
                if (target.style.display === 'none') {
                    // Lazy: every iframe in the container (OSM + the legacy
                    // Google embed) gets its src from its own data-map-embed
                    // only on the first reveal — nothing loads until then.
                    var frames = target.tagName === 'IFRAME'
                        ? [target]
                        : target.querySelectorAll('iframe');
                    for (var i = 0; i < frames.length; i++) {
                        if (!frames[i].getAttribute('src')) {
                            frames[i].setAttribute('src', frames[i].getAttribute('data-map-embed') || '');
                        }
                    }
                    target.style.display = 'block';
                    btn.textContent = '🗺️ Hide maps';
                } else {
                    target.style.display = 'none';
                    btn.textContent = '🗺️ Show maps';
                }
            } catch (ignore) {}
        }

        function copyDiscoveryText(btn) {
            const encoded = btn.getAttribute('data-encoded') || '';
            let text = '';
            try {
                text = decodeURIComponent(encoded);
            } catch (e) {
                console.error('copyDiscoveryText: failed to decode data', e);
                alert('Could not decode graph data for copying.');
                return;
            }
            copyTextWithFeedback(text, btn, null);
        }

        function switchDiscoveryTab(btn, tabId) {
            const parser = btn.closest('.discovery-parser');
            if (!parser) return;
            parser.querySelectorAll('.disc-tab-btn').forEach(b => b.classList.remove('disc-tab-active'));
            parser.querySelectorAll('.disc-tab-panel').forEach(t => { t.style.display = 'none'; });
            btn.classList.add('disc-tab-active');
            const panel = document.getElementById(tabId);
            if (panel) panel.style.display = 'block';
        }

        function toggleDisplayMode() {
            const toggle = document.getElementById('displayToggle');
            const eventCards = document.querySelectorAll('.event-card');
            // Raw mode is the first moment the debug dump is actually looked
            // at, so that is when the compact payload gets re-indented.
            if (toggle && toggle.checked) prettyPrintCardPayloads();

            eventCards.forEach(card => {
                if (toggle.checked) {
                    card.classList.add('raw-mode');
                } else {
                    card.classList.remove('raw-mode');
                }
            });
        }

        // Description clamp toggle (pure page JS, no bridge): the face
        // description starts CSS-clamped to ~2 lines; tapping it expands,
        // tapping again re-clamps.
        function toggleDescClamp(el) {
            try { el.classList.toggle('clamped'); } catch (ignore) {}
        }

        // Thumbnail size toggle (round 4, same pattern: pure page JS, no
        // bridge): tapping the face thumbnail enlarges it to a full-width
        // contained poster; a second tap shrinks it back to the 64px slot.
        function toggleThumbSize(el) {
            try { el.classList.toggle('thumb-expanded'); } catch (ignore) {}
        }
        
        function toggleDiffView(button, safeEventId) {
            const safeEventKey = String(safeEventId || '');
            const tableView = document.getElementById('table-view-' + safeEventKey);
            const lineView = document.getElementById('line-view-' + safeEventKey);
            if (!tableView || !lineView) {
                return;
            }
            
            // Check current state - table view is visible if display is not 'none'
            const isTableVisible = tableView && tableView.style.display !== 'none';
            
            if (isTableVisible) {
                // Switch to line view
                if (tableView) tableView.style.display = 'none';
                if (lineView) lineView.style.display = 'block';
                button.textContent = 'Switch to Table View';
            } else {
                // Switch to table view
                if (tableView) tableView.style.display = 'block';
                if (lineView) lineView.style.display = 'none';
                button.textContent = 'Switch to Line View';
            }
        }
        
        function toggleComparisonSection(safeEventId) {
            const safeEventKey = String(safeEventId || '');
            const content = document.getElementById('comparison-content-' + safeEventKey);
            const icon = document.getElementById('expand-icon-' + safeEventKey);
            const diffToggle = document.getElementById('diff-toggle-' + safeEventKey);
            
            if (content && content.style.display === 'none') {
                content.style.display = 'block';
                if (icon) icon.textContent = '▼';
                if (diffToggle) diffToggle.style.display = 'block';
            } else {
                if (content) content.style.display = 'none';
                if (icon) icon.textContent = '▶';
                if (diffToggle) diffToggle.style.display = 'none';
            }
        }
        
        // Run Logs buttons: the log text is no longer embedded in this page
        // (it was ~450 KB of a file already on disk), so the copy happens
        // natively over the chunkyscrape:// bridge and flashes the button back
        // through markLogsCopied.
        function requestNativeLogCopy(mode) {
            window.location.href = 'chunkyscrape://act?a=copy-logs&id=' + encodeURIComponent(mode);
        }

        function markLogsCopied(mode) {
            const button = document.querySelector('[data-log-copy-mode="' + mode + '"]');
            if (button) showCopySuccess(button);
        }

        function copyLogs() {
            requestNativeLogCopy('full');
        }

        function copyCompactLogs() {
            requestNativeLogCopy('compact');
        }

        // Same move for the prompt bodies (~225 KB as an attribute): native
        // owns the list and presents the picker on top of this sheet.
        function showAiPromptPicker() {
            window.location.href = 'chunkyscrape://act?a=ai-prompts';
        }

        function copyTextWithFeedback(text, button, onSuccess) {
            if (!text) return;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(() => {
                    if (typeof onSuccess === 'function') onSuccess();
                    if (button) showCopySuccess(button);
                }).catch(err => {
                    console.error('Modern clipboard failed, trying fallback: ', err);
                    const fallbackSucceeded = copyToClipboardFallback(text, button);
                    if (fallbackSucceeded && typeof onSuccess === 'function') onSuccess();
                });
            } else {
                const fallbackSucceeded = copyToClipboardFallback(text, button);
                if (fallbackSucceeded && typeof onSuccess === 'function') onSuccess();
            }
        }

        function copyRawOutput() {
            // Get all event cards
            prettyPrintCardPayloads();
            const eventCards = document.querySelectorAll('.event-card');
            let rawOutput = '';
            
            // Add header
            rawOutput += '🐻 BEAR EVENT SCRAPER - RAW OUTPUT\\n';
            rawOutput += '=' + '='.repeat(50) + '\\n\\n';
            
            // Add summary stats (compact header counts; defensive because
            // the header can be reshaped without this copy path noticing)
            const statValues = document.querySelectorAll('.stat-value');
            const totalEvents = statValues[0] ? statValues[0].textContent : '?';
            const bearEvents = statValues[1] ? statValues[1].textContent : '?';
            const calendarActions = statValues[2] ? statValues[2].textContent : '?';
            
            rawOutput += \`📊 SUMMARY:\\\\n\`;
            rawOutput += \`Total Events: \${totalEvents}\\\\n\`;
            rawOutput += \`Bear Events: \${bearEvents}\\\\n\`;
            rawOutput += \`Calendar Actions: \${calendarActions}\\\\n\\\\n\`;
            
            // Process each event
            eventCards.forEach((card, index) => {
                const title = card.querySelector('.event-title')?.textContent || 'Untitled Event';
                const rawData = card.querySelector('.raw-display')?.textContent || 'No raw data available';
                
                rawOutput += \`EVENT \${index + 1}: \${title}\\\\n\`;
                rawOutput += '-'.repeat(60) + '\\n';
                rawOutput += rawData + '\\n\\n';
            });
            
            // Copy to clipboard with fallback support
            const button = document.querySelector('button[onclick="copyRawOutput()"]');
            
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(rawOutput).then(() => {
                    if (button) showCopySuccess(button);
                }).catch(err => {
                    console.error('Modern clipboard failed, trying fallback: ', err);
                    copyToClipboardFallback(rawOutput, button);
                });
            } else {
                copyToClipboardFallback(rawOutput, button);
            }
        }
        
        function filterEvents() {
            const searchTerm = document.getElementById('searchInput').value.toLowerCase();
            const eventCards = document.querySelectorAll('.event-card');
            const sections = document.querySelectorAll('.section');
            let visibleCount = 0;
            
            eventCards.forEach(card => {
                const title = card.querySelector('.event-title')?.textContent.toLowerCase() || '';
                const venue = card.querySelector('.event-detail span')?.textContent.toLowerCase() || '';
                const content = card.textContent.toLowerCase();
                
                const isVisible = searchTerm === '' || 
                                title.includes(searchTerm) || 
                                venue.includes(searchTerm) || 
                                content.includes(searchTerm);
                
                if (isVisible) {
                    card.style.display = 'block';
                    visibleCount++;
                } else {
                    card.style.display = 'none';
                }
            });
            
            // Update section visibility and counts
            sections.forEach(section => {
                const visibleCards = section.querySelectorAll('.event-card[style*="block"], .event-card:not([style*="none"])').length;
                const sectionCount = section.querySelector('.section-count');
                
                if (visibleCards > 0) {
                    section.style.display = 'block';
                    if (sectionCount) {
                        sectionCount.textContent = visibleCards;
                    }
                } else {
                    section.style.display = 'none';
                }
            });
            
            // Show/hide "no results" message
            let noResultsMsg = document.getElementById('noResultsMessage');
            if (visibleCount === 0 && searchTerm !== '') {
                if (!noResultsMsg) {
                    noResultsMsg = document.createElement('div');
                    noResultsMsg.id = 'noResultsMessage';
                    noResultsMsg.innerHTML = \`
                        <div style="
                            background: white;
                            border-radius: 15px;
                            padding: 40px;
                            margin-bottom: 20px;
                            box-shadow: 0 2px 10px rgba(0,0,0,0.05);
                            text-align: center;
                            color: #666;
                        ">
                            <div style="font-size: 48px; margin-bottom: 20px;">🔍</div>
                            <h3 style="margin: 0 0 10px 0; color: #333;">No events found</h3>
                            <p style="margin: 0; font-size: 14px;">Try adjusting your search terms or clearing the search.</p>
                        </div>
                    \`;
                    document.body.appendChild(noResultsMsg);
                }
                noResultsMsg.style.display = 'block';
            } else if (noResultsMsg) {
                noResultsMsg.style.display = 'none';
            }
        }
        
        function clearSearch() {
            document.getElementById('searchInput').value = '';
            filterEvents();
        }
        
        // Per-event "Export issue" (provenance section). WKWebView has no
        // reliable navigator.clipboard and no window.open, so: reveal a
        // readonly textarea holding the JSON (auto-selects on focus), attempt
        // the legacy execCommand copy, and tell the user which worked.
        function exportProvenanceIssue(button) {
            try {
                const wrapper = button.closest ? button.closest('.provenance-export') : button.parentElement;
                if (!wrapper) return;
                const area = wrapper.querySelector('.provenance-export-area');
                const textarea = wrapper.querySelector('.provenance-export-text');
                const status = wrapper.querySelector('.provenance-export-status');
                if (!area || !textarea || !status) return;

                let text = '';
                try {
                    text = decodeURIComponent(button.getAttribute('data-payload') || '');
                } catch (decodeError) {
                    text = button.getAttribute('data-payload') || '';
                }
                // The attribute carries COMPACT json (percent-encoding charges
                // 3 bytes per indent space). Re-indent for the textarea so what
                // the owner copies is the same readable payload as before.
                try {
                    text = JSON.stringify(JSON.parse(text), null, 2);
                } catch (reindentError) {
                    // Not parseable (older payload, or the error stub) - show as-is.
                }

                area.style.display = 'block';
                textarea.value = text;
                textarea.focus();
                textarea.select();
                if (textarea.setSelectionRange) {
                    textarea.setSelectionRange(0, textarea.value.length);
                }

                let copied = false;
                try {
                    copied = document.execCommand('copy');
                } catch (copyError) {
                    copied = false;
                }
                status.textContent = copied ? 'Copied ✓' : 'Select & copy above';
            } catch (error) {
                console.error('Export issue failed: ' + error);
            }
        }

        // Each card embeds its event JSON exactly ONCE, compact, in
        // .raw-display pre.raw-json. Both the pretty debug dump and the two
        // Copy JSON buttons are derived from that single payload in the DOM
        // instead of being three escaped copies in the HTML string.
        function prettyPrintCardPayloads() {
            const payloads = document.querySelectorAll('pre.raw-json');
            for (let i = 0; i < payloads.length; i++) {
                const pre = payloads[i];
                if (pre.getAttribute('data-pretty') === '1') continue;
                try {
                    pre.textContent = JSON.stringify(JSON.parse(pre.textContent), null, 2);
                } catch (error) {
                    // Leave the payload byte-for-byte as embedded.
                }
                pre.setAttribute('data-pretty', '1');
            }
        }

        // Copy semantics are unchanged from the old data-event-json attribute:
        // the same slimmed event, indented two spaces, minus _original at any
        // depth (the Merge Comparison table is where provenance is read).
        function readCardEventJSON(button) {
            const card = button && button.closest ? button.closest('.event-card') : null;
            const pre = card ? card.querySelector('pre.raw-json') : null;
            const text = pre ? pre.textContent : '';
            if (!text) return '';
            try {
                const parsed = JSON.parse(text, function (key, value) {
                    return key === '_original' ? undefined : value;
                });
                return JSON.stringify(parsed, null, 2);
            } catch (error) {
                return text;
            }
        }

        function copyEventJSON(button) {
            prettyPrintCardPayloads();
            const eventJSON = readCardEventJSON(button);

            // Try modern clipboard API first
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(eventJSON).then(() => {
                    showCopySuccess(button);
                }).catch(err => {
                    console.error('Modern clipboard failed, trying fallback: ', err);
                    copyToClipboardFallback(eventJSON, button);
                });
            } else {
                // Fallback for older WebViews
                copyToClipboardFallback(eventJSON, button);
            }
        }
        
        function copyToClipboardFallback(text, button) {
            try {
                // Create a temporary textarea element
                const textArea = document.createElement('textarea');
                textArea.value = text;
                textArea.style.position = 'fixed';
                textArea.style.left = '-999999px';
                textArea.style.top = '-999999px';
                document.body.appendChild(textArea);
                
                // Select and copy
                textArea.focus();
                textArea.select();
                
                const successful = document.execCommand('copy');
                document.body.removeChild(textArea);
                
                if (successful) {
                    showCopySuccess(button);
                    return true;
                } else {
                    throw new Error('execCommand failed');
                }
            } catch (err) {
                console.error('Fallback copy failed: ', err);
                // Show the JSON in an alert as last resort
                alert('Copy failed. Here is the JSON data:\\n\\n' + text.substring(0, 500) + (text.length > 500 ? '...' : ''));
                return false;
            }
        }
        
        function showCopySuccess(button) {
            const originalText = button.innerHTML;
                                    button.innerHTML = '✅ Copied!';
                        button.style.background = 'var(--secondary-color)';
            
            setTimeout(() => {
                button.innerHTML = originalText;
                button.style.background = 'var(--primary-color)';
            }, 2000);
        }
        
        function exportAsJSON() {
            prettyPrintCardPayloads();
            const eventCards = document.querySelectorAll('.event-card');
            const exportStats = document.querySelectorAll('.stat-value');
            const exportData = {
                timestamp: new Date().toISOString(),
                summary: {
                    totalEvents: exportStats[0] ? exportStats[0].textContent : '?',
                    bearEvents: exportStats[1] ? exportStats[1].textContent : '?',
                    calendarActions: exportStats[2] ? exportStats[2].textContent : '?'
                },
                events: []
            };
            
            eventCards.forEach(card => {
                const title = card.querySelector('.event-title')?.textContent || 'Untitled Event';
                const rawData = card.querySelector('.raw-display')?.textContent || '';
                const action = card.querySelector('.action-badge')?.textContent || 'UNKNOWN';
                
                // Try to parse raw data for structured information
                let eventData = { title, action, rawData };
                
                // Extract key information from the card
                const eventDetails = card.querySelectorAll('.event-detail');
                eventDetails.forEach(detail => {
                    const spans = detail.querySelectorAll('span');
                    if (spans.length >= 2) {
                        const key = spans[0].textContent.trim();
                        const value = spans[1].textContent.trim();
                        
                        // Map emoji keys to readable names
                        const keyMapping = {
                            '📍': 'venue',
                            '📅': 'date',
                            '🕐': 'time',
                            '📱': 'calendar',
                            '☕': 'tea',
                            '📸': 'instagram',
                            '👥': 'facebook',
                            '🌐': 'website',
                            '🗺️': 'googleMaps',
                            '💵': 'price'
                        };
                        
                        const mappedKey = keyMapping[key] || key;
                        eventData[mappedKey] = value;
                    }
                });
                
                exportData.events.push(eventData);
            });
            
            const jsonString = JSON.stringify(exportData, null, 2);
            
            // Copy to clipboard with fallback support
            const button = document.querySelector('button[onclick="exportAsJSON()"]');
            
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(jsonString).then(() => {
                    if (button) {
                        const originalText = button.innerHTML;
                        button.innerHTML = '✅ JSON Copied!';
                        button.style.background = 'var(--primary-color)';
                        
                        setTimeout(() => {
                            button.innerHTML = originalText;
                            button.style.background = 'var(--secondary-color)';
                        }, 2000);
                    }
                }).catch(err => {
                    console.error('Modern clipboard failed, trying fallback: ', err);
                    copyToClipboardFallback(jsonString, button);
                });
            } else {
                copyToClipboardFallback(jsonString, button);
            }
                }
                
        function toggleImages() {
            const toggle = document.getElementById('sfwToggle');
            // Round 4 fix: round 3's dense face renders images as .event-thumb,
            // but this handler still queried only .image-container — a class no
            // card emits anymore — so the Images checkbox silently did nothing.
            const imageContainers = document.querySelectorAll('.image-container, .event-thumb');
            
            imageContainers.forEach(container => {
                if (toggle.checked) {
                    container.style.display = 'block';
                } else {
                    container.style.display = 'none';
                }
            });
        }

        // -------------------------------------------------------------------
        // Liveness beacons (page → native, same chunkyscrape:// bridge every
        // other button uses; NEVER evaluateJavaScript on a presented WebView).
        //
        // A blank results sheet used to be unfalsifiable: generateRichHTML,
        // loadHTML and present() all return successfully whether WebKit
        // painted the page or its content process died, so the log read
        // exactly the same either way. These two navigations are the page
        // saying "I parsed" and "I painted". Their ABSENCE from the run log
        // is itself the diagnosis — see reportResultsPageLiveness.
        // -------------------------------------------------------------------
        var __beaconQueue = [];
        var __beaconDraining = false;

        function sendResultsBeacon(stage, detail) {
            __beaconQueue.push({ stage: stage, detail: detail });
            if (__beaconDraining) return;
            __beaconDraining = true;
            drainResultsBeacons();
        }

        // Serialized with a small gap: two location assignments in the same
        // task would collapse into one navigation and lose a beacon.
        function drainResultsBeacons() {
            if (!__beaconQueue.length) {
                __beaconDraining = false;
                return;
            }
            var next = __beaconQueue.shift();
            try {
                window.location.href = 'chunkyscrape://act?a=beacon&id=' +
                    encodeURIComponent(String(next.stage)) +
                    '&d=' + encodeURIComponent(String(next.detail == null ? '' : next.detail));
            } catch (error) {
                /* diagnostics must never break the page they are diagnosing */
            }
            setTimeout(drainResultsBeacons, 50);
        }

        // Initialize image display state on page load
        document.addEventListener('DOMContentLoaded', function() {
            toggleImages();
            sendResultsBeacon('dom-ready', document.querySelectorAll('.event-card').length + ' cards');
            // Two frames deep: the first callback can be scheduled before the
            // first paint, the second only runs after one has happened. If
            // rendering is blocked, this beacon never fires — which is the
            // distinction the log could not make before.
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(function() {
                    requestAnimationFrame(function() {
                        sendResultsBeacon('painted', (document.body ? document.body.scrollHeight : 0) + 'px');
                    });
                });
            }
            // One gesture-backed beacon, so "no beacons" can be told apart
            // from "programmatic navigation was suppressed": if the page is
            // visible enough to touch, this one gets through regardless.
            var interactionBeaconSent = false;
            document.addEventListener('touchstart', function() {
                if (interactionBeaconSent) return;
                interactionBeaconSent = true;
                sendResultsBeacon('interacted', 'first touch');
            }, true);
        });
    </script>
</body>
</html>
        `;

    this.logEventJsonBudgetReport();
    this.logMergeDiffBudgetReport();

    // ---------------------------------------------------------------------
    // One page or several?
    //
    // The whole-run page is assembled first. It is what the desktop flow
    // serves verbatim, it is what a small Scriptable run gets (identical to
    // the pre-pagination render), and its byte count is what tells the
    // paginator how much of the page is chrome and how much is cards.
    // ---------------------------------------------------------------------
    const pageableCards = [
      ...newCards.map((html) => ({ group: "new", html })),
      ...mergeCards.map((html) => ({ group: "merge", html })),
      ...conflictCards.map((html) => ({ group: "conflict", html })),
      ...savedCards.map((html) => ({ group: "saved", html })),
      ...withheldCards.map((html) => ({ group: "withheld", html })),
      ...droppedCards.map((html) => ({ group: "dropped", html })),
    ];
    const fullView = {
      pagerTopHtml: "",
      pagerBottomHtml: "",
      newCards,
      mergeCards,
      conflictCards,
      savedCards,
      withheldCards,
      newCountLabel: newEvents.length,
      mergeCountLabel: mergeEvents.length,
      conflictCountLabel: conflictEvents.length,
      savedCountLabel: savedEvents.length,
      withheldCountLabel: withheldEvents.length,
      droppedSectionHtml: droppedCards.length
        ? this.buildBearDroppedSectionHtml(
            droppedCards,
            this.bearDroppedEntryCount(results),
          )
        : "",
    };
    const fullHtml = buildPage(fullView);

    // Desktop Safari has no loadHTML cliff: it gets everything, on one page,
    // with nothing shed. Paging and shedding are both workarounds for a
    // WebKit-in-Scriptable limit, and applying them here only cost the owner
    // detail he could have had for free.
    if (this.resolveRenderTarget(options) === "web") {
      this._resultsPagePlan = null;
      this._resultsSizeReduction = null;
      return this.finalizeRenderedHtml(fullHtml);
    }

    const plan = this.planResultsPages(fullHtml, pageableCards);
    this._resultsPagePlan = plan;
    if (plan.pageCount <= 1) {
      // Unchanged single-page render: same string the pre-pagination code
      // produced, shed ladder and all.
      return this.finalizeRenderedHtml(
        this.applyResultsHtmlSizeGuard(fullHtml, budgetedCardCount),
      );
    }

    const requestedPage = Math.min(
      Math.max(1, Math.floor(Number(options && options.page) || 1)),
      plan.pageCount,
    );
    const slice = plan.pages[requestedPage - 1];
    const take = (group) =>
      slice.cards.filter((c) => c.group === group).map((c) => c.html);
    const pageNewCards = take("new");
    const pageMergeCards = take("merge");
    const pageConflictCards = take("conflict");
    const pageSavedCards = take("saved");
    const pageWithheldCards = take("withheld");
    const pageDroppedCards = take("dropped");
    const label = (shown, total) =>
      shown === total ? total : `${shown} of ${total}`;
    const pagerTopHtml = this.buildResultsPagerHtml(plan, requestedPage, false);
    const pagerBottomHtml = this.buildResultsPagerHtml(
      plan,
      requestedPage,
      true,
    );
    const pageHtml = buildPage({
      pagerTopHtml,
      pagerBottomHtml,
      newCards: pageNewCards,
      mergeCards: pageMergeCards,
      conflictCards: pageConflictCards,
      savedCards: pageSavedCards,
      withheldCards: pageWithheldCards,
      newCountLabel: label(pageNewCards.length, newEvents.length),
      mergeCountLabel: label(pageMergeCards.length, mergeEvents.length),
      conflictCountLabel: label(pageConflictCards.length, conflictEvents.length),
      savedCountLabel: label(pageSavedCards.length, savedEvents.length),
      withheldCountLabel: label(
        pageWithheldCards.length,
        withheldEvents.length,
      ),
      droppedSectionHtml: pageDroppedCards.length
        ? this.buildBearDroppedSectionHtml(
            pageDroppedCards,
            label(pageDroppedCards.length, this.bearDroppedEntryCount(results)),
          )
        : "",
    });
    console.log(
      `📱 Scriptable: 📄 Results page ${requestedPage}/${plan.pageCount} — ${slice.cards.length} of ${pageableCards.length} card(s), ${Math.round(ScriptableAdapter.utf8ByteLength(pageHtml) / 1024)} KB (budget ${Math.round(ScriptableAdapter.RESULTS_PAGE_BUDGET_BYTES / 1024)} KB/page).`,
    );
    // The shed ladder still runs, but as a BACKSTOP only: pagination bounds
    // the page by construction, so the ladder can now only fire for a single
    // card that is itself bigger than a whole page budget.
    return this.finalizeRenderedHtml(
      this.applyResultsHtmlSizeGuard(pageHtml, slice.cards.length),
    );
  }

  // LAST THING every render passes through. One unpaired surrogate anywhere in
  // this string makes WKWebView draw an empty document, so the page is swept
  // for them after every shed, banner and pager has had its say — nothing
  // downstream can reintroduce one. Fires almost never; when it does it says
  // so, because a silently repaired page is a bug that hides itself.
  finalizeRenderedHtml(html) {
    const swept = ScriptableAdapter.stripLoneSurrogates(html);
    if (swept.count > 0) {
      console.log(
        `📱 Scriptable: 🧹 Replaced ${swept.count} unpaired UTF-16 surrogate(s) in the results HTML with U+FFFD — WebKit renders an EMPTY document for a page containing one, at any size. Something upstream cut a string through the middle of an emoji.`,
      );
    }
    return swept.html;
  }

  // "scriptable" unless the caller explicitly asks for the web flow. Default
  // stays Scriptable so every existing bare call keeps its cliff defences.
  resolveRenderTarget(options) {
    const target = options && options.target ? String(options.target) : "";
    return target === "web" ? "web" : "scriptable";
  }

  // How many pages the last generateRichHTML render planned (1 when the run
  // fits on one page, or on the web flow, which never pages).
  getResultsPageCount() {
    const plan = this._resultsPagePlan;
    return plan && plan.pageCount > 1 ? plan.pageCount : 1;
  }

  // ---------------------------------------------------------------------
  // Size-driven pagination.
  //
  // Three separate attempts to name WebView.loadHTML's silent size cliff
  // (1923 KB → 960 KB → 800 KB) were all wrong, because each was anchored on
  // a page observed to FAIL rather than one observed to WORK. This stops
  // guessing where the cliff is and bounds the page by construction instead:
  // cards are packed onto a page until the next one would push it past a
  // budget far below anything that has ever failed, then a new page starts.
  //
  // Packing by BYTES, not by a fixed card count, is the point: one card is
  // not one unit of page weight (a merge card with diffs is many times a
  // plain new-event card), so "5 per page" bounds nothing. A 35-event run
  // becomes about 3 pages here, not 17.
  //
  // chrome = the whole-page bytes minus the sum of its cards. It is the same
  // on every page (header, CSS, controls, discovery/log sections, scripts),
  // so each page's card allowance is budget − chrome − pager.
  planResultsPages(fullHtml, pageableCards) {
    const budget = ScriptableAdapter.RESULTS_PAGE_BUDGET_BYTES;
    const totalBytes = ScriptableAdapter.utf8ByteLength(fullHtml);
    const sizedCards = pageableCards.map((card) => ({
      group: card.group,
      html: card.html,
      bytes: ScriptableAdapter.utf8ByteLength(card.html),
    }));
    const cardBytes = sizedCards.reduce((sum, card) => sum + card.bytes, 0);
    const chromeBytes = Math.max(0, totalBytes - cardBytes);
    // Signature of the CARDS only. Chrome is not constant across a review:
    // queueing a venue on page 1 shortens that section's markup, which would
    // otherwise enlarge the next page's card allowance and slide every
    // boundary — leaving a card that page 1 no longer shows and page 2 has
    // already passed. So the boundaries are computed once and pinned for as
    // long as the cards themselves are unchanged.
    const signature = `${sizedCards.length}:${cardBytes}`;
    const pinned = this._resultsPagePlan;
    if (pinned && pinned.signature === signature && pinned.bounds) {
      return {
        ...pinned,
        pages: pinned.bounds.map((bound) => ({
          cards: sizedCards.slice(bound[0], bound[1]),
          bytes:
            chromeBytes +
            sizedCards
              .slice(bound[0], bound[1])
              .reduce((sum, card) => sum + card.bytes, 0),
        })),
        chromeBytes,
        totalBytes,
      };
    }
    if (totalBytes <= budget || sizedCards.length <= 1) {
      return {
        pageCount: 1,
        pages: [{ cards: sizedCards, bytes: totalBytes }],
        bounds: [[0, sizedCards.length]],
        signature,
        chromeBytes,
        totalBytes,
        budget,
      };
    }

    // What is left for cards once the repeated chrome and the pager are paid
    // for. Floored so a run with unusually heavy chrome still makes progress
    // one card at a time instead of planning infinite empty pages — the shed
    // ladder is the backstop for that case.
    const allowance = Math.max(
      budget - chromeBytes - ScriptableAdapter.RESULTS_PAGER_RESERVE_BYTES,
      ScriptableAdapter.RESULTS_PAGE_MIN_CARD_ALLOWANCE_BYTES,
    );
    const pages = [];
    const bounds = [];
    let current = [];
    let currentBytes = 0;
    let start = 0;
    sizedCards.forEach((card, index) => {
      // Always at least one card per page: a single card larger than the
      // whole allowance gets a page to itself rather than an empty page.
      if (current.length > 0 && currentBytes + card.bytes > allowance) {
        pages.push({ cards: current, bytes: chromeBytes + currentBytes });
        bounds.push([start, index]);
        current = [];
        currentBytes = 0;
        start = index;
      }
      current.push(card);
      currentBytes += card.bytes;
    });
    if (current.length > 0) {
      pages.push({ cards: current, bytes: chromeBytes + currentBytes });
      bounds.push([start, sizedCards.length]);
    }

    console.log(
      `📱 Scriptable: 📄 Results split into ${pages.length} page(s): ${Math.round(totalBytes / 1024)} KB of page for ${sizedCards.length} card(s) is over the ${Math.round(budget / 1024)} KB per-page budget (chrome ${Math.round(chromeBytes / 1024)} KB, ${Math.round(allowance / 1024)} KB of cards per page). Every page is bounded by construction — no size threshold is being guessed at.`,
    );
    return {
      pageCount: pages.length,
      pages,
      bounds,
      signature,
      chromeBytes,
      totalBytes,
      budget,
      allowance,
    };
  }

  // Page navigation rides the SAME chunkyscrape:// bridge every other button
  // uses (shouldAllowRequest, assigned before present()). There is no API to
  // dismiss a presented WebView from native, so a tap only ARMS a page
  // natively and the page itself says so; the swipe-down that closes the
  // sheet is what hands control back, and presentRichResults re-presents.
  //
  // SWIPING DOWN IS "NEXT". Native arms page+1 before present(), so the plain
  // dismissal — the gesture that closes the sheet anyway — is the whole
  // forward path, and the last page's dismissal ends the review by itself.
  // That is why there is no "Page N+1 →" button any more: it did exactly what
  // the swipe already does, and having to press it and THEN swipe was the
  // complaint. The two buttons left are the two things a swipe cannot express:
  // go BACK, and STOP EARLY.
  buildResultsPagerHtml(plan, page, withScript) {
    const pageCount = plan.pageCount;
    const slice = plan.pages[page - 1] || { cards: [] };
    const before = plan.pages
      .slice(0, page - 1)
      .reduce((sum, p) => sum + p.cards.length, 0);
    const totalCards = plan.pages.reduce((sum, p) => sum + p.cards.length, 0);
    const first = totalCards === 0 ? 0 : before + 1;
    const last = before + slice.cards.length;
    const remaining = pageCount - page;
    const prevBtn =
      page > 1
        ? `<button type="button" class="results-pager-btn" onclick="gotoResultsPage(${page - 1})">← Page ${page - 1}</button>`
        : "";
    const doneBtn =
      remaining > 0
        ? `<button type="button" class="results-pager-btn is-done" onclick="finishResultsPaging()">✅ Done reviewing — skip the last ${remaining} page${remaining === 1 ? "" : "s"}</button>`
        : "";
    const hint =
      remaining > 0
        ? `Swipe this sheet down for page ${page + 1} — no button needed. Your 🐻 / 🚫 taps are kept across every page and applied once, at the end.`
        : "Last page. Swipe this sheet down to apply your 🐻 / 🚫 taps from every page and continue.";
    const nav = `
    <div class="results-pager">
        <div class="results-pager-label">Page ${page} of ${pageCount} · cards ${first}–${last} of ${totalCards}</div>
        <div class="results-pager-buttons">
            ${prevBtn}${doneBtn}
        </div>
        <div class="results-pager-hint">${hint}</div>
    </div>`;
    if (!withScript) return nav;
    return `${nav}
    <style>
        .results-pager { background: var(--background-primary); border: 1px solid var(--border-color); border-radius: 15px; padding: 16px 20px; margin-bottom: 20px; box-shadow: var(--card-shadow); }
        .results-pager-label { font-size: 14px; font-weight: 600; margin-bottom: 10px; }
        .results-pager-buttons { display: flex; flex-wrap: wrap; gap: 10px; }
        .results-pager-btn { padding: 10px 16px; border-radius: 8px; border: 1px solid var(--border-color); background: var(--background-light); color: var(--text-primary); font-family: var(--font-sans); font-size: 14px; font-weight: 600; cursor: pointer; }
        .results-pager-btn.is-primary { background: var(--primary-color); color: var(--text-inverse); border-color: transparent; }
        .results-pager-btn.is-done { background: var(--secondary-color); color: var(--text-inverse); border-color: transparent; }
        .results-pager-hint { font-size: 12px; color: var(--text-secondary); margin-top: 10px; }
        .results-pager-hint.is-armed { color: var(--primary-color); font-weight: 600; }
    </style>
    <script>
        // Paging bridge. The tap tells native which page to build next; the
        // hint below is updated by the PAGE itself (no evaluateJavaScript on
        // a presented web view — that is not a supported direction here), so
        // the instruction is on screen the instant the button is pressed.
        window.__pagerNonce = 0;
        function armResultsPager(message) {
            var hints = document.querySelectorAll('.results-pager-hint');
            for (var i = 0; i < hints.length; i++) {
                hints[i].textContent = message;
                hints[i].className = 'results-pager-hint is-armed';
            }
        }
        function gotoResultsPage(n) {
            armResultsPager('Page ' + n + ' is queued — swipe this sheet down to open it. Your taps are safe.');
            window.location.href = 'chunkyscrape://act?a=page&id=' +
                encodeURIComponent(String(n)) + '&n=' + (window.__pagerNonce++);
        }
        function finishResultsPaging() {
            armResultsPager('Finishing — swipe this sheet down to apply your taps and continue.');
            window.location.href = 'chunkyscrape://act?a=page-done&n=' + (window.__pagerNonce++);
        }
    </script>`;
  }

  buildRunLogSectionHtml(logInfo, promptInfo = null) {
    if (!logInfo) {
      return "";
    }
    const runLabel = logInfo.runId ? `run ${logInfo.runId}` : "this run";
    if (!logInfo.exists) {
      let emptyMessage = `No logs available for ${runLabel}.`;
      if (logInfo.reason === "missing-run-id") {
        emptyMessage = "No run ID available for log lookup.";
      } else if (logInfo.reason === "missing-log-file") {
        emptyMessage = `No log file found for ${runLabel}.`;
      } else if (logInfo.reason === "empty-log-file") {
        emptyMessage = `Log file for ${runLabel} is empty.`;
      } else if (logInfo.reason === "read-failed") {
        emptyMessage = `Log file for ${runLabel} could not be read.`;
      } else if (logInfo.reason === "icloud-sync-pending") {
        emptyMessage = `Log for ${runLabel} is still syncing from iCloud — reopen this run shortly.`;
      }
      return `
    <div class="section log-section">
        <div class="section-header">
            <span class="section-icon">LOG</span>
            <span class="section-title">Run Logs</span>
            <span class="section-count">0</span>
        </div>
        <div class="log-empty">${this.escapeHtml(emptyMessage)}</div>
    </div>
            `;
    }

    const totalLines = Number.isFinite(logInfo.totalLines)
      ? logInfo.totalLines
      : logInfo.shownLines || 0;
    const shownLines = Number.isFinite(logInfo.shownLines)
      ? logInfo.shownLines
      : totalLines;
    const summaryLabel = logInfo.truncated
      ? `Showing last ${shownLines} of ${totalLines} lines`
      : `Showing ${totalLines} lines`;
    const prompts = Array.isArray(promptInfo?.prompts)
      ? promptInfo.prompts
      : [];
    const promptCount = prompts.length;
    const promptCountBadge =
      promptCount > 0 ? ` • AI prompts: ${promptCount}` : "";
    const promptButtonHtml =
      promptCount > 0
        ? `<button onclick="showAiPromptPicker(this)" class="log-copy-btn" data-log-copy-mode="prompts">🤖 AI Prompts</button>`
        : "";

    // DELIVERY, not capability: the log text and the AI prompt bodies used to
    // be embedded in this section (a raw <pre> plus a data-ai-prompts
    // attribute) — together the single largest thing on a saved-run page, and
    // every byte of it was already sitting in a file on disk. The buttons now
    // ask native for the same content over the chunkyscrape:// bridge, which
    // reads the per-render registries registerRunLogCopySources() filled in.
    // Nothing the owner could do before is gone; only the copy in the HTML is.
    return `
    <div class="section log-section">
        <div class="section-header">
            <span class="section-icon">LOG</span>
            <span class="section-title">Run Logs</span>
            <span class="section-count">${totalLines}</span>
            <button onclick="copyLogs(this)" class="log-copy-btn" data-log-copy-mode="full">📋 Copy</button>
            <button onclick="copyCompactLogs(this)" class="log-copy-btn" data-log-copy-mode="compact">📋 Compact</button>
            ${promptButtonHtml}
        </div>
        <div class="log-empty">${this.escapeHtml(`${summaryLabel}${promptCountBadge}`)} — tap 📋 Copy to put the full log on the clipboard.</div>
    </div>
        `;
  }

  // Per-render sources for the Run Logs buttons. The page carries only the
  // button; the content lives here and is copied natively on tap, so the
  // HTML never has to hold a second copy of a 450 KB log file.
  // Always called (with nulls on a live run) so a previous render's log can
  // never leak into the next one's buttons.
  registerRunLogCopySources(logInfo, promptInfo) {
    this._runLogCopyText =
      logInfo && logInfo.exists && typeof logInfo.text === "string"
        ? logInfo.text
        : "";
    this._runAiPrompts = Array.isArray(promptInfo?.prompts)
      ? promptInfo.prompts
      : [];
  }

  // Native twin of the page's old compactifyLogs(): drops the full-prompt
  // dump lines, which are the bulk of a long run's log and are individually
  // retrievable through the 🤖 AI Prompts button.
  compactifyRunLogText(text) {
    return String(text || "")
      .split("\n")
      .filter(
        (line) =>
          !/🤖 AI Web: Full prompt \(extraction pass\)(?: \(\d+ chars\))?/.test(
            line,
          ),
      )
      .join("\n");
  }

  // Copy the run log natively (📋 Copy / 📋 Compact). Fire-and-forget from
  // shouldAllowRequest, which must return a bool synchronously.
  async copyRunLogAndReport(mode, webView) {
    const full = typeof this._runLogCopyText === "string" ? this._runLogCopyText : "";
    if (!full) {
      console.log(
        "📱 Scriptable: Run log copy requested but no log text is registered for this render",
      );
      return;
    }
    const text = mode === "compact" ? this.compactifyRunLogText(full) : full;
    try {
      Pasteboard.copy(text);
      console.log(
        `📱 Scriptable: Copied ${mode === "compact" ? "compact" : "full"} run log to clipboard (${text.length} chars)`,
      );
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to copy run log: ${error.message}`,
      );
      return;
    }
    try {
      await webView.evaluateJavaScript(
        `markLogsCopied(${JSON.stringify(String(mode))})`,
        false,
      );
    } catch (error) {
      /* button feedback is optional polish; the copy already happened */
    }
  }

  // 🤖 AI Prompts: native picker over the per-render prompt registry, then
  // Pasteboard.copy of the chosen prompt. Same "native UI on top of the
  // presented sheet" pattern the map-verify and ICS-export bridges use.
  async presentAiPromptPickerAndCopy(webView) {
    const prompts = Array.isArray(this._runAiPrompts) ? this._runAiPrompts : [];
    if (prompts.length === 0) {
      console.log(
        "📱 Scriptable: AI prompt picker requested but no prompts are registered for this render",
      );
      return;
    }
    const MAX_ACTIONS = 12;
    const shown = prompts.slice(0, MAX_ACTIONS);
    if (prompts.length > shown.length) {
      // No silent caps: say which ones the sheet could not list.
      console.log(
        `📱 Scriptable: AI prompt picker lists the first ${shown.length} of ${prompts.length} prompts — the remaining ${prompts.length - shown.length} are in the saved run log (📋 Copy)`,
      );
    }
    try {
      const alert = new Alert();
      alert.title = "AI Prompts";
      alert.message =
        prompts.length > shown.length
          ? `${prompts.length} prompts captured; showing the first ${shown.length}. Pick one to copy it to the clipboard.`
          : `${prompts.length} prompt${prompts.length === 1 ? "" : "s"} captured. Pick one to copy it to the clipboard.`;
      shown.forEach((entry, index) => {
        const pass = entry && entry.pass ? String(entry.pass) : `prompt ${index + 1}`;
        const chars = Number.isFinite(Number(entry?.chars))
          ? ` — ${Number(entry.chars)} chars`
          : "";
        alert.addAction(`${pass}${chars}`);
      });
      alert.addCancelAction("Cancel");
      const choice = await alert.presentSheet();
      if (choice < 0 || !shown[choice]) return;
      const promptText =
        typeof shown[choice].prompt === "string" ? shown[choice].prompt : "";
      if (!promptText) return;
      Pasteboard.copy(promptText);
      console.log(
        `📱 Scriptable: Copied AI prompt "${shown[choice].pass || choice}" to clipboard (${promptText.length} chars)`,
      );
      try {
        await webView.evaluateJavaScript('markLogsCopied("prompts")', false);
      } catch (error) {
        /* button feedback is optional polish; the copy already happened */
      }
    } catch (error) {
      console.warn(
        `📱 Scriptable: AI prompt picker failed: ${error.message}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Run-insight summary. The "What Happened" / "What We Did" sections this
  // used to render are gone (the owner never used them); what remains feeds
  // the one-line run-health badge in the results header.
  // ---------------------------------------------------------------------------

  // Parse a run log into the structured insight summary (business logic lives
  // in the shared run-log-summary module; this is just the environment glue).
  buildRunInsightsFromLogText(text) {
    try {
      const trimmed = typeof text === "string" ? text : "";
      if (!trimmed.trim()) {
        return {
          available: false,
          reason: "No log lines captured for this run.",
          summary: null,
        };
      }
      return {
        available: true,
        reason: null,
        summary: RunLogSummary.summarizeLogText(trimmed),
      };
    } catch (error) {
      return {
        available: false,
        reason: `Log summary failed: ${error.message}`,
        summary: null,
      };
    }
  }

  // Choose the insight data source: the saved run's log file when re-displaying
  // a saved run, otherwise the FileLogger's in-memory entries for the live run.
  loadRunInsightsForDisplay(results, logInfo = null) {
    try {
      if (results?._isDisplayingSavedRun) {
        if (logInfo?.exists) {
          return this.buildRunInsightsFromLogText(
            logInfo.fullText || logInfo.text || "",
          );
        }
        const runLabel = logInfo?.runId ? `run ${logInfo.runId}` : "this run";
        return {
          available: false,
          reason: `Log not found for ${runLabel} — crawl and decision details from the log are unavailable.`,
          summary: null,
        };
      }
      return this.buildRunInsightsFromLogText(
        logger.getLogText({ mode: "full" }),
      );
    } catch (error) {
      return {
        available: false,
        reason: `Log summary failed: ${error.message}`,
        summary: null,
      };
    }
  }

  // Full-width, unmissable, above everything: a run the network cut short must
  // never be mistaken for a complete one. It sits ABOVE the header rather than
  // inside it because the header scrolls past and the stat tiles below read
  // like a finished run. Empty string on a healthy run, so nothing changes.
  buildNetworkTruncationBannerHtml(results) {
    const truncation = results && results.networkTruncated;
    if (!truncation) return "";
    const hosts = Array.isArray(truncation.hosts) ? truncation.hosts : [];
    const skipped = Array.isArray(truncation.skippedParsers)
      ? truncation.skippedParsers
      : [];
    const skippedLine =
      skipped.length > 0
        ? `<div style="margin-top:6px; font-weight:400;">Never even started: ${this.escapeHtml(skipped.join(", "))}</div>`
        : "";
    return `<div style="background:#b3261e; color:#fff; padding:16px 18px; border-radius:12px; margin-bottom:16px; font-size:15px; font-weight:700; line-height:1.45; box-shadow:0 2px 10px rgba(0,0,0,0.25);">
        🛑 INCOMPLETE RUN — stopped by network loss
        <div style="margin-top:6px; font-weight:400;">Nothing reached the network for ${this.escapeHtml(String(truncation.idleSeconds))}s (${this.escapeHtml(String(truncation.failures))} failed calls across ${hosts.length} host${hosts.length === 1 ? "" : "s"}${hosts.length > 0 ? `: ${this.escapeHtml(hosts.join(", "))}` : ""}).</div>
        <div style="margin-top:6px; font-weight:400;">These results are PARTIAL and <strong>nothing has been written to the calendar</strong>. Rerun with service — every page and OCR result already fetched is cached, so it picks up from here.</div>
        ${skippedLine}
    </div>`;
  }

  // One-line run-health badge for the results-UI header, derived from the same
  // insight summary that feeds the What Happened/What We Did sections. The
  // verdict logic lives in run-log-summary.js; a failure here must never
  // block the results display, so this degrades to an empty string.
  buildRunHealthBadgeHtml(runInsights, results) {
    try {
      const signals = RunLogSummary.buildRunSignals(
        runInsights?.available ? runInsights.summary : null,
        results,
      );
      const health = RunLogSummary.evaluateRunHealth(signals, {
        errorsCount: (results?.errors || []).length,
      });
      const badgeText = RunLogSummary.formatRunHealthBadge(health);
      const variant = health.status === "warn" ? "warn" : "ok";
      return `<div class="header-health-badge ${variant}">${this.escapeHtml(badgeText)}</div>`;
    } catch (error) {
      console.log(
        `📱 Scriptable: Health badge build failed: ${error.message}`,
      );
      return "";
    }
  }

  // Round 4: the "🔍 Provenance" section is DISSOLVED (owner: "I don't like
  // the debug section, it should be folded in to the other parts right?").
  // Its merge-shaped rows fold into the merge comparison table through this
  // helper (same shared row format, same no-op collapse); its source URL
  // joins the face link chips; its parser/action meta line is dropped (the
  // card's tags already say both); its export-issue control moved to the
  // card actions row. Nothing is deleted from the run JSON.
  //
  // Only fields the comparison table does NOT already judge fold in
  // (`coveredFields`) — in practice the routing-only fields the comparison
  // excludes on purpose, like `city`. Classification keeps the truthful
  // no-changes doctrine: a folded row is a REAL outcome only when the
  // calendar side actually tracks the field AND the merge left it different
  // — "city | london | scraper | took scraped value (calendar had none)" is
  // a permanent pass-through (the calendar never stores city), so it joins
  // the "N fields unchanged" summary instead of flagging every merge as
  // changed forever. A failure here must never block a card: degrade to no
  // folded rows.
  buildFoldedProvenanceRecords(event, coveredFields) {
    try {
      const model = EventProvenance.buildProvenanceModel(event, {
        action: this.normalizeIntentAction(event),
      });
      if (!model.hasProvenance) return [];
      const calendarSide =
        event._original &&
        event._original.calendar &&
        typeof event._original.calendar === "object"
          ? event._original.calendar
          : {};
      const records = [];
      for (const row of model.rows) {
        if (coveredFields.has(row.field)) continue;
        const calendarTracks = Object.prototype.hasOwnProperty.call(
          calendarSide,
          row.field,
        );
        const changed =
          calendarTracks &&
          !EventProvenance.valuesEqual(
            row.field,
            row.finalValue,
            row.calendarValue,
          );
        const finalText = EventProvenance.formatValueText(row.finalValue);
        const scraperText = EventProvenance.formatValueText(row.scraperValue);
        const calendarText = EventProvenance.formatValueText(
          row.calendarValue,
        );
        const matchesScraper =
          Boolean(finalText) &&
          Boolean(scraperText) &&
          EventProvenance.valuesEqual(
            row.field,
            row.finalValue,
            row.scraperValue,
          );
        const matchesCalendar =
          Boolean(finalText) &&
          Boolean(calendarText) &&
          EventProvenance.valuesEqual(
            row.field,
            row.finalValue,
            row.calendarValue,
          );
        const sourceLabel =
          matchesScraper && matchesCalendar
            ? "both agree"
            : matchesScraper
              ? "scraper"
              : matchesCalendar
                ? "calendar"
                : finalText
                  ? "merged"
                  : "dropped";
        const bookkeeping = ScriptableAdapter.isBookkeepingComparisonField(row.field);
        const context = [sourceLabel, row.decisionText || ""].filter(Boolean).join(" — ");
        records.push({
          field: row.field,
          changed: changed && !bookkeeping,
          bookkeeping,
          bookkeepingChanged: bookkeeping && changed,
          context,
          html: this.buildChangeRowHtml({
            field: row.field,
            labelHtml: `<strong>${this.escapeHtml(ScriptableAdapter.getComparisonFieldLabel(row.field))}</strong>`,
            wasHtml: calendarText ? this.formatFieldRowValueHtml(row.calendarValue) : "",
            nowHtml: finalText ? this.formatFieldRowValueHtml(row.finalValue) : "",
            scrapedHtml: scraperText && !matchesScraper ? this.formatFieldRowValueHtml(row.scraperValue) : "",
            contextHtml: this.escapeHtml(context),
          }),
        });
      }
      return records;
    } catch (error) {
      // Diagnostics must never break the table they annotate.
      console.log(
        `📱 Scriptable: Folded provenance rows build failed for "${event?.title || "unknown"}": ${error.message}`,
      );
      return [];
    }
  }

  // The per-card "📤 Export issue" control, moved from the dissolved
  // provenance section to the card actions row. Same markup contract as
  // before — the exportProvenanceIssue page handler walks these exact
  // classes (.provenance-export wrapper → area/text/status). Degrades to ""
  // on hostile data instead of blocking the card.
  buildExportIssueControlHtml(event, runInfo = {}) {
    try {
      const options = {
        action: this.normalizeIntentAction(event),
        runId: runInfo.runId || null,
        timestamp: runInfo.timestamp || null,
      };
      const exportEncoded = encodeURIComponent(
        EventProvenance.buildExportIssueCompactJson(event, options),
      );
      return `<div class="provenance-export">
                <button type="button" class="provenance-export-btn" onclick="exportProvenanceIssue(this)" data-payload="${this.escapeHtml(exportEncoded)}">📤 Export issue</button>
                <div class="provenance-export-area" style="display: none;">
                    <textarea class="provenance-export-text" readonly rows="10" spellcheck="false" onfocus="this.select()"></textarea>
                    <div class="provenance-export-status"></div>
                </div>
            </div>`;
    } catch (error) {
      return "";
    }
  }

  // Generate HTML for the segments panel in discovery section
  generateDiscoverySegmentsPanel(safeId, segmentsByUrl) {
    const segmentUrlEntries = Object.entries(segmentsByUrl);
    if (segmentUrlEntries.length === 0)
      return { button: "", panel: "", totalSegments: 0 };

    const totalSegments = segmentUrlEntries.reduce(
      (sum, [, segs]) => sum + segs.length,
      0,
    );
    const urlBlocks = segmentUrlEntries
      .map(([url, segs]) => {
        const segmentItems = segs
          .map((seg) => {
            const imageHtml =
              Array.isArray(seg.imageUrls) && seg.imageUrls.length > 0
                ? `<div style="margin-top:8px; display:flex; gap:8px; overflow-x:auto; padding-bottom:4px;">
                        ${seg.imageUrls.map((img) => `<img src="${this.escapeHtml(img)}" style="height:80px; width:auto; border-radius:6px; border:1px solid var(--border-color); background:var(--background-primary); object-fit:cover;" onerror="this.style.display='none'">`).join("")}
                       </div>`
                : "";
            return `<div style="padding:8px; background:var(--background-light); border-left:3px solid var(--border-color); margin-bottom:6px; font-size:11px; font-family:monospace; border-radius:0 6px 6px 0;">
                    <div style="margin-bottom:4px;"><span style="opacity:0.6; font-weight:bold;">Segment ${seg.index} (${seg.lineCount} lines):</span></div>
                    <div style="line-height:1.4; color:var(--text-primary);">${this.escapeHtml(seg.preview)}</div>
                    ${imageHtml}
                </div>`;
          })
          .join("");
        return `<div style="margin-bottom:12px;">
                <div style="font-size:11px; font-family:monospace; opacity:0.7; margin-bottom:6px; word-break:break-all; border-bottom:1px solid var(--border-color); padding-bottom:2px;">${this.escapeHtml(url)} — ${segs.length} segment(s)</div>
                ${segmentItems}
            </div>`;
      })
      .join("");

    const button = `<button onclick="switchDiscoveryTab(this,'segments_${safeId}')" class="disc-tab-btn" data-tab="segments_${safeId}">Segments (${totalSegments})</button>`;
    const panel = `<div id="segments_${safeId}" class="disc-tab-panel" style="display:none">${urlBlocks}</div>`;
    return { button, panel, totalSegments };
  }

  // Discovered venue calendars (enrich-only ticket crawl): hosts whose sibling
  // events were dropped, with a paste-ready parser entry and a copy button.
  // The button signals native via the chunkyscrape:// scheme handled in
  // presentRichResults (shouldAllowRequest → Pasteboard.copy).
  generateDiscoveredVenueSection(results) {
    const venues = Array.isArray(results && results.discoveredVenueCalendars)
      ? results.discoveredVenueCalendars
      : [];
    if (venues.length === 0) return "";

    const venueBlocks = venues
      .map((venue, index) => {
        const sampleTitles = Array.isArray(venue.sampleTitles)
          ? venue.sampleTitles
          : [];
        const extraCount = venue.droppedCount - sampleTitles.length;
        const titlesText =
          sampleTitles.join(", ") +
          (extraCount > 0 ? `, … (+${extraCount} more)` : "");
        const viaText = venue.parentTitle
          ? ` — reached via ticket link from "${venue.parentTitle}"`
          : "";
        return `
        <div class="discovered-venue" style="margin-bottom:14px; padding:10px; background:var(--background-light); border-radius:8px;">
            <div style="font-weight:600; margin-bottom:4px;">${this.escapeHtml(venue.host)} <span style="font-weight:400; opacity:0.7;">— ${venue.droppedCount} event(s) found but not ingested (enrich-only ticket crawl)${this.escapeHtml(viaText)}</span></div>
            ${titlesText ? `<div style="font-size:12px; margin-bottom:6px; color:var(--text-secondary);">Titles: ${this.escapeHtml(titlesText)}</div>` : ""}
            <div style="display:flex; gap:6px; margin-bottom:6px; flex-wrap:wrap; align-items:center;">
                <button onclick="copyVenueEntry(this)" class="log-copy-btn venue-copy-btn" data-venue-index="${index}">📋 Copy parser entry</button>
                <span style="font-size:12px; color:var(--text-secondary);">To scrape this venue, paste into parsers[] in scraper-input.js</span>
            </div>
            <pre class="discovery-output">${this.escapeHtml(venue.parserEntrySnippet || "")}</pre>
        </div>`;
      })
      .join("");

    return `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">📋</span>
            <span class="section-title">Discovered Venue Calendars</span>
            <span class="section-count">${venues.length}</span>
        </div>
        ${venueBlocks}
    </div>
    `;
  }

  // Native-side snippet map for the chunkyscrape://copy-venue bridge: venue
  // index → paste-ready parser entry. Snippets never travel through the URL.
  collectVenueEntrySnippets(results) {
    const venues = Array.isArray(results && results.discoveredVenueCalendars)
      ? results.discoveredVenueCalendars
      : [];
    const snippets = {};
    venues.forEach((venue, index) => {
      if (venue && typeof venue.parserEntrySnippet === "string") {
        snippets[String(index)] = venue.parserEntrySnippet;
      }
    });
    return snippets;
  }

  // ---------------------------------------------------------------------------
  // Results-page liveness (results-UI → native, chunkyscrape:// bridge).
  // The page fires "dom-ready" once it has parsed and "painted" after its
  // first rendered frame. Before this existed, a white screen and a fully
  // reviewed page produced byte-identical logs — presentRichResults' catch
  // never fired either way, because nothing in the failure mode throws.
  // ---------------------------------------------------------------------------

  recordResultsPageBeacon(stage, detail, seen) {
    const label = String(stage || "unknown");
    if (Array.isArray(seen)) seen.push(label);
    const extra = detail ? ` (${detail})` : "";
    console.log(`📱 Scriptable: 🫀 Results page beacon: ${label}${extra}`);
  }

  // One verdict line per presentation. The interesting case is the empty one.
  reportResultsPageLiveness(seen) {
    const stages = Array.isArray(seen) ? seen : [];
    if (stages.indexOf("painted") >= 0) {
      console.log(
        `📱 Scriptable: ✅ Results page rendered on device (beacons: ${stages.join(", ")})`,
      );
      return;
    }
    if (stages.indexOf("interacted") >= 0) {
      // A touch reached the page, so it was on screen and alive; only the
      // unattended beacons were suppressed. Not a blank sheet.
      console.log(
        `📱 Scriptable: ✅ Results page was interacted with, but reported no painted frame (beacons: ${stages.join(", ")}) — unattended page→native navigation is being suppressed; the page itself rendered.`,
      );
      return;
    }
    if (stages.length > 0) {
      console.log(
        `📱 Scriptable: ⚠️ Results page parsed but never reported a painted frame (beacons: ${stages.join(", ")}) — the sheet was blank or blocked before first paint. Check for a stalled remote asset or a WebKit content-process termination.`,
      );
      return;
    }
    console.log(
      "📱 Scriptable: ⚠️ Results page never reported liveness — no beacon arrived at all, so WebKit did not run the page. That is a blank white sheet, not a reviewed one; treat any approval from this run as unverified.",
    );
  }

  // Copy one venue's parser entry natively and (best-effort) flash the button.
  // Called fire-and-forget from shouldAllowRequest, which must synchronously
  // return a bool — so the await lives here, not in the handler.
  async copyVenueEntryAndReport(snippet, venueIndex, webView) {
    try {
      Pasteboard.copy(snippet);
      console.log(
        `📱 Scriptable: Copied discovered-venue parser entry #${venueIndex} to clipboard`,
      );
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to copy venue parser entry: ${error.message}`,
      );
      return;
    }
    const feedbackJs = `markVenueEntryCopied(${JSON.stringify(String(venueIndex))})`;
    try {
      await webView.evaluateJavaScript(feedbackJs, false);
    } catch (error) {
      /* button feedback is optional polish; the copy already happened */
    }
  }

  // ---------------------------------------------------------------------------
  // Map verify links (results-UI ↔ chunkyscrape:// bridge, read-only).
  // The owner verifies a venue by comparing three independent Google Maps
  // lookups: what the bar name+city resolves to, what the address resolves
  // to, and where the stored pin actually is. Each row gets up to three
  // compact links (only for data that exists). A plain https href would
  // navigate the results WebView away (shouldAllowRequest returns true for
  // normal URLs), so links route through the chunkyscrape:// bridge: the
  // page navigates to chunkyscrape://act?a=open-url&id=<n>, native looks the
  // real URL up in a per-render registry and calls Safari.open — Safari
  // opens ON TOP and the results sheet stays put. URLs are built with
  // encodeURIComponent only (no `new URL`/URLSearchParams in this runtime).
  // ---------------------------------------------------------------------------

  // "lat, lng" text → { lat, lng } numbers, or null (shared by the pin link
  // and the OSM embed; candidates/events store coordinates as one string).
  parseCoordinatePairText(value) {
    const parts = String(value || "").split(",");
    if (parts.length !== 2) return null;
    const lat = Number(parts[0].trim());
    const lng = Number(parts[1].trim());
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  }

  // Human-searchable city name for Maps queries. The generated
  // scraper-cities.js carries no display name, but each city's FIRST alias
  // pattern is its full lowercase name ("nyc" → "new york", "la" →
  // "los angeles"); unknown keys fall back to the de-hyphenated key
  // ("fort-lauderdale" → "fort lauderdale"). Maps search is case-insensitive.
  getCityDisplayNameForMaps(cityKey) {
    const key = typeof cityKey === "string" ? cityKey.trim() : "";
    if (!key) return "";
    const cityConfig = this.cities ? this.cities[key] : null;
    const firstPattern =
      cityConfig && Array.isArray(cityConfig.patterns)
        ? cityConfig.patterns[0]
        : "";
    if (typeof firstPattern === "string" && firstPattern.trim()) {
      return firstPattern.trim();
    }
    return key.replace(/-/g, " ");
  }

  buildMapsSearchUrl(query) {
    const text = typeof query === "string" ? query.trim() : "";
    if (!text) return "";
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`;
  }

  // Bar query: "<bar name>, <city>" ("" without a bar). The single Bar link
  // and the Route link both build from this exact string.
  buildBarMapsQuery(barName, cityKey) {
    const name = typeof barName === "string" ? barName.trim() : "";
    if (!name) return "";
    const city = this.getCityDisplayNameForMaps(cityKey);
    return city ? `${name}, ${city}` : name;
  }

  // Bar link: what "<bar name>, <city>" resolves to on Google Maps.
  buildBarMapsSearchUrl(barName, cityKey) {
    return this.buildMapsSearchUrl(this.buildBarMapsQuery(barName, cityKey));
  }

  // Address query: the stored address, with the city appended ONLY when the
  // address doesn't already contain the city name (case-insensitive) — bare
  // street addresses are ambiguous across cities. Shared by the single
  // Address link and the Route link.
  buildAddressMapsQuery(address, cityKey) {
    const text = typeof address === "string" ? address.trim() : "";
    if (!text) return "";
    const city = this.getCityDisplayNameForMaps(cityKey);
    const alreadyHasCity =
      city && text.toLowerCase().includes(city.toLowerCase());
    return city && !alreadyHasCity ? `${text}, ${city}` : text;
  }

  // Address link: what the stored address resolves to.
  buildAddressMapsSearchUrl(address, cityKey) {
    return this.buildMapsSearchUrl(this.buildAddressMapsQuery(address, cityKey));
  }

  // Pin query: "lat,lng" ("" without a coordinate pair). Shared by the
  // single Pin link and the Route link.
  buildPinMapsQuery(coordinates) {
    const pair = this.parseCoordinatePairText(coordinates);
    if (!pair) return "";
    return `${pair.lat},${pair.lng}`;
  }

  // Pin link: where the stored coordinates actually land.
  buildPinMapsSearchUrl(coordinates) {
    return this.buildMapsSearchUrl(this.buildPinMapsQuery(coordinates));
  }

  // Route link: one Google Maps Directions URL threading every stored
  // location signal (bar+city query → address query → pin), using the SAME
  // query strings as the single links above. Purpose: if all points resolve
  // to the same venue, the rendered route is ~0 m — a one-glance identity
  // check; a pin or address belonging to a different place shows up as a
  // real route. Requires at least two of {bar+city, address, coordinates};
  // with all three the address rides as a waypoint, with two the pair maps
  // to origin → destination. "" when fewer than two points exist.
  buildRouteMapsDirectionsUrl({ bar, city, address, coordinates } = {}) {
    const barQuery = this.buildBarMapsQuery(bar, city);
    const addressQuery = this.buildAddressMapsQuery(address, city);
    const pinQuery = this.buildPinMapsQuery(coordinates);
    const points = [barQuery, addressQuery, pinQuery].filter(Boolean);
    if (points.length < 2) return "";
    const origin = points[0];
    const destination = points[points.length - 1];
    const waypoints = points.length === 3 ? points[1] : "";
    let url =
      "https://www.google.com/maps/dir/?api=1" +
      `&origin=${encodeURIComponent(origin)}` +
      `&destination=${encodeURIComponent(destination)}`;
    if (waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
    // Always on foot: the route exists to show that three location
    // readings are one place, and a walking route never asks which mode
    // (owner 2026-09-19: "always use walking directions").
    url += "&travelmode=walking";
    return url;
  }

  // The same route as a Google Maps APP link (comgooglemaps://): the
  // phone's WebView hands it to iOS directly, which opens the app with no
  // "Open in Google Maps?" question. Waypoints ride in daddr's "+to:"
  // form. '' for anything that is not our directions link.
  toGoogleMapsAppUrl(httpsUrl) {
    const text = String(httpsUrl || "");
    const match = /^https:\/\/(?:www\.)?google\.com\/maps\/dir\/\?(.*)$/i.exec(text);
    if (!match) return "";
    const params = {};
    for (const pair of match[1].split("&")) {
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      try {
        params[decodeURIComponent(pair.slice(0, eq))] = decodeURIComponent(pair.slice(eq + 1));
      } catch (error) {
        return "";
      }
    }
    if (!params.origin || !params.destination) return "";
    const legs = [params.waypoints, params.destination].filter(Boolean).map((leg) => encodeURIComponent(leg));
    return (
      "comgooglemaps://" +
      `?saddr=${encodeURIComponent(params.origin)}` +
      `&daddr=${legs.join("+to:")}` +
      "&directionsmode=walking"
    );
  }

  // A WebView navigation to our directions link is handed to iOS as the
  // app link (Safari.open on the scheme opens Google Maps outright, no
  // prompt). true when handled — the caller cancels the navigation.
  handOffMapsNavigation(url) {
    const appUrl = this.toGoogleMapsAppUrl(url);
    if (!appUrl) return false;
    if (typeof Safari === "undefined" || typeof Safari.open !== "function") return false;
    try {
      Safari.open(appUrl);
    } catch (error) {
      console.log(`📱 Scriptable: Google Maps app link not opened (${error.message}) — the page follows the web link instead`);
      return false;
    }
    return true;
  }

  // Best single maps URL for a compact list row (owner: "make the route
  // link on the list too"): the Route directions link when >= 2 location
  // points exist, else the strongest single point (pin → address → bar).
  // "" when the event carries no location signal at all.
  buildEventListRowMapsUrl(event) {
    if (!event || typeof event !== "object") return "";
    return (
      this.buildRouteMapsDirectionsUrl({
        bar: event.venue || event.bar,
        city: event.city,
        address: event.address,
        coordinates: event.location,
      }) ||
      this.buildPinMapsSearchUrl(event.location) ||
      this.buildAddressMapsSearchUrl(event.address, event.city) ||
      this.buildBarMapsSearchUrl(event.venue || event.bar, event.city)
    );
  }

  // Keyless OpenStreetMap embed centered on the pin (~400m box, marker on
  // the pin). OSM because it needs no API key and matches the Nominatim
  // stack the scraper already geocodes with; Google Maps embeds require an
  // API key. Same viewport as the review UI's buildReviewPinHtml.
  buildOsmEmbedUrl(coordinates) {
    const pair = this.parseCoordinatePairText(coordinates);
    if (!pair) return "";
    const boxDegrees = 0.004;
    const bbox = `${pair.lng - boxDegrees},${pair.lat - boxDegrees},${pair.lng + boxDegrees},${pair.lat + boxDegrees}`;
    const marker = `${pair.lat},${pair.lng}`;
    return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(marker)}`;
  }

  // Keyless LEGACY Google Maps embed centered on the pin, shown alongside
  // the OSM embed so the reviewer sees Google's venue-aware basemap (POI
  // labels at the pin) next to OSM's. NOTE: maps.google.com/maps?...&output=
  // embed is an unofficial keyless endpoint — the official Maps Embed API
  // requires an API key — and it may break without notice; the OSM embed
  // above remains the dependable inline map.
  buildGoogleEmbedUrl(coordinates) {
    const pair = this.parseCoordinatePairText(coordinates);
    if (!pair) return "";
    return `https://maps.google.com/maps?q=${encodeURIComponent(`${pair.lat},${pair.lng}`)}&z=16&output=embed`;
  }

  // Per-render native-side URL registry for the open-url bridge (same
  // pattern as collectVenueEntrySnippets: URLs never travel through the
  // chunkyscrape:// URL, only their ids do). generateRichHTML resets it so
  // ids embedded in the HTML always match what the handler reads.
  resetMapVerifyUrls() {
    this._mapVerifyUrls = {};
    this._mapVerifyUrlNextId = 0;
  }

  registerMapVerifyUrl(url) {
    if (!this._mapVerifyUrls || typeof this._mapVerifyUrlNextId !== "number") {
      this.resetMapVerifyUrls();
    }
    const id = String(this._mapVerifyUrlNextId++);
    this._mapVerifyUrls[id] = url;
    return id;
  }

  // Compact "Verify:" row with up to four bridge links; "" when no data.
  buildMapVerifyLinksHtml({ bar, city, address, coordinates } = {}) {
    const links = [];
    const barUrl = this.buildBarMapsSearchUrl(bar, city);
    if (barUrl) links.push({ label: "Bar", url: barUrl });
    const addressUrl = this.buildAddressMapsSearchUrl(address, city);
    if (addressUrl) links.push({ label: "Address", url: addressUrl });
    const pinUrl = this.buildPinMapsSearchUrl(coordinates);
    if (pinUrl) links.push({ label: "Pin", url: pinUrl });
    // Route: only when ≥2 points exist (the builder returns "" otherwise).
    const routeUrl = this.buildRouteMapsDirectionsUrl({
      bar,
      city,
      address,
      coordinates,
    });
    if (routeUrl) links.push({ label: "Route", url: routeUrl });
    if (links.length === 0) return "";
    const anchors = links
      .map(({ label, url }) => {
        const id = this.registerMapVerifyUrl(url);
        return `<a href="#" onclick="return openMapVerify(this)" data-map-url-id="${id}" class="map-verify-link" style="color:var(--primary-color); text-decoration:none;">${this.textLinkLabelHtml(label)}</a>`;
      })
      .join("");
    return `<div class="map-verify-row" style="display:flex; gap:10px; align-items:center; font-size:12px; margin:4px 0;"><span style="color:var(--text-secondary);">Verify:</span>${anchors}</div>`;
  }

  // Muted "Evidence" block from SharedCore.buildEventEvidenceLines output
  // (computed consistency checks — distances, POI match, provenance). One
  // line per string; "" when there are no lines (fail open — the panel is
  // additive and its absence never blocks a card or candidate row).
  buildEvidenceLinesHtml(lines) {
    const list = Array.isArray(lines)
      ? lines.filter((line) => typeof line === "string" && line.trim())
      : [];
    if (list.length === 0) return "";
    const rows = list
      .map((line) => `<div>${this.escapeHtml(line)}</div>`)
      .join("");
    return `<div class="evidence-block" style="font-size:11px; color:var(--text-secondary); margin:4px 0; line-height:1.6;"><div style="font-weight:600;">Evidence</div>${rows}</div>`;
  }

  // ---------------------------------------------------------------------------
  // Recurring-event ICS export (results-UI ↔ chunkyscrape:// bridge).
  // Recurring series are display+export only: the scraper never writes them
  // to the calendar. Each recurring card gets a "Save recurring (.ics)"
  // button; a tap builds the ICS natively and hands it to DocumentPicker.
  // Same per-render registry pattern as the map-verify links: events stay
  // native-side, only integer ids travel through the bridge URL.
  // ---------------------------------------------------------------------------
  resetIcsExportEvents() {
    this._icsExportEvents = {};
    this._icsExportNextId = 0;
    // Per-calendar batch exports ride the same per-render registry pattern:
    // events stay native-side, only the integer id travels the bridge.
    this._icsBatchExports = {};
    this._icsBatchNextId = 0;
  }

  registerIcsExportEvent(event) {
    if (!this._icsExportEvents || typeof this._icsExportNextId !== "number") {
      this.resetIcsExportEvents();
    }
    const id = String(this._icsExportNextId++);
    this._icsExportEvents[id] = event;
    return id;
  }

  // One registered batch per city calendar per render: the section header's
  // "💾 ICS (N)" control embeds only this id; the events and the target
  // calendar name stay native-side until the tap builds the file.
  registerIcsBatchExport(calendarName, events) {
    if (!this._icsBatchExports || typeof this._icsBatchNextId !== "number") {
      this.resetIcsExportEvents();
    }
    const id = String(this._icsBatchNextId++);
    this._icsBatchExports[id] = {
      calendarName: String(calendarName || ""),
      events: Array.isArray(events) ? events : [],
    };
    return id;
  }

  // Hand a built ICS text to iOS. Shared by the per-event export and the
  // per-calendar batch export — ONE ladder, so the two channels can never
  // drift. Returns the channel label ("" when nothing could present).
  //
  // HANDOFF ORDER, most-capable first. Each step is independently guarded
  // so one unavailable API can never sink the others.
  //
  // ShareSheet leads because it is the iOS surface that actually routes a
  // .ics onward (Calendar included). QuickLook, which this used to lead
  // with, only PREVIEWS the file — on device it does not offer the import
  // flow Safari gives you (reported 2026-07-30: "doesn't open up the same
  // way it would on safari"), so the preview was a dead end.
  // DocumentPicker remains last: it saves to Files, which still needs a
  // second trip through the Files app to reach the calendar.
  async presentIcsFileForImport(icsText, fileName) {
    let exportedVia = "";
    let filePath = "";
    try {
      const fm = FileManager.local();
      filePath = fm.joinPath(fm.temporaryDirectory(), fileName);
      fm.writeString(filePath, icsText);
    } catch (writeError) {
      console.warn(
        `📱 Scriptable: Could not stage the ICS file (${writeError.message}) — trying a direct export`,
      );
      filePath = "";
    }
    if (filePath && typeof ShareSheet !== "undefined" && ShareSheet && typeof ShareSheet.present === "function") {
      try {
        // Scriptable's ShareSheet resolves on ANY dismissal, carrying
        // {completed: bool} — user-cancel resolves too (review 2026-07-30).
        // A cancel is a deliberate choice: mark it handled so the fallbacks
        // don't double-present, but never log it as a successful handoff.
        const shareResult = await ShareSheet.present([filePath]);
        const cancelled = shareResult && typeof shareResult === "object"
          && shareResult.completed === false;
        exportedVia = cancelled ? "ShareSheet (cancelled by user)" : "ShareSheet";
      } catch (shareError) {
        console.warn(
          `📱 Scriptable: ShareSheet ICS handoff failed (${shareError.message}) — falling back to QuickLook`,
        );
      }
    }
    if (!exportedVia && filePath && typeof QuickLook !== "undefined" && QuickLook && typeof QuickLook.present === "function") {
      try {
        await QuickLook.present(filePath, false);
        exportedVia = "QuickLook";
      } catch (quickLookError) {
        console.warn(
          `📱 Scriptable: QuickLook ICS preview failed (${quickLookError.message}) — falling back to DocumentPicker`,
        );
      }
    }
    if (!exportedVia) {
      if (
        typeof DocumentPicker !== "undefined" &&
        DocumentPicker &&
        typeof DocumentPicker.exportString === "function"
      ) {
        await DocumentPicker.exportString(icsText, fileName);
        exportedVia = "DocumentPicker";
      } else {
        const fm = FileManager.local();
        const filePath = fm.joinPath(fm.temporaryDirectory(), fileName);
        fm.writeString(filePath, icsText);
        await ShareSheet.present([filePath]);
        exportedVia = "ShareSheet";
      }
    }
    return exportedVia;
  }

  // UID ledger (groundwork for the future same-UID+SEQUENCE update
  // experiment): every ICS export used to mint UIDs and never record them,
  // so nothing could ever address an imported event again. Each export now
  // appends {identity → uid, calendar, exportedAt} entries to
  // results.icsExports, which the existing run-save path persists (saveRun
  // rewrites the run JSON post-UI) — the run JSON is the ledger. No
  // calendar or notes writes.
  recordIcsExportsOnResults(results, entries) {
    if (!results || typeof results !== "object") return;
    if (!Array.isArray(entries) || entries.length === 0) return;
    if (!Array.isArray(results.icsExports)) results.icsExports = [];
    results.icsExports.push(...entries);
    console.log(
      `📱 Scriptable: 🧾 UID ledger: recorded ${entries.length} minted ICS uid(s) on the run (${results.icsExports.length} total) — persisted with the run JSON.`,
    );
  }

  buildIcsExportLedgerEntry(event, uid, calendarName, exportedVia, now, mode) {
    const toIso = (value) => {
      if (!value) return "";
      const date = value instanceof Date ? value : new Date(value);
      return isNaN(date.getTime()) ? "" : date.toISOString();
    };
    return {
      title: String(event.title || event.name || "").trim(),
      startDate: toIso(event.startDate),
      city: String(event.city || ""),
      calendar: String(calendarName || ""),
      uid: String(uid || ""),
      exportedAt: now.toISOString(),
      via: String(exportedVia || ""),
      mode,
    };
  }

  // Build the ICS for one registered recurring event and hand it off via
  // DocumentPicker.exportString (fallback: temp file + ShareSheet). Called
  // fire-and-forget from shouldAllowRequest (which must synchronously return
  // false to cancel the fake navigation).
  async exportRecurringEventIcs(id, results = null) {
    try {
      const event = this._icsExportEvents
        ? this._icsExportEvents[String(id)]
        : undefined;
      if (!event || typeof event !== "object") return;
      const timezone = this.getTimezoneForCityOrUtc(event.city);
      // Explicit `now` so the uid the builder mints is reproducible here for
      // the UID ledger (mintIcsUid is the builder's own mint, not a copy).
      const now = new Date();
      const icsText = SharedEventSchema.buildRecurringEventIcs(event, {
        timezone,
        now,
      });
      if (!icsText) return;
      const slug =
        SharedEventSchema.slugifyIcsText(event.title || event.name || "") ||
        "chunky-dad-recurring";
      const fileName = `${slug}.ics`;
      const exportedVia = await this.presentIcsFileForImport(icsText, fileName);
      console.log(
        `📱 Scriptable: Exported recurring event ICS "${fileName}" (#${id})`,
      );
      console.log(
        `📱 Scriptable: Recurring ICS handed off via ${exportedVia}`,
      );
      if (typeof SharedEventSchema.mintIcsUid === "function") {
        this.recordIcsExportsOnResults(results, [
          this.buildIcsExportLedgerEntry(
            event,
            SharedEventSchema.mintIcsUid(event, now),
            this.getCalendarNameForDisplay(event),
            exportedVia,
            now,
            "single",
          ),
        ]);
      }
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to export recurring event ICS: ${error.message}`,
      );
    }
  }

  // Build ONE .ics carrying every registered event for a city calendar and
  // hand it off through the same ladder as the per-event button. iOS asks
  // for the target calendar once per import and offers "Add All", so one
  // file per calendar is the ergonomic unit. Fire-and-forget from
  // shouldAllowRequest, like exportRecurringEventIcs.
  async exportCalendarBatchIcs(id, results = null) {
    try {
      const batch = this._icsBatchExports
        ? this._icsBatchExports[String(id)]
        : undefined;
      if (!batch || !Array.isArray(batch.events) || batch.events.length === 0) {
        return;
      }
      const now = new Date();
      const built = SharedEventSchema.buildCalendarBatchIcs(batch.events, {
        calendarName: batch.calendarName,
        getTimezone: (event) => this.getTimezoneForCityOrUtc(event.city),
        now,
      });
      if (!built || !built.icsText) return;
      const slug =
        SharedEventSchema.slugifyIcsText(batch.calendarName) || "chunky-dad";
      const fileName = `${slug}-series.ics`;
      const exportedVia = await this.presentIcsFileForImport(
        built.icsText,
        fileName,
      );
      console.log(
        `📱 Scriptable: 💾 Exported batch ICS "${fileName}" — ${built.events.length} series for calendar "${batch.calendarName}" in one file (#${id}).`,
      );
      console.log(
        `📱 Scriptable: Batch ICS handed off via ${exportedVia}`,
      );
      // The batch builder de-duplicates colliding uids internally, so the
      // ledger MUST take uids from its manifest (same order as the input).
      this.recordIcsExportsOnResults(
        results,
        built.events.map((manifestEntry, index) =>
          this.buildIcsExportLedgerEntry(
            batch.events[index],
            manifestEntry.uid,
            batch.calendarName,
            exportedVia,
            now,
            "batch",
          ),
        ),
      );
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to export batch ICS: ${error.message}`,
      );
    }
  }

  // Prefill link into the website's event-builder page for one event card.
  // Params ride loadStateFromUrl's alias map (event-schema): name, startDate/
  // endDate (local wall-clock YYYY-MM-DDTHH:MM — the builder rejects zoned
  // datetimes), city, venue, address, description, cover, website,
  // recurrence, socials. Built by string concat + encodeURIComponent — no
  // new URL()/URLSearchParams in this runtime.
  buildEventBuilderUrl(event) {
    if (!event || typeof event !== "object") return "";
    const timezone = this.getTimezoneForCityOrUtc(event.city);
    const formatLocalDateTime = (value) => {
      if (!value) return "";
      const date = value instanceof Date ? value : new Date(value);
      if (isNaN(date.getTime())) return "";
      // Reuse the ICS wall-clock formatter (YYYYMMDDTHHMMSS) and reshape to
      // the builder's datetime-local format.
      const compact = SharedEventSchema.formatIcsDateInTimezone(
        date,
        timezone,
      );
      if (!compact) return "";
      return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}T${compact.slice(9, 11)}:${compact.slice(11, 13)}`;
    };
    const params = [];
    const addParam = (key, value) => {
      const text =
        value === null || value === undefined ? "" : String(value).trim();
      if (!text) return;
      params.push(`${key}=${encodeURIComponent(text)}`);
    };
    addParam("name", event.title || event.name);
    addParam("startDate", formatLocalDateTime(event.startDate));
    addParam("endDate", formatLocalDateTime(event.endDate));
    addParam("city", event.city);
    // The event's OWN timezone. Without it the builder falls back to the
    // DEVICE's zone: start/end are handed over as city-local wall clock, so a
    // phone in Eastern saved an LA 9PM event as 9PM ET (= 01:00Z instead of
    // 04:00Z). That 3-hour shift then made the next scrape fail merge
    // eligibility against the very record it had just written, and poisoned
    // the stored `timezone:` note (CubScout, 2026-07-30).
    addParam("timezone", timezone);
    addParam("venue", event.bar || event.venue);
    addParam("address", event.address);
    addParam("description", event.description);
    addParam("cover", event.cover);
    addParam("website", event.website || event.url);
    // recurrenceRule ONLY — never fall back to `recurrence`. On an override
    // card that field holds the SERIES rule leaked off the source occurrence's
    // notes during the merge, so the fallback prefilled the builder with a rule
    // the event does not have; submitting that form would turn a
    // single-occurrence override back into a whole series. Real series carry
    // recurrenceRule (buildAnalyzedCalendarEvent copies it across).
    addParam("recurrence", event.recurrenceRule);
    addParam("instagram", event.instagram);
    addParam("facebook", event.facebook);
    // Coordinates. Without these the builder has no pin and the human has to
    // re-derive it by hand — the gap hit when the recurring-ICS button was used
    // as a workaround. `location` is ALWAYS coordinates by doctrine.
    addParam("location", event.location);
    addParam("ticketUrl", event.ticketUrl);
    addParam("gmaps", event.gmaps);
    addParam("image", event.image);
    // Orientation slots ride along so the builder can edit them; both are
    // optional (orientation is only knowable for a minority of URLs).
    addParam("imageVertical", event.imageVertical);
    addParam("imageHorizontal", event.imageHorizontal);
    addParam("shortName", event.shortName);
    this.addEventBuilderEditingParams(addParam, event);
    const query = params.length > 0 ? `?${params.join("&")}` : "";
    return `https://chunky.dad/testing/event-builder.html${query}`;
  }

  // Editing context. Without it the builder opens in "brand new event" mode
  // even when the run that produced the link just matched, merged and
  // confirmed the event — which is why a saved series kept being re-created
  // instead of updated. Emits nothing when nothing was matched, so a genuine
  // discovery still opens as new.
  //
  // Two shapes carry a matched record: `_existingEvent` (a merge) and
  // `_seriesMatch` (a series we matched but withhold from writing).
  // Occurrence-override prefill is deliberately NOT emitted — it needs a
  // recurrence-id in the page's local datetime format plus its timezone, and
  // getting that wrong is exactly how an LA series ended up saved in Eastern.
  addEventBuilderEditingParams(addParam, event) {
    const seriesMatch = event && event._seriesMatch ? event._seriesMatch : null;
    const matched = seriesMatch || (event ? event._existingEvent : null);
    if (!matched) return;

    // The builder matches against the published city ICS, which keys on bare
    // ICS UIDs; a Scriptable identifier is `<calendarUUID>:<icsUid>`.
    const rawIdentifier = String(matched.identifier || matched.id || "").trim();
    if (!rawIdentifier) return;
    const uid =
      SharedCore.extractIcsUidFromIdentifier(rawIdentifier) || rawIdentifier;
    if (!uid) return;

    const toIso = (value) => {
      if (!value) return "";
      const date = value instanceof Date ? value : new Date(value);
      return isNaN(date.getTime()) ? "" : date.toISOString();
    };
    // The identifier match compares searchStartDate against THIS record's
    // start, so the matched record's own times are the only correct window.
    const searchStart = toIso(matched.startDate);
    if (!searchStart) return;

    addParam("edit", "1");
    addParam("euid", uid);
    // 'series' disables the builder's Scriptable handoff and routes the save
    // to the ICS export, which reuses this UID with SEQUENCE+1 — the only
    // channel that can update a saved series. 'occurrence' with no occurrence
    // id is a plain existing-event edit and keeps the Scriptable handoff.
    addParam("emode", seriesMatch ? "series" : "occurrence");
    if (seriesMatch) {
      // Pre-select the record in the "Edit or Copy Existing Event" picker so
      // the owner is one click from loading it. We cannot build the picker's
      // exact result id — its date key is formatted in the BROWSER's timezone
      // from the series anchor date, neither of which the phone knows — but
      // renderExistingResults falls back to matching on the uid alone when the
      // full id misses, and that fallback only reads the uid segment. The
      // `series` type keeps isOccurrenceResultId false, so this does not flip
      // the page into occurrence-override mode.
      //
      // The click matters: it is the only path that reads the record's real
      // SEQUENCE out of the published calendar, and an ICS update carrying the
      // wrong revision is silently ignored by the calendar. Every published
      // event has one (162 of 162), so the page refuses to export rather than
      // guess.
      addParam("occid", `${uid}::series::`);
    }
    addParam("searchStartDate", searchStart);
    addParam("searchEndDate", toIso(matched.endDate) || searchStart);
  }

  // Section-header batch controls for the Withheld pile: ONE "💾 ICS (N)"
  // per city calendar, batching every withheld series export for that
  // calendar into a single .ics. iOS Safari/Calendar shows a batch preview
  // with "Add All" and asks for the target calendar once per FILE, so
  // per-calendar is the ergonomic unit — N per-event taps become one.
  // Scope is deliberately the records that already offer per-event ICS
  // export today (new series with a usable start time): file imports are
  // ADDS on iOS (same-UID re-import duplicates), so already-saved series
  // (the Saved pile) and execute-flow writes never enter the batch.
  // Per-event buttons stay.
  buildWithheldBatchIcsControlsHtml(withheldEntries) {
    const entries = Array.isArray(withheldEntries) ? withheldEntries : [];
    const byCalendar = new Map(); // calendarName → events, first-seen order
    for (const entry of entries) {
      const event = entry && entry.event;
      if (!event || typeof event !== "object") continue;
      // Same eligibility as the per-event 💾 button on the card.
      if (!SharedCore.isRecurringSeriesEvent(event)) continue;
      if (event._recurringNoStartTime === true) continue;
      const calendarName = this.getCalendarNameForDisplay(event);
      if (!byCalendar.has(calendarName)) byCalendar.set(calendarName, []);
      byCalendar.get(calendarName).push(event);
    }
    if (byCalendar.size === 0) return "";
    const controls = [];
    for (const [calendarName, events] of byCalendar) {
      const batchId = this.registerIcsBatchExport(calendarName, events);
      // Compact label; the calendar name only spells itself out when the run
      // spans more than one target calendar.
      const label =
        byCalendar.size === 1
          ? `💾 ICS (${events.length})`
          : `💾 ${this.escapeHtml(calendarName)} (${events.length})`;
      controls.push(
        `<button onclick="exportBatchIcs(this)" class="log-copy-btn ics-export-btn ics-batch-btn" data-ics-batch-id="${batchId}" title="Save ${events.length} new series for ${this.escapeHtml(calendarName)} as one .ics">${label}</button>`,
      );
    }
    return controls.join("");
  }

  // Per-card actions row: an Event Builder prefill link on EVERY card (rides
  // the existing open-url bridge), the ICS export button on recurring cards,
  // plus (round 4) the copy-JSON button and the export-issue control that
  // used to hide behind the dissolved debug expander.
  buildEventCardActionsHtml(event, runInfo = {}) {
    const parts = [];
    const builderUrl = this.buildEventBuilderUrl(event);
    if (builderUrl) {
      const id = this.registerMapVerifyUrl(builderUrl);
      // Compact but labelled (round 4, owner: "I want a name for the event
      // builder link") — still beside the verdict pill, same class, same
      // bridge handler, same registry.
      parts.push(
        `<a href="#" onclick="return openMapVerify(this)" data-map-url-id="${id}" class="event-builder-link" title="Open in Event Builder" aria-label="Open in Event Builder" style="color:var(--primary-color); text-decoration:none; font-size:13px; font-weight:600;">${this.textLinkLabelHtml("🛠 Builder")}</a>`,
      );
    }
    if (SharedCore.isRecurringSeriesEvent(event)) {
      // A derived-occurrence series with no stated start time cannot build a
      // meaningful ICS (the export needs a real time): the card offers only
      // the Event Builder link, where the owner supplies the time.
      if (event._recurringNoStartTime === true) {
        console.log(
          `🔁 RECURRING: "${event.title || event.name || "Unknown"}" has no start time — ICS export disabled, use Event Builder`,
        );
      } else {
        const exportId = this.registerIcsExportEvent(event);
        parts.push(
          `<button onclick="exportRecurringIcs(this)" class="log-copy-btn ics-export-btn" data-ics-export-id="${exportId}">💾 Save recurring (.ics)</button>`,
        );
      }
    }
    // Copy JSON stayed reachable when the debug expander dissolved: the
    // button reads this card's embedded pre.raw-json payload, exactly like
    // the merge-section header's copy of it.
    parts.push(
      `<button onclick="copyEventJSON(this)" class="copy-json-btn">📋 Copy JSON</button>`,
    );
    // 📤 Export issue moved next to the other card actions (from the
    // dissolved debug expander's provenance section).
    const exportControl = this.buildExportIssueControlHtml(event, runInfo);
    if (exportControl) parts.push(exportControl);
    if (parts.length === 0) return "";
    return `<div class="event-actions-row" style="display:flex; flex-wrap:wrap; gap:12px; align-items:center;">${parts.join("")}</div>`;
  }

  // ---------------------------------------------------------------------------
  // Face link chips (owner: "Instagram, tickets, etc., links are side by side?
  // And show the actual link name? Plus btw we're missing some links like
  // gmaps"). One compact row of chips — website / tickets / instagram /
  // facebook / gmaps — each labelled with something a human recognises
  // (registrable domain, @handle, "maps") and each riding the SAME
  // openMapVerify bridge as every other card link (a plain https href would
  // navigate the results WebView away).
  // ---------------------------------------------------------------------------

  // "beefmince.com" from "https://www.beefmince.com/events" — hostname with
  // the www. prefix dropped, folded to its registrable tail (last two labels,
  // three when the second-to-last is a known second-level like co.uk).
  registrableDomainFromUrl(url) {
    const text = typeof url === "string" ? url.trim() : "";
    const match = text.match(/^https?:\/\/([^/?#]+)/i);
    if (!match) return "";
    const host = match[1].replace(/^www\./i, "").toLowerCase();
    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 2) return host;
    const secondLevel = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);
    if (
      parts[parts.length - 1].length === 2 &&
      secondLevel.has(parts[parts.length - 2])
    ) {
      return parts.slice(-3).join(".");
    }
    return parts.slice(-2).join(".");
  }

  // Chip label: @handle for instagram, page name for facebook, "maps" for
  // gmaps, registrable domain for everything else. Falls back to the domain
  // whenever a prettier label cannot be derived.
  formatLinkChipLabel(kind, url) {
    if (kind === "gmaps") return "maps";
    const text = typeof url === "string" ? url.trim() : "";
    const match = text.match(/^https?:\/\/([^/?#]+)([^?#]*)/i);
    const host = match ? match[1].replace(/^www\./i, "").toLowerCase() : "";
    const pathSegments = match
      ? (match[2] || "").split("/").filter(Boolean)
      : [];
    if (kind === "instagram" && /(^|\.)instagram\.com$/.test(host)) {
      const handle = pathSegments[0];
      if (
        handle &&
        !["p", "reel", "reels", "explore", "stories"].includes(
          handle.toLowerCase(),
        )
      ) {
        return `@${handle}`;
      }
    }
    if (kind === "facebook" && /(^|\.)facebook\.com$/.test(host)) {
      const segment = pathSegments[0];
      if (
        segment &&
        !["events", "groups", "pages", "profile.php", "share", "people"].includes(
          segment.toLowerCase(),
        )
      ) {
        return segment;
      }
      return "facebook";
    }
    // Everything else: the stored URL with the scheme and www. dropped and
    // the PATH kept (owner: a domain-only label hid the very part that
    // differs between two links — "bearracuda.com" for both the homepage
    // and /events/denver17/), capped so a chip stays a chip.
    const CHIP_MAX = 48;
    const shown = text.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
    if (!shown) return text;
    return shown.length > CHIP_MAX ? `${shown.slice(0, CHIP_MAX - 1)}…` : shown;
  }

  // Instagram is sometimes stored as a bare "@handle" — build the profile
  // URL so the chip still links out. Real URLs pass through untouched.
  normalizeInstagramChipUrl(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    if (this.isSafeExternalUrl(text)) return text;
    const handle = text.replace(/^@/, "");
    if (/^[A-Za-z0-9._]+$/.test(handle)) {
      return `https://www.instagram.com/${handle}`;
    }
    return "";
  }

  buildEventLinksRowHtml(event) {
    if (!event || typeof event !== "object") return "";
    const chips = [];
    const addChip = (kind, icon, url, label) => {
      if (!this.isSafeExternalUrl(url) || !label) return;
      const id = this.registerMapVerifyUrl(url);
      chips.push(
        `<a href="#" onclick="return openMapVerify(this)" data-map-url-id="${id}" class="event-link-chip link-chip-${kind}" title="${this.escapeHtml(url)}">${this.textLinkLabelHtml(`${icon} ${this.escapeHtml(label)}`)}</a>`,
      );
    };
    // Round 4 (dissolved provenance meta's "Source:" line): the source URL
    // joins the chips row. In almost every event it IS the website/url chip
    // already (url and website are ONE field); when the merged event lost its
    // own link, fall back to the scraper side's so the chip still exists.
    const scraperSide =
      event._original &&
      event._original.scraper &&
      typeof event._original.scraper === "object"
        ? event._original.scraper
        : {};
    const website =
      event.website || event.url || scraperSide.url || scraperSide.website;
    addChip("website", "🌐", website, this.formatLinkChipLabel("website", website));
    addChip(
      "tickets",
      "🎟️",
      event.ticketUrl,
      this.formatLinkChipLabel("tickets", event.ticketUrl),
    );
    const instagramUrl = this.normalizeInstagramChipUrl(event.instagram);
    addChip(
      "instagram",
      "📸",
      instagramUrl,
      this.formatLinkChipLabel("instagram", instagramUrl),
    );
    addChip(
      "facebook",
      "👥",
      event.facebook,
      this.formatLinkChipLabel("facebook", event.facebook),
    );
    const gmapsUrl = [event.gmaps, event.googleMapsLink].find((url) =>
      this.isSafeExternalUrl(url),
    );
    addChip("gmaps", "🗺️", gmapsUrl, "maps");
    if (chips.length === 0) return "";
    return `<div class="event-links-row">${chips.join("")}</div>`;
  }

  // Open one registered verify link in Safari, on top of the results sheet.
  // Called fire-and-forget from shouldAllowRequest (which must synchronously
  // return false to cancel the fake navigation) — Safari opens over the
  // sheet and the results WebView never navigates.
  openMapVerifyUrl(id) {
    try {
      const url = this._mapVerifyUrls
        ? this._mapVerifyUrls[String(id)]
        : undefined;
      if (typeof url !== "string" || url.indexOf("https://") !== 0) return;
      Safari.open(url);
      console.log(`📱 Scriptable: Opened map verify link #${id} in Safari`);
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to open map verify link: ${error.message}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // New venue candidates (results-UI ↔ chunkyscrape:// bridge, GATHERING-ONLY).
  // Confirmed-new venues detected by SharedCore.buildNewVenueCandidates get a
  // "Queue for bars data" button; a tap appends evidence to bar-additions.json.
  // The queue is loaded here ONLY for the "Queued ✓" badge — the scraping
  // pipeline never reads it, and promotion to data/bars/<city>.json happens
  // out-of-band after verification against independent references.
  // ---------------------------------------------------------------------------

  // "New venue candidates (N)" section: live runs only (no queue writes on
  // saved-run display), rendered only when the run produced candidates.
  // Already-queued candidates show a "Queued ✓ (seen N times)" badge instead
  // of the button.
  async generateNewVenueCandidateSection(results) {
    if (results && results._isDisplayingSavedRun === true) return "";
    const candidates = Array.isArray(results && results.newVenueCandidates)
      ? results.newVenueCandidates
      : [];
    if (candidates.length === 0) return "";
    const queue = await this.loadBarAdditions();

    const rows = candidates
      .map((candidate, index) => {
        if (!candidate) return "";
        const signalsText = Array.isArray(candidate.signals)
          ? candidate.signals.join(", ")
          : "";
        const sourceEvents = Array.isArray(candidate.sourceEvents)
          ? candidate.sourceEvents
          : [];
        const eventsText = sourceEvents
          .map((event) => {
            const dateLabel = this.formatBearOverrideDate(event && event.date);
            const title = (event && event.title) || "Unknown";
            return dateLabel ? `${title} (${dateLabel})` : title;
          })
          .join(", ");
        const queuedEntry =
          candidate.key && queue[candidate.key] ? queue[candidate.key] : null;
        const control = queuedEntry
          ? `<span style="font-size:12px; color:var(--text-secondary);">Queued ✓ (seen ${Number(queuedEntry.timesSeen) || 1} times)</span>`
          : `<button onclick="queueVenueCandidate(this)" class="log-copy-btn venue-queue-btn" data-nvq-index="${index}">➕ Queue for bars data</button>`;
        // Primary verification surface: Bar/Address/Pin Google Maps links
        // (bridge-routed so Safari opens over the sheet) plus a lazy inline
        // OSM map — no iframe loads anything until its toggle is tapped.
        const verifyRow = this.buildMapVerifyLinksHtml({
          bar: candidate.name,
          city: candidate.city,
          address: candidate.address,
          coordinates: candidate.coordinates,
        });
        // Computed evidence panel (SharedCore.buildNewVenueCandidates attaches
        // candidate.evidence); "" when nothing was computable.
        const evidenceBlock = this.buildEvidenceLinesHtml(candidate.evidence);
        const osmEmbedUrl = this.buildOsmEmbedUrl(candidate.coordinates);
        // Second, side-by-side inline map: the keyless legacy Google embed
        // (see buildGoogleEmbedUrl — unofficial endpoint, may break without
        // notice; OSM stays the dependable one). Both iframes stay lazy:
        // each carries its URL in data-map-embed and gets a src only on the
        // first "Show maps" tap (pure page JS, no bridge involvement).
        const googleEmbedUrl = this.buildGoogleEmbedUrl(candidate.coordinates);
        const mapToggle = osmEmbedUrl
          ? `<button onclick="toggleCandidateMap(this)" class="log-copy-btn nvq-map-btn" data-map-target="nvq_map_${index}">🗺️ Show maps</button>`
          : "";
        const embedFrameStyle =
          "width:100%; height:220px; border:0; border-radius:8px;";
        const mapFrame = osmEmbedUrl
          ? `<div id="nvq_map_${index}" class="nvq-map-frames" style="display:none; margin-top:6px;"><iframe class="nvq-map-frame" data-map-embed="${this.escapeHtml(osmEmbedUrl)}" style="${embedFrameStyle}"></iframe>${googleEmbedUrl ? `<iframe class="nvq-map-frame" data-map-embed="${this.escapeHtml(googleEmbedUrl)}" style="${embedFrameStyle} margin-top:6px;"></iframe>` : ""}</div>`
          : "";
        return `
        <div class="new-venue-candidate" style="margin-bottom:14px; padding:10px; background:var(--background-light); border-radius:8px;">
            <div style="font-weight:600; margin-bottom:4px;">${this.escapeHtml(candidate.name || "Unknown")} <span style="font-weight:400; opacity:0.7;">(${this.escapeHtml(candidate.city || "unknown city")})</span></div>
            ${candidate.address ? `<div style="font-size:12px; margin-bottom:2px; color:var(--text-secondary);">${this.escapeHtml(candidate.address)}</div>` : ""}
            <div style="font-size:12px; margin-bottom:2px; color:var(--text-secondary);">Signals: ${this.escapeHtml(signalsText)}</div>
            ${eventsText ? `<div style="font-size:12px; margin-bottom:6px; color:var(--text-secondary);">Hosting: ${this.escapeHtml(eventsText)}</div>` : ""}
            ${verifyRow}
            ${evidenceBlock}
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                ${control}
                ${mapToggle}
            </div>
            ${mapFrame}
        </div>`;
      })
      .join("");

    return `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">🆕</span>
            <span class="section-title">New venue candidates</span>
            <span class="section-count">${candidates.length}</span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-bottom:8px;">Corroborated venues not in curated bars data. Queueing gathers evidence only — it never changes scraping behavior; promotion to data/bars happens out-of-band after verification.</div>
        ${rows}
    </div>
    `;
  }

  // Queue one tapped candidate natively and (best-effort) flash its button.
  // Called fire-and-forget from shouldAllowRequest, which must synchronously
  // return a bool — so the await lives here, not in the handler. Repeat taps
  // (per-tap nonce keeps them firing) skip the write and just re-flash.
  async queueVenueCandidateAndReport(id, results, tapped, webView) {
    try {
      const key = String(id || "");
      const index = Number(key);
      const candidates = Array.isArray(results && results.newVenueCandidates)
        ? results.newVenueCandidates
        : [];
      if (!Number.isInteger(index) || index < 0 || index >= candidates.length) {
        return;
      }
      const candidate = candidates[index];
      if (!candidate) return;
      let timesSeen = tapped[key];
      if (timesSeen === undefined) {
        const queue = await this.loadBarAdditions();
        const runId = results.savedRunId || results.sourceRunId || null;
        const entry = this.mergeBarAdditionEntry(
          queue,
          candidate,
          runId,
          new Date().toISOString(),
        );
        if (!entry) return;
        await this.saveBarAdditions(queue);
        timesSeen = Number(entry.timesSeen) || 1;
        tapped[key] = timesSeen;
        // Remember which entries this session wrote. The run is now saved
        // before the sheet opens, so the id above is normally already real —
        // but if that pre-UI save failed there is still no id here, and
        // backfillQueuedVenueRunIds stamps these keys after the final save.
        if (!Array.isArray(results._queuedVenueCandidateKeys)) {
          results._queuedVenueCandidateKeys = [];
        }
        if (!results._queuedVenueCandidateKeys.includes(candidate.key)) {
          results._queuedVenueCandidateKeys.push(candidate.key);
        }
        console.log(
          `📱 Scriptable: Queued venue candidate "${candidate.name}" (${candidate.city}) — seen ${timesSeen} time(s)`,
        );
      }
      const feedbackJs = `markVenueCandidateQueued(${JSON.stringify(key)}, ${JSON.stringify(String(timesSeen))})`;
      try {
        await webView.evaluateJavaScript(feedbackJs, false);
      } catch (error) {
        /* in-page feedback is optional polish; the queue write already happened */
      }
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to queue venue candidate: ${error.message}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Manual bear/not-bear overrides (results-UI ↔ chunkyscrape:// bridge).
  // The owner's verdict is stamped as `bearSource: manual-*` in the event's
  // notes, so it persists on the calendar record and wins over the AI on
  // future scrapes (see SharedCore.prepareEventsForCalendar).
  // ---------------------------------------------------------------------------

  // Compact date label for override rows ("" when absent/unparseable).
  formatBearOverrideDate(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return "";
    return date.toDateString();
  }

  // Bear verdict controls stamped onto EVERY event card — kept and dropped
  // alike — so the current verdict is visible and either direction is one tap
  // away. `bearIdx` is namespaced because the two source lists share one
  // bridge: "k<i>" = results.analyzedEvents[i], "d<i>" =
  // results.bearDroppedEvents[i]. Returns "" without an index (a plain card).
  buildBearVerdictActionsHtml(options) {
    const opts = options && typeof options === "object" ? options : {};
    const rawIdx = typeof opts.bearIdx === "string" ? opts.bearIdx : "";
    if (!rawIdx) return "";
    const idx = this.escapeHtml(rawIdx);
    const isBear = opts.bearVerdict !== "not-bear";
    // Saved-run display has no post-dismissal execution, and a drop already
    // rescued by a calendar record must not be double-marked: both render the
    // verdict read-only rather than hiding it.
    const interactive = opts.interactive === true;
    const disabledAttr = interactive ? "" : " disabled";
    const button = (act, label) => {
      const active = (act === "mark-bear") === isBear;
      return `<button type="button" onclick="markBearOverride(this)" class="bear-verdict-btn bear-override-btn${active ? " is-active" : ""}" data-bear-idx="${idx}" data-bear-act="${act}"${disabledAttr}>${label}</button>`;
    };
    const note = opts.note
      ? `<span class="bear-verdict-note">${this.escapeHtml(String(opts.note))}</span>`
      : "";
    // Compact icon-scale toggle (owner feedback #1: "bear verdict takes up
    // too much space"). The words stay in the DOM for accessibility but are
    // visually hidden (.bear-verdict-btn-text) — the handler ids, attribute
    // order and row/note class names are byte-identical to the block layout
    // so nothing behind the bridge changes.
    return `
            <div class="bear-verdict-row" data-bear-verdict="${isBear ? "bear" : "not-bear"}">
                <span class="bear-verdict-label">Bear verdict</span>
                ${button("mark-bear", '🐻<span class="bear-verdict-btn-text">Mark as bear</span>')}
                ${button("mark-not-bear", '🚫<span class="bear-verdict-btn-text">Mark as not bear</span>')}
                ${note}
            </div>`;
  }

  // "Dropped as non-bear (N)" section: enforce-mode bear-check drops rendered
  // with the SAME event-card markup the kept events use (they are real events
  // the cascade rejected, not a debug list), each carrying both verdict
  // buttons. Buttons go read-only for saved-run display (no post-dismissal
  // execution there) and for rows already rescued by a calendar manual-bear
  // record.
  generateBearDroppedSection(results) {
    const cards = this.buildBearDroppedCards(results);
    if (cards.length === 0) return "";
    return this.buildBearDroppedSectionHtml(
      cards,
      this.bearDroppedEntryCount(results),
    );
  }

  // The chip's total counts DROP ENTRIES, not rendered cards, exactly as it
  // did before the cards were split out — an unrenderable entry still
  // happened, and quietly changing the number would be a display change
  // smuggled in under a pagination change.
  bearDroppedEntryCount(results) {
    return Array.isArray(results && results.bearDroppedEvents)
      ? results.bearDroppedEvents.length
      : 0;
  }

  // The dropped cards as an ARRAY, so the paginator can measure them one by
  // one and spread them across pages like any other event card. These carry
  // the "Mark as bear" rescue buttons, so they are review surface, not a
  // debug appendix — leaving them out of the page budget would be the same
  // unbounded-page bug the paginator exists to remove.
  buildBearDroppedCards(results) {
    const entries = Array.isArray(results && results.bearDroppedEvents)
      ? results.bearDroppedEvents
      : [];
    if (entries.length === 0) return [];
    // Saved-run display keeps the rescue buttons live when the current render
    // opted in (generateRichHTML stashes _savedRunVerdictTapsEnabled for
    // phone renders with the verdict store present); direct callers keep the
    // read-only default.
    const interactive =
      !results ||
      results._isDisplayingSavedRun !== true ||
      this._savedRunVerdictTapsEnabled === true;
    const runInfo = {
      runId: (results && (results.savedRunId || results.sourceRunId)) || null,
    };

    // Cross-bucket duplicate fold: an entry stamped `_duplicateOfKept` (in
    // prepareEventsForCalendar — same party as a KEPT plan row) is rendered
    // OUT of the pile; a one-line count note replaces the duplicate cards so
    // the owner never re-reviews an event the plan already keeps.
    const foldedCount = entries.filter(
      (entry) => entry && entry._duplicateOfKept,
    ).length;

    const cards = entries
      .map((entry, index) => {
        if (!entry) return "";
        // A folded duplicate never renders as a full card. When the
        // skimmability wave's one-liner renderer is present (feature-detected
        // — it ships on its own branch), the fold shows as that one-liner;
        // otherwise the record is simply folded behind the count note below.
        if (entry._duplicateOfKept)
          return (
            (typeof this.buildDuplicateFoldedLineHtml === "function" &&
              this.buildDuplicateFoldedLineHtml(entry)) ||
            ""
          );
        // The drop entry keeps the full event under `.event`; older/partial
        // entries fall back to the flat summary fields so a card still renders.
        const hasFullEvent = !!(entry.event && typeof entry.event === "object");
        const event = hasFullEvent
          ? entry.event
          : {
              title: entry.title,
              startDate: entry.startDate,
              bar: entry.venue,
            };
        // Duplicate-folding stamp (feature-detected on the entry or its
        // nested event, wherever the folding pass put it): render the
        // one-liner instead of a full duplicate card.
        const foldedLine = this.buildDuplicateFoldedLineHtml(
          entry._duplicateOfKept ? entry : event,
        );
        if (foldedLine) return foldedLine;
        // Two rescue flags, one treatment: `rescued` (a calendar manual-bear
        // record pre-empted the drop) and `manuallyMarkedBear` (the owner
        // rescued it during the run via the verdict buttons — saved runs
        // persist the flag on the same entry) both render read-only with the
        // verdict shown as bear. Fallback cards without `.event` also go
        // read-only: recordBearOverrideAndReport cannot act on them, so live
        // buttons would be silently dead.
        const isRescued =
          entry.rescued === true || entry.manuallyMarkedBear === true;
        return this.generateEventCard(event, runInfo, {
          dropped: true,
          bearIdx: `d${index}`,
          bearVerdict: isRescued ? "bear" : "not-bear",
          interactive: interactive && !isRescued && hasFullEvent,
          dropReason: entry.reason || "",
          dropHost: entry.host || "",
          note: entry.rescued
            ? "Rescued (manual override on calendar record)"
            : entry.manuallyMarkedBear === true
              ? "Rescued (marked bear by calendar owner this run)"
              : entry.duplicateOfPlanned
                ? `Same event as "${entry.duplicateOfPlanned.title || "an event"}" in the write plan — one event scraped twice, already kept`
                : "",
        });
      })
      .filter((card) => typeof card === "string" && card.length > 0);

    if (foldedCount > 0) {
      cards.push(
        `<div class="bear-dupe-fold-note" style="font-size:12px; color:var(--text-secondary); margin:8px 0;">${
          foldedCount === 1
            ? "1 dropped record was a duplicate of a kept event"
            : `${foldedCount} dropped records were duplicates of kept events`
        } and ${foldedCount === 1 ? "is" : "are"} not shown again.</div>`,
      );
    }
    return cards;
  }

  // Duplicate-folding one-liner. `_duplicateOfKept` is stamped by the
  // duplicate-folding pass when a record is the same real-world event as a
  // card the run already keeps; a second full card would only re-present
  // information the kept card carries. Feature-detected: the stamp may be
  // absent from every run this code ever sees (older runs, the stamp's
  // branch unmerged) and then this returns null and the caller renders the
  // normal full card. The stamp is accepted as a string (kept title/key) or
  // an object carrying title/key — no schema dependency either way.
  buildDuplicateFoldedLineHtml(record) {
    const stamp = record && record._duplicateOfKept;
    if (!stamp) return null;
    const keptLabel =
      typeof stamp === "string"
        ? stamp
        : (stamp && typeof stamp === "object" && (stamp.title || stamp.key)) ||
          "";
    const title = (record && (record.title || record.name)) || "Unknown";
    return `<div class="duplicate-folded-line">↩︎ "${this.escapeHtml(
      title,
    )}" — duplicate of ${
      keptLabel ? `"${this.escapeHtml(String(keptLabel))}"` : "a kept event"
    }, folded into the kept card</div>`;
  }

  // `countLabel` is what the section-count chip shows: the plain total on a
  // one-page render (unchanged), "n of N" once the cards are spread out.
  // The whole pile is COLLAPSED by default (wave 6): drops are review
  // surface, not part of the write plan, and 17 of them above the fold made
  // a healthy run read as a pile of bugs. The <details> keeps every card —
  // and its mark-bear rescue buttons — one tap away.
  buildBearDroppedSectionHtml(cards, countLabel) {
    return `
    <div class="section bear-dropped-section">
        <details class="bear-dropped-details">
            <summary class="bear-dropped-summary">
                <span class="section-icon">🚫</span>
                <span class="section-title">Dropped as non-bear</span>
                <span class="section-count">${countLabel}</span>
                <span class="bear-dropped-hint">collapsed — tap to review</span>
            </summary>
            <div style="font-size:12px; color:var(--text-secondary); margin-bottom:12px;">These events were filtered out by the bear check and will NOT be written. Tap "Mark as bear" to pull one back into this run's write plan — the verdict sticks on the calendar record for future scrapes.</div>
            ${cards.join("")}
        </details>
    </div>
    `;
  }

  // Every distinct series-change proposal this run refused to write. Several
  // occurrences of one series carry the same proposal, so identical entries
  // collapse — the owner decides once per series, not once per date.
  collectSeriesChangeProposals(results) {
    const events = Array.isArray(results && results.analyzedEvents)
      ? results.analyzedEvents
      : [];
    const seen = new Set();
    const proposals = [];
    events.forEach((event) => {
      const proposal = this.getSeriesChangeProposal(event);
      if (!proposal) return;
      const calendarName =
        proposal.calendarName || this.getCalendarNameForDisplay(event) || "";
      const entry = { ...proposal, calendarName };
      const key = [
        entry.calendarName,
        entry.eventTitle,
        entry.field,
        entry.current,
        entry.proposed,
      ].join("||");
      if (seen.has(key)) return;
      seen.add(key);
      proposals.push(entry);
    });
    return proposals;
  }

  // The human-facing half of the refusal: the owner should be able to accept
  // or reject a schedule change from this section alone, without opening the
  // source page. Display-only — no button here writes anything, by design.
  generateSeriesChangeProposalSection(results) {
    const proposals = this.collectSeriesChangeProposals(results);
    if (proposals.length === 0) return "";

    const cards = proposals
      .map((proposal) => {
        const sourceLink = proposal.sourceUrl
          ? this.isSafeExternalUrl(proposal.sourceUrl)
            ? `<a href="${this.escapeHtml(proposal.sourceUrl)}" target="_blank" rel="noopener" style="font-size:12px; color:var(--primary-color); word-break:break-all;">${this.textLinkLabelHtml(this.escapeHtml(proposal.sourceUrl))}</a>`
            : `<span style="font-size:12px; color:var(--text-secondary); word-break:break-all;">${this.escapeHtml(proposal.sourceUrl)}</span>`
          : "";
        const columnStyle =
          "flex:1 1 200px; border:1px solid var(--border-color); border-radius:8px; padding:8px;";
        const labelStyle =
          "font-size:11px; text-transform:uppercase; letter-spacing:0.04em; color:var(--text-secondary); margin-bottom:4px;";
        const valueStyle =
          "font-size:13px; font-family:monospace; word-break:break-word; color:var(--text-primary);";
        return `
        <div class="event-card series-proposal-card">
            <span class="action-badge badge-warning series-proposal-badge">📐 proposal — not written</span>
            <div class="write-action-note">Field: ${this.escapeHtml(proposal.field || "recurrence")}${proposal.calendarName ? ` • Calendar: ${this.escapeHtml(proposal.calendarName)}` : ""}</div>
            <div class="event-title">${this.escapeHtml(proposal.eventTitle || "Untitled series")}</div>
            <div style="display:flex; gap:10px; flex-wrap:wrap; margin:10px 0;">
                <div style="${columnStyle}">
                    <div style="${labelStyle}">Calendar says today</div>
                    <div style="${valueStyle}">${this.escapeHtml(proposal.current || "—")}</div>
                </div>
                <div style="${columnStyle}">
                    <div style="${labelStyle}">Source proposes</div>
                    <div style="${valueStyle}">${this.escapeHtml(proposal.proposed || "—")}</div>
                </div>
            </div>
            ${proposal.evidence ? `<div style="font-size:12px; color:var(--text-secondary); margin-bottom:6px;">Evidence: “${this.escapeHtml(proposal.evidence)}”</div>` : ""}
            ${sourceLink}
        </div>
        `;
      })
      .join("");

    return `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">📐</span>
            <span class="section-title">Series-change proposals</span>
            <span class="section-count">${proposals.length}</span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-bottom:12px;">A source that owns these series says their schedule changed. The scraper does NOT write series changes: a wrong override costs one night and is reversible, a wrong series change repeats into the future. Nothing here is in this run's write plan — accept one by editing the series yourself (ICS import).</div>
        ${cards}
    </div>
    `;
  }

  // Findings SharedCore.collectCalendarHygieneFindings attached to the run
  // (report-only checklist of singles a matched saved series appears to
  // supersede). Array, possibly empty; tolerant of saved runs predating it.
  getCalendarHygieneFindings(results) {
    return Array.isArray(results && results.calendarHygiene)
      ? results.calendarHygiene.filter(Boolean)
      : [];
  }

  // One plain-text line per hygiene finding — the copy button's payload, so
  // the owner can carry the checklist into the Calendar app.
  buildCalendarHygieneCopyText(findings) {
    return findings
      .map((finding) => {
        const label =
          finding.kind === "off-pattern" ? "OFF-PATTERN" : "SUPERSEDED";
        const series = finding.series || {};
        const caution = finding.caution
          ? ` [CAUTION: ${finding.cautionReason}]`
          : "";
        return `${label}: "${finding.title}" ${finding.day || ""} [${finding.calendarName}] — series "${series.title || ""}" (${series.rrule || "?"}; ${series.instances || 0} instance(s) in window) — ${finding.reason || ""}${caution}`;
      })
      .join("\n");
  }

  // REPORT-ONLY calendar hygiene section: a collapsed checklist of calendar
  // singles that look superseded by series this run positively matched.
  // Deliberately button-free except for copy — deletion stays manual in the
  // Calendar app, and nothing in this section is in any write plan.
  generateCalendarHygieneSection(results) {
    const findings = this.getCalendarHygieneFindings(results);
    if (findings.length === 0) return "";

    const rows = findings
      .map((finding) => {
        const isOffPattern = finding.kind === "off-pattern";
        const series = finding.series || {};
        const badge = isOffPattern
          ? `<span class="action-badge badge-warning">🌀 off-pattern single — might be a special night</span>`
          : `<span class="action-badge badge-merge">🧹 looks superseded — series covers this night</span>`;
        const cautionHtml = finding.caution
          ? `<div style="font-size:12px; color:var(--secondary-color); margin-top:4px;">⚠️ Carries a manual bear verdict/review flag (${this.escapeHtml(finding.cautionReason || "")}) — extra caution before touching it.</div>`
          : "";
        return `
        <div class="event-card hygiene-card">
            ${badge}
            <div class="event-title">${this.escapeHtml(finding.title || "Untitled event")}</div>
            <div style="font-size:13px; color:var(--text-primary); margin:6px 0;">📅 ${this.escapeHtml(finding.day || "")} • 📱 ${this.escapeHtml(finding.calendarName || "")}</div>
            <div style="font-size:12px; color:var(--text-secondary);">Series: "${this.escapeHtml(series.title || "")}" — ${this.escapeHtml(series.rrule || "?")} (${series.instances || 0} instance(s) in the search window, rule from ${this.escapeHtml(series.ruleSource || "calendar")})</div>
            <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">Why: ${this.escapeHtml(finding.reason || "")}</div>
            ${cautionHtml}
        </div>
        `;
      })
      .join("");

    const copyEncoded = encodeURIComponent(
      this.buildCalendarHygieneCopyText(findings),
    );

    return `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">🧹</span>
            <span class="section-title">Calendar hygiene</span>
            <span class="section-count">${findings.length}</span>
        </div>
        <details>
            <summary>🧹 Calendar hygiene: ${findings.length} event(s) look superseded by saved series — tap to review</summary>
            <div style="font-size:12px; color:var(--text-secondary); margin:12px 0;">Report-only checklist. These calendar singles identity-match a recurring series you have already saved; where the series' own rule generates the single's date, the single looks redundant. The scraper NEVER deletes events and nothing here is in this run's write plan — if you agree, delete them yourself in the Calendar app. Off-pattern entries are dates the series rule does NOT generate: they might be stale mistakes, or genuinely special nights.</div>
            ${rows}
            <button onclick="copyDiscoveryText(this)" class="log-copy-btn" data-encoded="${this.escapeHtml(copyEncoded)}">📋 Copy checklist</button>
        </details>
    </div>
    `;
  }

  // Split a namespaced card id into its source list and array index:
  //   "k7" → { list: "kept",    index: 7 }  (results.analyzedEvents[7])
  //   "d2" → { list: "dropped", index: 2 }  (results.bearDroppedEvents[2])
  // Both lists are addressable in both directions now that every card carries
  // both buttons, so the id — not the action — says which list to read.
  parseBearCardId(id) {
    const key = String(id == null ? "" : id);
    const match = /^([kd])(\d+)$/.exec(key);
    if (!match) return null;
    const index = Number(match[2]);
    if (!Number.isInteger(index) || index < 0) return null;
    return { list: match[1] === "k" ? "kept" : "dropped", index, key };
  }

  // Record one override tap natively and (best-effort) flip the card's verdict
  // buttons. Called fire-and-forget from shouldAllowRequest, which must
  // synchronously return a bool — so the await lives here, not in the handler.
  // Repeat taps (per-tap nonce keeps them firing) overwrite the same pending
  // slot, and tapping the opposite direction clears the other slot, so the
  // last tap on a card always wins.
  async recordBearOverrideAndReport(action, id, results, pending, webView) {
    try {
      const parsed = this.parseBearCardId(id);
      if (!parsed) return;
      const { key, index } = parsed;
      let title = "";
      let overrideEvent = null;
      if (parsed.list === "dropped") {
        const entries = Array.isArray(results && results.bearDroppedEvents)
          ? results.bearDroppedEvents
          : [];
        const entry = entries[index];
        if (!entry || !entry.event || entry.rescued) return;
        title = entry.title || "";
        overrideEvent = entry.event;
        if (action === "mark-bear") {
          pending.markedBear[key] = entry;
        } else {
          // "Mark as not bear" on a drop just confirms the drop — undo any
          // pending rescue and leave the event out of the write plan.
          delete pending.markedBear[key];
        }
      } else {
        const events = Array.isArray(results && results.analyzedEvents)
          ? results.analyzedEvents
          : [];
        const event = events[index];
        if (!event) return;
        title = event.title || "";
        overrideEvent = event;
        if (action === "mark-bear") {
          pending.keptMarkedBear[key] = event;
          delete pending.markedNotBear[key];
        } else {
          pending.markedNotBear[key] = event;
          delete pending.keptMarkedBear[key];
        }
      }
      console.log(
        `📱 Scriptable: Bear override tapped — ${action} #${key} "${title}"`,
      );
      // Persist the verdict the moment it is tapped: un-executed verdicts
      // must not evaporate with the view (run 20260812-002001 — MEAT RACK
      // re-dropped every Eagle LA run because the tap only lived in event
      // notes, which are written only when the event is).
      await this.persistBearVerdictTap(
        overrideEvent,
        action === "mark-bear" ? "bear" : "not_bear",
        [],
        results && results.config && Array.isArray(results.config.festivals)
          ? results.config.festivals
          : [],
      );
      const feedbackJs = `markBearOverrideDone(${JSON.stringify(key)}, ${JSON.stringify(String(action))})`;
      try {
        await webView.evaluateJavaScript(feedbackJs, false);
      } catch (error) {
        /* in-page feedback is optional polish; the override is recorded */
      }
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to record bear override: ${error.message}`,
      );
    }
  }

  // Apply the overrides recorded during the WebView session. Returns
  // { markedBear, markedNotBear } counts for the execution-confirmation Alert.
  async applyPendingBearOverrides(results, pending) {
    const counts = { markedBear: 0, markedNotBear: 0 };
    const markedBearIds = Object.keys(
      pending && pending.markedBear ? pending.markedBear : {},
    );
    const markedNotBearIds = Object.keys(
      pending && pending.markedNotBear ? pending.markedNotBear : {},
    );
    const keptMarkedBearIds = Object.keys(
      pending && pending.keptMarkedBear ? pending.keptMarkedBear : {},
    );
    if (
      markedBearIds.length === 0 &&
      markedNotBearIds.length === 0 &&
      keptMarkedBearIds.length === 0
    ) {
      return counts;
    }
    const core = this.getIdentityCore();
    if (!core) {
      console.warn(
        "📱 Scriptable: Bear overrides skipped (identity core failed to initialize)",
      );
      return counts;
    }

    // Marked not-bear: the analyzed event stays in the write plan but is
    // adjusted in place — its one write stamps the hidden tombstone (the
    // bearReview flag the website already hides, plus bearSource manual-*).
    for (const id of markedNotBearIds) {
      const event = pending.markedNotBear[id];
      if (!event) continue;
      const overriddenReason =
        typeof event.bearReview === "string" && event.bearReview
          ? event.bearReview
          : typeof event.bearSource === "string" && event.bearSource
            ? `${event.bearSource} verdict`
            : "";
      event.bearSource = SharedCore.buildManualBearSource(
        "not-bear",
        overriddenReason,
      );
      if (!/^(unlikely|unsure)/i.test(String(event.bearReview || "").trim())) {
        event.bearReview = "unlikely — manual: marked not-bear by calendar owner";
      }
      event.notes = core.formatEventNotes(event);
      counts.markedNotBear += 1;
      console.log(
        `📱 Scriptable: Manual override — "${event.title || "Unknown"}" marked not-bear (hidden tombstone will be written)`,
      );
    }

    // Kept event confirmed bear: it is already in the write plan, so the only
    // change is stamping the owner's verdict in place (same notes path as the
    // not-bear branch) — that locks the event against a future AI flip.
    for (const id of keptMarkedBearIds) {
      const event = pending.keptMarkedBear[id];
      if (!event) continue;
      const overriddenReason =
        typeof event.bearReview === "string" && event.bearReview
          ? event.bearReview
          : typeof event.bearSource === "string" && event.bearSource
            ? `${event.bearSource} verdict`
            : "";
      event.isBearEvent = true;
      event.bearSource = SharedCore.buildManualBearSource(
        "bear",
        overriddenReason,
      );
      // The website hides flagged events; an explicit owner "bear" clears it.
      if (typeof event.bearReview === "string" && event.bearReview) {
        delete event.bearReview;
      }
      event.notes = core.formatEventNotes(event);
      counts.markedBear += 1;
      console.log(
        `📱 Scriptable: Manual override — "${event.title || "Unknown"}" confirmed bear (manual verdict stamped on the existing write)`,
      );
    }

    // Marked bear: stamp the manual verdict, then run the SAME calendar prep
    // (calendar assignment + merge analysis) the normal flow uses so these
    // late-added events join the write plan as fully analyzed events.
    const toPrep = [];
    for (const id of markedBearIds) {
      const entry = pending.markedBear[id];
      if (!entry || !entry.event) continue;
      toPrep.push({
        ...entry.event,
        isBearEvent: true,
        bearSource: SharedCore.buildManualBearSource("bear", entry.reason),
      });
      entry.manuallyMarkedBear = true;
    }
    if (toPrep.length > 0) {
      try {
        const globalConfig =
          (results && results.config && results.config.config) || {};
        const prepped = await core.prepareEventsForCalendar(
          toPrep,
          this,
          globalConfig,
        );
        if (!Array.isArray(results.analyzedEvents)) {
          results.analyzedEvents = [];
        }
        // Duplicate-row guard (same ordering defect as the prep-time rescue in
        // SharedCore): these events join the plan after both dedup passes have
        // run, so a twin already in the plan would leave two rows aimed at ONE
        // calendar record. Fold into the existing row when there is one — the
        // owner's verdict still counts either way, so the tally is unchanged.
        const added = [];
        for (const preppedEvent of prepped) {
          const folded = core.foldBearOverrideIntoPlanEntry(
            results.analyzedEvents,
            preppedEvent,
            {
              existingIdentifier:
                preppedEvent._existingEvent &&
                preppedEvent._existingEvent.identifier,
              manualBearSource: preppedEvent.bearSource,
            },
          );
          if (folded) continue;
          results.analyzedEvents.push(preppedEvent);
          added.push(preppedEvent);
        }
        counts.markedBear += prepped.length;
        added.forEach((event) =>
          console.log(
            `📱 Scriptable: Manual override — "${event.title || "Unknown"}" marked bear and prepped for calendar (${event._action || "new"})`,
          ),
        );
      } catch (error) {
        console.warn(
          `📱 Scriptable: Manual bear override prep failed: ${error.message}`,
        );
      }
    }
    return counts;
  }

  // Generate HTML for URL discovery section (discoveryOnly mode results)
  generateDiscoverySection(results) {
    const parserResults = Array.isArray(results && results.parserResults)
      ? results.parserResults
      : [];
    const discoveryParsers = parserResults.filter(
      (r) => r && r.discoveryOnly && r.mermaidGraph,
    );
    if (discoveryParsers.length === 0) return "";

    const sections = discoveryParsers
      .map((r, index) => {
        // Include index to guarantee unique IDs even when multiple parsers share a name
        const safeId = `${(r.name || "parser").replace(/[^a-zA-Z0-9]/g, "_")}_${index}`;
        const nodeCount =
          r.discoveryTree && r.discoveryTree.allNodes
            ? r.discoveryTree.allNodes.length
            : 0;
        const mermaidEncoded = encodeURIComponent(r.mermaidGraph || "");
        const asciiEncoded = encodeURIComponent(r.asciiTree || "");
        // Paste-ready parser entry (the log header line is dropped — the copied
        // text starts at "{" so it pastes straight into parsers[]).
        const suggestedConfigText =
          typeof r.suggestedConfig === "string"
            ? r.suggestedConfig
                .split("\n")
                .filter((line) => !line.startsWith("📋"))
                .join("\n")
                .trim()
            : "";
        const suggestedEncoded = encodeURIComponent(suggestedConfigText);
        const hasSuggestedConfig = suggestedConfigText.length > 0;
        const urlListItems =
          r.discoveryTree && Array.isArray(r.discoveryTree.allNodes)
            ? r.discoveryTree.allNodes
                .map((u) => `<li>${this.escapeHtml(u)}</li>`)
                .join("")
            : "";

        const segmentsByUrl =
          r.discoveryTree && r.discoveryTree.segmentsByUrl
            ? r.discoveryTree.segmentsByUrl
            : {};
        const {
          button: segmentsTabButton,
          panel: segmentsPanel,
          totalSegments,
        } = this.generateDiscoverySegmentsPanel(safeId, segmentsByUrl);
        const hasSegments = totalSegments > 0;

        return `
        <div class="discovery-parser" style="margin-bottom:16px;">
            <div style="font-weight:600; margin-bottom:8px;">${this.escapeHtml(r.name || "Parser")} <span style="font-weight:400; opacity:0.7;">— ${nodeCount} URL(s) found${hasSegments ? `, ${totalSegments} segment(s)` : ""}</span></div>
            <div style="display:flex; gap:6px; margin-bottom:8px; flex-wrap:wrap;">
                ${hasSuggestedConfig ? `<button onclick="switchDiscoveryTab(this,'suggested_${safeId}')" class="disc-tab-btn disc-tab-active" data-tab="suggested_${safeId}">📋 Suggested Config</button>` : ""}
                <button onclick="switchDiscoveryTab(this,'mermaid_${safeId}')" class="disc-tab-btn${hasSuggestedConfig ? "" : " disc-tab-active"}" data-tab="mermaid_${safeId}">Mermaid Graph</button>
                <button onclick="switchDiscoveryTab(this,'ascii_${safeId}')" class="disc-tab-btn" data-tab="ascii_${safeId}">ASCII Tree</button>
                <button onclick="switchDiscoveryTab(this,'urls_${safeId}')" class="disc-tab-btn" data-tab="urls_${safeId}">URL List</button>
                ${segmentsTabButton}
            </div>
            ${
              hasSuggestedConfig
                ? `<div id="suggested_${safeId}" class="disc-tab-panel">
                <div style="display:flex; gap:6px; margin-bottom:6px; flex-wrap:wrap; align-items:center;">
                    <button onclick="copyDiscoveryText(this)" class="log-copy-btn" data-encoded="${this.escapeHtml(suggestedEncoded)}">📋 Copy Config</button>
                    <span style="font-size:12px; color:var(--text-secondary);">Paste into parsers[] in scraper-input.js</span>
                </div>
                <pre class="discovery-output">${this.escapeHtml(suggestedConfigText)}</pre>
            </div>`
                : ""
            }
            <div id="mermaid_${safeId}" class="disc-tab-panel"${hasSuggestedConfig ? ' style="display:none"' : ""}>
                <div style="display:flex; gap:6px; margin-bottom:6px; flex-wrap:wrap;">
                    <button onclick="copyDiscoveryText(this)" class="log-copy-btn" data-encoded="${this.escapeHtml(mermaidEncoded)}">📋 Copy Mermaid</button>
                    <a href="https://mermaid.live" target="_blank" style="padding:4px 10px; background:var(--background-light); border:1px solid var(--border-color); border-radius:6px; font-size:12px; color:var(--primary-color); text-decoration:none;">${this.textLinkLabelHtml("Open mermaid.live")}</a>
                </div>
                <pre class="discovery-output">${this.escapeHtml(r.mermaidGraph || "")}</pre>
            </div>
            <div id="ascii_${safeId}" class="disc-tab-panel" style="display:none">
                <div style="margin-bottom:6px;">
                    <button onclick="copyDiscoveryText(this)" class="log-copy-btn" data-encoded="${this.escapeHtml(asciiEncoded)}">📋 Copy Tree</button>
                </div>
                <pre class="discovery-output">${this.escapeHtml(r.asciiTree || "")}</pre>
            </div>
            <div id="urls_${safeId}" class="disc-tab-panel" style="display:none">
                <ul style="margin:0; padding-left:18px; font-size:12px; font-family:monospace;">${urlListItems}</ul>
            </div>
            ${segmentsPanel}
        </div>
            `;
      })
      .join("");

    return `
    <div class="section">
        <div class="section-header">
            <span class="section-icon">🔍</span>
            <span class="section-title">URL Discovery</span>
            <span class="section-count">${discoveryParsers.length}</span>
        </div>
        <p style="font-size:12px; color:var(--text-secondary); margin:0 0 12px;">Discovery-only mode: links found up to configured depth. Paste the Mermaid graph at <a href="https://mermaid.live" target="_blank">${this.textLinkLabelHtml("mermaid.live")}</a> to visualize.</p>
        ${sections}
    </div>
        `;
  }

  // ---------------------------------------------------------------------------
  // ONE row format for per-field data (owner feedback #5: "I hate how
  // merge/provenance/calendar notes preview are all so different"). The merge
  // comparison, the provenance section and the calendar-notes preview all
  // render through this single row builder — field | value | source/outcome |
  // reason — so the three surfaces read as one table style. Callers pass
  // HTML-safe strings (escape before calling).
  // ---------------------------------------------------------------------------
  buildFieldRowHtml({ fieldHtml, valueHtml, sourceHtml, reasonHtml } = {}) {
    return (
      `<tr class="field-row">` +
      `<td class="field-row-field">${fieldHtml || ""}</td>` +
      `<td class="field-row-value">${valueHtml || ""}</td>` +
      `<td class="field-row-source">${sourceHtml || ""}</td>` +
      `<td class="field-row-reason">${reasonHtml || ""}</td>` +
      `</tr>`
    );
  }

  // The matching table wrapper: one header, four columns, everywhere.
  buildFieldRowsTableHtml(rowsHtml) {
    if (!rowsHtml) return "";
    return (
      `<table class="field-rows-table">` +
      `<tr><th>Field</th><th>Value</th><th>Source / Outcome</th><th>Reason</th></tr>` +
      rowsHtml +
      `</table>`
    );
  }

  // Bounded plain-text value cell for the shared row format. Escapes, cuts at
  // a preview length with a bounded tooltip (never the whole value — that is
  // the page-size bug the merge table already fixed), and renders missing
  // values as an em dash.
  formatFieldRowValueHtml(value) {
    const text = EventProvenance.formatValueText(value);
    if (!text) return '<em class="field-row-missing">—</em>';
    const PREVIEW_MAX = 80;
    const TOOLTIP_MAX = 240;
    if (text.length <= PREVIEW_MAX) return this.escapeHtml(text);
    // safeSubstring: cutting an emoji's surrogate pair in half blanks the page.
    const visible = ScriptableAdapter.safeSubstring(text, 0, PREVIEW_MAX);
    const tooltip =
      text.length > TOOLTIP_MAX
        ? `${ScriptableAdapter.safeSubstring(text, 0, TOOLTIP_MAX)}…`
        : text;
    return `<span title="${this.escapeHtml(tooltip)}">${this.escapeHtml(visible)}…</span><span class="cmp-more"> ${text.length} chars</span>`;
  }

  // Generate HTML for individual event card
  generateEventCard(event, runInfo = {}, bearOptions = null) {
    // bearOptions carries this card's bear verdict + bridge index (see
    // buildBearVerdictActionsHtml). Absent → a plain card with no verdict row,
    // which is what the standalone-card unit tests and any future caller get.
    const bearOpts =
      bearOptions && typeof bearOptions === "object" ? bearOptions : {};
    const isDroppedCard = bearOpts.dropped === true;
    const bearVerdictRow = this.buildBearVerdictActionsHtml(bearOpts);
    const intentAction = this.normalizeIntentAction(event) || "other";
    const writeAction = this.getWriteActionFromEvent(event);
    // Compressed merge state (owner: "the merge/write section in the
    // expanded details should just be the merge tag and maybe a new write
    // tag on the main card"): the MERGE badge carries the changed-field
    // count (·N), computed from the SAME per-field records the details
    // table renders, so the tag and the table can never disagree.
    const changedFieldCount = this.countChangedMergeFields(event);
    const mergeCountSuffix =
      changedFieldCount === null ? "" : ` ·${changedFieldCount}`;
    // Dropped-as-non-bear cards never reached calendar analysis, so their
    // intent/write labels would read "OTHER / OTHER" — the drop badge and the
    // bear-check reason say something true instead.
    const actionBadge = isDroppedCard
      ? '<span class="action-badge badge-error">🚫 DROPPED — NOT BEAR</span>'
      : {
          new: '<span class="action-badge badge-new">NEW</span>',
          merge: `<span class="action-badge badge-merge">MERGE${mergeCountSuffix}</span>`,
          conflict: '<span class="action-badge badge-warning">CONFLICT</span>',
          missing_calendar:
            '<span class="action-badge badge-error">MISSING CALENDAR</span>',
          series_match:
            '<span class="action-badge badge-merge">SERIES MATCH</span>',
        }[intentAction] ||
        '<span class="action-badge badge-warning">OTHER</span>';
    // Recurring series are display+export only (never auto-written): badge
    // the card and offer the ICS export instead of a calendar write.
    const recurringBadge = SharedCore.isRecurringSeriesEvent(event)
      ? '<span class="action-badge badge-warning recurring-badge">🔁 recurring — save via ICS</span>'
      : "";
    // Additive second badge: "recurring — save via ICS" reads identically
    // whether this series is already in the calendar or has never been seen.
    // When the run matched a saved series, say so on the card — that ambiguity
    // is what made a matched CubScout look like a brand-new event.
    const seriesMatchBadge =
      event && event._seriesMatch
        ? '<span class="action-badge badge-merge series-match-badge">🔁 already saved — matches this series</span>'
        : "";
    // Additive third badge, same pattern as seriesMatchBadge: report-only
    // sanity flags (SharedCore.getEventSanityFlags) — compact codes only,
    // details live in the run log's ⚠️ SANITY line. Never changes the
    // action badge or the write plan.
    const sanityFlags = Array.isArray(event && event._sanityFlags)
      ? event._sanityFlags
      : [];
    const sanityBadge =
      sanityFlags.length > 0
        ? `<span class="action-badge badge-warning sanity-flag-badge">⚠️ sanity: ${this.escapeHtml(
            sanityFlags.map((flag) => flag.code).join(", "),
          )}</span>`
        : "";
    // Same-venue overlap chip (report-only, stamped by the ⚔️ OVERLAP pass in
    // shared-core): another DIFFERENT event claims overlapping time at this
    // venue — the venue's own data may double-book the slot (ONYX vs SUNDAY
    // BEER BUST). Surfaced only; the owner resolves it.
    const venueOverlaps = Array.isArray(event && event._venueOverlap)
      ? event._venueOverlap.filter((entry) => entry && entry.withTitle)
      : [];
    const venueOverlapBadge =
      venueOverlaps.length > 0
        ? `<span class="action-badge badge-warning venue-overlap-badge">⚔️ overlaps: ${this.escapeHtml(
            venueOverlaps.map((entry) => entry.withTitle).join(", "),
          )}</span>`
        : "";
    // Additive fourth badge, same pattern again: a slot-host source writes a
    // single-occurrence override of a series it does not own. Neither NEW nor
    // a series change — say which night it replaces so the action badge above
    // ("MERGE"/"CREATE") is not the only thing the card claims.
    const overrideOccurrenceLabel = this.isSingleOccurrenceOverride(event)
      ? this.getOverrideOccurrenceLabel(event)
      : "";
    const overrideBadge = this.isSingleOccurrenceOverride(event)
      ? `<span class="action-badge badge-merge series-override-badge">🗓️ override — this date only${
          overrideOccurrenceLabel
            ? `: ${this.escapeHtml(overrideOccurrenceLabel)}`
            : ""
        }</span>`
      : "";
    // Fifth badge: the refusal case. This event's source owns the series and
    // asserts a different schedule — the card says so, the proposals section
    // carries the detail, and nothing about the write plan changes.
    const seriesProposalBadge = this.getSeriesChangeProposal(event)
      ? '<span class="action-badge badge-warning series-proposal-badge">📐 series change proposed — not written</span>'
      : "";
    // Cadence a slot-host page implies. Reported, never turned into an RRULE.
    const cadenceHint = this.getCadenceHint(event);
    const cadenceHintNote = cadenceHint
      ? `<div class="write-action-note">Cadence hint (not written): ${this.escapeHtml(
          [
            cadenceHint.rrule,
            cadenceHint.evidence ? `“${cadenceHint.evidence}”` : "",
          ]
            .filter(Boolean)
            .join(" — "),
        )}</div>`
      : "";
    const dropDetail = [
      bearOpts.dropReason ? String(bearOpts.dropReason) : "",
      bearOpts.dropHost ? `from ${bearOpts.dropHost}` : "",
    ]
      .filter(Boolean)
      .join(" • ");
    // The expander's "Intent: … • Write: …" note is compressed onto the
    // face: intent is the action badge, the write plan is the write tag
    // below. Only dropped cards keep an expander note (the bear-check
    // reason, which has no badge of its own).
    const writeBadge =
      !isDroppedCard && writeAction
        ? `<span class="action-badge badge-write write-badge">${this.formatWriteActionLabel(writeAction)}</span>`
        : "";
    const actionNote = isDroppedCard
      ? dropDetail
        ? `<div class="write-action-note">Bear check: ${this.escapeHtml(dropDetail)}</div>`
        : ""
      : "";

    const eventDate = new Date(event.startDate);
    const endDate = event.endDate ? new Date(event.endDate) : null;

    // Get timezone from city configuration instead of expecting it on the event
    const timezone = this.getTimezoneForCityOrUtc(event.city);
    const timeZoneOptions = { timeZone: timezone };

    const dateStr = eventDate.toLocaleDateString("en-US", {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      ...timeZoneOptions,
    });
    const timeStr = eventDate.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      ...timeZoneOptions,
    });
    // End-time honesty (owner feedback #2): some feeds publish NO end time —
    // Eagle LA's MEC feed stamps endDate === startDate on every event — and
    // the old card rendered that as "9:00 PM - 9:00 PM", a fabricated end.
    // A card may only claim an end that actually exists: the end renders
    // only when it is strictly AFTER the start; otherwise the date line says
    // "(no end listed)". Never fabricate.
    const hasRealEnd = !!(
      endDate &&
      Number.isFinite(endDate.getTime()) &&
      Number.isFinite(eventDate.getTime()) &&
      endDate.getTime() > eventDate.getTime()
    );
    const endTimeStr = hasRealEnd
      ? endDate.toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          ...timeZoneOptions,
        })
      : "";
    // Multi-day events: when the end falls on a DIFFERENT calendar day than
    // the start in the event's timezone, render the end DATE too — an
    // Aug 28–31 festival card used to read "Thu, Aug 28 … 9:00 PM - 2:00 AM"
    // as if it were one Thursday night. Same-calendar-day events render
    // byte-identically to before. A past-midnight bar night (9 PM - 2 AM)
    // does cross a calendar day, so its card now says which day the 2 AM
    // belongs to — that is the disambiguation this exists for. Day equality
    // is judged in the event's timezone via the same toLocaleDateString
    // options, never via UTC date math.
    const isMultiDay =
      hasRealEnd &&
      endDate.toLocaleDateString("en-US", timeZoneOptions) !==
        eventDate.toLocaleDateString("en-US", timeZoneOptions);
    const endDateStr = isMultiDay
      ? endDate.toLocaleDateString("en-US", {
          weekday: "short",
          year: "numeric",
          month: "short",
          day: "numeric",
          ...timeZoneOptions,
        })
      : "";

    // Also show UTC time for verification
    const utcTimeStr = eventDate.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });
    const endUtcTimeStr = hasRealEnd
      ? endDate.toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          timeZone: "UTC",
        })
      : "";
    // Same multi-day treatment for the UTC verification row, judged in UTC
    // calendar days (which can differ from the event-timezone judgement
    // above — each row is honest about its own timezone).
    const endUtcDateStr =
      hasRealEnd &&
      endDate.toLocaleDateString("en-US", { timeZone: "UTC" }) !==
        eventDate.toLocaleDateString("en-US", { timeZone: "UTC" })
        ? endDate.toLocaleDateString("en-US", {
            weekday: "short",
            year: "numeric",
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          })
        : "";

    // Use the final notes that will actually be saved
    const notes = event.notes || "";
    const calendarName = this.getCalendarNameForDisplay(event);

    // Computed evidence panel (SharedCore attaches _evidenceLines during
    // calendar prep); "" when absent — e.g. saved-run display (fail open).
    // Rendered inside the debug raw-display block ONLY (owner: "This section
    // doesn't really help me") — display placement change, the lines stay in
    // the run JSON untouched.
    const evidenceBlock = this.buildEvidenceLinesHtml(event._evidenceLines);
    // Event Builder prefill link (every card) + ICS export (recurring cards)
    // + copy-JSON + export-issue (round 4: folded out of the debug expander).
    const eventActionsRow = this.buildEventCardActionsHtml(event, runInfo);

    // ----- Dense default face (wave 7, reorganized round 3) ---------------
    // The always-visible face of the card, everything a review needs with no
    // tap (owner feedback #4/#6: "I don't like pressing 'see more' on every
    // fucking event", "show more with less by default"): small thumbnail,
    // badges + title, the FULL 📅 date line (start – end, end date only when
    // it falls on a different day, "(no end listed)" when no real end
    // exists), and one compact 📍 route line (bar • short address • pin
    // link). Round 3 dissolved the "Details" expander: the clamped
    // description, link chips, merge comparison and notes preview live on
    // the card body. Round 4 dissolved the debug expander too — UTC and the
    // calendar chip sit on the face, provenance rows fold into the merge
    // table, and only the hidden Raw-mode payload remains below the body.
    // ONE date string, used verbatim on the face. Round 4 (owner: "can it
    // magically move the whole end date to the next line?"): each datetime
    // HALF is an atomic .dt-nowrap span and only the separator may break, so
    // a narrow screen moves the whole end datetime down instead of splitting
    // it after the date.
    // A whole-day event (see SharedCore.applyAllDayConvention) prints its
    // day, or first and last day, and says which kind it is — a real all-day
    // event, or one whose time the page never gave: never the span's own
    // "12:00 AM - 11:59 PM".
    const wholeDayKind = SharedCore.wholeDayKind(event);
    const allDayCard = wholeDayKind !== "";
    const dateLineHtml = allDayCard
      ? `<span class="dt-nowrap">${dateStr}</span>${
          endDateStr ? ` - <span class="dt-nowrap">${endDateStr}</span>` : ""
        } · ${
          wholeDayKind === "time-unknown"
            ? 'time not listed <span class="no-end-note">(saved as all-day)</span>'
            : "all day"
        }`
      : `<span class="dt-nowrap">${dateStr} ${timeStr}</span>${
      hasRealEnd
        ? ` - <span class="dt-nowrap">${endDateStr ? `${endDateStr} ` : ""}${endTimeStr}</span>`
        : ' <span class="no-end-note">(no end listed)</span>'
    }`;
    // UTC verification, folded from the dissolved debug expander onto the
    // face date area — smaller, muted, no block of its own. The face's main
    // line already carries the no-end honesty note, so this stays compact.
    const utcFaceHtml = `<span class="event-headline-utc">🌍 <span class="dt-nowrap">${utcTimeStr}</span>${
      endUtcTimeStr
        ? ` - <span class="dt-nowrap">${endUtcDateStr ? `${endUtcDateStr} ` : ""}${endUtcTimeStr}</span>`
        : ""
    } UTC</span>`;
    const headlineVenue = event.venue || event.bar || "";
    // Tappable route line (owner: "Can we make the bar, address, and
    // coordinates be links? Then make the route link on the list too?
    // Instead of having it in both the main card and expanded details"):
    // every part links out through the SAME openMapVerify bridge — bar →
    // the event's own gmaps/place link when it has one, else a
    // "<bar>, <city>" maps search; address → a maps search on the FULL
    // stored address (short street form stays the visible label); pin → the
    // stored coordinates; plus the Route directions link that used to live
    // in the expander's Verify row. The expander's venue/address/coordinates
    // rows and Verify row are GONE — this line is the one place a card
    // carries route info.
    const routeBridgeLink = (url, labelHtml, extraClass) => {
      if (!url) return "";
      const id = this.registerMapVerifyUrl(url);
      return `<a href="#" onclick="return openMapVerify(this)" data-map-url-id="${id}" class="map-verify-link ${extraClass}">${this.textLinkLabelHtml(labelHtml)}</a>`;
    };
    const routeStreetAddress =
      typeof event.address === "string"
        ? event.address.split(",")[0].trim()
        : "";
    const routePinUrl = this.buildPinMapsSearchUrl(event.location);
    const routeParts = [];
    if (headlineVenue) {
      const ownGmapsLink = [event.gmaps, event.googleMapsLink].find((url) =>
        this.isSafeExternalUrl(url),
      );
      const barUrl =
        ownGmapsLink || this.buildBarMapsSearchUrl(headlineVenue, event.city);
      routeParts.push(
        routeBridgeLink(
          barUrl,
          this.escapeHtml(headlineVenue),
          "route-bar-link",
        ) || this.escapeHtml(headlineVenue),
      );
    }
    if (routeStreetAddress && routeStreetAddress !== headlineVenue) {
      const addressUrl = this.buildAddressMapsSearchUrl(
        event.address,
        event.city,
      );
      routeParts.push(
        routeBridgeLink(
          addressUrl,
          this.escapeHtml(routeStreetAddress),
          "route-address-link",
        ) || this.escapeHtml(routeStreetAddress),
      );
    }
    if (routePinUrl) {
      routeParts.push(
        routeBridgeLink(
          routePinUrl,
          this.escapeHtml(this.buildPinMapsQuery(event.location)),
          "route-pin-link",
        ),
      );
    }
    const routeDirectionsUrl = this.buildRouteMapsDirectionsUrl({
      bar: headlineVenue,
      city: event.city,
      address: event.address,
      coordinates: event.location,
    });
    if (routeDirectionsUrl) {
      routeParts.push(
        routeBridgeLink(routeDirectionsUrl, "Route", "route-directions-link"),
      );
    }
    const routeLineHtml =
      routeParts.length > 0
        ? `<div class="event-route-line">📍 ${routeParts.join('<span class="route-sep"> • </span>')}</div>`
        : "";
    // Reason chip ON the headline: a card that will not be written says why
    // without expanding. Dropped cards reuse the bear-check reason; withheld
    // and already-saved cards get the section reason passed in by the pile
    // classifier (sectionReason is '' for plain actionable cards).
    const headlineReason = isDroppedCard
      ? dropDetail
      : bearOpts.sectionReason
        ? String(bearOpts.sectionReason)
        : "";
    const headlineReasonChip = headlineReason
      ? `<span class="headline-reason-chip">${this.escapeHtml(headlineReason)}</span>`
      : "";
    // Repeated-image badge: generateRichHTML censuses image URLs across the
    // whole run; the same URL on 3+ cards is a venue placeholder tile, not
    // this event's artwork. Feature-detected — standalone card renders (no
    // census map) badge nothing. Generic counting only, no filename/domain
    // matching.
    const repeatedImageCount =
      this._repeatedImageCounts instanceof Map &&
      typeof event.image === "string"
        ? this._repeatedImageCounts.get(event.image.trim()) || 0
        : 0;
    const isRepeatedImage = repeatedImageCount >= 3;

    // Default-visible thumbnail (owner: "it removed the image" — the image
    // MUST be visible without a tap). Fixed small vertical slot with
    // object-fit cover (CSS .event-thumb) so a huge poster can never blow up
    // the card height on an iPhone screen. Placeholder-badged images from
    // the per-run census stay VISIBLE — greyed with a tiny chip, exactly the
    // flag-don't-drop treatment the full image block in the expander uses.
    const thumbHtml =
      typeof event.image === "string" && event.image.trim()
        ? `<div class="event-thumb${isRepeatedImage ? " venue-placeholder-thumb" : ""}" onclick="toggleThumbSize(this)">
                <img src="${this.escapeHtml(event.image)}" alt="Event image" onerror="this.style.display='none'">
                ${
                  isRepeatedImage
                    ? `<div class="event-thumb-badge">🖼️ placeholder ×${repeatedImageCount}</div>`
                    : ""
                }
            </div>`
        : "";

    // Description ON the face, clamped to ~2 lines by CSS; a tap toggles the
    // clamp via in-page toggleDescClamp (plain page JS, no native bridge —
    // an expand/collapse never leaves the page).
    const descriptionHtml = event.description
      ? `<div class="event-desc clamped" onclick="toggleDescClamp(this)">${this.escapeHtml(event.description)}</div>`
      : "";
    const teaHtml = event.tea
      ? `
                <div class="event-detail" style="background: #e8f5e9; padding: 8px; border-radius: 5px; margin-top: 8px;">
                    <span>☕</span>
                    <span style="font-style: italic;">${this.escapeHtml(event.tea)}</span>
                </div>`
      : "";
    // Side-by-side link chips with meaningful labels (registrable domain /
    // @handle / "maps") replacing the stacked one-per-row link list — and
    // gmaps joins the row (owner: "we're missing some links like gmaps").
    const linksRowHtml = this.buildEventLinksRowHtml(event);
    // Calendar Notes Preview in the SAME .card-subsection container style
    // as the merge comparison (owner: "it's like they have an extra
    // container around them").
    const notesPreviewHtml = notes
      ? `
            <details class="card-subsection notes-preview-subsection">
                <summary>📝 Calendar Notes Preview</summary>
                <div class="notes-preview">
                    ${(() => {
                      // ONE FORMAT (owner feedback #5): the notes
                      // preview renders through the same
                      // field | value | source | reason row builder
                      // the merge table and provenance section use.
                      const rowsHtml = notes
                        .split("\n")
                        .filter((line) => line.trim() !== "")
                        .map((line) => {
                          const colonIndex = line.indexOf(":");
                          if (colonIndex > 0) {
                            // Key-value metadata line
                            const key = line.substring(0, colonIndex).trim();
                            const value = line
                              .substring(colonIndex + 1)
                              .trim();
                            return this.buildFieldRowHtml({
                              fieldHtml: `<strong>${this.escapeHtml(key)}</strong>`,
                              valueHtml: this.formatFieldRowValueHtml(value),
                              sourceHtml: "calendar notes",
                            });
                          }
                          // Freeform description line
                          return this.buildFieldRowHtml({
                            valueHtml: this.formatFieldRowValueHtml(line),
                            sourceHtml: "calendar notes",
                          });
                        })
                        .join("");
                      return (
                        this.buildFieldRowsTableHtml(rowsHtml) ||
                        "<em>No notes</em>"
                      );
                    })()}
                </div>
            </details>`
      : "";
    // Merge comparison as a .card-subsection (no stray divider line above
    // it), with a TRUTHFUL diff-state chip: "changed" means the merge left
    // the field different from what the calendar already had —
    // countChangedMergeFields counts the SAME records the table renders and
    // the line view collapses by, so chip, table and line view can never
    // disagree (the old chip compared scraper vs calendar and said "Has
    // changes" over a table of "23 fields unchanged").
    const showComparison = !!(
      event._original && this.normalizeIntentAction(event) !== "new"
    );
    let comparisonHtml = "";
    if (showComparison) {
      // A card that sits in the merge pile is, by definition, going to be
      // written — so its chip must never read "no changes" (owner, 2026-09-13:
      // "Events to merge (adding info) shows events that have no changes").
      // Zero CHANGED FIELDS with a write still pending means the change is in
      // the notes, which this table deliberately does not render.
      const writePending =
        event._mergeNoOp === false &&
        this.normalizeIntentAction(event) === "merge";
      const diffChip =
        changedFieldCount === null
          ? ""
          : changedFieldCount === 0
            ? (writePending
                ? '<span class="merge-diff-chip merge-diff-changed">• notes only</span>'
                : '<span class="merge-diff-chip merge-diff-none">• no changes</span>')
            : `<span class="merge-diff-chip merge-diff-changed">• ${changedFieldCount} changed</span>`;
      const eventId =
        event.key || `event-${Math.random().toString(36).substr(2, 9)}`;
      // Decode HTML entities before creating safe ID
      const decodedEventId = eventId
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const safeEventId = decodedEventId.replace(/[^a-zA-Z0-9\-_]/g, "_"); // Create safe ID for DOM elements
      // Round 4: the "N fields | N fields | N fields" counts banner is
      // DELETED from display entirely — the counts stay in the run JSON.
      comparisonHtml = `
            <div class="card-subsection merge-comparison-subsection">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <div style="display: flex; align-items: center; cursor: pointer; flex: 1;"
                         onclick="toggleComparisonSection('${safeEventId}')">
                        <h4 class="card-subsection-title" style="margin: 0; font-size: 14px;">
                            <span id="expand-icon-${safeEventId}" style="display: inline-block; width: 20px; transition: transform 0.2s;">▶</span>
                            📊 ${event._action === "conflict" ? "Conflict Resolution" : "Merge Comparison"}
                            ${diffChip}
                        </h4>
                    </div>
                    <button onclick="toggleDiffView(this, '${safeEventId}');"
                            style="padding: 4px 10px; font-size: 11px; background: var(--primary-color); color: var(--text-inverse); border: none; border-radius: 8px; cursor: pointer; font-family: var(--font-sans); font-weight: 500; display: none;"
                            id="diff-toggle-${safeEventId}">
                        Switch to Line View
                    </button>
                </div>

                <div id="comparison-content-${safeEventId}" style="display: none;">
                <!-- Table view (default) -->
                <div id="table-view-${safeEventId}" class="diff-view" style="display: block; padding: 10px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                        <div style="font-size: 12px; color: #666;">
                            <strong>📊 Field-by-Field Comparison</strong>
                            <div style="font-size: 10px; margin-top: 2px; color: #888;">
                                Shows how each field will be merged between existing and new event data
                            </div>
                        </div>
                        <button onclick="copyEventJSON(this)" class="copy-json-btn">
                            📋 Copy JSON
                        </button>
                    </div>
                    ${this.buildChangeRowsTableHtml(
                      this.claimMergeDiffBudget(
                        "field-by-field comparison",
                        this.generateComparisonRowsCompressed(event),
                        event,
                        { asTableRow: true, colspan: 2 },
                      ),
                    )}
                </div>

                <!-- Line view (hidden by default) -->
                <div id="line-view-${safeEventId}" class="diff-view" style="display: none; padding: 10px;">
                    <div style="margin-bottom: 12px;">
                        <strong style="font-size: 12px; color: #666;">📝 Line-by-Line Diff</strong>
                        <div style="font-size: 10px; margin-top: 2px; color: #888;">
                            Git-style diff showing additions (+), deletions (-), and unchanged (=) fields
                        </div>
                    </div>
                    ${this.claimMergeDiffBudget(
                      "line-by-line diff",
                      this.generateLineDiffView(event),
                      event,
                    )}
                </div>
                </div>
            </div>`;
    }

    let html = `
        <div class="event-card${isDroppedCard ? " bear-dropped-card" : ""}">
            <div class="event-headline">
                <div class="event-headline-badges">${actionBadge}${writeBadge}${recurringBadge}${seriesMatchBadge}${sanityBadge}${venueOverlapBadge}${overrideBadge}${seriesProposalBadge}${headlineReasonChip}<span class="calendar-chip">📱 ${this.escapeHtml(calendarName)}</span></div>
                <div class="event-headline-main">
                    ${thumbHtml}
                    <div class="event-headline-body">
                        <div class="event-title">${this.escapeHtml(event.title || event.name)}</div>
                        <div class="event-headline-meta">
                            <span class="event-headline-date">📅 ${dateLineHtml}</span>${
                              event.price
                                ? ` <span class="event-headline-price">💵 ${this.escapeHtml(event.price)}</span>`
                                : ""
                            } ${utcFaceHtml}
                        </div>
                        ${routeLineHtml}
                    </div>
                </div>
            </div>
            <!-- Face controls: verdict pill + event-builder icon side by side
                 (owner: "Event builder top right? Or next to bear verdict?").
                 The details expander is GONE — everything below is the main
                 section of the card. -->
            <div class="event-face-controls">${bearVerdictRow}${eventActionsRow}</div>
            <div class="event-details">
            ${actionNote}${cadenceHintNote}
            ${descriptionHtml}
            ${teaHtml}
            ${linksRowHtml}
            <!-- Round 5 (owner: "Can merge comparison be below calendar
                 notes preview?"): notes preview FIRST, merge comparison
                 after it. -->
            ${notesPreviewHtml}
            ${comparisonHtml}

            <!-- Simplified metadata -->
            ${
              event._action === "conflict" && event._conflicts
                ? `
                <div class="conflict-info">
                    <strong>⚠️ Overlapping Events:</strong> ${event._conflicts.length} event(s) at same time
                    <div style="margin-top: 10px;">
                    ${event._conflicts
                      .map((conflict) => {
                        const shouldMerge = event._conflictAnalysis?.find(
                          (a) => a.event === conflict,
                        )?.shouldMerge;
                        return `
                        <div style="background: ${shouldMerge ? "#d4edda" : "#f8d7da"}; padding: 8px; border-radius: 5px; margin-bottom: 5px;">
                            <div style="display: flex; justify-content: space-between; align-items: center;">
                                <div>
                                    <strong>"${this.escapeHtml(conflict.title)}"</strong>
                                    <div style="font-size: 12px; color: #666; margin-top: 2px;">
                                        ${(() => {
                                          // Get timezone from city configuration instead of expecting it on the conflict
                                          const timezone =
                                            this.getTimezoneForCityOrUtc(
                                              event.city,
                                            );
                                          return new Date(
                                            conflict.startDate,
                                          ).toLocaleString("en-US", {
                                            timeZone: timezone,
                                          });
                                        })()}
                                    </div>
                                </div>
                                <div style="font-size: 12px; font-weight: 600; color: ${shouldMerge ? "#155724" : "#721c24"};">
                                    ${shouldMerge ? "✓ Will Merge" : "✗ Different Event"}
                                </div>
                            </div>
                        </div>
                        `;
                      })
                      .join("")}
                    </div>
                </div>
            `
                : ""
            }
            
            ${
              event._action === "missing_calendar"
                ? `
                <div class="conflict-info">
                    <strong>Calendar "${this.escapeHtml(calendarName)}" not found!</strong>
                    <br>Please create this calendar manually before running the scraper.
                </div>
                        `
                : ""
            }
            </div>

            <!-- Round 4: the debug expander is dissolved. UTC + calendar
                 target live on the face, the counts banner is display-deleted,
                 provenance rows fold into the merge table, export-issue moved
                 to the card actions. The raw payload stays embedded here —
                 hidden by default, shown by Raw mode — because Copy JSON and
                 prettyPrintCardPayloads read this card's pre.raw-json. -->
            <div class="raw-display">
                ${evidenceBlock}
                ${(() => {
                  // ONE payload per card. Keeps _original (merge provenance)
                  // but drops the AI prompt/validation blobs — see
                  // buildEmbeddedEventJson — and is budgeted so a big run
                  // cannot grow the page without bound (buildBudgetedEventJson).
                  // Hostile field getters must cost this card its debug dump,
                  // never the whole results page.
                  try {
                    const payload = this.buildBudgetedEventJson(event, runInfo);
                    const what = [
                      payload.dropped.length
                        ? `dropped ${payload.dropped.join(", ")}`
                        : "",
                      payload.truncated && payload.truncated.length
                        ? `shortened ${payload.truncated.slice(0, 6).join(", ")}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join("; ");
                    const notice = payload.capped
                      ? `<div class="payload-cap-note">✂️ Debug JSON trimmed to fit the page (${this.escapeHtml(
                          what,
                        )}). Everything trimmed is still rendered above in this card; the untrimmed event is in the saved run file${
                          payload.runFile
                            ? ` <code>${this.escapeHtml(payload.runFile)}</code>`
                            : ""
                        }.</div>`
                      : "";
                    return `${notice}<pre class="raw-json">${this.escapeHtml(payload.json)}</pre>`;
                  } catch (error) {
                    return `<pre class="raw-json">{"_error":"debug payload unavailable — see the saved run file"}</pre>`;
                  }
                })()}
                <div style="margin-top: 8px; text-align: right;">
                    <button onclick="copyEventJSON(this)" class="copy-json-btn">
                        📋 Copy JSON
                    </button>
                </div>
            </div>
        </div>
        `;

    return html;
  }

  // Shared serializer for every place a full event is embedded into the
  // results HTML (the two "Copy JSON" button attributes and the raw <pre>
  // debug dump). ONE replacer so the slimming rules live in one place:
  //   - _aiPrompts/_aiValidation are dropped at ANY depth — the full AI
  //     prompt texts are already surfaced via the dedicated "🤖 AI Prompts"
  //     button, and duplicating ~20 KB of them per event 2-3x per card is
  //     what pushed the Bearracuda run's page (1.76 MB) past
  //     WebView.loadHTML's silent ~1 MB white-screen threshold
  //     (runs 20260725-205758/210227).
  //   - _original is dropped entirely from the BUTTON embeds
  //     (includeOriginal: false); the raw <pre> keeps it (minus the AI
  //     blobs) since that's where a human reads the merge provenance.
  //   - _parserConfig/_existingEvent/_conflicts/placeId/function slimming
  //     is unchanged from the previous inline replacers.
  //   - pretty:false emits the SAME object with no indentation. The card now
  //     embeds the payload exactly once (compact, in the raw <pre>) and the
  //     page re-indents it in the DOM on load, so the ~15% of the payload
  //     that was pure indent whitespace never crosses into the HTML string.
  buildEmbeddedEventJson(event, { includeOriginal = true, pretty = true } = {}) {
    return JSON.stringify(
      event,
      (key, value) => {
        if (key === "_aiPrompts" || key === "_aiValidation") {
          return undefined; // Already available via the AI Prompts button
        }
        if (!includeOriginal && key === "_original") {
          return undefined;
        }
        if (key === "_parserConfig" && value) {
          return { name: value.name, parser: value.parser };
        }
        if (key === "_existingEvent" && value) {
          return {
            title: value.title,
            identifier: value.identifier,
          };
        }
        if (key === "_conflicts" && value && Array.isArray(value)) {
          return value.map((c) => ({
            title: c.title,
            startDate: c.startDate,
            identifier: c.identifier,
          }));
        }
        if (key === "placeId") {
          return undefined; // Hide placeId from debug display
        }
        if (typeof value === "function") {
          return "[Function]";
        }
        return value;
      },
      pretty ? 2 : 0,
    );
  }

  // ---------------------------------------------------------------------
  // Embedded-payload budget.
  //
  // The debug JSON is the single heaviest thing a card emits, and it grows
  // with the event's own content (notes/description/_original), so "it fits
  // today" was luck, not design: run 20260803-143036 (52 events) rendered a
  // 3198 KB page and WebView.loadHTML white-screened.
  //
  // The budget is DOCUMENT-scoped, not per-card: every card gets
  // TOTAL_BUDGET / eventCount, clamped to a per-card maximum so small runs
  // (the common case) are never touched. That makes the payload contribution
  // O(TOTAL_BUDGET) instead of O(events x content) — a 200-event run is
  // bounded by the same constant a 5-event run is.
  //
  // Nothing here is deleted silently: whatever gets pruned is named in the
  // in-card notice, stamped into the copied JSON under `_trimmed`, and
  // logged once per run by logEventJsonBudgetReport().
  // ---------------------------------------------------------------------
  static get EVENT_JSON_TOTAL_BUDGET_BYTES() {
    return 220 * 1024;
  }

  static get EVENT_JSON_MAX_PER_CARD_BYTES() {
    return 24 * 1024;
  }

  // Same shape, one level up: a document-wide allowance for the two merge
  // DIFF RENDERINGS (the 📊 Merge Comparison table and its line-by-line
  // alternate view). Both are collapsed by default and both are derived
  // views of _original, which the card's own payload still carries — so
  // trimming them defers detail, it never destroys the only copy.
  static get MERGE_DIFF_TOTAL_BUDGET_BYTES() {
    return 400 * 1024;
  }

  static get MERGE_DIFF_MAX_PER_CARD_BYTES() {
    return 40 * 1024;
  }

  // Ceiling for the whole page, in UTF-8 BYTES (what WebKit actually holds,
  // not the UTF-16 code-unit count this used to measure — every non-ASCII
  // character in the page, and there are many, made the old number too small).
  //
  // The previous value, 1923 KB, was circular: it was set to "the largest
  // page the owner had ever reviewed", so by construction it could never fire
  // below its own evidence. It then failed to fire on the BEEFMINCE run,
  // which came up blank at 986 KB — half of it. 960 KB sits just under that
  // observed blank, and comfortably above the 825 KB the same run now
  // renders at after the Run Logs cut, so it warns approaching the danger
  // zone instead of after it.
  //
  // 960 KB was still too high, and for the same reason as 1923 KB before it:
  // it was picked from a blank page's own size instead of from a size that had
  // been PROVEN to render. The liveness beacons added in #1629 finally made
  // that provable per run. One deployed build, 2026-08-04:
  //
  //     Dallas Eagle  486 KB  ✅ painted, interacted
  //     Goldiloxx     248 KB  ✅ rendered
  //     CHUNK         862 KB  ✅ painted, interacted
  //     Furball       489 KB  ✅ painted, interacted
  //     BEEFMINCE     955 KB  ❌ no beacon at all (3 runs out of 3)
  //
  // "No beacon at all" means WebKit never ran the page: no DOM, no scripts,
  // literally <html><head></head><body></body></html>. So the cliff is
  // somewhere in (862, 955] and 960 KB sat ABOVE it — BEEFMINCE measured
  // 959 KB UTF-8, slipped under the guard, and white-screened anyway.
  //
  // 800 KB is the largest round number that keeps a ~7% margin under the
  // 862 KB that is actually proven to render. It is deliberately NOT set to
  // the largest observed success: the cliff's true position is unknown, only
  // bounded, and the cost of being over it is a blank screen with no
  // diagnostics on it.
  //
  // Crossing it is not a warning — see applyResultsHtmlSizeGuard, which sheds
  // page content until the page is back under this number. A banner cannot do
  // that job: a banner lives INSIDE the document WebKit refuses to run.
  //
  // ---- CORRECTION: the 955 KB failure above was never a size failure. ----
  // That BEEFMINCE page carried two LONE SURROGATES (a provenance preview cut
  // through the middle of 🏳), and WebKit renders the empty shell for ANY
  // document containing one — reproduced against real WebKit at 49 CHARACTERS.
  // Paginated, the same run blanked only on page 3 (371 KB, its SMALLEST
  // page), the one holding the bad card, while 383 KB and 376 KB rendered.
  // So "the cliff is in (862, 955]" was an inference from a poisoned sample:
  // there is no size-attributable blank anywhere in the record.
  //
  // 800 KB was therefore shedding real review detail off pages that would
  // have rendered — CHUNK at 862 KB is a page that WORKED. Raised to 1 MB:
  // above every page ever observed on device (largest: 959 KB), so no run in
  // the recorded history is shed or split at all, while still bounding a
  // genuinely runaway future run. The lone-surrogate sweep in
  // finalizeRenderedHtml is what actually keeps a page from blanking now, and
  // the liveness beacons still report it per page if one ever does.
  //
  // ---- CORRECTION: 1 MB was an over-correction. ----
  // With the surrogate fixed and deployed, the very next run put an 878 KB
  // single page on the device and it did not blank — it HUNG. No sheet, no
  // return, force-quit; the log ends on "Presenting results UI...". The same
  // page renders fine in desktop WebKit, so this is iOS resource exhaustion,
  // not a content defect, and it is a size-shaped failure after all: the
  // surrogate bug was confounding the earlier reads, not standing in for them.
  //
  // Lowered to 768 KB. Note what this number is NOT anchored on: not 878 KB,
  // the failure (that is the anchoring mistake made three times already —
  // 1923 → 960 → 800 → 1024 KB, each picked off a page that failed). It is a
  // BACKSTOP number now, and pagination is the primary defence, so it is set
  // by its two jobs: 1.5x the 512 KB page budget, so it can never fire on a
  // page the packer planned, and comfortably under the one size at which the
  // device has actually failed. CHUNK's 864 KB success no longer argues for
  // raising it — CHUNK is two ~430 KB pages now.
  static get RESULTS_HTML_MAX_BYTES() {
    return 768 * 1024;
  }

  // Per-PAGE budget for the Scriptable flow (the web flow never pages).
  //
  // Everything above this line is a ceiling: an estimate of where the cliff
  // is, which the page is allowed to walk right up to. Three of those
  // estimates have now been wrong. This number is a different kind of thing —
  // a budget the page is built to, low enough that where the cliff actually
  // sits stops mattering:
  //
  //   248 KB   rendered ✅        400 KB budget
  //   486 KB   rendered ✅          ↑ under FOUR independently observed
  //   489 KB   rendered ✅            successes, not just the largest one
  //   862 KB   rendered ✅          ↑ 46% of the biggest proven success
  //   955 KB   BLANK    ❌ 3/3     ↑ 42% of the smallest known failure
  //
  // Anchoring under the SMALLEST proven success rather than the largest is
  // the whole correction: 862 KB tells us only that the cliff is above 862,
  // while 248/486/489 KB are four separate demonstrations that a page of
  // this order renders. 400 KB leaves better than 2x headroom to the nearest
  // failure, and pagination means the cost of the margin is one extra swipe
  // per ~400 KB, not lost review detail.
  //
  // ---- CORRECTION: 400 KB was paying a margin against a phantom. ----
  // The only failure that budget was hedging against turned out to be a lone
  // surrogate, not bytes (see RESULTS_HTML_MAX_BYTES). The margin was not
  // free either: it split Furball — 490 KB, a single page for its entire
  // history — into pages for no reason, and the extra swipes were the first
  // thing the owner complained about.
  //
  // The evidence, re-read with the real cause known:
  //
  //   PARSER      PAGE   SIZE     RESULT   lone surrogates on the page
  //   Goldiloxx  single  248 KB     ✅ 0
  //   Furball    single  489 KB     ✅ 0     <- must not page
  //   CHUNK      single  862 KB     ✅ 0     <- must not page
  //   BEEFMINCE  single  959 KB     ❌ 2     blank at 959…
  //   BEEFMINCE  single  713 KB     ❌ 2     …and still blank 246 KB smaller
  //   BEEFMINCE   1/3    383 KB     ✅ 0
  //   BEEFMINCE   2/3    376 KB     ✅ 0
  //   BEEFMINCE   3/3    371 KB     ❌ 2     the SMALLEST page is the one
  //                                          that fails — because it is the
  //                                          one holding the bad card
  //
  // Every ✅ has zero, every ❌ has two, and size predicts nothing. So the
  // budget is set to bound a runaway run, not to dodge a cliff: 1 MB sits
  // above every page ever produced on device, which makes pagination a rare
  // fallback rather than the default. Matches RESULTS_HTML_MAX_BYTES, so a
  // page built to this budget is never also shed.
  //
  // ---- CORRECTION: "size predicts nothing" was read off a poisoned sample
  // in the other direction. ----
  // The table above is every page from the surrogate era, where the bad card
  // explained the blanks and left nothing for size to explain. With the
  // surrogate fix DEPLOYED, the device evidence restarts, and it is:
  //
  //   BEEFMINCE  1/3   383 KB   ✅ rendered
  //   BEEFMINCE  2/3   373 KB   ✅ rendered
  //   Furball   single 490 KB   ✅ rendered      <- must not page (his ask)
  //   CHUNK     single 864 KB   ✅ rendered      (once, pre-surrogate-fix)
  //   BEEFMINCE single 878 KB   ❌ HANGS — sheet never appears, force-quit
  //
  // A hang is not a blank: WebKit is not refusing the document, iOS is
  // running out of room to build it. Desktop WebKit renders that same 878 KB
  // page fine, so it is environmental to the phone and there is no content
  // fix for it — only a smaller page.
  //
  // 512 KB, and the anchor is 490 KB — the LARGEST PAGE PROVEN TO WORK at or
  // under this ceiling — not 878 KB, the one that failed. Anchoring on the
  // failure is the error that produced 1923 → 960 → 800 → 1024 KB, each of
  // which was set just under something broken and was itself broken. 512 KB
  // is the smallest round value that still keeps Furball's 490 KB history on
  // ONE page, which was the owner's explicit complaint about pagination; the
  // price is that BEEFMINCE (878 KB) and CHUNK (864 KB) become two pages
  // each, one swipe, versus the three-to-four that he objected to. Sits at
  // 2/3 of RESULTS_HTML_MAX_BYTES, so a page built to this budget is never
  // also shed.
  static get RESULTS_PAGE_BUDGET_BYTES() {
    return 512 * 1024;
  }

  // The pager nav is emitted twice per page plus its style/script block.
  // Measured well under 3 KB; 6 KB is the margin, charged to every page so a
  // page's cards can never grow into the space the pager will need.
  static get RESULTS_PAGER_RESERVE_BYTES() {
    return 6 * 1024;
  }

  // Floor for the per-page card allowance. Chrome (CSS, scripts, discovery
  // and log sections) repeats on every page; if a run's chrome alone ate the
  // budget the packer would otherwise plan pages that hold nothing. One card
  // per page still terminates, and the shed ladder backstops the size.
  static get RESULTS_PAGE_MIN_CARD_ALLOWANCE_BYTES() {
    return 32 * 1024;
  }

  // The "what got shed" banner is written into the page AFTER the shed loop
  // has measured it, so the loop has to stop short of the ceiling by at least
  // the banner's own size or the finished document lands back over it. Four
  // rungs' worth of banner text is under 1 KB; 2 KB is the margin.
  static get RESULTS_HTML_BANNER_RESERVE_BYTES() {
    return 2 * 1024;
  }

  // UTF-8 byte length without Buffer/TextEncoder (neither exists in
  // Scriptable). String.length counts UTF-16 code units and undercounts
  // every multi-byte character on the page.
  static utf8ByteLength(text) {
    const value = typeof text === "string" ? text : String(text || "");
    let bytes = 0;
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code < 0x80) {
        bytes += 1;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff) {
        // Surrogate pair → one 4-byte code point (consume the low surrogate).
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  // ---------------------------------------------------------------------
  // LONE SURROGATES: the one thing that blanks a results page at ANY size.
  //
  // WKWebView.loadHTMLString (which Scriptable's WebView.loadHTML wraps) hands
  // the document to its content process as UTF-8. A lone surrogate — half of
  // an astral character's UTF-16 pair — has no UTF-8 encoding, so the whole
  // document is dropped and WebKit renders the empty shell
  // `<html><head></head><body></body></html>`: no DOM, no scripts, no beacons.
  // Verified against real WebKit: a 49-CHARACTER page carrying one lone
  // \uD83C blanks exactly like a 371 KB one, while 383 KB and 864 KB pages
  // with none render fine. Size was never the mechanism.
  //
  // Lone surrogates are not in the scraped data; they are MANUFACTURED at
  // render time by every preview/tooltip/diff truncation that cuts a string at
  // a code-unit index, because one emoji is two units. The truncators below
  // use safeSubstring so they stop making them; this sweep is the backstop
  // that guarantees no future truncation anywhere can blank the sheet again.
  // ---------------------------------------------------------------------

  // Matches a well-formed pair FIRST, so only genuinely unpaired surrogates
  // fall through to the single-unit alternative.
  static stripLoneSurrogates(html) {
    const text = typeof html === "string" ? html : String(html || "");
    let count = 0;
    const cleaned = text.replace(
      /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g,
      (match) => {
        if (match.length === 2) return match;
        count += 1;
        return "�";
      },
    );
    return { html: count > 0 ? cleaned : text, count };
  }

  // Substring that never cuts a surrogate pair in half: a start index sitting
  // on a low surrogate steps forward past it, and an end index sitting between
  // the halves steps back. Both ends can land mid-pair when the slice is
  // anchored on a diff position rather than on 0.
  static safeSubstring(text, start, end) {
    const str = typeof text === "string" ? text : String(text || "");
    let from = Math.max(0, Math.min(str.length, Math.floor(start || 0)));
    if (from > 0 && from < str.length) {
      const code = str.charCodeAt(from);
      // Landed on the LOW half of a pair whose HIGH half is being cut away.
      if (code >= 0xdc00 && code <= 0xdfff) from += 1;
    }
    let to =
      end === undefined
        ? str.length
        : Math.max(0, Math.min(str.length, Math.floor(end)));
    if (to > from && to < str.length) {
      const code = str.charCodeAt(to - 1);
      // Last kept unit is a HIGH half whose LOW half is being cut away.
      if (code >= 0xd800 && code <= 0xdbff) to -= 1;
    }
    // Clamped LAST: both adjustments above can cross the other end, and
    // String.prototype.substring SWAPS reversed arguments — which would hand
    // back exactly the orphaned half this function exists to remove.
    return to <= from ? "" : str.substring(from, to);
  }

  // Pruned in this order, heaviest-and-most-redundant first. Every one of
  // these is ALSO rendered as HTML elsewhere in the same card, so pruning it
  // from the debug dump never removes the only copy:
  //   _original        -> the "📊 Merge Comparison" table renders it
  //                       field-by-field (existing / new / result)
  //   _mergeDiff       -> same table's Result column
  //   _mergeDecisions  -> same table's Result column + the AI merge insights
  //   _fieldPriorities -> same table's per-field strategy label
  //   _evidenceLines   -> the card's own evidence lines section
  //   _analysis        -> the card's action badge + reason line
  static get EVENT_JSON_PRUNE_ORDER() {
    return [
      "_original",
      "_mergeDiff",
      "_mergeDecisions",
      "_fieldPriorities",
      "_evidenceLines",
      "_analysis",
    ];
  }

  // Successively tighter per-string caps, tried in order once key-dropping
  // has bottomed out. 320 chars still shows a whole notes line; 60 is the
  // last resort on a run large enough that nothing else would fit.
  static get EVENT_JSON_STRING_CAPS() {
    return [1200, 480, 240, 120, 60];
  }

  // Depth-first copy with every long string shortened to `maxChars` and a
  // marker appended naming the true length and where the full value lives.
  // Never mutates the input — the calendar writer reads these same objects.
  truncateLongStringsForBudget(value, maxChars, record, runFile) {
    if (typeof value === "string") {
      if (value.length <= maxChars) return value;
      // safeSubstring: this string is JSON-embedded into the page, and a lone
      // surrogate left by a mid-emoji cut blanks the whole document.
      return `${ScriptableAdapter.safeSubstring(value, 0, maxChars)}... [truncated ${
        value.length - maxChars
      } of ${value.length} chars to fit the results page — full value in ${
        runFile || "the saved run JSON"
      }]`;
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        this.truncateLongStringsForBudget(item, maxChars, record, runFile),
      );
    }
    if (value && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value)) {
        const child = value[key];
        if (typeof child === "string" && child.length > maxChars) {
          record.push(key);
        }
        out[key] = this.truncateLongStringsForBudget(
          child,
          maxChars,
          record,
          runFile,
        );
      }
      return out;
    }
    return value;
  }

  // Per-card payload budget for a run of `eventCount` cards.
  computeEventJsonBudgetBytes(eventCount) {
    const cards = Number.isFinite(eventCount) && eventCount > 0 ? eventCount : 1;
    const share = Math.floor(
      ScriptableAdapter.EVENT_JSON_TOTAL_BUDGET_BYTES / cards,
    );
    return Math.min(share, ScriptableAdapter.EVENT_JSON_MAX_PER_CARD_BYTES);
  }

  // Serialize one card's payload within the active budget.
  // Returns { json, capped, dropped[], bytes, budget, runFile }.
  buildBudgetedEventJson(event, runInfo = {}) {
    const budget = Number.isFinite(this._eventJsonBudgetBytes)
      ? this._eventJsonBudgetBytes
      : ScriptableAdapter.EVENT_JSON_MAX_PER_CARD_BYTES;
    const runFile = runInfo && runInfo.runId ? `data/runs/${runInfo.runId}.json` : "";

    let working = event;
    const dropped = [];
    let json = this.buildEmbeddedEventJson(working, {
      includeOriginal: true,
      pretty: false,
    });

    for (const key of ScriptableAdapter.EVENT_JSON_PRUNE_ORDER) {
      if (json.length <= budget) break;
      if (!working || typeof working !== "object" || !(key in working)) continue;
      // Shallow clone so the analyzed event itself is never mutated — the
      // calendar writer reads these same keys after the HTML is built.
      working = { ...working };
      delete working[key];
      dropped.push(key);
      json = this.buildEmbeddedEventJson(working, {
        includeOriginal: true,
        pretty: false,
      });
    }

    // Dropping whole keys bottoms out at the event's own content (title,
    // notes, description). Past that the only way to stay inside the budget
    // is to shorten the long VALUES — with a marker that says how much was
    // cut and where the whole thing still is, so a truncated payload can
    // never be misread as a complete one.
    const truncatedFields = [];
    if (json.length > budget) {
      for (const cap of ScriptableAdapter.EVENT_JSON_STRING_CAPS) {
        truncatedFields.length = 0;
        const shortened = this.truncateLongStringsForBudget(
          working,
          cap,
          truncatedFields,
          runFile,
        );
        json = this.buildEmbeddedEventJson(shortened, {
          includeOriginal: true,
          pretty: false,
        });
        if (json.length <= budget) {
          working = shortened;
          break;
        }
        working = shortened;
      }
    }

    if (!dropped.length && !truncatedFields.length) {
      return { json, capped: false, dropped, bytes: json.length, budget, runFile };
    }

    // Stamp the provenance of the trim INTO the payload, so a copied JSON
    // can never be mistaken for the complete object.
    working = {
      ...working,
      _trimmed: {
        reason: "results-html-budget",
        droppedKeys: dropped,
        truncatedFields: truncatedFields.slice(0, 20),
        note: "Dropped keys are rendered field-by-field in this card's Merge Comparison table.",
        fullEventAt: runFile || "the saved run JSON",
      },
    };
    json = this.buildEmbeddedEventJson(working, {
      includeOriginal: true,
      pretty: false,
    });

    const title = (event && (event.title || event.name)) || "(untitled)";
    const uniqueTruncated = [...new Set(truncatedFields)];
    if (Array.isArray(this._eventJsonBudgetReport)) {
      this._eventJsonBudgetReport.push({
        title,
        dropped,
        truncated: uniqueTruncated,
        bytes: json.length,
        budget,
      });
    }
    return {
      json,
      capped: true,
      dropped,
      truncated: uniqueTruncated,
      bytes: json.length,
      budget,
      runFile,
    };
  }

  // Per-card allowance for the merge diff renderings, drawn from a shared
  // document-wide pool. A card that spends less leaves the rest for later
  // cards, but no card may draw more than its equal share — so the total is
  // <= MERGE_DIFF_TOTAL_BUDGET_BYTES no matter how many events a run has.
  claimMergeDiffBudget(kind, html, event, { asTableRow = false, colspan = 4 } = {}) {
    const text = typeof html === "string" ? html : "";
    if (!text) return text;
    if (!Number.isFinite(this._mergeDiffRemainingBytes)) return text;

    const share = Number.isFinite(this._mergeDiffPerCardBytes)
      ? this._mergeDiffPerCardBytes
      : ScriptableAdapter.MERGE_DIFF_MAX_PER_CARD_BYTES;
    const allowance = Math.min(share, this._mergeDiffRemainingBytes);

    if (text.length <= allowance) {
      this._mergeDiffRemainingBytes -= text.length;
      return text;
    }

    const title = (event && (event.title || event.name)) || "(untitled)";
    if (Array.isArray(this._mergeDiffBudgetReport)) {
      this._mergeDiffBudgetReport.push({ title, kind, bytes: text.length, allowance });
    }
    const notice = `✂️ This card's ${this.escapeHtml(kind)} was too large to render inline (${Math.round(
      text.length / 1024,
    )} KB) and was deferred to keep the page renderable. The same before/after values are in this card's 📋 Copy JSON and in the saved run JSON.`;
    // A <table> child has to stay a row or the WebView drops it entirely.
    // colspan 4 = the shared field-row format (field | value | source | reason).
    return asTableRow
      ? `<tr><td colspan="${colspan}" class="payload-cap-note">${notice}</td></tr>`
      : `<div class="payload-cap-note">${notice}</div>`;
  }

  // One line per run naming exactly which cards were trimmed and why. A cap
  // nobody can see reads as "everything is here" when it is not.
  logMergeDiffBudgetReport() {
    const report = Array.isArray(this._mergeDiffBudgetReport)
      ? this._mergeDiffBudgetReport
      : [];
    if (!report.length) return;
    const detail = report
      .slice(0, 12)
      .map((entry) => `"${entry.title}" (${entry.kind}, ${Math.round(entry.bytes / 1024)} KB)`)
      .join(", ");
    const more = report.length > 12 ? `, +${report.length - 12} more` : "";
    console.log(
      `📱 Scriptable: Merge diff rendering deferred on ${report.length} card section(s) to stay inside the ${Math.round(
        ScriptableAdapter.MERGE_DIFF_TOTAL_BUDGET_BYTES / 1024,
      )} KB page diff budget — the same values remain in each card's Copy JSON and the saved run JSON: ${detail}${more}`,
    );
  }

  // Last line of defence: the page can still be large for reasons no budget
  // here controls (one fixed card per event). It must never be large
  // SILENTLY, because a white-screened review looks exactly like an approved
  // one from the log.
  logResultsHtmlSizeGuard(html, eventCount) {
    const bytes = ScriptableAdapter.utf8ByteLength(html);
    if (bytes <= ScriptableAdapter.RESULTS_HTML_MAX_BYTES) return;
    console.log(
      `📱 Scriptable: ⚠️ Results HTML is ${Math.round(bytes / 1024)} KB for ${eventCount} event(s) — above the ${Math.round(
        ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
      )} KB size that has actually rendered on device. If the results screen comes up blank, that is why: re-run with fewer parsers, or review from the saved run JSON.`,
    );
  }

  // Removes every balanced `<tag …>…</tag>` element whose opening tag starts
  // with `startMarker`. Depth-counted rather than regex-matched because these
  // sections nest the same tag inside themselves (a <div> full of <div>s), and
  // a lazy regex would cut at the first inner close and leave a broken page.
  static stripBalancedElements(html, startMarker, tagName) {
    const source = typeof html === "string" ? html : "";
    const scanner = new RegExp(`<${tagName}[\\s>]|</${tagName}>`, "g");
    let out = "";
    let cursor = 0;
    let removed = 0;
    for (;;) {
      const start = source.indexOf(startMarker, cursor);
      if (start === -1) break;
      scanner.lastIndex = start;
      let depth = 0;
      let end = -1;
      let match;
      while ((match = scanner.exec(source)) !== null) {
        depth += match[0].charAt(1) === "/" ? -1 : 1;
        if (depth === 0) {
          end = match.index + match[0].length;
          break;
        }
      }
      if (end === -1) break; // Unbalanced — leave the rest of the page alone.
      out += source.slice(cursor, start);
      cursor = end;
      removed += 1;
    }
    return { html: removed ? out + source.slice(cursor) : source, removed };
  }

  // Shed ladder, heaviest-and-least-valuable first. Each rung returns the
  // reduced page plus a count of what it touched; applyResultsHtmlSizeGuard
  // stops at the first rung that gets the page under the ceiling, so a run
  // only ever loses what it actually had to lose.
  //
  // Nothing here is the ONLY copy of anything:
  //   header-logo   decoration, zero information; falls back to the same
  //                 remote URL the page already uses when the cache is cold.
  //   line-diff     the "Line-by-Line Diff" pane is display:none by default
  //                 AND renders the same fields as the Field-by-Field table
  //                 sitting directly above it. toggleDiffView already
  //                 no-ops when the pane is absent.
  //   debug-json    the same event is rendered field-by-field across the
  //                 whole card, and verbatim in the saved run JSON file.
  //   provenance    collapsed by default; field origins are in the run JSON.
  static get RESULTS_HTML_SHED_LADDER() {
    return [
      {
        id: "header-logo",
        describe: (n) =>
          `${n} inlined base64 image(s) (the header logo) swapped for their remote URL`,
        apply: (html) => {
          let removed = 0;
          const next = html.replace(
            /src="data:image\/[a-z0-9+.-]+;base64,[^"]*"/gi,
            () => {
              removed += 1;
              return `src="${HEADER_LOGO_URL}"`;
            },
          );
          return { html: next, removed };
        },
      },
      {
        id: "line-diff-views",
        describe: (n) =>
          `${n} hidden "Line-by-Line Diff" pane(s) (same fields as the Field-by-Field table above them)`,
        apply: (html) => {
          const stripped = ScriptableAdapter.stripBalancedElements(
            html,
            '<div id="line-view-',
            "div",
          );
          if (!stripped.removed) return stripped;
          // toggleDiffView already no-ops when the pane is gone, but a button
          // that silently does nothing is a display that lies. Relabel it —
          // scoped to the toggle's own id so the page's inline script, which
          // contains the same words, is never touched.
          stripped.html = stripped.html.replace(
            /(id="diff-toggle-[^"]*"\s*>)\s*Switch to Line View\s*(<\/button>)/g,
            "$1Line view trimmed for page size$2",
          );
          return stripped;
        },
      },
      {
        id: "debug-json",
        describe: (n) =>
          `${n} embedded debug JSON payload(s) (still verbatim in the saved run file)`,
        apply: (html) => {
          let removed = 0;
          const next = html.replace(
            /(<pre class="raw-json">)[\s\S]*?(<\/pre>)/g,
            (_all, open, close) => {
              removed += 1;
              return `${open}${ScriptableAdapter.SHED_DEBUG_JSON_PLACEHOLDER}${close}`;
            },
          );
          return { html: next, removed };
        },
      },
      {
        id: "provenance",
        describe: (n) =>
          `${n} collapsed "🔍 Provenance" section(s) (field origins are in the saved run file)`,
        apply: (html) =>
          ScriptableAdapter.stripBalancedElements(
            html,
            '<details class="provenance-details"',
            "details",
          ),
      },
    ];
  }

  // Valid JSON on purpose: readCardEventJSON parses whatever is in the <pre>,
  // so "Copy JSON" on a shed card copies this sentence instead of copying
  // silence. A button that copies an empty string is a display that lies.
  static get SHED_DEBUG_JSON_PLACEHOLDER() {
    return '{"_shed":"Debug JSON was removed so this page would render at all — see the saved run file for the untrimmed event."}';
  }

  // The old guard put a banner on the page and stopped there. That banner is
  // useless in the exact case it was written for: past WebView.loadHTML's
  // silent size cliff WebKit never runs the document, so nothing inside it —
  // banner included — is ever drawn. Over-budget therefore has to REDUCE the
  // page, not annotate it.
  //
  // Order of operations:
  //   1. under the ceiling  -> return untouched, no noise.
  //   2. over it            -> shed rungs in order until under, log each drop
  //                            with its byte cost, banner what was lost (that
  //                            banner is now on a page that WILL render).
  //   3. still over         -> record it so presentRichResults can raise a
  //                            native Alert, which does not live inside the
  //                            document that cannot be drawn.
  applyResultsHtmlSizeGuard(html, eventCount) {
    let page = typeof html === "string" ? html : "";
    this.logResultsHtmlSizeGuard(page, eventCount);
    const bytesBefore = ScriptableAdapter.utf8ByteLength(page);
    this._resultsSizeReduction = null;
    if (bytesBefore <= ScriptableAdapter.RESULTS_HTML_MAX_BYTES) return page;

    const sheds = [];
    const shedTarget =
      ScriptableAdapter.RESULTS_HTML_MAX_BYTES -
      ScriptableAdapter.RESULTS_HTML_BANNER_RESERVE_BYTES;
    let bytes = bytesBefore;
    for (const rung of ScriptableAdapter.RESULTS_HTML_SHED_LADDER) {
      if (bytes <= shedTarget) break;
      const result = rung.apply(page);
      if (!result || !result.removed) continue;
      const after = ScriptableAdapter.utf8ByteLength(result.html);
      const saved = bytes - after;
      page = result.html;
      bytes = after;
      const shed = {
        id: rung.id,
        count: result.removed,
        bytes: saved,
        detail: rung.describe(result.removed),
      };
      sheds.push(shed);
      // NO SILENT CAPS: one line per drop, naming what went and what it cost.
      console.log(
        `📱 Scriptable: ✂️ Results page shed "${shed.id}" to fit the ${Math.round(
          ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
        )} KB render ceiling — dropped ${shed.detail}, recovering ${Math.round(
          saved / 1024,
        )} KB (page now ${Math.round(bytes / 1024)} KB).`,
      );
    }

    const overBudget = bytes > shedTarget;
    this._resultsSizeReduction = {
      eventCount,
      bytesBefore,
      bytesAfter: bytes,
      sheds,
      overBudget,
    };

    if (overBudget) {
      console.log(
        `📱 Scriptable: ⚠️ Results page is still ${Math.round(bytes / 1024)} KB after shedding everything sheddable (ceiling ${Math.round(
          ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
        )} KB) — WebKit may refuse to run it. Raising a native alert, since a message printed inside an undrawn page cannot be read.`,
      );
    } else if (sheds.length) {
      console.log(
        `📱 Scriptable: ✅ Results page reduced ${Math.round(bytesBefore / 1024)} KB → ${Math.round(
          bytes / 1024,
        )} KB for ${eventCount} event(s), back under the ${Math.round(
          ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
        )} KB ceiling.`,
      );
    }

    const summary = sheds.length
      ? sheds
          .map((s) => `${s.detail} (−${Math.round(s.bytes / 1024)} KB)`)
          .join("; ")
      : "nothing on this page was sheddable";
    const banner = overBudget
      ? `
    <div class="results-size-warning">⚠️ This page is ${Math.round(bytes / 1024)} KB for ${eventCount} event(s), still above the ${Math.round(
      ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
    )} KB that has reliably rendered on device — if you can read this, it rendered anyway. Trimmed: ${summary}. Re-run with fewer parsers, or review the saved run JSON.</div>`
      : `
    <div class="results-size-warning">✂️ This page was ${Math.round(bytesBefore / 1024)} KB for ${eventCount} event(s), above the ${Math.round(
      ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
    )} KB that reliably renders on device, so it was trimmed to ${Math.round(
      bytes / 1024,
    )} KB. Dropped: ${summary}. Everything dropped is still in the saved run JSON.</div>`;
    const bodyIndex = page.indexOf("<body>");
    if (bodyIndex === -1) return page;
    const insertAt = bodyIndex + "<body>".length;
    return page.slice(0, insertAt) + banner + page.slice(insertAt);
  }

  // The only channel that survives a page WebKit will not run. Called from
  // presentRichResults BEFORE present(), so the owner reads it and then sees
  // whatever the sheet turns out to be — instead of staring at white and
  // guessing.
  async warnResultsPageUnrenderable(reduction) {
    const info = reduction || this._resultsSizeReduction;
    if (!info || !info.overBudget) return false;
    if (typeof Alert === "undefined") return false;
    const dropped = (info.sheds || [])
      .map((s) => `• ${s.detail} (−${Math.round(s.bytes / 1024)} KB)`)
      .join("\n");
    try {
      const alert = new Alert();
      alert.title = "Results page may not render";
      alert.message = [
        `The results page is ${Math.round(info.bytesAfter / 1024)} KB for ${info.eventCount} event(s), above the ${Math.round(
          ScriptableAdapter.RESULTS_HTML_MAX_BYTES / 1024,
        )} KB that WebKit has been proven to draw. If the next screen is blank, that is why — do not treat it as a reviewed run.`,
        dropped ? `Already trimmed:\n${dropped}` : "Nothing was sheddable.",
        "Re-run with fewer parsers, or review the saved run JSON.",
      ]
        .filter(Boolean)
        .join("\n\n");
      alert.addAction("Show it anyway");
      await alert.presentAlert();
      return true;
    } catch (error) {
      console.log(
        `📱 Scriptable: Results size alert failed: ${error.message}`,
      );
      return false;
    }
  }

  logEventJsonBudgetReport() {
    const report = Array.isArray(this._eventJsonBudgetReport)
      ? this._eventJsonBudgetReport
      : [];
    if (!report.length) return;
    const detail = report
      .slice(0, 12)
      .map((entry) => {
        const parts = [];
        if (entry.dropped.length) parts.push(`-${entry.dropped.join("/")}`);
        if (entry.truncated && entry.truncated.length) {
          parts.push(`shortened ${entry.truncated.slice(0, 4).join("/")}`);
        }
        return `"${entry.title}" (${parts.join("; ")})`;
      })
      .join(", ");
    const more = report.length > 12 ? `, +${report.length - 12} more` : "";
    console.log(
      `📱 Scriptable: Debug JSON trimmed on ${report.length} card(s) to stay inside the ${Math.round(
        ScriptableAdapter.EVENT_JSON_TOTAL_BUDGET_BYTES / 1024,
      )} KB page payload budget — every trimmed key is still rendered in that card's Merge Comparison table: ${detail}${more}`,
    );
  }

  // Helper to escape HTML
  escapeHtml(text) {
    if (!text) return "";
    const map = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    };
    return text.toString().replace(/[&<>"']/g, (m) => map[m]);
  }

  // Round 5 (owner: "If you're going to have arrows on some text links, can
  // you put them in all (non-Button links)"): the ONE place the trailing-
  // arrow convention for text links lives. Every renderer of a tappable <a>
  // that reads as text — link chips, route-line parts, verify links, the
  // builder link, inline/source URLs — routes its label through here, so
  // the convention cannot drift. Real <button> controls never carry it.
  // Appends exactly once; a label already ending in the glyph is unchanged.
  textLinkLabelHtml(labelHtml) {
    const label = String(labelHtml == null ? "" : labelHtml);
    if (!label.trim()) return label;
    if (label.trimEnd().endsWith("↗")) return label;
    return `${label} ↗`;
  }

  // Fallback to UITable if WebView fails
  async presentUITableFallback(results) {
    try {
      const table = new UITable();
      table.showSeparators = true;

      // Header row
      const headerRow = new UITableRow();
      headerRow.isHeader = true;
      headerRow.height = 50;

      const headerCell = headerRow.addText("🐻 Bear Event Scraper Results");
      headerCell.titleFont = Font.boldSystemFont(18);
      headerCell.titleColor = Color.white();
      headerCell.backgroundColor = Color.brown();

      table.addRow(headerRow);

      // Summary section
      const summaryRow = new UITableRow();
      summaryRow.height = 80;

      const runContextLabel = this.formatRunContext(
        results.runContext || this.resolveRunContext(results),
      );
      const deduplicationInfo =
        results.duplicatesRemoved > 0
          ? `\n🔄 Duplicates removed: ${results.duplicatesRemoved}`
          : "";
      const summaryText = `Run Type: ${runContextLabel}
📊 Total Events: ${results.totalEvents}${deduplicationInfo}
🐻 Bear Events: ${results.bearEvents}
📅 Added to Calendar: ${results.calendarEvents}
${results.errors.length > 0 ? `❌ Errors: ${results.errors.length}` : "✅ No errors"}`;

      const summaryCell = summaryRow.addText(summaryText);
      summaryCell.titleFont = Font.systemFont(14);
      summaryCell.subtitleColor = Color.gray();

      table.addRow(summaryRow);

      // Parser results section
      if (results.parserResults && results.parserResults.length > 0) {
        const parserHeaderRow = new UITableRow();
        parserHeaderRow.height = 40;

        const parserHeaderCell = parserHeaderRow.addText("📋 Parser Results");
        parserHeaderCell.titleFont = Font.boldSystemFont(16);
        parserHeaderCell.titleColor = Color.blue();

        table.addRow(parserHeaderRow);

        results.parserResults.forEach((result) => {
          const parserRow = new UITableRow();
          parserRow.height = 50;

          const parserCell = parserRow.addText(`${result.name}`);
          parserCell.titleFont = Font.systemFont(14);
          parserCell.subtitleText = `${result.bearEvents} bear events found`;
          parserCell.subtitleColor = Color.gray();

          table.addRow(parserRow);
        });
      }

      // Events section
      const allEvents = this.getAllEventsFromResults(results);
      if (allEvents && allEvents.length > 0) {
        const eventsHeaderRow = new UITableRow();
        eventsHeaderRow.height = 40;

        const eventsHeaderCell = eventsHeaderRow.addText("🎉 Found Events");
        eventsHeaderCell.titleFont = Font.boldSystemFont(16);
        eventsHeaderCell.titleColor = Color.green();

        table.addRow(eventsHeaderRow);

        allEvents.slice(0, 10).forEach((event, i) => {
          // Show first 10 events
          const eventRow = new UITableRow();
          eventRow.height = 60;

          const eventCell = eventRow.addText(
            event.title || event.name || `Event ${i + 1}`,
          );
          eventCell.titleFont = Font.systemFont(14);

          const subtitle = [];
          if (event.venue || event.bar) {
            subtitle.push(`📍 ${event.venue || event.bar}`);
          }
          if (event.day || event.time) {
            subtitle.push(`📅 ${event.day || ""} ${event.time || ""}`.trim());
          }
          const calendarName = this.getCalendarNameForDisplay(event);
          if (calendarName) {
            subtitle.push(`📱 ${calendarName}`);
          }

          eventCell.subtitleText = subtitle.join(" • ") || "Event details";
          eventCell.subtitleColor = Color.gray();

          // Route link on the list row too (owner: "make the route link on
          // the list too") — a native button cell opening the same maps URL
          // the card's route line uses. Native UITable API, no WebView
          // bridge involved (this fallback only renders when the WebView
          // could not).
          const rowMapsUrl = this.buildEventListRowMapsUrl(event);
          if (rowMapsUrl) {
            eventRow.dismissOnSelect = false;
            eventCell.widthWeight = 75;
            const routeCell = eventRow.addButton("📍 Route");
            routeCell.widthWeight = 25;
            routeCell.rightAligned();
            routeCell.onTap = () => {
              Safari.open(rowMapsUrl);
            };
          }

          table.addRow(eventRow);
        });

        if (allEvents.length > 10) {
          const moreRow = new UITableRow();
          moreRow.height = 40;

          const moreCell = moreRow.addText(
            `... and ${allEvents.length - 10} more events`,
          );
          moreCell.titleFont = Font.italicSystemFont(12);
          moreCell.titleColor = Color.gray();

          table.addRow(moreRow);
        }
      }

      // Errors section
      if (results.errors && results.errors.length > 0) {
        const errorsHeaderRow = new UITableRow();
        errorsHeaderRow.height = 40;

        const errorsHeaderCell = errorsHeaderRow.addText("❌ Errors");
        errorsHeaderCell.titleFont = Font.boldSystemFont(16);
        errorsHeaderCell.titleColor = Color.red();

        table.addRow(errorsHeaderRow);

        results.errors.slice(0, 5).forEach((error) => {
          // Show first 5 errors
          const errorRow = new UITableRow();
          errorRow.height = 50;

          const errorCell = errorRow.addText(error);
          errorCell.titleFont = Font.systemFont(12);
          errorCell.titleColor = Color.red();

          table.addRow(errorRow);
        });
      }

      // Actions section
      const actionsRow = new UITableRow();
      actionsRow.height = 80;

      const actionsText = `🎯 Next Steps:
• Review calendar conflicts above
• Check calendar permissions
• Set dryRun: false to add events
• Verify timezone settings`;

      const actionsCell = actionsRow.addText(actionsText);
      actionsCell.titleFont = Font.systemFont(12);
      actionsCell.titleColor = Color.blue();

      table.addRow(actionsRow);

      await table.present(false); // Present in normal mode (not fullscreen)
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Failed to present UITable: ${error.message}`,
      );
      throw error;
    }
  }

  // ── Parser picker (run-start parser selection UI) ─────────────────────────
  // Staleness helpers ported from scripts/stale-parsers.js (not imported —
  // that script self-executes on load). Kept pure so they test headlessly.

  parseMetricsNdjsonForPicker(text) {
    const lines = String(text || "")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    if (lines.length === 0) return [];

    const records = [];
    lines.forEach((line) => {
      try {
        const record = JSON.parse(line);
        if (record) records.push(record);
      } catch (_) {
        // skip malformed lines
      }
    });

    records.sort((a, b) => {
      const aTime = a?.finished_at ? new Date(a.finished_at).getTime() : 0;
      const bTime = b?.finished_at ? new Date(b.finished_at).getTime() : 0;
      return aTime - bTime;
    });

    return records;
  }

  getLastCalendarWriteAtForPicker(records, parserName) {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const record = records[i];
      const parserRecords = Array.isArray(record?.parsers) ? record.parsers : [];
      const match = parserRecords.find((pr) => pr?.parser_name === parserName);
      if (!match) continue;
      const ca = match.calendar_actions || {};
      if ((ca.create || 0) > 0 || (ca.update || 0) > 0) {
        return record.finished_at || null;
      }
    }
    return null;
  }

  formatDaysSinceForPicker(daysSince) {
    if (daysSince === null || daysSince === undefined) return "never";
    const d = Math.floor(daysSince);
    if (d <= 0) return "today";
    if (d === 1) return "1d ago";
    return `${d}d ago`;
  }

  async readMetricsRecordsForPicker() {
    try {
      const fm = this.fm || FileManager.iCloud();
      const path = this.getMetricsFilePath();
      if (!fm.fileExists(path)) return [];
      try {
        await fm.downloadFileFromiCloud(path);
      } catch (_) {
        // fall through to reading whatever local copy exists
      }
      return this.parseMetricsNdjsonForPicker(fm.readString(path) || "");
    } catch (_) {
      return [];
    }
  }

  // Manual runs only: knob must be explicitly on, and no automation/widget/
  // action-extension context (mirrors the runtime checks in shouldSkipResultsUi).
  shouldPresentParserPicker(config) {
    return (
      config?.config?.pickParsers === true &&
      !config?.runtime?.automationRun &&
      !config?.runtime?.runsInWidget &&
      !config?.runtime?.runsInActionExtension
    );
  }

  // Spread copies only — never mutates the importModule'd parser objects.
  // Unknown names in the set are ignored naturally (no parser matches them).
  // The `enabled` flags written here are SESSION-SCOPED: parser entries in
  // scraper-input.js carry no static enabled flags anymore — the picker owns
  // manual run selection, and shared-core's manual enabled filter acts only
  // on these per-session values.
  applyParserPickerSelection(parsers, pickedSet) {
    return parsers.map((p) => ({ ...p, enabled: pickedSet.has(p.name) }));
  }

  // The picker OWNS manual run selection. A confirmed selection runs exactly
  // those parsers; null (swipe-down dismissal or a picker error) CANCELS the
  // run by disabling every parser for the session — with no static enabled
  // flags left in config, "run as configured" would mean run-ALL by accident.
  applyParserPickerOutcome(parsers, picked, total = parsers.length) {
    if (picked) {
      console.log(
        `📱 Scriptable: Parser picker: running ${picked.size} of ${total} parsers`,
      );
      return this.applyParserPickerSelection(parsers, picked);
    }
    console.log(
      "📱 Scriptable: Parser picker dismissed — run cancelled (no parsers selected)",
    );
    return this.applyParserPickerSelection(parsers, new Set());
  }

  // ── Picker-state persistence (feeds the "Rerun last" row, NOT a default) ──

  getPickerStatePath() {
    return this.fm.joinPath(this.baseDir, "picker-state.json");
  }

  // Pure: parse a persisted picker-state payload ({ selected: [names] }) and
  // return the selected names filtered to currently-known parser names.
  // Missing/corrupt/misshapen input → [] (nothing pre-selected).
  parsePickerState(text, knownNames) {
    try {
      const parsed = JSON.parse(String(text));
      const selected = Array.isArray(parsed?.selected) ? parsed.selected : null;
      if (!selected) return [];
      const known = new Set(knownNames || []);
      return selected.filter(
        (name) => typeof name === "string" && known.has(name),
      );
    } catch (_) {
      return [];
    }
  }

  async loadPickerState(knownNames) {
    try {
      const fm = this.fm || FileManager.iCloud();
      const path = this.getPickerStatePath();
      if (!fm.fileExists(path)) return [];
      try {
        await fm.downloadFileFromiCloud(path);
      } catch (_) {
        // fall through to reading whatever local copy exists
      }
      return this.parsePickerState(fm.readString(path) || "", knownNames);
    } catch (_) {
      return [];
    }
  }

  // Persist a confirmed selection (Run selected / Run all). Best-effort:
  // failure only costs the next run's pre-selection.
  async savePickerState(names) {
    try {
      const list = Array.from(names || []);
      // Never persist an empty selection: writing [] would erase the
      // remembered set behind "Rerun last". Confirmed selections are always
      // non-empty; anything else keeps the previous state on disk.
      if (list.length === 0) return false;
      const fm = this.fm || FileManager.iCloud();
      if (!fm.fileExists(this.baseDir)) {
        fm.createDirectory(this.baseDir, true);
      }
      const payload = {
        selected: list,
        savedAt: new Date().toISOString(),
      };
      fm.writeString(
        this.getPickerStatePath(),
        JSON.stringify(payload, null, 2),
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  // One-line preview of what "Rerun last" would run ("" when nothing is
  // remembered). Long lists are truncated so the row subtitle stays readable.
  formatRerunLastSubtitle(names) {
    const list = Array.isArray(names) ? names.filter(Boolean) : [];
    if (list.length === 0) return "";
    const shown = list.slice(0, 3).join(", ");
    return list.length > 3
      ? `${shown} +${list.length - 3} more`
      : shown;
  }

  // Stalest-first ordering (ports computeStaleStatus's sort semantics from
  // stale-parsers.js): never-written → Infinity → top, then descending
  // days-since-last-write, name as tiebreak.
  buildParserPickerEntries(parsers, records, now = Date.now()) {
    const entries = parsers.map((parser) => {
      const lastWriteAt = this.getLastCalendarWriteAtForPicker(
        records,
        parser.name,
      );
      let daysSince = null;
      if (lastWriteAt) {
        const writeTime = new Date(lastWriteAt).getTime();
        if (Number.isFinite(writeTime) && writeTime > 0) {
          daysSince = (now - writeTime) / (24 * 60 * 60 * 1000);
        }
      }
      return {
        name: parser.name,
        daysSince,
        lastWriteAt,
      };
    });

    entries.sort((a, b) => {
      const aDays =
        a.daysSince === null ? Number.POSITIVE_INFINITY : a.daysSince;
      const bDays =
        b.daysSince === null ? Number.POSITIVE_INFINITY : b.daysSince;
      if (bDays !== aDays) return bDays - aDays;
      return String(a.name).localeCompare(String(b.name));
    });

    return entries;
  }

  // Presents a UITable listing all configured parsers (stalest-first) with
  // checkmark toggles, ALL unchecked (the previous run's set is offered as an
  // explicit "Rerun last" action row instead of being pre-ticked).
  // Resolves with a Set of picked parser names, or null on
  // swipe-down dismissal / any error — the caller treats null as CANCEL (no
  // parsers run), never as run-as-configured.
  async presentParserPicker(config) {
    try {
      // Documentation-only template entries (template: true) never appear in
      // the picker — they are config to copy, not parsers to run.
      const parsers = (
        Array.isArray(config?.parsers) ? config.parsers : []
      ).filter((parser) => !(parser && parser.template === true));
      if (parsers.length === 0) return null;

      const records = await this.readMetricsRecordsForPicker();
      const entries = this.buildParserPickerEntries(parsers, records);

      // NOTHING is pre-selected: a fresh picker always starts empty, so the
      // common "run one different parser" case is one tap on that parser plus
      // one on Run selected — no un-checking of last run's leftovers first.
      // The previous run's confirmed selection is still remembered (written by
      // savePickerState below) and offered as an explicit "Rerun last" row.
      const lastSelection = await this.loadPickerState(
        entries.map((entry) => entry.name),
      );
      const selected = new Set();

      let resolved = false;
      let resolveSelection;
      const selectionPromise = new Promise((resolve) => {
        resolveSelection = resolve;
      });
      const finish = (value) => {
        if (resolved) return;
        resolved = true;
        resolveSelection(value);
      };

      const table = new UITable();
      table.showSeparators = true;

      const rebuild = () => {
        table.removeAllRows();

        // Header row
        const headerRow = new UITableRow();
        headerRow.isHeader = true;
        headerRow.height = 50;

        const headerCell = headerRow.addText("🐻 Pick Parsers");
        headerCell.titleFont = Font.boldSystemFont(18);
        headerCell.titleColor = Color.white();
        headerCell.backgroundColor = Color.brown();

        table.addRow(headerRow);

        // Action rows (default dismissOnSelect: tapping dismisses the table)

        // "Rerun last" replaces the old sticky pre-selection: the remembered
        // set is one tap away instead of being forced on every run. Hidden on
        // the first run (nothing remembered yet).
        if (lastSelection.length > 0) {
          const rerunRow = new UITableRow();
          rerunRow.height = 50;
          const rerunCell = rerunRow.addText(
            `↻ Rerun last (${lastSelection.length})`,
          );
          rerunCell.titleFont = Font.boldSystemFont(16);
          rerunCell.titleColor = Color.blue();
          rerunCell.subtitleText = this.formatRerunLastSubtitle(lastSelection);
          rerunCell.subtitleColor = Color.gray();
          rerunRow.onSelect = () => {
            console.log(
              `📱 Scriptable: Parser picker: rerun last selection (${lastSelection.length} parsers)`,
            );
            finish(new Set(lastSelection));
          };
          table.addRow(rerunRow);
        }

        const runSelectedRow = new UITableRow();
        runSelectedRow.height = 50;
        // With nothing checked, "Run selected (0)" is a disabled no-op: it
        // must neither finish nor dismiss. An empty confirm would start a run
        // with every parser disabled AND overwrite the remembered "Rerun
        // last" selection with [] (hiding that row forever). Gray title
        // signals disabled; blue means armed.
        const hasSelection = selected.size > 0;
        runSelectedRow.dismissOnSelect = hasSelection;
        const runSelectedCell = runSelectedRow.addText(
          `▶ Run selected (${selected.size})`,
        );
        runSelectedCell.titleFont = Font.boldSystemFont(16);
        runSelectedCell.titleColor = hasSelection ? Color.blue() : Color.gray();
        runSelectedRow.onSelect = () => {
          if (selected.size === 0) return;
          finish(new Set(selected));
        };
        table.addRow(runSelectedRow);

        const runAllRow = new UITableRow();
        runAllRow.height = 50;
        const runAllCell = runAllRow.addText(`▶ Run all (${entries.length})`);
        runAllCell.titleFont = Font.boldSystemFont(16);
        runAllCell.titleColor = Color.blue();
        runAllRow.onSelect = () => {
          finish(new Set(entries.map((entry) => entry.name)));
        };
        table.addRow(runAllRow);

        // One row per parser, stalest-first
        entries.forEach((entry) => {
          const row = new UITableRow();
          row.height = 50;
          row.dismissOnSelect = false;

          const isPicked = selected.has(entry.name);
          const cell = row.addText(
            `${isPicked ? "☑" : "☐"} ${entry.name}`,
          );
          cell.titleFont = Font.systemFont(14);
          cell.subtitleText = `${this.formatDaysSinceForPicker(entry.daysSince)} (last write)`;
          cell.subtitleColor = Color.gray();

          row.onSelect = () => {
            if (selected.has(entry.name)) {
              selected.delete(entry.name);
            } else {
              selected.add(entry.name);
            }
            rebuild();
            table.reload();
          };

          table.addRow(row);
        });
      };

      rebuild();

      // present() resolves when the table is dismissed — by an action row
      // (finish already ran; this finish(null) is a no-op) or by swipe-down
      // (no selection was made → resolve null).
      table.present(false).then(
        () => finish(null),
        () => finish(null),
      );

      const picked = await selectionPromise;
      // Persist confirmed selections only (Rerun last / Run selected / Run
      // all) — the next run's picker offers them behind "Rerun last", never
      // as a pre-selection. Dismissal keeps the previous state, and an empty
      // set must never reach savePickerState (it would wipe "Rerun last").
      if (picked && picked.size > 0) {
        await this.savePickerState(Array.from(picked));
      }
      return picked;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Parser picker failed: ${error.message}`,
      );
      return null;
    }
  }

  // Helper method to create a text summary for QuickLook
  createResultsSummary(results) {
    const lines = [];
    const runContextLabel = this.formatRunContext(
      results.runContext || this.resolveRunContext(results),
    );
    lines.push("🐻 BEAR EVENT SCRAPER RESULTS");
    lines.push("=".repeat(40));
    lines.push("");
    lines.push(`Run Type: ${runContextLabel}`);
    lines.push("");
    lines.push(
      `📊 Total Events Found: ${results.totalEvents} (all events from all sources)`,
    );
    lines.push(
      `🐻 Raw Bear Events: ${results.rawBearEvents || "N/A"} (after bear filtering)`,
    );
    if (results.duplicatesRemoved > 0) {
      lines.push(`🔄 Duplicates Removed: ${results.duplicatesRemoved}`);
      // Same consistency guard as the console summary: the legacy
      // "raw - dupes" sentence only prints when its arithmetic holds
      // (old saved runs from before the dedup-before-bear-filter reorder).
      if (
        results.rawBearEvents - results.duplicatesRemoved ===
        results.bearEvents
      ) {
        lines.push(
          `🐻 Final Bear Events: ${results.bearEvents} (${results.rawBearEvents} - ${results.duplicatesRemoved} dupes)`,
        );
      } else {
        lines.push(
          `🐻 Final Bear Events: ${results.bearEvents} (${results.duplicatesRemoved} dupes removed before bear filtering)`,
        );
      }
    } else {
      lines.push(
        `🐻 Final Bear Events: ${results.bearEvents} (no duplicates found)`,
      );
    }
    lines.push(
      `📅 Added to Calendar: ${results.calendarEvents}${results.calendarEvents === 0 ? " (dry run/preview mode - no events written)" : ""}`,
    );

    if (results.errors && results.errors.length > 0) {
      lines.push(`❌ Errors: ${results.errors.length}`);
    }

    lines.push("");
    lines.push("📋 Parser Results:");
    if (results.parserResults) {
      results.parserResults.forEach((result) => {
        lines.push(`  • ${result.name}: ${result.bearEvents} bear events`);
      });
    }

    if (results.discoveredVenueSummary) {
      lines.push("");
      lines.push(results.discoveredVenueSummary);
    }

    if (results.foreignOrgCrawlSummary) {
      lines.push("");
      lines.push(results.foreignOrgCrawlSummary);
    }

    const allEvents = this.getAllEventsFromResults(results);
    if (allEvents && allEvents.length > 0) {
      lines.push("");
      lines.push("🎉 Found Events:");
      allEvents.slice(0, 5).forEach((event, i) => {
        const title = event.title || event.name || `Event ${i + 1}`;
        const venue = event.venue || event.bar || "";
        const calendarName = this.getCalendarNameForDisplay(event);
        lines.push(`  • ${title}`);
        if (venue) lines.push(`    📍 ${venue}`);
        if (calendarName) lines.push(`    📱 ${calendarName}`);
      });

      if (allEvents.length > 5) {
        lines.push(`  ... and ${allEvents.length - 5} more events`);
      }
    }

    if (results.errors && results.errors.length > 0) {
      lines.push("");
      lines.push("❌ Errors:");
      results.errors.slice(0, 3).forEach((error) => {
        lines.push(`  • ${error}`);
      });
    }

    lines.push("");
    lines.push("🎯 Next Steps:");
    lines.push("  • Review calendar conflicts");
    lines.push("  • Check calendar permissions");
    lines.push("  • Set dryRun: false to add events");

    return lines.join("\n");
  }

  // Helper method to extract all events from parser results
  getAllEventsFromResults(results) {
    // Events must be analyzed to have action types - no fallback to raw parser results
    if (
      !results ||
      !results.analyzedEvents ||
      !Array.isArray(results.analyzedEvents)
    ) {
      throw new Error(
        "No analyzed events available - event analysis must succeed for the system to function",
      );
    }

    let events = results.analyzedEvents;

    // If this is from a saved run, convert date strings to Date objects
    if (results && results._isDisplayingSavedRun && events.length > 0) {
      events = events.map((event) => {
        const convertedEvent = { ...event };
        if (typeof convertedEvent.startDate === "string") {
          convertedEvent.startDate = new Date(convertedEvent.startDate);
        }
        if (typeof convertedEvent.endDate === "string") {
          convertedEvent.endDate = new Date(convertedEvent.endDate);
        }
        return convertedEvent;
      });
    }

    return events;
  }

  // Helper method to determine if time conflicts should be merged.
  // Delegates to SharedCore's same-event identity detection so this report always
  // agrees with the merge decision made in analyzeEventAction.
  shouldMergeTimeConflict(existingEvent, newEvent) {
    const core = this.getIdentityCore();
    if (!core) {
      console.log(
        "📱 Scriptable: Merge eligibility unavailable (identity core failed to initialize)",
      );
      return false;
    }
    const signal = core.getSameEventIdentitySignal(newEvent, existingEvent);
    const existingLabel = existingEvent.title || existingEvent.name || "";
    const newLabel = newEvent.title || newEvent.name || "";
    console.log(
      `📱 Scriptable: Merge eligibility ${signal ? `match (${signal})` : "no match"} — "${existingLabel}" vs "${newLabel}"`,
    );
    return Boolean(signal);
  }

  // Lazily build a SharedCore instance for identity checks
  getIdentityCore() {
    if (this._identityCore === undefined) {
      try {
        this._identityCore = new SharedCore(this.cities || {}, {
          eventSchema: SharedEventSchema,
        });
      } catch (error) {
        console.warn(
          `📱 Scriptable: Could not initialize identity core: ${error}`,
        );
        this._identityCore = null;
      }
    }
    return this._identityCore;
  }

  // Helper method to calculate title similarity
  calculateTitleSimilarity(title1, title2) {
    // Simple Jaccard similarity based on words
    const words1 = new Set(title1.split(/\s+/));
    const words2 = new Set(title2.split(/\s+/));

    const intersection = new Set([...words1].filter((x) => words2.has(x)));
    const union = new Set([...words1, ...words2]);

    return intersection.size / union.size;
  }

  // Helper to get calendar name for display purposes only
  getCalendarNameForDisplay(event) {
    const city = event.city || "default";
    return this.getCalendarName(city);
  }

  // Check if event has actual differences to show
  // TRUTHFUL diff state (owner's BEEFMINCE Trunk Den paste: chip said
  // "Has changes" over a table of "23 fields unchanged"). "Changed" means
  // the MERGE left a field different from what the CALENDAR already had —
  // not that the scraper saw something different and the merge ignored it.
  // Delegates to the same per-field records the comparison table renders,
  // so the chip and the table can never disagree.
  hasEventDifferences(event) {
    const changed = this.countChangedMergeFields(event);
    return changed === null ? false : changed > 0;
  }

  // Get all fields that should be compared/displayed - check ALL fields except underscore fields and functions
  getFieldsForComparison(event) {
    // Get all fields from both new and existing events
    const allFields = new Set();

    // Exclude only internal/Scriptable/search helper fields from comparison.
    // Keep core calendar fields (title/startDate/endDate/location) and coordinates
    // even though they are not stored in notes.
    const excludeFields = new Set([
      "notes",
      // url is an alias/view of website (ONE canonical field) — comparing it
      // separately rendered a phantom second links row on every diff.
      "url",
      // Bookkeeping the scraper regenerates every run — the dedup key, the
      // derived maps link, the timezone resolved from the city, and the
      // provenance companions (barSource, pinSource, …). They are saved
      // (notes carry them) but they are not a change worth a diff row
      // (owner review 2026-09-12: "save what is needed, just don't show it
      // as a diff to me").
      "key",
      "timezone",
      "isBearEvent",
      "source",
      "city",
      "setDescription",
      "_analysis",
      "_action",
      "_existingEvent",
      "_existingKey",
      "_conflicts",
      "_parserConfig",
      "_fieldPriorities",
      "_original",
      "_mergeInfo",
      "_changes",
      "_mergeDiff",
      "originalTitle",
      "name", // These are usually duplicates of title
      // Scriptable-specific properties that shouldn't be in comparison
      "identifier",
      "availability",
      "timeZone",
      "calendar",
      "addRecurrenceRule",
      "removeAllRecurrenceRules",
      "save",
      "remove",
      "presentEdit",
      "_staticFields",
      // Recurrence metadata used for matching, not for notes storage
      "recurrenceId",
      "recurrenceIdTimezone",
      "sequence",
      // Search helper fields used only for identifier matching
      "searchStartDate",
      "searchEndDate",
      // Promoter-registry matching plumbing (run 20260820, Goldiloxx): the
      // registry stamps matchKey onto the FRESH event every run, but the
      // field is notes-excluded and never persists to the calendar — the
      // calendar side is undefined by construction, so its row would read
      // "calendar: undefined → ADDED" on every run forever.
      "matchKey",
      // Location-specific fields that are internal to geocoding
      "placeId",
      // Coordinate helpers that should not show in comparisons
      "lat",
      "lng",
    ]);

    // Helper function to check if a field should be included
    const shouldIncludeField = (obj, field) => {
      if (field.startsWith("_")) return false;
      if (typeof obj[field] === "function") return false;
      if (excludeFields.has(field)) return false;
      return true;
    };

    // Add fields from scraper event
    if (event._original?.scraper) {
      Object.keys(event._original.scraper).forEach((field) => {
        if (shouldIncludeField(event._original.scraper, field)) {
          allFields.add(field);
        }
      });
    }

    // Add fields from calendar event
    if (event._original?.calendar) {
      Object.keys(event._original.calendar).forEach((field) => {
        if (shouldIncludeField(event._original.calendar, field)) {
          allFields.add(field);
        }
      });
    }

    // Add fields from merged event
    if (event._original?.merged) {
      Object.keys(event._original.merged).forEach((field) => {
        if (shouldIncludeField(event._original.merged, field)) {
          allFields.add(field);
        }
      });
    }

    // Add fields from final event
    Object.keys(event).forEach((field) => {
      if (shouldIncludeField(event, field)) {
        allFields.add(field);
      }
    });

    // Convert to array and sort with logical grouping
    const fieldArray = Array.from(allFields);

    // Define field priority order - group related fields together
    // Prefer canonical keys
    const fieldPriority = {
      // Core event info - keep name fields together
      title: 1,
      shortName: 2,

      description: 5,
      tea: 6, // alias for description (kept if description missing)
      info: 7, // alias for description (kept if description missing)

      // Date/Time fields - keep start/end times together
      startDate: 10,
      endDate: 11,
      date: 12,
      day: 13,
      time: 14,
      startTime: 15,
      endTime: 16,

      // Location fields
      venue: 20,
      bar: 20, // alias for venue
      location: 20, // alias for venue
      host: 20, // alias for venue
      address: 21,
      coordinates: 22,
      lat: 23,
      lng: 24,
      // Note: city is now excluded as it shouldn't be saved to calendar

      // Contact/Social fields
      website: 30,
      url: 38, // native iOS calendar URL field (same concept as website)
      facebook: 31,
      instagram: 32,
      twitter: 33,
      phone: 34,
      email: 35,
      googleMapsLink: 36, // canonical Google Maps
      gmaps: 36, // alias fallback
      ticketUrl: 37, // ticket purchase links

      // Event details
      price: 40,
      cover: 40, // alias for price
      cost: 40, // alias for price
      category: 41,
      type: 42,
      eventtype: 42, // alias for type
      tags: 43,

      // Calendar specific - move notes to end since it's computed
      calendar: 50,
      calendarId: 51,
      identifier: 52,

      // Debug fields
      debugcity: 60,
      debugsource: 61,
      debugtimezone: 62,
      debugimage: 63,

      // Computed fields should be last - notes is combination of other fields
      notes: 99,

      // Other fields get default priority
    };

    return fieldArray.sort((a, b) => {
      const priorityA = fieldPriority[a] || 100;
      const priorityB = fieldPriority[b] || 100;

      // If same priority, sort alphabetically
      if (priorityA === priorityB) {
        return a.localeCompare(b);
      }

      return priorityA - priorityB;
    });
  }

  // Generate comparison rows for conflict display (every row, uncompressed).
  generateComparisonRows(event) {
    const records = this.buildComparisonRowRecords(event);
    if (!records) return "";
    // Every judged row, no-ops included, for tooling — bookkeeping fields
    // excepted: they are never rows on any surface (footnote only).
    return records
      .filter((record) => !record.bookkeeping)
      .map((record) => record.html)
      .join("");
  }

  // Compressed variant for the card expander (owner: "the merge/write
  // section in the expanded details should just be the merge tag"): only
  // rows that CHANGED something render; no-op rows ("same in both", "kept
  // existing" with an ignored candidate) collapse to one muted summary line
  // naming the untouched fields.
  generateComparisonRowsCompressed(event) {
    const records = this.buildComparisonRowRecords(event);
    if (!records) return "";
    const parts = records
      .filter((record) => record.changed)
      .map((record) => record.html);
    // Bookkeeping that moved (gmaps rebuilt, a provenance stamp upgraded):
    // one footnote naming the fields, never rows, never counted.
    const bookkeepingFields = records
      .filter((record) => record.bookkeepingChanged)
      .map((record) => record.field);
    if (bookkeepingFields.length > 0) {
      parts.push(
        `<tr class="field-row merge-bookkeeping-summary"><td colspan="2">bookkeeping updated — ${this.escapeHtml(bookkeepingFields.join(", "))}</td></tr>`,
      );
    }
    const noopFields = records
      .filter((record) => !record.changed && !record.bookkeepingChanged)
      .map((record) => record.field);
    if (noopFields.length > 0) {
      const MAX_NAMES = 8;
      const names =
        noopFields.slice(0, MAX_NAMES).join(", ") +
        (noopFields.length > MAX_NAMES ? ", …" : "");
      parts.push(
        `<tr class="field-row merge-noop-summary"><td colspan="2">${noopFields.length} field${
          noopFields.length === 1 ? "" : "s"
        } unchanged — ${this.escapeHtml(names)}</td></tr>`,
      );
    }
    return parts.join("");
  }

  // Changed-field count behind the card's "MERGE ·N" tag. null when the
  // event has no merge provenance to count (e.g. NEW events, saved runs
  // stripped of _original) — the badge then renders without a count.
  countChangedMergeFields(event) {
    const records = this.buildComparisonRowRecords(event);
    if (!records) return null;
    return records.filter((record) => record.changed).length;
  }

  // Identity for DISPLAY only. Strict === was reporting startDate/endDate
  // as CLOBBERED on every merge even when nothing changed: those values are
  // Date objects (or a Date on one side and an ISO string on the other),
  // and two Dates naming the same instant are never ===. Mirrors
  // SharedCore.mergeValuesEqualForTracking. Shared by the comparison table,
  // the line diff view, and the diff-state chip so all three judge "same"
  // identically.
  mergeValuesLookIdentical(a, b) {
    if (a === b) return true;
    // A soft hyphen and a plain "-" are one value in a display name (see
    // SharedCore.foldSoftHyphens) — never a row, never a count.
    if (SharedCore.notesValuesEquivalent(a, b)) return true;
    const toMs = (value) => {
      if (value instanceof Date) return value.getTime();
      if (typeof value === "string") {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
      }
      return null;
    };
    if (a instanceof Date || b instanceof Date) {
      const aMs = toMs(a);
      const bMs = toMs(b);
      return aMs !== null && aMs === bMs;
    }
    return false;
  }

  // No-op detection: the merge left this field as the calendar already had
  // it. Date-aware via mergeValuesLookIdentical, empty-aware
  // (undefined/null/"" are all "nothing"), and object-aware (JSON-equal).
  // Anything unclear counts as changed — better a superfluous row than a
  // hidden change. ONE definition for the table view, the line view and the
  // chip.
  mergeRowIsNoop(finalValue, existingValue) {
    const isEmptyish = (value) =>
      value === undefined || value === null || value === "";
    const valuesJsonEqual = (a, b) => {
      if (
        typeof a !== "object" ||
        a === null ||
        typeof b !== "object" ||
        b === null
      ) {
        return false;
      }
      try {
        return JSON.stringify(a) === JSON.stringify(b);
      } catch (error) {
        return false;
      }
    };
    return (
      this.mergeValuesLookIdentical(finalValue, existingValue) ||
      (isEmptyish(finalValue) && isEmptyish(existingValue)) ||
      valuesJsonEqual(finalValue, existingValue)
    );
  }

  // Bookkeeping the scraper regenerates every run (owner 2026-09-12: "save
  // what is needed, just don't show it as a diff to me"): the derived maps
  // link, the favicon, the dedup key, the resolved timezone, and the
  // provenance stamps that follow their value. Saved, footnoted on the
  // table, never a diff ROW, never counted. bearSource stays a real row: a
  // manual verdict IS a change worth reading.
  static isBookkeepingComparisonField(field) {
    const name = String(field || "");
    if (["key", "gmaps", "favicon", "timezone"].includes(name)) return true;
    return SharedCore.isProvenanceCompanionField(name) && name !== "bearSource";
  }

  // Human labels for the field column (raw keys read as code).
  static getComparisonFieldLabel(field) {
    const labels = {
      title: "Title",
      startDate: "Starts",
      endDate: "Ends",
      location: "Pin",
      bar: "Venue",
      address: "Address",
      website: "Website",
      ticketUrl: "Tickets",
      instagram: "Instagram",
      facebook: "Facebook",
      cover: "Cover",
      description: "Description",
      shortName: "Short name",
      image: "Image",
      imageVertical: "Image (portrait)",
      imageHorizontal: "Image (landscape)",
      recurrenceRule: "Recurrence",
      bearSource: "Bear verdict",
      bearReview: "Bear review",
      festival: "Festival",
      city: "City",
      gmaps: "Maps link",
    };
    return labels[String(field || "")] || String(field || "");
  }

  // The two-column change row: field | calendar has → would become, with
  // the merge's own reason as a line UNDER the values (owner: "put context
  // next to the row that shows the update"). `wasHtml` is what the calendar
  // holds, `nowHtml` what the write would leave, `scrapedHtml` the scraped
  // value when it differs from both, `noteHtml` a short delta ("2 h
  // earlier", "moved 180 m"), `contextHtml` the why.
  buildChangeRowHtml({ field, labelHtml, wasHtml, nowHtml, scrapedHtml, noteHtml, contextHtml, warn } = {}) {
    return (
      `<tr class="field-row change-row${warn ? " change-warn" : ""}"${field ? ` data-field="${this.escapeHtml(field)}"` : ""}>` +
      `<td class="field-row-field">${labelHtml || ""}</td>` +
      `<td class="field-row-change">` +
      `<div class="change-was">calendar: ${wasHtml || '<em class="field-row-missing">(not set)</em>'}</div>` +
      (scrapedHtml ? `<div class="change-scraped">scraped: ${scrapedHtml}</div>` : "") +
      `<div class="change-now">→ ${nowHtml || '<em class="field-row-missing">(cleared)</em>'}${noteHtml ? ` <span class="change-note">${noteHtml}</span>` : ""}</div>` +
      (contextHtml ? `<div class="change-why">${contextHtml}</div>` : "") +
      `</td></tr>`
    );
  }

  buildChangeRowsTableHtml(rowsHtml) {
    if (!rowsHtml) return "";
    return (
      `<table class="field-rows-table change-table">` +
      `<tr><th>Field</th><th>Calendar has → would become</th></tr>` +
      rowsHtml +
      `</table>`
    );
  }

  // One value cell of the change table: dates in the event's zone, pins as
  // rounded coordinates, objects as JSON, long text as an anchored window
  // (the visible slice is centred on the first differing character so a
  // change deep inside a description is still what you see).
  formatComparisonValueHtml(field, value, event, anchor = 0) {
    if (value === undefined || value === null || value === "") {
      return '<em class="field-row-missing">(not set)</em>';
    }
    if (field === "startDate" || field === "endDate") {
      const parts = this.describeComparisonDate(value, event);
      if (parts) return this.escapeHtml(`${parts.day} · ${parts.time}`);
    }
    if (field === "location" && typeof value === "string" && this.parseCoordinatePairText(value)) {
      const pair = this.parseCoordinatePairText(value);
      return this.escapeHtml(`📌 ${pair.lat.toFixed(4)}, ${pair.lng.toFixed(4)}`);
    }
    let text;
    if (typeof value === "object") {
      try {
        text = JSON.stringify(value);
      } catch (error) {
        text = String(value);
      }
    } else {
      text = String(value);
    }
    const maxLength = field === "description" ? 160 : 90;
    if (text.length <= maxLength) return this.escapeHtml(text);
    // BOUNDED BY CONSTRUCTION: visible slice + capped tooltip; the full
    // value lives one tap away (📋 Copy JSON). safeSubstring, never
    // substring — a cut through an emoji's surrogate pair blanks the page.
    const TOOLTIP_MAX_CHARS = 240;
    const start = anchor > maxLength ? Math.max(0, anchor - Math.floor(maxLength / 3)) : 0;
    const lead = start > 0 ? "..." : "";
    const visible = ScriptableAdapter.safeSubstring(text, start, start + maxLength);
    const tooltipSource = ScriptableAdapter.safeSubstring(text, start);
    const tooltip =
      tooltipSource.length > TOOLTIP_MAX_CHARS
        ? `${ScriptableAdapter.safeSubstring(tooltipSource, 0, TOOLTIP_MAX_CHARS)}... (+${tooltipSource.length - TOOLTIP_MAX_CHARS} more chars - use Copy JSON for the full value)`
        : tooltipSource;
    return `<span title="${this.escapeHtml(tooltip)}">${lead}${this.escapeHtml(visible)}...</span><span class="cmp-more"> ${text.length} chars</span>`;
  }

  // { day: "Sep 19", time: "11:00 PM", dayKey, ms } for a date in the
  // event's city timezone; null when unparseable.
  describeComparisonDate(value, event) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const timeZone = this.getTimezoneForCityOrUtc(event && event.city);
    try {
      return {
        day: date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone }),
        time: date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone }),
        dayKey: date.toLocaleDateString("en-US", { timeZone }),
        ms: date.getTime(),
      };
    } catch (error) {
      return null;
    }
  }

  // Both sides of one changed field in the field's own language:
  // same-day time changes print the day once and name the delta, pin moves
  // name the distance, everything else goes through formatComparisonValueHtml.
  describeComparisonPair(field, existingValue, finalValue, event, anchor = 0) {
    const out = {
      wasHtml: this.formatComparisonValueHtml(field, existingValue, event, anchor),
      nowHtml: this.formatComparisonValueHtml(field, finalValue, event, anchor),
      noteHtml: "",
      warn: false,
    };
    if (field === "startDate" || field === "endDate") {
      const was = this.describeComparisonDate(existingValue, event);
      const now = this.describeComparisonDate(finalValue, event);
      if (was && now) {
        if (was.dayKey === now.dayKey) out.nowHtml = this.escapeHtml(now.time);
        const diff = now.ms - was.ms;
        if (diff !== 0) {
          const minutes = Math.round(Math.abs(diff) / 60000);
          const direction = diff > 0 ? "later" : "earlier";
          const hours = Math.abs(diff) / 3600000;
          const delta =
            minutes < 60
              ? `${minutes} min ${direction}`
              : hours < 48
                ? `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h ${direction}`
                : `${Math.round(hours / 24)} days ${direction}`;
          out.noteHtml = this.escapeHtml(`(${delta})`);
        }
      }
      return out;
    }
    if (field === "location") {
      const core = this.getIdentityCore();
      const km =
        core && typeof core.coordinatePairDistanceKm === "function"
          ? core.coordinatePairDistanceKm(existingValue, finalValue)
          : null;
      if (Number.isFinite(km) && km > 0) {
        out.noteHtml = this.escapeHtml(`(moved ${core.formatEvidenceDistance(km)})`);
        out.warn = km > 0.15;
      }
    }
    return out;
  }

  // One record per comparison field:
  //   { field, changed, bookkeeping, bookkeepingChanged, context, html }
  // `changed` = the merge left the field DIFFERENT from what the calendar
  // already had AND the field is worth a diff row; bookkeeping fields
  // (isBookkeepingComparisonField) are never `changed` — they carry
  // `bookkeepingChanged` and fold into one footnote. null (not []) when the
  // event has no _original.
  buildComparisonRowRecords(event) {
    if (!event || !event._original) return null;

    const fieldsToCompare = this.getFieldsForComparison(event);
    const rows = [];
    const arbitration = event._original?.aiArbitration;

    fieldsToCompare.forEach((field) => {
      if (field === "notes") return;

      const newValue = event._original?.scraper?.[field];
      const existingValue = event._original?.calendar?.[field];
      const finalValue = event[field];
      const strategy =
        event._fieldPriorities?.[field]?.merge ||
        event._fieldMergeStrategies?.[field] ||
        "preserve";
      const isEmptyish = (value) => value === undefined || value === null || value === "";
      if (!newValue && !existingValue && !finalValue && !strategy) return;

      const rowIsNoop = this.mergeRowIsNoop(finalValue, existingValue);
      const bookkeeping = ScriptableAdapter.isBookkeepingComparisonField(field);
      const finalMatchesNew = this.mergeValuesLookIdentical(finalValue, newValue);
      const sidesAgree = this.mergeValuesLookIdentical(existingValue, newValue);
      const outcome = rowIsNoop ? "kept-existing" : finalMatchesNew ? "took-new" : "rewrote";

      // LAST record wins: post-merge deterministic rewrites append after the
      // arbitration records and the row must describe the final state.
      const decisionRecord = Array.isArray(event._mergeDecisions)
        ? event._mergeDecisions.reduce(
            (latest, record) => (record && record.field === field ? record : latest),
            null,
          )
        : null;

      // The WHY, in one line. A recorded decision speaks for itself; the
      // strategy heuristics below cover fields (and older saved runs) with
      // no record — and never credit the AI with a change it did not make.
      let context = "";
      let warn = false;
      if (decisionRecord) {
        context = SharedCore.describeMergeDecision(decisionRecord, outcome);
      } else if (isEmptyish(existingValue) && !isEmptyish(newValue) && !rowIsNoop) {
        context = "added from the scrape";
      } else if (!isEmptyish(existingValue) && !isEmptyish(newValue) && sidesAgree) {
        context = "same on both sides";
      } else if (strategy === "ai") {
        if (arbitration?.fallbacks?.includes(field)) {
          context = "⚠️ AI gave no answer — took the scraped value (clobber fallback)";
        } else if (arbitration?.arbitrated?.includes(field)) {
          context = rowIsNoop ? "🤝 AI kept the calendar value" : "🤝 AI took the scraped value";
        } else if (!rowIsNoop && isEmptyish(finalValue)) {
          context = "cleared";
        } else if (!rowIsNoop) {
          context = "changed — no decision recorded";
        } else {
          context = "calendar value kept";
        }
      } else if (strategy === "clobber") {
        if (!rowIsNoop && isEmptyish(finalValue)) context = "cleared";
        else if (!rowIsNoop) context = "scraped value wins (clobber)";
        else context = "calendar value kept";
      } else if (strategy === "preserve") {
        const preserveWorked =
          (existingValue === undefined && finalValue === undefined) ||
          (existingValue !== undefined && finalValue === existingValue);
        if (preserveWorked || rowIsNoop) {
          context = "calendar value kept (preserve)";
        } else {
          // Provenance stamps legitimately CHANGE under preserve when a
          // higher authority vouches for the same value; only a DOWNGRADE
          // warns. Non-provenance fields that moved under preserve warn too.
          const existingTier = SharedCore.isProvenanceCompanionField(field)
            ? SharedCore.getProvenanceTrustTier(field, existingValue)
            : null;
          const finalTier = SharedCore.isProvenanceCompanionField(field)
            ? SharedCore.getProvenanceTrustTier(field, finalValue)
            : null;
          const describeStamp = (val) =>
            val === undefined || val === null || String(val).trim() === "" ? "unstamped" : String(val);
          if (existingTier !== null && finalTier !== null && finalTier >= existingTier) {
            context = "provenance upgraded";
          } else if (existingTier !== null && finalTier !== null) {
            context = `⚠️ provenance downgraded (${describeStamp(existingValue)} → ${describeStamp(finalValue)})`;
            warn = true;
          } else {
            context = `⚠️ preserve failed (expected ${describeStamp(existingValue)}, got ${describeStamp(finalValue)})`;
            warn = true;
          }
        }
      } else if (rowIsNoop) {
        context = "calendar value kept";
      } else if (finalMatchesNew) {
        context = "took the scraped value";
      } else if (!isEmptyish(finalValue)) {
        context = "merged from both";
      } else {
        context = "cleared";
      }

      // Index of the first character at which the two sides differ, so a
      // truncated value always shows the part that actually changed.
      const diffAnchor = (() => {
        const asText = (v) => (v === null || v === undefined || typeof v === "object" ? "" : String(v));
        const a = asText(existingValue);
        const b = asText(finalValue) || asText(newValue);
        if (!a || !b) return 0;
        const max = Math.min(a.length, b.length);
        let i = 0;
        while (i < max && a[i] === b[i]) i++;
        return i;
      })();
      const pair = this.describeComparisonPair(field, existingValue, finalValue, event, diffAnchor);
      const scrapedHtml =
        !isEmptyish(newValue) && !finalMatchesNew && !sidesAgree
          ? this.formatComparisonValueHtml(field, newValue, event, diffAnchor)
          : "";
      const rowWarn = warn || pair.warn;
      // A provenance DOWNGRADE (or a preserve that failed) is a warning the
      // owner must see — a real row, whatever the field's usual class.
      const isBookkeepingRow = bookkeeping && !warn;
      rows.push({
        field,
        changed: !rowIsNoop && !isBookkeepingRow,
        bookkeeping: isBookkeepingRow,
        bookkeepingChanged: isBookkeepingRow && !rowIsNoop,
        context,
        html: this.buildChangeRowHtml({
          field,
          labelHtml: `<strong>${this.escapeHtml(ScriptableAdapter.getComparisonFieldLabel(field))}</strong>`,
          wasHtml: pair.wasHtml,
          nowHtml: pair.nowHtml,
          scrapedHtml,
          noteHtml: pair.noteHtml,
          contextHtml: this.escapeHtml(context),
          warn: rowWarn,
        }),
      });
    });

    // Round 4: provenance rows for fields the comparison does not already
    // judge fold in here, so table view, compressed view, line-view summary
    // count and the MERGE ·N tag all keep reading from ONE record list. See
    // buildFoldedProvenanceRecords for the truthful no-op classification.
    rows.push(
      ...this.buildFoldedProvenanceRecords(event, new Set(fieldsToCompare)),
    );

    return rows;
  }

  // Longest slice of any single value the line-by-line diff will render.
  static get LINE_DIFF_MAX_CHARS() {
    return 220;
  }

  // BOUNDED BY CONSTRUCTION.
  //
  // The line diff used to emit every value with escapeHtml() and no cap at
  // all, and a REPLACED field emits both sides — so one 6 KB description
  // cost ~12 KB of page, per event, forever. It is the one place in a card
  // whose size was set purely by how chatty a venue's copywriter is.
  //
  // The slice is capped at LINE_DIFF_MAX_CHARS and anchored on the first
  // diverging character, so the visible text always contains the change. The
  // affordance is explicit: the badge states the true length and names where
  // the complete value still lives (this card's 📋 Copy JSON / raw dump).
  renderBoundedDiffValue(text, anchor = 0) {
    const str = text === null || text === undefined ? "" : String(text);
    const max = ScriptableAdapter.LINE_DIFF_MAX_CHARS;
    if (str.length <= max) return this.escapeHtml(str);
    const start = anchor > max ? Math.max(0, anchor - Math.floor(max / 4)) : 0;
    const lead = start > 0 ? "..." : "";
    // safeSubstring: cutting an emoji's surrogate pair in half blanks the page.
    const visible = ScriptableAdapter.safeSubstring(str, start, start + max);
    return `${lead}${this.escapeHtml(visible)}...<span class="cmp-more"> [${str.length} chars total — 📋 Copy JSON for the full value]</span>`;
  }

  // Generate line-by-line diff view.
  //
  // TRUTHFUL like the table view (owner's BEEFMINCE paste showed this view
  // still listing every "same in both"/"kept existing"/"existing, unchanged"
  // row): fields whose merged value equals the calendar value — judged by
  // the SAME mergeRowIsNoop the table and the chip use — collapse into ONE
  // "N fields unchanged — field, field, …" summary line. Only real diffs
  // render as +/−/~ entries.
  generateLineDiffView(event) {
    if (!event._original) return "<p>No comparison data available</p>";

    // Use the same field logic as comparison (includes core fields not in notes)
    const fieldsToCompare = this.getFieldsForComparison(event);
    const changedBlocks = [];
    const noopFields = [];
    const bookkeepingFields = [];

    fieldsToCompare.forEach((field) => {
      // Skip notes field as it's a computed field that combines other fields
      // This makes the comparison confusing and it's often broken
      if (field === "notes") return;

      const newValue = event._original.scraper?.[field];
      const existingValue = event._original.calendar?.[field];
      const finalValue = event[field];

      const isEmptyish = (value) =>
        value === undefined || value === null || value === "";
      // Nothing anywhere — not even a collapsed-summary entry.
      if (isEmptyish(newValue) && isEmptyish(existingValue) && isEmptyish(finalValue)) {
        return;
      }

      // ONE no-op definition with the table view and the chip: the merge
      // left this field as the calendar already had it.
      if (this.mergeRowIsNoop(finalValue, existingValue)) {
        noopFields.push(field);
        return;
      }
      // Bookkeeping that moved folds into its own summary line, like the
      // table view's footnote.
      if (ScriptableAdapter.isBookkeepingComparisonField(field)) {
        bookkeepingFields.push(field);
        return;
      }

      // Format dates
      const formatValue = (val) => {
        if (!val) return "";
        if (field.includes("Date") && val) {
          // Get timezone from city configuration instead of expecting it on the event
          const timezone = this.getTimezoneForCityOrUtc(event.city);
          return new Date(val).toLocaleString("en-US", { timeZone: timezone });
        }
        if (typeof val === "object") {
          try {
            return JSON.stringify(val);
          } catch (e) {
            return String(val);
          }
        }
        return val.toString();
      };

      const existingText = formatValue(existingValue);
      const scrapedText = formatValue(newValue);
      const finalText = formatValue(finalValue);

      // First character at which the calendar and the merged result diverge
      // — renderBoundedDiffValue centres its window there, so a replaced
      // 4 KB description shows the part that actually changed instead of
      // two identical opening lines.
      const diffAnchor = (() => {
        const a = existingText;
        const b = finalText || scrapedText;
        if (!a || !b) return 0;
        const max = Math.min(a.length, b.length);
        let i = 0;
        while (i < max && a[i] === b[i]) i++;
        return i;
      })();

      // Git-style block for a REAL change (merged differs from calendar):
      //   − what the calendar had (when it had anything)
      //   ~ what the scraper proposed (when it differs from both sides)
      //   + what the merge wrote (or an explicit "cleared" context line)
      let block = `<div class=\"diff-header\">
                        ${field}
                     </div>`;
      if (!isEmptyish(existingValue)) {
        block += `<div class=\"diff-line diff-removed\">`;
        block += `<span>-</span> ${this.renderBoundedDiffValue(existingText, diffAnchor)} <em class=\"diff-meta\">(removed)</em>`;
        block += `</div>`;
      }
      if (
        !isEmptyish(newValue) &&
        !this.mergeValuesLookIdentical(newValue, finalValue) &&
        !this.mergeValuesLookIdentical(newValue, existingValue)
      ) {
        block += `<div class=\"diff-line diff-ignored\" style=\"opacity:0.85;\">`;
        block += `<span>~</span> ${this.renderBoundedDiffValue(scrapedText, diffAnchor)} <em class=\"diff-meta\">(scraped)</em>`;
        block += `</div>`;
      }
      if (!isEmptyish(finalValue)) {
        const addedLabel = isEmptyish(existingValue)
          ? "(new field)"
          : "(merged result)";
        block += `<div class=\"diff-line diff-added\">`;
        block += `<span>+</span> ${this.renderBoundedDiffValue(finalText, diffAnchor)} <em class=\"diff-meta\">${addedLabel}</em>`;
        block += `</div>`;
      } else {
        block += `<div class=\"diff-line diff-context\">`;
        block += `<span>═</span> <em class=\"diff-meta\">(cleared — no merged value)</em>`;
        block += `</div>`;
      }
      changedBlocks.push(block);
    });

    let html =
      "<div style=\"font-family: 'SF Mono', Monaco, 'Courier New', monospace; font-size: 12px; background: var(--background-primary); padding: 12px; border-radius: 8px; line-height: 1.6; color: var(--text-primary);\">";
    html += changedBlocks.join(
      `<div class=\"diff-sep\"></div><div style="margin-bottom: 12px;"></div>`,
    );
    if (bookkeepingFields.length > 0) {
      if (changedBlocks.length > 0) html += `<div class=\"diff-sep\"></div>`;
      html += `<div class=\"diff-line diff-same line-bookkeeping-summary\"><span>═</span> bookkeeping updated — ${this.escapeHtml(bookkeepingFields.join(", "))}</div>`;
    }
    if (noopFields.length > 0) {
      // Same phrasing and cap as the table view's merge-noop-summary row.
      const MAX_NAMES = 8;
      const names =
        noopFields.slice(0, MAX_NAMES).join(", ") +
        (noopFields.length > MAX_NAMES ? ", …" : "");
      if (changedBlocks.length > 0) {
        html += `<div class=\"diff-sep\"></div>`;
      }
      html += `<div class=\"diff-line diff-same line-noop-summary\">`;
      html += `<span>═</span> ${noopFields.length} field${
        noopFields.length === 1 ? "" : "s"
      } unchanged — ${this.escapeHtml(names)}`;
      html += `</div>`;
    }
    if (changedBlocks.length === 0 && noopFields.length === 0) {
      html += `<div class=\"diff-line diff-same line-noop-summary\"><span>═</span> nothing to compare</div>`;
    }
    html += "</div>";
    return html;
  }

  // Compare two date inputs for display equality, avoiding timezone-related false diffs
  datesEqualForDisplay(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    const da = new Date(a);
    const db = new Date(b);
    if (isNaN(da.getTime()) || isNaN(db.getTime())) {
      return String(a) === String(b);
    }
    if (da.getTime() === db.getTime()) return true;
    try {
      return da.toLocaleString() === db.toLocaleString();
    } catch (e) {
      return da.toString() === db.toString();
    }
  }

  // Prompt user for calendar execution after displaying results
  async promptForCalendarExecution(analyzedEvents, config, overrideCounts = null) {
    if (!analyzedEvents || analyzedEvents.length === 0) {
      return false;
    }

    const alert = new Alert();
    alert.title = "Execute Calendar Actions?";

    // Count actions by type (intent and write) — analyzedEvents already
    // includes manually marked-bear rescues and adjusted not-bear tombstones,
    // so these counts reflect the adjusted plan.
    const intentCounts = this.countMetricsActions(analyzedEvents);
    const writeCounts = this.countMetricsCalendarActions(analyzedEvents);

    let message = "Ready to execute the following calendar actions:\n\n";
    if (intentCounts.new)
      message += `🎯 Intent NEW: ${intentCounts.new} events\n`;
    if (intentCounts.merge)
      message += `🎯 Intent MERGE: ${intentCounts.merge} events\n`;
    if (intentCounts.conflict)
      message += `🎯 Intent CONFLICT: ${intentCounts.conflict} events\n`;
    if (intentCounts.new || intentCounts.merge || intentCounts.conflict)
      message += `\n`;
    if (writeCounts.create)
      message += `➕ Create ${writeCounts.create} events\n`;
    if (writeCounts.update)
      message += `🔄 Update ${writeCounts.update} events\n`;
    if (writeCounts.skip) message += `⚠️ Skip ${writeCounts.skip} events\n`;
    if (writeCounts.other)
      message += `❓ Other write actions: ${writeCounts.other}\n`;
    if (
      overrideCounts &&
      (overrideCounts.markedBear || overrideCounts.markedNotBear)
    ) {
      message += `\n🐻 Manual overrides: ${overrideCounts.markedBear || 0} marked bear, ${overrideCounts.markedNotBear || 0} marked not-bear (hidden)\n`;
    }

    alert.message = message;
    alert.addAction("Execute");
    alert.addCancelAction("Cancel");

    const response = await alert.presentAlert();

    if (response === 0) {
      // Before executing writes, attempt to persist capability by writing a temp file. If this fails, abort.
      await this.ensureRelativeStorageDirs();
      const testFilePath = this.fm.joinPath(this.runsDir, ".write-test.json");
      try {
        // Write test file directly using our FileManager
        this.fm.writeString(
          testFilePath,
          JSON.stringify({ ts: new Date().toISOString() }),
        );
        // remove temp file
        const fm = this.fm || FileManager.iCloud();
        if (fm.fileExists(testFilePath)) fm.remove(testFilePath);
      } catch (e) {
        const errorAlert = new Alert();
        errorAlert.title = "Cannot Proceed";
        errorAlert.message =
          "Failed to write to runs directory. Calendar changes will not be executed.";
        errorAlert.addAction("OK");
        await errorAlert.presentAlert();
        return 0;
      }

      // User selected Execute and write preflight works — proceed to execute
      const processedCount = await this.executeCalendarActions(
        analyzedEvents,
        config,
      );

      const successAlert = new Alert();
      successAlert.title = "Calendar Updated";
      successAlert.message = `Successfully processed ${processedCount} events.`;
      successAlert.addAction("OK");
      await successAlert.presentAlert();

      return processedCount;
    }

    return 0;
  }

  // =========================================================================
  // EXECUTE FROM SAVED RUN
  //
  // The owner's workflow: the Mac runs the scraper on a schedule (dry-run,
  // writing run JSON into the shared runs/ dir); the owner opens that run on
  // the phone (display-saved-run.js), reviews it, taps verdicts, and executes
  // the calendar writes FROM the saved run — the phone stays the only
  // calendar writer.
  //
  // THE SAFETY CORE: a saved run's calendar analysis is STALE. Execution
  // never replays the saved intents — the saved analyzedEvents are stripped
  // back to their underlying event data (SharedCore.stripCalendarAnalysisStamps)
  // and re-analyzed against the LIVE calendar through the same
  // prepareEventsForCalendar path a live run uses; only the FRESH plan is
  // executed, gated by the same filterEventsForExecution withholds (recurring
  // series, dry-run parsers, junk titles, fully-past spans). An event whose
  // fresh analysis says merge/withheld follows the fresh verdict, never the
  // saved one, and the confirmation alert shows the delta plus the run's age.
  // =========================================================================

  // The affordance: a section with one explicit button, rendered only for
  // phone saved-run displays (never for the web target — no chunkyscrape://
  // bridge there, and the Mac server flow is structurally report-only).
  buildSavedRunExecuteSectionHtml(results, options = {}) {
    if (!results || results._isDisplayingSavedRun !== true) return "";
    if (options && options.target === "web") return "";
    const analyzedCount = Array.isArray(results.analyzedEvents)
      ? results.analyzedEvents.length
      : 0;
    const ageLabel = this.escapeHtml(this.describeSavedRunAgeLabel(results));
    const runIdLabel = this.escapeHtml(
      String(results.sourceRunId || results.savedRunId || "unknown run"),
    );
    // Compact inline button (owner: "The buttons take up almost the whole
    // screen") — no full-width slab; same id and handler.
    const buttonStyle =
      "padding: 6px 14px; background: var(--primary-color); color: var(--text-inverse); border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: var(--font-sans);";
    const body =
      analyzedCount === 0
        ? `<div class="section-blurb">Saved run ${runIdLabel} is ${ageLabel} and has no analyzable events — there is nothing to execute.</div>`
        : `<div class="section-blurb">⏳ This saved run is <strong>${ageLabel}</strong>. Executing does <strong>not</strong> replay its saved plan: the ${analyzedCount} analyzed event(s) are first re-analyzed against the LIVE calendar, and you confirm the fresh write plan — with any changes since the run was saved called out — before anything is written.</div>
        <button type="button" id="saved-run-execute-btn" onclick="requestSavedRunExecute(this)" style="${buttonStyle}">▶️ Execute this run's writes…</button>`;
    return `
    <div class="section" id="saved-run-execute">
        <div class="section-header">
            <span class="section-icon">▶️</span>
            <span class="section-title">Execute This Run</span>
            ${analyzedCount > 0 ? `<span class="section-count">${analyzedCount}</span>` : ""}
        </div>
        ${body}
    </div>
    `;
  }

  // Called fire-and-forget from shouldAllowRequest (which must synchronously
  // return a bool). Only ARMS execution — nothing can dismiss a presented
  // WebView from native, so the actual run happens after the owner swipes the
  // sheet down (see the savedRunExecuteState block in presentRichResults).
  async recordSavedRunExecuteRequest(results, state, webView) {
    try {
      if (!results || results._isDisplayingSavedRun !== true) {
        console.log(
          "📱 Scriptable: ▶️ Execute-run tap ignored (not a saved-run display)",
        );
        return;
      }
      state.requested = true;
      console.log(
        "📱 Scriptable: ▶️ Saved-run execution ARMED — swipe the sheet down to run the live re-analysis and confirm the fresh write plan.",
      );
      try {
        await webView.evaluateJavaScript("markSavedRunExecuteArmed()", false);
      } catch (error) {
        /* in-page feedback is optional polish; the arm is recorded */
      }
    } catch (error) {
      console.warn(
        `📱 Scriptable: Failed to arm saved-run execution: ${error.message}`,
      );
    }
  }

  // Staleness guard label ("3 days old"): prefers the run's saved ISO
  // timestamp (threaded through by display-saved-run.js), falls back to the
  // runId's encoded local time.
  describeSavedRunAgeLabel(results) {
    return SharedCore.formatRunAgeLabel(
      results && results._savedRunTimestamp,
      (results && (results.sourceRunId || results.savedRunId)) || "",
    );
  }

  // One OK-only alert + a log line. Every degrade path (zero events, missing
  // calendar, dry-run preview, nothing executable) reports through here —
  // clear messaging, never a throw.
  // A local notification: delivered without waiting for a tap, so it
  // survives whatever the script does (or fails to do) afterwards. Best
  // effort — an environment without the Notification API just logs.
  async postSavedRunExecutionNotification(title, message) {
    console.log(
      `📱 Scriptable: 🔔 Saved-run execution notification — ${title}: ${String(message).replace(/\n+/g, " ")}`,
    );
    try {
      if (typeof Notification === "undefined") return false;
      const notification = new Notification();
      notification.title = String(title);
      notification.body = String(message);
      notification.threadIdentifier = "chunky-dad-review-execute";
      await notification.schedule();
      return true;
    } catch (error) {
      console.log(`📱 Scriptable: Notification not delivered: ${error.message}`);
      return false;
    }
  }

  async presentSavedRunExecutionNotice(title, message) {
    console.log(
      `📱 Scriptable: ▶️ Saved-run execution notice — ${title}: ${String(message).replace(/\n+/g, " ")}`,
    );
    try {
      const alert = new Alert();
      alert.title = title;
      alert.message = String(message);
      alert.addAction("OK");
      await alert.presentAlert();
    } catch (error) {
      /* the log line above is the durable record; the alert is best-effort */
    }
  }

  // The confirmation surface: run age + saved-vs-fresh deltas + the FRESH
  // write plan's counts. Returns true only on an explicit "Execute" tap.
  async presentSavedRunExecutionConfirm(freshExecutable, extras = {}) {
    const alert = new Alert();
    alert.title = "Execute Saved Run?";
    const headerLines = Array.isArray(extras.headerLines)
      ? extras.headerLines
      : [];
    const intentCounts = this.countMetricsActions(freshExecutable);
    const writeCounts = this.countMetricsCalendarActions(freshExecutable);
    let message = "";
    headerLines.forEach((line) => {
      message += `${line}\n`;
    });
    message += "\nFresh write plan (live calendar, analyzed just now):\n";
    if (intentCounts.new) message += `🎯 Intent NEW: ${intentCounts.new}\n`;
    if (intentCounts.merge)
      message += `🎯 Intent MERGE: ${intentCounts.merge}\n`;
    if (intentCounts.conflict)
      message += `🎯 Intent CONFLICT: ${intentCounts.conflict}\n`;
    if (writeCounts.create) message += `➕ Create ${writeCounts.create}\n`;
    if (writeCounts.update) message += `🔄 Update ${writeCounts.update}\n`;
    if (writeCounts.skip) message += `⏭️ Skip ${writeCounts.skip}\n`;
    alert.message = message;
    alert.addAction("Execute fresh plan");
    alert.addCancelAction("Cancel");
    const response = await alert.presentAlert();
    return response === 0;
  }

  // Same write-capability preflight the live execution prompt performs: if
  // the runs dir cannot take a test write, the audit trail could not record
  // the execution, so nothing is executed.
  async preflightSavedRunWriteAccess() {
    try {
      await this.ensureRelativeStorageDirs();
      const testFilePath = this.fm.joinPath(this.runsDir, ".write-test.json");
      this.fm.writeString(
        testFilePath,
        JSON.stringify({ ts: new Date().toISOString() }),
      );
      if (
        typeof this.fm.remove === "function" &&
        this.fm.fileExists(testFilePath)
      ) {
        this.fm.remove(testFilePath);
      }
      return true;
    } catch (error) {
      await this.presentSavedRunExecutionNotice(
        "Cannot Proceed",
        "Failed to write to the runs directory, so the execution could not be recorded on the run file. Calendar changes were not executed.",
      );
      return false;
    }
  }

  // The execute-from-saved-run flow. Returns the number of processed events
  // (0 for every degrade/cancel path). Never throws.
  async executeSavedRunWrites(results) {
    try {
      const savedEvents = Array.isArray(results && results.analyzedEvents)
        ? results.analyzedEvents
        : [];
      const ageLabel = this.describeSavedRunAgeLabel(results);
      console.log(
        `📱 Scriptable: ▶️ Saved-run execution starting — run is ${ageLabel}, ${savedEvents.length} saved analyzed event(s). Saved intents are NEVER written; a fresh live-calendar analysis decides everything below.`,
      );
      if (savedEvents.length === 0) {
        await this.presentSavedRunExecutionNotice(
          "Nothing to Execute",
          `This saved run (${ageLabel}) has no analyzable events, so there is nothing to write.`,
        );
        return 0;
      }
      const core = this.getIdentityCore();
      if (!core || typeof core.prepareEventsForCalendar !== "function") {
        await this.presentSavedRunExecutionNotice(
          "Cannot Execute",
          "Shared core failed to initialize for the live calendar analysis. Nothing was written.",
        );
        return 0;
      }

      // MANDATORY RE-ANALYSIS. Strip every analysis-time stamp so the fresh
      // pass starts from the underlying event data, and tag each event with
      // its saved index so the delta report can pair saved and fresh rows
      // even when the fresh pass drops one.
      const toAnalyze = savedEvents.map((event, index) => ({
        ...SharedCore.stripCalendarAnalysisStamps(event),
        _savedRunSourceIndex: index,
      }));
      const globalConfig =
        (results && results.config && results.config.config) || {};
      let freshAnalyzed;
      try {
        freshAnalyzed = await core.prepareEventsForCalendar(
          toAnalyze,
          this,
          globalConfig,
        );
      } catch (error) {
        // Missing/unreachable calendar lands here: degrade with clear
        // messaging, never a throw, and never a write from stale intents.
        await this.presentSavedRunExecutionNotice(
          "Live Analysis Failed",
          `Could not re-analyze this run against the live calendar (${error.message}). Nothing was written.`,
        );
        return 0;
      }
      if (!Array.isArray(freshAnalyzed)) freshAnalyzed = [];

      const diff = SharedCore.diffSavedVsFreshExecutionPlan(
        savedEvents,
        freshAnalyzed,
      );
      // The fresh plan passes the SAME execution gate a live run uses:
      // dry-run parsers, recurring series, junk titles and fully-past spans
      // stay withheld no matter what the saved JSON claimed.
      const freshExecutable =
        SharedCore.filterEventsForExecution(freshAnalyzed);
      diff.changed.forEach((delta) => {
        console.log(
          `📱 Scriptable: 🔁 Saved-run delta — "${delta.title}": saved run said ${delta.savedLabel}, live analysis now says ${delta.freshLabel}`,
        );
      });
      console.log(
        `📱 Scriptable: 🔁 Saved-run re-analysis complete — ${freshAnalyzed.length} analyzed, ${freshExecutable.length} executable, ${diff.changed.length} changed vs the saved plan.`,
      );
      const deltaLines = diff.changed
        .slice(0, 8)
        .map(
          (delta) =>
            `🔁 "${delta.title}": saved ${delta.savedLabel} → now ${delta.freshLabel}`,
        );
      if (diff.changed.length > 8) {
        deltaLines.push(
          `🔁 …and ${diff.changed.length - 8} more change(s) — see the run log`,
        );
      }
      const headerLines = [
        `⏳ This run is ${ageLabel}.`,
        `🔍 Live re-analysis: ${freshAnalyzed.length} analyzed, ${freshExecutable.length} executable, ${diff.changed.length} changed since the run was saved.`,
        ...deltaLines,
      ];

      // dryRun semantics: the LOADED config's global dryRun previews exactly
      // like a live run — plan shown, nothing written. (The Mac-side run-once
      // dryRun forcing is a separate, untouched mechanism.)
      if (globalConfig && globalConfig.dryRun) {
        console.log(
          "📱 Scriptable: ▶️ Saved-run execution is a DRY RUN preview (loaded config says dryRun) — nothing will be written.",
        );
        await this.presentSavedRunExecutionNotice(
          "Dry Run Preview",
          `${headerLines.join("\n")}\n\nThis run's config says dryRun — nothing was written.`,
        );
        return 0;
      }
      if (freshExecutable.length === 0) {
        await this.presentSavedRunExecutionNotice(
          "Nothing Executable",
          `${headerLines.join("\n")}\n\nAfter the live re-analysis, no events are eligible for calendar writes (withheld, dry-run parser, or dropped).`,
        );
        return 0;
      }

      const confirmed = await this.presentSavedRunExecutionConfirm(
        freshExecutable,
        { ageLabel, headerLines },
      );
      if (!confirmed) {
        console.log(
          "📱 Scriptable: ▶️ Saved-run execution cancelled at confirmation — nothing was written.",
        );
        return 0;
      }
      if (!(await this.preflightSavedRunWriteAccess())) return 0;

      const processedCount = await this.executeCalendarActions(
        freshExecutable,
        results.config,
      );
      results.calendarEvents = processedCount;
      const failureCount = this.recordCalendarWriteFailures(results);

      // Audit trail back onto the SAME run file: what executed, when, and how
      // the fresh plan differed from the saved one. analyzedEvents become the
      // fresh plan — the file now reflects what was actually executed.
      results.analyzedEvents = freshAnalyzed;
      if (!Array.isArray(results.savedRunExecutions)) {
        results.savedRunExecutions = [];
      }
      results.savedRunExecutions.push({
        executedAt: new Date().toISOString(),
        runAgeAtExecution: ageLabel,
        analyzed: freshAnalyzed.length,
        executable: freshExecutable.length,
        processed: processedCount,
        failed: failureCount,
        actionCounts: this.lastExecutionActionCounts || null,
        deltas: diff.changed.map(
          (delta) =>
            `${delta.title}: saved ${delta.savedLabel} → executed-as ${delta.freshLabel}`,
        ),
      });
      await this.persistExecutedSavedRunSnapshot(results);
      await this.presentSavedRunExecutionNotice(
        "Calendar Updated",
        `Processed ${processedCount} event(s) from the fresh plan${failureCount > 0 ? ` — ${failureCount} write(s) FAILED (recorded on the run file)` : ""}.`,
      );
      return processedCount;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Saved-run execution failed: ${error.message}`,
      );
      try {
        await this.presentSavedRunExecutionNotice(
          "Saved-Run Execution Failed",
          `${error.message}\n\nSome writes may have completed; the run log has details.`,
        );
      } catch (noticeError) {
        /* already logged above */
      }
      return 0;
    }
  }

  // Rewrite the SAME run file with the execution outcome. persistRunSnapshot
  // stays saved-run-guarded (a redisplay must never fork a run into a new
  // id); this path is the one deliberate exception, and it reuses the loaded
  // run's id + timestamp so the write lands on the file it came from.
  async persistExecutedSavedRunSnapshot(results) {
    const runId =
      (results &&
        typeof results.savedRunId === "string" &&
        results.savedRunId) ||
      (results &&
        typeof results.sourceRunId === "string" &&
        results.sourceRunId) ||
      "";
    if (!runId) {
      console.log(
        "📱 Scriptable: ⚠️ Executed saved run carries no run id — the execution outcome could not be written back to a run file.",
      );
      return null;
    }
    try {
      results.savedRunId = runId;
      await this.ensureRelativeStorageDirs();
      const savedId = await this.saveRun(results, {
        runId,
        timestamp: results._savedRunTimestamp || null,
        preUi: false,
      });
      if (savedId) {
        console.log(
          `📱 Scriptable: 🧾 Saved-run file updated with the execution outcome (${savedId}.json) — the audit trail shows what was executed and when.`,
        );
      }
      return savedId || null;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Failed to update the saved-run file after execution: ${error.message}`,
      );
      return null;
    }
  }

  // Post-run housekeeping shared by displayResults (live runs) and
  // executeReviewedSavedRun: the run log, the metrics record + summary, and
  // the persistent-cache prunes. Each part fails soft and independently, as
  // before. options.logRunId writes the log under another id (see
  // appendLogSummary); options.pruneRuns also prunes old run files.
  async runPostRunHousekeeping(results, retentionDays = 30, options = {}) {
    try {
      await this.ensureRelativeStorageDirs();
      await this.appendLogSummary(
        results,
        options.logRunId ? { runIdOverride: options.logRunId } : {},
      );
      await this.cleanupOldFiles("chunky-dad-scraper/logs", {
        maxAgeDays: retentionDays,
        keep: (name) => {
          const lower = name.toLowerCase();
          return lower.includes("performance") || lower.endsWith(".csv");
        },
      });
    } catch (logErr) {
      console.log(`📱 Scriptable: Log write/cleanup failed: ${logErr.message}`);
    }

    if (options.pruneRuns) {
      try {
        await this.cleanupOldFiles("chunky-dad-scraper/runs", {
          maxAgeDays: retentionDays,
          keep: (name) => !name.endsWith(".json"),
        });
      } catch (runsErr) {
        console.log(`📱 Scriptable: Run cleanup failed: ${runsErr.message}`);
      }
    }

    // Append metrics record and update summary
    try {
      await this.ensureRelativeStorageDirs();
      const metricsRecord = this.buildMetricsRecord(results);
      if (metricsRecord) {
        await this.appendMetricsRecord(metricsRecord, retentionDays);
        await this.updateMetricsSummary(metricsRecord);
        await this.appendSourceLedger(results, metricsRecord.run_id);
      } else {
        console.log("📱 Scriptable: Skipping metrics write (missing runId)");
      }
    } catch (metricsErr) {
      console.log(`📱 Scriptable: Metrics write failed: ${metricsErr.message}`);
    }

    // Prune persistent caches. Pages past their TTL are dead weight
    // already (readCachedPage ignores them), so they only get a 1-day
    // grace. OCR/classification entries are retained by LAST USE: cache
    // hits rewrite ("touch") the entry at most every 7 days (see
    // AiWebParser.touchCacheEntryOnHit), so a file's mtime tracks its
    // last use to within that window — pruning works from mtime alone,
    // no payload reads, with the touch interval added as grace.
    try {
      const pageTtlDays = this.getPageCacheConfig().ttlDays;
      const prunedPages = await this.cleanupOldFiles(
        "chunky-dad-scraper/storage/pages",
        { maxAgeDays: pageTtlDays + 1, recurse: true },
      );
      if (prunedPages > 0) {
        console.log(
          `📱 Scriptable: Pruned ${prunedPages} expired page cache file(s) (ttl ${pageTtlDays}d)`,
        );
      }
      // Answers to lookups (a geocoder's answer about an address) are kept
      // while they are used: a read marks the file, so only an answer
      // nothing has read for the whole life is pruned.
      const answerTtlDays =
        typeof SharedCore !== "undefined" &&
        Number(SharedCore.LOOKUP_ANSWER_TTL_DAYS) > 0
          ? Number(SharedCore.LOOKUP_ANSWER_TTL_DAYS)
          : 365;
      const prunedAnswers = await this.cleanupOldFiles(
        "chunky-dad-scraper/storage/answers",
        { maxAgeDays: answerTtlDays + 1, recurse: true },
      );
      if (prunedAnswers > 0) {
        console.log(
          `📱 Scriptable: Pruned ${prunedAnswers} lookup answer(s) nothing has used for ${answerTtlDays}d`,
        );
      }
      const ocrRetentionDays = this.getOcrCacheRetentionDays();
      const unusedCutoffDays = ocrRetentionDays + 7;
      const prunedOcr = await this.cleanupOldFiles(
        "chunky-dad-scraper/storage/ocr",
        { maxAgeDays: unusedCutoffDays, recurse: true },
      );
      if (prunedOcr > 0) {
        console.log(
          `📱 Scriptable: Pruned ${prunedOcr} OCR cache entries unused for ${ocrRetentionDays}d`,
        );
      }
      const prunedClassification = await this.cleanupOldFiles(
        "chunky-dad-scraper/storage/classification",
        { maxAgeDays: unusedCutoffDays, recurse: true },
      );
      if (prunedClassification > 0) {
        console.log(
          `📱 Scriptable: Pruned ${prunedClassification} classification cache entries unused for ${ocrRetentionDays}d`,
        );
      }
      const prunedAiResponses = await this.cleanupOldFiles(
        "chunky-dad-scraper/storage/ai-responses",
        { maxAgeDays: unusedCutoffDays, recurse: true },
      );
      if (prunedAiResponses > 0) {
        console.log(
          `📱 Scriptable: Pruned ${prunedAiResponses} AI response cache entries unused for ${ocrRetentionDays}d`,
        );
      }
    } catch (pruneErr) {
      console.log(`📱 Scriptable: Cache prune failed: ${pruneErr.message}`);
    }
  }

  // ---------------------------------------------------------------------
  // EXECUTE A REVIEWED SAVED RUN — the swipe-deck path. Launched by
  // display-saved-run.js from a scriptable:///run?…&reviewExecute=1 link
  // the Mac server builds. No WebView: the owner already reviewed every
  // card on the Mac. The saved run is re-analyzed against the LIVE calendar
  // (never the saved intents — same doctrine as executeSavedRunWrites),
  // SharedCore.applyOwnerDecisions writes what his swipes approved plus the
  // notes-only housekeeping merges, withholds the rest, and the run leaves
  // the same metadata a normal execute leaves: the run file (with an
  // executions[] entry), a log, a metrics record, the cache prunes. One
  // Alert with the counts at the end.
  //
  // dryRun: Mac-born runs carry config.config.dryRun === true (run-once
  // forces it — the Mac itself never writes). This path is the one
  // sanctioned writer of those runs; the owner's explicit approvals are the
  // safety, so the flag is cleared HERE, for this execution only, and the
  // override is logged. Returns the counts; never throws.
  // ---------------------------------------------------------------------
  // ── Approved removals ("gone from its source") ────────────────────────
  // The ONE place the scraper removes a calendar event, and only on the
  // owner's approval of a gone card (tools/review-queue.js kind 'gone').
  // Positive verification before every remove: the live record is found
  // by the card's identifier or uid in a window around its night, carries
  // the same title and the same night, and is not recurring. Anything
  // else is withheld with its reason — a card is never a licence to
  // remove whatever sits at that slot now.
  async applyGoneDeletions(results, approved, ledger) {
    const out = { attempted: 0, deleted: 0, withheld: 0, failed: 0, alreadyDone: 0, cities: [], rows: [], notes: [] };
    const list = Array.isArray(approved) ? approved : [];
    if (list.length === 0) return out;
    if (typeof CalendarEvent === "undefined" || typeof Calendar === "undefined") {
      out.notes.push("no calendar API in this environment");
      console.log("📱 Scriptable: 🗑️ Approved removals skipped — no calendar API in this environment");
      return out;
    }
    const entries = ledger && ledger.entries && typeof ledger.entries === "object" ? ledger.entries : {};
    const foldTitle = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    for (const { candidate, decision } of list) {
      const title = String(candidate.title || "");
      const written = entries[candidate.key];
      if (written && String(written.executedAt || "") >= String((decision && decision.stampedAt) || "")) {
        out.alreadyDone++;
        continue;
      }
      out.attempted++;
      try {
        const calendarName = this.getCalendarName(candidate.city);
        const calendar = await this.getOrCreateCalendar(calendarName);
        const startMs = SharedCore.toEpochMillis(candidate.startDate);
        if (startMs === null) throw new Error("the card has no start");
        const endMsRaw = SharedCore.toEpochMillis(candidate.endDate);
        const endMs = endMsRaw === null ? startMs : Math.max(startMs, endMsRaw);
        const dayMs = 24 * 60 * 60 * 1000;
        const live = await CalendarEvent.between(new Date(startMs - 1.5 * dayMs), new Date(endMs + 1.5 * dayMs), [calendar]);
        const uid = String(candidate.uid || "");
        const identifier = String(candidate.identifier || "");
        const matches = (Array.isArray(live) ? live : []).filter((record) => {
          const id = String((record && record.identifier) || "");
          if (!id) return false;
          if (identifier && id === identifier) return true;
          return Boolean(uid) && this.parseScriptableIdentifier(id).uid === uid;
        });
        if (matches.length !== 1) {
          out.withheld++;
          const why = matches.length === 0 ? "no saved event with that identifier around that night any more" : `${matches.length} records share that identifier (a series)`;
          out.notes.push(`"${title}": ${why}`);
          console.log(`📱 Scriptable: ⏸️ Removal withheld for "${title}" (${candidate.city}) — ${why}`);
          continue;
        }
        const target = matches[0];
        const sameTitle = foldTitle(target.title) === foldTitle(title);
        const liveStart = SharedCore.toEpochMillis(target.startDate);
        const sameNight = liveStart !== null && Math.abs(liveStart - startMs) <= dayMs;
        const recurring = Array.isArray(target.recurrenceRules) && target.recurrenceRules.length > 0;
        // A calendar twin card removes the EXTRA copy of a night; the copy it
        // keeps must still be on the calendar, or the night would vanish.
        const twin = candidate.reason === "twin" && candidate.twinOf && typeof candidate.twinOf === "object" ? candidate.twinOf : null;
        if (twin) {
          const twinUid = String(twin.uid || "");
          const twinIdentifier = String(twin.identifier || "");
          const keptStillThere = (Array.isArray(live) ? live : []).some((record) => {
            const id = String((record && record.identifier) || "");
            return Boolean(id) && (id === twinIdentifier || (Boolean(twinUid) && this.parseScriptableIdentifier(id).uid === twinUid));
          });
          if (!keptStillThere) {
            out.withheld++;
            const why = `its twin "${twin.title || ""}" is no longer on the calendar — removing this copy would lose the night`;
            out.notes.push(`"${title}": ${why}`);
            console.log(`📱 Scriptable: ⏸️ Removal withheld for "${title}" (${candidate.city}) — ${why}`);
            continue;
          }
        }
        if (!sameTitle || !sameNight || recurring) {
          out.withheld++;
          const why = recurring ? "the saved record is a recurring event" : !sameTitle ? `the saved record is now titled "${target.title}"` : "the saved record moved to another night";
          out.notes.push(`"${title}": ${why}`);
          console.log(`📱 Scriptable: ⏸️ Removal withheld for "${title}" (${candidate.city}) — ${why}; the card no longer describes it`);
          continue;
        }
        target.remove();
        out.deleted++;
        out.rows.push({ key: candidate.key, action: "deleted", title });
        if (!out.cities.includes(candidate.city)) out.cities.push(candidate.city);
        console.log(`📱 Scriptable: 🗑️ Removed "${title}" (${candidate.city}, ${String(candidate.startDate || "").slice(0, 10)}) — ${candidate.reason === "manual" ? `a manual card (${candidate.why || "no reason given"})` : twin ? `the extra copy of "${twin.title || ""}" (calendar twin)` : `gone from ${candidate.host || candidate.source || "its source"}`}, approved on the deck`);

      } catch (error) {
        out.failed++;
        out.notes.push(`"${title}": ${error.message}`);
        console.log(`📱 Scriptable: ✗ Removal failed for "${title}" (${candidate.city}): ${error.message}`);
      }
    }
    if (out.rows.length > 0) {
      await this.recordWrittenLedger(ledger, out.rows, new Date().toISOString(), results.savedRunId || results.sourceRunId || null);
    }
    return out;
  }

  // MANUAL EDIT cards approved on the deck: the card names the saved event
  // (identifier/uid, city, night) and a before→after per field (title,
  // startDate, endDate, location, url, notes). The phone re-finds the record
  // the way applyGoneDeletions does (one record by identifier around that
  // night, not recurring), checks every "before" still holds — a title that
  // changed, an end that moved, a note someone edited — and only then writes
  // the "after". A mismatch is a withheld edit with its reason, never a best
  // guess. Ledger action `edited` under the card's key.
  async applyManualEdits(results, approved, ledger) {
    const out = { attempted: 0, edited: 0, withheld: 0, failed: 0, alreadyDone: 0, cities: [], rows: [], notes: [] };
    const list = Array.isArray(approved) ? approved : [];
    if (list.length === 0) return out;
    if (typeof CalendarEvent === "undefined" || typeof Calendar === "undefined") {
      out.notes.push("no calendar API in this environment");
      console.log("📱 Scriptable: ✏️ Approved edits skipped — no calendar API in this environment");
      return out;
    }
    const entries = ledger && ledger.entries && typeof ledger.entries === "object" ? ledger.entries : {};
    const foldText = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const same = (field, live, before) => {
      if (field === "startDate" || field === "endDate") {
        const liveMs = SharedCore.toEpochMillis(live);
        const beforeMs = before ? SharedCore.toEpochMillis(before) : null;
        if (!before) return liveMs === null;
        return liveMs !== null && beforeMs !== null && Math.abs(liveMs - beforeMs) <= 60 * 1000;
      }
      return foldText(live) === foldText(before);
    };
    for (const { card, decision } of list) {
      const title = String(card.title || "");
      const written = entries[card.key];
      if (written && String(written.executedAt || "") >= String((decision && decision.stampedAt) || "")) {
        out.alreadyDone++;
        continue;
      }
      out.attempted++;
      try {
        const changes = card.changes && typeof card.changes === "object" ? card.changes : {};
        const fields = Object.keys(changes).filter((field) => ["title", "startDate", "endDate", "location", "url", "notes"].includes(field));
        if (fields.length === 0) throw new Error("the card carries no change");
        const calendarName = this.getCalendarName(card.city);
        const calendar = await this.getOrCreateCalendar(calendarName);
        const startMs = SharedCore.toEpochMillis(card.startDate);
        if (startMs === null) throw new Error("the card has no start");
        const endMsRaw = SharedCore.toEpochMillis(card.endDate);
        const endMs = endMsRaw === null ? startMs : Math.max(startMs, endMsRaw);
        const dayMs = 24 * 60 * 60 * 1000;
        const live = await CalendarEvent.between(new Date(startMs - 1.5 * dayMs), new Date(endMs + 1.5 * dayMs), [calendar]);
        const uid = String(card.uid || "");
        const identifier = String(card.identifier || "");
        const matches = (Array.isArray(live) ? live : []).filter((record) => {
          const id = String((record && record.identifier) || "");
          if (!id) return false;
          if (identifier && id === identifier) return true;
          return Boolean(uid) && this.parseScriptableIdentifier(id).uid === uid;
        });
        if (matches.length !== 1) {
          out.withheld++;
          const why = matches.length === 0 ? "no saved event with that identifier around that night any more" : `${matches.length} records share that identifier (a series)`;
          out.notes.push(`"${title}": ${why}`);
          console.log(`📱 Scriptable: ⏸️ Edit withheld for "${title}" (${card.city}) — ${why}`);
          continue;
        }
        const target = matches[0];
        const recurring = Array.isArray(target.recurrenceRules) && target.recurrenceRules.length > 0;
        if (recurring) {
          out.withheld++;
          out.notes.push(`"${title}": the saved record is a recurring event`);
          console.log(`📱 Scriptable: ⏸️ Edit withheld for "${title}" (${card.city}) — the saved record is a recurring event`);
          continue;
        }
        const stale = fields.find((field) => !same(field, target[field], changes[field].from));
        if (stale) {
          out.withheld++;
          const why = `its ${stale} is now "${target[stale] instanceof Date ? target[stale].toISOString() : String(target[stale] || "")}", not what the card expected`;
          out.notes.push(`"${title}": ${why}`);
          console.log(`📱 Scriptable: ⏸️ Edit withheld for "${title}" (${card.city}) — ${why}; the card no longer describes it`);
          continue;
        }
        for (const field of fields) {
          const to = changes[field].to;
          if (field === "startDate" || field === "endDate") {
            const ms = SharedCore.toEpochMillis(to);
            if (ms === null) throw new Error(`"${to}" is not a date for ${field}`);
            target[field] = new Date(ms);
          } else {
            target[field] = String(to || "");
          }
        }
        await target.save();
        out.edited++;
        out.rows.push({ key: card.key, action: "edited", title });
        if (!out.cities.includes(card.city)) out.cities.push(card.city);
        console.log(`📱 Scriptable: ✏️ Edited "${title}" (${card.city}, ${String(card.startDate || "").slice(0, 10)}) — ${fields.map((field) => `${field}: ${changes[field].from || "∅"} → ${changes[field].to || "∅"}`).join("; ")}, a manual card approved on the deck`);
      } catch (error) {
        out.failed++;
        out.notes.push(`"${title}": ${error.message}`);
        console.log(`📱 Scriptable: ✗ Edit failed for "${title}" (${card.city}): ${error.message}`);
      }
    }
    if (out.rows.length > 0) {
      await this.recordWrittenLedger(ledger, out.rows, new Date().toISOString(), results.savedRunId || results.sourceRunId || null);
    }
    return out;
  }

  // NO SILENT DROPS. Every approval in the store is accounted for at each
  // execute: acted on now, carried out by an earlier execute (the ledger),
  // refused by the phone's own checks (the "withheld" lines above), or
  // SKIPPED — an approval this execute could do nothing with, one line each
  // with its reason: a gone card whose key the executed run does not list
  // among its candidates (approved on another run's deck), a manual card
  // with no card in its decision, a calendar write no row of this run
  // answers to. Until 2026-12-10 those fell through without a word. The
  // tally goes on the run file's execution record (the deck reads it:
  // tools/review-queue.js buildDeck) and in the note to the Mac. Reads only;
  // nothing here writes or removes anything.
  reportOwnerDecisionOutcomes({ store, reviewStore, ledger, results, goneCandidates, deletions, edits, matchedKeys, source }) {
    const report = { inStore: 0, newest: "", source: source === "mac" ? "mac" : "icloud", actedOn: 0, alreadyDone: 0, older: 0, skipped: [], notDone: [] };
    try {
      const all = Array.isArray(store) ? store : [];
      const stamp = ScriptableAdapter.describeOwnerDecisionStore(all);
      report.inStore = stamp.count;
      report.newest = stamp.newest;
      const entries = ledger && ledger.entries && typeof ledger.entries === "object" ? ledger.entries : {};
      const runId = (results && (results.savedRunId || results.sourceRunId)) || "this run";
      const now = Date.now();
      const doneSince = (decision) => {
        const written = entries[decision.key];
        return Boolean(written && String(written.executedAt || "") >= String(decision.stampedAt || ""));
      };
      const doneNow = new Set(
        [...((deletions && deletions.rows) || []), ...((edits && edits.rows) || [])].map((row) => row && row.key).filter(Boolean),
      );
      const notes = deletions && Array.isArray(deletions.notes) ? deletions.notes : [];
      const titleOf = (decision) => String((decision.snapshot && (decision.snapshot.title || decision.snapshot.name)) || decision.title || decision.key);
      const nightOf = (decision) => String((decision.snapshot && decision.snapshot.startDate) || "").slice(0, 10);
      const row = (decision, why) => ({ key: decision.key, kind: decision.kind || "new", title: titleOf(decision), why });
      const skip = (decision, why) => {
        report.skipped.push(row(decision, why));
        const night = nightOf(decision);
        console.log(`📱 Scriptable: 🕳️ Approved but not acted on — "${titleOf(decision)}" (${decision.kind || "new"}${night ? `, ${night}` : ""}): ${why}`);
      };
      const settle = (decision) => {
        if (doneNow.has(decision.key)) report.actedOn++;
        else if (doneSince(decision)) report.alreadyDone++;
        else return false;
        return true;
      };
      const refused = (decision) => {
        const prefix = `"${titleOf(decision)}": `;
        const note = notes.find((entry) => typeof entry === "string" && entry.startsWith(prefix));
        report.actedOn++;
        report.notDone.push(row(decision, note ? note.slice(prefix.length) : notes.includes("no calendar API in this environment") ? "no calendar API in this environment" : "the phone did not carry it out"));
      };
      const candidateKeys = new Set((Array.isArray(goneCandidates) ? goneCandidates : []).map((candidate) => candidate && candidate.key).filter(Boolean));
      const phoneKinds = new Set(["new", "merge", "override", "series"]);
      for (const decision of all) {
        if (!decision || decision.verdict !== "approve" || typeof decision.key !== "string") continue;
        if (decision.kind === "gone") {
          if (settle(decision)) continue;
          if (candidateKeys.has(decision.key)) refused(decision);
          else skip(decision, `run ${runId} does not list it among its gone-from-source candidates — the card was approved on another run's deck, and a removal is only checked against the run that proposed it`);
        } else if (decision.kind === "manual") {
          const card = decision.snapshot && typeof decision.snapshot === "object" ? decision.snapshot : null;
          if (!card) skip(decision, "the decision carries no card, so there is nothing to act on");
          else if (card.action === "remove" || card.action === "edit") {
            if (!settle(decision)) refused(decision);
          }
        }
      }
      for (const decision of Array.isArray(reviewStore) ? reviewStore : all) {
        if (!decision || decision.verdict !== "approve" || typeof decision.key !== "string") continue;
        if (!phoneKinds.has(decision.kind || "new")) continue;
        if (matchedKeys && matchedKeys.has(decision.key)) { report.actedOn++; continue; }
        if (doneSince(decision)) { report.alreadyDone++; continue; }
        const snapshot = decision.snapshot && typeof decision.snapshot === "object" ? decision.snapshot : {};
        const lastMs = SharedCore.toEpochMillis(snapshot.endDate || snapshot.startDate);
        // A night already past, or a decision that names none: nothing an
        // execute could still do — counted, not listed.
        if (lastMs === null || lastMs < now) { report.older++; continue; }
        skip(decision, `run ${runId} has no row for it — approved on another run's deck and never written; execute a run that lists it`);
      }
      // The run file and the note stay small.
      report.skipped = report.skipped.slice(0, 200);
      report.notDone = report.notDone.slice(0, 200);
      console.log(
        `📱 Scriptable: 🧾 Owner decisions — ${report.inStore} in the store (${report.source === "mac" ? "the Mac's copy" : "the phone's iCloud copy"}${report.newest ? `, newest ${report.newest}` : ""}): ${report.actedOn} approval(s) acted on${report.notDone.length > 0 ? ` (${report.notDone.length} of them refused by the phone's checks)` : ""}, ${report.alreadyDone} carried out by an earlier execute, ${report.skipped.length} skipped${report.older > 0 ? `; ${report.older} older approval(s) with no row in this run and a night already past are not listed` : ""}. Everything else in the store is a rejection, a bar or an answer the phone does not execute.`,
      );
    } catch (error) {
      console.log(`📱 Scriptable: 🧾 Owner decision tally failed (${error.message}) — the execute carries on`);
    }
    return report;
  }

  describeGoneDeletionLines(deletions) {
    const d = deletions && typeof deletions === "object" ? deletions : {};
    return [
      d.deleted > 0 ? `🗑️ Removed ${d.deleted} (gone from their source, an extra copy of a night, or a manual card — approved on the deck)` : "",
      d.edited > 0 ? `✏️ Edited ${d.edited} (manual cards approved on the deck)` : "",
      d.withheld > 0 ? `⏸️ ${d.withheld} removal(s) withheld — the saved event no longer matches the card` : "",
      d.editWithheld > 0 ? `⏸️ ${d.editWithheld} edit(s) withheld — the saved event no longer matches the card` : "",
      d.editFailed > 0 ? `⚠️ ${d.editFailed} edit(s) FAILED` : "",
      d.failed > 0 ? `⚠️ ${d.failed} removal(s) FAILED` : "",
      d.alreadyDone > 0 ? `✅ ${d.alreadyDone} removed by an earlier execution` : "",
    ].filter(Boolean);
  }

  // An execute that did removals and nothing else still leaves the full
  // trail: executions[] on the run file, the log, the metrics, and a
  // snapshot of the calendars it changed.
  async settleGoneOnlyExecution(results, deletions, options = {}) {
    if (!Array.isArray(results.savedRunExecutions)) results.savedRunExecutions = [];
    results.savedRunExecutions.push({
      executedAt: new Date().toISOString(),
      via: "owner-review",
      runAgeAtExecution: options.ageLabel || "",
      analyzed: 0,
      executable: 0,
      processed: 0,
      failed: deletions.failed || 0,
      deleted: deletions.deleted || 0,
      deleteWithheld: deletions.withheld || 0,
      deleteFailed: deletions.failed || 0,
      actionCounts: { create: 0, update: 0, skip: 0, failed: deletions.failed || 0, processed: 0, analyzed: 0, delete: deletions.deleted || 0 },
      ownerReview: null,
      ...(deletions.decisionReport ? { decisions: deletions.decisionReport } : {}),
    });
    results.runContext = { ...(results.runContext || {}), type: "manual", trigger: "owner-review" };
    const lines = this.describeGoneDeletionLines(deletions).join("\n") || "Nothing removed.";
    await this.persistExecutedSavedRunSnapshot(results);
    await this.runPostRunHousekeeping(results, 30, { logRunId: options.logRunId, pruneRuns: true });
    if (options.quiet) return;
    await this.postSavedRunExecutionNotification("Calendar Updated", lines);
    if (Array.isArray(deletions.cities) && deletions.cities.length > 0) await this.writeCalendarSnapshots(deletions.cities);
    await this.presentSavedRunExecutionNotice("Calendar Updated", lines);
  }

  async executeReviewedSavedRun(results, decisions, options = {}) {
    const executeStartedAt = Date.now();
    const summary = {
      approved: 0,
      rejected: 0,
      awaiting: 0,
      housekeeping: 0,
      withheld: 0,
      skipped: 0,
      executable: 0,
      processed: 0,
      failed: 0,
      created: 0,
      updated: 0,
      wrote: false,
      alreadyWritten: 0,
    };
    try {
      const savedEvents = Array.isArray(results && results.analyzedEvents)
        ? results.analyzedEvents
        : [];
      const store = Array.isArray(decisions) ? decisions : [];
      // Which copy of the store this execute runs on (the caller says:
      // loadOwnerDecisionsForExecute), for the log, the run file and the
      // note the deck shows.
      const decisionSource = options && options.decisionSource && typeof options.decisionSource === "object" && options.decisionSource.source === "mac" ? "mac" : "icloud";
      summary.decisions = { inStore: store.length, source: decisionSource, actedOn: 0, alreadyDone: 0, refused: 0, skipped: 0 };
      const ageLabel = this.describeSavedRunAgeLabel(results);
      // "Gone from its source" cards the owner approved for removal: the
      // run's candidates (SharedCore.buildGoneFromSourceCandidates) that
      // carry an approve decision of kind 'gone'. Exact key only.
      const goneCandidates = results && results.goneFromSource && Array.isArray(results.goneFromSource.candidates)
        ? results.goneFromSource.candidates
        : [];
      const goneApprovalByKey = new Map(
        store
          .filter((decision) => decision && decision.verdict === "approve" && decision.kind === "gone" && typeof decision.key === "string")
          .map((decision) => [decision.key, decision]),
      );
      const goneApproved = goneCandidates
        .filter((candidate) => candidate && typeof candidate === "object" && goneApprovalByKey.has(candidate.key))
        .map((candidate) => ({ candidate, decision: goneApprovalByKey.get(candidate.key) }));
      // MANUAL cards the owner approved (tools/review-queue.js manual cards):
      // the decision's snapshot IS the card, so no file is read here. A
      // remove rides the gone path with its guards; an edit goes through
      // applyManualEdits; a choose executes nothing (the swipe was the answer).
      const manualApproved = store
        .filter((decision) => decision && decision.verdict === "approve" && decision.kind === "manual"
          && decision.snapshot && typeof decision.snapshot === "object" && typeof decision.key === "string");
      const manualRemovals = manualApproved
        .filter((decision) => decision.snapshot.action === "remove")
        .map((decision) => ({ candidate: { ...decision.snapshot, key: decision.key, reason: "manual" }, decision }));
      const manualEdits = manualApproved
        .filter((decision) => decision.snapshot.action === "edit")
        .map((decision) => ({ card: { ...decision.snapshot, key: decision.key }, decision }));
      goneApproved.push(...manualRemovals);
      console.log(
        `📱 Scriptable: 🃏 Reviewed-run execution starting — run is ${ageLabel}, ${savedEvents.length} saved event(s), ${store.length} owner decision(s)${goneApproved.length > 0 ? `, ${goneApproved.length} approved removal(s)` : ""}. Saved intents are NEVER written; a fresh live-calendar analysis decides everything below.`,
      );
      if (savedEvents.length === 0 && goneApproved.length === 0 && manualEdits.length === 0) {
        await this.presentSavedRunExecutionNotice(
          "Nothing to Execute",
          `This run (${ageLabel}) has no analyzable events, so there is nothing to write.`,
        );
        return summary;
      }
      const core = this.getIdentityCore();
      if (
        !core ||
        typeof core.prepareEventsForCalendar !== "function" ||
        typeof core.applyOwnerDecisions !== "function"
      ) {
        await this.presentSavedRunExecutionNotice(
          "Cannot Execute",
          "Shared core failed to initialize for the live calendar analysis. Nothing was written.",
        );
        return summary;
      }

      // Leave a trace BEFORE the heavy part: a review log under its own id
      // (never over the run's own log), so a hang or a kill mid-way still
      // shows the run reached this point.
      // Per-phase tally for the timing line. The phone's log carries no
      // shared-core lines, so this is the only view of where an execute's
      // minutes go (run 20260919-051656: 112 s for 203 rows, unexplained).
      // The adapter's slow doors are shadowed on THIS instance for the
      // analysis and restored right after it.
      const phases = {};
      const tally = (name, ms) => {
        const phase = phases[name] || (phases[name] = { calls: 0, ms: 0 });
        phase.calls++;
        phase.ms += ms;
      };
      const restorePhaseTimers = [];
      for (const [name, method] of [
        ["calendar searches", "getExistingEvents"],
        ["wide-window lookups", "getWideWindowCalendarEvents"],
        ["reverse geocodes", "reverseGeocodePlacemark"],
        ["HTTP fetches", "fetchData"],
      ]) {
        if (typeof this[method] !== "function") continue;
        const hadOwn = Object.prototype.hasOwnProperty.call(this, method);
        const original = this[method];
        this[method] = async function (...args) {
          const startedAt = Date.now();
          try {
            return await original.apply(this, args);
          } finally {
            tally(name, Date.now() - startedAt);
          }
        };
        restorePhaseTimers.push(() => {
          if (hadOwn) this[method] = original;
          else delete this[method];
        });
      }
      const stopPhaseTimers = () => {
        while (restorePhaseTimers.length > 0) restorePhaseTimers.pop()();
      };
      const aiCallsBefore = this._postJsonStats ? { ...this._postJsonStats } : { calls: 0, ms: 0 };
      const aiPassesBefore = JSON.parse(JSON.stringify(this._aiPassStats || {}));

      const runIdForLog = results.savedRunId || results.sourceRunId || "";
      const stamp = new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\..+$/, "")
        .replace("T", "-");
      const logRunId = runIdForLog ? `${runIdForLog}-review-${stamp}` : null;
      if (logRunId) {
        try {
          await this.ensureRelativeStorageDirs();
          await this.appendLogSummary(results, { runIdOverride: logRunId, preUi: true });
        } catch (logError) {
          console.log(`📱 Scriptable: 🃏 Review log preflight write failed: ${logError.message}`);
        }
      }

      // ONLY the approved cards are re-analyzed. A Mac run holds hundreds of
      // records; re-analyzing all of them on the phone (a calendar search
      // and, for merges, an AI arbitration call each) is what made the
      // first attempt look hung. The key is enough to pre-select — the
      // strict coverage check (values as approved) runs after the live
      // analysis via applyOwnerDecisions. Everything else is skipped, not
      // withheld: the phone's own run→sheet→execute flow still handles it.
      // Decisions re-keyed from their snapshots (an older title rule must
      // not strand one), and coverage exactly as the deck computes it:
      // a night approved under its own key, or a sibling night of the same
      // party whose approval speaks for it (SharedCore.ownerDecisionCovers —
      // the deck's "with the series" rows). Run 20260918-214248: ten
      // DADDY POP nights waited on the deck while an exact-key match here
      // selected none of them and the phone reported "Created 0".
      const reviewStore = typeof core.rekeyOwnerDecisions === "function" ? core.rekeyOwnerDecisions(store) : store;
      const ledger = await this.loadWrittenLedger();
      // Approved removals first: independent of the analysis below, and a
      // replacement the site lists under a new name is then created after
      // the stale record is gone.
      const deletions = await this.applyGoneDeletions(results, goneApproved, ledger);
      summary.deleted = deletions.deleted;
      summary.deleteWithheld = deletions.withheld;
      summary.deleteFailed = deletions.failed;
      // Approved manual edits next; their tallies ride with the deletions
      // object so the gone-only settle and every notice line carry them.
      const edits = await this.applyManualEdits(results, manualEdits, ledger);
      summary.edited = edits.edited;
      summary.editWithheld = edits.withheld;
      summary.editFailed = edits.failed;
      deletions.attempted += edits.attempted;
      deletions.alreadyDone += edits.alreadyDone;
      deletions.edited = edits.edited;
      deletions.editWithheld = edits.withheld;
      deletions.editFailed = edits.failed;
      deletions.notes.push(...edits.notes);
      edits.cities.forEach((city) => { if (!deletions.cities.includes(city)) deletions.cities.push(city); });
      const approvedKeys = new Set(
        reviewStore
          .filter((decision) => decision && decision.verdict === "approve" && typeof decision.key === "string")
          .map((decision) => decision.key),
      );
      const approvedByKey = new Map(
        reviewStore
          .filter((decision) => decision && decision.verdict === "approve" && typeof decision.key === "string")
          .map((decision) => [decision.key, decision]),
      );
      const approvalFor = (event) => {
        const key = core.getOwnerReviewKey(event);
        if (key && approvedKeys.has(key)) return approvedByKey.get(key);
        if (typeof core.buildOwnerReviewProposal !== "function" || typeof SharedCore.findOwnerDecision !== "function") return null;
        let proposal = null;
        try {
          proposal = core.buildOwnerReviewProposal(event);
        } catch (_) {
          proposal = null;
        }
        const decision = proposal ? SharedCore.findOwnerDecision(proposal, reviewStore) : null;
        return decision && decision.verdict === "approve" ? decision : null;
      };
      // A row this run's EARLIER execution already wrote (its stamp is on
      // the row, the execution is on the file) is done: re-analyzing it
      // only proves it a no-op, at the price of its calendar search and
      // merge work — the owner re-runs after a few more swipes, not to
      // rewrite what landed.
      const executedBefore = (Array.isArray(results.savedRunExecutions) && results.savedRunExecutions.length > 0)
        || (Array.isArray(results.executions) && results.executions.length > 0);
      const selected = [];
      // Approvals a row of THIS run answers to (reportOwnerDecisionOutcomes
      // names the ones none does).
      const matchedApprovalKeys = new Set();
      savedEvents.forEach((event, index) => {
        if (executedBefore && event && event._ownerReviewApproved && typeof event._ownerReviewApproved === "object"
          // A series row an earlier execute only reported is still owed.
          && !(event._seriesWrite === true && event._seriesWriteOutcome !== "created")) {
          if (typeof event._ownerReviewApproved.key === "string") matchedApprovalKeys.add(event._ownerReviewApproved.key);
          summary.alreadyWritten++;
          return;
        }
        const decision = approvalFor(event);
        if (!decision) return;
        matchedApprovalKeys.add(decision.key);
        // Written by an earlier execute (any run) since this approval was
        // made: done. A newer approval than the write is a re-approval.
        const rowKey = core.getOwnerReviewKey(event);
        const written = rowKey ? ledger.entries[rowKey] : null;
        if (written && String(written.executedAt || "") >= String(decision.stampedAt || "")) {
          summary.alreadyWritten++;
          return;
        }
        selected.push({ event, index, decision });
      });
      const approvedSelected = selected.length;
      const decisionReport = this.reportOwnerDecisionOutcomes({
        store, reviewStore, ledger, results, goneCandidates, deletions, edits,
        matchedKeys: matchedApprovalKeys, source: decisionSource,
      });
      deletions.decisionReport = decisionReport;
      summary.decisions = {
        inStore: decisionReport.inStore, source: decisionReport.source, actedOn: decisionReport.actedOn,
        alreadyDone: decisionReport.alreadyDone, refused: decisionReport.notDone.length, skipped: decisionReport.skipped.length,
      };
      // HOUSEKEEPING RIDES WITH THE APPROVALS. A saved row the Mac run marked
      // as a notes-only merge (a chip the brand rule renamed, an address a
      // region code stood in for, a picture the source now publishes) has no
      // card — there is nothing to decide — and applyOwnerDecisions already
      // counts it as housekeeping and lets it write. But only approved rows
      // were selected above, so those heals never left the run file: Fat
      // Slut and Motherdisco wore SPOOKY BEAR for a week after the chip rule
      // renamed them (2026-10-30). They ride along now, scoped to the cities
      // the owner is executing (a city with an approved row in THIS
      // execute), so an execute never fans out into calendars he is not
      // curating; a row the ledger says was written since this run was
      // saved is done. The live analysis still decides: a row whose fresh
      // merge touches a real field becomes a card and waits.
      const approvedCities = new Set(selected.map(({ event }) => String((event && event.city) || "")).filter(Boolean));
      const selectedIndexes = new Set(selected.map(({ index }) => index));
      const runSavedAt = String(results._savedRunTimestamp || "");
      const housekeepingRows = [];
      if (approvedCities.size > 0) {
        savedEvents.forEach((event, index) => {
          if (!event || typeof event !== "object" || selectedIndexes.has(index)) return;
          if (!approvedCities.has(String(event.city || ""))) return;
          if (event._action !== "merge" || event._mergeNoOp === true) return;
          if (event._ownerReviewWithheld || event._bigDriftWithheld) return;
          const changed = Array.isArray(event._changes)
            ? event._changes
            : (event._changes && typeof event._changes === "object" ? Object.keys(event._changes) : []);
          if (changed.length === 0 || changed.some((field) => field !== "notes")) return;
          const rowKey = core.getOwnerReviewKey(event);
          const written = rowKey ? ledger.entries[rowKey] : null;
          if (written && runSavedAt && String(written.executedAt || "") >= runSavedAt) return;
          housekeepingRows.push({ event, index, decision: null });
        });
      }
      if (housekeepingRows.length > 0) {
        selected.push(...housekeepingRows);
        console.log(
          `📱 Scriptable: 🧹 ${housekeepingRows.length} notes-only update(s) in ${Array.from(approvedCities).join(", ")} ride along with the approvals — chips, addresses and pictures the run healed; none of them was ever a card.`,
        );
      }
      summary.housekeepingSelected = housekeepingRows.length;
      summary.skipped = savedEvents.length - selected.length - summary.alreadyWritten;
      if (summary.alreadyWritten > 0) {
        console.log(
          `📱 Scriptable: 🃏 ${summary.alreadyWritten} row(s) already written by an earlier execution (this run's, or the ledger's) — not re-analyzed.`,
        );
      }
      console.log(
        `📱 Scriptable: 🃏 ${approvedSelected} of ${savedEvents.length} saved event(s) carry an approval — those${housekeepingRows.length > 0 ? ` and ${housekeepingRows.length} notes-only update(s) beside them` : ''} are re-analyzed; ${summary.skipped} skipped (not approved on the deck).`,
      );
      if (selected.length === 0) {
        stopPhaseTimers();
        if (deletions.attempted > 0 || deletions.alreadyDone > 0) {
          await this.settleGoneOnlyExecution(results, deletions, { logRunId, ageLabel });
          return summary;
        }
        await this.presentSavedRunExecutionNotice(
          summary.alreadyWritten > 0 ? "Nothing New to Write" : "Nothing Approved",
          `None of this run's ${savedEvents.length} event(s) has an approval on the Mac's review deck (${store.length} decision(s) loaded). Swipe right on the cards you want written, then tap Execute again.`,
        );
        return summary;
      }
      // The approval's snapshot carries the exact from → to the owner saw
      // for a merge; stamped on the record so the merge ladder answers
      // those fields deterministically (SharedCore
      // .resolveConflictDeterministically, top rung) instead of an AI
      // arbitration round trip per merge — 1.2–2.4 s each on the phone,
      // 12.6 of the 14 s of the 2026-09-16 execute.
      const toAnalyze = selected.map(({ event, index, decision }) => ({
        ...SharedCore.stripCalendarAnalysisStamps(event),
        ...(decision && decision.snapshot && decision.snapshot.changes && typeof decision.snapshot.changes === "object"
          && Object.keys(decision.snapshot.changes).length > 0
          ? { _ownerApprovedChanges: decision.snapshot.changes }
          : {}),
        _savedRunSourceIndex: index,
      }));
      const loadedConfig =
        (results && results.config && results.config.config) || {};
      if (loadedConfig.dryRun) {
        console.log(
          "📱 Scriptable: 🃏 Loaded config says dryRun (a Mac-born run) — cleared for THIS reviewed execution only; the owner's approvals are the gate.",
        );
      }
      const globalConfig = { ...loadedConfig, dryRun: false };
      results.config = { ...(results.config || {}), config: globalConfig };

      let freshAnalyzed;
      try {
        freshAnalyzed = await core.prepareEventsForCalendar(
          toAnalyze,
          this,
          globalConfig,
        );
      } catch (error) {
        stopPhaseTimers();
        if (deletions.attempted > 0) await this.settleGoneOnlyExecution(results, deletions, { logRunId, ageLabel, quiet: true });
        await this.presentSavedRunExecutionNotice(
          "Live Analysis Failed",
          `Could not re-analyze this run against the live calendar (${error.message}). Nothing was written${deletions.deleted > 0 ? `; ${deletions.deleted} approved removal(s) were done first` : ""}.`,
        );
        return summary;
      }
      stopPhaseTimers();
      if (!Array.isArray(freshAnalyzed)) freshAnalyzed = [];

      const counts = core.applyOwnerDecisions(freshAnalyzed, reviewStore);
      Object.assign(summary, counts);
      // Every row here was pre-selected by an approval. One the live
      // analysis turned into housekeeping (a notes-only merge) is still an
      // approved write — mark it so the deck can say it was written.
      for (const event of freshAnalyzed) {
        if (!event || typeof event !== "object" || event._ownerReviewApproved || event._ownerReviewWithheld) continue;
        const key = core.getOwnerReviewKey(event);
        if (!key || !approvedKeys.has(key)) continue;
        const decision = store.find((entry) => entry && entry.key === key && entry.verdict === "approve");
        event._ownerReviewApproved = { key, stampedAt: (decision && decision.stampedAt) || null };
      }
      // The file keeps the whole saved plan; the re-analyzed rows replace
      // their saved twins so executions[] and the deck agree.
      // Pair fresh rows back to their saved twins by the source index the
      // strip stamped — and, for rows the merge path rebuilt without it
      // (createFinalEventObject drops underscore fields), by review key.
      // Run 20260914-164140: 6 written, only the 1 create carried its index,
      // so the 5 merges never reached the file and the deck could not mark
      // them written.
      const freshBySource = new Map();
      const freshByKey = new Map();
      for (const event of freshAnalyzed) {
        if (!event || typeof event !== "object") continue;
        if (Number.isInteger(event._savedRunSourceIndex)) {
          freshBySource.set(event._savedRunSourceIndex, event);
          continue;
        }
        const key = core.getOwnerReviewKey(event);
        if (key && !freshByKey.has(key)) freshByKey.set(key, event);
      }
      const mergedPlan = savedEvents.map((event, index) => {
        if (freshBySource.has(index)) return freshBySource.get(index);
        const key = core.getOwnerReviewKey(event);
        if (key && freshByKey.has(key)) {
          const fresh = freshByKey.get(key);
          freshByKey.delete(key);
          return fresh;
        }
        return event;
      });
      const freshExecutable = SharedCore.filterEventsForExecution(freshAnalyzed);
      summary.executable = freshExecutable.length;
      console.log(
        `📱 Scriptable: 🃏 Reviewed-run plan — ${freshAnalyzed.length} analyzed: ${counts.approved} approved, ${counts.housekeeping} housekeeping, ${counts.rejected} rejected, ${counts.awaiting} awaiting review, ${counts.withheld} withheld by the normal gate → ${freshExecutable.length} to write.`,
      );
      // The file reflects the fresh plan either way (executed or not): the
      // owner sees what the live calendar made of his approvals.
      results.analyzedEvents = mergedPlan;

      // An approved row the live calendar ALREADY matches (a verified merge
      // no-op) is settled: nothing to write today, and nothing will change
      // until the owner approves something newer. Without a ledger entry it
      // was re-analyzed on every execute for good — run 20260920-144111:
      // 275 rows analyzed, 176 of them no-ops, 94 AI round trips, 101 s, to
      // write 80. A later approval (newer stamp) brings the row back.
      const settledRows = freshAnalyzed
        .filter((event) => event && typeof event === "object" && event._action === "merge" && event._mergeNoOp === true)
        .map((event) => ({ key: core.getOwnerReviewKey(event), action: "settled", title: String(event.title || "") }))
        .filter((row) => row.key && !(ledger.entries && ledger.entries[row.key] && ledger.entries[row.key].action !== "settled"));
      if (settledRows.length > 0) {
        summary.settled = settledRows.length;
        console.log(
          `📱 Scriptable: 🃏 ${settledRows.length} approved row(s) already match the live calendar — recorded as settled, not re-analyzed next time.`,
        );
        await this.recordWrittenLedger(ledger, settledRows, new Date().toISOString(), results.savedRunId || results.sourceRunId || null);
      }

      if (freshExecutable.length === 0) {
        if (deletions.attempted > 0 || deletions.alreadyDone > 0) {
          await this.settleGoneOnlyExecution(results, deletions, { logRunId, ageLabel });
          return summary;
        }
        await this.presentSavedRunExecutionNotice(
          "Nothing to Write",
          `${counts.approved} approved, ${counts.awaiting} still awaiting review, ${counts.rejected} rejected. After the live re-analysis nothing is eligible for a calendar write, so nothing was written.`,
        );
        return summary;
      }
      if (!(await this.preflightSavedRunWriteAccess())) return summary;

      const processedCount = await this.executeCalendarActions(
        freshExecutable,
        results.config,
      );
      summary.wrote = true;
      results.calendarEvents = processedCount;
      const failedTitles = new Set(
        (Array.isArray(this.lastExecutionFailures) ? this.lastExecutionFailures : [])
          .map((failure) => (failure && failure.title ? String(failure.title) : ""))
          .filter(Boolean),
      );
      const failureCount = this.recordCalendarWriteFailures(results);
      summary.processed = processedCount;
      summary.failed = failureCount;
      const writtenAt = new Date().toISOString();
      await this.recordWrittenLedger(
        ledger,
        freshExecutable
          .filter((event) => event && typeof event === "object" && !failedTitles.has(String(event.title || "")))
          // A series the phone only reported (seriesWrites: report), could
          // not write, or had just written on another row is not written:
          // no ledger row, so the approval stays pending for a later execute.
          .filter((event) => !(event._seriesWrite === true && event._seriesWriteOutcome !== "created"))
          .map((event) => ({
            key: (event._ownerReviewApproved && event._ownerReviewApproved.key) || core.getOwnerReviewKey(event),
            action: event._action === "merge" ? "updated" : "created",
            title: String(event.title || ""),
          })),
        writtenAt,
        results.savedRunId || results.sourceRunId || null,
      );

      // Metrics honesty: buildMetricsRecord only reports "executed" counts
      // when `analyzed` equals the plan it is summarizing. The write ran on
      // the executable subset, so the withheld remainder is folded in as
      // skips — which is exactly what the calendar saw.
      const raw = this.lastExecutionActionCounts;
      if (raw && typeof raw === "object") {
        const withheldCount = Math.max(
          0,
          mergedPlan.length - freshExecutable.length,
        );
        this.lastExecutionActionCounts = {
          ...raw,
          skip: (raw.skip || 0) + withheldCount,
          analyzed: mergedPlan.length,
          ...(deletions.deleted > 0 ? { delete: deletions.deleted } : {}),
        };
        summary.created = raw.create || 0;
        summary.updated = raw.update || 0;
      }

      if (!Array.isArray(results.savedRunExecutions)) {
        results.savedRunExecutions = [];
      }
      results.savedRunExecutions.push({
        executedAt: new Date().toISOString(),
        via: "owner-review",
        runAgeAtExecution: ageLabel,
        analyzed: freshAnalyzed.length,
        executable: freshExecutable.length,
        processed: processedCount,
        failed: failureCount,
        ...(deletions.attempted > 0 ? { deleted: deletions.deleted, deleteWithheld: deletions.withheld, deleteFailed: deletions.failed } : {}),
        actionCounts: this.lastExecutionActionCounts || null,
        ownerReview: { ...counts },
        decisions: decisionReport,
      });
      // Metrics name the trigger honestly: this was a manual, owner-driven
      // execution of a saved run, not a display.
      results.runContext = {
        ...(results.runContext || {}),
        type: "manual",
        trigger: "owner-review",
      };
      const writesDoneAt = Date.now();
      // Logged BEFORE the run-file save and the log write, so it lands in
      // the review log (the earlier timing line came after the log was
      // written and never did).
      {
        const aiNow = this._postJsonStats || { calls: 0, ms: 0 };
        const aiCalls = aiNow.calls - aiCallsBefore.calls;
        const aiMs = aiNow.ms - aiCallsBefore.ms;
        const seconds = (ms) => (ms / 1000).toFixed(1);
        const phaseText = Object.keys(phases)
          .map((name) => `${name} ${phases[name].calls} (${seconds(phases[name].ms)} s)`)
          .join(", ");
        const passesNow = this._aiPassStats || {};
        const aiPassText = Object.keys(passesNow)
          .map((name) => ({ name, calls: passesNow[name].calls - ((aiPassesBefore[name] || {}).calls || 0), ms: passesNow[name].ms - ((aiPassesBefore[name] || {}).ms || 0) }))
          .filter((entry) => entry.calls > 0)
          .map((entry) => `${entry.name} ${entry.calls} (${seconds(entry.ms)} s)`)
          .join(", ");
        console.log(
          `📱 Scriptable: 🃏 Reviewed execute timing — ${seconds(writesDoneAt - executeStartedAt)} s live analysis + writes for ${toAnalyze.length} row(s): AI requests ${aiCalls} (${seconds(aiMs)} s)${aiPassText ? ` [${aiPassText}]` : ""}${phaseText ? `, ${phaseText}` : ""}; the remainder is in-memory analysis.`,
        );
      }
      await this.persistExecutedSavedRunSnapshot(results);
      const persistedAt = Date.now();
      await this.runPostRunHousekeeping(results, 30, {
        logRunId,
        pruneRuns: true,
      });
      const noticeLines = [
          `➕ Created ${summary.created}`,
          `🔄 Updated ${summary.updated}`,
          ...this.describeGoneDeletionLines(deletions),
          `🃏 Approved ${counts.approved} · ${summary.skipped} not approved (skipped)`,
          summary.alreadyWritten > 0 ? `✅ ${summary.alreadyWritten} written by this run's earlier execution` : "",
          counts.awaiting || counts.rejected ? `⏸️ Approval no longer matches ${counts.awaiting} · rejected ${counts.rejected}` : "",
          failureCount > 0
            ? `⚠️ ${failureCount} write(s) FAILED (recorded on the run file)`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
      // The confirmation goes out BEFORE the snapshot step. The writes, the
      // ledger, the run file and the metrics are all on disk by now; what is
      // left reads 435 days of every touched calendar, and on 2026-09-27 the
      // app died there — 36 events created, no alert, no snapshot (the Mac
      // then compared against a five-day-old one). A notification does not
      // wait for a tap, so the owner knows the outcome whatever happens next.
      await this.postSavedRunExecutionNotification("Calendar Updated", noticeLines);
      // The phone's calendars are the truth the Mac run should compare
      // against next — snapshot the cities this execution WROTE. The whole
      // plan's cities (every city of an 882-row run → 94 calendars, 16 s,
      // and the step that killed the app on 2026-09-27) are not what
      // changed; the Mac's next run reads the rest from the last snapshot.
      await this.writeCalendarSnapshots([...new Set([...this.collectSnapshotCities({ analyzedEvents: freshExecutable }), ...deletions.cities])]);
      void persistedAt;
      // The log on disk was written by the housekeeping above, so it ended
      // before the snapshot lines; write it again so a later reader sees
      // how far this step got.
      try {
        await this.appendLogSummary(results, { runIdOverride: logRunId });
      } catch (logError) {
        console.log(`📱 Scriptable: Log rewrite after snapshots failed: ${logError.message}`);
      }
      await this.presentSavedRunExecutionNotice("Calendar Updated", noticeLines);
      return summary;
    } catch (error) {
      console.log(
        `📱 Scriptable: ✗ Reviewed-run execution failed: ${error.message}`,
      );
      try {
        await this.presentSavedRunExecutionNotice(
          "Reviewed-Run Execution Failed",
          `${error.message}\n\nSome writes may have completed; the run log has details.`,
        );
      } catch (noticeError) {
        /* already logged above */
      }
      return summary;
    }
  }

  // ---------------------------------------------------------------------
  // PHONE CALENDAR SNAPSHOT — chunky-dad-scraper/calendar-snapshot/<city>.json
  // The phone's calendar IS the database, but the Mac run can only read the
  // copy chunky.dad publishes (Google's public feed, cached for hours). So
  // after every phone execution and every phone run, the phone writes what
  // its calendars hold — one JSON per city, occurrences already expanded by
  // EventKit — into the shared iCloud tree, and the Mac run prefers that
  // over the published copy (WebAdapter.getPhoneCalendarSnapshot). Owner,
  // 2026-09-14: "use the phone's state instead of waiting for the delayed
  // calendar write". Window: 35 days back, 400 ahead — the Mac falls back
  // to the (hours-behind) published copy for any search window the
  // snapshot does not cover, and 120 days ahead stopped short of BeefDip
  // (late January, scraped in September): 16 events the phone had just
  // written came back as "new" cards (run 20260916-093055). Never throws.
  // ---------------------------------------------------------------------
  getCalendarSnapshotDir() {
    return this.fm.joinPath(this.baseDir, "calendar-snapshot");
  }

  getCalendarSnapshotWindow(now = new Date()) {
    const start = new Date(now);
    start.setDate(start.getDate() - 35);
    start.setHours(0, 0, 0, 0);
    const end = new Date(now);
    end.setDate(end.getDate() + 400);
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }

  // City keys worth snapshotting for a results object: every city the run
  // produced an event for that has a configured calendar.
  collectSnapshotCities(results) {
    const keys = new Set();
    const events = Array.isArray(results && results.analyzedEvents) ? results.analyzedEvents : [];
    for (const event of events) {
      const city = event && typeof event.city === "string" ? event.city.trim() : "";
      if (!city || city === "unknown") continue;
      const config = this.cities && this.cities[city];
      if (config && typeof config.calendar === "string" && config.calendar) keys.add(city);
    }
    return [...keys];
  }

  // The calendars this phone has, as one file beside the per-city
  // snapshots. It is the only honest source for "no calendar on the phone
  // for <city>": the per-city snapshots exist only for cities a run
  // touched, and reading their absence as missing calendars named 20
  // cities the phone in fact had (2026-09-19).
  writePhoneCalendarList(calendars, now) {
    try {
      const dir = this.getCalendarSnapshotDir();
      this.ensureDirectoryExists(dir);
      const titles = (calendars || [])
        .map((cal) => (cal && typeof cal.title === "string" ? cal.title.trim() : ""))
        .filter(Boolean)
        .sort();
      const payload = { version: 1, capturedAt: (now instanceof Date ? now : new Date()).toISOString(), calendars: titles };
      this.fm.writeString(this.fm.joinPath(dir, "calendars.json"), JSON.stringify(payload));
      console.log(`📱 Scriptable: 📸 Calendar list — ${titles.length} calendar(s) on this phone → calendars.json`);
    } catch (error) {
      console.log(`📱 Scriptable: Calendar list not written: ${error.message}`);
    }
  }

  // THE INBOX, phone side. The Mac writes the URLs it cannot fetch (a host
  // that answers it 429 — dilf.uk) to chunky-dad-scraper/inbox/requests.json
  // (web-adapter.noteInboxRequest). This loads each one in a WebView that
  // is never presented, waits for the page's own JavaScript, and writes the
  // page into the SHARED page cache in the cache's own shape (writeCachedPage)
  // — so the next Mac run reads it as a plain cache hit. Polite: one page at
  // a time, INBOX_FETCH_GAP_MS apart, at most INBOX_FETCH_CAP per call, and
  // never the same URL twice within a day. Fulfilled requests leave the
  // file; failed ones stay for next time, with the reason. Returns
  // { asked, fetched, failed, skipped, details }.
  // WHERE THE DATA LIVES (owner, 2026-10-05, after the probe said both file
  // managers can use a Scriptable file bookmark). Scriptable's own iCloud
  // folder held 2 GB in 34,000 files of chunky-dad-scraper/ data and took
  // forever to open; the SCRIPTS stay there (the updater writes them
  // there) and the DATA moves to iCloud Drive/chunky-dad-data, reached
  // through the file bookmark DATA_FOLDER_BOOKMARK. The bookmarked folder
  // is the root only once it HOLDS the data (a storage/ or
  // calendar-snapshot/ folder inside it) — until the Mac has moved the
  // files, the old Documents/chunky-dad-scraper stays the root, so a run
  // never writes into an empty new folder while the phone still reads
  // the old one. The Mac side: CHUNKY_SHARED_STORAGE_DIR / review-queue
  // defaultSharedRoot make the same choice.
  static resolveDataRoot(fm) {
    const legacy = fm.joinPath(fm.documentsDirectory(), "chunky-dad-scraper");
    try {
      const local = typeof FileManager !== "undefined" && typeof FileManager.local === "function" ? FileManager.local() : null;
      if (!local || typeof local.bookmarkExists !== "function" || !local.bookmarkExists(ScriptableAdapter.DATA_FOLDER_BOOKMARK)) return legacy;
      const root = fm.bookmarkedPath(ScriptableAdapter.DATA_FOLDER_BOOKMARK);
      if (!root || !fm.isDirectory(root)) return legacy;
      const populated = ["storage", "calendar-snapshot"].some((name) => fm.isDirectory(fm.joinPath(root, name)));
      return populated ? root : legacy;
    } catch (_) {
      return legacy;
    }
  }

  async fulfillInboxRequests(options = {}) {
    const result = { asked: 0, fetched: 0, failed: 0, skipped: 0, details: [] };
    const file = this.fm.joinPath(this.baseDir, "inbox/requests.json");
    try {
      if (!this.fm.fileExists(file)) return result;
      try { await this.fm.downloadFileFromiCloud(file); } catch (_) { /* local copy is fine */ }
      let store = JSON.parse(this.fm.readString(file) || "{}");
      if (!store || !Array.isArray(store.requests)) return result;
      result.asked = store.requests.length;
      if (store.requests.length === 0) return result;
      const cap = Number.isFinite(options.cap) ? options.cap : ScriptableAdapter.INBOX_FETCH_CAP;
      const gapMs = Number.isFinite(options.gapMs) ? options.gapMs : ScriptableAdapter.INBOX_FETCH_GAP_MS;
      const nowMs = Date.now();
      const left = [];
      let done = 0;
      for (const request of store.requests) {
        const url = request && typeof request.url === "string" ? request.url.trim() : "";
        if (!url || !/^https?:\/\//i.test(url)) continue; // junk leaves the file
        if (done >= cap) { left.push(request); result.skipped++; continue; }
        const lastTryMs = request.lastTriedAt ? Date.parse(request.lastTriedAt) : NaN;
        if (Number.isFinite(lastTryMs) && nowMs - lastTryMs < 20 * 3600000) { left.push(request); result.skipped++; continue; }
        if (done > 0) await this.sleepMs(gapMs);
        done++;
        const outcome = await this.fetchPageHeadlessly(url, options);
        if (outcome.html) {
          await this.writeCachedPage(url, { html: outcome.html, url, statusCode: 200, headers: { "x-fetched-by": "phone-webview" } }, this.getPageCacheConfig());
          result.fetched++;
          result.details.push(`${url}: ${outcome.html.length} chars in ${outcome.ms} ms`);
          console.log(`📥 INBOX: fetched ${url} for the Mac — ${outcome.html.length} chars, into the shared page cache`);
        } else {
          result.failed++;
          request.lastTriedAt = new Date().toISOString();
          request.lastError = outcome.error || "empty page";
          left.push(request);
          result.details.push(`${url}: ${request.lastError}`);
          console.log(`📥 INBOX: could not fetch ${url} (${request.lastError}) — left for next time`);
        }
      }
      store.requests = left;
      this.fm.writeString(file, JSON.stringify(store, null, 2));
    } catch (error) {
      result.details.push(`inbox: ${error.message}`);
      console.log(`📥 INBOX: ${error.message}`);
    }
    return result;
  }

  // One page through a never-presented WebView: load, wait for the page's
  // JavaScript (INBOX_SETTLE_MS, read again while the page still grows),
  // hand back the rendered HTML. { html, ms } or { error }.
  async fetchPageHeadlessly(url, options = {}) {
    const startedAt = Date.now();
    try {
      const view = new WebView();
      await view.loadURL(url);
      const settleMs = Number.isFinite(options.settleMs) ? options.settleMs : ScriptableAdapter.INBOX_SETTLE_MS;
      let html = "";
      let lastLength = -1;
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.sleepMs(attempt === 0 ? settleMs : Math.round(settleMs / 2));
        const read = await view.evaluateJavaScript("document.documentElement ? document.documentElement.outerHTML : ''", false);
        html = typeof read === "string" ? read : "";
        if (html.length === lastLength) break; // nothing more is arriving
        lastLength = html.length;
      }
      if (!html || html.length < 200) return { error: `page is ${html ? html.length : 0} chars` };
      return { html, ms: Date.now() - startedAt };
    } catch (error) {
      return { error: error && error.message ? error.message : String(error) };
    }
  }

  sleepMs(ms) {
    return new Promise((resolve) => {
      if (typeof Timer !== "undefined" && typeof Timer.schedule === "function") Timer.schedule(ms, false, resolve);
      else setTimeout(resolve, ms);
    });
  }

  async writeCalendarSnapshots(cityKeys, options = {}) {
    const keys = Array.isArray(cityKeys) ? cityKeys : [];
    if (typeof CalendarEvent === "undefined" || typeof Calendar === "undefined") {
      console.log("📱 Scriptable: Calendar snapshot skipped (no calendar API in this environment)");
      return [];
    }
    const written = [];
    const now = options.now instanceof Date ? options.now : new Date();
    const { start, end } = this.getCalendarSnapshotWindow(now);
    let calendars;
    try {
      calendars = await Calendar.forEvents();
    } catch (error) {
      console.log(`📱 Scriptable: Calendar snapshot skipped — calendars unavailable: ${error.message}`);
      return [];
    }
    const iso = (value) => {
      const ms = SharedCore.toEpochMillis(value);
      return ms === null ? null : new Date(ms).toISOString();
    };
    for (const cityKey of keys) {
      try {
        const calendarName = this.getCalendarName(cityKey);
        const calendar = (calendars || []).find((cal) => cal && cal.title === calendarName);
        if (!calendar) {
          console.log(`📱 Scriptable: Calendar snapshot skipped for ${cityKey} — calendar "${calendarName}" not on this device`);
          continue;
        }
        console.log(`📱 Scriptable: 📸 Reading "${calendarName}" for its snapshot…`);
        const instances = await CalendarEvent.between(start, end, [calendar]);
        const events = (instances || []).map((record) => ({
          identifier: typeof record.identifier === "string" ? record.identifier : "",
          title: String(record.title || ""),
          startDate: iso(record.startDate),
          endDate: iso(record.endDate),
          location: typeof record.location === "string" ? record.location : "",
          notes: typeof record.notes === "string" ? record.notes : "",
          url: typeof record.url === "string" ? record.url : "",
          isAllDay: record.isAllDay === true,
          // The days an all-day record covers, read with this device's
          // clock — the Mac cannot recover them from the instants once its
          // own clock differs from the phone's.
          ...this.describeStoredAllDay(record),
        })).filter((event) => event.startDate);
        const payload = {
          version: 1,
          cityKey,
          calendarName,
          capturedAt: now.toISOString(),
          windowStart: start.toISOString(),
          windowEnd: end.toISOString(),
          events,
        };
        const dir = this.getCalendarSnapshotDir();
        this.ensureDirectoryExists(dir);
        const filePath = this.fm.joinPath(dir, `${cityKey}.json`);
        this.fm.writeString(filePath, JSON.stringify(payload));
        written.push({ cityKey, calendarName, events: events.length, filePath });
        console.log(`📱 Scriptable: 📸 Calendar snapshot for ${cityKey} — ${events.length} occurrence(s) from "${calendarName}" (${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)}) → ${filePath}`);
      } catch (error) {
        console.log(`📱 Scriptable: Calendar snapshot failed for ${cityKey}: ${error.message}`);
      }
    }
    this.writePhoneCalendarList(calendars, now);
    return written;
  }

  async ensureRelativeStorageDirs() {
    try {
      const fm = this.fm || FileManager.iCloud();

      console.log(`📱 Scriptable: Ensuring directories in: ${this.baseDir}`);
      if (!fm.fileExists(this.baseDir)) fm.createDirectory(this.baseDir, true);
      if (!fm.fileExists(this.runsDir)) fm.createDirectory(this.runsDir, true);
      if (!fm.fileExists(this.logsDir)) fm.createDirectory(this.logsDir, true);
      if (!fm.fileExists(this.metricsDir))
        fm.createDirectory(this.metricsDir, true);
      if (!fm.fileExists(this.cacheDir))
        fm.createDirectory(this.cacheDir, true);
    } catch (e) {
      console.log(
        `📱 Scriptable: Failed to ensure relative storage dirs: ${e.message}`,
      );
    }
  }

  getRunId(timestamp = new Date()) {
    // Use a filesystem-friendly timestamp
    const pad = (n) => String(n).padStart(2, "0");
    const y = timestamp.getFullYear();
    const m = pad(timestamp.getMonth() + 1);
    const d = pad(timestamp.getDate());
    const hh = pad(timestamp.getHours());
    const mm = pad(timestamp.getMinutes());
    const ss = pad(timestamp.getSeconds());
    return `${y}${m}${d}-${hh}${mm}${ss}`;
  }

  getRunFilePath(runId) {
    return this.fm.joinPath(this.runsDir, `${runId}.json`);
  }

  // Writes (or rewrites) this run's JSON, and its log alongside it.
  //
  // Called TWICE per saved run, on purpose:
  //   phase "pre-ui"  — before the results sheet is presented. Everything the
  //                     scrape produced is already on disk by the time the UI
  //                     can fail, so a hang/crash/force-quit at review costs
  //                     the review only.
  //   phase "post-ui" — after the sheet is dismissed. Rewrites the SAME file
  //                     with what the review added (bear overrides, executed
  //                     calendar actions, calendarEvents, errors).
  //
  // One run, one id, one file: the pre-ui pass stamps results.savedRunId (and
  // the timestamp that id encodes), and the post-ui pass hands both back to
  // saveRun, which reuses them instead of minting a second id from a second
  // timestamp. If the pre-ui pass failed to write, the post-ui pass simply
  // mints the id itself — exactly the old behaviour.
  async persistRunSnapshot(results, { phase } = {}) {
    // Saved-run redisplay never writes: displayResults gates on
    // shouldSaveRun, and this second check keeps that true for any future
    // caller (re-saving a redisplay would fork a viewed run into a new one).
    if (!results || results._isDisplayingSavedRun) return null;
    const preUi = phase === "pre-ui";
    await this.ensureRelativeStorageDirs();
    const runId = await this.saveRun(results, {
      runId: results.savedRunId || null,
      timestamp: results._savedRunTimestamp || null,
      preUi,
    });
    if (runId) {
      results.savedRunId = runId;
      results.savedRunPath = this.getRunFilePath(runId);
      if (!preUi) {
        // Venue-queue taps that predate the id (or predate this fix) — stamp
        // it into the entries queued during this session's results sheet.
        await this.backfillQueuedVenueRunIds(results);
      }
    }
    if (preUi) {
      // The log is data too: it is the only record of what the AI passes did,
      // and it died with the run JSON on a UI hang. Written here with the run
      // so far, and rewritten in full (writeString, not append) once the
      // review is done.
      try {
        await this.appendLogSummary(results, { preUi: true });
      } catch (logErr) {
        console.log(
          `📱 Scriptable: Pre-UI log write failed: ${logErr.message}`,
        );
      }
    }
    return runId;
  }

  async saveRun(results, options = {}) {
    if (!this.fm) return;
    try {
      // Ensure directories exist first
      await this.ensureRelativeStorageDirs();

      // A run is saved twice (see persistRunSnapshot). The second write must
      // land on the FIRST write's file, so it passes back the id and the
      // timestamp that id was minted from — reusing both is what keeps this
      // one run instead of two.
      const reusedRunId =
        typeof options.runId === "string" && options.runId ? options.runId : "";
      const reusedTs = options.timestamp ? new Date(options.timestamp) : null;
      const ts =
        reusedRunId && reusedTs && !Number.isNaN(reusedTs.getTime())
          ? reusedTs
          : new Date();
      const runId = reusedRunId || this.getRunId(ts);
      const runFilePath = this.getRunFilePath(runId);
      const runContext = results.runContext || null;
      const analyzedEvents = this.sanitizeEventsForRunSave(
        results.analyzedEvents || [],
      );

      const summary = {
        runId,
        timestamp: ts.toISOString(),
        runContext,
        totals: {
          totalEvents: results.totalEvents || 0,
          bearEvents: results.bearEvents || 0,
          calendarEvents: results.calendarEvents || 0,
          errors: (results.errors || []).length,
        },
        parserSummaries: (results.parserResults || []).map((r) => ({
          name: r.name,
          bearEvents: r.bearEvents,
          totalEvents: r.totalEvents,
        })),
      };

      const payload = {
        version: 2,
        summary,
        runContext,
        // Execute-from-saved-run rewrites this file after executing, and the
        // display copy of the config may carry the readOnly-forced parser
        // dryRun override — the ORIGINAL loaded config (stashed by
        // display-saved-run.js) wins for the on-disk record. Live runs never
        // set the stash and are unchanged.
        config: results._savedRunOriginalConfig || results.config || null,
        analyzedEvents,
        // Events the bear check dropped. Saved so a past run can be reviewed
        // as it actually happened: the results UI renders these as real event
        // cards, and without them that section is simply missing from every
        // saved-run display — which is exactly where you go to audit a bear
        // call after the fact. Sanitized copies only: this list is for the
        // display, and parserResults below already carries the raw entries.
        bearDroppedEvents: this.sanitizeDroppedEntriesForRunSave(
          results.bearDroppedEvents,
        ),
        parserResults: this.sanitizeParserResultsForRunSave(results.parserResults),
        errors: results.errors || [],
        // Report-only hygiene checklist (scalars only) — persisted so a
        // saved-run display can re-render the section for auditing.
        calendarHygiene: Array.isArray(results.calendarHygiene)
          ? results.calendarHygiene
          : [],
        // Execute-from-saved-run audit trail: one entry per execution of this
        // run from the saved-run display (absent until the first execution;
        // display-saved-run.js threads prior entries back through so
        // re-executions append instead of overwriting).
        // New-venue candidates ride with the run so the Mac server's review
        // deck (tools/review-queue.js) can offer them as cards.
        ...(Array.isArray(results.newVenueCandidates) &&
        results.newVenueCandidates.length > 0
          ? { newVenueCandidates: results.newVenueCandidates }
          : {}),
        // "Gone from its source" cards and their streak state (the Mac
        // computes them; a phone re-save of a Mac run keeps them).
        ...(results.goneFromSource && typeof results.goneFromSource === "object"
          ? { goneFromSource: results.goneFromSource }
          : {}),
        ...(Array.isArray(results.savedRunExecutions) &&
        results.savedRunExecutions.length > 0
          ? { executions: results.savedRunExecutions }
          : {}),
        // UID ledger: every ICS export this run performed (single or batch)
        // recorded as {title, startDate, city, calendar, uid, exportedAt,
        // via, mode}. Exports happen while the results sheet is up, so the
        // post-UI rewrite of this same file is what lands them on disk —
        // groundwork for the future same-UID+SEQUENCE update experiment.
        ...(Array.isArray(results.icsExports) && results.icsExports.length > 0
          ? { icsExports: results.icsExports }
          : {}),
      };

      // Ensure directory exists before writing (same pattern as FileLogger)
      if (!this.fm.fileExists(this.runsDir)) {
        try {
          this.fm.createDirectory(this.runsDir, true);
          console.log(`📱 Scriptable: Created runs directory: ${this.runsDir}`);
        } catch (dirErr) {
          console.log(
            `📱 Scriptable: Directory creation failed: ${dirErr.message}`,
          );
          throw dirErr;
        }
      }

      // Check if path is a directory
      if (this.fm.fileExists(runFilePath) && this.fm.isDirectory(runFilePath)) {
        throw new Error("Run file path is a directory, please delete!");
      }

      // Save run using absolute path
      this.fm.writeString(runFilePath, JSON.stringify(payload));
      // Remember which timestamp this id was minted from, so the post-review
      // rewrite reuses it and summary.timestamp keeps agreeing with runId.
      if (results && typeof results === "object") {
        results._savedRunTimestamp = ts.toISOString();
      }
      if (options.preUi) {
        // Distinct from the line below on purpose: same run, first of two
        // writes. It is not a second run, and on a UI hang it is the only
        // save line the log will ever show.
        console.log(
          `📱 Scriptable: 💾 Run ${runId} persisted to ${runFilePath} BEFORE the results UI — a hang, crash or force-quit at review can no longer lose this run's data.`,
        );
      } else {
        console.log(`📱 Scriptable: ✓ Saved run ${runId} to ${runFilePath}`);
      }
      return runId;
    } catch (e) {
      console.log(`📱 Scriptable: ✗ Failed to save run: ${e.message}`);
    }
  }

  async cleanupOldFiles(
    relDirPath,
    { maxAgeDays = 30, keep = () => false, recurse = false, afterCleanup = null } = {},
  ) {
    // "chunky-dad-scraper/<x>" names a folder of the data root, wherever
    // the root is (resolveDataRoot); anything else is under Documents.
    const documentsDir = this.fm.documentsDirectory();
    const inData = String(relDirPath).match(/^chunky-dad-scraper\/(.*)$/);
    const dirPath = inData ? this.fm.joinPath(this.baseDir, inData[1]) : this.fm.joinPath(documentsDir, relDirPath);
    const fm = this.fm || FileManager.iCloud();
    if (!fm.fileExists(dirPath)) return 0;
    const now = Date.now();
    const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
    const removeOldEntries = (currentDir) => {
      let removed = 0;
      const files = fm.listContents(currentDir) || [];
      files.forEach((name) => {
        if (keep(name)) return;
        const path = fm.joinPath(currentDir, name);
        // Nested cache layouts (storage/<scope>/<host>/<file>) opt into
        // descending; flat dirs (runs/, logs/) keep the original behavior
        if (recurse) {
          let isDirectory = false;
          try {
            isDirectory = fm.isDirectory(path);
          } catch (_) {}
          if (isDirectory) {
            removed += removeOldEntries(path);
            return;
          }
        }
        let mtime = null;
        try {
          mtime = fm.modificationDate(path);
        } catch (_) {}
        const ms = mtime ? mtime.getTime() : null;
        if (ms && ms < cutoff) {
          try {
            fm.remove(path);
            removed += 1;
          } catch (_) {}
        }
      });
      return removed;
    };
    const removedCount = removeOldEntries(dirPath);
    if (typeof afterCleanup === "function") {
      await afterCleanup();
    }
    return removedCount;
  }

  // Metrics helpers
  getMetricsFilePath() {
    return this.fm.joinPath(this.metricsDir, "metrics.ndjson");
  }

  getMetricsSummaryPath() {
    return this.fm.joinPath(this.metricsDir, "metrics-summary.json");
  }

  createMetricsActionCounts() {
    return {
      new: 0,
      merge: 0,
      conflict: 0,
      missing_calendar: 0,
      other: 0,
    };
  }

  createMetricsCalendarActionCounts() {
    return {
      create: 0,
      update: 0,
      skip: 0,
      failed: 0,
      other: 0,
    };
  }

  normalizeWriteAction(event) {
    const action = String(event?._action || "").toLowerCase();
    if (!action) return null;
    if (action === "key_conflict" || action === "time_conflict")
      return "conflict";
    return action;
  }

  // Which results-sheet pile a kept event belongs to (wave 6). DISPLAY ONLY:
  // the real execution gate stays SharedCore.filterEventsForExecution — this
  // helper only decides where the card sits and what its headline reason
  // chip says, so already-saved and withheld records stop reading as
  // actionable bugs. Returns { section: 'actionable'|'saved'|'withheld',
  // reason } where reason is the headline chip text ('' for actionable).
  // Order matters: a matched series is reported as already saved (the honest
  // terminal state) even though it is also a withheld recurring export.
  classifyEventForResultsSection(event) {
    if (!event || typeof event !== "object") {
      return { section: "actionable", reason: "" };
    }
    if (event._seriesMatch) {
      return {
        section: "saved",
        reason: "🔁 already saved — matches this series",
      };
    }
    // Curated-festival umbrella (shared-core _festivalMatch): the curated
    // dataset renders the festival on the site, so the write is withheld —
    // the chip names the matched festival, mirroring the series-match
    // labeling seam.
    if (event._festivalMatch) {
      return {
        section: "withheld",
        reason: `🎪 ${event._festivalMatch.reason || "matches curated festival"}`,
      };
    }
    // A run's own umbrella row (shared-core _programmeUmbrella): its nights
    // are listed one by one, so the row itself is withheld.
    if (SharedCore.isProgrammeUmbrella(event)) {
      return {
        section: "withheld",
        reason: `🎪 ${event._programmeUmbrella.reason || "the umbrella row of a run"}`,
      };
    }
    // Owner review (swipe deck, reviewed-run execute path): the owner's
    // decision — or the lack of one — withheld the write.
    if (event._ownerReviewWithheld) {
      const review = event._ownerReviewWithheld;
      return {
        section: "withheld",
        reason:
          review.status === "rejected"
            ? `🚫 rejected by owner${review.reason ? ` — ${review.reason}` : ""}`
            : "🃏 awaiting owner review — not swiped yet",
      };
    }
    // Big drift (shared-core assessMergeDrift): the merge renames the saved
    // event or moves its identity, so no automatic path writes it — the
    // deck card shows the data and the owner decides.
    if (SharedCore.isBigDriftWithheld(event)) {
      const reason = String(event._bigDriftWithheld.reason || "").trim();
      return {
        section: "withheld",
        reason: `🧭 big drift — ${reason || "identity changed"} — decide on the deck`,
      };
    }
    if (
      // _mergeNoOp is the write path's own no-op stamp (shared-core: final
      // payload field-identical to the calendar record, notes projection
      // included) — the same skip filterEventsForExecution enforces, so the
      // pile and the gate agree in live AND dryRun runs.
      event._mergeNoOp === true ||
      // LEGACY ONLY: _changes is stamped back at merge time, before the
      // sanity/notes passes that can still change the payload, so an empty
      // _changes is not proof of a no-op — an overnight-span-corrected
      // event (endDate rewritten after the stamp) filed a real UPDATE under
      // "Already Saved (No Action)" while the gate wrote it. shared-core now
      // stamps _mergeNoOp false in exactly that case, so this fallback may
      // only speak for runs recorded before the stamp existed (undefined).
      (event._mergeNoOp === undefined &&
        this.normalizeIntentAction(event) === "merge" &&
        Array.isArray(event._changes) &&
        event._changes.length === 0)
    ) {
      return {
        section: "saved",
        reason: "✅ merge no-op — calendar already has all of this",
      };
    }
    // The withheld reasons below mirror filterEventsForExecution's
    // predicates one-for-one, so the pile and the gate can never disagree.
    if (event._pastSpanWithheld === true) {
      return {
        section: "withheld",
        reason: "⏳ span fully past — nothing left to attend",
      };
    }
    // One record, one destination (ai-web applyOneDestinationGuard): the
    // record's title, link and artwork come from different listings on its
    // page — never merged, never written; the chip says which.
    if (event._chimeraWithheld) {
      const reason = String(event._chimeraWithheld.reason || "").trim();
      return {
        section: "withheld",
        reason: `🧬 assembled from two listings${reason ? ` — ${reason}` : ""}`,
      };
    }
    // An aggregator's copy the site it points at does not list
    // (SharedCore.reconcileAggregatorPointers): the deck decides.
    if (SharedCore.isAggregatorUnbackedWithheld(event)) {
      const reason = String(event._aggregatorUnbackedWithheld.reason || "").trim();
      return {
        section: "withheld",
        reason: `🧭 aggregator's copy${reason ? ` — ${reason}` : ""} — decide on the deck`,
      };
    }
    if (SharedCore.hasJunkTitleSanityFlag(event)) {
      return {
        section: "withheld",
        reason: "🚫 junk title — write withheld",
      };
    }
    if (SharedCore.isRecurringSeriesEvent(event)) {
      return {
        section: "withheld",
        reason: "🔁 recurring — save via ICS, never auto-written",
      };
    }
    return { section: "actionable", reason: "" };
  }

  getWriteActionFromEvent(event) {
    const action = this.normalizeWriteAction(event);
    if (!action) return null;
    // A recurring series is withheld from execution by
    // SharedCore.filterEventsForExecution, so "CREATE"/"UPDATE" on the card is
    // a promise the run never keeps. Display-only: countMetricsCalendarActions
    // buckets off normalizeWriteAction, not this, so the metrics schema is
    // untouched.
    if (SharedCore.isRecurringSeriesEvent(event)) return "withheld";
    // junk-title sanity-flagged events are withheld by the same
    // filterEventsForExecution gate (CTA link text is not an event name) —
    // the card must say so instead of promising a CREATE that never runs.
    if (SharedCore.hasJunkTitleSanityFlag(event)) return "withheld";
    // A curated-festival umbrella is withheld by the same gate — the curated
    // dataset renders the festival, the scraper contributes parties only.
    if (SharedCore.isCuratedFestivalUmbrella(event)) return "withheld";
    if (SharedCore.isProgrammeUmbrella(event)) return "withheld";
    // Owner review: rejected / not-yet-swiped proposals are withheld by the
    // same gate on the reviewed-run execute path.
    if (event._ownerReviewWithheld) return "withheld";
    // Big drift: withheld by the same gate until the deck approves it.
    if (SharedCore.isBigDriftWithheld(event)) return "withheld";
    // A merge stamped _mergeNoOp is skipped by the same
    // filterEventsForExecution gate — the card must not promise an UPDATE
    // that never runs.
    if (event._mergeNoOp === true) return "skip";
    // Same display-only treatment for the other direction: a slot-host source
    // fills in ONE dated occurrence of somebody else's series, so the write is
    // neither a new event nor a change to the series. Checked after the
    // recurring guard on purpose — filterEventsForExecution is the real gate,
    // and a withheld event must never be labelled as a write that happens.
    if (this.isSingleOccurrenceOverride(event)) return "override";
    if (action === "new") return "create";
    if (action === "merge") return "update";
    if (action === "conflict" || action === "missing_calendar") return "skip";
    return "other";
  }

  // --- Series authority (stamped upstream, consumed read-only here) --------
  // SharedCore stamps _seriesAuthority on events whose source's relationship
  // to a series is known. Absent (every run before the stamp, every saved run)
  // → "" and every surface below renders exactly as it did before.
  getSeriesAuthority(event) {
    const raw =
      typeof event?._seriesAuthority === "string"
        ? event._seriesAuthority.trim().toLowerCase()
        : "";
    return raw === "series-owner" || raw === "slot-host" || raw === "unknown"
      ? raw
      : "";
  }

  // A slot-host source (e.g. a venue announcing it hosts this week's leg of a
  // traveling brand) yields a single-occurrence override of a series it does
  // not own — never a series write.
  isSingleOccurrenceOverride(event) {
    return this.getSeriesAuthority(event) === "slot-host";
  }

  // Which occurrence the override replaces. RECURRENCE-ID wins because it
  // names the series slot; the event's own start is the fallback for a
  // slot-host event whose override identity is not stamped yet. Date only —
  // the point is which night, and the card already shows the times.
  getOverrideOccurrenceLabel(event) {
    const dateOptions = {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
    };
    const format = (date, timeZone) => {
      try {
        return date.toLocaleDateString("en-US", { ...dateOptions, timeZone });
      } catch (error) {
        return date.toLocaleDateString("en-US", {
          ...dateOptions,
          timeZone: "UTC",
        });
      }
    };
    const recurrenceId = this.normalizeOverrideRecurrenceId(
      event?.overrideRecurrenceId || "",
    );
    if (recurrenceId) {
      const zoned = /^TZID=([^:]+):(.+)$/i.exec(recurrenceId);
      const value = zoned ? zoned[2] : recurrenceId;
      const parts = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(
        value,
      );
      if (parts) {
        if (parts[7] === "Z") {
          // A UTC instant: render it in the calendar's own timezone, or the
          // occurrence lands on the wrong night for late-evening events.
          const instant = new Date(
            Date.UTC(
              Number(parts[1]),
              Number(parts[2]) - 1,
              Number(parts[3]),
              Number(parts[4] || 0),
              Number(parts[5] || 0),
              Number(parts[6] || 0),
            ),
          );
          return format(
            instant,
            zoned ? zoned[1] : this.getTimezoneForCityOrUtc(event?.city),
          );
        }
        // Floating or TZID-local: the digits already ARE the calendar date.
        const wallClock = new Date(
          Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])),
        );
        return format(wallClock, "UTC");
      }
    }
    const start = event?.startDate ? new Date(event.startDate) : null;
    if (start && !Number.isNaN(start.getTime())) {
      return format(start, this.getTimezoneForCityOrUtc(event?.city));
    }
    return "";
  }

  // A cadence a slot-host source implies (e.g. "every Thursday") is evidence
  // about someone else's series, never an RRULE this run writes. Surfaced so
  // the reading is not silently discarded (flag, don't drop).
  getCadenceHint(event) {
    const raw =
      event && typeof event._cadenceHint === "object" && event._cadenceHint
        ? event._cadenceHint
        : null;
    if (!raw) return null;
    const rrule = this.stringifyAuthorityValue(raw.rrule);
    const evidence = this.stringifyAuthorityValue(raw.evidence);
    const sourceUrl = this.stringifyAuthorityValue(raw.sourceUrl);
    if (!rrule && !evidence) return null;
    return { rrule, evidence, sourceUrl };
  }

  // The refusal case: a source that OWNS a series asserts a different
  // schedule. Never auto-written — a wrong override costs one night and is
  // reversible, a wrong series change is wrong repeatedly into the future.
  getSeriesChangeProposal(event) {
    const raw =
      event &&
      typeof event._seriesChangeProposal === "object" &&
      event._seriesChangeProposal
        ? event._seriesChangeProposal
        : null;
    if (!raw) return null;
    const proposal = {
      field: this.stringifyAuthorityValue(raw.field),
      current: this.stringifyAuthorityValue(raw.current),
      proposed: this.stringifyAuthorityValue(raw.proposed),
      evidence: this.stringifyAuthorityValue(raw.evidence),
      sourceUrl: this.stringifyAuthorityValue(raw.sourceUrl),
      calendarName: this.stringifyAuthorityValue(raw.calendarName),
      eventTitle: this.stringifyAuthorityValue(event.title || event.name),
    };
    // A proposal with nothing to compare is not a decision the owner can make.
    if (!proposal.current && !proposal.proposed) return null;
    return proposal;
  }

  // Authority payloads come from scraped pages: coerce anything (object RRULE,
  // number, null) to a plain trimmed string before it reaches escapeHtml.
  stringifyAuthorityValue(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch (error) {
        return "";
      }
    }
    return String(value).trim();
  }

  // Scraped URLs are untrusted: only http(s) becomes a link, anything else
  // (javascript:, data:) is shown as escaped text so it can still be read.
  isSafeExternalUrl(url) {
    return /^https?:\/\/\S+$/i.test(String(url || "").trim());
  }

  formatIntentActionLabel(action) {
    const normalized = String(action || "").toLowerCase();
    if (normalized === "merge") return "MERGE";
    if (normalized === "new") return "NEW";
    if (normalized === "conflict") return "CONFLICT";
    if (normalized === "missing_calendar") return "MISSING_CALENDAR";
    if (normalized === "series_match") return "SERIES MATCH";
    if (normalized === "festival_match") return "FESTIVAL MATCH";
    return "OTHER";
  }

  formatWriteActionLabel(action) {
    const normalized = String(action || "").toLowerCase();
    if (normalized === "create") return "CREATE";
    if (normalized === "update") return "UPDATE";
    if (normalized === "skip") return "SKIP";
    if (normalized === "withheld") return "WITHHELD";
    if (normalized === "override") return "OVERRIDE";
    return "OTHER";
  }

  normalizeIntentAction(event) {
    const action = this.normalizeIntentActionBase(event);
    // Honest terminal state: a withheld series that MATCHED a saved series
    // is not NEW (and not a plain merge either — nothing will be written).
    // Display/summary intent only; normalizeMetricsIntentAction keeps the
    // base derivation so the metrics schema and its buckets are untouched.
    if (action && event && event._seriesMatch) return "series_match";
    // Same honest-terminal-state rule for a curated-festival umbrella:
    // nothing will be written (the curated dataset renders the festival), so
    // counting it as NEW would re-offer the umbrella every run.
    if (action && event && event._festivalMatch) return "festival_match";
    return action;
  }

  normalizeIntentActionBase(event) {
    const action = this.normalizeWriteAction(event);
    if (!action) return null;
    if (action !== "new") return action;

    const overrideUid =
      typeof event?.overrideUid === "string" ? event.overrideUid.trim() : "";
    const overrideRecurrenceId =
      typeof event?.overrideRecurrenceId === "string"
        ? event.overrideRecurrenceId.trim()
        : "";
    const hasOverrideIdentity = Boolean(overrideUid && overrideRecurrenceId);
    const hasSourceEvent = Boolean(event?._analysis?.sourceEvent);
    const reason = String(event?._analysis?.reason || "").toLowerCase();
    const reasonSuggestsOverride = reason.includes("override");

    if (hasOverrideIdentity || hasSourceEvent || reasonSuggestsOverride) {
      // Override creates are merge intent, even though calendar operation is "create".
      return "merge";
    }
    return "new";
  }

  normalizeMetricsIntentAction(event) {
    return this.normalizeIntentActionBase(event);
  }

  countMetricsActions(events) {
    const counts = this.createMetricsActionCounts();
    if (!Array.isArray(events)) return counts;
    events.forEach((event) => {
      const action = this.normalizeMetricsIntentAction(event);
      if (!action) return;
      if (Object.prototype.hasOwnProperty.call(counts, action)) {
        counts[action] += 1;
      } else {
        counts.other += 1;
      }
    });
    return counts;
  }

  countMetricsActionsByParser(events) {
    const countsByParser = {};
    if (!Array.isArray(events)) return countsByParser;
    events.forEach((event) => {
      const parserName = event?._parserConfig?.name || null;
      if (!parserName) return;
      if (!countsByParser[parserName]) {
        countsByParser[parserName] = this.createMetricsActionCounts();
      }
      const action = this.normalizeMetricsIntentAction(event);
      if (!action) return;
      if (
        Object.prototype.hasOwnProperty.call(countsByParser[parserName], action)
      ) {
        countsByParser[parserName][action] += 1;
      } else {
        countsByParser[parserName].other += 1;
      }
    });
    return countsByParser;
  }

  countMetricsCalendarActions(events) {
    const counts = this.createMetricsCalendarActionCounts();
    if (!Array.isArray(events)) return counts;
    events.forEach((event) => {
      const action = this.normalizeWriteAction(event);
      if (!action) return;
      if (action === "new") {
        counts.create += 1;
      } else if (action === "merge") {
        counts.update += 1;
      } else if (action === "conflict" || action === "missing_calendar") {
        counts.skip += 1;
      } else {
        counts.other += 1;
      }
    });
    return counts;
  }

  countMetricsCalendarActionsByParser(events) {
    const countsByParser = {};
    if (!Array.isArray(events)) return countsByParser;
    events.forEach((event) => {
      const parserName = event?._parserConfig?.name || null;
      if (!parserName) return;
      if (!countsByParser[parserName]) {
        countsByParser[parserName] = this.createMetricsCalendarActionCounts();
      }
      const counts = countsByParser[parserName];
      const action = this.normalizeWriteAction(event);
      if (!action) return;
      if (action === "new") {
        counts.create += 1;
      } else if (action === "merge") {
        counts.update += 1;
      } else if (action === "conflict" || action === "missing_calendar") {
        counts.skip += 1;
      } else {
        counts.other += 1;
      }
    });
    return countsByParser;
  }

  getMetricsStatus(results, errorsCount, warningsCount) {
    const errorTotal = Number.isFinite(errorsCount) ? errorsCount : 0;
    const warningTotal = Number.isFinite(warningsCount) ? warningsCount : 0;
    if (errorTotal > 0) {
      return "failed";
    }
    if (warningTotal > 0) {
      return "partial";
    }
    return "success";
  }

  // Compact per-run guard/AI/quality signals for the metrics record and the
  // results-UI health badge. All parsing/aggregation logic lives in
  // run-log-summary.js — this method only supplies the in-memory log text
  // (or a saved run's log text via logText) and the structured results.
  buildRunSignalsFromResults(results, logText = null) {
    try {
      const text =
        typeof logText === "string"
          ? logText
          : logger.getLogText({ mode: "full" });
      const summary = RunLogSummary.summarizeLogText(text);
      return RunLogSummary.buildRunSignals(summary, results);
    } catch (error) {
      console.log(
        `📱 Scriptable: Run signals extraction failed: ${error.message}`,
      );
      return null;
    }
  }

  buildMetricsRecord(results) {
    const runId =
      results?.savedRunId ||
      results?.sourceRunId ||
      results?.runId ||
      results?.summary?.runId ||
      null;
    if (!runId) {
      return null;
    }

    const finishedAt = new Date();
    const startedAt =
      this.runStartedAt instanceof Date ? this.runStartedAt : null;
    const durationMs = startedAt
      ? finishedAt.getTime() - startedAt.getTime()
      : null;
    const errorsCount = (results?.errors || []).length;
    const analyzedEvents = Array.isArray(results?.analyzedEvents)
      ? results.analyzedEvents
      : [];
    const parserResults = Array.isArray(results?.parserResults)
      ? results.parserResults
      : [];
    const runContext = results?.runContext || null;
    const triggerType =
      runContext?.type === "manual" || runContext?.type === "automated"
        ? runContext.type
        : "unknown";
    const actions = this.countMetricsActions(analyzedEvents);
    const actionsByParser = this.countMetricsActionsByParser(analyzedEvents);
    const plannedCalendarActions =
      this.countMetricsCalendarActions(analyzedEvents);
    const plannedCalendarActionsByParser =
      this.countMetricsCalendarActionsByParser(analyzedEvents);
    const allowExecutedCalendarActions =
      results?.config?.config?.dryRun === false;
    const rawExecutionCounts = allowExecutedCalendarActions
      ? this.lastExecutionActionCounts
      : null;
    const hasExecutionCounts = Boolean(
      rawExecutionCounts &&
      Number.isFinite(rawExecutionCounts.analyzed) &&
      rawExecutionCounts.analyzed === analyzedEvents.length,
    );
    const calendarActions = hasExecutionCounts
      ? {
          create: rawExecutionCounts.create || 0,
          update: rawExecutionCounts.update || 0,
          skip: rawExecutionCounts.skip || 0,
          failed: rawExecutionCounts.failed || 0,
          other: 0,
        }
      : plannedCalendarActions;
    const calendarActionsMode = hasExecutionCounts ? "executed" : "planned";
    const warningActionsCount =
      (actions.conflict || 0) +
      (actions.missing_calendar || 0) +
      (actions.other || 0);
    const warningsCount = (this.warnCount || 0) + warningActionsCount;

    const mergeDiffFieldsUpdated = analyzedEvents.reduce((sum, event) => {
      const updatedCount = event?._mergeDiff?.updated?.length || 0;
      return sum + updatedCount;
    }, 0);

    // Aggregates only (counts + milliseconds), never payloads — see
    // buildRunSignals in run-log-summary.js. Additive: old readers ignore it.
    const signals = this.buildRunSignalsFromResults(results);

    const totals = {
      total_events: results?.totalEvents || 0,
      raw_bear_events: results?.rawBearEvents || 0,
      final_bear_events: results?.bearEvents || 0,
      duplicates_removed: results?.duplicatesRemoved || 0,
      deduplicated_events: results?.deduplicatedEvents || 0,
      calendar_events: results?.calendarEvents || 0,
    };

    const parsers = parserResults.map((result) => {
      const parserName = result?.name || null;
      const parserType = result?.parserType || result?.config?.parser || null;
      const parserActions =
        parserName && actionsByParser[parserName]
          ? actionsByParser[parserName]
          : this.createMetricsActionCounts();
      const parserCalendarActions =
        parserName && plannedCalendarActionsByParser[parserName]
          ? plannedCalendarActionsByParser[parserName]
          : this.createMetricsCalendarActionCounts();
      return {
        parser_name: parserName,
        parser_type: parserType,
        url_count: Number.isFinite(result?.urlCount) ? result.urlCount : 0,
        total_events: result?.totalEvents || 0,
        raw_bear_events: result?.rawBearEvents || 0,
        final_bear_events: result?.bearEvents || 0,
        duplicates_removed: result?.duplicatesRemoved || 0,
        duration_ms: Number.isFinite(result?.durationMs)
          ? result.durationMs
          : null,
        actions: parserActions,
        calendar_actions: parserCalendarActions,
      };
    });

    return {
      schema_version: 2,
      run_id: runId,
      started_at: startedAt ? startedAt.toISOString() : null,
      finished_at: finishedAt.toISOString(),
      duration_ms: durationMs,
      trigger_type: triggerType,
      status: this.getMetricsStatus(results, errorsCount, warningsCount),
      environment:
        runContext?.environment ||
        this.runtimeContext?.environment ||
        "unknown",
      run_context: runContext,
      config_files: ["scraper-input.js", "scraper-cities.js"],
      run_file_path: this.getRunFilePath(runId),
      log_file_path: this.getLogFilePath(runId),
      metrics_file_path: this.getMetricsFilePath(),
      summary_file_path: this.getMetricsSummaryPath(),
      errors_count: errorsCount,
      warnings_count: warningsCount,
      totals,
      actions,
      calendar_actions: calendarActions,
      calendar_actions_mode: calendarActionsMode,
      merge_diff_fields_updated: mergeDiffFieldsUpdated,
      signals,
      parsers,
    };
  }

  // Source ledger (metrics/sources.ndjson + metrics/source-upcoming.json):
  // one line per run per website, the same shape the Mac writes from
  // web-adapter.appendSourceLedger. Idempotent per run id — an owner-review
  // execute re-saving a Mac run adds nothing.
  getSourceLedgerPath() {
    return this.fm.joinPath(this.metricsDir, "sources.ndjson");
  }

  getSourceUpcomingPath() {
    return this.fm.joinPath(this.metricsDir, "source-upcoming.json");
  }

  async appendSourceLedger(results, runId) {
    try {
      const core = typeof SharedCore !== "undefined" ? SharedCore : null;
      if (!core || typeof core.buildSourceLedger !== "function") return null;
      const fm = this.fm || FileManager.iCloud();
      const ledgerPath = this.getSourceLedgerPath();
      const upcomingPath = this.getSourceUpcomingPath();
      let existing = "";
      if (fm.fileExists(ledgerPath)) {
        fm.downloadFileFromiCloud(ledgerPath);
        existing = fm.readString(ledgerPath) || "";
      }
      if (runId && existing.includes(`"run_id":"${runId}"`)) {
        console.log(`📱 Scriptable: Source ledger already has run ${runId} — nothing to add`);
        return null;
      }
      let previousUpcoming = null;
      if (fm.fileExists(upcomingPath)) {
        fm.downloadFileFromiCloud(upcomingPath);
        try {
          previousUpcoming = JSON.parse(fm.readString(upcomingPath) || "null");
        } catch (_) {
          previousUpcoming = null;
        }
      }
      const built = core.buildSourceLedger(results, { runId, previousUpcoming, now: new Date() });
      if (!built.records.length) return built;
      const lines = built.records.map((record) => JSON.stringify(record)).join("\n") + "\n";
      const content = existing && !existing.endsWith("\n") ? `${existing}\n${lines}` : `${existing}${lines}`;
      fm.writeString(ledgerPath, content);
      fm.writeString(upcomingPath, JSON.stringify(built.upcoming));
      const trouble = built.records.filter((record) => record.status !== "ok" || record.vanished.length > 0).length;
      console.log(`📱 Scriptable: 📒 Source ledger +${built.records.length} host line(s) for run ${runId}${trouble ? ` — ${trouble} host(s) with trouble` : ""}`);
      return built;
    } catch (error) {
      console.log(`📱 Scriptable: Source ledger write failed: ${error && error.message ? error.message : error}`);
      return null;
    }
  }

  async appendMetricsRecord(record, retentionDays) {
    const fm = this.fm || FileManager.iCloud();
    const path = this.getMetricsFilePath();
    let existing = "";

    if (fm.fileExists(path)) {
      fm.downloadFileFromiCloud(path);
      existing = fm.readString(path) || "";
    }

    const retentionMs = (retentionDays || 0) * 24 * 60 * 60 * 1000;
    const cutoffMs = retentionMs > 0 ? Date.now() - retentionMs : null;
    const lines = existing.split("\n").filter((line) => line.trim().length > 0);
    const keptLines = [];

    let corruptLines = 0;
    lines.forEach((line) => {
      let parsed = null;
      try {
        parsed = JSON.parse(line);
      } catch (parseError) {
        // A single corrupt line (interrupted write, partial sync) must not
        // poison the whole file and block every future metrics append
        corruptLines += 1;
        return;
      }
      const finishedAtMs = parsed?.finished_at
        ? new Date(parsed.finished_at).getTime()
        : null;
      if (!Number.isFinite(finishedAtMs)) {
        // Keep records without a parseable finished_at; only retention pruning
        // is allowed to drop lines
        keptLines.push(line);
        return;
      }
      if (!cutoffMs || finishedAtMs >= cutoffMs) {
        keptLines.push(line);
      }
    });
    if (corruptLines > 0) {
      console.warn(
        `📱 Scriptable: Dropped ${corruptLines} corrupt metrics line(s) during append`,
      );
    }

    const line = JSON.stringify(record);
    keptLines.push(line);
    const newContent = `${keptLines.join("\n")}\n`;

    fm.writeString(path, newContent);
    console.log(`📱 Scriptable: ✓ Appended metrics to ${path}`);
  }

  createMetricsSummaryBucket() {
    return {
      runs: 0,
      statuses: { success: 0, partial: 0, failed: 0 },
      errors_count: 0,
      warnings_count: 0,
      duration_ms_total: 0,
      totals: {
        total_events: 0,
        raw_bear_events: 0,
        final_bear_events: 0,
        duplicates_removed: 0,
        deduplicated_events: 0,
        calendar_events: 0,
      },
      actions: this.createMetricsActionCounts(),
      calendar_actions: this.createMetricsCalendarActionCounts(),
      merge_diff_fields_updated: 0,
    };
  }

  createParserSummaryBucket() {
    return {
      runs: 0,
      duration_ms_total: 0,
      statuses: { success: 0, partial: 0, failed: 0 },
      totals: {
        total_events: 0,
        raw_bear_events: 0,
        final_bear_events: 0,
        duplicates_removed: 0,
      },
      actions: this.createMetricsActionCounts(),
      calendar_actions: this.createMetricsCalendarActionCounts(),
    };
  }

  createParserSummaryGroup() {
    return {
      totals: this.createParserSummaryBucket(),
      by_day: {},
      by_month: {},
    };
  }

  applyMetricsRecordToBucket(bucket, record) {
    bucket.runs += 1;
    if (bucket.statuses && record.status) {
      bucket.statuses[record.status] =
        (bucket.statuses[record.status] || 0) + 1;
    }
    bucket.errors_count += record.errors_count || 0;
    bucket.warnings_count += record.warnings_count || 0;
    bucket.duration_ms_total += record.duration_ms || 0;

    Object.keys(bucket.totals).forEach((key) => {
      bucket.totals[key] += record.totals?.[key] || 0;
    });

    Object.keys(bucket.actions).forEach((key) => {
      bucket.actions[key] += record.actions?.[key] || 0;
    });
    if (!bucket.calendar_actions) {
      bucket.calendar_actions = this.createMetricsCalendarActionCounts();
    }
    Object.keys(bucket.calendar_actions).forEach((key) => {
      bucket.calendar_actions[key] += record.calendar_actions?.[key] || 0;
    });

    bucket.merge_diff_fields_updated += record.merge_diff_fields_updated || 0;
  }

  applyParserRecordToBucket(bucket, parserRecord, runStatus) {
    bucket.runs += 1;
    bucket.duration_ms_total += parserRecord.duration_ms || 0;
    if (!bucket.statuses) {
      bucket.statuses = { success: 0, partial: 0, failed: 0 };
    }
    const normalizedStatus = String(runStatus || "").toLowerCase();
    if (
      Object.prototype.hasOwnProperty.call(bucket.statuses, normalizedStatus)
    ) {
      bucket.statuses[normalizedStatus] += 1;
    }

    Object.keys(bucket.totals).forEach((key) => {
      bucket.totals[key] += parserRecord?.[key] || 0;
    });

    Object.keys(bucket.actions).forEach((key) => {
      bucket.actions[key] += parserRecord.actions?.[key] || 0;
    });
    if (!bucket.calendar_actions) {
      bucket.calendar_actions = this.createMetricsCalendarActionCounts();
    }
    Object.keys(bucket.calendar_actions).forEach((key) => {
      bucket.calendar_actions[key] += parserRecord.calendar_actions?.[key] || 0;
    });
  }

  async updateMetricsSummary(record) {
    const fm = this.fm || FileManager.iCloud();
    const summaryPath = this.getMetricsSummaryPath();
    let summary = null;

    if (fm.fileExists(summaryPath)) {
      fm.downloadFileFromiCloud(summaryPath);
      const summaryText = fm.readString(summaryPath);
      summary = JSON.parse(summaryText);
      if (!summary || typeof summary !== "object") {
        throw new Error("Metrics summary is invalid");
      }
    } else {
      summary = {
        version: 2,
        updated_at: null,
        totals: this.createMetricsSummaryBucket(),
        by_day: {},
        by_month: {},
        by_parser_name: {},
        by_parser_type: {},
      };
    }

    const dayKey = record.finished_at.slice(0, 10);
    const monthKey = record.finished_at.slice(0, 7);

    summary.updated_at = new Date().toISOString();
    if (!summary.totals) summary.totals = this.createMetricsSummaryBucket();
    this.applyMetricsRecordToBucket(summary.totals, record);

    summary.by_day = summary.by_day || {};
    if (!summary.by_day[dayKey])
      summary.by_day[dayKey] = this.createMetricsSummaryBucket();
    this.applyMetricsRecordToBucket(summary.by_day[dayKey], record);

    summary.by_month = summary.by_month || {};
    if (!summary.by_month[monthKey])
      summary.by_month[monthKey] = this.createMetricsSummaryBucket();
    this.applyMetricsRecordToBucket(summary.by_month[monthKey], record);

    summary.by_parser_name = summary.by_parser_name || {};
    summary.by_parser_type = summary.by_parser_type || {};

    record.parsers.forEach((parserRecord) => {
      if (parserRecord.parser_name) {
        if (!summary.by_parser_name[parserRecord.parser_name]) {
          summary.by_parser_name[parserRecord.parser_name] =
            this.createParserSummaryGroup();
        }
        const parserGroup = summary.by_parser_name[parserRecord.parser_name];
        this.applyParserRecordToBucket(
          parserGroup.totals,
          parserRecord,
          record.status,
        );
        if (!parserGroup.by_day[dayKey])
          parserGroup.by_day[dayKey] = this.createParserSummaryBucket();
        this.applyParserRecordToBucket(
          parserGroup.by_day[dayKey],
          parserRecord,
          record.status,
        );
        if (!parserGroup.by_month[monthKey])
          parserGroup.by_month[monthKey] = this.createParserSummaryBucket();
        this.applyParserRecordToBucket(
          parserGroup.by_month[monthKey],
          parserRecord,
          record.status,
        );
      }

      if (parserRecord.parser_type) {
        if (!summary.by_parser_type[parserRecord.parser_type]) {
          summary.by_parser_type[parserRecord.parser_type] =
            this.createParserSummaryGroup();
        }
        const parserTypeGroup =
          summary.by_parser_type[parserRecord.parser_type];
        this.applyParserRecordToBucket(
          parserTypeGroup.totals,
          parserRecord,
          record.status,
        );
        if (!parserTypeGroup.by_day[dayKey])
          parserTypeGroup.by_day[dayKey] = this.createParserSummaryBucket();
        this.applyParserRecordToBucket(
          parserTypeGroup.by_day[dayKey],
          parserRecord,
          record.status,
        );
        if (!parserTypeGroup.by_month[monthKey])
          parserTypeGroup.by_month[monthKey] = this.createParserSummaryBucket();
        this.applyParserRecordToBucket(
          parserTypeGroup.by_month[monthKey],
          parserRecord,
          record.status,
        );
      }
    });

    fm.writeString(summaryPath, JSON.stringify(summary));
    console.log(`📱 Scriptable: ✓ Updated metrics summary at ${summaryPath}`);
  }

  // Log helpers (prefer user's file logger)
  resolveLogConfig(config) {
    const configRoot = config?.config || {};
    const logging = config?.logging || configRoot.logging || {};
    const mode = String(
      logging.mode || configRoot.logMode || "tail",
    ).toLowerCase();
    const maxLines = Number.isFinite(logging.maxLines)
      ? logging.maxLines
      : Number.isFinite(configRoot.logMaxLines)
        ? configRoot.logMaxLines
        : DEFAULT_CAPTURE_LOG_MAX_LINES;
    const maxBytes = Number.isFinite(logging.maxBytes)
      ? logging.maxBytes
      : Number.isFinite(configRoot.logMaxBytes)
        ? configRoot.logMaxBytes
        : DEFAULT_CAPTURE_LOG_MAX_BYTES;
    const displayMaxLines = Number.isFinite(logging.displayMaxLines)
      ? logging.displayMaxLines
      : Number.isFinite(configRoot.logDisplayMaxLines)
        ? configRoot.logDisplayMaxLines
        : DEFAULT_DISPLAY_LOG_MAX_LINES;
    return { mode, maxLines, maxBytes, displayMaxLines };
  }

  applyLogConfig(config) {
    const logConfig = this.resolveLogConfig(config);
    let captureMode = "all";
    if (["summary", "off", "none"].includes(logConfig.mode)) {
      captureMode = "none";
    } else if (["errors", "error"].includes(logConfig.mode)) {
      captureMode = "errors";
    }
    logger.configure({
      maxLines: logConfig.maxLines,
      maxBytes: logConfig.maxBytes,
      captureMode,
    });
  }

  resolveLogOutputMode(logConfig, results) {
    const mode = String(logConfig.mode || "tail").toLowerCase();
    if (["summary", "off", "none"].includes(mode)) {
      return "summary";
    }
    if (["errors", "error", "errors-only"].includes(mode)) {
      return "errors";
    }
    if (
      ["failures", "failure", "failures-only", "failure-only"].includes(mode)
    ) {
      const hasErrors = (results?.errors || []).length > 0;
      return hasErrors ? "full" : "summary";
    }
    return "full";
  }

  getRunIdForLogs(results) {
    return (
      results?.sourceRunId ||
      results?.savedRunId ||
      results?.runId ||
      results?.summary?.runId ||
      null
    );
  }

  normalizeAiPromptEntry(entry, fallbackPass = "extraction") {
    if (!entry || typeof entry !== "object") return null;
    const prompt = typeof entry.prompt === "string" ? entry.prompt : "";
    if (!prompt) return null;
    const pass =
      String(entry.pass || fallbackPass || "extraction").trim() || "extraction";
    const model = String(entry.model || "").trim();
    const endpoint = String(entry.endpoint || "").trim();
    const chars = Number.isFinite(Number(entry.chars))
      ? Number(entry.chars)
      : prompt.length;
    return { pass, model, endpoint, chars, prompt };
  }

  dedupeAiPromptEntries(entries) {
    if (!Array.isArray(entries)) return [];
    const seen = new Set();
    const deduped = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const promptText = String(entry.prompt || "");
      const promptFingerprint = `${promptText.length}:${promptText.slice(0, 120)}:${promptText.slice(-120)}`;
      const key = `${entry.pass || ""}::${entry.model || ""}::${promptFingerprint}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(entry);
    }
    return deduped;
  }

  extractAiPromptsFromLogText(logText) {
    const text = typeof logText === "string" ? logText : "";
    if (!text) return [];
    const lines = text.split(/\r?\n/);
    const promptHeaderRegex =
      /🤖 AI Web: Full prompt(?: \(([^)]+)\))?(?: \((\d+) chars\))?/;
    const nextLogEntryRegex =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[[A-Z]+\] /;
    const prompts = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const headerMatch = line.match(promptHeaderRegex);
      if (!headerMatch) continue;

      const pass =
        String(headerMatch[1] || "extraction").trim() || "extraction";
      const chars = Number.isFinite(Number(headerMatch[2]))
        ? Number(headerMatch[2])
        : null;
      const promptLines = [];
      let cursor = i + 1;
      while (cursor < lines.length) {
        const candidate = lines[cursor];
        if (
          candidate.match(nextLogEntryRegex) ||
          candidate.includes("🤖 AI Web: Full prompt")
        ) {
          break;
        }
        promptLines.push(candidate);
        cursor += 1;
      }
      i = cursor - 1;
      const prompt = promptLines.join("\n").trim();
      if (!prompt) continue;
      prompts.push({
        pass,
        model: "",
        endpoint: "",
        chars: chars || prompt.length,
        prompt,
      });
    }

    return prompts;
  }

  loadAiPromptsForDisplay(results, logInfo = null) {
    const collected = [];
    const events = Array.isArray(results?.analyzedEvents)
      ? results.analyzedEvents
      : [];
    events.forEach((event) => {
      const eventPrompts = Array.isArray(event?._aiPrompts)
        ? event._aiPrompts
        : [];
      eventPrompts.forEach((entry) => {
        const normalized = this.normalizeAiPromptEntry(entry);
        if (normalized) {
          collected.push(normalized);
        }
      });
    });

    if (
      collected.length === 0 &&
      logInfo?.exists &&
      typeof logInfo.text === "string"
    ) {
      this.extractAiPromptsFromLogText(logInfo.text).forEach((entry) => {
        const normalized = this.normalizeAiPromptEntry(entry);
        if (normalized) {
          collected.push(normalized);
        }
      });
    }

    const prompts = this.dedupeAiPromptEntries(collected);
    return {
      count: prompts.length,
      prompts,
    };
  }

  async loadRunLogsForDisplay(results) {
    const runId = this.getRunIdForLogs(results);
    if (!runId) {
      return { runId: null, exists: false, reason: "missing-run-id" };
    }
    const logPath = this.getLogFilePath(runId);
    if (!logPath) {
      return { runId, exists: false, reason: "missing-log-path" };
    }
    const fm = this.fm || FileManager.iCloud();
    if (!fm.fileExists(logPath)) {
      return { runId, exists: false, reason: "missing-log-file" };
    }

    try {
      // Bounded download: an undownloaded iCloud log (Mac-written) must not
      // hang the results screen — skip the log section instead.
      const download = await ScriptableAdapter.downloadFileBounded(
        fm,
        logPath,
        this.savedFileDownloadTimeoutMs,
      );
      if (!download.ok && download.timedOut) {
        console.log(
          `📱 Scriptable: Log for run ${runId} is still syncing from iCloud after ${this.savedFileDownloadTimeoutMs}ms — skipping log display`,
        );
        return { runId, exists: false, reason: "icloud-sync-pending" };
      }
      if (!download.ok && download.error) {
        console.log(
          `📱 Scriptable: Log iCloud download failed: ${download.error}`,
        );
      }
      const content = fm.readString(logPath);
      if (!content || !content.trim()) {
        return { runId, exists: false, reason: "empty-log-file" };
      }
      let lines = content.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines = lines.slice(0, -1);
      }
      const totalLines = lines.length;
      const logConfig = this.resolveLogConfig(results?.config || {});
      const maxLines =
        Number.isFinite(logConfig.displayMaxLines) &&
        logConfig.displayMaxLines > 0
          ? logConfig.displayMaxLines
          : DEFAULT_DISPLAY_LOG_MAX_LINES;
      let displayLines = lines;
      let truncated = false;
      if (lines.length > maxLines) {
        displayLines = lines.slice(lines.length - maxLines);
        truncated = true;
      }
      const text = displayLines.join("\n");
      return {
        runId,
        exists: true,
        text,
        // Untruncated log content for the run-insight summary (parsed, never
        // embedded in the HTML — only summary lines end up in the display).
        fullText: content,
        totalLines,
        shownLines: displayLines.length,
        truncated,
      };
    } catch (e) {
      console.log(`📱 Scriptable: Failed to read log file: ${e.message}`);
      return { runId, exists: false, reason: "read-failed" };
    }
  }

  getLogFilePath(runId) {
    if (!runId) {
      return null;
    }
    return this.fm.joinPath(this.logsDir, `${runId}.log`);
  }

  // ---------------------------------------------------------------------------
  // UI-phase log checkpoints.
  //
  // FileLogger keeps every line in MEMORY (its `entries` array) and only ever
  // touches disk when something asks it to — getLogText() → fm.writeString().
  // In a run that finishes, that happens exactly once, in appendLogSummary,
  // AFTER the results sheet has been dismissed. There is no incremental write.
  //
  // So when the sheet HANGS — the failure being chased here: no sheet appears,
  // present() never returns, the script is force-quit — every line emitted from
  // "Presenting results UI..." onwards dies in memory. That is:
  //   • the liveness-beacon verdict ("rendered on device" / "never reported
  //     liveness") — the single most diagnostic line in the whole run, because
  //     it is the only evidence of whether WebKit ever ran the page at all
  //   • the page-arming and "Results page N of M" lines
  //   • every bear-override tap and venue-queue copy the owner made
  //   • the calendar-execution prompt and its outcome
  // A hang therefore destroyed precisely the evidence needed to explain the
  // hang, and the saved log stopped on the same line the owner was already
  // pasting in by hand. Persisting the run before the UI fixed the DATA loss;
  // this fixes the EVIDENCE loss.
  //
  // THE MECHANISM THAT MAKES IT POSSIBLE: a WebView's shouldAllowRequest
  // handler runs WHILE the sheet is presented — it fires on every tap, long
  // before `await webView.present(true)` resolves. Anything flushed from
  // inside one is already on disk when a later hang or force-quit arrives, so
  // a killed run loses at most the handful of lines since the last checkpoint.
  //
  // This writes the SAME file appendLogSummary rewrites at the end (same run
  // id, same path, whole buffer via writeString), so checkpointing never
  // produces a second log — the final write simply supersedes the last
  // checkpoint. Silent on success after the first announcement: every
  // console.log here would itself land in the buffer being written.
  getLogCheckpointPath(results) {
    const runId = this.getRunIdForLogs(results);
    if (runId) {
      return this.getLogFilePath(runId);
    }
    // No run id yet — the run has not been saved, so there is nothing to name
    // the file after. Checkpoints still have to land somewhere, so they go to
    // one fixed file that each run overwrites. It is only ever read when a run
    // died before it could be saved, which is exactly the case it exists for.
    return this.fm.joinPath(this.logsDir, "ui-phase-checkpoint.log");
  }

  // Write the log buffer to disk mid-review. Throttled unless `force`.
  // NEVER throws: a checkpoint failing is a lost diagnostic, while a throw out
  // of shouldAllowRequest would break the sheet the owner is standing in front
  // of. Returns whether a write actually happened (tests assert on it).
  flushLogCheckpoint(results, options = {}) {
    try {
      // Redisplaying a saved run: getRunIdForLogs would resolve to that run's
      // sourceRunId, and checkpointing would overwrite a historical log with
      // this session's buffer. Never write during display mode — the same rule
      // displayResults already applies to appendLogSummary.
      if (!results || results._isDisplayingSavedRun) return false;
      const force = options.force === true;
      const now = Date.now();
      if (
        !force &&
        Number.isFinite(this._lastLogCheckpointAt) &&
        now - this._lastLogCheckpointAt <
          ScriptableAdapter.LOG_CHECKPOINT_MIN_INTERVAL_MS
      ) {
        return false;
      }
      const fm = this.fm;
      if (!fm) return false;
      const logPath = this.getLogCheckpointPath(results);
      if (!logPath) return false;
      if (!this._logCheckpointAnnounced) {
        // Announced BEFORE the buffer is read, so the first checkpoint file
        // says where checkpoints are going. Once per run — this line is itself
        // a log line, and one per flush would grow the file it is describing.
        this._logCheckpointAnnounced = true;
        console.log(
          `📱 Scriptable: 🧷 Checkpointing the run log to ${logPath} while the results UI is open — a hang or force-quit now keeps everything up to the last tap.`,
        );
      }
      // Always the full buffer: a checkpoint only ever gets read when the run
      // died at the UI, and a trimmed one would drop the beacon verdicts. The
      // buffer is byte-capped (FileLogger maxBytes), so this rewrite is bounded.
      const content = logger.getLogText({ mode: "full" });
      if (!content) return false;
      if (!fm.fileExists(this.logsDir)) {
        fm.createDirectory(this.logsDir, true);
      }
      fm.writeString(logPath, content);
      this._lastLogCheckpointAt = now;
      return true;
    } catch (e) {
      if (!this._logCheckpointFailed) {
        this._logCheckpointFailed = true;
        try {
          console.log(
            `📱 Scriptable: Log checkpoint failed (the review continues, the final log write is unaffected): ${e.message}`,
          );
        } catch (_) {
          /* even the complaint is optional */
        }
      }
      return false;
    }
  }

  async appendLogSummary(results, options = {}) {
    try {
      // options.runIdOverride: the reviewed-run execute path writes its log
      // under "<runId>-review-<stamp>" — writeString would otherwise
      // REPLACE the Mac run's own log with this session's short buffer.
      const runId =
        (typeof options.runIdOverride === "string" && options.runIdOverride) ||
        results?.savedRunId ||
        results?.sourceRunId ||
        results?.runId ||
        results?.summary?.runId ||
        null;
      const runContext = results?.runContext || null;
      const logPath = this.getLogFilePath(runId);
      if (!logPath) {
        console.log("📱 Scriptable: Skipping log write (missing runId)");
        return;
      }
      const summary = {
        timestamp: new Date().toISOString(),
        runId,
        runContext,
        totals: {
          totalEvents: results.totalEvents || 0,
          bearEvents: results.bearEvents || 0,
          calendarEvents: results.calendarEvents || 0,
          errors: (results.errors || []).length,
        },
      };
      const summaryLine = `${new Date().toISOString()} - ${JSON.stringify(summary)}`;
      const logConfig = this.resolveLogConfig(results?.config || {});
      const outputMode = this.resolveLogOutputMode(logConfig, results);
      const logText = logger.getLogText({ mode: outputMode });
      const content = logText
        ? `${summaryLine}\n${logText}`
        : `${summaryLine}\n`;

      const fm = this.fm || FileManager.iCloud();
      if (!fm.fileExists(this.logsDir)) {
        fm.createDirectory(this.logsDir, true);
      }

      // writeString, not append: the pre-UI pass writes the run so far and the
      // post-review pass overwrites it with the complete log, so calling this
      // twice never duplicates a line.
      fm.writeString(logPath, content);
      if (options.preUi) {
        console.log(
          `📱 Scriptable: 💾 Log for run ${runId} written to ${logPath} before the results UI (rewritten in full after review).`,
        );
      } else {
        console.log(`📱 Scriptable: Successfully wrote log to ${logPath}`);
      }
    } catch (e) {
      console.log(`📱 Scriptable: Failed to append log: ${e.message}`);
    }
  }
}

// Scriptable-specific CalendarEvent fields that must not be written to notes.
// Passed to SharedCore via options.additionalExcludedFields so that shared-core.js
// stays free of iOS-only API knowledge.
// Throttle for UI-phase log checkpoints (see flushLogCheckpoint).
// getLogText() + writeString() rewrite the WHOLE buffer, so an unthrottled
// flush-per-line would be O(n^2) over a run. Measured at the 1 MB byte cap
// (7,462 entries, 976 KB written): 0.16 ms to join + 0.14 ms to write, ~0.30 ms
// per flush on a Mac; the phone's iCloud FileManager is slower but the same
// shape. 250 ms therefore caps throttled traffic at ~4 writes/second — far
// under any tap rate a human produces — while costing nothing that matters,
// and every line the owner actually needs is forced past it anyway (below).
ScriptableAdapter.INBOX_FETCH_CAP = 20;
ScriptableAdapter.DATA_FOLDER_BOOKMARK = "chunky-dad-data";
ScriptableAdapter.INBOX_FETCH_GAP_MS = 3000;
ScriptableAdapter.INBOX_SETTLE_MS = 4000;
ScriptableAdapter.LOG_CHECKPOINT_MIN_INTERVAL_MS = 250;

// Bridge actions whose line must reach disk immediately, throttle or not.
// Beacons are the reason this whole thing exists: the beacon verdict is the
// only proof of whether WebKit ran the page, and it is worthless if the hang
// that follows eats it. Bear overrides and venue copies are the owner's review
// decisions — those go on disk as he makes them, not when the sheet closes.
// Everything else (page arming, map/ICS/log/prompt taps) is repeatable noise
// and rides the throttle.
ScriptableAdapter.LOG_CHECKPOINT_FORCED_ACTIONS = new Set([
  "beacon",
  "mark-bear",
  "mark-not-bear",
  "copy-venue",
]);

ScriptableAdapter.NOTES_EXCLUDED_FIELDS = new Set([
  "identifier",
  "availability",
  "timeZone",
  "calendar",
  "addRecurrenceRule",
  "removeAllRecurrenceRules",
  "save",
  "remove",
  "presentEdit",
  "_staticFields",
  "searchStartDate",
  "searchEndDate",
]);

// The run-log console tee: appends (level, args) into this module's singleton
// FileLogger — the same buffer captureConsole() fills — so the orchestrator can
// route other modules' per-module consoles into the saved run log.
function getConsoleTee() {
  return logger.getConsoleTee();
}

// Export for Scriptable environment (FileLogger exported for tests)
module.exports = { ScriptableAdapter, FileLogger, getConsoleTee };
