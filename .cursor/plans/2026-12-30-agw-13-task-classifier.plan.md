# AGW-13 任务场景识别

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw13-taskclass`，提交 `41d8a3172`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关新增独立包 `internal/taskclass`，对一次聊天补全请求给出任务类别、复杂度、置信度和来源；默认走本地规则，可选小模型只在规则置信度低且环境变量配齐时调用，超时或失败回退规则结果。本期不接入虚拟模型选路。

## 2. 根因与证据

对应主规划 B-01 与 AGW-13。五种互斥路由规则里，任务场景依赖分类结果，但仓库里还没有分类包。AGW-11 将消费本包输出；本期只交付分类器本身。

主规划 AGW-13 原文要点：输出类别（编码、数据、对话、写作、其他）、复杂度（简单、复杂）、置信度和来源；默认本地规则（代码块、工具定义、上下文长度、关键词）；可选小模型只在规则置信度低时调用，超时后走规则结果；仓库内放中英文标注样本并输出混淆矩阵。主规划 AGW-11 FR-1：五种互斥规则为权重、优先级、成本、时延、任务场景，任务场景的分类由 AGW-13 提供。

主规划 AGW-13 FR-3（小模型调用走同一套授权、策略和计量，且不能再次触发任务场景路由）与 FR-4（规则重叠时禁止保存；未命中时在通过过滤的候选里均分）属于网关链路与虚拟模型配置，本期不实施，留给 AGW-11 合并。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 仓库内没有 `taskclass` 包，也没有任务场景分类调用 | 全仓检索 `taskclass` / `TaskScene` 无命中 | 无 |
| 虚拟模型目前只做权重与优先级排序，不读任务类别 | `enterprise/apps/gateway/internal/virtualmodel/plan.go` `Plan` | 38 至 82 |
| 聊天请求已有 `Messages`、`Tools`、`System`，可供规则抽取特征 | `enterprise/apps/gateway/internal/openai/types.go` `ChatCompletionRequest` | 31 至 48 |
| 消息正文用 `ContentText` 从字符串或数组取出纯文本 | `enterprise/apps/gateway/internal/openai/content.go` `ContentText` | 10 至 40 |
| 转发层按虚拟名取目标顺序，尚未按场景改写候选 | `enterprise/apps/gateway/internal/relay/executor.go` `virtualPlan`、`Complete` | 90 至 114 |

## 3. In scope / Out of scope

### In scope

- 新建 `enterprise/apps/gateway/internal/taskclass/`：`Category`、`Complexity`、`Result`、`Classifier`、`RulesClassifier`、可选 HTTP 小模型分类器与混合分类器。
- 中英文规则：代码围栏与代码块、工具定义、上下文长度与轮次、SQL/数据关键词、写作关键词、对话关键词。
- `testdata` 中英文标注样本不少于 30 条，覆盖五类与两档复杂度；测试打印混淆矩阵并断言准确率阈值。
- 环境变量配齐端点、密钥、模型时才启用 HTTP 分类；未配置时零网络请求。

### Out of scope

- 不集成到 `virtualmodel` / `relay`，不改选路，不改 `server`。
- 不实现主规划 AGW-13 FR-3：小模型调用不接入授权、策略、计量，也不处理「分类请求再次触发任务场景路由」。
- 不实现主规划 AGW-13 FR-4：规则重叠禁止保存、未命中候选均分，归 AGW-11。
- 不改管理台、快照 schema、虚拟模型编辑页。
- 不对外承诺准确率或节省比例（主规划 AGW-13 AC 与第 9 节非目标）。

## 4. 契约引用

实现 C-02 的任务场景输入部分：分类器输出供后续路由规则使用。K-2 选模顺序中的「路由规则」一步将来读取本包 `Result`；本期不改选模顺序本身。C-04 上线开关不在本期：分类包默认可被调用，是否用于选路由 AGW-11 决定。

字段与取值写死如下，后续集成不得改名：

- `Category`：`coding`、`data`、`chat`、`writing`、`other`
- `Complexity`：`simple`、`complex`
- `Result.Source`：`rule` 或 `model`
- `Result.Confidence`：闭区间 `[0, 1]`

### 关键决策与不变量

- 默认分类器是 `RulesClassifier`：不读环境变量、不发网络、结果可复现。
- HTTP 分类器只在 `GATEWAY_TASKCLASS_ENDPOINT`、`GATEWAY_TASKCLASS_API_KEY`、`GATEWAY_TASKCLASS_MODEL` 三个环境变量去空白后都非空时启用。缺任一变量时 `NewFromEnv` 返回纯规则分类器，且测试用的假服务器收不到请求。
- 混合分类器先跑规则。规则 `Confidence >= 0.60` 时直接返回规则结果，不发 HTTP。低于 0.60 且 HTTP 已启用时才调用小模型。
- HTTP 超时缺省 800 毫秒，可由 `GATEWAY_TASKCLASS_TIMEOUT_MS` 覆盖；超时、非 2xx、JSON 无法解析、类别或复杂度不在枚举内，一律回退规则结果，`Source` 仍为 `rule`。
- 密钥只从 `GATEWAY_TASKCLASS_API_KEY` 读取，不写进代码、样本或日志。
- 规则打分优先级：代码围栏或明显代码块 → `coding`；否则 SQL/数据关键词占优 → `data`；否则写作关键词占优 → `writing`；否则短问候或闲聊 → `chat`；否则 `other`。工具定义存在时，若没有更强的数据或写作信号，归 `coding`。
- 复杂度：总文本 rune 数 `>= 1200`，或 user 轮次 `>= 4`，或 `len(Tools) > 0`，或代码围栏内行数 `>= 15`，或命中复杂提示词（`step by step`、`分步`、`架构`、`多表`、`迁移方案`）任一成立则为 `complex`，否则 `simple`。
- 语料类别准确率阈值 `0.85`，复杂度准确率阈值 `0.75`。样本按规则可判定的明确请求编写，阈值按该样本集可达水平设定，不对外宣传。

## 5. 改动清单

### T-1 类型与分类接口

- 位置：新建 `enterprise/apps/gateway/internal/taskclass/types.go`、`classifier.go`。仓库当前没有该目录。
- 改之前：无类型、无接口。
- 改之后：

```go
type Category string
const (
    CategoryCoding  Category = "coding"
    CategoryData    Category = "data"
    CategoryChat    Category = "chat"
    CategoryWriting Category = "writing"
    CategoryOther   Category = "other"
)
type Complexity string
const (
    ComplexitySimple  Complexity = "simple"
    ComplexityComplex Complexity = "complex"
)
const (
    SourceRule  = "rule"
    SourceModel = "model"
)
type Result struct {
    Category   Category
    Complexity Complexity
    Confidence float64
    Source     string
}
type Classifier interface {
    Classify(req openai.ChatCompletionRequest) Result
}
```

`Confidence` 超出 `[0,1]` 时由实现夹紧。未知类别不得从规则分类器返回。

### T-2 本地规则分类器

- 位置：新建 `rules.go`、`features.go`。特征从 `req.System`、每条 `Messages[i]` 的 `openai.ContentText(Content)`、以及 `Tools[i].Function.Name/Description` 拼接。
- 改之前：无规则实现。
- 改之后：`RulesClassifier` 实现 `Classifier`，`Source` 恒为 `rule`。代码围栏判定：文本含行首或行内的 ` ``` ` 或 `~~~`。关键词大小写不敏感，中英文各一组，完整列表如下。

