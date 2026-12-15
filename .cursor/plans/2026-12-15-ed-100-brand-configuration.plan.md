# ED-100 品牌替换与功能开关

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `2c24be0c4`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:7` 为准：**品牌替换与功能开关分验**。`../wave0/06.md:9` 为内部盘点建议，其「后台关闭品牌/自定义 logo 即时生效、刷新持久、重启不回退」场景未经口径确认，本计划不采用为验收门；部署范围、租户范围与刷新要求均待决（§7），不自定。本计划只规划：禁账号凭据、联网、连库、浏览器、启服务、跑测试。

---

## 1. Goal

把品牌替换与功能开关拆成四层逐项核对——**静态文案、构建（部署期文件）配置、运行时设置、实际生效**——指出每层现有真实入口与断点；只为已存在且未覆盖的纯业务逻辑（config 包 loaders 的路径解析与分区合并）规划离线验证，运行时/租户级能力缺口标 blocked，不以固定字符串匹配充当测试，不新造配置契约。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-100。依据：`../wave0/06-review.md:7`（优先）、`../wave0/06.md:9`（内部建议，已修正）。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 静态文案层：管理台登录页品牌名走 i18n `t("brandName")`（zh.json 硬编码「AgenticX Enterprise」）；门户 `brandSubtitle` 同为静态文案；`@agenticx/branding` 包注释自称「logo/色系/文案动态注入」实际仅导出 `packageName` 与版本标签 | `enterprise/apps/admin-console/src/app/login/page.tsx:69`、`messages/zh.json:2277`；`enterprise/packages/branding/src/index.ts:2` | 69、2 |
| E2 | 构建（部署期文件）配置层真实存在：`BrandYamlSchema`/`FeatureYamlSchema` + `loadBrand(yamlPath?)` / `loadFeatures(yamlPath?)`，路径解析优先级为显式参数 > 环境变量（`NEXT_PUBLIC_BRAND_CONFIG` / `NEXT_PUBLIC_FEATURES_CONFIG`），均缺失抛 `MISSING_PATH`；brand 按 brand/copyright/legal/compliance 四分区与默认值浅合并后经 `BrandConfigSchema` 校验，features 与 `DEFAULT_FEATURE_FLAGS` 浅合并（后者胜出，含 false 覆盖） | `enterprise/packages/config/src/loaders.ts` `resolvePath` / `loadBrand` / `loadFeatures`；`schemas.ts` | 27–33、63–95、79 |
| E3 | 运行时设置层缺位：无租户级品牌/开关配置实体（无对应表/设置路由证据）；`FeaturesContext` 仅以 `useState(initialFeatures)` 做内存透传，app 层 `WorkspaceClient` 直接注入编译期常量 `DEFAULT_BRAND_CONFIG`/`DEFAULT_FEATURE_FLAGS`，**无任何 app 调用 loadBrand/loadFeatures**——自定义 yaml 目前不经产品入口生效 | `enterprise/packages/config/src/react.tsx:24`；`enterprise/apps/web-portal/src/components/WorkspaceClient.tsx:28` | 24、28 |
| E4 | 实际生效层局部存在：聊天工作区按传入 features 消费（`features["chat.web_search"] ?? true`），品牌配置以 prop 形式透传 display 层；但因来源是 E3 的硬编码默认，生效范围等于默认文案，开关切换无运行时入口 | `enterprise/features/chat/src/ChatWorkspace.tsx:38` | 38 |
| E5 | 既有覆盖与缺口：`loaders.test.ts` 已覆盖合法 yaml+默认回退、FILE_NOT_FOUND、YAML_PARSE_ERROR、SCHEMA_INVALID、features 合并（含 false 覆盖与未知键）；**未覆盖**：`resolvePath` 的参数/env 优先级与双缺失 MISSING_PATH、仅 env 指向的 loadFeatures、brand 的 compliance 分区部分覆盖（如 pipl_notice=false 保留同区其余默认） | `enterprise/packages/config/src/__tests__/loaders.test.ts:7–110` | 7、95 |

四层区分：

| | 品牌替换 | 功能开关 |
| --- | --- | --- |
| 静态文案 | i18n 硬编码 brandName / brandSubtitle（E1） | 默认开关表常量（E2 的 DEFAULT_FEATURE_FLAGS） |
| 构建配置 | yaml + env 路径 loader 存在（E2），无人调用 | 同左 |
| 运行时设置 | 无实体、无注入（E3，blocked） | Context 仅内存透传（E3，blocked） |
| 实际生效 | display prop 透传但来源恒定（E4） | 组件按 prop 特性门控（E4） |

## 3. In scope / Out of scope

### In scope

- 本计划文档：四层证据、未覆盖纯逻辑切片设计（§5.2）、待决清单（§7）。
- 引用既有 loaders 覆盖，不重测；切片只补 E5 缺口分支。

### Out of scope

- 租户级品牌配置实体、运行时开关下发、自动刷新/重启持久验收（均待决，不自定范围与刷新要求）。
- 改静态文案为动态注入、改 WorkspaceClient 注入方式等生产改动。
- 以固定字符串（如断言中文品牌字符串存在）冒充品牌替换验证；本计划的测试只断**配置结构与合并语义**，不断言具体品牌字面量。

## 4. 契约引用

无主规划 C-编号，不新造配置契约。现行契约以代码为准：

- 路径解析：显式参数（trim 后非空）> 同名 env > 抛 `ConfigLoaderError("MISSING_PATH", ...)`（loaders.ts:27–33）。
- brand 合并：四分区各自 `{...DEFAULT, ...yaml 分区}` 后 `BrandConfigSchema.parse`（loaders.ts:73–81）；主题包缺失不阻断（assertThemePackExists 吞错，:53–61）。
- features 合并：`{...DEFAULT_FEATURE_FLAGS, ...yaml.features}`，yaml 值胜出含 false（:92–95）；schema 为任意字符串键→boolean 记录（schemas.ts:39）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-100-brand-configuration.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 四层证据填满；无代码改动。

### 5.2 离线切片：loaders 未覆盖纯逻辑分支（实施阶段）

- **文件（精确）**：扩展 `enterprise/packages/config/src/__tests__/loaders.test.ts`（沿用既有临时文件夹具与 afterEach 清理模式）。
- **真实运行函数**：`loadBrand` / `loadFeatures`（含 `resolvePath` 私有逻辑经公共入口间接驱动）。
- **独立断言（不重复 E5 已覆盖项）**：
  1. 双缺失报错：无参数且无 env 时 `loadBrand()` 与 `loadFeatures()` 均以 `MISSING_PATH` 拒绝。
  2. env 路径生效：设 `NEXT_PUBLIC_FEATURES_CONFIG` 为临时 yaml（`chat.multi_round: false`）无参数调用，结果该键为 false 且其余默认保留；用例后清理 env（既有 afterEach 已删该 env）。
  3. 参数优先于 env：参数文件与 env 文件内容相异时，结果取参数文件（以可区分键值断言，如 `chat: false` vs env 的 `chat: true`）。
  4. 品牌与合规部分覆盖：仅提供合成 `brand.name` 和 `compliance.pipl_notice: false`，核对两者生效，`primary_color`、`copyright.company` 与默认配置一致，`enable_user_consent` 保持默认 true。
- **D5 标语缺省语义待决**：上述输入实测 `brand.slogan` 为空。`enterprise/packages/config/src/schemas.ts:6,43,57` 的字段默认值与 `DEFAULT_BRAND_CONFIG.brand.slogan` 不一致，`loaders.ts:74` 合并时后写入的空串覆盖原标语。建议区分省略（继承）和显式空串（清空）。本轮不将空串作为通过标准，不改生产，不推断页面受影响。
- **边界**：只验 loader 纯函数语义；E3/E4 的入口缺位不在切片内以替身自证。

## 6. FR / NFR / AC

- **FR-1 配置层路径与合并语义**：WHEN 以显式参数/env 指向合成 yaml 调用 loader，THEN 优先级、双缺失报错与分区合并符合 §4 契约。
  - AC-1.1：`loaders.test.ts` 新增四用例断言 §5.2 的 1–4 组；既有合法/错误样例不重测。
- **FR-2 文案与生效分层不混报**：WHEN 报告 100 状态，THEN 静态文案、构建配置、运行时设置、实际生效四层分别给证据，loader 存在不推定运行时可调。
  - AC-2.1：区分 `enterprise/packages/config/src/react.tsx` 中 `ConfigProvider` 的条件加载与 `WorkspaceClient.tsx:28` 直接注入默认值。后者只证明该入口未传自定义配置，不能推断整个产品没有运行时配置。实际品牌替换和功能开关生效分别待验。
- **FR-3 运行时切换缺口 blocked**：WHEN 涉及后台开关、租户维度与刷新持久，THEN 标 blocked（无实体/无入口），等待 §7 待决，不以默认常量冒充可切换。
  - AC-3.1：实施报告对照 `loadBrand`/`loadFeatures`（loaders.ts）列 blocked 清单并与 §7 D1–D3 对账。

- **NFR-1**：切片纯离线：仅临时目录合成 yaml 与进程 env 替身，不读产品真实配置路径、不连库联网。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache packages/config/src/__tests__/loaders.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-1.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 部署期 yaml 注入是否算品牌替换/功能开关的满足形态（loader 已在、app 入口未接） | 构建配置层定位 |
| D2 | 是否需要租户级运行时品牌/开关实体及其与 ED-101 租户维度的关系 | 运行时层 |
| D3 | 运行时切换的刷新要求（即时生效/刷新持久/重启回退容忍度）——06.md 场景为建议，未经确认 | 验收门槛 |
| D4 | 管理台登录等静态文案（E1）是否纳入动态注入范围 | 静态文案层 |

## 9. 回滚方式

本计划仅文档。切片仅在既有测试文件新增用例，回滚即删除新增用例。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-100-brand-configuration.plan.md
```

- 实施阶段唯一允许改：`enterprise/packages/config/src/__tests__/loaders.test.ts`（新增 §5.2 用例）。
- 不得碰：生产代码（config loaders/schemas、WorkspaceClient、login 文案）、台账 `.rdflow/`、树外脚本；不自定部署/租户范围与刷新要求。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不开浏览器、不触账号凭据。
- 不以固定品牌字符串匹配冒充替换验证（测试只断结构语义）。
- 不把 loader 存在表述为运行时已可切换生效。
