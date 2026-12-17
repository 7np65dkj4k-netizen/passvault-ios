package com.passvault.app

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/* ============================================================
 * PassVault 安卓原生液态玻璃底栏（酷安 / AndroidLiquidGlass 同源管线）
 *
 * - Jetpack Compose 覆盖层叠在 Capacitor WebView 之上（只占底部区域，不影响页面触摸）
 * - Android 13+（API 33+）：AGSL RuntimeShader 单 pass 透镜管线
 *   对底栏下方真实页面内容（PixelCopy 截取的底部区域）做背景采样：
 *   轻模糊 4dp + SDF 圆角胶囊边缘折射 + Fresnel 高光 + 轻微色散 + 饱和度提升
 * - Android 8–12：半透明玻璃胶囊 + 高光描边降级
 * - 选中指示器「玻璃滴」：独立胶囊，点击切换 + 横向拖拽跟手（速度拉伸 / 纵向压缩），
 *   松手用 Animatable + spring(dampingRatio = 0.72f, stiffness = 380f) 吸附，按压放大并淡入折射
 * ============================================================ */

object LiquidGlassState {
    var visible by mutableStateOf(false)
    var active by mutableStateOf("home")
    var labels by mutableStateOf(listOf("首页", "广播", "资料库", "搜索"))
    var onSelect: ((String) -> Unit)? = null
    var onSearchQuery: ((String) -> Unit)? = null
}

@CapacitorPlugin(name = "LiquidTabBar")
class LiquidGlassPlugin : Plugin() {

    @PluginMethod
    fun getInfo(call: PluginCall) {
        val ret = JSObject()
        ret.put("native", true)
        ret.put("ios26", false)
        call.resolve(ret)
    }

    @PluginMethod
    fun update(call: PluginCall) {
        val visible = call.getBoolean("visible", false) ?: false
        val active = call.getString("active", "home") ?: "home"
        val labels = call.getArray("labels")
        val list = ArrayList<String>()
        if (labels != null) {
            for (i in 0 until labels.length()) {
                list.add(labels.optString(i, ""))
            }
        }
        activity?.runOnUiThread {
            LiquidGlassState.visible = visible
            LiquidGlassState.active = active
            if (list.size == 4) LiquidGlassState.labels = list
            LiquidGlassState.onSelect = { tab ->
                notifyListeners("tabSelected", JSObject().put("tab", tab))
            }
            LiquidGlassState.onSearchQuery = { query ->
                notifyListeners("searchQuery", JSObject().put("query", query))
            }
        }
        val ret = JSObject()
        ret.put("native", true)
        call.resolve(ret)
    }
}

