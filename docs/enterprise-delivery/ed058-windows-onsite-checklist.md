# ED-058 Windows 现场执行清单（NSIS 全新安装 / 覆盖升级 / 卸载）

> 状态：**离线配置核对已完成，离线 NSIS 构建 blocked，现场三段恒 blocked**，待后续 Windows 现场窗口执行。
> 本清单不产生任何安装/升级/卸载结论；现场完成后按 ED-058 计划 §6 逐 AC 判分。
> 计划：`07-integration` 树 `.cursor/plans/2026-12-15-ed-058-windows-install.plan.md`；合成样本判据为该计划 §4。

## 0. 离线段结论（本机已核，非现场证据）

- 配置验证脚本：`scripts/verify-ed058-windows-packaging.py`（stdlib-only，只读文本断言）
  - 复跑：`python3.12 scripts/verify-ed058-windows-packaging.py --repo-root .` → 退出 0，22/22 检查通过（`config_status=passed`），`build_feasible=false`，`overall_status=blocked`（现场待执行）。
  - 单测：`python3.12 -m pytest tests/test_ed058_windows_packaging.py -q -o addopts=` → 15 passed。
- 已确认的打包事实（配置/代码面，`desktop/electron-builder.yml` 的 `win:` 段与 `desktop/electron-builder.signing.yml` 的 `win:` 段）：
  - 产物名：`artifactName: ${productName}-${version}-win-x64.${ext}`。`desktop/package.json` 的 `productName` 为 `Near`、`version` 为 `0.6.5`，故安装包文件名形态为 `Near-<version>-win-x64.exe`。CI 上传路径为 `desktop/release/Near-*-win-x64.exe`。
  - 目标：`win.target` 为 `nsis`。两份配置都没有顶层 `nsis:` 段。
  - 安装模式键：下列 electron-builder `NsisOptions` 键在两份配置中都没有赋值：`oneClick`、`perMachine`、`selectPerMachineByDefault`、`allowElevation`、`allowToChangeInstallationDirectory`、`deleteAppDataOnUninstall`。校验只报告配置里写出来的键，不把构建器默认值写成已验证事实。现场须记录实际安装模式（一键/向导、每机器/每用户、能否改目录、卸载是否删除用户数据）。
  - 后端：两份配置的 `win.extraResources` 都把 `bundled-backend/win-amd64` 映射为 `backend`。默认配置另外把 `bundled-sidecar/win-amd64` 映射为 `sidecar`；签名配置的 `win` 段没有这条 sidecar 映射。
  - Windows 打包脚本 `packaging/build_windows_installer.ps1` 调用 `npx electron-builder --win --x64 --publish never`，设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`，不切换 `electron-builder.signing.yml`。因此 Windows 包走默认 yml。脚本把 `agx-server.exe`、`_internal\` 和 `agx-wechat-sidecar.exe` 放进 `desktop/bundled-backend/win-amd64`（微信 sidecar 落在 backend 目录，CI 在 `resources/backend/agx-wechat-sidecar.exe` 处核对）。
  - `afterPack`（`desktop/scripts/after-pack.js`）调用 `verify-bundled-backend.js`：win32 要求 `resources/backend/agx-server.exe` 与 `_internal/`。
  - 自动安装：`desktop/package.json` 的 dependencies/devDependencies 无 `electron-updater`；两份 builder 配置无 `publish:`、无 `autoUpdater`。`desktop/src/update/version-check.ts` 的口径是「请手动下载并安装，不会自动替换当前版本」。覆盖升级的操作定义 = 不先卸载、直接运行新版 NSIS 覆盖；该操作不回填 ED-060。
- 离线构建证据：**blocked**（未尝试打包）。探查缺口：
  - 本机是 darwin，不是 win32；脚本依赖 Windows 上的 `vswhere.exe` 与 `cl.exe`（MSVC）。
  - `pwsh` 不在 PATH（`build_windows_installer.ps1` 未做语法解析；`node --check` 对 `after-pack.js` 与 `verify-bundled-backend.js` 通过，不构成构建证据）。
  - `desktop/node_modules` 不存在（脚本第 4 步会 `npm ci`）。
  - `desktop/bundled-backend/win-amd64` 不存在（无 `agx-server.exe` / `_internal`；afterPack 会拒绝这种包）。
  - `desktop/bundled-sidecar/win-amd64` 只有 `.gitkeep`，没有 sidecar 载荷。
  - `packaging/dist/win-amd64/agx-server/agx-server.exe` 不存在（`SKIP_BACKEND=1` 不可用）。
  - 无 Windows 打包 venv `packaging/.venv-packaging/Scripts/python.exe`（脚本会联网 `pip install pyinstaller` 与项目 `[desktop-runtime]`）。
  - 脚本还会 `go build` 微信 sidecar（可能拉模块）。本机有 `node` 与 `go`，不足以在本机打出 NSIS。

## 1. 现场前置

| 项 | 要求 | 证据 |
| --- | --- | --- |
| 环境 | 干净隔离的 Windows 10/11（真机或一次性 VM） | `environment.json`：系统版本、隔离环境标识（脱敏引用） |
| 安装包 | 旧版 + 新版两份 NSIS，文件名形态 `Near-<ver>-win-x64.exe` | 两包 `version` + `Get-FileHash -Algorithm SHA256` 全文 |
| 安装模式 | 按安装器实际界面记录，不套用未写入配置的默认值 | 一键或向导、每机器或每用户、安装目录是否可选、快捷方式与开始菜单 |
| 签名观察 | 安装前记录发行包是否签名、有无 SmartScreen 提示 | 签名状态与提示原文；未签名本身不否决，拦截导致装不上才使安装段失败 |
| 证据目录 | 证据先转移再清理 | `.rdflow/local/enterprise-delivery/ED-058/<commit>/` |

```mermaid
flowchart TD
    A["环境与两包对账<br/>environment.json + SHA-256 + 签名观察"] --> B["全新安装旧版 NSIS<br/>记录安装模式、目录、快捷方式"]
    B --> C["启动验证<br/>主窗口 + 内嵌后端可用"]
    C --> D["建合成样本<br/>sample-manifest.json（此时才创建）"]
    D --> E["直接覆盖<br/>不先卸载，运行新版安装包"]
    E --> F["产品回读逐样本比对<br/>摘要 SHA-256 + 白名单类型与值"]
    F --> G["系统卸载<br/>程序入口移除 + 用户数据去向"]
    G --> H["C-01 三段结论<br/>+ 签名风险分项分开记录"]
