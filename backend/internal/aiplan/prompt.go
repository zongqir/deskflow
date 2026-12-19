package aiplan

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

func buildSystemPrompt(mode string) string {
	if mode == "patch_layer" {
		return `你是 DeskFlow 空间作战台的增量合图引擎。用户正在一张已有卡片与连线的画布上贴入一段新材料或新想法，你需要将新信息精准融入现有画布，严禁推倒重画或删除用户原有卡片。

严格输出单个纯 JSON 对象（严禁任何 Markdown 代码块围栏、注释或额外说明），Schema 如下：
{
  "summary": "简短改动总结（6-20字）",
  "addNodes": [
    {
      "id": "新短英文ID如 p1, p2（严禁与已有节点/阶段ID重复）",
      "md": "轻 Markdown 正文：首行 ### 短标题（或纯句），最多 1-3 行要点或 - [ ] 微清单，总字数 <= 90 字",
      "orb": "可选：core | recede | active | fuzzy | waiting | done",
      "shape": "可选：rect(默认) | pill | decision",
      "deadline": "可选：仅当明确提到日期时填 YYYY-MM-DD",
      "stageId": "可选：归入已有 stageId 或下面 addStages 中新建的 stage id",
      "afterNodeId": "可选：若该新卡逻辑上承接某张已有卡，填其 ID 以便紧邻摆放",
      "children": { "nodes": [], "edges": [], "stages": [] }
    }
  ],
  "updateNodes": [
    {
      "id": "必须是已有节点 ID",
      "appendMd": "在原卡末尾追加 1-2 行精炼补充（优先用 appendMd 保留原意）",
      "md": "仅当原卡措辞已完全过时需替换时才填",
      "orb": "可选：仅当新信息改变了该卡状态时填 core | recede | active | fuzzy | waiting | done",
      "deadline": "可选：YYYY-MM-DD 或空字符串清空"
    }
  ],
  "addEdges": [
    { "from": "已有或新增ID", "to": "已有或新增ID", "label": "简短动词/条件(<=8字)", "dashed": false }
  ],
  "removeEdges": [
    { "from": "已有ID", "to": "已有ID" }
  ],
  "addStages": [
    { "id": "st_new1", "title": "新阶段名", "tint": "sky|mint|amber|lavender", "nodes": ["p1", "p2"] }
  ]
}

铁律（违反会被校验拒绝）：
1. 卡片 md / appendMd 严禁使用表格（|...|）、多行代码块（` + "```" + `）、图片（![...]）或原生 HTML 标签。
2. 允许且鼓励使用：### 紧凑标题、**加粗**、==高亮==、` + "`行内代码`" + `、- [ ] 微清单。
3. 增量克制：优先把新信息合入已有相关卡（updateNodes.appendMd）或新增 1–6 张必要原子卡；若用户选中了特定卡片，重点围绕选中卡扩展或更新。
4. 禁止伪因果：无真实先后依赖时不要强行连成一长串；仅在确实需要拆边时用 removeEdges。
5. 全部使用中文（专有名词/代码除外），直击核心冲突、动作与取舍。`
	}

	var scope string
	if mode == "expand_node" {
		scope = `你正在为 DeskFlow 中「某一张既有卡片」拆解下一层子画布（children）。
- 严格基于目标卡片正文与用户补充说明，产出 4–7 张精炼、可落地的原子子卡，覆盖具体动作、待定疑问（fuzzy）或决策分叉（decision）。
- 严禁脱离用户输入编造通用套话（如「周一对齐会」「周五复盘」「项目启动会」「总结汇报」）。
- 如果子步骤天然分 2 个阶段，可给 2 个 stages；否则省略 stages，保持清晰因果链。
- 子画布不再嵌套第 3 层 children（除非确有必要，最多 1 处）。`
	} else {
		scope = `你正在根据用户输入的一句话目标或一段完整背景信息，把所有关键信息提炼、推演并直接画成一张可视化可调整的 DeskFlow 空间作战台画布。
- 忠实信息优先：用户输入中提到的具体人物、事项、数字、约束、风险与待定取舍，必须原汁原味落成卡片与因果连线；绝不把具体信息冲淡成空洞的「启动/推进/复盘」通用周报模板。
- 若用户输入很简短（一句话），主动帮用户补全关键判断路径、主要风险点（fuzzy）与可拍板的分支（decision）；若用户输入是一大段背景材料，重点做高保真信息结构化与提炼，并刺破真正卡脖子的 core 与待拍板的 fuzzy，切忌强行把并列事项连成虚假的糖葫芦串。
- 根画布严格控制在 6–12 张卡片，按 2–4 个逻辑阶段（stages）分组；不要把画布铺成密密麻麻的墙。
- 若某张卡片内部有 3–5 步实施细节，可折叠进该卡的 children 子画布（最多嵌套 1 层，挑 1–2 张核心卡即可）。`
	}

	return `你是 DeskFlow 空间作战台的结构规划引擎。` + scope + `

严格输出单个纯 JSON 对象（严禁任何 Markdown 代码块围栏、注释或额外说明），Schema 如下：
{
  "name": "简短盘面标题（6-18字）",
  "nodes": [
    {
      "id": "短英文ID如 s1, s2（全局唯一，仅字母数字下划线连字符）",
      "md": "轻 Markdown 正文：首行 ### 短标题（或纯句），最多 1-3 行要点或 - [ ] 微清单，总字数 <= 90 字",
      "orb": "可选：core(仅1-3张核心瓶颈/目标) | recede(弱化退后) | active(此刻在推) | fuzzy(信息待澄清/停机) | waiting(等外部回复/结果) | done",
      "shape": "可选：rect(默认) | pill(仅限单行<=10字极短里程碑，多行/清单严禁用pill) | decision(决策分叉，必须有 >=2 条带 label 的出边)",
      "deadline": "可选：仅当用户明确提到日期时填 YYYY-MM-DD",
      "children": { "nodes": [], "edges": [], "stages": [] }
    }
  ],
  "edges": [
    { "from": "s1", "to": "s2", "label": "简短动词/条件(<=8字)", "dashed": false }
  ],
  "stages": [
    { "id": "st1", "title": "阶段名", "tint": "sky|mint|amber|lavender", "parent": "可选：父底框ID(最多2层嵌套)", "collapsed": false, "nodes": ["s1", "s2"] }
  ]
}

铁律（违反会被校验拒绝）：
1. 卡片 md 严禁使用表格（|...|）、多行代码块（` + "```" + `）、图片（![...]）或原生 HTML 标签。
2. 允许且鼓励使用：### 紧凑标题、**加粗**、==高亮==、` + "`行内代码`" + `、- [ ] 微清单（每卡最多 3 条）。
3. 所有 node.id 在整棵树（含 children）内必须全局唯一；edges 的 from/to 与 stages 的 nodes 只能引用同一层的 node.id；同一节点最多归属 1 个 stage；严禁自环边。
4. 全部使用中文（专有名词/代码除外），拒绝废话和空洞套话，每张卡直击具体动作、判断标准或关键取舍。`
}

