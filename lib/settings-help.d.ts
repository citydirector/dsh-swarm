/**
 * Help for the settings page, one entry per field in SETTING_FIELDS.
 * Each entry is a tree per language: a leaf is one line of text, a branch is [heading, children].
 * The page draws it like the `tree` command, collapsed under the field's one-line hint.
 * Top-level branches, in order, only the ones that apply: What it does, Values, extra term branches,
 * Related, Not affected, and Advice, which is required and always last. Branches nest at most two levels.
 * Each entry was written against the implementation (config.ts, swarm.ts, select.ts, effort.ts,
 * prompt.ts, profiles.ts, isolation.ts, leaderboard/*), not against the field name.
 * Kept apart from settings-fields.ts so the one-line hints and the long help can change independently.
 * Keys are `field.path.join('.')` and must cover SETTING_FIELDS exactly (checked in the tests).
 */
/** One line of the details tree: a leaf is a line of text; a branch is [heading, children]. */
export type HelpNode = string | readonly [heading: string, children: readonly HelpNode[]];
export interface FieldHelp {
    zh: readonly HelpNode[];
    en: readonly HelpNode[];
}
/** key = field.path.join('.'); covers every field in SETTING_FIELDS. */
export declare const FIELD_HELP: Record<string, FieldHelp>;
/** Display names for enum options: [Chinese (short), English]. Covers every option of every `enum` field. */
export declare const OPTION_LABELS: Record<string, Record<string, [zh: string, en: string]>>;
