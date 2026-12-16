import type { SourceFacts } from './board-settings.ts';
import type { FileId, SourceId } from './profile-fields.ts';
export type Pair = [zh: string, en: string];
/** A sub-block of a group: heading, optional paragraphs, the fields it holds and, for a score source, its facts. */
export interface SettingBlock {
    id: string;
    zh: string;
    en: string;
    note?: Pair[];
    keys: string[];
    facts?: SourceFacts;
}
/** Paragraphs under each group heading: the first says what the group is for. */
export declare const GROUP_NOTES: Record<string, Pair[]>;
export declare const FACT_LABELS: Record<keyof SourceFacts, Pair>;
/** Sub-blocks per group, in display order. Fields of a group that no block lists are drawn first, outside any block. */
export declare const GROUP_BLOCKS: Record<string, SettingBlock[]>;
export interface LegendEntry {
    meaning: Pair;
    edit: Pair;
}
/** What each source tag on a card means and whether the value can be edited. Covers every SourceId. */
export declare const SOURCE_LEGEND: Record<SourceId, LegendEntry>;
export interface LegendGroup {
    id: string;
    zh: string;
    en: string;
    ids: SourceId[];
}
/** The legend in three clusters; every SourceId appears in exactly one. */
export declare const LEGEND_GROUPS: LegendGroup[];
/** One sentence per file: what it holds and when it is read or written. */
export declare const FILE_NOTES: Record<FileId, Pair>;
export interface FileGroup {
    id: string;
    zh: string;
    en: string;
    ids: FileId[];
}
/** Files in two groups: the own state of the plugin and the caches of online sources. */
export declare const FILE_GROUPS: FileGroup[];
