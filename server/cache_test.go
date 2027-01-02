package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

func TestV5CacheVersions(t *testing.T) {
	page, err := os.ReadFile("../web/index.html")
	if err != nil {
		t.Fatal(err)
	}
	makeFiles := func(js string) fstest.MapFS {
		f := fstest.MapFS{"index.html": {Data: page}, "classic.html": {Data: []byte("<html>classic</html>")}}
		for _, m := range v5Attr.FindAllSubmatch(page, -1) {
			f[strings.TrimPrefix(string(m[2]), "/")] = &fstest.MapFile{Data: []byte(js)}
		}
		return f
	}
	h := static(makeFiles("old"))
	get := func(h http.Handler, method, path, etag string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		if etag != "" {
			r.Header.Set("If-None-Match", etag)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	index := get(h, "GET", "/", "")
	if index.Code != 200 || index.Header().Get("Cache-Control") != "no-cache, no-store, must-revalidate" {
		t.Fatalf("index: %d %v", index.Code, index.Header())
	}
	all := v5Attr.FindAllString(string(page), -1)
	re := regexp.MustCompile(`(?:src|href)="(/v5/[^"?]+[.](?:js|css))[?]v=([a-f0-9]{32})"`)
	versioned := re.FindAllStringSubmatch(index.Body.String(), -1)
	if len(all) == 0 || len(versioned) != len(all) {
		t.Fatalf("versioned %d of %d tags: %s", len(versioned), len(all), index.Body.String())
	}
	for _, m := range versioned {
		u := m[1] + "?v=" + m[2]
		w := get(h, "GET", u, "")
		etag := w.Header().Get("ETag")
		if w.Code != 200 || w.Body.String() != "old" || w.Header().Get("Cache-Control") != "no-cache" || etag == "" {
			t.Fatalf("%s: %d %v", u, w.Code, w.Header())
		}
		if w := get(h, "GET", u, etag); w.Code != http.StatusNotModified || w.Body.Len() != 0 {
			t.Errorf("%s conditional: %d", u, w.Code)
		}
		if w := get(h, "HEAD", u, ""); w.Code != 200 || w.Header().Get("ETag") != etag {
			t.Errorf("%s HEAD: %d %v", u, w.Code, w.Header())
		}
	}
	next := static(makeFiles("new"))
	changed := re.FindAllStringSubmatch(get(next, "GET", "/", "").Body.String(), -1)
	if len(changed) != len(versioned) {
		t.Fatal("changed index lost assets")
	}
	for i, m := range changed {
		if m[2] == versioned[i][2] {
			t.Errorf("%s version did not change", m[1])
		}
	}
	head := get(h, "HEAD", "/", "")
	if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") == "" {
		t.Errorf("index HEAD: %d %v", head.Code, head.Header())
	}
	if w := get(h, "GET", "/index.html", ""); w.Code != http.StatusMovedPermanently {
		t.Errorf("index redirect: %d", w.Code)
	}
	if w := get(h, "GET", "/classic.html", ""); w.Code != 200 || w.Body.String() != "<html>classic</html>" {
		t.Errorf("classic: %d %s", w.Code, w.Body.String())
	}
	if w := get(h, "GET", "/v5/missing.js", ""); w.Code != 404 || w.Header().Get("ETag") != "" {
		t.Errorf("missing: %d %v", w.Code, w.Header())
	}
}
