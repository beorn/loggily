/**
 * File writer for loggily — Node.js/Bun only.
 *
 * Separated from core logger to allow tree-shaking in browser bundles.
 * Uses dynamic import("node:fs") to avoid static dependency on Node APIs.
 */

import {
  closeSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs"
import { resolve } from "node:path"
import { reportGuard } from "./pipeline.js"

/** Options for creating an async buffered file writer */
export interface FileWriterOptions {
  /** Buffer size threshold in bytes before flushing (default: 4096) */
  bufferSize?: number
  /** Flush interval in milliseconds (default: 100) */
  flushInterval?: number
  /** Test-only filesystem injection. Production callers should omit this. */
  __fs?: {
    openSync(path: string, flags: string): number
    writeSync(fd: number, data: string): unknown
    closeSync(fd: number): void
  }
}

/** An async buffered file writer with automatic flushing */
export interface FileWriter {
  /** Write a line to the buffer (appends newline) */
  write(line: string): void
  /** Flush the buffer immediately */
  flush(): void
  /** Close the writer and flush remaining buffer */
  close(): void
}

/**
 * Create an async buffered file writer for log output.
 * Buffers writes and flushes on size threshold or interval.
 * Registers a process.on('exit') handler to flush remaining buffer.
 *
 * **Node.js/Bun only** — not available in browser environments.
 *
 * @param filePath - Path to the log file (opened in append mode)
 * @param options - Buffer size and flush interval configuration
 * @returns FileWriter with write, flush, and close methods
 *
 * @example
 * const writer = createFileWriter('/tmp/app.log')
 * const unsubscribe = addWriter((formatted) => writer.write(formatted))
 *
 * // On shutdown:
 * unsubscribe()
 * writer.close()
 */
export function createFileWriter(
  filePath: string,
  options: FileWriterOptions = {},
): FileWriter {
  const bufferSize = options.bufferSize ?? 4096
  const flushInterval = options.flushInterval ?? 100
  const fs = options.__fs ?? { openSync, writeSync, closeSync }

  let buffer = ""
  let fd: number | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let closed = false
  let reported = false

  // Std-stream paths (DEBUG_LOG=/dev/stderr et al.) bind the already-open
  // descriptor instead of re-opening the device node: openSync("/dev/stderr",
  // "a") works on macOS but throws ENXIO on Linux whenever stderr is a pipe
  // (CI runners). The borrowed fd is never closed — it belongs to the process.
  const stdFd = stdStreamFd(filePath)

  // Decided once, here. The newline rides the first append so a torn tail and
  // the next record are not two writes. Cleared only after that write lands.
  let pendingNewline = ""
  if (stdFd === null) pendingNewline = leadingNewline(filePath)

  // Open file in append mode (regular paths only)
  fd = stdFd ?? fs.openSync(filePath, "a")

  /** Flush buffer contents to disk synchronously */
  function flush(): void {
    if (buffer.length === 0 || fd === null) return
    const data = pendingNewline + buffer
    fs.writeSync(fd, data)
    buffer = ""
    pendingNewline = ""
    reported = false
  }

  function flushInBackground(): void {
    try {
      flush()
    } catch (error) {
      if (reported) return
      reported = true
      reportGuard(`could not flush ${filePath}`, error)
    }
  }

  // Set up periodic flush
  timer = setInterval(flushInBackground, flushInterval)
  // Don't let the timer keep the process alive
  if (timer && typeof timer === "object" && "unref" in timer) {
    ;(timer as { unref(): void }).unref()
  }

  // Flush on process exit to avoid data loss
  process.on("exit", flushInBackground)

  return {
    write(line: string): void {
      if (closed) return
      buffer += line + "\n"
      if (buffer.length >= bufferSize) {
        flush()
      }
    },

    flush,

    close(): void {
      if (closed) return
      closed = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
      try {
        flushInBackground()
      } finally {
        if (fd !== null) {
          // Borrowed std-stream descriptors stay open — closing fd 1/2 would
          // sever the whole process's stdout/stderr.
          if (stdFd === null) fs.closeSync(fd)
          fd = null
        }
        process.removeListener("exit", flushInBackground)
      }
    },
  }
}

/**
 * Map a std-stream pseudo-path to its file descriptor, or null for regular
 * paths. Covers the portable spellings: /dev/stdout, /dev/stderr, /dev/fd/N
 * (macOS + Linux), /proc/self/fd/N (Linux).
 */
function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String(error.code)
  }
  return undefined
}

/** "" when the first append needs no boundary. A non-file is left to the append open. A failed stat or read of a regular file throws with the path. */
function leadingNewline(filePath: string): string {
  const size = fileSize(filePath)
  if (size === null || size === 0) return ""
  let probe: number
  try {
    probe = openSync(filePath, "r")
  } catch (error) {
    const code = errnoCode(error)
    throw new Error(
      `createFileWriter: read failed for ${filePath}${code ? ` (${code})` : ""}`,
    )
  }
  try {
    const buf = Buffer.alloc(1)
    const n = readSync(probe, buf, 0, 1, size - 1)
    if (n !== 1) {
      throw new Error(`createFileWriter: read failed for ${filePath}`)
    }
    if (buf[0] === 0x0a) return ""
    return "\n"
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("createFileWriter:")
    ) {
      throw error
    }
    const code = errnoCode(error)
    throw new Error(
      `createFileWriter: read failed for ${filePath}${code ? ` (${code})` : ""}`,
    )
  } finally {
    closeSync(probe)
  }
}

