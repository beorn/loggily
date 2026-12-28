/**
 * Tests for file-writer safety:
 * - Buffer is NOT cleared before writeSync succeeds (data loss prevention)
 * - close() always runs cleanup (closeSync + removeListener) even if flush() throws
 */

import { describe, test, expect, beforeEach, afterEach, vi } from "vitest"

// Mock node:fs to control writeSync behavior. stat and read stay real so a
// missing fake path is an empty file, not a failed open.
const { mockOpenSync, mockWriteSync, mockCloseSync } = vi.hoisted(() => ({
  mockOpenSync: vi.fn((_path?: string, _flags?: string) => 42), // fake fd
  mockWriteSync: vi.fn(),
  mockCloseSync: vi.fn(),
}))

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs")
  return {
    ...actual,
    openSync: (path: string, flags: string) => mockOpenSync(path, flags),
    writeSync: (fd: number, data: string) => mockWriteSync(fd, data),
    closeSync: (fd: number) => mockCloseSync(fd),
  }
})

// Import AFTER mock setup
const { createFileWriter } = await import("../src/file-writer.ts")

describe("file-writer safety", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOpenSync.mockReturnValue(42)
    mockWriteSync.mockReturnValue(0)
    mockCloseSync.mockReturnValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("a timed flush reports once per outage and retries pending lines", () => {
    vi.useFakeTimers()
    const report = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const writer = createFileWriter("/dev/stdout", {
      flushInterval: 10,
      __fs: {
        openSync: mockOpenSync,
        writeSync: mockWriteSync,
        closeSync: mockCloseSync,
      },
    })
    const fail = () => {
      throw new Error("disk full")
    }
    try {
      mockWriteSync.mockImplementationOnce(fail).mockImplementationOnce(fail)
      writer.write("first")
      expect(() => vi.advanceTimersByTime(20)).not.toThrow()
      expect(report).toHaveBeenCalledTimes(1)
      expect(report.mock.calls[0]![0]).toContain("disk full")
      writer.write("second")
      vi.advanceTimersByTime(10)
      expect(mockWriteSync).toHaveBeenLastCalledWith(1, "first\nsecond\n")
      mockWriteSync.mockImplementationOnce(fail)
      writer.write("third")
      vi.advanceTimersByTime(10)
      expect(report).toHaveBeenCalledTimes(2)
    } finally {
      writer.close()
      vi.useRealTimers()
    }
  })

  test("buffer is preserved when writeSync throws", () => {
    const writer = createFileWriter("/fake/path.log", {
      bufferSize: 999999,
      flushInterval: 60000,
      __fs: {
        openSync: mockOpenSync,
        writeSync: mockWriteSync,
        closeSync: mockCloseSync,
      },
    })

    // Write some data
    writer.write("important data")

    // Make writeSync throw on next call
    mockWriteSync.mockImplementationOnce(() => {
      throw new Error("disk full")
    })

    // Flush should throw but buffer should be preserved
    expect(() => writer.flush()).toThrow("disk full")

    // Restore writeSync to succeed
    mockWriteSync.mockReturnValue(0)

    // Flush again — data should still be in buffer since it was preserved
    writer.flush()

    // writeSync should have been called twice: once failing, once succeeding
    expect(mockWriteSync).toHaveBeenCalledTimes(2)
    // The second successful call should contain the original data
    const secondCallData = mockWriteSync.mock.calls[1]![1]
    expect(secondCallData).toContain("important data")

    writer.close()
  })

  test("close() runs closeSync and removeListener even when flush() throws", () => {
    const report = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const writer = createFileWriter("/fake/path.log", {
      bufferSize: 999999,
      flushInterval: 60000,
      __fs: {
        openSync: mockOpenSync,
        writeSync: mockWriteSync,
        closeSync: mockCloseSync,
      },
    })
    writer.write("some data")

    // Make writeSync always throw so flush() fails during close()
    mockWriteSync.mockImplementation(() => {
      throw new Error("disk full")
    })

    const removeListenerSpy = vi.spyOn(process, "removeListener")

    // close() should not throw even though flush() fails internally
    expect(() => writer.close()).not.toThrow()
    expect(report).toHaveBeenCalledWith(expect.stringContaining("disk full"))

    // closeSync should have been called (fd cleanup)
    expect(mockCloseSync).toHaveBeenCalledWith(42)
    // exit handler should have been removed
    expect(removeListenerSpy).toHaveBeenCalledWith("exit", expect.any(Function))

    removeListenerSpy.mockRestore()
  })
})
