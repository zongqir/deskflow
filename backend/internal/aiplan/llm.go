package aiplan

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

const (
	DefaultAIModel      = "gemini-3-flash-preview"
	DefaultAITimeout    = 120 * time.Second
	DefaultMaxRetries   = 2
	defaultRetryDelay   = 800 * time.Millisecond
	maxRetryDelay       = 10 * time.Second
	maxLLMResponseBytes = 2 * 1024 * 1024
)

type LLMConfig struct {
	APIBase         string
	APIKey          string
	Model           string
	FallbackAPIBase string
	FallbackAPIKey  string
	FallbackModel   string
	ProxyURL        string
	Timeout         time.Duration
	MaxRetries      int
	RetryBaseDelay  time.Duration
	HTTPClient      *http.Client
}

type llmEndpoint struct {
	apiBase string
	apiKey  string
	model   string
}

func (c LLMConfig) Enabled() bool {
	return strings.TrimSpace(c.APIBase) != "" && strings.TrimSpace(c.APIKey) != ""
}

func (c LLMConfig) normalized() LLMConfig {
	out := c
	out.APIBase = strings.TrimRight(strings.TrimSpace(out.APIBase), "/")
	out.APIKey = strings.TrimSpace(out.APIKey)
	out.Model = strings.TrimSpace(out.Model)
	if out.Model == "" {
		out.Model = DefaultAIModel
	}
	out.FallbackAPIBase = strings.TrimRight(strings.TrimSpace(out.FallbackAPIBase), "/")
	out.FallbackAPIKey = strings.TrimSpace(out.FallbackAPIKey)
	out.FallbackModel = strings.TrimSpace(out.FallbackModel)
	out.ProxyURL = strings.TrimSpace(out.ProxyURL)
	if out.Timeout <= 0 {
		out.Timeout = DefaultAITimeout
	}
	if out.MaxRetries <= 0 {
		out.MaxRetries = DefaultMaxRetries
	}
	if out.RetryBaseDelay <= 0 {
		out.RetryBaseDelay = defaultRetryDelay
	}
	return out
}

func (c LLMConfig) endpoints() []llmEndpoint {
	list := []llmEndpoint{{
		apiBase: c.APIBase,
		apiKey:  c.APIKey,
		model:   c.Model,
	}}
	if c.FallbackModel != "" {
		fbBase := c.FallbackAPIBase
		if fbBase == "" {
			fbBase = c.APIBase
		}
		fbKey := c.FallbackAPIKey
		if fbKey == "" {
			fbKey = c.APIKey
		}
		if fbBase != "" && fbKey != "" && (fbBase != c.APIBase || c.FallbackModel != c.Model) {
			list = append(list, llmEndpoint{
				apiBase: fbBase,
				apiKey:  fbKey,
				model:   c.FallbackModel,
			})
		}
	}
	return list
}

type GenerateInput struct {
	Mode            string       `json:"mode"`
	Prompt          string       `json:"prompt"`
	BoardName       string       `json:"boardName,omitempty"`
	TargetBoardID   string       `json:"targetBoardId,omitempty"`
	TargetPath      []string     `json:"targetPath,omitempty"`
	ParentNodeTitle string       `json:"parentNodeTitle,omitempty"`
	ParentNodeText  string       `json:"parentNodeText,omitempty"`
	Siblings        []string     `json:"siblings,omitempty"`
	ExistingIDs     []string     `json:"existingIds,omitempty"`
	LayerContext    LayerContext `json:"layerContext,omitempty"`
	Locale          string       `json:"locale,omitempty"`
}

