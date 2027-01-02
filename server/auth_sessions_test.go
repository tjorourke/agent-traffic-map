package main

import (
	"bytes"
	"crypto/sha256"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAuthSessionsSurviveRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent-flow-ui-sessions.enc")
	key := sha256.Sum256([]byte("test session key"))
	now := time.Now()
	makeAuth := func() *authState {
		a := newAuthState()
		a.key = key[:]
		a.now = func() time.Time { return now }
		return a
	}
	a := makeAuth()
	a.persistSessions(path)
	a.storeTokens("session", userTokens{Access: "test-access-token", Refresh: "test-refresh-token", Approver: true, Groups: []string{"/solo-team-agent-creators"}, SessionExp: now.Add(time.Hour).Unix()})
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte("test-access-token")) || bytes.Contains(data, []byte("test-refresh-token")) {
		t.Fatal("tokens written in plain text")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("session file permissions: %v", info.Mode().Perm())
	}
	b := makeAuth()
	b.persistSessions(path)
	got, ok := b.tokens["session"]
	if !ok || !got.Approver || got.Access != "test-access-token" || got.Refresh != "test-refresh-token" {
		t.Fatalf("session not restored after restart")
	}

	wrong := newAuthState()
	other := sha256.Sum256([]byte("another test key"))
	wrong.key = other[:]
	wrong.persistSessions(path)
	if len(wrong.tokens) != 0 {
		t.Fatal("session restored with the wrong key")
	}

	now = now.Add(2 * time.Hour)
	c := makeAuth()
	c.persistSessions(path)
	if len(c.tokens) != 0 {
		t.Fatal("expired session restored")
	}

	now = now.Add(-2 * time.Hour)
	b.deleteTokens("session")
	d := makeAuth()
	d.persistSessions(path)
	if len(d.tokens) != 0 {
		t.Fatal("signed-out session restored")
	}
}
