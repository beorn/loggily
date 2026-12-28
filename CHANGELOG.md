# Changelog

## 0.15.1 — 2026-12-28

- Worker logs and `writeSpan` now follow the default logger’s field redaction rules. JSON output keeps working when a value can’t be formatted, and timed file writes report failures.

## 0.15.0 — 2026-12-28

- **Changed: a log file shared by several processes** (`LOG_FILE`) is rotated by its size on disk, one rotation at a time.
- **Fixed:** a rotation lock that is old and can't be removed counts as a failed rotation, not as a busy one.

## 0.14.0

Not yet published: 0.14.0 is one coordinated breaking release (ADR-0031, one observability path), and later changes
for it land under this heading before it goes to npm.

- **Added: one crash handler.** `installCrashHandler({ logger, restore?, closers?, timeoutMs? })`, server-side only and tested under Bun (Node untested), called
  once by a process entry (a second install throws). On `uncaughtException` or `unhandledRejection` it runs the
  owner's synchronous `restore`, writes one `fatal` record with event name `exception` through the entry's logger,
  gives the owner's async `closers` and the stdout/stderr drain one shared budget (default 2000 ms), then exits 1. A
  level filter that suppresses `fatal` is not overridden: the handler writes one plain line to stderr saying so. A
  closer or drain that fails or runs out of budget also gets one plain stderr line. Only the async steps are
  time-bounded.
- **Breaking: one exception shape.** A logged Error is written as OpenTelemetry's exception attributes, flat in the
  record: `exception.type`, `exception.message`, `exception.stacktrace`, `error.type` (the error's code when it is a
  nonempty string, else its name), and `code.function.name`, `code.file.path`, `code.line.number` for the top stack
  frame, omitted when unknown. Causes, up to three, are `Caused by:` text in `exception.stacktrace`; an error's code is
  a `code:` line there too.
  - **Deleted:** the flat `error_type`, `error_message`, `error_stack`, `error_code` and `error_cause` fields, the
    nested `{name, message, stack, code, cause}` object `safeStringify` wrote for an Error, and the `serializeCause`
    export.
  - An Error passed inside the data (`log.warn("failed", { error })`) is the record's exception when no Error argument
    was given: the first own top-level one, on a copy of the data, unless its key is secret, which redaction replaces
    whole as before. Any other Error in a record is written as the same text: stack, code and causes.
  - A worker's console Error crosses to the main thread as these attributes (`WorkerConsoleMessage.exception`), not as
    a plain `{name, message, stack}` object.

- **Added: a line sink on a file path.** `openLineSink({ path })` opens the file for append, writes one line and closes
  it, for every line, so a line written after the file was renamed (a log rotated) lands in the new file at that path.
  It suits rare lines that must reach a log some other writer rotates: the km daemon's watchdog writes its kill line to
  daemon.log this way (km 38943). A drop marker and its line now go out in one write.

## 0.13.1

- A regular-file writer whose last byte is not LF sends one leading newline
  with the first record, in the same append. The torn tail stays. An empty
  file, a file that already ends in LF, and a std-stream descriptor are
  unchanged. A failed stat or read of a regular file fails the open and
  names the path. Other paths, including /dev/null, append as before.

- `DEBUG` namespace patterns filter debug and trace output without hiding info,
  warn, or error records from other namespaces when allowed by `LOG_LEVEL`.
  This also applies to configured pipelines inheriting `DEBUG`; explicit `ns`
  filters still select namespaces at every level.

## 0.13.0

- **A line sink that never parks its producers** — the Node entry gains the
  `loggily/sink` subpath. `openLineSink({ fd })` moves the one blocking write
  to a writer worker: producers post whole lines over a MessagePort and return
  at once, a shared byte counter bounds what is pending, and a line past the
  bound is dropped and counted; the next line written says how many were
  dropped and for how long the fd was blocked; a non-blocking fd's EAGAIN
  is waited out on the writer's thread, never thrown. `postSinkLine` references
  nothing outside itself, so a worker built from source can embed it, and
  `producer()` hands a transferable port to another thread. Built for a
  long-lived Bun service whose stderr is a supervisor's capture (km 25947):
  once ~10 KB sits unread on a pty, every in-process write parks its thread.
