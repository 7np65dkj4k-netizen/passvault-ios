import UIKit
import SwiftUI
import Combine
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}

    func applicationDidEnterBackground(_ application: UIApplication) {}

    func applicationWillEnterForeground(_ application: UIApplication) {}

    func applicationDidBecomeActive(_ application: UIApplication) {}

    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}

/* ============================================================
 * PassVault 原生液态玻璃底栏（iOS 26 官方 Liquid Glass）
 *
 * 原地升级原有底部导航栏，保留原来的 3 个 Tab：
 *   列表 list.bullet / 邮箱 envelope / 设置 gearshape
 *   - 外层：App Store 风格悬浮液态玻璃胶囊（高 54pt、左右 20pt、底边离 Home 指示条黑线约 8pt）
 *   - 选中项：独立凸起的透明无色液态玻璃胶囊球（宽 1/3 略小、高 44pt）
 *     GlassEffectContainer + .glassEffect(.regular.interactive(), in: .capsule)
 *     + glassEffectID + matchedGeometryEffect
 *   - 支持手指横向拖动：胶囊球跟手移动、拖动时轻微拉伸、松手 Spring 吸附最近 Tab
 *   - Spring(duration: 0.38, bounce: 0.28) + sensoryFeedback(.selection)
 *   - 旧系统 iOS 15–25 用 .ultraThinMaterial 胶囊回退；iOS 13–14 用网页底栏
 * ============================================================ */

final class LiquidTabBarModel: ObservableObject {
    static let shared = LiquidTabBarModel()

    @Published var visible: Bool = false
    @Published var active: String = "list"
    @Published var labels: [String] = ["列表", "邮箱", "设置"]

    var enabled: Bool = false
    var onSelect: ((String) -> Void)?
    var onVisibilityChanged: ((Bool) -> Void)?

    struct TabItem: Identifiable {
        let id: String
        let icon: String
    }

    // 保留 App 原有的三个 Tab：列表 / 邮箱 / 设置
    let tabs: [TabItem] = [
        TabItem(id: "list", icon: "list.bullet"),
        TabItem(id: "mail", icon: "envelope"),
        TabItem(id: "settings", icon: "gearshape")
    ]

    func label(_ index: Int) -> String {
        index < labels.count ? labels[index] : ""
    }
}

@objc(LiquidTabBarPlugin)
public class LiquidTabBarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiquidTabBarPlugin"
    public let jsName = "LiquidTabBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateChrome", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateSidebar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getInfo", returnType: CAPPluginReturnPromise)
    ]

    @objc public func update(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? false
        let active = call.getString("active") ?? "list"
        let labels = call.getArray("labels", String.self) ?? []
        DispatchQueue.main.async {
            let model = LiquidTabBarModel.shared
            if labels.count == 3 { model.labels = labels }
            if model.active != active { model.active = active }
            model.onSelect = { [weak self] tab in
                self?.notifyListeners("tabSelected", data: ["tab": tab])
            }
            if model.visible != visible {
                model.visible = visible
                model.onVisibilityChanged?(visible)
            }
            call.resolve(["native": model.enabled])
        }
    }

    /// 网页同步顶部原生控件（≡ / 搜索栏 / +）的可见性与搜索词
    @objc public func updateChrome(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? false
        let query = call.getString("query") ?? ""
        let placeholder = call.getString("placeholder") ?? ""
        DispatchQueue.main.async {
            let model = NativeChromeModel.shared
            if !placeholder.isEmpty { model.placeholder = placeholder }
            if model.query != query { model.query = query }
            model.onAction = { [weak self] action, q in
                var data: [String: Any] = ["action": action]
                if let q = q { data["query"] = q }
                self?.notifyListeners("chromeAction", data: data)
            }
            if model.visible != visible {
                model.visible = visible
                model.onVisibilityChanged?(visible)
            }
            call.resolve(["native": model.enabled])
        }
    }

    /// 网页把侧边栏分类数据同步给原生抽屉
    @objc public func updateSidebar(_ call: CAPPluginCall) {
        let raw = call.getString("payload") ?? "{}"
        DispatchQueue.main.async {
            let model = NativeSidebarModel.shared
            model.onAction = { [weak self] action, payload in
                var data: [String: Any] = ["action": action]
                for (k, v) in payload { data[k] = v }
                self?.notifyListeners("chromeAction", data: data)
            }
            if let data = raw.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let arr = obj["items"] as? [[String: Any]] {
                    model.items = arr.compactMap { d in
                        guard let id = d["id"] as? String, let name = d["name"] as? String else { return nil }
                        return NativeSidebarItem(
                            id: id,
                            name: name,
                            count: d["count"] as? Int ?? 0,
                            editable: d["editable"] as? Bool ?? false,
                            deletable: d["deletable"] as? Bool ?? false
                        )
                    }
                }
                if let f = obj["filter"] as? String { model.selectedId = f }
                if let lb = obj["labels"] as? [String: Any] {
                    if let v = lb["add"] as? String { model.addLabel = v }
                    if let v = lb["mail"] as? String { model.mailLabel = v }
                    if let v = lb["settings"] as? String { model.settingsLabel = v }
                    if let v = lb["lock"] as? String { model.lockLabel = v }
                    if let v = lb["placeholder"] as? String { model.placeholder = v }
                }
            }
            call.resolve(["native": model.enabled])
        }
    }

    @objc public func getInfo(_ call: CAPPluginCall) {
        call.resolve([
            "native": LiquidTabBarModel.shared.enabled,
            "ios26": ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 26,
            "chrome": NativeChromeModel.shared.enabled
        ])
    }
}

/* ============================================================
 * 水滴凸透镜（Metal .layerEffect，iOS 17+）
 *
 * 图标 / 文字层是透镜的采样源：水滴 SDF 胶囊内做中心放大（约 1.24 倍）
 * + 边缘按 SDF 法线向内折射位移 + Fresnel 白色高光，chroma = 0 无色散。
 * centerX / centerY 实现 Animatable：拖拽跟手、松手弹簧吸附时透镜实时跟随水滴。
 * ============================================================ */

@available(iOS 17.0, *)
struct TabLensModifier: ViewModifier, Animatable {
    var centerX: CGFloat
    var centerY: CGFloat
    var halfW: CGFloat
    var halfH: CGFloat
    var cornerRadius: CGFloat
    var magnify: CGFloat = 1.24
    var refractPx: CGFloat = 10
    var rimWidth: CGFloat = 3.2
    var rimStrength: CGFloat = 0.6

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(centerX, centerY) }
        set {
            centerX = newValue.first
            centerY = newValue.second
        }
    }

    func body(content: Content) -> some View {
        content.layerEffect(
            ShaderLibrary.tabLens(
                .float2(Float(centerX), Float(centerY)),
                .float2(Float(halfW), Float(halfH)),
                .float(Float(cornerRadius)),
                .float(Float(magnify)),
                .float(Float(refractPx)),
                .float(Float(rimWidth)),
                .float(Float(rimStrength))
            ),
            maxSampleOffset: CGSize(width: 32, height: 24)
        )
    }
}

