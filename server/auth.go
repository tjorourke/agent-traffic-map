package main

// Sign-in with OpenID Connect against Keycloak, and the session that guards the
// write endpoints. Reads stay open. The browser holds a signed cookie; the
// identity provider's tokens stay on this server (auth_sessions.go).

import (
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookie = "afui_session"
	loginCookie   = "afui_login"
	sessionTTL    = 8 * time.Hour
	loginTTL      = 10 * time.Minute
	writeBodyMax  = 32 << 10
)

var b64 = base64.RawURLEncoding

type authState struct {
	issuer         string // the realm as the browser reaches it
	internal       string // the realm as this server reaches it
	clientID       string
	clientSecret   string
	redirect       string
	adminRole      string
	approverGroup  string
	mobileClientID string
	key            []byte // signs the cookies

	client *http.Client
	now    func() time.Time

	tokMu     sync.Mutex
	tokens    map[string]userTokens
	tokenFile string

	// gw replaces the cluster client in tests. gwMu makes gateway writes one at a
	// time, so a Secret and its registry entry are written as a pair.
	gw   gatewayStore
	gwMu sync.Mutex

	mu   sync.Mutex
	keys map[string]*rsa.PublicKey
}

func newAuthState() *authState {
	a := &authState{
		issuer:         strings.TrimRight(os.Getenv("AUTH_ISSUER"), "/"),
		clientID:       os.Getenv("AUTH_CLIENT_ID"),
		clientSecret:   os.Getenv("AUTH_CLIENT_SECRET"),
		redirect:       os.Getenv("AUTH_REDIRECT_URL"),
		adminRole:      env("AUTH_ADMIN_ROLE", "agent-flow-ui-admin"),
		approverGroup:  env("AUTH_APPROVER_GROUP", "solo-team-agent-creators"),
		mobileClientID: env("AUTH_MOBILE_CLIENT_ID", "agent-flow-mobile"),
		client:         &http.Client{CheckRedirect: followSameHost, Timeout: 10 * time.Second},
		now:            time.Now,
		tokens:         map[string]userTokens{},
	}
	a.internal = strings.TrimRight(env("AUTH_INTERNAL_ISSUER", a.issuer), "/")
	if k := os.Getenv("AUTH_SESSION_KEY"); k != "" {
		sum := sha256.Sum256([]byte(k))
		a.key = sum[:]
	} else {
		// Sessions end when the server restarts.
		a.key = make([]byte, 32)
		_, _ = rand.Read(a.key)
	}
	return a
}

func (a *authState) configured() bool {
	return a.issuer != "" && a.clientID != "" && a.redirect != ""
}

