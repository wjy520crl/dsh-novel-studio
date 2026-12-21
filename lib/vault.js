// lib/vault.js —— AI 小说工坊凭据保险库（Windows DPAPI CurrentUser）
// 安全边界：
//  · 明文/密文只通过 Node ↔ PowerShell 的 stdin/stdout 管道传递，绝不进 argv、环境变量、日志或错误消息。
//  · 磁盘只保存 DPAPI 密文（base64）与算法标识；任何失败都关闭（不降级为明文持久化）。
//  · 解密函数仅供 Host 内部/单测使用，绝不由 HTTP API 暴露。

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import {
  StudioError, PLATFORMS, CREDENTIAL_KINDS, LIMITS,
  isPlainObject, fail, maskAccount, resolveConfig, pathsFor, readJsonFile, writeJsonAtomic,
  serialize, nowIso, readStudioData, accountSafeView, logDiagnostic,
} from './store.js';

export { maskAccount };

export const VAULT_ALG = 'dpapi-currentuser';
export const VAULT_ENTROPY = 'novel-studio.v1';
export const MAX_SECRET_BYTES = 4096;
export const MAX_BLOB_CHARS = 8192;
// DPAPI 密文（含头部结构）远长于 16 字符；下限用于拒绝空/截断/明显伪造的“密文”。
export const MIN_BLOB_CHARS = 16;
const MAX_OUTPUT_CHARS = 16384;
const PS_TIMEOUT_MS = 10000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// PowerShell 脚本是固定常量；唯一变量经 stdin 传入。使用 Windows PowerShell 5.1 自带的 .NET ProtectedData。
const PROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$in=[Console]::In.ReadToEnd().Trim()',
  "if(-not $in){throw 'empty'}",
  '$plain=[Convert]::FromBase64String($in)',
  `$entropy=[Text.Encoding]::UTF8.GetBytes('${VAULT_ENTROPY}')`,
  '$cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($cipher))',
].join('; ');

const UNPROTECT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$in=[Console]::In.ReadToEnd().Trim()',
  "if(-not $in){throw 'empty'}",
  '$cipher=[Convert]::FromBase64String($in)',
  `$entropy=[Text.Encoding]::UTF8.GetBytes('${VAULT_ENTROPY}')`,
  '$plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($plain))',
].join('; ');

function vaultError(mode) {
  if (mode === 'protect') {
    return new StudioError(503, 'VAULT_ENCRYPT_FAILED', '当前环境无法加密保存，未写入任何凭据');
  }
  return new StudioError(500, 'VAULT_DECRYPT_FAILED', '当前环境无法解密已保存的凭据');
}

/**
 * 调起 PowerShell DPAPI。inputBase64 只经 stdin 写入；stdout 只接受严格 base64 文本。
 * 超时（默认 10 秒）或输出超长时 kill 子进程；任何异常统一抛出通用错误，不携带原始 stderr/输入。
 */
function runDpapi(inputBase64, mode, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : PS_TIMEOUT_MS;
  const script = mode === 'protect' ? PROTECT_SCRIPT : UNPROTECT_SCRIPT;
  return new Promise((resolve, reject) => {
    let settled = false;
    let out = '';
    let timer = null;
    let child = null;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const abort = () => {
      if (settled) return;
      try {
        if (child && child.exitCode === null && !child.killed) child.kill();
      } catch {
        /* ignore */
      }
      finish(vaultError(mode));
    };

    try {
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      finish(vaultError(mode));
      return;
    }

    timer = setTimeout(abort, timeoutMs);

    child.on('error', () => finish(vaultError(mode)));
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      out += chunk.toString('utf8');
      if (out.length > MAX_OUTPUT_CHARS) abort();
    });
    // 子进程提前退出时写 stdin 可能 EPIPE；不记录内容，最终由 close 统一判定。
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      if (settled) return;
      const text = out.trim();
      const validBase64 = text.length > 0 && text.length <= MAX_OUTPUT_CHARS && text.length % 4 === 0 && BASE64_RE.test(text);
      if (code !== 0 || !validBase64) return finish(vaultError(mode));
      if (mode === 'protect' && (text.length < MIN_BLOB_CHARS || text.length > MAX_BLOB_CHARS)) return finish(vaultError(mode));
      finish(null, text);
    });

    try {
      child.stdin.end(inputBase64, 'ascii');
    } catch {
      abort();
    }
  });
}

/**
 * 加密明文为 DPAPI base64 密文（内部/单测用）。明文不落日志、不进 argv/env。
 * @param {string} plaintext 非空字符串，UTF-8 不超过 4096 字节
 * @returns {Promise<string>} base64 密文（≤8192 字符）
 */
