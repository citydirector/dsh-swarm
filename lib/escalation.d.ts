/**
 * Escalation relay. The Host pins a delegated child's approval policy to `never`, whichever approval
 * plugin the user runs, so a child can never ask for wider access itself. Children register every
 * operation that needs more access with the `swarm_escalate` tool, in one batch. Swarm keeps the list per
 * agent; when a child settles, its list moves into its parent's list (an intermediate agent passes it up
 * with its own) or, at the lead, becomes one notice carrying the full list. The relay therefore depends
 * neither on how a report is written nor on a summarizer that rewrites it. A structured `escalations`
 * result is merged in as well; parsing the report text is the last fallback, for counting only.
 */
export declare const ESCALATION_HEADING: {
    readonly zh: "提权申请";
    readonly en: "Escalation requests";
};
export declare const ESCALATE_TOOL = "swarm_escalate";
/** Most items one notice lists in full; the rest are counted. */
export declare const NOTICE_MAX_ITEMS = 20;
/** One registered request. `from` lists the agents (tree names) that asked for it. */
export interface EscalationItem {
    action: string;
    why: string;
    changes?: string;
    access?: string;
    from: string[];
}
/** Two requests are the same when their actions match after trimming, whitespace folding and lower-casing. */
export declare function escalationKey(action: string): string;
/**
 * Requests from tool arguments or a structured result: entries without a non-empty `action` and `why`
 * are dropped; text fields are clipped to keep a notice bounded.
 */
export declare function normalizeRequests(raw: unknown, from: string): EscalationItem[];
/** Pending requests per agent id, deduplicated by action. */
export declare class EscalationBook {
    private readonly lists;
    /** Adds items to an agent's list; returns how many were new (the rest merged their `from`). */
    add(agentId: string, items: readonly EscalationItem[]): number;
    peek(agentId: string): readonly EscalationItem[];
    /** Removes and returns an agent's list. */
    take(agentId: string): EscalationItem[];
    /** Drops every list (plugin disposal). */
    clear(): void;
}
/** Child-side rules, appended to the subagent policy. */
export declare function childEscalationPolicy(language: 'zh' | 'en'): string;
/** Lead-side rule, appended to the root policy. */
export declare function leadEscalationPolicy(language: 'zh' | 'en'): string;
/**
 * Fallback count of escalation requests written into a report: the structured `escalations` array when
 * present, otherwise the top-level list items under the escalation heading (up to the next heading), or
 * the one-line form.
 */
export declare function countEscalations(text: string, structured?: unknown): number;
/** Notice to the parent of a settled child whose report text carries escalation requests (fallback path). */
export declare function escalationNotice(child: string, count: number, parentIsLead: boolean, language: 'zh' | 'en'): string;
/** Notice to the lead carrying the full list of a settled child (and of the agents below it). */
export declare function escalationListNotice(child: string, items: readonly EscalationItem[], language: 'zh' | 'en'): string;
/** Notice to an intermediate parent: its child's list was merged into its own and goes up with it. */
export declare function escalationMergedNotice(child: string, count: number, language: 'zh' | 'en'): string;