type GeneratedResult struct {
	Name         string              `json:"name"`
	Layer        model.CanvasLayer   `json:"layer"`
	StageMembers map[string][]string `json:"stageMembers,omitempty"`
	Patch        *PatchResult        `json:"patch,omitempty"`
	Model        string              `json:"model"`
	Warnings     []Issue             `json:"warnings,omitempty"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model              string            `json:"model"`
	Messages           []chatMessage     `json:"messages"`
	Temperature        float64           `json:"temperature"`
	ResponseFormat     map[string]string `json:"response_format,omitempty"`
	ReasoningEffort    string            `json:"reasoning_effort,omitempty"`
	ChatTemplateKwargs map[string]any    `json:"chat_template_kwargs,omitempty"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type LLMGenerator struct {
	cfg    LLMConfig
	client *http.Client
}

func makeProxyFunc(explicitProxy string) func(*http.Request) (*url.URL, error) {
	var parsedProxy *url.URL
	if explicitProxy != "" {
		if u, err := url.Parse(explicitProxy); err == nil && u.Scheme != "" && u.Host != "" {
			parsedProxy = u
		}
	}
	return func(req *http.Request) (*url.URL, error) {
		if req != nil && req.URL != nil {
			host := strings.ToLower(req.URL.Hostname())
			if host == "127.0.0.1" || host == "localhost" || host == "::1" {
				return nil, nil
			}
		}
		if parsedProxy != nil {
			return parsedProxy, nil
		}
		return http.ProxyFromEnvironment(req)
	}
}

func NewLLMGenerator(cfg LLMConfig) *LLMGenerator {
	norm := cfg.normalized()
	client := norm.HTTPClient
	if client == nil {
		baseTransport, ok := http.DefaultTransport.(*http.Transport)
		var tr *http.Transport
		if ok {
			tr = baseTransport.Clone()
		} else {
			tr = &http.Transport{}
		}
		tr.Proxy = makeProxyFunc(norm.ProxyURL)
		client = &http.Client{
			Transport: tr,
			Timeout:   norm.Timeout,
		}
	}
	return &LLMGenerator{cfg: norm, client: client}
}

func (g *LLMGenerator) Config() LLMConfig {
	return g.cfg
}

func (g *LLMGenerator) Generate(ctx context.Context, input GenerateInput) (*GeneratedResult, error) {
	if !g.cfg.Enabled() {
		return nil, errors.New(aiMsg(input.Locale, "AI canvas service is not configured", "AI 生图服务尚未配置"))
	}
	eps := g.cfg.endpoints()

	var lastErr error
	for idx, ep := range eps {
		res, retryableFailover, err := g.generateWithEndpoint(ctx, ep, input)
		if err == nil {
			return res, nil
		}
		lastErr = err
		if !retryableFailover || idx == len(eps)-1 || ctx.Err() != nil {
			break
		}
	}
	return nil, lastErr
}

func (g *LLMGenerator) generateWithEndpoint(ctx context.Context, ep llmEndpoint, input GenerateInput) (*GeneratedResult, bool, error) {
	messages := []chatMessage{
		{Role: "system", Content: buildSystemPrompt(input.Mode)},
		{Role: "user", Content: buildUserPrompt(input)},
	}

	attempts := g.cfg.MaxRetries + 1
	var lastValErr error
	needsReasoning := (input.Mode == "board" || input.Mode == "patch_layer") && len([]rune(strings.TrimSpace(input.Prompt))) >= 180

	loc := input.Locale
	for attempt := 0; attempt < attempts; attempt++ {
		if attempt == 0 {
			emitStage(ctx, "generating")
		} else {
			emitStage(ctx, "retrying")
		}
		rawText, httpErr := g.callChatCompletion(ctx, ep, messages, needsReasoning, loc)
		if httpErr != nil {
			return nil, true, httpErr
		}
		emitStage(ctx, "compiling")
		jsonStr, extractErr := extractJSONObject(rawText)
		if extractErr != nil {
			lastValErr = extractErr
			if attempt < attempts-1 {
				messages = append(messages,
					chatMessage{Role: "assistant", Content: truncateRunes(rawText, 2400)},
					chatMessage{Role: "user", Content: fmt.Sprintf("Output did not contain a valid JSON object (%s). Return ONLY a single pure JSON object matching the schema with no commentary or markdown fences.", extractErr.Error())},
				)
				continue
			}
			return nil, true, errors.New(aiMsg(loc, "Could not parse model response", "模型返回格式无法解析"))
		}

		if input.Mode == "patch_layer" {
			var rawPatch RawLayerPatch
			if err := json.Unmarshal([]byte(jsonStr), &rawPatch); err != nil {
				lastValErr = err
				if attempt < attempts-1 {
					messages = append(messages,
						chatMessage{Role: "assistant", Content: truncateRunes(jsonStr, 2400)},
						chatMessage{Role: "user", Content: fmt.Sprintf("JSON syntax error: %s. Fix it and return ONLY the pure JSON object.", err.Error())},
					)
					continue
				}
				return nil, true, errors.New(aiMsg(loc, "Model returned invalid JSON", "模型返回 JSON 解析失败"))
			}
			existingSet := make(map[string]bool, len(input.ExistingIDs))
			for _, id := range input.ExistingIDs {
				existingSet[id] = true
			}
			compiledPatch, warns, err := ValidateAndCompilePatch(rawPatch, input.LayerContext, existingSet)
			if err != nil {
				lastValErr = err
				if attempt < attempts-1 {
					messages = append(messages,
						chatMessage{Role: "assistant", Content: truncateRunes(jsonStr, 2400)},
						chatMessage{Role: "user", Content: fmt.Sprintf("Incremental patch failed DeskFlow validation:\n%s\nFix all issues (updateNodes/removeEdges must reference existing node IDs; no tables/code blocks/images) and return ONLY the corrected pure JSON.", err.Error())},
					)
					continue
				}
				return nil, true, errors.New(aiMsg(loc, "Incremental patch failed validation: "+truncateRunes(err.Error(), 120), "增量生成未通过结构校验："+truncateRunes(err.Error(), 120)))
			}
			if strings.TrimSpace(rawPatch.Summary) == "" {
				compiledPatch.Summary = aiMsg(loc, fmt.Sprintf("Merged +%d cards", len(compiledPatch.AddNodes)), fmt.Sprintf("融入 +%d 卡", len(compiledPatch.AddNodes)))
			}
			return &GeneratedResult{
				Name:     strings.TrimSpace(input.BoardName),
				Patch:    compiledPatch,
				Model:    ep.model,
				Warnings: warns,
			}, false, nil
		}

		var plan Plan
		if err := json.Unmarshal([]byte(jsonStr), &plan); err != nil {
			lastValErr = err
			if attempt < attempts-1 {
				messages = append(messages,
					chatMessage{Role: "assistant", Content: truncateRunes(jsonStr, 2400)},
					chatMessage{Role: "user", Content: fmt.Sprintf("JSON syntax error: %s. Fix it and return ONLY the pure JSON object.", err.Error())},
				)
				continue
			}
			return nil, true, errors.New(aiMsg(loc, "Model returned invalid JSON", "模型返回 JSON 解析失败"))
		}

		if strings.TrimSpace(plan.Name) == "" {
			if input.Mode == "expand_node" && strings.TrimSpace(input.ParentNodeTitle) != "" {
				plan.Name = truncateRunes(strings.TrimSpace(input.ParentNodeTitle), 40)
			} else {
				plan.Name = truncateRunes(strings.TrimSpace(input.Prompt), 24)
			}
		}

		compiled, err := ValidateAndCompile(plan)
		if err != nil {
			lastValErr = err
			if attempt < attempts-1 {
				messages = append(messages,
					chatMessage{Role: "assistant", Content: truncateRunes(jsonStr, 2400)},
					chatMessage{Role: "user", Content: fmt.Sprintf("Your plan failed DeskFlow validation:\n%s\nFix all issues (globally unique IDs, no tables/code blocks/images, stage nodes & edges must exist in the same layer) and return ONLY the corrected pure JSON.", err.Error())},
				)
				continue
			}
			return nil, true, errors.New(aiMsg(loc, "Generated plan failed validation: "+truncateRunes(err.Error(), 120), "生成结果未通过结构校验："+truncateRunes(err.Error(), 120)))
		}

		if len(compiled.Root.Nodes) == 0 {
			lastValErr = errors.New("empty nodes")
			if attempt < attempts-1 {
				messages = append(messages,
					chatMessage{Role: "assistant", Content: truncateRunes(jsonStr, 2400)},
					chatMessage{Role: "user", Content: "nodes cannot be empty. Produce at least 3 substantive atomic cards and return ONLY pure JSON."},
				)
				continue
			}
			return nil, true, errors.New(aiMsg(loc, "Generated result was empty—add more detail and retry", "生成结果为空，请补充更具体的描述后重试"))
		}

		layer := compiled.Root
		stageMembers := compiled.StageMembers
		if len(input.ExistingIDs) > 0 {
			existing := make(map[string]bool, len(input.ExistingIDs))
			for _, id := range input.ExistingIDs {
				existing[id] = true
			}
			prefix := "sub"
			if input.Mode == "board" {
				prefix = "ai"
			}
			stageMembers = RemapLayerIDs(&layer, stageMembers, existing, prefix)
		}

		return &GeneratedResult{
			Name:         compiled.Name,
			Layer:        layer,
			StageMembers: stageMembers,
			Model:        ep.model,
			Warnings:     compiled.Warnings,
		}, false, nil
	}

	if lastValErr != nil {
		return nil, true, errors.New(aiMsg(loc, "AI validation failed: "+truncateRunes(lastValErr.Error(), 120), "AI 生成校验失败："+truncateRunes(lastValErr.Error(), 120)))
	}
	return nil, true, errors.New(aiMsg(loc, "AI generation failed", "AI 生成失败"))
}

func wantsChatTemplateNoThink(ep llmEndpoint) bool {
	base := strings.ToLower(ep.apiBase)
	if strings.Contains(base, "googleapis.com") || strings.Contains(base, "api.openai.com") {
		return false
	}
	m := strings.ToLower(ep.model)
	return strings.Contains(m, "nemotron") || strings.Contains(m, "qwen") || strings.Contains(m, "deepseek")
}

func parseRetryAfter(val string) time.Duration {
	if s := strings.TrimSpace(val); s != "" {
		if sec, err := strconv.Atoi(s); err == nil && sec > 0 {
			d := time.Duration(sec) * time.Second
			if d > maxRetryDelay {
				return maxRetryDelay
			}
			return d
		}
	}
	return 0
}

func (g *LLMGenerator) callChatCompletion(ctx context.Context, ep llmEndpoint, messages []chatMessage, needsReasoning bool, loc string) (string, error) {
	baseDelay := g.cfg.RetryBaseDelay
	for retry := 0; ; retry++ {
		content, statusCode, retryAfter, transient, err := g.doChatCompletion(ctx, ep, messages, true, needsReasoning, loc)
		if err != nil && statusCode == http.StatusBadRequest {
			// Clean single downgrade for gateways rejecting response_format or reasoning hints.
			content, _, retryAfter, transient, err = g.doChatCompletion(ctx, ep, messages, false, needsReasoning, loc)
		}
		if err == nil || !transient || retry >= 2 || ctx.Err() != nil {
			return content, err
		}
		delay := baseDelay << retry
		if retryAfter > delay {
			delay = retryAfter
		}
		if delay > maxRetryDelay {
			delay = maxRetryDelay
		}
		emitStage(ctx, "retrying")
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return "", errors.New(aiMsg(loc, "AI request timed out—please try again", "AI 思考超时，请稍后重试"))
			}
			return "", errors.New(aiMsg(loc, "Generation cancelled", "已取消生成"))
		case <-timer.C:
		}
	}
}

