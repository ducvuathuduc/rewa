# Agent alone and agent with REWA

Does a coding agent write better ports with REWA, and what does it cost? The same agent, model and task run twice: once alone, once with REWA installed.

## Result

{{AB_BLOCK}}

Read the cost next to the score. REWA adds tool calls, and each call makes the agent read its conversation again. When the agent alone already writes a right port, REWA can only add time and tokens.

## How the comparison works

- **Same start.** Both sides get the same task, source files, model, reasoning effort, compilers and time limit. Each run starts in a new folder with new settings.
- **One difference.** One side works alone. The other side has REWA as `rewa setup` installs it: the skill, the MCP server and the settings.
- **Hidden checks.** A set of calls that the agent never sees scores the finished port. Neither the task text nor the folder mentions it. The checks run after the agent stops.
- **All runs count.** The result lists every run, also the ones where REWA was slower, cost more or did not help. A run that stops at the time limit is scored as it is.

## What is measured

| Measure | Meaning |
| --- | --- |
| Hidden checks | How many hidden calls give the same answer as the original |
| Wrong claim | The agent says that the port is done, but a hidden check fails |
| Time | From the start of the agent to its last answer |
| Tokens | Input, cached input and output, as the agent reports them |

## Limits

- A few tasks and a few runs per side. On one task, the dearest run typically uses twice the tokens of the cheapest ([token use study](https://arxiv.org/abs/2604.22750)). Small differences mean nothing.
- The tasks are small public packages. A model can know them from its training.
- The authors of REWA chose the tasks and ran the comparison.
- One agent on one Windows computer. The result says nothing about other agents or models.
