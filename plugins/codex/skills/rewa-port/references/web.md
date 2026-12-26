# Web apps

REWA runs the same user flows in Chromium on the original and the port. At each checkpoint it compares the URL, title, accessibility tree, DOM, API calls and page errors.

1. Write `rewa.web.json` with one server for each side:

   ```json
   {
     "schema": "rewa.web/1",
     "source": { "serve": { "name": "original", "run": ["npm", "start"], "ready": "http://localhost:3000/" } },
     "candidate": { "serve": { "name": "port", "run": ["npm", "start", "--prefix", "port"], "ready": "http://localhost:3001/" } },
     "flows": "flows.json"
   }
   ```

2. Write the flows. A `snapshot` step is a checkpoint:

   ```json
   {
     "schema": "rewa.web-flows/1",
     "flows": [
       {
         "name": "login",
         "steps": [
           { "goto": "/" },
           { "fill": { "label": "Email" }, "value": "a@example.org" },
           { "click": { "role": "button", "name": "Sign in" } },
           { "snapshot": "signed-in" }
         ]
       }
     ]
   }
   ```

3. Compare every flow. The first run also records the original:

   ```sh
   rewa web check --config rewa.web.json
   ```

4. Repair every failed flow, then repeat step 3 once.

Exit codes: 0 passed, 1 a flow differs, 3 something could not be compared. Canvas, video, iframes and WebSockets are never compared: report them as unchecked. Never hide a difference that the accessibility tree also shows.

React to SolidJS: a component body runs once, destructured props lose reactivity, effects run at another time and list keys become `<For>`.

A pass prints a receipt for `rewa web verify --receipt <receipt>`. The MCP tool `web_check` does step 3 with `config`.