extension View {
    /// iOS 17+：给视图叠一层无色水滴透镜（采样自身图层，即图标 / 文字层）；低版本原样返回
    @ViewBuilder
    func pvTabLens(center: CGPoint, halfSize: CGSize, cornerRadius: CGFloat) -> some View {
        if #available(iOS 17.0, *) {
            self.modifier(TabLensModifier(
                centerX: center.x,
                centerY: center.y,
                halfW: halfSize.width,
                halfH: halfSize.height,
                cornerRadius: cornerRadius
            ))
        } else {
            self
        }
    }
}

/* ============================================================
 * iOS 26：官方液态玻璃悬浮胶囊底栏（可横向拖动）
 *
 * 层级（从下到上）：
 *   0) 底栏底层玻璃 Capsule + .glassEffect(.regular.interactive(), in: .capsule)
 *   1) 水滴底层玻璃 Capsule + .glassEffect(...) + glassEffectID（折射底栏背后的页面）
 *   2) 图标 / 文字层（HStack）：位于水滴玻璃之上，是透镜的采样源；
 *      .pvTabLens(...) 再在它上面叠一层 Metal .layerEffect，
 *      水滴 SDF 胶囊内放大图标并让边缘弯折，拖拽时透镜中心跟手移动
 * ============================================================ */

@available(iOS 26.0, *)
struct LiquidGlassTabBar_iOS26: View {
    @ObservedObject var model: LiquidTabBarModel
    @Namespace private var glassNS
    // 胶囊球当前所在槽位（0...count-1）：拖动时跟手，松手按预测落点弹簧吸附
    @State private var pillSlot: CGFloat = 0
    @State private var dragging = false
    @State private var stretch: CGFloat = 0
    @State private var lastTranslation: CGFloat = 0

    private var snapSpring: Animation { .spring(duration: 0.42, bounce: 0.32) }

    var body: some View {
        GeometryReader { geo in
            let count = max(model.tabs.count, 1)
            let w = geo.size.width
            let h = geo.size.height
            let slotW = w / CGFloat(count)          // 每个 Tab 严格等宽
            let maxSlot = CGFloat(count - 1)
            let activeIndex = model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0
            let clampedSlot = min(max(pillSlot, 0), maxSlot)
            let pillW = max(slotW - 8, 0)           // 水滴胶囊（比原来更宽一点，几乎填满槽位）
            let pillH = max(h - 8, 0)               // 水滴胶囊（比原来更高一点）
            let pillScaleX: CGFloat = dragging ? 1 + stretch * 0.18 : 1
            let pillScaleY: CGFloat = dragging ? 1 - stretch * 0.12 : 1
            let lensCenter = CGPoint(x: (clampedSlot + 0.5) * slotW, y: h / 2)
            let lensHalf = CGSize(width: pillW * pillScaleX / 2, height: pillH * pillScaleY / 2)

            GlassEffectContainer(spacing: 10) {
                ZStack(alignment: .topLeading) {
                    // 0) 底栏底层玻璃（官方材质，最底层）
                    Capsule(style: .continuous)
                        .fill(Color.clear)
                        .frame(width: w, height: h)
                        .glassEffect(.regular.interactive(), in: .capsule)

                    // 1) 水滴底层玻璃：透明无色官方液态玻璃，折射底栏背后的页面内容
                    Capsule(style: .continuous)
                        .fill(Color.clear)
                        .frame(width: pillW, height: pillH)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .glassEffectID("selected-pill", in: glassNS)
                        .scaleEffect(x: pillScaleX, y: pillScaleY, anchor: .center)
                        .position(x: lensCenter.x, y: lensCenter.y)

                    // 2) 图标 / 文字层：在水滴玻璃之上，是被透镜采样的图层
                    HStack(spacing: 0) {
                        ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                            Button {
                                guard model.active != tab.id else { return }
                                withAnimation(snapSpring) {
                                    pillSlot = CGFloat(index)
                                    stretch = 0
                                    model.active = tab.id
                                }
                                model.onSelect?(tab.id)
                            } label: {
                                VStack(spacing: 2) {
                                    Image(systemName: tab.icon)
                                        .font(.system(size: 19, weight: model.active == tab.id ? .bold : .medium))
                                        .symbolEffect(.bounce, value: model.active == tab.id)
                                    Text(model.label(index))
                                        .font(.system(size: 10, weight: model.active == tab.id ? .bold : .semibold))
                                        .lineLimit(1)
                                }
                                .foregroundStyle(model.active == tab.id ? Color.primary : Color.primary.opacity(0.58))
                                .frame(width: slotW, height: h)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text(model.label(index)))
                        }
                    }
                    .frame(width: w, height: h, alignment: .leading)
                    .pvTabLens(
                        center: lensCenter,
                        halfSize: lensHalf,
                        cornerRadius: min(lensHalf.width, lensHalf.height)
                    )
                }
                .frame(width: w, height: h)
                .contentShape(Capsule())
                .simultaneousGesture(
                    DragGesture(minimumDistance: 8)
                        .onChanged { value in
                            if !dragging {
                                dragging = true
                                lastTranslation = 0
                                stretch = 0
                                pillSlot = CGFloat(activeIndex)
                            }
                            let dx = value.translation.width - lastTranslation
                            lastTranslation = value.translation.width
                            let raw = CGFloat(activeIndex) + value.translation.width / max(slotW, 1)
                            pillSlot = min(max(raw, 0), maxSlot)
                            // 水滴形变：按横向速度横向拉伸、纵向压缩
                            stretch = min(0.28, stretch + abs(dx) / max(slotW, 1) * 0.65)
                        }
                        .onEnded { value in
                            // 用 predictedEndTranslation 预测落点，松手弹簧吸附最近 Tab
                            let predicted = value.predictedEndTranslation.width
                            let raw = CGFloat(activeIndex) + predicted / max(slotW, 1)
                            let targetIndex = min(max(Int(raw.rounded()), 0), count - 1)
                            let target = model.tabs[targetIndex].id
                            let changed = target != model.active
                            dragging = false
                            lastTranslation = 0
                            withAnimation(snapSpring) {
                                pillSlot = CGFloat(targetIndex)
                                stretch = 0
                                if changed { model.active = target }
                            }
                            if changed { model.onSelect?(target) }
                        }
                )
            }
        }
        .onAppear {
            pillSlot = CGFloat(model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0)
        }
        .onReceive(model.$active) { newValue in
            guard !dragging, let idx = model.tabs.firstIndex(where: { $0.id == newValue }) else { return }
            withAnimation(snapSpring) { pillSlot = CGFloat(idx) }
        }
        .sensoryFeedback(.selection, trigger: model.active)
        .opacity(model.visible ? 1 : 0)
        .scaleEffect(model.visible ? 1 : 0.92, anchor: .bottom)
        .offset(y: model.visible ? 0 : 14)
        .allowsHitTesting(model.visible)
        .accessibilityHidden(!model.visible)
    }
}

/* ============================================================
 * iOS 15–25：ultraThinMaterial 降级版底栏（层级同上；iOS 17+ 同样叠 Metal 透镜）
 * ============================================================ */

