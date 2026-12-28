import type { LoggerPlugin } from "./core.js"
import type { Event, Stage } from "./pipeline.js"

export interface RedactionOptions {
  /** Replacement written in place of a secret. Defaults to `[REDACTED]`. */
  replacement?: string
}

const DEFAULT_REPLACEMENT = "[REDACTED]"
const SECRET_KEY_TERMS = [
  "accesstoken",
  "apikey",
  "auth",
  "authorization",
  "cookie",
  "credential",
  "credentials",
  "passwd",
  "password",
  "secret",
  "signature",
  "token",
] as const
const CORRELATION_KEY_NAMES = new Set([
  "correlationid",
  "generation",
  "launchid",
  "parentid",
  "requestid",
  "spanid",
  "traceid",
])
const SECRET_TEXT_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu,
  /\bsk[-_][A-Za-z0-9_-]{8,}\b/gu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
  /\b[0-9a-fA-F]{32}\b/gu,
] as const

// Deliberately do not guess that an anonymous mixed-character run is a
// credential. Without a known prefix or a secret-bearing structured key, the
// same shape describes branch names, temporary paths, session ids, and other
// identifiers that logs need in order to diagnose a failure.

/**
 * Redact structured events before they can reach outputs, forwarding stages,
 * or branches. Compose before `withEnvDefaults()` so the redaction stage is
 * prepended ahead of its consuming env stage.
 */
export function withRedaction(options: RedactionOptions = {}): LoggerPlugin {
  const stage = createRedactionStage(options)
  return (factory) => (name, configOrProps?) => {
    if (Array.isArray(configOrProps)) {
      return factory(name, [stage, ...configOrProps])
    }

    // A bare base factory needs an explicit pipeline to host the stage. Props
    // remain logger context through child(), exactly as baseCreateLogger's
    // object overload would have applied them.
    const logger = factory(name, [stage, "console"])
    return configOrProps === undefined ? logger : logger.child(configOrProps)
  }
}

function createRedactionStage(options: RedactionOptions): Stage {
  const replacement = options.replacement ?? DEFAULT_REPLACEMENT
  return (event) => redactEvent(event, replacement)
}

function redactEvent(event: Event, replacement: string): Event {
  const seen = new WeakMap<object, unknown>()
  const props =
    event.props === undefined
      ? undefined
      : redactValue(event.props, replacement, seen, true)
  const userArgs =
    event.userArgs === undefined
      ? undefined
      : redactValue(event.userArgs, replacement, seen, true)

  if (event.kind === "span") {
    return {
      ...event,
      ...(props === undefined
        ? {}
        : { props: props as Record<string, unknown> }),
      ...(userArgs === undefined ? {} : { userArgs: userArgs as unknown[] }),
    }
  }
  return {
    ...event,
    message: redactText(event.message, replacement),
    ...(props === undefined ? {} : { props: props as Record<string, unknown> }),
    ...(userArgs === undefined ? {} : { userArgs: userArgs as unknown[] }),
  }
}

export function redactValue(
  value: unknown,
  replacement = DEFAULT_REPLACEMENT,
  seen = new WeakMap<object, unknown>(),
  redactStringValues = true,
  argv = false,
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return redactStringValues ? redactText(value, replacement) : value
  }
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return value
  }

  const existing = seen.get(value)
  if (existing !== undefined) {
    if (argv && Array.isArray(value) && Array.isArray(existing)) {
      redactArgv(value, existing, replacement)
    }
    return existing
  }

  if (depth >= 128) return "[Max depth]"

  if (typeof value === "function") {
    return redactFunction(
      value as (...args: unknown[]) => unknown,
      replacement,
      seen,
      depth,
    )
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) {
    const clone = Buffer.from(value)
    seen.set(value, clone)
    return clone
  }
  if (typeof URL !== "undefined" && value instanceof URL) {
    const url = new URL(value.href)
    if (url.username) url.username = replacement
    if (url.password) url.password = replacement
    for (const key of url.searchParams.keys()) {
      if (isSecretKey(key)) url.searchParams.set(key, replacement)
    }
    return redactText(url.href, replacement)
  }
  if (typeof DOMException !== "undefined" && value instanceof DOMException) {
    return redactText(`${value.name}: ${value.message}`, replacement)
  }
  if (value instanceof Error)
    return redactError(value, replacement, seen, depth)
  if (value instanceof Date) {
    const clone = new Date(value.getTime())
    seen.set(value, clone)
    return clone
  }
  if (value instanceof RegExp) {
    const clone = new RegExp(value.source, value.flags)
    seen.set(value, clone)
    return clone
  }
  if (value instanceof Map) {
    const clone = new Map<unknown, unknown>()
    seen.set(value, clone)
    for (const [key, entry] of value) {
      clone.set(
        redactValue(key, replacement, seen, true, false, depth + 1),
        typeof key === "string" && isSecretKey(key)
          ? replacement
          : redactValue(entry, replacement, seen, true, false, depth + 1),
      )
    }
    return clone
  }
  if (value instanceof Set) {
    const clone = new Set<unknown>()
    seen.set(value, clone)
    for (const entry of value) {
      clone.add(redactValue(entry, replacement, seen, true, false, depth + 1))
    }
    return clone
  }
  if (Array.isArray(value)) {
    const clone: unknown[] = []
    seen.set(value, clone)
    for (const entry of value) {
      clone.push(redactValue(entry, replacement, seen, true, false, depth + 1))
    }
    if (argv) redactArgv(value, clone, replacement)
    return clone
  }

  const prototype = Object.getPrototypeOf(value) as object | null
  const clone = Object.create(prototype) as Record<string, unknown>
  seen.set(value, clone)
  for (const key of Object.keys(value)) {
    if (isSecretKey(key)) {
      clone[key] = replacement
      continue
    }
    clone[key] = redactValue(
      (value as Record<string, unknown>)[key],
      replacement,
      seen,
      !isCorrelationKey(key),
      key === "argv",
      depth + 1,
    )
  }
  return clone
}

