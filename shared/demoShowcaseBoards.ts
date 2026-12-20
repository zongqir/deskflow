import { formatIsoDate } from "./deadline.js";
import { isZhLocale, type Locale } from "./i18n/index.js";
import type { Board } from "./types.js";

export const DEMO_SHOWCASE_IDS = ["demo-launch", "demo-agent"] as const;

function addDaysISO(base: Date, days: number): string {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return formatIsoDate(next);
}

export const SHOWCASE_BOARD_NAMES = new Set<string>([
  "Product Launch · v1.0",
  "版本发布作战图",
  "AI Agent · Auth Refactor",
  "AI 协同 · 鉴权改造",
]);

function buildLaunchBoard(now: Date, locale: Locale): Board {
  const zh = isZhLocale(locale);
  const nowISO = now.toISOString();
  const tomorrow = addDaysISO(now, 1);
  const inThreeDays = addDaysISO(now, 3);

  return {
    id: "demo-launch",
    name: zh ? "版本发布作战图" : "Product Launch · v1.0",
    archived: false,
    createdAt: nowISO,
    updatedAt: nowISO,
    rev: 1,
    schemaVersion: 2,
    root: {
      viewport: { x: 0, y: 0, scale: 0.94 },
      frames: [
        {
          id: "f-build",
          title: zh ? "构建与加固" : "Build & Harden",
          tint: "sky",
          x: -460,
          y: -235,
          w: 320,
          h: 455,
        },
        {
          id: "f-ship",
          title: zh ? "发布与放行" : "Ship & Monitor",
          tint: "mint",
          x: -70,
          y: -235,
          w: 320,
          h: 455,
        },
      ],
      nodes: [
        {
          id: "ln-1",
          frameId: "f-build",
          x: -430,
          y: -170,
          w: 260,
          weight: 1,
          flow: "active",
          done: false,
          title: zh ? "GHCR 多架构镜像 & 单二进制" : "Multi-arch GHCR & Binary",
          html: zh
            ? "<p><strong>GHCR 多架构镜像 &amp; 单二进制</strong></p><p>amd64 / arm64 自动推送，零编译即用</p>"
            : "<p><strong>Multi-arch GHCR &amp; Binary</strong></p><p>amd64 / arm64 images, zero local build</p>",
          deadline: tomorrow,
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-2",
          frameId: "f-build",
          x: -430,
          y: -18,
          w: 260,
          weight: 0,
          flow: "active",
          done: false,
          title: zh ? "空卷 Docker 冒烟测试" : "Empty-volume Docker Smoke",
          html: zh
            ? "<p><strong>空卷 Docker 冒烟测试</strong></p><ul data-type=\"taskList\"><li data-checked=\"true\"><p>健康探针 200</p></li><li data-checked=\"false\"><p>首次建号热重载 401</p></li></ul>"
            : "<p><strong>Empty-volume Docker Smoke</strong></p><ul data-type=\"taskList\"><li data-checked=\"true\"><p>Health probe 200</p></li><li data-checked=\"false\"><p>User hot-reload 401</p></li></ul>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-3",
          frameId: "f-build",
          x: -430,
          y: 122,
          w: 260,
          weight: 0,
          flow: "none",
          done: true,
          title: zh ? "双栈 CI 与 XSS 夹具" : "Dual-stack CI & XSS Suite",
          html: zh
            ? "<p>Go <code>-race</code> + Vitest + 真浏览器验收全绿</p>"
            : "<p>Go <code>-race</code> + Vitest + real Chromium green</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-4",
          frameId: "f-ship",
          x: -40,
          y: -170,
          w: 260,
          weight: 0,
          flow: "fuzzy",
          done: false,
          shape: "decision",
          title: zh ? "定价页还是纯开源首发？" : "Publish pricing or pure OSS?",
          html: zh
            ? "<p><strong>定价页还是纯开源首发？</strong></p><p>先确认社区反馈边界再定</p>"
            : "<p><strong>Publish pricing or pure OSS?</strong></p><p>Confirm scope before launch post</p>",
          deadline: tomorrow,
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-5",
          frameId: "f-ship",
          x: -40,
          y: -18,
          w: 260,
          weight: 0,
          flow: "waiting",
          done: false,
          title: zh ? "等待 CDN 域名缓存清理" : "Waiting on CDN Cache Purge",
          html: zh
            ? "<p><strong>等待 CDN 域名缓存清理</strong></p><p><code>sw.js</code> 与 <code>index.html</code> 需确认 no-store</p>"
            : "<p><strong>Waiting on CDN Cache Purge</strong></p><p>Verify <code>no-store</code> on <code>sw.js</code></p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-6",
          frameId: "f-ship",
          x: -40,
          y: 122,
          w: 260,
          weight: 0,
          flow: "none",
          done: false,
          shape: "pill",
          title: zh ? "上线当天发布清单" : "Launch-day Checklist",
          html: zh
            ? "<p><strong>上线当天发布清单</strong></p><p>按 <code>Space</code> 查看子画布细节</p>"
            : "<p><strong>Launch-day Checklist</strong></p><p>Press <code>Space</code> for sub-canvas</p>",
          children: {
            nodes: [
              {
                id: "ln-6a",
                x: -210,
                y: -40,
                w: 240,
                weight: 1,
                flow: "active",
                done: false,
                title: zh ? "Show HN 与演示动图" : "Show HN & Demo GIF",
                html: zh ? "<p><strong>Show HN</strong> · 附 10 秒实操动图</p>" : "<p><strong>Show HN</strong> · Attach 10s GIF</p>",
                children: { nodes: [], edges: [] },
              },
              {
                id: "ln-6b",
                x: 100,
                y: -40,
                w: 240,
                weight: 0,
                flow: "none",
                done: false,
                title: zh ? "跟进前 10 个 Issue" : "Triage First 10 Issues",
                html: zh ? "<p>集中修复首次部署高频问题</p>" : "<p>Batch-fix first-run edge cases</p>",
                children: { nodes: [], edges: [] },
              },
            ],
            edges: [{ id: "le-sub1", from: "ln-6a", to: "ln-6b" }],
          },
        },
        {
          id: "ln-7",
          x: 330,
          y: -85,
          w: 250,
          weight: 1,
          flow: "active",
          done: false,
          shape: "pill",
          title: zh ? "正式发布 v1.0" : "Ship v1.0 Release",
          html: zh
            ? "<p><strong>正式发布 v1.0</strong></p><p>推送 Tag 自动构建镜像与二进制</p>"
            : "<p><strong>Ship v1.0 Release</strong></p><p>Tag push builds image &amp; binaries</p>",
          deadline: inThreeDays,
          children: { nodes: [], edges: [] },
        },
        {
          id: "ln-8",
          x: 330,
          y: 68,
          w: 250,
          weight: -1,
          flow: "none",
          done: false,
          title: zh ? "v1.1 候选：只读分享链接" : "v1.1 Later: Read-only Share",
          html: zh
            ? "<p>本轮先不做，避免分散发布焦点</p>"
            : "<p>Deferred to keep v1.0 scope tight</p>",
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "le-1", from: "ln-1", to: "ln-4", label: zh ? "就绪" : "ready" },
        { id: "le-2", from: "ln-2", to: "ln-5", dashed: true, label: zh ? "依赖" : "blocks" },
        { id: "le-3", from: "ln-4", to: "ln-7", label: zh ? "放行" : "go" },
        { id: "le-4", from: "ln-5", to: "ln-7", dashed: true },
        { id: "le-5", from: "ln-6", to: "ln-7" },
      ],
    },
  };
}

