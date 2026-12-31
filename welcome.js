import { CONFIG } from './config.js';

const note = document.getElementById('betaNote');
if (CONFIG.BETA_ALL_FREE) {
  note.textContent = '当前为内测版：语音批注、不限区域、元素上下文与 AI 素材包全部免费开放。';
} else {
  note.textContent = '免费版每张图可添加 3 个区域批注；语音、AI 素材包等为 Pro 功能。';
}

document.getElementById('openSettings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});