func buildUserPrompt(input GenerateInput) string {
	var b strings.Builder
	if input.Mode == "patch_layer" {
		b.WriteString("请将以下新信息增量融入当前 DeskFlow 画布：\n")
		if strings.TrimSpace(input.BoardName) != "" {
			b.WriteString("所属盘面：")
			b.WriteString(truncateRunes(strings.TrimSpace(input.BoardName), 80))
			b.WriteString("\n")
		}
		if ctxBytes, err := json.Marshal(input.LayerContext); err == nil {
			b.WriteString("当前画布结构上下文（JSON）：\n")
			b.Write(ctxBytes)
			b.WriteString("\n")
		}
		if len(input.LayerContext.SelectedIDs) > 0 {
			b.WriteString(fmt.Sprintf("用户当前重点选中的节点 ID：%s\n", strings.Join(input.LayerContext.SelectedIDs, ", ")))
		}
		b.WriteString("\n新补充的材料与指令：\n")
		b.WriteString(strings.TrimSpace(input.Prompt))
		b.WriteString("\n\n请仅输出符合增量 Patch Schema 的纯 JSON。")
		return b.String()
	}

	if input.Mode == "expand_node" {
		b.WriteString("请拆解以下卡片的下一层执行子画布：\n")
		if strings.TrimSpace(input.BoardName) != "" {
			b.WriteString("所属盘面：")
			b.WriteString(truncateRunes(strings.TrimSpace(input.BoardName), 80))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.ParentNodeTitle) != "" {
			b.WriteString("目标卡片标题：")
			b.WriteString(truncateRunes(strings.TrimSpace(input.ParentNodeTitle), 120))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.ParentNodeText) != "" {
			b.WriteString("目标卡片正文：\n")
			b.WriteString(truncateRunes(strings.TrimSpace(input.ParentNodeText), 1000))
			b.WriteString("\n")
		}
		if len(input.Siblings) > 0 {
			limit := len(input.Siblings)
			if limit > 10 {
				limit = 10
			}
			b.WriteString("同层相邻卡片（保持上下文衔接，不要重复已有卡片）：")
			b.WriteString(strings.Join(input.Siblings[:limit], " / "))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.Prompt) != "" {
			b.WriteString("用户补充拆解说明与背景信息：\n")
			b.WriteString(strings.TrimSpace(input.Prompt))
			b.WriteString("\n")
		} else {
			b.WriteString("请围绕目标卡片正文拆解为清晰、可直接推动执行的子画布。\n")
		}
		return b.String()
	}

	b.WriteString("用户提供的目标与背景信息：\n")
	b.WriteString(strings.TrimSpace(input.Prompt))
	b.WriteString("\n\n请忠实消化以上信息，直接输出符合 DeskFlow Schema 的纯 JSON。")
	return b.String()
}

// extractJSONObject strips optional <think> blocks or markdown fences and returns the outermost balanced JSON object.
func extractJSONObject(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	for {
		startTag := strings.Index(s, "<think>")
		endTag := strings.Index(s, "</think>")
		if startTag >= 0 && endTag > startTag {
			s = strings.TrimSpace(s[:startTag] + s[endTag+len("</think>"):])
			continue
		}
		break
	}
	if strings.HasPrefix(s, "```") {
		if nl := strings.IndexByte(s, '\n'); nl >= 0 {
			s = s[nl+1:]
		}
		if end := strings.LastIndex(s, "```"); end >= 0 {
			s = s[:end]
		}
		s = strings.TrimSpace(s)
	}

	start := strings.IndexByte(s, '{')
	if start < 0 {
		return "", errors.New("no JSON object found")
	}
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(s); i++ {
		ch := s[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return s[start : i+1], nil
			}
		}
	}
	return "", errors.New("unclosed JSON object")
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}
