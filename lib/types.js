/**
 * Plain data types shared by the selection engine, the prompt builder and the
 * Host glue. Nothing here imports DSH, so the engine is testable on its own.
 */
export const TIERS = ['cheap', 'standard', 'strong'];
export const tierIndex = (tier) => TIERS.indexOf(tier);
/**
 * Strength keys a profile can score 0–5. Open-ended: a task type may name any
 * key; unknown keys fall back to the neutral default.
 */
export const KNOWN_STRENGTHS = [
    'coding', 'agentic', 'toolUse', 'reasoning', 'math', 'longContext', 'vision',
    'chinese', 'writing', 'instruction', 'dataAnalysis', 'research', 'knowledge',
];
