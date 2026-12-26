// The to-do web fixture (tests/fixtures/web/todo) copied to a work folder
// with a rewa.web.json on free ports, shared by the web CLI and MCP tests.

import { cpSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";

export const WEB_FIXTURE = join(__dirname, "..", "fixtures", "web", "todo");

export async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

export interface WebProject {
  config: string;
  dir: string;
  appPort: number;
  apiPort: number;
}

/** Copy the fixture to `dir` and write a rewa.web.json for the `source` and `candidate` app folders. */
export async function webProject(
  dir: string,
  source: string,
  candidate: string,
  extra: Record<string, unknown> = {},
  candidateServe?: (appPort: number) => Record<string, unknown>,
): Promise<WebProject> {
  cpSync(WEB_FIXTURE, dir, { recursive: true });
  const appPort = await freePort();
  const apiPort = await freePort();
  const app = (folder: string) => ({
    name: "app",
    run: ["node", "serve.mjs", folder, String(appPort)],
    env: { API_URL: `http://127.0.0.1:${apiPort}` },
    ready: `http://127.0.0.1:${appPort}/`,
    bind: [folder],
  });
  const config = join(dir, "rewa.web.json");
  writeFileSync(config, JSON.stringify({
    schema: "rewa.web/1",
    pair: "react->solid",
    source: { serve: app(source) },
    candidate: { serve: candidateServe?.(appPort) ?? app(candidate) },
    services: [{ name: "api", run: ["node", "api.mjs", String(apiPort)], ready: `http://127.0.0.1:${apiPort}/api/health` }],
    flows: "flows.json",
    capture: { network: { include: { api: `http://127.0.0.1:${apiPort}/api/` } } },
    ...extra,
  }, null, 2));
  return { config, dir, appPort, apiPort };
}
