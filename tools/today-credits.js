// 查询 CodeBuddy 今日对话请求次数与积分消耗，并按客户端拆分：
//   WorkBuddy Code IDE 端（client 为 WorkBuddy / WorkBuddy Code IDE）
//   VSCode 端（client 为 VSCode）
// 用法: node today-credits.js
//       node today-credits.js --date 2026-11-04
//       node today-credits.js --json
//       node today-credits.js --json --summary
//       node today-credits.js --json --summary --ranges=day
//       node today-credits.js --debug           # 只打印接口结构，便于排查字段变化
// 依赖: 同目录 get-codebuddy-token.js（读取本机 CodeBuddy 登录态）
// 要求: Node.js 14+（只使用内置模块，无 npm 依赖）
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { execFileSync } = require('child_process');

const TOKEN_SCRIPT = path.join(__dirname, 'get-codebuddy-token.js');
const API_PATH = '/billing/meter/get-user-request-usage';
const BASES = ['https://www.workbuddy.cn', 'https://www.codebuddy.cn'];
const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

const CREDIT_KEYS = ['credit', 'Credit', 'credits', 'Credits', 'CreditUsage', 'creditUsage', 'UsedCredit', 'usedCredit', 'ConsumeCredit', 'consumeCredit'];
const ID_KEYS = ['requestId', 'RequestId', 'RequestID', 'requestID'];
const ARRAY_KEYS = /record|usage|list|item|data/i;

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmt(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseArgs(argv) {
  const opts = { date: null, json: false, debug: false, base: null, summary: false, ranges: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') opts.date = argv[++i];
    else if (a.startsWith('--date=')) opts.date = a.slice(7);
    else if (a === '--json') opts.json = true;
    else if (a === '--debug') opts.debug = true;
    else if (a === '--summary') opts.summary = true;
    else if (a.startsWith('--ranges=')) opts.ranges = a.slice(9).split(',').filter((k) => ['day', 'week', 'month'].includes(k));
    else if (a.startsWith('--base=')) opts.base = a.slice(7).replace(/\/$/, '');
  }
  if (opts.ranges) {
    if (opts.ranges.length === 0) throw new Error('--ranges 需要指定 day/week/month 中的至少一个');
    opts.summary = true; // 指定范围时隐含 summary 输出
  }
  return opts;
}

function baseDay(dateArg) {
  let day;
  if (dateArg) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) throw new Error('日期格式应为 YYYY-MM-DD');
    day = new Date(`${dateArg}T00:00:00`);
    if (Number.isNaN(day.getTime())) throw new Error('日期无效');
  } else {
    const now = new Date();
    day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  return day;
}

function endOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
}

function makeRange(start, end, dateLabel, shortLabel) {
  return { date: dateLabel, label: shortLabel, startTime: fmt(start), endTime: fmt(end) };
}

function rangesFor(day) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfToday = endOfDay(today);
  return {
    day: makeRange(day, endOfDay(day), ymd(day), ymd(day)),
  };
}

function queryBody(range, pageNum, pageSize) {
  return { startTime: range.startTime, endTime: range.endTime, pageNum, pageSize };
}

function getToken() {
  const out = execFileSync(process.execPath, [TOKEN_SCRIPT], { encoding: 'utf8' });
  const token = out.trim();
  if (!token) throw new Error('未能读取 accessToken');
  return token;
}

