// {{product}} SessionStart hook: says how far an open rewrite is, so that a new session
// or a shortened one goes on with it. Without one it reminds the agent to check its port.
import { answer, finished, openRewrite, payload } from "./rewrite.mjs";

const { cwd } = await payload();
const r = openRewrite(cwd);
const text =
  r !== undefined && !finished(r)
    ? [
        `This project is being rewritten in ${r.plan.to} with {{product}}: ${r.done} of ${r.total} parts done${r.blocked > 0 ? `, ${r.blocked} blocked` : ""}. The plan and the progress are on disk.`,
        "When the user asks to go on, or you were in the middle of it, run `{{cli}} rewrite status` and follow its line `Next:`. The {{cli}}-rewrite Skill has the details.",
      ]
    : [
        "To rewrite a whole project in another language, use the {{cli}}-rewrite Skill. It gives each part to an agent of its own and compares everything with the original.",
        "When you port a function or a file, write the whole port first, then run `{{cli}} gate --repo <original> --port-dir <port> --approve`. Repair every function listed as failed, then gate once more. Call the port correct only after the gate prints PASSED.",
      ];
answer({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text.join("\n") } });