编码 EN：`func `、`def `、`class `、`import `、`package `、`console.log`、`stack trace`、`null pointer`、`compile`、`refactor`、`unit test`、`syntax error`、`exception`、`pull request`
编码 ZH：`编译`、`重构`、`报错`、`堆栈`、`空指针`、`单元测试`、`函数`、`代码审查`、`调试`、`这段代码`

数据 EN：`select `、`insert `、`update `、`delete from`、`join `、`group by`、`order by`、`sql`、`csv`、`dataframe`、`pivot`、`aggregate`、`dataset`
数据 ZH：`查询`、`统计`、`聚合`、`报表`、`数据集`、`数据表`、`字段`、`去重`、`透视`、`同比`、`环比`

写作 EN：`rewrite`、`polish`、`proofread`、`translate`、`summarize`、`draft an email`、`blog post`、`paraphrase`、`proofread`
写作 ZH：`润色`、`改写`、`翻译`、`摘要`、`写一封`、`邮件`、`公文`、`扩写`、`缩写`、`文案`

对话 EN：`hello`、`hi `、`how are you`、`thanks`、`good morning`、`what's up`
对话 ZH：`你好`、`在吗`、`谢谢`、`早上好`、`聊聊`、`今天天气`

置信度：代码围栏 `0.92`；工具定义且无更强数据/写作信号 `0.88`；单一类别关键词命中且领先第二名至少 1 次 `0.84`；仅弱问候 `0.80`；两类关键词并列 `0.50`；无信号 `0.40` 且类别 `other`。

### T-3 HTTP 小模型与混合分类器

