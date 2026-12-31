package main

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed all:fixtures
var fixtures embed.FS

const (
	maxRecordings   = 20
	maxRecordEvents = 5000
	maxRecordFor    = 30 * time.Minute
)

type Recording struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Kind      string    `json:"kind"` // fixture | recording
	CreatedAt time.Time `json:"createdAt"`
	Count     int       `json:"count"`
	Snapshot  *Snapshot `json:"snapshot,omitempty"` // cluster state at capture time
	Events    []Event   `json:"events,omitempty"`
}

type Recorder struct {
	mu      sync.Mutex
	dir     string
	builder *Builder
	current *Recording
	stop    func()
}

var safeID = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

func (r *Recorder) Status() (bool, int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current == nil {
		return false, 0
	}
	return true, len(r.current.Events)
}

// Start captures the live normalised events until Stop.
func (r *Recorder) Start() error {
	snap := r.builder.Build(0)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current != nil {
		return errors.New("already recording")
	}
	if len(r.files()) >= maxRecordings {
		return errors.New("recording limit reached")
	}
	now := time.Now().UTC()
	snap.Events = []Event{}
	rec := &Recording{
		ID: "rec-" + now.Format("20060102-150405"), Name: "Recording " + now.Format("2 Jan 15:04 UTC"),
		Kind: "recording", CreatedAt: now, Snapshot: &snap,
	}
	ch, cancel := r.builder.Store.Subscribe()
	done := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		timeout := time.After(maxRecordFor)
		for {
			select {
			case e := <-ch:
				r.mu.Lock()
				if len(rec.Events) < maxRecordEvents {
					rec.Events = append(rec.Events, e)
				}
				r.mu.Unlock()
			case <-done:
				return
			case <-timeout:
				return
			}
		}
	}()
	r.current = rec
	r.stop = func() { cancel(); close(done); <-finished }
	return nil
}

func (r *Recorder) Stop() (*Recording, error) {
	r.mu.Lock()
	rec, stop := r.current, r.stop
	r.current, r.stop = nil, nil
	r.mu.Unlock()
	if rec == nil {
		return nil, errors.New("not recording")
	}
	stop()
	if len(rec.Events) == 0 {
		return nil, errors.New("no events arrived while recording, nothing saved")
	}
	sort.Slice(rec.Events, func(i, j int) bool { return rec.Events[i].Ts.Before(rec.Events[j].Ts) })
	r.builder.Store.Redecorate(rec.Events)
	buildPolicies(r.builder.Lister).annotate(rec.Events)
	rec.Count = len(rec.Events)
	b, err := json.Marshal(rec)
	if err != nil {
		return nil, err
	}
	return rec, os.WriteFile(filepath.Join(r.dir, rec.ID+".json"), b, 0o600)
}

func (r *Recorder) files() []string {
	m, _ := filepath.Glob(filepath.Join(r.dir, "rec-*.json"))
	return m
}

func (r *Recorder) Get(id string) (*Recording, error) {
	if !safeID.MatchString(id) {
		return nil, errors.New("invalid recording id")
	}
	var b []byte
	var err error
	if strings.HasPrefix(id, "rec-") {
		b, err = os.ReadFile(filepath.Join(r.dir, id+".json"))
	} else {
		b, err = fixtures.ReadFile("fixtures/" + id + ".json")
	}
	if err != nil {
		return nil, fmt.Errorf("recording not found")
	}
	var rec Recording
	if err := json.Unmarshal(b, &rec); err != nil {
		return nil, err
	}
	rec.Count = len(rec.Events)
	return &rec, nil
}

// List returns fixtures first, then recordings newest first, without payloads.
func (r *Recorder) List() []Recording {
	ids := []string{}
	entries, _ := fixtures.ReadDir("fixtures")
	for _, e := range entries {
		if n, ok := strings.CutSuffix(e.Name(), ".json"); ok {
			ids = append(ids, n)
		}
	}
	recs := r.files()
	sort.Sort(sort.Reverse(sort.StringSlice(recs)))
	for _, f := range recs {
		ids = append(ids, strings.TrimSuffix(filepath.Base(f), ".json"))
	}
	out := []Recording{}
	for _, id := range ids {
		if rec, err := r.Get(id); err == nil {
			rec.Events, rec.Snapshot = nil, nil
			out = append(out, *rec)
		}
	}
	return out
}
