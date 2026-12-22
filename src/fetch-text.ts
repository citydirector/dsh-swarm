/**
 * Text download shared by the sources kept in GitHub repositories. raw.githubusercontent.com is unreachable from
 * some networks, so a file there is read from the jsDelivr mirror of the same repository when GitHub cannot be
 * read. Every attempt stays inside the one deadline of the caller.
 */
import type { AdapterContext } from './leaderboard/types.ts'

const RAW = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/

/** The jsDelivr address of a raw.githubusercontent.com file; undefined for any other URL. */
export function mirrorOf(url: string): string | undefined {
  const m = RAW.exec(url)
  return m ? `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}` : undefined
}

class HttpError extends Error {
  constructor(url: string, readonly status: number) { super(`GET ${url} → ${status}`) }
}

/** A failure of the host or the connection. Any other status (404) is an answer about the file, which a mirror repeats. */
const hostFailure = (error: unknown): boolean => !(error instanceof HttpError) || error.status === 403 || error.status === 408 || error.status === 429 || error.status >= 500

/** Error text with the system code Node hides in `cause` (`fetch failed` alone does not say why). */
export function fetchErrorText(error: unknown): string {
  const e = error as { message?: string; cause?: { code?: unknown } } | undefined
  const code = e?.cause?.code
  const text = e?.message || String(error)
  return typeof code === 'string' && !text.includes(code) ? `${text}: ${code}` : text
}

/**
 * A reader for the files of one refresh. `deadline` bounds all of them (default: ctx.timeoutMs from now). GitHub gets
 * half of the time, so a connection that hangs leaves room for the mirror; once the mirror has answered, the
 * remaining files go to it directly. jsDelivr refuses many files of repositories over 50 MB: pass `useMirror` false there.
 */
export function textFetcher(ctx: AdapterContext, deadline: AbortSignal = AbortSignal.timeout(ctx.timeoutMs), useMirror = true): (url: string) => Promise<string> {
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline
  let mirrored = false
  const read = async (url: string, s: AbortSignal): Promise<string> => {
    const res = await ctx.fetch(url, { signal: s })
    if (!res.ok) throw new HttpError(url, res.status)
    return res.text()
  }
  return async (url) => {
    const mirror = useMirror ? mirrorOf(url) : undefined
    if (!mirror) return read(url, signal)
    if (mirrored) return read(mirror, signal)
    try {
      return await read(url, AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(ctx.timeoutMs / 2))]))
    } catch (error) {
      if (signal.aborted || !hostFailure(error)) throw error
      try {
        const text = await read(mirror, signal)
        mirrored = true
        return text
      } catch (second) {
        throw new Error(`${fetchErrorText(error)}; cdn.jsdelivr.net: ${fetchErrorText(second)}`)
      }
    }
  }
}
