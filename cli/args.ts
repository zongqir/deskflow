import { parseArgs } from "node:util";

export interface ParsedCliArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

const STRING_FLAGS = new Set([
  "url",
  "public-url",
  "token",
  "config",
  "max-depth",
  "path",
  "expand",
  "max-nodes",
  "orb",
  "text",
  "ops",
  "expected-rev",
  "node",
  "md",
  "append-md",
  "shape",
  "deadline",
  "out",
  "viewport",
  "to",
  "nodes",
  "restore",
]);

const BOOLEAN_FLAGS = new Set([
  "json",
  "no-verify",
  "archived",
  "diff",
  "include-done",
  "no-auto-inline",
  "save-snapshot",
  "changed",
  "urgent",
  "strict",
  "activate",
  "undo",
  "as-template",
  "help",
]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {};
  for (const name of STRING_FLAGS) options[name] = { type: "string" };
  for (const name of BOOLEAN_FLAGS) options[name] = name === "help" ? { type: "boolean", short: "h" } : { type: "boolean" };

  const { values, positionals } = parseArgs({
    args: argv,
    options,
    allowPositionals: true,
    strict: true,
  });

  const flags: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v !== undefined) flags[k] = v;
  }
  return { positional: positionals, flags };
}

export function parseIntFlag(
  raw: string | boolean | undefined,
  flagName: string,
  fallback: number,
  minVal: number,
  maxVal: number
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new Error(`--${flagName} must be an integer between ${minVal} and ${maxVal}`);
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(n) || n < minVal || n > maxVal) {
    throw new Error(`--${flagName} must be between ${minVal} and ${maxVal}`);
  }
  return n;
}

export function resolveCliLocale(env: NodeJS.ProcessEnv = process.env): "zh-CN" | "en" {
  const raw = (env.DESKFLOW_LOCALE || env.LC_ALL || env.LANG || "").trim().toLowerCase();
  return raw.startsWith("zh") ? "zh-CN" : "en";
}
