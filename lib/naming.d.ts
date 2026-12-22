/**
 * Child agent names of the form `<work name>-<model>-<effort>`. The plugin picks the profile and the
 * effort after the caller chose the work name, so the suffix is composed at start time.
 */
/** DSH agent names: lowercase letters, digits and hyphens, starting with a letter, at most 32 characters. */
export declare const MAX_NAME_LENGTH = 32;
/** Short form of a reasoning effort id; unknown ids keep only their a-z0-9 characters. */
export declare function effortAbbr(effort: string): string;
/**
 * Short form of a profile id: drop the leading `-` separated segments shared by every profile id
 * (only when there are at least two profiles, and never the last segment of an id), then drop dots.
 */
export declare function modelAbbr(profileId: string, allIds: readonly string[]): string;
export interface NameParts {
    /** Caller-chosen work name; falls back to the task type. */
    name?: string;
    taskType: string;
    /** Selected profile id; absent when the child inherits the parent's model. */
    profileId?: string;
    /** Every configured profile id, used to find the shared prefix. */
    allProfileIds: readonly string[];
    /** Effort id passed to the host; absent when the model default applies. */
    effort?: string;
    /** Retry number (0 = first start); a positive value adds `-r<N>` after the work name. */
    attempt?: number;
    /**
     * Names already given to siblings under the same parent. The host refuses a name a parent has used,
     * and composed names repeat easily (same task type, model and effort), so a taken name gets `-2`, `-3`, …
     * after the work name.
     */
    taken?: ReadonlySet<string>;
}
/**
 * Compose `<work>[-<N>][-r<N>][-<model>][-<effort>]` within 32 characters. The work name is shortened first
 * (down to one character); only then is the model cut, so the number, retry marker and effort stay whole.
 */
export declare function composeName(parts: NameParts): string;
