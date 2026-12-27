// The port of server.mjs in Go. BUG names the mistake it makes; without it the port is right.
package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type post struct {
	ID        int      `json:"id"`
	Key       string   `json:"key"`
	Title     string   `json:"title"`
	Tags      []string `json:"tags"`
	Likes     int      `json:"likes"`
	CreatedAt string   `json:"createdAt"`
}

const file = "data/posts.json"

var (
	bug   = os.Getenv("BUG")
	mu    sync.Mutex
	posts []*post
	names = map[string]string{}
	byID  = regexp.MustCompile(`^/posts/([0-9]+)$`)
	limit = regexp.MustCompile(`^[1-9][0-9]?$`)
)

func random(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func save() {
	if bug == "lost" {
		return
	}
	b, _ := json.Marshal(posts)
	os.WriteFile(file, b, 0o644)
}

func send(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if value != nil {
		json.NewEncoder(w).Encode(value)
	}
}

func shown(p *post) any {
	switch bug {
	case "title":
		q := *p
		q.Title = strings.ToUpper(q.Title)
		return q
	case "number":
		return map[string]any{"id": strconv.Itoa(p.ID), "key": p.Key, "title": p.Title, "tags": p.Tags, "likes": p.Likes, "createdAt": p.CreatedAt}
	case "null":
		q := *p
		if len(q.Tags) == 0 {
			q.Tags = nil
		}
		return q
	}
	return p
}

// read gives the body as an object, or answers with the error.
func read(w http.ResponseWriter, r *http.Request) map[string]any {
	raw, _ := io.ReadAll(r.Body)
	var v any
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if d.Decode(&v) != nil || len(bytes.TrimSpace(raw[d.InputOffset():])) > 0 {
		send(w, 400, map[string]string{"error": "invalid JSON"})
		return nil
	}
	if o, ok := v.(map[string]any); ok {
		return o
	}
	send(w, 400, map[string]string{"error": "the body must be an object"})
	return nil
}

func fields(w http.ResponseWriter, v map[string]any, tags []string) (string, []string, bool) {
	errors := map[string]string{}
	title, ok := v["title"].(string)
	if !ok {
		errors["title"] = "must be a text"
	} else if strings.TrimSpace(title) == "" {
		errors["title"] = "must not be empty"
	}
	if given, there := v["tags"]; there {
		list, ok := given.([]any)
		tags = []string{}
		for _, t := range list {
			s, isText := t.(string)
			ok = ok && isText
			tags = append(tags, s)
		}
		if !ok {
			errors["tags"] = "must be a list of texts"
		}
	}
	if len(errors) > 0 {
		send(w, 422, map[string]any{"errors": errors})
		return "", nil, false
	}
	return title, tags, true
}

func handle(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	method := r.Method
	if method == "HEAD" {
		method = "GET"
	}
	only := func(allowed ...string) bool {
		for _, m := range allowed {
			if m == method {
				return false
			}
		}
		w.Header().Set("Allow", strings.Join(allowed, ", "))
		send(w, 405, map[string]string{"error": "method not allowed"})
		return true
	}
	path := r.URL.Path
	switch id := byID.FindStringSubmatch(path); {
	case path == "/posts":
		if only("GET", "POST") {
			return
		}
		if method == "GET" {
			query := r.URL.Query()
			n := 0
			if query.Has("limit") {
				if !limit.MatchString(query.Get("limit")) {
					send(w, 400, map[string]string{"error": "limit must be a number from 1 to 99"})
					return
				}
				n, _ = strconv.Atoi(query.Get("limit"))
			}
			found := []any{}
			for _, p := range posts {
				if strings.Contains(strings.ToLower(p.Title), strings.ToLower(query.Get("q"))) {
					found = append(found, shown(p))
				}
			}
			w.Header().Set("X-Total-Count", strconv.Itoa(len(found)))
			if n > 0 && n < len(found) {
				found = found[:n]
			}
			send(w, 200, found)
			return
		}
		v := read(w, r)
		if v == nil {
			return
		}
		title, tags, ok := fields(w, v, []string{})
		if !ok {
			return
		}
		next := 1
		for _, p := range posts {
			next = max(next, p.ID+1)
		}
		k := random(16)
		p := &post{ID: next, Key: k[:8] + "-" + k[8:12] + "-4" + k[13:16] + "-a" + k[17:20] + "-" + k[20:], Title: title, Tags: tags, CreatedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}
		posts = append(posts, p)
		save()
		w.Header().Set("Location", fmt.Sprintf("http://%s/posts/%d", r.Host, p.ID))
		send(w, 201, shown(p))
	case id != nil:
		if only("GET", "PUT", "DELETE") {
			return
		}
		at := -1
		for i, p := range posts {
			if strconv.Itoa(p.ID) == id[1] {
				at = i
			}
		}
		if at < 0 {
			if bug == "status" {
				send(w, 200, nil)
				return
			}
			send(w, 404, map[string]string{"error": "not found"})
			return
		}
		switch method {
		case "DELETE":
			posts = append(posts[:at], posts[at+1:]...)
			save()
			w.WriteHeader(204)
		case "PUT":
			v := read(w, r)
			if v == nil {
				return
			}
			title, tags, ok := fields(w, v, posts[at].Tags)
			if !ok {
				return
			}
			posts[at].Title, posts[at].Tags = title, tags
			save()
			send(w, 200, shown(posts[at]))
		default:
			send(w, 200, shown(posts[at]))
		}
	case path == "/login":
		if only("POST") {
			return
		}
		v := read(w, r)
		if v == nil {
			return
		}
		name, _ := v["name"].(string)
		if name == "" {
			send(w, 422, map[string]any{"errors": map[string]string{"name": "must be a text"}})
			return
		}
		token := random(24)
		names[token] = name
		w.Header().Add("Set-Cookie", "sid="+random(16)+"; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600")
		w.Header().Add("Set-Cookie", "theme=light; Path=/")
		send(w, 200, map[string]string{"token": token})
	case path == "/me":
		if only("GET") {
			return
		}
		name, ok := names[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
		if !ok {
			w.Header().Set("WWW-Authenticate", "Bearer")
			send(w, 401, map[string]string{"error": "log in first"})
			return
		}
		send(w, 200, map[string]string{"name": name})
	case path == "/old":
		if only("GET") {
			return
		}
		w.Header().Set("Location", "/posts")
		send(w, 301, nil)
	default:
		send(w, 404, map[string]string{"error": "no such path"})
	}
}

func main() {
	b, err := os.ReadFile(file)
	if err == nil {
		err = json.Unmarshal(b, &posts)
	}
	if err != nil {
		panic(err)
	}
	fmt.Println("listening")
	if err := http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), http.HandlerFunc(handle)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
