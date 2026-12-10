/**
 * loggily v2 — Structured logging with spans
 *
 * One import. Objects configure. Arrays branch. Values write.
 */

export {
  // Core API
  createLogger,
  baseCreateLogger,
  createTestLogger,
  pipe,
  type LoggerFactory,
  type LoggerPlugin,
  type PluginCtx,
  // Plugins
  withSpans,
  withEnvDefaults,
  withConfigMetrics,
  // Types
  type ConditionalLogger,
  type Logger,
  type SpanLogger,
  type SpanData,
  type LazyMessage,
  type LazyProps,
  type Event,
  type LogEvent,
  type SpanEvent,
  type Stage,
  type LogLevel,
  type OutputLogLevel,
  type LogFormat,
  type OutputMode,
  // Constants
  LOG_LEVEL_PRIORITY,
  // Utilities
  safeStringify,
  resetIds,
  // Span collection
  startCollecting,
  stopCollecting,
  getCollectedSpans,
  clearCollectedSpans,
  // Span metrics
  type SpanRecord,
  type SpanRecorder,
  // Internal (used by context.ts)
  _setContextHooks,
  _clearContextHooks,
  createSpanDataProxy,
  // Deprecated v1 API (maps to env vars for backwards compat)
  // oxlint-disable-next-line typescript/no-deprecated -- compatibility export for the deprecated setter
  setLogLevel,
  getLogLevel,
  enableSpans,
  disableSpans,
  spansAreEnabled,
  setTraceFilter,
  getTraceFilter,
  setDebugFilter,
  getDebugFilter,
  setLogFormat,
  getLogFormat,
  setSuppressConsole,
  setDefaultOutput,
  setOutputMode,
  getOutputMode,
  addWriter,
  type WriterFn,
  writeSpan,
} from "./core.js"

export { withRedaction, type RedactionOptions } from "./redaction.js"

/** Node-only completion for CLI stdout/stderr before a caller-owned forced exit. */
export { drainOutput } from "./node-output.js"

/** Server-side only: the process's one crash handler, installed by a process entry (ADR-0031 decision 3). Tested under Bun. */
export {
  installCrashHandler,
  CRASH_FLUSH_TIMEOUT_MS,
  type CrashHandlerOptions,
} from "./crash.js"

export {
  createFileWriter,
  createRotatingFileWriter,
  type FileWriter,
  type FileWriterOptions,
} from "./file-writer.js"

// Wire file writer into core for LOG_FILE env var support
import {
  createFileWriter as _cfw,
  openAmbientFileWriter,
} from "./file-writer.js"
import { _setLogFileWriterFactory } from "./core.js"
_setLogFileWriterFactory((path, ambient) =>
  ambient ? openAmbientFileWriter(path) : _cfw(path),
)

export {
  // oxlint-disable-next-line typescript/no-deprecated -- compatibility export for the deprecated setter
  setIdFormat,
  // oxlint-disable-next-line typescript/no-deprecated -- compatibility export for the deprecated setter
  getIdFormat,
  type IdFormat,
  traceparent,
  type TraceparentOptions,
  // oxlint-disable-next-line typescript/no-deprecated -- compatibility export for the deprecated setter
  setSampleRate,
  // oxlint-disable-next-line typescript/no-deprecated -- compatibility export for the deprecated setter
  getSampleRate,
} from "./tracing.js"

// Re-export pipeline builder and utilities for power users
export { buildPipeline, type Pipeline } from "./pipeline.js"
export {
  setStderrLineWriter,
  getStderrLineWriter,
  writeStderrLine,
  type StderrLineWriter,
} from "./pipeline.js"
export { resolveVerbosityLevel } from "./pipeline.js"

// Re-export config types for typed pipeline construction
export type {
  ConfigElement,
  ConfigObject,
  FileDescriptor,
  Writable,
} from "./pipeline.js"
