# ed-124-scoring-inputs

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15（主规划基线 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，见主规划依据行）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点为准，不要按旧行号整段替换。本次修订（2026-12-15 独立复核后）：判定命令改为可原样运行的脚本块，外部传入目录优先，未传入时使用当前提交专属本地目录；124 明确无额外技能包分支（书面确认引用）并严格校验引用与禁止字段，定义见第 4、6 节。

---

## 1. Goal

判分输入只确认三件事的脱敏引用：谁判分、判分模型提供方是谁、题号如何对照，额外技能包的存在与用途一并书面确认；任一项未到即记 blocked，不替外部方指定判分方、不编造题号、不把技能包用途写成已确认用途。

## 2. 根因与证据

对应主规划 **G-01**（跨树交付缺统一验收记录，判分口径无统一记录则 ED-122、ED-123 无法对齐）与主规划第 8 节 W2 验收门「40 题两轮保留 80 条原始结果，按正式判分规范验收；缺规范不得通过」。`../wave0/07.md` ED-124 行定性为 D 类缺外部输入、时点为立即，内容为「确认判分模型提供方、题号对照与额外技能包用途」；ED-122 依赖 118 与 124，ED-123 在 122 后执行两轮评测。`../wave0/README.md` 优先取证第 1 条同要求 124 确认题目及评分输入。本规划只起草确认清单和验收命令，不激活、不实施、不联系外部方。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `../wave0/07.md` ED-124 行：D 类、判分口径、立即、确认判分模型提供方与题号对照与额外技能包用途；ED-122 依赖 118 与 124，ED-123 描述两轮逐题记录 | `../wave0/07.md` ED-122、ED-123、ED-124 行 | 11-13 |
| `../wave0/07.md` 用例反查 TC-14 含 017、018、019、021、069、081、082 与 122、123、124，说明判分输入影响办公产物类用例的评测链 | `../wave0/07.md` TC-14 行 | 44 |
| `../wave0/README.md` 优先取证第 1 条：124 确认题目及评分输入，与 118 并行 | `../wave0/README.md` 优先取证 | 18 |
| 主规划第 8 节：118 与 124 并行准备，122 依赖二者；交付侧单列含 124，逐项独立规格仅存交付私仓 | `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md` 子规划清单 W1b 行与交付侧行 | 117、119 |
| 主规划 W2 验收门：40 题两轮保留 80 条原始结果，按正式判分规范验收，缺规范不得通过，验证人为 GPT-6.3 Astra | 同文件验收门表 W2 行 | 133 |
| 主规划 C-01 冻结交付记录位置与状态：`.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，`status` 取 `blocked\|failed\|passed`，本规划沿用该状态口径记本地清单结论 | 同文件 C-01 节 | 70-72 |
| 简报第 7 节未决项含原始验收规范与评测资源尚待确认，起草时无判分方、题号对照、技能包用途的可核实文本 | `research/enterprise-delivery/brief.md` 第 7 节 | 28 |
| 仓库内无判分规范文件：检索 `research/enterprise-delivery/brief.md`、`gap_analysis.md`、`source_notes.md`、`proposal.md` 四份本地规格，均无判分提供方名、题号表和技能包用途说明，只有「评测保留两轮逐题记录」的要求句 | `research/enterprise-delivery/{brief,gap_analysis,source_notes,proposal}.md` 全文核查（2026-12-15） | — |
| 起草时本地无 ED-124 记录目录：`.rdflow/local/enterprise-delivery/` 不存在，故当前状态只能是 blocked | 本地文件系统核查（2026-12-15） | — |

## 3. In scope / Out of scope

### In scope

- 本规划文件本身（`pending/` 起草，不激活、不提交）：冻结 ED-124 本地确认清单的字段形状、责任分工、外部输入清单和可核实验收命令。
- 实施阶段（另行激活后、外部输入到齐后才做，本次不做）只写本地交付记录一份：`.rdflow/local/enterprise-delivery/ED-124/<完整提交SHA>/scoring-inputs.json`，该目录被 `.rdflow/.gitignore` 的 `local/` 规则忽略，不进产品仓提交。C-01 `result.json` 由验收环节按主规划落盘，本规划不直接写。
- 记录内容只用脱敏别名引用外部确认原件，原件留在交付私仓或外部输入方系统，本规划不复制题面、答案、判分细则原文和技能包内容。

### Out of scope

- 不指定判分方、不选择判分模型提供方、不确认任何具体题号、题量分配和技能包用途；上述值全部来自外部书面确认，本规划出现的主规划题量数字只是验收门引用，不是本规划的确认结论。
- 不新建检查脚本文件、测试文件、采集工具或其他工具文件；验收只用第 7.1 节内联脚本块读本地清单（脚本块写在本规划内，不落盘为产品文件）。
- 不执行 ED-122 评测接入、不执行 ED-123 两轮评测，不生成任何题目结果和分数。
- 不把外部确认原件、题面、标准答案、判分细则和技能包文件写入产品仓；产品仓只保留本规划的字段形状和判定命令。
- 主规划第 3.2 节非目标全量有效：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不改 `.rdflow/items/enterprise-delivery.json` 台账，不运行 `advance`，不移出 `pending/`。

## 4. 契约引用

实现主规划 **C-01**（交付记录）的状态口径；判分输入本身无主规划冻结字段，本节定死本地清单形状（交付侧记录形状，不是产品接口），字段不得改名：

- 清单文件：`.rdflow/local/enterprise-delivery/ED-124/<commit>/scoring-inputs.json`，`<commit>` 为完整提交 SHA。
- 严格形状：键集合恰为 `scoring_party_ref,scoring_provider_ref,question_mapping_ref,extra_skill_pack_ref,skill_pack_purpose_ref,extra_skill_pack_status,spec_ref,status,missing` 九个。引用字段均为非空字符串（`isinstance(str)` 且 `strip()` 后非空，纯空白不算数）；`extra_skill_pack_status` 取 `present|absent_confirmed`；`status` 取 `blocked|ready`；`missing` 为字符串数组且在 `status` 为 `ready` 时必须恰为空数组。多出未知键、类型不符、纯空白均记结构无效（退出码 2）。
- 无额外技能包分支（定死）：当外部书面确认不存在额外技能包时，`extra_skill_pack_status` 必须填 `absent_confirmed`，且 `extra_skill_pack_ref` 与 `skill_pack_purpose_ref` 两字段必须填同一份书面确认记录的别名引用（两字段值逐字相等且非空），此时两字段不各填一值也不留空。当存在额外技能包时，`extra_skill_pack_status` 填 `present`，两字段各自填非空引用（技能包引用与用途说明引用可以不同源）。`extra_skill_pack_status` 为其他值、为空，或 `absent_confirmed` 分支下两字段不相等，均记 blocked。分支标记只证明记录自洽，不证明该引用确为无包书面确认（见下条边界）。
- 引用真实性边界：退出码 0 只证明键集合、分支自洽、非空与禁止键检查通过，不证明引用指向的原件内容正确、无包分支确有书面确认。验收人必须人工查证六个引用指向的交付私仓原件（无包分支须查证同一份引用确为「无额外技能包」的书面确认）后，才可按 C-01 填 `passed`；本规划不为引用内容背书。
- 禁止字段严格检查：对清单做递归结构遍历（字典值与列表项逐层进入），任一层级出现键名（`strip()` 后小写）属于 `password,secret,token,credential,credentials,api_key,question_text,answer,answers,score,scores` 的键，即记 `failed` 并以退出码 1 区分；判定脚本不输出任何字段值，只以退出码区分 `0|1|2`。未知键只记结构无效（退出码 2）。

## 5. 改动清单

### 5.1 `.rdflow/local/enterprise-delivery/ED-124/<完整提交SHA>/scoring-inputs.json`（实施阶段写，本次不写）

- 位置：新文件，无代码符号；字段按第 4 节严格形状与无包分支。
- 改之前：目录不存在，判分方、提供方、题号对照、技能包用途四项均无书面确认引用，状态为 blocked。
- 改之后：外部书面确认到齐后写入 `{"scoring_party_ref":"","scoring_provider_ref":"","question_mapping_ref":"","extra_skill_pack_ref":"","skill_pack_purpose_ref":"","extra_skill_pack_status":"","spec_ref":"","status":"blocked","missing":[]}` 形状并逐项填别名引用与分支标记；空字符串或纯空白表示该项未确认并触发 blocked。本规划不预填任何判分方名、提供方名、题号和技能包名，因为本地四份规格均无可核实文本（见第 2 节核查行）。
- 责任与外部输入（缺任一项即 blocked；责任按角色记录，角色别名即可，不要求实名，不以实名缺失新增阻塞）：

| 项 | 提供方角色 | 记录方 | 交付形式 |
| --- | --- | --- | --- |
| 判分方 | 外部输入方中的判分责任方 | 交付侧记录人 | 角色别名引用 + 书面确认引用 |
| 判分模型提供方 | 外部输入方 | 交付侧记录人 | 提供方别名引用，不含凭据 |
| 题号对照 | 外部输入方中的出题责任方 | 交付侧记录人 | 对照表别名引用，只记引用不记题面 |
| 技能包存在与用途 | 外部输入方 | 交付侧记录人 | `present` 时技能包与用途两引用；`absent_confirmed` 时同一份无包书面确认引用填两字段 |
| 正式判分规范 | 外部输入方 | 交付侧记录人 | 规范别名引用 |
| 独立复跑判定 | 验收人（主规划指定，非实施者） | 验收人 | C-01 `result.json` |

## 6. FR / NFR / AC

- **FR-1**：WHEN 判分方或判分模型提供方任一未获书面确认、为空或纯空白，THEN 对应引用为空白字符串、`missing` 含对应字段名且 `status` 为 `blocked`，§7.1 判定脚本退出码为 2；WHEN 两项确认引用齐备且为非空字符串，THEN 两项才满足严格形状。
  - AC-1.1：以 `ED124_DIR` 指向临时合成目录运行 §7.1 判定脚本块（命令解释见 §7.1 首行 `ED124_DIR` 赋值），断言合格记录退出码 0、`scoring_party_ref` 改为纯空白字符串的反例退出码 2；合成目录只存在于临时区，当前仓库无记录时退出码 2。
- **FR-2**：WHEN 题号对照未获书面确认或引用为空或纯空白，THEN `question_mapping_ref` 不满足非空字符串且整体 `status` 为 `blocked`，判定脚本退出码为 2；清单不记录任何具体题号、题面和答案字段（键集合恰为九字段，额外键记结构无效或禁止字段命中）。
  - AC-2.1：以 `ED124_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言 `question_mapping_ref` 改为空字符串的反例退出码 2；合成目录只存在于临时区。
