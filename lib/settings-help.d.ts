/**
 * Long-form help for the settings page: for every field in SETTING_FIELDS, what it controls
 * (`what`, including what the plugin does for each value and which other settings it interacts with)
 * and when to change it (`advice`), plus short display names for enum options.
 * Each entry was written against the implementation (config.ts, swarm.ts, select.ts, effort.ts,
 * prompt.ts, profiles.ts, isolation.ts, leaderboard/*), not against the field name.
 * Kept apart from settings-fields.ts so the one-line hints and the long help can change independently.
 * Keys are `field.path.join('.')` and must cover SETTING_FIELDS exactly (checked in the tests).
 */
export interface HelpText {
    what: string;
    advice: string;
}
export interface FieldHelp {
    zh: HelpText;
    en: HelpText;
}
/** key = field.path.join('.'); covers every field in SETTING_FIELDS. */
export declare const FIELD_HELP: Record<string, FieldHelp>;
/** Display names for enum options: [Chinese (short), English]. Covers every option of every `enum` field. */
export declare const OPTION_LABELS: Record<string, Record<string, [zh: string, en: string]>>;
