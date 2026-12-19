package main

// TestConvexReferencesExist is the drift guard for the Go CLI's Convex calls.
//
// The CLI addresses Convex functions as "module:function" strings and custom
// HTTP routes by path. Those strings are compiled into the Go binary without
// any type help from the TypeScript backend, so a renamed or removed Convex
// export only shows up as a runtime error. This test collects every reference
// from the CLI sources and checks it still resolves in convex/.

import (
	"fmt"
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

var (
	convexExportDecl = regexp.MustCompile(`(?m)^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	convexExportList = regexp.MustCompile(`(?m)^export\s*\{([^}]*)\}`)
	httpRouteStart   = regexp.MustCompile(`http\.route\s*\(`)
	httpRoutePath    = regexp.MustCompile(`path\s*:\s*['"]([^'"]+)['"]`)
	httpRouteMethod  = regexp.MustCompile(`method\s*:\s*['"]([A-Za-z]+)['"]`)
)

// collectCLIReferences walks the CLI Go sources and returns the Convex
// module:function paths used by Query/Mutation/Action calls, the HTTP routes
// used by HTTPStream calls, and any reference that could not be extracted.
func collectCLIReferences(t *testing.T, root string) (map[string]string, map[string]string, []string) {
	t.Helper()

	refs := make(map[string]string)
	routes := make(map[string]string)
	var problems []string

	fset := token.NewFileSet()
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			name := entry.Name()
			if path != root && (strings.HasPrefix(name, ".") || name == "vendor" || name == "node_modules") {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}

		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}

		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			kind := sel.Sel.Name
			switch kind {
			case "Query", "Mutation", "Action", "HTTPStream":
			default:
				return true
			}

			pos := fmt.Sprintf("%s:%d", filepath.ToSlash(rel), fset.Position(call.Pos()).Line)
			if len(call.Args) < 2 {
				problems = append(problems, fmt.Sprintf("%s: %s call has no path argument", pos, kind))
				return true
			}
			lit, ok := call.Args[1].(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				problems = append(problems, fmt.Sprintf("%s: %s path argument is not a string literal; the drift test cannot verify it", pos, kind))
				return true
			}
			value, err := strconv.Unquote(lit.Value)
			if err != nil {
				problems = append(problems, fmt.Sprintf("%s: %s path literal %s cannot be parsed: %v", pos, kind, lit.Value, err))
				return true
			}

			if kind == "HTTPStream" {
				if !strings.HasPrefix(value, "/") {
					problems = append(problems, fmt.Sprintf("%s: HTTPStream route %q is not an absolute path", pos, value))
					return true
				}
				routes[value] = pos
				return true
			}

			module, fn, ok := strings.Cut(value, ":")
			if !ok || module == "" || fn == "" || strings.ContainsAny(module, "/:\\") || strings.Contains(fn, ":") {
				problems = append(problems, fmt.Sprintf("%s: %s path %q is not a module:function reference", pos, kind, value))
				return true
			}
			refs[value] = pos
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatalf("walking CLI sources under %s: %v", root, err)
	}
	return refs, routes, problems
}

// convexModuleExports returns the exported names of a Convex TypeScript module.
func convexModuleExports(source string) map[string]bool {
	exports := make(map[string]bool)
	for _, match := range convexExportDecl.FindAllStringSubmatch(source, -1) {
		exports[match[1]] = true
	}
	for _, match := range convexExportList.FindAllStringSubmatch(source, -1) {
		for _, item := range strings.Split(match[1], ",") {
			item = strings.TrimSpace(item)
			if item == "" || strings.HasPrefix(item, "type ") {
				continue
			}
			if idx := strings.Index(item, " as "); idx >= 0 {
				item = strings.TrimSpace(item[idx+4:])
			}
			if item != "" {
				exports[item] = true
			}
		}
	}
	return exports
}

// convexHTTPRoutes returns the route path -> allowed methods declared in
// convex/http.ts.
func convexHTTPRoutes(source string) map[string]map[string]bool {
	routes := make(map[string]map[string]bool)
	starts := httpRouteStart.FindAllStringIndex(source, -1)
	for i, start := range starts {
		end := len(source)
		if i+1 < len(starts) {
			end = starts[i+1][0]
		}
		segment := source[start[1]:end]
		pathMatch := httpRoutePath.FindStringSubmatch(segment)
		methodMatch := httpRouteMethod.FindStringSubmatch(segment)
		if pathMatch == nil || methodMatch == nil {
			continue
		}
		if routes[pathMatch[1]] == nil {
			routes[pathMatch[1]] = make(map[string]bool)
		}
		routes[pathMatch[1]][strings.ToUpper(methodMatch[1])] = true
	}
	return routes
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func TestConvexReferencesExist(t *testing.T) {
	refs, routes, problems := collectCLIReferences(t, ".")
	for _, problem := range problems {
		t.Errorf("CLI reference extraction: %s", problem)
	}
	if len(refs) == 0 {
		t.Fatal("no Convex module:function references found in CLI sources")
	}
	if len(routes) == 0 {
		t.Fatal("no HTTPStream routes found in CLI sources")
	}

	convexDir := filepath.Join("..", "convex")
	moduleExports := make(map[string]map[string]bool)
	for _, ref := range sortedKeys(refs) {
		pos := refs[ref]
		module, fn, _ := strings.Cut(ref, ":")
		exports, ok := moduleExports[module]
		if !ok {
			path := filepath.Join(convexDir, module+".ts")
			source, err := os.ReadFile(path)
			if err != nil {
				t.Errorf("%s: CLI references %q but cannot read convex/%s.ts: %v", pos, ref, module, err)
				moduleExports[module] = map[string]bool{}
				continue
			}
			exports = convexModuleExports(string(source))
			moduleExports[module] = exports
		}
		if !exports[fn] {
			t.Errorf("%s: CLI references %q but convex/%s.ts does not export %q", pos, ref, module, fn)
		}
	}

	httpSource, err := os.ReadFile(filepath.Join(convexDir, "http.ts"))
	if err != nil {
		t.Fatalf("reading convex/http.ts: %v", err)
	}
	declaredRoutes := convexHTTPRoutes(string(httpSource))
	for _, route := range sortedKeys(routes) {
		pos := routes[route]
		methods, ok := declaredRoutes[route]
		if !ok {
			t.Errorf("%s: CLI streams from %q but convex/http.ts declares no such route", pos, route)
			continue
		}
		if !methods["POST"] {
			t.Errorf("%s: CLI POSTs to %q but convex/http.ts declares only %v", pos, route, sortedKeys(methods))
		}
	}
}
