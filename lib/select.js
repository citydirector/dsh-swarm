import { TIERS, tierIndex } from "./types.js";
import { tr as trLang } from "./i18n.js";
import { accountingTier, canonicalRank, defaultEffort, factorFor, lowerEffort, mapEffort } from "./effort.js";
export function shiftTier(base, difficulty) {
    const step = difficulty === 'low' ? -1 : difficulty === 'high' ? 1 : 0;
    return TIERS[Math.min(2, Math.max(0, tierIndex(base) + step))];
}
/** Weighted mean of the strengths a task needs; missing strengths count as neutral. */
export function scoreFor(profile, needs, neutral) {
    let sum = 0;
    let weight = 0;
    for (const [key, w] of Object.entries(needs)) {
        if (w <= 0)
            continue;
        sum += (profile.strengths[key] ?? neutral) * w;
        weight += w;
    }
    return weight === 0 ? neutral : sum / weight;
}
/** Tier visiting order: requested, then cheaper tiers, then pricier ones (never strong unless requested). */
function tierOrder(requested) {
    const i = tierIndex(requested);
    const down = TIERS.slice(0, i).reverse();
    const up = TIERS.slice(i + 1).filter(t => t !== 'strong');
    return [requested, ...down, ...up];
}
export function rankCandidates(task, requested, profiles, neutral, pinned, costOf = p => p.cost) {
    const byId = new Map(profiles.map(p => [p.id, p]));
    const out = [];
    const added = new Set();
    const push = (profile, via) => {
        if (!profile || added.has(profile.id))
            return;
        added.add(profile.id);
        out.push({ profile, tier: profile.tier, via });
    };
    if (pinned)
        push(pinned, 'override');
    for (const tier of tierOrder(requested)) {
        const via = tier === requested ? '' : `${requested}→${tier}`;
        for (const id of task.preferred) {
            const p = byId.get(id);
            if (p?.tier === tier)
                push(p, via || 'preferred');
        }
        for (const id of task.fallback) {
            const p = byId.get(id);
            if (p?.tier === tier)
                push(p, via || 'fallback');
        }
        const mates = profiles.filter(p => p.tier === tier && !added.has(p.id))
            .map(p => ({ p, s: scoreFor(p, task.needs, neutral) }))
            .sort((a, b) => b.s - a.s || costOf(a.p) - costOf(b.p) || a.p.id.localeCompare(b.p.id));
        for (const { p } of mates)
            push(p, via || 'tier-mate');
    }
    return out;
}
export function select(request, ctx) {
    const L = trLang(ctx.language ?? 'zh');
    const dot = L('。', '.');
    const notes = [];
    const task = ctx.taskTypes.find(t => t.id === request.taskType);
    if (!task)
        return { kind: 'reject', notes: [L(`未知任务类型 ${request.taskType}。可选：${ctx.taskTypes.map(t => t.id).join(', ')}`, `Unknown task type ${request.taskType}. Available: ${ctx.taskTypes.map(t => t.id).join(', ')}`)] };
    if (ctx.profiles.length === 0)
        return { kind: 'reject', notes: [L('没有可用的模型档案。', 'No model profiles are available.')] };
    const reason = request.reason.trim();
    let requested = shiftTier(task.defaultTier, request.difficulty);
    let pinned;
    if (request.profile) {
        pinned = ctx.profiles.find(p => p.id === request.profile);
        if (!pinned)
            return { kind: 'reject', notes: [L(`档案里没有 ${request.profile}。可选：${ctx.profiles.map(p => p.id).join(', ')}`, `No profile named ${request.profile}. Available: ${ctx.profiles.map(p => p.id).join(', ')}`)] };
        if (reason.length < ctx.policy.minOverrideReasonChars) {
            notes.push(L(`指定档案 ${pinned.id} 需要至少 ${ctx.policy.minOverrideReasonChars} 字的理由；已忽略指定，按任务类型选。`, `Pinning profile ${pinned.id} needs a reason of at least ${ctx.policy.minOverrideReasonChars} characters; the pin was ignored and the profile was chosen by task type.`));
            pinned = undefined;
        }
        else {
            requested = pinned.tier;
        }
    }
    if (requested === 'strong' && reason.length < ctx.policy.minStrongReasonChars) {
        notes.push(L(`strong 档（≈Pro）需要至少 ${ctx.policy.minStrongReasonChars} 字的理由；已降到 standard（≈Flash）。`, `The strong tier (≈Pro) needs a reason of at least ${ctx.policy.minStrongReasonChars} characters; downgraded to standard (≈Flash).`));
        requested = 'standard';
        if (pinned?.tier === 'strong')
            pinned = undefined;
    }
    if (ctx.treeFree <= 0) {
        notes.push(L('子代理树已满（maxActiveSubagents）。', 'The subagent tree is full (maxActiveSubagents).'));
        return { kind: 'queue', requestedTier: requested, notes };
    }
    // ── effort target ──
    const ep = ctx.effort?.policy;
    let target;
    let source = 'default';
    const ceiling = ctx.effort?.ceiling;
    const maxRank = ceiling ? canonicalRank(ceiling.id) : undefined;
    if (ep) {
        source = request.effort ? 'explicit' : 'default';
        target = request.effort || defaultEffort(ep, task.id, request.difficulty);
        const tr = canonicalRank(target);
        if (ceiling && maxRank !== undefined && tr !== undefined && tr > maxRank) {
            notes.push(L(`思考强度 ${target} 超过上限 ${ceiling.id}（${ceiling.why}），按 ${ceiling.id} 派。`, `Reasoning effort ${target} exceeds the ceiling ${ceiling.id} (${ceiling.why}); dispatching at ${ceiling.id}.`));
            target = ceiling.id;
        }
    }
    const highRank = canonicalRank(ep?.highThreshold) ?? 4;
    const costOf = (p) => (ep && target !== undefined
        ? p.cost * factorFor(p, mapEffort(p, target, { tieBreak: ep.tieBreak, ...ctx.language ? { language: ctx.language } : {}, ...maxRank !== undefined ? { maxRank } : {} }).id, ep.costFactors)
        : p.cost);
    const candidates = rankCandidates(task, requested, ctx.profiles, ctx.policy.defaultStrength, pinned, costOf);
    let capacityBlocked = false;
    let healthBlocked = false;
    /** Set when a strong candidate was skipped for lack of a longer reason: the minimum it needed. */
    let reasonSkipped;
    // First tier or profile found full; names the reason when queue/reject end up with no free candidate.
    let firstFull;
    // queue-then-downgrade: hold (stay in the requested tier, queue when it is full) until allowed to downgrade.
    const fullMode = ctx.policy.onTierFull === 'queue-then-downgrade' ? (request.allowDowngrade ? 'downgrade' : 'hold') : ctx.policy.onTierFull;
    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (ctx.exclude?.has(c.profile.id))
            continue;
        const above = tierIndex(c.tier) > tierIndex(requested);
        if (above && capacityBlocked && !healthBlocked)
            continue;
        if (fullMode !== 'downgrade' && capacityBlocked && c.tier !== requested)
            continue;
        if (ctx.allowed && !ctx.allowed(c.profile.route)) {
            notes.push(L(`${c.profile.id} 不在 Host 子代理模型白名单里，跳过。`, `${c.profile.id} is not in the Host subagent model allowlist; skipped.`));
            healthBlocked = true;
            continue;
        }
        if (!ctx.healthy(c.profile)) {
            notes.push(L(`${c.profile.id} 最近不可用（冷却中），跳过。`, `${c.profile.id} was recently unavailable (cooling down); skipped.`));
            healthBlocked = true;
            continue;
        }
        // ── effort for this candidate ──
        const cNotes = [];
        let choice;
        if (ep && target !== undefined) {
            const m = mapEffort(c.profile, target, { tieBreak: ep.tieBreak, ...ctx.language ? { language: ctx.language } : {}, ...maxRank !== undefined ? { maxRank } : {} });
            if (m.note)
                cNotes.push(m.note);
            let id = m.id;
            let rank = m.rank;
            if (c.tier === 'strong' && rank !== undefined && rank >= highRank && reason.length < ep.minStrongHighReasonChars) {
                const lower = lowerEffort(c.profile, highRank);
                if (!lower) {
                    reasonSkipped = ep.minStrongHighReasonChars;
                    notes.push(L(`${c.profile.id} 只能用 ${id} 这类高强度，而 strong 档用高强度需要至少 ${ep.minStrongHighReasonChars} 字理由；跳过。`, `${c.profile.id} can only run at high efforts such as ${id}, and the strong tier needs a reason of at least ${ep.minStrongHighReasonChars} characters for high effort; skipped.`));
                    continue;
                }
                cNotes.push(L(`strong 档（≈Pro）用 ${id} 需要在 reason 里写至少 ${ep.minStrongHighReasonChars} 字理由；已降到 ${lower.id}。`, `The strong tier (≈Pro) needs a reason of at least ${ep.minStrongHighReasonChars} characters to use ${id}; lowered to ${lower.id}.`));
                id = lower.id;
                rank = lower.rank;
            }
            if (ep.highConcurrency > 0 && rank !== undefined && rank >= highRank && ctx.effort.highLoad >= ep.highConcurrency) {
                const what = L(`高强度子代理（≥${ep.highThreshold}）已满（上限 ${ep.highConcurrency}）`, `High-effort subagents (≥${ep.highThreshold}) are at capacity (limit ${ep.highConcurrency})`);
                if (ep.onHighFull === 'reject')
                    return { kind: 'reject', notes: [...notes, `${what}${dot}`] };
                if (ep.onHighFull === 'queue')
                    return { kind: 'queue', requestedTier: requested, notes: [...notes, L(`${what}，排队。`, `${what}; queued.`)] };
                const lower = lowerEffort(c.profile, highRank);
                if (!lower) {
                    notes.push(L(`${what}，${c.profile.id} 不支持更低的强度，换下一个档案。`, `${what}; ${c.profile.id} has no lower effort, trying the next profile.`));
                    capacityBlocked = true;
                    continue;
                }
                cNotes.push(L(`${what}，思考强度从 ${id} 降到 ${lower.id}。`, `${what}; effort lowered from ${id} to ${lower.id}.`));
                id = lower.id;
                rank = lower.rank;
            }
            let factor = factorFor(c.profile, id, ep.costFactors);
            let acct = ep.costTierAccounting ? accountingTier(c.tier, c.profile.cost, factor, ctx.policy.tierThresholds) : c.tier;
            if (acct !== c.tier && ctx.tierLoad(acct) >= ctx.tiers[acct].maxConcurrent) {
                const from = id;
                while (acct !== c.tier && ctx.tierLoad(acct) >= ctx.tiers[acct].maxConcurrent && rank !== undefined) {
                    const lower = lowerEffort(c.profile, rank);
                    if (!lower)
                        break;
                    id = lower.id;
                    rank = lower.rank;
                    factor = factorFor(c.profile, id, ep.costFactors);
                    acct = accountingTier(c.tier, c.profile.cost, factor, ctx.policy.tierThresholds);
                }
                if (id !== from)
                    cNotes.push(L(`${c.profile.id}@${from} 的有效成本落在更高档，该档已满；思考强度降到 ${id}（有效成本 ${round(c.profile.cost * factor)}）。`, `The effective cost of ${c.profile.id}@${from} falls in a higher tier that is full; effort lowered to ${id} (effective cost ${round(c.profile.cost * factor)}).`));
            }
            choice = { ...id !== undefined ? { id } : {}, requested: target, source, factor, effectiveCost: round(c.profile.cost * factor), accountingTier: acct, high: rank !== undefined && rank >= highRank };
        }
        const capTier = choice?.accountingTier ?? c.tier;
        const tierFull = ctx.tierLoad(capTier) >= ctx.tiers[capTier].maxConcurrent;
        const profileFull = c.profile.maxConcurrent !== undefined && ctx.profileLoad(c.profile.id) >= c.profile.maxConcurrent;
        if (tierFull || profileFull) {
            capacityBlocked = true;
            const what = tierFull
                ? L(`${capTier} 档已满（上限 ${ctx.tiers[capTier].maxConcurrent}）`, `The ${capTier} tier is full (limit ${ctx.tiers[capTier].maxConcurrent})`)
                : L(`${c.profile.id} 已满（上限 ${c.profile.maxConcurrent}）`, `${c.profile.id} is full (limit ${c.profile.maxConcurrent})`);
            // A full candidate does not decide for its tier mates: queue and reject also try the rest of the requested tier.
            firstFull ??= what;
            if (fullMode !== 'reject' && fullMode !== 'queue' && !notes.includes(`${what}${dot}`))
                notes.push(`${what}${dot}`);
            continue;
        }
        if (c.tier !== requested)
            notes.push(L(`从 ${requested} 改到 ${c.tier}。`, `Moved from ${requested} to ${c.tier}.`));
        return { kind: 'start', profile: c.profile, tier: c.tier, requestedTier: requested, notes: [...notes, ...cNotes], rest: candidates.slice(i + 1), ...choice ? { effort: choice } : {} };
    }
    if (capacityBlocked) {
        if (firstFull !== undefined && fullMode === 'reject')
            return { kind: 'reject', notes: [...notes, `${firstFull}${dot}`] };
        if (firstFull !== undefined && fullMode === 'queue')
            return { kind: 'queue', requestedTier: requested, notes: [...notes, L(`${firstFull}，排队。`, `${firstFull}; queued.`)] };
        return { kind: 'queue', requestedTier: requested, notes: [...notes, fullMode === 'hold' ? L(`${requested} 档满额，先排队。`, `The ${requested} tier is full; queued.`) : L('各档都满了，排队。', 'All tiers are full; queued.')] };
    }
    if (reasonSkipped !== undefined) {
        const min = reasonSkipped;
        return { kind: 'reject', notes: [...notes, healthBlocked
                    ? L(`没有可用的模型档案：strong 档用高强度需要至少 ${min} 字理由，其余档案不在白名单或冷却中。`, `No usable model profile: the strong tier needs a reason of at least ${min} characters for high effort, and the others are outside the allowlist or cooling down.`)
                    : L(`没有可用的模型档案：strong 档用高强度需要至少 ${min} 字理由，请补充理由或指定较低的思考强度。`, `No usable model profile: the strong tier needs a reason of at least ${min} characters for high effort; add to the reason or request a lower effort.`)] };
    }
    return { kind: 'reject', notes: [...notes, L('没有可用的模型档案（全部不在白名单或冷却中）。', 'No usable model profile (all are outside the allowlist or cooling down).')] };
}
const round = (n) => Math.round(n * 100) / 100;
