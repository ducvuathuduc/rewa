---
title: Web applications
summary: Repeat the same user flows on the original site and on the rewrite, in a real browser, and compare what the user gets.
---

# Web applications

`rewa web` opens the original and the rewrite in Chromium, repeats the same steps on both and compares each checkpoint.

```bash
rewa web check --config rewa.web.json
```

> [!WARNING]
> `rewa web` starts the servers in the configuration as they are written. Use it for applications you trust.

## Describe the two applications

Create `rewa.web.json` with one server for each side.

```json
{
  "schema": "rewa.web/1",
  "source": {
    "serve": { "name": "original", "run": ["node", "serve.mjs", "original", "5311"], "ready": "http://127.0.0.1:5311/", "fresh": ["original"] }
  },
  "candidate": {
    "serve": { "name": "port", "run": ["node", "serve.mjs", "port", "5312"], "ready": "http://127.0.0.1:5312/", "fresh": ["port"] }
  },
  "flows": "flows.json"
}
```

- `run` starts the server. It works in an empty folder, so list the folders it needs in `fresh`.
- `ready` is the local address that answers when the server is up.

## Write the flows

A flow is what a user does. A `snapshot` step is a checkpoint.

```json
{
  "schema": "rewa.web-flows/1",
  "flows": [
    {
      "name": "add-two",
      "steps": [
        { "goto": "/" },
        { "fill": { "label": "Quantity" }, "value": "2" },
        { "click": { "role": "button", "name": "Add" } },
        { "snapshot": "after-click" }
      ]
    }
  ]
}
```

## Read the answer

The first run also records the original. In this real example the rewrite adds text instead of numbers:

```text
REWA web check   FAILED   0/1 flows, 0/1 checkpoints matched in 4659 ms
add-two   failed   add-two/after-click aria line 5: "- paragraph: \"Total: 2\"" (source) vs "- paragraph: \"Total: 02\"" (candidate)   (+1 more)
```

The original shows "Total: 2" and the rewrite shows "Total: 02". After the fix:

```text
REWA web check   PASSED   1/1 flows, 1/1 checkpoints matched in 1645 ms
```

Exit code `0` means every checkpoint matched. `1` means one differs. `3` means something could not be compared.

## What is compared

At each checkpoint: the address, the title, the page structure, the text a screen reader gets, API calls and page errors.

Canvas, video, frames and WebSockets are not compared. Neither are colors and layout. Report them as not checked.

## After the original changes

```bash
rewa web record --config rewa.web.json
```

The command repeats every flow twice on the original. When the two runs differ, it exits with `3`. Remove the changing value, such as a clock, from the flow.
