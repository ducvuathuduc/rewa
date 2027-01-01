// Text as a terminal shows it, keys as a terminal sends them, and the line that
// a person edits: also in Vietnamese, with wide signs and with emoji.
import { describe, expect, it } from "vitest";
import { type Field, edit, fieldOf, shownPart } from "../src/tui/field.js";
import { type Key, Keys } from "../src/tui/keys.js";
import { clean, clip, clipStart, fit, signs, widthOf, withoutColour, wrap } from "../src/tui/text.js";
import { numbers } from "./tui-fake-terminal.js";

const FAMILY = "👨‍👩‍👧";
const FLAG = "🇻🇳";
const RED = "\u001b[31m";
const PLAIN = "\u001b[39m";

describe("columns of a text", () => {
  it.each<[string, string, number]>([
    ["Latin letters", "abc", 3],
    ["Vietnamese, one code per letter", "Tiếng Việt".normalize("NFC"), 10],
    ["Vietnamese with loose marks", "Tiếng Việt".normalize("NFD"), 10],
    ["Chinese", "日本", 4],
    ["Korean", "한글", 4],
    ["wide punctuation", "，！", 4],
    ["half-wide Katakana", "ｱｲ", 2],
    ["emoji", "👍", 2],
    ["emoji with a skin colour", "👍🏽", 2],
    ["a family", FAMILY, 2],
    ["a flag", FLAG, 2],
    ["a text sign as emoji", "❤️", 2],
    ["the same sign as text", "❤", 1],
    ["Thai with marks", "ที่", 1],
    ["Thai with a vowel behind the letter", "กำ", 2],
    ["Hindi, two letters in one", "क्ष", 2],
    ["lines, blocks and arrows", "╭─╮█▌↑…❯✓", 9],
    ["colours", `${RED}ab${PLAIN}c`, 3],
    ["nothing", "", 0],
    ["a soft hyphen or a joiner alone", "\u200d", 0],
  ])("%s", (_, text, columns) => {
    expect(widthOf(text)).toBe(columns);
  });

  it("keeps a sign with its marks together", () => {
    expect(signs(`a${"ế".normalize("NFD")}${FAMILY}${FLAG}b`)).toEqual(["a", "ế".normalize("NFD"), FAMILY, FLAG, "b"]);
  });
});

describe("cutting", () => {
  it("cuts between signs and shows that there is more", () => {
    expect(clip("abcdef", 6)).toBe("abcdef");
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(clip("日本語", 4)).toBe("日…");
    expect(clip("abc", 1)).toBe("…");
    expect(clip("abc", 0)).toBe("");
    expect(clip("abcdef", 4, "..")).toBe("ab..");
    expect(clip("ab", 1, "..")).toBe("a");
  });

  it("closes colours that were open where it cut", () => {
    expect(clip(`${RED}abcdef${PLAIN}`, 4)).toBe(`${RED}abc…${PLAIN}`);
  });

  it("keeps the end of a path", () => {
    expect(clipStart("/home/lan/work/shop", 10)).toBe("…work/shop");
    expect(clipStart("shop", 10)).toBe("shop");
    expect(clipStart("/a/日本語", 6)).toBe("…本語");
  });

  it("fills up to a width", () => {
    expect(fit("ab", 4)).toBe("ab  ");
    expect(fit("日本語", 4)).toBe("日… ");
    for (const width of [0, 1, 2, 3, 7, 20]) expect(widthOf(fit(`${RED}日本 ${FAMILY}x${PLAIN}yz`, width))).toBe(width);
  });

  it("breaks lines at spaces, and a long word inside", () => {
    expect(wrap("one two three", 8)).toEqual(["one two", "three"]);
    expect(wrap("abcdefgh ij", 3)).toEqual(["abc", "def", "gh", "ij"]);
    expect(wrap("", 8)).toEqual([""]);
    expect(wrap("日本語", 1)).toEqual(["日本語"]);
  });
});