/** AGSL：SDF 圆角胶囊 + 边缘折射 + 轻模糊 + Fresnel 高光 + 色散 + 饱和度提升 */
private const val AGSL_GLASS = """
uniform shader content;
uniform float2 size;
uniform float radius;
uniform float refractPx;
uniform float blurPx;
uniform float3 tintColor;
uniform float tintAmount;
uniform float fresnel;
uniform float chroma;

float sdRoundBox(float2 p, float2 halfSize, float r) {
    float2 q = abs(p) - halfSize + float2(r, r);
    return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0, 0.0))) - r;
}

half4 main(float2 coord) {
    float2 halfSize = size * 0.5;
    float2 p = coord - halfSize;
    float d = sdRoundBox(p, halfSize, radius);
    float inside = smoothstep(0.5, -0.5, d);

    // 边缘法线（SDF 方向近似）
    float2 n = normalize(p / max(halfSize, float2(1.0, 1.0)) + float2(1e-4, 1e-4));
    // 折射带：靠近胶囊边缘时向内偏移采样，让下方内容产生透镜弯折
    float edgeBand = 1.0 - smoothstep(-refractPx, 0.0, d);
    float2 refractOffset = -n * edgeBand * refractPx * 0.45;

    // 轻模糊（约 4dp）：9 点采样
    float r = blurPx;
    half4 acc = content.eval(coord + refractOffset) * 0.20;
    acc += content.eval(coord + refractOffset + float2(r, 0.0)) * 0.10;
    acc += content.eval(coord + refractOffset - float2(r, 0.0)) * 0.10;
    acc += content.eval(coord + refractOffset + float2(0.0, r)) * 0.10;
    acc += content.eval(coord + refractOffset - float2(0.0, r)) * 0.10;
    acc += content.eval(coord + refractOffset + float2(r, r) * 0.7071) * 0.10;
    acc += content.eval(coord + refractOffset - float2(r, r) * 0.7071) * 0.10;
    acc += content.eval(coord + refractOffset + float2(r, -r) * 0.7071) * 0.10;
    acc += content.eval(coord + refractOffset - float2(r, -r) * 0.7071) * 0.10;

    // 轻微色散：边缘处 R / B 通道错位
    half4 cr = content.eval(coord + refractOffset + n * chroma * edgeBand);
    half4 cb = content.eval(coord + refractOffset - n * chroma * edgeBand);
    half4 col = half4(cr.r, acc.g, cb.b, acc.a);

    // 饱和度提升
    float luma = dot(col.rgb, float3(0.299, 0.587, 0.114));
    col.rgb = mix(float3(luma, luma, luma), col.rgb, 1.35);

    // 玻璃底色 + tint（选中胶囊球蓝色 tint）
    col.rgb = mix(col.rgb, tintColor, tintAmount * 0.55);
    col.rgb += tintColor * tintAmount * 0.15;

    // Fresnel 边缘高光 + 顶部亮边
    float rim = smoothstep(-3.0, 0.0, d) * (1.0 - smoothstep(-0.5, 1.5, d));
    float topEdge = (1.0 - smoothstep(-2.0, 0.0, d)) * smoothstep(-0.2, 0.8, -p.y / max(halfSize.y, 1.0));
    col.rgb += float3(1.0, 1.0, 1.0) * (rim * fresnel + topEdge * 0.35);

    col.a = inside * 0.94;
    return col * inside;
}
"""

@Composable
private fun GlassSurface(
    backdrop: ImageBitmap?,
    backdropSize: IntSize,
    cornerRadius: androidx.compose.ui.unit.Dp,
    tint: Color,
    tintAmount: Float,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit = {}
) {
    var posInRoot by remember { mutableStateOf(IntOffset.Zero) }
    val density = LocalDensity.current
    val shader = remember {
        if (Build.VERSION.SDK_INT >= 33) RuntimeShader(AGSL_GLASS) else null
    }
    Box(
        modifier = modifier
            .onGloballyPositioned { coords ->
                val p = coords.localToRoot(Offset.Zero)
                posInRoot = IntOffset(p.x.roundToInt(), p.y.roundToInt())
            }
    ) {
        if (backdrop != null && shader != null && Build.VERSION.SDK_INT >= 33 && backdropSize.width > 0) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .graphicsLayer {
                        val w = size.width
                        val h = size.height
                        if (w > 0f && h > 0f) {
                            shader.setFloatUniform("size", w, h)
                            shader.setFloatUniform("radius", cornerRadius.toPx())
                            shader.setFloatUniform("refractPx", 14.dp.toPx())
                            shader.setFloatUniform("blurPx", 3.5.dp.toPx())
                            shader.setFloatUniform("tintColor", tint.red, tint.green, tint.blue)
                            shader.setFloatUniform("tintAmount", tintAmount)
                            shader.setFloatUniform("fresnel", 0.55f)
                            shader.setFloatUniform("chroma", 1.1f)
                            renderEffect = RenderEffect.createRuntimeShaderEffect(shader, "content").asComposeRenderEffect()
                        }
                        clip = true
                    }
            ) {
                Image(
                    bitmap = backdrop,
                    contentDescription = null,
                    contentScale = ContentScale.None,
                    modifier = Modifier
                        .requiredSize(
                            width = with(density) { backdropSize.width.toDp() },
                            height = with(density) { backdropSize.height.toDp() }
                        )
                        .offset { IntOffset(-posInRoot.x, -posInRoot.y) }
                )
            }
        } else {
            // 低版本 / 尚未截到背景：半透明玻璃胶囊 + 高光描边降级
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .clip(RoundedCornerShape(cornerRadius))
                    .background(
                        if (tintAmount > 0f) tint.copy(alpha = 0.55f)
                        else Color(0x33FFFFFF)
                    )
                    .border(
                        width = 1.dp,
                        color = Color.White.copy(alpha = 0.55f),
                        shape = RoundedCornerShape(cornerRadius)
                    )
            )
        }
        content()
    }
}

