package main

import (
	"errors"
	"io/fs"
	"net/http"
	"strings"
)

var errBadRange = errors.New("range must be 15m, 1h, 6h, 24h or 7d")

// static serves the built page. index.html is never cached, so a deploy shows on
// the next load; the files under /assets carry a content hash in their name and
// can be kept for a year. Pictures and fonts under /v5 are kept for a week; the
// scripts and styles there are not cached.
func static(files fs.FS) http.Handler {
	serve := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/" || strings.HasSuffix(r.URL.Path, ".html"):
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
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
		}
		serve.ServeHTTP(w, r)
	})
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
