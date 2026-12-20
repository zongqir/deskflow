package storage

import (
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func addDaysISO(now time.Time, days int) string {
	return now.AddDate(0, 0, days).Format("2006-01-02")
}

func float64Ptr(v float64) *float64 { return &v }

func isZhLocale(locale string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(locale)), "zh")
}

type starterCopy struct {
	boardName    string
	frameTitle   string
	rootHTML     string
	rootTitle    string
	keyHTML      string
	keyTitle     string
	key1HTML     string
	key1Title    string
	key2HTML     string
	key2Title    string
	orbHTML      string
	orbTitle     string
	orb1HTML     string
	orb1Title    string
	orbEdgeLabel string
	subHTML      string
	subTitle     string
	sub1HTML     string
	sub1Title    string
	sub2HTML     string
	sub2Title    string
	freeHTML     string
	freeTitle    string
	shAiHTML     string
	shAiTitle    string
	shSyncHTML   string
	shSyncTitle  string
	shDeployHTML string
	shDeployTitle string
}

var starterCopyZH = starterCopy{
	boardName:     "上手试试看",
	frameTitle:    "自托管 · 解锁完整版",
	rootHTML:      "<p><strong>DeskFlow · 空间草稿台</strong></p><p>把脑子里的乱麻铺出来，理顺即开干</p>",
	rootTitle:     "DeskFlow · 空间草稿台",
	keyHTML:       "<p>选中按 <code>Tab</code> 往右长枝</p>",
	keyTitle:      "选中按 Tab 往右长枝",
	key1HTML:      "<p>按 <code>Enter</code> 长出同级兄弟</p>",
	key1Title:     "按 Enter 长出同级兄弟",
	key2HTML:      "<p>框选多卡自动整理或套框</p>",
	key2Title:     "框选多卡自动整理或套框",
	orbHTML:       "<p>拖底部<strong>光学球</strong>砸这张卡</p>",
	orbTitle:      "拖底部光学球砸这张卡",
	orb1HTML:      "<p>拖四边连线 · <code>Ctrl+.</code> 看因果</p>",
	orb1Title:     "拖四边连线 · Ctrl+. 看因果",
	orbEdgeLabel:  "阻塞",
	subHTML:       "<p>按 <code>Space</code> 钻进子画布</p>",
	subTitle:      "按 Space 钻进子画布",
	sub1HTML:      "<p>长细节沉到下层，外层始终清爽</p>",
	sub1Title:     "长细节沉到下层，外层始终清爽",
	sub2HTML:      "<p>子卡拖回顶部面包屑可直接提层</p>",
	sub2Title:     "子卡拖回顶部面包屑可直接提层",
	freeHTML:      "<p>双击空白随手起卡，不锁死树形</p>",
	freeTitle:     "双击空白随手起卡，不锁死树形",
	shAiHTML:      "<p><strong>AI 画盘与人机协同</strong></p><p>一句话生图 · 砸光学球反向遥控 Agent</p>",
	shAiTitle:     "AI 画盘与人机协同",
	shSyncHTML:    "<p><strong>多端实时同步 &amp; .md 镜像</strong></p><p>电脑 ↔ 手机实时同步 · 自动快照留底</p>",
	shSyncTitle:   "多端实时同步 & .md 镜像",
	shDeployHTML:  "<p><strong>Docker 30 秒自托管</strong></p><p>开源免费 · <a href=\"https://github.com/zongqir/deskflow\" target=\"_blank\" rel=\"noopener noreferrer\">github.com/zongqir/deskflow</a></p>",
	shDeployTitle: "Docker 30 秒自托管",
}

var starterCopyEN = starterCopy{
	boardName:     "Quick Start",
	frameTitle:    "Self-host · Unlock Full Edition",
	rootHTML:      "<p><strong>DeskFlow · Spatial Scratchpad</strong></p><p>Lay out the mess in your head, then ship</p>",
	rootTitle:     "DeskFlow · Spatial Scratchpad",
	keyHTML:       "<p>Press <code>Tab</code> to branch right</p>",
	keyTitle:      "Press Tab to branch right",
	key1HTML:      "<p>Press <code>Enter</code> for a sibling</p>",
	key1Title:     "Press Enter for a sibling",
	key2HTML:      "<p>Select cards to arrange or frame</p>",
	key2Title:     "Select cards to arrange or frame",
	orbHTML:       "<p>Drop bottom <strong>orbs</strong> onto cards</p>",
	orbTitle:      "Drop bottom orbs onto cards",
	orb1HTML:      "<p>Drag edges · <code>Ctrl+.</code> for flow</p>",
	orb1Title:     "Drag edges · Ctrl+. for flow",
	orbEdgeLabel:  "blocks",
	subHTML:       "<p>Press <code>Space</code> for sub-canvas</p>",
	subTitle:      "Press Space for sub-canvas",
	sub1HTML:      "<p>Keep deep details tucked inside</p>",
	sub1Title:     "Keep deep details tucked inside",
	sub2HTML:      "<p>Drag cards to breadcrumbs to lift up</p>",
	sub2Title:     "Drag cards to breadcrumbs to lift up",
	freeHTML:      "<p>Double-click anywhere—never locked to a tree</p>",
	freeTitle:     "Double-click anywhere—never locked to a tree",
	shAiHTML:      "<p><strong>AI Canvas &amp; Agent Sync</strong></p><p>Prompt to canvas · steer agents with orbs</p>",
	shAiTitle:     "AI Canvas & Agent Sync",
	shSyncHTML:    "<p><strong>Live Sync &amp; .md Mirror</strong></p><p>Desktop ↔ mobile live sync · auto snapshots</p>",
	shSyncTitle:   "Live Sync & .md Mirror",
	shDeployHTML:  "<p><strong>30-sec Docker Self-host</strong></p><p>Open source · <a href=\"https://github.com/zongqir/deskflow\" target=\"_blank\" rel=\"noopener noreferrer\">github.com/zongqir/deskflow</a></p>",
	shDeployTitle: "30-sec Docker Self-host",
}