/** 截取覆盖层下方的真实页面内容（先隐藏覆盖层再 PixelCopy，避免截到自己） */
private fun captureBackdrop(activity: Activity, overlay: View, onDone: (Bitmap?) -> Unit) {
    if (Build.VERSION.SDK_INT < 26) {
        onDone(null)
        return
    }
    val w = overlay.width
    val h = overlay.height
    if (w <= 0 || h <= 0) {
        onDone(null)
        return
    }
    val loc = IntArray(2)
    overlay.getLocationInWindow(loc)
    val prevAlpha = overlay.alpha
    overlay.alpha = 0f
    val handler = Handler(Looper.getMainLooper())
    handler.postDelayed({
        try {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val rect = android.graphics.Rect(loc[0], loc[1], loc[0] + w, loc[1] + h)
            PixelCopy.request(activity.window, rect, bmp, { result ->
                overlay.alpha = prevAlpha
                onDone(if (result == PixelCopy.SUCCESS) bmp else null)
            }, handler)
        } catch (e: Exception) {
            overlay.alpha = prevAlpha
            onDone(null)
        }
    }, 36)
}

@Composable
private fun LiquidGlassNavBar(activity: Activity, overlayView: View) {
    val visible = LiquidGlassState.visible
    val active = LiquidGlassState.active
    val labels = LiquidGlassState.labels
    if (!visible) return

    val tabs = listOf("home", "radio", "library", "search")
    val icons = listOf(Icons.Filled.Home, Icons.Filled.Email, Icons.Filled.Settings, Icons.Filled.Search)
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var backdrop by remember { mutableStateOf<ImageBitmap?>(null) }
    var backdropSize by remember { mutableStateOf(IntSize.Zero) }

    LaunchedEffect(visible, active) {
        while (true) {
            captureBackdrop(activity, overlayView) { bmp ->
                if (bmp != null) {
                    backdrop = bmp.asImageBitmap()
                    backdropSize = IntSize(bmp.width, bmp.height)
                }
            }
            delay(550)
        }
    }

    val slot = remember { Animatable(tabs.indexOf(active).coerceAtLeast(0).toFloat()) }
    var dragging by remember { mutableStateOf(false) }
    var dragStretch by remember { mutableStateOf(0f) }
    var barWidthPx by remember { mutableStateOf(0f) }
    val springSpec = spring<Float>(dampingRatio = 0.72f, stiffness = 380f)

    // 外部（原生事件 / 网页）切换时同步玻璃滴位置
    LaunchedEffect(active) {
        val target = tabs.indexOf(active).coerceAtLeast(0).toFloat()
        if (abs(slot.value - target) > 0.01f) {
            slot.animateTo(target, springSpec)
        }
    }

    fun selectTab(id: String) {
        val idx = tabs.indexOf(id).coerceAtLeast(0)
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        scope.launch {
            slot.animateTo(idx.toFloat(), springSpec)
        }
        LiquidGlassState.active = id
        LiquidGlassState.onSelect?.invoke(id)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 14.dp, vertical = 8.dp)
    ) {
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(64.dp)
                .onGloballyPositioned { barWidthPx = it.size.width.toFloat() }
                .pointerInput(tabs) {
                    detectTapGestures { offset ->
                        if (barWidthPx > 0f) {
                            val idx = (offset.x / (barWidthPx / tabs.size)).toInt().coerceIn(0, tabs.size - 1)
                            if (tabs[idx] != LiquidGlassState.active) selectTab(tabs[idx])
                        }
                    }
                }
                .pointerInput(tabs) {
                    detectHorizontalDragGestures(
                        onDragStart = {
                            dragging = true
                            dragStretch = 0f
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        },
                        onHorizontalDrag = { change, dragAmount ->
                            change.consume()
                            if (barWidthPx > 0f) {
                                val slotW = barWidthPx / tabs.size
                                val next = (slot.value + dragAmount / slotW).coerceIn(0f, (tabs.size - 1).toFloat())
                                scope.launch { slot.snapTo(next) }
                                dragStretch = (dragStretch + abs(dragAmount) / slotW).coerceIn(0f, 1f)
                            }
                        },
                        onDragEnd = {
                            dragging = false
                            val target = slot.value.roundToInt().coerceIn(0, tabs.size - 1)
                            dragStretch = 0f
                            scope.launch { slot.animateTo(target.toFloat(), springSpec) }
                            if (tabs[target] != LiquidGlassState.active) selectTab(tabs[target])
                        },
                        onDragCancel = {
                            dragging = false
                            dragStretch = 0f
                            val target = slot.value.roundToInt().coerceIn(0, tabs.size - 1)
                            scope.launch { slot.animateTo(target.toFloat(), springSpec) }
                        }
                    )
                }
        ) {
            // 1) 外层悬浮大胶囊：AGSL 真实背景采样 + 折射
            GlassSurface(
                backdrop = backdrop,
                backdropSize = backdropSize,
                cornerRadius = 32.dp,
                tint = Color.Transparent,
                tintAmount = 0f,
                modifier = Modifier.matchParentSize()
            )

            // 2) 选中指示器「玻璃滴」：独立胶囊，蓝色 tint，跟手拉伸 / 压缩
            val slotW = if (barWidthPx > 0f) barWidthPx / tabs.size else 0f
            val indicatorWidth = with(density) { (slotW * 0.86f).toDp() }
            val indicatorLeft = with(density) { (slot.value * slotW + slotW * 0.07f).toDp() }
            Box(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .padding(vertical = 4.dp)
                    .width(if (indicatorWidth.value > 0f) indicatorWidth else 0.dp)
                    .height(56.dp)
                    .offset(x = indicatorLeft)
                    .graphicsLayer {
                        val press = if (dragging) 1.10f else 1.0f
                        scaleX = press + dragStretch * 0.22f
                        scaleY = press - dragStretch * 0.16f
                    }
            ) {
                GlassSurface(
                    backdrop = backdrop,
                    backdropSize = backdropSize,
                    cornerRadius = 28.dp,
                    tint = Color(0xFF0A84FF),
                    tintAmount = if (dragging) 0.9f else 0.7f,
                    modifier = Modifier.matchParentSize()
                )
            }

            // 3) 图标 + 标签
            Row(modifier = Modifier.matchParentSize()) {
                tabs.forEachIndexed { index, id ->
                    val selected = active == id
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(
                                imageVector = icons[index],
                                contentDescription = labels.getOrElse(index) { id },
                                tint = if (selected) Color.White else Color(0xFF1F2937).copy(alpha = 0.68f),
                                modifier = Modifier
                                    .size(21.dp)
                                    .graphicsLayer {
                                        scaleX = if (selected) 1.1f else 1f
                                        scaleY = if (selected) 1.1f else 1f
                                    }
                            )
                            Text(
                                text = labels.getOrElse(index) { id },
                                fontSize = 10.sp,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
                                color = if (selected) Color.White else Color(0xFF1F2937).copy(alpha = 0.68f)
                            )
                        }
                    }
                }
            }
        }
    }
}

object LiquidGlassOverlay {
    @JvmStatic
    fun install(activity: Activity) {
        val root = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
        if (root.findViewWithTag<View>("passvault_glass_overlay") != null) return
        val heightPx = (84 * activity.resources.displayMetrics.density).toInt()
        val composeView = ComposeView(activity)
        composeView.tag = "passvault_glass_overlay"
        composeView.setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
        composeView.setContent {
            LiquidGlassNavBar(activity, composeView)
        }
        val lp = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, heightPx, Gravity.BOTTOM)
        root.addView(composeView, lp)
    }
}
