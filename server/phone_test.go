package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"rsc.io/qr"
)

func phoneApp(t *testing.T) (http.Handler, *Server) {
	t.Helper()
	h, s := statusApp(t)
	// Handler() made an unconfigured sign-in. This one is set up, at https.
	*s.auth = *testAuthState("https://keycloak.test/realms/test", func() time.Time { return time.Unix(1_800_000_000, 0) })
	s.auth.redirect = "https://" + testHost + "/auth/callback"
	return h, s
}

func phoneAsk(h http.Handler, cookie, csrf, origin string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "https://"+testHost+"/api/phone/connect", nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
	}
	if csrf != "" {
		r.Header.Set("X-CSRF-Token", csrf)
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestPhoneConnectNeedsSignIn(t *testing.T) {
	h, s := phoneApp(t)
	token := s.status.token
	viewer := cookieFor(s.auth, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"})
	expired := cookieFor(s.auth, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer", Exp: 1})
	for name, c := range map[string]struct {
		cookie, csrf, origin string
		want                 int
	}{
		"no session":        {"", "", "", 401},
		"a made-up cookie":  {"not-a-session", "csrf-FAKE-viewer", "", 401},
		"an expired cookie": {expired, "csrf-FAKE-viewer", "", 401},
		"no CSRF token":     {viewer, "", "", 403},
		"wrong CSRF token":  {viewer, "csrf-FAKE-other", "", 403},
		"another origin":    {viewer, "csrf-FAKE-viewer", "https://evil.test", 403},
		// The status token opens /api/status and nothing else.
		"the status token as the cookie": {token, token, "", 401},
	} {
		w := phoneAsk(h, c.cookie, c.csrf, c.origin)
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d", name, w.Code, c.want)
		}
		if body := w.Body.String(); strings.Contains(body, token) || strings.Contains(body, "svg") || strings.Contains(body, "agenttraffic") {
			t.Errorf("%s: the refusal carries the link: %s", name, body)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: Cache-Control = %q", name, w.Header().Get("Cache-Control"))
		}
	}
	// A bearer token is not a session either.
	r := httptest.NewRequest("GET", "https://"+testHost+"/api/phone/connect", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 401 || strings.Contains(w.Body.String(), token) {
		t.Errorf("with the bearer token: %d %s", w.Code, w.Body)
	}
}

func TestPhoneConnectNotConfigured(t *testing.T) {
	h, s := statusApp(t)
	w := phoneAsk(h, "anything", "anything", "")
	if w.Code != 503 || strings.Contains(w.Body.String(), s.status.token) {
		t.Errorf("without sign-in set up: %d %s", w.Code, w.Body)
	}
}

func TestPhoneConnectLink(t *testing.T) {
	h, s := phoneApp(t)
	token := s.status.token
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	// Any signed-in account will do: the token is read-only.
	w := phoneAsk(h, cookieFor(s.auth, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"}), "csrf-FAKE-viewer", "https://"+testHost)
	var got phoneConnect
	if err := json.Unmarshal(w.Body.Bytes(), &got); w.Code != 200 || err != nil {
		t.Fatalf("signed in: %d %v %s", w.Code, err, w.Body)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", w.Header().Get("Cache-Control"))
	}
	if got.Server != "https://"+testHost || got.Host != testHost {
		t.Errorf("server = %q, host = %q", got.Server, got.Host)
	}
	u, err := url.Parse(got.Link)
	if err != nil || u.Scheme != "agenttraffic" || u.Host != "connect" || u.Path != "" {
		t.Fatalf("link = %q (%v)", got.Link, err)
	}
	if q := u.Query(); q.Get("url") != "https://"+testHost || q.Get("token") != token || len(q) != 2 {
		t.Errorf("the link carries %v", q)
	}
	if !strings.HasPrefix(got.QR, "<svg ") || !strings.HasSuffix(got.QR, "</svg>") || strings.Contains(got.QR, token) || strings.ContainsAny(got.QR, "\n") || strings.Contains(got.QR, "script") {
		t.Errorf("QR is not a plain picture: %.120s", got.QR)
	}
	if strings.Contains(logged.String(), token) {
		t.Error("the token was logged")
	}
	// A request cannot choose the address the phone is sent to.
	r := httptest.NewRequest("GET", "https://"+testHost+"/api/phone/connect", nil)
	r.Host = testHost
	r.Header.Set("X-Forwarded-Host", "evil.test")
	r.Header.Set("X-CSRF-Token", "csrf-FAKE-viewer")
	r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookieFor(s.auth, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"})})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || strings.Contains(w.Body.String(), "evil.test") {
		t.Errorf("with a forwarded host: %d %s", w.Code, w.Body)
	}
}

// The picture must hold the same squares as the code it was drawn from, with a quiet zone round it.
func TestQRSVG(t *testing.T) {
	link := connectLink("https://agent-traffic.example.com", strings.Repeat("ab", 32))
	if want := "agenttraffic://connect?token=" + strings.Repeat("ab", 32) + "&url=https%3A%2F%2Fagent-traffic.example.com"; link != want {
		t.Fatalf("link = %q", link)
	}
	svg, err := qrSVG(link)
	if err != nil {
		t.Fatal(err)
	}
	code, _ := qr.Encode(link, qr.M)
	side := code.Size + 8
	grid := make([][]bool, side)
	for i := range grid {
		grid[i] = make([]bool, side)
	}
	_, d, _ := strings.Cut(svg, ` d="`)
	d, _, _ = strings.Cut(d, `"`)
	for _, seg := range strings.Split(strings.TrimSuffix(strings.TrimPrefix(d, "M"), "z"), "zM") {
		var x, y, run, back int
		if _, err := fmtSscanf(seg, &x, &y, &run, &back); err != nil || run != back {
			t.Fatalf("segment %q: %v", seg, err)
		}
		for i := range run {
			grid[y][x+i] = true
		}
	}
	for y := range side {
		for x := range side {
			inside := x >= 4 && y >= 4 && x < side-4 && y < side-4
			if want := inside && code.Black(x-4, y-4); grid[y][x] != want {
				t.Fatalf("square %d,%d is %v, want %v", x, y, grid[y][x], want)
			}
		}
	}
	if !strings.Contains(svg, `viewBox="0 0 `+itoa(side)+" "+itoa(side)+`"`) {
		t.Errorf("viewBox does not span %d: %.100s", side, svg)
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

func fmtSscanf(seg string, x, y, run, back *int) (int, error) {
	return fmt.Sscanf(seg, "%d %dh%dv1h-%d", x, y, run, back)
}
