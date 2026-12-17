# ed-118-environment-readiness

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15（主规划基线 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，见主规划依据行）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点为准，不要按旧行号整段替换。本次修订（2026-12-15 独立复核后）：判定命令改为可原样运行的脚本块，外部传入目录优先，未传入时使用当前提交专属本地目录；118 同时严格校验 C-03 五字段与本地清单，非空字符串与非空字符串列表的定义见第 4、6 节。

---

## 1. Goal

验收环境就绪只记录脱敏引用清单：环境、依赖版本、隔离数据集、角色和重置步骤齐备且结构严格校验通过才记就绪，任一项缺外部输入即记 blocked，不写口令、不写原始业务数据、不把本机声明当目标环境实测。

## 2. 根因与证据

对应主规划 **G-04**（目标环境依赖与模型调用待实证）；主规划第 8 节定 ED-118 与 ED-124 并行准备、ED-122 依赖二者，交付侧单列见第 8 节「交付侧单列」行。`../wave0/07.md` ED-118 行定性为 E 类验证活动、时点为首波，要求「记录依赖版本、隔离数据集、角色和重置步骤；不得记录口令」；`../wave0/README.md` 优先取证第 1 条同要求 118 记录环境、基线和测试账号角色。本规划只起草该清单的形状、责任和验收命令，不激活、不实施。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 主规划 G-04：目标环境依赖与模型调用待实证，证据为 `pyproject.toml:86–93` 与 `user-models-store.ts:111 setUserModels`，后果为「能配置不代表能产出」 | `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md` 第 1.2 节 G-04 行 | 31 |
| 主规划 C-03 冻结 `environment.json` 五字段：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref`；缺实际执行环境记 blocked，不得存凭据或原始业务数据 | 同文件 C-03 节 | 78-80 |
| 主规划 C-01 冻结交付记录位置与状态：`.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason`，`status` 取 `blocked\|failed\|passed` | 同文件 C-01 节 | 70-72 |
| `../wave0/07.md` ED-118 行：E 类、环境、首波、前置为「环境」本身、内容为依赖版本与隔离数据集与角色与重置步骤、不得记录口令；ED-119 依赖 118 | `../wave0/07.md` ED-118、ED-119 行 | 6-7 |
| `../wave0/README.md` 优先取证第 1 条：118 记录环境、基线和测试账号角色，124 确认题目及评分输入，二者并行 | `../wave0/README.md` 优先取证 | 18 |
| 仓库只声明可选依赖范围，不证明目标执行环境已装：`desktop-runtime` 组在第 86 行起，`requires-python = ">=3.10"` 在第 15 行；`source_notes.md` E-06 同判「文档依赖已声明，不等于执行镜像已安装」 | `pyproject.toml` `requires-python`、`desktop-runtime`；`research/enterprise-delivery/source_notes.md` E-06 | 15；86；source_notes 14 |
| 模型分配代码只证明可配置：`setUserModels` 写用户与模型映射，不替代真实推理调用 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/user-models-store.ts` `setUserModels` | 111 |
| 简报未决项包含原始验收规范与截止日，起草时仍未确认（`brief.md` 第 7 节），本规划不替外部方补写数值 | `research/enterprise-delivery/brief.md` 第 7 节 | 28 |
| 起草时本地无 ED-118 记录目录：`.rdflow/local/enterprise-delivery/` 不存在，故当前状态只能是 blocked | 本地文件系统核查（2026-12-15） | — |

## 3. In scope / Out of scope

### In scope

- 本规划文件本身（`pending/` 起草，不激活、不提交）：冻结 ED-118 本地记录的字段形状、责任分工、外部输入清单和可核实验收命令。
- 实施阶段（另行激活后才做，本次不做）只写本地交付记录两份：同目录 `environment.json`（C-03 五字段原样）与 `readiness.json`（本规划第 5 节形状），目录为 `.rdflow/local/enterprise-delivery/ED-118/<完整提交SHA>/`，该目录被 `.rdflow/.gitignore` 的 `local/` 规则忽略，不进产品仓提交。
- 记录内容只用脱敏别名引用外部输入原件，原件留在交付私仓或外部输入方系统，本规划不复制原件内容。

### Out of scope

