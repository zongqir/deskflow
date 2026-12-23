# DeskFlow 历史踩坑与防复发台账

本文件只记录 **DeskFlow 本仓库** 反复出现或影响严重的历史坑，供后续修改相关模块前快速查阅。

> **维护规则**：每条只保留「现象 / 根因 / 禁区与门禁」三行；凡能用单测或 `scripts/smoke.mjs` 锁死的，必须补对应断言，不靠人肉记忆。

## 0. 开发与验收止损铁律

1. **二振停手查根因**：同一问题或交互体验连续返工到第 2 轮时，严禁继续调参或顺着旧思路打补丁，必须先停手取证（检查真实盘面数据、真实 DOM 挂载渲染链或公网边缘实返回包），先怀疑底层假设是否错了。
2. **禁止短期特判糊弄，必须修到不变量层（修复规范）**：修任何 Bug 时严禁只加一个魔术数字（如 `+0.08` 容差、`<92` 中心距、`tries < 8`）让眼前复现消失就收工；结案前必须按 [docs/DESIGN.md](DESIGN.md) 第 9 节完成**四问自查**：临界规模/尺寸是否失效、双向与 N 级级联是否对称成立、所有兄弟入口（粘贴/提层/吸收/整理后视角等）是否一并收口到共享不变量、以及是否补齐单测与真浏览器断言锁死回归。
3. **验收对齐用户终端**：前端交互、布局与发布链路改动绝不以「本地单测绿」结案，必须验收真实渲染生命周期与公网最终响应（如 Cloudflare 实际吐出的 HTML 与 `/sw.js` 响应头、手机窄屏与缩放实态）。
4. **先问场景、默认做减法**：凡新增交互入口或改造操作路径，必须先按桌面与手机的真实使用闭环反向校验（绝不把桌面按钮硬塞进手机、绝不先堆功能再等用户喊停），交互原语坚持原地按需浮现。

---

## 1. 画布、连线与自动整理

### P1 · 卡片 `ResizeObserver` 晚于 `useLayoutEffect` 初始化导致连线变悬空短箭头
- **现象**：首次进画布或手机从「列表」切「画布」后，所有连线坍缩成卡片间隙正中 `~10px` 的悬空小短箭，点击整理也修不好。
- **根因**：`src/canvas/useCanvasViewportGestures.ts` 曾在 `useEffect` 创建 `ResizeObserver`，而同文件的 `useLayoutEffect` 先同步执行读到 `nodeRoRef.current === null` 直接跳过，导致 `worldNodeHalfSizes` 全程为空，兜底宽 `144px` 吃掉真实 `72px` 间隙并触发短线回退。
- **禁区与门禁**：`ResizeObserver` 创建与观察必须在同序 `useLayoutEffect` 中完成；兜底半宽必须走 `estimateCardBox(node)` 严禁硬编码；已由 `tests/layout-geometry.test.ts` 空尺寸表回归测试锁死。

### P2 · 自动整理打乱多根顺序、破坏左右分区、错清/遗留手动端口锁与局部整理拉走镜头
- **现象**：点击「整理」后多根汇合图上下翻转、直接子节点跳到孙子列、左右分区被压成一竖列、阶段底框连同孤立卡拉爆全盘；旧 `bottom->top` 端口锁在纵转横/翻转后让连线反绕，而无条件删除 `fromSide`/`toSide` 又会在坐标未变或相对流向一致时抹掉用户刻意锁定的右侧绕行端口（如汇合卡为避开左侧拥挤手动挂 `toSide: "right"`）。
- **根因**：纯树直接扔给 Dagre 且未约束源节点顺序；全盘整理把所有连通块强制 `x=0` 竖排并甩孤立卡到底部；端口锁清理缺少前后几何对比，走向两个极端（要么只删 `bend` 不清过期锁，要么无条件抹掉全部手动锁）。
- **禁区与门禁**：纯单根树走 `layoutPureTree`（确定性子树包围盒居中），一般 DAG 走 `network-simplex` + 源节点/同层兄弟 `OrderConstraint`；保持 2D 行带分区与自包含阶段底框内聚；局部整理（`targetIds`）左边缘+纵中心原位锚定、绝不移动外部卡与外部边、绝不缩放全盘镜头；`reconcileEdgeOverridesAfterLayout` 必须在 `applyPostLayoutClearance` 之后按前后相对几何执行——仅在相对位移改变时清 `bend`，仅在流向轴旋转/端点反转或原朝向端口翻为背向（豁免垂直于主轴的同侧拱线）时清 `fromSide`/`toSide`；已由 `tests/layout-geometry.test.ts` 覆盖。

