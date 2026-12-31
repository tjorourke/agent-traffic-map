package main

import (
	"bytes"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testClient = "agent-flow-ui"
	testSecret = "client-secret-FAKE-not-real"
	testHost   = "flow.test"
	idpRefusal = "IDP-BODY-FAKE-must-not-leak"
)

var testKeys = sync.OnceValue(func() [2]*rsa.PrivateKey {
	var out [2]*rsa.PrivateKey
	for i := range out {
		k, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			panic(err)
		}
		out[i] = k
	}
	return out
})

// fakeIdP is the part of a Keycloak realm the sign-in uses.
type fakeIdP struct {
	t        *testing.T
	srv      *httptest.Server
	now      func() time.Time
	key      *rsa.PrivateKey // listed in the JWKS
	signer   *rsa.PrivateKey // signs the tokens
	kid      string
	roles    []string // realm roles
	client   []string // client roles
	tweak    func(access, id map[string]any)
	codes    map[string][2]string // code -> challenge, nonce
	jwksHits int
	hideKeys bool     // the JWKS lists no key
	issued   []string // every token handed out
}

func (p *fakeIdP) issuer() string { return p.srv.URL + "/realms/test" }

func (p *fakeIdP) sign(claims map[string]any) string {
	h, _ := json.Marshal(map[string]string{"alg": "RS256", "typ": "JWT", "kid": p.kid})
	c, _ := json.Marshal(claims)
	in := b64.EncodeToString(h) + "." + b64.EncodeToString(c)
	sum := sha256.Sum256([]byte(in))
	sig, err := rsa.SignPKCS1v15(rand.Reader, p.signer, crypto.SHA256, sum[:])
	if err != nil {
		p.t.Fatal(err)
	}
	tok := in + "." + b64.EncodeToString(sig)
	p.issued = append(p.issued, tok)
	return tok
}

func newFakeIdP(t *testing.T, now func() time.Time) *fakeIdP {
	p := &fakeIdP{t: t, now: now, key: testKeys()[0], signer: testKeys()[0], kid: "k1", codes: map[string][2]string{}}
	mux := http.NewServeMux()
	base := "/realms/test/protocol/openid-connect/"
	mux.HandleFunc("GET "+base+"auth", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("client_id") != testClient || q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || q.Get("scope") != "openid profile email" {
			http.Error(w, "bad authorisation request", 400)
			return
		}
		code := randomHex(8)
		p.codes[code] = [2]string{q.Get("code_challenge"), q.Get("nonce")}
		http.Redirect(w, r, q.Get("redirect_uri")+"?"+url.Values{"code": {code}, "state": {q.Get("state")}}.Encode(), http.StatusFound)
	})
	mux.HandleFunc("POST "+base+"token", func(w http.ResponseWriter, r *http.Request) {
		c, ok := p.codes[r.FormValue("code")]
		delete(p.codes, r.FormValue("code"))
		sum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
		if !ok || r.FormValue("grant_type") != "authorization_code" || r.FormValue("client_id") != testClient ||
			r.FormValue("client_secret") != testSecret || r.FormValue("redirect_uri") != "http://"+testHost+"/auth/callback" ||
			b64.EncodeToString(sum[:]) != c[0] {
			writeJSON(w, 400, map[string]string{"error": "invalid_grant", "error_description": idpRefusal})
			return
		}
		exp := p.now().Add(5 * time.Minute).Unix()
		access := map[string]any{"iss": p.issuer(), "sub": "u-1", "azp": testClient, "exp": exp, "preferred_username": "alex",
			"realm_access":    map[string]any{"roles": p.roles},
			"resource_access": map[string]any{testClient: map[string]any{"roles": p.client}, "account": map[string]any{"roles": []string{"view-profile"}}}}
		id := map[string]any{"iss": p.issuer(), "sub": "u-1", "aud": testClient, "exp": exp, "nonce": c[1], "name": "Alex Tester", "preferred_username": "alex"}
		if p.tweak != nil {
			p.tweak(access, id)
		}
		writeJSON(w, 200, map[string]string{"access_token": p.sign(access), "id_token": p.sign(id), "token_type": "Bearer"})
	})
	mux.HandleFunc("GET "+base+"certs", func(w http.ResponseWriter, _ *http.Request) {
		p.jwksHits++
		pub := p.key.PublicKey
		if p.hideKeys {
			writeJSON(w, 200, map[string]any{"keys": []any{}})
			return
		}
		writeJSON(w, 200, map[string]any{"keys": []map[string]string{{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": p.kid,
			"n": b64.EncodeToString(pub.N.Bytes()), "e": b64.EncodeToString(big.NewInt(int64(pub.E)).Bytes())}}})
	})
	p.srv = httptest.NewServer(mux)
	t.Cleanup(p.srv.Close)
	return p
}