export async function protectSecret(plaintext, options = {}) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    fail(400, 'VALIDATION_ERROR', '凭证内容必须是非空字符串');
  }
  const bytes = Buffer.byteLength(plaintext, 'utf8');
  if (bytes > MAX_SECRET_BYTES) fail(400, 'VALIDATION_ERROR', `凭证内容过长（最多 ${MAX_SECRET_BYTES} 字节）`);
  return runDpapi(Buffer.from(plaintext, 'utf8').toString('base64'), 'protect', options);
}

/**
 * 解密 DPAPI base64 密文（仅 Host 内部/单测用；绝不由 API 返回）。
 * @param {string} blob base64 密文
 * @returns {Promise<string>} UTF-8 明文
 */
export async function unprotectSecret(blob, options = {}) {
  if (typeof blob !== 'string' || blob.length === 0 || blob.length > MAX_BLOB_CHARS || blob.length % 4 !== 0 || !BASE64_RE.test(blob)) {
    fail(400, 'VALIDATION_ERROR', '密文格式不合法');
  }
  const plainB64 = await runDpapi(blob, 'unprotect', options);
  try {
    return Buffer.from(plainB64, 'base64').toString('utf8');
  } catch {
    throw vaultError('unprotect');
  }
}

// ---------------------------------------------------------------- 可用性探针（带缓存）

const PROBE_OK_TTL = 5 * 60 * 1000;
const PROBE_FAIL_TTL = 15 * 1000;
const probeCache = { value: false, at: 0, error: '' };

/**
 * 探测当前环境是否能完成 DPAPI Protect→Unprotect 往返（使用随机合成串，不涉真实凭据）。
 * 结果缓存：成功 5 分钟、失败 15 秒，不每个请求都起 PowerShell。永不抛错。
 * options: { force?:boolean, protect?:fn, unprotect?:fn }（自定义 protect/unprotect 仅单测注入，不污染缓存）
 */
export async function probeVaultAvailable(options = {}) {
  const custom = typeof options.protect === 'function' || typeof options.unprotect === 'function';
  const now = Date.now();
  if (!custom && !options.force && probeCache.at && now - probeCache.at < (probeCache.value ? PROBE_OK_TTL : PROBE_FAIL_TTL)) {
    return probeCache.value;
  }
  try {
    const canary = 'TEST-ONLY-probe-' + randomBytes(12).toString('hex');
    const blob = await (options.protect || protectSecret)(canary);
    const back = await (options.unprotect || unprotectSecret)(blob);
    const ok = back === canary;
    if (!custom) {
      probeCache.value = ok;
      probeCache.at = ok ? Date.now() : 0;
      probeCache.error = ok ? '' : 'ROUNDTRIP_MISMATCH';
    }
    return ok;
  } catch (e) {
    if (!custom) {
      probeCache.value = false;
      probeCache.at = Date.now();
      probeCache.error = (e && e.code) || 'VAULT_UNAVAILABLE';
    }
    return false;
  }
}

/** 记录最近一次实际加密结果，用于刷新探针缓存（不记录任何秘密）。 */
function noteVaultResult(ok, errorCode) {
  if (ok) {
    probeCache.value = true;
    probeCache.at = Date.now();
    probeCache.error = '';
  } else {
    probeCache.value = false;
    probeCache.at = Date.now();
    probeCache.error = errorCode || 'VAULT_ENCRYPT_FAILED';
  }
}

export function resetProbeCache() {
  probeCache.value = false;
  probeCache.at = 0;
  probeCache.error = '';
}

export function probeVaultLastError() {
  return probeCache.error;
}

// ---------------------------------------------------------------- 保险库文件读写（只看结构，不解密）

export function emptyVault() {
  return { schemaVersion: 1, alg: VAULT_ALG, entropy: VAULT_ENTROPY, entries: {} };
}

/**
 * 读取 secrets.vault.json。缺失 → 空库；损坏/算法不符/任一条目结构非法 → valid:false（保守整体视为不可读）。
 * 不解密 blob，也不把 blob 交给上层展示。
 */