- 位置：新建 `http.go`、`hybrid.go`。HTTP 客户端只用标准库 `net/http`。
- 改之前：无网络分类。
- 改之后：`HTTPClassifier` 向端点 POST chat completions JSON：`model` 取环境变量，`temperature` 为 0，system 要求只返回 `{"category":"...","complexity":"...","confidence":0.0}`，user 为截断到 4000 rune 的对话文本。端点若不以 `/chat/completions` 结尾则追加该路径。请求头 `Authorization: Bearer <API_KEY>`。`HybridClassifier` 持有规则分类器与可选 HTTP 分类器。`NewFromEnv()` 在三变量齐全时返回混合分类器，否则返回 `RulesClassifier`。`NewFromEnv` 是唯一读环境变量的入口；`RulesClassifier.Classify` 不读环境。

### T-4 标注语料与混淆矩阵

- 位置：新建 `testdata/samples.json` 与 `corpus_test.go`。
- 改之前：无样本。
- 改之后：JSON 数组，每条含 `id`、`lang`（`zh` 或 `en`）、`category`、`complexity`、`request`（可反序列化为 `openai.ChatCompletionRequest`）。总数 `>= 30`，五类都出现，两档复杂度都出现，中英文都出现。`TestCorpusAccuracyAndConfusionMatrix` 加载样本，用 `RulesClassifier` 逐条分类，用 `t.Log` 打印类别混淆矩阵与复杂度混淆矩阵，断言类别准确率 `>= 0.85`、复杂度准确率 `>= 0.75`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 调用方拿到一次分类结果，THEN `Result` 含五类之一、两档复杂度之一、`[0,1]` 置信度，以及 `rule` 或 `model` 来源。
  - AC-1.1 [result-fields]：`RulesClassifier` 对一条普通请求返回的字段落在枚举内，`Source` 为 `rule`，`Confidence` 在 `[0,1]`。
- **FR-2**：WHEN 请求带代码围栏、SQL 语句、写作指令、问候语、或无法归类的事务请求，THEN 规则分类器分别给出 `coding`、`data`、`writing`、`chat`、`other`。
  - AC-2.1 [coding-fence]：用户消息含 markdown 代码围栏时类别为 `coding`，置信度 `>= 0.90`。
  - AC-2.2 [data-sql]：用户消息含 `SELECT ... FROM` 且无代码围栏时类别为 `data`。
  - AC-2.3 [writing-keywords]：用户消息为「请润色下面这段文案」时类别为 `writing`。
  - AC-2.4 [chat-greeting]：用户消息为「你好」时类别为 `chat`。
  - AC-2.5 [other-unmatched]：用户消息为「帮我订一张明天去上海的票」时类别为 `other`。
  - AC-2.6 [tools-coding]：请求 `Tools` 非空且用户只说「continue」时类别为 `coding`。
- **FR-3**：WHEN 请求很短且轮次少，THEN 复杂度为 `simple`；WHEN 上下文很长或轮次多或带工具，THEN 复杂度为 `complex`。
  - AC-3.1 [simple-short]：单轮短问候的复杂度为 `simple`。
  - AC-3.2 [complex-long]：拼接后 rune 数 `>= 1200` 的请求复杂度为 `complex`。
- **FR-4**：WHEN 三个任务分类环境变量未配齐，THEN 不发 HTTP；WHEN 配齐且规则置信度低于 `0.60`，THEN 调用小模型；WHEN 小模型超时或失败，THEN 回退规则结果。
  - AC-4.1 [http-unconfigured-no-request]：环境变量为空时 `NewFromEnv` 分类一条低置信请求，假服务器请求计数为 0，`Source` 为 `rule`。
  - AC-4.2 [http-high-confidence-skip]：环境变量配齐且规则对代码围栏给出高置信时，假服务器请求计数为 0。
  - AC-4.3 [http-low-confidence-call]：环境变量配齐且规则置信度低于 `0.60` 时，假服务器收到 1 次请求，成功解析后 `Source` 为 `model`。
  - AC-4.4 [http-timeout-fallback]：假服务器睡眠超过超时时间，结果与纯规则分类一致且 `Source` 为 `rule`。
  - AC-4.5 [http-failure-fallback]：假服务器返回 500，结果与纯规则分类一致且 `Source` 为 `rule`。
- **FR-5**：WHEN 用仓库内中英文标注样本评估规则分类器，THEN 测试输出混淆矩阵，类别准确率不低于 `0.85`，复杂度准确率不低于 `0.75`，样本数不少于 30。
  - AC-5.1 [corpus-coverage]：样本数 `>= 30`，五类、两档复杂度、中英文均至少各有 1 条。
  - AC-5.2 [corpus-accuracy]：规则分类器在该语料上的类别准确率 `>= 0.85` 且复杂度准确率 `>= 0.75`，并用 `t.Log` 打出两份混淆矩阵。
