// Package htmlpack builds the single-file browser version of EasyVNA Web:
// one HTML page holding the UI (index.html body, style.css, app.js, the
// firmware flasher flasher.js / flasher.css and the bundled firmware), the
// browser host (host.js, host.css), Go's wasm_exec.js and the app compiled
// to WebAssembly (gzip + base64, decoded by host.js at load time).
//
// The page is a fixed skeleton plus raw-text blocks (<script> and <style>
// elements, whose text the HTML parser keeps byte for byte). The skeleton
// itself is stored as JSON in one of the blocks, so the running page can
// rebuild its own exact file ("Download for offline use") from the DOM.
package htmlpack

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"regexp"
	"strings"
)

// Inputs are the files that go into the page.
type Inputs struct {
	IndexHTML  []byte // web/static/index.html
	StyleCSS   []byte // web/static/style.css
	AppJS      []byte // web/static/app.js
	HostCSS    []byte // web/browser/host.css
	HostJS     []byte // web/browser/host.js
	WasmExecJS []byte // $(go env GOROOT)/lib/wasm/wasm_exec.js
	Wasm       []byte // GOOS=js GOARCH=wasm build of ./cmd/easyvna-wasm
	Version    string

	// web/static/i18n.js followed by the catalogs (i18n-*.js), needed when
	// index.html loads i18n.js. Runs before host.js, which uses T().
	I18nJS []byte

	FlasherJS  []byte // web/static/flasher.js (needed when index.html loads it)
	FlasherCSS []byte // web/static/flasher.css
	// The bundled firmware: web/static/firmware/manifest.json and the file
	// it names. Optional; when set, its SHA-256 must match the manifest.
	FirmwareManifest []byte
	Firmware         []byte
}

// FirmwareManifest is the part of web/static/firmware/manifest.json the
// build checks.
type FirmwareManifest struct {
	File   string `json:"file"`
	SHA256 string `json:"sha256"`
	Size   int    `json:"size"`
}

// Skeleton is the JSON stored in the #ev-skel block: the page is
// Parts[0] + text(Ids[0]) + Parts[1] + ... + text(Ids[n-1]) + Parts[n].
type Skeleton struct {
	IDs   []string `json:"ids"`
	Parts []string `json:"parts"`
}

type block struct {
	id, open, content, close string
}

var (
	bodyRe     = regexp.MustCompile(`(?s)<body[^>]*>(.*)</body>`)
	commentRe  = regexp.MustCompile(`(?s)<!--.*?-->`)
	appTagRe   = regexp.MustCompile(`<script\s+src="app\.js"\s*>\s*</script>\s*`)
	flashTagRe = regexp.MustCompile(`<script\s+src="flasher\.js"\s*>\s*</script>\s*`)
	i18nTagRe  = regexp.MustCompile(`<script\s+src="i18n(?:-[a-z]+)?\.js"\s*>\s*</script>\s*`)
	iconRe     = regexp.MustCompile(`<link rel="icon"[^>]*>`)
	titleRe    = regexp.MustCompile(`<title>([^<]*)</title>`)
)

