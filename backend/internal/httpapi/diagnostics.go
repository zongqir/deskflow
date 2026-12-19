package httpapi

import (
	"math"
	"net/http"
	"runtime"
	"sync"
	"time"
)

// heavyOpGate limits concurrent memory-intensive operations (ZIP export / JSON import)
// to 1 in-flight per user so runaway scripts cannot breach the NAS 128M memory guardrail.
type heavyOpGate struct {
	mu     sync.Mutex
	active map[string]struct{}
}

func newHeavyOpGate() *heavyOpGate {
	return &heavyOpGate{active: make(map[string]struct{})}
}

func (g *heavyOpGate) TryAcquire(key string) (func(), bool) {
	if g == nil {
		return func() {}, true
	}
	g.mu.Lock()
	if _, busy := g.active[key]; busy {
		g.mu.Unlock()
		return nil, false
	}
	g.active[key] = struct{}{}
	g.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			delete(g.active, key)
			g.mu.Unlock()
		})
	}, true
}

func roundMB(bytes uint64) float64 {
	return math.Round((float64(bytes)/(1024*1024))*100) / 100
}

func (a *App) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	_, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	a.poolMu.Lock()
	poolCount := len(a.storagePool)
	cachedBoards := 0
	for _, st := range a.storagePool {
		cachedBoards += st.CachedBoardCount()
	}
	a.poolMu.Unlock()

	uptimeSec := int64(0)
	if !a.startedAt.IsZero() {
		uptimeSec = int64(time.Since(a.startedAt).Seconds())
	}

	writeJSON(w, r, http.StatusOK, map[string]any{
		"ok":           true,
		"buildTag":     a.getBuildTag(),
		"uptimeSec":    uptimeSec,
		"goVersion":    runtime.Version(),
		"goroutines":   runtime.NumGoroutine(),
		"heapAllocMB":  roundMB(ms.HeapAlloc),
		"heapInuseMB":  roundMB(ms.HeapInuse),
		"sysMB":        roundMB(ms.Sys),
		"numGC":        ms.NumGC,
		"sseClients":   a.events.ClientCount(),
		"storagePools": poolCount,
		"cachedBoards": cachedBoards,
		"aiEnabled":    a.aiJobs != nil,
	})
}
