package storage

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

type NotFoundError struct {
	Msg string
}

func (e *NotFoundError) Error() string { return e.Msg }

type BoardMeta struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Rev       int    `json:"rev"`
	UpdatedAt string `json:"updatedAt"`
	Archived  bool   `json:"archived"`
}

type PatchEdgeInput struct {
	ID      string `json:"id,omitempty"`
	From    string `json:"from"`
	To      string `json:"to"`
	Label   string `json:"label,omitempty"`
	Dashed  bool   `json:"dashed,omitempty"`
	Routing string `json:"routing,omitempty"`
}

type PatchStageInput struct {
	ID            string      `json:"id,omitempty"`
	Title         string      `json:"title"`
	Tint          string      `json:"tint,omitempty"`
	Pinned        *bool       `json:"pinned,omitempty"`
	ParentFrameID *string     `json:"parentFrameId,omitempty"`
	Parent        *string     `json:"parent,omitempty"`
	Collapsed     *bool       `json:"collapsed,omitempty"`
	Rect          aiplan.Rect `json:"rect"`
}

type PatchOp struct {
	Op       string             `json:"op"`
	Path     []string           `json:"path,omitempty"`
	NodeID   string             `json:"nodeId,omitempty"`
	MD       *string            `json:"md,omitempty"`
	AppendMD *string            `json:"appendMd,omitempty"`
	Orb      *string            `json:"orb,omitempty"`
	Shape    *string            `json:"shape,omitempty"`
	Deadline *string            `json:"deadline,omitempty"`
	FrameID  *string            `json:"frameId,omitempty"`
	Portal   *aiplan.PlanPortal `json:"portal,omitempty"`
	W         *float64           `json:"w,omitempty"`
	H         *float64           `json:"h,omitempty"`
	Collapsed *bool              `json:"collapsed,omitempty"`
	Node      *aiplan.PlanNode   `json:"node,omitempty"`
	Pos      *aiplan.Pos        `json:"pos,omitempty"`
	Edge     *PatchEdgeInput    `json:"edge,omitempty"`
	EdgeID   string             `json:"edgeId,omitempty"`
	From     string             `json:"from,omitempty"`
	To       string             `json:"to,omitempty"`
	Stage    *PatchStageInput   `json:"stage,omitempty"`
	StageID  string             `json:"stageId,omitempty"`
	Archived *bool              `json:"archived,omitempty"`
}

func (s *BoardStorage) GetBoardMeta(id string) (*BoardMeta, error) {
	cleanID, err := safeID(id)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	ce, hit, err := s.tryReadCachedEntryRLocked(cleanID)
	if hit && err == nil {
		if ce == nil {
			s.mu.RUnlock()
			return nil, nil
		}
		meta := &BoardMeta{
			ID:        ce.board.ID,
			Name:      ce.board.Name,
			Rev:       ce.board.Rev,
			UpdatedAt: ce.board.UpdatedAt,
			Archived:  ce.board.Archived,
		}
		s.mu.RUnlock()
		return meta, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	b, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil || b == nil {
		return nil, err
	}
	return &BoardMeta{
		ID:        b.ID,
		Name:      b.Name,
		Rev:       b.Rev,
		UpdatedAt: b.UpdatedAt,
		Archived:  b.Archived,
	}, nil
}

// CreateBoardFromLayer atomically persists a newly compiled AI plan as a full board.
func (s *BoardStorage) CreateBoardFromLayer(name string, root model.CanvasLayer, activate bool) (model.Board, error) {
	model.NormalizeCanvasLayer(&root)
	if err := model.ValidateCanvasLayer(&root, 0); err != nil {
		return model.Board{}, &ValidationError{Msg: "Invalid compiled board layer: " + err.Error()}
	}
	sanitize.CanvasLayer(&root)

	s.mu.Lock()
	defer s.mu.Unlock()
	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	now := time.Now()
	nowISO := now.UTC().Format(time.RFC3339Nano)
	rnd := make([]byte, 2)
	_, _ = rand.Read(rnd)
	id := fmt.Sprintf("board-%s-%s", strconv.FormatInt(now.UnixMilli(), 36), hex.EncodeToString(rnd))
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		cleanName = fmt.Sprintf("%d月%d日", int(now.Month()), now.Day())
	} else if runes := []rune(cleanName); len(runes) > 160 {
		cleanName = string(runes[:160])
	}
	board := model.Board{
		ID:            id,
		Name:          cleanName,
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: 2,
		Root:          root,
	}
	if err := s.writeBoardFilesLocked(board); err != nil {
		return model.Board{}, err
	}
	nextOrder := []string{id}
	for _, existing := range idx.Order {
		if existing != id {
			nextOrder = append(nextOrder, existing)
		}
	}
	idx.Order = nextOrder
	if activate || idx.ActiveBoardID == nil {
		idCopy := id
		idx.ActiveBoardID = &idCopy
	}
	if err := s.writeIndexLocked(idx); err != nil {
		return model.Board{}, err
	}
	return board, nil
}

// PatchBoardOps atomically applies surgical node/edge/stage ops under BoardStorage.mu without disturbing untouched coordinates.
func (s *BoardStorage) PatchBoardOps(boardID string, expectedRev *int, ops []PatchOp) (model.Board, int, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return model.Board{}, 0, err
	}
	if len(ops) == 0 {
		return model.Board{}, 0, &ValidationError{Msg: "ops must contain at least one operation"}
	}
	if len(ops) > 200 {
		return model.Board{}, 0, &ValidationError{Msg: "too many ops in a single patch (max 200)"}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, 0, err
	}
	existing, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil {
		return model.Board{}, 0, err
	}
	if existing == nil {
		return model.Board{}, 0, &NotFoundError{Msg: "Board not found"}
	}
	if expectedRev != nil && existing.Rev != *expectedRev {
		return model.Board{}, 0, &ConflictError{Current: *existing}
	}
	beforeSnap := cloneBoard(*existing)

	allIDs := make(map[string]bool)
	collectAllNodeIDs(&existing.Root, allIDs)

	for idx, op := range ops {
		if err := applySinglePatchOp(existing, allIDs, op); err != nil {
			return model.Board{}, 0, fmt.Errorf("op[%d] (%s): %w", idx, op.Op, err)
		}
	}

	if err := model.ValidateCanvasLayer(&existing.Root, 0); err != nil {
		return model.Board{}, 0, &ValidationError{Msg: "patched board invalid: " + err.Error()}
	}
	model.NormalizeCanvasLayer(&existing.Root)
	sanitize.CanvasLayer(&existing.Root)

	s.maybeRecordSnapshotLocked(beforeSnap, "auto", false)
	existing.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	existing.Rev++
	if err := s.writeBoardFilesLocked(*existing); err != nil {
		return model.Board{}, 0, err
	}
	return *existing, len(ops), nil
}
