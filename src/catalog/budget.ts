// Limits and reported numbers for the Catalog's descriptions. Claude Code
// warns when the sub-agent descriptions together pass 15,000 tokens, and drops
// the descriptions of rarely used Skills when the listing passes 1% of a
// 200,000-token context.

/** Claude Code warns when all sub-agent descriptions together pass this many tokens. */
export const AGENT_DESCRIPTION_TOKEN_LIMIT = 15_000;
/** Context size the Skill description budget is a share of. */
export const CONTEXT_TOKENS = 200_000;
/** 1% of the context: above this many tokens the Skill listing is marked. */
export const SKILL_DESCRIPTION_TOKEN_BUDGET = CONTEXT_TOKENS / 100;
/** At most this many sub-agents may be marked for automatic delegation. */
export const MAX_FRONT_AGENTS = 6;
/** A rough token count: one token for every four characters, rounded up. */
export const CHARS_PER_TOKEN = 4;

export interface DescriptionBudget {
  readonly count: number;
  readonly chars: number;
  readonly tokens: number;
}

export interface CatalogBudget {
  readonly skills: DescriptionBudget;
  readonly agents: DescriptionBudget;
  /** True when the Skill descriptions pass 1% of the context. Reported, not failed. */
  readonly skillsOverBudget: boolean;
  /** True when the sub-agent descriptions pass the Claude Code warning point. */
  readonly agentsOverLimit: boolean;
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

export function descriptionBudget(descriptions: readonly string[]): DescriptionBudget {
  const chars = descriptions.reduce((sum, text) => sum + text.length, 0);
  return { count: descriptions.length, chars, tokens: estimateTokens(chars) };
}

export function catalogBudget(skillDescriptions: readonly string[], agentDescriptions: readonly string[]): CatalogBudget {
  const skills = descriptionBudget(skillDescriptions);
  const agents = descriptionBudget(agentDescriptions);
  return {
    skills,
    agents,
    skillsOverBudget: skills.tokens > SKILL_DESCRIPTION_TOKEN_BUDGET,
    agentsOverLimit: agents.tokens > AGENT_DESCRIPTION_TOKEN_LIMIT,
  };
}

/** The two lines the generator and `rewa skills list` print. */
export function budgetLines(budget: CatalogBudget): string[] {
  const skillMark = budget.skillsOverBudget
    ? ` (over ${SKILL_DESCRIPTION_TOKEN_BUDGET}, 1% of a ${CONTEXT_TOKENS}-token context)`
    : "";
  const agentMark = budget.agentsOverLimit ? ` (over the limit of ${AGENT_DESCRIPTION_TOKEN_LIMIT})` : "";
  return [
    `Skill descriptions: ${budget.skills.count}, ${budget.skills.chars} chars, ~${budget.skills.tokens} tokens${skillMark}`,
    `Sub-agent descriptions: ${budget.agents.count}, ${budget.agents.chars} chars, ~${budget.agents.tokens} tokens${agentMark}`,
  ];
}
