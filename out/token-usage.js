"use strict";
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const pricing = require("./pricing");
/**
 * 统计本地 CodeBuddy 会话日志中当日的输入/输出 token、积分与官方 API 等效费用。
 *
 * 用量接口 `get-user-request-usage` 只返回积分与请求数，不含 token 明细；
 * token 明细只存在于本地 `~/.codebuddy/projects/<workspace>/<session>.jsonl`
 * 每行的 `providerData.rawUsage`（prompt_tokens / completion_tokens）。
 * 按 messageId 去重，避免 fork/复制的会话文件重复计数。
 */
function localDayBounds(now) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    return { start, end };
}
function localMonthStart(now) {
    return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}
function candidateRoots() {
    const home = os.homedir();
    const roots = [];
    if (process.env.CODEBUDDY_HOME)
        roots.push(path.join(process.env.CODEBUDDY_HOME, "projects"));
    for (const name of [".codebuddy", ".codebuddycn", ".workbuddy", ".workbuddycn"]) {
        const dir = path.join(home, name, "projects");
        if (!roots.includes(dir))
            roots.push(dir);
    }
    return roots;
}
function usageOf(rec) {
    const pd = rec.providerData;
    if (pd && pd.rawUsage && typeof pd.rawUsage === "object")
        return pd.rawUsage;
    if (rec.message && rec.message.usage && typeof rec.message.usage === "object")
        return rec.message.usage;
    if (rec.usage && typeof rec.usage === "object")
        return rec.usage;
    return undefined;
}
function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}
function cacheHitOf(u, promptTokens) {
    const details = u.prompt_tokens_details;
    const hit = num(u.prompt_cache_hit_tokens ??
        u.cache_read_input_tokens ??
        (details && details.cached_tokens) ??
        u.cached_tokens);
    return Math.max(0, Math.min(hit, promptTokens));
}
async function scanFile(filePath, monthStart, dayStart, dayEnd, seen) {
    let text;
    try {
        text = await fs.readFile(filePath, "utf8");
    }
    catch {
        return { input: 0, output: 0, cached: 0, credit: 0, apiCost: 0, calls: 0, unpricedCalls: 0, monthInput: 0, monthOutput: 0 };
    }
    let input = 0;
    let output = 0;
    let cached = 0;
    let credit = 0;
    let apiCost = 0;
    let calls = 0;
    let unpricedCalls = 0;
    let monthInput = 0;
    let monthOutput = 0;
    for (const line of text.split("\n")) {
        if (!line)
            continue;
        // 大多数行是工具结果/文本（很大但无 usage），先做字符串预筛，避免无谓的 JSON.parse
        if (!line.includes('"rawUsage"') && !line.includes('"usage"'))
            continue;
        let rec;
        try {
            rec = JSON.parse(line);
        }
        catch {
            continue;
        }
        const u = usageOf(rec);
        if (!u)
            continue;
        const ts = typeof rec.timestamp === "number" ? rec.timestamp : Date.parse(rec.timestamp ?? "");
        if (!Number.isFinite(ts) || ts < monthStart || ts >= dayEnd)
            continue;
        const pd = rec.providerData ?? {};
        const key = pd.messageId || (pd.conversationRequestId != null ? `${pd.conversationRequestId}:${pd.stepSeq ?? ""}` : rec.id);
        if (key) {
            if (seen.has(key))
                continue;
            seen.add(key);
        }
        const prompt = num(u.input_tokens ?? u.prompt_tokens);
        const completion = num(u.output_tokens ?? u.completion_tokens);
        monthInput += prompt;
        monthOutput += completion;
        // 今日明细（积分等效花费等）只统计当天；月汇总只取总 token
        if (ts < dayStart)
            continue;
        const hit = cacheHitOf(u, prompt);
        input += prompt;
        output += completion;
        cached += hit;
        credit += num(u.credit ?? rec.credit);
        calls += 1;
        const cost = pricing.officialApiCost({
            ts,
            model: pd.model ?? rec.model,
            promptTokens: prompt,
            completionTokens: completion,
            cacheHit: hit,
        });
        if (cost === undefined)
            unpricedCalls += 1;
        else
            apiCost += cost;
    }
    return { input, output, cached, credit, apiCost, calls, unpricedCalls, monthInput, monthOutput };
}
async function fetchLocalTokenUsage(now = new Date()) {
    const { start: dayStart, end: dayEnd } = localDayBounds(now);
    const monthStart = localMonthStart(now);
    const seen = new Set();
    let input = 0;
    let output = 0;
    let cached = 0;
    let credit = 0;
    let apiCost = 0;
    let calls = 0;
    let unpricedCalls = 0;
    let monthInput = 0;
    let monthOutput = 0;
    let files = 0;
    for (const root of candidateRoots()) {
        let projects;
        try {
            projects = await fs.readdir(root, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const proj of projects) {
            if (!proj.isDirectory())
                continue;
            const dir = path.join(root, proj.name);
            let entries;
            try {
                entries = await fs.readdir(dir, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const ent of entries) {
                if (!ent.isFile() || !ent.name.endsWith(".jsonl"))
                    continue;
                const filePath = path.join(dir, ent.name);
                try {
                    const st = await fs.stat(filePath);
                    // 本月没有写过的会话文件不可能含本月记录
                    if (st.mtimeMs < monthStart)
                        continue;
                }
                catch {
                    continue;
                }
                const r = await scanFile(filePath, monthStart, dayStart, dayEnd, seen);
                if (r.calls > 0) {
                    files += 1;
                    input += r.input;
                    output += r.output;
                    cached += r.cached;
                    credit += r.credit;
                    apiCost += r.apiCost;
                    calls += r.calls;
                    unpricedCalls += r.unpricedCalls;
                }
                monthInput += r.monthInput;
                monthOutput += r.monthOutput;
            }
        }
    }
    return { input, output, cached, credit: Number(credit.toFixed(4)), apiCost: Number(apiCost.toFixed(4)), calls, unpricedCalls, files, monthInput, monthOutput };
}
module.exports = { fetchLocalTokenUsage };
