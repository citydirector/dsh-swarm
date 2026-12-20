/**
 * Structured child reports. When `result.structured` is on and the subagent
 * provider advertises `capabilities.outputSchema`, swarm_delegate passes
 * RESULT_SCHEMA as the activation's `outputSchema`: the child must submit its
 * result through the `structured_output` tool, and the settlement notice carries
 * it as `Structured result: <json>`. Providers without the capability would
 * reject the start, so the schema is then left out and the delegation notes say so.
 */
export const RESULT_STATUSES = ['done', 'partial', 'blocked', 'failed'];
/** Object-root JSON Schema of a child's report. Lengths are hints in descriptions, not constraints (a schema miss fails the child). */
export const RESULT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'summary'],
    properties: {
        status: { type: 'string', enum: [...RESULT_STATUSES], description: 'done 全部完成；partial 部分完成；blocked 被阻塞（写明缺什么）；failed 失败。' },
        summary: { type: 'string', description: '结论，300 字以内。' },
        changes: { type: 'array', items: { type: 'string' }, description: '每项一条改动：文件:位置 + 一句话。' },
        evidence: { type: 'array', items: { type: 'string' }, description: '证据：命令、文件:行、链接。' },
        unverified: { type: 'array', items: { type: 'string' }, description: '未验证或未确认的事项。' },
        escalations: {
            type: 'array',
            description: '提权申请：被拒绝、需要上级用更高权限执行的操作，一次列全，相关的合并成一条。没有就省略。',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['action', 'why'],
                properties: {
                    action: { type: 'string', description: '确切的命令或路径。' },
                    why: { type: 'string', description: '为什么需要。' },
                    changes: { type: 'string', description: '会改动什么。' },
                    access: { type: 'string', description: '需要的权限，如工作区外写入、danger-full-access、联网。' },
                },
            },
        },
        report: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'index'],
            description: '可选：内容多、写了报告文件时填。',
            properties: {
                path: { type: 'string', description: '报告文件路径。' },
                index: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['lines', 'topic'],
                        properties: {
                            lines: { type: 'string', description: '行号范围，如 12-40。' },
                            topic: { type: 'string', description: '主题和一句摘要。' },
                        },
                    },
                },
            },
        },
        next: { type: 'string', description: '可选：建议的下一步。' },
    },
};
/** Appended to the child's prompt when the schema is passed. */
export function structuredPromptSuffix(language) {
    return language === 'en'
        ? '\n\n[dsh-swarm] Submit your final result by calling the structured_output tool (status, summary ≤300 chars, changes, evidence, unverified, optional escalations, optional report (file path and section index when you wrote a report file), optional next). Do not repeat the same content in your final text.'
        : '\n\n[dsh-swarm] 完成后调用 structured_output 工具交结果：status（done/partial/blocked/failed）、summary（≤300 字）、changes（文件:位置 + 一句话）、evidence（命令/文件:行/链接）、unverified、escalations（提权申请，可选）、report（写了报告文件时填路径和分段索引，可选）、next（可选）。最终正文不要再重复一遍这些内容。';
}
