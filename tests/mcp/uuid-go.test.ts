import { expect, it } from "vitest";
import { parseMcpArgs } from "../../src/mcp/main.js";
import { uuidEnabled, verifyUuid } from "../../src/mcp/uuid-go.js";

it("keeps UUID execution separate from server-wide approval", () => {
  const cwd = process.cwd();
  expect(parseMcpArgs([]).uuidRoot).toBeUndefined();
  expect(parseMcpArgs(["--uuid-go-root", "."])).toMatchObject({uuidRoot:cwd, approved:false});
  expect(() => parseMcpArgs(["--uuid-go-root"])).toThrow();
  expect(() => parseMcpArgs(["--uuid-go-root",".","--uuid-go-root","."])).toThrow();
  expect(uuidEnabled(cwd)).toBe(false);
  expect(uuidEnabled(cwd, cwd + "-elsewhere")).toBe(false);
  expect(uuidEnabled(cwd, cwd)).toBe(false);
  expect(verifyUuid(cwd,cwd,{}).result).toMatchObject({status:"denied",accepted:false});
  expect(verifyUuid(cwd,cwd,{repoRoot:cwd}).result).toMatchObject({status:"invalid arguments",accepted:false});
});