### P3 · 多选「排齐」用写死步长导致宽卡/高卡重叠
- **现象**：框选多张多行长文本卡片点「排齐」后卡片互相压住。
- **根因**：`alignNodesCleanly` 曾硬编码 `minStepX=210`、`stepY=78`，无视 DOM 真实宽高。
- **禁区与门禁**：必须传入 `measureCurrentLayerBoxes()` 的真实尺寸按边框净间距排布；已由 `tests/layout-geometry.test.ts` 覆盖。

### P8 · 魔术容差死区、单趟跨树推离与固定中心距碰撞导致手机缩放失效与宽卡/多树重叠
- **现象**：手机画布缩放切换按钮在 `fitAll = 77%` 与 `readable = 84%` 之间点击完全无反应；点击「整理」后手机画布瞬间缩回蚂蚁字；宽卡新建/粘贴/提层与 3 棵纵排树扩展仍出现重叠；超 120 节点 DAG 在可达性跳过时反常放行未校验约束。
- **根因**：① `handleToggleMobileZoom` 用重叠魔术容差（`scale <= fit + 0.08` 与 `readable > fit + 0.05`）制造死区；② `runAutoLayout` 整理后默认 `mode="fit"` 未传 `"readable"`；③ 5 处卡片落位用固定中心距（`<92/<46`、`<36/<28`）和 `8/12` 次上限放弃；④ 跨树防撞只按单点 `anchorY` 单趟推离，未对多树级联传播；⑤ `buildReachability` 超 120 节点返回 `null` 后导致 `if (reach && ...)` 失败开放。
- **禁区与门禁**：缩放切换统一走确定性状态同一性函数 `computeMobileZoomToggleTarget`；所有单卡/成组无重叠放置统一走 `findNonOverlappingWorldPos` / `findNonOverlappingGroupOffset`（真实 `estimateCardBox` AABB 跳边）；跨树防撞走连通分量前锋级联推离；Dagre 可达性校验强制失败闭合（`canReach !== "no"` 即跳过约束）；已由 `tests/layout-geometry.test.ts` 与 `scripts/verify-ui.mjs` 锁死。

### P9 · 滚轮手势混用触控板捏合系数、每帧全树 `setViewport` 与常驻 `will-change: transform` 导致缩放暴走、掉帧及字发糊
- **现象**：直接滚动鼠标滚轮误触发缩放；按住 `Ctrl + 鼠标滚轮` 单格直接暴跳 2.2x–2.6x 且毫无阻尼；大盘面缩放/平移掉帧；滚动或放大后卡片文字明显变糊。
- **根因**：① `useCanvasWheelZoom` 将普通大步长滚轮劫持进缩放分支，且未在 `ctrlKey` 分支内区分触控板微幅捏合（`deltaY ≈ 2–10`）与鼠标大步长格（`deltaY = 100–120`），直接套用 `0.008` 与 `tauMs = 20ms`；② `useViewActions` 与 `useKeyboardShortcuts` 依赖 `currentViewport` state，每帧缩放击穿全部 `NodeCard` 的 `React.memo` 并反复重绑全局 `keydown`；③ `.df-world` 与底层点阵/SVG 常驻 `will-change: transform` 加非整数 `translate3d`，导致 Chromium 冻结栅格缩放比例（`has_will_change_transform_hint`）并按低清纹理拉伸且半像素错位，文字发糊。
- **禁区与门禁**：滚轮路由统一走 `classifyWheelInput`（无修饰键/Shift 一律平移，仅 `Ctrl/Cmd` 与捏合缩放）；Hooks 读视口一律用 `viewportRef.current`；缩放/平移热路径走 `useCanvasLiveViewport`，仅在运动期挂 `.is-viewport-moving`（`will-change: transform` + `translate3d`），落稳后立刻释放 `will-change`、按 `snapViewportToDevicePixels` 对齐物理设备像素并切回 2D `translate() scale()` 触发高清矢量重栅格化；已由 `tests/layout-geometry.test.ts` 与 `scripts/verify-ui.mjs` 锁死。

