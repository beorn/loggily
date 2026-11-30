/**
 * Universal runtime compatibility tests for loggily.
 *
 * Verifies that the core logger works when Node.js globals (process, fs) are unavailable,
 * as they would be in browser/edge/Deno environments.
 * @source-grep the universal-runtime contract: core/browser/redaction/index/fw sources are read to pin that the logger core has no node:fs dependency and works where Node globals are unavailable (browser/edge/Deno)
 */

import { describe, test, expect, beforeEach, afterEach, vi } from "vitest"
import { fileURLToPath } from "node:url"
import { isBuiltin } from "node:module"

describe("universal runtime compatibility", () => {
  test("the complete browser entry bundles without Node builtins", async () => {
    // #39776: KM Canvas could not load because pipeline imported file-writer
    // transitively. Direct-import source checks missed that edge.
    const result = await Bun.build({
      entrypoints: [
        fileURLToPath(new URL("../src/index.browser.ts", import.meta.url)),
      ],
      target: "browser",
      plugins: [
        {
          name: "browser-has-no-node-builtins",
          setup(build) {
            build.onResolve({ filter: /.*/ }, ({ path }) => {
              if (isBuiltin(path)) {
                throw new Error(`Browser entry imports ${path}`)
              }
              return null
            })
          },
        },
      ],
    })
    expect(result.success, result.logs.map(String).join("\n")).toBe(true)
    expect(result.outputs).toHaveLength(1)
  })

  describe("core module (no fs dependency)", () => {
    test("core.ts does not import node:fs", async () => {
      const coreSource = await Bun.file(
        fileURLToPath(new URL("../src/core.ts", import.meta.url)),
      ).text()
      expect(coreSource).not.toContain('from "fs"')
      expect(coreSource).not.toContain('from "node:fs"')
      expect(coreSource).not.toContain("require(")
    })

    test("index.browser.ts does not import node:fs or file-writer", async () => {
      const browserSource = await Bun.file(
        fileURLToPath(new URL("../src/index.browser.ts", import.meta.url)),
      ).text()
      expect(browserSource).not.toContain('from "node:fs"')
      // Type-only imports from file-writer are fine (erased at compile time)
      // But no runtime imports from file-writer
      const runtimeImportLines = browserSource
        .split("\n")
        .filter(
          (line: string) =>
            line.includes("file-writer") &&
            !line.includes("type {") &&
            !line.includes("type{") &&
            !line.trim().startsWith("//"),
        )
      expect(runtimeImportLines).toEqual([])
      // But it should re-export from core
      expect(browserSource).toContain("./core.js")
    })

    test("withRedaction has no runtime imports and is exported by the browser entry", async () => {
      const redactionSource = await Bun.file(
        fileURLToPath(new URL("../src/redaction.ts", import.meta.url)),
      ).text()
      const browserSource = await Bun.file(
        fileURLToPath(new URL("../src/index.browser.ts", import.meta.url)),
      ).text()
      const runtimeImports = redactionSource
        .split("\n")
        .filter(
          (line) =>
            /^import\s/u.test(line.trim()) &&
            !/^import\s+type\b/u.test(line.trim()),
        )

      expect(runtimeImports).toEqual([])
      expect(redactionSource).not.toMatch(/(?:node:|file-writer)/u)
      expect(browserSource).toContain('from "./redaction.js"')
      const browser = await import("../src/index.browser.ts")
      expect(browser.withRedaction).toBeTypeOf("function")
    })
  })

  describe("browser entry createFileWriter stub", () => {
    test("throws with helpful message", async () => {
      // Host test setup may import the Node entry and register its file writer.
      // A browser-only graph starts with no Node capabilities installed.
      vi.resetModules()
      const { createFileWriter, createLogger } =
        await import("../src/index.browser.ts")
      expect(() => createFileWriter()).toThrow("not available in browser")
      expect(() => createLogger("browser", [{ file: "/dev/null" }])).toThrow(
        "File logging is not available in this runtime",
      )
    })
  })

  describe("file-writer separation", () => {
    test("file-writer.ts imports from node:fs", async () => {
      const fwSource = await Bun.file(
        fileURLToPath(new URL("../src/file-writer.ts", import.meta.url)),
      ).text()
      expect(fwSource).toContain('from "node:fs"')
    })

    test("index.ts re-exports createFileWriter from file-writer", async () => {
      const indexSource = await Bun.file(
        fileURLToPath(new URL("../src/index.ts", import.meta.url)),
      ).text()
      expect(indexSource).toContain("./file-writer.js")
      expect(indexSource).toContain("createFileWriter")
    })
  })

  describe("getEnv guard", () => {
    test("process.env reads use getEnv helper (no bare process.env)", async () => {
      const coreSource = await Bun.file(
        fileURLToPath(new URL("../src/core.ts", import.meta.url)),
      ).text()
      // Should not have bare process.env reads (except in the getEnv function itself and _process init)
      const lines = coreSource.split("\n")
      const bareProcessEnvLines = lines.filter(
        (line, i) =>
          line.includes("process.env") &&
          !line.includes("_process") &&
          !line.includes("getEnv") &&
          !line.trim().startsWith("//") &&
          !line.trim().startsWith("*"),
      )
      expect(bareProcessEnvLines).toEqual([])
    })
  })

  describe("writeStderr guard", () => {
    test("no bare process.stderr.write calls in core", async () => {
      const coreSource = await Bun.file(
        fileURLToPath(new URL("../src/core.ts", import.meta.url)),
      ).text()
      const lines = coreSource.split("\n")
      const bareStderrLines = lines.filter(
        (line) =>
          line.includes("process.stderr") &&
          !line.includes("_process") &&
          !line.trim().startsWith("//") &&
          !line.trim().startsWith("*"),
      )
      expect(bareStderrLines).toEqual([])
    })
  })

  describe("no bare process references in core", () => {
    test("all process usage goes through _process guard", async () => {
      const coreSource = await Bun.file(
        fileURLToPath(new URL("../src/core.ts", import.meta.url)),
      ).text()
      const lines = coreSource.split("\n")
      const bareProcessLines = lines.filter(
        (line) =>
          // Match bare `process.` but not `_process.` or `typeof process`
          /(?<![_\w])process\./.test(line) &&
          !line.includes("_process") &&
          !line.includes("typeof process") &&
          !line.trim().startsWith("//") &&
          !line.trim().startsWith("*"),
      )
      expect(bareProcessLines).toEqual([])
    })
  })
})