// origin is the scheme and host of the identity provider as the browser reaches it,
// or nothing when sign-in is not set up or the address is not a plain web origin.
func (a *authState) origin() string {
	if a == nil || !a.configured() {
		return ""
	}
	u, err := url.Parse(a.issuer)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || strings.ContainsAny(u.Host, " ;,'\"") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func (a *authState) secure() bool { return strings.HasPrefix(a.redirect, "https://") }

// ---- signed cookies ----

func (a *authState) mac(purpose, payload string) []byte {
	h := hmac.New(sha256.New, a.key)
	h.Write([]byte(purpose + "." + payload))
	return h.Sum(nil)
}

// seal is base64url(JSON) "." base64url(HMAC-SHA256). The purpose keeps a login
// cookie from passing as a session.
func (a *authState) seal(purpose string, v any) string {
	b, _ := json.Marshal(v)
	p := b64.EncodeToString(b)
	return p + "." + b64.EncodeToString(a.mac(purpose, p))
}

func (a *authState) open(purpose, raw string, v any) bool {
	p, sig, ok := strings.Cut(raw, ".")
	got, err := b64.DecodeString(sig)
	if !ok || err != nil || !hmac.Equal(got, a.mac(purpose, p)) {
		return false
	}
	b, err := b64.DecodeString(p)
	return err == nil && json.Unmarshal(b, v) == nil
}

type session struct {
	Sub   string `json:"sub"`
	Name  string `json:"name"`
	Admin bool   `json:"admin"`
	CSRF  string `json:"csrf"`
	Exp   int64  `json:"exp"`
}

type userTokens struct {
	Access     string
	Refresh    string
	Exp        int64
	Approver   bool
	Groups     []string
	SessionExp int64
}

type authIdentity struct {
	Sub         string
	Name        string
	Admin       bool
	Approver    bool
	Groups      []string
	AccessToken string
	ViaBearer   bool
}

// login is what a sign-in in progress has to remember until the callback.
type login struct {
	State    string `json:"state"`
	Nonce    string `json:"nonce"`
	Verifier string `json:"verifier"`
	Return   string `json:"return"`
	Exp      int64  `json:"exp"`
}

func (a *authState) cookie(name, path, value string, ttl time.Duration) *http.Cookie {
	c := &http.Cookie{Name: name, Value: value, Path: path, HttpOnly: true, Secure: a.secure(), SameSite: http.SameSiteLaxMode, MaxAge: int(ttl / time.Second)}
	if ttl <= 0 {
		c.Value, c.MaxAge = "", -1
	}
	return c
}

// session returns the signed-in user, or nil.
func (a *authState) session(r *http.Request) *session {
	c, err := r.Cookie(sessionCookie)
	if err != nil || !a.configured() {
		return nil
	}
	var s session
	if !a.open("session", c.Value, &s) || s.CSRF == "" || a.now().Unix() >= s.Exp {
		return nil
	}
	return &s
}

type sessionKey struct{}

// sessionOf is the session the admin middleware let through.
func sessionOf(r *http.Request) *session {
	if s, ok := r.Context().Value(sessionKey{}).(*session); ok {
		return s
	}
	return &session{}
}

func sameOrigin(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && u.Host == r.Host
}

// admin guards a write: signed in, with the admin role, from this origin and
// carrying the session's CSRF token.
func (a *authState) admin(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.configured() {
			fail(w, http.StatusServiceUnavailable, errors.New("sign-in is not configured (see connect-auth.sh)"))
			return
		}
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			fail(w, http.StatusUnsupportedMediaType, errors.New("application/json required"))
			return
		}
		if !sameOrigin(r) {
			fail(w, http.StatusForbidden, errors.New("cross-origin request refused"))
			return
		}
		ses := a.session(r)
		if ses == nil {
			fail(w, http.StatusUnauthorized, errors.New("sign in required"))
			return
		}
		if !ses.Admin {
			fail(w, http.StatusForbidden, errors.New("this action requires an administrator"))
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(ses.CSRF)) != 1 {
			fail(w, http.StatusForbidden, errors.New("CSRF token missing or wrong"))
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, writeBodyMax)
		h(w, r.WithContext(context.WithValue(r.Context(), sessionKey{}, ses)))
	}
}

// ---- routes ----

func (s *Server) authRoutes(mux *http.ServeMux) {
	if s.auth == nil {
		s.auth = newAuthState()
	}
	a := s.auth
	mux.HandleFunc("GET /auth/login", a.login)
	mux.HandleFunc("GET /auth/callback", a.callback)
	mux.HandleFunc("POST /auth/logout", a.logout)
	mux.HandleFunc("GET /api/auth/me", a.me)

	mux.HandleFunc("GET /api/gateways", s.listGateways)
	mux.HandleFunc("POST /api/gateways/test", a.admin(s.testGateway))
	mux.HandleFunc("POST /api/gateways", a.admin(s.createGateway))
	mux.HandleFunc("PUT /api/gateways/{name}", a.admin(s.updateGateway))
	mux.HandleFunc("DELETE /api/gateways/{name}", a.admin(s.deleteGateway))
}

// returnPath keeps a path on this site and nothing else.
func returnPath(p string) string {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\\r\n\t") {
		return "/"
	}
	return p
}

// authPage is the plain answer to a sign-in that did not work. The reason is one
// of ours: nothing from the identity provider and no token is written to it.
func authPage(w http.ResponseWriter, status int, reason string, detail error) {
	if detail != nil {
		log.Printf("auth: %s: %v", reason, detail)
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	fmt.Fprintf(w, "Sign-in failed: %s.\n\nGo back to the app and try again.\n", reason)
}

func (a *authState) login(w http.ResponseWriter, r *http.Request) {
	if !a.configured() {
		authPage(w, http.StatusServiceUnavailable, "sign-in is not configured (see connect-auth.sh)", nil)
		return
	}
	l := login{State: randomHex(16), Nonce: randomHex(16), Verifier: randomHex(32),
		Return: returnPath(r.URL.Query().Get("return")), Exp: a.now().Add(loginTTL).Unix()}
	challenge := sha256.Sum256([]byte(l.Verifier))
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {a.clientID},
		"redirect_uri":          {a.redirect},
		"scope":                 {"openid profile email"},
		"state":                 {l.State},
		"nonce":                 {l.Nonce},
		"code_challenge":        {b64.EncodeToString(challenge[:])},
		"code_challenge_method": {"S256"},
	}
	http.SetCookie(w, a.cookie(loginCookie, "/auth", a.seal("login", l), loginTTL))
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, a.issuer+"/protocol/openid-connect/auth?"+q.Encode(), http.StatusFound)
}

