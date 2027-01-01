---
title: Web servers
summary: Send the same requests to the original server and to its port. REWA compares status, headers, cookies, redirects, bodies and files.
---

# Web servers

`rewa http` sends the same requests to the original server and to the port. It compares what a client can see: status, headers, cookies, redirects and bodies. It also compares the files that each server writes in its copy of the `fresh` folders. [`rewa gate`](../gate/) compares functions; `rewa http` compares the server a client talks to.

## Describe both servers

Write `rewa.http.json` next to both servers. This example has a server in Node.js and its port in Go:

```json
{
  "schema": "rewa.http/1",
  "source": {
    "run": ["node", "server.mjs"],
    "env": { "PORT": "{port}" }
  },
  "candidate": {
    "build": ["go", "build", "-C", "goport", "-o", "server", "."],
    "run": ["./goport/server"],
    "env": { "PORT": "{port}" }
  },
  "fresh": ["data"],
  "requests": "requests.jsonl"
}
```

- `source` is the original and `candidate` is the port. Both can have a `build` command.
- `{port}` is a free port that REWA picks. Write it where the server reads its port, in `env` or in `run`.
- `fresh` lists the files and folders with the data. Each run gets a new copy, so your project does not change.
- `requests` names the file with the requests.

A server starts in a folder that holds only the copies of `fresh`. List every file that the server reads from its current folder. For `python -m uvicorn app.main:app`, that includes the folder `app`.

When the data is in a database server, add `"reset": ["node", "reset-data.mjs"]`. This command of yours puts the test data back. REWA runs it before each run, with the `env` of the side that runs next.

## Write the requests

Write one request per line in `requests.jsonl`:

```json
{"name":"list","path":"/posts?limit=10"}
{"name":"create","method":"POST","path":"/posts","json":{"title":"Third post"},"save":{"id":"/id"}}
{"name":"read","path":"/posts/{{id}}"}
{"name":"unknown","path":"/posts/99"}
{"name":"login","method":"POST","path":"/login","json":{"name":"ada"},"save":{"token":"/token","sid":"cookie:sid"}}
{"name":"me","path":"/me","headers":{"authorization":"Bearer {{token}}","cookie":"sid={{sid}}"}}
{"name":"after restart","path":"/posts/{{id}}","restart":true}
{"name":"delete","method":"DELETE","path":"/posts/1"}
```

- Only `path` is required. A body stands in `json`, `text` or `base64`.
- `save` keeps a value of the answer, and `{{id}}` puts it into a later request.
- `save` reads a JSON path (`/id`), a header (`header:location`), a cookie (`cookie:sid`) or a text (`match:value="(.*?)"`).
- `restart` starts the server again on the same data before the request. This finds a port that keeps its data only in memory.
- `session` gives requests with the same name a server and data of their own.

When every request needs the same header, write it once into `rewa.http.json`:

```json
"headers": { "x-api-key": "test-key" }
```

REWA also tries requests without the key and with a wrong one. Use a test key, because the file is part of your project.

### Send exact bytes

A raw request sends exactly the bytes that you write. Use it for another HTTP version, a missing `Host` header or several requests on one connection.

```json
{"name":"old","raw":"GET /a.txt HTTP/1.0\r\n\r\n"}
{"name":"without a host","raw":"GET /a.txt HTTP/1.1\r\n\r\n"}
```

`raw` stands in place of `method`, `path`, `headers` and the body. Write each byte as one character, up to `\u00ff`. For these requests, REWA also compares whether the server closes the connection.

A header can also be a list, such as `"accept-encoding": ["br", "gzip"]`. REWA sends it once for each value.

## Record and check

Record the original once. Then check the port as often as you need.

```bash
rewa http record
rewa http check
```

This port sends `null` where the original sends an empty list:

```text
✗ 4 of 8 requests and 21 of 113 extra requests differ   9.6 s

✗ list   GET /posts?limit=10
    body /1/tags   original [], port null   (the port sends null, the original a list)
    the same in create, read, after restart, list without limit, list from another site and 19 more

8 places were compared by kind and not by value, because the original changes them too.

Next: fix this in the port, then run the same command again.
Everything: .rewa/last/http.json
```

Repair the port and run the same command again:

```text
✓ PASSED   8 requests and 113 extra requests match   10.5 s

Compared by kind and not by value, because the original changes them too:
    body /key                           a UUID                                    create, read, after restart and 15 more
    body /createdAt                     a date such as 2026-12-27T04:03:25.387Z   create, read, after restart and 15 more
    cookie sid                          a value that only the server reads        login, login with name of 30 letters é, login with name of 240 letters é and 9 more
    body /token                         48 hex digits                             login, login with name of 30 letters é, login with name of 240 letters é and 9 more
    file data/posts.json /*/key         a UUID                                    the files
    file data/posts.json /*/createdAt   a date such as 2026-12-27T04:03:25.387Z   the files

These requests only: this is strong evidence, not a proof.

Everything: .rewa/last/http.json   Receipt: .rewa/runs/http-20261227-040331-d9c634/receipt.json
```