function buildAgentBoard(now: Date, locale: Locale): Board {
  const zh = isZhLocale(locale);
  const nowISO = now.toISOString();
  const tomorrow = addDaysISO(now, 1);

  return {
    id: "demo-agent",
    name: zh ? "AI 协同 · 鉴权改造" : "AI Agent · Auth Refactor",
    archived: false,
    createdAt: nowISO,
    updatedAt: nowISO,
    rev: 1,
    schemaVersion: 2,
    root: {
      viewport: { x: 0, y: 0, scale: 0.9 },
      frames: [
        {
          id: "af-audit",
          title: zh ? "1 · Agent 审计" : "1 · Audit",
          tint: "lavender",
          x: -535,
          y: -225,
          w: 300,
          h: 440,
        },
        {
          id: "af-impl",
          title: zh ? "2 · 人类校准与实现" : "2 · Steer & Build",
          tint: "sky",
          x: -155,
          y: -225,
          w: 300,
          h: 440,
        },
        {
          id: "af-verify",
          title: zh ? "3 · 验收回写" : "3 · Verify & Patch",
          tint: "mint",
          x: 225,
          y: -225,
          w: 300,
          h: 440,
        },
      ],
      nodes: [
        {
          id: "an-1",
          frameId: "af-audit",
          x: -510,
          y: -160,
          w: 250,
          weight: 0,
          flow: "none",
          done: true,
          title: zh ? "盘点 Session 与 Cookie 链路" : "Audit Session & Cookie Flow",
          html: zh ? "<p>已定位 3 处 CSRF 与代理头假设</p>" : "<p>Mapped 3 CSRF &amp; proxy assumptions</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-2",
          frameId: "af-audit",
          x: -510,
          y: -12,
          w: 250,
          weight: 1,
          flow: "active",
          done: false,
          title: zh ? "设计 0600 热重载契约" : "Design 0600 Hot-reload Spec",
          html: zh
            ? "<p><strong>设计 0600 热重载契约</strong></p><p>缺失可启，损坏 fail-closed</p>"
            : "<p><strong>Design 0600 Hot-reload Spec</strong></p><p>Absent watches, corrupt fails closed</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-3",
          frameId: "af-audit",
          x: -510,
          y: 124,
          w: 250,
          weight: 0,
          flow: "none",
          done: true,
          title: zh ? "补全 Bearer Token SHA-256" : "Hash Bearer Tokens (SHA-256)",
          html: zh ? "<p>磁盘零明文存储，即刻吊销</p>" : "<p>Zero plaintext at rest, instant revoke</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-4",
          frameId: "af-impl",
          x: -130,
          y: -160,
          w: 250,
          weight: 0,
          flow: "fuzzy",
          done: false,
          shape: "decision",
          title: zh ? "保留单 Cookie 还是加 OAuth？" : "Keep Cookie or add OAuth?",
          html: zh
            ? "<p><strong>模糊球停机门控</strong></p><p>Agent 等待人类拍板后再动代码</p>"
            : "<p><strong>Fuzzy hard-stop gate</strong></p><p>Agent pauses until human decides</p>",
          deadline: tomorrow,
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-5",
          frameId: "af-impl",
          x: -130,
          y: -8,
          w: 250,
          weight: 1,
          flow: "active",
          done: false,
          title: zh ? "改造 loadStartupEnv 守卫" : "Refactor loadStartupEnv Guard",
          html: zh
            ? "<p><strong>改造启动守卫</strong></p><p>含 4 组单测边界，按 <code>Space</code> 展开</p>"
            : "<p><strong>Refactor startup guard</strong></p><p>4 boundary tests inside sub-canvas</p>",
          children: {
            nodes: [
              {
                id: "an-5a",
                x: -120,
                y: -20,
                w: 240,
                weight: 0,
                flow: "none",
                done: true,
                title: zh ? "缺失文件降级监听" : "Watch absent env file",
                html: zh ? "<p>避免空卷首次启动崩溃</p>" : "<p>Prevents empty-volume crash loop</p>",
                children: { nodes: [], edges: [] },
              },
            ],
            edges: [],
          },
        },
        {
          id: "an-6",
          frameId: "af-impl",
          x: -130,
          y: 126,
          w: 250,
          weight: 0,
          flow: "waiting",
          done: false,
          title: zh ? "等待测试集群 SSO 凭证" : "Waiting on Staging SSO Key",
          html: zh ? "<p>外部依赖卡点，禁止 Agent 重试</p>" : "<p>External blocker — skip auto-retry</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-7",
          frameId: "af-verify",
          x: 250,
          y: -145,
          w: 250,
          weight: 0,
          flow: "active",
          done: false,
          title: zh ? "运行 Go -race 与 Docker 冒烟" : "Run Go -race & Docker Smoke",
          html: zh
            ? "<p>通过后自动执行 <code>desk-cli patch</code></p>"
            : "<p>Then write back via <code>desk-cli patch</code></p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-8",
          frameId: "af-verify",
          x: 250,
          y: 130,
          w: 250,
          weight: -1,
          flow: "none",
          done: false,
          title: zh ? "延后：审计日志导出 CSV" : "Later: Export Audit CSV",
          html: zh ? "<p>弱化退后，不占用本轮预算</p>" : "<p>Receded — zero budget this run</p>",
          children: { nodes: [], edges: [] },
        },
        {
          id: "an-9",
          frameId: "af-verify",
          x: 250,
          y: 2,
          w: 250,
          weight: 0,
          flow: "none",
          done: false,
          shape: "pill",
          title: zh ? "交付直达链接与 Diff" : "Return URL & Diff Summary",
          html: zh ? "<p>单卡仅留 1–2 行结论与文档链接</p>" : "<p>Keep card short; link out to repo</p>",
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [
        { id: "ae-1", from: "an-1", to: "an-4" },
        { id: "ae-2", from: "an-2", to: "an-5", label: zh ? "定稿" : "spec" },
        { id: "ae-3", from: "an-4", to: "an-5", label: "Cookie" },
        { id: "ae-4", from: "an-4", to: "an-6", fromSide: "right", toSide: "right", bend: { x: 44, y: 0 }, dashed: true, label: "SSO?" },
        { id: "ae-5", from: "an-5", to: "an-7", label: "PR" },
        { id: "ae-6", from: "an-6", to: "an-7", dashed: true },
        { id: "ae-7", from: "an-7", to: "an-9", label: zh ? "通过" : "pass" },
      ],
    },
  };
}

export function createDemoShowcaseBoards(now = new Date(), locale: Locale = "en"): Board[] {
  return [buildLaunchBoard(now, locale), buildAgentBoard(now, locale)];
}