function hasAny(obj, keys) {
  return keys.some((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function findRecordArray(node) {
  let empty = null;
  const walk = (v, key) => {
    if (Array.isArray(v)) {
      const first = v.find((x) => x && typeof x === 'object' && !Array.isArray(x));
      if (first && (hasAny(first, CREDIT_KEYS) || hasAny(first, ID_KEYS))) return v;
      if (v.length === 0 && key && ARRAY_KEYS.test(key) && !empty) empty = v;
      return null;
    }
    if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        const hit = walk(child, k);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(node, 'root') || empty || [];
}

function shape(json) {
  const out = { code: json?.code, keys: Object.keys(json ?? {}) };
  const d = json?.data;
  out.dataKeys = d && typeof d === 'object' ? Object.keys(d) : [];
  const recs = findRecordArray(json);
  out.recordCount = recs.length;
  out.recordKeys = recs[0] ? Object.keys(recs[0]) : [];
  out.sample = recs[0]
    ? Object.fromEntries(Object.entries(recs[0]).filter(([k]) => !/input|prompt/i.test(k)).map(([k, v]) => [k, typeof v === 'object' ? typeof v : String(v).slice(0, 40)]))
    : null;
  return out;
}

// 用内置 http/https 发请求：Node 14 没有全局 fetch，且不引入任何 npm 依赖
function post(base, token, body) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(API_PATH, base);
    } catch {
      reject(new Error(`接口地址无效: ${base}${API_PATH}`));
      return;
    }
    const mod = url.protocol === 'http:' ? http : https;
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'http:' ? 80 : 443),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': payload.length,
          accept: 'application/json, text/plain, */*',
          'accept-encoding': 'identity',
          origin: base,
          referer: `${base}/profile/plans-usage`,
          'x-client-platform': 'web',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.setEncoding('utf8');
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = chunks.join('');
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            reject(new Error(`HTTP ${res.statusCode}，响应非 JSON: ${text.slice(0, 120)}`));
            return;
          }
          if (res.statusCode === 401 || res.statusCode === 403) {
            reject(new Error('登录态失效，请在 CodeBuddy 里重新登录'));
            return;
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode}: ${JSON.stringify(json).slice(0, 200)}`));
            return;
          }
          if (typeof json.code === 'number' && json.code !== 0) {
            reject(new Error(`接口返回 code=${json.code}: ${String(json.msg ?? '').slice(0, 120)}`));
            return;
          }
          resolve(json);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('请求超时（15 秒）')));
    req.on('error', reject);
    req.end(payload);
  });
}

function totalOf(json) {
  const d = json?.data ?? {};
  const n = Number.parseInt(String(d.total ?? d.TotalCount ?? d.totalCount ?? ''), 10);
  return Number.isFinite(n) ? n : null;
}

function creditOf(rec) {
  for (const k of CREDIT_KEYS) {
    if (rec[k] == null) continue;
    const n = Number.parseFloat(String(rec[k]));
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function idOf(rec) {
  for (const k of ID_KEYS) {
    if (rec[k] != null) return String(rec[k]);
  }
  return null;
}

// 用量记录里的 client 字段：VSCode 归 VSCode 端，其余 WorkBuddy 系（WorkBuddy Code IDE / WorkBuddy）归 IDE 端
function clientBucket(rec) {
  const client = String(rec.client ?? rec.Client ?? '').trim().toLowerCase();
  if (client === 'vscode' || client === 'vs code' || client === 'visual studio code') return 'vscode';
  return 'ide';
}

function emptyBucket() {
  return { requests: 0, cents: 0 };
}

function bucketFields(name, bucket) {
  const prefix = name === 'ide' ? 'ide' : 'vscode';
  const out = {};
  out[prefix + 'Requests'] = bucket.requests;
  out[prefix + 'Credits'] = Number((bucket.cents / 100).toFixed(2));
  return out;
}

async function queryRange(base, token, range, firstJson) {
  const seen = new Set();
  const buckets = { ide: emptyBucket(), vscode: emptyBucket() };
  let requests = 0;
  let cents = 0;
  let pages = 0;
  let truncated = false;
  let apiTotal = null;

  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
    const json = pageNum === 1 && firstJson
      ? firstJson
      : await post(base, token, queryBody(range, pageNum, PAGE_SIZE));
    if (pageNum === 1) apiTotal = totalOf(json);
    const recs = findRecordArray(json);
    pages = pageNum;
    for (const rec of recs) {
      const id = idOf(rec);
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      const credit = creditOf(rec);
      const c = Math.round(credit * 100);
      const bucket = buckets[clientBucket(rec)];
      bucket.requests += 1;
      bucket.cents += c;
      requests += 1;
      cents += c;
    }
    if (recs.length < PAGE_SIZE) break;
    if (pageNum === MAX_PAGES) truncated = true;
  }

  return Object.assign(
    {
      date: range.date,
      label: range.label,
      startTime: range.startTime,
      endTime: range.endTime,
      requests,
      credits: Number((cents / 100).toFixed(2)),
      pages,
      truncated,
      apiTotal,
    },
    bucketFields('ide', buckets.ide),
    bucketFields('vscode', buckets.vscode)
  );
}

function warningOf(r, withLabel) {
  const tag = withLabel ? r.date + ' ' : '';
  const out = [];
  if (r.truncated) out.push(`${tag}已达 ${MAX_PAGES} 页上限，统计可能偏小`);
  if (r.apiTotal != null && r.apiTotal > r.requests) out.push(`${tag}接口总数为 ${r.apiTotal}，本地仅统计到 ${r.requests} 条`);
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ranges = rangesFor(baseDay(opts.date));
  const token = getToken();
  const bases = opts.base ? [opts.base] : BASES;

  const keys = (opts.ranges || (opts.summary ? ['day'] : ['day'])).filter((k) => k === 'day');
  const probeKey = keys[0];

  // 用第一页探测可用接口，并复用这一页结果，避免重复请求
  let base = null;
  let firstJson = null;
  const errors = [];
  for (const b of bases) {
    try {
      firstJson = await post(b, token, queryBody(ranges[probeKey], 1, opts.debug ? 3 : PAGE_SIZE));
      base = b;
      break;
    } catch (e) {
      errors.push(`${b}: ${e.message}`);
    }
  }
  if (!firstJson) throw new Error(`所有接口都失败\n${errors.join('\n')}`);

  if (opts.debug) {
    console.log(JSON.stringify({ base, range: ranges[probeKey], shape: shape(firstJson) }, null, 2));
    return;
  }

  const results = {};
  for (const key of keys) {
    results[key] = await queryRange(base, token, ranges[key], key === probeKey ? firstJson : null);
  }

  const warnings = [];
  for (const key of keys) warnings.push(...warningOf(results[key], opts.summary));

  if (opts.summary) {
    const summary = { base, warnings: warnings.join('；') };
    for (const key of keys) summary[key] = results[key];
    if (opts.json) {
      console.log(JSON.stringify(summary));
    } else {
      const r = results.day;
      console.log(`今日 ${r.date}：`);
      console.log(`  WorkBuddy Code IDE 端：请求对话 ${r.ideRequests} 次，消耗 ${r.ideCredits} 积分`);
      console.log(`  VSCode 端：请求对话 ${r.vscodeRequests} 次，消耗 ${r.vscodeCredits} 积分`);
      console.log(`(接口: ${base}${API_PATH}；官方用量数据可能延迟 2-3 小时)`);
      for (const w of warnings) console.log(`警告: ${w}`);
    }
    return;
  }

  const r = results.day;
  if (opts.json) {
    console.log(JSON.stringify(Object.assign({}, r, { base })));
  } else {
    console.log(`今日 ${r.date}：`);
    console.log(`  WorkBuddy Code IDE 端：请求对话 ${r.ideRequests} 次，消耗 ${r.ideCredits} 积分`);
    console.log(`  VSCode 端：请求对话 ${r.vscodeRequests} 次，消耗 ${r.vscodeCredits} 积分`);
    for (const w of warnings) console.log(`警告: ${w}`);
  }
}

main().catch((e) => {
  console.error(`查询失败: ${e.message}`);
  process.exit(1);
});
