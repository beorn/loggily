/**
 * @cto pmr-2026-12-11 #4 (#43731 fix forward): processes that share one LOG_FILE each hold their own rotating writer.
 * Rotation must follow the file's size on disk, one rotation at a time, so N writers keep the same history as one.
 * Two writers in one process stand in for two processes here: they share nothing but the path.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createRotatingFileWriter } from "../src/file-writer.ts"

let directory: string
let path: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "loggily-shared-rotation-"))
  path = join(directory, "runtime.jsonl")
})
afterEach(() => {
  chmodSync(directory, 0o755)
  rmSync(directory, { recursive: true, force: true })
})

/** A 100-byte record (99 characters and its newline) that names itself. */
const line = (n: number): string => `line ${String(n).padStart(3, "0")} `.padEnd(99, "x")
const kept = (): string[] =>
  [`${path}.2`, `${path}.1`, path].flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []))

test("two writers sharing one file rotate it by its size on disk, so every line within the kept generations survives", () => {
  const options = { maxBytes: 1000, generations: 2 }
  const first = createRotatingFileWriter(path, options)
  const second = createRotatingFileWriter(path, options)
  for (let n = 0; n < 28; n++) {
    const writer = n % 2 === 0 ? first : second
    writer.write(line(n))
    writer.flush()
  }
  first.close()
  second.close()

  // 2,800 bytes fit the live file and two generations of 1,000: a writer counting only its own bytes rotates twice as
  // often and deletes the oldest lines.
  expect(kept()).toEqual(Array.from({ length: 28 }, (_, n) => line(n)))
  for (const file of [path, `${path}.1`, `${path}.2`]) expect(statSync(file).size).toBeLessThanOrEqual(1000)
  expect(existsSync(`${path}.rotate-lock`)).toBe(false)
})

test("a writer whose file another process rotated writes on into the live file, and moves nothing itself", () => {
  const writer = createRotatingFileWriter(path, { maxBytes: 1000, generations: 2 })
  writer.write(line(0))
  writer.flush()
  renameSync(path, `${path}.1`)
  writer.write(line(1))
  writer.close()

  expect(readFileSync(`${path}.1`, "utf8")).toBe(line(0) + "\n")
  expect(readFileSync(path, "utf8")).toBe(line(1) + "\n")
  expect(existsSync(`${path}.2`)).toBe(false)
})

test("while another process holds the rotation lock nothing moves; the next write after it lets go rotates once", () => {
  writeFileSync(path, line(0).padEnd(949, "y") + "\n")
  writeFileSync(`${path}.rotate-lock`, "")
  const writer = createRotatingFileWriter(path, { maxBytes: 1000, generations: 2 })
  writer.write(line(1))
  writer.flush()
  expect(existsSync(`${path}.1`)).toBe(false)

  rmSync(`${path}.rotate-lock`)
  writer.write(line(2))
  writer.close()
  expect(readFileSync(`${path}.1`, "utf8").split("\n").filter(Boolean)).toHaveLength(2)
  expect(readFileSync(path, "utf8")).toBe(line(2) + "\n")
})

// @cto pmr-1211-C (#43731): a crashed holder's lock that can't be removed is a failed rotation, said in the log; were it
// "busy", rotation would stop for good with nothing said while the shared file grew without bound. root removes it anyway.
test.skipIf(process.getuid?.() === 0)("a stale rotation lock that can't be removed is reported as a failed rotation, never a quiet busy", () => {
  writeFileSync(path, line(0).padEnd(949, "y") + "\n")
  const lock = `${path}.rotate-lock`
  writeFileSync(lock, "")
  const crashed = new Date(Date.now() - 10 * 60_000)
  utimesSync(lock, crashed, crashed)
  chmodSync(directory, 0o555)
  const writer = createRotatingFileWriter(path, { maxBytes: 1000, generations: 2 })
  writer.write(line(1))
  writer.close()
  expect(existsSync(`${path}.1`), "nothing moved").toBe(false)
  const warned = readFileSync(path, "utf8").split("\n").filter((text) => text.includes("log rotation failed"))
  expect(warned).toHaveLength(1)
  expect(warned[0]).toContain(`cannot take over the stale rotation lock ${lock}`)
  expect(warned[0]).toContain("EACCES")
})