### P10 · 中心点坐标 + 双轨所有权分叉导致同级错位、编辑重叠与整理撞卡
- **现象**：同父短字/长字兄弟卡左缘阶梯错位；编辑变宽变高不会实时推开后续列；旧双轨模型（`parentId` 与 `layer.edges` 并存）导致受管树与自由卡在整理或拖拽时反复互撞。
- **根因**：① v1 坐标存卡片中心点配合 `translate(-50%, -50%)`，使渲染宽度与坐标原点脱节；② 双轨所有权同时维护 `parentId`/`branchSide`/`order` 和显式 `edges`，一旦经过 ELK DAG、多父边或手动拖拽就会与派生层产生语义分裂。
- **禁区与门禁**：全栈统一为 `schemaVersion: 2` **单轨左上角 `(x, y)` 坐标系**（唯一边真源 `layer.edges`，仅保留 `frameId` 表达阶段底框归属，彻底移除 `parentId`/`branchSide`/`order`）；卡片编辑变大统一由纯通用 AABB 推让引擎 `resolveGrowthCollisions` 实时推开同树/跨树/阶段底框，无需维护双轨所有权；`migrateBoardToV2` 无损兼容旧 v1 中心点与历史 `parentId` 数据；已由 `tests/layout-geometry.test.ts`、`tests/tree-drag-snap.test.ts` 与 `scripts/verify-ui.mjs`（`desktopTreeAlign` / `desktopBilateral`）锁死。

### P11 · 语义缩放（Semantic Zoom）若用 `display:none` 隐藏正文会触发 ResizeObserver 反馈环与连线抖动
- **现象**：大盘缩放进入宏观概览时，如果隐藏卡片正文 DOM（`display: none`），卡片实测高度骤缩并立刻触发 `ResizeObserver` 改写几何盒与连线锚点，缩放过程整张画布抽搐。
- **根因**：卡片尺寸与边锚点绑定在 DOM 真实盒模型上，LOD 切换绝不能改变卡片几何尺寸，也不能在 60fps 滚轮缩放中触发全树 React 重渲染。
- **禁区与门禁**：语义缩放由 `useCanvasLiveViewport` 在 `applyDom` 热路径直接按迟滞阈值（`<=0.56` 进 `macro`、`>=0.62` 回 `detail`）写 `.df-stage[data-zoom-lod]`；`macro` 态仅对 `.df-node-body`/`.df-node-foot` 做 `opacity: 0` 并显露 `position: absolute` 标题层（`StageFrame` 标题用纯合成层 `transform: scale(1.42)`），保证 `offsetWidth`/`offsetHeight` 0px 变动；已由 `tests/board-execution.test.ts` 与 `scripts/verify-ui.mjs` 锁死。

### P12 · TipTap 2 链式调用 `.splitBlock().setParagraph()` 触发 `RangeError: Position out of range` 导致卡内 `Shift+Enter` 换行静默失效
- **现象**：卡片编辑态按 `Shift+Enter` 既不提交也不换行，页面无可见反馈，控制台静默抛出 `RangeError: Position X out of range`（`clearNodes`）。
- **根因**：TipTap 2 的 `createChainableState` 仅在读取 `state.tr` 时同步更新缓存的 `doc`，在 `splitBlock()` 改写并扩大 `tr.doc` 后，同一条 `chain()` 内紧接调用 `setParagraph()` → `setNode()` → `clearNodes()` 用新 `selection` 位置访问陈旧 `doc` 越界崩溃；因 `event.preventDefault()` 先行执行，原生换行也被吞掉。
- **禁区与门禁**：严禁在 TipTap 单条 `chain()` 中把改变文档结构的 `splitBlock()` 与 `setParagraph()`/`setNode()` 串联；`Shift+Enter` 必须按单命令执行——列表/微清单内用 `setHardBreak()`，其余块级上下文用 TipTap 原生 `first([newlineInCode, createParagraphNear, liftEmptyBlock, splitBlock])`（在标题末尾原生切出 `<p>`）；已由 `scripts/verify-ui.mjs` 桌面编辑态连续 `Shift+Enter` 断言锁死。

### P13 · StageFrame 渲染强制紧包覆盖落盘尺寸导致缩放/Alt 独移松手弹回与顶栏零拖拽可供性
- **现象**：拖四边或右下角调大背景框、或按 `Alt` 独立移动底框，拖动过程有预览但松手瞬间弹回原样；底框顶部栏 `cursor: default`、标题 `cursor: text` 且上缘被 `edge-n` 压住，框体 `pointer-events: none`，体感上完全“拖不动”。
- **根因**：`computeStageFrameRect` 对任意非空底框强制丢弃落盘 `frame.{x,y,w,h}` 按成员紧包重算；常规挪卡/增分支后 `refitStageFrames` 再次紧缩抹掉手动留白；`handleFrameBarDown`/`handleFrameResizeDown` 裸调 `setPointerCapture` 未复用 `bindCapturedWindowPointer` 且未同步 `frameId` 归属。
- **禁区与门禁**：`computeStageFrameRect` 仅对被成员触及/超界（`< STAGE_FRAME_SAFE_*`）的单侧向外撑开，其余边界原样保留手动留白；日常编辑走 `expandStageFramesToFit`（只扩不缩），仅整理/双击右下角走 `refitStageFrames`；移动与缩放统一走 `syncFrameMembershipForRect` + `bindCapturedWindowPointer` 并暴露 `grab` 光标；已由 `tests/stage-frame-interaction.test.ts` 与 `scripts/verify-ui.mjs` 锁死。

