'use strict';

const api = window.passvault;
/** 翻译助手（i18n.js 负责具体语言） */
const t = (text, vars) => (window.I18N ? window.I18N.t(text, vars) : String(text));

const APP_VERSION = '2.1.14';

/* ============================== 状态 ============================== */

const state = {
  createMode: false,
  entries: [],
  categories: [],
  mailAccounts: [],
  settings: { autoLockMinutes: 5, clipboardSeconds: 20, glassAlpha: 0.55, theme: 'auto', language: 'zh-Hans' },
  filter: 'all',
  query: '',
  selectedId: null,
  editingId: null,
  editingCategoryId: null,
  view: 'empty',
  deleteArmed: false
};

// 运行平台：'ios' | 'android' | 'web'（启动时从 bridge.info() 读取）
let APP_PLATFORM = 'web';
// 一机一码激活状态（仅安卓版 required=true）
let licenseInfo = { required: false, activated: true, deviceCode: '' };

const FALLBACK_CATEGORIES = [
  { id: 'login', name: '登录' },
  { id: 'card', name: '银行卡' },
  { id: 'note', name: '安全笔记' },
  { id: 'other', name: '自定义' }
];

/** 分类 id → 名称（默认分类名按当前语言显示） */
function categoryName(id) {
  const found = state.categories.find((c) => c.id === id);
  return found ? t(found.name) : t('自定义');
}

const AVATAR_COLORS = [
  '#4A5D6B', '#6B5A48', '#566050', '#6A4F55',
  '#5F5A48', '#47575F'
];

/* ============================== 工具 ============================== */

const $ = (id) => document.getElementById(id);

function show(node) { if (node) node.classList.remove('hidden'); }
function hide(node) { if (node) node.classList.add('hidden'); }

async function call(fn, ...args) {
  const res = await fn(...args);
  if (!res || !res.ok) {
    const err = new Error(res?.error || '操作失败');
    err.code = res?.code;
    throw err;
  }
  return res.data;
}

function toast(message, duration = 2200) {
  const stack = $('toast-stack');
  const node = document.createElement('div');
  node.className = 'toast';
  node.textContent = message;
  stack.appendChild(node);
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 260);
  }, duration);
}

function colorFor(text) {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function initialOf(text) {
  const trimmed = (text || '').trim();
  return trimmed ? [...trimmed][0] : '?';
}

function isPhotoIcon(icon) {
  return typeof icon === 'string' && /^data:image\//i.test(icon);
}

function setAvatar(node, text, icon) {
  const custom = String(icon || '').trim();
  node.classList.remove('has-icon', 'has-photo');
  node.style.background = '';
  node.style.backgroundImage = '';
  if (isPhotoIcon(custom)) {
    // 相册自定义图标：铺满头像圆角方块
    node.textContent = '';
    node.classList.add('has-photo');
    node.style.backgroundImage = `url("${custom}")`;
  } else if (custom) {
    node.textContent = custom;
    node.classList.add('has-icon');
  } else {
    node.textContent = initialOf(text);
  }
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ============================== 玻璃透明度 ============================== */

const GLASS_MIN = 0.08;
const GLASS_MAX = 0.88;

let glassAlphaValue = 0.55;
let wallpaperActive = false;
let currentWallpaper = { kind: 'none' };
/** 防抖保存，拖动滑块时不用每次都写保险库 */
let glassSaveTimer = null;

function applyGlassAlpha(value) {
  const alpha = Math.min(GLASS_MAX, Math.max(GLASS_MIN, Number(value) || 0.55));
  glassAlphaValue = alpha;
  document.documentElement.style.setProperty('--glass-alpha', alpha);

  // 玻璃调得越透，背景越花，字体越容易看不清。
  // 低于阈值时给玻璃面板里的文字加一层白色弥散光晕（见 CSS .glass-lowalpha），
  // 这样玻璃可以很通透，字体在任何壁纸上都保持清晰。
  document.documentElement.classList.toggle('glass-lowalpha', alpha < 0.45);

  // 抽屉（设置 / 邮箱）玻璃浓度联动：和面板同一套逻辑，调多少就是多少。
  // 范围 0.10–0.80：8% 时只有 10% 白（几乎全透，能看清背后壁纸），88% 时 80% 白（磨砂）。
  const drawerAlpha = Math.round((0.10 + ((alpha - 0.08) / 0.80) * 0.70) * 100) / 100;
  document.documentElement.style.setProperty('--drawer-alpha', String(drawerAlpha));
  // 抽屉模糊随浓度联动：低浓度约 9px（壁纸色块清晰可辨，同时把背后列表文字糊掉、避免重影），
  // 高浓度约 15px（磨砂）
  const drawerBlur = Math.round((9 + drawerAlpha * 7) * 10) / 10;
  document.documentElement.style.setProperty('--drawer-blur', `${drawerBlur}px`);

  try {
    // 缓存到本地，这样锁屏界面在解锁前也能用上次的透明度
    localStorage.setItem('passvault.glassAlpha', String(alpha));
  } catch {
    /* 隐私模式下可能不可用，忽略 */
  }
  return alpha;
}

/** 把透明度写回保险库（防抖 300ms）。用户设多少就是多少，绝不改回去。 */
function queueSaveGlassAlpha(alpha) {
  state.settings.glassAlpha = alpha;
  clearTimeout(glassSaveTimer);
  glassSaveTimer = setTimeout(() => {
    call(api.updateSettings, { glassAlpha: alpha }).catch((err) => toast(err.message));
  }, 300);
}

/** 立即落盘（change 事件用，清掉防抖计时器） */
function flushSaveGlassAlpha(alpha) {
  clearTimeout(glassSaveTimer);
  state.settings.glassAlpha = alpha;
  call(api.updateSettings, { glassAlpha: alpha }).catch((err) => toast(err.message));
}

function restoreGlassAlpha() {
  try {
    const saved = localStorage.getItem('passvault.glassAlpha');
    if (saved) applyGlassAlpha(saved);
  } catch {
    /* 忽略 */
  }
}

/* ============================== 主题（浅色 / 深色 / 跟随系统） ============================== */

const THEMES = ['auto', 'light', 'dark'];
const LIST_SIZES = ['standard', 'large', 'xlarge'];
let listSizePref = 'large';

function applyListSize(pref, persist) {
  const size = LIST_SIZES.includes(pref) ? pref : 'large';
  listSizePref = size;
  document.documentElement.setAttribute('data-list-size', size);
  const seg = $('s-list-size-seg');
  if (seg) {
    seg.querySelectorAll('button[data-value]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === size);
    });
  }
  if (persist) {
    state.settings.listSize = size;
    call(api.updateSettings, { listSize: size }).catch(() => {});
  }
  return size;
}

/* ============================== 桌面图标（按系统显示，跟随系统浅色 / 深色） ============================== */

/**
 * 设置 → 外观 → 桌面图标：
 *   - 安卓系统：显示安卓的白色 / 黑色（蓝 X）图标
 *   - 苹果系统：显示苹果的白色 / 黑色（苹果钥匙孔）图标
 * 主屏幕图标本身由系统浅色 / 深色自动切换，这里把两种模式都展示出来。
 */
function syncDesktopIconPreview() {
  const isAndroid = APP_PLATFORM === 'android';
  const box = $('app-icon-preview');
  if (box) box.dataset.platform = isAndroid ? 'android' : 'apple';
  const note = $('app-icon-note');
  if (note) {
    note.textContent = isAndroid
      ? '安卓系统的桌面图标会跟随系统自动切换：浅色模式白底蓝 X，深色模式黑底蓝 X。'
      : '苹果系统的桌面图标会跟随系统自动切换：浅色模式白底黑苹果，深色模式黑底白苹果。';
  }
}

let themePref = 'auto';
const systemDarkQuery = window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : { matches: false, addEventListener: null };

function resolvedTheme() {
  if (themePref === 'dark') return 'dark';
  if (themePref === 'light') return 'light';
  return systemDarkQuery.matches ? 'dark' : 'light';
}

function applyTheme(pref, persist) {
  themePref = THEMES.includes(pref) ? pref : 'auto';
  const theme = resolvedTheme();
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.toggle('theme-dark', theme === 'dark');
  root.style.colorScheme = theme;
  // 状态栏 & 浏览器主题色同步
  try {
    const SB = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
    if (SB && SB.setStyle) SB.setStyle({ style: theme === 'dark' ? 'DARK' : 'LIGHT' });
  } catch { /* 忽略 */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#101013' : '#E8E8E4');
  syncThemeUi();
  if (persist) {
    state.settings.theme = themePref;
    call(api.updateSettings, { theme: themePref }).catch(() => {});
  }
  return theme;
}

function syncThemeUi() {
  const seg = $('s-theme-seg');
  if (seg) updateSegmented(seg, themePref);
}

if (systemDarkQuery && systemDarkQuery.addEventListener) {
  systemDarkQuery.addEventListener('change', () => {
    if (themePref === 'auto') applyTheme('auto', false);
  });
}

/* ============================== 语言 ============================== */

let langPref = 'zh-Hans';

function renderLanguageList() {
  const list = $('lang-list');
  if (!list || !window.I18N) return;
  list.textContent = '';
  for (const lang of window.I18N.LANGS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lang-option' + (lang.id === langPref ? ' active' : '');
    btn.dataset.lang = lang.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', lang.id === langPref ? 'true' : 'false');
    const name = document.createElement('span');
    name.className = 'lang-name';
    name.textContent = lang.name;
    name.dataset.noI18n = '1';
    const check = document.createElement('span');
    check.className = 'lang-check';
    check.setAttribute('aria-hidden', 'true');
    check.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4 L6.6 11.6 L12.8 4.8"/></svg>';
    btn.append(name, check);
    list.appendChild(btn);
  }
}

function applyLanguage(lang, persist) {
  langPref = window.I18N ? window.I18N.setLang(lang) : 'zh-Hans';
  renderLanguageList();
  // 重新渲染依赖语言的动态内容（分类名 / 下拉选项 / 邮箱列表 / 面容文案）
  if (!$('app-view').classList.contains('hidden')) {
    renderCategories();
    renderCategoryOptions();
    renderCounts();
    renderList();
    renderMailList();
    if (state.view === 'detail' && state.selectedId) {
      const entry = state.entries.find((e) => e.id === state.selectedId);
      if (entry) renderDetail(entry);
    }
  }
  syncFaceIdUi();
  if (whatsNewOpen) renderWhatsNew();
  // 设置二级页标题是 t() 动态写入的，切换语言后要同步刷新
  if (typeof activeSection !== 'undefined' && activeSection && activeSection !== 'home' && SETTINGS_SECTIONS[activeSection]) {
    const titleEl = $('settings-page-title');
    if (titleEl) titleEl.textContent = t(SETTINGS_SECTIONS[activeSection].title);
  }
  if (persist) {
    state.settings.language = langPref;
    call(api.updateSettings, { language: langPref }).catch(() => {});
  }
  syncNativeTabBar();
  return langPref;
}

/* ============================== 版本更新内容弹窗 ============================== */

const RELEASE_NOTES = {
  '2.1.14': [
    ['左侧分类抽屉的磨砂玻璃和设计稿一致了', '抽屉面板换成通透的磨砂玻璃：底层的彩色图标和卡片会化成柔和的色块透出来，文字被模糊掉不会叠字；面板四周有高光描边和投影，选中的分类是一颗更清晰的白色玻璃气泡。'],
    ['更新介绍恢复显示，历史内容一并保留', '升级后第一次进入会弹出更新内容（本次更新 + 上次更新），点「知道了」后会接着弹出大更新介绍海报；设置里的「查看更新内容」随时都能打开。']
  ],
  '2.1.13': [
    ['底部导航栏恢复正常大小', '底部导航栏恢复到 66pt 高度、左右各 22pt 边距，三个标签严格等宽；选中的液态玻璃胶囊按单个标签槽位完整显示，点击和拖动切换照常带弹簧动画。图标和文字重新回到最上层，不再发灰、重影或被截断。'],
    ['左侧分类抽屉换回通透的磨砂玻璃', '打开抽屉时底部导航栏会完全隐藏，关掉后自动恢复；抽屉面板改成真正的液态磨砂玻璃，底层内容会化成柔和的色块透出来，文字不会叠在抽屉上；选中的分类气泡更亮、更立体。'],
    ['加号球拖动不再乱跳、打开侧边栏不再闪黑边', '按住右侧加号球拖动时位置跟手、不再跳动；打开左侧抽屉时页面不再缩一下再弹回，也不会露出黑边。']
  ],
  '2.1.10': [
    ['桌面图标会跟着系统变白 / 变黑', '「设置 → 外观 → 桌面图标」里能看到当前系统的主屏幕图标：安卓是蓝 X 图标，苹果是苹果钥匙孔图标。图标会跟随手机系统的浅色 / 深色自动切换：浅色模式白底、深色模式黑底，不用自己手动改。'],
    ['新版本大更新介绍', '升级后第一次打开，更新内容弹窗点「知道了」之后，会接着弹出新版本的大更新介绍海报；看完再点一次「知道了」，以后就不会再弹出了。']
  ],
  '2.1.9': [
    ['列表显示变大，还能在设置里调', '列表里每条记录的头像、标题和副标题都放大了，默认「大」接近苹果自带密码 App 的显示效果，一眼更好认；想改大小可以到「设置 → 外观 → 列表显示大小」里选标准 / 大 / 超大，切换马上生效并会记住。'],
    ['每条记录可以从相册选自定义图标', '新建或编辑记录时，标题下面多了「图标」一栏：点「从相册选择」挑一张图片，会自动裁成正方形并压缩保存，列表和详情页都会显示这张图当图标；不选就用标题首字母，也可以点「清除图标」换回首字母，编辑时会自动带出原来的图标。'],
    ['顶部搜索栏、菜单和加号改成系统原生玻璃控件', '在 iPhone 上，顶部搜索框、左上角菜单圆球和右侧加号圆球不再由网页绘制，而是用手机系统的原生控件重做，系统版本够新时直接用苹果官方的透明液态玻璃材质，和底部导航栏是同一套效果。功能没变：点菜单打开分类，输入关键词照样筛选列表，点加号还是新建记录；加号球依然可以按住拖动，松手会弹到屏幕边缘。'],
    ['左侧分类抽屉换成液态玻璃，并支持手指拖动', '从屏幕最左边向右滑就能拉出分类抽屉，面板会跟着手指走；打开后按住面板往右拖可以关掉，拖到边界会有回弹阻尼，松手按拖动距离和速度自动决定打开还是关闭。抽屉打开时主页面会轻轻缩小并变暗变模糊，抽屉本身保持清晰通透的玻璃质感；选中的分类变成一颗凸起的玻璃小胶囊，点一下或按住上下滑过分类都能切换，点铅笔改名字、点 × 删除、点「＋ 新建分类」都照常可用；打开抽屉时底部导航栏会自动让开，关掉后恢复。'],
    ['底部导航栏更贴底，页面不再被截断', '底部导航栏往下挪了一点，正好停在屏幕底部横条上方，高度也收窄了，看起来更紧凑；原来的白色列表卡片现在一直铺到屏幕最底下，导航栏像一块玻璃浮在内容上面，后面能隐约看到列表，不再悬在一片空白灰底上。滑到最底部时，最后一条记录会完整露在导航栏上方，不会被挡住，平时也不会多出一大片空白。'],
    ['切换页面更顺滑，不再左右翻页', '点击底部「列表 / 邮箱 / 设置」或者在导航栏上左右滑动时，页面改成快速淡入淡出、轻微放大浮现，不再有左右滑动翻页、翻书或水波纹的效果，用起来像在 App Store 里点底部标签一样干脆。每个页面都会记住你看到哪儿、停在哪一层，切回来还在原来的位置，不会重新加载或闪白。'],
    ['按钮和搜索框换成了透明玻璃质感', '没有新增任何按钮或栏，只是把原来就有的搜索框、左上角菜单圆球、右侧加号圆球和底部导航栏换成了透明的玻璃质感，看起来更通透。搜索框还是原来的“搜索标题、账号、网址”，底部还是原来的「列表 / 邮箱 / 设置」三个入口，位置和功能都没变；之前多出来的示例工具栏和重复导航栏已经去掉了。'],
    ['页面和底部导航栏会互相配合', '点底部导航栏可以切换「列表 / 邮箱 / 设置」；打开某条记录、编辑内容或锁屏时，导航栏会自动隐藏，不挡操作；弹出更新说明时也会先藏起来，关掉后再出现。'],
    ['弹出键盘时登录页不再被挤小', '以前一弹出输入法，登录页的图标会缩起来、输入框往上跳；现在键盘只是浮在下面，登录页保持原样，输入密码时更稳、更顺手。'],
    ['解锁动画更自然', '解锁成功时，锁头弹开、登录框轻轻放大淡出，键盘也跟着收起，整个登录页一起平滑过渡到列表，不会突然跳一下。'],
    ['指纹解锁的手机用指纹图标', '用指纹解锁的手机，锁屏上的解锁按钮会显示指纹图案，不再一律显示人脸图案。'],
    ['底部导航栏更好看', '手机底部的导航栏重新做成了悬浮的玻璃胶囊，选中的那一项会像一颗小胶囊浮起来，切换时更顺滑、有点弹性。'],
    ['换壁纸后重开 App 不会丢失', '以前设置完壁纸，退出再打开可能会变回默认；现在壁纸会单独保存，重新打开 App 会自动恢复上次的壁纸和模糊程度。'],
    ['更新说明会保留历史内容', '每次升级弹出的更新说明，会同时显示这次和上次的更新内容，并标明作者。'],
    ['页面切换更干净', '在列表、邮箱、设置之间切换时，新页面只出现一次，不再两个页面叠在一起滑动。'],
    ['新建记录可以当场起分类名', '新建记录时分类选「自定义」，会直接出现输入框，可以马上给新分类起名字。'],
    ['白天 / 黑夜模式', '在“设置 → 外观”里可以选择浅色、深色，或者跟随手机系统，手机切到深色时 App 会自动变暗。'],
    ['支持五种界面语言', '在“设置 → 语言”里可以选简体中文、繁體中文、日本語、English、한국어，默认简体中文，切换后马上生效。'],
    ['更新内容弹窗', '每次升级到新版本，打开 App 都会弹出这次的更新内容，点「知道了」后就不再重复显示。'],
    ['加号玻璃球更通透', '悬浮的加号球降低了白度、加强了毛玻璃模糊，看起来像一颗真正透光的玻璃珠。'],
    ['自动面容 / 指纹解锁', '开启面容或指纹解锁后，打开 App 会自动弹出验证，也可以随时改用主密码输入。'],
    ['登录界面更饱满', '登录页重新排布：顶部是品牌区，底部是安全特性标签，看起来不再空荡荡。'],
    ['视觉效果开关都生效', '“极光背景、卡片 3D 倾斜、密码显影、操作音效”这四个开关都调整好了，打开就能看到 / 听到变化。']
  ]
};

// 本次更新 + 上次更新，分两组展示
const RELEASE_GROUPS = [
  { v: '2.1.14', label: '本次更新' },
  { v: '2.1.13', label: '上次更新' }
];

// 当前版本对应的更新内容版本：如果当前版本没单独写条目（只做了小优化），
// 回退到最近一个有内容的版本，保证「更新内容」按钮和登录后的更新介绍永远不会打不开
function releaseNotesVersion() {
  if (Array.isArray(RELEASE_NOTES[APP_VERSION]) && RELEASE_NOTES[APP_VERSION].length) return APP_VERSION;
  const g = RELEASE_GROUPS.find((x) => Array.isArray(RELEASE_NOTES[x.v]) && RELEASE_NOTES[x.v].length);
  if (g) return g.v;
  return Object.keys(RELEASE_NOTES).find((k) => Array.isArray(RELEASE_NOTES[k]) && RELEASE_NOTES[k].length) || '';
}

let whatsNewOpen = false;
let majorUpdateOpen = false;
let seenVersion = '';
let seenMajorUpdate = '';
let bioAutoPrompted = false;
let bioAutoTimer = 0;

function renderWhatsNew() {
  const list = $('wn-list');
  if (!list) return;
  list.textContent = '';
  const sub = $('wn-sub');
  if (sub) sub.textContent = t('新版本 {v} 已就绪，下面是这次的更新内容。', { v: APP_VERSION });
  const author = $('wn-author');
  if (author) author.textContent = '—— 作者(Cai)';
  const groups = RELEASE_GROUPS.filter((g) => Array.isArray(RELEASE_NOTES[g.v]) && RELEASE_NOTES[g.v].length);
  let order = 0;
  groups.forEach((group) => {
    const head = document.createElement('div');
    head.className = 'wn-group';
    const ver = document.createElement('span');
    ver.className = 'wn-ver';
    ver.textContent = `v${group.v}`;
    const lab = document.createElement('span');
    lab.className = 'wn-group-label';
    lab.textContent = t(group.label);
    head.append(ver, lab);
    list.appendChild(head);
    RELEASE_NOTES[group.v].forEach(([title, desc], i) => {
      const item = document.createElement('div');
      item.className = 'wn-item';
      item.style.animationDelay = `${Math.min(order++, 12) * 30}ms`;
      const num = document.createElement('span');
      num.className = 'wn-num';
      num.textContent = String(i + 1);
      const text = document.createElement('div');
      text.className = 'wn-text';
      const h = document.createElement('h4');
      h.textContent = title;
      const p = document.createElement('p');
      p.textContent = desc;
      text.append(h, p);
      item.append(num, text);
      list.appendChild(item);
    });
  });
}

function showWhatsNew() {
  if (!releaseNotesVersion()) return;
  whatsNewOpen = true;
  // 弹窗显示时隐藏底部悬浮导航栏（原生 + 网页降级），关闭后恢复
  document.documentElement.classList.add('wn-open');
  syncNativeTabBar();
  renderWhatsNew();
  show($('whats-new-modal'));
  const body = $('wn-list');
  if (body) body.scrollTop = 0;
}

function closeWhatsNew(save) {
  if (!whatsNewOpen) return;
  whatsNewOpen = false;
  document.documentElement.classList.remove('wn-open');
  hide($('whats-new-modal'));
  syncNativeTabBar();
  if (save && seenVersion !== APP_VERSION) {
    seenVersion = APP_VERSION;
    call(api.updateSettings, { seenVersion: APP_VERSION }).catch(() => {});
  }
  // 更新内容点「知道了」后，继续弹出新版本大更新介绍海报（只弹一次）
  if (save && showMajorUpdate()) return;
  // 更新弹窗关掉后，再自动弹出面容 / 指纹验证
  scheduleAutoBioPrompt();
}

/* ============================== 新版本大更新介绍海报 ============================== */

// 大更新介绍海报（2.1.10 做的图）：每次升级后的更新内容之后展示一次
const MAJOR_UPDATE_POSTERS = ['2.1.10'];

function showMajorUpdate() {
  if (!MAJOR_UPDATE_POSTERS.length) return false;
  if (seenMajorUpdate === APP_VERSION) return false;
  majorUpdateOpen = true;
  document.documentElement.classList.add('wn-open');
  syncNativeTabBar();
  show($('major-update-modal'));
  const sc = $('mu-scroll');
  if (sc) sc.scrollTop = 0;
  return true;
}

function closeMajorUpdate(save) {
  if (!majorUpdateOpen) return;
  majorUpdateOpen = false;
  hide($('major-update-modal'));
  document.documentElement.classList.remove('wn-open');
  syncNativeTabBar();
  if (save && seenMajorUpdate !== APP_VERSION) {
    seenMajorUpdate = APP_VERSION;
    call(api.updateSettings, { seenMajorUpdate: APP_VERSION }).catch(() => {});
  }
  // 海报关掉后，再自动弹出面容 / 指纹验证
  scheduleAutoBioPrompt();
}

function maybeShowWhatsNew() {
  if (!releaseNotesVersion()) return false;
  if (seenVersion === APP_VERSION) return false;
  showWhatsNew();
  return true;
}

/* ============================== 自动面容 / 指纹解锁 ============================== */

function scheduleAutoBioPrompt() {
  clearTimeout(bioAutoTimer);
  if (bioAutoPrompted) return;
  if (state.createMode) return;
  if (!$('lock-view') || $('lock-view').classList.contains('hidden')) return;
  if (whatsNewOpen || majorUpdateOpen) return;
  if (!(faceIdStatus.enabled && faceIdStatus.available)) return;
  bioAutoTimer = setTimeout(() => {
    if (bioAutoPrompted) return;
    if (whatsNewOpen || majorUpdateOpen) return;
    if (!$('lock-view') || $('lock-view').classList.contains('hidden')) return;
    if (!(faceIdStatus.enabled && faceIdStatus.available)) return;
    bioAutoPrompted = true;
    handleFaceIdUnlock();
  }, 460);
}

/** 用户主动碰了主密码输入框：这次锁屏就不再自动弹生物识别 */
function cancelPendingAutoBio() {
  clearTimeout(bioAutoTimer);
  if (!bioAutoPrompted) bioAutoPrompted = true;
}

/* ============================== 密码强度 ============================== */

function estimateStrength(password) {
  if (!password) return { bits: 0, level: 0, label: '' };

  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 32;

  const bits = password.length * Math.log2(Math.max(pool, 2));
  const unique = new Set(password).size;
  // 大量重复字符（如 aaaaaaaa）实际强度远低于公式值
  const penalty = unique / password.length < 0.5 ? bits * 0.6 : bits;

  let level;
  let label;
  if (penalty < 40) { level = 1; label = '很弱'; }
  else if (penalty < 60) { level = 2; label = '弱'; }
  else if (penalty < 80) { level = 3; label = '一般'; }
  else if (penalty < 100) { level = 4; label = '强'; }
  else { level = 5; label = '很强'; }

  return { bits: Math.round(penalty), level, label };
}

// 强度色也压低饱和度，避免在一片暖灰里跳出一根荧光绿
const STRENGTH_COLORS = ['#E7E5E0', '#A33A32', '#B0713A', '#8A7A2E', '#4F7A5E', '#3D6B52'];

function renderStrength(password, fillEl, labelEl) {
  const wrapper = fillEl.closest('.strength');
  const root = document.documentElement;

  // 没输入时不显示空进度条，否则看着像一条莫名其妙的分割线
  if (!password) {
    if (wrapper) wrapper.classList.add('is-empty');
    fillEl.style.width = '0';
    labelEl.textContent = '';
    root.style.setProperty('--aurora-color', 'rgba(255,255,255,0.95)');
    root.style.setProperty('--aurora-color2', 'rgba(150,160,178,0.42)');
    return;
  }
  if (wrapper) wrapper.classList.remove('is-empty');

  const { level, label } = estimateStrength(password);
  fillEl.style.width = `${(level / 5) * 100}%`;
  fillEl.style.background = STRENGTH_COLORS[level];
  labelEl.textContent = label;
  labelEl.style.color = level ? STRENGTH_COLORS[level] : '';

  // 极光背景固定为中性白色柔光：界面不掺任何色相（强度色只用于密码强度条本身）
  root.style.setProperty('--aurora-color', 'rgba(255,255,255,0.95)');
  root.style.setProperty('--aurora-color2', 'rgba(150,160,178,0.42)');
}

/* ============================== 视觉效果（视觉玩具） ============================== */

const EFFECTS_DEFAULTS = {
  aurora: true,
  auroraLevel: 40,
  tilt: true,
  tiltDeg: 6,
  reveal: true,
  sound: false,
  soundVolume: 50
};
let effects = { ...EFFECTS_DEFAULTS };
let lastTiltEl = null;
let audioCtx = null;

function saveEffects() {
  try { localStorage.setItem('passvault.effects', JSON.stringify(effects)); } catch { /* 忽略 */ }
}

function applyEffects() {
  const root = document.documentElement;
  root.classList.toggle('effects-aurora', !!effects.aurora);
  root.classList.toggle('effects-tilt', !!effects.tilt);
  root.style.setProperty('--aurora-opacity', String((Number(effects.auroraLevel) || 0) / 100));
}

function loadEffects() {
  try {
    const saved = JSON.parse(localStorage.getItem('passvault.effects') || 'null');
    if (saved && typeof saved === 'object') effects = { ...EFFECTS_DEFAULTS, ...saved };
  } catch { /* 忽略 */ }

  const setSwitch = (id, v) => { const el = $(id); if (el) el.setAttribute('aria-checked', String(!!v)); };
  setSwitch('fx-aurora-toggle', effects.aurora);
  setSwitch('fx-tilt-toggle', effects.tilt);
  setSwitch('fx-reveal-toggle', effects.reveal);
  setSwitch('fx-sound-toggle', effects.sound);

  const setSlider = (id, outId, v, suffix) => {
    const el = $(id); if (el) el.value = String(v);
    const o = $(outId); if (o) o.textContent = v + suffix;
  };
  setSlider('fx-aurora', 'fx-aurora-out', effects.auroraLevel, '%');
  setSlider('fx-tilt', 'fx-tilt-out', effects.tiltDeg, '°');
  setSlider('fx-sound', 'fx-sound-out', effects.soundVolume, '%');

  applyEffects();
}

function bindEffectControls() {
  const bindToggle = (id, key) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('click', () => {
      effects[key] = !effects[key];
      el.setAttribute('aria-checked', String(effects[key]));
      saveEffects();
      applyEffects();
      playSound(effects[key] ? 'on' : 'off');
    });
  };
  bindToggle('fx-aurora-toggle', 'aurora');
  bindToggle('fx-tilt-toggle', 'tilt');
  bindToggle('fx-reveal-toggle', 'reveal');
  bindToggle('fx-sound-toggle', 'sound');

  const bindSlider = (id, key, outId, suffix) => {
    const el = $(id);
    const o = $(outId);
    if (!el) return;
    el.addEventListener('input', () => {
      effects[key] = Number(el.value);
      if (o) o.textContent = el.value + suffix;
      saveEffects();
      applyEffects();
    });
  };
  bindSlider('fx-aurora', 'auroraLevel', 'fx-aurora-out', '%');
  bindSlider('fx-tilt', 'tiltDeg', 'fx-tilt-out', '°');
  bindSlider('fx-sound', 'soundVolume', 'fx-sound-out', '%');

  installTilt();
}

/* 列表卡片 3D 倾斜：跟指针微倾斜 */
const TILT_SELECTOR = '.entry-item, .detail-card, .settings-card, .mail-item, .quick-chip';

function installTilt() {
  document.addEventListener('pointermove', (e) => {
    if (!document.documentElement.classList.contains('effects-tilt')) {
      if (lastTiltEl) { lastTiltEl.classList.remove('tilting'); lastTiltEl = null; }
      return;
    }
    const item = e.target && e.target.closest ? e.target.closest(TILT_SELECTOR) : null;
    if (lastTiltEl && lastTiltEl !== item) lastTiltEl.classList.remove('tilting');
    lastTiltEl = item;
    if (!item) return;
    const r = item.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    const deg = Number(effects.tiltDeg) || 0;
    item.style.setProperty('--tilt-x', `${(-py * deg).toFixed(2)}deg`);
    item.style.setProperty('--tilt-y', `${(px * deg).toFixed(2)}deg`);
    item.classList.add('tilting');
  }, { passive: true });
}

/* 音效：Web Audio 合成，无需音频文件 */
function playSound(kind) {
  if (!effects.sound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = audioCtx || new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const vol = (Number(effects.soundVolume) || 0) / 100 * 0.5;
    const tones = {
      unlock: [[520, 0], [780, 0.08]],
      copy: [[680, 0]],
      del: [[300, 0], [220, 0.07]],
      on: [[600, 0]],
      off: [[400, 0]]
    };
    const seq = tones[kind] || tones.copy;
    for (const [freq, delay] of seq) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(vol || 0.0001, now + delay + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.16);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now + delay);
      osc.stop(now + delay + 0.18);
    }
  } catch { /* 忽略 */ }
}

