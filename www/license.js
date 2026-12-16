/* ============================================================
 * PassVault 一机一码激活（license.js）
 *
 * 离线授权方案：
 *   - 设备码：设备唯一标识 → SHA-256 → 取前 10 字节 → Crockford Base32（16 位，XXXX-XXXX-XXXX-XXXX）
 *   - 激活码：开发者用自己电脑上的 ECDSA P-256 私钥对
 *             "passvault.activate.v1:<设备码>" 签名，再把 64 字节签名编码成 Base32（103 位）
 *   - App 里只内置公钥，只能「验证」，无法生成新的激活码
 *   - 激活状态存本地非敏感设置（passvault.settings 的 license 字段），与设备码绑定
 *
 * 生成激活码的工具在仓库 tools/make-license.js，私钥 tools/license-private-key.pem
 * 只保存在开发者本机（已 gitignore，不进仓库）。
 * ============================================================ */
(function (global) {
  'use strict';

  // Crockford Base32：去掉了 I / L / O / U，避免人工抄写混淆
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const DEVICE_PREFIX = 'passvault.device.v1:';
  const ACTIVATE_PREFIX = 'passvault.activate.v1:';

  // 公钥（与 tools/license-private-key.pem 配对，只用于验签）
  const PUBLIC_KEY_JWK = {
    kty: 'EC',
    crv: 'P-256',
    x: 'wGL3YUSigCcjdMS40NkY1-ji-1SEJtzN34QDR4Grv-0',
    y: 'vcJUo_0bApUxQGDhk2a38w7YAIxqUboAHT2ixglT1sU',
    ext: true
  };

  const encoder = new TextEncoder();

  function toB32(bytes) {
    let out = '';
    let bits = 0;
    let value = 0;
    for (let i = 0; i < bytes.length; i++) {
      value = (value << 8) | bytes[i];
      bits += 8;
      while (bits >= 5) {
        out += B32[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
  }

  function fromB32(str) {
    const out = [];
    let bits = 0;
    let value = 0;
    for (let i = 0; i < str.length; i++) {
      const idx = B32.indexOf(str[i]);
      if (idx < 0) return null;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    // 剩下的填充位必须是 0
    if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
    return new Uint8Array(out);
  }

  /** 归一化用户输入：大写、去分隔符、O→0、I/L→1 */
  function normalize(input) {
    if (input === null || input === undefined) return '';
    let s = String(input).toUpperCase().replace(/[^0-9A-Z]/g, '');
    s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
    return s;
  }

  /** 每 n 个字符插一个 '-' 方便阅读 */
  function group(str, n) {
    const parts = [];
    for (let i = 0; i < str.length; i += n) parts.push(str.slice(i, i + n));
    return parts.join('-');
  }

  async function sha256(text) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  }

  /** 由设备唯一标识派生设备码（16 位 Base32，格式 XXXX-XXXX-XXXX-XXXX） */
  async function deviceCodeFromId(id) {
    const digest = await sha256(DEVICE_PREFIX + String(id || ''));
    return group(toB32(digest.slice(0, 10)), 4);
  }

  /** 设备码归一化为 16 位（无分隔符）；不合法返回 null */
  function cleanDeviceCode(deviceCode) {
    const n = normalize(deviceCode);
    return n.length === 16 ? n : null;
  }

  /**
   * 校验激活码是否属于这台设备。
   * @param {string} code      用户输入的激活码（任意大小写/分隔符）
   * @param {string} deviceCode 本机设备码
   * @param {object} [pubJwk]  可选的公钥（测试用，默认用内置公钥）
   */
  async function verifyActivation(code, deviceCode, pubJwk) {
    try {
      const dev = cleanDeviceCode(deviceCode);
      if (!dev) return false;
      const clean = normalize(code);
      if (clean.length !== 103) return false;
      const sig = fromB32(clean);
      if (!sig || sig.length !== 64) return false;
      const key = await crypto.subtle.importKey(
        'jwk',
        pubJwk || PUBLIC_KEY_JWK,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        sig,
        encoder.encode(ACTIVATE_PREFIX + dev)
      );
    } catch {
      return false;
    }
  }

  global.PassVaultLicense = {
    B32,
    DEVICE_PREFIX,
    ACTIVATE_PREFIX,
    PUBLIC_KEY_JWK,
    toB32,
    fromB32,
    normalize,
    group,
    deviceCodeFromId,
    cleanDeviceCode,
    verifyActivation
  };
})(typeof window !== 'undefined' ? window : globalThis);