### P14 · 卡片拖拽每帧写 React state 拖垮大盘帧率 & 弹窗误写未定义类名令 DOM 存在但界面不可见
- **现象**：① 百卡盘面拖动单卡或阶段底框时，每帧触发 `InfiniteCanvas` 与所有 `NodeCard`、`EdgeLayer` 全树重渲染并改写 `left`/`top` 触发重排；② 新增弹窗误写不存在的 CSS 类名（如 `.df-cmd-backdrop`），DOM 节点虽可被测试脚本 `.click()` 命中，实际渲染在视口外完全不可见；③ 顶部横幅（`ConflictBanner` / `AiPatchReviewBar`）与 `.df-toast` 共用 `top: 58px` 车道发生重叠。
- **根因**：① 拖拽中间态放在 React state 里驱动全树重绘；② 自动化验证仅检查元素存在与 `.click()` 返回值，未断言弹窗真实屏幕包围盒与视觉截图；③ 顶部提示条缺少与全局横幅互斥的垂直错层规则。
- **禁区与门禁**：卡片与阶段底框拖拽中间态统一走 `src/canvas/liveDragDom.ts` 的 `rAF + translate3d` 直接 DOM 更新，仅重算关联 SVG 边，松手同步归位并仅在 `.is-dragging` 挂 `will-change: transform`；弹窗一律复用 `.df-modal-scrim` + `.df-help-panel` 且在 `verify:ui` 中强制断言屏幕可见 `getBoundingClientRect()` 并复核截图；存在顶部横幅时 `.df-toast.has-top-banner` 自动下移至 `top: 108px`。

### P15 · `createPortal(..., document.body)` 脱离 `.df-app` 主题作用域导致浮层背景全透明 & 静态未定义 CSS 变量静默失效
- **现象**：新增浮层（如顶栏溢出菜单）DOM 坐标和点击全通，但实图完全没有毛玻璃底色与阴影，文字直接裸漂在画布上；或徽章边框引用已更名的 CSS 变量导致整条 `color-mix()` 边框无声消失。
- **根因**：全站昼夜 CSS 变量声明在 `.df-app.theme-day` / `.df-app.theme-night` 而非 `:root`，直挂 `document.body` 的 Portal 节点继承不到任何 `--glass-*` / `--chrome-*` 变量；CSS 遇到未定义变量时静默丢弃整条声明且不报错。
- **禁区与门禁**：所有浮层 `createPortal` 必须统一挂载到 `document.querySelector(".df-app") ?? document.body`；`scripts/check-arch.mjs` 强制校验无回退 `var(--*)` 静态声明；`scripts/verify-ui` 必须断言浮层 `closest(".df-app")` 且计算态背景非全透明、阴影非 `none`，并复核真实截图。

### P16 · 桌面开盘偏心（未测 DOM 盒 + 无校验 `localStorage` 视口）与手机大纲底色串线/清单误淡出
- **现象**：① 电脑端重新打开盘面常偏在一侧或缩在角落，必须手点复位；② 手机清单嵌套卡片底色横穿父级竖线、核心卡正文与清单项发粗发糊、仅 3 项的微清单底部被误加渐隐遮罩、连线标签撞蓝。
- **根因**：① 视口曾裸存 `localStorage` 且无视口尺寸/内容包围盒/离屏校验，冷启自动居中仅用估算 `estimateCardBox` 未在 DOM 提交后按实测盒与安全区二次精修，乐观缓存切服务端新盘时还跳过了重居中，`computeContentRects` 也漏复用 `computeStageFrameRect`；② 底色与 `::before` 脊线挂在外层 `.df-ml-row`，`CardEditor` 用 HTML 标签计数正则误把 `<li><p>` 当超高文本套用 `mask-image`，折叠态行内圆点还把标题右顶 16px。
- **禁区与门禁**：视口仅存 `sessionStorage` 并强制经 `isStoredViewportValidForLayer`（尺寸/包围盒/离屏）与 `useLayoutEffect` 实测精修，统一复用 `computeStageFrameRect`；`CardEditor` 仅按真实 `scrollHeight > clientHeight + 2` 挂 `.clamped` 且移动端传 `clamp={false}`；底色与脊线严格内收到 `.df-ml-row-inner` 避开树状竖线；已由 `tests/layout-geometry.test.ts`、`scripts/verify-ui/suite-desktop-viewport.mjs` 与 `scripts/verify-ui/suite-mobile.mjs` 锁死。