REWA sends each request to the original twice. A value that changes between the two runs, such as an id or a date, is compared only by its kind. The result lists these places.

The extra requests come from yours: a missing field, an unknown id, broken JSON or another method. REWA also tries forms that few people send, such as a broken `%` in the path or a doubled slash. Both servers must answer them alike. REWA makes 60 to 300 of them, as many as the original answers in about two seconds. `--extra 1000` sets another number, and `--extra 0` makes none.

It also puts numbers at the edge into path parts, query values and body text, such as `/bytes/9007199254740993` and `?delay=1e21`. Rare letters such as `İßǅ` go into the same places.

The answer shows up to five differences. Find all of them in `.rewa/last/http.json`.

The check is incomplete, with exit code `3`, when every request ended with an error. Then no right answer was compared.

An answer that does not fit its own headers, such as plain text that says it is packed, cannot be read. `rewa http record` keeps all other answers, names this one and ends incomplete.

A stack trace belongs to the language of a server. REWA leaves it out on both sides, compares the error with its message, and says so. A port that sends stack frames of the original's runtime gets a warning.

## Servers that send files

REWA checks that a file server gives away nothing outside of its folder. In several languages, a whole path or a drive letter replaces the folder when a program joins paths. This port in Rust adds each part of the address with `PathBuf::push`:

```text
✗ a with a drive letter and no slash   GET /C:rewa-outside.txt
    status   the port gives away a file outside of the folder that it serves
      original 404 There is no such page
      port     200 REWA put this file where the server starts. No request may read it.
```

REWA puts the file `rewa-outside.txt` into the copied folder where the server starts. Your project does not change.

It also tries names that no file can have, streams of a file and a dot at the end of a path. It sends raw `<` and `"` in a query. A port may refuse these in the way of its library. The result names such answers and does not count them.

## What one request alone does not show

After the extra requests, REWA starts both servers once more and asks what only many or unusual requests show.

- **Still there:** REWA repeats requests that end with an error 40 times. Then it asks whether the port still answers.
- **At once:** 40 requests go out at the same moment. Each answer must be the one that the server gives to the same request alone.
- **Waiting:** When the original waits during a request, REWA sends it 40 times at once and compares the total time.
- **Raw:** REWA writes requests to a socket that no HTTP client sends, such as one with two different lengths.

This port has eight threads, and each request waits for half a second:

```text
✗ slow 40 times at once   GET /slow
    time   original all answers after 511 ms, port all answers after 2505 ms   (the port lets requests wait for each other)
```

This port reads the body by the wrong header, so another request can hide in it:

```text
✗ create with Content-Length and chunks, and another request inside   POST /notes {"title":"plum","stars":5}
    answer   original 400, port 400 and 200   (the port answers a request that hides in the body of another one)
```

REWA also adds 80 items to a list when a recorded request adds to it and another one reads it. Some values have another type. This port cannot sort them:

```text
✗ by title with 80 more items as sort=stars   GET /notes?sort=stars
    status
      original 200 [{"id":17,"title":"plum","stars":-1},{"id":81,"title":"","stars":-1},{"id":89,"title":"","stars":-1},{"id":97,"title":"","stars":-1},{"id":5,"title":"plum",...
      port     500 {"error": "internal error"}
```

`--extra 0` leaves all of this out.

## Seen and not compared

A library or the language decides some answers. A right port may give another one there, so REWA shows both values and does not refuse the port. This is a part of the output for a right port in Go:

```text
✓ PASSED   5 requests and 126 extra requests match   48.4 s

Seen and not compared, because a library or the language decides it:
    all with /%zz at the end and 3 more: status   original 404 {"error":"not found"}, port 400 400 Bad Request   (neither side takes it, each library in its own way)
    create with stars as 1e999: status   original 201 {"id":19,"title":"plum","stars":null}, port 400 {"error":"invalid JSON"}   (the port refuses data that not every JSON reader takes)
    create with title as half of an emoji: body /title   original "a\ud83d", port "a�"   (half of an emoji, which many languages replace)
```

Read these lines once. When one of them matters to your users, repair it in the port. The output shows up to five of them, and `.rewa/last/http.json` has all.

## Start the server in several ways

The options of a server change its answers. Name each way to start it under `variants` in `rewa.http.json`:

```json
"variants": [{ "name": "read-only", "args": ["--read-only"] }]
```

REWA starts both servers once more with these arguments. It sends the same requests, with fresh data. This port forgets the option:

```text
✗ 1 of 6 requests and 1 file differ   6.1 s

✗ read-only: add   POST /
    status   original 403 {"error":"read only"}, port 201 {"count":1}
✗ the files
    file data/count (session read-only) line 1   original 0, port 1

Both servers were also started in these ways:
    read-only   --read-only   2 of 3 requests match
```