describe("text from outside", () => {
  it("cannot steer the terminal", () => {
    expect(clean("a\u001b[2Jb\u001b]0;title\u0007c\u001b]8;;http://x\u001b\\d\u001bcz")).toBe("abcdz");
    expect(clean("one\r\ntwo\tthree\nfour")).toBe("one two three four");
    expect(clean("ab\u0008\u007f\u009b31mc")).toBe("ab31mc");
    // Signs that turn the reading direction can make a file name look like another.
    expect(clean("file\u202Egnp.exe")).toBe("filegnp.exe");
    // Copied from a web page: a command with a sign that nobody sees is not found.
    expect(clean("\ufeff/ga\u200bte\u00ad --json\u2060")).toBe("/gate --json");
    expect(clean(`Việt ${FAMILY} 日本`)).toBe(`Việt ${FAMILY} 日本`);
    expect(withoutColour(`${RED}a${PLAIN}`)).toBe("a");
  });
});

const names = (keys: readonly Key[]): string[] => keys.map((k) => `${k.ctrl ? "ctrl+" : ""}${k.alt ? "alt+" : ""}${k.shift ? "shift+" : ""}${k.name}${k.text === undefined ? "" : `:${k.text}`}`);

describe("keys", () => {
  it.each<[string, string[]]>([
    ["abc", ["text:abc"]],
    ["é", ["text:é"]],
    ["\r", ["enter"]],
    ["\n", ["enter"]],
    ["\t", ["tab"]],
    ["\u001b[Z", ["shift+tab"]],
    ["\u007f", ["backspace"]],
    ["\b", ["backspace"]],
    ["\u001b\u007f", ["alt+backspace"]],
    ["\u0003", ["ctrl+c"]],
    ["\u0004", ["ctrl+d"]],
    ["\u001b[A", ["up"]],
    ["\u001bOA", ["up"]],
    ["\u001b[1;5C", ["ctrl+right"]],
    ["\u001b[1;3D", ["alt+left"]],
    ["\u001bOc", ["ctrl+right"]],
    ["\u001b\u001b[D", ["alt+left"]],
    ["\u001b[H", ["home"]],
    ["\u001b[1~", ["home"]],
    ["\u001b[4~", ["end"]],
    ["\u001b[3~", ["delete"]],
    ["\u001b[3;5~", ["ctrl+delete"]],
    ["\u001b[5~\u001b[6~", ["pageup", "pagedown"]],
    ["\u001bb", ["alt+b"]],
    ["\u001bO5D", ["ctrl+left"]],
    ["\u001b[1;2A", ["shift+up"]],
    // Keys without a use here, answers of the terminal, a report of the mouse.
    ["\u001b[15~\u001bOP\u001b[?1;2c\u001b[I\u001b]11;rgb:1/2/3\u0007x", ["text:x"]],
    ["\u001b[99;9X\u001b[[A\u001b[[Ex", ["text:x"]],
    ["\u0000", []],
    // Several keys that arrive together, as on a slow line.
    ["ab\u001b[D\u001b[3~c", ["text:ab", "left", "delete", "text:c"]],
    ["\u001b[A\u001b[B\r", ["up", "down", "enter"]],
    ["\t\r\t", ["tab", "enter", "tab"]],
    ["\r\rx", ["enter", "enter", "text:x"]],
    ["doctor\r\u0003", ["text:doctor", "enter", "ctrl+c"]],
    // Keys spelled with the number of their sign, as some terminals send them: also with Num Lock on, and when a key is let go.
    ["\u001b[99;5u", ["ctrl+c"]],
    ["\u001b[27;5;99~", ["ctrl+c"]],
    ["\u001b[99;133u", ["ctrl+c"]],
    ["\u001b[100;5u\u001b[27u\u001b[13u\u001b[9;2u", ["ctrl+d", "escape", "enter", "shift+tab"]],
    ["\u001b[127;3u\u001b[98;3u", ["alt+backspace", "alt+b"]],
    ["\u001b[97u\u001b[97:65;2u\u001b[233u", ["text:a", "text:A", "text:é"]],
    ["\u001b[99;5:3u\u001b[1;1:3Ax", ["text:x"]],
    ["\u001b[57441u\u001b[9999999u\u001b[?1u\u001b[u\u001b[0u\u001b[27;5~x", ["text:x"]],
    // Esc and then a key is not that key with Alt, except for Backspace.
    ["\u001b\u0003", ["escape", "ctrl+c"]],
    ["\u001b\r", ["escape", "enter"]],
    ["\u001b\u001b\u0004", ["escape", "escape", "ctrl+d"]],
  ])("%j", (sent, expected) => {
    expect(names(new Keys().push(sent))).toEqual(expected);
  });

  it("says the same however the bytes are cut", () => {
    const sent = Buffer.from("aế👍\u001b[1;5C\u001b[3~\u001bOA\u001bb\u001b[200~one\r\ntwo\u001b[201~\t\u001b]11;rgb:1/2/3\u001b\\\u001b[[Bz");
    const whole = names(new Keys().push(sent));
    expect(whole).toEqual(["text:aế👍", "ctrl+right", "delete", "up", "alt+b", "paste:one two", "tab", "text:z"]);
    const together = (all: readonly string[]): string => all.join(" ").replace(/ text:(?=[^ ]*)/g, (m, at: number, s: string) => (/text:[^ ]*$/.test(s.slice(0, at)) ? "" : m));
    for (let at = 1; at < sent.length; at++) {
      const keys = new Keys();
      expect(together(names([...keys.push(sent.subarray(0, at)), ...keys.push(sent.subarray(at))])), `cut at ${at}`).toBe(whole.join(" "));
    }
    const keys = new Keys();
    expect(together([...sent].flatMap((byte) => names(keys.push(Buffer.from([byte])))))).toBe(whole.join(" "));
  });

  it("puts parts together that arrive one by one", () => {
    const keys = new Keys();
    expect(names(keys.push("\u001b"))).toEqual([]);
    expect(keys.wait).toBe(50);
    expect(names(keys.push("["))).toEqual([]);
    expect(names(keys.push("1;5"))).toEqual([]);
    expect(names(keys.push("A"))).toEqual(["ctrl+up"]);
    expect(keys.wait).toBe(0);
    const letter = Buffer.from("ế");
    expect(names(keys.push(letter.subarray(0, 1)))).toEqual([]);
    expect(names(keys.push(letter.subarray(1)))).toEqual(["text:ế"]);
  });

  it("knows a lone Esc once nothing follows", () => {
    const keys = new Keys();
    keys.push("\u001b");
    expect(names(keys.flush())).toEqual(["escape"]);
    keys.push("\u001b[1;");
    expect(names(keys.flush())).toEqual([]);
    expect(names(keys.push("a"))).toEqual(["text:a"]);
    expect(names(keys.push("\u001b\u001b"))).toEqual([]);
    expect(names(keys.flush())).toEqual(["escape"]);
  });

  it("takes pasted text as one key, whatever is in it", () => {
    const keys = new Keys();
    expect(names(keys.push("\u001b[200~line one\nline two\r\u001b[201~\r"))).toEqual(["paste:line one line two", "enter"]);
    expect(names(keys.push("\u001b[200~half"))).toEqual([]);
    expect(keys.wait).toBe(1_000);
    expect(names(keys.push("\r\nrest\u001b[2"))).toEqual([]);
    expect(names(keys.push("01~x"))).toEqual(["paste:half rest", "text:x"]);
  });

  it("sees a paste without its marks, as old consoles send it", () => {
    expect(names(new Keys().push("rewa gate\r\nrewa pairs\r\n"))).toEqual(["paste:rewa gate rewa pairs"]);
    expect(names(new Keys().push("doctor\r"))).toEqual(["text:doctor", "enter"]);
  });

  it("never runs the rest of a paste that is too long", () => {
    const keys = new Keys();
    const seen = [...keys.push("\u001b[200~"), ...keys.push("x".repeat(90_000)), ...keys.push(`${"y".repeat(90_000)}\r\r`), ...keys.push("z\r\u001b[20"), ...keys.push("1~")];
    expect(seen.map((k) => k.name)).toEqual(["paste"]);
    expect(seen[0]!.text!.length).toBeLessThanOrEqual(100_000);
  });

  it("ends a paste whose end never comes", () => {
    const keys = new Keys();
    keys.push("\u001b[200~lost");
    expect(names(keys.flush())).toEqual(["paste:lost"]);
    expect(names(keys.push("a"))).toEqual(["text:a"]);
    // Ctrl+C is always heard.
    keys.push("\u001b[200~lost");
    expect(names(keys.push("\u0003"))).toEqual(["ctrl+c"]);
    expect(names(keys.push("b"))).toEqual(["text:b"]);
  });

  it("runs nothing when the last part of a paste comes late", () => {
    const keys = new Keys();
    keys.push("\u001b[200~gate");
    expect(names(keys.flush())).toEqual(["paste:gate"]);
    expect(names(keys.push(" --json\r\u001b[201~x"))).toEqual(["paste: --json", "text:x"]);
  });
});