### P17 · 拖拽连线跨列自动改写源端口（`left` ↔ `right` 静默翻转）
- **现象**：用户明确从左下卡片的**左侧端口**拖向右上卡片的**底部端口**（或任意跨列反向端口连线），松手后连线起点被静默跳到源卡片的**右侧端口**，导致无法画出显式反向端口弧线。
- **根因**：`resolveDragSourcePortSide` 曾用 `if (horizGap >= 4) return dx >= 0 ? "right" : "left"` 与 `|dy| >= |dx| * 0.85` 强行改写用户显式抓起的 `left`/`right` 源端口，且未校验目标垂直端口是否真正朝向源卡；同时拖拽目标命中按中心距而非 AABB 边距排序，宽卡邻近窄卡时易误抢目标。
- **禁区与门禁**：严禁在任何几何条件下将用户显式抓起的 `left` 改写为 `right`（或反之）；仅在两卡水平投影中心落入对方水平跨度且目标端口严格朝向源卡（`targetBox.top >= srcBox.bottom + 4` 命中 `top` 或对称命中 `bottom`）时才将水平手柄升维为 `bottom`/`top`；拖拽命中排序统一按真实 AABB 边距优先、预览与落盘共传 `viewport.scale`；已由 `tests/edge-port-routing.test.ts` 与 `scripts/verify-ui/suite-desktop-bilateral.mjs` 锁死。

### P18 · 双侧盘面含虚线/回流/汇合/反向附着边时「整理」被 ELK 单向折叠且陡峭跨列边穿卡
- **现象**：围绕中心主卡分列左右两侧的盘面，只要存在任意一条虚线关联、局部回流环、同侧汇合、跨侧边或指向某分支的反向附着节点（如 `前置校验 -.-> 核心方案` 使分量出现 2 个零入度源），点击「整理」后整棵左侧分支被整体翻转塞到右侧，中心卡还被 ELK 默认偏置顶到极顶/极底角落；高树跨列边（`|dy| > 2.86|dx|`）也会误切 `top->bottom` 垂直刺穿中间兄弟卡。
- **根因**：① `autoLayoutLayer` 曾剥离 `dashed` 元数据并仅靠 `detectPureDirectedTree`（严格 `E === V - 1`）走双侧树排布，多出任意一条边或出现第 2 个零入度附着源即退回单向 `layoutDagWithElk`；② ELK 默认 Brandes-Köpf 偏置未设 `BALANCED` 且缺辅助源虚拟锚定；③ `computeCurvedEdge` 曾用未随缩放换算的 `horizGap >= 8 && |dx| >= 0.35|dy|` 导致高树相邻列切换为垂直端口。
- **禁区与门禁**：保留 `LayoutEdge.dashed`，连线子图按「实线结构树 `detectStructuralTree` → 通用双侧中心分解 `detectBilateralHub` / `layoutBilateralHub`（支持多零入度附着源与无向分支归属 + 布局期 `orientAttachmentsOutward` 将反向附着边按分支向外展开，严禁把辅助卡楔入 `hub -> T` 直连走廊 + BFS 深度防回流错列 + `LAYOUT_COL_GAP` 双向清障）→ 单向 ELK（`BALANCED` 居中 + 实线优先判向）」三阶路由；左右判侧统一用对称 `nodeCenterX`；`computeCurvedEdge` 只要列间净空 `horizGap >= 24 * scale` 即锁死水平 S 曲线通道；已由 `tests/layout-geometry.test.ts` 与 `scripts/verify-ui/suite-desktop-bilateral.mjs` 锁死。

