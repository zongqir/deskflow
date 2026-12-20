import { useCallback, useEffect, useRef } from "react";
import type { AIJobMode, AIJobSnapshot, AIStatusResponse } from "../../shared/contracts.js";
import { api, ApiError } from "../api/client.js";

function pathKey(path: string[]): string {
  return path.join("/");
}

export interface UseAiStatusSyncParams {
  authState: "checking" | "locked" | "ready" | "offline";
  bootPending: boolean;
  bootstrapStatus?: AIStatusResponse | null;
  bootstrapSeq?: number;
  isOffline: boolean;
  boardId: string | null;
  activeJobIdRef: React.MutableRefObject<string | null>;
  busyRef: React.MutableRefObject<boolean>;
  unmountedRef: React.MutableRefObject<boolean>;
  unclaimedJobsRef: React.MutableRefObject<Map<string, AIJobSnapshot>>;
  pollJobByIdRef: React.MutableRefObject<
    (jobId: string, targetBoardId: string, targetPath: string[], delayMs?: number) => void
  >;
  setEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setModel: React.Dispatch<React.SetStateAction<string>>;
  setDailyLimit: React.Dispatch<React.SetStateAction<number>>;
  setRemaining: React.Dispatch<React.SetStateAction<number>>;
  setBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setBusyStage: React.Dispatch<React.SetStateAction<string | null>>;
  setBusyMode: React.Dispatch<React.SetStateAction<AIJobMode | null>>;
  setBusyBoardId: React.Dispatch<React.SetStateAction<string | null>>;
  setBusyPathKey: React.Dispatch<React.SetStateAction<string | null>>;
  tryApplyJob: (job: AIJobSnapshot) => Promise<boolean>;
}

/** Synchronize AI status/quota from bootstrap or API, recover in-flight/unclaimed jobs, and track SSE progress events. */
export function useAiStatusSync(p: UseAiStatusSyncParams): void {
  const {
    authState, bootPending, bootstrapStatus, bootstrapSeq, isOffline, boardId,
    activeJobIdRef, busyRef, unmountedRef, unclaimedJobsRef, pollJobByIdRef,
    setEnabled, setModel, setDailyLimit, setRemaining,
    setBusy, setBusyStage, setBusyMode, setBusyBoardId, setBusyPathKey,
    tryApplyJob,
  } = p;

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
  }, [
    activeJobIdRef, busyRef, pollJobByIdRef, setBusy, setBusyBoardId, setBusyMode,
    setBusyPathKey, setBusyStage, setDailyLimit, setEnabled, setModel, setRemaining,
    unclaimedJobsRef,
  ]);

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
  }, [applyAiStatus, authState, bootPending, bootstrapSeq, bootstrapStatus, isOffline, setEnabled, unmountedRef]);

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
  }, [authState, boardId, isOffline, tryApplyJob, unclaimedJobsRef, unmountedRef]);

  useEffect(() => {
    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{ jobId?: string; status?: string; stage?: string }>).detail;
      if (!detail?.jobId || detail.jobId !== activeJobIdRef.current) return;
      if (detail.stage) setBusyStage(detail.stage);
    };
    window.addEventListener("deskflow:ai-job-progress", onProgress);
    return () => window.removeEventListener("deskflow:ai-job-progress", onProgress);
  }, [activeJobIdRef, setBusyStage]);
}
