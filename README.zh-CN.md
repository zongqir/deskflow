[English](README.md) | **简体中文**

# <img src="public/icon.svg" width="34" height="34" align="absmiddle" alt="DeskFlow icon" /> DeskFlow

**把思维导图的键盘速度，放进一张自由白板——且不填一张表单。**

用 `Tab`/`Enter` 飞快长枝并自动避让，随时把卡片拖到任何角落；理顺思路后，拖起底部 6 枚光学状态球往卡片上一砸，草稿立刻变成可执行作战图。既能在浏览器零门槛本地直用，也能 10 秒部署成零数据库 Go 单二进制自托管服务，还能作为 AI Coding Agent 的可视化控制面。

[![CI](https://github.com/zongqir/deskflow/actions/workflows/ci.yml/badge.svg)](https://github.com/zongqir/deskflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zongqir/deskflow)](https://github.com/zongqir/deskflow/releases)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-red.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/demo-在线体验-0ea5e9)](https://deskflow.zongqir.com)

> **免登录立即在线体验（纯浏览器 IndexedDB 本地存储）**：**[https://deskflow.zongqir.com](https://deskflow.zongqir.com)** — 内置上手盘与两个真实工作流示例盘。

![DeskFlow Live Workflow](docs/assets/demo-workflow.gif)

---

## 真实视图：亮色、暗黑与手机伴侣大纲

| 亮色 · 版本发布作战图 | 暗黑 · AI 协同鉴权改造 |
| :---: | :---: |
| ![DeskFlow Light Preview](docs/assets/preview.zh-CN.png) | ![DeskFlow Dark Preview](docs/assets/preview-dark.png) |

<p align="center">
  <img src="docs/assets/preview-mobile.png" alt="DeskFlow 手机端大纲与触控画布" width="760" />
</p>

---

## 与常见工具的差异定位

| 维度 | XMind / MindNode | Excalidraw / tldraw | Obsidian Canvas | DeskFlow |
| :--- | :--- | :--- | :--- | :--- |
| 思维铺开速度 | `Tab`/`Enter` 快，但锁死单棵树 | 自由，但反复手拖对齐很累 | 偏文档拼装，键盘流较弱 | **`Tab`/`Enter` 键盘流 + 自由摆位 + 自动避让** |
| 推进状态管理 | 贴纸图标堆砌 | 无原生任务状态 | 依赖外部属性表单/插件 | **6 枚正交光学球，零表单、零药丸标签** |
| AI Agent 协同 | 无 | 无确定性增量读写 | 偏向本地文档检索 | **YAML 编译 + 光学球停机门控 + 节点级 `patch`** |
| 自托管与主权 | 闭源客户端/云订阅 | 纯画板/需自配后端 | 本地库/同步插件偏重 | **Go 单二进制 + 零 DB + 实时 `.md` 镜像 + 离线 PWA** |
| 刻意不做（边界） | 演示排版 | 手绘白板与多人实时协同 | 团队 Wiki / 关系型数据库 | **专注个人/单空间执行，不卷重型多人 CRDT** |

---

## 10 秒自托管部署

零外部数据库、零 Node.js 运行时依赖，常驻内存约 30–60 MB。

### 1. 一行 Docker 命令启动

```bash
docker run -d \
  --name desk-flow \
  -p 4321:4321 \
  -v deskflow_data:/data \
  --restart unless-stopped \
  ghcr.io/zongqir/deskflow:latest
```

打开 `http://localhost:4321`。首次挂载空卷自动进入免登录单空间模式，开箱即用。

### 2. Docker Compose

```bash
curl -fsSLO https://raw.githubusercontent.com/zongqir/deskflow/main/docker-compose.yml
docker compose up -d
```

### 3. 预编译单二进制（Linux / macOS / Windows）

直接从 [GitHub Releases](https://github.com/zongqir/deskflow/releases) 下载对应平台压缩包（前端静态资源已通过 `//go:embed` 内嵌）：

```bash
tar -xzf deskflow-v0.6.0-linux-amd64.tar.gz
./desk-flow serve
```

### 开启账号登录（推荐公网部署）

不开放公网无门槛注册。新增第一个账号后自动启用 `scrypt` + HMAC 鉴权并支持 2 秒热重载：

```bash
docker compose exec desk-flow desk-flow user add alice --label "主空间"
docker compose exec desk-flow desk-flow user list
docker compose exec desk-flow desk-flow user passwd alice
```

登录页保留「免登录体验」按钮，访客数据仅存对方浏览器，不触碰服务端 `/data`。

完整环境变量总表、Caddy / Nginx / Cloudflare Tunnel 反代配置（含 `/api/events` SSE 关闭缓冲）、备份与升级说明见 [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)。

---

## AI Agent 可视化控制面（`desk-cli`）

长链路 Coding Agent 在纯文本 TODO 列表里很容易失焦。DeskFlow 让人类用拖拽和光学球直接给 Agent 划重点、设门控：

```mermaid
flowchart LR
  A["1. Agent 编译 YAML 草图"] --> B["2. DeskFlow 自动排布零重叠画布"]
  B --> C["3. 人类拖拽卡片并砸光学球"]
  C --> D{"光学球门控判定"}
  D -->|"核心 / 在推"| E["执行并节点级 patch 回写"]
  D -->|"模糊"| F["强制停机并向人类澄清"]
  D -->|"阻塞"| G["报告外部卡点，禁止盲重试"]
```

### 三步接入

1. **生成 API Token**：打开 DeskFlow → 左上抽屉 → 左下角「API 密钥」→ 新建并复制 `dfk_...`（或运行 `desk-flow token add --user alice --label agent`）。
2. **下载并绑定 `desk-cli`**（Node.js 22+，单文件、零运行时依赖）：
   ```bash
   curl -fsSL https://github.com/zongqir/deskflow/releases/latest/download/desk-cli.mjs -o desk-cli.mjs
   node desk-cli.mjs auth --token dfk_xxx --url http://localhost:4321
   # 可选：放入 PATH 方便全局调用（macOS/Linux）：
   # mkdir -p ~/.local/bin && mv desk-cli.mjs ~/.local/bin/desk-cli && chmod +x ~/.local/bin/desk-cli
   ```
   在源码仓库内也可直接运行 `./bin/desk-cli auth ...`（每个 Release 均附带 `SHA256SUMS.txt` 校验文件）。
3. **安装 Skill**：将 [`skill/SKILL.zh-CN.md`](skill/SKILL.zh-CN.md)（或英文版 [`skill/SKILL.md`](skill/SKILL.md)）复制到你的 Agent 技能目录（如 `~/.claude/skills/desk-flow/SKILL.md`）。

---

## 核心特性

- **6 枚正交光学球**：**权重轴**（`核心` / `弱化`）与**推进轴**（`在推` / `模糊` / `阻塞` / `了结`）自由叠加，直接拖砸卡片即可，零表单、零药丸标签墙。
- **自由白板 + 自动复合整理**：`Tab` 往右长枝、`Enter` 生成对称兄弟并自动避让；`Alt+L` 自动切换纯树对称排布或 ELK 多父 DAG/环分层布局。
- **双层沉浸聚焦**：按 `Space` 钻进卡片专属子画布（子卡拖回面包屑可提层）；按 `Ctrl+.` 开启上下游因果聚光灯。
- **轻 Markdown 与双语自然识期**：支持 `#/##/###`、加粗、高亮、行内代码、链接与阅读态直勾微清单，自动识别中英双语日期（`今天` / `本周五` / `tomorrow` / `next fri`）。
- **一套代码两种形态**：纯前端无后端模式（`npm run build:pages`）与 Go 单二进制完整自托管版（实时 SSE 同步、`.md` 镜像、快照时间机、14 天回收站、网页 AI 画盘）。
- **开箱支持中英双语**：按 `?lang=` → 本地偏好 → 浏览器语言自动切换界面、报错、首盘示例与 AI 提示词。

---

## 常用快捷键

| 快捷键 | 作用 |
| :--- | :--- |
| `双击空白` | 新建卡片（选中可直接键入） |
| `Tab` / `Enter` | 向右长出子分支 / 向下长出同级兄弟 |
| `Space` | 按住拖画布平移；单选轻点进入子画布 |
| `Ctrl/Cmd + K` | 全空间跨盘搜索、今日分诊与快捷指令（`>`） |
| `Ctrl + .` | 开关单卡因果聚光灯（`Esc` 退出） |
| `Alt + L` | 全局或局部自动整理排布 |
| `Ctrl/Cmd + Z` | 撤销 / 重做 |
| `?` | 查看完整快捷键与手势速查 |

---

## 本地开发与自建静态演示站

```bash
# 本地开发（Node.js 22+ 与 Go 1.25+）
npm ci
npm run dev          # 前端 Vite (:5173) + Go API (:4321)
npm run ci           # 完整 7 步双栈门禁
npm run build:single # 编译内嵌前端的单文件独立二进制

# 可选：免费部署自己的纯前端无后端版（Cloudflare Pages）
npm run build:pages
npx wrangler pages deploy dist-pages --project-name deskflow
```

---

## 文档与社区

- 自托管指南：[`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)
- 架构说明：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- 产品设计与性能红线：[`docs/DESIGN.md`](docs/DESIGN.md)
- 贡献指南：[`CONTRIBUTING.md`](CONTRIBUTING.md) · 安全策略：[`SECURITY.md`](SECURITY.md)
- 问答与交流：[GitHub Discussions](https://github.com/zongqir/deskflow/discussions)
- 许可协议：[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)（Source-Available）
