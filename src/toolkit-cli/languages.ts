// Language names as people write them. Every list of languages comes from the
// registry; this only spells an id: "typescript" is TypeScript, "csharp" is C#.

import { kitOf } from "../adapters/lang/kits.js";

export function languageName(id: string): string {
  return kitOf(id)?.title ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/script$/, "Script");
}
