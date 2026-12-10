// The Node entry registers the file writer; browser imports stay filesystem-free.
// Shared by explicit file sinks and the legacy LOG_FILE path.
export let logFileWriterFactory:
  | ((
      path: string,
      ambient?: boolean,
    ) => { write: (s: string) => void; close: () => void })
  | null = null

/** @internal */
export function _setLogFileWriterFactory(
  factory: typeof logFileWriterFactory,
): void {
  logFileWriterFactory = factory
}