/* ============================== 锁屏 ============================== */

/** 锁屏提交按钮的加载态（转圈 + 文案） */
function setLockButtonLoading(loading, label) {
  const btn = $('lock-submit');
  const labelEl = $('lock-submit-label');
  if (labelEl) labelEl.textContent = label;
  btn.classList.toggle('loading', loading);
  btn.disabled = loading;
}

/** 密码错误：卡片左右抖动 */
function shakeLockCard() {
  const card = document.querySelector('.lock-card');
  if (!card) return;
  card.classList.remove('shake');
  void card.offsetWidth; // 强制重排，让动画能重新触发
  card.classList.add('shake');
}

/** 解锁成功：锁梁弹开 + 卡片淡出，返回一个等动画播完的 Promise */
/** 收起键盘：解锁动画播放时不希望键盘还占着下半屏 */
function dismissKeyboard() {
  try {
    const ae = document.activeElement;
    if (ae && typeof ae.blur === 'function') ae.blur();
  } catch { /* 忽略 */ }
  try {
    const K = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Keyboard;
    if (K && typeof K.hide === 'function') {
      const r = K.hide();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    }
  } catch { /* 忽略 */ }
}

function playUnlockAnimation() {
  dismissKeyboard();
  const lockView = $('lock-view');
  if (lockView) lockView.classList.add('unlocking');
  $('lock-logo').classList.add('unlocking');
  const card = document.querySelector('.lock-card');
  if (card) card.classList.add('done');
  return new Promise((resolve) => setTimeout(resolve, 460));
}

/* ---------- 面容解锁（Face ID / Touch ID） ---------- */

let faceIdStatus = { supported: false, available: false, biometryType: 'none', enabled: false };
let faceIdConfirmOpen = false;

function faceIdLabel() {
  if (APP_PLATFORM === 'android') {
    if (faceIdStatus.biometryType === 'face') return t('面容');
    if (faceIdStatus.biometryType === 'touch') return t('指纹');
    return t('指纹 / 面容');
  }
  return faceIdStatus.biometryType === 'touch' ? t('触控 ID') : t('面容 ID');
}

async function refreshFaceIdStatus() {
  try {
    const res = await api.biometricStatus();
    if (res && res.ok && res.data) faceIdStatus = res.data;
  } catch {
    /* 浏览器或旧环境没有该插件，保持不可用状态 */
  }
  syncFaceIdUi();
  return faceIdStatus;
}

/** 同步锁屏按钮 + 设置页开关与提示 */
function syncFaceIdUi() {
  const isAnd = APP_PLATFORM === 'android';
  const bioText = faceIdLabel();
  const iosTouch = !isAnd && faceIdStatus.biometryType === 'touch';
  const btn = $('btn-faceid');
  if (btn) {
    const showOnLock =
      !state.createMode &&
      $('lock-view') && !$('lock-view').classList.contains('hidden') &&
      faceIdStatus.enabled && faceIdStatus.available;
    btn.classList.toggle('hidden', !showOnLock);
    // 指纹机型（Touch ID / 安卓指纹）显示指纹图标，面容机型显示面容图标
    const isTouch =
      faceIdStatus.biometryType === 'touch' ||
      (isAnd && faceIdStatus.biometryType !== 'face');
    const faceIcon = $('faceid-icon-face');
    const touchIcon = $('faceid-icon-touch');
    if (faceIcon) faceIcon.classList.toggle('hidden', isTouch);
    if (touchIcon) touchIcon.classList.toggle('hidden', !isTouch);
    btn.classList.toggle('is-touch', isTouch);
    btn.dataset.bio = isTouch ? 'touch' : 'face';
    const labelText = isAnd
      ? t('使用{name}解锁', { name: bioText })
      : isTouch ? t('使用触控 ID 解锁') : t('使用面容解锁');
    btn.setAttribute('aria-label', labelText);
    const label = $('faceid-label');
    if (label) label.textContent = labelText;
  }
  // 设置页标题 / 名称也跟着生物识别类型走（指纹机型不再写「面容」）
  if (!isAnd && faceIdStatus.supported) {
    const isTouch = faceIdStatus.biometryType === 'touch';
    const title = $('faceid-section-title');
    if (title) title.textContent = isTouch ? t('触控 ID 解锁') : t('面容解锁');
    const name = $('faceid-name');
    if (name) name.textContent = isTouch ? t('触控 ID 解锁（Touch ID）') : t('面容解锁（Face ID）');
  } else if (isAnd && faceIdStatus.supported) {
    const title = $('faceid-section-title');
    if (title) {
      title.textContent =
        faceIdStatus.biometryType === 'touch' ? t('指纹解锁')
          : faceIdStatus.biometryType === 'face' ? t('面容解锁')
            : t('生物识别解锁');
    }
    const name = $('faceid-name');
    if (name) {
      name.textContent =
        faceIdStatus.biometryType === 'touch' ? t('指纹解锁')
          : faceIdStatus.biometryType === 'face' ? t('面容解锁')
            : t('指纹 / 面容解锁');
    }
  }

  const sw = $('s-faceid-toggle');
  if (sw) {
    setSwitch(sw, !!faceIdStatus.enabled);
    sw.classList.toggle('disabled', !faceIdStatus.available);
  }
  const hint = $('faceid-hint');
  if (hint) {
    if (!faceIdStatus.supported) {
      hint.textContent = isAnd
        ? t('仅在安卓原生 App 中可用（需设备支持指纹或面容并已录入）。')
        : iosTouch
          ? t('仅在 iPhone 原生 App 中可用（需设备支持触控 ID 并已录入）。')
          : t('仅在 iPhone 原生 App 中可用（需设备支持面容 ID 并已录入）。');
    } else if (!faceIdStatus.available) {
      hint.textContent = faceIdStatus.errorCode === '3'
        ? (isAnd
            ? t('尚未录入指纹或面容：请先在系统「设置 → 安全」中录入。')
            : iosTouch
              ? t('尚未录入指纹：请先在系统「设置 → 触控 ID 与密码」中录入。')
              : t('尚未录入面容：请先在系统「设置 → 面容 ID 与密码」中录入。'))
        : (isAnd
            ? t('此设备暂不可用生物识别解锁（可能未设置锁屏密码或未录入指纹/面容）。')
            : iosTouch
              ? t('此设备暂不可用触控 ID 解锁（可能未设置锁屏密码）。')
              : t('此设备暂不可用面容解锁（可能未设置锁屏密码）。'));
    } else if (faceIdStatus.enabled) {
      hint.textContent = t('已开启：锁屏时可以用{name}快速解锁保险库。', { name: bioText });
    } else {
      hint.textContent = isAnd
        ? t('开启后，锁屏时验证指纹或面容即可解锁保险库，主密码仍可随时使用。')
        : iosTouch
          ? t('开启后，锁屏时验证指纹即可解锁保险库，主密码仍可随时使用。')
          : t('开启后，锁屏时刷一下脸即可解锁保险库，主密码仍可随时使用。');
    }
  }
  const note = $('faceid-note');
  if (note && !isAnd) {
    note.textContent = iosTouch
      ? t('主密码会保存在这台 iPhone 的 Keychain 里，只有通过触控 ID 验证后才会取出用于解锁；关闭触控 ID 解锁或修改主密码时会自动更新。')
      : t('主密码会保存在这台 iPhone 的 Keychain 里，只有通过面容验证后才会取出用于解锁；关闭面容解锁或修改主密码时会自动更新。');
  }
  const confirm = $('faceid-confirm');
  if (confirm) confirm.classList.toggle('hidden', !(faceIdConfirmOpen && !faceIdStatus.enabled));

  // 锁屏可见且已开启生物识别：自动弹出一次验证（每次锁屏只自动弹一次）
  scheduleAutoBioPrompt();
}

async function handleFaceIdUnlock() {
  const btn = $('btn-faceid');
  if (!btn || btn.disabled) return;
  const errorBox = $('lock-error');
  hide(errorBox);
  btn.disabled = true;
  btn.classList.add('loading');
  try {
    const res = await call(api.biometricUnlock);
    if (res && res.canceled) return;
    playSound('unlock');
    await playUnlockAnimation();
    await enterApp();
  } catch (err) {
    errorBox.textContent = err.message;
    show(errorBox);
    shakeLockCard();
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
  }
}

async function handleFaceIdEnable() {
  const input = $('s-faceid-pw');
  const pw = input.value;
  if (!pw) {
    toast('请输入当前主密码');
    input.focus();
    return;
  }
  const btn = $('btn-faceid-enable');
  btn.disabled = true;
  try {
    await call(api.biometricEnable, pw);
    state.settings.biometric = true;
    faceIdStatus.enabled = true;
    faceIdConfirmOpen = false;
    input.value = '';
    await refreshFaceIdStatus();
    toast(t('{name}解锁已开启', { name: faceIdLabel() }));
  } catch (err) {
    toast(err.message);
    input.select();
  } finally {
    btn.disabled = false;
  }
}

