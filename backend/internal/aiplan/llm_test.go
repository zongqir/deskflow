package aiplan

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func TestExtractJSONObject(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "plain",
			in:   `{"name":"测试","nodes":[]}`,
			want: `{"name":"测试","nodes":[]}`,
		},
		{
			name: "fenced_and_think",
			in:   "<think>thinking {brace}</think>\n```json\n{\"name\":\"A\",\"nodes\":[{\"id\":\"n1\",\"md\":\"hi {x}\"}]}\n```",
			want: `{"name":"A","nodes":[{"id":"n1","md":"hi {x}"}]}`,
		},
		{
			name: "leading_chatter",
			in:   "好的，下面给出结果：\n{\"name\":\"B\",\"nodes\":[]}\n完毕。",
			want: `{"name":"B","nodes":[]}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := extractJSONObject(tc.in)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
		})
	}
}

func TestLLMGeneratorSelfHealAndRemapIDs(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if n == 1 {
			// Invalid first output: uses forbidden markdown table
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{"message": map[string]string{
						"content": `{"name":"测试盘","nodes":[{"id":"n1","md":"| a | b |\n|---|---|\n| 1 | 2 |"}]}`,
					}},
				},
			})
			return
		}
		// Valid repaired output (with colliding IDs n1/n2 + shorthand edge)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": "```json\n{\"name\":\"测试盘\",\"nodes\":[{\"id\":\"n1\",\"md\":\"### 第一步\\n- [ ] 校验权限\",\"orb\":\"core\"},{\"id\":\"n2\",\"md\":\"第二步\",\"orb\":\"clear\"}],\"edges\":[\"n1 -> n2 : 推进\"],\"stages\":[{\"id\":\"st1\",\"title\":\"阶段一\",\"tint\":\"sky\",\"nodes\":[\"n1\",\"n2\"]}]}\n```",
				}},
			},
		})
	}))
	defer srv.Close()

	gen := NewLLMGenerator(LLMConfig{
		APIBase:    srv.URL,
		APIKey:     "sk-test",
		Model:      "mock-primary",
		MaxRetries: 2,
		HTTPClient: srv.Client(),
	})

	res, err := gen.Generate(context.Background(), GenerateInput{
		Mode:            "expand_node",
		ParentNodeTitle: "鉴权改造",
		ExistingIDs:     []string{"n1", "st1"},
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 LLM calls (1 self-heal retry), got %d", calls.Load())
	}
	if res.Model != "mock-primary" {
		t.Fatalf("unexpected model: %q", res.Model)
	}
	if len(res.Layer.Nodes) != 2 || len(res.Layer.Edges) != 1 || len(res.Layer.Frames) != 1 {
		t.Fatalf("unexpected structure: nodes=%d edges=%d frames=%d", len(res.Layer.Nodes), len(res.Layer.Edges), len(res.Layer.Frames))
	}
	// Verify colliding IDs n1 & st1 were remapped cleanly while edges & stageMembers stayed coherent
	for _, node := range res.Layer.Nodes {
		if node.ID == "n1" {
			t.Fatalf("expected colliding node id n1 to be remapped")
		}
	}
	if res.Layer.Frames[0].ID == "st1" {
		t.Fatalf("expected colliding frame id st1 to be remapped")
	}
	edge := res.Layer.Edges[0]
	if edge.From != res.Layer.Nodes[0].ID || edge.To != res.Layer.Nodes[1].ID || edge.Label != "推进" {
		t.Fatalf("edge not remapped coherently: %+v", edge)
	}
	members := res.StageMembers[res.Layer.Frames[0].ID]
	if len(members) != 2 || members[0] != res.Layer.Nodes[0].ID || members[1] != res.Layer.Nodes[1].ID {
		t.Fatalf("stageMembers not remapped coherently: %+v", res.StageMembers)
	}
}

func TestLLMGeneratorFallbackModel(t *testing.T) {
	var seenModels []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		seenModels = append(seenModels, req.Model)
		if req.Model == "primary-down" {
			http.Error(w, "upstream error", http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": `{"name":"兜底盘","nodes":[{"id":"a1","md":"核心事项","orb":"core"}]}`,
				}},
			},
		})
	}))
	defer srv.Close()

	gen := NewLLMGenerator(LLMConfig{
		APIBase:        srv.URL,
		APIKey:         "sk-test",
		Model:          "primary-down",
		FallbackModel:  "fallback-ok",
		RetryBaseDelay: 5 * time.Millisecond,
		HTTPClient:     srv.Client(),
	})

	res, err := gen.Generate(context.Background(), GenerateInput{
		Mode:   "board",
		Prompt: "做一个上线清单",
	})
	if err != nil {
		t.Fatalf("Generate with fallback failed: %v", err)
	}
	if res.Model != "fallback-ok" {
		t.Fatalf("expected fallback model, got %q", res.Model)
	}
	if len(seenModels) != 4 || seenModels[0] != "primary-down" || seenModels[3] != "fallback-ok" {
		t.Fatalf("expected 3 primary attempts before fallback, got %v", seenModels)
	}
}

