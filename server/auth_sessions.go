package main

// Signed-in sessions survive a restart of the pod. The user's tokens stay on the
// server, encrypted with a key derived from AUTH_SESSION_KEY, until the session
// ends or the user signs out.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
)

func (a *authState) sessionCipher() (cipher.AEAD, error) {
	block, err := aes.NewCipher(a.mac("session-tokens-key", ""))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (a *authState) persistSessions(path string) {
	a.tokMu.Lock()
	defer a.tokMu.Unlock()
	a.tokenFile = path
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err != nil {
		log.Printf("auth: could not read saved sessions: %v", err)
		return
	}
	saved, err := a.decodeSessions(b)
	if err != nil {
		log.Print("auth: saved sessions could not be decrypted; users must sign in again")
		return
	}
	if a.tokens == nil {
		a.tokens = map[string]userTokens{}
	}
	for sid, t := range saved {
		if t.SessionExp > a.now().Unix() && t.Access != "" {
			a.tokens[sid] = t
		}
	}
	a.saveSessionsLocked()
}

func (a *authState) decodeSessions(b []byte) (map[string]userTokens, error) {
	g, err := a.sessionCipher()
	if err != nil {
		return nil, err
	}
	if len(b) < g.NonceSize() {
		return nil, errors.New("short session file")
	}
	plain, err := g.Open(nil, b[:g.NonceSize()], b[g.NonceSize():], []byte("agent-flow-ui sessions"))
	if err != nil {
		return nil, err
	}
	var saved map[string]userTokens
	err = json.Unmarshal(plain, &saved)
	return saved, err
}

// saveSessionsLocked writes the file atomically. The caller holds tokMu.
func (a *authState) saveSessionsLocked() {
	if a.tokenFile == "" {
		return
	}
	saved := map[string]userTokens{}
	now := a.now().Unix()
	for sid, t := range a.tokens {
		if t.SessionExp > now {
			saved[sid] = t
		} else if t.SessionExp != 0 {
			delete(a.tokens, sid)
		}
	}
	if err := a.writeSessions(saved); err != nil {
		log.Printf("auth: could not save sessions: %v", err)
	}
}

func (a *authState) writeSessions(saved map[string]userTokens) error {
	g, err := a.sessionCipher()
	if err != nil {
		return err
	}
	plain, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return err
	}
	data := g.Seal(nonce, nonce, plain, []byte("agent-flow-ui sessions"))
	f, err := os.CreateTemp(filepath.Dir(a.tokenFile), ".sessions-*")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err = f.Write(data); err == nil {
		err = f.Close()
	} else {
		f.Close()
	}
	if err != nil {
		return err
	}
	return os.Rename(name, a.tokenFile)
}
