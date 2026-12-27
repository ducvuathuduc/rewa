/**
 * A part of a web address for a title: "Hello, World!" gives "hello-world".
 *
 * @param {string} title
 * @param {{ separator?: "-" | "_", maxLength?: number }} [options]
 * @returns {string}
 */
export function slugify(title, options = {}) {
  const separator = options.separator ?? "-";
  const maxLength = options.maxLength ?? 40;
  const words = title.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  let slug = words.join(separator);
  if (maxLength > 0 && slug.length > maxLength) {
    slug = slug.slice(0, maxLength).replace(/[-_]+$/, "");
  }
  return slug;
}
