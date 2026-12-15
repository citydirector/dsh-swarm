/**
 * The settings page's field table, shared by the browser page and the tests.
 * Paths address the plugin row's config; defaults mirror `Config` and are
 * checked against it in tests/settings.spec.ts. Model profiles are lists of
 * entries, so the page edits them in cards with their own data and save
 * (profile-fields.ts, settings-data.ts). Task types and task-type routing
 * are not edited on the page: they stay in the profile patch, where
 * examples/ shows their shape.
 */
export type SettingKind = 'boolean' | 'enum' | 'number' | 'json';
export interface SettingField {
    path: string[];
    kind: SettingKind;
    default: unknown;
    options?: string[];
    zh: [label: string, hint: string];
    en: [label: string, hint: string];
}
export interface SettingGroup {
    id: string;
    zh: string;
    en: string;
    fields: SettingField[];
}
export declare const SETTING_GROUPS: SettingGroup[];
export declare const SETTING_FIELDS: SettingField[];
/**
 * The explanation for the value currently selected, keyed by field path then by value (`true`/`false`
 * for switches, the option for choices). The page shows it under the control and swaps it as the value
 * changes; the static hint in the field remains the fallback.
 */
export declare const VALUE_HINTS: Record<string, Record<string, [zh: string, en: string]>>;
/** Numeric fields bounded by DSH's own subagent capacity (`subagent.maxActiveSubagents`). */
export declare const HOST_CAPPED: string[];