// authApp is the app's own routes with a browser's cookie jar.
type authApp struct {
	t       *testing.T
	s       *Server
	mux     *http.ServeMux
	clock   time.Time
	cookies map[string]*http.Cookie // as last set
	jar     map[string]string
	bodies  []string
}

func testAuthState(issuer string, now func() time.Time) *authState {
	return &authState{issuer: issuer, internal: issuer, clientID: testClient, clientSecret: testSecret,
		redirect: "http://" + testHost + "/auth/callback", adminRole: "agent-flow-ui-admin",
		key: []byte("session-key-FAKE-not-a-real-key!"), client: &http.Client{Timeout: 5 * time.Second}, now: now}
}

func newAuthApp(t *testing.T) (*authApp, *fakeIdP) {
	app := &authApp{t: t, clock: time.Unix(1_800_000_000, 0), cookies: map[string]*http.Cookie{}, jar: map[string]string{}}
	now := func() time.Time { return app.clock }
	idp := newFakeIdP(t, now)
	app.s = &Server{Builder: &Builder{}, auth: testAuthState(idp.issuer(), now)}
	app.mux = http.NewServeMux()
	app.s.authRoutes(app.mux)
	return app, idp
}

func (a *authApp) do(method, target string, body string, headers map[string]string) *httptest.ResponseRecorder {
	a.t.Helper()
	r := httptest.NewRequest(method, "http://"+testHost+target, strings.NewReader(body))
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	for k, v := range a.jar {
		r.AddCookie(&http.Cookie{Name: k, Value: v})
	}
	w := httptest.NewRecorder()
	a.mux.ServeHTTP(w, r)
	for _, c := range w.Result().Cookies() {
		a.cookies[c.Name] = c
		if c.MaxAge < 0 {
			delete(a.jar, c.Name)
		} else {
			a.jar[c.Name] = c.Value
		}
	}
	a.bodies = append(a.bodies, w.Body.String())
	return w
}

// begin starts a sign-in and returns the callback URL the IdP sends the browser to.
func (a *authApp) begin(idp *fakeIdP, target string) *url.URL {
	a.t.Helper()
	w := a.do("GET", target, "", nil)
	if w.Code != http.StatusFound {
		a.t.Fatalf("login = %d %s", w.Code, w.Body)
	}
	loc := w.Header().Get("Location")
	if !strings.HasPrefix(loc, idp.issuer()+"/protocol/openid-connect/auth?") {
		a.t.Fatalf("login redirects to %q", loc)
	}
	browser := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := browser.Get(loc)
	if err != nil {
		a.t.Fatal(err)
	}
	res.Body.Close()
	back, err := url.Parse(res.Header.Get("Location"))
	if err != nil || res.StatusCode != http.StatusFound || back.Host != testHost || back.Path != "/auth/callback" {
		a.t.Fatalf("the IdP answered %d, Location %q", res.StatusCode, res.Header.Get("Location"))
	}
	return back
}

func (a *authApp) signIn(idp *fakeIdP, target string) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.do("GET", a.begin(idp, target).RequestURI(), "", nil)
}

type meAnswer struct {
	Configured bool   `json:"configured"`
	SignedIn   bool   `json:"signedIn"`
	Name       string `json:"name"`
	Admin      bool   `json:"admin"`
	CSRF       string `json:"csrf"`
}

