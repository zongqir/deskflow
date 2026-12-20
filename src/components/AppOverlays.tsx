import React, { lazy, Suspense, useEffect } from "react";
import type { Board, BoardSummary, CardNode, CardPortalRef, SearchHit, SelectionPaletteOps } from "../../shared/types.js";
import { buildCardDeepLink } from "../../shared/deepLink.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import type { AuthUserInfo, BoardSourceRecord } from "../api/client.js";
import type { AiComposeTarget, DeadlinePopState, ToastState } from "../store/useWorkspaceUiStore.js";
import type { RightPanelMode } from "../domain/boardOutline.js";
import type { BoardExecutionPlan, ExecutionItem } from "../domain/boardExecution.js";
import { useAnimatedValue } from "../hooks/useAnimatedMount.js";
import { useI18n } from "../hooks/useLocale.js";
import { copyTextWithFallback } from "../utils/clipboard.js";
import { Presence, ValuePresence } from "./Presence.js";

const DeadlinePopover = lazy(() => import("./DeadlinePopover.js").then((m) => ({ default: m.DeadlinePopover })));
const BoardDrawer = lazy(() => import("./BoardDrawer.js").then((m) => ({ default: m.BoardDrawer })));
const ConflictBanner = lazy(() => import("./ConflictBanner.js").then((m) => ({ default: m.ConflictBanner })));
const CommandPalette = lazy(() => import("./CommandPalette.js").then((m) => ({ default: m.CommandPalette })));
const ShortcutModal = lazy(() => import("./ShortcutModal.js").then((m) => ({ default: m.ShortcutModal })));
const TokenModal = lazy(() => import("./TokenModal.js").then((m) => ({ default: m.TokenModal })));
const HistoryModal = lazy(() => import("./HistoryModal.js").then((m) => ({ default: m.HistoryModal })));
const MoveToBoardModal = lazy(() => import("./MoveToBoardModal.js").then((m) => ({ default: m.MoveToBoardModal })));
const AiComposeModal = lazy(() => import("./AiComposeModal.js").then((m) => ({ default: m.AiComposeModal })));
const SourcesModal = lazy(() => import("./SourcesModal.js").then((m) => ({ default: m.SourcesModal })));
const AiPatchReviewBar = lazy(() => import("./AiPatchReviewBar.js").then((m) => ({ default: m.AiPatchReviewBar })));
const ExecutionPanel = lazy(() => import("./ExecutionPanel.js").then((m) => ({ default: m.ExecutionPanel })));

export type { AiComposeTarget, DeadlinePopState, ToastState };

export interface OverlayChromeProps {
  showCanvasChrome: boolean;
  localBoard?: Board | null;
  conflictRemoteBoard: Board | null;
  conflictBaseBoard?: Board | null;
  spotlightAnchorNode: CardNode | null;
  spotlightChainSize: number;
  onResolveConflictLoadRemote: () => void;
  onResolveConflictForceLocal: () => void;
  onResolveConflictMergeLocal?: (choices?: Record<string, "local" | "remote">) => void;
  onExitSpotlight: () => void;
  onSelectDeadline: (nodeIds: string[], iso: string | undefined) => void;
  onUndo: () => void;
  onFlushAndReload: () => void;
}

export interface OverlayDrawerProps {
  isOffline: boolean;
  isDemo?: boolean;
  boards: BoardSummary[];
  activeBoardId: string | null;
  authUser: AuthUserInfo | null;
  onSelectBoard: (id: string) => void;
  onCreateBoard: () => void;
  onRenameBoard: (id: string, name: string) => void;
  onCopyBoardMarkdown: (id: string) => void;
  onToggleArchive: (id: string, archived: boolean) => void;
  onDeleteBoard: (id: string) => void;
  onReorderBoards?: (order: string[]) => void;
  onDuplicateBoard?: (id: string, opts?: { asTemplate?: boolean }) => void;
  onExportBoardJson?: (id: string) => void;
  onExportWorkspaceZip?: () => void;
  onImportBoardJson?: (file: File) => void;
  onTransferCards?: (nodeIds: string[], targetBoardId: string) => Promise<void>;
  onOpenTransferSelected?: () => void;
  onApplyRestoredBoard: (
    board: Board,
    summary: BoardSummary,
    opts: { activate: boolean; toastText: string }
  ) => void;
  onResetDemo?: () => void;
  onInsertPortalBoard?: (board: BoardSummary) => void;
  onLogout: () => void;
}