async function initLockView() {
  const status = await call(api.status);

  // 渲染层重载（崩溃恢复等）时，主进程可能还保持着解锁状态，直接进主界面
  if (status.unlocked) {
    await enterApp();
    return;
  }

  state.createMode = !status.exists;
  bioAutoPrompted = false;

  if (state.createMode) {
    $('lock-subtitle').textContent = t('第一次使用 · 设置你的主密码');
    $('lock-submit-label').textContent = t('创建保险库');
    show($('confirm-group'));
    show($('lock-warning'));
    $('lock-warning').textContent = t(
      '主密码不会被保存在任何地方，忘记它数据就无法恢复。建议用一句只有你记得的长句子。'
    );
  } else {
    $('lock-subtitle').textContent = t('本地加密 · 主密码只有你知道');
    $('lock-submit-label').textContent = t('解锁');
    hide($('confirm-group'));
    hide($('lock-warning'));
  }

  hide($('lock-error'));
  $('master-password').value = '';
  $('master-confirm').value = '';
  await refreshFaceIdStatus();
  $('master-password').focus();
}

async function handleLockSubmit(event) {
  event.preventDefault();

  const password = $('master-password').value;
  const confirm = $('master-confirm').value;
  const errorBox = $('lock-error');

  const showError = (msg) => {
    errorBox.textContent = msg;
    show(errorBox);
    shakeLockCard();
  };

  hide(errorBox);

  if (!password) return showError(t('请输入主密码'));

  if (state.createMode) {
    if (password.length < 8) return showError(t('主密码至少 8 位'));
    if (password !== confirm) return showError(t('两次输入的主密码不一致'));

    setLockButtonLoading(true, t('正在创建…'));
    try {
      await call(api.create, password);
      await playUnlockAnimation();
      await enterApp();
    } catch (err) {
      showError(err.message);
    } finally {
      setLockButtonLoading(false, state.createMode ? t('创建保险库') : t('解锁'));
    }
    return;
  }

  setLockButtonLoading(true, t('正在解密…'));
  try {
    await call(api.unlock, password);
    playSound('unlock');
    await playUnlockAnimation();
    await enterApp();
  } catch (err) {
    showError(err.message);
    $('master-password').value = '';
    $('master-password').focus();
  } finally {
    setLockButtonLoading(false, t('解锁'));
  }
}

function showLockView(reason) {
  state.entries = [];
  state.selectedId = null;
  state.editingId = null;
  state.view = 'empty';
  state.deleteArmed = false;
  // 保险库已经存在，之后永远是解锁模式
  state.createMode = false;

  hide($('app-view'));
  $('app-view').classList.remove('sidebar-open', 'detail-open');
  // 锁屏后重置设置/邮箱 Tab 的二级页面，解锁回到各自首页
  if (activeSection !== 'home') setSettingsSection('home');
  if ($('mail-editor') && !$('mail-editor').classList.contains('hidden')) closeMailEditor();
  closeSettings();
  closeMailDrawer();
  setActiveTab('list');
  show($('lock-view'));
  $('lock-view').classList.remove('unlocking');
  const lockCardEl = document.querySelector('.lock-card');
  if (lockCardEl) lockCardEl.classList.remove('done', 'shake');
  $('lock-view').scrollLeft = 0; // 重新锁屏时归零横向滚动，避免聚焦输入框把整页顶偏

  // 重置上次的解锁动画状态
  bioAutoPrompted = false;
  clearTimeout(bioAutoTimer);
  $('lock-submit-label').textContent = t('解锁');
  setLockButtonLoading(false, t('解锁'));
  $('lock-logo').classList.remove('unlocking');
  const lockCard = document.querySelector('.lock-card');
  if (lockCard) lockCard.classList.remove('done', 'shake');

  hide($('confirm-group'));
  hide($('lock-warning'));
  $('master-confirm').value = '';

  if (reason === 'idle') {
    $('lock-subtitle').textContent = t('闲置超时，已自动锁定');
  } else if (reason === 'imported') {
    $('lock-subtitle').textContent = t('已导入备份，请用该备份的主密码解锁');
  } else {
    $('lock-subtitle').textContent = t('本地加密 · 主密码只有你知道');
  }

  $('master-password').value = '';
  $('master-confirm').value = '';
  hide($('lock-error'));
  document.documentElement.classList.remove('kb-open');
  $('lock-view').style.setProperty('--kb-lift', '0px');
  $('lock-view').style.setProperty('--kb-scale', '1');
  refreshFaceIdStatus();
  syncNativeTabBar();
  setTimeout(() => $('master-password').focus(), 50);
}

/* ============================== 一机一码激活（仅安卓版） ============================== */

function setActivateLoading(loading) {
  const btn = $('act-submit');
  if (!btn) return;
  btn.classList.toggle('loading', loading);
  btn.disabled = loading;
  const label = $('act-submit-label');
  if (label) label.textContent = loading ? '正在验证…' : '激活';
}

async function showActivateView() {
  hide($('lock-view'));
  hide($('app-view'));
  show($('activate-view'));
  const codeEl = $('act-device-code');
  if (codeEl) codeEl.textContent = licenseInfo.deviceCode || '—';
  const input = $('act-code');
  if (input) input.value = '';
  hide($('act-error'));
  setActivateLoading(false);
  syncNativeTabBar();
}

async function handleActivateSubmit(event) {
  event.preventDefault();
  const errorBox = $('act-error');
  const input = $('act-code');
  const code = input ? input.value : '';
  hide(errorBox);
  if (!String(code || '').trim()) {
    errorBox.textContent = '请粘贴激活码';
    show(errorBox);
    return;
  }
  setActivateLoading(true);
  try {
    const res = await call(api.licenseActivate, code);
    licenseInfo = {
      required: true,
      activated: true,
      deviceCode: (res && res.deviceCode) || licenseInfo.deviceCode
    };
    hide($('activate-view'));
    show($('lock-view'));
    playSound('unlock');
    toast('激活成功');
    await initLockView();
  } catch (err) {
    errorBox.textContent = err.message;
    show(errorBox);
  } finally {
    setActivateLoading(false);
  }
}

async function handleCopyDeviceCode() {
  const code = licenseInfo.deviceCode || '';
  if (!code) return;
  try {
    await call(api.copy, code);
    playSound('copy');
    toast('设备码已复制');
  } catch {
    toast('复制失败');
  }
}

/* ============================== 安卓平台适配 ============================== */

/** 安卓端替换 iOS 专属文案（面容解锁 → 生物识别、显示设备码） */
function applyPlatformTexts() {
  if (APP_PLATFORM !== 'android') return;
  document.documentElement.classList.add('platform-android');
  const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  set('faceid-section-title', '生物识别解锁');
  set('faceid-name', '指纹 / 面容解锁');
  set('faceid-hint', '开启后，锁屏时验证指纹或面容即可解锁保险库。');
  set('faceid-note', '主密码会用这台手机的 Android Keystore 加密保存，只有通过指纹或面容验证后才会取出用于解锁；关闭生物识别解锁或修改主密码时会自动更新。');
  const dt = $('about-device-dt');
  const dd = $('about-device-dd');
  if (dt) show(dt);
  if (dd) {
    dd.textContent = licenseInfo.deviceCode || '—';
    show(dd);
  }
}

/** 安卓实体/手势返回键：按当前最上层界面逐级返回，主界面时退出 */
function handleAndroidBack() {
  const exitApp = () => {
    try {
      const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (AppP && AppP.exitApp) AppP.exitApp();
    } catch { /* 忽略 */ }
  };
  if ($('activate-view') && !$('activate-view').classList.contains('hidden')) { exitApp(); return; }
  if (!$('lock-view').classList.contains('hidden')) { exitApp(); return; }

  if ($('mail-editor') && !$('mail-editor').classList.contains('hidden')) { closeMailEditor(); return; }
  if ($('mail-drawer').classList.contains('open')) { closeMailDrawer(); return; }
  if ($('settings-drawer').classList.contains('open')) {
    if (typeof activeSection !== 'undefined' && activeSection !== 'home') setSettingsSection('home');
    else closeSettings();
    return;
  }
  if ($('app-view').classList.contains('sidebar-open')) { closeSidebar(); return; }
  if ($('entry-form') && !$('entry-form').classList.contains('hidden')) {
    if (state.selectedId) selectEntry(state.selectedId);
    else showEmptyState();
    return;
  }
  if ($('detail-view') && !$('detail-view').classList.contains('hidden')) { showEmptyState(); return; }
  if (!$('app-view').classList.contains('hidden')) {
    // 主界面：回到列表 tab 后再按一次退出
    if (state.filter !== 'all' || state.query) {
      state.filter = 'all';
      state.query = '';
      const search = $('search');
      if (search) search.value = '';
      setActiveTab('list');
      renderCategories();
      renderList();
      return;
    }
    exitApp();
    return;
  }
  exitApp();
}

function bindAndroidBack() {
  if (APP_PLATFORM !== 'android') return;
  try {
    const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (!AppP || !AppP.addListener) return;
    AppP.addListener('backButton', () => handleAndroidBack());
  } catch { /* 忽略 */ }
}

/* ============================== 进入主界面 ============================== */

async function enterApp() {
  const data = await call(api.getData);
  state.entries = data.entries || [];
  state.categories =
    Array.isArray(data.categories) && data.categories.length
      ? data.categories
      : FALLBACK_CATEGORIES.map((c) => ({ ...c }));
  state.mailAccounts = Array.isArray(data.mailAccounts) ? data.mailAccounts : [];
  state.settings = { glassAlpha: 0.55, theme: 'auto', language: 'zh-Hans', ...(data.settings || {}) };
  state.filter = 'all';
  state.query = '';
  state.editingCategoryId = null;
  $('search').value = '';

  // 应用外观模式与界面语言（保险库里的设置是最终来源）
  if (THEMES.includes(state.settings.theme)) applyTheme(state.settings.theme, false);
  if (state.settings.language) applyLanguage(state.settings.language, false);
  applyListSize(state.settings.listSize, false);
  applyGlassAlpha(state.settings.glassAlpha);

  document.documentElement.classList.remove('kb-open');
  $('lock-view').style.setProperty('--kb-lift', '0px');
  $('lock-view').style.setProperty('--kb-scale', '1');
  $('lock-view').classList.remove('unlocking');
  hide($('lock-view'));
  show($('app-view'));

  renderCategories();
  renderCategoryOptions();
  renderCounts();
  renderList();
  syncSettingsControls();
  refreshFaceIdStatus();

  // 兜底恢复壁纸：本地存储没存上（例如旧版 data URL 超配额）时，用设置里的配置重新加载
  const savedWp = state.settings && state.settings.wallpaper;
  if (savedWp && savedWp.kind && savedWp.kind !== 'none' && savedWp.path) {
    let localWp = null;
    try {
      localWp = JSON.parse(localStorage.getItem('passvault.wallpaper') || 'null');
    } catch {
      /* 忽略 */
    }
    if (!localWp || localWp.kind === 'none' || !localWp.path || localWp.path !== savedWp.path) {
      await restoreWallpaper(savedWp);
    }
  }

  // 手机竖屏：解锁后停在列表页，不要自动滑出详情
  const narrow = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
  if (state.entries.length > 0 && !narrow) {
    selectEntry(state.entries[0].id);
  } else {
    showEmptyState();
  }

  // 原生液态玻璃底栏（iOS 26）显示并同步选中项
  syncNativeTabBar();

  // 升级到新版本后首次进入：弹出本次更新内容（只显示一次）
  maybeShowWhatsNew();
}

/* ============================== 分类 ============================== */

function updateNavActive() {
  document.querySelectorAll('.nav-item').forEach((node) => node.classList.remove('active'));
  document.querySelectorAll('.nav-item[data-filter]').forEach((node) => {
    if (node.dataset.filter === state.filter) node.classList.add('active');
  });
  syncNativeSidebar();
}

function renderCategories() {
  const list = $('category-list');
  list.textContent = '';

  state.categories.forEach((cat, index) => {
    const row = document.createElement('div');
    row.className = 'cat-row' + (state.editingCategoryId === cat.id ? ' editing' : '');
    row.style.animationDelay = `${index * 26}ms`;

    // 正在重命名：整行变成输入框 + 确认按钮
    if (state.editingCategoryId === cat.id) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cat-edit-input';
      input.maxLength = 12;
      input.value = cat.name;
      input.setAttribute('aria-label', t('分类名称'));

      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'cat-edit-ok';
      ok.title = t('保存名称');
      ok.textContent = '✓';
      ok.addEventListener('click', () => commitCategoryEdit(cat.id, input.value));

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitCategoryEdit(cat.id, input.value);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          cancelCategoryEdit();
        }
      });
      input.addEventListener('blur', () => {
        setTimeout(() => {
          if (state.editingCategoryId === cat.id) commitCategoryEdit(cat.id, input.value);
        }, 140);
      });

      row.append(input, ok);
      list.appendChild(row);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
      return;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-item';
    btn.dataset.filter = cat.id;

    const label = document.createElement('span');
    label.textContent = t(cat.name);
    label.dataset.noI18n = '1';

    const count = document.createElement('span');
    count.className = 'nav-count';
    count.dataset.count = cat.id;
    count.textContent = '0';

    btn.append(label, count);

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'cat-edit';
    edit.title = t('重命名这个分类');
    edit.setAttribute('aria-label', t('重命名分类 {name}', { name: t(cat.name) }));
    edit.innerHTML =
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M11.1 2.6 L13.4 4.9 L5.6 12.7 L2.6 13.4 L3.3 10.4 Z"/></svg>';
    edit.addEventListener('click', (event) => {
      event.stopPropagation();
      startEditCategory(cat.id);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'cat-remove';
    remove.title = t('删除这个分类');
    remove.setAttribute('aria-label', t('删除分类 {name}', { name: t(cat.name) }));
    remove.textContent = '×';
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      handleRemoveCategory(cat);
    });

    row.append(btn, edit, remove);
    list.appendChild(row);
  });

  updateNavActive();
  syncNativeSidebar();
}

function startEditCategory(id) {
  state.editingCategoryId = id;
  renderCategories();
}

function cancelCategoryEdit() {
  state.editingCategoryId = null;
  renderCategories();
}

async function commitCategoryEdit(id, rawName) {
  if (state.editingCategoryId !== id) return;
  state.editingCategoryId = null;
  const cat = state.categories.find((c) => c.id === id);
  const name = String(rawName || '').trim().slice(0, 12);
  if (!cat || !name || name === cat.name) {
    renderCategories();
    return;
  }
  try {
    const saved = await call(api.renameCategory, id, name);
    cat.name = saved.name;
    renderCategories();
    renderCategoryOptions();
    renderList();
    if (state.view === 'detail' && state.selectedId) {
      const entry = state.entries.find((e) => e.id === state.selectedId);
      if (entry) renderDetail(entry);
    }
    toast(t('分类已改名为「{name}」', { name: t(saved.name) }));
  } catch (err) {
    toast(err.message);
    renderCategories();
  }
}

function renderCategoryOptions() {
  const select = $('f-category');
  const current = select.value;
  select.textContent = '';

  for (const cat of state.categories) {
    const option = document.createElement('option');
    option.value = cat.id;
    option.textContent = t(cat.name);
    select.appendChild(option);
  }

  if (state.categories.some((c) => c.id === current)) {
    select.value = current;
  }
}

function openCategoryInput() {
  const wrap = $('category-input-wrap');
  const input = $('category-input');
  show(wrap);
  input.value = '';
  input.focus();
}

async function submitCategory() {
  const input = $('category-input');
  const name = input.value.trim();

  if (!name) {
    hide($('category-input-wrap'));
    return;
  }

  try {
    const cat = await call(api.addCategory, name);
    if (!state.categories.some((c) => c.id === cat.id)) state.categories.push(cat);
    hide($('category-input-wrap'));
    renderCategories();
    renderCategoryOptions();
    renderCounts();
    toast(t('已添加分类「{name}」', { name: t(cat.name) }));
  } catch (err) {
    toast(err.message);
    input.select();
  }
}

async function handleRemoveCategory(cat) {
  try {
    const res = await call(api.removeCategory, cat.id);
    state.categories = state.categories.filter((c) => c.id !== cat.id);
    // 被删分类下的记录在后台已归到兜底分类，这里同步本地状态
    const fallback = (res && res.movedTo) || (state.categories.some((c) => c.id === 'other') ? 'other' : state.categories[0]?.id || 'other');
    state.entries.forEach((e) => {
      if (e.category === cat.id) e.category = fallback;
    });
    if (state.filter === cat.id) state.filter = 'all';
    renderCategories();
    renderCategoryOptions();
    renderCounts();
    renderList();
    if (state.view === 'detail' && state.selectedId) {
      const entry = state.entries.find((e) => e.id === state.selectedId);
      if (entry) renderDetail(entry);
    }
    toast(
      res && res.moved > 0
        ? t('已删除分类「{name}」，{moved} 条记录已移到「{to}」', { name: t(cat.name), moved: res.moved, to: categoryName(fallback) })
        : t('已删除分类「{name}」', { name: t(cat.name) })
    );
  } catch (err) {
    toast(err.message);
  }
}

/* ============================== 列表 ============================== */

function filteredEntries() {
  const q = state.query.trim().toLowerCase();
  return state.entries.filter((entry) => {
    if (state.filter !== 'all' && entry.category !== state.filter) return false;
    if (!q) return true;
    return (
      (entry.title || '').toLowerCase().includes(q) ||
      (entry.username || '').toLowerCase().includes(q) ||
      (entry.url || '').toLowerCase().includes(q) ||
      (entry.notes || '').toLowerCase().includes(q)
    );
  });
}

function renderCounts() {
  const counts = { all: state.entries.length };
  for (const cat of state.categories) counts[cat.id] = 0;

  for (const entry of state.entries) {
    if (counts[entry.category] !== undefined) counts[entry.category]++;
  }

  document.querySelectorAll('[data-count]').forEach((node) => {
    const key = node.dataset.count;
    node.textContent = counts[key] ?? 0;
  });
  syncNativeSidebar();
}

/** 邮箱列表是否需要重绘（切 Tab 返回时不重建 DOM，保留滚动位置与编辑页状态） */
let mailListDirty = true;
let mailListRendered = false;

function renderList() {
  mailListDirty = true; // 记录变化后邮箱 Tab 里的自动邮箱条目也要同步
  const list = $('entry-list');
  list.textContent = '';

  const items = filteredEntries();

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    if (state.entries.length === 0) {
      empty.textContent = '还没有任何记录。点悬浮的 + 新建第一条。';
    } else {
      empty.textContent = '没有匹配的记录。';
    }
    list.appendChild(empty);
    return;
  }

  items.forEach((entry, index) => {
    const item = document.createElement('div');
    item.className = 'entry-item' + (entry.id === state.selectedId ? ' active' : '');
    item.dataset.id = entry.id;
    item.style.animationDelay = `${Math.min(index, 12) * 24}ms`;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    setAvatar(avatar, entry.title, entry.icon);

    const meta = document.createElement('div');
    meta.className = 'entry-meta';

    const title = document.createElement('div');
    title.className = 'entry-title';
    title.textContent = entry.title || '(无标题)';

    const sub = document.createElement('div');
    sub.className = 'entry-sub';
    sub.textContent = entry.username || entry.url || categoryName(entry.category);

    meta.append(title, sub);
    item.append(avatar, meta);
    item.addEventListener('click', () => selectEntry(entry.id));
    list.appendChild(item);
  });
}

/* ============================== 详情 ============================== */

/* 移动端：详情/编辑器可见时，把详情列滑入全屏覆盖 */
function syncMobileView() {
  const appView = $('app-view');
  if (!appView) return;
  const detailVisible = !$('detail-view').classList.contains('hidden');
  const editorVisible = !$('entry-form').classList.contains('hidden');
  appView.classList.toggle('detail-open', detailVisible || editorVisible);
  syncNativeTabBar();
}

/* 移动端：左侧分类抽屉 */
function openSidebar() {
  const appView = $('app-view');
  if (appView) appView.classList.add('sidebar-open');
  syncNativeTabBar();
  syncNativeSidebar();
}
function closeSidebar() {
  const appView = $('app-view');
  if (appView) appView.classList.remove('sidebar-open');
  syncNativeTabBar();
  syncNativeSidebar();
}