### P19 · `StageFrame` 事后套壳（`44px` 顶栏）吃掉 `28–42px` 裸卡行距导致底框与上方外卡贴边碰撞
- **现象**：同树下含阶段底框的分支、单卡独立底框、编辑撑大、`Tab` 生分支或选中卡片点「框成阶段」后，底框顶边与上方非成员卡片紧贴甚至重叠（`-2px` 至 `-16px`），卡片阴影与底框顶部缩放热区（`edge-n`）直接咬合。
- **根因**：布局与碰撞原语曾只按裸 `CardNode` 计算（`LAYOUT_ROW_GAP=28px` / 子树 `42px`），事后才往外贴 `STAGE_FRAME_PAD_TOP=44px` 外壳；`autoLayout.ts` 跳过 `members.length < 2` 或含外连线的底框；`treeCollision.ts` 按连通分量聚类导致同树外卡与底框被划进同一 cluster 而跳过；`growthCollision` / `findNonOverlapping*` / `handleGroupSelectedIntoFrame` 均忽略底框外壳。
- **禁区与门禁**：严禁将含框树单独切去异步 ELK（会与 `Tab` 同步 `layoutPureTree` 双引擎撕裂）；纯树在 `measureTreeSide` 内自底向上归纳上下壳外探量并在跨越 `frameId` 边界时原生计入壳厚（`autoLayout` 与 `Tab` 共享同一同步原语），所有自包含与跨分量 `LayoutBlock` 按含壳外包盒打包；增量生长、框成阶段、框内扩张与自由落位统一走 `src/domain/spatialSeparation.ts` 的一等 `SpatialBody` 前沿分离（仅从本次变动体播种，不误伤别处手动叠放的双框，并在首次写入显式 `frameId` 前调用 `materializeImplicitFrameIds` 防止旧隐式底框脱管）；已由 `tests/spatial-frame-clearance.test.ts` 与 `scripts/verify-ui/suite-desktop-bilateral.mjs` 锁死。

### P20 · `useCanvasLiveViewport` 布局副作用先于 `InfiniteCanvas` 更新锚点 ref，导致镜头运镜后卡片工具条悬空留在旧位
- **现象**：选中卡片点击「因果聚焦」或触发其他脚本运镜后，卡片已平滑飞至新位置，但悬浮操作条（`NodeActionBar` / `MultiSelectBar`）却悬空停在运镜前的旧坐标处。
- **根因**：`useCanvasLiveViewport` 的 `useLayoutEffect` 在声明序上早于 `InfiniteCanvas` 更新 `singleBarAnchorRef` / `multiBarPosRef` 的 `useLayoutEffect`，运镜落盘触发 `viewport` prop 更新时，`applyDom` 用陈旧锚点覆盖了 React 新渲染的 `left`/`top`。
- **禁区与门禁**：`useCanvasLiveViewport` 的 `useLayoutEffect` 严禁直接用外部后置 ref 覆写悬浮条坐标（须传 `syncBars=false`），由 `InfiniteCanvas` 在同一次布局提交内写入新锚点后统一调用 `liveVp.syncFloatingBars`；已由 `scripts/verify-ui/suite-desktop-viewport.mjs` 的进出因果聚焦 `barDx <= 4` 实测断言锁死。

### P21 · 双层嵌套底框含锁定子框（`pinned`）或折叠子框（`collapsed`）时自动整理撕裂外域并压卡
- **现象**：两个双层外域内各含锁定子阶段或折叠子阶段，点击「整理画布」后，右侧外域被拉成超宽长框横穿左侧外域，直属卡片直接砸在锁定子框上，折叠子框的展开尺寸也被抹掉。
- **根因**：① `collectPinnedScope` 只冻结锁定子框而未连带冻结其所属根外域子树，导致同外域未锁定直属卡被单独重排到别处、事后 `refitAffectedStageFrames` 拉爆外域；② `resolvePinnedFrameCollisions` 与 `bodyIdForNode` 曾直接拿 depth-1 子框 ID 查顶层 `SpatialBody`（仅含根外域）；③ `layoutCompoundStagesWithElk` 未把折叠底框当刚性折态块与代理边处理，且 `autoLayout` 曾在 `compoundFrameRects` 存在时跳过终局防撞分离。
- **禁区与门禁**：全盘整理时子框锁定必须向上传递到所属根外域整棵子树；`bodyIdForNode` 与 `resolvePinnedFrameCollisions` 统一经 `getRootFrameId` 归口根体；`layoutCompoundStagesWithElk` 必须将 `collapsed` 底框按 `computeFoldedFrameSize` 视为刚性叶节点并刚性平移内部隐藏卡/子框（保留展开态 `w/h`），且整理末尾始终运行顶层防撞分离；已由 `tests/frame-nesting-fold.test.ts` 锁死。

