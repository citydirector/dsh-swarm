/** `<UTC YYYYMMDD-HHmmss>-<slug>-<4 hex>.md`; the slug is the last segment of the child name, else the task type. */
export declare function reportFileName(childName: string | undefined, taskType: string, now?: Date): string;
/** Appended to the child's prompt. */
export declare function reportPromptSuffix(language: 'zh' | 'en', path: string): string;
/** Line count of a non-empty file (newlines, plus one for an unterminated last line); undefined when it is missing, empty or unreadable. */
export declare function countLines(path: string): Promise<number | undefined>;
/** Settlement notice to the parent. `inWorktree`: the file dies with the worktree on `swarm_merge` cleanup. */
export declare function reportNotice(language: 'zh' | 'en', name: string, path: string, lines: number, inWorktree: boolean): string;
