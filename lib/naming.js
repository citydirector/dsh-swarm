/**
 * Child agent names of the form `<work name>-<model>-<effort>`. The plugin picks the profile and the
 * effort after the caller chose the work name, so the suffix is composed at start time.
 */
/** DSH agent names: lowercase letters, digits and hyphens, starting with a letter, at most 32 characters. */
export const MAX_NAME_LENGTH = 32;
const EFFORT_ABBREVIATIONS = {
    minimal: 'min', low: 'low', medium: 'med', high: 'hi', xhigh: 'xhi', max: 'max', off: 'off',
};
/** Keep a-z, 0-9 and single hyphens; no leading or trailing hyphen. */
function slug(text) {
    return text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
/** Short form of a reasoning effort id; unknown ids keep only their a-z0-9 characters. */
export function effortAbbr(effort) {
    const known = EFFORT_ABBREVIATIONS[effort.toLowerCase()];
    return known ?? effort.toLowerCase().replace(/[^a-z0-9]/g, '');
}
/**
 * Short form of a profile id: drop the leading `-` separated segments shared by every profile id
 * (only when there are at least two profiles, and never the last segment of an id), then drop dots.
 */
export function modelAbbr(profileId, allIds) {
    const segments = profileId.split('-');
    let shared = 0;
    if (allIds.length >= 2) {
        const all = allIds.map(id => id.split('-'));
        const limit = Math.min(...all.map(s => s.length)) - 1;
        while (shared < limit && all.every(s => s[shared] === all[0][shared]))
            shared++;
    }
    return slug(segments.slice(shared).join('-').replace(/\./g, ''));
}
/**
 * Compose `<work>[-r<N>][-<model>][-<effort>]` within 32 characters. Only the work name is shortened;
 * the retry marker, model and effort stay whole.
 */
export function composeName(parts) {
    for (let n = 1;; n++) {
        const name = composeOnce(parts, n);
        if (!parts.taken?.has(name))
            return name;
    }
}
function composeOnce(parts, n) {
    const work = slug(parts.name || parts.taskType).replace(/^[^a-z]+/, '') || 'agent';
    const model = parts.profileId ? modelAbbr(parts.profileId, parts.allProfileIds) : '';
    const effort = parts.effort ? effortAbbr(parts.effort) : '';
    const tail = [
        ...n > 1 ? [String(n)] : [],
        ...parts.attempt && parts.attempt > 0 ? [`r${parts.attempt}`] : [],
        ...model ? [model] : [],
        ...effort ? [effort] : [],
    ].map(s => `-${s}`).join('');
    const room = Math.max(1, MAX_NAME_LENGTH - tail.length);
    const head = work.slice(0, room).replace(/-+$/, '') || work.slice(0, 1);
    return `${head}${tail}`.slice(0, MAX_NAME_LENGTH).replace(/-+$/, '');
}
