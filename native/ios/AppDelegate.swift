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
 * PassVault 原生液态玻璃界面（iOS 26 官方 Liquid Glass）
 *
 * 一、Apple Music 同款悬浮液态玻璃 TabBar
 *   4 个 Tab：首页 house.fill / 广播 dot.radiowaves.left.and.right /
 *             资料库 music.note.list / 搜索 magnifyingglass
 *   外层悬浮全宽大胶囊：高 68pt、左右 16pt、底部安全区上方 8pt
 *   选中项：独立凸起透明无色液态玻璃胶囊球（宽 1/4、高 56pt）
 *   GlassEffectContainer + .glassEffect(.regular.interactive(), in: .capsule)
 *   + glassEffectID + matchedGeometryEffect
 *   + Spring(duration: 0.38, bounce: 0.28) + sensoryFeedback(.selection)
 *
 * 二、Safari 同款底部悬浮液态玻璃工具栏（三胶囊）
 *   左胶囊：chevron.left / chevron.right
 *   中胶囊：line.3.horizontal + 居中 github.com + xmark（可聚焦弹出键盘，玻璃材质保持）
 *   右圆形胶囊：square.on.square
 *   全部 .glassEffect(.regular.interactive(), in: .capsule / .circle)，间距 8pt
 *
 * 三、旧系统：iOS 15–25 用 .ultraThinMaterial 胶囊回退；iOS 13–14 用网页底栏
 * ============================================================ */

final class LiquidTabBarModel: ObservableObject {
    static let shared = LiquidTabBarModel()

    @Published var visible: Bool = false
    @Published var active: String = "home"
    @Published var labels: [String] = ["首页", "广播", "资料库", "搜索"]

    var enabled: Bool = false
    var onSelect: ((String) -> Void)?
    var onVisibilityChanged: ((Bool) -> Void)?
    var onSearchQuery: ((String) -> Void)?

    struct TabItem: Identifiable {
        let id: String
        let icon: String
    }