func (a *authApp) me() meAnswer {
	a.t.Helper()
	w := a.do("GET", "/api/auth/me", "", nil)
	var m meAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil || w.Code != 200 {
		a.t.Fatalf("me = %d %s", w.Code, w.Body)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		a.t.Errorf("me Cache-Control = %q", w.Header().Get("Cache-Control"))
	}
	return m
}

// refused checks a callback that must not sign anyone in, and that its page
// carries nothing from the IdP.
func (a *authApp) refused(idp *fakeIdP, w *httptest.ResponseRecorder) {
	a.t.Helper()
	if w.Code < 400 {
		a.t.Errorf("callback = %d, want a refusal", w.Code)
	}
	if _, ok := a.jar[sessionCookie]; ok {
		a.t.Error("a session cookie was set")
	}
	if a.me().SignedIn {
		a.t.Error("signed in after a refused callback")
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		a.t.Errorf("error page Content-Type = %q", ct)
	}
	body := w.Body.String()
	for _, secret := range append([]string{idpRefusal, testSecret, "invalid_grant"}, idp.issued...) {
		if strings.Contains(body, secret) {
			a.t.Errorf("error page leaks %q", secret[:min(len(secret), 24)])
		}
	}
}

func TestAuthFlow(t *testing.T) {
	app, idp := newAuthApp(t)
	idp.roles = []string{"agent-flow-ui-admin", "offline_access"}

	if m := app.me(); !m.Configured || m.SignedIn || m.CSRF != "" {
		t.Fatalf("me before sign-in = %+v", m)
	}
	w := app.signIn(idp, "/auth/login?return=/gateways%3Ftab%3D1")
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/gateways?tab=1" {
		t.Fatalf("callback = %d to %q: %s", w.Code, w.Header().Get("Location"), w.Body)
	}
	c := app.cookies[sessionCookie]
	if c == nil || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/" || c.MaxAge != 8*3600 || c.Secure {
		t.Errorf("session cookie = %+v", c)
	}
	if l := app.cookies[loginCookie]; l == nil || l.MaxAge >= 0 {
		t.Errorf("login cookie not cleared: %+v", l)
	}
	m := app.me()
	if !m.SignedIn || m.Name != "Alex Tester" || !m.Admin || len(m.CSRF) < 16 {
		t.Errorf("me = %+v", m)
	}
	// Nothing from the IdP is kept in the cookie.
	payload, _ := b64.DecodeString(strings.Split(c.Value, ".")[0])
	var kept map[string]any
	if err := json.Unmarshal(payload, &kept); err != nil || len(kept) != 5 {
		t.Errorf("session payload = %s", payload)
	}
	for _, tok := range idp.issued {
		if strings.Contains(c.Value, tok) || bytes.Contains(payload, []byte(tok)) {
			t.Error("the session cookie carries a token")
		}
	}
	if idp.jwksHits != 1 {
		t.Errorf("JWKS fetched %d times, want 1", idp.jwksHits)
	}
}

func TestAuthLoginCookieAndReturn(t *testing.T) {
	app, idp := newAuthApp(t)
	w := app.do("GET", "/auth/login", "", nil)
	c := app.cookies[loginCookie]
	if c == nil || !c.HttpOnly || c.MaxAge != 600 || c.SameSite != http.SameSiteLaxMode {
		t.Fatalf("login cookie = %+v", c)
	}
	q, _ := url.Parse(w.Header().Get("Location"))
	if q.Query().Get("redirect_uri") != "http://"+testHost+"/auth/callback" || len(q.Query().Get("code_challenge")) != 43 || q.Query().Get("nonce") == "" || q.Query().Get("state") == "" {
		t.Errorf("authorisation request = %s", q.RawQuery)
	}
	for in, want := range map[string]string{"": "/", "/a/b": "/a/b", "//evil.example": "/", "https://evil.example/": "/", "/\\evil.example": "/", "gateways": "/"} {
		app.jar = map[string]string{}
		w := app.signIn(idp, "/auth/login?return="+url.QueryEscape(in))
		if got := w.Header().Get("Location"); w.Code != http.StatusFound || got != want {
			t.Errorf("return=%q: %d to %q, want %q", in, w.Code, got, want)
		}
	}
	// A login that took too long.
	back := app.begin(idp, "/auth/login")
	app.clock = app.clock.Add(11 * time.Minute)
	app.jar = map[string]string{loginCookie: app.jar[loginCookie]}
	app.refused(idp, app.do("GET", back.RequestURI(), "", nil))
}