- 不改任何产品代码、配置、依赖清单和部署文件；仓库声明的依赖范围只作核对依据，不在目标环境安装或升级任何东西。
- 不新建检查脚本文件、测试文件或其他工具文件；验收只用第 7.1 节内联脚本块读本地记录（脚本块写在本规划内，不落盘为产品文件），缺字段即非零退出。
- 不记录口令、密钥、令牌、原始业务数据、真实账号标识和客户资料；角色只记角色别名，数据集只记数据集别名引用。
- 不执行 ED-119 原始用例实测、不执行 ED-122 评测接入；118 只为 119 和 122 提供环境就绪引用。
- 主规划第 3.2 节非目标全量有效：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不改 `.rdflow/items/enterprise-delivery.json` 台账，不运行 `advance`，不移出 `pending/`。

## 4. 契约引用

实现主规划 **C-03**（目标环境）与 **C-01**（交付记录），字段原样照抄，不新增产品接口字段：

- `environment.json` 严格形状：键集合恰为 `runtime_ref,version,platform,capabilities,sample_ref` 五个；前三者与 `sample_ref` 为非空字符串（`isinstance(str)` 且 `strip()` 后非空，纯空白不算数），`capabilities` 为非空字符串列表（列表长度大于 0 且每一项均满足前述非空字符串定义，`[null]`、`[123]`、`[" "]` 均不算数）。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- `result.json`（由验收环节按 C-01 落盘）：字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名，`status` 取 `blocked|failed|passed`。
- 本地补充清单 `readiness.json`（交付侧记录形状，不是产品接口）严格形状：键集合恰为 `environment_ref,dependency_refs,dataset_ref,role_refs,reset_ref,status,missing` 七个；`environment_ref`、`dataset_ref`、`reset_ref` 为非空字符串（定义同上），`dependency_refs`、`role_refs` 为非空字符串列表（定义同上），`status` 取 `blocked|ready`，`missing` 为字符串数组且在 `status` 为 `ready` 时必须恰为空数组。任一字段缺失、多出未知键、类型不符、纯空白或列表含非非空字符串项时，整体记 `blocked`。
- 禁止字段严格检查：对两份记录做递归结构遍历（字典值与列表项逐层进入），任一层级出现键名（`strip()` 后小写）属于 `password,secret,token,credential,credentials,api_key,passwd` 的键，即记 `failed` 并以退出码 1 区分；判定脚本不输出任何字段值，只以退出码区分 `0|1|2`，禁止字段在嵌套字典或嵌套列表中同样命中。未知键（非禁止名单）只记结构无效（退出码 2），不冒充禁止字段命中。
- 字段校验与人工查证的边界：退出码 0 只证明键集合、类型、非空、列表元素和禁止键检查通过，不证明引用指向的原件真实、完整或属于同一环境。验收人必须人工查证每个引用指向的交付私仓原件后，才可按 C-01 填 `passed`；本规划的脚本不替代该查证。

## 5. 改动清单

### 5.1 `.rdflow/local/enterprise-delivery/ED-118/<完整提交SHA>/environment.json`（实施阶段写，本次不写）

- 位置：新文件，无代码符号；字段按主规划 C-03 第 78-80 行原样，形状按第 4 节严格定义。
- 改之前：目录不存在，环境未记录，状态为 blocked。
- 改之后：外部输入到齐后写入 `{"runtime_ref":"","version":"","platform":"","capabilities":[],"sample_ref":""}` 形状，值全部来自外部输入引用或目标环境实测记录的别名，空字符串或纯空白表示该项未到齐并触发 blocked；本规划不预填任何具体环境名、版本号和平台值，因为本地没有可核实的实测结果。

### 5.2 `.rdflow/local/enterprise-delivery/ED-118/<完整提交SHA>/readiness.json`（实施阶段写，本次不写）

- 位置：新文件，无代码符号；字段按第 4 节清单严格形状。
- 改之前：文件不存在，依赖版本、隔离数据集、角色、重置步骤四项均无引用。
- 改之后：四项外部输入到齐后写为 `{"environment_ref":"","dependency_refs":[],"dataset_ref":"","role_refs":[],"reset_ref":"","status":"blocked","missing":[]}` 形状并逐项填引用；`dependency_refs` 的对照基线是 `pyproject.toml` 第 15 行的 `requires-python` 与第 86 行起的 `desktop-runtime` 声明范围，引用指向目标环境实测清单而非仓库声明本身，仓库声明不得冒充目标环境版本。重置步骤只记引用和执行结果引用，不记命令原文中的口令片段。
- 责任与外部输入（缺任一项即 blocked；责任按角色记录，角色别名即可，不要求实名，不以实名缺失新增阻塞）：

