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
    /** Output language (config.language); defaults to zh. */
    language?: Lang;
}
export declare function formatScores(input: ScoresInput): string;
