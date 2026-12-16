import type { FieldOrigin } from './profile-fields.ts';
import type { Profile } from './types.ts';
export interface ScoresInput {
    profiles: readonly Profile[];
    /** The same profiles with the cache hit ratio folded in, as routing uses them; absent outside a session. */
    folded?: readonly Profile[];
    /** Per profile, the external row each field came from (Swarm.boardOrigins). */
    origins: Readonly<Record<string, Record<string, FieldOrigin>>>;
    warnings: readonly string[];
}
export declare function formatScores(input: ScoresInput): string;