### P22 · 将 `lostpointercapture` 当成取消信号引发底框/卡片拖拽偶发回弹
- **现象**：桌面端拖动 `StageFrame` 标题栏或卡片时，偶发在松手瞬间被判定为 `cancelled=true`，节点原地弹回不位移（尤其在 `setSelectedFrameIds` 触发重渲染或合成层切换时复现）。
- **根因**：在触发元素上监听 `lostpointercapture` 并直接当成取消信号，而元素重渲染/释放指针捕获与 `pointerup` 存在竞态。
- **禁区与门禁**：拖拽与触摸手势统一通过 `bindCapturedWindowPointer` 绑定 `window` 捕获阶段 `pointermove`/`pointerup`/`pointercancel` 及 `window` `blur`，**严禁监听 `lostpointercapture` 作为取消回调**，并在卸载或 `abortNodeDrag` 时显式清理；已由 `scripts/verify-ui/suite-desktop-actionbar.mjs` 锁死。

---

## 2. 移动端、PWA 与 Cloudflare 缓存

### P4 · Cloudflare 全站 `.js` 强缓存与 Rocket Loader 导致手机永久卡在旧版
- **现象**：服务端已发布新版，但手机浏览器刷新多次仍运行旧版 JS，且从不弹出「服务端已更新新版本」提示条。
- **根因**：① CDN 全局规则以 `override_origin` 把所有 `.js`（含 `/sw.js?v=...`）强缓存边缘 30 天 / 浏览器 7 天，覆盖了 Go 端 `no-store`；② Cloudflare Rocket Loader 把 `<script type="module">` 改写成 `type="<hash>-module"`，导致只查 `script[type="module"]` 的版本检测失效。
- **禁区与门禁**：
  - `vite.config.ts` 必须在构建时向 `dist/index.html` 注入 `<meta name="deskflow-build">` 与 `data-cfasync="false"`，并由 `scripts/smoke.mjs` 强制断言；
  - `src/main.tsx` 优先读 `meta[name="deskflow-build"]`，SW 统一注册无参 `/sw.js`（`updateViaCache: "none"`），`public/sw.js` 导航请求强制 `cache: "no-store"`；
  - 公网探活需验证 `/sw.js` 返回 `no-store` 且未命中 `cf-cache-status: HIT`。

### P5 · 手机弹键盘遮挡输入框（iOS `vv.offsetTop > 0` 与 Android `resizes-content`）、双开缩放覆盖盘面
- **现象**：手机端点击底部速记框、卡片行内编辑或全局搜索时，弹出的软键盘遮住输入区；电脑与手机双开时仅缩放画布就触发整盘保存并制造 409 冲突。
- **根因**：① 旧方案用 `position: fixed; bottom: keyboardInset`（以 `innerHeight - (vv.offsetTop + vv.height)` 计算），在 iOS Safari / PWA 触发 `vv.offsetTop > 0` 时该差值严重算偏，把输入框埋在键盘下方；在 Android Chrome（`interactive-widget=resizes-content`）下 `innerHeight` 与 `vv.height` 同缩导致 `keyboardOpen` 失效；② 手机画布编辑态未按缩小后的视觉视口自动移镜；③ 画布 `viewport` 曾随 `board.json` 写回远端。
- **禁区与门禁**：移动端根容器 `.df-app.is-mobile` 必须由 `useVisualViewport` 直接锁定实时视觉视口盒（`position: fixed; top: var(--vv-top); height: var(--vv-height)`），内部顶栏/速记栏/托盘/弹窗统一使用 `position: absolute`（**严禁再写 `position: fixed; bottom: ${keyboardInset}px`**），画布编辑态由 `useMobileCanvasKeyboardPan` 自动移镜；已由 `scripts/verify-ui.mjs` 的 iOS（`offsetTop > 0`）+ Android（`offsetTop = 0`）双模式键盘回归测试锁死。画布缩放与平移严格仅存 `localStorage`。

### P23 · 常驻 Hook 静态引入 `DOMPurify` 撑爆 220 KB 首包与手机顶层提示误用 `position: fixed`
- **现象**：① 在热路径 Hook 中静态 `import` `src/editor/sanitizeDom.ts` 后，首包 `initialGzip` 瞬间从 `~209 KB` 跳到 `222.5 KB`，击穿 `smoke.mjs` 的 `220 KB` 门禁；② 手机画布下冲突条/AI 审阅条/聚焦条仍用 `position: fixed` 会脱离 `.df-app.is-mobile` 的 `visualViewport` 锁框并遮挡顶栏。
- **根因**：`DOMPurify`（~13.1 KB gzip）一旦被任何非懒加载模块静态引用，会被 Rollup 打包进首屏主 chunk；移动端浮层必须相对于锁定后的根容器定位。
- **禁区与门禁**：懒加载编辑器之外调用清洗器一律使用动态 `import("../editor/sanitizeDom.js")`；`.df-app.is-mobile` 内所有浮层/提示条统一使用 `position: absolute`；由 `scripts/smoke.mjs` 的 `220 KB` 首包硬门禁与 `scripts/verify-ui/suite-mobile.mjs` 锁死。

