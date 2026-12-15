/**
 * Structured child reports. When `result.structured` is on and the subagent
 * provider advertises `capabilities.outputSchema`, swarm_delegate passes
 * RESULT_SCHEMA as the activation's `outputSchema`: the child must submit its
 * result through the `structured_output` tool, and the settlement notice carries
 * it as `Structured result: <json>`. Providers without the capability would
 * reject the start, so the schema is then left out and the delegation notes say so.
 */
export declare const RESULT_STATUSES: readonly ["done", "partial", "blocked", "failed"];
/** Object-root JSON Schema of a child's report. Lengths are hints in descriptions, not constraints (a schema miss fails the child). */
export declare const RESULT_SCHEMA: {
    readonly type: "object";
    readonly additionalProperties: false;
    readonly required: readonly ["status", "summary"];
    readonly properties: {
        readonly status: {
            readonly type: "string";
            readonly enum: readonly ["done", "partial", "blocked", "failed"];
            readonly description: "done 全部完成；partial 部分完成；blocked 被阻塞（写明缺什么）；failed 失败。";
        };
        readonly summary: {
            readonly type: "string";
            readonly description: "结论，300 字以内。";
        };
        readonly changes: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "每项一条改动：文件:位置 + 一句话。";
        };
        readonly evidence: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "证据：命令、文件:行、链接。";
        };
        readonly unverified: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly description: "未验证或未确认的事项。";
        };
        readonly next: {
            readonly type: "string";
            readonly description: "可选：建议的下一步。";
        };
    };
};
/** Appended to the child's prompt when the schema is passed. */
export declare function structuredPromptSuffix(language: 'zh' | 'en'): string;
