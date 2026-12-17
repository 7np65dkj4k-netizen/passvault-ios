#!/usr/bin/env python3
"""安卓工程生成后的补丁脚本（CI 里在 cap add/sync 之后运行）：
- 版本号写入 build.gradle
- 注入 release 签名配置
- 清单：加 USE_BIOMETRIC 权限、去掉 INTERNET 权限（应用完全无联网权限）
"""
import os
import re
import sys

root = sys.argv[1] if len(sys.argv) > 1 else 'android'
version_name = os.environ.get('ANDROID_VERSION_NAME', '2.1.11')
version_code = os.environ.get('ANDROID_VERSION_CODE', '22110')
store_pass = os.environ.get('ANDROID_KEYSTORE_PASSWORD') or 'PassVault2026Sign'
key_alias = os.environ.get('ANDROID_KEY_ALIAS') or 'passvault'
key_pass = os.environ.get('ANDROID_KEY_PASSWORD') or store_pass
keystore_rel = os.environ.get('ANDROID_KEYSTORE_PATH', '../../signing/release.keystore')

# ---------- build.gradle ----------
g = os.path.join(root, 'app', 'build.gradle')
s = open(g, encoding='utf-8').read()
s = re.sub(r'versionCode\s+\d+', 'versionCode ' + version_code, s, count=1)
s = re.sub(r'versionName\s+"[^"]+"', 'versionName "' + version_name + '"', s, count=1)
if 'signingConfigs' not in s:
    block = (
        '    signingConfigs {\n'
        '        release {\n'
        '            storeFile file("' + keystore_rel + '")\n'
        '            storePassword "' + store_pass + '"\n'
        '            keyAlias "' + key_alias + '"\n'
        '            keyPassword "' + key_pass + '"\n'
        '        }\n'
        '    }\n'
        '    buildTypes {\n'
        '        release {\n'
        '            signingConfig signingConfigs.release\n'
    )
    m = re.search(r'    buildTypes \{\r?\n        release \{\r?\n', s)
    if not m:
        raise SystemExit('buildTypes/release block not found in build.gradle')
    s = s[:m.start()] + block + s[m.end():]
open(g, 'w', encoding='utf-8').write(s)

# ---------- Kotlin + Jetpack Compose + AGSL 原生液态玻璃底栏 ----------
base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 1) 顶层 build.gradle 加 Kotlin 插件
bg = os.path.join(root, 'build.gradle')
if os.path.exists(bg):
    b = open(bg, encoding='utf-8').read()
    if 'org.jetbrains.kotlin:kotlin-gradle-plugin' not in b:
        b = b.replace(
            "classpath 'com.android.tools.build:gradle:8.2.1'",
            "classpath 'com.android.tools.build:gradle:8.2.1'\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.22'",
            1,
        )
        open(bg, 'w', encoding='utf-8').write(b)

# 2) app/build.gradle 启用 Kotlin / Compose 并加依赖
g2 = os.path.join(root, 'app', 'build.gradle')
s2 = open(g2, encoding='utf-8').read()
if "apply plugin: 'org.jetbrains.kotlin.android'" not in s2:
    s2 = s2.replace(
        "apply plugin: 'com.android.application'",
        "apply plugin: 'com.android.application'\napply plugin: 'org.jetbrains.kotlin.android'",
        1,
    )
if 'buildFeatures' not in s2:
    s2 = s2.replace(
        '    defaultConfig {',
        '    buildFeatures {\n        compose true\n    }\n    composeOptions {\n        kotlinCompilerExtensionVersion "1.5.8"\n    }\n    kotlinOptions {\n        jvmTarget = "17"\n    }\n    defaultConfig {',
        1,
    )
if 'androidx.compose:compose-bom' not in s2:
    deps = (
        "    implementation platform('androidx.compose:compose-bom:2024.02.02')\n"
        "    implementation 'androidx.compose.ui:ui'\n"
        "    implementation 'androidx.compose.foundation:foundation'\n"
        "    implementation 'androidx.compose.runtime:runtime'\n"
        "    implementation 'androidx.compose.material3:material3'\n"
        "    implementation 'androidx.compose.material:material-icons-core'\n"
        "    implementation 'androidx.activity:activity-compose:1.8.2'\n"
    )
    s2 = s2.replace(
        "    implementation project(':capacitor-cordova-android-plugins')",
        "    implementation project(':capacitor-cordova-android-plugins')\n" + deps,
        1,
    )
open(g2, 'w', encoding='utf-8').write(s2)

# 3) 拷贝原生 Kotlin 代码并改写 MainActivity 注册插件 + 叠加 Compose 玻璃底栏
src_kt = os.path.join(base_dir, 'native', 'android', 'LiquidGlass.kt')
dst_kt = os.path.join(root, 'app', 'src', 'main', 'java', 'com', 'passvault', 'app', 'LiquidGlass.kt')
if os.path.exists(src_kt):
    os.makedirs(os.path.dirname(dst_kt), exist_ok=True)
    open(dst_kt, 'w', encoding='utf-8').write(open(src_kt, encoding='utf-8').read())

main_act = os.path.join(root, 'app', 'src', 'main', 'java', 'com', 'passvault', 'app', 'MainActivity.java')
os.makedirs(os.path.dirname(main_act), exist_ok=True)
open(main_act, 'w', encoding='utf-8').write(
    "package com.passvault.app;\n\n"
    "import android.os.Bundle;\n"
    "import com.getcapacitor.BridgeActivity;\n\n"
    "public class MainActivity extends BridgeActivity {\n"
    "    @Override\n"
    "    public void onCreate(Bundle savedInstanceState) {\n"
    "        registerPlugin(LiquidGlassPlugin.class);\n"
    "        super.onCreate(savedInstanceState);\n"
    "        LiquidGlassOverlay.install(this);\n"
    "    }\n"
    "}\n"
)

# ---------- AndroidManifest.xml ----------
m = os.path.join(root, 'app', 'src', 'main', 'AndroidManifest.xml')
x = open(m, encoding='utf-8').read()
x = re.sub(r'\s*<uses-permission android:name="android\.permission\.INTERNET"\s*/>', '', x)
if 'USE_BIOMETRIC' not in x:
    x = x.replace('</manifest>', '    <uses-permission android:name="android.permission.USE_BIOMETRIC" />\n</manifest>')

open(m, 'w', encoding='utf-8').write(x)

print('patched build.gradle (version %s / %s) and AndroidManifest.xml' % (version_name, version_code))
