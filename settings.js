import { CONFIG } from './config.js';
import { SPEECH_LANGS } from './lib/constants.js';
import { STT_PROVIDERS, DEFAULT_STT, getSttProvider, normalizeStt, validateStt } from './lib/stt.js';
import { getProState, activateLicense, deactivateLicense, planLabel } from './lib/license.js';
import { getAllCaptures, clearAllData } from './lib/db.js';

const $ = (id) => document.getElementById(id);

const els = {
  speechLang: $('speechLang'),
  sttProvider: $('sttProvider'),
  sttCloudFields: $('sttCloudFields'),
  sttApiKey: $('sttApiKey'),
  sttBaseUrlRow: $('sttBaseUrlRow'),
  sttBaseUrl: $('sttBaseUrl'),
  sttModel: $('sttModel'),
  sttHint: $('sttHint'),
  saveSttBtn: $('saveSttBtn'),
  sttKeyLink: $('sttKeyLink'),
  sttStatus: $('sttStatus'),
  betaBanner: $('betaBanner'),
  planBadge: $('planBadge'),
  planDetail: $('planDetail'),
  licenseInput: $('licenseInput'),
  activateBtn: $('activateBtn'),
  licenseStatus: $('licenseStatus'),
  buyLink: $('buyLink'),
  removeLicenseBtn: $('removeLicenseBtn'),
  shortcutBtn: $('shortcutBtn'),
  shortcutStatus: $('shortcutStatus'),
  dataCount: $('dataCount'),
  clearDataBtn: $('clearDataBtn'),
  dataStatus: $('dataStatus'),
  versionLine: $('versionLine'),
};

function setStatus(el, text, kind = 'ok') {
  el.textContent = text;
  el.className = `status-line${kind === 'error' ? ' error' : kind === 'muted' ? ' muted' : ''}`;
}

function formatDate(ms) {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch (_) {
    return '';
  }
}

async function refreshLicenseUI() {
  const state = await getProState();
  els.betaBanner.hidden = !CONFIG.BETA_ALL_FREE;

  if (state.pro) {
    els.planBadge.className = 'badge pro';
    els.planBadge.textContent = state.beta ? '内测全功能' : state.label || planLabel(state.payload);
    const bits = [];
    if (state.beta) {
      bits.push('BETA_ALL_FREE = true，全部 Pro 功能已解锁');
    } else if (state.payload) {
      if (state.payload.sub) bits.push(`授权给：${state.payload.sub}`);
      if (state.payload.exp) bits.push(`有效期至 ${formatDate(state.payload.exp)}`);
      else bits.push('永久有效');
    }
    els.planDetail.textContent = bits.join(' · ');
  } else {
    els.planBadge.className = 'badge free';
    els.planBadge.textContent = '免费版';
    els.planDetail.textContent = state.reason ? `${state.reason} · 每张图最多 ${CONFIG.FREE_MAX_REGIONS} 个区域批注` : `每张图最多 ${CONFIG.FREE_MAX_REGIONS} 个区域批注`;
  }

  let hasKey = false;
  try {
    const { licenseKey } = await chrome.storage.local.get({ licenseKey: '' });
    hasKey = Boolean(licenseKey);
  } catch (_) {}
  els.removeLicenseBtn.hidden = !hasKey;

  if (CONFIG.PURCHASE_URL) {
    els.buyLink.href = CONFIG.PURCHASE_URL;
    els.buyLink.hidden = false;
  } else {
    els.buyLink.hidden = true;
  }
}

async function refreshDataCount() {
  try {
    const all = await getAllCaptures();
    const count = Array.isArray(all) ? all.length : 0;
    els.dataCount.textContent = count ? `${count} 张（超出 40 张后自动清理最早的）` : '暂无';
  } catch (_) {
    els.dataCount.textContent = '读取失败';
  }
}

function syncSttFields({ resetPreset = false } = {}) {
  const provider = getSttProvider(els.sttProvider.value);
  const isCloud = provider.value !== 'browser';
  els.sttCloudFields.hidden = !isCloud;
  els.sttKeyLink.hidden = !provider.keyUrl;
  if (provider.keyUrl) els.sttKeyLink.href = provider.keyUrl;

  if (provider.value === 'siliconflow') {
    els.sttBaseUrlRow.hidden = true;
    if (resetPreset || !els.sttBaseUrl.value.trim()) els.sttBaseUrl.value = provider.baseUrl;
    if (resetPreset || !els.sttModel.value.trim()) els.sttModel.value = provider.model;
    els.sttHint.textContent = `接口：${provider.baseUrl}/audio/transcriptions。SenseVoice 自动识别中英文，国内可直连；也可以改成硅基流动的其他语音模型。`;
  } else if (provider.value === 'custom') {
    els.sttBaseUrlRow.hidden = false;
    if (resetPreset) {
      els.sttBaseUrl.value = '';
      els.sttModel.value = '';
    }
    els.sttHint.textContent = '填写兼容 OpenAI /audio/transcriptions 的接口地址与模型名（例如本地 Whisper 服务）。接口需要允许浏览器跨域访问（CORS），否则会连接失败。';
  } else {
    els.sttHint.textContent = '';
  }
}

