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
version_name = os.environ.get('ANDROID_VERSION_NAME', '2.1.0')
version_code = os.environ.get('ANDROID_VERSION_CODE', '21000')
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

# ---------- AndroidManifest.xml ----------
m = os.path.join(root, 'app', 'src', 'main', 'AndroidManifest.xml')
x = open(m, encoding='utf-8').read()
x = re.sub(r'\s*<uses-permission android:name="android\.permission\.INTERNET"\s*/>', '', x)
if 'USE_BIOMETRIC' not in x:
    x = x.replace('</manifest>', '    <uses-permission android:name="android.permission.USE_BIOMETRIC" />\n</manifest>')
open(m, 'w', encoding='utf-8').write(x)

print('patched build.gradle (version %s / %s) and AndroidManifest.xml' % (version_name, version_code))