/** The field after keys, with `|` where the cursor is. */
function after(start: string, ...keys: (string | Key)[]): string {
  const at = start.indexOf("|");
  let f: Field = at < 0 ? fieldOf(start) : { text: start.replace("|", ""), at };
  for (const k of keys) f = edit(f, typeof k === "string" ? { name: k } : k) ?? f;
  return `${f.text.slice(0, f.at)}|${f.text.slice(f.at)}`;
}
const ctrl = (name: string): Key => ({ name, ctrl: true });
const alt = (name: string): Key => ({ name, alt: true });

describe("the input line", () => {
  it("moves and deletes by whole signs", () => {
    expect(after(`a${FAMILY}b`, "left", "left")).toBe(`a|${FAMILY}b`);
    expect(after(`a${FAMILY}`, "backspace")).toBe("a|");
    expect(after("Việt".normalize("NFD"), "left", "backspace")).toBe("Vi|t");
    expect(after("|ab", "delete")).toBe("|b");
    expect(after("|ab", "left", "backspace")).toBe("|ab");
    expect(after("ab", "right", "delete")).toBe("ab|");
  });

  it("knows the keys of a shell", () => {
    expect(after("one two  ", ctrl("w"))).toBe("one |");
    expect(after("one two", alt("backspace"))).toBe("one |");
    expect(after("one| two", ctrl("u"))).toBe("| two");
    expect(after("one| two", ctrl("k"))).toBe("one|");
    expect(after("one two", ctrl("a"), ctrl("right"))).toBe("one| two");
    expect(after("one two", alt("b"), alt("d"))).toBe("one |");
    expect(after("one two", "home", ctrl("d"))).toBe("|ne two");
    expect(after("one two", "home", "end")).toBe("one two|");
  });

  it("puts text where the cursor is", () => {
    expect(after("a|c", { name: "text", text: "b" })).toBe("ab|c");
    expect(after("|", { name: "paste", text: "x".repeat(9_000) }).length).toBe(4_001);
    // The end of a paste that is too long is not half an emoji.
    const cut = after("|", { name: "paste", text: `${"x".repeat(3_999)}👍` });
    expect(cut).toBe(`${"x".repeat(3_999)}|`);
  });

  it("leaves other keys to the screen around it", () => {
    for (const k of [{ name: "enter" }, { name: "up" }, { name: "tab" }, ctrl("c"), alt("x")]) expect(edit(fieldOf("a"), k)).toBeUndefined();
  });

  it("does what a list of signs and a place in it would do, for 20,000 random keys", () => {
    const next = numbers(3);
    const SIGNS = ["a", "B", " ", " ", "-", "ế".normalize("NFD"), "日", "👍🏽", FAMILY, FLAG];
    let f = fieldOf();
    let all: string[] = [];
    let at = 0;
    /** The place behind the next word, over the spaces before it. */
    const beyond = (by: 1 | -1): number => {
      let to = at;
      const sign = (): string | undefined => all[by < 0 ? to - 1 : to];
      while (sign() === " ") to += by;
      while (sign() !== undefined && sign() !== " ") to += by;
      return to;
    };
    const cut = (to: number): void => {
      all.splice(Math.min(at, to), Math.abs(to - at));
      at = Math.min(at, to);
    };
    const put = (some: string[]): Key => {
      all.splice(at, 0, ...some);
      at += some.length;
      return { name: some.length > 1 ? "paste" : "text", text: some.join("") };
    };
    const some = (n: number): string[] => Array.from({ length: n }, () => SIGNS[next(SIGNS.length)]!);
    const back = (): number => Math.max(0, at - 1);
    const on = (): number => Math.min(all.length, at + 1);
    const actions: (() => Key)[] = [
      () => put(some(1)), () => put(some(1)), () => put(some(1)), () => put(some(1)), () => put(some(7)),
      () => ((at = back()), { name: "left" }), () => ((at = on()), { name: "right" }), () => ((at = back()), ctrl("b")), () => ((at = on()), ctrl("f")),
      () => ((at = 0), { name: "home" }), () => ((at = all.length), { name: "end" }), () => ((at = 0), ctrl("a")), () => ((at = all.length), ctrl("e")),
      () => ((at = beyond(-1)), ctrl("left")), () => ((at = beyond(1)), alt("right")),
      () => (cut(back()), { name: "backspace" }), () => (cut(on()), { name: "delete" }), () => (cut(on()), ctrl("d")),
      () => (cut(beyond(-1)), ctrl("w")), () => (cut(beyond(-1)), alt("backspace")), () => (cut(beyond(1)), alt("d")),
      () => (cut(0), ctrl("u")), () => (cut(all.length), ctrl("k")),
    ];
    for (let i = 0; i < 20_000; i++) {
      const key = actions[next(actions.length)]!();
      f = edit(f, key)!;
      expect([f.text, f.at], `key ${i}: ${JSON.stringify(key)}`).toEqual([all.join(""), all.slice(0, at).join("").length]);
    }
  });

  it("shows the part around the cursor", () => {
    expect(shownPart(fieldOf("abc"), 10)).toEqual({ text: "abc", column: 3 });
    expect(shownPart(fieldOf("0123456789"), 6)).toEqual({ text: "6789", column: 4 });
    for (const text of ["0123456789".repeat(4), "日本語".repeat(9), `${FAMILY}x`.repeat(9)]) {
      for (let at = 0; at <= text.length; at++) {
        const p = shownPart({ text, at }, 9);
        expect(p.column).toBeGreaterThanOrEqual(0);
        expect(p.column).toBeLessThan(10);
        expect(widthOf(p.text)).toBeLessThanOrEqual(9);
      }
    }
  });
});

describe("OSC sequences", () => {
  it("take no columns and are kept out of the plain text", () => {
    const linked = "\u001b]8;;file:///tmp/report.json\u001b\\report.json\u001b]8;;\u001b\\";
    expect(widthOf(linked)).toBe("report.json".length);
    expect(withoutColour(linked)).toBe("report.json");
    expect(clip(linked, 11)).toBe(linked);
    expect(widthOf(clip(linked, 6, "…"))).toBe(6);
    expect(withoutColour(clip(linked, 6, "…"))).toBe("repor…");
    expect(clean(linked)).toBe("report.json");
  });
});