| 项 | 提供方角色 | 记录方 | 交付形式 |
| --- | --- | --- | --- |
| 运行时、平台、版本 | 环境提供方 | 交付侧记录人 | 别名引用 + 实测记录引用 |
| 依赖实际版本清单 | 环境提供方 | 交付侧记录人 | 清单引用，逐项对仓库声明范围 |
| 隔离数据集 | 数据提供方 | 交付侧记录人 | 数据集别名引用，不含原始数据 |
| 测试账号角色 | 账号管理方 | 交付侧记录人 | 角色别名数组，不含口令 |
| 重置步骤与结果 | 环境提供方 | 交付侧记录人 | 步骤记录引用 + 一次执行结果引用 |
| 独立复跑判定 | 验收人（主规划指定，非实施者） | 验收人 | C-01 `result.json` |

## 6. FR / NFR / AC

- **FR-1**：WHEN 目标环境实际依赖版本清单未到齐、为空列表、或列表任一项不是非空字符串（含 `[null]`、`[" "]`、`[123]`），THEN `readiness.json` 的 `status` 必须为 `blocked` 且 §7.1 判定脚本退出码为 2；WHEN 清单到齐且每项为非空字符串，THEN 该项才满足严格形状。
  - AC-1.1：以 `ED118_DIR` 指向临时合成目录运行 §7.1 判定脚本块（命令解释见 §7.1 首行 `ED118_DIR` 赋值），断言合格记录退出码 0、`dependency_refs` 改为 `[null]` 的反例退出码 2；合成目录只存在于临时区，当前仓库无记录时退出码 2。
- **FR-2**：WHEN 隔离数据集或角色清单未到齐、为纯空白字符串或列表含无效项，THEN 整体 `status` 为 `blocked` 且判定脚本退出码为 2；角色数组只含角色别名，每项须为非空字符串。
  - AC-2.1：以 `ED118_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言 `dataset_ref` 改为纯空白字符串的反例退出码 2、`role_refs` 改为 `[" "]` 的反例退出码 2；合成目录只存在于临时区。
- **FR-3**：WHEN 重置步骤记录或执行结果引用缺失或为纯空白，THEN `missing` 含 `reset_ref` 且 `status` 为 `blocked`，判定脚本退出码为 2；两次重置的记录引用不得指向同一份结果冒充两轮，该同一性由验收人人工查证（见第 4 节边界），脚本不判定引用真实性。
  - AC-3.1：以 `ED118_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言 `reset_ref` 改为空字符串的反例退出码 2；合成目录只存在于临时区。
- **FR-4**：WHEN `environment.json` 缺失、不是合法 JSON、键集合不恰为 C-03 五字段、任一字符串字段为空或纯空白、`capabilities` 不是非空字符串列表，或 `readiness.json` 键集合不恰为七字段、`status` 不是 `ready`、`missing` 不是恰为空数组，THEN 判定脚本退出码为 2（blocked）；WHEN 两份记录任一层级含禁止键，THEN 退出码为 1（failed）；WHEN 两份记录全部严格形状通过，THEN 退出码为 0，且 C-01 `passed` 仍须验收人人工查证全部引用原件并独立复跑后填写。
  - AC-4.1：以 `ED118_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言缺 `environment.json` 的反例退出码 2、`capabilities` 改为 `[null]` 的反例退出码 2、嵌套加入 `{"meta":{"password":"合成值"}}` 的反例退出码 1；脚本全程不输出字段值，只输出退出码语义（脚本本身无标准输出）。
- **NFR-1**：最小披露与严格结构——记录只含别名引用字段名和状态枚举，不含口令值、密钥值、账号、主机名、原始数据样本；`sample_ref` 只指向脱敏样本记录文件名；额外未知键记结构无效（退出码 2），禁止键在任意嵌套层级命中记 failed（退出码 1）。
  - AC-NFR1.1：以 `ED118_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言在 `capabilities` 列表项中嵌套字典含 `token` 键的反例退出码 1、加入未知键 `note` 的反例退出码 2（而非通过）；合成值只存在于临时区且用后删除。
- **NFR-2**：不编造——仓库声明范围、简报未决项和本机现状均不得写进 `dependency_refs`、`version`、`platform` 的值位置，值只能来自外部输入引用或目标环境实测记录引用。

## 7. 测试命令

