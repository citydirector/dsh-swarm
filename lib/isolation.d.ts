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
export interface ConflictFile {
    path: string;
    hunks: number;
}
export interface MergeOutcome {
    merged: Array<{
        name: string;
        branch: string;
        commit: string;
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
/**
 * Merge worktree branches into the main checkout one by one (`--no-ff`).
 * A conflicting branch is aborted and reported with its files; later branches
 * still get their turn. The main checkout must be clean.
 */
export declare function mergeSerial(entries: WorktreeEntry[], opts: {
    commitDirty: boolean;
    cleanup: boolean;
    git?: GitRunner;
    language?: Lang;
}): Promise<MergeOutcome>;