/* 移动端：底部液态玻璃导航栏（列表 / 邮箱 / 设置） */
const TABS = ['list', 'mail', 'settings'];
function setActiveTab(name) {
  const inner = $('tabbar-inner');
  if (!inner) return;
  const idx = Math.max(0, TABS.indexOf(name));
  const prev = Number(inner.style.getPropertyValue('--tab-index') || 0);
  inner.style.setProperty('--tab-index', String(idx));
  document.querySelectorAll('.tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === name);
  });
  // 切换时给高亮气泡加一次果冻形变（拉长→压扁→回弹），重新触发动画
  const pill = $('tab-pill');
  if (pill && idx !== prev) {
    pill.classList.remove('jelly');
    void pill.offsetWidth;
    pill.classList.add('jelly');
  }
  // 返回「列表」Tab 时给列表卡片一次轻微缩放浮现（与抽屉淡出交叉进行，不做横向滑动）
  if (idx !== prev && name === 'list') pulseListEnter();
  syncNativeTabBar();
}

/** 列表页 Tab 切换进入动画：只缩放/淡入/去模糊，不移动整页、不闪白 */
function pulseListEnter() {
  const card = document.querySelector('.list-col');
  if (!card) return;
  card.classList.remove('tab-page-enter');
  void card.offsetWidth;
  card.classList.add('tab-page-enter');
  clearTimeout(pulseListEnter._t);
  pulseListEnter._t = setTimeout(() => card.classList.remove('tab-page-enter'), 340);
}

/* ---------- 原生液态玻璃底栏（iOS 26 SwiftUI Liquid Glass / 安卓 AGSL）联动 ----------
 * 保留 App 原有的三个 Tab：列表 list / 邮箱 mail / 设置 settings
 * 原生底栏点击或拖动松手后通过 tabSelected 事件通知网页切换对应页面 */
let nativeTabBarActive = false;
let nativeChromeActive = false;
let lastNativeTabPayload = '';
let lastNativeChromePayload = '';
let lastNativeSidebarPayload = '';

function nativeTabBarPlugin() {
  try {
    return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LiquidTabBar) || null;
  } catch {
    return null;
  }
}

async function initNativeTabBar() {
  const p = nativeTabBarPlugin();
  if (!p || nativeTabBarActive) return;
  let info = null;
  try {
    info = p.getInfo ? await p.getInfo() : null;
    if (info && info.native === false) return; // 旧系统 / 未安装原生底栏：保留网页底栏
  } catch { /* 没有 getInfo 时按可用处理 */ }
  nativeTabBarActive = true;
  document.documentElement.classList.add('native-tabbar');
  // iOS 原生顶部控件（≡ / 搜索栏 / +）与原生侧边栏抽屉启用
  if (info && info.chrome) {
    nativeChromeActive = true;
    document.documentElement.classList.add('native-chrome', 'native-sidebar');
  }
  try {
    if (p.addListener) {
      if (nativeChromeActive) p.addListener('chromeAction', (ev) => handleNativeChromeAction(ev));
      p.addListener('tabSelected', (ev) => {
        const tab = ev && ev.tab;
        if (tab === 'list' || tab === 'home') {
          closeSettings();
          closeMailDrawer();
          closeSidebar();
          setActiveTab('list');
        } else if (tab === 'mail' || tab === 'radio') {
          closeSettings();
          closeSidebar();
          openMailDrawer();
        } else if (tab === 'settings' || tab === 'library') {
          closeMailDrawer();
          closeSidebar();
          openSettings();
        }
        syncNativeTabBar();
      });
    }
  } catch { /* 忽略 */ }
  syncNativeTabBar();
}