// gz compresses deterministically (no name, no time stamp).
func gz(b []byte) ([]byte, error) {
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(b); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// wrap breaks s into lines of n characters (atob ignores the newlines).
func wrap(s string, n int) string {
	var b strings.Builder
	for len(s) > n {
		b.WriteString(s[:n])
		b.WriteByte('\n')
		s = s[n:]
	}
	b.WriteString(s)
	return b.String()
}

// check rejects content the HTML parser would not keep verbatim in a
// raw-text element (or that would end the element early).
func check(id, tag, content string) error {
	low := strings.ToLower(content)
	switch {
	case strings.ContainsRune(content, '\r'):
		return fmt.Errorf("%s: contains a CR (the parser turns it into LF)", id)
	case strings.ContainsRune(content, 0):
		return fmt.Errorf("%s: contains a NUL byte", id)
	case strings.Contains(low, "</"+tag):
		return fmt.Errorf("%s: contains </%s", id, tag)
	case tag == "script" && strings.Contains(low, "<!--"):
		return fmt.Errorf("%s: contains <!-- (would change how <script> is parsed)", id)
	}
	return nil
}

// lf turns CRLF and lone CR into LF, as the HTML parser would: a checkout
// with CRLF line endings (Windows, core.autocrlf) gives the same page.
func lf(b []byte) string {
	return strings.ReplaceAll(strings.ReplaceAll(string(b), "\r\n", "\n"), "\r", "\n")
}

// Build returns the page. Text inputs are normalised to LF line endings
// first, so the page holds no CR and the browser keeps every block byte
// for byte (which "Download for offline use" relies on).
func Build(in Inputs) ([]byte, error) {
	if len(in.Wasm) < 8 || !bytes.Equal(in.Wasm[:4], []byte("\x00asm")) {
		return nil, errors.New("htmlpack: Wasm is not a WebAssembly module")
	}
	idx := lf(in.IndexHTML)
	m := bodyRe.FindStringSubmatch(idx)
	if m == nil {
		return nil, errors.New("htmlpack: index.html has no <body>")
	}
	if !appTagRe.MatchString(m[1]) {
		return nil, errors.New(`htmlpack: index.html does not load <script src="app.js">`)
	}
	flasher := flashTagRe.MatchString(m[1])
	if flasher && (len(in.FlasherJS) == 0 || len(in.FlasherCSS) == 0) {
		return nil, errors.New(`htmlpack: index.html loads flasher.js but FlasherJS / FlasherCSS are empty`)
	}
	i18n := i18nTagRe.MatchString(m[1])
	if i18n && len(in.I18nJS) == 0 {
		return nil, errors.New(`htmlpack: index.html loads i18n.js but I18nJS is empty`)
	}
	body := flashTagRe.ReplaceAllString(appTagRe.ReplaceAllString(commentRe.ReplaceAllString(m[1], ""), ""), "")
	body = i18nTagRe.ReplaceAllString(body, "")
	if strings.Contains(strings.ToLower(body), "<script") {
		return nil, errors.New("htmlpack: index.html body has another <script>")
	}
	icon := iconRe.FindString(idx)
	title := "EasyVNA Web"
	if t := titleRe.FindStringSubmatch(idx); t != nil {
		title = t[1]
	}
	z, err := gz(in.Wasm)
	if err != nil {
		return nil, err
	}
	b64 := wrap(base64.StdEncoding.EncodeToString(z), 4096)
	var fwBlocks []block
	if len(in.Firmware) > 0 {
		var m FirmwareManifest
		if err := json.Unmarshal(in.FirmwareManifest, &m); err != nil {
			return nil, fmt.Errorf("htmlpack: firmware manifest: %w", err)
		}
		sum := sha256.Sum256(in.Firmware)
		if got := hex.EncodeToString(sum[:]); !strings.EqualFold(got, m.SHA256) || m.Size != len(in.Firmware) {
			return nil, fmt.Errorf("htmlpack: firmware %s does not match its manifest (sha256 %s, %d bytes; manifest %s, %d bytes)", m.File, got, len(in.Firmware), m.SHA256, m.Size)
		}
		fz, err := gz(in.Firmware)
		if err != nil {
			return nil, err
		}
		fwBlocks = []block{
			{"ev-fwmeta", `<script id="ev-fwmeta" type="application/json">`, strings.TrimSpace(lf(in.FirmwareManifest)), "</script>\n"},
			{"ev-fw", `<script id="ev-fw" type="application/octet-stream">`, wrap(base64.StdEncoding.EncodeToString(fz), 4096), "</script>\n"},
		}
	}

	head := "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n" +
		"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n" +
		"<meta name=\"description\" content=\"EasyVNA Web: check and trim LoRa antennas with a NanoVNA, in the browser (Web Serial), with a built-in simulator.\">\n" +
		"<meta name=\"generator\" content=\"EasyVNA Web " + html.EscapeString(in.Version) + "\">\n" +
		"<title>" + title + "</title>\n"
	if icon != "" {
		head += icon + "\n"
	}
	loader := "<div id=\"ev-loading\" class=\"ev-loading\" role=\"status\"><div class=\"ev-spin\" aria-hidden=\"true\"></div>" +
		"<p id=\"ev-loading-text\">Loading EasyVNA Web…</p><noscript><p>EasyVNA Web needs JavaScript.</p></noscript></div>\n"
	blocks := []block{
		{"ev-css", head + `<style id="ev-css">`, lf(in.StyleCSS), "</style>\n"},
	}
	if flasher {
		blocks = append(blocks, block{"ev-flashcss", `<style id="ev-flashcss">`, lf(in.FlasherCSS), "</style>\n"})
	}
	blocks = append(blocks,
		block{"ev-hostcss", `<style id="ev-hostcss">`, lf(in.HostCSS), "</style>\n</head>\n<body>\n" + loader},
		block{"ev-body", `<script id="ev-body" type="text/html">`, body, "</script>\n"})
	if flasher {
		blocks = append(blocks, block{"ev-flasher", `<script id="ev-flasher" type="text/plain">`, lf(in.FlasherJS), "</script>\n"})
	}
	blocks = append(blocks, block{"ev-app", `<script id="ev-app" type="text/plain">`, lf(in.AppJS), "</script>\n"})
	blocks = append(blocks, fwBlocks...)
	if i18n {
		blocks = append(blocks, block{"ev-i18n", `<script id="ev-i18n">`, lf(in.I18nJS), "</script>\n"})
	}
	blocks = append(blocks, []block{
		{"ev-wasmexec", `<script id="ev-wasmexec">`, lf(in.WasmExecJS), "</script>\n"},
		{"ev-wasm", `<script id="ev-wasm" type="application/octet-stream">`, b64, "</script>\n"},
		{"ev-skel", `<script id="ev-skel" type="application/json">`, "", "</script>\n"},
		{"ev-host", `<script id="ev-host">`, lf(in.HostJS), "</script>\n</body>\n</html>\n"},
	}...)
	sk := Skeleton{Parts: []string{""}}
	for _, b := range blocks {
		sk.IDs = append(sk.IDs, b.id)
		sk.Parts[len(sk.Parts)-1] += b.open
		sk.Parts = append(sk.Parts, b.close)
	}
	skj, err := json.Marshal(sk) // escapes <, > and & as <...
	if err != nil {
		return nil, err
	}
	var out strings.Builder
	for i := range blocks {
		b := &blocks[i]
		if b.id == "ev-skel" {
			b.content = string(skj)
		}
		tag := "script"
		if strings.HasSuffix(b.open, `<style id="`+b.id+`">`) {
			tag = "style"
		}
		if err := check(b.id, tag, b.content); err != nil {
			return nil, fmt.Errorf("htmlpack: %w", err)
		}
		out.WriteString(sk.Parts[i])
		out.WriteString(b.content)
	}
	out.WriteString(sk.Parts[len(sk.Parts)-1])
	return []byte(out.String()), nil
}

// Rebuild reassembles a page from its block texts, as host.js does in the
// browser (selfHTML). texts maps block id to text content.
func Rebuild(sk Skeleton, texts map[string]string) (string, error) {
	if len(sk.Parts) != len(sk.IDs)+1 {
		return "", errors.New("htmlpack: malformed skeleton")
	}
	var b strings.Builder
	b.WriteString(sk.Parts[0])
	for i, id := range sk.IDs {
		t, ok := texts[id]
		if !ok {
			return "", fmt.Errorf("htmlpack: block %s missing", id)
		}
		b.WriteString(t)
		b.WriteString(sk.Parts[i+1])
	}
	return b.String(), nil
}
