package i18n

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// Packages whose i18n.T("literal", ...) calls and {{t "literal"}} template
// texts must all be translated.
var sourceDirs = []string{"../rf", "../server", "../.."}

var tmplRe = regexp.MustCompile(`\{\{-?\s*t\s+("(?:[^"\\]|\\.)*")`)

// literal returns the value of a string constant expression made of
// literals ("a" + "b"), or false.
func literal(e ast.Expr) (string, bool) {
	switch e := e.(type) {
	case *ast.BasicLit:
		if e.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(e.Value)
		return s, err == nil
	case *ast.BinaryExpr:
		if e.Op != token.ADD {
			return "", false
		}
		a, ok1 := literal(e.X)
		b, ok2 := literal(e.Y)
		return a + b, ok1 && ok2
	case *ast.ParenExpr:
		return literal(e.X)
	}
	return "", false
}

// sourceKeys lists the translatable texts of the sources.
func sourceKeys(t *testing.T) []string {
	seen := map[string]bool{}
	fset := token.NewFileSet()
	for _, dir := range sourceDirs {
		files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
		for _, path := range files {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			src, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			f, err := parser.ParseFile(fset, path, src, 0)
			if err != nil {
				t.Fatal(err)
			}
			ast.Inspect(f, func(n ast.Node) bool {
				c, ok := n.(*ast.CallExpr)
				if !ok || len(c.Args) == 0 {
					return true
				}
				sel, ok := c.Fun.(*ast.SelectorExpr)
				if !ok || sel.Sel.Name != "T" {
					return true
				}
				if id, ok := sel.X.(*ast.Ident); !ok || id.Name != "i18n" {
					return true
				}
				if s, ok := literal(c.Args[0]); ok {
					seen[s] = true
				}
				return true
			})
			for _, m := range tmplRe.FindAllStringSubmatch(string(src), -1) {
				if s, err := strconv.Unquote(m[1]); err == nil {
					seen[s] = true
				}
			}
		}
	}
	keys := make([]string, 0, len(seen))
	for k := range seen {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// Every text the sources translate has a French translation.
// I18N_REPORT=1 go test ./internal/i18n -run Coverage -v prints the missing
// ones as catalog lines.
func TestCoverageFrench(t *testing.T) {
	missing := Missing("fr", sourceKeys(t))
	if os.Getenv("I18N_REPORT") != "" {
		for _, k := range missing {
			t.Logf("\t%s: \"\",", strconv.Quote(k))
		}
	}
	if len(missing) > 0 {
		t.Errorf("%d texts have no French translation (I18N_REPORT=1 to list them)", len(missing))
	}
}
