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
