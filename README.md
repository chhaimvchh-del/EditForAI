# EditForAI — 截图即需求

[![DSH plugin](https://img.shields.io/badge/dsh-plugin-4f46e5)](package.json)

EditForAI（早期版本名为 SnapSpec）最初是一个 Chrome 扩展：在网页截图上圈出要修改的区域，圈选、箭头、文字和语音说明会被整理成带编号的 AI 提示词与 `spec.json`。本仓库同时提供一个 **DSH（DeepSeek Harness）插件**，让 DSH 能直接读取这些导出的规格文件并还原完整提示词。

![EditForAI icon](icon.png)

## DSH 插件

启用后，DSH 会新增一个模型可调用的工具：

### `editforai_spec_to_prompt`

读取由 EditForAI Chrome 扩展导出的 `spec.json`，在本地重建并返回一份可直接交给编码智能体的 Markdown 修改提示词。

- 支持 `editforai/v1`（单张截图）与 `editforai/v2`（多张截图）。
- 输入：`path`（`spec.json` 路径，可相对当前会话工作目录）+ 可选 `include_element`（是否包含元素级信息，默认 `true`）。
- 返回：完整提示词、截图数量、编号条目数量，以及降级处理时的警告。
- 纯本机处理：不联网、不读取其他文件、不保存数据、不额外调用模型。

#### 安装

GitHub 仓库：`https://github.com/chhaimvchh-del/EditForAI`

```sh
dsh plugin --profile web add github:chhaimvchh-del/EditForAI
```

DSH Desktop 用户请在 **Plugins → Add plugin** 中填入该仓库地址安装，然后启用（Desktop 的 profile 由应用管理，不建议用上面的 CLI 命令代替）。

需要 DSH `^0.4.0-rc.2`。

#### 使用

1. 在 Chrome 中打开 EditForAI 扩展，对网页截图并添加区域/图形/文字/语音批注。
2. 从编辑器导出 **AI 素材包（.zip）**，解压得到 `spec.json`（以及标注图与 `prompt.md`）。
3. 在 DSH 会话里提供 `spec.json` 路径，例如：

   > 读取 `exports/checkout/spec.json`，调用 `editforai_spec_to_prompt` 生成修改提示词，然后开始实现。

工具会返回完整的编号修改清单，可直接继续用于当前任务；若素材包中同时有标注图，可一并作为视觉参考。

#### 边界

- 这个 DSH 插件不是 Chrome 扩展的替代品：它**不负责截图、画标注或语音识别**，也不在 DSH 内嵌完整编辑器。
- 它只处理 SnapSpec/EditForAI 导出的 `spec.json`。其他 JSON 或手写说明不会被当作有效规格。
- 还原提示词复用 Chrome 扩展的 `lib/prompt.js`，因此单图/多图的格式、编号和坐标描述与扩展导出一致。

## Chrome 扩展

本仓库根目录同时包含完整的 Manifest V3 扩展源码（`manifest.json`、`background.js`、`content/`、`editor/` 等）。

在 Chrome 打开 `chrome://extensions/`，开启开发者模式，点击 **加载已解压的扩展程序** 并选择本仓库目录即可试用。它可以：

- 截图 / 框选区域 / 元素级捕获；
- 区域、圆圈、箭头、线条、矩形、画笔、高亮、文字、打码等批注；
- 语音批注与可选的云端转写（Chrome 内置识别或用户自备硅基流动 API Key）；
- 导出带清单的标注图、Markdown 提示词和机器可读的 `spec.json`。

Chrome 扩展目前尚未上架 Chrome Web Store。扩展默认把截图、批注和草稿保存在本机浏览器；只有用户主动启用云端语音转写时，录音才会发送给用户配置的服务商。

## 开发与测试

```sh
npm test
```

测试覆盖 `editforai/v1` 和 `editforai/v2` 的往返一致性：先由扩展原生 `buildSpec` / `buildWorkSpec` 生成规格，再由插件还原，并与原生 `buildPrompt` / `buildWorkPrompt` 逐字比较。

## License

MIT
