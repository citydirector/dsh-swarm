/**
 * Escalation relay. The Host pins a delegated child's approval policy to `never`, whichever approval
 * plugin the user runs, so a child can never ask for wider access itself. Children instead collect every
 * operation that needs more access into one "escalation requests" section of their report (one batch,
 * not one request per step); intermediate agents merge their children's sections into their own; the
 * lead decides and runs them through its own approval path, batching where it can.
 */
export const ESCALATION_HEADING = { zh: '提权申请', en: 'Escalation requests' };
/** Child-side rules, appended to the subagent policy. */
export function childEscalationPolicy(language) {
    if (language === 'en') {
        return [
            'Access: your permissions were fixed when you were started; operations that need approval are rejected automatically. Before you start, list every step that may need wider access (writes outside the workspace, child processes the sandbox blocks, network commands, git push, installs). Finish everything your current access allows first.',
            `Do not retry or work around a denied operation. Put all such needs in one "## ${ESCALATION_HEADING.en}" section at the end of your report, in one batch: merge related operations, never one request per step. Each item: the exact command or path, why it is needed, what it changes, the access it needs. Omit the section when there is nothing to request.`,
            `If you delegated, merge your subagents' ${ESCALATION_HEADING.en} into your own section (deduplicated) and pass them up once.`,
        ].join('\n');
    }
    return [
        '提权：你的权限在派出时已经固定，需要审批的操作会被自动拒绝。动手前先把可能需要更高权限的步骤一次列全（工作区外读写、被沙箱拦下的子进程、联网命令、git push、安装软件等），先把现有权限能做的全部做完。',
        `被拒绝的操作不要重试，也不要绕过。把所有提权需求集中写进报告末尾的「## ${ESCALATION_HEADING.zh}」一节，一次提完：相关的操作合并成一条，别一步一申请。每条写：确切的命令或路径、为什么需要、会改动什么、需要什么权限。没有需求就不要写这一节。`,
        `如果你派了下级，把下级报告里的「${ESCALATION_HEADING.zh}」去重合并进你自己的这一节，一次上交。`,
    ].join('\n');
}
/** Lead-side rule, appended to the root policy. */
export function leadEscalationPolicy(language) {
    if (language === 'en')
        return `Subagents cannot request wider access. When a report has an "${ESCALATION_HEADING.en}" section, review the items, merge what you can, and run them with your own tools in as few approval requests as possible; hand results back with send_message if the child must continue. If a task obviously needs wider access, consider doing that part yourself instead of delegating it.`;
    return `子代理不能申请提权。报告里有「${ESCALATION_HEADING.zh}」一节时，逐条判断，能合并的合并，用你自己的工具执行，尽量一次审批批完；子代理需要接着做的，用 send_message 把结果交回去。明显需要提权的部分，考虑自己做，不要派出去。`;
}
const HEADING_RE = /^[ \t]{0,3}(?:#{1,6}[ \t]*)?(?:\*\*)?(?:提权申请|Escalation requests)(?:\*\*)?[ \t]*[:：]?[ \t]*$/im;
/** One-line form a summarizing report uses: `提权申请：A；B` (label at line start, items split by semicolons). */
const INLINE_RE = /^[ \t]{0,3}(?:[-*+][ \t]+)?(?:\*\*)?(?:提权申请|Escalation requests)(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(\S.*)$/im;
const NONE_RE = /^(?:无|没有|暂无|不需要|none|n\/a)\b|^(?:无|没有|暂无|不需要)[。.]?$/i;
const ITEM_RE = /^(?:[-*+]|\d+[.)])[ \t]+\S/;
const NEXT_HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]/;
/**
 * Number of escalation requests in a report: the structured `escalations` array when present, otherwise
 * the top-level list items under the escalation heading (up to the next heading).
 */
export function countEscalations(text, structured) {
    const list = structured?.escalations;
    if (Array.isArray(list))
        return list.length;
    const m = HEADING_RE.exec(text);
    if (m) {
        let n = 0;
        for (const line of text.slice(m.index + m[0].length).split(/\r?\n/)) {
            if (NEXT_HEADING_RE.test(line))
                break;
            if (ITEM_RE.test(line))
                n++;
        }
        return n;
    }
    const inline = INLINE_RE.exec(text);
    if (!inline)
        return 0;
    const body = inline[1].trim();
    if (NONE_RE.test(body))
        return 0;
    return body.split(/[；;]/).map(s => s.trim()).filter(s => s.length > 1).length;
}
/** Notice to the parent of a settled child whose report carries escalation requests. */
export function escalationNotice(child, count, parentIsLead, language) {
    if (language === 'en') {
        return parentIsLead
            ? `[dsh-swarm] ${child} reports ${count} escalation request(s) (see its "${ESCALATION_HEADING.en}" section). Review them, merge what you can and run them with your own tools in as few approvals as possible.`
            : `[dsh-swarm] ${child} reports ${count} escalation request(s). You cannot escalate either: do not run them; merge them into the "${ESCALATION_HEADING.en}" section of your own report.`;
    }
    return parentIsLead
        ? `[dsh-swarm] 子代理 ${child} 的报告里有 ${count} 项提权申请（见「${ESCALATION_HEADING.zh}」一节）。逐条判断，能合并的合并，用你自己的工具执行，尽量一次审批批完。`
        : `[dsh-swarm] 下级 ${child} 的报告里有 ${count} 项提权申请。你也不能提权：不要执行，去重后并进你自己报告的「${ESCALATION_HEADING.zh}」一节。`;
}
