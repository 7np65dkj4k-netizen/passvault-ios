/**
 * Liquid Glass —— 纯前端液态玻璃效果
 *
 * 原理：
 *   1. 用 Canvas 逐像素计算圆角矩形的 SDF（有向距离场）
 *   2. 由 SDF 梯度得到法线方向，编码进 R/G 通道做成「法线贴图」
 *   3. 贴图中心是中性灰 (128,128) → 中间不位移；越靠边缘偏移越强 → 只折射边缘
 *   4. 把贴图喂给 SVG feImage + feDisplacementMap，通过 backdrop-filter 作用在背景上
 *   5. 叠加高光、内阴影、外阴影，做出玻璃的立体感
 *
 * 关键点：feDisplacementMap 的位移量 = (通道值/255 - 0.5) * scale
 *        所以中心 128 天然不产生位移，这正是「中间不折射」的来源。
 */

(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  let defsRoot = null;
  let counter = 0;
  const mapCache = new Map();

  // backdrop-filter 里引用 SVG 滤镜（url(#id)）目前只有 Chromium 支持；
  // Safari / iOS WKWebView 会把整条声明当作非法丢弃 —— 不仅没有折射，连模糊都没了。
  // 非 Chromium 环境退回「原生模糊 + 饱和度」，折射观感由 CSS 高光/内阴影补偿。
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const SUPPORTS_SVG_BACKDROP =
    /Chrome\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);

  // 让 CSS 知道当前是 WebKit 降级路径（用于加强边缘高光 / 玻璃底纹等）
  if (!SUPPORTS_SVG_BACKDROP && typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.add('lg-webkit');
  }

  function ensureDefs() {
    if (defsRoot && defsRoot.isConnected) return defsRoot;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    svg.style.pointerEvents = 'none';
    defsRoot = document.createElementNS(SVG_NS, 'defs');
    svg.appendChild(defsRoot);
    document.body.appendChild(svg);
    return defsRoot;
  }

  /** 圆角矩形的有向距离：负数在内部，0 在边界，正数在外部 */
  function sdRoundRect(x, y, w, h, r) {
    const qx = Math.abs(x - w / 2) - (w / 2 - r);
    const qy = Math.abs(y - h / 2) - (h / 2 - r);
    const ax = Math.max(qx, 0);
    const ay = Math.max(qy, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
  }

  /**
   * 生成法线贴图 dataURL
   * @param {number} w 宽
   * @param {number} h 高
   * @param {number} radius 圆角
   * @param {number} band 折射带宽度（px），只有这条边缘带内的像素会被位移
   */
  function buildNormalMap(w, h, radius, band) {
    const key = `${w}x${h}x${radius}x${band}`;
    if (mapCache.has(key)) return mapCache.get(key);

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w));
    canvas.height = Math.max(1, Math.round(h));
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    const data = image.data;

    const r = Math.min(radius, Math.min(w, h) / 2);
    const eps = 0.75;

    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const px = x + 0.5;
        const py = y + 0.5;

        const d = sdRoundRect(px, py, w, h, r);

        // 边缘带内权重：边界处为 1，向内 band 像素线性衰减到 0
        let k = 1 - Math.min(Math.max(-d / band, 0), 1);
        k = k * k; // 平方让衰减更自然，边界更锐利

        let nx = 0;
        let ny = 0;
        if (k > 0.001) {
          const dx =
            sdRoundRect(px + eps, py, w, h, r) - sdRoundRect(px - eps, py, w, h, r);
          const dy =
            sdRoundRect(px, py + eps, w, h, r) - sdRoundRect(px, py - eps, w, h, r);
          const len = Math.hypot(dx, dy) || 1;
          nx = (dx / len) * k;
          ny = (dy / len) * k;
        }

        const i = (y * canvas.width + x) * 4;
        data[i] = 128 + nx * 127;
        data[i + 1] = 128 + ny * 127;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
    const url = canvas.toDataURL('image/png');
    mapCache.set(key, url);
    return url;
  }

  /**
   * 给元素装上液态玻璃
   * @param {HTMLElement} el
   * @param {object} options
   *   radius    圆角（px），需与 CSS 一致
   *   band      折射带宽度（px），默认 14
   *   scale     折射强度（px），默认 18
   *   blur      背景模糊（px），默认 6
   *   saturate  饱和度，默认 1.6
   *   brightness 亮度，默认 1.05
   */
  function install(el, options = {}) {
    const style = getComputedStyle(el);
    const radius =
      options.radius !== undefined
        ? options.radius
        : parseFloat(style.borderTopLeftRadius) || 20;
    const band = options.band ?? 14;
    const scale = options.scale ?? 18;
    const blur = options.blur ?? 6;
    const saturate = options.saturate ?? 1.12;
    const brightness = options.brightness ?? 1.06;

    const apply = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) return;

      const blurPart = `blur(${blur}px) saturate(${saturate}) brightness(${brightness})`;

      // Safari / WKWebView：跳过 SDF 贴图和 SVG 滤镜，直接用原生 backdrop blur。
      // 注意：数据里的 blur 是给 Chromium 的位移滤镜配套的（2~10px），
      // WebKit 没有边缘折射，给一个略强于原始值的模糊（4~16px）保持「通透但柔化」的观感，
      // 不做过厚的磨砂，尽量贴近参考实现的清透配方。
      if (!SUPPORTS_SVG_BACKDROP) {
        // 和电脑版同样的轻模糊（电脑版 data-blur 2~6px）：iPhone 不做重度磨砂，
        // 背景壁纸完整可辨，只靠 .glass-bg 的白色浓度 + 白色切面高光出玻璃质感。
        const wbBlur = Math.min(10, Math.max(2, blur * 1.2));
        const wbPart = `blur(${wbBlur}px) saturate(108%) brightness(1.05)`;
        el.style.webkitBackdropFilter = wbPart;
        el.style.backdropFilter = wbPart;
        el.dataset.lgFallback = '1';
        return;
      }

      const mapUrl = buildNormalMap(w, h, radius, band);
      const id = `lg-filter-${++counter}`;

      const filter = document.createElementNS(SVG_NS, 'filter');
      filter.setAttribute('id', id);
      filter.setAttribute('x', '0');
      filter.setAttribute('y', '0');
      filter.setAttribute('width', '100%');
      filter.setAttribute('height', '100%');
      filter.setAttribute('color-interpolation-filters', 'sRGB');

      const feImage = document.createElementNS(SVG_NS, 'feImage');
      feImage.setAttribute('href', mapUrl);
      feImage.setAttribute('x', '0');
      feImage.setAttribute('y', '0');
      feImage.setAttribute('width', String(w));
      feImage.setAttribute('height', String(h));
      feImage.setAttribute('preserveAspectRatio', 'none');
      feImage.setAttribute('result', 'map');

      const feDisp = document.createElementNS(SVG_NS, 'feDisplacementMap');
      feDisp.setAttribute('in', 'SourceGraphic');
      feDisp.setAttribute('in2', 'map');
      feDisp.setAttribute('scale', String(scale));
      feDisp.setAttribute('xChannelSelector', 'R');
      feDisp.setAttribute('yChannelSelector', 'G');

      filter.append(feImage, feDisp);
      ensureDefs().appendChild(filter);

      el.style.backdropFilter =
        `blur(${blur}px) saturate(${saturate}) brightness(${brightness}) url(#${id})`;
      el.style.webkitBackdropFilter = blurPart;
      el.dataset.lgFilter = id;
    };

    apply();

    if (typeof ResizeObserver !== 'undefined') {
      let last = `${el.offsetWidth}x${el.offsetHeight}`;
      const ro = new ResizeObserver(() => {
        const now = `${el.offsetWidth}x${el.offsetHeight}`;
        if (now === last) return;
        last = now;
        const old = el.dataset.lgFilter;
        if (old) document.getElementById(old)?.remove();
        apply();
      });
      ro.observe(el);
      el._lgObserver = ro;
    }

    return {
      destroy() {
        const id = el.dataset.lgFilter;
        if (id) document.getElementById(id)?.remove();
        el._lgObserver?.disconnect();
        el.style.backdropFilter = '';
        el.style.webkitBackdropFilter = '';
        delete el.dataset.lgFilter;
      }
    };
  }

  /**
   * 生成径向凸起（水滴）法线贴图：中心指向外，边缘衰减到 0。
   * 喂给 feDisplacementMap 后，指针下方会形成一个局部放大/弯曲的「水珠」。
   */
  function buildBumpMap(size) {
    const key = `bump${size}`;
    if (mapCache.has(key)) return mapCache.get(key);

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);
    const d = img.data;
    const c = size / 2;
    const radius = size / 2;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - c;
        const dy = y + 0.5 - c;
        const dist = Math.hypot(dx, dy);
        const t = Math.max(0, 1 - dist / radius);
        const fall = t * t; // 平方平滑衰减，中心最凸、边缘归零
        let nx = 0;
        let ny = 0;
        if (dist > 0.6 && fall > 0.001) {
          nx = (dx / dist) * fall;
          ny = (dy / dist) * fall;
        }
        const i = (y * size + x) * 4;
        d[i] = 128 + nx * 127;
        d[i + 1] = 128 + ny * 127;
        d[i + 2] = 128;
        d[i + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    const url = canvas.toDataURL('image/png');
    mapCache.set(key, url);
    return url;
  }

  /**
   * 给元素装上「触控水滴」互动效果：
   *   - 按压时 backdrop 在指针处形成局部凸起（feDisplacementMap 径向水珠）
   *   - 一道高光跟随指针（.lg-spec），按得更亮、松手淡出
   *   - 拖动时水珠跟着手指走，像水滴在玻璃上滑动
   *
   * 不直接改写 backdrop-filter，而是注入 CSS 变量 --lg-bump，
   * 让各按钮/导航的 class 规则用 `var(--lg-bump, )` 参与自己的滤镜，
   * 这样不会覆盖 .active / .btn-primary 等状态自带的模糊与着色。
   *
   * @param {HTMLElement} el
   * @param {object} options  bumpSize 水珠贴图边长(px)；scale 按压峰值位移(px)
   */
  function installDroplet(el, options = {}) {
    const size = options.bumpSize ?? 96;
    const maxScale = options.scale ?? 18;

    // 性能：不再给每个按钮单独创建 SVG 位移滤镜（iPhone 的 WebKit 本就不支持，
    // 桌面端几十个 backdrop url() 滤镜也会拖慢合成）。按压手感改由 CSS 弹性回弹 + 跟手高光承担。
    const canBump = false;
    let id = '';
    let feImage = null;
    let feDisp = null;

    if (canBump) {
      const mapUrl = buildBumpMap(size);

      id = `lg-bump-${++counter}`;
      const filter = document.createElementNS(SVG_NS, 'filter');
      filter.setAttribute('id', id);
      filter.setAttribute('x', '0');
      filter.setAttribute('y', '0');
      filter.setAttribute('width', '100%');
      filter.setAttribute('height', '100%');
      filter.setAttribute('color-interpolation-filters', 'sRGB');

      feImage = document.createElementNS(SVG_NS, 'feImage');
      feImage.setAttribute('href', mapUrl);
      feImage.setAttribute('x', '0');
      feImage.setAttribute('y', '0');
      feImage.setAttribute('width', String(size));
      feImage.setAttribute('height', String(size));
      feImage.setAttribute('preserveAspectRatio', 'none');
      feImage.setAttribute('result', 'bump');

      feDisp = document.createElementNS(SVG_NS, 'feDisplacementMap');
      feDisp.setAttribute('in', 'SourceGraphic');
      feDisp.setAttribute('in2', 'bump');
      feDisp.setAttribute('scale', '0');
      feDisp.setAttribute('xChannelSelector', 'R');
      feDisp.setAttribute('yChannelSelector', 'G');

      filter.append(feImage, feDisp);
      ensureDefs().appendChild(filter);

      // 注入滤镜引用，让元素的 class 规则（含 var(--lg-bump)）生效
      el.style.setProperty('--lg-bump', `url(#${id})`);
    }

    // 跟随指针的高光层
    let spec = el.querySelector(':scope > .lg-spec');
    if (!spec) {
      spec = document.createElement('span');
      spec.className = 'lg-spec';
      el.appendChild(spec);
    }

    let px = 0;
    let py = 0;
    let active = false;
    let scaleCur = 0;
    let scaleTarget = 0;
    let raf = 0;
    let lastT = 0;

    const frame = (t) => {
      const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016);
      lastT = t;
      // 弹簧逼近目标：按下快速鼓起，松手缓缓回平（水珠沉降感）
      scaleCur += (scaleTarget - scaleCur) * Math.min(1, dt * 16);
      if (scaleTarget === 0 && Math.abs(scaleCur) < 0.04) scaleCur = 0;
      if (feDisp) feDisp.setAttribute('scale', scaleCur.toFixed(2));
      if (active || scaleCur > 0.1) {
        raf = requestAnimationFrame(frame);
      } else {
        raf = 0;
        spec.style.opacity = '0';
      }
    };
    const kick = () => {
      if (!feDisp) return; // 无位移滤镜时只需要高光层，不必跑动画帧
      if (!raf) {
        lastT = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      px = e.clientX - r.left;
      py = e.clientY - r.top;
      spec.style.setProperty('--mx', `${px}px`);
      spec.style.setProperty('--my', `${py}px`);
      spec.style.opacity = active ? '1' : '0.22';
      if (active) {
        if (feImage) {
          feImage.setAttribute('x', String(Math.max(-size, px - size / 2)));
          feImage.setAttribute('y', String(Math.max(-size, py - size / 2)));
        }
        kick();
      }
    };
    const onDown = (e) => {
      active = true;
      scaleTarget = maxScale;
      spec.style.opacity = '1';
      el.classList.add('lg-pressing');
      onMove(e);
      kick();
    };
    const onUp = () => {
      if (!active) return;
      active = false;
      scaleTarget = 0;
      spec.style.opacity = '0';
      el.classList.remove('lg-pressing');
      kick();
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onUp);
    el.addEventListener('pointercancel', onUp);

    return {
      destroy() {
        if (id) document.getElementById(id)?.remove();
        el.style.removeProperty('--lg-bump');
        spec?.remove();
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerdown', onDown);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointerleave', onUp);
        el.removeEventListener('pointercancel', onUp);
      }
    };
  }

  global.LiquidGlass = { install, buildNormalMap, installDroplet, buildBumpMap };
})(window);
