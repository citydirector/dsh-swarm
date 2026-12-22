/**
 * Live bookkeeping: per-tree tier load (live children + reservations taken
 * before an async start), provider health with cooldown, and the dispatch
 * ledger. In-memory; the ledger optionally appends JSONL.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { tr } from "./i18n.js";
/** Counts per subagent-tree root. A reservation is released or turned live exactly once. */
export class LoadTracker {
    trees = new Map();
    tree(root) {
        let t = this.trees.get(root);
        if (!t) {
            t = new Map();
            this.trees.set(root, t);
        }
        return t;
    }
    reserve(root, entry) {
        const key = Symbol('reservation');
        const tree = this.tree(root);
        tree.set(key, entry);
        let done = false;
        return {
            bind: (childId) => { if (done)
                return; done = true; tree.delete(key); tree.set(childId, entry); },
            release: () => { if (done)
                return; done = true; tree.delete(key); },
        };
    }
    /** Record a live child observed without a reservation (native subagent). */
    add(root, childId, entry) { this.tree(root).set(childId, entry); }
    end(root, childId) {
        const trees = root !== undefined ? [this.trees.get(root)].filter(Boolean) : [...this.trees.values()];
        for (const t of trees) {
            const e = t.get(childId);
            if (e) {
                t.delete(childId);
                return e;
            }
        }
        return undefined;
    }
    /** Drop a tree whose root agent is gone. */
    forgetRoot(root) { this.trees.delete(root); }
    has(childId) { return [...this.trees.values()].some(t => t.has(childId)); }
    tierLoad(root, tier) { return [...this.tree(root).values()].filter(e => e.tier === tier).length; }
    profileLoad(root, profileId) { return [...this.tree(root).values()].filter(e => e.profileId === profileId).length; }
    highLoad(root) { return [...this.tree(root).values()].filter(e => e.high === true).length; }
    reservedCount(root) { return [...this.tree(root).keys()].filter(k => typeof k === 'symbol').length; }
    snapshot(root) {
        return { cheap: this.tierLoad(root, 'cheap'), standard: this.tierLoad(root, 'standard'), strong: this.tierLoad(root, 'strong') };
    }
}
/** Failures that mean "this provider/route cannot serve now", as opposed to the task failing. */
const PROVIDER_FAILURE = /\b(429|401|402|403|500|502|503|504|529)\b|rate.?limit|quota|insufficient|balance|credit|billing|overload|unavailable|exhausted|too many requests|unauthori[sz]ed|forbidden|api key|ECONN|ETIMEDOUT|ENOTFOUND|socket hang up|fetch failed|LLM_PROVIDER_NOT_FOUND|MODEL_ROUTE|余额|额度|限流|欠费/i;
export function isProviderFailure(text) {
    return text !== undefined && PROVIDER_FAILURE.test(text);
}
export class HealthBook {
    cooldownMs;
    now;
    until = new Map();
    constructor(cooldownMs, now = Date.now) {
        this.cooldownMs = cooldownMs;
        this.now = now;
    }
    setCooldown(ms) { this.cooldownMs = ms; }
    markDown(key, why) { this.until.set(key, { at: this.now() + this.cooldownMs, why }); }
    healthy(key) {
        const e = this.until.get(key);
        if (!e)
            return true;
        if (e.at <= this.now()) {
            this.until.delete(key);
            return true;
        }
        return false;
    }
    reason(key) { return this.healthy(key) ? undefined : this.until.get(key)?.why; }
    down() {
        return [...this.until.entries()].filter(([k]) => !this.healthy(k)).map(([key, v]) => ({ key, why: v.why, until: v.at }));
    }
}
/**
 * Create `dir` (with parents). Run data out of the user's repository: a `.dsh-swarm` directory on the path
 * ignores itself through a `.gitignore` written at its top.
 */
export async function ensureRunDir(dir) {
    await mkdir(dir, { recursive: true });
    // The innermost directory named exactly `.dsh-swarm`; a sibling like `.dsh-swarm-old` is not one.
    let top;
    let prefix = '';
    for (const part of dir.split(/([\\/])/)) {
        prefix += part;
        if (part === '.dsh-swarm')
            top = prefix;
    }
    if (top !== undefined) {
        const ignore = join(top, '.gitignore');
        if (!existsSync(ignore))
            writeFileSync(ignore, '# dsh-swarm run data (ledger, worktrees, reports); not for version control\n*\n', 'utf8');
    }
}
export class Ledger {
    file;
    keep;
    warn;
    onAdd;
    language;
    records = [];
    writing = Promise.resolve();
    constructor(file, keep, warn = () => { }, onAdd = () => { }, language = 'en') {
        this.file = file;
        this.keep = keep;
        this.warn = warn;
        this.onAdd = onAdd;
        this.language = language;
    }
    /**
     * `~/…` → user home; `$DSH_HOME/…` → the DSH data directory (`DSH_HOME`, which the Host sets for its
     * process; `~/.dsh` when unset, the same fallback other DSH plugins use).
     */
    static expand(path) {
        const m = /^\$\{?DSH_HOME\}?(?=$|[\\/])/.exec(path);
        if (m)
            return (process.env.DSH_HOME || join(homedir(), '.dsh')) + path.slice(m[0].length);
        return path.startsWith('~/') || path === '~' ? homedir() + path.slice(1) : path;
    }
    /** `~/…` → home; absolute stays; relative → against `cwd` (the tree root agent's working directory), else process.cwd(). */
    static resolvePath(path, cwd) {
        const expanded = Ledger.expand(path);
        return isAbsolute(expanded) ? expanded : resolve(cwd ?? process.cwd(), expanded);
    }
    add(record, cwd) {
        this.records.push(record);
        if (this.records.length > this.keep)
            this.records.splice(0, this.records.length - this.keep);
        try {
            this.onAdd(record);
        }
        catch { /* observers never break dispatch */ }
        if (!this.file)
            return;
        const file = Ledger.resolvePath(this.file, cwd);
        this.writing = this.writing.then(async () => {
            await ensureRunDir(dirname(file));
            await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');
        }).catch((error) => this.warn(tr(this.language)(`dsh-swarm: 台账写入失败：${String(error)}`, `dsh-swarm ledger write failed: ${String(error)}`)));
    }
    flush() { return this.writing; }
}
