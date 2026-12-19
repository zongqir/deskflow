package httpapi

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

const (
	maxSSEClientsPerUser = 16
	sseHeartbeatInterval = 25 * time.Second
)

// BoardEvent is a lightweight per-user invalidation signal pushed over SSE (never carries sensitive content).
type BoardEvent struct {
	Type    string `json:"type"` // board_updated | boards_changed | ai_job_progress
	BoardID string `json:"boardId,omitempty"`
	Rev     int    `json:"rev,omitempty"`
	JobID   string `json:"jobId,omitempty"`
	Status  string `json:"status,omitempty"`
	Stage   string `json:"stage,omitempty"`
}

type eventBroker struct {
	mu      sync.Mutex
	subs    map[string]map[chan BoardEvent]struct{}
	done    chan struct{}
	closed  bool
	closeFn sync.Once
}

func newEventBroker() *eventBroker {
	return &eventBroker{
		subs: make(map[string]map[chan BoardEvent]struct{}),
		done: make(chan struct{}),
	}
}

func (b *eventBroker) Done() <-chan struct{} {
	return b.done
}

func (b *eventBroker) Close() {
	if b == nil {
		return
	}
	b.closeFn.Do(func() {
		b.mu.Lock()
		b.closed = true
		b.subs = make(map[string]map[chan BoardEvent]struct{})
		b.mu.Unlock()
		close(b.done)
	})
}

func (b *eventBroker) Subscribe(userKey string) (chan BoardEvent, func(), bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return nil, nil, false
	}
	userSubs := b.subs[userKey]
	if len(userSubs) >= maxSSEClientsPerUser {
		return nil, nil, false
	}
	if userSubs == nil {
		userSubs = make(map[chan BoardEvent]struct{})
		b.subs[userKey] = userSubs
	}
	ch := make(chan BoardEvent, 8)
	userSubs[ch] = struct{}{}
	unsub := func() {
		b.mu.Lock()
		if cur, ok := b.subs[userKey]; ok {
			delete(cur, ch)
			if len(cur) == 0 {
				delete(b.subs, userKey)
			}
		}
		b.mu.Unlock()
	}
	return ch, unsub, true
}

func (b *eventBroker) Publish(userKey string, ev BoardEvent) {
	if b == nil {
		return
	}
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	userSubs := b.subs[userKey]
	if len(userSubs) == 0 {
		b.mu.Unlock()
		return
	}
	targets := make([]chan BoardEvent, 0, len(userSubs))
	for ch := range userSubs {
		targets = append(targets, ch)
	}
	b.mu.Unlock()

	for _, ch := range targets {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (b *eventBroker) ClientCount() int {
	if b == nil {
		return 0
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	total := 0
	for _, m := range b.subs {
		total += len(m)
	}
	return total
}

func (b *eventBroker) ClientCountForUser(userKey string) int {
	if b == nil {
		return 0
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.subs[userKey])
}

func (a *App) publishBoardEvent(userKey string, ev BoardEvent) {
	if a != nil && a.events != nil {
		a.events.Publish(userKey, ev)
	}
}

func (a *App) handleEvents(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store, no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		return
	}

	ch, unsub, ok := a.events.Subscribe(userKey)
	if !ok {
		writeJSON(w, r, http.StatusTooManyRequests, map[string]string{"error": localizedMsg(r, "Too many active event streams", "实时连接数量已达上限")})
		return
	}
	defer unsub()

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache")
	w.Header().Set("X-Accel-Buffering", "no")

	rc := http.NewResponseController(w)
	writeChunk := func(data []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if _, err := w.Write(data); err != nil {
			return false
		}
		return rc.Flush() == nil
	}

	w.WriteHeader(http.StatusOK)
	if !writeChunk([]byte(": connected\n\n")) {
		return
	}

	ticker := time.NewTicker(sseHeartbeatInterval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-a.events.Done():
			return
		case ev := <-ch:
			payload, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			if !writeChunk([]byte("data: " + string(payload) + "\n\n")) {
				return
			}
		case <-ticker.C:
			if !writeChunk([]byte(": ping\n\n")) {
				return
			}
		}
	}
}
