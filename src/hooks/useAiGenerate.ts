import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, ViewportState } from "../../shared/types.js";
import type { AIJobMode, AIJobSnapshot, AIStartJobRequest, AIStatusResponse } from "../../shared/contracts.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type BoardSourceRecord } from "../api/client.js";
import { resolveLayerChain } from "../domain/index.js";
import type { AiPatchReviewState } from "./aiJobApply.js";
import type { AiComposeTarget } from "./useCanvasUiState.js";
import { useAiPatchReview } from "./useAiPatchReview.js";
import {
  buildExpandNodeRequest,
  buildPatchLayerRequest,
  buildRetryComposeTarget,
  type LastAiSubmission,
} from "./aiRequestBuilders.js";
import type { ToastOptions } from "./useSessionSync.js";

export type { AiPatchReviewState };

function pathKey(path: string[]): string {
  return path.join("/");
}

export interface UseAiGenerateParams {
  authState: "checking" | "locked" | "ready" | "offline";
  bootPending?: boolean;
  bootstrapStatus?: AIStatusResponse | null;
  bootstrapSeq?: number;
  isOffline: boolean;
  isMobile: boolean;
  boardId: string | null;
  boardRef: React.MutableRefObject<Board | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  path: string[];
  pathRef: React.MutableRefObject<string[]>;
  selectedIds: Set<string>;
  mutateBoard: (
    updater: (draft: Board) => Board,
    opts?: { recordHistory?: boolean; save?: boolean }
  ) => void;
  onSelectIds: (ids: Set<string>) => void;
  onCreateBoard: () => Promise<Board | null>;
  onSelectBoard: (id: string) => Promise<void>;
  onEnterSubCanvas: (nodeId: string) => void;
  onViewportChange: (vp: ViewportState) => void;
  onSourcesUpdated?: (boardId: string, sources: BoardSourceRecord[]) => void;
  onReopenCompose?: (target: AiComposeTarget) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export interface AiGenerateController {
  enabled: boolean;
  model: string;
  dailyLimit: number;
  remaining: number;
  busy: boolean;
  busyStage: string | null;
  busyMode: AIJobMode | null;
  busyBoardId: string | null;
  busyPathKey: string | null;
  error: string | null;
  patchReview: AiPatchReviewState | null;
  acceptPatchReview: () => void;
  rejectPatchReview: () => void;
  generateOnCurrentBoard: (prompt: string) => Promise<void>;
  createBoardWithAi: (prompt: string) => Promise<void>;
  expandCurrentSubCanvas: (prompt?: string) => Promise<void>;
  expandCardIntoSubCanvas: (nodeId: string, prompt?: string) => void;
  patchCurrentLayer: (prompt: string) => Promise<void>;
  cancelJob: () => Promise<void>;
  clearError: () => void;
}

export function useAiGenerate({
  authState,
  bootPending = false,
  bootstrapStatus,
  bootstrapSeq,
  isOffline,
  isMobile,
  boardId,
  boardRef,
  stageRef,
  path,
  pathRef,
  selectedIds,
  mutateBoard,
  onSelectIds,
  onCreateBoard,
  onSelectBoard,
  onEnterSubCanvas,
  onViewportChange,
  onSourcesUpdated,
  onReopenCompose,
  showToast,
}: UseAiGenerateParams): AiGenerateController {
  const [enabled, setEnabled] = useState(false);
  const [model, setModel] = useState("");
  const [dailyLimit, setDailyLimit] = useState(0);
  const [remaining, setRemaining] = useState(0);

  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<AIJobMode | null>(null);
  const [busyBoardId, setBusyBoardId] = useState<string | null>(null);
  const [busyPathKey, setBusyPathKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeJobIdRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const pollErrorCountRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);
  const unclaimedJobsRef = useRef<Map<string, AIJobSnapshot>>(new Map());
  const applyingJobIdsRef = useRef<Set<string>>(new Set());
  const lastSubmissionRef = useRef<LastAiSubmission | null>(null);

  const buildRetryToastOpts = useCallback((): ToastOptions | undefined => {
    const sub = lastSubmissionRef.current;
    if (!sub || !sub.req.prompt.trim() || !onReopenCompose) return undefined;
    return {
      actionLabel: t("toast.aiRetryAction"),
      onAction: () => {
        onReopenCompose(buildRetryComposeTarget(sub, boardRef.current, pathRef.current));
      },
    };
  }, [boardRef, onReopenCompose, pathRef]);

  const { patchReview, patchReviewRef, startPatchReview, acceptPatchReview, rejectPatchReview } =
    useAiPatchReview({
      boardId,
      boardRef,
      pathRef,
      mutateBoard,
      onSelectIds,
      onSourcesUpdated,
      showToast,
    });

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      stopPolling();
    };
  }, [stopPolling]);

  const clearError = useCallback(() => setError(null), []);

  const resetBusy = useCallback(() => {
    stopPolling();
    activeJobIdRef.current = null;
    busyRef.current = false;
    pollErrorCountRef.current = 0;
    setBusy(false);
    setBusyStage(null);
    setBusyMode(null);
    setBusyBoardId(null);
    setBusyPathKey(null);
  }, [stopPolling]);

  const tryApplyJob = useCallback(
    async (job: AIJobSnapshot): Promise<boolean> => {
      if (applyingJobIdsRef.current.has(job.id)) return false;
      applyingJobIdsRef.current.add(job.id);
      try {
        const { applyCompletedAiJob } = await import("./aiJobApply.js");
        const outcome = await applyCompletedAiJob(job, {
          isMobile, boardRef, pathRef, stageRef, unmountedRef, mutateBoard,
          onStartPatchReview: startPatchReview, onSelectIds, onViewportChange, onSourcesUpdated, showToast,
        });
        if (outcome === "applied") {
          unclaimedJobsRef.current.delete(job.id);
          return true;
        }
        if (outcome === "mismatch") unclaimedJobsRef.current.set(job.id, job);
        return false;
      } finally {
        applyingJobIdsRef.current.delete(job.id);
      }
    },
    [boardRef, isMobile, mutateBoard, onSelectIds, onSourcesUpdated, onViewportChange, pathRef, showToast, stageRef, startPatchReview]
  );

  const pollJobById = useCallback(
    (jobId: string, targetBoardId: string, targetPath: string[], delayMs = 450) => {
      stopPolling();
      activeJobIdRef.current = jobId;
      const poll = async () => {
        if (unmountedRef.current || activeJobIdRef.current !== jobId) return;
        try {
          const { job } = await api.getAiJob(jobId);
          if (unmountedRef.current || activeJobIdRef.current !== jobId) return;
          setRemaining(job.quotaRemaining);
          if (job.stage) setBusyStage(job.stage);

          if (job.status === "pending" || job.status === "running") {
            pollErrorCountRef.current = 0;
            pollTimerRef.current = window.setTimeout(() => void poll(), 1200);
            return;
          }

          resetBusy();

          if (job.status === "canceled") {
            showToast(t("toast.aiCancelled"), buildRetryToastOpts());
            return;
          }
          if (job.status === "error" || !job.result) {
            const errMsg = job.error || t("toast.aiFailed");
            setError(errMsg);
            showToast(errMsg, buildRetryToastOpts());
            return;
          }
          lastSubmissionRef.current = null;

          const resolvedBoardId = job.targetBoardId || targetBoardId;
          const enrichedJob: AIJobSnapshot = {
            ...job,
            targetBoardId: resolvedBoardId,
            targetPath: job.targetPath ?? targetPath,
          };

          if (boardRef.current?.id === resolvedBoardId) {
            await tryApplyJob(enrichedJob);
            return;
          }

          unclaimedJobsRef.current.set(enrichedJob.id, enrichedJob);
          const label = enrichedJob.result?.name?.trim() || enrichedJob.promptPreview || t("topbar.aiCompose");
          showToast(t("toast.aiDone", { label }), {
            actionLabel: t("common.view"),
            onAction: () => void onSelectBoard(resolvedBoardId),
          });
        } catch (err) {
          if (unmountedRef.current || activeJobIdRef.current !== jobId) return;
          if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
            resetBusy();
            setError(err.message);
            showToast(err.message);
            return;
          }
          pollErrorCountRef.current += 1;
          if (pollErrorCountRef.current >= 8) {
            resetBusy();
            const msg = t("toast.aiFailed");
            setError(msg);
            showToast(msg, buildRetryToastOpts());
            return;
          }
          const backoff = Math.min(15_000, 1800 * Math.pow(2, pollErrorCountRef.current - 1));
          pollTimerRef.current = window.setTimeout(() => void poll(), backoff);
        }
      };

      pollTimerRef.current = window.setTimeout(() => void poll(), delayMs);
    },
    [boardRef, buildRetryToastOpts, onSelectBoard, resetBusy, showToast, stopPolling, tryApplyJob]
  );

  const pollJobByIdRef = useRef<
    (jobId: string, targetBoardId: string, targetPath: string[], delayMs?: number) => void
  >(() => {});
  pollJobByIdRef.current = pollJobById;
  const consumedBootstrapSeqRef = useRef<number | null>(null);

  const applyAiStatus = useCallback((res: AIStatusResponse) => {
    setEnabled(Boolean(res.enabled));
    setModel(res.model ?? "");
    setDailyLimit(res.dailyLimit ?? 0);
    setRemaining(res.remaining ?? 0);

    for (const pj of res.pendingJobs ?? []) {
      if (pj.status === "done" && pj.targetBoardId) {
        unclaimedJobsRef.current.set(pj.id, pj);
      } else if ((pj.status === "pending" || pj.status === "running") && !activeJobIdRef.current) {
        busyRef.current = true;
        setBusy(true);
        setBusyStage(pj.stage ?? "generating");
        setBusyMode(pj.mode);
        setBusyBoardId(pj.targetBoardId ?? null);
        setBusyPathKey(pathKey(pj.targetPath ?? []));
        pollJobByIdRef.current(pj.id, pj.targetBoardId ?? "", pj.targetPath ?? [], 300);
      }
    }
  }, []);

  // Sync status & recover active/unclaimed jobs on login or page reload (skips request when seeded by /api/bootstrap)
  useEffect(() => {
    if (authState !== "ready" || isOffline) {
      setEnabled(false);
      return;
    }
    if (bootPending) return;
    if (bootstrapStatus && typeof bootstrapSeq === "number" && consumedBootstrapSeqRef.current !== bootstrapSeq) {
      consumedBootstrapSeqRef.current = bootstrapSeq;
      applyAiStatus(bootstrapStatus);
      return;
    }
    if (bootstrapStatus && typeof bootstrapSeq === "number" && consumedBootstrapSeqRef.current === bootstrapSeq) {
      return;
    }
    let cancelled = false;
    api
      .aiStatus()
      .then((res) => {
        if (cancelled || unmountedRef.current) return;
        applyAiStatus(res);
      })
      .catch(() => {
        if (!cancelled && !unmountedRef.current) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyAiStatus, authState, bootPending, bootstrapSeq, bootstrapStatus, isOffline]);

  // Auto-claim completed jobs whenever the user switches back to targetBoardId
  useEffect(() => {
    if (!boardId || authState !== "ready" || isOffline) return;
    const match = Array.from(unclaimedJobsRef.current.values()).find(
      (j) => j.targetBoardId === boardId && !j.claimed
    );
    if (!match) return;

    let cancelled = false;
    const hydrate = async () => {
      const fullJob = match.result ? match : (await api.getAiJob(match.id)).job;
      if (cancelled || unmountedRef.current) return;
      await tryApplyJob(fullJob);
    };
    void hydrate().catch((err: unknown) => {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        unclaimedJobsRef.current.delete(match.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authState, boardId, isOffline, tryApplyJob]);

  const startJob = useCallback(
    async (req: AIStartJobRequest, targetBoardId: string, targetPath: string[]) => {
      if (!enabled || isOffline || busy || busyRef.current) return;
      busyRef.current = true;
      if (patchReviewRef.current) acceptPatchReview();
      stopPolling();
      lastSubmissionRef.current = { req, targetPath };
      setError(null);
      setBusy(true);
      setBusyStage("generating");
      setBusyMode(req.mode);
      setBusyBoardId(targetBoardId);
      setBusyPathKey(pathKey(targetPath));

      try {
        const started = await api.startAiJob({ ...req, targetBoardId, targetPath });
        if (unmountedRef.current) return;
        setRemaining(started.job.quotaRemaining);
        setDailyLimit(started.job.quotaLimit);
        pollJobById(started.job.id, targetBoardId, targetPath, 450);
      } catch (err) {
        if (unmountedRef.current) return;
        const msg = err instanceof ApiError ? err.message : t("toast.aiStartFailed");
        resetBusy();
        setError(msg);
        showToast(msg, buildRetryToastOpts());
      }
    },
    [
      acceptPatchReview,
      buildRetryToastOpts,
      busy,
      enabled,
      isOffline,
      patchReviewRef,
      pollJobById,
      resetBusy,
      showToast,
      stopPolling,
    ]
  );

  const generateOnCurrentBoard = useCallback(
    async (prompt: string) => {
      const clean = prompt.trim();
      const board = boardRef.current;
      if (!clean || !board) return;
      await startJob({ mode: "board", prompt: clean, boardName: board.name }, board.id, []);
    },
    [boardRef, startJob]
  );

  const createBoardWithAi = useCallback(
    async (prompt: string) => {
      const clean = prompt.trim();
      if (!clean || !enabled || isOffline || busy || busyRef.current) return;
      const created = await onCreateBoard();
      if (!created) return;
      await startJob({ mode: "board", prompt: clean, boardName: created.name }, created.id, []);
    },
    [busy, enabled, isOffline, onCreateBoard, startJob]
  );

  const startExpandForTarget = useCallback(
    async (board: Board, targetPath: string[], prompt = "") => {
      const req = await buildExpandNodeRequest(board, targetPath, prompt);
      if (req) await startJob(req, board.id, targetPath);
    },
    [startJob]
  );

  const expandCurrentSubCanvas = useCallback(
    async (prompt = "") => {
      const board = boardRef.current;
      if (!board || path.length === 0) return;
      await startExpandForTarget(board, path, prompt);
    },
    [boardRef, path, startExpandForTarget]
  );

  const expandCardIntoSubCanvas = useCallback(
    (nodeId: string, prompt = "") => {
      const board = boardRef.current;
      if (!board || !enabled || isOffline || busy || busyRef.current) return;
      const nextPath = [...path, nodeId];
      const chain = resolveLayerChain(board, nextPath);
      const targetLayer = chain[chain.length - 1]?.layer;
      onEnterSubCanvas(nodeId);
      if (targetLayer && targetLayer.nodes.length === 0) {
        void startExpandForTarget(board, nextPath, prompt);
      }
    },
    [boardRef, busy, enabled, isOffline, onEnterSubCanvas, path, startExpandForTarget]
  );

  const patchCurrentLayer = useCallback(
    async (prompt: string) => {
      const clean = prompt.trim();
      const board = boardRef.current;
      if (!clean || !board || !enabled || isOffline || busy || busyRef.current) return;
      const req = await buildPatchLayerRequest(board, path, selectedIds, clean);
      await startJob(req, board.id, path);
    },
    [boardRef, busy, enabled, isOffline, path, selectedIds, startJob]
  );

  const cancelJob = useCallback(async () => {
    const id = activeJobIdRef.current;
    resetBusy();
    if (!id) return;
    try {
      await api.cancelAiJob(id);
    } catch {
      // Ignore cancel race if job already finished
    }
  }, [resetBusy]);

  useEffect(() => {
    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{ jobId?: string; status?: string; stage?: string }>).detail;
      if (!detail?.jobId || detail.jobId !== activeJobIdRef.current) return;
      if (detail.stage) setBusyStage(detail.stage);
    };
    window.addEventListener("deskflow:ai-job-progress", onProgress);
    return () => window.removeEventListener("deskflow:ai-job-progress", onProgress);
  }, []);

  return {
    enabled, model, dailyLimit, remaining, busy, busyStage, busyMode, busyBoardId, busyPathKey, error,
    patchReview, acceptPatchReview, rejectPatchReview, generateOnCurrentBoard, createBoardWithAi,
    expandCurrentSubCanvas, expandCardIntoSubCanvas, patchCurrentLayer, cancelJob, clearError,
  };
}
