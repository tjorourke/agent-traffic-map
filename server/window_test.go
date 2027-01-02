package main

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestParseWindow(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		query string
		ok    bool
		fail  bool
		span  time.Duration
	}{
		{"range=7d", false, false, 0},
		{"range=30d", true, false, activityWindow},
		{"range=custom&from=2027-01-01T10:00:00Z&to=2027-01-01T16:00:00Z", true, false, 6 * time.Hour},
		{"range=custom&from=2027-01-01T16:00:00Z&to=2027-01-01T10:00:00Z", true, true, 0},
		{"range=custom&from=bad&to=2027-01-01T10:00:00Z", true, true, 0},
	}
	for _, c := range cases {
		_, from, to, ok, err := parseWindow(httptest.NewRequest("GET", "/api/v5?"+c.query, nil), now)
		if ok != c.ok || (err != nil) != c.fail {
			t.Errorf("%s: ok=%v err=%v", c.query, ok, err)
			continue
		}
		if ok && err == nil && to.Sub(from) != c.span {
			t.Errorf("%s: span=%v, want %v", c.query, to.Sub(from), c.span)
		}
	}
}
