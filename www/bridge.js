/* ============================================================
 * PassVault iOS 桥（bridge.js）
 *
 * 把 renderer.js 依赖的 `window.passvault` API 从 Electron IPC
 * 映射到浏览器/Capacitor 环境：
 *   - 存储：原生用 Capacitor Preferences，纯浏览器（本地验证）用 localStorage
 *   - 加密：Web Crypto（PBKDF2 派生密钥 + AES-GCM），iOS WKWebView 支持
 *   - 壁纸：从相册选图（file input + dataURL），不再依赖 Steam/WE
 *   - 剪贴板：navigator.clipboard
 *   - 自动锁：内存计时器 + onLocked 订阅
 *
 * 所有方法返回 { ok, data } 或 { ok:false, error, code }，
 * 与 renderer.js 的 call() 包装器保持兼容。
 * ============================================================ */
(function () {
  'use strict';

  const isNative = !!(
    window.Capacitor &&
    window.Capacitor.isNativePlatform &&
    window.Capacitor.isNativePlatform()
  );

  const PREF_KEY = 'passvault.vault';      // 加密后的保险库
  const SETTINGS_KEY = 'passvault.settings'; // 非敏感界面设置（玻璃透明度等）

  /* ---------------- 存储层：Preferences / localStorage ---------------- */

  const prefs = () => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Preferences;

  const store = {
    async get(key) {
      if (isNative && prefs()) {
        const { value } = await prefs().get({ key });
        return value;
      }
      try { return localStorage.getItem(key); } catch { return null; }
    },
    async set(key, value) {
      if (isNative && prefs()) {
        await prefs().set({ key, value });
        return;
      }
      try { localStorage.setItem(key, value); } catch { /* 忽略 */ }
    },
    async remove(key) {
      if (isNative && prefs()) {
        await prefs().remove({ key });
        return;
      }
      try { localStorage.removeItem(key); } catch { /* 忽略 */ }
    }
  };

  /* ---------------- Base64 工具 ---------------- */

  function b64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function fromB64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------------- Web Crypto：PBKDF2 + AES-GCM ---------------- */

  const ITER = 210000;

  async function deriveKey(password, salt, iter) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJson(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(JSON.stringify(obj))
    );
    return { iv: b64(iv), ct: b64(new Uint8Array(ct)) };
  }

  async function decryptJson(key, ivB64, ctB64) {
    const iv = fromB64(ivB64);
    const ct = fromB64(ctB64);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(pt));
  }

  /* ---------------- 运行状态 ---------------- */

  let state = {
    unlocked: false,
    db: null // { settings, categories, entries }
  };
  let vault = null; // 加密壳 { v, salt, iter, iv, ct }
  let autoLockTimer = null;
  let autoLockMinutes = 5;
  const lockListeners = [];

  function armAutoLock() {
    clearTimeout(autoLockTimer);
    const mins = Number(autoLockMinutes) || 5;
    if (mins <= 0) return;
    autoLockTimer = setTimeout(() => {
      doLock('timeout');
    }, mins * 60 * 1000);
  }

  function doLock(reason) {
    clearTimeout(autoLockTimer);
    const wasUnlocked = state.unlocked;
    state.unlocked = false;
    state.db = null;
    if (wasUnlocked) lockListeners.forEach((cb) => { try { cb({ reason }); } catch { /* 忽略 */ } });
  }

  async function persistDb() {
    if (!state.db) return;
    const key = await deriveKey(state.db._key, fromB64(vault.salt), vault.iter);
    const { iv, ct } = await encryptJson(key, {
      settings: state.db.settings,
      categories: state.db.categories,
      entries: state.db.entries
    });
    vault = { ...vault, iv, ct };
    await store.set(PREF_KEY, JSON.stringify(vault));
  }

  function newId() {
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function wrap(fn) {
    return async (...args) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        return { ok: false, error: err.message || String(err), code: err.code };
      }
    };
  }

  /* ---------------- 密码生成 ---------------- */

  function generatePassword(options = {}) {
    const sets = [];
    if (options.upper) sets.push('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    if (options.lower) sets.push('abcdefghijklmnopqrstuvwxyz');
    if (options.digits) sets.push('0123456789');
    if (options.symbols) sets.push('!@#$%^&*()-_=+[]{};:,.<>?');
    if (options.avoidAmbiguous) {
      sets.forEach((s, i) => {
        sets[i] = s.replace(/[Il1O0oB8S5]/g, '');
      });
    }
    const pool = sets.filter((s) => s.length > 0);
    if (pool.length === 0) throw new Error('至少选择一种字符类型');
    const length = Math.max(4, Math.min(128, Number(options.length) || 16));
    const all = pool.join('');
    const out = [];
    const rnd = new Uint32Array(length);
    crypto.getRandomValues(rnd);
    for (let i = 0; i < length; i++) out.push(all[rnd[i] % all.length]);
    return out.join('');
  }

  /* ---------------- 剪贴板 ---------------- */

  async function copyText(text) {
    let done = false;
    // WKWebView 下 clipboard API 偶发被拒，失败时退回 execCommand
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        done = true;
      }
    } catch {
      done = false;
    }
    if (!done) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    // iOS 无法定时清空剪贴板，返回 0 表示只提示"已复制"
    return { seconds: 0 };
  }

  /* ---------------- 文件选择（壁纸 / 导入） ---------------- */

  function pickFile(accept, multiple) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      if (accept) input.accept = accept;
      if (multiple) input.multiple = true;
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        input.remove();
        resolve(file || null);
      });
      input.addEventListener('cancel', () => {
        input.remove();
        resolve(null);
      });
      input.click();
    });
  }

  function fileToDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  /* ---------------- 导出 / 导入 ---------------- */

  async function shareOrDownload(filename, text, mime) {
    // 原生 App：优先写入 App 的 Documents 目录。
    // WKWebView 里 navigator.share 带文件不稳定，<a download> 更是直接无效（点了没反应），
    // 所以原生环境走 Capacitor Filesystem；Info.plist 开了文件共享后，
    // 用户可以在「文件」App → 我的 iPhone → PassVault 里看到并另存/分享。
    const fsPlugin =
      window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    if (isNative && fsPlugin) {
      try {
        await fsPlugin.writeFile({
          path: filename,
          data: text,
          directory: 'DOCUMENTS',
          encoding: 'utf8'
        });
        return {
          canceled: false,
          saved: true,
          filename,
          message: '已保存到「文件」App → 我的 iPhone → PassVault'
        };
      } catch (err) {
        // 写入失败则退回分享 / 下载
      }
    }
    if (navigator.share) {
      try {
        await navigator.share({
          title: filename,
          text: 'PassVault 加密备份',
          files: [new File([text], filename, { type: mime })]
        });
        return { canceled: false };
      } catch (err) {
        if (err && err.name === 'AbortError') return { canceled: true };
        // 分享被拒，退回下载
      }
    }
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { canceled: false };
  }

  /* ============================================================
   * 桥 API —— 挂到 window.passvault
   * ============================================================ */

  const api = {
    // 状态 / 解锁（exists 必须返回：渲染器据此区分「首次创建」与「解锁」）
    status: wrap(async () => ({
      unlocked: state.unlocked,
      exists: !!(await store.get(PREF_KEY))
    })),

    info: wrap(async () => ({
      version: '1.0.3',
      platform: 'ios',
      name: 'PassVault'
    })),

    create: wrap(async (password) => {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(password, salt, ITER);
      const { iv, ct } = await encryptJson(key, {
        settings: { autoLockMinutes: 5, clipboardSeconds: 0, glassAlpha: 0.55 },
        categories: [],
        entries: []
      });
      vault = { v: 1, salt: b64(salt), iter: ITER, iv, ct };
      await store.set(PREF_KEY, JSON.stringify(vault));
      state.db = await decryptJson(key, iv, ct);
      state.db._key = password;
      state.unlocked = true;
      autoLockMinutes = 5;
      armAutoLock();
      return true;
    }),

    unlock: wrap(async (password) => {
      const raw = await store.get(PREF_KEY);
      if (!raw) throw new Error('还没有保险库，请先创建');
      vault = JSON.parse(raw);
      const key = await deriveKey(password, fromB64(vault.salt), vault.iter);
      let db;
      try {
        db = await decryptJson(key, vault.iv, vault.ct);
      } catch {
        throw new Error('主密码错误');
      }
      state.db = { ...db, _key: password };
      state.unlocked = true;
      autoLockMinutes = Number(db.settings && db.settings.autoLockMinutes) || 5;
      armAutoLock();
      return true;
    }),

    lock: wrap(async () => {
      doLock('manual');
      return true;
    }),

    touch: wrap(async () => {
      if (state.unlocked) armAutoLock();
      return true;
    }),

    onLocked(cb) {
      if (typeof cb === 'function') lockListeners.push(cb);
    },

    // 数据
    getData: wrap(async () => {
      if (!state.unlocked || !state.db) return { entries: [], categories: [], settings: {} };
      return {
        entries: state.db.entries || [],
        categories: state.db.categories || [],
        settings: state.db.settings || {}
      };
    }),

    saveEntry: wrap(async (payload) => {
      if (!state.db) throw new Error('保险库未解锁');
      const entries = state.db.entries || (state.db.entries = []);
      let entry;
      if (payload && payload.id) {
        entry = entries.find((e) => e.id === payload.id);
        if (entry) Object.assign(entry, payload);
        else entry = null;
      }
      if (!entry) {
        entry = { ...payload, id: newId(), createdAt: Date.now() };
        entries.push(entry);
      }
      await persistDb();
      return { id: entry.id };
    }),

    deleteEntry: wrap(async (id) => {
      if (!state.db) throw new Error('保险库未解锁');
      state.db.entries = (state.db.entries || []).filter((e) => e.id !== id);
      await persistDb();
      return true;
    }),

    addCategory: wrap(async (name) => {
      if (!state.db) throw new Error('保险库未解锁');
      const cat = { id: newId(), name: String(name).slice(0, 40) };
      state.db.categories = state.db.categories || [];
      state.db.categories.push(cat);
      await persistDb();
      return cat;
    }),

    removeCategory: wrap(async (id) => {
      if (!state.db) throw new Error('保险库未解锁');
      state.db.categories = (state.db.categories || []).filter((c) => c.id !== id);
      await persistDb();
      return true;
    }),

    updateSettings: wrap(async (partial) => {
      if (state.db) {
        state.db.settings = { ...(state.db.settings || {}), ...(partial || {}) };
        if (partial && partial.autoLockMinutes !== undefined) {
          autoLockMinutes = Number(partial.autoLockMinutes) || 5;
          armAutoLock();
        }
        await persistDb();
      }
      // 非敏感界面设置独立存一份（玻璃透明度等），未解锁也能读
      const ui = JSON.parse((await store.get(SETTINGS_KEY)) || '{}');
      await store.set(SETTINGS_KEY, JSON.stringify({ ...ui, ...(partial || {}) }));
      return true;
    }),

    changeMaster: wrap(async ({ oldPassword, newPassword }) => {
      if (!state.db) throw new Error('保险库未解锁');
      // 校验旧密码
      const checkKey = await deriveKey(oldPassword, fromB64(vault.salt), vault.iter);
      try {
        await decryptJson(checkKey, vault.iv, vault.ct);
      } catch {
        throw new Error('当前主密码错误');
      }
      // 用新密码重新加密
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(newPassword, salt, ITER);
      const { iv, ct } = await encryptJson(key, {
        settings: state.db.settings,
        categories: state.db.categories,
        entries: state.db.entries
      });
      vault = { v: 1, salt: b64(salt), iter: ITER, iv, ct };
      await store.set(PREF_KEY, JSON.stringify(vault));
      state.db._key = newPassword;
      return true;
    }),

    // 生成 / 复制
    generate: wrap((options) => generatePassword(options)),
    copy: wrap((text) => copyText(String(text ?? ''))),

    // 导出 / 导入
    exportVault: wrap(async () => {
      const raw = await store.get(PREF_KEY);
      if (!raw) throw new Error('还没有保险库');
      return shareOrDownload(`passvault-backup-${Date.now()}.json`, raw, 'application/json');
    }),

    revealVault: wrap(async () => {
      const raw = await store.get(PREF_KEY);
      if (raw) await shareOrDownload(`passvault-backup-${Date.now()}.json`, raw, 'application/json');
      return true;
    }),

    importVault: wrap(async () => {
      // 不限制 accept：iOS「文件」App 对 .json 的类型识别经常把可选文件置灰
      const file = await pickFile('', false);
      if (!file) return { canceled: true };
      const text = await fileToDataURL(file).then((d) => decodeURIComponent(escape(atob(d.split(',')[1]))));
      const parsed = JSON.parse(text);
      if (!parsed || !parsed.ct || !parsed.iv || !parsed.salt) {
        throw new Error('不是有效的 PassVault 备份文件');
      }
      await store.set(PREF_KEY, JSON.stringify(parsed));
      state.unlocked = false;
      state.db = null;
      return { message: '备份已导入，请用原主密码解锁' };
    }),

    // 壁纸（iOS：从相册选图，无 WE）
    pickWallpaperImage: wrap(async () => {
      const file = await pickFile('image/*', false);
      if (!file) return { canceled: true };
      const url = await fileToDataURL(file);
      return { kind: 'image', name: file.name, path: url, url };
    }),

    pickWallpaperVideo: wrap(async () => {
      const file = await pickFile('video/*', false);
      if (!file) return { canceled: true };
      const url = await fileToDataURL(file);
      return { kind: 'video', name: file.name, path: url, url };
    }),

    applyWallpaper: wrap(async ({ path }) => {
      if (!path) throw new Error('找不到壁纸文件');
      const kind = /^video|\.(mp4|webm|mov|m4v)(\?|$)/i.test(path) ? 'video' : 'image';
      const name = /^data:/.test(path) ? '相册壁纸' : String(path).split(/[\\/]/).pop();
      return { kind, name, path, url: path };
    }),

    clearWallpaper: wrap(async () => true),

    scanWallpapers: wrap(async () => ({ libraries: [], items: [], customFolders: [] })),
    addWallpaperFolder: wrap(async () => ({ canceled: true })),
    removeWallpaperFolder: wrap(async () => ({ canceled: true }))
  };

  window.passvault = api;

  // PWA：注册 service worker（离线缓存；需 https 或 localhost）
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        /* 非 https 环境静默，不影响使用 */
      });
    });
  }

  // 请求「持久化存储」，降低被系统自动清理的概率（iOS 支持有限，尽力而为）。
  // 注意：这不是永久保证，定期导出备份才是可靠的长久保障。
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted
      ? navigator.storage.persisted().then((already) => {
          if (!already) navigator.storage.persist().catch(() => {});
        }).catch(() => {})
      : navigator.storage.persist().catch(() => {});
  }

  // iOS 没有 Steam / Wallpaper Engine，隐藏对应入口并改掉文案
  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('btn-wp-engine');
    if (btn) btn.style.display = 'none';
    const addFolder = document.getElementById('btn-wp-add-folder');
    if (addFolder) addFolder.style.display = 'none';
    const wpSub = document.querySelector('[data-section="wallpaper"] .settings-card-sub');
    if (wpSub) wpSub.textContent = '图片 · 视频 · 模糊';
  });
})();