func TestAuthSecureCookie(t *testing.T) {
	app, idp := newAuthApp(t)
	app.s.auth.redirect = "https://" + testHost + "/auth/callback"
	app.do("GET", "/auth/login", "", nil)
	if c := app.cookies[loginCookie]; c == nil || !c.Secure {
		t.Errorf("login cookie over https = %+v", c)
	}
	if c := app.s.auth.cookie(sessionCookie, "/", "x", sessionTTL); !c.Secure {
		t.Error("session cookie is not Secure when the redirect URL is https")
	}
	_ = idp
}

func TestAuthWrongState(t *testing.T) {
	app, idp := newAuthApp(t)
	back := app.begin(idp, "/auth/login")
	q := back.Query()
	q.Set("state", "0123456789abcdef0123456789abcdef")
	app.refused(idp, app.do("GET", "/auth/callback?"+q.Encode(), "", nil))

	// No login cookie at all.
	back = app.begin(idp, "/auth/login")
	app.jar = map[string]string{}
	app.refused(idp, app.do("GET", back.RequestURI(), "", nil))

	// A code the IdP refuses: its answer stays out of the page.
	back = app.begin(idp, "/auth/login")
	q = back.Query()
	q.Set("code", "not-a-code")
	app.refused(idp, app.do("GET", "/auth/callback?"+q.Encode(), "", nil))
}

func TestAuthTamperedSession(t *testing.T) {
	app, idp := newAuthApp(t)
	app.signIn(idp, "/auth/login")
	good := app.jar[sessionCookie]
	if m := app.me(); !m.SignedIn || m.Admin {
		t.Fatalf("me = %+v", m)
	}
	payload, sig, _ := strings.Cut(good, ".")
	raw, _ := b64.DecodeString(payload)
	forged := b64.EncodeToString(bytes.Replace(raw, []byte(`"admin":false`), []byte(`"admin":true`), 1))
	if forged == payload {
		t.Fatal("the payload was not changed")
	}
	otherKey := testAuthState(idp.issuer(), app.s.auth.now)
	otherKey.key = []byte("another-key-FAKE")
	var ses session
	app.s.auth.open("session", good, &ses)
	for name, v := range map[string]string{
		"payload changed":   forged + "." + sig,
		"signature dropped": payload,
		"empty signature":   payload + ".",
		"other key":         otherKey.seal("session", ses),
		"login purpose":     app.s.auth.seal("login", ses),
		"garbage":           "!!!.???",
	} {
		app.jar[sessionCookie] = v
		if m := app.me(); m.SignedIn || m.Admin || m.CSRF != "" {
			t.Errorf("%s: me = %+v", name, m)
		}
	}
	app.jar[sessionCookie] = good
	if !app.me().SignedIn {
		t.Error("the untouched cookie stopped working")
	}
}

func TestAuthExpiredSession(t *testing.T) {
	app, idp := newAuthApp(t)
	app.signIn(idp, "/auth/login")
	app.clock = app.clock.Add(8*time.Hour - time.Second)
	if !app.me().SignedIn {
		t.Fatal("signed out before 8 hours")
	}
	app.clock = app.clock.Add(time.Second)
	if app.me().SignedIn {
		t.Error("still signed in after 8 hours")
	}
}