/** 把当前底栏可见性 / 选中项 / 文案同步给原生 SwiftUI 底栏 */
function syncNativeTabBar() {
  if (!nativeTabBarActive) return;
  syncNativeChrome();
  syncNativeSidebar();
  const p = nativeTabBarPlugin();
  if (!p || !p.update) return;
  const lockHidden = $('lock-view') ? !$('lock-view').classList.contains('hidden') : false;
  const appVisible = $('app-view') && !$('app-view').classList.contains('hidden');
  const detailOpen = $('app-view') && $('app-view').classList.contains('detail-open');
  const activateVisible = $('activate-view') && !$('activate-view').classList.contains('hidden');
  const sidebarOpen = $('app-view') && $('app-view').classList.contains('sidebar-open');
  // 「发现新内容」更新弹窗 / 大更新介绍海报显示、或侧边栏抽屉打开时隐藏底部悬浮导航栏，关闭后恢复
  const visible = !!appVisible && !lockHidden && !detailOpen && !activateVisible && !whatsNewOpen && !majorUpdateOpen && !sidebarOpen;
  const settingsOpen = $('settings-drawer') && $('settings-drawer').classList.contains('open');
  const mailOpen = $('mail-drawer') && $('mail-drawer').classList.contains('open');
  let active = 'list';
  if (settingsOpen) active = 'settings';
  else if (mailOpen) active = 'mail';
  const labels = [t('列表'), t('邮箱'), t('设置')];
  const payload = JSON.stringify({ visible, active, labels });
  if (payload === lastNativeTabPayload) return;
  lastNativeTabPayload = payload;
  try {
    const r = p.update({ visible, active, labels });
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch { /* 忽略 */ }
}

/** 同步顶部原生控件（≡ / 搜索栏 / +）的可见性与搜索词 */
function syncNativeChrome() {
  if (!nativeChromeActive) return;
  const p = nativeTabBarPlugin();
  if (!p || !p.updateChrome) return;
  const lockHidden = $('lock-view') ? !$('lock-view').classList.contains('hidden') : false;
  const appVisible = $('app-view') && !$('app-view').classList.contains('hidden');
  const detailOpen = $('app-view') && $('app-view').classList.contains('detail-open');
  const activateVisible = $('activate-view') && !$('activate-view').classList.contains('hidden');
  const sidebarOpen = $('app-view') && $('app-view').classList.contains('sidebar-open');
  const settingsOpen = $('settings-drawer') && $('settings-drawer').classList.contains('open');
  const mailOpen = $('mail-drawer') && $('mail-drawer').classList.contains('open');
  const visible = !!appVisible && !lockHidden && !detailOpen && !activateVisible && !whatsNewOpen && !majorUpdateOpen && !sidebarOpen && !settingsOpen && !mailOpen;
  const query = ($('search') && $('search').value) || '';
  const placeholder = ($('search') && $('search').getAttribute('placeholder')) || '搜索标题、账号、网址';
  const payload = JSON.stringify({ visible, query, placeholder });
  if (payload === lastNativeChromePayload) return;
  lastNativeChromePayload = payload;
  try {
    const r = p.updateChrome({ visible, query, placeholder });
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch { /* 忽略 */ }
}

/** 把分类数据同步给原生液态玻璃侧边栏抽屉 */
function syncNativeSidebar() {
  if (!nativeChromeActive) return;
  const p = nativeTabBarPlugin();
  if (!p || !p.updateSidebar) return;
  const counts = { all: state.entries.length };
  state.categories.forEach((c) => { counts[c.id] = 0; });
  state.entries.forEach((e) => { if (counts[e.category] !== undefined) counts[e.category]++; });
  const items = [{ id: 'all', name: t('全部'), count: counts.all, editable: false, deletable: false }]
    .concat(state.categories.map((c) => ({
      id: c.id,
      name: t(c.name),
      count: counts[c.id] || 0,
      editable: true,
      deletable: true,
    })));
  const payload = JSON.stringify({
    filter: state.filter || 'all',
    items,
    labels: {
      add: t('＋ 新建分类'),
      mail: t('邮箱管理'),
      settings: t('设置'),
      lock: t('锁定'),
      placeholder: t('分类名，回车确认'),
    },
  });
  if (payload === lastNativeSidebarPayload) return;
  lastNativeSidebarPayload = payload;
  try {
    const r = p.updateSidebar({ payload });
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch { /* 忽略 */ }
}

/** 原生控件（≡ / 搜索栏 / + / 侧边栏抽屉）发回的动作：仍复用网页里原有功能 */
function handleNativeChromeAction(ev) {
  const action = ev && ev.action;
  if (!action) return;
  if (action === 'menu') {
    openSidebar();
    return;
  }
  if (action === 'new') {
    if ($('app-view').classList.contains('hidden')) return;
    if (state.view === 'edit') return;
    openEditor(null);
    return;
  }
  if (action === 'search') {
    const q = typeof ev.query === 'string' ? ev.query : '';
    const input = $('search');
    if (input && input.value !== q) input.value = q;
    state.query = q;
    renderList();
    syncNativeChrome();
    return;
  }
  if (action === 'sidebarState') {
    const open = !!ev.open;
    const av = $('app-view');
    if (av) av.classList.toggle('sidebar-open', open);
    syncNativeTabBar();
    return;
  }
  if (action === 'sidebarSelect') {
    const id = ev.id || 'all';
    if (!$('app-view').classList.contains('hidden')) {
      state.filter = id;
      updateNavActive();
      renderList();
      closeSettings();
      closeSidebar();
    }
    return;
  }
  if (action === 'sidebarAdd') {
    addCategoryFromNative(ev.name);
    return;
  }
  if (action === 'sidebarRename') {
    renameCategoryFromNative(ev.id, ev.name);
    return;
  }
  if (action === 'sidebarRemove') {
    const cat = state.categories.find((c) => c.id === ev.id);
    if (cat) handleRemoveCategory(cat);
    return;
  }
  if (action === 'sidebarMail') {
    closeSidebar();
    openMailDrawer();
    return;
  }
  if (action === 'sidebarSettings') {
    closeSidebar();
    openSettings();
    return;
  }
  if (action === 'sidebarLock') {
    closeSidebar();
    call(api.lock).catch(() => {});
  }
}

async function addCategoryFromNative(rawName) {
  const name = String(rawName || '').trim().slice(0, 12);
  if (!name) return;
  try {
    const cat = await call(api.addCategory, name);
    if (!state.categories.some((c) => c.id === cat.id)) state.categories.push(cat);
    renderCategories();
    renderCategoryOptions();
    renderCounts();
    toast(t('已添加分类「{name}」', { name: t(cat.name) }));
  } catch (err) {
    toast(err.message);
  }
}

async function renameCategoryFromNative(id, rawName) {
  const cat = state.categories.find((c) => c.id === id);
  const name = String(rawName || '').trim().slice(0, 12);
  if (!cat || !name || name === cat.name) return;
  try {
    const saved = await call(api.renameCategory, id, name);
    cat.name = saved.name;
    renderCategories();
    renderCategoryOptions();
    renderList();
    if (state.view === 'detail' && state.selectedId) {
      const entry = state.entries.find((e) => e.id === state.selectedId);
      if (entry) renderDetail(entry);
    }
    toast(t('分类已改名为「{name}」', { name: t(saved.name) }));
  } catch (err) {
    toast(err.message);
  }
}

function showEmptyState() {
  state.view = 'empty';
  state.selectedId = null;
  hide($('detail-view'));
  hide($('entry-form'));
  closeSettings();
  closeMailDrawer();
  closeSidebar();
  show($('detail-empty'));
  document.querySelectorAll('.entry-item').forEach((n) => n.classList.remove('active'));
  syncMobileView();
}

function selectEntry(id) {
  const entry = state.entries.find((e) => e.id === id);
  if (!entry) return;

  state.selectedId = id;
  state.view = 'detail';

  document.querySelectorAll('.entry-item').forEach((node) => {
    node.classList.toggle('active', node.dataset.id === id);
  });

  hide($('detail-empty'));
  hide($('entry-form'));
  closeSettings();
  closeMailDrawer();
  closeSidebar();
  show($('detail-view'));

  renderDetail(entry);
  syncMobileView();
}

/* ---------- 详情页：玻璃卡片式布局 ---------- */

async function copyFieldValue(value, okMessage) {
  try {
    await call(api.copy, value);
    playSound('copy');
    toast(okMessage || '已复制');
  } catch {
    toast('复制失败');
  }
}

function makeDetailCard(label) {
  const card = document.createElement('section');
  card.className = 'detail-card';
  const head = document.createElement('div');
  head.className = 'detail-card-head';
  const title = document.createElement('span');
  title.className = 'detail-card-label';
  title.textContent = label;
  const tools = document.createElement('div');
  tools.className = 'detail-card-tools';
  head.append(title, tools);
  card.appendChild(head);
  return { card, tools, head };
}

function makeMiniBtn(text, onClick, extraClass) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mini-btn' + (extraClass ? ' ' + extraClass : '');
  btn.textContent = text;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderDetail(entry) {
  setAvatar($('d-avatar'), entry.title, entry.icon);
  $('d-title').textContent = entry.title || '(无标题)';
  $('d-subtitle').textContent = categoryName(entry.category);
  const updatedEl = $('d-updated');
  if (updatedEl) {
    const ts = entry.updatedAt || entry.createdAt;
    updatedEl.textContent = ts ? t('更新于 {time}', { time: formatTime(ts) }) : '';
  }

  /* 快捷操作条：一眼就能复制 / 编辑 */
  const quick = $('detail-quick');
  if (quick) {
    quick.textContent = '';
    const addChip = (text, onClick, primary) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'quick-chip' + (primary ? ' primary' : '');
      chip.textContent = text;
      chip.addEventListener('click', onClick);
      quick.appendChild(chip);
    };
    if (entry.username) addChip('复制账号', () => copyFieldValue(entry.username, '账号已复制'), true);
    if (entry.password) addChip('复制密码', () => copyFieldValue(entry.password, '密码已复制'), true);
    if (entry.url) addChip('复制网址', () => copyFieldValue(entry.url, '网址已复制'));
    addChip('编辑记录', () => openEditor(entry));
    quick.classList.toggle('hidden', quick.children.length === 0);
  }

  const body = $('detail-body');
  body.textContent = '';

  /** 一个字段 = 一张独立玻璃卡：标题 + 右上角操作 + 值（空字段给出「未填写 / 添加」） */
  const addFieldCard = ({ label, value, mono = false, secret = false, multiline = false }) => {
    const { card, tools } = makeDetailCard(label);
    const val = document.createElement('div');
    val.className = 'detail-card-value' + (mono ? ' mono' : '') + (multiline ? ' multiline' : '');

    if (!value) {
      val.classList.add('is-empty');
      val.textContent = '未填写';
      tools.appendChild(makeMiniBtn('添加', () => openEditor(entry), 'mini-btn-soft'));
      card.appendChild(val);
      body.appendChild(card);
      return;
    }

    if (secret) {
      const mask = (text) => '•'.repeat(Math.min(Math.max(text.length, 8), 24));
      let revealed = false;
      val.textContent = mask(value);

      const toggle = makeMiniBtn('显示', () => {
        revealed = !revealed;
        val.textContent = revealed ? value : mask(value);
        toggle.textContent = revealed ? t('隐藏') : t('显示');
        if (revealed && effects.reveal) {
          val.classList.remove('pw-reveal');
          void val.offsetWidth; // 强制重排，让动画能重新触发
          val.classList.add('pw-reveal');
        }
        playSound(revealed ? 'on' : 'off');
      });
      const copy = makeMiniBtn('复制', () => copyFieldValue(value, '密码已复制'));
      tools.append(toggle, copy);
      card.appendChild(val);

      // 密码强度条：让详情页信息更完整
      const st = estimateStrength(value);
      const strength = document.createElement('div');
      strength.className = 'detail-strength';
      const track = document.createElement('div');
      track.className = 'detail-strength-track';
      const fill = document.createElement('div');
      fill.className = 'detail-strength-fill';
      fill.style.width = `${(st.level / 5) * 100}%`;
      if (st.level) fill.style.background = STRENGTH_COLORS[st.level];
      track.appendChild(fill);
      const lab = document.createElement('span');
      lab.className = 'detail-strength-label';
      lab.textContent = t('密码强度：{label}', { label: st.label ? t(st.label) : '—' });
      if (st.level) lab.style.color = STRENGTH_COLORS[st.level];
      strength.append(track, lab);
      card.appendChild(strength);
      body.appendChild(card);
      return;
    }

    val.textContent = value;
    const okMsg = label === '账号' ? '账号已复制' : label === '网址' ? '网址已复制' : '已复制';
    tools.appendChild(makeMiniBtn('复制', () => copyFieldValue(value, okMsg)));
    card.appendChild(val);
    body.appendChild(card);
  };

  addFieldCard({ label: '账号', value: entry.username });
  addFieldCard({ label: '密码', value: entry.password, mono: true, secret: true });
  addFieldCard({ label: '网址', value: entry.url });
  addFieldCard({ label: '备注', value: entry.notes, multiline: true });

  /* 详细信息卡：分类 + 时间 */
  const info = makeDetailCard('详细信息');
  const rows = [
    ['分类', categoryName(entry.category)],
    ['创建时间', formatTime(entry.createdAt)],
    ['更新时间', formatTime(entry.updatedAt)]
  ];
  rows.forEach(([k, v]) => {
    const row = document.createElement('div');
    row.className = 'detail-info-row';
    const key = document.createElement('span');
    key.className = 'detail-info-key';
    key.textContent = k;
    const val = document.createElement('span');
    val.className = 'detail-info-val';
    val.textContent = v;
    row.append(key, val);
    info.card.appendChild(row);
  });
  body.appendChild(info.card);

  state.deleteArmed = false;
  $('btn-delete').textContent = '删除';
  $('btn-delete').classList.remove('danger-armed');
}

/* ============================== 编辑器 ============================== */

/** 分类选「自定义」(other) 时显示自定义分类名称输入框 */
function syncCustomCategoryField() {
  const sel = $('f-category');
  const group = $('f-custom-cat-group');
  if (!sel || !group) return;
  const isOther = sel.value === 'other';
  group.classList.toggle('hidden', !isOther);
  if (!isOther) $('f-custom-cat').value = '';
}

let editorIcon = '';

/** 刷新编辑器里的图标预览与「清除图标」按钮 */
function renderEditorIcon() {
  const preview = $('f-icon-preview');
  const clearBtn = $('btn-clear-icon');
  const fileInput = $('f-icon-file');
  if (clearBtn) clearBtn.classList.toggle('hidden', !editorIcon);
  if (preview) {
    preview.classList.remove('has-icon', 'has-photo');
    preview.style.backgroundImage = '';
    if (isPhotoIcon(editorIcon)) {
      preview.textContent = '';
      preview.classList.add('has-photo');
      preview.style.backgroundImage = `url("${editorIcon}")`;
    } else if (editorIcon) {
      preview.textContent = editorIcon;
      preview.classList.add('has-icon');
    } else {
      preview.textContent = initialOf($('f-title') ? $('f-title').value : '');
    }
  }
  if (fileInput) fileInput.value = '';
}

/** 把相册选的图片裁成正方形并压缩成小尺寸 data URL（加密后存在本地保险库里） */
function readIconFromFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('没有选择图片'));
    if (file.type && !file.type.startsWith('image/')) return reject(new Error('请选择图片文件'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片无法识别'));
      img.onload = () => {
        try {
          const SIZE = 160;
          const canvas = document.createElement('canvas');
          canvas.width = SIZE;
          canvas.height = SIZE;
          const ctx = canvas.getContext('2d');
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          const side = Math.min(w, h);
          const sx = (w - side) / 2;
          const sy = (h - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        } catch (err) {
          reject(new Error('处理图片失败'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

async function openEditor(entry) {
  state.view = 'edit';
  state.editingId = entry ? entry.id : null;

  $('editor-title').textContent = entry ? '编辑记录' : '新建记录';
  $('f-title').value = entry?.title || '';
  editorIcon = entry?.icon || '';
  renderEditorIcon();
  // 新建时默认选中当前筛选的分类；在「全部/收藏」下默认第一个真实分类（而不是「自定义」，否则会直接弹出命名框）
  const defaultCat = state.categories.some((c) => c.id === state.filter)
    ? state.filter
    : (state.categories.find((c) => c.id !== 'other')?.id || state.categories[0]?.id || 'other');
  $('f-category').value = entry?.category || defaultCat;
  $('f-custom-cat').value = '';
  syncCustomCategoryField();
  $('f-username').value = entry?.username || '';
  $('f-password').value = entry?.password || '';
  $('f-url').value = entry?.url || '';
  $('f-notes').value = entry?.notes || '';

  hide($('form-error'));
  hide($('detail-empty'));
  hide($('detail-view'));
  closeSettings();
  closeMailDrawer();
  closeSidebar();
  show($('entry-form'));

  renderStrength($('f-password').value, $('pw-strength-fill'), $('pw-strength-label'));

  if (!entry) {
    await refreshGenerator();
  } else {
    $('gen-preview').textContent = '—';
  }

  $('f-title').focus();
  syncMobileView();
}

async function refreshGenerator() {
  const options = {
    length: Number($('gen-length').value),
    upper: $('gen-upper').checked,
    lower: $('gen-lower').checked,
    digits: $('gen-digits').checked,
    symbols: $('gen-symbols').checked,
    avoidAmbiguous: true
  };

  try {
    const password = await call(api.generate, options);
    $('gen-preview').textContent = password;
    $('gen-preview').dataset.value = password;
  } catch {
    $('gen-preview').textContent = '至少选择一种字符类型';
    $('gen-preview').dataset.value = '';
  }
}

async function handleSaveEntry(event) {
  event.preventDefault();
  hide($('form-error'));

  if (!$('f-title').value.trim()) {
    $('form-error').textContent = t('标题不能为空');
    show($('form-error'));
    $('f-title').focus();
    return;
  }

  // 分类选了「自定义」并且填了新名字：先创建（或复用同名）分类，再把条目归进去
  let categoryId = $('f-category').value;
  const customName = String($('f-custom-cat').value || '').trim().slice(0, 12);
  if (categoryId === 'other' && customName) {
    const existing = state.categories.find((c) => c.name === customName);
    if (existing) {
      categoryId = existing.id;
    } else {
      try {
        const cat = await call(api.addCategory, customName);
        if (!state.categories.some((c) => c.id === cat.id)) state.categories.push(cat);
        categoryId = cat.id;
        renderCategories();
        renderCategoryOptions();
        renderCounts();
      } catch (err) {
        const again = state.categories.find((c) => c.name === customName);
        if (again) {
          categoryId = again.id;
        } else {
          $('form-error').textContent = err.message;
          show($('form-error'));
          return;
        }
      }
      $('f-category').value = categoryId;
      syncCustomCategoryField();
    }
  }

  const payload = {
    id: state.editingId || undefined,
    title: $('f-title').value,
    icon: editorIcon || '',
    category: categoryId,
    username: $('f-username').value,
    password: $('f-password').value,
    url: $('f-url').value,
    notes: $('f-notes').value
  };

  try {
    const saved = await call(api.saveEntry, payload);
    const data = await call(api.getData);
    state.entries = data.entries;
    renderCounts();
    renderList();
    selectEntry(saved.id);
    toast('已保存');
  } catch (err) {
    $('form-error').textContent = err.message;
    show($('form-error'));
  }
}

async function handleDelete() {
  const entry = state.entries.find((e) => e.id === state.selectedId);
  if (!entry) return;

  const btn = $('btn-delete');

  if (!state.deleteArmed) {
    state.deleteArmed = true;
    btn.textContent = '再点一次确认';
    setTimeout(() => {
      if (state.deleteArmed) {
        state.deleteArmed = false;
        btn.textContent = '删除';
      }
    }, 4000);
    return;
  }

  state.deleteArmed = false;
  btn.textContent = '删除';

  try {
    await call(api.deleteEntry, entry.id);
    playSound('del');
    const data = await call(api.getData);
    state.entries = data.entries;
    renderCounts();
    renderList();
    if (state.entries.length > 0) {
      selectEntry(state.entries[0].id);
    } else {
      showEmptyState();
    }
    toast('已删除');
  } catch (err) {
    toast(err.message);
  }
}

/* ============================== 设置 ============================== */

/** 当前设置抽屉处于哪一页：'home' 或具体分类名（wallpaper/appearance/…） */
let activeSection = 'home';

const SETTINGS_SECTIONS = {
  wallpaper: { title: '壁纸' },
  appearance: { title: '外观' },
  language: { title: '语言' },
  effects: { title: '视觉效果' },
  security: { title: '安全' },
  master: { title: '主密码' },
  backup: { title: '备份' },
  about: { title: '关于' }
};

/** 各设置页固定底部操作栏里应出现的按钮（顺序即排列顺序） */
const SETTINGS_FOOT = {
  wallpaper: ['btn-wp-reset'],
  master: ['btn-change-master'],
  backup: ['btn-export', 'btn-import']
};

/** 设置页滚动位置记忆：切换设置二级页 / 切换 Tab 后返回时恢复，不重建页面 */
const settingsScrollMem = { home: 0, sections: {} };

/** 切到指定设置页；name='home' 时回到分类首页。驱动两级导航。 */
function setSettingsSection(name) {
  const home = $('settings-home');
  const page = $('settings-page');
  const pageBody = $('settings-page-body');
  const foot = $('settings-foot');

  // 记住当前页面的滚动位置
  if (activeSection === 'home' && home) settingsScrollMem.home = home.scrollTop;
  else if (activeSection && activeSection !== 'home' && pageBody) settingsScrollMem.sections[activeSection] = pageBody.scrollTop;

  activeSection = name;

  if (name === 'home') {
    home.classList.remove('hidden');
    page.classList.add('hidden');
    home.scrollTop = settingsScrollMem.home || 0;
  } else {
    const meta = SETTINGS_SECTIONS[name];
    if (meta) $('settings-page-title').textContent = t(meta.title);
    page.classList.remove('hidden');
    home.classList.add('hidden');
    document.querySelectorAll('#settings-page-body > .settings-page-content').forEach((content) => {
      content.classList.toggle('active', content.id === 'page-' + name);
    });
    pageBody.scrollTop = settingsScrollMem.sections[name] || 0;
  }

  // 固定底部操作栏：只显示当前页对应的按钮，无则整栏隐藏
  const footIds = SETTINGS_FOOT[name] || [];
  foot.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('hidden', !footIds.includes(btn.id));
  });
  foot.classList.toggle('hidden', footIds.length === 0);
}

/* 抽屉关闭后的收尾定时器：用同一个令牌管理，快速开合时不会互相打架 */
let drawerCloseTimer = 0;
const DRAWER_EXIT_MS = 200;

/** 当前是否手机单栏布局（底部 Tab 切页走交叉淡入淡出 + 缩放浮现） */
function isMobileTabLayout() {
  return !!(window.matchMedia && window.matchMedia('(max-width: 640px)').matches);
}

function isDrawerOpen(el) {
  return !!(el && el.classList.contains('open'));
}

/** 把抽屉瞬间收起（不播放动画）：仅在桌面端「设置 ⇄ 邮箱」直接切换时使用 */
function hideDrawerInstant(drawer) {
  if (!drawer) return;
  drawer.classList.add('no-anim');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  void drawer.offsetWidth;
  drawer.classList.remove('no-anim');
}

/**
 * 打开指定抽屉：
 *   - 手机端（底部 Tab 切页）：旧页面快速淡出/轻微缩小/模糊退出，新页面从 0.97 放大到 1.0、
 *     透明度 0→1、轻微去模糊进入；不做任何横向滑动，两个页面短暂交叉淡入淡出
 *   - 桌面端：保持原有的单面板滑入行为（旧面板瞬间让位）
 *   - 页面本身始终挂载，不重建 DOM、不闪白，保留各自滚动位置与导航栈
 */
function showDrawer(drawer) {
  if (!drawer) return;
  clearTimeout(drawerCloseTimer);
  const mobile = isMobileTabLayout();
  const other = drawer.id === 'settings-drawer' ? $('mail-drawer') : $('settings-drawer');
  if (isDrawerOpen(other)) {
    if (other.id === 'mail-drawer') {
      if (!mobile) {
        hide($('mail-editor'));
        mailEditingId = null;
      }
      $('btn-mail').classList.remove('active');
    } else {
      $('btn-settings').classList.remove('active');
    }
    if (mobile) {
      // 旧页面保留在 DOM 中播放淡出过渡（CSS 负责 opacity/scale/blur），与新页面交叉淡入淡出
      other.classList.remove('open');
      other.setAttribute('aria-hidden', 'true');
    } else {
      hideDrawerInstant(other);
    }
  }
  const scrim = $('drawer-scrim');
  show(scrim);
  drawer.classList.remove('no-anim');
  void drawer.offsetWidth; // 先让浏览器算一次初始（0.97 / 透明 / 模糊）状态，再加 open 触发过渡
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  scrim.classList.add('open');
}

function finishDrawerClose() {
  clearTimeout(drawerCloseTimer);
  drawerCloseTimer = setTimeout(() => {
    if (isDrawerOpen($('settings-drawer')) || isDrawerOpen($('mail-drawer'))) return;
    hide($('drawer-scrim'));
    $('drawer-scrim').classList.remove('open');
    // 锁屏时不要动底部导航栏的高亮
    if (!$('app-view').classList.contains('hidden')) setActiveTab('list');
  }, DRAWER_EXIT_MS);
}

function openSettings() {
  // 手机端保留设置 Tab 的导航栈与滚动位置：切走再切回来仍停在原来的设置页
  if (!isMobileTabLayout()) setSettingsSection('home');
  else if (activeSection !== 'home') setSettingsSection(activeSection);
  syncSettingsControls();
  refreshFaceIdStatus();
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  $('btn-settings').classList.add('active');
  setActiveTab('settings');
  showDrawer($('settings-drawer'));
}

function closeSettings() {
  const drawer = $('settings-drawer');
  if (!isDrawerOpen(drawer)) return;

  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  $('btn-settings').classList.remove('active');

  // 只有邮箱抽屉也没开时才收起 scrim
  if (!isDrawerOpen($('mail-drawer'))) $('drawer-scrim').classList.remove('open');
  finishDrawerClose();
  syncNativeTabBar();
}

const AUTO_LOCK_DEFAULT = 5;
const CLIPBOARD_DEFAULT = 20;

function setSwitch(el, on) {
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

function updateSegmented(container, value) {
  container.dataset.value = String(value);
  // 数值型分段（如自动锁定分钟）按数字比较；外观模式这类字符串值按字符串比较
  const numeric = !Number.isNaN(Number(value));
  container.querySelectorAll('button[data-value]').forEach((btn) => {
    const on = numeric
      ? Number(btn.dataset.value) === Number(value)
      : btn.dataset.value === String(value);
    btn.classList.toggle('active', on);
  });
}

function syncSettingsControls() {
  const autoLock = Number(state.settings.autoLockMinutes ?? AUTO_LOCK_DEFAULT);
  const clipboard = Number(state.settings.clipboardSeconds ?? CLIPBOARD_DEFAULT);

  // 玻璃透明度完全尊重用户设置，绝不因为壁纸强制抬回下限
  const alpha = Number(state.settings.glassAlpha ?? 0.55);

  const slider = $('s-glass');
  slider.value = String(Math.round(alpha * 100));
  $('s-glass-out').textContent = `${Math.round(alpha * 100)}%`;
  applyGlassAlpha(alpha);

  setSwitch($('s-autolock-toggle'), autoLock > 0);
  $('s-autolock-seg').classList.toggle('disabled', autoLock <= 0);
  updateSegmented($('s-autolock-seg'), autoLock > 0 ? autoLock : AUTO_LOCK_DEFAULT);

  setSwitch($('s-clipboard-toggle'), clipboard > 0);
  $('s-clipboard-seg').classList.toggle('disabled', clipboard <= 0);
  updateSegmented($('s-clipboard-seg'), clipboard > 0 ? clipboard : CLIPBOARD_DEFAULT);

  $('s-old').value = '';
  $('s-new').value = '';
  $('s-new2').value = '';
  hide($('settings-error'));

  // 外观模式 / 界面语言
  syncThemeUi();
  renderLanguageList();

  api.info().then((res) => {
    if (res?.ok) $('about-version').textContent = res.data.version;
  });
}

async function handleChangeMaster() {
  const oldPassword = $('s-old').value;
  const newPassword = $('s-new').value;
  const confirm = $('s-new2').value;
  const errorBox = $('settings-error');

  const fail = (msg) => {
    errorBox.textContent = msg;
    show(errorBox);
  };

  hide(errorBox);

  if (!oldPassword) return fail(t('请输入当前主密码'));
  if (newPassword.length < 8) return fail(t('新主密码至少 8 位'));
  if (newPassword !== confirm) return fail(t('两次输入的新密码不一致'));

  try {
    await call(api.changeMaster, { oldPassword, newPassword });
    $('s-old').value = '';
    $('s-new').value = '';
    $('s-new2').value = '';
    toast('主密码已更新');
  } catch (err) {
    fail(err.message);
  }
}

async function saveAutoLock(minutes) {
  state.settings.autoLockMinutes = minutes;
  try {
    await call(api.updateSettings, { autoLockMinutes: minutes });
  } catch (err) {
    toast(err.message);
  }
}

async function saveClipboard(seconds) {
  state.settings.clipboardSeconds = seconds;
  try {
    await call(api.updateSettings, { clipboardSeconds: seconds });
  } catch (err) {
    toast(err.message);
  }
}

/* ============================== 邮箱管理 ============================== */

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;

function isEmailText(text) {
  return typeof text === 'string' && EMAIL_RE.test(text.trim());
}

/* 市面上常见邮箱服务：国内外都有，选一个就能带出图标和名字；最后一个是自定义 */
const MAIL_PROVIDERS = [
  { id: 'gmail', name: 'Gmail', color: '#EA4335', glyph: 'M', domains: ['gmail.com', 'googlemail.com'] },
  { id: 'outlook', name: 'Outlook', color: '#0F6CBD', glyph: 'O', domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'] },
  { id: 'icloud', name: 'iCloud', color: '#3693F3', glyph: 'iC', domains: ['icloud.com', 'me.com', 'mac.com'] },
  { id: 'yahoo', name: 'Yahoo', color: '#6001D2', glyph: 'Y!', domains: ['yahoo.com', 'yahoo.co.jp', 'ymail.com'] },
  { id: 'proton', name: 'Proton', color: '#6D4AFF', glyph: 'P', domains: ['proton.me', 'protonmail.com'] },
  { id: 'zoho', name: 'Zoho', color: '#E42527', glyph: 'Z', domains: ['zoho.com', 'zohomail.com'] },
  { id: 'gmx', name: 'GMX', color: '#1C4A8A', glyph: 'G', domains: ['gmx.com', 'gmx.net'] },
  { id: 'qq', name: 'QQ 邮箱', color: '#12B7F5', glyph: 'QQ', domains: ['qq.com', 'vip.qq.com', 'foxmail.com'] },
  { id: '163', name: '网易163', color: '#D9271E', glyph: '163', domains: ['163.com'] },
  { id: '126', name: '网易126', color: '#D9271E', glyph: '126', domains: ['126.com'] },
  { id: 'yeah', name: '网易Yeah', color: '#E0562A', glyph: 'Y', domains: ['yeah.net'] },
  { id: 'sina', name: '新浪', color: '#E6162D', glyph: 'S', domains: ['sina.com', 'sina.cn', 'vip.sina.com'] },
  { id: 'sohu', name: '搜狐', color: '#E4572E', glyph: 'S', domains: ['sohu.com'] },
  { id: 'aliyun', name: '阿里邮箱', color: '#FF6A00', glyph: 'A', domains: ['aliyun.com', 'alibaba.com', 'alimail.com'] },
  { id: 'exmail', name: '腾讯企业邮', color: '#1E6FFF', glyph: '企', domains: ['exmail.qq.com'] },
  { id: '139', name: '139邮箱', color: '#1B7FD4', glyph: '139', domains: ['139.com'] },
  { id: '189', name: '189邮箱', color: '#2B7BD1', glyph: '189', domains: ['189.cn'] },
  { id: 'custom', name: '自定义', color: '#6B7280', glyph: '＋', domains: [] }
];

function providerById(id) {
  return MAIL_PROVIDERS.find((p) => p.id === id) || MAIL_PROVIDERS[MAIL_PROVIDERS.length - 1];
}

function providerForEmail(email) {
  const m = String(email || '').trim().toLowerCase().match(/@([^@\s]+)$/);
  if (!m) return null;
  const domain = m[1];
  return MAIL_PROVIDERS.find((p) => p.domains.includes(domain)) || null;
}

/** 品牌图标：彩色圆角方块 + 白色字母标识 */
function makeProviderBadge(provider, size) {
  const badge = document.createElement('span');
  badge.className = 'mail-badge' + (size === 'sm' ? ' sm' : '');
  badge.style.background = provider.color;
  const g = document.createElement('span');
  g.className = 'mail-badge-glyph' + (provider.glyph.length > 1 ? ' long' : '');
  g.textContent = provider.glyph;
  badge.appendChild(g);
  return badge;
}

/** 找出所有和邮箱相关的条目 */
function mailEntries() {
  return state.entries.filter((e) => {
    return isEmailText(e.username) || isEmailText(e.title) || isEmailText(e.notes);
  });
}

/** 取一条记录里能当成邮箱的那个字符串 */
function emailOf(entry) {
  if (isEmailText(entry.username)) return entry.username.trim();
  if (isEmailText(entry.title)) return entry.title.trim();
  const m = String(entry.notes || '').match(EMAIL_RE);
  return m ? m[0] : '';
}

/* ---------- 邮箱编辑器（抽屉内的二级面板） ---------- */

let mailEditingId = null;
let mailSelectedProvider = 'custom';
let mailProviderTouched = false;
let mailDeleteArmed = false;

function renderProviderGrid() {
  const grid = $('mail-provider-grid');
  if (!grid) return;
  grid.textContent = '';
  MAIL_PROVIDERS.forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mail-provider' + (p.id === mailSelectedProvider ? ' selected' : '');
    btn.dataset.provider = p.id;
    btn.append(makeProviderBadge(p));
    const name = document.createElement('span');
    name.className = 'mail-provider-name';
    name.textContent = p.name;
    btn.appendChild(name);
    btn.addEventListener('click', () => {
      mailSelectedProvider = p.id;
      mailProviderTouched = true;
      renderProviderGrid();
      const emailInput = $('m-email');
      if (emailInput && p.domains.length && !emailInput.value.trim()) {
        emailInput.placeholder = `name@${p.domains[0]}`;
      }
    });
    grid.appendChild(btn);
  });
}

function openMailEditor(account) {
  mailEditingId = account ? account.id : null;
  mailDeleteArmed = false;
  const email = account?.email || '';
  const guessed = providerForEmail(email);
  mailSelectedProvider = account?.provider || (guessed ? guessed.id : 'custom');
  mailProviderTouched = !!account;

  $('mail-editor-title').textContent = account ? '编辑邮箱账号' : '添加邮箱账号';
  $('m-email').value = email;
  $('m-label').value = account?.label || '';
  $('m-password').value = account?.password || '';
  $('m-password').type = 'password';
  const revealBtn = document.querySelector('[data-reveal="m-password"]');
  if (revealBtn) revealBtn.textContent = '显示';
  hide($('mail-form-error'));
  renderProviderGrid();

  const del = $('btn-mail-delete');
  del.classList.toggle('hidden', !account);
  del.textContent = '删除账号';

  const save = $('btn-mail-save');
  save.textContent = account ? '保存修改' : '保存账号';

  show($('mail-editor'));
  $('mail-drawer').classList.add('editing');
  const bodyEl = $('mail-editor-body');
  if (bodyEl) bodyEl.scrollTop = 0;
  // 不自动聚焦邮箱输入框：否则页面会立刻滚到表单位置，把顶部的邮箱品牌选择挡住
}

function closeMailEditor() {
  hide($('mail-editor'));
  $('mail-drawer').classList.remove('editing');
  mailEditingId = null;
}

async function handleMailSave() {
  const email = $('m-email').value.trim();
  const label = $('m-label').value.trim();
  const password = $('m-password').value;
  const errBox = $('mail-form-error');
  const fail = (msg) => {
    errBox.textContent = msg;
    show(errBox);
  };
  hide(errBox);

  if (!email) return fail('请输入邮箱地址');
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
    return fail('邮箱地址格式不正确');
  }

  const p = providerById(mailSelectedProvider);
  const payload = {
    id: mailEditingId || undefined,
    provider: p.id,
    providerName: p.id === 'custom' ? '自定义邮箱' : p.name,
    email,
    label,
    password
  };

  const saveBtn = $('btn-mail-save');
  saveBtn.disabled = true;
  try {
    await call(api.saveMailAccount, payload);
    const data = await call(api.getData);
    state.mailAccounts = data.mailAccounts || [];
    const wasEditing = !!mailEditingId;
    closeMailEditor();
    renderMailList();
    toast(wasEditing ? '邮箱账号已更新' : '已添加邮箱账号');
  } catch (err) {
    fail(err.message);
  } finally {
    saveBtn.disabled = false;
  }
}

async function handleMailDelete() {
  if (!mailEditingId) return;
  const btn = $('btn-mail-delete');
  if (!mailDeleteArmed) {
    mailDeleteArmed = true;
    btn.textContent = '再点一次确认删除';
    return;
  }
  try {
    await call(api.deleteMailAccount, mailEditingId);
    const data = await call(api.getData);
    state.mailAccounts = data.mailAccounts || [];
    closeMailEditor();
    renderMailList();
    toast('已删除邮箱账号');
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- 邮箱列表 ---------- */

function renderMailList() {
  mailListDirty = false;
  mailListRendered = true;
  const body = $('mail-body');
  body.textContent = '';
  const accounts = state.mailAccounts || [];
  const manualEmails = new Set(accounts.map((a) => String(a.email || '').toLowerCase()));
  const auto = mailEntries().filter((e) => !manualEmails.has(emailOf(e).toLowerCase()));
  $('mail-sub').textContent = t('{n} 个邮箱账号', { n: accounts.length });

  // 顶部添加按钮
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'mail-add-btn';
  addBtn.id = 'btn-mail-add';
  addBtn.innerHTML =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>' +
    '<span>添加邮箱账号</span>';
  addBtn.addEventListener('click', () => openMailEditor(null));
  body.appendChild(addBtn);

  if (accounts.length === 0 && auto.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mail-empty';
    empty.innerHTML =
      '<svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">' +
      '<rect x="8" y="16" width="32" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>' +
      '<path d="M10 18 L24 28 L38 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>' +
      '<div>还没有邮箱账号。<br>点上面的「添加邮箱账号」，选一个常用邮箱品牌，<br>填写邮箱地址就能加密存进保险库。</div>';
    body.appendChild(empty);
    return;
  }

  if (accounts.length > 0) {
    const list = document.createElement('div');
    list.className = 'mail-list';
    accounts.forEach((acc, index) => {
      const p = providerById(acc.provider);
      const row = document.createElement('div');
      row.className = 'mail-item';
      row.style.animationDelay = `${Math.min(index, 14) * 28}ms`;

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'mail-main';
      main.title = '编辑这个邮箱账号';
      main.appendChild(makeProviderBadge(p, 'sm'));

      const meta = document.createElement('span');
      meta.className = 'mail-meta';
      const title = document.createElement('span');
      title.className = 'mail-title';
      title.textContent = acc.label || acc.providerName || acc.email;
      const emailEl = document.createElement('span');
      emailEl.className = 'mail-email';
      emailEl.textContent = acc.email;
      const tag = document.createElement('span');
      tag.className = 'mail-tag';
      tag.textContent = p.id === 'custom' ? '自定义邮箱' : p.name;
      meta.append(title, emailEl, tag);
      main.appendChild(meta);
      main.addEventListener('click', () => openMailEditor(acc));

      const actions = document.createElement('div');
      actions.className = 'mail-actions';
      actions.appendChild(makeMiniBtn('邮箱', () => copyFieldValue(acc.email, '邮箱已复制')));
      const passBtn = makeMiniBtn('密码', () => {
        if (!acc.password) return;
        copyFieldValue(acc.password, '密码已复制');
      });
      if (!acc.password) {
        passBtn.disabled = true;
        passBtn.classList.add('is-disabled');
      }
      actions.appendChild(passBtn);

      row.append(main, actions);
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  if (auto.length > 0) {
    const heading = document.createElement('div');
    heading.className = 'mail-section-title';
    heading.textContent = accounts.length > 0 ? '记录中的邮箱' : '来自保险库记录的邮箱';
    body.appendChild(heading);

    const list = document.createElement('div');
    list.className = 'mail-list';
    auto.forEach((entry, index) => {
      const email = emailOf(entry);
      const row = document.createElement('div');
      row.className = 'mail-item';
      row.style.animationDelay = `${Math.min(index, 14) * 28}ms`;

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'mail-main';
      main.title = '查看这条记录';
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      setAvatar(avatar, entry.title || email);
      const meta = document.createElement('span');
      meta.className = 'mail-meta';
      const title = document.createElement('span');
      title.className = 'mail-title';
      title.textContent = entry.title || '(无标题)';
      const emailEl = document.createElement('span');
      emailEl.className = 'mail-email';
      emailEl.textContent = email;
      meta.append(title, emailEl);
      main.append(avatar, meta);
      main.addEventListener('click', () => {
        closeMailDrawer();
        selectEntry(entry.id);
      });

      const actions = document.createElement('div');
      actions.className = 'mail-actions';
      actions.appendChild(makeMiniBtn('邮箱', () => copyFieldValue(email, '邮箱已复制')));
      const passBtn = makeMiniBtn('密码', () => {
        if (!entry.password) return;
        copyFieldValue(entry.password, '密码已复制');
      });
      if (!entry.password) {
        passBtn.disabled = true;
        passBtn.classList.add('is-disabled');
      }
      actions.appendChild(passBtn);

      row.append(main, actions);
      list.appendChild(row);
    });
    body.appendChild(list);
  }
}

function openMailDrawer() {
  const mobile = isMobileTabLayout();
  if (!mobile) {
    hide($('mail-editor'));
    mailEditingId = null;
    renderMailList();
  } else if (!mailListRendered || mailListDirty) {
    // 手机端只在数据变化时重绘；切 Tab 返回不重建页面，保留滚动位置与邮箱编辑页（导航栈）
    renderMailList();
  }
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  $('btn-mail').classList.add('active');
  setActiveTab('mail');
  showDrawer($('mail-drawer'));
}

function closeMailDrawer() {
  const drawer = $('mail-drawer');
  if (!isDrawerOpen(drawer)) return;

  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  if (!isMobileTabLayout()) {
    hide($('mail-editor'));
    mailEditingId = null;
  }
  $('btn-mail').classList.remove('active');

  if (!isDrawerOpen($('settings-drawer'))) $('drawer-scrim').classList.remove('open');
  finishDrawerClose();
  syncNativeTabBar();
}

/* ============================== 壁纸 ============================== */

const WALLPAPER_MEDIA_URL = 'passvault-media://wallpaper';

/**
 * 按图片真实尺寸切换「铺满」或「模糊底+居中」。
 * poor=1（低分辨率或非 16:9，多半是 WE 的方形缩略图）时开 fit 模式：
 * 底下一层放同一张图做模糊背景，上面一层居中原图，不再强行放大铺满。
 */
function updateWallpaperFit(img) {
  const wrap = $('wallpaper-media');
  if (!wrap) return;
  if (!img || img.dataset.poor !== '1') {
    wrap.classList.remove('wallpaper-fit');
    return;
  }
  wrap.classList.add('wallpaper-fit');
  wrap.style.setProperty('--fit-w', `${Number(img.dataset.nw) || 1280}px`);
  wrap.style.setProperty('--fit-h', `${Number(img.dataset.nh) || 1280}px`);
  wrap.style.setProperty('--fit-bg', `url("${img.src}")`);
}

/** 采样壁纸平均亮度：暗图时给 html 加 dark-wallpaper，导航栏自动切白字 + 深色玻璃 */
function detectWallpaperDark(media) {
  try {
    if (!media || !media.videoWidth && !media.naturalWidth) return;
    const w = media.videoWidth || media.naturalWidth;
    const h = media.videoHeight || media.naturalHeight;
    if (!w || !h) return;
    const cv = document.createElement('canvas');
    cv.width = 24;
    cv.height = 24;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(media, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    const lum = sum / (data.length / 4) / 255;
    document.documentElement.classList.toggle('dark-wallpaper', lum < 0.46);
  } catch {
    document.documentElement.classList.remove('dark-wallpaper');
  }
}

function applyWallpaper(config) {
  const img = $('wallpaper-img');
  const video = $('wallpaper-video');
  const label = $('wp-current');
  const kind = config?.kind || 'none';
  const active = kind !== 'none';
  wallpaperActive = active;

  // 有照片时加一层提亮遮罩。遮罩只负责"抬亮壁纸"，让深色文字压得住；
  // 真正决定玻璃通透度的还是 --glass-alpha。低透明时文字会靠 .glass-lowalpha
  // 的弥散光晕保证清晰，所以遮罩可以调得比之前更轻，壁纸更真实。
  document.documentElement.style.setProperty(
    '--wallpaper-scrim',
    active ? '0.20' : '0'
  );

  if (kind !== 'image' && kind !== 'video') {
    document.documentElement.classList.remove('dark-wallpaper');
  }

  if (kind === 'image') {
    hide(video);
    video.pause();
    video.removeAttribute('src');

    // 载入后按真实尺寸决定用「铺满」还是「模糊底+居中」。
    // Wallpaper Engine 的场景壁纸只有一张 1:1 小缩略图，直接 cover 铺满
    // 会糊成马赛克、方图也被裁成怪比例，这类改用 fit 模式更耐看。
    img.addEventListener(
      'load',
      () => {
        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        const ratio = w > 0 && h > 0 ? w / h : 0;
        const isWide = Math.abs(ratio - 16 / 9) < 0.06;
        const lowRes = w < 1280 || h < 720;
        img.dataset.poor = lowRes || !isWide ? '1' : '0';
        img.dataset.nw = String(w);
        img.dataset.nh = String(h);
        updateWallpaperFit(img);
        detectWallpaperDark(img);
      },
      { once: true }
    );
    // 图片已在缓存时 load 不会再次触发，这里直接检测一次
    if (img.complete && img.naturalWidth) {
      updateWallpaperFit(img);
      detectWallpaperDark(img);
    }

    img.src = config?.url || `${WALLPAPER_MEDIA_URL}?t=${Date.now()}`;
    show(img);
  } else if (kind === 'video') {
    hide(img);
    img.removeAttribute('src');
    img.dataset.poor = '0';
    updateWallpaperFit(img);
    video.src = config?.url || `${WALLPAPER_MEDIA_URL}?t=${Date.now()}`;
    show(video);
    video.addEventListener('loadeddata', () => detectWallpaperDark(video), { once: true });
    video.play().catch(() => {
      /* 自动播放被拦时静默，用户点一下界面即可恢复 */
    });
  } else {
    hide(img);
    hide(video);
    img.removeAttribute('src');
    img.dataset.poor = '0';
    updateWallpaperFit(img);
    video.pause();
    video.removeAttribute('src');
  }

  if (label) {
    label.textContent = kind === 'none'
      ? t('当前：{v}', { v: t('默认渐变') })
      : t('当前：{v}', { v: config.name || t('自定义壁纸') });
  }

  try {
    localStorage.setItem(
      'passvault.wallpaper',
      JSON.stringify(wallpaperForStorage(kind === 'none' ? { kind: 'none' } : config))
    );
  } catch {
    /* 忽略 */
  }

  currentWallpaper = kind === 'none' ? { kind: 'none' } : wallpaperForStorage(config);
  return { raisedAlpha: false };
}

/** 只保留重启后仍然有效的壁纸信息：不把大体积 data URL / 临时 blob 地址写进本地存储 */
function wallpaperForStorage(config) {
  if (!config || !config.kind || config.kind === 'none') return { kind: 'none' };
  const out = { kind: config.kind, name: config.name || '' };
  if (config.path) out.path = config.path;
  if (config.url && !/^(data:|blob:)/i.test(config.url) && config.url !== config.path) {
    out.url = config.url;
  }
  return out;
}

function applyWallpaperBlur(px) {
  const value = Math.min(24, Math.max(0, Number(px) || 0));
  document.documentElement.style.setProperty('--wallpaper-blur', `${value}px`);
  try {
    localStorage.setItem('passvault.wallpaperBlur', String(value));
  } catch {
    /* 忽略 */
  }
  return value;
}

/** 启动时恢复上次的壁纸：先告诉主进程允许读取哪个文件，再设给 <img>/<video> */
async function restoreWallpaper(fallbackConfig) {
  let savedBlur = 0;
  let config = null;

  try {
    savedBlur = Number(localStorage.getItem('passvault.wallpaperBlur') || 0);
    config = JSON.parse(localStorage.getItem('passvault.wallpaper') || 'null');
  } catch {
    /* 忽略 */
  }

  // 本地存储里没有（旧版本配额写满 / 被清理）时，用保险库设置里的壁纸兜底
  if ((!config || !config.kind || config.kind === 'none' || !config.path) && fallbackConfig) {
    config = fallbackConfig;
  }

  applyWallpaperBlur(savedBlur);
  $('s-wp-blur').value = String(savedBlur);
  $('s-wp-blur-out').textContent = `${savedBlur} px`;

  if (!config || !config.path || config.kind === 'none') {
    applyWallpaper({ kind: 'none' });
    return;
  }

  try {
    const res = await api.applyWallpaper({ path: config.path });
    if (res?.ok && res.data && res.data.kind && res.data.kind !== 'none') {
      const d = res.data;
      const next = {
        kind: d.kind,
        name: config.name || d.name,
        path: d.path || config.path,
        url: d.url
      };
      applyWallpaper(next);
      // 旧版 data URL 壁纸迁移到文件 / IndexedDB 后，同步更新设置里的配置
      if (d.migrated || d.path !== config.path) {
        saveWallpaperSetting(next);
      }
    } else {
      applyWallpaper({ kind: 'none' });
    }
  } catch {
    applyWallpaper({ kind: 'none' });
  }
}

async function saveWallpaperSetting(config) {
  try {
    await call(api.updateSettings, { wallpaper: wallpaperForStorage(config) });
  } catch {
    /* 保险库没解锁时存不进去，靠 localStorage 兜底 */
  }
}

async function chooseWallpaper(kind) {
  try {
    const res =
      kind === 'image'
        ? await call(api.pickWallpaperImage)
        : await call(api.pickWallpaperVideo);

    if (!res || res.canceled) return;

    const config = { kind: res.kind, name: res.name, path: res.path, url: res.url };
    applyWallpaper(config);
    await saveWallpaperSetting(config);
    toast('壁纸已更换');
  } catch (err) {
    toast(err.message);
  }
}

async function resetWallpaper() {
  try {
    await api.clearWallpaper();
  } catch {
    /* 忽略 */
  }
  applyWallpaper({ kind: 'none' });
  await saveWallpaperSetting({ kind: 'none' });
  toast('已恢复默认壁纸');
}

function renderWallpaperList(data) {
  const list = $('wp-list');
  list.textContent = '';

  const items = data?.items || [];
  const libraries = data?.libraries || [];

  if (libraries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'modal-empty';
    empty.textContent = t('没有找到 Steam 库。可以点右上角「添加文件夹」，直接指向壁纸引擎的 projects 目录，或者任意一个装着壁纸的文件夹。');
    list.appendChild(empty);
    $('wp-modal-sub').textContent = '未找到 Steam 库';
    return;
  }

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'modal-empty';
    empty.textContent = t('找到了 Steam 库，但里面没有壁纸引擎的项目。') +
      t('去创意工坊订阅几张，或者用「创建壁纸」做一个，再回来刷新。');
    list.appendChild(empty);
    $('wp-modal-sub').textContent = t('已找到 {n} 个 Steam 库', { n: libraries.length });
    return;
  }

  $('wp-modal-sub').textContent =
    t('已找到 {n} 个 Steam 库 · {m} 张壁纸', { n: libraries.length, m: items.length });

  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wp-item';

    const thumb = document.createElement('img');
    thumb.className = 'wp-thumb';
    thumb.alt = item.title;
    if (item.previewUrl) {
      thumb.src = item.previewUrl;
    } else {
      thumb.removeAttribute('src');
    }

    const name = document.createElement('div');
    name.className = 'wp-name';
    name.textContent = item.title;

    const note = document.createElement('div');
    note.className = 'wp-note';
    note.textContent = item.note;

    btn.append(thumb, name, note);

    btn.addEventListener('click', async () => {
      const target = item.playable ? item.mediaPath : item.fallbackPath;
      if (!target) {
        toast('这张壁纸没有可用的静态预览');
        return;
      }

      try {
        const res = await call(api.applyWallpaper, { path: target });
        const config = { kind: res.kind, name: item.title, path: target, url: res.url };
        applyWallpaper(config);
        await saveWallpaperSetting(config);
        hide($('wp-modal'));
        toast(t('已应用「{name}」', { name: item.title }));
      } catch (err) {
        toast(err.message);
      }
    });

    list.appendChild(btn);
  }
}

async function addWallpaperFolder() {
  try {
    const res = await call(api.addWallpaperFolder);
    if (!res || res.canceled) return;
    renderWallpaperList(res.data);
    toast('已添加文件夹');
  } catch (err) {
    toast(err.message);
  }
}

async function openWallpaperEngine() {
  show($('wp-modal'));
  $('wp-modal-sub').textContent = '正在扫描 Steam 库…';
  $('wp-list').textContent = '';

  try {
    const data = await call(api.scanWallpapers);
    renderWallpaperList(data);
  } catch (err) {
    $('wp-modal-sub').textContent = '扫描失败';
    const empty = document.createElement('div');
    empty.className = 'modal-empty';
    empty.textContent = err.message;
    $('wp-list').appendChild(empty);
  }
}

/* ============================== 事件绑定 ============================== */

function bindEvents() {
  $('lock-form').addEventListener('submit', handleLockSubmit);

  // 激活页（仅安卓版会显示）
  const activateForm = $('activate-form');
  if (activateForm) activateForm.addEventListener('submit', handleActivateSubmit);
  const copyDeviceBtn = $('btn-copy-device');
  if (copyDeviceBtn) copyDeviceBtn.addEventListener('click', handleCopyDeviceCode);

  const faceBtn = $('btn-faceid');
  if (faceBtn) faceBtn.addEventListener('click', handleFaceIdUnlock);
  const faceToggle = $('s-faceid-toggle');
  if (faceToggle) {
    faceToggle.addEventListener('click', async () => {
      if (faceIdStatus.enabled) {
        try {
          await call(api.biometricDisable);
          state.settings.biometric = false;
          faceIdStatus.enabled = false;
          faceIdConfirmOpen = false;
          syncFaceIdUi();
          toast(t('{name}解锁已关闭', { name: faceIdLabel() }));
        } catch (err) {
          toast(err.message);
        }
        return;
      }
      if (!faceIdStatus.available) {
        toast(
          faceIdStatus.supported
            ? (APP_PLATFORM === 'android'
                ? t('此设备暂不可用生物识别解锁，请先在系统设置中录入指纹或面容')
                : t('此设备暂不可用面容解锁，请先在系统设置中录入面容 ID'))
            : (APP_PLATFORM === 'android' ? t('仅在安卓原生 App 中可用') : t('仅在 iPhone 原生 App 中可用'))
        );
        return;
      }
      faceIdConfirmOpen = true;
      syncFaceIdUi();
      $('s-faceid-pw').value = '';
      setTimeout(() => $('s-faceid-pw').focus(), 60);
    });
  }
  const faceEnable = $('btn-faceid-enable');
  if (faceEnable) faceEnable.addEventListener('click', handleFaceIdEnable);
  const faceCancel = $('btn-faceid-cancel');
  if (faceCancel) {
    faceCancel.addEventListener('click', () => {
      faceIdConfirmOpen = false;
      $('s-faceid-pw').value = '';
      syncFaceIdUi();
    });
  }
  const facePw = $('s-faceid-pw');
  if (facePw) {
    facePw.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleFaceIdEnable();
      }
    });
  }

  // 邮箱编辑器
  const mailBack = $('btn-mail-back');
  if (mailBack) mailBack.addEventListener('click', closeMailEditor);
  const mailSave = $('btn-mail-save');
  if (mailSave) mailSave.addEventListener('click', handleMailSave);
  const mailDel = $('btn-mail-delete');
  if (mailDel) mailDel.addEventListener('click', handleMailDelete);
  const mailEmail = $('m-email');
  if (mailEmail) {
    mailEmail.addEventListener('input', () => {
      if (!mailEmail.value.trim()) mailProviderTouched = false;
      if (mailProviderTouched && mailSelectedProvider !== 'custom') return;
      const guess = providerForEmail(mailEmail.value);
      const next = guess ? guess.id : 'custom';
      if (next !== mailSelectedProvider) {
        mailSelectedProvider = next;
        renderProviderGrid();
      }
    });
    mailEmail.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleMailSave();
      }
    });
  }

  document.querySelectorAll('[data-reveal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.reveal);
      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      btn.textContent = isPassword ? t('隐藏') : t('显示');
      // 密码显影：显示密码时让字符从模糊慢慢浮现
      if (isPassword && effects.reveal && input.type === 'text') {
        input.classList.remove('pw-reveal');
        void input.offsetWidth;
        input.classList.add('pw-reveal');
      } else {
        input.classList.remove('pw-reveal');
      }
    });
  });

  $('master-password').addEventListener('input', () => {
    if (state.createMode) {
      renderStrength(
        $('master-password').value,
        $('strength-fill'),
        $('strength-label')
      );
    }
  });

  // 分类是动态渲染的，用事件委托而不是逐个绑定
  $('category-nav').addEventListener('click', (event) => {
    const btn = event.target.closest('.nav-item[data-filter]');
    if (!btn) return;

    state.filter = btn.dataset.filter;
    updateNavActive();
    renderList();
    closeSettings();
    closeSidebar();
  });

  $('btn-add-category').addEventListener('click', openCategoryInput);
  $('category-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitCategory();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      hide($('category-input-wrap'));
    }
  });
  $('category-input').addEventListener('blur', () => {
    // 失焦时如果没输入内容就收起，避免一直占着位置
    setTimeout(() => {
      if (!$('category-input').value.trim()) hide($('category-input-wrap'));
    }, 120);
  });

  $('search').addEventListener('input', (event) => {
    state.query = event.target.value;
    renderList();
  });

  $('btn-new').addEventListener('click', () => openEditor(null));
  $('btn-edit').addEventListener('click', () => {
    const entry = state.entries.find((e) => e.id === state.selectedId);
    if (entry) openEditor(entry);
  });
  $('btn-delete').addEventListener('click', handleDelete);
  $('btn-cancel').addEventListener('click', () => {
    if (state.selectedId) selectEntry(state.selectedId);
    else showEmptyState();
  });
  const detailBack = $('btn-detail-back');
  if (detailBack) detailBack.addEventListener('click', () => showEmptyState());

  $('entry-form').addEventListener('submit', handleSaveEntry);
  // 自定义图标：从相册选择图片（自动裁成正方形压缩保存），可清除回标题首字母
  const pickIconBtn = $('btn-pick-icon');
  const iconFileInput = $('f-icon-file');
  const clearIconBtn = $('btn-clear-icon');
  if (pickIconBtn && iconFileInput) {
    pickIconBtn.addEventListener('click', () => iconFileInput.click());
    iconFileInput.addEventListener('change', async () => {
      const file = iconFileInput.files && iconFileInput.files[0];
      if (!file) return;
      try {
        editorIcon = await readIconFromFile(file);
        renderEditorIcon();
      } catch (err) {
        toast(err.message || '读取图片失败');
        iconFileInput.value = '';
      }
    });
  }
  if (clearIconBtn) {
    clearIconBtn.addEventListener('click', () => {
      editorIcon = '';
      renderEditorIcon();
    });
  }
  const titleInput = $('f-title');
  if (titleInput) titleInput.addEventListener('input', () => { if (!editorIcon) renderEditorIcon(); });
  $('f-password').addEventListener('input', () => {
    renderStrength($('f-password').value, $('pw-strength-fill'), $('pw-strength-label'));
  });
  $('f-category').addEventListener('change', () => {
    syncCustomCategoryField();
    if ($('f-category').value === 'other') {
      const input = $('f-custom-cat');
      if (input && !input.value) setTimeout(() => input.focus(), 40);
    }
  });

  $('gen-length').addEventListener('input', () => {
    $('gen-length-out').textContent = $('gen-length').value;
    refreshGenerator();
  });
  ['gen-upper', 'gen-lower', 'gen-digits', 'gen-symbols'].forEach((id) => {
    $(id).addEventListener('change', refreshGenerator);
  });
  $('btn-gen-refresh').addEventListener('click', refreshGenerator);
  $('btn-gen-use').addEventListener('click', () => {
    const value = $('gen-preview').dataset.value;
    if (!value) return;
    $('f-password').value = value;
    renderStrength(value, $('pw-strength-fill'), $('pw-strength-label'));
    toast('已填入生成的密码');
  });

  $('btn-settings').addEventListener('click', () => {
    closeSidebar();
    openSettings();
  });
  $('btn-mail').addEventListener('click', () => {
    closeSidebar();
    openMailDrawer();
  });
  $('btn-mail-close').addEventListener('click', closeMailDrawer);

  $('btn-lock').addEventListener('click', async () => {
    closeSidebar();
    await api.lock();
  });

  // 移动端：分类抽屉的打开 / 关闭
  const menuBtn = $('btn-menu');
  if (menuBtn) menuBtn.addEventListener('click', openSidebar);
  const sidebarScrim = $('sidebar-scrim');
  if (sidebarScrim) sidebarScrim.addEventListener('click', closeSidebar);

  // 移动端：底部导航栏（列表 / 邮箱 / 设置）
  const tabList = $('tab-list');
  if (tabList) {
    tabList.addEventListener('click', () => {
      closeSettings();
      closeMailDrawer();
      closeSidebar();
      setActiveTab('list');
    });
  }
  const tabMail = $('tab-mail');
  if (tabMail) {
    tabMail.addEventListener('click', () => {
      closeSidebar();
      openMailDrawer();
    });
  }
  const tabSettings = $('tab-settings');
  if (tabSettings) {
    tabSettings.addEventListener('click', () => {
      closeSidebar();
      openSettings();
    });
  }

  $('s-glass').addEventListener('input', (event) => {
    const percent = Number(event.target.value);
    $('s-glass-out').textContent = `${percent}%`;
    applyGlassAlpha(percent / 100);
    // 拖动过程中就防抖保存，避免只触发 input 不触发 change 时丢设置
    queueSaveGlassAlpha(percent / 100);
  });

  $('s-glass').addEventListener('change', (event) => {
    const alpha = Number(event.target.value) / 100;
    applyGlassAlpha(alpha);
    flushSaveGlassAlpha(alpha);
  });

  $('s-autolock-toggle').addEventListener('click', async () => {
    const turningOn = $('s-autolock-toggle').getAttribute('aria-checked') !== 'true';
    const minutes = turningOn
      ? Number($('s-autolock-seg').dataset.value || AUTO_LOCK_DEFAULT)
      : 0;

    setSwitch($('s-autolock-toggle'), turningOn);
    $('s-autolock-seg').classList.toggle('disabled', !turningOn);
    await saveAutoLock(minutes);
    toast(turningOn ? t('闲置 {n} 分钟后自动锁定', { n: minutes }) : t('已关闭自动锁定'));
  });

  $('s-autolock-seg').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-value]');
    if (!btn) return;
    const minutes = Number(btn.dataset.value);
    updateSegmented($('s-autolock-seg'), minutes);
    setSwitch($('s-autolock-toggle'), true);
    $('s-autolock-seg').classList.remove('disabled');
    await saveAutoLock(minutes);
    toast(t('闲置 {n} 分钟后自动锁定', { n: minutes }));
  });

  $('s-clipboard-toggle').addEventListener('click', async () => {
    const turningOn = $('s-clipboard-toggle').getAttribute('aria-checked') !== 'true';
    const seconds = turningOn
      ? Number($('s-clipboard-seg').dataset.value || CLIPBOARD_DEFAULT)
      : 0;

    setSwitch($('s-clipboard-toggle'), turningOn);
    $('s-clipboard-seg').classList.toggle('disabled', !turningOn);
    await saveClipboard(seconds);
    toast(turningOn ? t('复制后 {n} 秒清空剪贴板', { n: seconds }) : t('已关闭剪贴板自动清空'));
  });

  $('s-clipboard-seg').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-value]');
    if (!btn) return;
    const seconds = Number(btn.dataset.value);
    updateSegmented($('s-clipboard-seg'), seconds);
    setSwitch($('s-clipboard-toggle'), true);
    $('s-clipboard-seg').classList.remove('disabled');
    await saveClipboard(seconds);
    toast(t('复制后 {n} 秒清空剪贴板', { n: seconds }));
  });

  $('btn-change-master').addEventListener('click', handleChangeMaster);

  $('btn-export').addEventListener('click', async () => {
    try {
      const res = await call(api.exportVault);
      if (res?.canceled) return;
      toast(res?.message || '备份已导出', res?.saved ? 3200 : 2200);
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-import').addEventListener('click', async () => {
    try {
      const res = await call(api.importVault);
      if (res?.canceled) return;
      toast(res.message || '已导入');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-reveal').addEventListener('click', async () => {
    try {
      const res = await call(api.revealVault);
      if (res?.canceled) return;
      toast(res?.message || '备份已导出', res?.saved ? 3200 : 2200);
    } catch (err) {
      toast(err.message);
    }
  });

  /* ---------- 壁纸 ---------- */

  $('btn-wp-image').addEventListener('click', () => chooseWallpaper('image'));
  $('btn-wp-video').addEventListener('click', () => chooseWallpaper('video'));
  $('btn-wp-engine').addEventListener('click', openWallpaperEngine);
  $('btn-wp-reset').addEventListener('click', resetWallpaper);

  $('btn-wp-close').addEventListener('click', () => hide($('wp-modal')));
  $('btn-wp-add-folder').addEventListener('click', addWallpaperFolder);
  $('wp-modal').addEventListener('click', (event) => {
    if (event.target === $('wp-modal')) hide($('wp-modal'));
  });

  $('btn-settings-close').addEventListener('click', closeSettings);
  $('drawer-scrim').addEventListener('click', () => {
    if ($('mail-drawer').classList.contains('open')) closeMailDrawer();
    else closeSettings();
  });

  // 设置两级导航：点击分类卡片进入二级详情页，点返回回到首页
  $('settings-cards').addEventListener('click', (event) => {
    const card = event.target.closest('.settings-card');
    if (card && card.dataset.section) setSettingsSection(card.dataset.section);
  });
  $('settings-back').addEventListener('click', () => setSettingsSection('home'));

  // 外观模式：跟随系统 / 浅色 / 深色
  const themeSeg = $('s-theme-seg');
  if (themeSeg) {
    themeSeg.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-value]');
      if (!btn) return;
      applyTheme(btn.dataset.value, true);
    });
  }

  // 列表显示大小：标准 / 大 / 超大
  const sizeSeg = $('s-list-size-seg');
  if (sizeSeg) {
    sizeSeg.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-value]');
      if (!btn) return;
      applyListSize(btn.dataset.value, true);
    });
  }


  // 界面语言
  const langList = $('lang-list');
  if (langList) {
    langList.addEventListener('click', (event) => {
      const btn = event.target.closest('.lang-option');
      if (!btn || !btn.dataset.lang) return;
      applyLanguage(btn.dataset.lang, true);
    });
  }

  // 版本更新内容弹窗
  const wnClose = $('btn-wn-close');
  if (wnClose) wnClose.addEventListener('click', () => closeWhatsNew(true));
  const wnModal = $('whats-new-modal');
  if (wnModal) {
    wnModal.addEventListener('click', (event) => {
      if (event.target === wnModal) closeWhatsNew(true);
    });
  }
  const wnBtn = $('btn-whats-new');
  if (wnBtn) wnBtn.addEventListener('click', () => showWhatsNew());

  // 新版本大更新介绍海报
  const muClose = $('btn-mu-close');
  if (muClose) muClose.addEventListener('click', () => closeMajorUpdate(true));
  const muModal = $('major-update-modal');
  if (muModal) {
    muModal.addEventListener('click', (event) => {
      if (event.target === muModal) closeMajorUpdate(true);
    });
  }

  // 用户主动去点主密码输入框：取消本次自动弹出的面容 / 指纹验证
  const lockCardEl = document.querySelector('.lock-card');
  if (lockCardEl) {
    lockCardEl.addEventListener('pointerdown', () => {
      if (!$('lock-view').classList.contains('hidden')) cancelPendingAutoBio();
    }, { passive: true });
  }
  $('master-password').addEventListener('keydown', () => {
    if (!$('lock-view').classList.contains('hidden')) cancelPendingAutoBio();
  });

  $('s-wp-blur').addEventListener('input', (event) => {
    const px = applyWallpaperBlur(event.target.value);
    $('s-wp-blur-out').textContent = `${px} px`;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && majorUpdateOpen) {
      event.preventDefault();
      closeMajorUpdate(true);
      return;
    }
    if (event.key === 'Escape' && whatsNewOpen) {
      event.preventDefault();
      closeWhatsNew(true);
      return;
    }

    if (event.key === 'Escape' && $('app-view').classList.contains('sidebar-open')) {
      event.preventDefault();
      closeSidebar();
      return;
    }

    if (event.key === 'Escape' && !$('wp-modal').classList.contains('hidden')) {
      event.preventDefault();
      hide($('wp-modal'));
      return;
    }

    if (event.key === 'Escape' && $('mail-drawer').classList.contains('open')) {
      event.preventDefault();
      closeMailDrawer();
      return;
    }

    if (event.key === 'Escape' && $('settings-drawer').classList.contains('open')) {
      event.preventDefault();
      // 先退到设置首页，首页上再按一次才关闭抽屉
      if (activeSection !== 'home') setSettingsSection('home');
      else closeSettings();
      return;
    }

    const appVisible = !$('app-view').classList.contains('hidden');
    if (!appVisible) return;

    if (event.key === 'Escape' && state.view === 'edit') {
      event.preventDefault();
      if (state.selectedId) selectEntry(state.selectedId);
      else showEmptyState();
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'f' && state.view !== 'settings') {
      event.preventDefault();
      $('search').focus();
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openEditor(null);
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      api.lock();
    }
  });

  // 任何活动都通知主进程重置自动锁计时
  let lastTouch = 0;
  const touch = () => {
    const now = Date.now();
    if (now - lastTouch > 20000) {
      lastTouch = now;
      api.touch();
    }
  };
  ['mousemove', 'keydown', 'click', 'wheel', 'touchstart'].forEach((type) => {
    document.addEventListener(type, touch, { passive: true });
  });

  api.onLocked((payload) => {
    showLockView(payload?.reason);
  });
}

