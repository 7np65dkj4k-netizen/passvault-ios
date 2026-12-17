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
 * iOS 26+：SwiftUI GlassEffectContainer + .glassEffect(.regular.interactive(), in: .capsule)
 *          选中项 = 独立凸起的蓝色液态玻璃胶囊球
 *          （.glassEffect(.regular.tint(.systemBlue).interactive(), in: .capsule)
 *            + glassEffectID(_:in:) + matchedGeometryEffect）
 *          切换动画 Spring(duration: 0.38, bounce: 0.28) + sensoryFeedback(.selection)
 * iOS 15–25：.ultraThinMaterial 胶囊 + 高光描边回退
 * iOS 13–14：不启用原生底栏，继续显示网页底栏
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
        call.resolve(["native": LiquidTabBarModel.shared.enabled, "ios26": ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 26])
    }
}

@available(iOS 26.0, *)
struct LiquidGlassTabBar_iOS26: View {
    @ObservedObject var model: LiquidTabBarModel
    @Namespace private var glassNS
    @Namespace private var pillNS

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            ZStack {
                // 选中项：独立凸起的蓝色液态玻璃胶囊球（官方 tint + glassEffectID + matchedGeometryEffect）
                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        Color.clear
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .overlay {
                                if model.active == tab.id {
                                    Capsule(style: .continuous)
                                        .fill(Color.clear)
                                        .glassEffect(
                                            .regular.tint(Color(uiColor: .systemBlue)).interactive(),
                                            in: .capsule
                                        )
                                        .glassEffectID("selected-pill", in: glassNS)
                                        .matchedGeometryEffect(id: "selected-pill", in: pillNS)
                                }
                            }
                    }
                }
                .padding(5)

                // 图标 + 文案
                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        Button {
                            guard model.active != tab.id else { return }
                            withAnimation(.spring(duration: 0.38, bounce: 0.28)) {
                                model.active = tab.id
                            }
                            model.onSelect?(tab.id)
                        } label: {
                            VStack(spacing: 2) {
                                Image(systemName: tab.icon)
                                    .font(.system(size: 20, weight: model.active == tab.id ? .bold : .medium))
                                    .symbolEffect(.bounce, value: model.active == tab.id)
                                Text(model.label(index))
                                    .font(.system(size: 10.5, weight: model.active == tab.id ? .bold : .semibold))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(model.active == tab.id ? Color.white : Color.primary.opacity(0.66))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
                .padding(5)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.spring(duration: 0.38, bounce: 0.28), value: model.active)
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
    @Namespace private var ns

    var body: some View {
        ZStack {
            Capsule(style: .continuous)
                .fill(.ultraThinMaterial)
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(Color.white.opacity(0.45), lineWidth: 1)
                )
                .shadow(color: Color.black.opacity(0.16), radius: 14, x: 0, y: 8)

            HStack(spacing: 0) {
                ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                    ZStack {
                        if model.active == tab.id {
                            Capsule(style: .continuous)
                                .fill(Color(uiColor: .systemBlue).opacity(0.82))
                                .matchedGeometryEffect(id: "legacy-pill", in: ns)
                                .shadow(color: Color.black.opacity(0.14), radius: 6, x: 0, y: 3)
                        }
                        Button {
                            guard model.active != tab.id else { return }
                            withAnimation(.spring(response: 0.38, dampingFraction: 0.72)) {
                                model.active = tab.id
                            }
                            model.onSelect?(tab.id)
                        } label: {
                            VStack(spacing: 2) {
                                Image(systemName: tab.icon)
                                    .font(.system(size: 20, weight: model.active == tab.id ? .bold : .medium))
                                Text(model.label(index))
                                    .font(.system(size: 10.5, weight: model.active == tab.id ? .bold : .semibold))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(model.active == tab.id ? Color.white : Color.primary.opacity(0.66))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
            }
            .padding(5)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.spring(response: 0.38, dampingFraction: 0.72), value: model.active)
        .opacity(model.visible ? 1 : 0)
        .scaleEffect(model.visible ? 1 : 0.92, anchor: .bottom)
        .offset(y: model.visible ? 0 : 14)
        .allowsHitTesting(model.visible)
        .accessibilityHidden(!model.visible)
    }
}

@objc(MainViewController)
class MainViewController: CAPBridgeViewController {

    private var tabHost: UIHostingController<AnyView>?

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
        let root: AnyView
        if #available(iOS 26.0, *) {
            root = AnyView(LiquidGlassTabBar_iOS26(model: LiquidTabBarModel.shared))
        } else if #available(iOS 15.0, *) {
            root = AnyView(LegacyGlassTabBar(model: LiquidTabBarModel.shared))
        } else {
            return
        }
        let host = UIHostingController(rootView: root)
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(host)
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            host.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
            host.view.heightAnchor.constraint(equalToConstant: 66)
        ])
        host.didMove(toParent: self)
        host.view.isHidden = true
        tabHost = host
        LiquidTabBarModel.shared.onVisibilityChanged = { [weak self] visible in
            self?.tabHost?.view.isHidden = !visible
        }
    }
}
