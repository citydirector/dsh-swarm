/**
 * Text download shared by the sources kept in GitHub repositories. raw.githubusercontent.com is unreachable from
 * some networks, so a file there is read from the jsDelivr mirror of the same repository when GitHub cannot be
 * read. Every attempt stays inside the one deadline of the caller.
 */
import type { AdapterContext } from './leaderboard/types.ts';
/** The jsDelivr address of a raw.githubusercontent.com file; undefined for any other URL. */
export declare function mirrorOf(url: string): string | undefined;
/** Error text with the system code Node hides in `cause` (`fetch failed` alone does not say why). */
export declare function fetchErrorText(error: unknown): string;
/**
 * A reader for the files of one refresh. `deadline` bounds all of them (default: ctx.timeoutMs from now). GitHub gets
 * half of the time, so a connection that hangs leaves room for the mirror; once the mirror has answered, the
 * remaining files go to it directly. jsDelivr refuses many files of repositories over 50 MB: pass `useMirror` false there.
 */
export declare function textFetcher(ctx: AdapterContext, deadline?: AbortSignal, useMirror?: boolean): (url: string) => Promise<string>;
