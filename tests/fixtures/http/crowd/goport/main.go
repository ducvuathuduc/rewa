// The port of server.mjs in Go, on the standard library as it is.
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

type note struct {
	ID    int    `json:"id"`
	Title string `json:"title"`
	Stars any    `json:"stars"`
}

// number is what the original takes a value for when it compares it.
func number(v any) float64 {
	switch v := v.(type) {
	case nil:
		return 0
	case bool:
		if v {
			return 1
		}
		return 0
	case int:
		return float64(v)
	case float64:
		return v
	case string:
		if v = strings.TrimSpace(v); v == "" {
			return 0
		} else if n, err := strconv.ParseFloat(v, 64); err == nil {
			return n
		}
	case []any:
		if len(v) == 0 {
			return 0
		} else if len(v) == 1 {
			return number(v[0])
		}
	}
	return math.NaN()
}

func less(a, b any) bool {
	s, isText := a.(string)
	t, areTexts := b.(string)
	if isText && areTexts {
		return slices.Compare(utf16.Encode([]rune(s)), utf16.Encode([]rune(t))) < 0
	}
	return number(a) < number(b)
}

// by orders notes by one of their fields, as the original compares its values.
func by(field func(note) any) func(a, b note) int {
	return func(a, b note) int {
		if less(field(b), field(a)) {
			return 1
		} else if less(field(a), field(b)) {
			return -1
		}
		return 0
	}
}

var (
	mu    sync.Mutex
	notes = []note{{1, "pear", 3}, {2, "apple", 1}, {3, "fig", 2}}
)

// decode reads JSON as the original does: every number is a double, and one beyond a double is infinite.
func decode(raw []byte) (any, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, false
	}
	return plain(v), true
}

func plain(v any) any {
	switch x := v.(type) {
	case json.Number:
		f, err := strconv.ParseFloat(string(x), 64)
		if err != nil {
			if ne, ok := err.(*strconv.NumError); !ok || ne.Err != strconv.ErrRange {
				return math.NaN()
			}
		}
		return f
	case map[string]any:
		for k, y := range x {
			x[k] = plain(y)
		}
	case []any:
		for i, y := range x {
			x[i] = plain(y)
		}
	}
	return v
}

// finite writes null where the original writes null: JSON has no number beyond a double.
func finite(v any) any {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil
		}
	case note:
		x.Stars = finite(x.Stars)
		return x
	case []note:
		out := make([]note, len(x))
		for i, n := range x {
			out[i] = finite(n).(note)
		}
		return out
	case map[string]any:
		for k, y := range x {
			x[k] = finite(y)
		}
	case []any:
		for i, y := range x {
			x[i] = finite(y)
		}
	}
	return v
}

func send(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(finite(value))
}

func failed(w http.ResponseWriter, status int, text string) {
	send(w, status, map[string]string{"error": text})
}

func handle(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	path := r.URL.Path
	if path == "/slow" {
		time.Sleep(300 * time.Millisecond)
		send(w, 200, map[string]bool{"done": true})
		return
	}
	mu.Lock()
	defer mu.Unlock()
	body := map[string]any{}
	if len(raw) > 0 {
		parsed, ok := decode(raw)
		if !ok {
			failed(w, 400, "invalid JSON")
			return
		}
		if o, ok := parsed.(map[string]any); ok {
			body = o
		}
	}
	switch {
	case path == "/":
		send(w, 200, map[string]bool{"ok": true})
	case path == "/notes" && r.Method == "GET":
		list := slices.Clone(notes)
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil || q.Has("sort") {
			field := map[string]func(note) any{
				"id":    func(n note) any { return n.ID },
				"title": func(n note) any { return n.Title },
				"stars": func(n note) any { return n.Stars },
			}[q.Get("sort")]
			if field == nil {
				failed(w, 500, "internal error")
				return
			}
			slices.SortStableFunc(list, by(field))
		}
		send(w, 200, list)
	case path == "/notes" && r.Method == "POST":
		title, ok := body["title"].(string)
		if !ok {
			failed(w, 422, "title must be a text")
			return
		}
		var stars any = 0
		if v, ok := body["stars"]; ok {
			stars = v
		}
		notes = append(notes, note{len(notes) + 1, title, stars})
		send(w, 201, notes[len(notes)-1])
	default:
		id, err := strconv.Atoi(strings.TrimPrefix(path, "/notes/"))
		if err != nil || !strings.HasPrefix(path, "/notes/") || r.Method != "GET" || id < 1 || id > len(notes) {
			failed(w, 404, "not found")
			return
		}
		send(w, 200, notes[id-1])
	}
}

func main() {
	http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), http.HandlerFunc(handle))
}