func (g *LLMGenerator) doChatCompletion(ctx context.Context, ep llmEndpoint, messages []chatMessage, useStructuredHints bool, needsReasoning bool, loc string) (string, int, time.Duration, bool, error) {
	endpoint := ep.apiBase + "/chat/completions"
	reqPayload := chatRequest{Model: ep.model, Messages: messages, Temperature: 0.35}
	if useStructuredHints {
		reqPayload.ResponseFormat = map[string]string{"type": "json_object"}
		if !needsReasoning {
			if wantsChatTemplateNoThink(ep) {
				reqPayload.ReasoningEffort = "none"
				reqPayload.ChatTemplateKwargs = map[string]any{"enable_thinking": false}
			} else if strings.Contains(strings.ToLower(ep.model), "gemini") {
				reqPayload.ReasoningEffort = "minimal"
			}
		} else if strings.Contains(strings.ToLower(ep.model), "gemini") {
			reqPayload.ReasoningEffort = "low"
		}
	}
	bodyBytes, err := json.Marshal(reqPayload)
	if err != nil {
		return "", 0, 0, false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return "", 0, 0, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+ep.apiKey)

	resp, err := g.client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", 0, 0, false, errors.New(aiMsg(loc, "AI request timed out—please try again", "AI 思考超时，请稍后重试"))
		}
		if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
			return "", 0, 0, false, errors.New(aiMsg(loc, "Generation cancelled", "已取消生成"))
		}
		return "", 0, 0, ctx.Err() == nil, errors.New(aiMsg(loc, "AI service temporarily unreachable", "AI 模型服务暂时不可达"))
	}
	defer resp.Body.Close()

	retryAfter := parseRetryAfter(resp.Header.Get("Retry-After"))
	isTransientHTTP := resp.StatusCode == http.StatusTooManyRequests ||
		resp.StatusCode == http.StatusInternalServerError ||
		resp.StatusCode == http.StatusBadGateway ||
		resp.StatusCode == http.StatusServiceUnavailable ||
		resp.StatusCode == http.StatusGatewayTimeout
	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, maxLLMResponseBytes))
	if err != nil {
		return "", resp.StatusCode, retryAfter, isTransientHTTP, errors.New(aiMsg(loc, "Failed to read model response", "读取模型响应失败"))
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return "", resp.StatusCode, retryAfter, true, errors.New(aiMsg(loc, "Upstream AI rate limited—please retry later", "上游模型限流，请稍后再试"))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", resp.StatusCode, retryAfter, isTransientHTTP, errors.New(aiMsg(loc, fmt.Sprintf("AI service returned HTTP %d", resp.StatusCode), fmt.Sprintf("AI 模型服务返回异常状态（HTTP %d）", resp.StatusCode)))
	}
	var parsed chatResponse
	if err := json.Unmarshal(rawResp, &parsed); err != nil {
		return "", resp.StatusCode, 0, false, errors.New(aiMsg(loc, "Upstream AI returned non-JSON response", "上游模型返回了非 JSON 响应"))
	}
	if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
		return "", resp.StatusCode, 0, false, errors.New(aiMsg(loc, "AI model returned an error—please retry", "AI 模型返回错误，请稍后重试"))
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", resp.StatusCode, 0, false, errors.New(aiMsg(loc, "AI model returned empty content", "AI 模型返回空内容"))
	}
	return parsed.Choices[0].Message.Content, resp.StatusCode, 0, false, nil
}
