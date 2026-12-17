/**
 * Liquid Glass —— 纯前端液态玻璃效果
 *
 * 原理（参考 archisvaze/liquid-glass 的物理模型，MIT，按本项目尺寸/性能精简并缓存）：
 *   1. 玻璃边缘的弧形倒角用凸超椭圆（squircle）高度函数描述
 *   2. 按折射率（IOR）用斯涅尔定律逐点算出光线穿过厚玻璃后的偏移量 → 折射剖面
 *   3. 把剖面沿圆角矩形边缘带（bezel）铺开，编码成 feDisplacementMap 用的位移贴图
 *      （中心 128 = 不位移，越靠边偏移越强 → 只折射边缘，中间保持清晰）
 *   4. 再生成一张沿光照方向（左上 / 右下）的边缘高光贴图，叠在折射结果上做镜面反光
 *   5. 整条链（轻模糊 + 折射 + 轻提饱和 + 高光）塞进一个 SVG filter，由 backdrop-filter 引用
 *
 * 关键点：feDisplacementMap 的位移量 = (通道值/255 - 0.5) * scale
 *
 * WebKit（iPhone WKWebView）不支持 backdrop-filter 里的 url(#svg)，
 * 会退回「原生轻模糊 + CSS 光泽/内阴影」，由 style.css 里的 html.lg-webkit 规则配合出玻璃质感。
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

  /* ===================== 物理折射贴图 ===================== */

  /** 凸超椭圆（squircle）边缘高度函数：x∈[0,1] 从边缘到内部，返回 0→1 的高度 */
  const surfaceHeight = (x) =>
    Math.pow(1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 4), 0.25);

  /** 按厚度 / 边缘带宽度 / 折射率计算折射剖面（单位：像素偏移） */
  function refractionProfile(thickness, bezelWidth, ior, samples) {
    const eta = 1 / ior;
    const refract = (nx, ny) => {
      const dot = ny;
      const k = 1 - eta * eta * (1 - dot * dot);
      if (k < 0) return null;
      const sq = Math.sqrt(k);
      return [-(eta * dot + sq) * nx, eta - (eta * dot + sq) * ny];
    };
    const profile = new Float64Array(samples);
    for (let i = 0; i < samples; i++) {
      const x = i / samples;
      const y = surfaceHeight(x);
      const dx = x < 1 ? 0.0001 : -0.0001;
      const deriv = (surfaceHeight(x + dx) - y) / dx;
      const mag = Math.sqrt(deriv * deriv + 1) || 1;
      const ref = refract(-deriv / mag, -1 / mag);
      if (!ref) {
        profile[i] = 0;
        continue;
      }
      profile[i] = ref[0] * ((y * bezelWidth + thickness) / ref[1]);
    }
    return profile;
  }

  /**
   * 生成位移贴图 + 高光贴图（一次遍历同时产出两张，结果按尺寸/参数缓存）
   * @returns {{dispUrl:string, specUrl:string, maxDisp:number}}
   */
  function buildGlassMaps(w, h, radius, bezelWidth, thickness, ior, angle) {
    const key = `gm:${w}x${h}x${radius}x${bezelWidth}x${thickness}x${ior}`;
    if (mapCache.has(key)) return mapCache.get(key);

    const r = Math.max(1, Math.min(radius, w / 2, h / 2));
    const bw = Math.max(1, Math.min(bezelWidth, r - 1, Math.min(w, h) / 2 - 1));
    const profile = refractionProfile(thickness, bw, ior, 128);
    let maxDisp = 0;
    for (let i = 0; i < profile.length; i++) {
      const a = Math.abs(profile[i]);
      if (a > maxDisp) maxDisp = a;
    }
    if (!maxDisp) maxDisp = 1;

    const c1 = document.createElement('canvas');
    c1.width = w;
    c1.height = h;
    const ctx1 = c1.getContext('2d');
    const img1 = ctx1.createImageData(w, h);
    const d1 = img1.data;
    for (let i = 0; i < d1.length; i += 4) {
      d1[i] = 128;
      d1[i + 1] = 128;
      d1[i + 2] = 0;
      d1[i + 3] = 255;
    }
    const c2 = document.createElement('canvas');
    c2.width = w;
    c2.height = h;
    const ctx2 = c2.getContext('2d');
    const img2 = ctx2.createImageData(w, h);
    const d2 = img2.data;

    const rSq = r * r;
    const r1Sq = (r + 1) * (r + 1);
    const rBSq = Math.max(r - bw, 0) ** 2;
    const wB = w - r * 2;
    const hB = h - r * 2;
    const S = profile.length;
    const sv0 = Math.cos(angle);
    const sv1 = Math.sin(angle);

    for (let y1 = 0; y1 < h; y1++) {
      const y = y1 < r ? y1 - r : y1 >= h - r ? y1 - r - hB : 0;
      const y2 = y * y;
      for (let x1 = 0; x1 < w; x1++) {
        const x = x1 < r ? x1 - r : x1 >= w - r ? x1 - r - wB : 0;
        const dSq = x * x + y2;
        if (dSq > r1Sq || dSq < rBSq) continue;
        const dist = Math.sqrt(dSq);
        if (dist === 0) continue;
        const op = dSq < rSq ? 1 : 1 - (dist - r);
        if (op <= 0) continue;
        const idx = (y1 * w + x1) * 4;

        // 位移贴图：边缘法线方向 × 折射剖面偏移
        const cos = x / dist;
        const sin = y / dist;
        const bi = Math.min((((r - dist) / bw) * S) | 0, S - 1);
        const disp = profile[bi] || 0;
        d1[idx] = (128 - ((cos * disp) / maxDisp) * 127 * op + 0.5) | 0;
        d1[idx + 1] = (128 - ((sin * disp) / maxDisp) * 127 * op + 0.5) | 0;

        // 高光贴图：沿光照方向（默认左上 / 右下）的边缘镜面反光
        const scos = x / dist;
        const ssin = -y / dist;
        const dot = Math.abs(scos * sv0 + ssin * sv1);
        const fromSide = r - dist;
        const edge = Math.sqrt(Math.max(0, 1 - (1 - fromSide) ** 2));
        const coeff = dot * edge;
        if (coeff > 0.004) {
          const col = (255 * coeff) | 0;
          d2[idx] = col;
          d2[idx + 1] = col;
          d2[idx + 2] = col;
          d2[idx + 3] = (col * coeff * op) | 0;
        }
      }
    }

    ctx1.putImageData(img1, 0, 0);
    ctx2.putImageData(img2, 0, 0);
    const result = {
      dispUrl: c1.toDataURL('image/png'),
      specUrl: c2.toDataURL('image/png'),
      maxDisp,
    };
    mapCache.set(key, result);
    return result;
  }

  /**
   * 给元素装上液态玻璃
   * @param {HTMLElement} el
   * @param {object} options
   *   radius    圆角（px），需与 CSS 一致
   *   band      折射带宽度（px），默认 14
   *   blur      背景模糊（px），默认 6
   *   saturate  饱和度，默认 1.12
   *   brightness 亮度，默认 1.06
   *   thickness 玻璃厚度（px），默认 34
   *   ior       折射率，默认 1.9
   *   specular  边缘高光强度，默认 0.42
   */
  function install(el, options = {}) {
    const style = getComputedStyle(el);
    const radius =
      options.radius !== undefined
        ? options.radius
        : parseFloat(style.borderTopLeftRadius) || 20;
    const band = options.band ?? 14;
    const blur = options.blur ?? 6;
    const saturate = options.saturate ?? 1.12;
    const brightness = options.brightness ?? 1.06;
    const thickness = options.thickness ?? 34;
    const ior = options.ior ?? 1.9;
    const specOpacity = options.specular ?? 0.42;

    const apply = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) return;

      // Safari / WKWebView：跳过位移贴图和 SVG 滤镜，直接用原生 backdrop blur。
      // 数据里的 blur 是给 Chromium 的折射滤镜配套的（2~10px）；
      // WebKit 没有边缘折射，用同级轻模糊保持背景清晰，再靠 CSS 光泽/内阴影出玻璃质感。
      if (!SUPPORTS_SVG_BACKDROP) {
        const wbBlur = Math.min(10, Math.max(2, blur * 1.2));
        const wbPart = `blur(${wbBlur}px) saturate(108%) brightness(1.05)`;
        el.style.webkitBackdropFilter = wbPart;
        el.style.backdropFilter = wbPart;
        el.dataset.lgFallback = '1';
        return;
      }

      // 物理折射参数
      const bezel = Math.max(
        4,
        Math.min(
          Math.round(band * 1.5),
          Math.floor(Math.min(w, h) / 2) - 1,
          Math.round(radius)
        )
      );
      const maps = buildGlassMaps(w, h, radius, bezel, thickness, ior, Math.PI * 0.75);
      const scale = maps.maxDisp;
      // backdrop-filter 里的 SVG 高斯模糊观感比 CSS blur 重得多，这里取很小值：只柔化边缘锯齿，背景保持清晰
      const filterBlur = Math.min(0.45, Math.max(0.06, blur * 0.08));
      const id = `lg-filter-${++counter}`;

      const mk = (tag, attrs) => {
        const node = document.createElementNS(SVG_NS, tag);
        for (const k in attrs) node.setAttribute(k, attrs[k]);
        return node;
      };

      const filter = mk('filter', {
        id,
        x: '0%',
        y: '0%',
        width: '100%',
        height: '100%',
        'color-interpolation-filters': 'sRGB',
      });

      // 1) 极轻模糊（保留清晰度）
      const feBlur = mk('feGaussianBlur', {
        in: 'SourceGraphic',
        stdDeviation: String(filterBlur),
        result: 'blurred',
      });
      // 2) 位移折射：边缘把背景弯折进来，中心不动
      const feDispMap = mk('feImage', {
        href: maps.dispUrl,
        x: '0',
        y: '0',
        width: String(w),
        height: String(h),
        preserveAspectRatio: 'none',
        result: 'disp_map',
      });
      const feDisp = mk('feDisplacementMap', {
        in: 'blurred',
        in2: 'disp_map',
        scale: String(scale),
        xChannelSelector: 'R',
        yChannelSelector: 'G',
        result: 'displaced',
      });
      // 3) 轻微提饱和，让透过玻璃的颜色更通透
      const feSat = mk('feColorMatrix', {
        in: 'displaced',
        type: 'saturate',
        values: String(Math.max(1, saturate)),
        result: 'displaced_sat',
      });
      // 4) 边缘镜面高光贴图叠加
      const feSpecMap = mk('feImage', {
        href: maps.specUrl,
        x: '0',
        y: '0',
        width: String(w),
        height: String(h),
        preserveAspectRatio: 'none',
        result: 'spec_layer',
      });
      const feFade = mk('feComponentTransfer', { in: 'spec_layer', result: 'spec_faded' });
      feFade.appendChild(mk('feFuncA', { type: 'linear', slope: String(specOpacity) }));
      const feOver = mk('feComposite', {
        in: 'spec_faded',
        in2: 'displaced_sat',
        operator: 'over',
      });

      filter.append(feBlur, feDispMap, feDisp, feSat, feSpecMap, feFade, feOver);
      ensureDefs().appendChild(filter);

      // 整条滤镜链（模糊 + 折射 + 高光）都在 SVG filter 里，backdrop 只引用它
      // extraBackdrop：允许在折射滤镜后追加原生 blur()/saturate()（例如底栏需要磨砂 + 折射并存）
      const extra = options.extraBackdrop ? ` ${options.extraBackdrop}` : '';
      el.style.backdropFilter = `url(#${id})${extra}`;
      el.style.webkitBackdropFilter = `blur(${blur}px) saturate(${saturate}) brightness(${brightness})`;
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
      },
    };
  }

  /* ===================== 圆形凸透镜（玻璃珠） ===================== */

  /**
   * 圆形凸透镜贴图：把一颗圆球做成实心玻璃珠（参考 CodePen「Liquid Glass」的圆球效果）。
   * 对半径 r∈[0,1] 的半球面：
   *   - 入射角 θi = asin(r)（越靠边缘法线越倾斜）
   *   - 斯涅尔定律：θt = asin(r / ior)
   *   - 偏折角 δ = θi - θt，像方偏移 d = thickness * tan(δ)（边缘急剧增大 → 背景被放大/卷曲）
   * 同时生成一张边缘高光贴图：左上主高光斑 + 右下补光 + 一圈亮边。
   * 位移贴图中心 128（不偏移），向外按径向把背景「拉向圆心」形成放大镜观感。
   */
  function buildLensMaps(w, h, thickness, ior, angle) {
    const key = `lm:${w}x${h}x${thickness}x${ior}`;
    if (mapCache.has(key)) return mapCache.get(key);

    const R = Math.min(w, h) / 2;
    const cx = w / 2;
    const cy = h / 2;
    const S = 256;
    const profile = new Float64Array(S);
    let maxDisp = 0;
    for (let i = 0; i < S; i++) {
      const r = Math.min(0.995, i / (S - 1));
      const ti = Math.asin(r);
      const tt = Math.asin(Math.min(1, r / ior));
      const d = thickness * Math.tan(ti - tt);
      profile[i] = d;
      if (d > maxDisp) maxDisp = d;
    }
    if (!maxDisp) maxDisp = 1;

    const c1 = document.createElement('canvas');
    c1.width = w;
    c1.height = h;
    const ctx1 = c1.getContext('2d');
    const img1 = ctx1.createImageData(w, h);
    const d1 = img1.data;
    for (let i = 0; i < d1.length; i += 4) {
      d1[i] = 128;
      d1[i + 1] = 128;
      d1[i + 2] = 0;
      d1[i + 3] = 255;
    }
    const c2 = document.createElement('canvas');
    c2.width = w;
    c2.height = h;
    const ctx2 = c2.getContext('2d');
    const img2 = ctx2.createImageData(w, h);
    const d2 = img2.data;

    const sv0 = Math.cos(angle);
    const sv1 = Math.sin(angle);

    for (let y1 = 0; y1 < h; y1++) {
      const dy = y1 + 0.5 - cy;
      for (let x1 = 0; x1 < w; x1++) {
        const dx = x1 + 0.5 - cx;
        const dist = Math.hypot(dx, dy);
        const r = dist / R;
        if (r >= 1 || dist === 0) continue;
        const op = Math.min(1, ((1 - r) * R) / 1.2);
        if (op <= 0) continue;
        const idx = (y1 * w + x1) * 4;
        const cos = dx / dist;
        const sin = dy / dist;

        // 位移贴图：沿径向朝圆心采样（放大），边缘偏移最强
        const bi = Math.min(S - 1, (r * (S - 1)) | 0);
        const disp = profile[bi] || 0;
        const vx = 128 - ((cos * disp) / maxDisp) * 127 * op;
        const vy = 128 - ((sin * disp) / maxDisp) * 127 * op;
        d1[idx] = Math.max(0, Math.min(255, vx + 0.5)) | 0;
        d1[idx + 1] = Math.max(0, Math.min(255, vy + 0.5)) | 0;

        // 高光贴图：左上主高光斑 + 右下小补光 + 边缘亮环（沿主光方向更亮）
        const dirDot = cos * sv0 + sin * sv1;
        const rimT = Math.max(0, (r - 0.68) / 0.32);
        const rim = Math.pow(rimT, 2.4) * (0.22 + 0.78 * Math.pow(Math.max(0, dirDot), 1.5));
        const g1x = dx / R + 0.38;
        const g1y = dy / R + 0.42;
        const gloss1 = Math.exp(-(g1x * g1x + g1y * g1y) / 0.045) * 0.85;
        const g2x = dx / R - 0.34;
        const g2y = dy / R - 0.4;
        const gloss2 = Math.exp(-(g2x * g2x + g2y * g2y) / 0.02) * 0.34;
        const coeff = Math.min(1, rim + gloss1 + gloss2);
        if (coeff > 0.004) {
          const col = (255 * coeff) | 0;
          d2[idx] = col;
          d2[idx + 1] = col;
          d2[idx + 2] = col;
          d2[idx + 3] = (col * coeff * op) | 0;
        }
      }
    }

    ctx1.putImageData(img1, 0, 0);
    ctx2.putImageData(img2, 0, 0);
    const result = {
      dispUrl: c1.toDataURL('image/png'),
      specUrl: c2.toDataURL('image/png'),
      maxDisp,
    };
    mapCache.set(key, result);
    return result;
  }

  /**
   * 给圆形按钮 / 水滴装上「玻璃珠透镜」：
   *   - Chromium：backdrop-filter: url(#id) 做真实圆形折射（边缘背景被放大卷曲），
   *     悬停 / 按下时位移量弹性放大到 bulge 倍（参考 CodePen 的 1 → 1.4 动画）
   *   - WebKit（iPhone）：不建 SVG 滤镜，只标记 data-lg-lens="webkit"，
   *     玻璃珠观感由 style.css 的径向高光 + 亮边环 + 原生模糊承担
   * @param {HTMLElement} el
   * @param {object} options thickness 球面厚度(px)、ior 折射率、blur 极轻模糊、
   *                         saturate 饱和度、specular 高光强度、bulge 悬停/按下放大倍数
   */
  function installLens(el, options = {}) {
    if (!SUPPORTS_SVG_BACKDROP) {
      el.dataset.lgLens = 'webkit';
      return {
        destroy() {
          delete el.dataset.lgLens;
        },
      };
    }

    const thickness = options.thickness ?? 16;
    const ior = options.ior ?? 1.6;
    const blur = options.blur ?? 0.22;
    const saturate = options.saturate ?? 1.22;
    const specular = options.specular ?? 0.72;
    const bulge = options.bulge ?? 1.38;
    const angle = options.angle ?? Math.PI * 0.75;

    let filterEl = null;
    let feDisp = null;
    let baseScale = 1;
    let cur = 1;
    let target = 1;
    let raf = 0;
    let lastT = 0;

    const step = (now) => {
      const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016);
      lastT = now;
      cur += (target - cur) * Math.min(1, dt * 16);
      if (Math.abs(target - cur) < 0.004) cur = target;
      if (feDisp) feDisp.setAttribute('scale', (baseScale * cur).toFixed(2));
      if (cur !== target) raf = requestAnimationFrame(step);
      else raf = 0;
    };
    const animateTo = (t) => {
      target = t;
      if (!feDisp) return;
      if (!raf) {
        lastT = performance.now();
        raf = requestAnimationFrame(step);
      }
    };

    const apply = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) return; // 隐藏中：等 ResizeObserver 在显示时再建

      const id = `lg-lens-${++counter}`;
      const maps = buildLensMaps(w, h, thickness, ior, angle);
      // 贴图里 127/255 ≈ 0.5，feDisplacementMap 实际位移 = (值/255-0.5)*scale，
      // 所以 scale 取 2*maxDisp 让边缘实际位移正好等于物理偏移量
      baseScale = maps.maxDisp * 2;

      const mk = (tag, attrs) => {
        const node = document.createElementNS(SVG_NS, tag);
        for (const k in attrs) node.setAttribute(k, attrs[k]);
        return node;
      };
      const filter = mk('filter', {
        id,
        x: '0%',
        y: '0%',
        width: '100%',
        height: '100%',
        'color-interpolation-filters': 'sRGB',
      });
      const feBlur = mk('feGaussianBlur', {
        in: 'SourceGraphic',
        stdDeviation: String(blur),
        result: 'blurred',
      });
      const feDispMap = mk('feImage', {
        href: maps.dispUrl,
        x: '0',
        y: '0',
        width: String(w),
        height: String(h),
        preserveAspectRatio: 'none',
        result: 'lens_map',
      });
      feDisp = mk('feDisplacementMap', {
        in: 'blurred',
        in2: 'lens_map',
        scale: (baseScale * cur).toFixed(2),
        xChannelSelector: 'R',
        yChannelSelector: 'G',
        result: 'lensed',
      });
      const feSat = mk('feColorMatrix', {
        in: 'lensed',
        type: 'saturate',
        values: String(Math.max(1, saturate)),
        result: 'lensed_sat',
      });
      const feSpecMap = mk('feImage', {
        href: maps.specUrl,
        x: '0',
        y: '0',
        width: String(w),
        height: String(h),
        preserveAspectRatio: 'none',
        result: 'spec_layer',
      });
      const feFade = mk('feComponentTransfer', { in: 'spec_layer', result: 'spec_faded' });
      feFade.appendChild(mk('feFuncA', { type: 'linear', slope: String(specular) }));
      const feOver = mk('feComposite', {
        in: 'spec_faded',
        in2: 'lensed_sat',
        operator: 'over',
      });
      filter.append(feBlur, feDispMap, feDisp, feSat, feSpecMap, feFade, feOver);

      if (filterEl) filterEl.remove();
      ensureDefs().appendChild(filter);
      filterEl = filter;
      el.style.backdropFilter = `url(#${id})`;
      el.dataset.lgLensFilter = id;
    };

    apply();

    if (typeof ResizeObserver !== 'undefined') {
      let last = `${el.offsetWidth}x${el.offsetHeight}`;
      const ro = new ResizeObserver(() => {
        const now = `${el.offsetWidth}x${el.offsetHeight}`;
        if (now === last) return;
        last = now;
        apply();
      });
      ro.observe(el);
      el._lgLensObserver = ro;
    }

    const onEnter = () => animateTo(bulge);
    const onLeave = () => animateTo(1);
    const onUp = () => animateTo(el.matches(':hover') ? bulge : 1);
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerdown', onEnter);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('pointercancel', onLeave);
    el.addEventListener('pointerup', onUp);

    return {
      destroy() {
        if (filterEl) filterEl.remove();
        if (raf) cancelAnimationFrame(raf);
        el._lgLensObserver?.disconnect();
        el.style.backdropFilter = '';
        delete el.dataset.lgLensFilter;
        el.removeEventListener('pointerenter', onEnter);
        el.removeEventListener('pointerdown', onEnter);
        el.removeEventListener('pointerleave', onLeave);
        el.removeEventListener('pointercancel', onLeave);
        el.removeEventListener('pointerup', onUp);
      },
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
      },
    };
  }

  global.LiquidGlass = { install, buildGlassMaps, installLens, buildLensMaps, installDroplet, buildBumpMap };
})(window);
