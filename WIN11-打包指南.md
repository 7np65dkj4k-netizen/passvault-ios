# PassVault iOS —— Win11 免费自签流程

不需要 Mac，也不需要 99 美元的开发者账号。

## 1. 推到 GitHub，让 Actions 云端编译

```bash
# 在 D:\PassVault-iOS 里（仓库已 git init 并提交）
# 先在 github.com 新建一个空仓库（建议 Private，免费额度每月约 200 分钟 macOS）
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

推送后打开仓库的 **Actions** 页，等 `Build unsigned iOS IPA` 跑完（约 5–10 分钟）。

## 2. 下载未签名 IPA

在 Actions 这次运行页面的 **Artifacts** 里下载 `PassVault-unsigned-ipa.zip`，解压得到 `PassVault-unsigned.ipa`。

## 3. 在 Win11 上签名安装（Sideloadly）

1. 安装 [Sideloadly](https://sideloadly.io/)；按提示安装 Apple 官网版 **iTunes**（只要驱动组件，不要 Microsoft Store 版）。
2. 用 USB 连接 iPhone，手机上点「信任此电脑」。
3. 打开 Sideloadly：IPA 选 `PassVault-unsigned.ipa`，Apple ID 填你的账号（**建议注册一个备用 Apple ID 专门用来签名**，不绑 iCloud 和支付），点 **Start**。
4. 首次会要求输入双重认证验证码。
5. 手机上打开 **设置 → 隐私与安全性 → 开发者模式**，开启后重启；再到 **设置 → 通用 → VPN 与设备管理** 信任你的开发者证书。

## 4. 7 天续签

免费 Apple ID 签名的 App **7 天后失效**（点开闪退/无反应）。重新用 Sideloadly 装一次同一个 IPA 即可，**同一 Bundle ID 覆盖安装，手机里的数据会保留**。

不想每周插线：可以改用 **AltStore**（Win11 上装 Apple 官网版 iTunes + iCloud，同一 Wi-Fi 下自动续签）。

## 5. 注意

- 免费账号同时最多 **3 个** 自签 App。
- 手机上的保险库存在 App 沙盒内（Preferences），本体是 AES-GCM 密文，但**删除 App 会一起删掉**——记得在 App 里定期导出加密备份到「文件」。
- 出门超过 7 天又没法连电脑续签时，手机端会暂时打不开；桌面版才是你的主库。
