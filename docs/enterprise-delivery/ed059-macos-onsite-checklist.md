# ED-059 macOS 现场执行清单（arm64 / x64 分腿取证）

> 状态：**离线段已完成，现场三段恒 blocked**，待协调人督导的现场窗口执行。
> 本清单不产生任何安装/升级/卸载结论；现场完成后按 ED-059 计划 §6 逐 AC 判分。
> 计划：`.cursor/plans/2026-12-15-ed-059-macos-install.plan.md`（07-integration 树）；合成样本判据与 ED-058 §4 逐字同一口径。

## 0. 离线段结论（本机已核，非现场证据）

- 配置验证脚本：`scripts/verify-ed059-macos-packaging.py`（stdlib-only，只读文本断言）
  - 复跑：`python3.12 scripts/verify-ed059-macos-packaging.py --repo-root .` → 退出 0，24/24 检查通过（`config_status=passed`），`overall_status=blocked`（现场待执行）。
  - 单测：`tests/test_ed059_macos_packaging.py` 12 passed；既有 `tests/test_ed057_desktop_harness.py` 13 passed（合计 25 passed）。
- 已确认的打包事实（配置/代码面）：
  - 默认形态 `desktop/electron-builder.yml`：`mac.identity: null` + `gatekeeperAssess: false`（不签名、不公证、构建期不评估 Gatekeeper）；`artifactName: ${productName}-${version}-${arch}.${ext}`（架构入文件名）；DMG 含指向 `/Applications` 的 link 窗口项（拖拽安装）；`bundled-backend/${arch}` 作为 `backend` extraResource；`afterPack` 强制校验包内 `agx-server` + `_internal/`（`verify-bundled-backend.js`）。
  - 签名形态 `desktop/electron-builder.signing.yml`：无 `identity: null`、`type: distribution`、`hardenedRuntime: true`、entitlements 指向 `scripts/mac/entitlements.mac.plist`、内置 `notarize: false`，公证由 `afterSign: scripts/mac/notarize.js` 自定义钩子完成（无 `APPLE_*` 环境变量时跳过；签名残留 adhoc 或无 TeamIdentifier 时硬失败）。CI 仅在注入 `CSC_LINK` 时切签名形态（`desktop/scripts/mac/ci-package-mac.sh`）。
  - 升级程序面：`package.json` 无 `electron-updater` 依赖；应用内版本检查为手动下载口径（`desktop/src/update/version-check.ts`：仅提示手动下载、永不自动替换安装）。故覆盖升级的操作定义 = 新版 DMG 应用本体同路径替换 `/Applications/Near.app`；卸载的操作定义 = 移除应用本体（无卸载器，`~/.agenticx` 不随本体移除而清理，现场须实测记录）。
- 离线构建证据：**blocked**（未尝试打包）。探查缺口：`desktop/node_modules` 不存在（`build_dmg.sh` 第 3 步需 `npm ci`）；`desktop/bundled-backend/arm64` 为空目录、`packaging/dist/` 不存在（`SKIP_BACKEND=1` 复用路径不可用，afterPack 后端校验必然失败）；无 `packaging/.venv-packaging`（`build_backend.sh` 会联网 `pip install pyinstaller` 与项目 `[desktop-runtime]`）。脚本语法检查（`bash -n` ×3、`node --check` ×3）全过，但不构成构建证据。

## 1. 现场前置（每腿独立，arm64 与 x64 不得互借）

| 项 | 要求 | 证据 |
| --- | --- | --- |
| 环境 | 干净隔离的对应架构原生 mac（真机或一次性 VM）；本开发机（arm64）不得充当 x64 腿，跨架构打开仅记 `observed-cross-arch` 观察项 | `environment.json`：架构、系统版本、隔离环境标识（脱敏引用） |
| 安装包 | 每腿旧版+新版两 DMG，文件名架构段与腿架构一致 | 两包 `version` + `shasum -a 256` 全文、`Near-<ver>-<arch>.dmg` 对账记录 |
| 签名观察 | 安装前先挂载只读核查应用本体签名状态 | `codesign -dv --verbose=2 <Near.app>` 与 `spctl --assess --type execute --verbose <Near.app>` 输出原文留存； 签名形态（未签名/签名未公证/签名已公证）记入签名分项 |
| 证据目录 | 按腿分目录，证据先转移再清理 | `.rdflow/local/enterprise-delivery/ED-059/<commit>/{arm64,x64}/` |

```mermaid
flowchart TD
    A["环境与两包对账<br/>environment.json + SHA-256 + 签名只读核查"] --> B["全新安装旧版<br/>拖拽至 /Applications 并记录打开过程"]
    B --> C["启动验证<br/>主窗口 + 内嵌后端可用"]
    C --> D["建合成样本<br/>sample-manifest.json（此时才创建）"]
    D --> E["直接覆盖<br/>不卸载，新版本体同路径替换"]
    E --> F["产品回读逐样本比对<br/>摘要 SHA-256 + 白名单类型与值"]
    F --> G["卸载<br/>移除应用本体并核查残留"]
    G --> H["C-01 分腿三段结论<br/>+ 签名风险分项分开记录"]
```