async function initSpeechSettings() {
  for (const lang of SPEECH_LANGS) {
    const opt = document.createElement('option');
    opt.value = lang.value;
    opt.textContent = lang.label;
    els.speechLang.appendChild(opt);
  }
  for (const provider of STT_PROVIDERS) {
    const opt = document.createElement('option');
    opt.value = provider.value;
    opt.textContent = provider.label;
    els.sttProvider.appendChild(opt);
  }

  let stored = DEFAULT_STT;
  try {
    const data = await chrome.storage.local.get({ speechLang: CONFIG.SPEECH_LANG, sttConfig: DEFAULT_STT });
    els.speechLang.value = data.speechLang || CONFIG.SPEECH_LANG;
    stored = normalizeStt(data.sttConfig || DEFAULT_STT);
  } catch (_) {
    els.speechLang.value = CONFIG.SPEECH_LANG;
    stored = normalizeStt(DEFAULT_STT);
  }
  const provider = getSttProvider(stored.provider);
  els.sttProvider.value = stored.provider;
  els.sttApiKey.value = stored.apiKey || '';
  els.sttBaseUrl.value = stored.baseUrl || provider.baseUrl || '';
  els.sttModel.value = stored.model || provider.model || '';
  syncSttFields();

  els.sttProvider.addEventListener('change', () => {
    syncSttFields({ resetPreset: true });
    setStatus(els.sttStatus, '', 'muted');
  });

  els.saveSttBtn.addEventListener('click', async () => {
    const raw = {
      provider: els.sttProvider.value,
      apiKey: els.sttApiKey.value,
      baseUrl: els.sttBaseUrl.value,
      model: els.sttModel.value,
    };
    const cfg = normalizeStt(raw);
    const valid = validateStt(cfg);
    if (!valid.ok) {
      setStatus(els.sttStatus, valid.message, 'error');
      return;
    }
    const speechLang = els.speechLang.value || CONFIG.SPEECH_LANG;
    els.saveSttBtn.disabled = true;
    try {
      await chrome.storage.local.set({ speechLang, sttConfig: cfg });
      if (cfg.provider === 'browser') {
        setStatus(els.sttStatus, '已保存。当前使用 Chrome 内置识别；如果仍提示“需要联网 / 不可用”，请切换为硅基流动并填写 API Key。', 'muted');
      } else {
        setStatus(els.sttStatus, '已保存，回到编辑器重新开始语音即可使用云端转写。');
      }
    } catch (_) {
      setStatus(els.sttStatus, '保存失败，请重试', 'error');
    } finally {
      els.saveSttBtn.disabled = false;
    }
  });
}

function initLicense() {
  initSpeechSettings();
  refreshLicenseUI();

  els.activateBtn.addEventListener('click', async () => {
    const key = els.licenseInput.value.trim();
    if (!key) {
      setStatus(els.licenseStatus, '请先粘贴激活码', 'error');
      return;
    }
    els.activateBtn.disabled = true;
    try {
      const res = await activateLicense(key);
      if (!res.valid) {
        setStatus(els.licenseStatus, res.reason || '激活码无效', 'error');
        return;
      }
      const payload = res.payload || {};
      const until = payload.exp ? `，有效期至 ${formatDate(payload.exp)}` : '，永久有效';
      setStatus(
        els.licenseStatus,
        CONFIG.BETA_ALL_FREE
          ? `验证通过（${planLabel(payload)}${until}）。内测期间无需激活也全部可用。`
          : `激活成功：${planLabel(payload)}${until}`,
      );
      els.licenseInput.value = '';
      await refreshLicenseUI();
    } catch (err) {
      setStatus(els.licenseStatus, '激活失败，请稍后重试', 'error');
    } finally {
      els.activateBtn.disabled = false;
    }
  });

  els.licenseInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      els.activateBtn.click();
    }
  });

  els.removeLicenseBtn.addEventListener('click', async () => {
    try {
      await deactivateLicense();
      els.licenseStatus.textContent = '';
      setStatus(els.licenseStatus, CONFIG.BETA_ALL_FREE ? '已移除本机激活码（内测期间功能仍全部开放）' : '已移除本机授权', 'muted');
      await refreshLicenseUI();
    } catch (_) {
      setStatus(els.licenseStatus, '移除失败，请重试', 'error');
    }
  });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.licenseKey) refreshLicenseUI();
    });
  } catch (_) {}
}

function initShortcut() {
  els.shortcutBtn.addEventListener('click', async () => {
    try {
      await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    } catch (_) {
      setStatus(els.shortcutStatus, '请手动在地址栏打开 chrome://extensions/shortcuts 修改快捷键', 'error');
      try {
        await navigator.clipboard.writeText('chrome://extensions/shortcuts');
      } catch (_) {}
    }
  });
}

function initData() {
  refreshDataCount();
  els.clearDataBtn.addEventListener('click', async () => {
    const ok = window.confirm('确定清除本机保存的全部截图、批注草稿与语音片段吗？此操作不可撤销，已下载的素材包不受影响。');
    if (!ok) return;
    els.clearDataBtn.disabled = true;
    try {
      await clearAllData();
      await refreshDataCount();
      setStatus(els.dataStatus, '已清除本机截图与草稿');
    } catch (_) {
      setStatus(els.dataStatus, '清除失败，请重试', 'error');
    } finally {
      els.clearDataBtn.disabled = false;
    }
  });
}

els.versionLine.textContent = `EditForAI ${CONFIG.VERSION} · 本地优先 · 无需账号`;
initLicense();
initShortcut();
initData();