func TestAuthTokenChecks(t *testing.T) {
	for name, tc := range map[string]struct {
		tweak func(access, id map[string]any)
		setup func(*fakeIdP)
	}{
		"wrong azp":         {tweak: func(a, _ map[string]any) { a["azp"] = "another-client" }},
		"no azp":            {tweak: func(a, _ map[string]any) { delete(a, "azp") }},
		"nonce mismatch":    {tweak: func(_, id map[string]any) { id["nonce"] = "0123456789abcdef" }},
		"no nonce":          {tweak: func(_, id map[string]any) { delete(id, "nonce") }},
		"wrong issuer":      {tweak: func(a, _ map[string]any) { a["iss"] = "https://evil.example/realms/test" }},
		"id wrong issuer":   {tweak: func(_, id map[string]any) { id["iss"] = "https://evil.example/realms/test" }},
		"id wrong audience": {tweak: func(_, id map[string]any) { id["aud"] = []string{"another-client"} }},
		"expired":           {tweak: func(a, _ map[string]any) { a["exp"] = int64(1_800_000_000 - 1) }},
		"no exp":            {tweak: func(a, _ map[string]any) { delete(a, "exp") }},
		"bad signature":     {setup: func(p *fakeIdP) { p.signer = testKeys()[1] }},
		"unknown key id":    {setup: func(p *fakeIdP) { p.signer, p.key, p.kid = testKeys()[1], testKeys()[1], "k9"; p.hideKeys = true }},
	} {
		t.Run(name, func(t *testing.T) {
			app, idp := newAuthApp(t)
			app.t = t
			idp.roles = []string{"agent-flow-ui-admin"}
			idp.tweak = tc.tweak
			if tc.setup != nil {
				tc.setup(idp)
			}
			app.refused(idp, app.signIn(idp, "/auth/login"))
		})
	}
}

func TestAuthUnsignedToken(t *testing.T) {
	app, idp := newAuthApp(t)
	a := app.s.auth
	good := idp.sign(map[string]any{"iss": idp.issuer(), "exp": app.clock.Unix() + 60, "azp": testClient})
	if _, err := a.verify(t.Context(), good); err != nil {
		t.Fatalf("a good token: %v", err)
	}
	parts := strings.Split(good, ".")
	none := b64.EncodeToString([]byte(`{"alg":"none","kid":"k1"}`))
	hs := b64.EncodeToString([]byte(`{"alg":"HS256","kid":"k1"}`))
	other := b64.EncodeToString([]byte(`{"iss":"` + idp.issuer() + `","exp":9999999999,"azp":"` + testClient + `"}`))
	for name, tok := range map[string]string{
		"alg none":       none + "." + parts[1] + ".",
		"alg HS256":      hs + "." + parts[1] + "." + parts[2],
		"claims swapped": parts[0] + "." + other + "." + parts[2],
		"two parts":      parts[0] + "." + parts[1],
		"empty":          "",
	} {
		if _, err := a.verify(t.Context(), tok); err == nil {
			t.Errorf("%s: accepted", name)
		} else if tok != "" && strings.Contains(err.Error(), tok) {
			t.Errorf("%s: the error quotes the token", name)
		}
	}
}

func TestAuthKeyRotation(t *testing.T) {
	app, idp := newAuthApp(t)
	app.signIn(idp, "/auth/login")
	if !app.me().SignedIn || idp.jwksHits != 1 {
		t.Fatalf("first sign-in: hits %d", idp.jwksHits)
	}
	app.jar = map[string]string{}
	app.signIn(idp, "/auth/login")
	if idp.jwksHits != 1 {
		t.Errorf("a known key was fetched again: hits %d", idp.jwksHits)
	}
	// The realm rotates its key: one refetch, and the sign-in still works.
	idp.key, idp.signer, idp.kid = testKeys()[1], testKeys()[1], "k2"
	app.jar = map[string]string{}
	app.signIn(idp, "/auth/login")
	if !app.me().SignedIn || idp.jwksHits != 2 {
		t.Errorf("after rotation: signedIn %v, hits %d", app.me().SignedIn, idp.jwksHits)
	}
}