/* ============================== 启动 ============================== */

/**
 * 给所有 [data-glass] 元素装上液态玻璃。
 * 隐藏状态下元素尺寸为 0，库内部的 ResizeObserver 会在显示后自动补算。
 */
function mountGlass() {
  if (typeof LiquidGlass === 'undefined') return;

  document.querySelectorAll('[data-glass]').forEach((el) => {
    if (el.dataset.glassReady) return;
    el.dataset.glassReady = '1';

    LiquidGlass.install(el, {
      radius: Number(el.dataset.radius || 22),
      band: Number(el.dataset.band || 16),
      scale: Number(el.dataset.scale || 20),
      blur: Number(el.dataset.blur || 8)
    });
  });
}

/**
 * 给圆形玻璃按钮 / 悬浮水滴装上「玻璃珠透镜」（参考 CodePen Liquid Glass 的圆球效果）：
 *   - Chromium：圆形凸透镜折射（SVG 位移贴图），悬停 / 按下时鼓起放大
 *   - iPhone WKWebView：不建滤镜，玻璃珠观感由 CSS 径向高光 + 亮边环 + 原生模糊负责
 */
function mountGlassBeads() {
  if (typeof LiquidGlass === 'undefined' || !LiquidGlass.installLens) return;
  const beads = [
    // 加号球：降低高光强度、加强模糊，做出更通透的磨砂玻璃珠质感
    ['glass-orb', { thickness: 17, ior: 1.62, saturate: 1.32, specular: 0.24, bulge: 1.4, blur: 1.3 }],
    ['btn-menu', { thickness: 11, ior: 1.6, saturate: 1.2, specular: 0.68, bulge: 1.32 }],
    ['btn-detail-back', { thickness: 10, ior: 1.6, saturate: 1.2, specular: 0.68, bulge: 1.3 }],
  ];
  beads.forEach(([id, opts]) => {
    const el = $(id);
    if (!el || el._lgLens) return;
    el._lgLens = true;
    LiquidGlass.installLens(el, opts);
  });
}

