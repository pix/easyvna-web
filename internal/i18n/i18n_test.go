package i18n

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	for in, want := range map[string]string{
		"fr": "fr", "fr-FR": "fr", "FR_ca": "fr", "en-GB,en;q=0.9": "en",
		"de-DE,fr;q=0.8": "fr", "de": "", "": "",
	} {
		if got := Normalize(in); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestT(t *testing.T) {
	Register("fr", map[string]string{"Cut %.1f mm": "Couper %.1f mm", "Hello": "Bonjour"})
	defer Set("en")
	Set("en")
	if got := T("Cut %.1f mm", 2.25); got != "Cut 2.2 mm" && got != "Cut 2.3 mm" {
		t.Fatal(got)
	}
	if !Set("fr-FR") || Set("fr") || Lang() != "fr" {
		t.Fatal("Set")
	}
	if got := T("Cut %.1f mm", 2.0); got != "Couper 2.0 mm" {
		t.Fatal(got)
	}
	if got := T("Hello"); got != "Bonjour" {
		t.Fatal(got)
	}
	if got := T("100 % sure"); got != "100 % sure" {
		t.Fatal(got)
	}
	if Set("xx") || Lang() != "fr" {
		t.Fatal("unsupported tag changed the language")
	}
}

var verbRe = regexp.MustCompile(`%[-+# 0]*[0-9]*(?:\.[0-9]+)?[a-zA-Z%]`)

// Every French translation keeps the fmt verbs of its English key, in
// order, and holds no ASCII quote (texts can land in HTML attributes).
func TestCatalogConsistent(t *testing.T) {
	mu.RLock()
	defer mu.RUnlock()
	var keys []string
	for k := range cats["fr"] {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		v := cats["fr"][k]
		if strings.TrimSpace(v) == "" {
			t.Errorf("%q: empty translation", k)
			continue
		}
		if a, b := fmt.Sprint(verbRe.FindAllString(k, -1)), fmt.Sprint(verbRe.FindAllString(v, -1)); a != b {
			t.Errorf("%q: verbs %s, translation %q has %s", k, a, v, b)
		}
		if strings.Count(k, "\"") == 0 && strings.Contains(v, "\"") {
			t.Errorf("%q: translation %q has an ASCII double quote", k, v)
		}
	}
}
