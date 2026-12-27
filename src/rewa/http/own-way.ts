// Where a library or the standard lets a server choose. A right port may give
// another answer there, so it is named and not called a difference.

import type { Answer } from "./client.js";
import { isGood } from "./client.js";
import type { Difference } from "./compare.js";
import type { ExtraKind } from "./extra.js";
import type { Step } from "./run.js";

/** Answers to a part, a version or a date that makes no sense: all of them are sound, and an error of the server is not. */
const SOUND = new Set([200, 206, 304, 416]);

const isRefusal = (status: number): boolean => status >= 400 && status < 500;

/** Half of an emoji in JSON, or the sign that many languages write in its place. */
const oneSign = (text: string): string => text.replace(/\\ud[89a-f][0-9a-f]{2}|\p{Surrogate}|\ufffd+/giu, "\ufffd");

interface OwnWayInput {
  step: Step;
  original: Answer;
  port: Answer;
  /** What the original answered to the recorded request behind this one. */
  plain?: Answer;
  /** The port gives the answer that belongs to the recorded request. */
  asPlain?: boolean;
  /** The original takes a header that stands there twice as if it stood there once. */
  takesOne?: boolean;
}

/** Why any other answer of the port may be right; undefined when it has to be the one of the original. */
export function ownWay({ step, original, port, plain, asPlain, takesOne }: OwnWayInput): string | undefined {
  switch (step.kind as ExtraKind | undefined) {
    case "a number out of range":
    case "half of an emoji":
    case "200 nested lists":
      return isGood(original.status) && isRefusal(port.status) ? "the port refuses data that not every JSON reader takes" : undefined;
    case "a broken content type":
      return isRefusal(port.status) || port.status === plain?.status ? "each library reads a broken content type in its own way" : undefined;
    case "a standard header with an edge value":
      return original.status !== port.status && SOUND.has(original.status) && SOUND.has(port.status) ? "the standard allows both answers" : undefined;
    case "a file outside of the folder":
      return isGood(original.status) && isRefusal(port.status) ? "the original gives away a file outside of its folder, and the port does not" : undefined;
    case "a stream of a file":
      return isGood(original.status) && isRefusal(port.status) ? "the port refuses a name with a colon, which only Windows takes for a file" : undefined;
    case "a dot at the end of the path":
      return asPlain === true || (port.status >= 300 && port.status < 500) ? "each library cleans such a path in its own way" : undefined;
    case "signs in the query that nobody escaped":
      return isGood(original.status) && port.status === 400 ? "the port refuses signs that an address may not hold" : undefined;
    case "the same header twice":
      return takesOne === false && port.status !== 0 && port.status < 500 ? "each library reads a header that comes twice in its own way" : undefined;
    default:
      return undefined;
  }
}

/** Why one difference of an answer is none; undefined when it is one. */
export function ownDetail(step: Step, d: Difference): string | undefined {
  switch (step.kind as ExtraKind | undefined) {
    case "half of an emoji":
      return oneSign(d.original) === oneSign(d.port) ? "half of an emoji, which many languages replace" : undefined;
    case "a field with a special name":
      return d.place.endsWith("/__proto__") ? "a field __proto__, which the language of the original drops" : undefined;
    case "a header outside ASCII":
      return d.original.includes("caf") ? "a header outside ASCII, which each library reads in its own way" : undefined;
    case "a standard header with an edge value":
      return d.part === "header content-encoding" && d.port === "(missing)" ? "the port sends the plain body, which every client reads" : undefined;
    case "a long list of mixed values":
      // Values that cannot be compared stand in the order that the steps of one sort leave them in.
      return step.sorted === true && d.part === "body" && !(d.place === "" && /(?:items|not JSON)$/.test(d.cause)) ? "the order of values that cannot be compared" : undefined;
    default:
      return undefined;
  }
}