@available(iOS 15.0, *)
struct LegacyGlassTabBar: View {
    @ObservedObject var model: LiquidTabBarModel
    @State private var pillSlot: CGFloat = 0
    @State private var dragging = false
    @State private var stretch: CGFloat = 0
    @State private var lastTranslation: CGFloat = 0

    private var snapSpring: Animation { .spring(response: 0.42, dampingFraction: 0.78) }

    var body: some View {
        GeometryReader { geo in
            let count = max(model.tabs.count, 1)
            let w = geo.size.width
            let h = geo.size.height
            let slotW = w / CGFloat(count)
            let maxSlot = CGFloat(count - 1)
            let activeIndex = model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0
            let clampedSlot = min(max(pillSlot, 0), maxSlot)
            let pillW = max(slotW - 8, 0)
            let pillH = max(h - 8, 0)
            let pillScaleX: CGFloat = dragging ? 1 + stretch * 0.18 : 1
            let pillScaleY: CGFloat = dragging ? 1 - stretch * 0.12 : 1
            let lensCenter = CGPoint(x: (clampedSlot + 0.5) * slotW, y: h / 2)
            let lensHalf = CGSize(width: pillW * pillScaleX / 2, height: pillH * pillScaleY / 2)

            ZStack(alignment: .topLeading) {
                Capsule(style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(Color.white.opacity(0.45), lineWidth: 1)
                    )
                    .shadow(color: Color.black.opacity(0.16), radius: 14, x: 0, y: 8)
                    .frame(width: w, height: h)

                Capsule(style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(Color.white.opacity(0.6), lineWidth: 1)
                    )
                    .shadow(color: Color.black.opacity(0.14), radius: 6, x: 0, y: 3)
                    .frame(width: pillW, height: pillH)
                    .scaleEffect(x: pillScaleX, y: pillScaleY, anchor: .center)
                    .position(x: lensCenter.x, y: lensCenter.y)

                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        Button {
                            guard model.active != tab.id else { return }
                            withAnimation(snapSpring) {
                                pillSlot = CGFloat(index)
                                stretch = 0
                                model.active = tab.id
                            }
                            model.onSelect?(tab.id)
                        } label: {
                            VStack(spacing: 2) {
                                Image(systemName: tab.icon)
                                    .font(.system(size: 19, weight: model.active == tab.id ? .bold : .medium))
                                Text(model.label(index))
                                    .font(.system(size: 10, weight: model.active == tab.id ? .bold : .semibold))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(model.active == tab.id ? Color.primary : Color.primary.opacity(0.58))
                            .frame(width: slotW, height: h)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
                .frame(width: w, height: h, alignment: .leading)
                .pvTabLens(
                    center: lensCenter,
                    halfSize: lensHalf,
                    cornerRadius: min(lensHalf.width, lensHalf.height)
                )
            }
            .frame(width: w, height: h)
            .contentShape(Capsule())
            .simultaneousGesture(
                DragGesture(minimumDistance: 8)
                    .onChanged { value in
                        if !dragging {
                            dragging = true
                            lastTranslation = 0
                            stretch = 0
                            pillSlot = CGFloat(activeIndex)
                        }
                        let dx = value.translation.width - lastTranslation
                        lastTranslation = value.translation.width
                        let raw = CGFloat(activeIndex) + value.translation.width / max(slotW, 1)
                        pillSlot = min(max(raw, 0), maxSlot)
                        stretch = min(0.28, stretch + abs(dx) / max(slotW, 1) * 0.65)
                    }
                    .onEnded { value in
                        let predicted = value.predictedEndTranslation.width
                        let raw = CGFloat(activeIndex) + predicted / max(slotW, 1)
                        let targetIndex = min(max(Int(raw.rounded()), 0), count - 1)
                        let target = model.tabs[targetIndex].id
                        let changed = target != model.active
                        dragging = false
                        lastTranslation = 0
                        withAnimation(snapSpring) {
                            pillSlot = CGFloat(targetIndex)
                            stretch = 0
                            if changed { model.active = target }
                        }
                        if changed { model.onSelect?(target) }
                    }
            )
        }
        .onAppear {
            pillSlot = CGFloat(model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0)
        }
        .onReceive(model.$active) { newValue in
            guard !dragging, let idx = model.tabs.firstIndex(where: { $0.id == newValue }) else { return }
            withAnimation(snapSpring) { pillSlot = CGFloat(idx) }
        }
        .opacity(model.visible ? 1 : 0)
        .scaleEffect(model.visible ? 1 : 0.92, anchor: .bottom)
        .offset(y: model.visible ? 0 : 14)
        .allowsHitTesting(model.visible)
        .accessibilityHidden(!model.visible)
    }
}

/* ============================================================
 * 原生顶部控件：≡ 菜单球 / 搜索栏 / + 悬浮球（iOS 26 官方 Liquid Glass）
 *
 * 原来在 WebView 里的三个控件改为原生 SwiftUI 实现：
 *   - ≡：圆形玻璃按钮，点击通过桥通知网页打开分类抽屉
 *   - 搜索栏：玻璃胶囊 + 原生输入框，占位文字「搜索标题、账号、网址」，
 *     输入时实时把关键词同步给网页筛选列表
 *   - +：圆形玻璃悬浮球，轻点新建记录，按住可拖动并弹簧吸附到左右边缘
 *   - iOS 26 使用 .glassEffect(.regular.interactive(), in: .circle/.capsule)
 *   - iOS 15–25 回退 .ultraThinMaterial；动作仍复用网页里原有的功能
 * ============================================================ */

final class NativeChromeModel: ObservableObject {
    static let shared = NativeChromeModel()

    @Published var visible: Bool = false
    @Published var query: String = ""
    @Published var placeholder: String = "搜索标题、账号、网址"

    var enabled: Bool = false
    var onAction: ((String, String?) -> Void)?
    var onMenu: (() -> Void)?
    var onVisibilityChanged: ((Bool) -> Void)?
}

extension View {
    @available(iOS 15.0, *)
    @ViewBuilder
    func pvGlassCircle(interactive: Bool) -> some View {
        if #available(iOS 26.0, *) {
            if interactive {
                self.glassEffect(.regular.interactive(), in: .circle)
            } else {
                self.glassEffect(.regular, in: .circle)
            }
        } else {
            self
                .background(Circle().fill(.ultraThinMaterial))
                .overlay(Circle().strokeBorder(Color.white.opacity(0.6), lineWidth: 1))
                .shadow(color: Color.black.opacity(0.16), radius: 10, x: 0, y: 6)
        }
    }

    @available(iOS 15.0, *)
    @ViewBuilder
    func pvGlassCapsule(interactive: Bool) -> some View {
        if #available(iOS 26.0, *) {
            if interactive {
                self.glassEffect(.regular.interactive(), in: .capsule)
            } else {
                self.glassEffect(.regular, in: .capsule)
            }
        } else {
            self
                .background(Capsule(style: .continuous).fill(.ultraThinMaterial))
                .overlay(Capsule(style: .continuous).strokeBorder(Color.white.opacity(0.55), lineWidth: 1))
                .shadow(color: Color.black.opacity(0.14), radius: 10, x: 0, y: 6)
        }
    }
}