// CreateStarterBoard creates the default English first-run onboarding canvas matching shared/starterBoard.ts.
func CreateStarterBoard(id string) model.Board {
	return CreateStarterBoardForLocale(id, "en")
}

// CreateStarterBoardForLocale creates the first-run onboarding canvas matching shared/starterBoard.ts for the given locale.
func CreateStarterBoardForLocale(id, locale string) model.Board {
	return CreateStarterBoardAt(id, locale, time.Now())
}

// CreateStarterBoardAt creates the first-run onboarding canvas deterministically for a given timestamp.
func CreateStarterBoardAt(id, locale string, now time.Time) model.Board {
	c := starterCopyEN
	if isZhLocale(locale) {
		c = starterCopyZH
	}
	nowISO := now.UTC().Format(time.RFC3339Nano)
	return model.Board{
		ID:            id,
		Name:          c.boardName,
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: 2,
		Root: model.CanvasLayer{
			Viewport: &model.ViewportState{X: 0, Y: 0, Scale: 1},
			Frames: []model.StageFrame{
				{
					ID:    "f-selfhost",
					Title: c.frameTitle,
					Tint:  "none",
					X:     475,
					Y:     -210,
					W:     310,
					H:     416,
				},
			},
			Nodes: []model.CardNode{
				{
					ID:       "n-root",
					HTML:     c.rootHTML,
					Title:    c.rootTitle,
					X:        -510,
					Y:        -16,
					Weight:   1,
					Flow:     "active",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key",
					HTML:     c.keyHTML,
					Title:    c.keyTitle,
					X:        -145,
					Y:        -158,
					Weight:   0,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key-1",
					HTML:     c.key1HTML,
					Title:    c.key1Title,
					X:        170,
					Y:        -206,
					Weight:   0,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key-2",
					HTML:     c.key2HTML,
					Title:    c.key2Title,
					X:        170,
					Y:        -116,
					Weight:   0,
					Flow:     "none",
					Done:     true,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-orb",
					HTML:     c.orbHTML,
					Title:    c.orbTitle,
					X:        -145,
					Y:        -14,
					Weight:   0,
					Flow:     "fuzzy",
					Done:     false,
					Deadline: addDaysISO(now, 1),
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-orb-1",
					HTML:     c.orb1HTML,
					Title:    c.orb1Title,
					X:        170,
					Y:        -4,
					Weight:   0,
					Flow:     "waiting",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:     "n-sub",
					HTML:   c.subHTML,
					Title:  c.subTitle,
					X:      -145,
					Y:      132,
					Weight: 0,
					Flow:   "none",
					Done:   false,
					Children: model.CanvasLayer{
						Nodes: []model.CardNode{
							{
								ID:       "n-sub-1",
								HTML:     c.sub1HTML,
								Title:    c.sub1Title,
								X:        -195,
								Y:        -10,
								Weight:   0,
								Flow:     "none",
								Done:     true,
								Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
							},
							{
								ID:       "n-sub-2",
								HTML:     c.sub2HTML,
								Title:    c.sub2Title,
								X:        155,
								Y:        -10,
								Weight:   1,
								Flow:     "fuzzy",
								Done:     false,
								Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
							},
						},
						Edges: []model.EdgeItem{{ID: "e-sub-1", From: "n-sub-1", To: "n-sub-2"}},
					},
				},
				{
					ID:       "n-free",
					HTML:     c.freeHTML,
					Title:    c.freeTitle,
					X:        -510,
					Y:        142,
					Weight:   -1,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-sh-ai",
					HTML:     c.shAiHTML,
					Title:    c.shAiTitle,
					X:        497,
					Y:        -152,
					W:        float64Ptr(266),
					Weight:   0,
					Flow:     "active",
					Done:     false,
					FrameID:  "f-selfhost",
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-sh-sync",
					HTML:     c.shSyncHTML,
					Title:    c.shSyncTitle,
					X:        497,
					Y:        -26,
					W:        float64Ptr(266),
					Weight:   0,
					Flow:     "none",
					Done:     false,
					FrameID:  "f-selfhost",
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-sh-deploy",
					HTML:     c.shDeployHTML,
					Title:    c.shDeployTitle,
					X:        497,
					Y:        100,
					W:        float64Ptr(266),
					Weight:   0,
					Flow:     "none",
					Done:     false,
					FrameID:  "f-selfhost",
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
			},
			Edges: []model.EdgeItem{
				{ID: "e-root-key", From: "n-root", To: "n-key"},
				{ID: "e-root-orb", From: "n-root", To: "n-orb"},
				{ID: "e-root-sub", From: "n-root", To: "n-sub"},
				{ID: "e-key-1", From: "n-key", To: "n-key-1"},
				{ID: "e-key-2", From: "n-key", To: "n-key-2"},
				{ID: "e-orb-1", From: "n-orb", To: "n-orb-1", Label: c.orbEdgeLabel},
			},
		},
	}
}
