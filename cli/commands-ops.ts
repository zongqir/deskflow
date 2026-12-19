import fs from "node:fs";
import path from "node:path";
import type { Board } from "../shared/types.js";
import { captureSemanticSnapshot } from "../src/domain/aiDiff.js";
import type { DeskFlowClient } from "./client.js";

export interface OpsCommandContext {
  client: DeskFlowClient;
  positional: string[];
  flags: Record<string, string | boolean>;
  asJson: boolean;
  readInputText: (fileArg?: string) => string;
  printOutput: (data: unknown, asJson: boolean) => void;
}

/**
 * Handles extended workspace operations (triage, snapshots/restore, trash, duplicate, import).
 * Returns true if the command was handled.
 */
export async function handleExtendedCliCommand(
  cmd: string,
  ctx: OpsCommandContext
): Promise<boolean> {
  const { client, positional, flags, asJson, readInputText, printOutput } = ctx;

  switch (cmd) {
    case "triage": {
      const res = await client.triage();
      printOutput(res, asJson);
      return true;
    }

    case "snapshots": {
      const boardId = positional[0];
      if (!boardId) throw new Error("snapshots requires <boardId>");
      const res = await client.listSnapshots(boardId);
      printOutput({ boardId, snapshots: res.snapshots }, asJson);
      return true;
    }

    case "restore": {
      const boardId = positional[0];
      const snapId = positional[1];
      if (!boardId || !snapId) throw new Error("restore requires <boardId> <snapId>");
      const res = await client.restoreSnapshot(boardId, snapId);
      client.saveSnapshot(captureSemanticSnapshot(res.board));
      printOutput(
        {
          id: res.board.id,
          name: res.board.name,
          rev: res.board.rev ?? 0,
          url: client.boardUrl(res.board.id),
        },
        asJson
      );
      return true;
    }

    case "trash": {
      const restoreId = typeof flags.restore === "string" ? flags.restore : "";
      if (restoreId) {
        const res = await client.restoreTrash(restoreId);
        client.saveSnapshot(captureSemanticSnapshot(res.board));
        printOutput(
          {
            restored: true,
            id: res.board.id,
            name: res.board.name,
            rev: res.board.rev ?? 0,
            url: client.boardUrl(res.board.id),
          },
          asJson
        );
        return true;
      }
      const res = await client.listTrash();
      printOutput({ items: res.items }, asJson);
      return true;
    }

    case "duplicate": {
      const boardId = positional[0];
      if (!boardId) throw new Error("duplicate requires <boardId>");
      const asTemplate = Boolean(flags["as-template"]);
      const res = await client.duplicateBoard(boardId, asTemplate);
      client.saveSnapshot(captureSemanticSnapshot(res.board));
      printOutput(
        {
          id: res.board.id,
          name: res.board.name,
          asTemplate,
          rev: res.board.rev ?? 0,
          url: client.boardUrl(res.board.id),
        },
        asJson
      );
      return true;
    }

    case "import": {
      const fileArg = positional[0];
      if (!fileArg) throw new Error("import requires <file.json|file.zip|->");
      if (fileArg !== "-" && fileArg.toLowerCase().endsWith(".zip")) {
        const rawZip = fs.readFileSync(fileArg);
        const res = await client.importWorkspaceZip(rawZip);
        client.saveSnapshot(captureSemanticSnapshot(res.activeBoard));
        printOutput(
          {
            importedCount: res.importedCount,
            activeBoardId: res.activeBoard.id,
            activeBoardName: res.activeBoard.name,
            url: client.boardUrl(res.activeBoard.id),
          },
          asJson
        );
        return true;
      }
      const raw = readInputText(fileArg);
      const parsed = JSON.parse(raw) as Partial<Board>;
      const res = await client.importBoard(parsed);
      client.saveSnapshot(captureSemanticSnapshot(res.board));
      printOutput(
        {
          id: res.board.id,
          name: res.board.name,
          rev: res.board.rev ?? 0,
          url: client.boardUrl(res.board.id),
        },
        asJson
      );
      return true;
    }

    case "search": {
      const q = positional.join(" ").trim();
      const res = await client.search(q);
      printOutput(res, asJson);
      return true;
    }

    case "transfer": {
      const srcBoardId = positional[0];
      const targetBoardId = typeof flags.to === "string" ? flags.to.trim() : "";
      const nodesRaw = typeof flags.nodes === "string" ? flags.nodes : "";
      const nodeIds = nodesRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const pathStr = typeof flags.path === "string" ? flags.path.trim() : "";
      const nodePath =
        pathStr && pathStr !== "root"
          ? pathStr.split("/").map((s) => s.trim()).filter(Boolean)
          : [];
      if (!srcBoardId || !targetBoardId || nodeIds.length === 0) {
        throw new Error("transfer requires <srcBoardId> --to <targetBoardId> --nodes <id1,id2> [--path a/b]");
      }
      const res = await client.transferCards(srcBoardId, {
        path: nodePath,
        nodeIds,
        targetBoardId,
      });
      client.saveSnapshot(captureSemanticSnapshot(res.sourceBoard));
      if (res.targetBoard) {
        client.saveSnapshot(captureSemanticSnapshot(res.targetBoard));
      }
      printOutput(
        {
          movedCount: res.movedCount,
          sourceBoardId: res.sourceSummary.id,
          sourceRev: res.sourceBoard.rev ?? 0,
          targetBoardId: res.targetSummary.id,
          targetBoardName: res.targetSummary.name,
          targetUrl: client.boardUrl(res.targetSummary.id),
        },
        asJson
      );
      return true;
    }

    case "doctor":
    case "diagnostics": {
      const res = await client.diagnostics();
      printOutput(res, asJson);
      return true;
    }

    case "backup": {
      const today = new Date().toISOString().slice(0, 10);
      const outPath =
        typeof flags.out === "string" && flags.out.trim()
          ? flags.out.trim()
          : `deskflow-workspace-${today}.zip`;
      const absOut = path.resolve(outPath);
      const buf = await client.exportWorkspaceZip();
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      const tmp = `${absOut}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, absOut);
      printOutput({ ok: true, out: absOut, bytes: buf.byteLength }, asJson);
      return true;
    }

    default:
      return false;
  }
}
