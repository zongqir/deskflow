# DeskFlow 架构说明

本文档描述 DeskFlow `v0.6.0` 的双语言（Go 1.25 后端 + TypeScript/React 前端）前后端分离契约、模块分层、核心数据流、布局几何模型与 CI/可回滚发布链路，作为 [AGENTS.md](../AGENTS.md) 的工程细化参考。

## 1. 单仓强边界双栈架构与跨语言契约

```mermaid
flowchart LR
  subgraph cluster_contracts ["contracts/ 跨语言单一真源"]
    C1["board.schema.json · JSON Schema"]
    C2["fixtures/ · roundtrip / xss / markdown / triage 共享夹具"]
  end

  subgraph cluster_shared ["shared/ 前端纯契约与工具（零环境依赖）"]
    S1["types.ts & contracts.ts · 盘面模型与 API 线协议"]
    S2["sanitize.ts · 链接协议校验与安全文本工具"]
    S3["markdown.ts & deadline.ts · 客户端导出与中文识期"]
  end

  subgraph cluster_domain ["src/domain/ 纯前端领域层（无 React / DOM）"]
    D1["layerTree · orbMutations · causalGraph · topology · boardExecution"]
    D2["scopedCollision · frameMembership · branchLayout · growthCollision · autoLayout (elkjs)"]
    D3["outlineCommon · boardOutline · mobileOutline · coordinates · edgeRouting · 语义缩放 LOD"]
    D4["offlineCache & offlineIdb & boardMerge · IDB 离线镜像与三方合并"]
  end

  subgraph cluster_state ["src/api & store & hooks 状态与同步层"]
    H1["src/api/client.ts · 唯一强类型 HTTP 客户端"]
    H2["useBoardStore (Zustand+Zundo) · useWorkspaceUiStore · useUiTransientStore"]
    H3["useAuthSession · useBoardSync · useBoardCrud · useAiGenerate"]
    H4["useCardActions · useFlowActions · useViewActions · 快捷键"]
  end

  subgraph cluster_ui ["src/canvas & components & editor 瘦视图层"]
    U1["App.tsx · 瘦编排壳与 React.lazy 弹窗/审批条"]
    U2["InfiniteCanvas · liveDragDom rAF 热路径与分层组件"]
    U3["MobileListView · MobileWorkspaceTriage · MobileQuickCapture"]
    U4["CardEditor (dompurify) + 懒加载 CardRichEditor (Tiptap)"]
  end

  subgraph cluster_go ["backend/ Go 1.25 单二进制服务与 CLI"]
    B1["cmd/desk-flow/main.go · serve / user / token 多子命令入口"]
    B2["internal/httpapi · REST 路由/SSE 事件流/静态托管/403 防穿越"]
    B3["internal/auth & useradmin · scrypt/HMAC/限流/0600 账号管理"]
    B4["internal/storage · Mutex 写盘/缓存/快照/回收站/分诊搜索"]
    B5["internal/model & sanitize & markdown · bluemonday 清洗与镜像"]
  end

  cluster_contracts --> cluster_shared
  cluster_contracts --> cluster_go
  cluster_shared --> cluster_domain
  cluster_shared --> cluster_state
  cluster_domain --> cluster_state
  cluster_state --> cluster_ui
  cluster_state -->|"JSON over HTTP"| cluster_go
```

## 2. 跨语言防漂移防线与单文件规模门禁

- **硬性文件规模门禁**（由 `scripts/check-arch.mjs` 在 CI 强制执行）：
  - `shared/`、`src/`、`cli/` 下任意 `.ts`/`.tsx` 文件严格 `<= 500` 行；
  - `backend/` 下任意非测试 `.go` 文件严格 `<= 500` 行；
  - `src/styles/` 下任意 `.css` 文件严格 `<= 600` 行；
  - 模块依赖约束：`shared/` 零环境依赖；`src/domain/` 零 React/DOM/后端依赖；Go `internal/{model,sanitize,markdown,aiplan}` 不得反向依赖 `httpapi` 或 `storage`。
