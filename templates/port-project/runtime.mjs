// Run a trusted snapshot with the dependencies installed by its owner.
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { appendFileSync } from "node:fs";
import { Server } from "node:net";
const parentURL = pathToFileURL(
  join(process.env.REWA_SOURCE_ROOT, "package.json"),
).href;
const seen = new Set();
registerHooks({
  resolve(specifier, context, next) {
    if (
      !/^(?:@[^/]+\/)?[\w-]+(?:\/.*)?$/.test(specifier) ||
      context.parentURL?.includes("/node_modules/")
    )
      return next(specifier, context);
    const resolved = next(specifier, { ...context, parentURL });
    if (resolved.url.startsWith("file:")) {
      const pkg = specifier
        .split("/")
        .slice(0, specifier.startsWith("@") ? 2 : 1)
        .join("/");
      if (!seen.has(pkg)) {
        seen.add(pkg);
        appendFileSync(process.env.REWA_IMPORTS, pkg + "\n");
      }
    }
    return resolved;
  },
});
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  if (typeof args[0] === "object" && args[0] !== null)
    args[0] = { ...args[0], host: "127.0.0.1" };
  else if (typeof args[1] === "string") args[1] = "127.0.0.1";
  else args.splice(1, 0, "127.0.0.1");
  return listen.apply(this, args);
};