@available(iOS 15.0, *)
struct NativeTopBarView: View {
    @ObservedObject var model: NativeChromeModel
    @State private var text: String = ""
    @FocusState private var searchFocused: Bool

    var body: some View {
        HStack(spacing: 9) {
            Button {
                if let onMenu = model.onMenu { onMenu() } else { model.onAction?("menu", nil) }
            } label: {
                Image(systemName: "line.3.horizontal")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Color.primary)
                    .frame(width: 42, height: 42)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .pvGlassCircle(interactive: true)
            .accessibilityLabel(Text("分类菜单"))

            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.primary.opacity(0.55))
                TextField(model.placeholder, text: $text)
                    .textFieldStyle(.plain)
                    .font(.system(size: 15))
                    .foregroundStyle(Color.primary)
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .onSubmit { searchFocused = false }
                if !text.isEmpty {
                    Button {
                        text = ""
                        if model.query != "" { model.onAction?("search", "") }
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 16))
                            .foregroundStyle(Color.primary.opacity(0.35))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("清除"))
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .frame(maxWidth: .infinity)
            .pvGlassCapsule(interactive: false)
        }
        .padding(.horizontal, 18)
        .padding(.top, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onAppear {
            if text != model.query { text = model.query }
        }
        .onReceive(model.$query) { q in
            if q != text { text = q }
        }
        .onReceive(model.$visible) { v in
            if !v { searchFocused = false }
        }
        .onChange(of: text) { newValue in
            if newValue != model.query { model.onAction?("search", newValue) }
        }
        .opacity(model.visible ? 1 : 0)
        .allowsHitTesting(model.visible)
        .accessibilityHidden(!model.visible)
    }
}

@available(iOS 15.0, *)
struct NativeOrbView: View {
    @ObservedObject var model: NativeChromeModel
    var onDragBegan: () -> Void
    var onDrag: (CGSize) -> Void
    var onEnd: (CGSize, CGSize) -> Void

    @State private var dragging = false
    @State private var lastDragEnd = Date.distantPast

    var body: some View {
        Button {
            if Date().timeIntervalSince(lastDragEnd) < 0.25 { return }
            model.onAction?("new", nil)
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(Color.primary)
                .frame(width: 62, height: 62)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .pvGlassCircle(interactive: true)
        .scaleEffect(dragging ? 1.08 : 1)
        .animation(.spring(response: 0.3, dampingFraction: 0.7), value: dragging)
        // 注意：必须用 .global 坐标空间！
        // 这个悬浮球的原生宿主视图本身会跟着手指移动（改的是 UIKit 约束），
        // 默认的 .local 坐标空间会跟着视图一起动 → translation 被二次反馈 → 手指拖时疯狂跳动。
        // .global 是窗口坐标，不随视图移动，translation 就是纯手指位移。
        .simultaneousGesture(
            DragGesture(minimumDistance: 6, coordinateSpace: .global)
                .onChanged { value in
                    if !dragging {
                        dragging = true
                        onDragBegan()
                    }
                    onDrag(value.translation)
                }
                .onEnded { value in
                    dragging = false
                    lastDragEnd = Date()
                    onEnd(value.translation, value.predictedEndTranslation)
                }
        )
        .opacity(model.visible ? 1 : 0)
        .allowsHitTesting(model.visible)
        .accessibilityHidden(!model.visible)
        .accessibilityLabel(Text("新建记录"))
    }
}

/* ============================================================
 * 原生左侧分类抽屉（液态玻璃抽屉 + 完整手指拖动）
 *
 * 保留原有内容与顺序：PassVault 标题、全部、分类（登录/银行卡/安全笔记/自定义…）、
 * ＋ 新建分类、底部 邮箱管理 / 设置 / 锁定。
 *   - 遮罩：只做轻微压暗（不再整屏重度模糊），主页面保持可见，玻璃后面才有内容可透
 *   - 面板（iOS 26）：GlassEffectContainer + .glassEffect(.clear.interactive(), in: RoundedRectangle(28))
 *     再叠和网页版同款的低不透明度白色渐变 + 高光描边 + 投影，透亮不发白
 *     旧系统 .ultraThinMaterial + 同款白色渐变 / 高光描边 / 投影
 *   - 选中分类：凸起的白色玻璃气泡（白色渐变 + 内高光描边 + 投影，不再玻璃叠玻璃），
 *     弹簧滑动，可按住拖动切换并轻微拉伸
 *   - 手势：左边缘右滑打开 / 面板右拖关闭，进度 0…1 驱动位移、遮罩变暗、
 *     主页面缩小与视差，越界橡皮筋阻尼，松手按位置+速度弹簧吸附
 *   - 动作仍复用网页里的原有功能（选择分类 / 新建 / 改名 / 删除 / 邮箱 / 设置 / 锁定）
 * ============================================================ */

struct NativeSidebarItem: Identifiable, Equatable {
    let id: String
    let name: String
    let count: Int
    let editable: Bool
    let deletable: Bool
}

final class NativeSidebarModel: ObservableObject {
    static let shared = NativeSidebarModel()

    @Published var items: [NativeSidebarItem] = []
    @Published var selectedId: String = "all"
    @Published var addLabel: String = "＋ 新建分类"
    @Published var mailLabel: String = "邮箱管理"
    @Published var settingsLabel: String = "设置"
    @Published var lockLabel: String = "锁定"
    @Published var placeholder: String = "分类名，回车确认"
    @Published var progress: CGFloat = 0
    @Published var open: Bool = false
    @Published var topInset: CGFloat = 0
    @Published var bottomInset: CGFloat = 0
    @Published var panelWidth: CGFloat = 296

    var enabled: Bool = false
    var onAction: ((String, [String: Any]) -> Void)?
}

@available(iOS 15.0, *)
struct NativeSidebarView: View {
    @ObservedObject var model: NativeSidebarModel
    @Environment(\.colorScheme) private var colorScheme
    @Namespace private var pillNS
    @State private var pillSlot: CGFloat = 0
    @State private var catDragging = false
    @State private var panelDragging = false
    @State private var stretch: CGFloat = 0
    @State private var lastTranslation: CGFloat = 0
    @State private var editingId: String? = nil
    @State private var adding = false
    @State private var draft: String = ""
    @FocusState private var editFocused: Bool
    @State private var editTarget: String = ""

    var onDragBegan: () -> Void
    var onDrag: (CGSize) -> Void
    var onDragEnd: (CGSize, CGSize) -> Void
    var onScrimTap: () -> Void
    var onSelect: (String) -> Void
    var onAdd: (String) -> Void
    var onRename: (String, String) -> Void
    var onRemove: (String) -> Void
    var onMail: () -> Void
    var onSettings: () -> Void
    var onLock: () -> Void

    private let rowH: CGFloat = 46
    private let gap: CGFloat = 4
    private let padH: CGFloat = 10
    private var step: CGFloat { rowH + gap }

