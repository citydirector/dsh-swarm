/**
 * The settings page's field table, shared by the browser page and the tests.
 * Paths address the plugin row's config; defaults mirror `Config` and are
 * checked against it in tests/settings.spec.ts. Profiles and task-type
 * routing are not edited here: they are lists better kept in the profile
 * patch, where examples/ shows their shape.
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
