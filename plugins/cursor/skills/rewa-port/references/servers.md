# Web servers, in any two languages

REWA sends the same requests to the original server and to the port. It compares status, headers, cookies, redirects, bodies and the files that both leave behind. A frontend that worked with the original then works with the port.

1. Write `rewa.http.json` next to both servers:

   ```json
   {
     "schema": "rewa.http/1",
     "source": { "run": ["node", "server.mjs"], "env": { "PORT": "{port}" } },
     "candidate": { "build": ["go", "build", "-C", "port", "-o", "server", "."], "run": ["./port/server"], "env": { "PORT": "{port}" } },
     "fresh": ["data"],
     "requests": "requests.jsonl"
   }
   ```

   - `{port}` is a free port that REWA picks. Write it where the server reads its port.
   - `fresh` names every file and folder that the server reads or writes. Each run gets a new copy.
   - Data in a database server: add `"reset": ["node", "reset-data.mjs"]`, a command that puts the test data back.
   - Variables of the shell that both servers need go into `"passEnv": ["DATABASE_URL"]`.
   - A key that every request needs goes into `"headers": {"x-api-key": "test"}`.
   - Options of the server: add `"variants": [{"name": "read-only", "args": ["--read-only"], "env": {"READ_ONLY": "1"}}]`. Each variant starts both servers in that way, with its `args` behind the command and its `env` added to both sides, and sends the same requests, or those of its own `"requests"` file. Cover every option that changes an answer.
   - Other services that the server asks: add `"outgoing": {"prices": "http://127.0.0.1:5000"}`, and write `{outgoing:prices}` where each server reads that address. REWA asks the real service once and compares what both servers send to it.

2. Write one request per line in `requests.jsonl`. Take them from the original's routes and tests, and cover every route and every error:

   ```json
   {"name": "create", "method": "POST", "path": "/posts", "json": {"title": "a"}, "save": {"id": "/id"} }
   {"name": "read", "path": "/posts/{{id}}"}
   {"name": "login", "method": "POST", "path": "/login", "json": {"name": "ada"}, "save": {"sid": "cookie:sid"} }
   {"name": "me", "path": "/me", "headers": {"cookie": "sid={{sid}}"} }
   {"name": "after restart", "path": "/posts/{{id}}", "restart": true}
   ```

   `save` keeps a JSON path (`/id`), a header (`header:location`) or a cookie (`cookie:sid`) for later requests. For an OpenAPI file, `rewa http import --openapi openapi.json --out requests.jsonl` writes a first version.

3. Build the port and compare every answer. The first run also records the original:

   ```sh
   rewa http check --config rewa.http.json
   ```

   REWA also makes requests of its own from yours: a missing field, an unknown id, broken JSON, another method, a broken `%` in the path.

4. Repair every difference in the port, then repeat step 3. All of them are in `.rewa/last/http.json`.

Exit codes: 0 passed, 1 an answer differs, 3 something could not be compared. A value that changes in the original too, such as an id or a date, is compared by its kind. The result lists each such place. Leave nothing out under `ignore` without asking the user. WebSocket messages and server-sent events are never compared: report them as unchecked. Stack traces are left out on both sides, so never imitate one in the port.

When it passes, `rewa measure --config rewa.http.json` compares requests per second, memory and size. The MCP tool `compare` does step 3 with `config`, and also this with `speed`.

Before a release, `rewa http shadow --to <address of the original> --copy-to <address of the port>` compares both with real users. The original answers them, and the port gets a copy of each request that only reads. `rewa http shadow --report` shows the differences so far.
