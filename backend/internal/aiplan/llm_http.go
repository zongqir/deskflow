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
)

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
