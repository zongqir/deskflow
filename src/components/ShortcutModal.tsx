import React, { useEffect } from "react";
import { X } from "lucide-react";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS: Array<{ title: string; items: Array<{ keys: string; desc: string }> }> = [
  {
    title: "录入与跨盘搬运",
    items: [
      { keys: "双击空白 / 空盘 Enter", desc: "新建素颜卡片" },
      { keys: "Ctrl/Cmd + V", desc: "粘贴多行文本自动拆卡；或跨盘粘贴已复制卡片" },
      { keys: "Ctrl/Cmd + C / X", desc: "复制 / 剪切选中卡片（保留内部连线与子画布）" },
      { keys: "Enter / Tab / Shift+Tab", desc: "向下续卡（底框内自动留框撑开） / 顺势延伸子卡 / 向左生子卡" },
      { keys: "G 键", desc: "选中 1+ 张卡套阶段底框；空选画布新建空白阶段底框" },
      { keys: "L 键（非空白卡）", desc: "纯键盘跨枝连线（方向键选目标，Enter 成边，Esc 取消）" },
      { keys: "卡片左右圆点", desc: "轻点生子卡；拖空白落卡；拖他卡支持四向吸附与上下直连" },
      { keys: "双击 / F2", desc: "原位编辑卡片（选中文字自动浮现轻量格式气泡）" },
      { keys: "V / 点「全文」", desc: "弹出原地阅读浮层查看超长卡片全文（不改变画布排版）" },
      { keys: "Shift + Enter", desc: "编辑态卡内换行（普通 Enter 提交退出；列表内 Enter 续项）" },
    ],
  },
  {
    title: "空间导航与分诊",
    items: [
      { keys: "Ctrl/Cmd + K", desc: "跨盘检索 & 今日分诊（有选中卡片时自动置顶形状/日期/底框动作）" },
      { keys: "↑↓←→ / Shift+方向", desc: "在临近卡片间跳转选中 / 连续扩选多张卡片（反向可缩回）" },
      { keys: "左键拖空白 / 右键随处拖", desc: "任意方向平移画布（亦支持中键与 Space + 拖）" },
      { keys: "Shift / Ctrl + 左键", desc: "拖空白框选多张卡片；点卡片逐个增减多选" },
      { keys: "Ctrl/Cmd + A", desc: "全选当前层所有卡片（聚焦模式下全选高亮卡片）" },
      { keys: "滚轮 / Shift+滚轮", desc: "上下 / 左右平移画布（触控板支持双指任意方向滑动）" },
      { keys: "Ctrl/Cmd + 滚轮", desc: "以光标为中心平滑放大 / 缩小（触控板支持双指捏合）" },
      { keys: "Space", desc: "按住拖画布；单选轻点钻入子画布" },
      { keys: "Ctrl/Cmd + .", desc: "聚焦选中卡片的上下游因果聚光灯" },
      { keys: "1–6 / 0", desc: "选中卡片直砸光学球（1核心 2弱化 3在推 4模糊 5阻塞 6了结 / 0清除）" },
      { keys: "Ctrl/Cmd + \\", desc: "一键开关右侧总览栏（整盘结构 / 推进切片 / 全部盘）" },
      { keys: "Ctrl/Cmd + I", desc: "呼出 AI 画盘 / 拆解此卡 / 融入当前画布" },
      { keys: "Ctrl/Cmd + Enter", desc: "快速切换选中卡片「已了结」" },
      { keys: "Ctrl/Cmd + 0", desc: "一键复位并居中当前层卡片（亦可点右下角「复位」）" },
    ],
  },
  {
    title: "层级整理与微操",
    items: [
      { keys: "顶栏「整理」", desc: "未多选整理整层（保留双侧树结构）；框选 2+ 张卡时仅局部整理选中范围" },
      { keys: "拖拽靠近邻卡", desc: "6px 智能磁吸对齐并自动走笔直连线" },
      { keys: "多选浮条", desc: "局部整理、一键排齐、套底色阶段框、收入新建母卡" },
      { keys: "拖卡片到面包屑", desc: "将子卡提回外层画布" },
      { keys: "Alt + 拖到另张卡", desc: "把卡片收进目标卡片的子画布" },
      { keys: "Ctrl/Cmd + Z / Shift+Z", desc: "撤销 / 重做（按 ? 随时开关本速查）" },
    ],
  },
];

export const ShortcutModal: React.FC<ShortcutModalProps> = ({ open, onClose }) => {
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);

  useEffect(() => {
    if (!open || exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [exiting, open, onClose]);

  if (!open) return null;

  return (
    <div
      className="df-modal-scrim"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-help-panel"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键与手势速查"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <span>DeskFlow · 快捷键与手势速查</span>
          <button type="button" className="df-icon-btn" onClick={onClose}>
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>
        <div className="df-help-grid">
          {GROUPS.map((g) => (
            <div key={g.title} className="df-help-sec">
              <div className="df-help-sec-title">{g.title}</div>
              {g.items.map((it) => (
                <div key={it.keys} className="df-help-row">
                  <kbd className="df-kbd">{it.keys}</kbd>
                  <span>{it.desc}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
