import fs from "node:fs";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { AIPlanOrb } from "../shared/aiPlan.js";
import type { BoardPatchOp } from "../shared/contracts.js";
import type { CardShape } from "../shared/types.js";
import {
  buildBoardMap,
  captureSemanticSnapshot,
  exportLayerView,
  queryBoardNodes,
} from "../src/domain/aiExport.js";
import { resolveLayerChain } from "../src/domain/layerTree.js";
import { findNonOverlappingWorldPos } from "../src/domain/coordinates.js";
import { estimateCardBox } from "../src/domain/layoutComponents.js";
import { collectPlacementObstacles, getVisiblePlacementNodes } from "../src/domain/spatialSeparation.js";
import { markdownToCardHtml, extractTitleFromMarkdown } from "../shared/aiPlan.js";
import { loadLocaleMessages, setLocale } from "../shared/i18n/index.js";
import { parseCliArgs, parseIntFlag, resolveCliLocale } from "./args.js";
import { DeskFlowClient, loadCliConfig, saveCliConfig } from "./client.js";
import { handleExtendedCliCommand } from "./commands-ops.js";
import { layoutAIPlan, parseAndValidatePlanText } from "./plan-parser.js";
import { captureBoardSnapshot } from "./snapshot.js";

function readInputText(fileArg?: string): string {
  if (!fileArg || fileArg === "-") {
    return fs.readFileSync(0, "utf8");
  }
  return fs.readFileSync(fileArg, "utf8");
}

function printOutput(data: unknown, asJson: boolean): void {
  if (asJson) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  } else {
    process.stdout.write(stringifyYaml(data, { lineWidth: 110 }));
  }
}