func TestAuthRoles(t *testing.T) {
	for name, tc := range map[string]struct {
		realm, client []string
		admin         bool
	}{
		"realm role":      {realm: []string{"user", "agent-flow-ui-admin"}, admin: true},
		"client role":     {client: []string{"agent-flow-ui-admin"}, admin: true},
		"both":            {realm: []string{"agent-flow-ui-admin"}, client: []string{"agent-flow-ui-admin"}, admin: true},
		"other roles":     {realm: []string{"user", "admin", "agent-flow-ui-admin-not"}, client: []string{"viewer"}},
		"no roles at all": {},
	} {
		t.Run(name, func(t *testing.T) {
			app, idp := newAuthApp(t)
			app.t = t
			idp.roles, idp.client = tc.realm, tc.client
			app.signIn(idp, "/auth/login")
			if m := app.me(); !m.SignedIn || m.Admin != tc.admin {
				t.Errorf("me = %+v, want admin %v", m, tc.admin)
			}
		})
	}
	// The role of another client does not count, and the name falls back.
	app, idp := newAuthApp(t)
	idp.tweak = func(a, id map[string]any) {
		a["resource_access"] = map[string]any{"another-client": map[string]any{"roles": []string{"agent-flow-ui-admin"}}}
		delete(id, "name")
	}
	app.signIn(idp, "/auth/login")
	if m := app.me(); !m.SignedIn || m.Admin || m.Name != "alex" {
		t.Errorf("me = %+v", m)
	}
	// A configured role name is honoured.
	app, idp = newAuthApp(t)
	app.s.auth.adminRole = "gateway-editor"
	idp.roles = []string{"gateway-editor"}
	app.signIn(idp, "/auth/login")
	if m := app.me(); !m.Admin {
		t.Errorf("me = %+v", m)
	}
}

func TestAuthInternalIssuer(t *testing.T) {
	// The browser-facing issuer is not reachable from here: the back channel
	// goes to the internal one, and a token naming either is accepted.
	app, idp := newAuthApp(t)
	app.s.auth.issuer = "https://keycloak.test:8455/realms/test"
	w := app.do("GET", "/auth/login", "", nil)
	loc := w.Header().Get("Location")
	if !strings.HasPrefix(loc, "https://keycloak.test:8455/realms/test/protocol/openid-connect/auth?") {
		t.Fatalf("login redirects to %q", loc)
	}
	browser := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for _, iss := range []string{"https://keycloak.test:8455/realms/test", idp.issuer()} {
		idp.tweak = func(a, id map[string]any) { a["iss"], id["iss"] = iss, iss }
		app.jar = map[string]string{}
		w := app.do("GET", "/auth/login", "", nil)
		res, err := browser.Get(strings.Replace(w.Header().Get("Location"), "https://keycloak.test:8455", idp.srv.URL, 1))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		back, _ := url.Parse(res.Header.Get("Location"))
		if w := app.do("GET", back.RequestURI(), "", nil); w.Code != http.StatusFound || !app.me().SignedIn {
			t.Errorf("iss %s: callback = %d %s", iss, w.Code, w.Body)
		}
	}
}

