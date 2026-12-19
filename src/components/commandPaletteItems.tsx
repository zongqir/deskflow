import React from "react";
import {
  ArrowRightLeft,
  ArrowUpRight,
  Calendar,
  Clock,
  Copy,
  CopyPlus,
  Download,
  Folder,
  Globe,
  HelpCircle,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Link2,
  Lock,
  Moon,
  Plus,
  Puzzle,
  SquareDashed,
  Sun,
  Trash2,
} from "lucide-react";
import type { SelectionPaletteOps } from "../../shared/types.js";
import { useBoardPrefsStore } from "../store/useBoardPrefsStore.js";
import { useBoardStore } from "../store/useBoardStore.js";
import { getLocale, t } from "../../shared/i18n/index.js";
import { switchAppLocale } from "../hooks/useLocale.js";

export type { SelectionPaletteOps };

export interface CommandPaletteActions {
  selection?: SelectionPaletteOps;
  onSelectBoard?: (id: string) => void;
  onCreateBoard?: () => void;
  onDuplicateAsTemplate?: () => void;
  onTransferSelected?: () => void;
  onOpenHistory?: () => void;
  onExportJson?: () => void;
  onExportWorkspaceZip?: () => void;
  onCopyMarkdown?: () => void;
  onCopyCardDeepLink?: () => void;
  onOpenPortalPicker?: () => void;
  onCreateEmptyFrame?: () => void;
  onAutoLayout?: () => void;
  onSweepDone?: () => void;
  onToggleTheme?: () => void;
  onOpenShortcuts?: () => void;
}