---

## 3. Go 单二进制部署与数据安全

### P6 · 覆盖运行中 Go 二进制触发 `ETXTBSY`
- **现象**：`desk-flow.service` 在线运行时直接 `go build -o bin/desk-flow` 或 `cp` 覆写会报 `text file busy`。
- **根因**：Linux 内核禁止原地截断/写入正在执行的 ELF 文件。
- **禁区与门禁**：`package.json` 的 `build:go` 与发布回滚必须先写临时文件（`bin/desk-flow.new` / `.restore`），再 `mv -f` 原子替换后重启服务。

### P7 · Go `http.ServeMux` 自动规范化路径把目录穿越变 `301` 绕过 `403`
- **现象**：`/..%2f...` 请求在 `ServeMux` 层被 `301` 重定向而非直接拒绝。
- **根因**：`ServeMux` 在进入 handler 前会对 URL 路径执行 `path.Clean` 重定向。
- **禁区与门禁**：反路径穿越与非法解码检查必须在 `App.ServeHTTP` 最外层（`ServeMux` 之前）拦截并返回 `403` / `400`；已由 `backend/internal/httpapi/server_test.go` 与 `scripts/smoke.mjs` 锁死。

### P24 · Go 后台任务 `Start`/`Close` WaitGroup 竞态、SSE 停机顺序反转与夏令时截止日截断
- **现象**：① `JobManager.Start` 在解锁后才调 `wg.Add(1)`，与 `Close()` 并发时会触发 `sync: WaitGroup is reused/race`；② 优雅停机先调 `app.Close()` 再 `srv.Shutdown()` 会让在途请求失去后台资源；③ 用本地时区 `target.Sub(today).Hours() / 24` 在春季夏令时 23 小时日会把“明天”截断成 `0` 天。
- **根因**：生命周期标志与 `WaitGroup` 计数未在同一把锁内原子检查更新；SSE 长连接未在 `Shutdown` 前独立关闭；日历日差混入了本地夏令时偏移。
- **禁区与门禁**：`JobManager.Start` 必须在 `m.mu` 内同时检查 `m.closed` 并完成 `m.wg.Add(1)`；停机严格执行两阶段 `app.CloseEvents() -> srv.Shutdown(ctx) -> app.Close()`；截止日天数差一律归口 UTC 零点相减除以 `24 * time.Hour`；已由 `backend/internal/aiplan/batch4_test.go`、`backend/internal/storage/batch4_test.go` 及全量 `go test -race` 锁死。

### P25 · 卡片分支折叠（`CardNode.collapsed`）环路吞祖、重排二次平移与视觉投影分裂
- **现象**：① 3+ 节点纯环路（如 `Root -> A -> B -> Root`）折叠末节点 `B` 时，因仅按 `dist >= 2` 护祖导致吞掉上游 `Root`；② `autoLayoutLayer` 在 `applyPostLayoutClearance` 之后才按 `rootNode - origPos` 平移折叠隐藏子树，而空间防撞已随根一起搬过一次隐藏子树，导致二次平移（Double-Shift）；③ Orb Peek / Focus / Frontier / PNG 导出 / 落位避障 / 混拖 / 手机底栏漏过滤或未归因隐藏节点，造成全画布误暗、导出丢代理边与 390px 底栏溢出。
- **根因**：折叠态隐藏节点既不能作为几何障碍或未归因透镜孤岛，又必须在布局、防撞、删除、混拖、导出、大纲和 AI 链路中保持单一真源语义。
- **禁区与门禁**：① 纯无外源 SCC 环路统一由确定性最左最上 canonical 起点护祖；② `autoLayoutLayer` 必须在 `refitAffectedStageFrames` 与 `applyPostLayoutClearance` 之前完成折叠子树刚体平移，且 `resolveSubsetExternalCollisions` 先展开折叠子树并过滤空盒簇；③ 所有新卡/底框/粘贴/传送门/AI/CLI 落位统一走 `getVisiblePlacementNodes(layer)`；④ `MobileSelectionBar` 依赖 `.df-msel-tray` 默认 `position: absolute` 零跳动，新增 `.df-msel-wrap` 容器仅覆盖 `.df-msel-wrap > .df-msel-tray`；已由 `tests/node-fold-hardening.test.ts`、`backend/internal/aiplan/aiplan_test.go` 与 `suite-node-fold` / `suite-mobile-canvas` 锁死。