    // Apple Music 同款四个 Tab
    let tabs: [TabItem] = [
        TabItem(id: "home", icon: "house.fill"),
        TabItem(id: "radio", icon: "dot.radiowaves.left.and.right"),
        TabItem(id: "library", icon: "music.note.list"),
        TabItem(id: "search", icon: "magnifyingglass")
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
        let active = call.getString("active") ?? "home"
        let labels = call.getArray("labels", String.self) ?? []
        DispatchQueue.main.async {
            let model = LiquidTabBarModel.shared
            if labels.count == 4 { model.labels = labels }
            if model.active != active { model.active = active }
            model.onSelect = { [weak self] tab in
                self?.notifyListeners("tabSelected", data: ["tab": tab])
            }
            model.onSearchQuery = { [weak self] query in
                self?.notifyListeners("searchQuery", data: ["query": query])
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
 * 一、Apple Music 同款悬浮液态玻璃 TabBar
 * ============================================================ */

@available(iOS 26.0, *)
struct LiquidGlassTabBar_iOS26: View {
    @ObservedObject var model: LiquidTabBarModel
    @Namespace private var glassNS
    @Namespace private var pillNS

    var body: some View {
        GlassEffectContainer(spacing: 8) {
            ZStack {
                // 选中项：独立凸起的蓝色液态玻璃胶囊球（宽 1/4、高 56pt）
                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { _, tab in
                        Color.clear
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .overlay {
                                if model.active == tab.id {
                                    Capsule(style: .continuous)
                                        .fill(Color.clear)
                                        .glassEffect(
                                            .regular.interactive(),
                                            in: .capsule
                                        )
                                        .glassEffectID("selected-pill", in: glassNS)
                                        .matchedGeometryEffect(id: "selected-pill", in: pillNS)
                                }
                            }
                    }
                }
                .padding(6)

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
                            .foregroundStyle(model.active == tab.id ? Color.primary : Color.primary.opacity(0.58))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
                .padding(6)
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

            ZStack {
                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { _, tab in
                        ZStack {
                            if model.active == tab.id {
                                Capsule(style: .continuous)
                                    .fill(.ultraThinMaterial)
                                    .overlay(
                                        Capsule(style: .continuous)
                                            .strokeBorder(Color.white.opacity(0.6), lineWidth: 1)
                                    )
                                    .matchedGeometryEffect(id: "legacy-pill", in: ns)
                                    .shadow(color: Color.black.opacity(0.14), radius: 6, x: 0, y: 3)
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
                .padding(6)

                HStack(spacing: 0) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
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
                            .foregroundStyle(model.active == tab.id ? Color.primary : Color.primary.opacity(0.58))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(model.label(index)))
                    }
                }
                .padding(6)
            }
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

/* ============================================================
 * 二、Safari 同款底部悬浮液态玻璃工具栏（三胶囊）
 * ============================================================ */

@available(iOS 26.0, *)
struct SafariGlassToolbar_iOS26: View {
    @ObservedObject var model: LiquidTabBarModel
    @State private var address: String = "github.com"
    @FocusState private var addressFocused: Bool

    var body: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                // 左胶囊：后退 / 前进
                HStack(spacing: 0) {
                    Button {
                        address = "github.com"
                        model.onSearchQuery?("")
                        model.onSelect?("home")
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 16, weight: .semibold))
                            .frame(width: 40, height: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    Button {
                        // 前进（PassVault 无浏览历史，保留占位）
                    } label: {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 16, weight: .semibold))
                            .frame(width: 40, height: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                .foregroundStyle(Color.primary.opacity(0.82))
                .glassEffect(.regular.interactive(), in: .capsule)

                // 中胶囊：菜单 + 居中 github.com + 清除（可聚焦弹出键盘，玻璃材质保持）
                HStack(spacing: 8) {
                    Button {
                        // 菜单占位
                    } label: {
                        Image(systemName: "line.3.horizontal")
                            .font(.system(size: 16, weight: .semibold))
                            .frame(width: 28, height: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    TextField("github.com", text: $address)
                        .font(.system(size: 15, weight: .medium))
                        .multilineTextAlignment(.center)
                        .textFieldStyle(.plain)
                        .focused($addressFocused)
                        .submitLabel(.search)
                        .onChange(of: address) { _, newValue in
                            if newValue == "github.com" {
                                model.onSearchQuery?("")
                            } else {
                                model.onSearchQuery?(newValue)
                            }
                        }

                    Button {
                        address = ""
                        model.onSearchQuery?("")
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .bold))
                            .frame(width: 28, height: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .opacity(address.isEmpty ? 0.35 : 1)
                }
                .foregroundStyle(Color.primary.opacity(0.82))
                .padding(.horizontal, 10)
                .frame(height: 52)
                .frame(maxWidth: .infinity)
                .glassEffect(.regular.interactive(), in: .capsule)

                // 右圆形胶囊：标签页
                Button {
                    addressFocused = false
                } label: {
                    Image(systemName: "square.on.square")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 52, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.primary.opacity(0.82))
                .glassEffect(.regular.interactive(), in: .circle)
            }
        }
        .frame(height: 52)
    }
}

@available(iOS 15.0, *)
struct SafariGlassToolbar_Legacy: View {
    @ObservedObject var model: LiquidTabBarModel
    @State private var address: String = "github.com"
    @FocusState private var addressFocused: Bool

    private var capsuleBg: some View {
        Capsule(style: .continuous)
            .fill(.ultraThinMaterial)
            .overlay(Capsule(style: .continuous).strokeBorder(Color.white.opacity(0.45), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.14), radius: 10, x: 0, y: 6)
    }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 0) {
                Button {
                    address = "github.com"
                    model.onSearchQuery?("")
                    model.onSelect?("home")
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 40, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Button {} label: {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 40, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .foregroundStyle(Color.primary.opacity(0.82))
            .background(capsuleBg)

            HStack(spacing: 8) {
                Button {} label: {
                    Image(systemName: "line.3.horizontal")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 28, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                TextField("github.com", text: $address)
                    .font(.system(size: 15, weight: .medium))
                    .multilineTextAlignment(.center)
                    .textFieldStyle(.plain)
                    .focused($addressFocused)
                    .submitLabel(.search)
                    .onChange(of: address) { newValue in
                        if newValue == "github.com" {
                            model.onSearchQuery?("")
                        } else {
                            model.onSearchQuery?(newValue)
                        }
                    }

                Button {
                    address = ""
                    model.onSearchQuery?("")
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .frame(width: 28, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(address.isEmpty ? 0.35 : 1)
            }
            .foregroundStyle(Color.primary.opacity(0.82))
            .padding(.horizontal, 10)
            .frame(height: 52)
            .frame(maxWidth: .infinity)
            .background(capsuleBg)

            Button {
                addressFocused = false
            } label: {
                Image(systemName: "square.on.square")
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 52, height: 52)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.primary.opacity(0.82))
            .background(
                Circle()
                    .fill(.ultraThinMaterial)
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.45), lineWidth: 1))
                    .shadow(color: Color.black.opacity(0.14), radius: 10, x: 0, y: 6)
            )
        }
        .frame(height: 52)
    }
}

/* ============================================================
 * 三、宿主控制器：把原生液态玻璃底栏 / Safari 工具栏叠在 WebView 上
 * ============================================================ */

@objc(MainViewController)
class MainViewController: CAPBridgeViewController {

    private var tabHost: UIHostingController<AnyView>?
    private var safariHost: UIHostingController<AnyView>?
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
        setupNativeChrome()
    }

    private func setupNativeChrome() {
        guard LiquidTabBarModel.shared.enabled, tabHost == nil else { return }
        let model = LiquidTabBarModel.shared

        let tabRoot: AnyView
        let safariRoot: AnyView
        if #available(iOS 26.0, *) {
            tabRoot = AnyView(LiquidGlassTabBar_iOS26(model: model))
            safariRoot = AnyView(SafariGlassToolbar_iOS26(model: model))
        } else if #available(iOS 15.0, *) {
            tabRoot = AnyView(LegacyGlassTabBar(model: model))
            safariRoot = AnyView(SafariGlassToolbar_Legacy(model: model))
        } else {
            return
        }

        // TabBar：高 68pt、左右 16pt、底部安全区上方 8pt
        let tab = UIHostingController(rootView: tabRoot)
        tab.view.backgroundColor = .clear
        tab.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(tab)
        view.addSubview(tab.view)
        NSLayoutConstraint.activate([
            tab.view.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            tab.view.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            tab.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
            tab.view.heightAnchor.constraint(equalToConstant: 68)
        ])
        tab.didMove(toParent: self)
        tab.view.isHidden = true
        tabHost = tab

        // Safari 三胶囊工具栏：在 TabBar 上方 8pt，高 52pt
        let safari = UIHostingController(rootView: safariRoot)
        safari.view.backgroundColor = .clear
        safari.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(safari)
        view.addSubview(safari.view)
        NSLayoutConstraint.activate([
            safari.view.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            safari.view.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            safari.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -(8 + 68 + 8)),
            safari.view.heightAnchor.constraint(equalToConstant: 52)
        ])
        safari.didMove(toParent: self)
        safari.view.isHidden = true
        safariHost = safari

        model.$visible
            .combineLatest(model.$active)
            .receive(on: RunLoop.main)
            .sink { [weak self] pair in
                self?.updateChromeVisibility(visible: pair.0, active: pair.1)
            }
            .store(in: &cancellables)
    }

    private func updateChromeVisibility(visible: Bool, active: String) {
        tabHost?.view.isHidden = !visible
        safariHost?.view.isHidden = !(visible && active == "search")
    }
}

/* ============================================================
 * Preview：Apple Music TabBar + Safari 工具栏（含旧系统 fallback）
 * ============================================================ */

struct LiquidGlassChrome_Previews: PreviewProvider {
    static var previews: some View {
        let model = LiquidTabBarModel()
        model.visible = true
        model.active = "radio"
        return ZStack {
            LinearGradient(colors: [Color.black, Color.white], startPoint: .top, endPoint: .bottom)
            VStack(spacing: 8) {
                if #available(iOS 26.0, *) {
                    SafariGlassToolbar_iOS26(model: model)
                    LiquidGlassTabBar_iOS26(model: model)
                } else if #available(iOS 15.0, *) {
                    SafariGlassToolbar_Legacy(model: model)
                    LegacyGlassTabBar(model: model)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
        }
        .frame(width: 390, height: 220)
    }
}
