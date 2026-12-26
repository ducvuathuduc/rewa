// Web framework pairs `rewa web` knows. Only the pair an application was
// actually ported and checked on is listed; the hazards are what a port of
// that pair gets wrong most often.

import { WebUsageError } from "./config.js";

export interface WebPair {
  pair: string;
  source: string;
  target: string;
  status: "experimental";
  note: string;
  hazards: string[];
}

export const WEB_PAIRS: readonly WebPair[] = [
  {
    pair: "react->solid",
    source: "React with react-dom",
    target: "SolidJS 2",
    status: "experimental",
    note: "checked in a browser by rewa web; one application ported so far",
    hazards: [
      "component bodies run once in Solid",
      "destructuring props loses reactivity",
      "useEffect/useMemo map to createEffect/createMemo with different timing",
      "list keys map to <For>",
      "headless UI libraries generate different ids and data attributes",
      "@testing-library/react tests move to @solidjs/testing-library",
    ],
  },
];

/** The pair named `name`. Throws WebUsageError listing the known pairs. */
export function findWebPair(name: string): WebPair {
  const found = WEB_PAIRS.find((p) => p.pair === name);
  if (found === undefined) throw new WebUsageError(`pair: unknown web pair ${name}; known pairs: ${WEB_PAIRS.map((p) => p.pair).join(", ")}`);
  return found;
}