func (a *authState) callback(w http.ResponseWriter, r *http.Request) {
	if !a.configured() {
		authPage(w, http.StatusServiceUnavailable, "sign-in is not configured (see connect-auth.sh)", nil)
		return
	}
	var l login
	c, err := r.Cookie(loginCookie)
	http.SetCookie(w, a.cookie(loginCookie, "/auth", "", 0))
	if err != nil || !a.open("login", c.Value, &l) || a.now().Unix() >= l.Exp {
		authPage(w, http.StatusBadRequest, "the sign-in was not started here, or took too long", nil)
		return
	}
	q := r.URL.Query()
	if subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(l.State)) != 1 {
		authPage(w, http.StatusBadRequest, "the answer does not belong to this sign-in", nil)
		return
	}
	if q.Get("code") == "" {
		authPage(w, http.StatusBadRequest, "the identity provider did not sign you in", nil)
		return
	}
	access, id, refresh, exp, err := a.exchange(r.Context(), q.Get("code"), l.Verifier)
	if err != nil {
		authPage(w, http.StatusBadGateway, "the identity provider did not accept the code", err)
		return
	}
	ac, err := a.verify(r.Context(), access)
	if err == nil && str(ac, "azp") != a.clientID {
		err = errors.New("azp is not this client")
	}
	if err != nil {
		authPage(w, http.StatusForbidden, "the access token was not accepted", err)
		return
	}
	ic, err := a.verify(r.Context(), id)
	if err == nil && !audience(ic, a.clientID) {
		err = errors.New("aud is not this client")
	}
	if err == nil && subtle.ConstantTimeCompare([]byte(str(ic, "nonce")), []byte(l.Nonce)) != 1 {
		err = errors.New("nonce mismatch")
	}
	if err != nil {
		authPage(w, http.StatusForbidden, "the ID token was not accepted", err)
		return
	}
	// Both tokens were issued for this sign-in and have been verified.
	groups := tokenGroups(ac)
	for _, g := range tokenGroups(ic) {
		if !slices.Contains(groups, g) {
			groups = append(groups, g)
		}
	}
	approver := a.hasApproverGroup(groups)
	ses := session{
		Sub:   orDefault(str(ic, "sub"), str(ac, "sub")),
		Admin: slices.Contains(tokenRoles(ac, a.clientID), a.adminRole),
		CSRF:  randomHex(16),
		Exp:   a.now().Add(sessionTTL).Unix(),
	}
	for _, v := range []string{str(ic, "name"), str(ac, "name"), str(ic, "preferred_username"), str(ac, "preferred_username"), ses.Sub} {
		if ses.Name == "" {
			ses.Name = v
		}
	}
	a.storeTokens(ses.CSRF, userTokens{Access: access, Refresh: refresh, Exp: exp, Approver: approver, Groups: groups, SessionExp: ses.Exp})
	http.SetCookie(w, a.cookie(sessionCookie, "/", a.seal("session", ses), sessionTTL))
	log.Printf("auth: %q signed in (admin=%v approver=%v)", ses.Name, ses.Admin, approver)
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, returnPath(l.Return), http.StatusFound)
}

func (a *authState) logout(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		fail(w, http.StatusForbidden, errors.New("cross-origin request refused"))
		return
	}
	ses := a.session(r)
	if ses == nil {
		fail(w, http.StatusUnauthorized, errors.New("sign in required"))
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(ses.CSRF)) != 1 {
		fail(w, http.StatusForbidden, errors.New("CSRF token missing or wrong"))
		return
	}
	a.deleteTokens(ses.CSRF)
	http.SetCookie(w, a.cookie(sessionCookie, "/", "", 0))
	back := "/"
	if u, err := url.Parse(a.redirect); err == nil && u.Host != "" {
		back = u.Scheme + "://" + u.Host + "/"
	}
	q := url.Values{"client_id": {a.clientID}, "post_logout_redirect_uri": {back}}
	writeJSON(w, 200, map[string]string{"logoutUrl": a.issuer + "/protocol/openid-connect/logout?" + q.Encode()})
}

