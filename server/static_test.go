package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"testing/fstest"
)

// The icons and the manifest are served from the site root with the content type a browser expects and a week of caching.
func TestStaticIcons(t *testing.T) {
	read := func(name string) []byte {
		b, err := os.ReadFile("../web/public/" + name)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return b
	}
	want := map[string]string{
		"favicon.svg":           "image/svg+xml",
		"favicon.ico":           "image/x-icon",
		"favicon-32.png":        "image/png",
		"apple-touch-icon.png":  "image/png",
		"icon-192.png":          "image/png",
		"icon-512.png":          "image/png",
		"icon-maskable-512.png": "image/png",
		"site.webmanifest":      "application/manifest+json",
	}
	files := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}, "v5/app.js": {Data: []byte("1")}}
	for name := range want {
		files[name] = &fstest.MapFile{Data: read(name)}
	}
	h := static(files)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		return w
	}
	for name, ct := range want {
		w := get("/" + name)
		if w.Code != 200 || w.Header().Get("Content-Type") != ct || w.Header().Get("Cache-Control") != "public, max-age=604800" {
			t.Errorf("%s: %d %q %q", name, w.Code, w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"))
		}
	}
	if w := get("/icon-missing.png"); w.Code != 404 || w.Header().Get("Cache-Control") != "" {
		t.Errorf("missing icon: %d %q", w.Code, w.Header().Get("Cache-Control"))
	}
	if w := get("/v5/app.js"); w.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("script picked up the icon cache header: %q", w.Header().Get("Cache-Control"))
	}
	if w := get("/"); w.Header().Get("Cache-Control") != "no-cache, no-store, must-revalidate" {
		t.Errorf("index: %q", w.Header().Get("Cache-Control"))
	}
}
