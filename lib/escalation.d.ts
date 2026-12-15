/**
 * Escalation relay. The Host pins a delegated child's approval policy to `never`, whichever approval
 * plugin the user runs, so a child can never ask for wider access itself. Children instead collect every
 * operation that needs more access into one "escalation requests" section of their report (one batch,
 * not one request per step); intermediate agents merge their children's sections into their own; the
 * lead decides and runs them through its own approval path, batching where it can.
 */
export declare const ESCALATION_HEADING: {
    readonly zh: "提权申请";
    readonly en: "Escalation requests";
};
/** Child-side rules, appended to the subagent policy. */
export declare function childEscalationPolicy(language: 'zh' | 'en'): string;
/** Lead-side rule, appended to the root policy. */
export declare function leadEscalationPolicy(language: 'zh' | 'en'): string;
/**
 * Number of escalation requests in a report: the structured `escalations` array when present, otherwise
 * the top-level list items under the escalation heading (up to the next heading).
 */
export declare function countEscalations(text: string, structured?: unknown): number;
/** Notice to the parent of a settled child whose report carries escalation requests. */
export declare function escalationNotice(child: string, count: number, parentIsLead: boolean, language: 'zh' | 'en'): string;
