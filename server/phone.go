package main

// GET /api/phone/connect: what the "Connect a phone" panel shows a signed-in
// person. It is a link, agenttraffic://connect?url=<this server>&token=<status
// token>, and that link drawn as a QR code for the phone app to scan.
//
// The status token is read-only, but it is still a secret, so this is the one
// read that needs a session: the same sign-in the write endpoints ask for, from
// this origin, carrying the session's CSRF token. The answer is never cached and
// the token is never logged.

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"rsc.io/qr"
)

type phoneConnect struct {
	// Server is the address the phone will read, and Host the part of it a person checks.
	Server string `json:"server"`
	Host   string `json:"host"`
	Link   string `json:"link"`
	// QR is the link as an SVG picture, drawn here so the page needs no QR code of its own.
	QR string `json:"qr"`
}

// signedIn guards a read that only a signed-in person may make. Any role will do.
func (a *authState) signedIn(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.configured() {
			fail(w, http.StatusServiceUnavailable, errors.New("sign-in is not configured (see connect-auth.sh)"))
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
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(ses.CSRF)) != 1 {
			fail(w, http.StatusForbidden, errors.New("CSRF token missing or wrong"))
			return
		}
		h(w, r)
	}
}

// publicURL is this app's own address as a browser reaches it: the scheme and
// host of the sign-in redirect, which is configuration and not something a
// request can set.
func (a *authState) publicURL() string {
	u, err := url.Parse(a.redirect)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// connectLink is the deep link the phone app opens.
func connectLink(server, token string) string {
	return "agenttraffic://connect?" + url.Values{"url": {server}, "token": {token}}.Encode()
}

// qrSVG draws text as a QR code: one path of black squares on white, with the
// four-module quiet zone a scanner needs.
func qrSVG(text string) (string, error) {
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return "", err
	}
	const quiet = 4
	side := strconv.Itoa(code.Size + 2*quiet)
	var b strings.Builder
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ` + side + ` ` + side + `" shape-rendering="crispEdges" role="img" aria-label="QR code that connects the phone app">`)
	b.WriteString(`<rect width="` + side + `" height="` + side + `" fill="#fff"/><path fill="#000" d="`)
	for y := 0; y < code.Size; y++ {
		for x := 0; x < code.Size; x++ {
			if !code.Black(x, y) {
				continue
			}
			run := 1
			for x+run < code.Size && code.Black(x+run, y) {
				run++
			}
			b.WriteString("M" + strconv.Itoa(x+quiet) + " " + strconv.Itoa(y+quiet) + "h" + strconv.Itoa(run) + "v1h-" + strconv.Itoa(run) + "z")
			x += run - 1
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String(), nil
}

func (s *Server) phoneRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/phone/connect", s.auth.signedIn(s.phoneConnect))
}

func (s *Server) phoneConnect(w http.ResponseWriter, r *http.Request) {
	server := s.auth.publicURL()
	if server == "" || s.status == nil || s.status.token == "" {
		fail(w, http.StatusServiceUnavailable, errors.New("this server does not know its own address or has no status token"))
		return
	}
	link := connectLink(server, s.status.token)
	svg, err := qrSVG(link)
	if err != nil {
		// The error could quote the link, so it is not passed on or logged.
		fail(w, http.StatusInternalServerError, errors.New("the QR code could not be drawn"))
		return
	}
	u, _ := url.Parse(server)
	writeJSON(w, 200, phoneConnect{Server: server, Host: u.Host, Link: link, QR: svg})
}
