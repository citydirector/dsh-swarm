import type { Lang } from './i18n.ts';
export interface GitResult {
    code: number;
    stdout: string;
    stderr: string;
}
export type GitRunner = (cwd: string, args: string[]) => Promise<GitResult>;
export declare const runGit: GitRunner;
/** Serialize work per repository root. */
export declare function withRepoLock<T>(repo: string, work: () => Promise<T>): Promise<T>;
export interface WorktreeEntry {
    name: string;
    branch: string;
    path: string;
    repo: string;
    base: string;
    createdAt: number;
    merged?: boolean;
}
export declare function repoRootOf(cwd: string, git?: GitRunner, language?: Lang): Promise<string>;
export declare function createWorktree(opts: {
    cwd: string;
    root: string;
    branchPrefix: string;
    base: string;
    run: string;
    name: string;
    git?: GitRunner;
    language?: Lang;
}): Promise<WorktreeEntry>;
/**
 * Remove the worktree and branch of a start that never produced a child (nothing was committed there).
 * Returns what failed, one text per git call; empty when both were removed.
 */
export declare function removeWorktree(entry: WorktreeEntry, git?: GitRunner): Promise<string[]>;
export interface ConflictFile {
    path: string;
    hunks: number;
}
export interface MergeOutcome {
    /** `cleanup`: why removing the worktree or branch after the merge failed; the merge itself succeeded. */
    merged: Array<{
        name: string;
        branch: string;
        commit: string;
        cleanup?: string;
    }>;
    conflicts: Array<{
        name: string;
        branch: string;
        files: ConflictFile[];
        message: string;
    }>;
    skipped: Array<{
        name: string;
        branch: string;
        why: string;
    }>;
    error?: string;
}
type MergeOptions = {
    commitDirty: boolean;
    cleanup: boolean;
    git?: GitRunner;
    language?: Lang;
};
/**
 * Merge worktree branches into their main checkouts one by one (`--no-ff`), one repository after the other
 * (a session's worktrees can come from several repositories). A conflicting branch is aborted and reported
 * with its files; later branches still get their turn. Each main checkout must be clean.
 */
export declare function mergeSerial(entries: WorktreeEntry[], opts: MergeOptions): Promise<MergeOutcome>;
export {};