export function readVault(config) {
  const { vault } = pathsFor(resolveConfig(config));
  const res = readJsonFile(vault);
  if (!res.exists) return { exists: false, valid: true, entries: {}, data: emptyVault() };
  const bad = { exists: true, valid: false, entries: {}, data: null };
  if (!res.ok || !isPlainObject(res.value)) return bad;
  const raw = res.value;
  if (raw.alg !== VAULT_ALG || !isPlainObject(raw.entries)) return bad;
  const entries = {};
  for (const key of Object.keys(raw.entries)) {
    const v = raw.entries[key];
    if (!isPlainObject(v) || typeof v.blob !== 'string' || v.blob.length < MIN_BLOB_CHARS || v.blob.length > MAX_BLOB_CHARS || v.blob.length % 4 !== 0 || !BASE64_RE.test(v.blob)) {
      return bad;
    }
    entries[key] = {
      blob: v.blob,
      updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '',
      kind: CREDENTIAL_KINDS.includes(v.kind) ? v.kind : 'password',
    };
  }
  return { exists: true, valid: true, entries, data: { schemaVersion: 1, alg: VAULT_ALG, entropy: VAULT_ENTROPY, entries } };
}

/** 给 /state 用的保险库快照：只含每条目的 kind/updatedAt，不含 blob。 */
export function readVaultSnapshot(config) {
  const v = readVault(config);
  if (!v.exists) return { entries: {}, warning: null };
  if (!v.valid) return { entries: {}, warning: 'unreadable' };
  const entries = {};
  for (const key of Object.keys(v.entries)) {
    entries[key] = { kind: v.entries[key].kind, updatedAt: v.entries[key].updatedAt };
  }
  return { entries, warning: null };
}

function writeVaultEntries(config, entries) {
  const { vault } = pathsFor(resolveConfig(config));
  writeJsonAtomic(vault, { schemaVersion: 1, alg: VAULT_ALG, entropy: VAULT_ENTROPY, entries }, { mode: 0o600, backup: true });
}

// ---------------------------------------------------------------- 账号输入校验

function validateAccountInput(body, { clear = false } = {}) {
  if (!isPlainObject(body)) fail(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  const allowed = clear ? ['platformId'] : ['platformId', 'accountLabel', 'credentialKind', 'secret', 'note', 'status'];
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) fail(400, 'UNKNOWN_FIELD', `请求体存在不支持的字段：${String(k).slice(0, 40)}`);
  }
  if (typeof body.platformId !== 'string') fail(400, 'VALIDATION_ERROR', 'platformId 必须是字符串');
  const platform = PLATFORMS.find((p) => p.id === body.platformId);
  if (!platform) fail(400, 'VALIDATION_ERROR', '不支持的平台');
  if (clear) return { platformId: platform.id, platform };

  const input = { platformId: platform.id, platform };

  if (body.accountLabel !== undefined) {
    if (typeof body.accountLabel !== 'string') fail(400, 'VALIDATION_ERROR', 'accountLabel 必须是字符串');
    const label = body.accountLabel.trim();
    if (label.length > LIMITS.accountLabel) fail(400, 'VALIDATION_ERROR', `accountLabel 超过最大长度 ${LIMITS.accountLabel}（仅保存掩码，不回传原文）`);
    if (label) input.accountLabel = label; // 空串/纯空白视为“留空保持不变”
  }
  if (body.credentialKind !== undefined) {
    if (typeof body.credentialKind !== 'string' || !CREDENTIAL_KINDS.includes(body.credentialKind)) {
      fail(400, 'VALIDATION_ERROR', 'credentialKind 只能为 password、token 或 session');
    }
    input.credentialKind = body.credentialKind;
  }
  if (body.secret !== undefined) {
    if (typeof body.secret !== 'string') fail(400, 'VALIDATION_ERROR', 'secret 必须是字符串');
    if (body.secret.length > 0) {
      const bytes = Buffer.byteLength(body.secret, 'utf8');
      if (bytes > MAX_SECRET_BYTES) fail(400, 'VALIDATION_ERROR', `凭证内容过长（最多 ${MAX_SECRET_BYTES} 字节）`);
      input.secret = body.secret; // 不做 trim：口令首尾空格可能有意义
    }
    // 空串表示不修改已存密文
  }
  if (body.note !== undefined) {
    if (typeof body.note !== 'string') fail(400, 'VALIDATION_ERROR', 'note 必须是字符串');
    if (body.note.length > LIMITS.accountNote) fail(400, 'VALIDATION_ERROR', `note 超过最大长度 ${LIMITS.accountNote}`);
    input.note = body.note;
  }
  if (body.status !== undefined) {
    if (body.status !== 'pending_verification' && body.status !== 'user_confirmed') {
      fail(400, 'VALIDATION_ERROR', 'status 只能为 pending_verification 或 user_confirmed');
    }
    input.status = body.status;
  }
  return input;
}

// ---------------------------------------------------------------- 保存账号