    private var panelWidth: CGFloat { model.panelWidth }
    private var clampedProgress: CGFloat { min(max(model.progress, 0), 1) }
    private var panelOffset: CGFloat {
        let hidden = -(panelWidth + 16)
        return hidden + clampedProgress * (panelWidth + 16)
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            // 遮罩：只做轻微压暗，保留主页面可见，让面板玻璃透出后面的内容（不再整屏糊成一片灰）
            Rectangle()
                .fill(Color.black.opacity((isDark ? 0.34 : 0.16) * clampedProgress))
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { onScrimTap() }

            panel
                .frame(width: panelWidth)
                .padding(.top, model.topInset + 8)
                .padding(.leading, 8)
                .padding(.bottom, model.bottomInset + 12)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .offset(x: panelOffset)
                .simultaneousGesture(
                    // .global：面板本身会跟手位移，用固定不动的窗口坐标算 translation，避免位移反馈
                    DragGesture(minimumDistance: 10, coordinateSpace: .global)
                        .onChanged { value in
                            if !panelDragging {
                                panelDragging = true
                                onDragBegan()
                            }
                            onDrag(value.translation)
                        }
                        .onEnded { value in
                            panelDragging = false
                            onDragEnd(value.translation, value.predictedEndTranslation)
                        }
                )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onAppear { syncPill(animated: false) }
        .onReceive(model.$items) { _ in syncPill(animated: true) }
        .onReceive(model.$selectedId) { _ in syncPill(animated: true) }
    }

    private func syncPill(animated: Bool) {
        let idx = CGFloat(model.items.firstIndex(where: { $0.id == model.selectedId }) ?? 0)
        if animated {
            withAnimation(.spring(response: 0.36, dampingFraction: 0.76)) { pillSlot = idx }
        } else {
            pillSlot = idx
        }
    }

    // MARK: 面板

    private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            // 品牌标题
            HStack(spacing: 8) {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(Color.primary)
                Text("PassVault")
                    .font(.system(size: 19, weight: .bold))
                    .foregroundStyle(Color.primary)
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            .padding(.bottom, 12)

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: gap) {
                    categoryList
                    addCategoryRow
                }
                .padding(.horizontal, padH)
                .padding(.bottom, 8)
            }

            // 底部：邮箱管理 / 设置 / 锁定（保留原有顺序）
            VStack(spacing: 4) {
                footerButton(model.mailLabel, systemImage: "envelope", action: onMail)
                footerButton(model.settingsLabel, systemImage: "gearshape", action: onSettings)
                footerButton(model.lockLabel, systemImage: "lock.fill", danger: true, action: onLock)
            }
            .padding(.horizontal, padH)
            .padding(.top, 6)
            .padding(.bottom, 14)
        }
        .frame(width: panelWidth, alignment: .leading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(panelGlass)
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .shadow(color: Color.black.opacity(0.22), radius: 26, x: 0, y: 14)
    }

    private var isDark: Bool { colorScheme == .dark }

    /// 面板上的低不透明度白色渐变（和网页版侧栏同款：顶部亮、中间透、底部略回升）
    private var panelSheen: LinearGradient {
        LinearGradient(
            colors: isDark
                ? [Color.white.opacity(0.13), Color.white.opacity(0.05), Color.white.opacity(0.09)]
                : [Color.white.opacity(0.30), Color.white.opacity(0.12), Color.white.opacity(0.20)],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    /// 面板边缘高光描边（左上亮、右下柔）
    private var panelRim: LinearGradient {
        LinearGradient(
            colors: isDark
                ? [Color.white.opacity(0.46), Color.white.opacity(0.10), Color.white.opacity(0.24)]
                : [Color.white.opacity(0.94), Color.white.opacity(0.30), Color.white.opacity(0.52)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    @ViewBuilder
    private var panelGlass: some View {
        let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)
        if #available(iOS 26.0, *) {
            // 官方 .clear 玻璃做底（透出并折射后面被压暗的页面），再叠低不透明度白色渐变 + 高光描边；
            // 不用 .regular：大面积铺开会发白像一块实心灰板
            GlassEffectContainer(spacing: 10) {
                shape
                    .fill(Color.clear)
                    .glassEffect(.clear.interactive(), in: shape)
            }
            .overlay(shape.fill(panelSheen))
            .overlay(shape.strokeBorder(panelRim, lineWidth: 1))
        } else {
            shape
                .fill(.ultraThinMaterial)
                .overlay(shape.fill(panelSheen))
                .overlay(shape.strokeBorder(panelRim, lineWidth: 1))
        }
    }

    // MARK: 分类列表 + 选中玻璃胶囊

    private var categoryList: some View {
        let width = panelWidth - padH * 2
        return ZStack(alignment: .topLeading) {
            pillView(width: width)
            VStack(spacing: gap) {
                ForEach(Array(model.items.enumerated()), id: \.element.id) { index, item in
                    rowView(index: index, item: item)
                }
            }
        }
        .frame(width: width, alignment: .topLeading)
        .coordinateSpace(name: "catArea")
        .simultaneousGesture(categoryDragGesture(count: model.items.count))
    }

    /// 选中分类：凸起的白色玻璃气泡（白色渐变 + 高光描边 + 投影），不再用玻璃叠玻璃
    private func pillView(width: CGFloat) -> some View {
        let shape = Capsule(style: .continuous)
        let fill = LinearGradient(
            colors: isDark
                ? [Color.white.opacity(0.26), Color.white.opacity(0.14), Color.white.opacity(0.19)]
                : [Color.white.opacity(0.82), Color.white.opacity(0.46), Color.white.opacity(0.60)],
            startPoint: .top,
            endPoint: .bottom
        )
        let rim = LinearGradient(
            colors: isDark
                ? [Color.white.opacity(0.42), Color.white.opacity(0.14)]
                : [Color.white.opacity(0.96), Color.white.opacity(0.52)],
            startPoint: .top,
            endPoint: .bottom
        )
        return shape
            .fill(fill)
            .overlay(shape.strokeBorder(rim, lineWidth: 1))
            .frame(width: max(width - 8, 0), height: rowH)
            .shadow(color: Color.black.opacity(isDark ? 0.30 : 0.13), radius: 9, x: 0, y: 5)
            .shadow(color: Color.black.opacity(isDark ? 0.20 : 0.07), radius: 2, x: 0, y: 1)
            .offset(x: 4, y: pillSlot * step)
            .scaleEffect(
                x: catDragging ? 1 + stretch * 0.10 : 1,
                y: catDragging ? 1 - stretch * 0.06 : 1
            )
    }

    @ViewBuilder
    private func rowView(index: Int, item: NativeSidebarItem) -> some View {
        if editingId == item.id {
            HStack(spacing: 6) {
                TextField("", text: $draft)
                    .textFieldStyle(.plain)
                    .font(.system(size: 15))
                    .foregroundStyle(Color.primary)
                    .focused($editFocused)
                    .submitLabel(.done)
                    .onSubmit { commitEdit() }
                Button {
                    commitEdit()
                } label: {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 20))
                        .foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .frame(height: rowH)
            .frame(maxWidth: .infinity)
        } else {
            HStack(spacing: 6) {
                Text(item.name)
                    .font(.system(size: 15, weight: item.id == model.selectedId ? .bold : .semibold))
                    .foregroundStyle(Color.primary.opacity(item.id == model.selectedId ? 1 : 0.78))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("\(item.count)")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Color.primary.opacity(0.5))
                if item.editable {
                    Button {
                        beginEdit(item)
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Color.primary.opacity(0.55))
                            .frame(width: 28, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("重命名"))
                }
                if item.deletable {
                    Button {
                        onRemove(item.id)
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Color.primary.opacity(0.5))
                            .frame(width: 26, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("删除"))
                }
            }
            .padding(.horizontal, 12)
            .frame(height: rowH)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture {
                if item.id != model.selectedId { onSelect(item.id) }
            }
        }
    }

    private var addCategoryRow: some View {
        Group {
            if adding {
                HStack(spacing: 6) {
                    TextField(model.placeholder, text: $draft)
                        .textFieldStyle(.plain)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.primary)
                        .focused($editFocused)
                        .submitLabel(.done)
                        .onSubmit { commitAdd() }
                    Button {
                        commitAdd()
                    } label: {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 20))
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 12)
                .frame(height: rowH)
            } else {
                Button {
                    adding = true
                    draft = ""
                    editTarget = "__add__"
                    DispatchQueue.main.async { editFocused = true }
                } label: {
                    HStack(spacing: 6) {
                        Text(model.addLabel)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Color.primary.opacity(0.72))
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .frame(height: rowH)
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func footerButton(_ title: String, systemImage: String, danger: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: 14, weight: .semibold))
                    .frame(width: 20)
                Text(title)
                    .font(.system(size: 15, weight: .semibold))
                Spacer()
            }
            .foregroundStyle(danger ? Color.red : Color.primary.opacity(0.85))
            .padding(.horizontal, 12)
            .frame(height: 44)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: 分类胶囊拖动

    private func categoryDragGesture(count: Int) -> some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .named("catArea"))
            .onChanged { value in
                guard count > 0 else { return }
                if !catDragging {
                    catDragging = true
                    lastTranslation = 0
                    stretch = 0
                    pillSlot = CGFloat(model.items.firstIndex(where: { $0.id == model.selectedId }) ?? 0)
                }
                let dx = value.translation.width - lastTranslation
                lastTranslation = value.translation.width
                let raw = (value.location.y - rowH / 2) / step
                pillSlot = min(max(raw, 0), CGFloat(count - 1))
                stretch = min(0.26, stretch + abs(dx) / 160 * 0.5)
            }
            .onEnded { _ in
                guard count > 0 else { return }
                let targetIndex = min(max(Int(pillSlot.rounded()), 0), count - 1)
                let target = model.items[targetIndex]
                let changed = target.id != model.selectedId
                catDragging = false
                stretch = 0
                lastTranslation = 0
                withAnimation(.spring(response: 0.36, dampingFraction: 0.76)) {
                    pillSlot = CGFloat(targetIndex)
                }
                if changed {
                    onSelect(target.id)
                }
            }
    }

    // MARK: 新建 / 改名

    private func beginEdit(_ item: NativeSidebarItem) {
        adding = false
        editingId = item.id
        editTarget = item.id
        draft = item.name
        DispatchQueue.main.async { editFocused = true }
    }

    private func commitEdit() {
        guard let id = editingId else { return }
        let name = String(draft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(12))
        editingId = nil
        editFocused = false
        if !name.isEmpty { onRename(id, name) }
    }

    private func commitAdd() {
        let name = String(draft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(12))
        adding = false
        editFocused = false
        if !name.isEmpty { onAdd(name) }
    }
}