- **双语言一致性的 4 道工程防线**：
  1. **Schema 与夹具同源**：`contracts/board.schema.json`、`contracts/ai-plan.schema.json` 与 `contracts/fixtures/{board-roundtrip,xss-cases,markdown-golden,ai-plan-valid,ai-plan-cases,triage-cases}.json` 同时被 Go `-race` 测试与 Vitest 测试校验，任一端改字段、清洗策略、AI 轻 Markdown 编译、导出格式或跨盘拓扑分诊口径即在 CI 拦截；
  2. **真 HTML 解析器双端白名单清洗**：浏览器端用 `dompurify`，Go 服务端用 `bluemonday` + `golang.org/x/net/html` AST 过滤（仅放行指定白名单标签、`http/https/mailto` 链接及复选框 `input[type=checkbox]`），零正则洗 HTML；
  3. **职责清晰切分不重复造轮子**：中文自然截止时间解析（`今天`、`下周三`、`12月25日`）仅驻留前端 `shared/deadline.ts` 并转存为标准 ISO `YYYY-MM-DD`，Go 后端仅按 ISO 日期做临期分级与排序；
  4. **凭据与 Cookie 协议 100% 平滑兼容**：Go `internal/auth` 严格遵循 `scrypt(N=16384, r=8, p=1, keyLen=32)`、12 字符密码指纹 `pv` 与 HMAC-SHA256 `deskflow_session` 编码，并由真实 Node 生成的测试向量在 Go 测试与 E2E 冒烟中双重锁死。

## 3. 核心数据流与并发保护

1. **本地优先编辑 + IndexedDB 持久化 + 三方自动合并 + SSE 实时热同步**：
   - 前端编辑通过 `useBoardStore`（Zustand + Zundo）同步更新内存、撤销历史与写穿式离线存储（`offlineIdb.ts` 将全量盘面与含 `baseBoard` 的脏队列持久化到 IndexedDB 突破 5 MB 上限，`offlineCache.ts` 保留 `localStorage` 轻量速启并在配额溢出时按 LRU 驱逐冷盘），再经防抖串行队列调用 `src/api/client.ts` 的 `PUT /api/boards/:id`（携带 `expectedRev`）。
   - Go 服务端 `internal/httpapi` 校验结构与最大递归深度（`<= 32` 层），`internal/storage.BoardStorage` 通过每用户目录 `sync.Mutex` + 基于 `(mtime, size)` 校验的内存读缓存与深拷贝隔离加速并发检索/分诊；写入经 `internal/sanitize.CanvasLayer`（`bluemonday`）清洗全部层级 HTML 并比对 `rev`，通过临时文件 `fsync` + 原子 `os.Rename` 落盘 `boards/<id>.json`、`boards/<id>.md` 并更新 `index.json`。
   - **历史快照时间机、回收站还原与盘面管理闭环**：`storage/snapshots.go` 在定时（10 分钟节流）、强行覆盖前、恢复前与删盘前自动于 `.snapshots/<boardId>/` 留存最近 15 份可逆快照（`GET /api/boards/{id}/snapshots`、`POST .../restore` 与懒加载 `HistoryModal`）；删盘默认软删迁入 `.trash/`（14 天滚动清理，经 `GET /api/trash`、`POST /api/trash/{trashId}/restore` 与抽屉内 `BoardDrawerTrash` 一键还原）；同时提供盘面拖拽排序（`PUT /api/boards/order`）、复制副本（`POST /api/boards/{id}/duplicate`）与经白名单清洗的 JSON 导入导出（`POST /api/boards/import`）。
   - 任意盘面写操作成功后，服务端通过每用户隔离的轻量 SSE 通道（`GET /api/events`）广播 `board_updated` / `boards_changed` 失效信号，在线浏览器秒级静默热同步并清理过期撤销历史；若多端并发修改导致 `rev` 过期返回 `409`，前端按需懒加载 `boardMerge.ts`（`threeWayMergeBoard`）基于共同祖先 `baseBoard` 执行节点/字段/子画布递归三方合并——无真实字段冲突时自动合并重存；存在同字段或删改冲突时弹出 `ConflictBanner` 展示冲突明细并提供「合并保留本端 / 拉取最新 / 保留本端覆盖」。
2. **视口状态本地隔离**：
   - 画布缩放与平移仅保存在浏览器 `localStorage`，不写回远端 `board.json`，避免电脑与手机双开时互相覆盖数据。
3. **版本漂移与缓存毒化防护**：
   - `vite.config.ts` 在 `closeBundle` 阶段提取 `dist/index.html` 的入口脚本哈希，自动写入 `dist/sw.js` 的 `__DESKFLOW_BUILD__` 占位符。
   - Go `internal/httpapi/static.go` 在进入 `ServeMux` 前即拦截未解码/已解码路径穿越（直接返回 `403`），并对 `index.html`、`manifest.webmanifest`、`sw.js` 同步下发 `Cache-Control: no-store`、`CDN-Cache-Control: no-store`、`Cloudflare-CDN-Cache-Control: no-store`。
   - `/api/health` 与 `/api/auth/me` 统一返回 `X-DeskFlow-Build` 响应头，前端在标签页恢复前台时比对当前入口哈希，发现新版即提醒刷新。

