/**
 * Child agent names of the form `<work name>-<model>-<effort>`. The plugin picks the profile and the
 * effort after the caller chose the work name, so the suffix is composed at start time.
 */

/** DSH agent names: lowercase letters, digits and hyphens, starting with a letter, at most 32 characters. */
export const MAX_NAME_LENGTH = 32

const EFFORT_ABBREVIATIONS: Record<string, string> = {
  minimal: 'min', low: 'low', medium: 'med', high: 'hi', xhigh: 'xhi', max: 'max', off: 'off',
}

/** Keep a-z, 0-9 and single hyphens; no leading or trailing hyphen. */
function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
}

/** Short form of a reasoning effort id; unknown ids keep only their a-z0-9 characters. */
export function effortAbbr(effort: string): string {
  const known = EFFORT_ABBREVIATIONS[effort.toLowerCase()]
  return known ?? effort.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Short form of a profile id: drop the leading `-` separated segments shared by every profile id
 * (only when there are at least two profiles, and never the last segment of an id), then drop dots.
 */
export function modelAbbr(profileId: string, allIds: readonly string[]): string {
  const segments = profileId.split('-')
  let shared = 0
  if (allIds.length >= 2) {
    const all = allIds.map(id => id.split('-'))
    const limit = Math.min(...all.map(s => s.length)) - 1
    while (shared < limit && all.every(s => s[shared] === all[0]![shared])) shared++
  }
  return slug(segments.slice(shared).join('-').replace(/\./g, ''))
}

export interface NameParts {
  /** Caller-chosen work name; falls back to the task type. */
  name?: string
  taskType: string
  /** Selected profile id; absent when the child inherits the parent's model. */
  profileId?: string
  /** Every configured profile id, used to find the shared prefix. */
  allProfileIds: readonly string[]
  /** Effort id passed to the host; absent when the model default applies. */
  effort?: string
  /** Retry number (0 = first start); a positive value adds `-r<N>` after the work name. */
  attempt?: number
  /**
   * Names already given to siblings under the same parent. The host refuses a name a parent has used,
   * and composed names repeat easily (same task type, model and effort), so a taken name gets `-2`, `-3`, …
   * after the work name.
   */
  taken?: ReadonlySet<string>
}

/**
 * Compose `<work>[-<N>][-r<N>][-<model>][-<effort>]` within 32 characters. The work name is shortened first
 * (down to one character); only then is the model cut, so the number, retry marker and effort stay whole.
 */
export function composeName(parts: NameParts): string {
  for (let n = 1; ; n++) {
    const name = composeOnce(parts, n)
    if (!parts.taken?.has(name)) return name
  }
}

function composeOnce(parts: NameParts, n: number): string {
  const work = slug(parts.name || parts.taskType).replace(/^[^a-z]+/, '') || 'agent'
  let model = parts.profileId ? modelAbbr(parts.profileId, parts.allProfileIds) : ''
  const effort = parts.effort ? effortAbbr(parts.effort) : ''
  const tailOf = (m: string): string => [
    ...n > 1 ? [String(n)] : [],
    ...parts.attempt && parts.attempt > 0 ? [`r${parts.attempt}`] : [],
    ...m ? [m] : [],
    ...effort ? [effort] : [],
  ].map(s => `-${s}`).join('')
  let tail = tailOf(model)
  // A profile id may be 40 characters: when even a one-character work name does not fit, cut the model, not what follows it.
  const over = tail.length - (MAX_NAME_LENGTH - 1)
  if (model && over > 0) {
    model = model.slice(0, Math.max(0, model.length - over)).replace(/-+$/, '')
    tail = tailOf(model)
  }
  const room = Math.max(1, MAX_NAME_LENGTH - tail.length)
  const head = work.slice(0, room).replace(/-+$/, '') || work.slice(0, 1)
  return `${head}${tail}`.slice(0, MAX_NAME_LENGTH).replace(/-+$/, '')
}