func (a *authState) me(w http.ResponseWriter, r *http.Request) {
	out := struct {
		Configured             bool   `json:"configured"`
		SignedIn               bool   `json:"signedIn"`
		Name                   string `json:"name"`
		Admin                  bool   `json:"admin"`
		Approver               bool   `json:"approver,omitempty"`
		ApprovalSessionExpired bool   `json:"approvalSessionExpired,omitempty"`
		ApproverGroup          string `json:"approverGroup,omitempty"`
		MobileClientID         string `json:"mobileClientId,omitempty"`
		CSRF                   string `json:"csrf,omitempty"`
		AdminRole              string `json:"adminRole,omitempty"`
		// Where the browser is sent to sign in. It is public (the redirect shows it), and
		// the page asks it for an answer first so that an unreachable provider is reported.
		Issuer string `json:"issuer,omitempty"`
	}{Configured: a.configured()}
	if out.Configured {
		out.AdminRole = a.adminRole
		out.ApproverGroup = a.approverGroup
		out.MobileClientID = a.mobileClientID
		if a.origin() != "" {
			out.Issuer = a.issuer
		}
	}
	if ses := a.session(r); ses != nil {
		a.tokMu.Lock()
		t, ok := a.tokens[ses.CSRF]
		a.tokMu.Unlock()
		out.SignedIn, out.Name, out.Admin, out.Approver, out.CSRF = true, ses.Name, ses.Admin, t.Approver, ses.CSRF
		out.ApprovalSessionExpired = !ok || t.Access == ""
	}
	writeJSON(w, 200, out)
}

// ---- the identity provider ----

