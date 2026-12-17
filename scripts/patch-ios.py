#!/usr/bin/env python3
"""iOS 工程生成后的补丁脚本（CI 里在 cap add/sync 之后运行）：
把 native/ios/TabLens.metal 拷进 App 目录，并把 TabLens.metal 加进 Xcode 工程的
Sources 编译阶段 —— 这样 Xcode 会把它编进 default.metallib，
SwiftUI 里的 ShaderLibrary.tabLens(...) 才能找到这个透镜着色器。
幂等：重复运行不会重复插入。
"""
import os
import re
import shutil
import sys

root = sys.argv[1] if len(sys.argv) > 1 else 'ios'
base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
app_dir = os.path.join(root, 'App', 'App')
pbx = os.path.join(root, 'App', 'App.xcodeproj', 'project.pbxproj')

src = os.path.join(base, 'native', 'ios', 'TabLens.metal')
dst = os.path.join(app_dir, 'TabLens.metal')
if not os.path.exists(src):
    raise SystemExit('missing ' + src)
if not os.path.exists(pbx):
    raise SystemExit('missing ' + pbx)
shutil.copyfile(src, dst)
print('copied', dst)

s = open(pbx, encoding='utf-8').read()
if 'TabLens.metal' in s:
    print('TabLens.metal already referenced in project.pbxproj')
    sys.exit(0)

FILE_ID = 'A11E45E0C0FFEE0000000001'
BUILD_ID = 'A11E45E0C0FFEE0000000002'
if FILE_ID in s or BUILD_ID in s:
    raise SystemExit('object id collision in project.pbxproj')

# 1) PBXBuildFile
anchor = '/* End PBXBuildFile section */'
assert anchor in s
s = s.replace(
    anchor,
    '\t\t%s /* TabLens.metal in Sources */ = {isa = PBXBuildFile; fileRef = %s /* TabLens.metal */; };\n%s'
    % (BUILD_ID, FILE_ID, anchor),
    1,
)

# 2) PBXFileReference
anchor = '/* End PBXFileReference section */'
assert anchor in s
s = s.replace(
    anchor,
    '\t\t%s /* TabLens.metal */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.metal; path = TabLens.metal; sourceTree = "<group>"; };\n%s'
    % (FILE_ID, anchor),
    1,
)

# 3) App group 的 children：放在 AppDelegate.swift 引用之后
m = re.search(r'(\t\t\t\t[0-9A-F]{24} /\* AppDelegate\.swift \*/,\n)', s)
if not m:
    raise SystemExit('App group / AppDelegate.swift reference not found in project.pbxproj')
s = s[: m.end()] + '\t\t\t\t%s /* TabLens.metal */,\n' % FILE_ID + s[m.end():]

# 4) Sources 编译阶段：放在 AppDelegate.swift in Sources 之后
m = re.search(r'(\t\t\t\t[0-9A-F]{24} /\* AppDelegate\.swift in Sources \*/,\n)', s)
if not m:
    raise SystemExit('Sources build phase / AppDelegate.swift not found in project.pbxproj')
s = s[: m.end()] + '\t\t\t\t%s /* TabLens.metal in Sources */,\n' % BUILD_ID + s[m.end():]

open(pbx, 'w', encoding='utf-8').write(s)
print('TabLens.metal added to App target Sources')
