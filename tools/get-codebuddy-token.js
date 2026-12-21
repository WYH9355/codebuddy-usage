// 读取本机 CodeBuddy(Tencent-Cloud.coding-copilot) 登录态里的 accessToken
// 用法:  node get-codebuddy-token.js          -> 打印 token
//        node get-codebuddy-token.js --check  -> 只校验能否解密(不打印 token)
// 可选环境变量(用于非标准安装位置):
//   CODEBUDDY_USER_DATA   IDE 用户数据目录(内含 User\globalStorage\state.vscdb 与 Local State)
// sqlite 解析器已内置于同目录 sqlite-reader.js，无需安装任何 VS Code 扩展
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SECRET_KEY = 'Tencent-Cloud.coding-copilot.new.accessToken';
const APPDATA_CANDIDATES = ['Code', 'CodeBuddy CN', 'CodeBuddy', 'WorkBuddy'];

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// 依次探测常见 IDE 用户数据目录，选真正含登录态的那个（VS Code / CodeBuddy / WorkBuddy）
function findStoragePaths(readValueByKeyMatch) {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  let dirs = [];
  if (process.env.CODEBUDDY_USER_DATA) {
    dirs = [process.env.CODEBUDDY_USER_DATA];
  } else {
    dirs = APPDATA_CANDIDATES.map((n) => path.join(appData, n));
    try {
      for (const e of fs.readdirSync(appData, { withFileTypes: true })) {
        if (!e.isDirectory() || !/code|work/i.test(e.name)) continue;
        const dir = path.join(appData, e.name);
        if (!dirs.includes(dir)) dirs.push(dir);
      }
    } catch {
      // APPDATA 不可读时只按候选列表探测
    }
  }
  const tried = [];
  for (const dir of dirs) {
    const dbPath = path.join(dir, 'User', 'globalStorage', 'state.vscdb');
    const localStatePath = path.join(dir, 'Local State');
    if (!fs.existsSync(dbPath) || !fs.existsSync(localStatePath)) continue;
    tried.push(dir);
    let raw;
    try {
      raw = readValueByKeyMatch(dbPath, (k) => k.includes(SECRET_KEY));
    } catch {
      continue;
    }
    if (raw) return { dbPath, localStatePath };
  }
  fail(`未找到含 ${SECRET_KEY} 的用户数据目录。已探测: ${(tried.length ? tried : dirs).join(', ')}；请先在 CodeBuddy 登录，或设置 CODEBUDDY_USER_DATA 指定目录。`);
}

const { readValueByKeyMatch } = require(path.join(__dirname, 'sqlite-reader.js'));
const { dbPath, localStatePath } = findStoragePaths(readValueByKeyMatch);

function dpapiUnprotect(blob) {
  const ps = `
Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String('${blob}')
$b = $b[5..($b.Length-1)]
$k = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser')
[Convert]::ToBase64String($k)
`;
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8' }
  );
  return Buffer.from(out.trim(), 'base64');
}

function decryptV10Gcm(enc, key) {
  const nonce = enc.subarray(3, 15);
  const tag = enc.subarray(enc.length - 16);
  const data = enc.subarray(15, enc.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

const raw = readValueByKeyMatch(dbPath, (k) => k.includes(SECRET_KEY));
if (!raw) {
  fail('未找到 CodeBuddy 登录态，请先在 CodeBuddy 里登录，或设置 CODEBUDDY_USER_DATA 指定 IDE 用户数据目录。');
}
const enc = Buffer.from(JSON.parse(raw).data);
if (enc.subarray(0, 3).toString() !== 'v10') {
  console.error('未知密文格式: ' + enc.subarray(0, 3).toString());
  process.exit(1);
}

const state = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
const key = dpapiUnprotect(state.os_crypt.encrypted_key);
const plain = decryptV10Gcm(enc, key);
const m = plain.match(/"accessToken":"([^"]+)"/);
if (!m) {
  console.error('解密成功但会话里没有 accessToken。');
  process.exit(1);
}
const token = m[1];

if (process.argv.includes('--check')) {
  const seg = token.split('.')[1];
  const payload = seg
    ? JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString())
    : {};
  console.log('OK 解密成功，token 长度', token.length);
  console.log('过期时间', payload.exp ? new Date(payload.exp * 1000).toISOString() : '未知');
} else {
  console.log(token);
}