- **The owner hears when the writer dies** — `openLineSink({ onWriterGone })`
  is called once, with the reason, for a failed write (EPIPE: the reader is
  gone) or an exit the sink did not ask for, never for `close()`, and before
  the sink's own notice, which goes to the fd that just failed and on a
  blocking fd can park the caller. So this is the signal that arrives; an
  owner with a file writer beside the sink says so there.
- **A full non-blocking fd is waited out with a bounded backoff** — the
  writer's EAGAIN wait starts at 2 ms, doubles to 50 ms while nothing moves,
  and returns to 2 ms on progress.
- **One line writer for everything bound for fd 2** — `setStderrLineWriter()`
  on the main entry routes the terminal console sinks (both formats), the
  `"stderr"` output by name or by the process's own stream, spans and
  the pipeline guard's own reports through one function,
  so a process that opened a sink owns its stderr with one call; `null`
  restores the direct path. The sink's first-drop clock counts seconds since
  the sink opened, so its marker stays right past January 2038.
- **`writeStderrLine(text)`** on the main entry puts one line on the same
  route: the line writer when one is set, else the direct path. Not gated by
  level or namespace and independent of every output, for a report that a
  logger's own output just failed (km 29702).
- **Removed `writeToConsole`**, an export off the entry that nothing called.

## 0.12.0

- Add `setDefaultOutput()` so pipeline-less library loggers can use a host logger's output, level, and lifetime.
- Build before packing so a clean checkout ships the compiled package.

## 0.11.0

- **Drain final CLI output** — the Node entry exports `drainOutput()` to
  finish stdout and stderr before the caller exits. It waits for every
  selected stream and rejects with the first original failure; the caller
  keeps control of the exit status. The browser entry does not export it.

- **Console defaults** — console timestamps use local time; JSON timestamps
  stay in UTC. `NODE_ENV=production` no longer changes the default output
  format; set `LOG_FORMAT=json` to request JSON explicitly.

- **Shared verbosity calculation** — `resolveVerbosityLevel()` adjusts a
  base logging level by verbose and quiet counts using the canonical level
  order, bounded at trace and silent.

- **Trace header input** — `traceparent()` accepts an object with `id` and
  `traceId`; callers no longer need to provide unrelated span fields.

- **`debug`-package globs match** — a pattern with a `*` that is neither the
  bare `*` nor a trailing `:*` (`DEBUG='yrd*'`) fell through to the literal
  branch of the matcher, so it named a namespace called `yrd*` and matched
  nothing; and because an include list that matches nothing admits nothing at
  any level, it silently blanked every row, ERROR rows included, while the docs
  promised `debug`-compatible patterns (measured 2026-09-01 on a merge-queue
  pass log that came back empty). `*` now matches any run of characters
  anywhere in a pattern, as in `debug`: `yrd*` admits `yrd`, `yrd:cli` and
  `yrdx`; `app:*:query` admits `app:db:query`. Bare names, `name:*` and `*`
  are unchanged.

- **Console output goes to stderr** — the terminal console sink routed `info`
  and `debug` through `console.info` and `console.debug`, which Node writes to
  STDOUT. Diagnostics therefore shared the stream that carries a command's
  answer: one INFO line and `cmd --json | jq` reads a SyntaxError instead of a
  result. Every level now reaches stderr — `console.warn` for `warn`,
  `console.error` for the rest, those being the only two stderr-writing console
  methods — so `warn` and `error` are unchanged and `trace`, `debug` and `info`
  move. The level is still rendered in the prefix (`INFO`, `DEBUG`).
  The BROWSER sink is deliberately unchanged: DevTools has no stdout/stderr
  split, and `console.info`/`console.debug` are what drive its level filter and
  `%c` rendering.

  **Migration.** Code that asserts which console METHOD a level uses should
  assert `console.error`, or read the level from the rendered prefix. Consumers
  that suppressed the console sink to keep stdout clean — a private
  `routeLogsToStderr()`, or an unconditional `setSuppressConsole(true)` in a
  process whose stdout is a protocol — can drop the workaround and get their
  diagnostics back on stderr.

