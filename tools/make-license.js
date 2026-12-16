#!/usr/bin/env node
/* ============================================================
 * 生成「一机一码」激活码（开发者本机运行，私钥不要外传）
 *
 * 用法：
 *   node tools/make-license.js PV-XXXX-XXXX-XXXX-XXXX
 *   node tools/make-license.js --raw 设备标识      （由设备标识直接算设备码并出激活码）
 *
 * 私钥文件：tools/license-private-key.pem（已 gitignore，只在你的电脑上）
 * 公钥已内置在 www/license.js，App 只能验证、不能生成。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const { webcrypto } = require('crypto');

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DEVICE_PREFIX = 'passvault.device.v1:';
const ACTIVATE_PREFIX = 'passvault.activate.v1:';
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
function normalize(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}
function group(str, n) {
  const parts = [];
  for (let i = 0; i < str.length; i += n) parts.push(str.slice(i, i + n));
  return parts.join('-');
}

async function deviceCodeFromId(id) {
  const digest = new Uint8Array(await webcrypto.subtle.digest('SHA-256', encoder.encode(DEVICE_PREFIX + String(id))));
  return group(toB32(digest.slice(0, 10)), 4);
}

async function main() {
  const args = process.argv.slice(2).filter(Boolean);
  if (!args.length) {
    console.error('用法: node tools/make-license.js <设备码 PV-XXXX-XXXX-XXXX-XXXX>');
    console.error('      node tools/make-license.js --raw <设备标识>');
    process.exit(1);
  }
  let deviceCode;
  if (args[0] === '--raw') {
    if (!args[1]) { console.error('缺少设备标识'); process.exit(1); }
    deviceCode = await deviceCodeFromId(args[1]);
  } else {
    deviceCode = args[0];
  }
  const clean = normalize(deviceCode);
  if (clean.length !== 16) {
    console.error('设备码格式不对：应该是 16 位（例如 PV-ABCD-EFGH-JKMN-PQRS）');
    process.exit(1);
  }

  const keyPath = path.join(__dirname, 'license-private-key.pem');
  if (!fs.existsSync(keyPath)) {
    console.error('找不到私钥文件：' + keyPath);
    process.exit(1);
  }
  const pem = fs.readFileSync(keyPath, 'utf8');
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const key = await webcrypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(
    await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(ACTIVATE_PREFIX + clean))
  );
  const activation = group(toB32(sig), 4);
  console.log('设备码: ' + group(clean, 4));
  console.log('激活码: ' + activation);
  console.log('（把激活码整行发给对方，在 App 激活页粘贴即可，不区分大小写/分隔符）');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
