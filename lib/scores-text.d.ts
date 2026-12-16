import type { FieldOrigin } from './profile-fields.ts';
import type { Profile } from './types.ts';
import type { Lang } from './i18n.ts';
export interface ScoresInput {
    profiles: readonly Profile[];
    /** The same profiles with the cache hit ratio folded in, as routing uses them; absent outside a session. */
    folded?: readonly Profile[];
    /** Per profile, the external row each field came from (Swarm.boardOrigins). */
    origins: Readonly<Record<string, Record<string, FieldOrigin>>>;
    warnings: readonly string[];
    /**
     * The warnings that ask for a look (a failed or skipped source, a missing cache or version, an ignored entry),
     * as marked where they are produced (Swarm.attention). Absent = none is marked.
     */
    attention?: ReadonlySet<string>;
    /** Output language (config.language); defaults to zh. */
    language?: Lang;
}
export declare function formatScores(input: ScoresInput): string;
