# PassVault iOS —— Mac 端编译指南

你在 Windows 上已经把 **Capacitor 工程骨架 + 液态玻璃界面 + 加密数据层（bridge.js）** 全部搭好并验证通过。
现在到 Mac 上只剩「生成 iOS 工程 → 签名 → 装进 iPhone」这几步。

---

## 0. 需要准备

| 项 | 要求 |
|---|---|
| Mac | Apple Silicon（M 系列）或 Intel 均可 |
| macOS | 12+ 建议 13/14 |
| Xcode | 15+（App Store 免费装） |
| 苹果开发者账号 | **99 美元/年**（装真机或上架必需；模拟器不需要） |
| iPhone | iOS 15+ |
| Node.js | 18+（建议 20/22） |

---

## 1. 把工程拷到 Mac

把 `D:\PassVault-iOS` 整个文件夹拷到 Mac（U 盘 / 网盘 / git 都行）。
Mac 上打开终端，进入该目录：

```bash
cd ~/PassVault-iOS
npm install        # 装依赖（Capacitor 已在 package.json）
```

> 如果你的 Mac 上没有现成的 Xcode 命令行工具，先跑 `xcode-select --install`。

---

## 2. 首次生成 iOS 工程

**只需要第一次**做这一步。确认 `ios/` 目录还不存在，然后：

```bash
npx cap add ios
```

这会生成 `ios/App/` 的 Xcode 工程（`.xcodeproj`）。

---

## 3. 同步前端代码

以后每次改了 `www/` 里的界面代码，都跑一次：

```bash
npx cap sync
```

把 `www/`（液态玻璃界面 + bridge.js）同步进 iOS 工程。

---

## 4. 打开 Xcode

```bash
npx cap open ios
```

Xcode 会打开 `ios/App/App.xcodeproj`。

---

## 5. 配置签名（真机 / 上架）

在 Xcode 里：

1. 左侧点 `App` 工程 → `Signing & Capabilities`
2. **Team**：选你的苹果开发者账号
3. **Bundle Identifier**：默认 `com.passvault.app`，可改成你自己的
4. 若报「No profiles」，点 **Automatically manage signing**（默认开）让它自动生成

> 模拟器不需要签名；**真机必须有开发者账号 + 签名**。

---

## 6. 运行

- **真机**：iPhone 用数据线连 Mac → Xcode 顶部选你的 iPhone → 点 ▶ Run
- **模拟器**：Xcode 顶部选任意 iPhone 模拟器 → ▶ Run

首次真机运行，iPhone 会提示「未受信任的开发者」→ 到 iPhone「设置 → 通用 → VPN与设备管理 → 信任」。

---

## 7. 上架 App Store（可选）

菜单 **Product → Archive** → Distribute App → App Store Connect（需 App Store Connect 账号 + 截图等素材）。

---

## 8. 已知待办 / 限制（后续打磨）

- **移动端布局**：当前是桌面三栏的紧凑版；iPhone 竖屏的「单栏 + 详情覆盖」交互，建议在真机上按实际手感做（`www/style.css` 的 `@media (max-width: 640px)` 已处理抽屉，主界面三栏待优化）。
- **Wallpaper Engine**：iPhone 无此概念，已去掉；壁纸改为「从相册选图」（相册选图入口在设置 → 壁纸）。
- **云同步**：iPhone 与 Windows 版数据互通需要额外后端（当前是各自本地加密库）。
- **自动锁**：桥里已实现计时器；剪贴板 iOS 无法定时清空（会提示「已复制」）。
- **Face ID**：尚未接入，后续可在 `bridge.js` 加（需 `@capacitor/local-auth` 插件）。

---

## 常见问题

- **`npx cap add ios` 报错**：确认 `@capacitor/ios` 已装（`npm install @capacitor/ios`），且没重复执行。
- **改完 www 没生效**：跑 `npx cap sync` 再重开 Xcode。
- **真机安装报签名错**：回第 5 步核对 Team / Bundle ID，Xcode 会自签。
- **界面空白**：检查 `www/index.html` 的 CSP 是否允许 `blob:`（相册图片用）；本工程已配好。
