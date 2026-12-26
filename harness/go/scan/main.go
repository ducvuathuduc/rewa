// Command scan reads a Go module that is an original: which packages, functions,
// methods, errors and constants it exports. It prints the fields of
// ../runner/main.go.tmpl and ../runner/list.go.tmpl as one JSON object.
//
//	go run ./scan <go executable> <module folder>
//
// Reflection in the runner knows every type but not what a package declares or
// how its parameters are called, so this part is read from the source.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

type pkg struct {
	Dir, ImportPath, Name string
	GoFiles               []string
	Module                struct{ Path, GoVersion string }
}

type fields struct{ GoVersion, UnitImport, Units, ErrorSentinels, PinHook, Functions, ConstantImport, Constants string }

type scan struct {
	root  string
	out   fields
	known map[string]bool // symbols
}

func main() {
	s := scan{root: os.Args[2], known: map[string]bool{}}
	packages, err := list(os.Args[1], s.root)
	if err == nil {
		for i, p := range packages {
			if s.out.GoVersion = p.Module.GoVersion; p.Name == "main" || slices.Contains(strings.Split(p.ImportPath, "/"), "internal") {
				continue
			}
			if err = s.read(p, fmt.Sprintf("p%d", i)); err != nil {
				break
			}
		}
	}
	if err == nil && s.out.Functions == "" {
		err = fmt.Errorf("%s has no package with an exported function outside main and internal", s.root)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	json.NewEncoder(os.Stdout).Encode(s.out)
}

func list(goBin, root string) ([]pkg, error) {
	cmd := exec.Command(goBin, "list", "-json=Dir,ImportPath,Name,GoFiles,Module", "./...")
	cmd.Dir = root
	var problems bytes.Buffer
	cmd.Stderr = &problems
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s%w", problems.String(), err)
	}
	var packages []pkg
	for d := json.NewDecoder(bytes.NewReader(out)); ; {
		var p pkg
		if err := d.Decode(&p); err == io.EOF {
			return packages, nil
		} else if err != nil {
			return nil, err
		}
		packages = append(packages, p)
	}
}

func (s *scan) read(p pkg, alias string) error {
	fset := token.NewFileSet()
	files := map[string]*ast.File{}
	makers := map[string]*ast.FuncDecl{} // type -> its New function
	hidden := map[string]bool{}          // generic types and error types
	for _, name := range p.GoFiles {
		f, err := parser.ParseFile(fset, filepath.Join(p.Dir, name), nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		files[name] = f
		for _, d := range f.Decls {
			switch d := d.(type) {
			case *ast.FuncDecl:
				if d.Recv != nil && d.Name.Name == "Error" {
					hidden[base(d.Recv.List[0].Type)] = true
				}
				if d.Recv == nil && strings.HasPrefix(d.Name.Name, "New") && d.Type.Results != nil {
					makers[base(d.Type.Results.List[0].Type)] = d
				}
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					if t, ok := spec.(*ast.TypeSpec); ok && t.TypeParams != nil {
						hidden[t.Name.Name] = true
					}
				}
			}
		}
	}
	var functions, units, sentinels, constants []string
	for _, name := range p.GoFiles {
		file, err := filepath.Rel(s.root, filepath.Join(p.Dir, name))
		if err != nil {
			return err
		}
		for _, d := range files[name].Decls {
			switch d := d.(type) {
			case *ast.FuncDecl:
				if !d.Name.IsExported() {
					continue
				}
				owner, value, problem := p.Name, "", ""
				if d.Recv == nil {
					value, problem = instance(alias, d)
				} else {
					t := base(d.Recv.List[0].Type)
					if !ast.IsExported(t) || hidden[t] {
						continue
					}
					owner, value = p.Name+"."+t, fmt.Sprintf("new(%s.%s)", alias, t)
					if m := makers[t]; m != nil {
						value = fmt.Sprintf("%s.%s()", alias, m.Name.Name)
						if m.Type.Params.NumFields() > 0 || m.Type.Results.NumFields() > 1 || m.Type.TypeParams != nil {
							problem = fmt.Sprintf("a %s is made by %s, which takes arguments", t, m.Name.Name)
						}
					}
					value = fmt.Sprintf("fresh(func() any { v := %s; return v.%s })", value, d.Name.Name)
				}
				symbol := s.symbol(p, strings.TrimPrefix(owner+"."+d.Name.Name, p.Name+"."))
				if problem == "" {
					units = append(units, fmt.Sprintf("%q: %s,", symbol, value))
				}
				params := names(d.Type.Params)
				written := slices.DeleteFunc(slices.Clone(params), func(name string) bool { return !writes(d.Body, name) })
				functions = append(functions, fmt.Sprintf("{%q, %q, %q, %q, %#v, %#v, %q},", owner, d.Name.Name, symbol, filepath.ToSlash(file), params, written, problem))
			case *ast.GenDecl:
				for _, name := range values(d) {
					if d.Tok == token.CONST {
						constants = append(constants, alias+"."+name+",")
					} else if strings.HasPrefix(name, "Err") {
						sentinels = append(sentinels, fmt.Sprintf("{%q, asError(%s.%s)},", name, alias, name))
					}
				}
			}
		}
	}
	s.out.Functions += lines(functions)
	s.out.Units += lines(units)
	s.out.ErrorSentinels += lines(sentinels)
	s.out.Constants += lines(constants)
	load := []string{fmt.Sprintf("%s %q", alias, p.ImportPath)}
	if len(units)+len(sentinels) > 0 {
		s.out.UnitImport += lines(load)
	}
	if len(constants) > 0 {
		s.out.ConstantImport += lines(load)
	}
	return nil
}

