// Canonical DOM text of a page, for the second rendered-output check.
//
// The HTML is parsed with parse5 and printed one node per line: comments and
// script, style, noscript, template, link and meta elements dropped,
// attributes sorted by name, `class` tokens sorted and deduplicated, text
// whitespace collapsed, whitespace-only text dropped. Declared ignore lists
// remove attributes (exact name, or a prefix ending in `*`) and whole elements
// that carry a given attribute. Sorted attributes and ignore lists follow the
// ideas of open-wc semantic-dom-diff; no code is copied from it.

import { type DefaultTreeAdapterTypes, parse, parseFragment } from "parse5";

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

export interface DomOptions {
  ignoreAttributes: readonly string[];
  dropElementsWithAttribute: readonly string[];
}

const DROPPED = new Set(["script", "style", "noscript", "template", "link", "meta"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const escapeAttr = (v: string): string => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");

function matches(name: string, list: readonly string[]): boolean {
  return list.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : name === p));
}

function isElement(n: Node): n is Element {
  return "tagName" in n;
}

function attrName(a: { name: string; prefix?: string }): string {
  return a.prefix ? `${a.prefix}:${a.name}` : a.name;
}

function print(node: Node, depth: number, opts: DomOptions, out: string[]): void {
  const pad = "  ".repeat(depth);
  if (node.nodeName === "#text") {
    // HTML whitespace only: a no-break space is content.
    const text = (node as DefaultTreeAdapterTypes.TextNode).value.replace(/[ \t\n\f\r]+/g, " ");
    if (text !== " " && text !== "") out.push(pad + JSON.stringify(text));
    return;
  }
  if (!isElement(node)) return;
  const tag = node.tagName;
  if (DROPPED.has(tag)) return;
  const attrs = node.attrs.map((a) => ({ name: attrName(a), value: a.value }));
  if (attrs.some((a) => matches(a.name, opts.dropElementsWithAttribute))) return;
  const kept = attrs
    .filter((a) => !matches(a.name, opts.ignoreAttributes))
    .map((a) => (a.name === "class" ? { name: a.name, value: [...new Set(a.value.split(/[ \t\n\f\r]+/).filter((t) => t !== ""))].sort().join(" ") } : a))
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  out.push(`${pad}<${tag}${kept.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join("")}>`);
  if (VOID.has(tag)) return;
  for (const c of node.childNodes) print(c, depth + 1, opts, out);
  out.push(`${pad}</${tag}>`);
}

/**
 * The canonical text of `html`. An HTML string starting with `<body` (the
 * page's `document.body.outerHTML`) keeps the body element and its
 * attributes; any other string is parsed as a fragment.
 */
export function canonicalDom(html: string, opts: DomOptions): string {
  const out: string[] = [];
  if (/^\s*<body[\s>]/i.test(html)) {
    const doc = parse(html);
    const htmlEl = doc.childNodes.find(isElement);
    const body = htmlEl?.childNodes.find((n): n is Element => isElement(n) && n.tagName === "body");
    if (body !== undefined) print(body, 0, opts, out);
  } else {
    for (const c of parseFragment(html).childNodes) print(c, 0, opts, out);
  }
  return out.length === 0 ? "" : out.join("\n") + "\n";
}