export interface QuickCommandItem {
  id: string;
  testId?: string;
  label: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

export function buildContextCommands(
  actions?: CommandPaletteActions,
  searchTerm = ""
): QuickCommandItem[] {
  const sel = actions?.selection;
  if (!sel || sel.selectedCount <= 0) return [];
  const list: QuickCommandItem[] = [];
  if (sel.onCycleShapeSelected) {
    list.push({
      id: "ctx-shape",
      testId: "cmd-ctx-shape",
      label: t("cmd.act.cycleShape"),
      keywords: "形态 形状 圆角 胶囊 六边 菱形 shape rect pill decision",
      icon: <Puzzle size={13} strokeWidth={2} />,
      run: sel.onCycleShapeSelected,
    });
  }
  if (sel.onOpenDeadlineSelected) {
    list.push({
      id: "ctx-deadline",
      testId: "cmd-ctx-deadline",
      label: t("cmd.act.setDue"),
      keywords: "截止 日期 时间 due deadline date",
      icon: <Calendar size={13} strokeWidth={2} />,
      run: sel.onOpenDeadlineSelected,
    });
  }
  if (sel.onAutoLayoutSelected && sel.selectedCount >= 2) {
    list.push({
      id: "ctx-layout",
      testId: "cmd-ctx-layout",
      label: t("cmd.act.partialLayout", { count: sel.selectedCount }),
      keywords: "局部 整理 排版 选中 layout partial",
      icon: <LayoutGrid size={13} strokeWidth={2} />,
      run: sel.onAutoLayoutSelected,
    });
  }
  if (sel.onGroupIntoFrameSelected && sel.selectedCount >= 1) {
    list.push({
      id: "ctx-frame",
      testId: "cmd-ctx-frame",
      label: t("cmd.act.wrapFrame"),
      keywords: "阶段 底框 分组 框选 stage frame group",
      icon: <Layers size={13} strokeWidth={2} />,
      run: sel.onGroupIntoFrameSelected,
    });
  }
  if (sel.onWrapIntoParentSelected) {
    list.push({
      id: "ctx-wrap",
      testId: "cmd-ctx-wrap",
      label: t("cmd.act.wrapParent"),
      keywords: "母卡 收拢 子画布 归组 wrap parent subcanvas",
      icon: <Folder size={13} strokeWidth={2} />,
      run: sel.onWrapIntoParentSelected,
    });
  }
  if (sel.onToggleFramePinnedSelected) {
    list.push({
      id: "ctx-pin-frame",
      testId: "cmd-ctx-pin-frame",
      label: sel.selectedFramePinned ? t("cmd.act.unpinFrame") : t("cmd.act.pinFrame"),
      keywords: "锁定 解锁 底框 固定 空间 pin lock frame",
      icon: <Lock size={13} strokeWidth={2} />,
      run: sel.onToggleFramePinnedSelected,
    });
  }
  if (!searchTerm) return list;
  const q = searchTerm.toLowerCase();
  return list.filter(
    (c) => c.label.toLowerCase().includes(q) || c.keywords.toLowerCase().includes(q)
  );
}

export function buildPaletteCommands(params: {
  actions?: CommandPaletteActions;
  isOffline: boolean;
  isCommandOnly: boolean;
  searchTerm: string;
  theme: "day" | "night";
  onExportImage?: () => void;
}): QuickCommandItem[] {
  const { actions, isOffline, isCommandOnly, searchTerm, theme, onExportImage } = params;
  const list: QuickCommandItem[] = [...buildContextCommands(actions, "")];
  if (actions?.onCreateEmptyFrame) {
    list.push({
      id: "new-frame",
      testId: "cmd-new-frame",
      label: t("cmd.act.newFrame"),
      keywords: "新建 空白 阶段 底框 分组 区域 frame stage section group",
      icon: <SquareDashed size={13} strokeWidth={2} />,
      run: actions.onCreateEmptyFrame,
    });
  }
  if (actions?.onOpenPortalPicker) {
    list.push({
      id: "insert-portal",
      testId: "cmd-insert-portal",
      label: t("cmd.act.insertPortal"),
      keywords: "传送门 跨盘 关联 引用 画布 portal link board",
      icon: <ArrowUpRight size={13} strokeWidth={2} />,
      run: actions.onOpenPortalPicker,
    });
  }
  if (onExportImage) {
    list.push({
      id: "export-image",
      testId: "cmd-export-image",
      label: t("cmd.act.exportPng"),
      keywords: "图 导 截 复制 png image export screenshot",
      icon: <ImageIcon size={13} strokeWidth={2} />,
      run: onExportImage,
    });
  }
  if (actions?.onCreateBoard) {
    list.push({
      id: "new-board",
      testId: "cmd-new-board",
      label: t("cmd.act.newBoard"),
      keywords: "新建 空白 盘面 new create board",
      icon: <Plus size={13} strokeWidth={2} />,
      run: actions.onCreateBoard,
    });
  }
  if (actions?.onDuplicateAsTemplate && !isOffline) {
    list.push({
      id: "dup-template",
      testId: "cmd-duplicate-template",
      label: t("cmd.act.duplicateTemplate"),
      keywords: "模板 复刻 复用 清状态 复制 template duplicate clone",
      icon: <CopyPlus size={13} strokeWidth={2} />,
      run: actions.onDuplicateAsTemplate,
    });
  }
  if (actions?.onTransferSelected && !isOffline) {
    list.push({
      id: "transfer-cards",
      testId: "cmd-transfer-cards",
      label: t("cmd.act.moveCards"),
      keywords: "移动 转移 跨盘 移至 move transfer board cards",
      icon: <ArrowRightLeft size={13} strokeWidth={2} />,
      run: actions.onTransferSelected,
    });
  }
  if (actions?.onOpenHistory && !isOffline) {
    list.push({
      id: "history",
      testId: "cmd-open-history",
      label: t("cmd.act.history"),
      keywords: "历史 快照 恢复 时间机 history snapshot restore",
      icon: <History size={13} strokeWidth={2} />,
      run: actions.onOpenHistory,
    });
  }
  if (actions?.onExportJson) {
    list.push({
      id: "export-json",
      testId: "cmd-export-json",
      label: t("cmd.act.exportJson"),
      keywords: "导出 备份 json export backup",
      icon: <Download size={13} strokeWidth={2} />,
      run: actions.onExportJson,
    });
  }
  if (actions?.onExportWorkspaceZip && !isOffline) {
    list.push({
      id: "export-zip",
      testId: "cmd-export-zip",
      label: t("cmd.act.exportZip"),
      keywords: "全库 打包 全部 导出 备份 zip workspace export backup all",
      icon: <Download size={13} strokeWidth={2} />,
      run: actions.onExportWorkspaceZip,
    });
  }
  if (actions?.onCopyMarkdown) {
    list.push({
      id: "copy-md",
      label: t("cmd.act.copyMd"),
      keywords: "复制 markdown md 导出",
      icon: <Copy size={13} strokeWidth={2} />,
      run: actions.onCopyMarkdown,
    });
  }
  if (actions?.onCopyCardDeepLink) {
    list.push({
      id: "copy-card-link",
      testId: "cmd-copy-card-link",
      label: t("cmd.act.copyLink"),
      keywords: "链接 深链 复制 卡片 link deep copy",
      icon: <Link2 size={13} strokeWidth={2} />,
      run: actions.onCopyCardDeepLink,
    });
  }
  if (actions?.onAutoLayout) {
    list.push({
      id: "auto-layout",
      label: t("cmd.act.autoLayout"),
      keywords: "整理 排版 自动 布局 layout",
      icon: <LayoutGrid size={13} strokeWidth={2} />,
      run: actions.onAutoLayout,
    });
  }
  if (actions?.onSweepDone) {
    list.push({
      id: "sweep-done",
      label: t("cmd.act.sweepDone"),
      keywords: "扫除 清理 已完成 了结 sweep done",
      icon: <Trash2 size={13} strokeWidth={2} />,
      run: actions.onSweepDone,
    });
  }
  const activeBoardId = useBoardStore.getState().board?.id ?? null;
  if (activeBoardId) {
    const showTime = Boolean(useBoardPrefsStore.getState().showCardTimeByBoard[activeBoardId]);
    list.push({
      id: "toggle-card-time",
      testId: "cmd-toggle-card-time",
      label: showTime ? t("cmd.act.hideTime") : t("cmd.act.showTime"),
      keywords: "时间 创建时间 卡片时间 time created clock timestamp",
      icon: <Clock size={13} strokeWidth={2} />,
      run: () => {
        useBoardPrefsStore.getState().toggleBoardShowCardTime(activeBoardId);
      },
    });
  }
  if (actions?.onToggleTheme) {
    list.push({
      id: "toggle-theme",
      testId: "cmd-toggle-theme",
      label: theme === "day" ? t("cmd.act.themeNight") : t("cmd.act.themeDay"),
      keywords: "主题 日间 夜间 深色 浅色 theme dark light night day",
      icon: theme === "day" ? <Moon size={13} strokeWidth={2} /> : <Sun size={13} strokeWidth={2} />,
      run: actions.onToggleTheme,
    });
  }
  list.push({
    id: "toggle-locale",
    testId: "cmd-toggle-locale",
    label: t("cmd.act.toggleLang"),
    keywords: "语言 英文 中文 language locale english chinese i18n",
    icon: <Globe size={13} strokeWidth={2} />,
    run: () => switchAppLocale(getLocale() === "en" ? "zh-CN" : "en"),
  });
  if (actions?.onOpenShortcuts) {
    list.push({
      id: "shortcuts",
      label: t("cmd.act.shortcuts"),
      keywords: "快捷键 帮助 手势 help shortcuts",
      icon: <HelpCircle size={13} strokeWidth={2} />,
      run: actions.onOpenShortcuts,
    });
  }
  if (isCommandOnly && !searchTerm) return list;
  const q = searchTerm.toLowerCase();
  return list.filter(
    (c) => c.label.toLowerCase().includes(q) || c.keywords.toLowerCase().includes(q)
  );
}