function fileSize(filePath: string): number | null {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return null
    return st.size
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null
    if (
      error instanceof Error &&
      error.message.startsWith("createFileWriter:")
    ) {
      throw error
    }
    const code = errnoCode(error)
    throw new Error(
      `createFileWriter: stat failed for ${filePath}${code ? ` (${code})` : ""}`,
    )
  }
}

function stdStreamFd(filePath: string): number | null {
  if (filePath === "/dev/stdout") return 1
  if (filePath === "/dev/stderr") return 2
  const m = /^(?:\/dev\/fd|\/proc\/self\/fd)\/(\d+)$/.exec(filePath)
  return m ? Number(m[1]) : null
}

/** 32 MiB: about three hours of the measured rate (11 MiB/h on 2026-12-10), so a 10-minute window reads it whole. */
export const LOG_FILE_MAX_BYTES = 32 * 1024 * 1024

/**
 * 9 generations of {@link LOG_FILE_MAX_BYTES}: about 24 h at 11 MiB/h (#43484). One generation covered 2.8 h, so a
 * 24 h acceptance row lost its earlier window; the extra generations are the cheapest cure (disk, no gzip reader).
 */
export const LOG_FILE_GENERATIONS = 9

export interface RotatingFileWriterOptions {
  readonly maxBytes?: number
  /** How many rotated generations to keep: `log.1` (newest) through `log.N` (oldest). */
  readonly generations?: number
  /** Test seam for a rename that fails; production uses node:fs. */
  readonly rename?: (from: string, to: string) => void
  /** Test seam for the oldest generation's removal; production uses node:fs. */
  readonly remove?: (path: string) => void
}

function rotationSize(path: string): number | null {
  try {
    const file = statSync(path)
    return file.isFile() ? file.size : null
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return 0
    throw error
  }
}

/** How many bytes a rotating writer adds before it reads its file's size on disk again, when it is not at the bound. */
const ROTATION_CHECK_BYTES = 1024 * 1024
/** And at least this often while it writes, so lines another process's rotation stranded in `log.1` stop within a second. */
const ROTATION_CHECK_MS = 1000
/** A rotation takes milliseconds; a lock this old was left by a process that died holding it. */
const ROTATION_LOCK_STALE_MS = 60_000

/** The regular file at `path` now, by its inode and size; null when there is none. */
function fileOnDisk(path: string): { readonly ino: number; readonly size: number } | null {
  try {
    const file = statSync(path)
    return file.isFile() ? { ino: file.ino, size: file.size } : null
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null
    throw error
  }
}