/**
 * 保存平台登录信息（POST /accounts/save 的业务核心）。
 *  - secret 非空：必须先 DPAPI 加密成功；先写 vault，再写 studio-data。任一步失败都不显示已保存。
 *  - secret 为空/未传：保留旧密文，只更新账号标识/类型/备注/状态。
 *  - accountLabel 原文只落 studio-data.json（非口令），API 只回 accountMasked。
 *  - 返回安全账号视图；任何路径都不回传 secret/accountLabel/blob。
 * deps.protectSecret 仅供单测注入加密失败/替身逻辑。
 */
export async function saveAccount(config, body, deps = {}) {
  const cfg = resolveConfig(config);
  const input = validateAccountInput(body);
  return serialize(cfg.dataRoot, async () => {
    const paths = pathsFor(cfg);
    const vault = readVault(cfg);
    const studio = readStudioData(cfg);
    const platform = input.platform;

    const accounts = studio.accounts.slice();
    const idx = accounts.findIndex((a) => a.platformId === input.platformId);
    const rec = idx >= 0
      ? { ...accounts[idx] }
      : { platformId: input.platformId, accountLabel: '', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '' };

    // 保险库损坏时，旧条目视为不可用；带新密文的保存会先备份损坏文件再重建干净保险库。
    const oldEntries = vault.valid ? { ...vault.entries } : {};
    const oldEntry = oldEntries[input.platformId];
    const hadCredential = !!(oldEntry && oldEntry.blob);
    const hadLabel = typeof rec.accountLabel === 'string' && rec.accountLabel.trim() !== '';
    const hasNewSecret = typeof input.secret === 'string' && input.secret.length > 0;
    const hasNewLabel = typeof input.accountLabel === 'string' && input.accountLabel.length > 0;

    if (!hadCredential && !hadLabel && !hasNewSecret && !hasNewLabel) {
      fail(400, 'VALIDATION_ERROR', '首次保存请至少填写登录账号或凭证内容');
    }

    const credentialKind = input.credentialKind
      || (CREDENTIAL_KINDS.includes(rec.credentialKind) ? rec.credentialKind : (oldEntry && CREDENTIAL_KINDS.includes(oldEntry.kind) ? oldEntry.kind : 'password'));

    const usingRealProtector = typeof deps.protectSecret !== 'function'; // 注入的测试替身不参与真实探针缓存
    let newBlob = '';
    if (hasNewSecret) {
      const protector = usingRealProtector ? protectSecret : deps.protectSecret;
      try {
        newBlob = await protector(input.secret);
      } catch (e) {
        const code = e && e.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'VAULT_ENCRYPT_FAILED';
        if (code === 'VALIDATION_ERROR') fail(400, 'VALIDATION_ERROR', (e && e.message) || '凭证内容不合法');
        if (usingRealProtector) noteVaultResult(false, 'VAULT_ENCRYPT_FAILED');
        fail(503, 'VAULT_ENCRYPT_FAILED', '当前环境无法加密保存，未写入任何凭据');
      }
      if (typeof newBlob !== 'string' || newBlob.length < MIN_BLOB_CHARS || newBlob.length > MAX_BLOB_CHARS || newBlob.length % 4 !== 0 || !BASE64_RE.test(newBlob)) {
        if (usingRealProtector) noteVaultResult(false, 'VAULT_ENCRYPT_FAILED');
        fail(503, 'VAULT_ENCRYPT_FAILED', '当前环境无法加密保存，未写入任何凭据');
      }
    }

    // 加密是异步子进程调用：await 期间同步的 saveModelSettings 可能已写入新的 studio-data。
    // 时间戳取 await 完成之后的新时间，保证本次账号写入不早于并发完成的模型设置。
    const now = nowIso();
    const finalHasCredential = hasNewSecret || hadCredential;

    // 登录状态：保存新密文后自动 pending_verification（显式 user_confirmed 除外）；无密文的元数据更新不改变已确认状态。
    let finalStatus;
    if (input.status !== undefined) {
      if (!finalHasCredential) fail(400, 'VALIDATION_ERROR', '尚未保存任何凭据，不能设置该登录状态');
      finalStatus = input.status;
    } else if (hasNewSecret) {
      finalStatus = 'pending_verification';
    } else if (finalHasCredential) {
      finalStatus = rec.status === 'user_confirmed' ? 'user_confirmed' : 'pending_verification';
    } else {
      finalStatus = 'unconfigured';
    }

    const newLabel = hasNewLabel ? input.accountLabel : (typeof rec.accountLabel === 'string' ? rec.accountLabel : '');
    const newRec = {
      platformId: input.platformId,
      accountLabel: newLabel,
      accountMasked: maskAccount(newLabel),
      credentialKind,
      status: finalStatus,
      note: input.note !== undefined ? input.note : (typeof rec.note === 'string' ? rec.note : ''),
      updatedAt: now,
    };
    // 组装写盘对象前重新读取最新 studio-data：await protectSecret 期间可能已并发保存了模型设置，
    // 不能用在 await 之前读到的旧快照覆盖回去；这里只把本次账号更新合并进最新快照。
    const latestStudio = readStudioData(cfg);
    const nextAccounts = latestStudio.accounts.slice();
    const latestIdx = nextAccounts.findIndex((a) => a.platformId === input.platformId);
    if (latestIdx >= 0) nextAccounts[latestIdx] = newRec;
    else nextAccounts.push(newRec);
    // settings 与 modelSettings 均取最新快照；模型分配不因保存账号而被重置。
    const nextStudio = {
      schemaVersion: 1,
      updatedAt: now,
      settings: latestStudio.settings,
      accounts: nextAccounts,
      ...(latestStudio.modelSettings ? { modelSettings: latestStudio.modelSettings } : {}),
    };

    let newEntries = oldEntries;
    if (hasNewSecret) {
      newEntries = { ...oldEntries, [input.platformId]: { blob: newBlob, updatedAt: now, kind: credentialKind } };
      try {
        writeVaultEntries(cfg, newEntries);
      } catch {
        fail(500, 'VAULT_WRITE_FAILED', '写入凭据库失败，未保存登录信息');
      }
    }

    try {
      writeJsonAtomic(paths.studioData, nextStudio, { mode: 0o600, backup: true });
    } catch {
      // studio-data 写入失败时尽量回滚本次刚写入的 vault（仅当原保险库可读或缺失时）。
      if (hasNewSecret && (!vault.exists || vault.valid)) {
        try {
          if (!vault.exists) {
            if (fs.existsSync(paths.vault)) fs.unlinkSync(paths.vault);
          } else {
            writeVaultEntries(cfg, oldEntries);
          }
        } catch {
          /* 回滚失败：下次读取仍以 vault 为准计算 hasCredential */
        }
        fail(500, 'WRITE_FAILED', '保存账号信息失败，请检查数据目录权限');
      }
      if (hasNewSecret && usingRealProtector) noteVaultResult(true);
      fail(500, 'WRITE_FAILED', '保存账号信息失败，请检查数据目录权限');
    }
    if (hasNewSecret && usingRealProtector) noteVaultResult(true);

    const entryForView = finalHasCredential ? (hasNewSecret ? newEntries[input.platformId] : oldEntry) : null;
    return accountSafeView(platform, newRec, entryForView);
  });
}

