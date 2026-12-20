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
        readonly escalations: {
            readonly type: "array";
            readonly description: "提权申请：被拒绝、需要上级用更高权限执行的操作，一次列全，相关的合并成一条。没有就省略。";
            readonly items: {
                readonly type: "object";
                readonly additionalProperties: false;
                readonly required: readonly ["action", "why"];
                readonly properties: {
                    readonly action: {
                        readonly type: "string";
                        readonly description: "确切的命令或路径。";
                    };
                    readonly why: {
                        readonly type: "string";
                        readonly description: "为什么需要。";
                    };
                    readonly changes: {
                        readonly type: "string";
                        readonly description: "会改动什么。";
                    };
                    readonly access: {
                        readonly type: "string";
                        readonly description: "需要的权限，如工作区外写入、danger-full-access、联网。";
                    };
                };
            };
        };
        readonly report: {
            readonly type: "object";
            readonly additionalProperties: false;
            readonly required: readonly ["path", "index"];
            readonly description: "可选：内容多、写了报告文件时填。";
            readonly properties: {
                readonly path: {
                    readonly type: "string";
                    readonly description: "报告文件路径。";
                };
                readonly index: {
                    readonly type: "array";
                    readonly items: {
                        readonly type: "object";
                        readonly additionalProperties: false;
                        readonly required: readonly ["lines", "topic"];
                        readonly properties: {
                            readonly lines: {
                                readonly type: "string";
                                readonly description: "行号范围，如 12-40。";
                            };
                            readonly topic: {
                                readonly type: "string";
                                readonly description: "主题和一句摘要。";
                            };
                        };
                    };
                };
            };
        };
        readonly next: {
            readonly type: "string";
            readonly description: "可选：建议的下一步。";
        };
    };
};
/** Appended to the child's prompt when the schema is passed. */
export declare function structuredPromptSuffix(language: 'zh' | 'en'): string;
