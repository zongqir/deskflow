package storage

import (
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func addDaysISO(now time.Time, days int) string {
	return now.AddDate(0, 0, days).Format("2006-01-02")
}

// CreateStarterBoard creates the first-run onboarding canvas matching shared/starterBoard.ts.
func CreateStarterBoard(id string) model.Board {
	now := time.Now()
	nowISO := now.UTC().Format(time.RFC3339Nano)
	return model.Board{
		ID:            id,
		Name:          "上手试试看",
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: 2,
		Root: model.CanvasLayer{
			Viewport: &model.ViewportState{X: 0, Y: 0, Scale: 1},
			Nodes: []model.CardNode{
				{
					ID:       "n-root",
					HTML:     "<p><strong>把脑子里的乱麻铺出来</strong></p>",
					Title:    "把脑子里的乱麻铺出来",
					X:        -360,
					Y:        10,
					Weight:   1,
					Flow:     "active",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key",
					HTML:     "<p>选中按 <code>Tab</code> 往右长枝</p>",
					Title:    "选中按 Tab 往右长枝",
					X:        -30,
					Y:        -130,
					Weight:   0,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key-1",
					HTML:     "<p>按 <code>Enter</code> 长出同级兄弟</p>",
					Title:    "按 Enter 长出同级兄弟",
					X:        300,
					Y:        -175,
					Weight:   0,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-key-2",
					HTML:     "<p>双击空白起新思路</p>",
					Title:    "双击空白起新思路",
					X:        300,
					Y:        -85,
					Weight:   0,
					Flow:     "none",
					Done:     true,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-orb",
					HTML:     "<p>拖底部<strong>光学球</strong>砸这张卡</p>",
					Title:    "拖底部光学球砸这张卡",
					X:        -30,
					Y:        0,
					Weight:   0,
					Flow:     "fuzzy",
					Done:     false,
					Deadline: addDaysISO(now, 1),
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:       "n-orb-1",
					HTML:     "<p>拖卡片四边自由连线</p>",
					Title:    "拖卡片四边自由连线",
					X:        300,
					Y:        10,
					Weight:   0,
					Flow:     "waiting",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
				{
					ID:     "n-sub",
					HTML:   "<p>按 <code>Space</code> 钻进子画布</p>",
					Title:  "按 Space 钻进子画布",
					X:      -30,
					Y:      150,
					Weight: 0,
					Flow:   "none",
					Done:   false,
					Children: model.CanvasLayer{
						Nodes: []model.CardNode{
							{
								ID:       "n-sub-1",
								HTML:     "<p>长细节沉到下层，外层保持干净</p>",
								Title:    "长细节沉到下层，外层保持干净",
								X:        -180,
								Y:        -10,
								Weight:   0,
								Flow:     "none",
								Done:     true,
								Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
							},
							{
								ID:       "n-sub-2",
								HTML:     "<p>子卡可拖回顶部面包屑提层</p>",
								Title:    "子卡可拖回顶部面包屑提层",
								X:        150,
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
					HTML:     "<p>自由摆位，不锁死树形</p>",
					Title:    "自由摆位，不锁死树形",
					X:        -360,
					Y:        150,
					Weight:   -1,
					Flow:     "none",
					Done:     false,
					Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
				},
			},
			Edges: []model.EdgeItem{
				{ID: "e-root-key", From: "n-root", To: "n-key"},
				{ID: "e-root-orb", From: "n-root", To: "n-orb"},
				{ID: "e-root-sub", From: "n-root", To: "n-sub"},
				{ID: "e-key-1", From: "n-key", To: "n-key-1"},
				{ID: "e-key-2", From: "n-key", To: "n-key-2"},
				{ID: "e-orb-1", From: "n-orb", To: "n-orb-1", Label: "卡点"},
			},
		},
	}
}