/**
 * 给可点击的玻璃元素装上「触控水滴」互动（按压局部变形 + 跟手高光）。
 *
 * 关键：必须在启动时一次性装好（含之后动态渲染出来的元素，用 MutationObserver 补装），
 * 不能等 pointerover 时再往按钮里插入高光节点 —— iOS 上在触摸序列中途改动被点元素的
 * DOM，可能让这次点击落空（表现为「有些按钮点了没反应」）。
 */
function mountDroplets() {
  if (typeof LiquidGlass === 'undefined' || !LiquidGlass.installDroplet) return;
  const SEL = '.btn, .nav-item, .settings-card, .mini-btn, .settings-back, .tab-item, .drawer-close, .reveal-btn, .switch, .quick-chip, .mail-add-btn, .mail-provider, .faceid-btn';

  const attach = (root) => {
    if (!root || root.nodeType !== 1) return;
    const targets = [];
    if (root.matches && root.matches(SEL)) targets.push(root);
    if (root.querySelectorAll) root.querySelectorAll(SEL).forEach((el) => targets.push(el));
    targets.forEach((el) => {
      if (el._lgDroplet) return;
      el._lgDroplet = true;
      LiquidGlass.installDroplet(el);
    });
  };

  attach(document.body);

  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((n) => attach(n));
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }
}

/* ============================== 底部导航栏：液态高光 + 弹簧物理拖动 ============================== */

/**
 * iOS 26 原生风格的状态栏交互（带物理引擎）：
 *   - 气泡不是硬贴在手指上，而是一颗有质量的「液滴」：用弹簧（刚度 520 / 阻尼 30）追手指，
 *     所以起手有轻微滞后、跟手顺滑
 *   - 实时速度驱动挤压拉伸：拖得越快，沿运动方向拉得越长、垂直方向压得越扁
 *   - 拖到两端有橡皮筋阻尼（越界只跟一点点），松手弹回
 *   - 松手按惯性投射落点（速度 × 0.16s），再用欠阻尼弹簧（刚度 300 / 阻尼 19）过冲回弹到目标标签
 *   - 气泡滑过哪个标签，该标签图标就「啵」地弹一下 + 轻触感（Capacitor Haptics）
 *   - 玻璃高光始终跟随手指（--tx/--ty），气泡表面也有一团跟手高光（--px/--py）
 *   - 轻点不拖动时完全不影响原有 click 逻辑
 */