func TestAuthNotConfigured(t *testing.T) {
	for _, k := range []string{"AUTH_ISSUER", "AUTH_INTERNAL_ISSUER", "AUTH_CLIENT_ID", "AUTH_CLIENT_SECRET", "AUTH_REDIRECT_URL", "AUTH_ADMIN_ROLE", "AUTH_SESSION_KEY"} {
		t.Setenv(k, "")
	}
	s := &Server{Builder: &Builder{}}
	mux := http.NewServeMux()
	s.authRoutes(mux)
	if s.auth == nil || s.auth.configured() || len(s.auth.key) != 32 || s.auth.adminRole != "agent-flow-ui-admin" {
		t.Fatalf("auth state = %+v", s.auth)
	}
	get := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		return w
	}
	if w := get("/api/auth/me"); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"configured":false,"signedIn":false,"name":"","admin":false}` {
		t.Errorf("me = %d %s", w.Code, w.Body)
	}
	for _, p := range []string{"/auth/login", "/auth/callback?code=x&state=y"} {
		if w := get(p); w.Code != http.StatusServiceUnavailable {
			t.Errorf("%s = %d", p, w.Code)
		}
	}

	t.Setenv("AUTH_ISSUER", "https://keycloak.test:8455/realms/sample-realm/")
	t.Setenv("AUTH_CLIENT_ID", testClient)
	t.Setenv("AUTH_REDIRECT_URL", "https://flow.test/auth/callback")
	t.Setenv("AUTH_SESSION_KEY", "session-key-FAKE-not-a-real-key")
	a, b := newAuthState(), newAuthState()
	if !a.configured() || a.issuer != "https://keycloak.test:8455/realms/sample-realm" || a.internal != a.issuer || !a.secure() {
		t.Errorf("auth state from env = %+v", a)
	}
	if !bytes.Equal(a.key, b.key) || len(a.key) != 32 {
		t.Error("AUTH_SESSION_KEY does not give a stable key")
	}
	t.Setenv("AUTH_INTERNAL_ISSUER", "http://login.example:8080/realms/sample-realm")
	if got := newAuthState().internal; got != "http://login.example:8080/realms/sample-realm" {
		t.Errorf("internal issuer = %q", got)
	}
}

// cookieFor mints a session the way the callback does.
func cookieFor(a *authState, ses session) string {
	if ses.Exp == 0 {
		ses.Exp = a.now().Add(sessionTTL).Unix()
	}
	return a.seal("session", ses)
}

func TestAuthAdminOrder(t *testing.T) {
	now := func() time.Time { return time.Unix(1_800_000_000, 0) }
	a := testAuthState("https://keycloak.test/realms/test", now)
	reached, read := 0, int64(0)
	h := a.admin(func(w http.ResponseWriter, r *http.Request) {
		reached++
		var buf bytes.Buffer
		read, _ = buf.ReadFrom(r.Body)
		if sessionOf(r).Name != "Ada Admin" {
			t.Errorf("the handler sees session %+v", sessionOf(r))
		}
		w.WriteHeader(http.StatusNoContent)
	})
	admin := cookieFor(a, session{Sub: "u-1", Name: "Ada Admin", Admin: true, CSRF: "csrf-FAKE-admin"})
	plain := cookieFor(a, session{Sub: "u-2", Name: "Vic Viewer", CSRF: "csrf-FAKE-viewer"})
	call := func(ct, origin, cookie, csrf string, body int) (int, string) {
		r := httptest.NewRequest("POST", "http://"+testHost+"/api/gateways", strings.NewReader(strings.Repeat("x", body)))
		for k, v := range map[string]string{"Content-Type": ct, "Origin": origin, "X-CSRF-Token": csrf} {
			if v != "" {
				r.Header.Set(k, v)
			}
		}
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
		}
		w := httptest.NewRecorder()
		h(w, r)
		var e struct{ Error string }
		_ = json.Unmarshal(w.Body.Bytes(), &e)
		return w.Code, e.Error
	}
	const js, here, there = "application/json", "http://" + testHost, "https://evil.example"

	// Each case is wrong in every later way too, so the answer shows the order.
	a.issuer = ""
	if code, msg := call("text/plain", there, "", "", 0); code != 503 || msg != "sign-in is not configured (see connect-auth.sh)" {
		t.Errorf("not configured: %d %q", code, msg)
	}
	if code, _ := call(js, here, admin, "csrf-FAKE-admin", 0); code != 503 {
		t.Errorf("not configured, all else right: %d", code)
	}
	a.issuer = "https://keycloak.test/realms/test"
	for _, tc := range []struct {
		name, ct, origin, cookie, csrf string
		code                           int
		msg                            string
	}{
		{"content type", "application/x-www-form-urlencoded", there, "", "", 415, "application/json required"},
		{"no content type", "", there, "", "", 415, "application/json required"},
		{"cross origin", js, there, "", "", 403, "cross-origin request refused"},
		{"cross origin, signed in", js, there, admin, "csrf-FAKE-admin", 403, "cross-origin request refused"},
		{"no session", js, here, "", "csrf-FAKE-admin", 401, "sign in required"},
		{"bad session", js, "", admin + "x", "csrf-FAKE-admin", 401, "sign in required"},
		{"not admin", js, here, plain, "", 403, "this action requires an administrator"},
		{"not admin, right CSRF", js, here, plain, "csrf-FAKE-viewer", 403, "this action requires an administrator"},
		{"no CSRF", js, here, admin, "", 403, "CSRF token missing or wrong"},
		{"wrong CSRF", js, here, admin, "csrf-FAKE-viewer", 403, "CSRF token missing or wrong"},
	} {
		if code, msg := call(tc.ct, tc.origin, tc.cookie, tc.csrf, 0); code != tc.code || msg != tc.msg {
			t.Errorf("%s: %d %q, want %d %q", tc.name, code, msg, tc.code, tc.msg)
		}
	}
	if reached != 0 {
		t.Fatalf("the handler ran %d times for refused requests", reached)
	}
	if code, _ := call(js+"; charset=utf-8", here, admin, "csrf-FAKE-admin", 100); code != 204 || reached != 1 || read != 100 {
		t.Errorf("admin: %d, reached %d, read %d", code, reached, read)
	}
	if code, _ := call(js, "", admin, "csrf-FAKE-admin", 0); code != 204 {
		t.Errorf("admin without an Origin header: %d", code)
	}
	// The body is capped at 32 KiB.
	if call(js, here, admin, "csrf-FAKE-admin", 40<<10); read != 32<<10 {
		t.Errorf("read %d bytes of a 40 KiB body", read)
	}
}

func TestAuthLogout(t *testing.T) {
	app, idp := newAuthApp(t)
	app.s.auth.issuer = "https://keycloak.test:8455/realms/test"
	app.s.auth.internal = idp.issuer()
	idp.tweak = func(a, id map[string]any) {
		a["iss"], id["iss"] = "https://keycloak.test:8455/realms/test", "https://keycloak.test:8455/realms/test"
	}
	back := func() string {
		w := app.do("GET", "/auth/login", "", nil)
		browser := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, err := browser.Get(strings.Replace(w.Header().Get("Location"), "https://keycloak.test:8455", idp.srv.URL, 1))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		u, _ := url.Parse(res.Header.Get("Location"))
		return u.RequestURI()
	}
	if w := app.do("POST", "/auth/logout", "", nil); w.Code != 401 {
		t.Errorf("logout without a session = %d", w.Code)
	}
	app.do("GET", back(), "", nil)
	m := app.me()
	if !m.SignedIn {
		t.Fatal("not signed in")
	}
	if w := app.do("POST", "/auth/logout", "", nil); w.Code != 403 || !app.me().SignedIn {
		t.Errorf("logout without the CSRF header = %d", w.Code)
	}
	if w := app.do("POST", "/auth/logout", "", map[string]string{"X-CSRF-Token": m.CSRF, "Origin": "https://evil.example"}); w.Code != 403 || !app.me().SignedIn {
		t.Errorf("cross-origin logout = %d", w.Code)
	}
	w := app.do("POST", "/auth/logout", "", map[string]string{"X-CSRF-Token": m.CSRF, "Origin": "http://" + testHost})
	var out struct{ LogoutURL string }
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	want := "https://keycloak.test:8455/realms/test/protocol/openid-connect/logout?client_id=agent-flow-ui&post_logout_redirect_uri=http%3A%2F%2Fflow.test%2F"
	if w.Code != 200 || out.LogoutURL != want {
		t.Errorf("logout = %d %s\nwant logoutUrl %s", w.Code, w.Body, want)
	}
	if c := app.cookies[sessionCookie]; c.MaxAge >= 0 || c.Value != "" {
		t.Errorf("session cookie not cleared: %+v", c)
	}
	if app.me().SignedIn {
		t.Error("still signed in after logout")
	}
}
