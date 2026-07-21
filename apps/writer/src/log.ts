/**
 * Structured logger for the writer app. Emits one JSON object per line so
 * operators can ship stdout to any log drain without parsing prose. No log
 * levels are filtered here — the writer is a low-volume operator service and
 * NFR-002 forbids background machinery, so there is nothing to batch.
 */

export type LogLevel = "info" | "warn" | "error";

export interface LogFields {
  [key: string]: unknown;
}

export interface Logger {
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export function createLogger(write: (line: string) => void = (line) => console.log(line)): Logger {
  const emit = (level: LogLevel, msg: string, fields?: LogFields): void => {
    write(JSON.stringify({ level, msg, at: new Date().toISOString(), ...(fields ?? {}) }));
  };
  return {
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
  };
}

/** Silent logger for tests. */
export const nullLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};
