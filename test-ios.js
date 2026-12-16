'use strict';

/**
 * PassVault iOS 桥 逻辑单测（Node 环境）
 * mock 掉 browser 全局，验证 bridge.js 的加密 / CRUD / 解锁 / 改主密码 / 持久化。
 *
 *   node test-ios.js
 */

// ---- 模拟 browser 全局 ----
const mem = {};
global.window = { Capacitor: null };
global.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: (k) => { delete mem[k]; }
};
global.document = {
  addEventListener() {},
  createElement: () => ({
    style: {},
    value: '',
    addEventListener() {},
    click() {},
    remove() {},
    removeAttribute() {},
    select() {},
    files: []
  }),
  body: { appendChild() {} }
};
// Node 22 自带全局 crypto（webcrypto），无需覆盖；
// navigator 是只读 getter，用 defineProperty 注入剪贴板 mock
Object.defineProperty(global, 'navigator', {
  value: { clipboard: { writeText: async () => {} } },
  configurable: true,
  writable: true
});
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.atob = (s) => Buffer.from(s, 'base64').toString('binary');

require('./www/bridge.js');
const api = global.window.passvault;

let passed = 0;
let failed = 0;
function assert(name, cond) {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; console.log('  FAIL', name); }
}

(async () => {
  console.log('== 初始状态 ==');
  let s = await api.status();
  assert('初始未解锁', s.data.unlocked === false);
  assert('初始无保险库', s.data.exists === false);

  console.log('== 创建保险库 ==');
  await api.create('demo-master-2026');
  s = await api.status();
  assert('创建后已解锁', s.data.unlocked === true);
  assert('创建后保险库存在', s.data.exists === true);

  console.log('== 分类与条目 ==');
  let data = (await api.getData()).data;
  assert('默认 4 个分类', data.categories.length === 4);
  assert('兜底分类叫「自定义」', data.categories.some((c) => c.id === 'other' && c.name === '自定义'));
  const dupCat = await api.addCategory('登录');
  assert('重名分类被拒绝', dupCat.ok === false && /同名/.test(dupCat.error));
  const cat = (await api.addCategory('工作')).data;
  assert('添加分类返回 id', !!cat.id);
  const saved = (await api.saveEntry({
    title: 'GitHub', username: 'alice@example.com', password: 'Xk9#mQ2v', category: cat.id
  })).data;
  assert('保存条目返回 id', !!saved.id);
  data = (await api.getData()).data;
  assert('getData 有条目', data.entries.length === 1 && data.entries[0].title === 'GitHub');
  assert('getData 有分类（4 默认 + 1 新增）', data.categories.length === 5);
  const renamed = (await api.renameCategory(cat.id, '公司')).data;
  assert('分类可重命名', renamed.name === '公司');
  data = (await api.getData()).data;
  assert('重命名已持久化', data.categories.find((c) => c.id === cat.id).name === '公司');

  console.log('== 编辑条目 ==');
  await api.saveEntry({ id: saved.id, title: 'GitHub2', username: 'bob', password: 'Yz1#nP8w', category: cat.id });
  data = (await api.getData()).data;
  assert('编辑生效', data.entries[0].title === 'GitHub2' && data.entries[0].username === 'bob');

  console.log('== 删除条目 ==');
  await api.deleteEntry(saved.id);
  data = (await api.getData()).data;
  assert('删除生效', data.entries.length === 0);

  console.log('== 锁定 / 解锁（错误密码）==');
  await api.lock();
  s = await api.status();
  assert('锁定后未解锁', s.data.unlocked === false);
  const bad = await api.unlock('wrong-password');
  assert('错误密码拒绝', bad.ok === false && /主密码错误/.test(bad.error));

  console.log('== 解锁（正确密码）==');
  const okUnlock = await api.unlock('demo-master-2026');
  assert('正确密码解锁', okUnlock.ok === true);
  data = (await api.getData()).data;
  assert('解锁后分类保留', data.categories.length === 5 && data.categories.some((c) => c.name === '公司'));

  console.log('== 删除分类：条目自动归类 ==');
  const cat2 = (await api.addCategory('临时')).data;
  const movedEntry = (await api.saveEntry({ title: 'Temp', category: cat2.id })).data;
  const delRes = (await api.removeCategory(cat2.id)).data;
  assert('删除分类返回迁移数量', delRes.moved === 1 && delRes.movedTo === 'other');
  data = (await api.getData()).data;
  assert('条目被移到兜底分类', data.entries.find((e) => e.id === movedEntry.id).category === 'other');
  await api.deleteEntry(movedEntry.id);

  console.log('== 邮箱账号 ==');
  const badMail = await api.saveMailAccount({ email: 'not-an-email' });
  assert('非法邮箱被拒绝', badMail.ok === false);
  const mail = (await api.saveMailAccount({
    provider: 'qq', providerName: 'QQ 邮箱', email: 'alice@qq.com', label: '个人', password: 'mail-pass-1'
  })).data;
  assert('添加邮箱账号返回 id', !!mail.id);
  const dupMail = await api.saveMailAccount({ email: 'ALICE@qq.com' });
  assert('重复邮箱被拒绝', dupMail.ok === false);
  await api.saveMailAccount({ id: mail.id, email: 'alice@qq.com', label: '工作', provider: 'qq', providerName: 'QQ 邮箱', password: 'mail-pass-2' });
  data = (await api.getData()).data;
  assert('邮箱账号保存在保险库', data.mailAccounts.length === 1 && data.mailAccounts[0].label === '工作' && data.mailAccounts[0].password === 'mail-pass-2');
  const rawAfterMail = mem['passvault.vault'];
  assert('邮箱账号加密存储', rawAfterMail.indexOf('alice@qq.com') === -1);

  console.log('== 面容解锁（浏览器无插件时降级）==');
  const bioStatus = (await api.biometricStatus()).data;
  assert('无插件时 supported=false', bioStatus.supported === false && bioStatus.available === false);
  const bioEnable = await api.biometricEnable('demo-master-2026');
  assert('无插件时开启面容报错', bioEnable.ok === false);
  const bioUnlock = await api.biometricUnlock();
  assert('未开启时面容解锁被拒', bioUnlock.ok === false);

  console.log('== 改主密码 ==');
  await api.changeMaster({ oldPassword: 'demo-master-2026', newPassword: 'new-master-999' });
  await api.lock();
  const bad2 = await api.unlock('demo-master-2026');
  assert('旧密码失效', bad2.ok === false);
  const okNew = await api.unlock('new-master-999');
  assert('新密码解锁', okNew.ok === true);
  data = (await api.getData()).data;
  assert('改主密码后邮箱账号仍在', data.mailAccounts.length === 1 && data.mailAccounts[0].email === 'alice@qq.com');
  await api.deleteMailAccount(data.mailAccounts[0].id);
  data = (await api.getData()).data;
  assert('删除邮箱账号生效', data.mailAccounts.length === 0);

  console.log('== 持久化（模拟重启，从存储重新加载）==');
  // 直接读 Preferences 里存的加密壳，确认是密文且能解锁
  const raw = mem['passvault.vault'];
  assert('存储有加密壳', !!raw);
  const parsed = JSON.parse(raw);
  assert('加密壳含 ct/iv/salt', !!(parsed.ct && parsed.iv && parsed.salt));
  assert('存储不是明文', raw.indexOf('GitHub') === -1 && raw.indexOf('alice@') === -1);

  console.log('== 密码生成 ==');
  const pw = (await api.generate({ length: 20, upper: true, lower: true, digits: true, symbols: true })).data;
  assert('生成 20 位', pw.length === 20);
  assert('含小写', /[a-z]/.test(pw));
  assert('含大写', /[A-Z]/.test(pw));
  const digitsOnly = (await api.generate({ length: 16, digits: true })).data;
  assert('数字字符集完整', /^[0-9]{16}$/.test(digitsOnly) && /[0-9]/.test(pw));

  console.log('== 剪贴板 ==');
  const copyRes = (await api.copy('secret-text')).data;
  assert('复制返回 seconds', typeof copyRes.seconds === 'number');

  console.log('== 设置 ==');
  await api.updateSettings({ glassAlpha: 0.3, autoLockMinutes: 10 });
  data = (await api.getData()).data;
  assert('设置保存', data.settings.glassAlpha === 0.3 && data.settings.autoLockMinutes === 10);

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((err) => {
  console.error('单测异常:', err);
  process.exit(1);
});