// exchange trades the code for tokens on the back channel. The provider's answer
// to a refusal is not passed on.
func (a *authState) exchange(ctx context.Context, code, verifier string) (access, id, refresh string, exp int64, err error) {
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {a.redirect},
		"client_id":     {a.clientID},
		"code_verifier": {verifier},
	}
	if a.clientSecret != "" {
		form.Set("client_secret", a.clientSecret)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.internal+"/protocol/openid-connect/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", "", "", 0, errors.New("bad token URL")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := a.client.Do(req)
	if err != nil {
		return "", "", "", 0, errors.New("token endpoint not reachable")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil || res.StatusCode != 200 {
		return "", "", "", 0, fmt.Errorf("token endpoint answered %d", res.StatusCode)
	}
	var t struct {
		Access    string `json:"access_token"`
		ID        string `json:"id_token"`
		Refresh   string `json:"refresh_token"`
		ExpiresIn int64  `json:"expires_in"`
	}
	if json.Unmarshal(body, &t) != nil || t.Access == "" || t.ID == "" {
		return "", "", "", 0, errors.New("token endpoint answered without both tokens")
	}
	expAt := a.now().Unix() + 300
	if t.ExpiresIn > 0 {
		expAt = a.now().Unix() + t.ExpiresIn
	}
	return t.Access, t.ID, t.Refresh, expAt, nil
}

func (a *authState) refreshAccess(ctx context.Context, refresh string) (userTokens, error) {
	if refresh == "" {
		return userTokens{}, errors.New("no refresh token")
	}
	form := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {refresh},
		"client_id":     {a.clientID},
	}
	if a.clientSecret != "" {
		form.Set("client_secret", a.clientSecret)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.internal+"/protocol/openid-connect/token", strings.NewReader(form.Encode()))
	if err != nil {
		return userTokens{}, errors.New("bad token URL")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := a.client.Do(req)
	if err != nil {
		return userTokens{}, errors.New("token endpoint not reachable")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil || res.StatusCode != 200 {
		return userTokens{}, fmt.Errorf("token refresh answered %d", res.StatusCode)
	}
	var t struct {
		Access    string `json:"access_token"`
		Refresh   string `json:"refresh_token"`
		ExpiresIn int64  `json:"expires_in"`
	}
	if json.Unmarshal(body, &t) != nil || t.Access == "" {
		return userTokens{}, errors.New("token refresh returned no access token")
	}
	if t.Refresh == "" {
		t.Refresh = refresh
	}
	expAt := a.now().Unix() + 300
	if t.ExpiresIn > 0 {
		expAt = a.now().Unix() + t.ExpiresIn
	}
	return userTokens{Access: t.Access, Refresh: t.Refresh, Exp: expAt}, nil
}

func (a *authState) storeTokens(sid string, t userTokens) {
	if sid == "" {
		return
	}
	a.tokMu.Lock()
	defer a.tokMu.Unlock()
	if a.tokens == nil {
		a.tokens = map[string]userTokens{}
	}
	a.tokens[sid] = t
	a.saveSessionsLocked()
}

func (a *authState) deleteTokens(sid string) {
	if sid == "" {
		return
	}
	a.tokMu.Lock()
	defer a.tokMu.Unlock()
	delete(a.tokens, sid)
	a.saveSessionsLocked()
}

func (a *authState) sessionAccessToken(ctx context.Context, sid string) (string, bool, []string, error) {
	if sid == "" {
		return "", false, nil, errors.New("session token missing; please sign in again")
	}
	a.tokMu.Lock()
	t, ok := a.tokens[sid]
	a.tokMu.Unlock()
	if !ok || t.Access == "" {
		return "", false, nil, errors.New("session expired; please sign in again")
	}
	if a.now().Unix() < t.Exp-30 {
		return t.Access, t.Approver, t.Groups, nil
	}
	refreshed, err := a.refreshAccess(ctx, t.Refresh)
	if err != nil {
		return "", false, nil, errors.New("session token expired; please sign in again")
	}
	refreshed.Approver = t.Approver
	refreshed.Groups = t.Groups
	refreshed.SessionExp = t.SessionExp
	// A sign-out while the refresh was in flight must stay signed out.
	a.tokMu.Lock()
	_, still := a.tokens[sid]
	if still {
		a.tokens[sid] = refreshed
		a.saveSessionsLocked()
	}
	a.tokMu.Unlock()
	if !still {
		return "", false, nil, errors.New("session expired; please sign in again")
	}
	return refreshed.Access, refreshed.Approver, refreshed.Groups, nil
}

func tokenGroups(claims map[string]any) []string {
	var out []string
	raw, ok := claims["groups"].([]any)
	if !ok {
		return out
	}
	for _, v := range raw {
		if s, ok := v.(string); ok {
			s = strings.TrimPrefix(strings.TrimSpace(s), "/")
			if s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func (a *authState) hasApproverGroup(groups []string) bool {
	want := strings.TrimPrefix(strings.TrimSpace(a.approverGroup), "/")
	if want == "" {
		return false
	}
	return slices.Contains(groups, want)
}

func (a *authState) allowedBearerClient(azp string) bool {
	if azp == "" {
		return false
	}
	if azp == a.clientID || (a.mobileClientID != "" && azp == a.mobileClientID) || azp == "kagent-enterprise" {
		return true
	}
	for _, extra := range strings.Split(os.Getenv("AUTH_ALLOWED_CLIENTS"), ",") {
		if strings.TrimSpace(extra) == azp {
			return true
		}
	}
	return false
}

func (a *authState) authenticateApprover(r *http.Request, requireCSRF bool) (*authIdentity, int, error) {
	if a == nil || !a.configured() {
		return nil, http.StatusServiceUnavailable, errors.New("sign-in is not configured")
	}
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		raw := strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
		if raw == "" {
			return nil, http.StatusUnauthorized, errors.New("bearer token missing")
		}
		claims, err := a.verify(r.Context(), raw)
		if err != nil {
			return nil, http.StatusUnauthorized, errors.New("invalid or expired bearer token")
		}
		if !a.allowedBearerClient(str(claims, "azp")) {
			return nil, http.StatusForbidden, errors.New("token client is not permitted")
		}
		groups := tokenGroups(claims)
		name := str(claims, "name")
		if name == "" {
			name = str(claims, "preferred_username")
		}
		if name == "" {
			name = str(claims, "sub")
		}
		return &authIdentity{
			Sub:         str(claims, "sub"),
			Name:        name,
			Admin:       slices.Contains(tokenRoles(claims, a.clientID), a.adminRole),
			Approver:    a.hasApproverGroup(groups),
			Groups:      groups,
			AccessToken: raw,
			ViaBearer:   true,
		}, http.StatusOK, nil
	}
	ses := a.session(r)
	if ses == nil {
		return nil, http.StatusUnauthorized, errors.New("sign in required")
	}
	if requireCSRF {
		if !sameOrigin(r) {
			return nil, http.StatusForbidden, errors.New("cross-origin request refused")
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(ses.CSRF)) != 1 {
			return nil, http.StatusForbidden, errors.New("CSRF token missing or wrong")
		}
	}
	tok, approver, groups, err := a.sessionAccessToken(r.Context(), ses.CSRF)
	if err != nil {
		return nil, http.StatusUnauthorized, err
	}
	return &authIdentity{
		Sub:         ses.Sub,
		Name:        ses.Name,
		Admin:       ses.Admin,
		Approver:    approver,
		Groups:      groups,
		AccessToken: tok,
		ViaBearer:   false,
	}, http.StatusOK, nil
}

// fetchKeys reads the realm's RSA signing keys.
func (a *authState) fetchKeys(ctx context.Context) (map[string]*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.internal+"/protocol/openid-connect/certs", nil)
	if err != nil {
		return nil, errors.New("bad JWKS URL")
	}
	res, err := a.client.Do(req)
	if err != nil {
		return nil, errors.New("JWKS not reachable")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil || res.StatusCode != 200 {
		return nil, fmt.Errorf("JWKS answered %d", res.StatusCode)
	}
	var set struct {
		Keys []struct {
			Kty string `json:"kty"`
			Kid string `json:"kid"`
			Use string `json:"use"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if json.Unmarshal(body, &set) != nil {
		return nil, errors.New("JWKS is not JSON")
	}
	out := map[string]*rsa.PublicKey{}
	for _, k := range set.Keys {
		n, err1 := b64.DecodeString(k.N)
		e, err2 := b64.DecodeString(k.E)
		if k.Kty != "RSA" || k.Kid == "" || (k.Use != "" && k.Use != "sig") || err1 != nil || err2 != nil || len(e) == 0 || len(e) > 4 {
			continue
		}
		pub := &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
		if pub.N.BitLen() >= 2048 && pub.E >= 3 && pub.E%2 == 1 {
			out[k.Kid] = pub
		}
	}
	return out, nil
}

// signingKey answers from the cache, and asks the realm once for a key id it
// has not seen.
func (a *authState) signingKey(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if k := a.keys[kid]; k != nil {
		return k, nil
	}
	keys, err := a.fetchKeys(ctx)
	if err != nil {
		return nil, err
	}
	a.keys = keys
	if k := keys[kid]; k != nil {
		return k, nil
	}
	return nil, errors.New("signed with a key the realm does not list")
}

func jwtPart(p string, v any) error {
	b, err := b64.DecodeString(strings.TrimRight(p, "="))
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// verify checks a token's RS256 signature against the realm's keys, its expiry
// and its issuer, and returns the claims. Its errors never quote the token.
func (a *authState) verify(ctx context.Context, raw string) (map[string]any, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return nil, errors.New("not a signed JWT")
	}
	var h struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if jwtPart(parts[0], &h) != nil {
		return nil, errors.New("unreadable JWT header")
	}
	if h.Alg != "RS256" || h.Kid == "" {
		return nil, errors.New("not RS256 with a key id")
	}
	sig, err := b64.DecodeString(strings.TrimRight(parts[2], "="))
	if err != nil {
		return nil, errors.New("unreadable signature")
	}
	key, err := a.signingKey(ctx, h.Kid)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, sum[:], sig) != nil {
		return nil, errors.New("bad signature")
	}
	claims := map[string]any{}
	if jwtPart(parts[1], &claims) != nil {
		return nil, errors.New("unreadable claims")
	}
	exp, ok := claims["exp"].(float64)
	if !ok || float64(a.now().Unix()) >= exp {
		return nil, errors.New("expired")
	}
	if iss := str(claims, "iss"); iss == "" || (iss != a.issuer && iss != a.internal) {
		return nil, errors.New("iss is not this realm")
	}
	return claims, nil
}

// audience says whether aud, a string or a list, names the client.
func audience(claims map[string]any, client string) bool {
	switch aud := claims["aud"].(type) {
	case string:
		return aud == client
	case []any:
		return slices.Contains(aud, any(client))
	}
	return false
}

// tokenRoles is the union of the realm roles and this client's roles.
func tokenRoles(claims map[string]any, client string) []string {
	out := []string{}
	lists := []any{asMap(claims["realm_access"])["roles"], asMap(asMap(claims["resource_access"])[client])["roles"]}
	for _, l := range lists {
		list, _ := l.([]any)
		for _, x := range list {
			if r, ok := x.(string); ok && !slices.Contains(out, r) {
				out = append(out, r)
			}
		}
	}
	return out
}