- `args` stands behind the command of both servers. `env` adds variables.
- `requests` names a file with the requests of this variant. Without it, the variant gets the requests of the configuration.

## Let REWA write the requests

You do not have to write them by hand:

```bash
rewa http capture --to http://127.0.0.1:3000 --listen 4000 --out requests.jsonl
rewa http import --openapi openapi.json --out requests.jsonl
```

The capture command runs until Ctrl+C and was not run here.

`rewa http capture` stands between your app and the original. Use your app or run its tests with `http://127.0.0.1:4000`, then press Ctrl+C. The file holds what was typed, passwords included, so use test accounts.

`rewa http import` writes one valid request for each operation of an OpenAPI or Swagger file.

## Compare calls to other services

A server often asks other services, such as a price service or a bank. REWA can compare these calls too. Name each service with its real address, and write `{outgoing:<name>}` where your server reads that address:

```json
{
  "source": {
    "run": ["node", "server.mjs"],
    "env": { "PORT": "{port}", "PRICES": "{outgoing:prices}" }
  },
  "candidate": {
    "run": ["./port/server"],
    "env": { "PORT": "{port}", "PRICES": "{outgoing:prices}" }
  },
  "outgoing": { "prices": "http://127.0.0.1:5000" }
}
```

Start the services, then record the original. REWA asks the real services once. After that, both versions get the stored answers, so you can stop the services.

This port sends a query with another name:

```text
✗ 2 of 2 requests differ   1.0 s

✗ total   GET /total?sku=mug
    call 1 to prices /query/sku   original "sku", port "SKU"   (the key has another name)
    the same in order
```

- REWA compares the method, path, query, headers and body of each call.
- The order of query keys means nothing. The same holds for calls that were sent at the same time.
- A call that nobody recorded gets the status 404 in both versions.
- The check is incomplete when no request made the original ask a named service.
- REWA compares calls over HTTP. It does not see what a server sends to a database.

## Leave parts out

A person can leave parts out of the comparison. Every result names them.

```json
{
  "headers": ["etag"],
  "json": ["/took", "/items/*/score"],
  "files": ["data/*.log"],
  "bodies": ["news"],
  "extra": ["another method"]
}
```

Write this object under `ignore` in `rewa.http.json`:

- `headers` also takes `set-cookie` for all cookies and `status text` for the words behind the status.
- In a `json` path, `*` stands for one key or index and `**` for any number of them.
- `bodies` holds names of requests. REWA still compares their status and headers.
- `extra` holds kinds of extra requests, named by the words that the result uses. The first kinds are `a number out of range`, `a number at the edge`, `half of an emoji` and `200 nested lists`. Then come `a field with a special name`, `a header outside ASCII`, `a broken content type` and `the same header twice`. More kinds are `a standard header with an edge value`, `a long list of mixed values` and `an error many times`. The last two are `several requests at once` and `a raw request`.

REWA never compares the headers `Date`, `Connection`, `Transfer-Encoding`, `Server` and `X-Powered-By`. It compares `Content-Length` only for `HEAD`. It names server-sent events and the messages of a WebSocket as not compared.

## More keys

| Key | What it does |
| --- | --- |
| `headers` | Headers that go with every request. A request can name its own value. |
| `outgoing` | Other services that both servers ask, each with its real address. |
| `variants` | Other ways to start both servers, each with a name and with `args`, `env` or both. |
| `passEnv` | Names variables of your shell that both servers get. Without it, they get `PATH` and a few others only. |
| `ready` | The path that REWA asks until a server answers. Default: `/`. |
| `port`, for one side | The port of a server that cannot take another one. |
| `cwd`, for one side | The copied folder in which the server starts. |
| `limits` | `readyTimeoutMs`, `timeoutMs`, `bodyBytes` and `fileBytes`. |

On Linux and macOS, both servers run in the time zone UTC. On Windows they use the time zone of the computer, because Go, Rust and .NET read no other one there.

## Commands

Each command reads `rewa.http.json` in the current folder. `--config` names another file, such as `rewa.http.admin.json` for a second server. Each file has a record of its own.

| Command | What it does |
| --- | --- |
| `rewa http record` | Sends the requests to the original twice and stores the answers. |
| `rewa http check` | Builds the port, sends the same requests and compares. It records the original when no record exists. |
| `rewa http capture` | Writes what your app sends to a requests file. |
| `rewa http import --openapi <file>` | Writes requests from an OpenAPI or Swagger file. |
| `rewa http shadow` | Lets the original answer your users, sends a copy of each request to the port and reports the differences. See [Large and mixed systems](../systems/#compare-live-requests). |
| `rewa http verify --receipt <file>` | Checks the digests of a receipt and repeats a pass. |
