"use strict";
/**
 * 积分成本与官方 API 价格表（元 / 百万 tokens）。
 *
 * 积分折算：个人标准版连续包年 672 元/年（合 56 元/月），每月实得 4000 积分（基础 2000 + 赠送 2000），
 * 因此 1 积分 = 56 / 4000 = 0.014 元。套餐或价格变动时改这里即可。
 *
 * 官方 API 价格（2026-12-17 拉取自 https://api-docs.deepseek.com/zh-cn/quick_start/pricing）：
 * deepseek-flash（DeepSeek-V4.1-Flash-1214）与 deepseek-v4-pro，空闲/高峰两档；
 * 高峰时段为北京时间周一至周五 9:00-12:00、14:00-18:00，其余为空闲（未扣除法定节假日）。
 */
const YUAN_PER_CREDIT = 56 / 4000;
const MODEL_PRICES = [
    {
        test: /deepseek.*flash|deepseek-flash/,
        tiers: {
            // [空闲, 高峰]
            cacheHit: [0.02, 0.04],
            cacheMiss: [1, 2],
            output: [4, 8],
        },
    },
    {
        test: /deepseek.*v4.*pro/,
        tiers: {
            cacheHit: [0.15, 0.3],
            cacheMiss: [4.5, 9],
            output: [13.5, 27],
        },
    },
];
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
function isPeakTime(ts) {
    const d = new Date(ts + BEIJING_OFFSET_MS);
    const day = d.getUTCDay();
    if (day === 0 || day === 6)
        return false;
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
}
function priceFor(model) {
    const m = String(model ?? "").toLowerCase();
    return MODEL_PRICES.find((p) => p.test.test(m));
}
/**
 * 单次模型调用的官方 API 等效费用（元）。未知模型返回 undefined。
 * cacheHit 为命中缓存的输入 token，未命中输入 = prompt - cacheHit。
 */
function officialApiCost({ ts, model, promptTokens, completionTokens, cacheHit }) {
    const p = priceFor(model);
    if (!p)
        return undefined;
    const peak = isPeakTime(ts) ? 1 : 0;
    const hit = Math.max(0, Math.min(cacheHit, promptTokens));
    const miss = Math.max(0, promptTokens - hit);
    const t = p.tiers;
    const cost = (hit * t.cacheHit[peak] +
        miss * t.cacheMiss[peak] +
        Math.max(0, completionTokens) * t.output[peak]) /
        1e6;
    return cost;
}
module.exports = { YUAN_PER_CREDIT, officialApiCost };
