/**
 * Settings-page entries for the per-dimension score boards (Terminal-Bench, ARC Prize, lechmazur Writing,
 * OpenCompass). Every board has the same three fields as `leaderboards.epoch` (enabled, refresh, match), so
 * their rows, value hints, help trees and option names are generated from one description per board.
 * The descriptions follow src/leaderboard/<board>.ts and the board's block in src/config.ts.
 */
import type { SettingField } from './settings-fields.ts';
import type { FieldHelp, HelpNode } from './settings-help.ts';
type Pair = [zh: string, en: string];
export interface BoardDoc {
    /** Config key under `leaderboards`, equal to the adapter id. */
    id: string;
    name: Pair;
    /** One-line hint of the enabled switch. */
    hint: Pair;
    /** Value hint of the switch when on. */
    on: Pair;
    /** What the board reads and how it is converted. */
    what: {
        zh: HelpNode[];
        en: HelpNode[];
    };
    /** Ability keys written, with what they replace. */
    keys: {
        zh: HelpNode[];
        en: HelpNode[];
    };
    license: Pair;
    /** Data quality notes, when there are some worth knowing before turning it on. */
    caveats?: {
        zh: HelpNode[];
        en: HelpNode[];
    };
    /** Form of a model name in `aliases`. */
    aliasForm: Pair;
    advice: {
        zh: HelpNode[];
        en: HelpNode[];
    };
    /** Approximate download per refresh, for the refresh help. */
    size: Pair;
}
export declare const BOARD_DOCS: readonly BoardDoc[];
/** The three rows of a board in the settings table. */
export declare function boardFields(b: BoardDoc): SettingField[];
/** Per-value hints of a board's switch and choices, keyed like VALUE_HINTS. */
export declare function boardValueHints(b: BoardDoc): Record<string, Record<string, Pair>>;
/** Option names of a board's choices, keyed like OPTION_LABELS. */
export declare function boardOptionLabels(b: BoardDoc): Record<string, Record<string, Pair>>;
/** Details trees of a board's three fields, keyed like FIELD_HELP. */
export declare function boardHelp(b: BoardDoc): Record<string, FieldHelp>;
export {};