- **FR-3**：技能包分支定死——WHEN `extra_skill_pack_status` 为 `present`，THEN `extra_skill_pack_ref` 与 `skill_pack_purpose_ref` 必须各自为非空字符串；WHEN 该字段为 `absent_confirmed`（无额外技能包），THEN 两字段必须为同一份书面确认引用的同一非空值（逐字相等），只填一份引用并复制到两字段，不允许一空一填或两值不同；WHEN 该字段为其他值、为空，或分支条件不满足，THEN 记 blocked 且判定脚本退出码为 2。
  - AC-3.1：以 `ED124_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言 `present` 分支合格记录退出码 0、`absent_confirmed` 且两字段同值的合格记录退出码 0、`absent_confirmed` 且两字段不同的反例退出码 2、`extra_skill_pack_status` 改为空字符串的反例退出码 2；合成目录只存在于临时区。本断言只证明分支自洽，不替代验收人查证该同值引用确为无包书面确认。
- **FR-4**：WHEN 文件缺失、非法 JSON、键集合不恰为九字段、任一引用为空或纯空白、`spec_ref` 为空、`status` 不是 `ready`、`missing` 不是恰为空数组、或技能包分支不自洽，THEN 判定脚本退出码为 2（blocked）；WHEN 清单任一层级含禁止键，THEN 退出码为 1（failed）；WHEN 六项引用与分支标记全部严格通过，THEN 退出码为 0，且 ED-122 才解除对本规划的依赖等待，C-01 `passed` 仍须验收人人工查证全部引用原件并独立复跑后填写。
  - AC-4.1：以 `ED124_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言缺 `spec_ref` 键的反例退出码 2、嵌套加入 `{"meta":{"answer":"合成值"}}` 的反例退出码 1；脚本全程不输出字段值，只以退出码区分。