## 2. 现场步骤（每腿同序走完，样本时序不可前移）

### 2.1 全新安装（旧版）— FR-1 / AC-1.1

1. 挂载旧版 DMG，将 `Near.app` 拖入 `/Applications`（DMG 内 link 窗口形态）。
2. 按实际方式打开并全程记录：双击直开 / 右键「打开」/ Gatekeeper 拦截处理 / 「已损坏」提示有无及最终结果；不得预设必须消除全部提示。
3. 启动验证：主窗口出现、内嵌后端可用（应用内状态可见即留存状态文本或截图）；应用若有架构自报则留存，否则记录「不可见」。
4. 预期证据：两包 `shasum -a 256` 对账、`codesign`/`spctl` 输出原文、安装与打开过程记录（方式、提示、处理、结果）、启动后应用状态。包架构与腿架构不符 → 该腿 failed，不得以另一架构包顶替。**此时不创建样本。**

### 2.2 建合成样本（旧版已装并验证后）— 数据判据（与 ED-058 §4 同一口径）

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

1. **不先卸载**：将新版 DMG 内应用本体拖入 `/Applications` 同路径覆盖（Finder 提示替换时确认替换）。先卸载再装新版的路径不得记为直接覆盖通过。
2. 启动新版，确认版本已切换（应用内版本显示或只读读取 `Near.app/Contents/Info.plist` 的 `CFBundleShortVersionString` 留存）。
3. 产品回读：按 `sampleId` 经应用内历史/会话读面逐样本读回，复算规范化摘要、复读白名单键实际类型与值；与 `sample-manifest.json` 逐样本全等才算保留。应用自动新建的空会话（无 `sampleId`）按过滤排除并留过滤记录，不影响结论。条目计数增减、键名存在性单独出现不构成保留证据。
4. 预期证据：逐样本比对表（一致/缺失/不一致 + 样本级原因）；任一样本读不到、摘要不一致或白名单类型/值变化 → 覆盖段 failed 并逐条列明。

### 2.4 卸载 — FR-3 / AC-3.1

1. 退出应用，移除 `/Applications/Near.app` 本体（移入废纸篓即卸载；无卸载器进程）。
2. 逐项核查并写入 `uninstall-checklist-<arch>.txt`：应用本体在/不在、Dock/启动台入口在/不在、`~/.agenticx` 样本数据在/不在（只作去向观察；文件直读不冒充产品回读）、可选清理选项有无（按离线证据预期无此选项，实装为准只记录不预设）。
3. 预期证据：三项各自在/不在 + 对照结论 + 判分依据（无可选清理时记观察结论，不自动判 fail 或 pass）。

### 2.5 收尾与分账 — NFR-1 / NFR-2

1. 两腿各自三段结论 + 签名风险分项分开写入 C-01（`ED-059/<commit>/result.json` 按 `arm64`/`x64` 分段）；`environment.json` 只存脱敏引用与 `sample_ref`（C-03）。
2. 签名分项逐腿记录：签名状态（未签名/签名未公证/签名已公证）、Gatekeeper 行为（直开/右键打开/拦截/「已损坏」提示）、处理路径、最终是否打开。未签名本身不否决；只有「拦截且无正常路径打开」使该腿安装段记 failed 并写明原因码。
3. 跨架构打开尝试（如有）仅记 `observed-cross-arch` 观察项；出现 `static-check` 证据或仅计数/键名证据计入通过时，该分项自动降级 blocked 并留痕（AC-N1.1）。
4. 证据转移留存后按环境规程回滚 VM 快照或清理真机（移除应用本体与合成样本；清理范围不含任何真实用户数据）。

## 3. 判定口径

- 现场前（含本离线段）ED-059 结论恒 `blocked`：
  `sh -c 'echo "blocked:pending-activation arm64-env-missing x64-env-missing signing-unobserved" >&2; exit 2'`
- 现场窗口后须先回填两腿环境与执行记录路径、C-01/C-03 记录位置，再将判定命令替换为「双腿三段记录齐全、包哈希对账与逐样本比对通过」的复核命令；整项 passed 须两腿三段全非 blocked 且无 failed。
- 构建段复用 ED-057 证据链（该腿 DMG 来源与架构对账：文件名架构段 + 包 SHA-256）；构建失败转 ED-057，不在本项修脚本或配置。现场发现打包缺陷只记分项 blocked + 缺陷说明，另立修复计划。

## 4. 本离线段未执行的命令（明示边界）

未在本开发机执行任何打包、DMG 挂载、安装、覆盖、卸载、启动应用或联网命令；`packaging/build_dmg.sh`、`npm ci`、`pip install` 均未运行。离线构建因第 0 节所列缺口 blocked，现场窗口如需现打 DMG，须先在构建机备齐 `node_modules`、暂存后端与打包 venv（或直接复用 ED-057/CI 产物并对账 SHA-256）。
