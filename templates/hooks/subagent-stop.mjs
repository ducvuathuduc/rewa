// {{product}} SubagentStop hook: whoever took a part of a rewrite ends with that part
// checked or blocked. It asks at most three times, so an agent that cannot go on gets out.
import { answer, openRewrite, payload, tail } from "./rewrite.mjs";

const MOST = 3;
const MARK = "is not finished: its last state is";

const { cwd, data } = await payload();
const r = openRewrite(cwd);
const said = r === undefined ? "" : tail(data.agent_transcript_path);
// `{{cli}} rewrite brief` begins with "<part>: package 3 of 63, wave 1." for the one who got the part.
// A transcript holds it as JSON: a quote or an escaped line break stands before it.
const taken = new Set([...said.matchAll(/(?:^|"|\\n)([^\s"\\]+): package \d+ of \d+, wave \d+/g)].map((m) => m[1]));
const left = [...taken].filter((part) => /^(?:taken|differs|open)$/.test(r.state[part]?.status ?? ""));
if (left.length === 0 || said.split(MARK).length > MOST) answer({});
else {
  const [part] = left;
  answer({
    decision: "block",
    reason: `The part ${part} ${MARK} "${r.state[part].status}". Run \`{{cli}} rewrite check ${part} --approve\` and repair what it shows. When you cannot, run \`{{cli}} rewrite block ${part} --why "<what is in the way>"\`. Then stop.`,
  });
}
