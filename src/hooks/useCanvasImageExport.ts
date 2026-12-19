import { useCallback, useRef, useState } from "react";
import type { CanvasLayer } from "../../shared/types.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface UseCanvasImageExportParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  boardName: string;
  layerTitle: string;
  currentLayer: CanvasLayer;
  focusOnly: boolean;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  showToast: (text: string, opts?: ToastOptions) => void;
}

function sanitizeFilenamePart(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function buildExportFilename(boardName: string, layerTitle: string): string {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
  const b = sanitizeFilenamePart(boardName) || "deskflow";
  const l = sanitizeFilenamePart(layerTitle);
  const name = l && l !== b ? `${b}-${l}-${stamp}` : `${b}-${stamp}`;
  return `${name}.png`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function useCanvasImageExport({
  stageRef,
  boardName,
  layerTitle,
  currentLayer,
  focusOnly,
  spotlightChain,
  showToast,
}: UseCanvasImageExportParams) {
  const [exportingImage, setExportingImage] = useState(false);
  const busyRef = useRef(false);

  const exportCurrentLayerImage = useCallback(async () => {
    if (busyRef.current) return;

    const hasContent =
      currentLayer.nodes.length > 0 || (currentLayer.frames?.length ?? 0) > 0;
    if (!hasContent) {
      showToast("当前画布为空，暂无可导出内容");
      return;
    }

    const stageEl = stageRef.current;
    if (!stageEl) {
      showToast("请先切换到画布视图再复制图片");
      return;
    }

    busyRef.current = true;
    setExportingImage(true);

    // Start rendering synchronously inside the click gesture so Safari accepts Promise<Blob> in ClipboardItem
    const renderPromise = import("../canvas/canvasImageExport.js").then(({ renderCanvasLayerPngBlob }) =>
      renderCanvasLayerPngBlob({
        stageEl,
        layer: currentLayer,
        focusOnly,
        spotlightChain,
      })
    );
    const filename = buildExportFilename(boardName, layerTitle);
    const isSecure = typeof window !== "undefined" && window.isSecureContext;
    const hasClipboardApi =
      typeof ClipboardItem !== "undefined" &&
      typeof navigator.clipboard?.write === "function";
    const canWriteImageClipboard = isSecure && hasClipboardApi;

    try {
      if (canWriteImageClipboard) {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": renderPromise }),
          ]);
          showToast("已复制当前层画布图片（Ctrl+V 可直接粘贴）");
          return;
        } catch (clipErr) {
          if (clipErr instanceof Error && clipErr.message === "EMPTY_LAYER") {
            showToast("当前画布为空，暂无可导出内容");
            return;
          }
          // Fall through to PNG file download when clipboard permission / browser restricts image writes
        }
      }

      const blob = await renderPromise;
      triggerBlobDownload(blob, filename);
      showToast(
        !isSecure
          ? "当前非 HTTPS / localhost 网址，浏览器禁用剪贴板，已自动下载 PNG"
          : canWriteImageClipboard
            ? "剪贴板权限或焦点受限，已自动下载 PNG 图片"
            : "当前浏览器不支持图片剪贴板，已自动下载 PNG"
      );
    } catch (err) {
      if (err instanceof Error && err.message === "EMPTY_LAYER") {
        showToast("当前画布为空，暂无可导出内容");
      } else {
        showToast("画布图片导出失败，请稍后重试");
      }
    } finally {
      busyRef.current = false;
      setExportingImage(false);
    }
  }, [boardName, currentLayer, focusOnly, layerTitle, showToast, spotlightChain, stageRef]);

  return {
    exportingImage,
    exportCurrentLayerImage,
  };
}