export interface OverlayPaletteProps {
  theme?: "day" | "night";
  onJumpToHit: (hit: SearchHit) => void;
  onQuickToggleDone: (hit: SearchHit) => Promise<void>;
  onExportImage?: () => void;
  onCreateEmptyFrame?: () => void;
  onAutoLayout?: () => void;
  onSweepDone?: () => void;
  onToggleTheme?: () => void;
  onOpenPortalPicker?: () => void;
  onInsertPortal?: (ref: CardPortalRef) => void;
  selectionOps?: SelectionPaletteOps;
}

export interface OverlayAiProps {
  canCompose?: boolean;
  busy?: boolean;
  dailyLimit?: number;
  remaining?: number;
  sources?: BoardSourceRecord[];
  sourcesLoading?: boolean;
  activeBoardName?: string;
  onCreateBoard?: (prompt: string) => void;
  onSubmitExpand?: (nodeId: string, prompt: string) => void;
  onSubmitPatch?: (prompt: string) => void;
  onDeleteSource?: (sourceId: string) => void;
  patchReview?: { summary: string; addedCount: number; updatedCount: number } | null;
  onAcceptPatchReview?: () => void;
  onRejectPatchReview?: () => void;
}

export interface OverlayExecutionProps {
  open?: boolean;
  scope?: RightPanelMode;
  loading?: boolean;
  plan?: BoardExecutionPlan | null;
  activeBoard?: Board | null;
  currentPath?: string[];
  onChangeScope?: (scope: RightPanelMode) => void;
  onJumpToItem?: (item: ExecutionItem) => void;
  onJumpToOutlineNode?: (path: string[], nodeId: string) => void;
  onJumpToOutlineStage?: (path: string[], frameId: string) => void;
  onEnterSubCanvasAtPath?: (path: string[], nodeId: string) => void;
  onToggleDone?: (item: ExecutionItem) => void;
  onToggleOutlineDone?: (path: string[], nodeId: string) => void;
  onClose?: () => void;
}

export interface AppOverlaysProps {
  isMobile?: boolean;
  chrome: OverlayChromeProps;
  drawer: OverlayDrawerProps;
  palette: OverlayPaletteProps;
  ai: OverlayAiProps;
  execution: OverlayExecutionProps;
}