func TestLLMGeneratorTransientRetryRecovery(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if n == 1 {
			w.Header().Set("Retry-After", "0")
			http.Error(w, "rate limited", http.StatusTooManyRequests)
			return
		}
		if n == 2 {
			http.Error(w, "temp unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": `{"name":"重试恢复","nodes":[{"id":"r1","md":"恢复成功","orb":"clear"}]}`,
				}},
			},
		})
	}))
	defer srv.Close()

	gen := NewLLMGenerator(LLMConfig{
		APIBase:        srv.URL,
		APIKey:         "sk-test",
		Model:          "flaky-model",
		RetryBaseDelay: 5 * time.Millisecond,
		HTTPClient:     srv.Client(),
	})
	res, err := gen.Generate(context.Background(), GenerateInput{Mode: "board", Prompt: "验证重试"})
	if err != nil {
		t.Fatalf("expected recovery after 429->503->200, got %v", err)
	}
	if calls.Load() != 3 || res.Name != "重试恢复" {
		t.Fatalf("expected 3 requests and recovered plan, got calls=%d name=%q", calls.Load(), res.Name)
	}
}

func TestLLMGeneratorCrossProviderFailover(t *testing.T) {
	var primaryAuth, fallbackAuth string
	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryAuth = r.Header.Get("Authorization")
		http.Error(w, "rate limited", http.StatusTooManyRequests)
	}))
	defer primarySrv.Close()

	fallbackSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fallbackAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": `{"name":"跨源兜底盘","nodes":[{"id":"f1","md":"兜底成功","orb":"clear"}]}`,
				}},
			},
		})
	}))
	defer fallbackSrv.Close()

	gen := NewLLMGenerator(LLMConfig{
		APIBase:         primarySrv.URL,
		APIKey:          "sk-gemini-key",
		Model:           "gemini-3-flash-preview",
		FallbackAPIBase: fallbackSrv.URL,
		FallbackAPIKey:  "sk-newapi-key",
		FallbackModel:   "nvidia/nemotron-3.5-super-vl-120b-a12b",
		RetryBaseDelay:  5 * time.Millisecond,
		HTTPClient:      primarySrv.Client(),
	})

	res, err := gen.Generate(context.Background(), GenerateInput{
		Mode:   "board",
		Prompt: "跨源容灾验证",
	})
	if err != nil {
		t.Fatalf("cross-provider failover failed: %v", err)
	}
	if res.Model != "nvidia/nemotron-3.5-super-vl-120b-a12b" {
		t.Fatalf("expected fallback model, got %q", res.Model)
	}
	if primaryAuth != "Bearer sk-gemini-key" || fallbackAuth != "Bearer sk-newapi-key" {
		t.Fatalf("unexpected auth headers: primary=%q fallback=%q", primaryAuth, fallbackAuth)
	}
}

func TestLiveNewAPISmokeOptIn(t *testing.T) {
	if os.Getenv("DESKFLOW_LIVE_AI_PROBE") != "1" {
		t.Skip("set DESKFLOW_LIVE_AI_PROBE=1 to probe live AI_API_BASE")
	}
	gen := NewLLMGenerator(LLMConfig{
		APIBase:         os.Getenv("AI_API_BASE"),
		APIKey:          os.Getenv("AI_API_KEY"),
		Model:           os.Getenv("AI_MODEL"),
		FallbackAPIBase: os.Getenv("AI_FALLBACK_API_BASE"),
		FallbackAPIKey:  os.Getenv("AI_FALLBACK_API_KEY"),
		FallbackModel:   os.Getenv("AI_FALLBACK_MODEL"),
		ProxyURL:        os.Getenv("AI_PROXY"),
		Timeout:         60 * time.Second,
	})
	t0 := time.Now()
	res, err := gen.Generate(context.Background(), GenerateInput{
		Mode:   "board",
		Prompt: "周末两天杭州西湖轻旅行规划",
	})
	if err != nil {
		t.Fatalf("live Generate failed: %v", err)
	}
	t.Logf("LIVE_OK elapsed=%.2fs model=%s name=%q nodes=%d edges=%d frames=%d warnings=%d",
		time.Since(t0).Seconds(), res.Model, res.Name, len(res.Layer.Nodes), len(res.Layer.Edges), len(res.Layer.Frames), len(res.Warnings))
	if len(res.Layer.Nodes) < 3 {
		t.Fatalf("expected >= 3 nodes from live model, got %d", len(res.Layer.Nodes))
	}
}
