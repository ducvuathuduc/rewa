/**
 * The profile after an edit. A field that is not in the patch stays, and null clears it.
 *
 * @param {{ name: string, email: string | null, age: number | null }} profile
 * @param {{ name?: string, email?: string | null, age?: number | null }} patch
 * @returns {{ name: string, email: string | null, age: number | null }}
 */
export function applyPatch(profile, patch) {
  return {
    name: patch.name === undefined ? profile.name : patch.name,
    email: patch.email === undefined ? profile.email : patch.email,
    age: patch.age === undefined ? profile.age : patch.age,
  };
}