export const AppOverlays: React.FC<AppOverlaysProps> = ({
  isMobile = false,
  chrome,
  drawer,
  palette,
  ai,
  execution,
}) => {
  const { t } = useI18n();
  const drawerOpen = useWorkspaceUiStore((s) => s.drawerOpen);
  const cmdOpen = useWorkspaceUiStore((s) => s.cmdOpen);
  const helpOpen = useWorkspaceUiStore((s) => s.helpOpen);
  const sourcesOpen = useWorkspaceUiStore((s) => s.sourcesOpen);
  const tokensOpen = useWorkspaceUiStore((s) => s.tokensOpen);
  const historyTarget = useWorkspaceUiStore((s) => s.historyTarget);
  const aiComposeTarget = useWorkspaceUiStore((s) => s.aiComposeTarget);
  const transferNodeIds = useWorkspaceUiStore((s) => s.transferNodeIds);
  const deadlinePop = useWorkspaceUiStore((s) => s.deadlinePop);
  const toast = useWorkspaceUiStore((s) => s.toast);
  const selectedIds = useWorkspaceUiStore((s) => s.selectedIds);
  const uiActions = useWorkspaceUiStore.getState();

  useEffect(() => {
    const store = useUiTransientStore.getState();
    if (tokensOpen) store.registerBackDismiss("tokens-modal", () => useWorkspaceUiStore.getState().setTokensOpen(false));
    else store.unregisterBackDismiss("tokens-modal");
    if (historyTarget) store.registerBackDismiss("history-modal", () => useWorkspaceUiStore.getState().setHistoryTarget(null));
    else store.unregisterBackDismiss("history-modal");
    return () => { store.unregisterBackDismiss("tokens-modal"); store.unregisterBackDismiss("history-modal"); };
  }, [historyTarget, tokensOpen]);
  const sources = ai.sources ?? [];
  const toastPresence = useAnimatedValue(toast, 110);
  const transferIds =
    transferNodeIds && transferNodeIds.length > 0 && drawer.onTransferCards
      ? transferNodeIds
      : null;
  const execActive = Boolean(
    execution.open &&
      execution.plan &&
      execution.onChangeScope &&
      execution.onJumpToItem &&
      execution.onJumpToOutlineNode &&
      execution.onJumpToOutlineStage &&
      execution.onEnterSubCanvasAtPath &&
      execution.onToggleDone &&
      execution.onToggleOutlineDone &&
      execution.onClose
  );

  return (
    <>
      {chrome.conflictRemoteBoard && (
        <Suspense fallback={null}>
          <ConflictBanner
            localBoard={chrome.localBoard ?? null}
            remoteBoard={chrome.conflictRemoteBoard}
            baseBoard={chrome.conflictBaseBoard ?? null}
            onLoadRemote={chrome.onResolveConflictLoadRemote}
            onForceLocal={chrome.onResolveConflictForceLocal}
            onMergeKeepLocal={chrome.onResolveConflictMergeLocal}
          />
        </Suspense>
      )}

      {!chrome.conflictRemoteBoard && ai.patchReview && ai.onAcceptPatchReview && ai.onRejectPatchReview && (
        <Suspense fallback={null}>
          <AiPatchReviewBar
            summary={ai.patchReview.summary}
            addedCount={ai.patchReview.addedCount}
            updatedCount={ai.patchReview.updatedCount}
            onAccept={ai.onAcceptPatchReview}
            onReject={ai.onRejectPatchReview}
          />
        </Suspense>
      )}

      {chrome.showCanvasChrome && !chrome.conflictRemoteBoard && !ai.patchReview && chrome.spotlightAnchorNode && (
        <div
          className="df-spotlight-pill"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <span>
            {t("spotlight.banner")}<strong>{chrome.spotlightAnchorNode.title || t("common.blankCard")}</strong>
            {t("spotlight.linkedCount", { count: Math.max(0, chrome.spotlightChainSize - 1) })}
          </span>
          <button type="button" className="df-spotlight-pill-exit" onClick={chrome.onExitSpotlight}>
            {t("spotlight.exit")}
          </button>
        </div>
      )}

      <ValuePresence value={deadlinePop} exitMs={105}>
        {(pop) => (
          <Suspense fallback={null}>
            <DeadlinePopover
              anchor={pop.anchor}
              currentDeadline={pop.current}
              isMobile={isMobile}
              onSelect={(iso) => chrome.onSelectDeadline(pop.nodeIds, iso)}
              onClose={uiActions.closeDeadlinePop}
            />
          </Suspense>
        )}
      </ValuePresence>

      <Suspense fallback={null}>
        <Presence open={drawerOpen} exitMs={110}>
          <BoardDrawer
            open
            isMobile={isMobile}
            isOffline={drawer.isOffline}
            isDemo={drawer.isDemo}
            boards={drawer.boards}
            activeBoardId={drawer.activeBoardId}
            authUser={drawer.authUser}
            onClose={() => uiActions.setDrawerOpen(false)}
            onSelectBoard={drawer.onSelectBoard}
            onCreateBoard={drawer.onCreateBoard}
            onOpenAiCompose={ai.canCompose ? uiActions.openAiNewBoard : undefined}
            onRenameBoard={drawer.onRenameBoard}
            onCopyBoardMarkdown={drawer.onCopyBoardMarkdown}
            onToggleArchive={drawer.onToggleArchive}
            onDeleteBoard={drawer.onDeleteBoard}
            onReorderBoards={drawer.onReorderBoards}
            onDuplicateBoard={drawer.onDuplicateBoard}
            onExportBoardJson={drawer.onExportBoardJson}
            onExportWorkspaceZip={drawer.onExportWorkspaceZip}
            onImportBoardJson={drawer.onImportBoardJson}
            onOpenHistory={drawer.isDemo ? undefined : (id, name) => uiActions.setHistoryTarget({ id, name })}
            onRestoreTrash={(restored, summary) =>
              drawer.onApplyRestoredBoard(restored, summary, {
                activate: true,
                toastText: t("toast.restoredBoard", { name: restored.name }),
              })
            }
            onResetDemo={drawer.onResetDemo}
            onOpenShortcuts={() => uiActions.setHelpOpen(true)}
            onOpenTokens={drawer.authUser && !drawer.isDemo ? () => uiActions.setTokensOpen(true) : undefined}
            onInsertPortalBoard={drawer.onInsertPortalBoard}
            onLogout={drawer.onLogout}
          />
        </Presence>

        <Presence open={cmdOpen} exitMs={110}>
          <CommandPalette
            open
            isOffline={drawer.isOffline}
            boards={drawer.boards}
            activeBoardId={drawer.activeBoardId}
            theme={palette.theme}
            actions={{
              selection: palette.selectionOps,
              onSelectBoard: drawer.onSelectBoard,
              onCreateBoard: drawer.onCreateBoard,
              onDuplicateAsTemplate:
                drawer.activeBoardId && drawer.onDuplicateBoard
                  ? () => drawer.onDuplicateBoard?.(drawer.activeBoardId!, { asTemplate: true })
                  : undefined,
              onTransferSelected: drawer.onOpenTransferSelected,
              onOpenHistory:
                !drawer.isDemo && drawer.activeBoardId && chrome.localBoard
                  ? () => uiActions.setHistoryTarget({ id: drawer.activeBoardId!, name: chrome.localBoard!.name })
                  : undefined,
              onExportJson:
                drawer.activeBoardId && drawer.onExportBoardJson
                  ? () => drawer.onExportBoardJson?.(drawer.activeBoardId!)
                  : undefined,
              onExportWorkspaceZip: drawer.isDemo ? undefined : drawer.onExportWorkspaceZip,
              onCopyMarkdown: drawer.activeBoardId
                ? () => drawer.onCopyBoardMarkdown(drawer.activeBoardId!)
                : undefined,
              onCopyCardDeepLink:
                drawer.activeBoardId && selectedIds.size === 1
                  ? () => {
                      const [nodeId] = selectedIds;
                      const url = buildCardDeepLink(window.location.origin, {
                        boardId: drawer.activeBoardId!,
                        path: execution.currentPath ?? [],
                        nodeId,
                      });
                      void copyTextWithFallback(url).then((ok) =>
                        uiActions.showToast(ok ? t("toast.copiedDeepLink") : t("toast.copyFailed"))
                      );
                    }
                  : undefined,
              onAutoLayout: palette.onAutoLayout,
              onCreateEmptyFrame: palette.onCreateEmptyFrame,
              onSweepDone: palette.onSweepDone,
              onToggleTheme: palette.onToggleTheme,
              onOpenPortalPicker: palette.onOpenPortalPicker,
              onOpenShortcuts: () => uiActions.setHelpOpen(true),
            }}
            onClose={() => uiActions.setCmdOpen(false)}
            onJumpToHit={palette.onJumpToHit}
            onInsertPortal={palette.onInsertPortal}
            onQuickToggleDone={palette.onQuickToggleDone}
            onAiCreateBoard={ai.onCreateBoard}
            onExportImage={palette.onExportImage}
          />
        </Presence>
        <Presence open={helpOpen} exitMs={110}>
          <ShortcutModal open onClose={() => uiActions.setHelpOpen(false)} />
        </Presence>
        <Presence open={tokensOpen} exitMs={110}>
          <TokenModal open onClose={() => uiActions.setTokensOpen(false)} />
        </Presence>
        <ValuePresence value={transferIds} exitMs={110}>
          {(ids) =>
            drawer.onTransferCards ? (
              <MoveToBoardModal
                nodeIds={ids}
                activeBoardId={drawer.activeBoardId}
                boards={drawer.boards}
                onMove={drawer.onTransferCards}
                onClose={() => uiActions.setTransferNodeIds(null)}
              />
            ) : null
          }
        </ValuePresence>
        <ValuePresence value={historyTarget} exitMs={110}>
          {(target) => (
            <HistoryModal
              boardId={target.id}
              boardName={target.name}
              currentBoard={target.id === chrome.localBoard?.id ? chrome.localBoard : null}
              onClose={() => uiActions.setHistoryTarget(null)}
              onRestored={(restored, summary, rev) =>
                drawer.onApplyRestoredBoard(restored, summary, {
                  activate: restored.id === drawer.activeBoardId,
                  toastText: t("toast.restoredSnapshot", { rev }),
                })
              }
            />
          )}
        </ValuePresence>
        <ValuePresence value={aiComposeTarget} exitMs={110}>
          {(target) =>
            ai.onCreateBoard && ai.onSubmitExpand && ai.onSubmitPatch ? (
              <AiComposeModal
                target={target}
                busy={ai.busy ?? false}
                dailyLimit={ai.dailyLimit}
                remaining={ai.remaining}
                sourcesCount={sources.length}
                onOpenSources={() => uiActions.setSourcesOpen(true)}
                onClose={() => uiActions.setAiComposeTarget(null)}
                onSubmitBoard={ai.onCreateBoard}
                onSubmitExpand={ai.onSubmitExpand}
                onSubmitPatch={ai.onSubmitPatch}
              />
            ) : null
          }
        </ValuePresence>
        <Presence open={Boolean(sourcesOpen && ai.onDeleteSource)} exitMs={110}>
          {ai.onDeleteSource && (
            <SourcesModal
              open
              boardName={ai.activeBoardName ?? ""}
              sources={sources}
              loading={ai.sourcesLoading ?? false}
              onClose={() => uiActions.setSourcesOpen(false)}
              onDelete={ai.onDeleteSource}
            />
          )}
        </Presence>
        <Presence open={execActive} exitMs={105}>
          {execution.plan &&
            execution.onChangeScope &&
            execution.onJumpToItem &&
            execution.onJumpToOutlineNode &&
            execution.onJumpToOutlineStage &&
            execution.onEnterSubCanvasAtPath &&
            execution.onToggleDone &&
            execution.onToggleOutlineDone &&
            execution.onClose && (
              <ExecutionPanel
                scope={execution.scope ?? "board"}
                board={execution.activeBoard ?? null}
                plan={execution.plan}
                loading={execution.loading ?? false}
                activeBoardId={drawer.activeBoardId}
                currentPath={execution.currentPath ?? []}
                selectedIds={selectedIds}
                onChangeScope={execution.onChangeScope}
                onJumpToItem={execution.onJumpToItem}
                onJumpToOutlineNode={execution.onJumpToOutlineNode}
                onJumpToOutlineStage={execution.onJumpToOutlineStage}
                onEnterSubCanvasAtPath={execution.onEnterSubCanvasAtPath}
                onToggleDone={execution.onToggleDone}
                onToggleOutlineDone={execution.onToggleOutlineDone}
                onClose={execution.onClose}
              />
            )}
        </Presence>
      </Suspense>

      {toastPresence.value && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={`df-toast${
            chrome.conflictRemoteBoard || ai.patchReview || (chrome.showCanvasChrome && chrome.spotlightAnchorNode)
              ? " has-top-banner"
              : ""
          }${toastPresence.exiting ? " is-exiting" : ""}`}
        >
          <span>{toastPresence.value.text}</span>
          {toastPresence.value.undo && (
            <button
              type="button"
              className="df-toast-undo"
              onClick={() => {
                uiActions.dismissToast();
                chrome.onUndo();
              }}
            >
              {t("common.undo")}
            </button>
          )}
          {toastPresence.value.reload && (
            <button type="button" className="df-toast-undo" onClick={chrome.onFlushAndReload}>
              {t("common.refreshNow")}
            </button>
          )}
          {toastPresence.value.actionLabel && toastPresence.value.onAction && (
            <button
              type="button"
              className="df-toast-undo"
              onClick={() => {
                const fn = toastPresence.value?.onAction;
                uiActions.dismissToast();
                fn?.();
              }}
            >
              {toastPresence.value.actionLabel}
            </button>
          )}
        </div>
      )}
    </>
  );
};