function redactFunction(
  value: (...args: unknown[]) => unknown,
  replacement: string,
  seen: WeakMap<object, unknown>,
  depth: number,
): (...args: unknown[]) => unknown {
  const clone = function (this: unknown, ...args: unknown[]): unknown {
    return Reflect.apply(value, this, args)
  }
  const prototype = Object.getPrototypeOf(value) as object | null
  Object.setPrototypeOf(clone, prototype)
  seen.set(value, clone)
  for (const key of Object.keys(value)) {
    ;(clone as unknown as Record<string, unknown>)[key] = isSecretKey(key)
      ? replacement
      : redactValue(
          (value as unknown as Record<string, unknown>)[key],
          replacement,
          seen,
          !isCorrelationKey(key),
          key === "argv",
          depth + 1,
        )
  }
  return clone
}

function redactError(
  error: Error,
  replacement: string,
  seen: WeakMap<object, unknown>,
  depth: number,
): Error {
  const prototype = Object.getPrototypeOf(error) as object | null
  const clone = Object.create(prototype) as Error
  seen.set(error, clone)
  clone.name = error.name
  clone.message = redactText(error.message, replacement)
  if (error.stack !== undefined) {
    clone.stack = redactText(error.stack, replacement)
  }
  if (error.cause !== undefined) {
    clone.cause = redactValue(
      error.cause,
      replacement,
      seen,
      true,
      false,
      depth + 1,
    )
  }
  for (const key of Object.keys(error)) {
    if (key === "cause") continue
    if (isSecretKey(key)) clone[key as keyof Error] = replacement as never
    else {
      ;(clone as unknown as Record<string, unknown>)[key] = redactValue(
        (error as unknown as Record<string, unknown>)[key],
        replacement,
        seen,
        !isCorrelationKey(key),
        key === "argv",
        depth + 1,
      )
    }
  }
  return clone
}

/** Best-effort CLI redaction: named secret flags, not arbitrary positional values. */
function redactArgv(
  original: readonly unknown[],
  redacted: unknown[],
  replacement: string,
): void {
  // Index zero is the executable. The remaining values retain their original argument boundaries.
  for (let index = 1; index < original.length; index++) {
    const argument = original[index]
    if (argument === "--") break
    if (typeof argument !== "string" || !argument.startsWith("-")) continue
    const assignment = argument.indexOf("=")
    const flag = assignment < 0 ? argument : argument.slice(0, assignment)
    if (!isSecretKey(flag)) continue
    if (assignment >= 0) redacted[index] = `${flag}=${replacement}`
    else if (index + 1 < original.length) redacted[++index] = replacement
  }
}

export function isSecretKey(key: string): boolean {
  const normalized = key
    .replace(/([A-Z])([A-Z][a-z])/gu, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replaceAll(/[^a-z0-9]+/giu, "_")
    .toLowerCase()
  return (
    normalized.endsWith("_key") ||
    SECRET_KEY_TERMS.some(
      (term) => normalized === term || normalized.endsWith(`_${term}`),
    )
  )
}

function isCorrelationKey(key: string): boolean {
  return CORRELATION_KEY_NAMES.has(
    key.replaceAll(/[^a-z0-9]/giu, "").toLowerCase(),
  )
}

function redactText(text: string, replacement: string): string {
  return SECRET_TEXT_PATTERNS.reduce(
    (redacted, pattern) => redacted.replaceAll(pattern, () => replacement),
    text,
  )
}
