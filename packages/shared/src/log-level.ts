// Tells errors and warnings apart in build and app logs. No dependencies: the panel colors lines
// with it, and the server uses the same rules to search, so both always agree.

export type LogLevel = "plain" | "warn" | "error";

const ERROR_LINE = /\b(?:ERROR|ERR!|FATAL|PANIC|Error:|error:|exit code: ?[1-9]|exit code [1-9])/;
/** A request answered with 5xx, as in "GET /orders 502 12ms". */
const SERVER_ERROR = /\b(?:GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE) \S+ 5\d\d(?=\s|$)/;
const WARN_LINE = /\b(?:WARN|WARNING|Warning:|DEPRECATED)\b/;

export function logLevel(line: string): LogLevel {
  if (ERROR_LINE.test(line) || SERVER_ERROR.test(line)) return "error";
  return WARN_LINE.test(line) ? "warn" : "plain";
}
