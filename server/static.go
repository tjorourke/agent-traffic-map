package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

var errBadRange = errors.New("range must be 15m, 1h, 6h, 24h or 7d")

// static serves the built page. index.html is never cached, so a deploy shows on
// the next load; the files under /assets carry a content hash in their name and
// can be kept for a year. Pictures and fonts under /v5 are kept for a week; the
// scripts and styles there are linked by content hash and revalidated on reuse.
func static(files fs.FS) http.Handler {
	serve := http.FileServerFS(files)
	var once sync.Once
	hashes := map[string]string{}
	pages := map[string][]byte{}
	init := func() {
		_ = fs.WalkDir(files, "v5", func(name string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if !d.IsDir() && isV5Code("/"+name) {
				if b, err := fs.ReadFile(files, name); err == nil {
					sum := sha256.Sum256(b)
					hashes["/"+name] = hex.EncodeToString(sum[:16])
				}
			}
			return nil
		})
		_ = fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if !d.IsDir() && strings.HasSuffix(name, ".html") {
				if b, err := fs.ReadFile(files, name); err == nil {
					pages[name] = versionV5Tags(b, hashes)
				}
			}
			return nil
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/" || strings.HasSuffix(r.URL.Path, ".html"):
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
			name := strings.TrimPrefix(r.URL.Path, "/")
			if name == "" {
				name = "index.html"
			} else if name == "index.html" || strings.HasSuffix(name, "/index.html") {
				// Keep the file server's redirect from /index.html to its directory.
				break
			}
			once.Do(init)
			if page, ok := pages[name]; ok {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(page))
				return
			}
		case strings.HasPrefix(r.URL.Path, "/assets/"):
			if _, err := fs.Stat(files, strings.TrimPrefix(r.URL.Path, "/")); err == nil {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
		case isIcon(r.URL.Path):
			// The tab icon, the home screen icons and the manifest that lists them keep their names too.
			if _, err := fs.Stat(files, strings.TrimPrefix(r.URL.Path, "/")); err == nil {
				w.Header().Set("Cache-Control", "public, max-age=604800")
				if strings.HasSuffix(r.URL.Path, ".webmanifest") {
					w.Header().Set("Content-Type", "application/manifest+json")
				} else if strings.HasSuffix(r.URL.Path, ".ico") {
					w.Header().Set("Content-Type", "image/x-icon")
				}
			}
		case strings.HasPrefix(r.URL.Path, "/v5/") && isPicture(r.URL.Path):
			// Backdrops, artwork and fonts keep their names, so a week and no longer.
			if _, err := fs.Stat(files, strings.TrimPrefix(r.URL.Path, "/")); err == nil {
				w.Header().Set("Cache-Control", "public, max-age=604800")
			}
		case isV5Code(r.URL.Path):
			once.Do(init)
			if hash, ok := hashes[r.URL.Path]; ok {
				w.Header().Set("Cache-Control", "no-cache")
				w.Header().Set("ETag", fmt.Sprintf("%q", hash))
			}
		}
		serve.ServeHTTP(w, r)
	})
}

var (
	v5Tag  = regexp.MustCompile(`<(?:script|link)\b[^>]*>`)
	v5Attr = regexp.MustCompile(`((?:src|href)\s*=\s*")(/?v5/[^"?]+\.(?:js|css))(")`)
)

func versionV5Tags(page []byte, hashes map[string]string) []byte {
	return v5Tag.ReplaceAllFunc(page, func(tag []byte) []byte {
		return v5Attr.ReplaceAllFunc(tag, func(attr []byte) []byte {
			m := v5Attr.FindSubmatch(attr)
			url := string(m[2])
			hash, ok := hashes["/"+strings.TrimPrefix(url, "/")]
			if !ok {
				return attr
			}
			return []byte(string(m[1]) + url + "?v=" + hash + string(m[3]))
		})
	})
}

func isV5Code(path string) bool {
	return strings.HasPrefix(path, "/v5/") && (strings.HasSuffix(path, ".js") || strings.HasSuffix(path, ".mjs") || strings.HasSuffix(path, ".css"))
}

func isPicture(path string) bool {
	for _, ext := range []string{".webp", ".jpg", ".woff2"} {
		if strings.HasSuffix(path, ext) {
			return true
		}
	}
	return false
}

// isIcon reports the icon files and the web manifest, which sit at the root of the site.
func isIcon(path string) bool {
	if strings.Count(path, "/") != 1 {
		return false
	}
	return path == "/site.webmanifest" || path == "/favicon.svg" || path == "/favicon.ico" ||
		strings.HasSuffix(path, ".png") && (strings.HasPrefix(path, "/favicon-") || strings.HasPrefix(path, "/icon-") || strings.HasPrefix(path, "/apple-touch-icon"))
}
