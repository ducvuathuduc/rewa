// Bounded tool results (W09). A tool result goes into the agent's context, so
// its JSON text is capped. When a result is larger, the longest arrays and
// strings are cut to a prefix, each cut is listed under `truncated` with the
// original and the kept length, and `next` names the tool that reads the full
// data when a report file exists. The capped object is both the text and the
// structuredContent of the response.

export const RESULT_TEXT_LIMIT = 24 * 1024;

export interface Truncation {
  /** Path of the cut field, e.g. "report.divergences" or "witnesses[0].input". */
  field: string;
  /** Items (array) or characters (string) before the cut. */
  total: number;
  /** Items or characters kept. */
  shown: number;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? "");

interface Spot {
  parent: Json[] | { [k: string]: Json };
  key: string | number;
  path: string;
  size: number;
}

/** The largest array (of two or more items) or string below `root`, by JSON bytes. */
function largest(root: { [k: string]: Json }): Spot | undefined {
  let best: Spot | undefined;
  const visit = (parent: Spot["parent"], key: string | number, path: string, v: Json): void => {
    if (typeof v === "string" || (Array.isArray(v) && v.length > 1)) {
      const size = bytes(v);
      if (best === undefined || size > best.size) best = { parent, key, path, size };
    }
    if (Array.isArray(v)) v.forEach((x, i) => visit(v, i, `${path}[${i}]`, x));
    else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) visit(v, k, path === "" ? k : `${path}.${k}`, x);
  };
  for (const [k, v] of Object.entries(root)) {
    // The envelope stays whole.
    if (k === "status" || k === "tool") continue;
    visit(root, k, k, v);
  }
  return best;
}

/** Where the full data can be read again, when the result names a report file. */
function nextCall(result: { [k: string]: Json }): Json | undefined {
  if (result.next !== undefined) return undefined;
  if (typeof result.reportPath === "string" && result.tool !== "parity_report") {
    return { tool: "parity_report", arguments: { reportPath: result.reportPath } };
  }
  return undefined;
}

/** Returns `result` unchanged when its JSON fits in `limit` bytes, else a cut copy that fits. */
export function boundResult<T extends Record<string, unknown>>(result: T, limit: number = RESULT_TEXT_LIMIT): T | Record<string, unknown> {
  if (bytes(result) <= limit) return result;
  const out = JSON.parse(JSON.stringify(result)) as { [k: string]: Json };
  const cuts = new Map<string, Truncation>();
  const next = nextCall(out);
  const view = (): { [k: string]: Json } => ({
    ...out,
    truncated: [...cuts.values()] as unknown as Json,
    ...(next === undefined ? {} : { next }),
  });
  for (let round = 0; round < 400 && bytes(view()) > limit; round++) {
    const spot = largest(out);
    if (spot === undefined || spot.size < 64) break;
    const v = (spot.parent as Record<string | number, Json>)[spot.key];
    const total = cuts.get(spot.path)?.total ?? (v as string | Json[]).length;
    const kept = typeof v === "string" ? v.slice(0, Math.floor(v.length / 2)) : (v as Json[]).slice(0, Math.floor((v as Json[]).length / 2));
    (spot.parent as Record<string | number, Json>)[spot.key] = kept;
    cuts.set(spot.path, { field: spot.path, total, shown: kept.length });
  }
  const bounded = view();
  if (bytes(bounded) <= limit) return bounded;
  // Too many small fields to cut: keep the envelope only.
  return {
    status: result.status,
    tool: result.tool,
    truncated: [{ field: "(result)", total: bytes(result), shown: 0 }],
    message: "The result is too large to return; read the files it names directly.",
    ...(next === undefined ? {} : { next }),
  };
}