- **NFR-1**：最小披露——清单只含别名引用、分支标记、状态枚举和缺项字段名，不含题面、答案、分数、判分细则原文和任何凭据值；引用指向原件的存放位置在交付私仓或外部系统，不在产品仓。
  - AC-NFR1.1：以 `ED124_DIR` 指向临时合成目录运行 §7.1 判定脚本块，断言在 `missing` 列表中嵌套字典含 `score` 键的反例退出码 1、加入未知键 `note` 的反例退出码 2（而非通过）；合成值只存在于临时区且用后删除。
- **NFR-2**：不编造——主规划 W2 门的题量数字、仓库四份规格的要求句和 `wave0/07.md` 的清单描述均不得写进任一引用字段的值位置，值只能来自外部书面确认的别名引用。

## 7. 测试命令

运行前准备：判定命令不接受任何写死的路径赋值。外部传入的 `ED124_DIR` 优先（用 `${ED124_DIR:-默认目录}` 语义，未设置或为空时才落到 `.rdflow/local/enterprise-delivery/ED-124/$(git rev-parse HEAD)` 当前提交专属目录），因此验收人可原样运行 §7.1 脚本块而不改文本；本次起草阶段两处均无记录，脚本退出码 2 即当前 blocked 证据。判定脚本不输出字段值。起草门命令只证明本规划文本过门，不证明判分输入齐备。