- **FR-6**：WHEN 规则分类器处理同一请求，THEN 不读取环境变量、不发起网络请求，多次分类结果相同。
  - AC-6.1 [rules-ignore-env]：设置 `GATEWAY_TASKCLASS_ENDPOINT`、`GATEWAY_TASKCLASS_API_KEY`、`GATEWAY_TASKCLASS_MODEL` 后，规则分类结果与未设置时逐字段相等。
- **NFR-1**：HTTP 分类器的密钥只来自环境变量；源码与样本中不出现真实密钥。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | result-fields | REQ | T-1 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestResultFieldsFromRules | 类别与复杂度在枚举内，Source 为 rule，Confidence 在 0 到 1 |
| AC-2.1 | coding-fence | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesCodingFence | 类别 coding 且 Confidence >= 0.90 |
| AC-2.2 | data-sql | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesDataSQL | 类别 data |
| AC-2.3 | writing-keywords | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesWritingKeywords | 类别 writing |
| AC-2.4 | chat-greeting | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesChatGreeting | 类别 chat |
| AC-2.5 | other-unmatched | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesOtherUnmatched | 类别 other |
| AC-2.6 | tools-coding | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesToolsLeanCoding | 类别 coding |
| AC-3.1 | simple-short | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesSimpleShort | 复杂度 simple |
| AC-3.2 | complex-long | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesComplexLong | 复杂度 complex |
| AC-4.1 | http-unconfigured-no-request | REQ | T-3 | enterprise/apps/gateway/internal/taskclass/http_test.go::TestHTTPUnconfiguredNeverRequests | 假服务器请求数为 0 且 Source 为 rule |
| AC-4.2 | http-high-confidence-skip | REQ | T-3 | enterprise/apps/gateway/internal/taskclass/http_test.go::TestHybridSkipsHTTPWhenConfident | 假服务器请求数为 0 |
| AC-4.3 | http-low-confidence-call | REQ | T-3 | enterprise/apps/gateway/internal/taskclass/http_test.go::TestHybridCallsHTTPWhenLowConfidence | 假服务器请求数为 1 且 Source 为 model |
| AC-4.4 | http-timeout-fallback | REQ | T-3 | enterprise/apps/gateway/internal/taskclass/http_test.go::TestHybridTimeoutFallsBackToRules | 结果等于规则结果且 Source 为 rule |
| AC-4.5 | http-failure-fallback | REQ | T-3 | enterprise/apps/gateway/internal/taskclass/http_test.go::TestHybridFailureFallsBackToRules | 结果等于规则结果且 Source 为 rule |
| AC-5.1 | corpus-coverage | REQ | T-4 | enterprise/apps/gateway/internal/taskclass/corpus_test.go::TestCorpusCoverage | 样本不少于 30 且五类两档复杂度中英文都出现 |
| AC-5.2 | corpus-accuracy | REQ | T-4 | enterprise/apps/gateway/internal/taskclass/corpus_test.go::TestCorpusAccuracyAndConfusionMatrix | 类别准确率 >= 0.85 且复杂度准确率 >= 0.75，日志含混淆矩阵 |
| AC-6.1 | rules-ignore-env | REQ | T-2 | enterprise/apps/gateway/internal/taskclass/rules_test.go::TestRulesClassifierIgnoresEnv | 设置环境变量前后分类结果逐字段相等 |

## 7. 测试命令

在仓库根目录执行。无需外部模型服务；HTTP 用例使用进程内假服务器。

```bash
cd enterprise/apps/gateway && go test ./internal/taskclass/... -count=1 -v && go vet ./internal/taskclass/...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/taskclass/... -count=1 -v && go vet ./internal/taskclass/...`

## 8. 回滚方式

删除 `enterprise/apps/gateway/internal/taskclass/` 即可。本期未接入选路，回滚不影响现有虚拟模型权重与优先级行为。若已配置 `GATEWAY_TASKCLASS_*`，删除包后这些变量不再被读取。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/taskclass/**
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/virtualmodel/`、`enterprise/apps/gateway/internal/relay/`、`enterprise/apps/gateway/internal/server/`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 主规划 AGW-13 FR-3 要求小模型走授权、策略和计量，并禁止分类请求再次触发任务场景路由。这需要接入 `server`/`relay`，留给 AGW-11 合并。
- 主规划 AGW-13 FR-4 的规则重叠校验与未命中均分属于虚拟模型配置与选路，留给 AGW-11。
