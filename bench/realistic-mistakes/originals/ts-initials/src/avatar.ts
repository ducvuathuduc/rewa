/** Letters for an avatar: "Ada King Lovelace" gives "AL". */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter(word => word !== "");
  if (words.length === 0) return "?";
  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : "";
  return (first + last).toUpperCase();
}
