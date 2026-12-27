"""The port of server.mjs in Python. BUG names the mistake it makes; without it the port is right."""
import datetime
import json
import os
import re
import secrets
import socketserver
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

FILE = "data/posts.json"
BUG = os.environ.get("BUG", "")
with open(FILE, encoding="utf-8") as f:
    posts = json.load(f)
names = {}


def save():
    if BUG == "lost":
        return
    with open(FILE, "w", encoding="utf-8") as f:
        json.dump(posts, f)


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def no_constant(_):
    raise ValueError("not JSON")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def send(self, status, value=None, headers=(), plain=False):
        body = b"" if value is None else json.dumps(value).encode()
        self.send_response(status)
        if not plain:
            self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        for name, text in headers:
            if not (BUG == "header" and name == "X-Total-Count"):
                self.send_header(name, text)
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def answer(self):
        # http.server does not look at this: a body without one clear length may hide another request.
        lengths = self.headers.get_all("Content-Length") or []
        if (lengths and "Transfer-Encoding" in self.headers) or len(set(lengths)) > 1 or not all(n.isdigit() for n in lengths):
            self.close_connection = True
            return self.send(400, {"error": "bad request"})
        size = int(lengths[0]) if lengths else 0
        raw = self.rfile.read(size)
        url = urlsplit(self.path)
        method = "GET" if self.command == "HEAD" else self.command

        def only(*allowed):
            if method in allowed:
                return False
            self.send(405, {"error": "method not allowed"}, [("Allow", ", ".join(allowed))])
            return True

        def read():
            try:
                v = json.loads(raw.decode("utf-8"), parse_constant=no_constant)
            except ValueError:
                self.send(400, {"message": "invalid JSON"} if BUG == "error" else {"error": "invalid JSON"})
                return None
            if isinstance(v, dict):
                return v
            self.send(400, {"error": "the body must be an object"})
            return None

        def valid(v):
            errors = {}
            title = v.get("title")
            if not isinstance(title, str):
                if BUG != "accepts" or "title" in v:
                    errors["title"] = "must be a text"
            elif title.strip() == "":
                errors["title"] = "must not be empty"
            tags = v.get("tags", [])
            if not isinstance(tags, list) or not all(isinstance(t, str) for t in tags):
                errors["tags"] = "must be a list of texts"
            if errors:
                self.send(422, {"errors": errors})
            return not errors

        if url.path == "/posts":
            if only("GET", "POST"):
                return
            if method == "GET":
                query = parse_qs(url.query, keep_blank_values=True)
                limit = query.get("limit", [None])[0]
                if limit is not None and not re.fullmatch("[1-9][0-9]?", limit):
                    return self.send(400, {"error": "limit must be a number from 1 to 99"})
                q = query.get("q", [""])[0].lower()
                found = [p for p in posts if q in p["title"].lower()]
                if BUG == "order":
                    found = found[::-1]
                shown = found[: int(limit)] if limit else found
                return self.send(200, [self.shown(p) for p in shown], [("X-Total-Count", str(len(found)))])
            v = read()
            if v is None or not valid(v):
                return
            post = {"id": max([p["id"] for p in posts], default=0) + 1, "key": str(uuid.uuid4()), "title": v.get("title", ""), "tags": v.get("tags", []), "likes": 0, "createdAt": now()}
            posts.append(post)
            save()
            return self.send(201, self.shown(post), [("Location", f"http://{self.headers['Host']}/posts/{post['id']}")])
        m = re.fullmatch(r"/posts/([0-9]+)", url.path)
        if m:
            if only("GET", "PUT", "DELETE"):
                return
            post = next((p for p in posts if str(p["id"]) == m[1]), None)
            if post is None:
                if BUG == "status":
                    return self.send(200, None, plain=False)
                return self.send(404, {"error": "not found"})
            if method == "GET":
                return self.send(200, self.shown(post))
            if method == "DELETE":
                posts.remove(post)
                save()
                return self.send(204, plain=True)
            v = read()
            if v is None or not valid(v):
                return
            post["title"] = v.get("title", "")
            post["tags"] = v.get("tags", post["tags"])
            save()
            return self.send(200, self.shown(post))
        if url.path == "/login":
            if only("POST"):
                return
            v = read()
            if v is None:
                return
            if not isinstance(v.get("name"), str) or v["name"] == "":
                return self.send(422, {"errors": {"name": "must be a text"}})
            token = secrets.token_hex(24)
            names[token] = v["name"]
            http_only = "" if BUG == "cookie" else " HttpOnly;"
            return self.send(200, {"token": token}, [("Set-Cookie", f"sid={secrets.token_hex(16)}; Path=/;{http_only} SameSite=Lax; Max-Age=3600"), ("Set-Cookie", "theme=light; Path=/")])
        if url.path == "/me":
            if only("GET"):
                return
            if BUG == "crash":
                print("RuntimeError: the port broke down", flush=True)
                os._exit(3)
            if BUG == "hang":
                time.sleep(3600)
            name = names.get(re.sub("^Bearer ", "", self.headers.get("Authorization") or ""))
            if name is None:
                return self.send(401, {"error": "log in first"}, [("WWW-Authenticate", "Bearer")])
            return self.send(200, {"name": name})
        if url.path == "/old":
            if only("GET"):
                return
            return self.send(302 if BUG == "redirect" else 301, None, [("Location", "/posts")])
        return self.send(404, {"error": "no such path"})

    def shown(self, post):
        if BUG == "title":
            return {**post, "title": post["title"].upper()}
        if BUG == "number":
            return {**post, "id": str(post["id"])}
        if BUG == "names":
            return {("created_at" if k == "createdAt" else k): v for k, v in post.items()}
        if BUG == "now":
            return {**post, "createdAt": now()} if post["id"] > 2 else post
        return post

    do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = answer


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer asks the network for the name of the computer here, which takes half a minute on some Macs.
        socketserver.TCPServer.server_bind(self)


print("listening", flush=True)
Server(("127.0.0.1", int(os.environ["PORT"])), Handler).serve_forever()