func lines(of []string) string { return strings.Join(append(of, ""), "\n\t") }

// symbol names a function of the root package as it is and one of another
// package after that package, by its path when two packages share a name.
func (s *scan) symbol(p pkg, name string) string {
	path := strings.TrimPrefix(strings.TrimPrefix(p.ImportPath, p.Module.Path), "/")
	if path != "" && s.known[p.Name+"."+name] {
		name = path + "." + name
	} else if path != "" {
		name = p.Name + "." + name
	}
	s.known[name] = true
	return name
}

// base is the name of a type without *, [T] and its package.
func base(e ast.Expr) string {
	switch e := e.(type) {
	case *ast.StarExpr:
		return base(e.X)
	case *ast.IndexExpr:
		return base(e.X)
	case *ast.IndexListExpr:
		return base(e.X)
	case *ast.Ident:
		return e.Name
	}
	return ""
}

func names(params *ast.FieldList) []string {
	out := []string{}
	for _, f := range params.List {
		if len(f.Names) == 0 {
			out = append(out, fmt.Sprintf("arg%d", len(out)))
		}
		for _, n := range f.Names {
			if n.Name == "_" {
				n.Name = fmt.Sprintf("arg%d", len(out))
			}
			out = append(out, n.Name)
		}
	}
	return out
}

// writes tells whether a function may change what a pointer points to: it does
// more with the name than read *name and compare it.
func writes(body *ast.BlockStmt, name string) bool {
	more := 0
	is := func(e ast.Expr) bool { id, ok := e.(*ast.Ident); return ok && id.Name == name }
	written := func(e ast.Expr) {
		if s, ok := e.(*ast.StarExpr); ok && is(s.X) {
			more++
		}
	}
	ast.Inspect(body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.Ident:
			if n.Name == name {
				more++
			}
		case *ast.StarExpr:
			if is(n.X) {
				more--
			}
		case *ast.BinaryExpr:
			if is(n.X) || is(n.Y) {
				more--
			}
		case *ast.AssignStmt:
			for _, e := range n.Lhs {
				written(e)
			}
		case *ast.IncDecStmt:
			written(n.X)
		}
		return true
	})
	return more > 0
}

// instance is a function as a value: a generic one gets `any` or, where it compares with <, float64.
func instance(alias string, d *ast.FuncDecl) (value, problem string) {
	value = alias + "." + d.Name.Name
	if d.Type.TypeParams == nil {
		return value, ""
	}
	chosen, args := map[string]string{}, []string{}
	for _, want := range []bool{false, true} {
		for _, f := range d.Type.TypeParams.List {
			for _, n := range f.Names {
				constraint := types.ExprString(f.Type)
				switch element, isSlice := strings.CutPrefix(constraint, "~[]"); {
				case constraint == "any" || constraint == "comparable" || constraint == "interface{}":
					chosen[n.Name] = "any"
				case strings.HasSuffix(constraint, ".Ordered"):
					chosen[n.Name] = "float64"
				case isSlice && chosen[element] != "":
					chosen[n.Name] = "[]" + chosen[element]
				case want:
					return "", fmt.Sprintf("REWA has no type for %s %s", n.Name, constraint)
				}
				if want {
					args = append(args, chosen[n.Name])
				}
			}
		}
	}
	return value + "[" + strings.Join(args, ", ") + "]", ""
}

// values lists the exported variables of a declaration, or its exported constants
// of a declared type: text, or numbers counted with iota.
func values(d *ast.GenDecl) []string {
	var out []string
	typ, counted := "", false
	for _, spec := range d.Specs {
		v, ok := spec.(*ast.ValueSpec)
		if !ok {
			continue
		}
		if d.Tok == token.CONST && len(v.Values) > 0 {
			typ, counted = "", false
			if v.Type != nil {
				typ = types.ExprString(v.Type)
			}
			text := types.ExprString(v.Values[0])
			counted = strings.HasPrefix(text, `"`) || strings.HasPrefix(text, "iota")
		}
		if d.Tok == token.CONST && (typ == "" || !counted) {
			continue
		}
		for _, n := range v.Names {
			if n.IsExported() {
				out = append(out, n.Name)
			}
		}
	}
	return out
}
