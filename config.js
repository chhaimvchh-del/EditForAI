/**
 * EditForAI 运行配置。
 * 发布到 Chrome 应用商店前，请重点检查 BETA_ALL_FREE、PURCHASE_URL。
 */
export const CONFIG = {
  APP_NAME: 'EditForAI',
  TAGLINE: '截图即需求',
  VERSION: '0.2.3',

  /**
   * 内测开关：true 时所有 Pro 功能免费开放（方便自用与内测）。
   * 正式上架收费前改为 false，并在设置页验证激活码流程。
   */
  BETA_ALL_FREE: true,

  /** 付费版购买 / 了解链接（Lemon Squeezy / Gumroad / ExtensionPay 的支付页）。 */
  PURCHASE_URL: '',

  /** 价格文案（展示在升级弹窗与设置页；实际收款以支付页为准）。 */
  PRICE_TEXT: 'Pro：¥29 / 月 · ¥199 / 年 · ¥399 永久（早鸟价）',

  /** 免费版每个截图最多可创建的区域批注数。 */
  FREE_MAX_REGIONS: 3,

  /** 语音识别默认语言。 */
  SPEECH_LANG: 'zh-CN',

  /** 离线激活码验签公钥（私钥只保存在 tools/license-private.jwk.json，切勿上传）。 */
  LICENSE_PUBLIC_JWK: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: 'v3GYF038RG4Hd3JGngeikAKIggXxKm3TqdiGfo4J014',
  },
};