```

## 2. 现场步骤（样本时序不可前移）

### 2.1 全新安装（旧版）— FR-1 / AC-1.1

1. 在干净隔离环境运行旧版 `Near-<oldver>-win-x64.exe`，全程记录安装器退出码、安装器日志、实际安装模式、安装目录、桌面快捷方式与开始菜单项。
2. 启动应用，核对主窗口出现、内嵌后端可用（应用内状态可见即留存状态文本或截图）。
3. 预期证据：`Get-FileHash .\Near-<ver>-win-x64.exe -Algorithm SHA256` 与记录一致、安装器退出码与日志、目录与快捷方式清单、启动后应用状态。构建成功不能代替本段。**此时不创建样本。**

### 2.2 建合成样本（旧版已装并验证后）— 数据判据（ED-058 §4）

1. 在应用内创建合成样本会话：自签 `sampleId`（如 `syn-001` 起，升级前后不变），按创建顺序写入合成正文消息（角色 user/assistant 序列，正文由执行人当场给定，全程合成文本，禁止任何真实资料或凭据）。
2. 在设置面显式设定白名单键：仅非敏感、非默认的显式设定键（如界面密度/主题类键），逐键记录实际类型（string/number/boolean）与实际值；严禁密钥/令牌/凭据类键。
3. 产出 `sample-manifest.json`：`sampleId`、按序角色列、逐样本规范化 SHA-256、白名单键名/实际类型/实际值。规范化口径定死：按序 `角色\t正文` 行以 UTF-8 拼接、每行去行尾空白、行间 `\n` 连接、末尾无额外空行，求完整 SHA-256。复算示例（执行机本地运行，只作用于合成文本）：

```bash
python3 - <<'PY'
import hashlib
# rows: [(role, synthetic_body), ...] in creation order
lines = [f"{role}\t{body.rstrip()}" for role, body in rows]
digest = hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()
print(digest)
PY
```

### 2.3 直接覆盖与产品回读 — FR-2 / AC-2.1

1. **不先卸载**：在同一台机器上直接运行新版 NSIS。先卸载再装新版的路径不得记为覆盖升级通过。同版本重装单独记录，不冒充升级。
2. 启动新版，确认版本已切换，留存应用内版本或只读版本信息。
3. 产品回读：按 `sampleId` 经应用内历史/会话读面逐样本读回，复算规范化摘要、复读白名单键实际类型与值；与 `sample-manifest.json` 逐样本全等才算保留。应用自动新建的空会话（无 `sampleId`）按过滤排除并留过滤记录，不影响结论。条目计数增减、键名存在性单独出现不构成保留证据。
4. 预期证据：逐样本比对表（一致/缺失/不一致 + 样本级原因）；任一样本读不到、摘要不一致或白名单类型/值变化 → 覆盖段 failed 并逐条列明。失败回滚仅在环境允许安全复现时记录，否则记 `blocked:rollback-not-reproduced`。

### 2.4 卸载与用户数据去向 — FR-3 / AC-3.1

1. 经系统卸载入口（控制面板或设置）卸载，记录当时安装模式下的实际选项。
2. 逐项核查并写入 `uninstall-checklist.txt`：程序目录在/不在、桌面快捷方式在/不在、开始菜单项在/不在、`~/.agenticx` 样本数据在/不在。文件系统直读只作去向观察，不冒充产品回读。
3. `deleteAppDataOnUninstall` 未在打包配置中赋值，因此数据去向以实装为准：保留、清除，或安装器提供了可选清理。无可选清理时记观察结论并写明判分依据，不自动判 fail 或 pass。

### 2.5 收尾与分账 — NFR-1 / NFR-2

1. 安装、覆盖升级、卸载三段结论与签名风险分项分开写入 C-01（`ED-058/<commit>/result.json`）。结果单含 `build_ref`（ED-057 产物溯源）与 `update_channel`（ED-060，本项恒记 `not-covered`）。`environment.json` 只存脱敏引用与 `sample_ref`（C-03）。
2. 签名分项只记录发行包是否签名、SmartScreen 提示有无、提示对安装成功的影响。未签名本身不否决；系统拦截导致装不上时，安装段记 failed 并写明原因码。
3. 三段证据类必须为 `onsite-execution`。出现 `static-check` 或仅计数/键名证据计入通过时，该分项降为 blocked 并留痕。手工覆盖成功不得把 ED-060 记为 passed。
4. 证据转移留存后按环境规程回滚 VM 快照或清理真机（卸载本程序、移除合成样本）。清理范围不含任何真实用户数据。

## 3. 判定口径

- 现场前（含本离线段）ED-058 结论恒 `blocked`：
  `sh -c 'echo "blocked:pending-activation windows-env-missing signing-unobserved" >&2; exit 2'`
- 现场窗口后须先回填三段执行记录路径与 C-01/C-03 记录位置，再将判定命令替换为「目标机三段记录齐全、包哈希对账与逐样本比对通过」的复核命令。任一段 blocked 或 failed，整项不得 passed。
- 构建段复用 ED-057 证据链（安装包来源与 SHA-256 对账）。构建失败转 ED-057，不在本项修改 `build_windows_installer.ps1` 或 `electron-builder.yml`。现场发现打包缺陷只记分项 blocked 与缺陷说明，另立修复计划。

## 4. 本离线段未执行的命令（明示边界）

未在本机执行安装、卸载、`sudo`、`npm ci`、下载，也未运行 `packaging/build_windows_installer.ps1` 或 `electron-builder --win`。离线 NSIS 构建因第 0 节所列缺口 blocked。现场窗口如需现打安装包，须在 Windows 构建机备齐 MSVC、`pwsh`、`node_modules`、暂存后端与打包 venv（或直接复用 ED-057/CI 产物并对账 SHA-256）。
