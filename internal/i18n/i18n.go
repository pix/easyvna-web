// Package i18n translates the texts EasyVNA Web computes (warnings, advice,
// reports, sheets). English is the source language and the English text is
// the key (gettext style): a missing translation shows the English text.
//
//	i18n.T("Noisy measurement")                  // plain text, no formatting
//	i18n.T("Cut %.1f mm (learnt from the log).", mm) // fmt verbs, translated format
//
// The program has one user at a time, and results are computed once and
// pushed to every open page, so the language is process-wide: the UI sends
// it with every API call (X-EasyVNA-Lang header, or ?lang= on the event
// stream) and the server calls Set. Catalogs register themselves from init
// functions (fr_*.go).
package i18n

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
)

// Langs are the supported languages; "en" is the source.
var Langs = []string{"en", "fr"}

var (
	cur  atomic.Value // string
	mu   sync.RWMutex
	cats = map[string]map[string]string{}
)

func init() { cur.Store("en") }

// Register adds translations (English -> lang) to a catalog.
func Register(lang string, m map[string]string) {
	mu.Lock()
	defer mu.Unlock()
	c := cats[lang]
	if c == nil {
		c = map[string]string{}
		cats[lang] = c
	}
	for k, v := range m {
		c[k] = v
	}
}

// Normalize maps a language tag or an Accept-Language value ("fr-FR",
// "fr-CH,fr;q=0.9,en;q=0.8") to a supported language, or "".
func Normalize(tag string) string {
	for _, part := range strings.Split(tag, ",") {
		p := strings.ToLower(strings.TrimSpace(part))
		if i := strings.IndexAny(p, ";-_"); i >= 0 {
			p = p[:i]
		}
		for _, l := range Langs {
			if p == l {
				return l
			}
		}
	}
	return ""
}

// Set selects the language (any tag Normalize accepts) and reports whether
// it changed. Unsupported tags are ignored.
func Set(tag string) bool {
	l := Normalize(tag)
	if l == "" {
		return false
	}
	return cur.Swap(l) != l
}

// Lang returns the current language ("en", "fr").
func Lang() string { return cur.Load().(string) }

// Lookup returns the translation of s in the current language, or s.
func Lookup(s string) string {
	l := Lang()
	if l == "en" {
		return s
	}
	mu.RLock()
	defer mu.RUnlock()
	if v, ok := cats[l][s]; ok {
		return v
	}
	return s
}

// T translates format and, with args, formats it like fmt.Sprintf. Without
// args the text is returned as is (a % in it stays a %).
func T(format string, args ...any) string {
	f := Lookup(format)
	if len(args) == 0 {
		return f
	}
	return fmt.Sprintf(f, args...)
}

// Missing lists the keys of the English texts given that lang does not
// translate (for tests).
func Missing(lang string, keys []string) []string {
	mu.RLock()
	defer mu.RUnlock()
	var out []string
	for _, k := range keys {
		if _, ok := cats[lang][k]; !ok {
			out = append(out, k)
		}
	}
	return out
}