export function createRotatingFileWriter(
  path: string,
  options: RotatingFileWriterOptions = {},
): FileWriter {
  const maxBytes = options.maxBytes ?? LOG_FILE_MAX_BYTES
  const generations = Math.max(1, options.generations ?? LOG_FILE_GENERATIONS)
  const rename = options.rename ?? renameSync
  const remove =
    options.remove ?? ((target: string) => rmSync(target, { force: true }))
  // Every process appending to this path may rotate it (@cto pmr-2026-12-11 #4): the size that decides is the file's own
  // on disk, read again each second this writer writes and each 1/32 of the bound it adds (at most a mebibyte), and one
  // rotation at a time holds the lock file beside it. So N writers overshoot the bound by at most N such steps.
  const lockPath = `${path}.rotate-lock`
  const checkEvery = Math.max(1, Math.min(ROTATION_CHECK_BYTES, Math.floor(maxBytes / 32)))
  let failure: string | undefined

  // Rotation happens only with the writer closed, so every buffered line lands in the file it was meant for.
  const rotate = (): void => {
    try {
      // The oldest leaves first, then each file takes its successor's name, so `log.1` is the newest generation
      // and no name is reused before its content moved. A missing source is normal: generations fill as they are made.
      remove(`${path}.${generations}`)
      for (let generation = generations - 1; generation >= 1; generation--) {
        try {
          rename(`${path}.${generation}`, `${path}.${generation + 1}`)
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") throw error
        }
      }
      rename(path, `${path}.1`)
      failure = undefined
    } catch (error) {
      // Never silent and never fatal to the daemon: the reason goes into the live file, which keeps growing until the
      // next attempt one bound later.
      failure = error instanceof Error ? error.message : String(error)
    }
  }

  /**
   * Runs `work` holding the rotation lock: "busy" when another process holds it (its rotation is under way, and this
   * writer finds the new file at its next check), "failed" when the lock can't be taken at all, which is reported as a
   * failed rotation. A lock older than ROTATION_LOCK_STALE_MS is a crashed holder's, taken over once: only losing that
   * race to another writer (the lock gone, ENOENT, or taken first, EEXIST) is "busy"; a lock that can't be removed or
   * taken (EACCES, a log directory another user owns) is "failed" and named, never a quiet "busy" that stops rotation
   * for good while the shared file grows without bound (@cto pmr-1211-C, #43731).
   */
  const withRotationLock = (work: () => void): "done" | "busy" | "failed" => {
    let lock: number
    try {
      lock = openSync(lockPath, "wx")
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") {
        failure = `cannot take the rotation lock ${lockPath}: ${error instanceof Error ? error.message : String(error)}`
        return "failed"
      }
      try {
        if (Date.now() - statSync(lockPath).mtimeMs < ROTATION_LOCK_STALE_MS) return "busy"
        rmSync(lockPath, { force: true })
        lock = openSync(lockPath, "wx")
      } catch (takeover) {
        const code = errnoCode(takeover)
        if (code === "ENOENT" || code === "EEXIST") return "busy"
        failure = `cannot take over the stale rotation lock ${lockPath}: ${takeover instanceof Error ? takeover.message : String(takeover)}`
        return "failed"
      }
    }
    try {
      work()
    } finally {
      closeSync(lock)
      rmSync(lockPath, { force: true })
    }
    return "done"
  }

  if (stdStreamFd(path) !== null) return createFileWriter(path)
  const initialSize = rotationSize(path)
  if (initialSize === null) return createFileWriter(path)
  // Another process may have rotated it since the size above was read: only a file still over the bound moves. When
  // another holds the lock it is rotating now, and this writer appends to whichever file is live and checks again.
  if (initialSize > maxBytes) withRotationLock(() => { if ((rotationSize(path) ?? 0) > maxBytes) rotate() })
  let writer = createFileWriter(path)
  let held = fileOnDisk(path)
  let written = held?.size ?? 0
  let sinceCheck = 0
  let checkedAt = Date.now()
  const reportFailure = (): void => {
    if (failure === undefined) return
    const text = JSON.stringify({
      time: new Date().toISOString(),
      level: "warn",
      name: "loggily:file",
      msg: `log rotation failed: ${failure}; ${path} keeps growing until the next attempt`,
    })
    writer.write(text)
    written += Buffer.byteLength(text) + 1
    failure = undefined
  }
  // The size at which the next rotation is tried: the bound, or one bound past a failed attempt.
  let limit = failure === undefined ? maxBytes : written + maxBytes
  reportFailure()

  /** This writer appends to the live path again: its file and its size are the ones on disk now. */
  const reopen = (): void => {
    writer.close()
    writer = createFileWriter(path)
    held = fileOnDisk(path)
    written = held?.size ?? 0
  }

  /** Before `bytes` more: reads the file on disk and rotates it when it, not this writer's own count, is over the bound. */
  const settle = (bytes: number): void => {
    writer.flush()
    const now = fileOnDisk(path)
    if (now === null || held === null || now.ino !== held.ino) {
      // Another process rotated (or removed) the file this writer holds: nothing moves, the next lines go to the live one.
      reopen()
      limit = maxBytes
      return
    }
    written = now.size
    if (written + bytes <= limit) return
    const taken = withRotationLock(() => {
      const again = fileOnDisk(path)
      // Rotated by another process between the read above and the lock: this writer only reopens.
      if (again === null || again.ino !== held?.ino || again.size + bytes <= limit) return
      writer.close()
      rotate()
    })
    if (taken === "busy") return
    const failed = failure !== undefined
    reopen()
    if (failed) {
      reportFailure()
      limit = written + maxBytes
    } else {
      limit = maxBytes
    }
  }

  return {
    write(line: string): void {
      const bytes = Buffer.byteLength(line) + 1
      sinceCheck += bytes
      if (written > 0 && (written + bytes > limit || sinceCheck >= checkEvery || Date.now() - checkedAt >= ROTATION_CHECK_MS)) {
        sinceCheck = 0
        checkedAt = Date.now()
        settle(bytes)
      }
      writer.write(line)
      written += bytes
    },
    flush(): void {
      writer.flush()
    },
    close(): void {
      writer.close()
    },
  }
}

const ambientWriters = new Map<string, { writer: FileWriter; users: number }>()

/** Every namespace using LOG_FILE must write through the same rotating handle for that path. */
export function openAmbientFileWriter(path: string): FileWriter {
  if (stdStreamFd(path) !== null) return createFileWriter(path)
  const key = resolve(path)
  let shared = ambientWriters.get(key)
  if (shared === undefined) {
    shared = { writer: createRotatingFileWriter(key), users: 0 }
    ambientWriters.set(key, shared)
  }
  const entry = shared
  entry.users++
  let closed = false
  return {
    write(line) {
      if (!closed) entry.writer.write(line)
    },
    flush() {
      if (!closed) entry.writer.flush()
    },
    close() {
      if (closed) return
      closed = true
      entry.users--
      if (entry.users === 0) {
        ambientWriters.delete(key)
        entry.writer.close()
      }
    },
  }
}
