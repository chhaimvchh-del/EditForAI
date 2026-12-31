import { CONFIG } from '../config.js';

/**
 * 离线激活码：SS1.<base64url(payload)>.<base64url(ed25519 签名)>
 * - 扩展内置公钥，只做本地验签，不联网、不需要授权服务器。
 * - 私钥由 tools/license.mjs 保存在本地，用于付款后签发激活码。
 */

function bytesToB64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlToBytes(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function publicJwkOf(jwk) {
  const { kty, crv, x } = jwk;
  return { kty, crv, x };
}

/** 签发激活码（仅用于测试与 tools/license.mjs，扩展运行时不会持有私钥）。 */
export async function signLicenseKey(payload, privateJwk, prefix = 'SS1') {
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    'jwk',
    { ...publicJwkOf(privateJwk), d: privateJwk.d },
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key, payloadBytes);
  return `${prefix}.${bytesToB64url(payloadBytes)}.${bytesToB64url(new Uint8Array(sig))}`;
}

/** 校验激活码。返回 { valid, payload?, reason? }。 */
export async function verifyLicenseKey(key, publicJwk = CONFIG.LICENSE_PUBLIC_JWK) {
  const raw = String(key || '').trim();
  if (!raw) return { valid: false, reason: '请输入激活码' };
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'SS1') {
    return { valid: false, reason: '激活码格式不正确' };
  }
  let payloadBytes;
  let sigBytes;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) {
      return { valid: false, reason: '激活码格式不正确' };
    }
    payloadBytes = b64urlToBytes(parts[1]);
    sigBytes = b64urlToBytes(parts[2]);
  } catch (_) {
    return { valid: false, reason: '激活码格式不正确' };
  }
  try {
    const keyObj = await crypto.subtle.importKey(
      'jwk',
      publicJwkOf(publicJwk),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify({ name: 'Ed25519' }, keyObj, sigBytes, payloadBytes);
    if (!ok) return { valid: false, reason: '激活码无效（签名校验失败）' };

    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(payloadBytes));
    } catch (_) {
      return { valid: false, reason: '激活码内容损坏' };
    }
    if (!payload || payload.v !== 1) return { valid: false, reason: '激活码版本不受支持' };
    if (!payload.plan) return { valid: false, reason: '激活码缺少授权类型' };
    if (payload.exp !== null && payload.exp !== undefined) {
      if (typeof payload.exp !== 'number' || Date.now() > payload.exp) {
        return { valid: false, reason: '激活码已过期', payload };
      }
    }
    return { valid: true, payload };
  } catch (err) {
    return { valid: false, reason: '无法验证激活码，请确认浏览器版本' };
  }
}

export function planLabel(payload) {
  if (!payload) return '';
  if (payload.plan === 'lifetime') return 'Pro 永久授权';
  if (payload.plan === 'pro') return 'Pro 订阅';
  if (payload.plan === 'trial') return 'Pro 试用';
  return 'Pro';
}

/** 读取当前授权状态（扩展环境；Node 单测请直接调用 verifyLicenseKey）。 */
export async function getProState() {
  if (CONFIG.BETA_ALL_FREE) {
    return { pro: true, beta: true, plan: 'beta', label: '内测全功能' };
  }
  try {
    const { licenseKey = '' } = await chrome.storage.local.get({ licenseKey: '' });
    if (!licenseKey) return { pro: false, reason: '免费版', label: '免费版' };
    const res = await verifyLicenseKey(licenseKey, CONFIG.LICENSE_PUBLIC_JWK);
    if (!res.valid) return { pro: false, reason: res.reason, label: '免费版' };
    return {
      pro: true,
      beta: false,
      plan: res.payload.plan,
      label: planLabel(res.payload),
      payload: res.payload,
    };
  } catch (err) {
    return { pro: false, reason: '读取授权失败', label: '免费版' };
  }
}

export async function activateLicense(key) {
  const res = await verifyLicenseKey(key, CONFIG.LICENSE_PUBLIC_JWK);
  if (!res.valid) return res;
  await chrome.storage.local.set({ licenseKey: String(key).trim() });
  return res;
}

export async function deactivateLicense() {
  await chrome.storage.local.remove('licenseKey');
}
