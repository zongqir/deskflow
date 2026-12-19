package httpapi

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
)

const (
	localeEn   = "en"
	localeZhCN = "zh-CN"
)

func parseLocaleTag(raw string) string {
	norm := strings.ToLower(strings.TrimSpace(raw))
	if norm == "" {
		return ""
	}
	if norm == "zh" || strings.HasPrefix(norm, "zh-") || strings.HasPrefix(norm, "zh_") {
		return localeZhCN
	}
	if norm == "en" || strings.HasPrefix(norm, "en-") || strings.HasPrefix(norm, "en_") {
		return localeEn
	}
	return ""
}

// requestLocale resolves the caller's preferred UI locale ("en" or "zh-CN") from
// X-DeskFlow-Locale first, then Accept-Language q-weighted tags, defaulting to "en".
func requestLocale(r *http.Request) string {
	if r == nil {
		return localeEn
	}
	if explicit := parseLocaleTag(r.Header.Get("X-DeskFlow-Locale")); explicit != "" {
		return explicit
	}
	accept := strings.TrimSpace(r.Header.Get("Accept-Language"))
	if accept == "" {
		return localeEn
	}
	bestLocale := ""
	bestQ := 0.0
	for _, part := range strings.Split(accept, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		segs := strings.Split(part, ";")
		loc := parseLocaleTag(segs[0])
		if loc == "" {
			continue
		}
		q := 1.0
		invalidQ := false
		for _, param := range segs[1:] {
			param = strings.TrimSpace(param)
			if strings.HasPrefix(strings.ToLower(param), "q=") {
				parsed, err := strconv.ParseFloat(strings.TrimSpace(param[2:]), 64)
				if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
					invalidQ = true
					break
				}
				q = parsed
			}
		}
		if invalidQ || q <= 0 {
			continue
		}
		if q > bestQ {
			bestQ = q
			bestLocale = loc
		}
	}
	if bestLocale != "" {
		return bestLocale
	}
	return localeEn
}

func isZhRequest(r *http.Request) bool {
	return requestLocale(r) == localeZhCN
}

func localizedMsg(r *http.Request, en, zh string) string {
	if isZhRequest(r) {
		return zh
	}
	return en
}

var zhToEnStorageMsg = map[string]string{
	"ZIP 解压总大小超过安全限制 (32MB)":          "Extracted ZIP size exceeds the 32MB safety limit",
	"无法读取 ZIP 内部条目":                   "Unable to read ZIP entry",
	"读取 ZIP 条目失败":                     "Failed to read ZIP entry",
	"ZIP 内部文件解压体积超过安全限制":              "Extracted file inside ZIP exceeds safety limit",
	"ZIP 备份文件为空":                      "ZIP backup file is empty",
	"无效的 ZIP 备份文件":                    "Invalid ZIP backup file",
	"ZIP 条目数量超出安全限制":                  "ZIP entry count exceeds safety limit",
	"ZIP 包含非法路径条目":                    "ZIP contains invalid path entry",
	"单次 ZIP 恢复盘面数量超过上限 (150)":         "ZIP import exceeds maximum of 150 boards",
	"ZIP 中未找到可导入的盘面 (boards/*.json)":  "No importable boards found in ZIP (boards/*.json)",
	"原文内容不能为空":                        "Source content cannot be empty",
	"原文内容过长":                          "Source content is too long",
	"密钥备注最长 32 个字符":                   "Token label cannot exceed 32 characters",
	"密钥备注包含非法字符":                      "Token label contains invalid characters",
	"目标盘面不能与当前盘面相同":                   "Target board must be different from the current board",
	"请选择 1~200 张要移动的卡片":               "Select 1 to 200 cards to move",
	"未指定有效卡片":                         "No valid cards specified",
	"源盘面不存在":                          "Source board not found",
	"目标盘面不存在":                         "Target board not found",
	"源子画布路径不存在":                       "Source sub-canvas path not found",
	"未在当前层找到选中的卡片":                    "Selected cards were not found in the current layer",
}

func localizeStorageMsg(r *http.Request, msg string) string {
	if isZhRequest(r) {
		switch msg {
		case "Board not found":
			return "盘面不存在"
		case "Invalid board id":
			return "盘面 ID 格式非法"
		}
		return msg
	}
	if mapped, ok := zhToEnStorageMsg[msg]; ok {
		return mapped
	}
	if strings.HasPrefix(msg, "盘面 JSON 解析失败: ") {
		return "Failed to parse board JSON: " + strings.TrimPrefix(msg, "盘面 JSON 解析失败: ")
	}
	if strings.HasPrefix(msg, "盘面结构非法: ") {
		return "Invalid board structure: " + strings.TrimPrefix(msg, "盘面结构非法: ")
	}
	if strings.HasPrefix(msg, "盘面 schemaVersion 非法: ") {
		return "Invalid board schemaVersion: " + strings.TrimPrefix(msg, "盘面 schemaVersion 非法: ")
	}
	if strings.Contains(msg, "每个空间最多同时启用") {
		return "Maximum active API tokens reached for this workspace—revoke an old token first"
	}
	return msg
}

func localizeAIError(r *http.Request, err error) string {
	switch {
	case errors.Is(err, aiplan.ErrAINotEnabled):
		return localizedMsg(r, "AI canvas generation is not enabled", "AI 生图功能尚未启用")
	case errors.Is(err, aiplan.ErrAIUserForbidden):
		return localizedMsg(r, "AI canvas generation is not enabled for this account", "当前账号未开通 AI 生图权限")
	case errors.Is(err, aiplan.ErrJobAlreadyRunning):
		return localizedMsg(r, "An AI generation task is already running—please wait", "已有正在生成的任务，请稍候完成后再试")
	case errors.Is(err, aiplan.ErrDailyQuotaExceeded):
		return localizedMsg(r, "Daily AI generation quota reached—resets tomorrow", "今日 AI 生成次数已达上限，明天会自动重置")
	case errors.Is(err, aiplan.ErrInvalidJobInput):
		msg := err.Error()
		if !isZhRequest(r) {
			if idx := strings.Index(msg, ": "); idx >= 0 {
				return "Invalid request: " + msg[idx+2:]
			}
			return "Invalid request parameters"
		}
		return msg
	default:
		return localizedMsg(r, "Failed to start AI generation job", "启动 AI 生图任务失败")
	}
}