## 4. 画布坐标与布局模型

- **单轨左上角坐标与通用膨胀避让**：全栈统一为 `schemaVersion: 2` 左上角 `(x, y)` 世界坐标、单轨 `layer.edges` 边模型与显式 `frameId` 阶段底框归属（历史 v1 中心点、旧 `parentId` 与零显式 `frameId` 旧层由 `boardMigration.ts` 仅在迁移入口一次性物化，运行时零空间猜测回退）；实时宽高由 `InfiniteCanvas` 的增量 `ResizeObserver` 测定，碰撞避让统一收敛于 `scopedCollision.ts` + `growthCollision.ts`（跨纯树、多父 DAG 与两层嵌套阶段底框统一做作用域 frontier AABB 推让与容器外扩传播），底框成员与嵌套父子同步统一由 `frameMembership.ts` 维护。
- **单一工作区 UI 状态源与拖拽 60fps 热路径**：选区（`selectedIds` / `selectedFrameIds`）、编辑态、聚焦透镜、浮层弹窗与 Toast 统一收口于 `src/store/useWorkspaceUiStore.ts`（消除跨层 prop-drilling 与双轨选区竞态）；单卡/多选卡片及阶段底框拖拽通过 `CanvasRuntimeState` 单一 `runtimeRef`、`collectHybridCarrySnapshot`、`computeSingleEdgeGeometry` 与 `src/canvas/liveDragDom.ts` 预缓存受拖拽节点 DOM 与关联 SVG 边，在 `requestAnimationFrame` 内直接应用合成层 `translate3d`、仅重算关联边路径并直写吸附参考线，松手提交前同步清零 `transform` 写回终态坐标（零 1 帧回弹、拖拽外零 `will-change` 残留）。
- **拓扑前沿透镜、双端同源大纲、跨盘分诊、2 层嵌套底框与四档语义缩放及跨盘传送门**：`topology.ts` 与 `boardExecution.ts` 实现单轨实线阻塞判定、Plan 2B 纯分类总根自动识别、递归子画布穿透（叶子防重复）与高信号阀门 3-V1；桌面与手机阶段大纲统一复用 `outlineCommon.ts`（`sortFramesSpatial` 与 `partitionLayerFramesForOutline`）保证排序与显式 `frameId` 分区完全同源；Go 后端 `GET /api/triage`（`internal/storage/triage.go`）提供跨盘同源分诊真源，由桌面右侧可收起 `ExecutionPanel`（「总览 | 推进 | 全空间」）与手机清单页 `MobileWorkspaceTriage`（「全空间」）共同消费；`StageFrame` 支持显式 2 层嵌套（`parentFrameId`）与方案 A1 手动折叠（`collapsed`），`useCanvasLiveViewport` + `stageOverview.ts` 在缩放热路径按四档互斥迟滞区间（`detail` / `macro` / `stage` / `zone`）零 CLS 切换 `data-zoom-lod` 并由同一套 LCA 代理边引擎聚合跨阶段连线；跨盘活传送门（`CardNode.portal`）仅持单真源只读投影，由后端 `GET /api/boards/{id}/relations`（`internal/storage/relations.go`）与离线兜底派生双向反链与回收站复原状态。
- `Tab` / `Shift+Tab` / `Enter` 与卡片左右端口轻点/拖空白扩展分支走 `branchLayout.ts`（`appendBalancedChild` / `spawnChildAtPort`）：支持左右双向平衡生长与方向继承（左侧子卡续按 `Tab`/`Enter` 自动保持向左；右支左缘对齐、左支右缘对齐），按真实子树包围盒布局并向上冒泡及跨树级联避让。
- 一键“整理”（顶栏「整理」或框选浮条「局部整理」）走 `autoLayout.ts` + `elkLayout.ts` + `treeLayout.ts` + `layoutComponents.ts`：纯单根树支持单侧（左/右）及双侧保边对称排布，多阶段跨底框流程与一般多父 DAG/环通过按需懒加载的 `elkjs` 分层排布，零散卡片网格归拢并重新贴合阶段底框。
- **AI 语义画布协同层与画布级预览审批**：Go 后端支持静态环境变量 Token 与每用户零重启 `data/users/<userId>/tokens.json`（`0600` 仅存 SHA-256 哈希，由浏览器 Cookie 专属 `/api/auth/tokens` 与抽屉左下角懒加载 `TokenModal` 管理）、纯包 `internal/aiplan/` 校验与轻 Markdown 编译、`POST /api/boards/from-plan`、节点级 `PATCH /api/boards/{id}/ops` 与轻量 `GET /api/boards/{id}/meta`；Web 端增量「融入当前画布」完成后先在画布上以新增/更新卡片环高亮预览并弹出 `AiPatchReviewBar`（「接受融入 / 放弃」），确认后按单步可撤销落盘并归档溯源；本机 `bin/desk-cli`（`argc` + `cli/` 打包为 `dist-cli/desk-cli.mjs`）提供 `auth` 一键绑定、YAML/简写边编译、全树穿透 Diff、渐进式多层子画布展开（`map` / `export` / `query`）与单并发锁 CDP `snapshot`，配 `skill/SKILL.md` 薄协议供外部 CLI Agent 协同。