struct VisualEffectBlur: UIViewRepresentable {
    var style: UIBlurEffect.Style

    func makeUIView(context: Context) -> UIVisualEffectView {
        let view = UIVisualEffectView(effect: UIBlurEffect(style: style))
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ uiView: UIVisualEffectView, context: Context) {}
}

/* ============================================================
 * 宿主控制器：只叠加一套原生液态玻璃底栏（替换网页底栏，不新增第二条）
 * ============================================================ */

@objc(MainViewController)
class MainViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {

    private var tabHost: UIHostingController<AnyView>?
    private var tabBottomConstraint: NSLayoutConstraint?
    private var chromeTopHost: UIHostingController<AnyView>?
    private var orbHost: UIHostingController<AnyView>?
    private var orbCenterX: NSLayoutConstraint?
    private var orbCenterY: NSLayoutConstraint?
    private var orbDragStart: CGPoint?
    private var orbPlaced = false
    private var sidebarHost: UIHostingController<AnyView>?
    private var edgePan: UIScreenEdgePanGestureRecognizer?
    private var sidebarDragStart: CGFloat = 0
    private var sidebarAnimTarget: CGFloat = 0
    private var sidebarAnimVel: CGFloat = 0
    private var sidebarLastFrame: CFTimeInterval = 0
    private var sidebarDisplayLink: CADisplayLink?
    private var tabVisible = false
    private var chromeVisible = false
    private var sidebarWasShowing = false
    private var cancellables = Set<AnyCancellable>()

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        if #available(iOS 15.0, *) {
            LiquidTabBarModel.shared.enabled = true
            NativeChromeModel.shared.enabled = true
            NativeSidebarModel.shared.enabled = true
        }
        bridge?.registerPluginInstance(LiquidTabBarPlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // 兜底：窗口 / 根视图用系统底色，任何动画或手势露出的区域都不会是黑色
        view.backgroundColor = .systemBackground
        view.isOpaque = true
        setupNativeTabBar()
        setupNativeChrome()
        setupNativeSidebar()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let sb = NativeSidebarModel.shared
        let w = min(view.bounds.width * 0.78, 296)
        if abs(sb.topInset - view.safeAreaInsets.top) > 0.5 { sb.topInset = view.safeAreaInsets.top }
        if abs(sb.bottomInset - view.safeAreaInsets.bottom) > 0.5 { sb.bottomInset = view.safeAreaInsets.bottom }
        if w > 0 && abs(sb.panelWidth - w) > 0.5 { sb.panelWidth = w }
        // 底栏离 Home 指示条黑线保持约 8pt：有安全区时贴到安全区下沿再上提 13pt，无安全区时留 8pt
        if let bc = tabBottomConstraint {
            let c = -(max(view.safeAreaInsets.bottom - 13, 8))
            if abs(bc.constant - c) > 0.5 { bc.constant = c }
        }
        guard !orbPlaced, let x = orbCenterX, let y = orbCenterY, view.bounds.width > 0 else { return }
        orbPlaced = true
        x.constant = view.bounds.width - 14 - 31
        y.constant = view.bounds.height - view.safeAreaInsets.bottom - 70 - 31
    }

    private func setupNativeTabBar() {
        guard LiquidTabBarModel.shared.enabled, tabHost == nil else { return }
        let model = LiquidTabBarModel.shared

        let tabRoot: AnyView
        if #available(iOS 26.0, *) {
            tabRoot = AnyView(LiquidGlassTabBar_iOS26(model: model))
        } else if #available(iOS 15.0, *) {
            tabRoot = AnyView(LegacyGlassTabBar(model: model))
        } else {
            return
        }

        // 对齐 App Store 官方比例：高 54pt、左右 20pt、底边离 Home 指示条黑线约 8pt
        // （黑线在屏幕底部约 13pt 处，所以底边 = 屏幕底部 - (安全区 - 13)；无安全区机型留 8pt）
        let tab = UIHostingController(rootView: tabRoot)
        tab.view.backgroundColor = .clear
        tab.view.isOpaque = false
        tab.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(tab)
        view.addSubview(tab.view)
        let bottomC = tab.view.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -21)
        tabBottomConstraint = bottomC
        NSLayoutConstraint.activate([
            tab.view.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            tab.view.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            bottomC,
            tab.view.heightAnchor.constraint(equalToConstant: 54)
        ])
        tab.didMove(toParent: self)
        tab.view.isHidden = true
        tabHost = tab

        model.$visible
            .receive(on: RunLoop.main)
            .sink { [weak self] visible in
                self?.tabVisible = visible
                self?.updateOverlayVisibility()
            }
            .store(in: &cancellables)
    }

    /// 原生顶部控件：≡ + 搜索栏（顶栏宿主）与可拖动 + 悬浮球（独立宿主，只占 62×62）
    private func setupNativeChrome() {
        guard NativeChromeModel.shared.enabled, chromeTopHost == nil else { return }
        let model = NativeChromeModel.shared
        model.onMenu = { [weak self] in self?.toggleSidebar() }

        guard #available(iOS 15.0, *) else { return }
        // 1) 顶栏：覆盖状态栏下方一条（安全区 + 16pt 间距 + 44pt 搜索栏 + 2pt 余量）
        let top = UIHostingController(rootView: AnyView(NativeTopBarView(model: model)))
        top.view.backgroundColor = .clear
        top.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(top)
        view.addSubview(top.view)
        NSLayoutConstraint.activate([
            top.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            top.view.topAnchor.constraint(equalTo: view.topAnchor),
            top.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 62)
        ])
        top.didMove(toParent: self)
        top.view.isHidden = true
        chromeTopHost = top

        // 2) + 悬浮球：62×62 宿主，位置用中心约束控制，拖动时跟手、松手吸附左右边缘
        let orb = UIHostingController(rootView: AnyView(NativeOrbView(
            model: model,
            onDragBegan: { [weak self] in self?.orbDragBegan() },
            onDrag: { [weak self] t in self?.orbDragChanged(t) },
            onEnd: { [weak self] t, p in self?.orbDragEnded(t, predicted: p) }
        )))
        orb.view.backgroundColor = .clear
        orb.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(orb)
        view.addSubview(orb.view)
        let cx = orb.view.centerXAnchor.constraint(equalTo: view.leadingAnchor, constant: 0)
        let cy = orb.view.centerYAnchor.constraint(equalTo: view.topAnchor, constant: 0)
        NSLayoutConstraint.activate([
            orb.view.widthAnchor.constraint(equalToConstant: 62),
            orb.view.heightAnchor.constraint(equalToConstant: 62),
            cx, cy
        ])
        orb.didMove(toParent: self)
        orb.view.isHidden = true
        orbHost = orb
        orbCenterX = cx
        orbCenterY = cy

        model.$visible
            .receive(on: RunLoop.main)
            .sink { [weak self] visible in
                self?.chromeVisible = visible
                self?.updateOverlayVisibility()
                if !visible { self?.view.endEditing(true) }
            }
            .store(in: &cancellables)
    }

    // MARK: - 原生侧边栏抽屉（液态玻璃 + 手势拖动）

    private func setupNativeSidebar() {
        guard NativeSidebarModel.shared.enabled, sidebarHost == nil else { return }
        guard #available(iOS 15.0, *) else { return }
        let model = NativeSidebarModel.shared
        let host = UIHostingController(rootView: AnyView(NativeSidebarView(
            model: model,
            onDragBegan: { [weak self] in self?.sidebarPanelDragBegan() },
            onDrag: { [weak self] t in self?.sidebarPanelDragChanged(t) },
            onDragEnd: { [weak self] t, p in self?.sidebarPanelDragEnded(t, predicted: p) },
            onScrimTap: { [weak self] in self?.settleSidebar(open: false) },
            onSelect: { [weak self] id in self?.sidebarSelect(id) },
            onAdd: { [weak self] name in self?.sendSidebar("sidebarAdd", ["name": name]) },
            onRename: { [weak self] id, name in self?.sendSidebar("sidebarRename", ["id": id, "name": name]) },
            onRemove: { [weak self] id in self?.sendSidebar("sidebarRemove", ["id": id]) },
            onMail: { [weak self] in
                self?.sendSidebar("sidebarMail", [:])
                self?.settleSidebar(open: false)
            },
            onSettings: { [weak self] in
                self?.sendSidebar("sidebarSettings", [:])
                self?.settleSidebar(open: false)
            },
            onLock: { [weak self] in
                self?.sendSidebar("sidebarLock", [:])
                self?.settleSidebar(open: false)
            }
        )))
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(host)
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        host.didMove(toParent: self)
        host.view.isHidden = true
        sidebarHost = host

        // 从屏幕左边缘向右滑动打开
        let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleEdgePan(_:)))
        pan.edges = .left
        pan.delegate = self
        view.addGestureRecognizer(pan)
        edgePan = pan

        model.$progress
            .receive(on: RunLoop.main)
            .sink { [weak self] p in self?.applySidebarProgress(p) }
            .store(in: &cancellables)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === edgePan {
            let m = NativeSidebarModel.shared
            return !m.open && m.progress < 0.01 && NativeChromeModel.shared.visible
        }
        return true
    }

    @objc private func handleEdgePan(_ g: UIScreenEdgePanGestureRecognizer) {
        let model = NativeSidebarModel.shared
        let w = max(model.panelWidth, 1)
        switch g.state {
        case .began:
            stopSidebarAnimation()
            sidebarDragStart = model.progress
            if model.progress < 0.001 { model.progress = 0.002 }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .changed:
            let dx = g.translation(in: view).x
            var p = sidebarDragStart + dx / w
            if p > 1 { p = 1 + (p - 1) * 0.2 }
            if p < 0 { p = p * 0.2 }
            model.progress = min(max(p, -0.05), 1.06)
        case .ended, .cancelled, .failed:
            let vx = g.velocity(in: view).x
            let projected = model.progress + vx * 0.16 / w
            settleSidebar(open: projected > 0.45 || model.progress > 0.5)
        default:
            break
        }
    }

    private func sidebarPanelDragBegan() {
        stopSidebarAnimation()
        sidebarDragStart = NativeSidebarModel.shared.progress
    }

    private func sidebarPanelDragChanged(_ t: CGSize) {
        let model = NativeSidebarModel.shared
        let w = max(model.panelWidth, 1)
        var p = sidebarDragStart - t.width / w
        if p > 1 { p = 1 + (p - 1) * 0.2 }
        if p < 0 { p = p * 0.2 }
        model.progress = min(max(p, -0.05), 1.06)
    }

    private func sidebarPanelDragEnded(_ t: CGSize, predicted: CGSize) {
        let w = max(NativeSidebarModel.shared.panelWidth, 1)
        let projected = sidebarDragStart - predicted.width / w
        settleSidebar(open: projected > 0.5)
    }

    private func sidebarSelect(_ id: String) {
        UISelectionFeedbackGenerator().selectionChanged()
        sendSidebar("sidebarSelect", ["id": id])
        settleSidebar(open: false)
    }

    private func sendSidebar(_ action: String, _ payload: [String: Any]) {
        NativeSidebarModel.shared.onAction?(action, payload)
    }

    private func toggleSidebar() {
        let model = NativeSidebarModel.shared
        if model.open || model.progress > 0.5 {
            settleSidebar(open: false)
        } else {
            settleSidebar(open: true)
        }
    }

    private func settleSidebar(open: Bool) {
        let model = NativeSidebarModel.shared
        model.open = open
        sendSidebar("sidebarState", ["open": open])
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        startSidebarAnimation(to: open ? 1 : 0)
    }

    private func stopSidebarAnimation() {
        sidebarDisplayLink?.invalidate()
        sidebarDisplayLink = nil
    }

    private func startSidebarAnimation(to target: CGFloat) {
        stopSidebarAnimation()
        sidebarAnimTarget = target
        sidebarAnimVel = 0
        sidebarLastFrame = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(sidebarTick))
        link.add(to: .main, forMode: .common)
        sidebarDisplayLink = link
    }

    @objc private func sidebarTick() {
        let model = NativeSidebarModel.shared
        let now = CACurrentMediaTime()
        let dt = CGFloat(min(max(now - sidebarLastFrame, 0.001), 0.032))
        sidebarLastFrame = now
        let x = model.progress
        let target = sidebarAnimTarget
        // 略欠阻尼弹簧：落位带一点回弹，和底栏胶囊手感一致
        let k: CGFloat = 240
        let c: CGFloat = 26
        sidebarAnimVel += ((target - x) * k - sidebarAnimVel * c) * dt
        var nx = x + sidebarAnimVel * dt
        if abs(target - nx) < 0.0015 && abs(sidebarAnimVel) < 0.05 {
            nx = target
            sidebarAnimVel = 0
            stopSidebarAnimation()
        }
        model.progress = min(max(nx, -0.05), 1.06)
        if sidebarDisplayLink == nil && target <= 0.001 {
            model.progress = 0
            sidebarHost?.view.isHidden = true
        }
    }

    private func applySidebarProgress(_ raw: CGFloat) {
        // 不再对 webView 做缩放 / 右移：
        // 之前打开侧边栏时页面被缩到 96% 并右移 53pt，露出后面黑色的窗口底
        // （就是截图里左边 62pt、上下 19pt 的黑边），收起时页面又弹回去。
        // 现在页面始终铺满全屏，只靠压暗遮罩 + 液态玻璃面板做层次，不再有黑边和回弹。
        if let wv = webView, wv.transform != CGAffineTransform.identity {
            wv.transform = .identity
        }
        updateOverlayVisibility()
    }

    private func updateOverlayVisibility() {
        let sb = NativeSidebarModel.shared
        let showing = sb.progress > 0.001 || sb.open
        if showing && !sidebarWasShowing { view.endEditing(true) }
        sidebarWasShowing = showing
        tabHost?.view.isHidden = !tabVisible || showing
        chromeTopHost?.view.isHidden = !chromeVisible || showing
        orbHost?.view.isHidden = !chromeVisible || showing
        sidebarHost?.view.isHidden = !(sb.progress > 0.001)
    }

    private func orbBounds() -> (minX: CGFloat, maxX: CGFloat, minY: CGFloat, maxY: CGFloat) {
        let w = view.bounds.width
        let h = view.bounds.height
        let half: CGFloat = 31
        return (
            minX: 14 + half,
            maxX: max(14 + half, w - 14 - half),
            minY: view.safeAreaInsets.top + 16 + half,
            maxY: max(view.safeAreaInsets.top + 16 + half, h - view.safeAreaInsets.bottom - 70 - half)
        )
    }

    private func clampedOrbCenter(_ p: CGPoint) -> CGPoint {
        let b = orbBounds()
        return CGPoint(x: min(max(p.x, b.minX), b.maxX), y: min(max(p.y, b.minY), b.maxY))
    }

    private func positionOrb(_ center: CGPoint, animated: Bool) {
        let c = clampedOrbCenter(center)
        orbCenterX?.constant = c.x
        orbCenterY?.constant = c.y
        if animated {
            UIView.animate(
                withDuration: 0.42, delay: 0,
                usingSpringWithDamping: 0.72, initialSpringVelocity: 0.3,
                options: [.allowUserInteraction, .beginFromCurrentState]
            ) { self.view.layoutIfNeeded() }
        } else {
            view.layoutIfNeeded()
        }
    }

    private func orbDragBegan() {
        // 若上一次松手的弹簧吸附动画还没结束，先停掉，避免旧动画和新拖拽叠加导致跳动
        view.layer.removeAllAnimations()
        orbHost?.view.layer.removeAllAnimations()
        orbDragStart = CGPoint(x: orbCenterX?.constant ?? 0, y: orbCenterY?.constant ?? 0)
    }

    private func orbDragChanged(_ translation: CGSize) {
        guard let s = orbDragStart else { return }
        positionOrb(CGPoint(x: s.x + translation.width, y: s.y + translation.height), animated: false)
    }

    private func orbDragEnded(_ translation: CGSize, predicted: CGSize) {
        guard let s = orbDragStart else { return }
        orbDragStart = nil
        let cur = clampedOrbCenter(CGPoint(x: s.x + translation.width, y: s.y + translation.height))
        let b = orbBounds()
        let bias = min(max((predicted.width - translation.width) * 0.5, -140), 140)
        let goLeft = (cur.x + bias - b.minX) < (b.maxX - (cur.x + bias))
        positionOrb(CGPoint(x: goLeft ? b.minX : b.maxX, y: cur.y), animated: true)
    }
}

/* ============================================================
 * Preview：原有三 Tab 的液态玻璃底栏（含旧系统 fallback）
 * ============================================================ */

struct LiquidGlassTabBar_Previews: PreviewProvider {
    static var previews: some View {
        let model = LiquidTabBarModel()
        model.visible = true
        model.active = "mail"
        return ZStack {
            LinearGradient(colors: [Color.black, Color.white], startPoint: .top, endPoint: .bottom)
            VStack {
                Spacer()
                if #available(iOS 26.0, *) {
                    LiquidGlassTabBar_iOS26(model: model)
                } else if #available(iOS 15.0, *) {
                    LegacyGlassTabBar(model: model)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .frame(width: 390, height: 160)
    }
}