```bash
python3 ../../agx-goalkit/skills/agx-goal-flow/scripts/agx_flow.py check-plan .cursor/plans/pending/2026-12-15-ed-124-scoring-inputs.plan.md
```

### 7.1 完成判定

- 判定脚本块（原样复制运行，退出码语义：`0` 严格结构与分支通过、`1` 含禁止键、`2` 缺失或结构无效即 blocked；脚本无标准输出，不打印任何字段值）。第一行 `ED124_DIR="${ED124_DIR:-.rdflow/local/enterprise-delivery/ED-124/$(git rev-parse HEAD 2>/dev/null)}"` 表示外部传入优先、缺省为当前提交专属本地目录，不得改回写死的占位目录赋值：

```bash
ED124_DIR="${ED124_DIR:-.rdflow/local/enterprise-delivery/ED-124/$(git rev-parse HEAD 2>/dev/null)}"
python3.12 - "$ED124_DIR" <<'PY'
import json, os, sys
base = sys.argv[1].strip() if len(sys.argv) > 1 else ""
if not base:
    sys.exit(2)
FORB = {"password", "secret", "token", "credential", "credentials", "api_key", "question_text", "answer", "answers", "score", "scores"}
SK = {"scoring_party_ref", "scoring_provider_ref", "question_mapping_ref", "extra_skill_pack_ref", "skill_pack_purpose_ref", "extra_skill_pack_status", "spec_ref", "status", "missing"}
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
try:
    with open(os.path.join(base, "scoring-inputs.json"), encoding="utf-8") as f:
        r = json.load(f)
except Exception:
    sys.exit(2)
if not isinstance(r, dict):
    sys.exit(2)
if has_forbidden(r):
    sys.exit(1)
pack_status = r.get("extra_skill_pack_status")
pack_ref = r.get("extra_skill_pack_ref")
pack_purpose = r.get("skill_pack_purpose_ref")
pack_ok = (
    (pack_status == "present" and ns(pack_ref) and ns(pack_purpose))
    or (pack_status == "absent_confirmed" and ns(pack_ref) and ns(pack_purpose) and pack_ref == pack_purpose)
)
missing = r.get("missing")
ok = (
    set(r) == SK
    and ns(r.get("scoring_party_ref")) and ns(r.get("scoring_provider_ref"))
    and ns(r.get("question_mapping_ref")) and ns(r.get("spec_ref"))
    and pack_ok
    and r.get("status") == "ready"
    and isinstance(missing, list) and len(missing) == 0
)
sys.exit(0 if ok else 2)
PY
```

- 通过标准：实施阶段清单写毕、`ED124_DIR` 指向同目录且脚本退出码 0 后，还须验收人人工查证全部引用原件（无包分支下须查证两字段同值引用确为无包书面确认，见第 4 节边界）并独立复跑同一脚本块退出码 0，才按 C-01 记 `passed` 并解除 ED-122 对本规划的依赖等待；退出码 2 记 `blocked`，1 记 `failed`。本次起草阶段只要求 `check-plan` 退出码 0，判定脚本因无记录退出码 2 是预期 blocked，不是起草失败，不得为使退出码为 0 而补造引用值。责任按角色记录即可，不以责任人实名缺失新增阻塞。

## 8. 回滚方式

删除本地目录 `.rdflow/local/enterprise-delivery/ED-124/` 即回到无记录状态；产品代码、台账和外部确认原件零改动，无开关和迁移回滚对象。起草阶段回滚即删除本规划一个文件。

## 9. 越界边界（no-scope-creep）

```text
.rdflow/local/enterprise-delivery/ED-124/**
```

- 不得碰的文件或函数：`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/items/enterprise-delivery.json`、`research/enterprise-delivery/brief.md`、`research/enterprise-delivery/gap_analysis.md`、`research/enterprise-delivery/source_notes.md`、`research/enterprise-delivery/proposal.md`，以及 `agenticx/`、`desktop/`、`enterprise/apps/` 全部产品文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划修订阶段只改本文件，不激活、不启动服务、不提交。