## 5. 双栈可验证 CI 与单二进制自动回滚发布

- **7 步统一 CI（`npm run ci` 与 `.github/workflows/ci.yml` 同源）**：
  1. `npm run typecheck`（前端 `tsc --noEmit`）
  2. `npm run lint`（ESLint + React Hooks）
  3. `npm run arch:check`（TS/Go/CSS 文件行数上限、模块依赖方向、SW 占位符与 `contracts/board.schema.json` 校验）
  4. `npm run test:go`（`go vet ./...` + 全量 `go test -race -count=1 ./...`）
  5. `npm test`（Vitest 前端领域与跨语言契约夹具测试）
  6. `npm run build`（Vite 前端构建 + `go build -trimpath -ldflags="-s -w"` 原子替换 `bin/desk-flow`）
  7. `npm run smoke`（实启 `bin/desk-flow serve` 与 `bin/desk-flow user` 做 10 项全链路 E2E 冒烟与首屏主包 gzip 预算检查）
- **单二进制可回滚部署（不可变版本软链）**：
  - 线上服务通过 `.releases/current` 不可变版本软链与构建期隔离；发布时先跑完 7 步 `npm run ci`，写入 `dist/RELEASE.json` 并打包 `.releases/r-<YYYYMMDD-HHMMSS>-<buildTag>/{dist,bin/desk-flow,dist-cli/desk-cli.mjs}`，经 `mv -Tf` 原子更新 `.releases/prev` 与 `.releases/current` 软链后重启 `desk-flow.service` 执行实弹多维验收（保留最近 5 版）；
  - **任一验收失败即原子切回 `.releases/prev` 并重启服务**。

## 6. 鉴权、物理隔离与测试矩阵

- 凭据真源由 `DESKFLOW_ENV_FILE`（默认 `/data/desk-flow.env`，权限 `0600`）提供，通过 `bin/desk-flow user` 原子维护；账号数据物理隔离在 `data/users/<userId>/boards/`。
- 双栈测试按域拆分：
  - `backend/internal/auth/auth_test.go`：Node→Go `scrypt`/HMAC Cookie 互认向量、防计时枚举、`CF-Connecting-IP` 与 XFF 限流
  - `backend/internal/sanitize/html_test.go`：消费 `contracts/fixtures/xss-cases.json` 验证 `bluemonday` + AST 白名单清洗与协议过滤
  - `backend/internal/markdown/mirror_test.go`：消费 `contracts/fixtures/board-roundtrip.json` 与 `markdown-golden.json` 验证双端镜像一致
  - `backend/internal/useradmin/admin_test.go`：`0600` 密钥文件原子增删改密与末账号防删除保护
  - `backend/internal/httpapi/server_test.go`：多账号隔离、旧目录迁移、`GET`/`HEAD /api/health`、路径穿越 `403`、并发建盘 `-race` 零竞态、XSS 清洗落盘、`409` 乐观锁与跨盘检索
  - `tests/contracts.test.ts`：TS 端消费同一套 `contracts/fixtures/` 校验 Markdown 镜像与 URL 安全策略
  - `tests/layout-geometry.test.ts`、`tests/board-ops.test.ts`、`tests/offline-cache.test.ts`、`tests/deadline.test.ts`：前端布局几何、光学球/跨层/撤销栈、离线镜像脏队列与中文识期
