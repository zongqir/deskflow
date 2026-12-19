[English](README.md) | **简体中文**

# DeskFlow

**把脑子里的乱麻铺出来。**

一个克制、零表单的个人空间草稿台与轻量执行画布：把**自由白板空间**、**思维导图式 `Tab`/`Enter` 键盘流与自动避让**、**2×4 正交光学状态球**，以及 **Go 单二进制自托管 + AI CLI 控制面**融在一张干净的纸面上。

👉 **免登录立即在线体验（纯浏览器本地模式，零服务器依赖）**：**[https://deskflow.zongqir.com](https://deskflow.zongqir.com)**

![DeskFlow Preview](docs/assets/preview.zh-CN.png)

---

## 为什么做 DeskFlow？

- **思维导图太死板**：锁死在单一中心树里，多团独立思绪、交叉因果和自由摆位都很别扭；
- **通用白板手太累**：大多需要反复鼠标拖框对齐，或塞满重型团队画图工具栏与长期知识库概念；
- **DeskFlow 的切口**：双击就写、`Tab` 往右长枝、`Enter` 长出对称兄弟并自动避让，随时可拖走自由摆位与四边连线；理顺后直接拖起底部**光学球**往卡片上一砸，草稿立刻变成可执行作战图。

---

## 核心特性

- **零表单 2×4 正交光学球**：底部 6 枚哑光球分两根正交轴——**权重轴**（`核心` / `弱化`）与**推进轴**（`在推` / `模糊` / `阻塞` / `了结`），支持直接拖砸卡片或点选切换，权重与推进态可叠加，卡片本体零药丸标签、零弹窗表单。
- **自由画板 + 导图键盘流**：`Tab` 延伸分支、`Enter` 生成对称兄弟、自动防重叠与复合整理（纯树对称排布 + 多父 DAG/环走 ELK 分层）、6px 磁吸对齐、四向端口避障连线（直线 / S 曲线 / 折线 / 虚线 / 手动拖弯）。
- **双层沉浸聚焦**：按 `Space` 钻进卡片专属子画布（外层留叠纸厚度与微光雷达，子卡可拖回顶部面包屑提层）；按 `Ctrl+.` 开启横向因果聚光灯，只点亮当前卡片上下游依赖链。
- **轻 Markdown 与中英双语自然识期**：支持 `#/##/###`、加粗、高亮、行内代码、删除线、链接与阅读态直勾微清单，自动识别中英双语自然截止日期（`今天` / `明天` / `本周五` / `12月25日` / `today` / `next fri` / `Dec 25`），临期自动显红。
- **中英双语自动识别与切换**：开箱支持 **English / 简体中文**，按 `?lang=` → 本地偏好 → 浏览器语言自动匹配，可在顶栏更多菜单、登录页或命令面板随时切换；后端报错、首盘示例与 AI 画盘提示词同步跟随语言。
- **手机端伴侣大纲 + 离线 PWA**：窄屏自动切换为连续纸面大纲与触控画布双视图，支持 `Cmd/Ctrl + K` 跨盘检索、今日分诊与 JSON / Markdown / 高清 PNG 导出。
- **两种运行形态（同一份代码）**：
  1. **纯前端无后端本地模式**（`npm run build:pages`，可直接免费托管到 Cloudflare Pages）：零账号、零服务器，数据存在浏览器 IndexedDB，随时导出 JSON / Markdown / PNG；
  2. **Go 单二进制自托管完整版**（Docker / 单二进制）：解锁**多端实时 SSE 同步**、**`.md` 实时镜像**、**多账号物理隔离（scrypt + HMAC）**、**自动快照与回收站**、**网页 AI 画盘**及 **`desk-cli` 人机协同控制面**。

---

## 快速自托管（Docker · 30 秒启动）

自托管版打包为单个 Go 二进制 + 前端静态资源（零数据库、零 Node 运行时依赖，常驻内存极低）：

```bash
git clone https://github.com/zongqir/deskflow.git
cd deskflow
mkdir -p ./data
docker compose up -d --build
```

打开 `http://localhost:4321` 即可直接使用（未配置账号时默认无鉴权单空间模式）。

### 开启账号密码登录（适合公网部署）

不开放公网无门槛注册，通过单二进制原子维护 `0600` 密钥文件（自动热加载生效）：

```bash
docker compose exec desk-flow desk-flow user add alice --label "主空间"
docker compose exec desk-flow desk-flow user list
docker compose exec desk-flow desk-flow user passwd alice
```

登录页自带「免登录体验」本地沙盒入口，访客数据仅存对方浏览器，不触碰服务端硬盘与私有数据。

---

## 免费部署自己的纯前端无后端版（Cloudflare Pages）

如果你只需要在线本地草稿台（无需跨设备同步与后端）：

```bash
npm ci
npm run build:pages
npx wrangler pages deploy dist-pages --project-name deskflow
```

---

## 本地开发与校验

环境要求：Node.js 22+、Go 1.25+。

```bash
npm ci
npm run dev       # 前端 Vite :5173 + Go API :4321
npm run ci        # 完整 7 步双栈门禁（typecheck / lint / arch / go test -race / vitest / build / smoke）
npm start         # 运行 Go 单二进制生产服务（默认 :4321）
```

---

## 常用快捷键

| 快捷键 | 作用 |
| :--- | :--- |
| `双击空白` | 新建卡片（空白卡选中可直接键入） |
| `Tab` / `Enter` | 向右长出子分支 / 向下长出同级兄弟 |
| `Space` | 按住拖画布平移；单选轻点钻入子画布 |
| `Ctrl/Cmd + K` | 全空间跨盘搜索、今日分诊与快捷指令（`>`） |
| `Ctrl + .` | 开关单卡因果聚光灯（`Esc` 退出） |
| `Alt + L` | 全局或局部自动整理排布 |
| `Ctrl/Cmd + Z` | 撤销 / 重做 |
| `?` | 查看完整快捷键与手势速查 |

---

## AI 协同协议（`desk-cli`）

自托管模式提供确定性命令行工具 `bin/desk-cli` 与配套 Skill 协议（见 [`skill/SKILL.md`](skill/SKILL.md)）：支持将 YAML 计划编译成零重叠画布、让人类拖拽与砸光学球校准（`core` 核心 / `fuzzy` 暂停澄清 / `waiting` 外部卡点），再由 Agent 通过 `export --diff` 渐进读盘与 `patch` 节点级回写。

---

## 文档与协议

- 架构设计：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- 产品交互与性能红线：[`docs/DESIGN.md`](docs/DESIGN.md)
- 开源协议：[MIT License](LICENSE)
