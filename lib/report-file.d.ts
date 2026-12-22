/** `<UTC YYYYMMDD-HHmmss>-<slug>-<4 hex>.md`; the slug is the last segment of the child name, else the task type. */
export declare function reportFileName(childName: string | undefined, taskType: string, now?: Date): string;
/** Appended to the child's prompt. */
export declare function reportPromptSuffix(language: 'zh' | 'en', path: string): string;
export interface Heading {
    line: number;
    title: string;
}
/** Most headings listed in a notice; the rest are only counted. */
export declare const OUTLINE_MAX = 12;
/**
 * Per line: true when it belongs to a fenced code block (the fence lines included). A fence opens with three or
 * more backticks or tildes and closes only with the same character, at least as long, and nothing after it, so
 * a shorter or different fence inside a block is content, not a close.
 */
export declare function fencedMask(lines: readonly string[]): boolean[];
/**
 * Markdown ATX headings with their 1-based line numbers, skipping fenced code. The line numbers come from the
 * file itself, so the parent can jump to a section even when the child's own index has none.
 */
export declare function outlineOf(text: string): Heading[];
/** Largest report whose headings are listed; a bigger file is only counted, never held in memory. */
export declare const OUTLINE_MAX_BYTES: number;
/** Line count (newlines, plus one for an unterminated last line) and headings (none past OUTLINE_MAX_BYTES); undefined when the file is missing, empty or unreadable. */
export declare function readReport(path: string): Promise<{
    lines: number;
    outline: Heading[];
} | undefined>;
/** Settlement notice to the parent. `inWorktree`: the file dies with the worktree on `swarm_merge` cleanup. */
export declare function reportNotice(language: 'zh' | 'en', name: string, path: string, lines: number, inWorktree: boolean, outline?: readonly Heading[]): string;