- **Removed `.logger()`** — use `.child()`. Mechanically equivalent — the
  alias was a one-line delegate to `.child()`. Removed so child-logger
  creation has one canonical method, not two.
- **Removed the `SpannedLogger` type** — use `ConditionalLogger`.
  `SpannedLogger` was a pure type alias (`type SpannedLogger =
  ConditionalLogger`), unreferenced anywhere in the codebase and never
  exported from the browser entry point.
- **Identifier-safe redaction** — ordinary mixed-case paths, branch names,
  session ids, and other opaque identifiers are no longer classified as
  credentials by shape alone. Known Bearer, `sk-…`, AWS access-key, and
  32-character hex forms remain redacted, as do values under credential-bearing
  structured keys.
- **Default redaction plugin** — `createLogger()` now composes
  `withRedaction()` through the existing
  logger-plugin pipeline and replaces common credential keys and recognized
  credential forms before stages, branches, console, file, or global-writer
  outputs. It handles circular structured data, errors, raw arguments, and
  spans in both Node and browser builds without mutating source events. Custom
  factories built from `baseCreateLogger()` can opt in with the same plugin.

## 0.10.2

- **`createFileWriter` std-stream paths** — `/dev/stdout`, `/dev/stderr`,
  `/dev/fd/N`, `/proc/self/fd/N` now bind the already-open descriptor
  instead of `openSync(path, "a")`, which works on macOS but throws ENXIO
  on Linux whenever the stream is a pipe (CI runners). Fixes the
  `DEBUG_LOG=/dev/stderr` diagnostic recipe under CI; borrowed std fds are
  never closed by `close()`.

## 0.10.0

- **Removed `addWriterFor`** — use `addWriter({ ns: pattern }, writer)`.
  Mechanically equivalent — the alias was a one-line delegate. All
  consumers migrated in 0.9.0; removed here so the API surface has one
  way to register a writer, not two.

## 0.9.0

- **`addWriter` unified overload** — `addWriter(writer)` (catch-all) and
  `addWriter({ ns, level }, writer)` (scoped) are now one primitive. The
  config object accepts `ns` (DEBUG-style glob, including arrays + excludes)
  and `level` (records below the level skip the writer). One mental model
  for catch-all + namespace-scoped + level-scoped registration.
- **`addWriterFor` deprecated** — kept as a one-line alias delegating to
  `addWriter({ ns: pattern }, writer)`. Removed in 0.10.0.

## 0.8.0

- **OpenTelemetry bridge** — new `loggily/otel` subpath with `toOtel()` stage
- **Metrics** — `{ metrics: true }` in config creates a collector on `log.metrics` (p50/p95/p99)
- **Writable default flipped** — `{ write }` objects receive raw Events by default; Node streams auto-detect to strings
- **Config-based tracing** — `TRACE_ID_FORMAT`, `TRACE_SAMPLE_RATE` env vars and `{ idFormat, sampleRate }` config keys replace global setters
- **Worker rewrite** — `workerTransportStage(postMessage)` replaces custom protocol
- **Plugin decomposition** — `withSpans()` extracted as composable plugin; `PluginCtx` for inter-plugin communication
- **Console.bind** — restores browser DevTools source locations
- **Error.cause** — serialized automatically (up to 3 levels)
- **Namespace-aware gating** — `DEBUG=myapp:db` enables debug only for matching namespaces
- **Removed** ambient metrics collector (side-effect import)
- **Deprecated** `setIdFormat()`, `setSampleRate()`, `spanStats()`, `spanSummary()`
- **Docs** — new domain loggily.dev, Destinations guide, OTEL/Metrics pages

## 0.7.0

- Pipeline-based config arrays
- Typed `ConfigElement` union
- `withEnvDefaults()` composable plugin
- Legacy API deprecation (setLogLevel, enableSpans, etc.)
