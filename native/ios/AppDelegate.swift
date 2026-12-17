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
 *   - 外层：Apple Music 风格悬浮全宽液态玻璃胶囊（高 58pt、左右 16pt、紧贴 Home 指示条上方 8pt）
 *   - 选中项：独立凸起的透明无色液态玻璃胶囊球（宽 1/3、高 48pt）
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

    @objc public func getInfo(_ call: CAPPluginCall) {
        call.resolve([
            "native": LiquidTabBarModel.shared.enabled,
            "ios26": ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 26
        ])
    }
}

/* ============================================================
 * iOS 26：官方液态玻璃悬浮胶囊底栏（可横向拖动）
 * ============================================================ */

@available(iOS 26.0, *)
struct LiquidGlassTabBar_iOS26: View {
    @ObservedObject var model: LiquidTabBarModel
    @Namespace private var glassNS
    @Namespace private var pillNS
    // 胶囊球当前所在的槽位（0...count-1），拖动时跟手、松手用弹簧吸附到最近槽位
    @State private var pillSlot: CGFloat = 0
    @State private var dragging = false
    @State private var stretch: CGFloat = 0
    @State private var lastTranslation: CGFloat = 0

    private var snapSpring: Animation { .spring(duration: 0.38, bounce: 0.28) }

    var body: some View {
        GeometryReader { geo in
            let count = max(model.tabs.count, 1)
            let slotW = geo.size.width / CGFloat(count)
            let maxSlot = CGFloat(count - 1)
            let activeIndex = model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0
            let clampedSlot = min(max(pillSlot, 0), maxSlot)
            let pillX = clampedSlot * slotW

            GlassEffectContainer(spacing: 8) {
                ZStack(alignment: .leading) {
                    // 选中胶囊球：透明无色玻璃，跟手拖动时轻微横向拉伸 / 纵向压缩
                    Capsule(style: .continuous)
                        .fill(Color.clear)
                        .frame(width: max(slotW - 10, 0), height: 48)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .glassEffectID("selected-pill", in: glassNS)
                        .matchedGeometryEffect(id: "selected-pill", in: pillNS)
                        .offset(x: pillX + 5)
                        .scaleEffect(
                            x: dragging ? 1 + stretch * 0.14 : 1,
                            y: dragging ? 1 - stretch * 0.08 : 1
                        )

                    HStack(spacing: 0) {
                        ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                            Button {
                                guard model.active != tab.id else { return }
                                withAnimation(snapSpring) {
                                    pillSlot = CGFloat(index)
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
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text(model.label(index)))
                        }
                    }
                    .padding(5)
                }
                .frame(width: geo.size.width, height: geo.size.height)
                .glassEffect(.regular.interactive(), in: .capsule)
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
                            stretch = min(0.26, stretch + abs(dx) / max(slotW, 1) * 0.55)
                        }
                        .onEnded { _ in
                            let targetIndex = min(max(Int(pillSlot.rounded()), 0), count - 1)
                            let target = model.tabs[targetIndex].id
                            let changed = target != model.active
                            dragging = false
                            stretch = 0
                            lastTranslation = 0
                            withAnimation(snapSpring) {
                                pillSlot = CGFloat(targetIndex)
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

@available(iOS 15.0, *)
struct LegacyGlassTabBar: View {
    @ObservedObject var model: LiquidTabBarModel
    @State private var pillSlot: CGFloat = 0
    @State private var dragging = false
    @State private var stretch: CGFloat = 0
    @State private var lastTranslation: CGFloat = 0

    private var snapSpring: Animation { .spring(response: 0.38, dampingFraction: 0.72) }

    var body: some View {
        GeometryReader { geo in
            let count = max(model.tabs.count, 1)
            let slotW = geo.size.width / CGFloat(count)
            let maxSlot = CGFloat(count - 1)
            let activeIndex = model.tabs.firstIndex(where: { $0.id == model.active }) ?? 0
            let clampedSlot = min(max(pillSlot, 0), maxSlot)
            let pillX = clampedSlot * slotW

            ZStack(alignment: .leading) {
                Capsule(style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(Color.white.opacity(0.45), lineWidth: 1)
                    )
                    .shadow(color: Color.black.opacity(0.16), radius: 14, x: 0, y: 8)

                Capsule(style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(Color.white.opacity(0.6), lineWidth: 1)
                    )
                    .frame(width: max(slotW - 10, 0), height: 48)
                    .shadow(color: Color.black.opacity(0.14), radius: 6, x: 0, y: 3)
                    .offset(x: pillX + 5)
                    .scaleEffect(
                        x: dragging ? 1 + stretch * 0.14 : 1,
                        y: dragging ? 1 - stretch * 0.08 : 1
                    )

                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        Button {
                            guard model.active != tab.id else { return }
                            withAnimation(snapSpring) {
                                pillSlot = CGFloat(index)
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
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
                .padding(5)
            }
            .frame(width: geo.size.width, height: geo.size.height)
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
                        stretch = min(0.26, stretch + abs(dx) / max(slotW, 1) * 0.55)
                    }
                    .onEnded { _ in
                        let targetIndex = min(max(Int(pillSlot.rounded()), 0), count - 1)
                        let target = model.tabs[targetIndex].id
                        let changed = target != model.active
                        dragging = false
                        stretch = 0
                        lastTranslation = 0
                        withAnimation(snapSpring) {
                            pillSlot = CGFloat(targetIndex)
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
 * 宿主控制器：只叠加一套原生液态玻璃底栏（替换网页底栏，不新增第二条）
 * ============================================================ */

@objc(MainViewController)
class MainViewController: CAPBridgeViewController {

    private var tabHost: UIHostingController<AnyView>?
    private var cancellables = Set<AnyCancellable>()

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        if #available(iOS 15.0, *) {
            LiquidTabBarModel.shared.enabled = true
        }
        bridge?.registerPluginInstance(LiquidTabBarPlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupNativeTabBar()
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

        // 紧贴 Home 指示条上方：高 58pt、左右 16pt、底部安全区上方 8pt（不再叠加额外 padding / Spacer）
        let tab = UIHostingController(rootView: tabRoot)
        tab.view.backgroundColor = .clear
        tab.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(tab)
        view.addSubview(tab.view)
        NSLayoutConstraint.activate([
            tab.view.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            tab.view.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            tab.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
            tab.view.heightAnchor.constraint(equalToConstant: 58)
        ])
        tab.didMove(toParent: self)
        tab.view.isHidden = true
        tabHost = tab

        model.$visible
            .receive(on: RunLoop.main)
            .sink { [weak self] visible in
                self?.tabHost?.view.isHidden = !visible
            }
            .store(in: &cancellables)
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
