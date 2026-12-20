import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createStarterBoard } from "../shared/starterBoard.js";
import type { Board } from "../shared/types.js";

const FIXED_ISO = "2026-12-19T12:00:00.000Z";
const FIXED_DATE = new Date(FIXED_ISO);
const BACKEND_DIR = path.resolve(process.cwd(), "backend");

function loadGoStarterBoards(): Record<"en" | "zh-CN", Board> {
  const res = spawnSync(
    "go",
    ["test", "-run", "^TestStarterBoardParityDump$", "-count=1", "-v", "./internal/storage"],
    {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        GOTOOLCHAIN: "local",
        DESKFLOW_STARTER_PARITY: "1",
      },
      encoding: "utf8",
    }
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`go starter parity dump failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
  }
  const match = res.stdout.match(/STARTER_PARITY_JSON:(\{.*\})/);
  if (!match) {
    throw new Error(`missing STARTER_PARITY_JSON marker in go test output:\n${res.stdout}`);
  }
  return JSON.parse(match[1]) as Record<"en" | "zh-CN", Board>;
}

function stripTimestamps(board: Board): Omit<Board, "createdAt" | "updatedAt"> {
  const { createdAt: _c, updatedAt: _u, ...rest } = board;
  return rest;
}

describe("starter board cross-language parity (Go vs TypeScript)", () => {
  const goBoards = loadGoStarterBoards();

  for (const locale of ["en", "zh-CN"] as const) {
    it(`matches exactly for locale ${locale}`, () => {
      const goBoard = goBoards[locale];
      const tsBoard = createStarterBoard("starter-parity", FIXED_DATE, locale);

      expect(Date.parse(goBoard.createdAt)).toBe(Date.parse(tsBoard.createdAt));
      expect(Date.parse(goBoard.updatedAt)).toBe(Date.parse(tsBoard.updatedAt));
      expect(stripTimestamps(goBoard)).toEqual(stripTimestamps(tsBoard));
    });
  }
});
