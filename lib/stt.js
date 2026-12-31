/**
 * 语音转写（STT）：默认使用 Chrome 内置 SpeechRecognition；
 * 当内置服务不可用时，可切换到用户自己的 OpenAI 兼容转写接口（推荐硅基流动，国内可直连）。
 * 所有配置（含 API Key）只保存在本机 chrome.storage.local。
 */

export const STT_PROVIDERS = [
  {
    value: 'browser',
    label: '浏览器内置语音识别（默认）',
    needsKey: false,
    custom: false,
  },
  {
    value: 'siliconflow',
    label: '硅基流动 SiliconFlow（国内直连，推荐）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    needsKey: true,
    custom: false,
  },
  {
    value: 'custom',
    label: '自定义 OpenAI 兼容接口',
    baseUrl: '',
    model: '',
    needsKey: false,
    custom: true,
  },
];

export const DEFAULT_STT = {
  provider: 'browser',
  apiKey: '',
  baseUrl: '',
  model: '',
};

export function getSttProvider(value) {
  return STT_PROVIDERS.find((p) => p.value === value) || STT_PROVIDERS[0];
}

export function normalizeStt(raw = {}) {
  const preset = getSttProvider(raw && raw.provider);
  const provider = preset.value;
  if (provider === 'browser') {
    return { provider, apiKey: String(raw.apiKey || '').trim(), baseUrl: '', model: '' };
  }
  const baseUrl = String(raw.baseUrl || preset.baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  const model = String(raw.model || preset.model || '').trim();
  return {
    provider,
    apiKey: String(raw.apiKey || '').trim(),
    baseUrl,
    model,
  };
}

/** 校验配置，返回 { ok, message }。 */
export function validateStt(raw = {}) {
  const stt = normalizeStt(raw);
  if (stt.provider === 'browser') return { ok: true, message: '' };
  if (stt.provider === 'siliconflow' && !stt.apiKey) {
    return { ok: false, message: '请填写硅基流动 API Key' };
  }
  if (!stt.baseUrl) {
    return { ok: false, message: '请填写转写接口地址（Base URL）' };
  }
  let url;
  try {
    url = new URL(stt.baseUrl);
  } catch (_) {
    return { ok: false, message: '接口地址格式不正确，例如 https://api.siliconflow.cn/v1' };
  }
  if (!/^https?:$/.test(url.protocol)) {
    return { ok: false, message: '接口地址只支持 http:// 或 https://' };
  }
  if (!stt.model) {
    return { ok: false, message: '请填写语音转写模型名' };
  }
  return { ok: true, message: '' };
}

export function sttEndpoint(raw = {}) {
  const stt = normalizeStt(raw);
  const base = stt.baseUrl.replace(/\/+$/, '');
  if (/\/audio\/transcriptions$/i.test(base)) return base;
  return `${base}/audio/transcriptions`;
}

function sttError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseErrorDetail(data, fallbackText) {
  if (data && typeof data === 'object') {
    const msg =
      (data.error && typeof data.error === 'object' && data.error.message) ||
      (typeof data.error === 'string' && data.error) ||
      data.message ||
      data.detail ||
      '';
    if (msg) return String(msg).replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  return String(fallbackText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function httpError(status, data, bodyText, stt) {
  if (status === 401 || status === 403) {
    return sttError('auth', 'API Key 无效或无权限，请到设置页检查');
  }
  if (status === 402 || status === 429) {
    return sttError('quota', '转写服务额度不足或请求太频繁，请稍后重试');
  }
  if (status === 404) {
    return sttError('endpoint', '转写接口地址或模型名不正确，请到设置页检查');
  }
  if (status === 413) {
    return sttError('limit', '录音文件过大，请缩短单段语音');
  }
  if (status >= 500) {
    return sttError('server', `转写服务暂时不可用（HTTP ${status}），请稍后重试`);
  }
  const detail = parseErrorDetail(data, bodyText);
  const suffix = detail ? `：${detail}` : '';
  if (stt && stt.provider === 'siliconflow' && /model/i.test(detail)) {
    return sttError('endpoint', `当前模型不可用，请到设置页检查模型名${suffix}`);
  }
  return sttError('bad-request', `转写请求失败（HTTP ${status}）${suffix}`);
}

/**
 * 调用 OpenAI 兼容的 /audio/transcriptions 接口。
 * @returns {Promise<string>} 转写文本
 */
export async function transcribeAudio({
  blob,
  filename = 'voice.webm',
  stt,
  fetchImpl,
  timeoutMs = 60000,
}) {
  const cfg = normalizeStt(stt);
  const valid = validateStt(cfg);
  if (!valid.ok) throw sttError('config', valid.message);
  if (!blob || typeof blob.size === 'number' && blob.size < 300) {
    throw sttError('empty', '没有录到有效声音，请检查麦克风');
  }
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw sttError('network', '当前环境不支持网络请求');

  const form = new FormData();
  form.append('file', blob, filename);
  form.append('model', cfg.model);
  const headers = {};
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await doFetch(sttEndpoint(cfg), {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw sttError('timeout', '语音转写超时，请重试');
    }
    throw sttError('network', '无法连接转写服务，请检查网络（接口需支持浏览器跨域访问）');
  } finally {
    clearTimeout(timer);
  }

  let bodyText = '';
  let data = null;
  try {
    bodyText = await res.text();
    data = bodyText ? JSON.parse(bodyText) : null;
  } catch (_) {}

  if (!res.ok) throw httpError(res.status, data, bodyText, cfg);

  const text = String(
    (data && (data.text ?? data.transcript ?? data.result)) || '',
  ).trim();
  if (!text) throw sttError('empty', '没有识别到语音内容，请靠近麦克风重试');
  return text;
}

/** 把单声道 Float32 PCM 编码成 16-bit WAV Blob（供云端转写上传，WAV 兼容性最好）。 */
export function encodeWavPcm16(samples, sampleRate = 16000) {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * 把 MediaRecorder 录下的 webm/mp4 转成 16kHz 单声道 WAV。
 * 浏览器不支持解码时返回 null（调用方可退回上传原始录音）。
 */
export async function convertBlobToWav(blob, targetRate = 16000) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!AC || !OAC) return null;
  const arrayBuffer = await blob.arrayBuffer();
  const ctx = new AC();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    try {
      await ctx.close();
    } catch (_) {}
  }
  if (!decoded || !decoded.duration) return null;
  const length = Math.max(1, Math.ceil(decoded.duration * targetRate));
  const offline = new OAC(1, length, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return encodeWavPcm16(rendered.getChannelData(0), targetRate);
}