// ---------------------------------------------------------------- 清除账号

/**
 * 清除平台登录信息（POST /accounts/clear 的业务核心）。
 * 删除 vault 条目（没有则 no-op；损坏的 vault 会被备份为 .bak 后重建为空库）与账号元数据；幂等。
 * 返回 unconfigured 的安全账号视图。
 */
export async function clearAccount(config, body, deps = {}) {
  const cfg = resolveConfig(config);
  const input = validateAccountInput(body, { clear: true });
  return serialize(cfg.dataRoot, async () => {
    const paths = pathsFor(cfg);
    const platform = input.platform;
    const vault = readVault(cfg);
    const studio = readStudioData(cfg);

    if (vault.exists && (!vault.valid || vault.entries[input.platformId])) {
      const entries = vault.valid ? { ...vault.entries } : {};
      delete entries[input.platformId];
      try {
        writeVaultEntries(cfg, entries);
      } catch {
        fail(500, 'VAULT_WRITE_FAILED', '清除凭据失败，请稍后重试');
      }
    }

    const hadRec = studio.accounts.some((a) => a.platformId === input.platformId);
    if (hadRec) {
      const now = nowIso();
      const remaining = studio.accounts.filter((a) => a.platformId !== input.platformId);
      try {
        writeJsonAtomic(paths.studioData, {
          schemaVersion: 1,
          updatedAt: now,
          settings: studio.settings,
          accounts: remaining,
          ...(studio.modelSettings ? { modelSettings: studio.modelSettings } : {}),
        }, { mode: 0o600, backup: true });
      } catch {
        fail(500, 'WRITE_FAILED', '清除账号信息失败，请检查数据目录权限');
      }
    }
    // studio-data 文件存在但无该平台条目（或已损坏）时：无需改写；hasCredential 以 vault 为准。
    if (fs.existsSync(paths.studioData)) {
      // 保持与 readStudioData 一致的诊断（不记录文件内容）。
      const check = readJsonFile(paths.studioData);
      if (!check.ok) logDiagnostic('STUDIO_DATA_UNREADABLE');
    }

    return accountSafeView(platform, null, null);
  });
}
