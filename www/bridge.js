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

  // 实际运行平台：原生由 Capacitor 提供（ios / android），浏览器里是 web。
  // 本地预览安卓界面时可用 index.html?android=1 强制按安卓模式渲染（只能打开、不能关掉）。
  const RAW_PLATFORM = (() => {
    try {
      if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
        const p = window.Capacitor.getPlatform();
        if (p) return p;
      }
    } catch { /* 忽略 */ }
    return 'web';
  })();
  const FORCE_ANDROID = /[?&]android=1(?:&|$)/.test(String((window.location && window.location.search) || ''));
  const PLATFORM = RAW_PLATFORM === 'android' || FORCE_ANDROID ? 'android' : RAW_PLATFORM;
  const isAndroid = PLATFORM === 'android';

  const PREF_KEY = 'passvault.vault';      // 加密后的保险库
  const SETTINGS_KEY = 'passvault.settings'; // 非敏感界面设置（玻璃透明度等）
  const BIOMETRIC_SERVER = 'passvault.vault'; // Keychain / Keystore 里保存主密码用的 server 标识
  const DEVICE_ID_KEY = 'passvault.deviceid'; // 浏览器预览时的伪设备标识（原生走 Device 插件）

  /** 翻译助手：i18n.js 存在时按当前语言翻译，否则原样返回 */
  const tr = (text, vars) => (window.I18N && window.I18N.t ? window.I18N.t(text, vars) : String(text));

  // 内置分类：最后一个是兜底分类「自定义」（旧版本叫「其他」）
  const DEFAULT_CATEGORIES = [
    { id: 'login', name: '登录' },
    { id: 'card', name: '银行卡' },
    { id: 'note', name: '安全笔记' },
    { id: 'other', name: '自定义' }
  ];

  function defaultCategories() {
    return DEFAULT_CATEGORIES.map((c) => ({ ...c }));
  }

  /**
   * 保证分类列表完整：
   *   - 全新保险库 / 旧版本没存分类 → 写入 4 个默认分类
   *   - 旧版本只存了用户新增的分类（默认分类丢失）→ 补齐默认分类，且只迁移一次（settings.catsInit）
   *   - 旧的「其他」统一改名成「自定义」
   * 返回 true 表示数据被改动，调用方需要落盘。
   */
  function ensureCategories(db) {
    let changed = false;
    if (!db.settings || typeof db.settings !== 'object') {
      db.settings = {};
      changed = true;
    }
    if (!Array.isArray(db.categories)) {
      db.categories = [];
      changed = true;
    }
    if (db.categories.length === 0) {
      db.categories = defaultCategories();
      changed = true;
    } else if (!db.settings.catsInit) {
      for (const d of DEFAULT_CATEGORIES) {
        if (!db.categories.some((c) => c.id === d.id)) {
          db.categories.unshift({ ...d });
          changed = true;
        }
      }
    }
    const other = db.categories.find((c) => c.id === 'other');
    if (other && other.name === '其他') {
      other.name = '自定义';
      changed = true;
    }
    if (!db.settings.catsInit) {
      db.settings.catsInit = true;
      changed = true;
    }
    return changed;
  }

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
      entries: state.db.entries,
      mailAccounts: state.db.mailAccounts || []
    });
    vault = { ...vault, iv, ct };
    await store.set(PREF_KEY, JSON.stringify(vault));
  }

  async function readUiSettings() {
    try {
      return JSON.parse((await store.get(SETTINGS_KEY)) || '{}') || {};
    } catch {
      return {};
    }
  }

  async function writeUiSettings(partial) {
    const ui = await readUiSettings();
    await store.set(SETTINGS_KEY, JSON.stringify({ ...ui, ...(partial || {}) }));
  }

  /* ---------------- 一机一码激活（仅 Android 版要求） ---------------- */

  function licenseCore() {
    return window.PassVaultLicense || null;
  }

  /** 取设备唯一标识：原生用 Capacitor Device 插件（Android = ANDROID_ID 派生，重装不变），浏览器用本地随机 UUID */
  async function getDeviceId() {
    try {
      const Dev = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Device;
      if (Dev && Dev.getId) {
        const res = await Dev.getId();
        if (res && res.identifier) return String(res.identifier);
      }
    } catch { /* 插件不可用时退回本地标识 */ }
    let id = await store.get(DEVICE_ID_KEY);
    if (!id) {
      id = 'web-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
      await store.set(DEVICE_ID_KEY, id);
    }
    return id;
  }

  async function getDeviceCode() {
    const core = licenseCore();
    if (!core) return '';
    return core.deviceCodeFromId(await getDeviceId());
  }

  /** 当前激活状态；required=false（iOS / 浏览器）时永远视为已激活 */
  async function licenseState() {
    const required = isAndroid;
    let deviceCode = '';
    try { deviceCode = await getDeviceCode(); } catch { deviceCode = ''; }
    if (!required) return { required: false, activated: true, deviceCode, platform: PLATFORM };
    const ui = await readUiSettings();
    const lic = ui.license || {};
    const activated = !!(lic.activated && lic.device && lic.device === deviceCode && deviceCode);
    return { required: true, activated, deviceCode, platform: PLATFORM };
  }

  /* ---------------- 面容 / 生物识别解锁 ---------------- */

  function bioPlugin() {
    try {
      return (
        (window.Capacitor &&
          window.Capacitor.Plugins &&
          window.Capacitor.Plugins.NativeBiometric) ||
        null
      );
    } catch {
      return null;
    }
  }

  function bioErrorCode(err) {
    if (!err) return '';
    const raw = err.code !== undefined ? err.code : err.errorCode;
    return raw === undefined || raw === null ? '' : String(raw);
  }

  /** 生物识别的中文称呼：iOS 叫面容/触控 ID，Android 叫指纹/面容 */
  function bioName() {
    if (isAndroid) return '指纹 / 面容';
    return '面容';
  }

  /** 把插件的错误码翻译成用户看得懂的话（Android / iOS 错误码已由插件统一） */
  function bioMessage(err) {
    const code = bioErrorCode(err);
    switch (code) {
      case '1': return tr('此设备不支持{name}解锁', { name: tr(bioName()) });
      case '2': return isAndroid
        ? '生物识别已被系统锁定，请先用主密码解锁设备后再试'
        : '面容尝试次数过多已锁定，请先用主密码解锁设备';
      case '3': return isAndroid
        ? '尚未录入指纹或面容，请先在系统「设置 → 安全 → 指纹 / 面容」中录入'
        : '尚未录入面容，请先在系统「设置 → 面容 ID 与密码」中录入';
      case '4': return '尝试次数过多，请稍后再试或输入主密码';
      case '10': return isAndroid ? '验证失败，请重试或输入主密码' : '面容验证失败，请重试或输入主密码';
      case '14': return '设备未设置锁屏密码，无法使用生物识别解锁';
      default: return (err && (err.message || err.errorMessage)) || '生物识别验证失败';
    }
  }

  /** 真正执行「用主密码解密保险库」的逻辑，供 unlock / 面容解锁共用 */
  async function unlockWithPassword(password) {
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
    if (!Array.isArray(state.db.entries)) state.db.entries = [];
    if (!Array.isArray(state.db.mailAccounts)) state.db.mailAccounts = [];
    const migrated = ensureCategories(state.db);
    if (migrated) {
      try { await persistDb(); } catch { /* 迁移落盘失败不阻塞解锁 */ }
    }
    // 把「是否开启面容解锁」同步到非敏感设置里，锁屏时（解锁前）也能读到
    await writeUiSettings({ biometric: !!(state.db.settings && state.db.settings.biometric) });
    state.unlocked = true;
    autoLockMinutes = Number(db.settings && db.settings.autoLockMinutes) || 5;
    armAutoLock();
    return true;
  }

  function newId() {
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function wrap(fn) {
    return async (...args) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        return { ok: false, error: tr(err.message || String(err)), code: err.code };
      }
    };
  }

  /* ---------------- 密码生成 ---------------- */

  function generatePassword(options = {}) {
    const sets = [];
    if (options.upper) sets.push('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    if (options.lower) sets.push('abcdefghijklmnopqrstuvwxyz');
    if (options.digits) sets.push(Array.from({ length: 10 }, (_, i) => String(i)).join(''));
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
          message: isAndroid
            ? '已保存到应用文档目录，可在「文件管理」里找到'
            : '已保存到「文件」App → 我的 iPhone → PassVault'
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

  /* ---------------- 壁纸持久化（原生 Filesystem 优先，IndexedDB 兜底） ----------------
   * 旧做法：把相册图片读成 data URL 直接塞进 localStorage / 设置里。
   * iOS WKWebView 的 localStorage 配额只有几 MB，照片 base64 后轻松超过，
   * 写入失败后退出重开就读不到壁纸了。现在把文件本体单独存：
   *   - 原生：Capacitor Filesystem 写入 App 私有目录 DATA/wallpaper.<ext>，
   *     只保存 file:// 路径 + convertFileSrc 得到的可加载地址（都是短字符串）
   *   - 浏览器 / 原生写入失败：Blob 存进 IndexedDB，路径记为 idb://wallpaper/<kind>
   * 这样 localStorage / Preferences 里永远只有几十字节的引用，重启后稳定恢复。
   */

  const IDB_NAME = 'passvault-media';
  const IDB_STORE = 'files';

  function openMediaDb() {
    return new Promise((resolve, reject) => {
      try {
        if (!window.indexedDB) return reject(new Error('IndexedDB 不可用'));
        const req = window.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
      } catch (err) {
        reject(err);
      }
    });
  }

  async function idbPut(key, value) {
    const db = await openMediaDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB 写入失败'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB 写入中止'));
      });
    } finally {
      try { db.close(); } catch { /* 忽略 */ }
    }
  }

  async function idbGet(key) {
    const db = await openMediaDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error('IndexedDB 读取失败'));
      });
    } finally {
      try { db.close(); } catch { /* 忽略 */ }
    }
  }

  async function idbDel(key) {
    const db = await openMediaDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB 删除失败'));
      });
    } finally {
      try { db.close(); } catch { /* 忽略 */ }
    }
  }

  function dataUrlToBlob(dataUrl) {
    const str = String(dataUrl);
    const comma = str.indexOf(',');
    const head = comma >= 0 ? str.slice(0, comma) : '';
    const body = comma >= 0 ? str.slice(comma + 1) : '';
    const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  /** 壁纸图片过大时等比缩小并转 JPEG，避免几 MB 的 base64 拖慢写入、占满存储 */
  function downscaleImage(dataUrl, maxSide = 2560, quality = 0.9) {
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const w = img.naturalWidth || 0;
            const h = img.naturalHeight || 0;
            if (!w || !h) return resolve(dataUrl);
            const longest = Math.max(w, h);
            const needsResize = longest > maxSide;
            const needsReencode = String(dataUrl).length > 900 * 1024;
            if (!needsResize && !needsReencode) return resolve(dataUrl);
            const scale = needsResize ? maxSide / longest : 1;
            const cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round(w * scale));
            cv.height = Math.max(1, Math.round(h * scale));
            const ctx = cv.getContext('2d');
            if (!ctx) return resolve(dataUrl);
            ctx.drawImage(img, 0, 0, cv.width, cv.height);
            const out = cv.toDataURL('image/jpeg', quality);
            resolve(out && out.length < String(dataUrl).length ? out : dataUrl);
          } catch {
            resolve(dataUrl);
          }
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
      } catch {
        resolve(dataUrl);
      }
    });
  }

  function extOf(kind, name, dataUrl) {
    // 先看 data URL 的真实 MIME（图片被压成 JPEG 后扩展名要跟着变）
    const mime = /^data:([^;,]+)/.exec(String(dataUrl || ''));
    if (mime) {
      const sub = (mime[1].split('/')[1] || '').split('+')[0];
      if (sub) return sub.replace('jpeg', 'jpg').replace('quicktime', 'mov');
    }
    const m = /\.([a-z0-9]{2,5})$/i.exec(String(name || ''));
    if (m) return m[1].toLowerCase();
    return kind === 'video' ? 'mp4' : 'jpg';
  }

  function fsPlugin() {
    try {
      return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem) || null;
    } catch {
      return null;
    }
  }

  function convertFileSrc(uri) {
    try {
      if (window.Capacitor && typeof window.Capacitor.convertFileSrc === 'function') {
        return window.Capacitor.convertFileSrc(uri);
      }
    } catch { /* 忽略 */ }
    return uri;
  }

  const WP_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'mp4', 'mov', 'm4v', 'webm'];

  /** 原生：把壁纸写进 App 私有目录（DATA），返回短路径和可加载地址 */
  async function saveWallpaperNative(kind, dataUrl, name) {
    const fs = fsPlugin();
    if (!isNative || !fs || !fs.writeFile || !fs.getUri) return null;
    const ext = extOf(kind, name, dataUrl);
    const path = `wallpaper.${ext}`;
    const str = String(dataUrl);
    const base64 = str.slice(str.indexOf(',') + 1);
    // 清掉旧扩展名文件，避免换类型后残留
    try {
      if (fs.deleteFile) {
        for (const e of WP_EXTS) {
          if (e !== ext) await fs.deleteFile({ path: `wallpaper.${e}`, directory: 'DATA' }).catch(() => {});
        }
      }
    } catch { /* 忽略 */ }
    await fs.writeFile({ path, data: base64, directory: 'DATA', recursive: true });
    const res = await fs.getUri({ path, directory: 'DATA' });
    const uri = (res && res.uri) || '';
    if (!uri) throw new Error('壁纸保存失败');
    return { path: uri, url: convertFileSrc(uri) };
  }

  /** 通用保存：原生文件优先，失败或浏览器环境则存 IndexedDB（Blob），最后才退回 data URL */
  async function persistWallpaper(kind, dataUrl, name) {
    try {
      const saved = await saveWallpaperNative(kind, dataUrl, name);
      if (saved) return { kind, name, path: saved.path, url: saved.url };
    } catch { /* 原生写入失败 → 退回 IndexedDB */ }
    try {
      const blob = dataUrlToBlob(dataUrl);
      await idbPut('wallpaper', blob);
      return { kind, name, path: `idb://wallpaper/${kind}`, url: URL.createObjectURL(blob) };
    } catch { /* IndexedDB 也不可用 */ }
    return { kind, name, path: dataUrl, url: dataUrl };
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
      version: '2.1.14',
      platform: PLATFORM,
      name: 'PassVault',
      // 非敏感界面设置（主题 / 语言 / 是否开启生物识别 / 已读版本…）解锁前也要能读到
      ui: await readUiSettings(),
      // iOS 原生液态玻璃底栏（SwiftUI LiquidTabBar 插件）是否可用
      nativeTabBar: !isAndroid && isNative && !!(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LiquidTabBar)
    })),

    create: wrap(async (password) => {
      // 安卓版：未激活不允许创建保险库（界面已拦截，这里再兜一层）
      const lic = await licenseState();
      if (lic.required && !lic.activated) throw new Error('请先激活应用');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(password, salt, ITER);
      const { iv, ct } = await encryptJson(key, {
        settings: {
          autoLockMinutes: 5,
          clipboardSeconds: 0,
          glassAlpha: 0.55,
          biometric: false,
          theme: 'auto',
          language: 'zh-Hans',
          catsInit: true
        },
        categories: defaultCategories(),
        entries: [],
        mailAccounts: []
      });
      vault = { v: 1, salt: b64(salt), iter: ITER, iv, ct };
      await store.set(PREF_KEY, JSON.stringify(vault));
      state.db = await decryptJson(key, iv, ct);
      state.db._key = password;
      state.unlocked = true;
      await writeUiSettings({ biometric: false });
      autoLockMinutes = 5;
      armAutoLock();
      return true;
    }),

    unlock: wrap(async (password) => unlockWithPassword(password)),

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
      if (!state.unlocked || !state.db) {
        return { entries: [], categories: [], settings: {}, mailAccounts: [] };
      }
      // 返回副本：避免渲染层拿到内部数组引用后又 push 一次（例如新增分类）造成重复
      return {
        entries: (state.db.entries || []).map((e) => ({ ...e })),
        categories: (state.db.categories || []).map((c) => ({ ...c })),
        settings: { ...(state.db.settings || {}) },
        mailAccounts: (state.db.mailAccounts || []).map((a) => ({ ...a }))
      };
    }),

    saveEntry: wrap(async (payload) => {
      if (!state.db) throw new Error('保险库未解锁');
      const entries = state.db.entries || (state.db.entries = []);
      let entry;
      const now = Date.now();
      if (payload && payload.id) {
        entry = entries.find((e) => e.id === payload.id);
        if (entry) Object.assign(entry, payload, { updatedAt: now });
        else entry = null;
      }
      if (!entry) {
        entry = { ...payload, id: newId(), createdAt: now, updatedAt: now };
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
      const clean = String(name || '').trim().slice(0, 20);
      if (!clean) throw new Error('分类名不能为空');
      state.db.categories = state.db.categories || [];
      if (state.db.categories.some((c) => c.name === clean)) {
        throw new Error('已经有同名分类了');
      }
      const cat = { id: newId(), name: clean };
      state.db.categories.push(cat);
      await persistDb();
      return cat;
    }),

    renameCategory: wrap(async (id, name) => {
      if (!state.db) throw new Error('保险库未解锁');
      const clean = String(name || '').trim().slice(0, 20);
      if (!clean) throw new Error('分类名不能为空');
      state.db.categories = state.db.categories || [];
      const cat = state.db.categories.find((c) => c.id === id);
      if (!cat) {
        // 旧数据里默认分类可能还没落盘：补写进去
        const def = DEFAULT_CATEGORIES.find((d) => d.id === id);
        const created = { id, name: clean };
        state.db.categories.unshift(created);
        if (!def) throw new Error('找不到这个分类');
        await persistDb();
        return created;
      }
      if (state.db.categories.some((c) => c.id !== id && c.name === clean)) {
        throw new Error('已经有同名分类了');
      }
      cat.name = clean;
      await persistDb();
      return cat;
    }),

    removeCategory: wrap(async (id) => {
      if (!state.db) throw new Error('保险库未解锁');
      const cats = state.db.categories || [];
      if (cats.length <= 1) throw new Error('至少保留一个分类');
      state.db.categories = cats.filter((c) => c.id !== id);
      const fallback = state.db.categories.some((c) => c.id === 'other')
        ? 'other'
        : state.db.categories[0].id;
      // 被删分类下的记录自动归到兜底分类，避免变成「找不到分类」
      let moved = 0;
      (state.db.entries || []).forEach((e) => {
        if (e.category === id) {
          e.category = fallback;
          moved++;
        }
      });
      await persistDb();
      return { movedTo: fallback, moved };
    }),

    /* ---------------- 邮箱账号（手动添加，加密存在保险库里） ---------------- */

    saveMailAccount: wrap(async (payload) => {
      if (!state.db) throw new Error('保险库未解锁');
      const p = payload || {};
      const email = String(p.email || '').trim();
      if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
        throw new Error('请输入正确的邮箱地址');
      }
      const accounts = state.db.mailAccounts || (state.db.mailAccounts = []);
      const now = Date.now();
      const record = {
        provider: String(p.provider || 'custom').slice(0, 40),
        providerName: String(p.providerName || '自定义').slice(0, 40),
        email,
        label: String(p.label || '').trim().slice(0, 60),
        password: String(p.password || '').slice(0, 500),
        note: String(p.note || '').slice(0, 2000),
        updatedAt: now
      };
      let saved;
      if (p.id) {
        saved = accounts.find((a) => a.id === p.id);
        if (saved) Object.assign(saved, record);
      }
      if (!saved) {
        if (accounts.some((a) => a.email.toLowerCase() === email.toLowerCase())) {
          throw new Error('这个邮箱账号已经添加过了');
        }
        saved = { ...record, id: newId(), createdAt: now };
        accounts.push(saved);
      }
      await persistDb();
      return saved;
    }),

    deleteMailAccount: wrap(async (id) => {
      if (!state.db) throw new Error('保险库未解锁');
      state.db.mailAccounts = (state.db.mailAccounts || []).filter((a) => a.id !== id);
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
      const ui = await readUiSettings();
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
        entries: state.db.entries,
        mailAccounts: state.db.mailAccounts || []
      });
      vault = { v: 1, salt: b64(salt), iter: ITER, iv, ct };
      await store.set(PREF_KEY, JSON.stringify(vault));
      state.db._key = newPassword;
      // 开了面容解锁的话，Keychain 里存的主密码也要同步换成新的，否则面容解锁会失败
      if (state.db.settings && state.db.settings.biometric) {
        const bio = bioPlugin();
        if (bio && bio.setCredentials) {
          try {
            await bio.setCredentials({
              server: BIOMETRIC_SERVER,
              username: 'passvault',
              password: newPassword
            });
          } catch { /* 同步失败时保留旧凭据，用户可在设置里重新开启面容解锁 */ }
        }
      }
      return true;
    }),

    /* ---------------- 面容解锁 API ---------------- */

    biometricStatus: wrap(async () => {
      const ui = await readUiSettings();
      const bio = bioPlugin();
      const base = {
        supported: !!bio,
        available: false,
        biometryType: 'none',
        enabled: !!ui.biometric,
        errorCode: ''
      };
      if (!bio || !bio.isAvailable) return base;
      try {
        const res = await bio.isAvailable({ useFallback: false });
        base.available = !!res.isAvailable;
        // iOS：1=Touch ID 2=Face ID；Android：3=指纹 4=面容 5=虹膜 6=多种
        const t = res.biometryType;
        if (t === 'face' || t === 2 || t === 4) base.biometryType = 'face';
        else if (t === 'touch' || t === 1 || t === 3) base.biometryType = 'touch';
        else if (t === 5 || t === 6) base.biometryType = 'multiple';
        else base.biometryType = 'none';
        if (res.errorCode !== undefined) base.errorCode = String(res.errorCode);
      } catch (err) {
        base.errorCode = bioErrorCode(err);
      }
      return base;
    }),

    biometricEnable: wrap(async (password) => {
      if (!state.db) throw new Error('保险库未解锁');
      const bio = bioPlugin();
      if (!bio || !bio.setCredentials) throw new Error(tr('此设备不支持{name}解锁', { name: tr(bioName()) }));
      // 开启前必须验证主密码，避免别人拿到已解锁的手机就能偷偷开启面容
      const checkKey = await deriveKey(String(password || ''), fromB64(vault.salt), vault.iter);
      try {
        await decryptJson(checkKey, vault.iv, vault.ct);
      } catch {
        throw new Error('主密码错误');
      }
      await bio.setCredentials({
        server: BIOMETRIC_SERVER,
        username: 'passvault',
        password: String(password)
      });
      state.db.settings = { ...(state.db.settings || {}), biometric: true };
      await persistDb();
      await writeUiSettings({ biometric: true });
      return true;
    }),

    biometricDisable: wrap(async () => {
      const bio = bioPlugin();
      if (bio && bio.deleteCredentials) {
        try {
          await bio.deleteCredentials({ server: BIOMETRIC_SERVER });
        } catch { /* 已经不存在也无所谓 */ }
      }
      if (state.db) {
        state.db.settings = { ...(state.db.settings || {}), biometric: false };
        await persistDb();
      }
      await writeUiSettings({ biometric: false });
      return true;
    }),

    biometricUnlock: wrap(async () => {
      const ui = await readUiSettings();
      if (!ui.biometric) throw new Error(tr('{name}解锁未开启', { name: tr(bioName()) }));
      const bio = bioPlugin();
      if (!bio || !bio.verifyIdentity) throw new Error(tr('此设备不支持{name}解锁', { name: tr(bioName()) }));
      try {
        const opts = isAndroid
          ? {
              title: '解锁 PassVault',
              subtitle: '验证指纹或面容以解锁保险库',
              negativeButtonText: '使用主密码',
              maxAttempts: 3,
              useFallback: false
            }
          : {
              reason: '使用面容解锁 PassVault',
              useFallback: false
            };
        await bio.verifyIdentity(opts);
      } catch (err) {
        const code = bioErrorCode(err);
        // 用户主动取消 / 系统打断：静默处理，不算错误
        if (code === '16' || code === '15' || code === '11' || code === '17') {
          return { canceled: true };
        }
        const e = new Error(bioMessage(err));
        e.code = code;
        throw e;
      }
      let cred;
      try {
        cred = await bio.getCredentials({ server: BIOMETRIC_SERVER });
      } catch {
        const e = new Error(tr('{name}凭据丢失，请用主密码解锁后在设置中重新开启', { name: tr(bioName()) }));
        e.code = 'nocred';
        throw e;
      }
      const password = cred && cred.password;
      if (!password) throw new Error(tr('{name}凭据为空，请用主密码解锁', { name: tr(bioName()) }));
      await unlockWithPassword(password);
      return { canceled: false };
    }),

    /* ---------------- 一机一码激活 API ---------------- */

    licenseStatus: wrap(async () => licenseState()),

    licenseActivate: wrap(async (code) => {
      const core = licenseCore();
      if (!core) throw new Error('激活模块缺失');
      const dev = await getDeviceCode();
      const clean = core.normalize(code);
      if (!clean) throw new Error('请粘贴激活码');
      if (clean.length !== 103) {
        throw new Error('激活码不完整：应为一整串（约 100 位字符），请从聊天记录里完整复制后粘贴');
      }
      const ok = await core.verifyActivation(code, dev);
      if (!ok) throw new Error('激活码无效：与这台手机的设备码不匹配，请确认发的是本机设备码对应的激活码');
      await writeUiSettings({
        license: { activated: true, device: dev, activatedAt: Date.now() }
      });
      return { activated: true, deviceCode: dev };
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
      let url = await fileToDataURL(file);
      if (!/^image\/gif/i.test(file.type || '')) url = await downscaleImage(url);
      return persistWallpaper('image', url, file.name);
    }),

    pickWallpaperVideo: wrap(async () => {
      const file = await pickFile('video/*', false);
      if (!file) return { canceled: true };
      const url = await fileToDataURL(file);
      return persistWallpaper('video', url, file.name);
    }),

    applyWallpaper: wrap(async ({ path }) => {
      if (!path) throw new Error('找不到壁纸文件');
      const p = String(path);
      // 旧版本把整张图以 data URL 存在本地：这里顺手迁移到文件 / IndexedDB
      if (/^data:/.test(p)) {
        const kind = /^data:video\//i.test(p) ? 'video' : 'image';
        const saved = await persistWallpaper(kind, p, kind === 'video' ? '相册视频' : '相册壁纸');
        return { ...saved, migrated: true };
      }
      // IndexedDB 兜底
      if (/^idb:\/\//.test(p)) {
        const kind = /\/video$/.test(p) ? 'video' : 'image';
        const blob = await idbGet('wallpaper');
        if (!blob) throw new Error('壁纸文件已丢失，请重新选择');
        return { kind, name: '相册壁纸', path: p, url: URL.createObjectURL(blob) };
      }
      const kind = /^video|\.(mp4|webm|mov|m4v)(\?|$)/i.test(p) ? 'video' : 'image';
      const name = p.split(/[\\/]/).pop();
      let url = p;
      if (/^(file:|content:|\/)/i.test(p)) url = convertFileSrc(p);
      return { kind, name, path: p, url };
    }),

    clearWallpaper: wrap(async () => {
      try {
        const fs = fsPlugin();
        if (isNative && fs && fs.deleteFile) {
          for (const e of WP_EXTS) {
            await fs.deleteFile({ path: `wallpaper.${e}`, directory: 'DATA' }).catch(() => {});
          }
        }
      } catch { /* 忽略 */ }
      try { await idbDel('wallpaper'); } catch { /* 忽略 */ }
      return true;
    }),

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
