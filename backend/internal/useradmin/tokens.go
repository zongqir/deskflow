package useradmin

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

type TokenSummary struct {
	ID     string `json:"id"`
	UserID string `json:"userId"`
	Label  string `json:"label"`
}

func ParseTokensFromEnvContent(content string) []auth.APIToken {
	raw, ok := ExtractEnvValue(content, "AUTH_API_TOKENS")
	if !ok || raw == "" {
		return nil
	}
	return auth.ParseAPITokens(raw)
}

func ListEnvTokens(envPath string) ([]TokenSummary, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return nil, err
	}
	tokens := ParseTokensFromEnvContent(content)
	out := make([]TokenSummary, 0, len(tokens))
	for _, t := range tokens {
		out = append(out, TokenSummary{ID: t.ID, UserID: t.UserID, Label: t.Label})
	}
	return out, nil
}

// AddEnvToken creates a user-bound Bearer token and persists ONLY its SHA-256 digest in the 0600 env file.
func AddEnvToken(envPath, rawUserID, rawLabel string) (TokenSummary, string, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	userID, err := ValidateUsername(rawUserID)
	if err != nil {
		return TokenSummary{}, "", err
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return TokenSummary{}, "", err
	}
	users := ParseUsersFromEnvContent(content)
	userExists := false
	for _, u := range users {
		if u.ID == userID {
			userExists = true
			break
		}
	}
	if !userExists {
		return TokenSummary{}, "", newAdminErr(fmt.Sprintf("账号 %q 不存在，请先使用 desk-flow user add 创建", userID))
	}

	tokID, rawToken, hash, err := auth.GenerateAPIToken()
	if err != nil {
		return TokenSummary{}, "", err
	}
	label, err := ValidateLabel(rawLabel, "cli")
	if err != nil {
		return TokenSummary{}, "", err
	}

	tokens := ParseTokensFromEnvContent(content)
	tokens = append(tokens, auth.APIToken{
		ID:     tokID,
		UserID: userID,
		Label:  label,
		Hash:   hash,
	})
	next := UpsertEnvKey(content, "AUTH_API_TOKENS", auth.SerializeAPITokens(tokens))
	if err := WriteEnvFileAtomic(envPath, next); err != nil {
		return TokenSummary{}, "", err
	}
	return TokenSummary{ID: tokID, UserID: userID, Label: label}, rawToken, nil
}

// RevokeEnvToken deletes a token by ID from the 0600 env file.
func RevokeEnvToken(envPath, rawTokenID string) (TokenSummary, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	tokID := strings.ToLower(strings.TrimSpace(rawTokenID))
	if !auth.TokenIDRe.MatchString(tokID) {
		return TokenSummary{}, newAdminErr("Token ID 格式不合法")
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return TokenSummary{}, err
	}
	tokens := ParseTokensFromEnvContent(content)
	var removed *TokenSummary
	remaining := make([]auth.APIToken, 0, len(tokens))
	for _, t := range tokens {
		if t.ID == tokID {
			removed = &TokenSummary{ID: t.ID, UserID: t.UserID, Label: t.Label}
			continue
		}
		remaining = append(remaining, t)
	}
	if removed == nil {
		return TokenSummary{}, newAdminErr(fmt.Sprintf("未找到 Token %q", tokID))
	}
	next := UpsertEnvKey(content, "AUTH_API_TOKENS", auth.SerializeAPITokens(remaining))
	if err := WriteEnvFileAtomic(envPath, next); err != nil {
		return TokenSummary{}, err
	}
	return *removed, nil
}

// RunTokenCLI executes `desk-flow token <list|add|revoke> [flags...]`.
func RunTokenCLI(args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(os.Stderr, "用法: desk-flow token <list|add|revoke> [--user <账号>] [--label <备注>] [--env <路径>] [--json] [--no-restart]")
		return 1
	}

	sub := args[0]
	envPath := ResolveDefaultEnvPath()
	userID := ""
	label := ""
	jsonOut := false
	noRestart := false
	var positional []string

	for i := 1; i < len(args); i++ {
		arg := args[i]
		switch arg {
		case "--env":
			if i+1 < len(args) {
				i++
				envPath = args[i]
			}
		case "--user", "-u":
			if i+1 < len(args) {
				i++
				userID = args[i]
			}
		case "--label", "-l":
			if i+1 < len(args) {
				i++
				label = args[i]
			}
		case "--json":
			jsonOut = true
		case "--no-restart":
			noRestart = true
		default:
			positional = append(positional, arg)
		}
	}

	switch sub {
	case "list":
		tokens, err := ListEnvTokens(envPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		if jsonOut {
			b, _ := json.MarshalIndent(tokens, "", "  ")
			fmt.Println(string(b))
			return 0
		}
		if len(tokens) == 0 {
			fmt.Println("当前未配置任何 API Token。")
			return 0
		}
		fmt.Printf("已配置 %d 个 API Token（%s）：\n", len(tokens), envPath)
		for _, t := range tokens {
			fmt.Printf("  - %-14s user=%-14s (%s)\n", t.ID, t.UserID, t.Label)
		}
		return 0

	case "add":
		if userID == "" && len(positional) > 0 {
			userID = positional[0]
		}
		if userID == "" {
			fmt.Fprintln(os.Stderr, "错误：请通过 --user <账号> 指定绑定的用户")
			return 1
		}
		summary, rawToken, err := AddEnvToken(envPath, userID, label)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		if jsonOut {
			b, _ := json.MarshalIndent(map[string]any{
				"id":     summary.ID,
				"userId": summary.UserID,
				"label":  summary.Label,
				"token":  rawToken,
			}, "", "  ")
			fmt.Println(string(b))
		} else {
			fmt.Printf("已创建 Token %s（绑定账号：%s，备注：%s）。\n", summary.ID, summary.UserID, summary.Label)
			fmt.Printf("明文 Token（仅此一次显示，请妥善写入 0600 配置文件）：\n%s\n", rawToken)
		}
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "revoke":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "错误：用法 desk-flow token revoke <tokenId>")
			return 1
		}
		removed, err := RevokeEnvToken(envPath, positional[0])
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		if jsonOut {
			b, _ := json.MarshalIndent(removed, "", "  ")
			fmt.Println(string(b))
		} else {
			fmt.Printf("已吊销 Token %s（原绑定账号：%s）。\n", removed.ID, removed.UserID)
		}
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	default:
		fmt.Fprintf(os.Stderr, "错误：未知子命令 %q\n", sub)
		return 1
	}
}