function splitPathFlag(val: string | boolean | undefined): string[] {
  if (typeof val !== "string" || !val.trim() || val.trim() === "root") return [];
  return val
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitCsvFlag(val: string | boolean | undefined): string[] {
  if (typeof val !== "string" || !val.trim()) return [];
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatCliHelp(locale: "zh-CN" | "en"): string {
  const header =
    locale === "zh-CN"
      ? ["desk-cli — DeskFlow AI 语义画布编译、校验与渐进读写 CLI", "子命令:"]
      : ["desk-cli — DeskFlow AI semantic canvas compiler, validator, and patch CLI", "Commands:"];
  const globalNote =
    locale === "zh-CN"
      ? ["全局参数: [--url <URL>] [--token <dfk_...>] [--config <PATH>] [--json] [-h|--help]"]
      : ["Global flags: [--url <URL>] [--token <dfk_...>] [--config <PATH>] [--json] [-h|--help]"];
  return [
    ...header,
    "  auth --token <dfk_...> [--url ...] [--public-url ...] [--no-verify] [--json]",
    "  list [--archived] [--json]",
    "  status <boardId> [--json]",
    "  map <boardId> [--max-depth N] [--json]",
    "  export <boardId> [--path a/b] [--expand n1,n2] [--max-nodes 25] [--diff] [--include-done] [--no-auto-inline] [--json]",
    "  query <boardId> [--orb fuzzy,core] [--changed] [--urgent] [--text kw] [--json]",
    "  validate <file|-> [--strict] [--json]",
    "  create <file|-> [--activate] [--json]",
    "  patch <boardId> [--ops <file|->] [--expected-rev N] [--node <id> --path a/b --orb ... --md ... --append-md ... --collapsed|--unfold] [--json]",
    "  archive <boardId> [--undo] [--json]",
    "  triage [--json]",
    "  snapshots <boardId> [--json]",
    "  restore <boardId> <snapId> [--json]",
    "  trash [--restore <trashId>] [--json]",
    "  duplicate <boardId> [--as-template] [--json]",
    "  import <file.json|file.zip|-> [--json]",
    "  backup [--out <file.zip>] [--json]",
    "  search <query> [--json]",
    "  transfer <srcBoardId> --to <dstBoardId> --nodes <id1,id2> [--path a/b] [--json]",
    "  doctor [--json]",
    "  snapshot <boardId> --out <file.png> [--viewport desktop|mobile] [--json]",
    ...globalNote,
  ].join("\n") + "\n";
}

async function main() {
  const locale = resolveCliLocale();
  const { positional: rawPositional, flags } = parseCliArgs(process.argv.slice(2));
  const [cmd, ...positional] = rawPositional;
  if (!cmd || cmd === "help" || flags.help) {
    process.stdout.write(formatCliHelp(locale));
    return;
  }

  await loadLocaleMessages(locale);
  setLocale(locale);

  const asJson = Boolean(flags.json);
  const cfg = loadCliConfig({
    url: typeof flags.url === "string" ? flags.url : undefined,
    publicUrl: typeof flags["public-url"] === "string" ? flags["public-url"] : undefined,
    token: typeof flags.token === "string" ? flags.token : undefined,
    config: typeof flags.config === "string" ? flags.config : undefined,
  });
  const client = new DeskFlowClient(cfg);

  switch (cmd) {
    case "auth": {
      if (!cfg.token) {
        throw new Error(
          locale === "zh-CN"
            ? "auth 需要 --token <dfk_...>（可在 DeskFlow 抽屉左下角「API 密钥」一键生成）"
            : "auth requires --token <dfk_...> (mint one in DeskFlow drawer -> API Tokens)"
        );
      }
      let user: { id: string; label: string } | null = null;
      if (!flags["no-verify"]) {
        const me = await client.authMe();
        if (me.authEnabled && !me.authenticated) {
          throw new Error(
            locale === "zh-CN"
              ? "Token 校验失败（401），请确认密钥未被吊销且服务地址正确"
              : "Token verification failed (401); check that the token is active and --url is correct"
          );
        }
        user = me.user;
      }
      saveCliConfig(cfg);
      printOutput(
        {
          ok: true,
          configPath: cfg.configPath,
          url: cfg.baseUrl,
          publicUrl: cfg.publicUrl,
          user,
        },
        asJson
      );
      return;
    }

    case "list": {
      const res = await client.listBoards();
      const showArchived = Boolean(flags.archived);
      const boards = res.boards
        .filter((b) => (showArchived ? true : !b.archived))
        .map((b) => ({
          id: b.id,
          name: b.name,
          archived: b.archived,
          cards: b.cardCount,
          core: b.coreCount,
          fuzzy: b.fuzzyCount,
          urgent: b.urgentCount,
          url: client.boardUrl(b.id),
        }));
      printOutput({ activeBoardId: res.activeBoardId, boards }, asJson);
      return;
    }

    case "status": {
      const boardId = positional[0];
      if (!boardId) throw new Error("status requires <boardId>");
      const meta = await client.getBoardMeta(boardId);
      const snap = client.loadSnapshot(boardId);
      printOutput(
        {
          ...meta,
          lastAiRev: snap?.rev ?? null,
          changedSinceLastAi: snap ? meta.rev !== snap.rev : null,
          url: client.boardUrl(boardId),
        },
        asJson
      );
      return;
    }

    case "map": {
      const boardId = positional[0];
      if (!boardId) throw new Error("map requires <boardId>");
      const board = await client.getBoard(boardId);
      const maxDepth = parseIntFlag(flags["max-depth"], "max-depth", 32, 1, 32);
      printOutput(buildBoardMap(board, maxDepth), asJson);
      return;
    }

    case "export": {
      const boardId = positional[0];
      if (!boardId) throw new Error("export requires <boardId>");
      const board = await client.getBoard(boardId);
      const maxNodes = parseIntFlag(flags["max-nodes"], "max-nodes", 25, 1, 500);
      const prevSnapshot = flags.diff ? client.loadSnapshot(boardId) : null;
      const view = exportLayerView(board, {
        path: splitPathFlag(flags.path),
        expand: splitCsvFlag(flags.expand),
        maxNodes,
        includeDone: Boolean(flags["include-done"]),
        autoInline: !flags["no-auto-inline"],
        prevSnapshot,
      });
      if (flags["save-snapshot"]) {
        client.saveSnapshot(captureSemanticSnapshot(board));
      }
      printOutput(view, asJson);
      return;
    }

    case "query": {
      const boardId = positional[0];
      if (!boardId) throw new Error("query requires <boardId>");
      const board = await client.getBoard(boardId);
      const prevSnapshot = flags.changed ? client.loadSnapshot(boardId) : null;
      const hits = queryBoardNodes(board, {
        orbs: splitCsvFlag(flags.orb) as AIPlanOrb[],
        changedOnly: Boolean(flags.changed),
        urgentOnly: Boolean(flags.urgent),
        text: typeof flags.text === "string" ? flags.text : undefined,
        prevSnapshot,
      });
      printOutput({ board: boardId, rev: board.rev ?? 0, count: hits.length, hits }, asJson);
      return;
    }

    case "validate": {
      const raw = readInputText(positional[0]);
      const parsed = parseAndValidatePlanText(raw);
      if (!parsed.validation.valid) {
        printOutput(parsed.validation, asJson);
        process.exitCode = 1;
        return;
      }
      const layout = await layoutAIPlan(parsed.plan);
      const strictFail = Boolean(flags.strict) && parsed.validation.warnings.length > 0;
      printOutput(
        {
          valid: !strictFail,
          totalNodes: layout.totalNodes,
          stageCount: layout.stageCount,
          spatial: layout.rootSpatial,
          warnings: parsed.validation.warnings,
        },
        asJson
      );
      if (strictFail) process.exitCode = 1;
      return;
    }

    case "create": {
      const raw = readInputText(positional[0]);
      const parsed = parseAndValidatePlanText(raw);
      if (!parsed.validation.valid) {
        printOutput(parsed.validation, asJson);
        process.exitCode = 1;
        return;
      }
      const layout = await layoutAIPlan(parsed.plan);
      const created = await client.createFromPlan(layout.plan, Boolean(flags.activate));
      client.saveSnapshot(captureSemanticSnapshot(created.board));
      printOutput(
        {
          id: created.board.id,
          name: created.board.name,
          rev: created.board.rev ?? 1,
          url: client.boardUrl(created.board.id),
          totalNodes: layout.totalNodes,
          spatial: layout.rootSpatial,
          warnings: [...parsed.validation.warnings, ...(created.warnings ?? [])],
        },
        asJson
      );
      return;
    }

    case "patch": {
      const boardId = positional[0];
      if (!boardId) throw new Error("patch requires <boardId>");
      let ops: BoardPatchOp[] = [];
      let expectedRev =
        flags["expected-rev"] !== undefined
          ? parseIntFlag(flags["expected-rev"], "expected-rev", 1, 1, 1_000_000_000)
          : undefined;

      if (typeof flags.ops === "string") {
        const raw = readInputText(flags.ops);
        const parsed = parseYaml(raw) as BoardPatchOp[] | { expectedRev?: number; ops?: BoardPatchOp[] };
        if (Array.isArray(parsed)) {
          ops = parsed;
        } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.ops)) {
          ops = parsed.ops;
          if (expectedRev === undefined && typeof parsed.expectedRev === "number") {
            expectedRev = parsed.expectedRev;
          }
        } else {
          throw new Error("--ops file must contain an ops array or { ops: [...] }");
        }
      } else if (typeof flags.node === "string") {
        const op: Extract<BoardPatchOp, { op: "update_node" }> = {
          op: "update_node",
          path: splitPathFlag(flags.path),
          nodeId: flags.node,
        };
        if (typeof flags.md === "string") op.md = flags.md;
        if (typeof flags["append-md"] === "string") op.appendMd = flags["append-md"];
        if (typeof flags.orb === "string") op.orb = flags.orb as AIPlanOrb;
        if (typeof flags.shape === "string") op.shape = flags.shape as CardShape;
        if (typeof flags.deadline === "string") op.deadline = flags.deadline;
        if (flags.collapsed === true) op.collapsed = true;
        else if (flags.unfold === true) op.collapsed = false;
        ops.push(op);
      } else {
        throw new Error("patch requires --ops <file|-> or --node <nodeId>");
      }

      // Compute safe AABB placement for any add_node op missing explicit pos
      const needsPlacement = ops.some((o) => o.op === "add_node" && !o.pos && !o.node.pos);
      if (needsPlacement) {
        const board = await client.getBoard(boardId);
        for (const op of ops) {
          if (op.op !== "add_node" || op.pos || op.node.pos) continue;
          const chain = resolveLayerChain(board, op.path);
          const layer = chain[chain.length - 1]?.layer ?? board.root;
          const html = markdownToCardHtml(op.node.md);
          const draftNode = {
            id: op.node.id,
            html,
            title: extractTitleFromMarkdown(op.node.md),
            x: 0,
            y: 0,
            weight: 0 as const,
            flow: "none" as const,
            done: false,
            shape: op.node.shape,
            deadline: op.node.deadline,
            children: { nodes: [], edges: [] },
          };
          const visibleNodes = getVisiblePlacementNodes(layer);
          const anchor =
            visibleNodes.length > 0
              ? {
                  x: visibleNodes[visibleNodes.length - 1].x,
                  y: visibleNodes[visibleNodes.length - 1].y + 110,
                }
              : { x: 0, y: 0 };
          const safePos = findNonOverlappingWorldPos(
            visibleNodes,
            anchor.x,
            anchor.y,
            estimateCardBox(draftNode),
            24,
            20,
            collectPlacementObstacles(layer)
          );
          op.pos = safePos;
          layer.nodes.push({ ...draftNode, x: safePos.x, y: safePos.y });
        }
      }

      const res = await client.patchBoardOps(boardId, ops, expectedRev);
      client.saveSnapshot(captureSemanticSnapshot(res.board));
      printOutput(
        {
          id: res.board.id,
          rev: res.board.rev ?? 0,
          applied: res.applied,
          url: client.boardUrl(res.board.id),
        },
        asJson
      );
      return;
    }

    case "archive": {
      const boardId = positional[0];
      if (!boardId) throw new Error("archive requires <boardId>");
      const archived = !flags.undo;
      const res = await client.patchBoardOps(boardId, [{ op: "set_archived", archived }]);
      printOutput({ id: res.board.id, rev: res.board.rev ?? 0, archived: res.board.archived }, asJson);
      return;
    }

    case "snapshot": {
      const boardId = positional[0];
      const outPath = typeof flags.out === "string" ? flags.out : "";
      if (!boardId || !outPath) {
        throw new Error("snapshot requires <boardId> --out <file.png>");
      }
      const vp = flags.viewport === "mobile" ? "mobile" : "desktop";
      const res = await captureBoardSnapshot(cfg, { boardId, outPath, viewport: vp });
      printOutput({ board: boardId, viewport: vp, ...res }, asJson);
      return;
    }

    default: {
      const handled = await handleExtendedCliCommand(cmd, {
        client,
        positional,
        flags,
        asJson,
        readInputText,
        printOutput,
      });
      if (!handled) throw new Error(`Unknown command: ${cmd}`);
    }
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  if (process.argv.includes("--json")) {
    process.stderr.write(JSON.stringify({ error: msg }) + "\n");
  } else {
    process.stderr.write(`[desk-cli] ${msg}\n`);
  }
  process.exit(1);
});
