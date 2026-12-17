//
//  TabLens.metal
//  PassVault
//
//  底栏「水滴」凸透镜着色器（SwiftUI .layerEffect）
//  - 被修饰的图层 = 底栏的图标 / 文字层：图标层在水滴玻璃之上、透镜之下，是 shader 的采样源
//  - 水滴 SDF 胶囊内：
//      1) 中心放大：magnify 倍（约 1.24），向边缘平滑回落到 1
//      2) 边缘折射：靠近水滴边界时沿 SDF 法线把采样点往内拉，
//         图标 / 文字靠近边缘的部分被弯曲、挤压、拉伸
//      3) Fresnel 白色边缘高光（窄环带，位于边界内侧）
//  - chroma = 0：只采样一次，RGB 同源，不做任何彩色色散
//

#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>

using namespace metal;

static float pvSdRoundBox(float2 p, float2 halfSize, float r) {
    float2 q = abs(p) - halfSize + float2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - r;
}

[[stitchable]] half4 tabLens(
    float2 position,
    SwiftUI::Layer layer,
    float2 center,
    float2 halfSize,
    float radius,
    float magnify,
    float refractPx,
    float rimWidth,
    float rimStrength
) {
    half4 base = layer.sample(position);

    float2 p = position - center;
    float d = pvSdRoundBox(p, halfSize, radius);
    // 1 = 胶囊内，0 = 胶囊外（1pt 抗锯齿过渡）
    float inside = 1.0 - smoothstep(-1.0, 1.0, d);

    // SDF 梯度 → 指向胶囊外侧的单位法线
    float e = 0.75;
    float2 grad = float2(
        pvSdRoundBox(p + float2(e, 0.0), halfSize, radius) - pvSdRoundBox(p - float2(e, 0.0), halfSize, radius),
        pvSdRoundBox(p + float2(0.0, e), halfSize, radius) - pvSdRoundBox(p - float2(0.0, e), halfSize, radius)
    );
    float2 n = grad / max(length(grad), 1e-5);

    // 距边缘的深度：0 = 边缘，1 = 中心
    float minHalf = max(min(halfSize.x, halfSize.y), 1.0);
    float depth = saturate(-d / minHalf);

    // 1) 中心放大：水滴中心 magnify 倍，向边缘平滑回落到 1（反向映射 p / m）
    float m = mix(1.0, magnify, smoothstep(0.0, 1.0, depth));
    float2 srcP = p / m;

    // 2) 边缘折射：靠近水滴边界时沿法线向内拉采样点（band^2 让弯曲集中在边缘）
    float band = 1.0 - smoothstep(0.0, max(refractPx, 1.0), -d);
    srcP -= n * band * band * refractPx;

    // 单次采样：RGB 同源，chroma = 0（无色散）
    half4 lens = layer.sample(center + srcP);

    // 3) 干净的 Fresnel 白色边缘高光（边界内侧的窄环带）
    float rim = smoothstep(0.0, rimWidth, -d) * (1.0 - smoothstep(rimWidth * 0.45, rimWidth, -d));
    half rimA = half(rim * rimStrength);
    lens = half4(lens.rgb + half3(rimA, rimA, rimA), min(lens.a + rimA, half(1.0)));

    return mix(base, lens, half(inside));
}