运行前准备：判定命令不接受任何写死的路径赋值。外部传入的 `ED118_DIR` 优先（用 `${ED118_DIR:-默认目录}` 语义，未设置或为空时才落到 `.rdflow/local/enterprise-delivery/ED-118/$(git rev-parse HEAD)` 当前提交专属目录），因此验收人可原样运行 §7.1 脚本块而不改文本；本次起草阶段两处均无记录，脚本退出码 2 即当前 blocked 证据。判定脚本不输出字段值。起草门命令只证明本规划文本过门，不证明环境就绪。

```bash
python3 ../../agx-goalkit/skills/agx-goal-flow/scripts/agx_flow.py check-plan .cursor/plans/pending/2026-12-15-ed-118-environment-readiness.plan.md
```

### 7.1 完成判定

- 判定脚本块（原样复制运行，退出码语义：`0` 严格结构通过、`1` 含禁止键、`2` 缺失或结构无效即 blocked；脚本无标准输出，不打印任何字段值）。第一行 `ED118_DIR="${ED118_DIR:-.rdflow/local/enterprise-delivery/ED-118/$(git rev-parse HEAD 2>/dev/null)}"` 表示外部传入优先、缺省为当前提交专属本地目录，不得改回写死的占位目录赋值：

```bash
ED118_DIR="${ED118_DIR:-.rdflow/local/enterprise-delivery/ED-118/$(git rev-parse HEAD 2>/dev/null)}"
python3.12 - "$ED118_DIR" <<'PY'
import json, os, sys
base = sys.argv[1].strip() if len(sys.argv) > 1 else ""
if not base:
    sys.exit(2)
FORB = {"password", "secret", "token", "credential", "credentials", "api_key", "passwd"}
RK = {"environment_ref", "dependency_refs", "dataset_ref", "role_refs", "reset_ref", "status", "missing"}
EK = {"runtime_ref", "version", "platform", "capabilities", "sample_ref"}
def has_forbidden(x):
    stack = [x]
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            if any(str(k).strip().lower() in FORB for k in cur):
                return True
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)
    return False
def ns(v):
    return isinstance(v, str) and bool(v.strip())
def nsl(v):
    return isinstance(v, list) and len(v) > 0 and all(ns(i) for i in v)
try:
    with open(os.path.join(base, "readiness.json"), encoding="utf-8") as f:
        r = json.load(f)
    with open(os.path.join(base, "environment.json"), encoding="utf-8") as f:
        e = json.load(f)
except Exception:
    sys.exit(2)
if not isinstance(r, dict) or not isinstance(e, dict):
    sys.exit(2)
if has_forbidden(r) or has_forbidden(e):
    sys.exit(1)
missing = r.get("missing")
ok = (
    set(r) == RK and set(e) == EK
    and ns(r.get("environment_ref")) and ns(r.get("dataset_ref")) and ns(r.get("reset_ref"))
    and nsl(r.get("dependency_refs")) and nsl(r.get("role_refs"))
    and r.get("status") == "ready"
    and isinstance(missing, list) and len(missing) == 0
    and ns(e.get("runtime_ref")) and ns(e.get("version")) and ns(e.get("platform")) and ns(e.get("sample_ref"))
    and nsl(e.get("capabilities"))
)
sys.exit(0 if ok else 2)
PY
```

- 通过标准：实施阶段两份记录写毕、`ED118_DIR` 指向同目录且脚本退出码 0 后，还须验收人人工查证每个引用指向的交付私仓原件（见第 4 节边界）并换人独立复跑同一脚本块退出码 0，才按 C-01 记 `passed`；退出码 2 记 `blocked`，1 记 `failed`。本次起草阶段只要求 `check-plan` 退出码 0，判定脚本因无记录退出码 2 是预期 blocked，不是起草失败，不得为使退出码为 0 而补造引用值。责任按角色记录即可，不以责任人实名缺失新增阻塞。

## 8. 回滚方式

删除本地目录 `.rdflow/local/enterprise-delivery/ED-118/` 即回到无记录状态；产品代码、依赖清单和台账零改动，无开关和迁移回滚对象。起草阶段回滚即删除本规划一个文件。

## 9. 越界边界（no-scope-creep）

```text
.rdflow/local/enterprise-delivery/ED-118/**
```

- 不得碰的文件或函数：`pyproject.toml`、`requirements.txt`、`enterprise/apps/admin-console/src/lib/db-stores/postgresql/user-models-store.ts` 的 `setUserModels`、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/items/enterprise-delivery.json`，以及 `agenticx/`、`desktop/`、`enterprise/apps/` 全部产品文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划修订阶段只改本文件，不激活、不启动服务、不提交。