function mountTabbarGlow() {
  const bar = $('tabbar');
  const bg = $('tabbar-bg');
  const inner = $('tabbar-inner');
  const pill = $('tab-pill');
  if (!bar || !bg || !inner || !pill) return;

  const items = Array.from(bar.querySelectorAll('.tab-item'));
  const mq = window.matchMedia('(max-width: 640px)');
  const PAD = 5; // .tabbar-inner 的内边距，和 CSS 保持一致

  // 液态玻璃胶囊本体：Chromium 给整条底栏装真实边缘折射（SVG 位移贴图 + 镜面高光），
  // 再追加原生 blur/saturate 保留磨砂通透感；WebKit（iPhone）不支持 backdrop url()，
  // 继续走 CSS 的原生 blur + 高光边缘，不建滤镜。
  if (
    !document.documentElement.classList.contains('lg-webkit') &&
    typeof LiquidGlass !== 'undefined' &&
    LiquidGlass.install &&
    !bg.dataset.glassReady
  ) {
    bg.dataset.glassReady = '1';
    try {
      LiquidGlass.install(bg, {
        radius: 33,
        band: 10,
        blur: 2.2,
        saturate: 1.26,
        brightness: 1.04,
        thickness: 20,
        ior: 1.55,
        specular: 0.30,
        extraBackdrop: 'blur(16px) saturate(150%) brightness(1.04)'
      });
    } catch {
      /* 滤镜装不上时保留 CSS 的模糊/高光 */
    }
  }

  let drag = null;
  let suppressClick = false;
  let phys = null; // { x, vx, target, mode: 'drag' | 'snap', idx }
  let raf = 0;
  let lastT = 0;

  // 触感反馈：iPhone 上气泡滑过标签 / 吸附落位时轻轻一震（浏览器里静默跳过）
  const haptic = (style = 'LIGHT') => {
    try {
      const H = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics;
      if (H && H.impact) H.impact({ style });
    } catch {
      /* 忽略 */
    }
  };

  const setGlow = (clientX, clientY, on) => {
    const rect = bar.getBoundingClientRect();
    const x = Math.min(rect.width, Math.max(0, clientX - rect.left));
    const y = Math.min(rect.height, Math.max(0, clientY - rect.top));
    bg.style.setProperty('--tx', `${x}px`);
    bg.style.setProperty('--ty', `${y}px`);
    bg.style.setProperty('--tglow', on ? '1' : '0');
  };

  const geometry = () => {
    const rect = inner.getBoundingClientRect();
    const trackLeft = rect.left + PAD;
    const trackWidth = Math.max(1, rect.width - PAD * 2);
    return { trackLeft, trackWidth, pillW: trackWidth / Math.max(1, items.length) };
  };

  const currentIdx = () => Math.max(0, TABS.indexOf(document.querySelector('.tab-item.active')?.dataset.tab || 'list'));

  const previewActive = (idx, pop) => {
    items.forEach((btn, i) => {
      const on = i === idx;
      if (btn.classList.contains('active') === on) return;
      btn.classList.toggle('active', on);
      if (on && pop) {
        btn.classList.remove('pop');
        void btn.offsetWidth;
        btn.classList.add('pop');
      }
    });
  };

  // 和三个标签原本的 click 行为保持一致
  const selectTab = (name) => {
    if (name === 'list') {
      closeSettings();
      closeMailDrawer();
      closeSidebar();
      setActiveTab('list');
    } else if (name === 'mail') {
      closeSidebar();
      openMailDrawer();
    } else if (name === 'settings') {
      closeSidebar();
      openSettings();
    }
  };

  // 把物理位置写进气泡：translate 跟位置，scale 按速度做挤压拉伸
  const paintPill = (x, vx) => {
    const stretch = Math.min(0.16, Math.abs(vx) / 2600);
    pill.style.translate = `${x}px 0px`;
    pill.style.scale = `${1 + stretch} ${1 - stretch * 0.55}`;
  };

  const tick = (t) => {
    if (!phys) { raf = 0; return; }
    const dt = Math.min(0.032, Math.max(0.008, (t - lastT) / 1000 || 0.016));
    lastT = t;

    // 拖拽：硬弹簧 + 较高阻尼（跟手、带一点点质量滞后）
    // 松手：欠阻尼弹簧（阻尼比约 0.55，会明显过冲再回落，Q 弹）
    const k = phys.mode === 'drag' ? 520 : 300;
    const c = phys.mode === 'drag' ? 30 : 19;
    const a = (phys.target - phys.x) * k - phys.vx * c;
    phys.vx += a * dt;
    phys.x += phys.vx * dt;

    if (phys.mode === 'snap' && Math.abs(phys.target - phys.x) < 0.35 && Math.abs(phys.vx) < 4) {
      // 落位：交回 CSS 变量（--tab-index 已在松手时设为目标），避免视觉跳变
      phys.x = phys.target;
      phys.vx = 0;
      paintPill(phys.x, 0);
      const idx = phys.idx;
      phys = null;
      raf = 0;
      pill.style.translate = '';
      pill.style.scale = '';
      bar.classList.remove('dragging');
      haptic('LIGHT');
      return;
    }

    paintPill(phys.x, phys.vx);

    if (phys.mode === 'drag') {
      const { pillW } = geometry();
      // 气泡中心跨过标签中线 → 预览该标签
      const idx = Math.min(items.length - 1, Math.max(0, Math.round(phys.x / pillW)));
      if (idx !== phys.idx) {
        phys.idx = idx;
        previewActive(idx, true);
        haptic('LIGHT');
      }
    }

    raf = requestAnimationFrame(tick);
  };

  bar.addEventListener('pointerdown', (e) => {
    if (!mq.matches) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const { pillW } = geometry();
    const idx = currentIdx();
    // 如果上一次吸附动画还没结束，就把它当前的位置当成起点
    const startPx = phys && phys.mode === 'snap' ? phys.x : idx * pillW;
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      startPx,
      idx,
      lastX: e.clientX,
      lastT: performance.now(),
    };
    // 注意：这里不能立刻 setPointerCapture —— 会把随后的 click 重定向到状态栏本身，
    // 导致标签按钮自己的 click 收不到（轻点失效）。等真正开始拖动再捕获。
    setGlow(e.clientX, e.clientY, true);
  });

  bar.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 7) return;
      drag.moved = true;
      bar.classList.add('dragging');
      try { bar.setPointerCapture(e.pointerId); } catch {}
      // 启动物理：从当前气泡位置开始
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      phys = { x: drag.startPx, vx: 0, target: drag.startPx, mode: 'drag', idx: drag.idx };
      pill.style.setProperty('--pspec', '1');
      lastT = performance.now();
      raf = requestAnimationFrame(tick);
    }
    e.preventDefault();
    const { trackLeft, trackWidth, pillW } = geometry();
    let target = e.clientX - trackLeft - pillW / 2;
    // 两端橡皮筋：越界部分只跟 28%，越拉越费劲
    const maxX = trackWidth - pillW;
    if (target < 0) target *= 0.28;
    else if (target > maxX) target = maxX + (target - maxX) * 0.28;
    if (phys) phys.target = target;

    // 气泡表面跟手高光
    const pr = pill.getBoundingClientRect();
    pill.style.setProperty('--px', `${e.clientX - pr.left}px`);
    pill.style.setProperty('--py', `${e.clientY - pr.top}px`);

    setGlow(e.clientX, e.clientY, true);
  });

  const endDrag = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    if (d.moved) {
      try { bar.releasePointerCapture(e.pointerId); } catch {}
    }
    bg.style.setProperty('--tglow', '0');
    if (!d.moved) return; // 轻点：交给标签自己的 click 处理

    // 拖动结束后浏览器还会补发一次 click，屏蔽掉避免二次切换
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 80);
    pill.style.setProperty('--pspec', '0');

    if (!phys) return;
    // 惯性投射落点：甩得越快落点越靠后，再由欠阻尼弹簧带着过冲滑回目标标签
    const { pillW } = geometry();
    const projected = phys.x + phys.vx * 0.16;
    const idx = Math.min(items.length - 1, Math.max(0, Math.round(projected / pillW)));
    phys.idx = idx;
    phys.mode = 'snap';
    phys.target = idx * pillW;
    // 保留当前速度作为惯性
    selectTab(TABS[idx]);
    pill.classList.remove('jelly'); // 物理已经在做形变，不要再叠 CSS 果冻动画
    lastT = performance.now();
    if (!raf) raf = requestAnimationFrame(tick);
  };

  bar.addEventListener('pointerup', endDrag);
  bar.addEventListener('pointercancel', endDrag);
  bar.addEventListener('pointerleave', () => {
    if (!drag) bg.style.setProperty('--tglow', '0');
  });
  // 捕获阶段拦截拖动后的合成 click
  bar.addEventListener('click', (e) => {
    if (!suppressClick) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

/* ============================== 左缘滑动返回（iOS 返回手势） ============================== */

/**
 * 从屏幕左边缘向右滑动 = 返回上一级（类似 iOS 原生边缘返回），优先级从最上层开始：
 *   设置二级页 → 回设置首页；设置 / 邮箱抽屉 → 关闭；
 *   详情 / 编辑全屏页 → 返回列表（编辑中先退回详情）；分类侧栏 → 关闭。
 * 拖动时面板跟手移动，松手按距离 / 速度决定「返回」还是「弹回原位」。
 * 触摸走 Pointer Events，配合 CSS `touch-action: pan-y` 保证横向手势不被页面滚动抢走。
 */
function mountEdgeBackGesture() {
  const EDGE = 26; // 起始热区：屏幕左边缘 26px 内
  const mq = window.matchMedia('(max-width: 640px)');
  let g = null;

  /** 当前最上层可返回的视图 */
  const topLayer = () => {
    const settings = $('settings-drawer');
    const mail = $('mail-drawer');
    const app = $('app-view');
    if (!app || app.classList.contains('hidden')) return null;

    if (settings && settings.classList.contains('open')) {
      const w = settings.offsetWidth || window.innerWidth;
      if (activeSection !== 'home') {
        return {
          kind: 'page',
          el: $('settings-page'),
          width: w,
          scrim: null,
          commit: () => setSettingsSection('home'),
        };
      }
      return {
        kind: 'drawer',
        el: settings,
        width: w,
        scrim: $('drawer-scrim'),
        commit: () => closeSettings(),
      };
    }
    if (mail && mail.classList.contains('open')) {
      return {
        kind: 'drawer',
        el: mail,
        width: mail.offsetWidth || window.innerWidth,
        scrim: $('drawer-scrim'),
        commit: () => closeMailDrawer(),
      };
    }
    if (app.classList.contains('detail-open')) {
      const editing = !$('entry-form').classList.contains('hidden');
      return {
        kind: 'detail',
        el: document.querySelector('.detail-col'),
        width: window.innerWidth,
        scrim: null,
        commit: () => {
          if (editing) {
            if (state.selectedId) selectEntry(state.selectedId);
            else showEmptyState();
          } else {
            showEmptyState();
          }
        },
      };
    }
    if (app.classList.contains('sidebar-open')) {
      const sidebar = document.querySelector('.sidebar');
      return {
        kind: 'sidebar',
        el: sidebar,
        width: sidebar.offsetWidth || 280,
        scrim: $('sidebar-scrim'),
        commit: closeSidebar,
      };
    }
    return null;
  };

  const paint = () => {
    const { layer, dx, progress } = g;
    const el = layer.el;
    if (!el) return;
    if (layer.kind === 'page') {
      el.style.transform = `translateX(${(dx * 0.5).toFixed(1)}px)`;
      el.style.opacity = String(Math.max(0.35, 1 - progress * 0.35));
    } else {
      el.style.transform = `translateX(${dx.toFixed(1)}px)`;
    }
    if (layer.scrim) layer.scrim.style.opacity = String(Math.max(0, 1 - progress));
  };

  /** 清掉拖动期间的 inline 样式，交回 CSS 过渡（弹回或滑出） */
  const reset = (el) => {
    if (!el) return;
    el.classList.remove('edge-dragging');
    el.style.transform = '';
    el.style.opacity = '';
    el.style.transition = '';
  };

  const onDown = (e) => {
    if (!mq.matches || g) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.clientX > EDGE) return;
    const lock = $('lock-view');
    if (lock && !lock.classList.contains('hidden')) return;
    const t = e.target;
    if (t && t.closest && t.closest('#glass-orb, .tabbar, input, textarea, select')) return;
    const layer = topLayer();
    if (!layer || !layer.el) return;
    g = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      dx: 0,
      vx: 0,
      lastX: e.clientX,
      lastT: performance.now(),
      active: false,
      layer,
      progress: 0,
    };
  };

  const onMove = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (!g.active) {
      // 先判定方向：明显竖向滑动交还给页面滚动；横向右滑才进入返回手势
      if (dx < 8) {
        if (dy > 16 && Math.abs(dy) > Math.abs(dx)) g = null;
        return;
      }
      if (Math.abs(dy) > Math.abs(dx) * 0.9) {
        g = null;
        return;
      }
      g.active = true;
      const el = g.layer.el;
      el.classList.add('edge-dragging');
      el.style.transition = 'none';
      g.lastX = e.clientX;
      g.lastT = performance.now();
    }
    if (e.cancelable) e.preventDefault();
    const now = performance.now();
    const dt = Math.max(0.008, (now - g.lastT) / 1000);
    g.vx = (e.clientX - g.lastX) / dt;
    g.lastX = e.clientX;
    g.lastT = now;
    const width = g.layer.width || window.innerWidth;
    g.dx = Math.max(0, Math.min(width, dx));
    g.progress = Math.min(1, g.dx / width);
    paint();
  };

  const onUp = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const cur = g;
    g = null;
    if (!cur.active) return;
    const layer = cur.layer;
    const width = layer.width || window.innerWidth;
    // 滑过 1/3（最多 96px）或甩得够快（vx 单位 px/s，> 480 约等于 0.5px/ms）就返回，否则弹回
    const commit = cur.dx > Math.min(96, width * 0.3) || (cur.vx > 480 && cur.dx > 20);
    reset(layer.el);
    if (layer.scrim) layer.scrim.style.opacity = '';
    if (commit) layer.commit();
  };

  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove, { capture: true, passive: false });
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
}

/* ============================== 可拖动液态玻璃水滴 ============================== */

/**
 * 悬浮的液态玻璃「＋」水滴：
 *   - 按住可随意拖动，拖动时按速度被拉长（水滴形变）
 *   - 松手按惯性甩向最近的屏幕边缘，用欠阻尼弹簧吸附（带一点回弹）
 *   - 轻点 = 新建记录
 */
function mountGlassOrb() {
  const orb = $('glass-orb');
  if (!orb) return;
  const mq = window.matchMedia('(max-width: 640px)');
  const SIZE = 62;
  const MARGIN = 14;
  const TOP = 62;
  const BOTTOM_GAP = 96;

  let x = 0, y = 0, vx = 0, vy = 0;
  let raf = 0, springOn = false, targetX = 0, targetY = 0, lastT = 0;
  let drag = null;
  let suppressClick = false;

  const clampPos = (px, py) => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const minX = MARGIN;
    const maxX = Math.max(MARGIN, w - SIZE - MARGIN);
    const minY = TOP;
    const maxY = Math.max(TOP, h - BOTTOM_GAP - SIZE);
    return {
      x: Math.min(maxX, Math.max(minX, px)),
      y: Math.min(maxY, Math.max(minY, py)),
    };
  };
  const paint = () => { orb.style.translate = `${x}px ${y}px`; };
  const stopSpring = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } springOn = false; };

  const springStep = (t) => {
    if (!springOn) return;
    const dt = Math.min(0.032, (t - lastT) / 1000 || 0.016);
    lastT = t;
    // 欠阻尼弹簧：吸附边缘时带一点回弹（QQ 弹）
    const k = 190, c = 15;
    vx += ((targetX - x) * k - vx * c) * dt;
    vy += ((targetY - y) * k - vy * c) * dt;
    x += vx * dt;
    y += vy * dt;
    paint();
    if (Math.abs(targetX - x) < 0.3 && Math.abs(targetY - y) < 0.3 &&
        Math.abs(vx) < 2 && Math.abs(vy) < 2) {
      x = targetX; y = targetY; vx = 0; vy = 0;
      paint();
      springOn = false;
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(springStep);
  };

  const snapToEdge = (px, py, velX) => {
    const w = window.innerWidth;
    const minX = MARGIN;
    const maxX = Math.max(MARGIN, w - SIZE - MARGIN);
    // 带一点惯性：甩得越快，越倾向甩向的那一侧
    const bias = Math.max(-160, Math.min(160, velX * 0.18));
    const curX = px + bias;
    const goLeft = (curX - minX) < (maxX - curX);
    targetX = goLeft ? minX : maxX;
    targetY = clampPos(targetX, py).y;
    springOn = true;
    lastT = performance.now();
    if (!raf) raf = requestAnimationFrame(springStep);
  };

  const onDown = (e) => {
    if (!mq.matches) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stopSpring();
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      orbX: x,
      orbY: y,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: performance.now(),
      moved: false,
      velX: 0,
      velY: 0,
    };
    try { orb.setPointerCapture(e.pointerId); } catch {}
    orb.classList.add('pressing');
  };

  const onMove = (e) => {
    const rect = orb.getBoundingClientRect();
    orb.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    orb.style.setProperty('--my', `${e.clientY - rect.top}px`);
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    e.preventDefault();
    const now = performance.now();
    const dt = Math.max(0.008, (now - drag.lastT) / 1000);
    drag.velX = (e.clientX - drag.lastX) / dt;
    drag.velY = (e.clientY - drag.lastY) / dt;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    drag.lastT = now;
    const p = clampPos(drag.orbX + dx, drag.orbY + dy);
    x = p.x;
    y = p.y;
    paint();
    // 拖动时顺着速度方向被拉长一点，像水滴被拖着走
    const speed = Math.hypot(drag.velX, drag.velY);
    const stretch = Math.min(0.10, speed / 6000);
    orb.style.scale = `${1 + stretch} ${1 - stretch * 0.8}`;
  };

  const onUp = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    try { orb.releasePointerCapture(e.pointerId); } catch {}
    orb.classList.remove('pressing');
    orb.style.scale = '';
    if (!d.moved) return; // 轻点：交给 click 新建
    suppressClick = true;
    snapToEdge(x, y, d.velX);
  };

  orb.addEventListener('pointerdown', onDown);
  orb.addEventListener('pointermove', onMove);
  orb.addEventListener('pointerup', onUp);
  orb.addEventListener('pointercancel', onUp);
  orb.addEventListener('click', () => {
    if (suppressClick) { suppressClick = false; return; }
    if ($('app-view').classList.contains('hidden')) return;
    if (state.view === 'edit') return;
    openEditor(null);
  });

  const place = () => {
    if (!mq.matches) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (!orb._placed) {
      orb._placed = true;
      x = w - SIZE - MARGIN;
      y = h - BOTTOM_GAP - SIZE - 74;
    }
    const p = clampPos(x, y);
    x = p.x;
    y = p.y;
    paint();
  };
  place();
  window.addEventListener('resize', () => { stopSpring(); place(); });
  if (mq.addEventListener) {
    mq.addEventListener('change', () => { stopSpring(); place(); });
  }
}

/* ============================== 键盘避让（锁屏弹性上浮） ============================== */

/**
 * iOS 键盘弹出时不再压缩 WebView（capacitor.config.json 里 Keyboard.resize = none），
 * 改为监听键盘高度，把锁屏卡片用弹性曲线整体上浮到键盘上方，品牌区收起让位。
 * 这样输入密码时界面不会被顶掉/裁掉，而是「Q 弹地浮上来」。
 */
function mountKeyboardAvoidance() {
  const lockView = $('lock-view');
  if (!lockView) return;
  // iOS 已设置 Keyboard.resize = none，键盘弹出时 WebView 尺寸不变。
  // 不再收起品牌区 / 上浮缩放卡片：登录界面保持输入法弹出前的原样，
  // 只清理可能残留的 kb-open 状态，避免打字时整页重排带来的卡顿。
  const reset = () => {
    document.documentElement.classList.remove('kb-open');
    lockView.style.setProperty('--kb-lift', '0px');
    lockView.style.setProperty('--kb-scale', '1');
  };
  reset();
  lockView.addEventListener('focusin', reset);
}

(async function boot() {
  bindEvents();
  // 先取平台信息 + 解锁前也能读的界面设置（主题 / 语言 / 已读版本）
  try {
    const info = await call(api.info);
    APP_PLATFORM = (info && info.platform) || 'web';
    const ui = (info && info.ui) || {};
    seenVersion = ui.seenVersion || '';
    seenMajorUpdate = ui.seenMajorUpdate || '';
    applyTheme(THEMES.includes(ui.theme) ? ui.theme : 'auto', false);
    applyLanguage(ui.language || 'zh-Hans', false);
    applyListSize(ui.listSize, false);
  } catch { APP_PLATFORM = 'web'; }
  syncDesktopIconPreview();
  renderLanguageList();
  initNativeTabBar();
  restoreGlassAlpha();
  loadEffects();
  bindEffectControls();
  mountGlass();
  mountGlassBeads();
  mountDroplets();
  mountGlassOrb();
  mountEdgeBackGesture();
  mountKeyboardAvoidance();
  mountTabbarGlow();
  await restoreWallpaper();
  try {
    // 一机一码：安卓版未激活时先停在激活页
    const lic = await call(api.licenseStatus);
    if (lic) licenseInfo = lic;
    applyPlatformTexts();
    bindAndroidBack();
    if (licenseInfo.required && !licenseInfo.activated) {
      await showActivateView();
      return;
    }
    await initLockView();
  } catch (err) {
    $('lock-error').textContent = err.message;
    show($('lock-error'));
  }
})();
