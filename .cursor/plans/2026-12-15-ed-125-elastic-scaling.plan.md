# ed-125-elastic-scaling

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `6b14b181cf8cf1b4e158a2040c3781506218b646`，2026-12-15（主规划基线为 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，见主规划第 1 节依据行）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关弹性扩缩只做离线可核验部分：新增纯离线检查器机器核对已落盘的网关 Deployment/HPA 清单不变量，并只在读到已授权的脱敏观测记录、记录中的完整提交 SHA 与命令外部传入的预期 SHA 相符、扩前扩后期望副本数均落在真实 HPA 范围内、扩前后就绪副本数均对账且实际增加、全部就绪副本策略状态为 `applied`、请求计数对账无失败、且独立验收人核实记录来源与同一轮负载/自动伸缩事件齐备后，才给出整项完成结论；离线测试通过只是局部条件，清单存在、副本数写在配置里、`source` 字符串像授权导出、或人工改期望副本数，均永远不冒充自动伸缩实测，网关副本数永远不冒充执行节点数。

## 2. 根因与证据

对应主规划差距 **G-04**（目标环境依赖与模型调用待实证，主规划第 1.2 节；主规划第 1.1 节「运行环境」行已把 `enterprise/deploy/gateway/deployment.yaml` 的 replicas 列为「有」但仅是配置）。ED-125 在主规划子规划清单中属 W1b 独立项（主规划第 8 节 W1b 行），且 W2 的 ED-007 等「005 和 125 双执行节点」（主规划第 8 节 W2 行）——本规划只为 ED-007 备齐网关侧的区分与证据形状，不交付双执行节点本身。

`../wave0/06.md` 第 26 行（ED-125 行，B 需补）与 `../wave0/06-review.md` 第 5 行复核结论有三处口径差异，**复核优先**，本规划按复核后的事实写：

1. 不是「只有 HPA 样例」：`deployment.yaml:9` 已声明 `replicas: 2`，`hpa.yaml:6-13` 的 `scaleTargetRef` 指向同名 Deployment，范围 2–10、CPU 目标 70%（`hpa.yaml:14-20`）。
2. 验收不要求扩至上限，但扩前、扩后期望副本数必须均落在真实 HPA 范围（`hpa.yaml:12-13` 的 2–10）内，扩前、扩后就绪副本数必须各自对账且扩后实际大于扩前；记录口径定死为「负载前后就绪副本、扩缩过程和请求结果」（复核第 5 行、`06.md` 第 26 行场景同此）。
3. 「另为 007 准备双执行节点，网关多副本不能代替执行节点」（复核第 5 行）；ED-129 单验断网安装，不与 ED-125 互相阻塞（复核第 5 行对 `06.md` 第 26 行依赖注记的修正）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 网关 Deployment 声明双副本：`spec.replicas: 2`；选择器与模板标签同为 `app.kubernetes.io/name: agenticx-gateway`；容器名 `gateway`、端口名 `http` 8088；资源 `requests cpu 250m/memory 256Mi`、`limits cpu "2"/memory 1Gi`；就绪探针 `/readyz`、存活探针 `/healthz`；运行目录卷 `runtime` 为 `emptyDir: {}`（每副本各一份，不共享），配置卷 `gateway-config` 为 `configMap` 且 `optional: true` | `enterprise/deploy/gateway/deployment.yaml`：`spec.replicas`、`spec.selector.matchLabels`、`spec.template.metadata.labels`、`containers[0].resources`、`runtime` 卷 | 9；10-13；14-20；80-85；91-99 |
| HPA 与 Deployment 同名绑定：`apiVersion: autoscaling/v2`、`kind: HorizontalPodAutoscaler`、`metadata.name: agenticx-gateway`、`scaleTargetRef {apiVersion: apps/v1, kind: Deployment, name: agenticx-gateway}`；`minReplicas: 2`、`maxReplicas: 10`；CPU `Utilization averageUtilization: 70`；自定义指标 `agx_gateway_active_streams` 整段被注释（未启用）；`behavior.scaleUp` 稳定窗口 60 秒、Percent 100/60 秒，`scaleDown` 稳定窗口 300 秒、Percent 50/60 秒 | `enterprise/deploy/gateway/hpa.yaml`：`scaleTargetRef`、`spec.minReplicas/maxReplicas`、`spec.metrics[0]`、注释块、`spec.behavior` | 1-5；6-11；12-13；14-20；21-28；29-41 |
| Service 为 ClusterIP，`selector` 同上标签，端口 8088，无 `sessionAffinity` 字段——即清单层未声明会话粘性；是否可无粘性横扩不能由清单断言，靠观测记录与 `applied` 状态证明 | `enterprise/deploy/gateway/service.yaml`：`spec.selector`、`spec.ports` | 8-17 |
| 参数参考文件与清单数值同源但各写一份，本规划要机器核对两者不漂移：`replicaCount: 2`、`hpa.enabled: true`、`hpa.minReplicas: 2`、`hpa.maxReplicas: 10`、`hpa.targetCPUUtilizationPercentage: 70`、自定义指标 `enabled: false` | `enterprise/deploy/gateway/values.example.yaml`：`replicaCount`、`hpa` 块 | 8；23-30 |
| 本目录清单为 plain YAML（非 Helm 渲染产物），README 给出的应用命令为 `kubectl apply -f deployment.yaml -f service.yaml -f hpa.yaml`，并声明 CPU 70% 为默认扩缩方式、自定义指标需 Prometheus Adapter——本规划禁止实际执行该命令（见第 3 节 Out of scope），仅引用其口径 | `enterprise/deploy/gateway/README.md`：「应用清单」命令块、「HPA」节 | 19-23；35-37 |
| 既有 lint 脚本有两条与本规划离线约束冲突的行为，原样保留不改、实施时明确不用：其一 PyYAML 未安装时打印提示后 `sys.exit(0)` 静默放行（漏检也报成功）；其二无 kubeconform 时以 `kubectl cluster-info` 探测集群并跑 `kubectl apply --dry-run=client`（会打到集群配置） | `enterprise/deploy/gateway/lint-manifests.sh`：`yaml_syntax_check()`、kubeconform/kubectl 分支 | 13-26（静默放行在 17-19）；28-38 |
| 副本策略状态分类是既有冻结语义，本规划观测记录的 `policy_status` 枚举逐字复用：`applied`（心跳新鲜且 policy 域版本等于发布版本且无域错误）/`pending`（版本不一致或任一域有错误）/`offline`（`lastSeenAt` 超过 `REPLICA_OFFLINE_AFTER_MS = 2 * 60 * 1000` 或时间戳非法），离线优先于未生效 | `enterprise/apps/admin-console/src/lib/gateway-replica-status.ts`：`REPLICA_OFFLINE_AFTER_MS`、`classifyReplica()`；`enterprise/apps/admin-console/src/app/api/admin/gateway-instances/route.ts`：`GET` handler（权限 `provider:read`，按租户 `publishId` 排序拼 `publishedPolicyVersion` 后对每实例调 `classifyReplica`） | ts 1、3、16-35；route 11、15-31 |
| compose 侧是手工双实例不是弹性：`gateway-a`、`gateway-b` 两个独立 service 同镜像同环境、共享卷 `gateway_runtime`；经 nginx 的流量由 `least_conn` 分发到两实例；但门户 `GATEWAY_COMPLETIONS_URL` 缺省、后台 `GATEWAY_BASE_URL`/`GATEWAY_INTERNAL_BASE_URL` 缺省、执行侧 `MA_RUNTIME_GATEWAY_URL` 缺省均直指 `gateway-a:8088` 单点，不经 nginx——compose 路径的「双份」既非 HPA 扩缩也非全路径负载均衡 | `enterprise/deploy/docker-compose/prod.yml`：`gateway-a`、`gateway-b`、`GATEWAY_COMPLETIONS_URL`、`GATEWAY_BASE_URL`、`MA_RUNTIME_GATEWAY_URL`；`enterprise/deploy/nginx/gateway.conf`：`upstream gateway_backend` | prod 27、53、88、116-117、149；conf 16-19 |
| 执行节点与网关副本不是一回事，代码为证：prod compose 中托管执行运行时 `agent-runtime` 是单个 service（`profiles: ["managed-agents"]`），无 `replicas`、无 HPA、无双实例；`enterprise/deploy/docker-compose/*.yml` 全文无 `replicas` 键（`06.md` 第 26 行同判）。网关副本数为 2 不改变执行节点数为 1 的事实 | `enterprise/deploy/docker-compose/prod.yml`：`agent-runtime` service | 139-160 |
| 既有测试只覆盖状态分类：`classifyReplica` 三态、离线阈值边界、发布版本拼接；无任何清单不变量测试、无观测记录形状校验、无「配置通过不得冒充实测」的机器判据 | `enterprise/apps/admin-console/src/lib/gateway-replica-status.test.ts`：`describe("gateway replica status")` 全部用例 | 16-84 |
| 网关镜像以 `:latest` + `imagePullPolicy: IfNotPresent` 引入（`deployment.yaml:24-25`），标签本身不证明各副本同版本；故观测记录逐副本带 `image_digest`（存在时），不一致即实测失败，不得以标签相同放行 | `enterprise/deploy/gateway/deployment.yaml`：`containers[0].image/imagePullPolicy` | 24-25 |

缺口归纳：清单不变量无人机检（改一名标签、改 min 大于 desired、删 resources.requests 都会让 HPA 静默失效）；「实测通过」无冻结的记录形状（谁采、何时采、扩容前后就绪数、逐副本策略状态、请求计数全缺位时无法判定）；ED-007 拿网关副本数充执行节点数的误读没有任何机器拦截。本规划补这三样，不改任何清单数值、不碰集群。

## 3. In scope / Out of scope

### In scope

- 新增离线检查器 `enterprise/deploy/gateway/check_elastic_scaling.py`：纯本地文件读取（清单三件 + `values.example.yaml` + 一份已授权脱敏观测记录 JSON），预期完整提交 SHA 只由命令行 `--expected-commit` 外部传入（检查器自身不执行 `git`），输出配置结论与实测结论分离的 JSON，退出码三态（0 通过 / 1 失败 / 2 阻断）。见 §5.1 的完整契约与伪代码。
- 新增测试 `tests/test_gateway_elastic_scaling_offline.py`：对仓库内真实清单跑不变量断言，并以 `tmp_path` 合成观测记录覆盖通过、阻断、失败、执行节点不计数、不联网五类判定。合成记录仅存在于测试临时目录，不落仓库、不冒充任何真实观测。
- 修改 `enterprise/deploy/gateway/README.md` 的「HPA」与「验证」两节：写清网关副本与执行节点的区别、配置结论与实测结论的分离口径、离线检查器的用法与退出码。不改既有命令块的其余内容。

### Out of scope

- 一切集群操作：不执行 `kubectl apply`、不扩缩任何 Deployment、不发任何流量做压测、不联网拉镜像、不部署到任何环境。本规划的全部验证均为本地离线文件核对；真实负载下的扩缩观测记录由规划外已授权流程产生后，本检查器只读取不产生。
- 修改 `deployment.yaml`、`hpa.yaml`、`service.yaml`、`values.example.yaml` 的任何数值或字段（只读输入；如实施中发现清单本身有错，停下向用户报告，不在本规划内顺手改）。
- 为 admin-console、web-portal、agent-runtime 新增副本或 HPA 定义：执行节点双份属 ED-007 范围，本规划只在结论里显式打出 `execution_nodes_status: "not-assessed-by-ed-125"` 并拦截「以网关副本充执行节点」的误读。
- compose 路径改造：`gateway-a` 直指单点的缺省项（prod.yml 88、116-117、149 行）只记录为证据，不在本规划内改线；是否收敛为经 nginx 上游属另一立项决定。
- 修改 `classifyReplica`、`gateway-instances` 路由及其既有测试的任何语义；本规划的 `policy_status` 只是复用其枚举字符串做记录校验。
- 修改 `lint-manifests.sh`（含其静默放行与集群探测分支）：只在 README 与本规划中声明离线验证不走这两条分支。
- ED-129 离线安装包：单验、不与本项互相阻塞（复核第 5 行），本规划不做镜像导出/导入。
- 主规划第 3.2 节非目标中与本项相关的条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以替身冒充实测（本规划的合成观测只测检查器判定逻辑，本身永不计入实测通过）、不预建原生应用。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02（跨端任务记录属 W1b 联验与 ED-007 前置链，本项不产出任务旁文件）。

- **C-01 交付记录**：证据落本地 `.rdflow/local/enterprise-delivery/ED-125/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录、不覆写。本规划的检查器不直接写 `result.json`（那是验收人按 C-01 落盘的职责），检查器输出的 `config_status`/`measured_status` 与退出码是验收人填 `status`/`reason` 的输入。整项记 `passed` 还须满足检查器之外的独立验收：验收人（非实施者）核对观测记录的来源登记条目可查（`provenance.register_ref` 与 `provenance.exporter_ref` 对应真实授权导出链）、负载窗与伸缩事件属同一轮（`scaling_event.load_ref` 与 `requests.window_ref` 相等且 `captured_at` 落在事件时间窗内）、且触发方式为自动伸缩而非人工改期望副本数；任一核实失败填 `blocked`（来源或同一轮关系无法证实）或 `failed`（核实出人工调整冒充自动伸缩），不得因检查器退出 0 就记 `passed`。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`；不得存凭据或原始业务数据。本规划的观测记录文件基名（仅文件名，不含绝对路径）即 `sample_ref` 的候选值；`runtime_ref` 只写脱敏别名（例如 `ed125-gateway-obs-01`），禁止真实集群名、命名空间真名、节点名、IP、域名。
- **冻结枚举（逐字复用既有代码）**：`policy_status` 只取值 `"applied" | "pending" | "offline"`，语义同 `gateway-replica-status.ts` 的 `classifyReplica`（§2 表）；检查器退出码与 C-01 `status` 的对应关系：检查器退出 0 且实测结论为通过才可填 `passed`，断言不符填 `failed`、填 `reason` 写明哪条不变量或观测断言失败，其余一切（缺 PyYAML、缺观测文件、观测字段缺失、未记录到扩容事件）填 `blocked`。
- **观测记录形状（本规划新增冻结契约，字段名定死）**：

```json
{
  "record_ref": "ed125-gateway-obs-01",
  "source": "authorized-export",
  "captured_at": "2026-12-15T08:00:00+08:00",
  "commit": "6b14b181cf8cf1b4e158a2040c3781506218b646",
  "provenance": {
    "exporter_ref": "ed125-authorized-exporter-01",
    "register_ref": "ed125-observation-register-01"
  },
  "scaling_event": {
    "event_ref": "ed125-hpa-event-01",
    "trigger": "autoscaling-hpa",
    "load_ref": "ed125-load-window-01",
    "started_at": "2026-12-15T08:00:00+08:00",
    "observed_at": "2026-12-15T08:05:00+08:00"
  },
  "gateway": {
    "deployment": "agenticx-gateway",
    "desired_replicas_before": 2,
    "ready_replicas_before": 2,
    "desired_replicas_after": 3,
    "ready_replicas_after": 3,
    "replicas": [
      {"replica_ref": "gw-r1", "ready": true, "policy_status": "applied", "image_digest": "sha256:<64位十六进制>"}
    ],
    "requests": {"window_ref": "ed125-load-window-01", "total": 1, "succeeded": 1, "failed": 0}
  },
  "execution_nodes": {
    "gateway_replicas_substitute": false,
    "agent_runtime_replica_refs": []
  }
}
```

字段口径：`record_ref` 非空字符串脱敏别名；`source` 恒为 `"authorized-export"`（写别的值记 `blocked`，但该字符串本身不证明来源真实性，来源真实性由独立验收核对 `provenance` 登记链，见上条）；`captured_at` 为带时区偏移的 RFC3339；`commit` 为 40 位小写十六进制完整 SHA，必须与命令行 `--expected-commit` 外部传入的预期 SHA（验收人以 `git rev-parse HEAD` 取得）逐字相等，不符记 `blocked`；`provenance.exporter_ref`、`provenance.register_ref` 均为非空字符串；`scaling_event.event_ref`、`scaling_event.load_ref` 均为非空字符串，`scaling_event.trigger` 恒为 `"autoscaling-hpa"`（`"manual-scale"` 等人为调整触发值记 `blocked`，不得判通过），`started_at`/`observed_at` 为带时区偏移的 RFC3339 且 `observed_at` 不早于 `started_at`，`captured_at` 须落在 `[started_at, observed_at]` 内；`gateway.deployment` 恒为 `"agenticx-gateway"`；四个副本数均为非负整数且扩前扩后期望值均须落在该次求值所用清单的真实 HPA 区间 `[minReplicas, maxReplicas]` 内；`replicas[].replica_ref` 非空且全记录内唯一，`ready` 为布尔，`policy_status` 取冻结枚举，`image_digest` 可缺省、出现时须为 `sha256:` 加 64 位小写十六进制；`requests.window_ref` 非空且必须等于 `scaling_event.load_ref`（同一轮负载的机器可检绑定），`requests.total/succeeded/failed` 均为非负整数。`execution_nodes` 可整块缺省；出现时 `gateway_replicas_substitute` 必须为 `false` 且 `agent_runtime_replica_refs` 为字符串数组——它只影响 §6 的执行节点结论字段，永不参与网关副本计数。

## 5. 改动清单

### 5.1 `enterprise/deploy/gateway/check_elastic_scaling.py`（新增离线检查器）

- 位置：新文件，顶层三函数 `load_gateway_manifests(deploy_dir)`、`evaluate(manifests, observation, expected_commit=None)`、`main(argv)`，辅助函数 `measured_reasons(obs, hpa_min, hpa_max, expected_commit)`；模块级常量 `EXIT_OK=0`、`EXIT_FAILED=1`、`EXIT_BLOCKED=2`、`COMMIT_RE=re.compile(r"^[0-9a-f]{40}$")`、`GATEWAY_DEPLOYMENT="agenticx-gateway"`、`POLICY_STATUSES={"applied","pending","offline"}`。导入仅限标准库 `argparse/json/pathlib/re/sys` 加 `yaml`（PyYAML）一个可选依赖；文件内不得出现 `subprocess`、`socket`、`urllib`、`http` 客户端、`kubectl`、`docker` 字样，不得以子进程方式调用 `git` 等任何外部命令（§6 FR-5 用源码扫描断言前列子串；预期 SHA 由调用方 shell 先执行 `git rev-parse HEAD` 再传入命令行参数，检查器自身不执行任何外部命令）。
- 改之前：无任何机器可执行的清单不变量检查；`lint-manifests.sh` 在无 PyYAML 时静默放行、在无 kubeconform 时打集群（§2 表 lint 行），都不满足离线可核验口径；「配置即实测」的误读靠人工阅读 README 拦截。
- 改之后（伪代码，实施时按此结构落地）：

```python
# 常量与错误口径:
#   ConfigError -> 退出 2 (blocked): PyYAML 未安装 / 清单文件缺失 / YAML 解析失败
#   根因: lint-manifests.sh 在 PyYAML 缺失时 exit 0 静默放行, 本检查器反其道定死为 2,
#         与 C-01「环境缺失记 blocked」一致; 测试以 monkeypatch 屏蔽 yaml 导入验证此分支.

def load_gateway_manifests(deploy_dir):
    docs = {name: yaml.safe_load((deploy_dir / name).read_text("utf-8"))
            for name in ("deployment.yaml", "hpa.yaml", "service.yaml", "values.example.yaml")}
    return docs

def config_reasons(m):  # m 为四份清单解析结果; 返回 reasons 列表, 空列表即配置结论通过
    dep, hpa, svc, vals = m["deployment.yaml"], m["hpa.yaml"], m["service.yaml"], m["values.example.yaml"]
    reasons = []
    # 1) 同名绑定: hpa.scaleTargetRef == {apiVersion: apps/v1, kind: Deployment, name: agenticx-gateway}
    #    且 dep.metadata.name == "agenticx-gateway" 且 svc.metadata.name == "agenticx-gateway"
    # 2) 标签对齐: dep.spec.selector.matchLabels 与 svc.spec.selector 均与 dep 的
    #    {app.kubernetes.io/name: agenticx-gateway} 相等, 且 dep.spec.template.metadata.labels 含该键值对
    # 3) 副本区间: hpa.spec.minReplicas <= dep.spec.replicas <= hpa.spec.maxReplicas, 且 min >= 1
    # 4) HPA 指标: hpa.spec.metrics 恰有一项 Resource/cpu/Utilization, 其 averageUtilization 为正整数;
    #    dep 容器 resources.requests.cpu 必须存在 (HPA 利用率分母, 缺失即扩缩永不触发)
    # 5) values 漂移: vals.replicaCount == dep.spec.replicas 且
    #    vals.hpa.minReplicas/maxReplicas/targetCPUUtilizationPercentage 与 hpa 对应字段逐一相等
    # 每条不符在 reasons 追加一条固定前缀的短语, 例如 "scale-target-mismatch:<实际 name>" / "hpa-range-inverted" /
    # "values-drift:replicaCount" / "missing-resource-requests-cpu"; 不抛异常, 收集全部再判定.
    return reasons

def measured_reasons(obs, hpa_min, hpa_max, expected_commit):
    # obs 为解析后的观测记录 dict; hpa_min/hpa_max 取自本次清单求值的真实 HPA;
    # expected_commit 为命令行外部传入的预期完整 SHA (调用方以 git rev-parse HEAD 取得);
    # 返回 (status, reasons), status in passed|failed|blocked.
    # 前置: expected_commit 缺失/为空/不匹配 COMMIT_RE -> ("blocked", ["expected-commit-missing-or-malformed"])
    # 先做形状与归属校验 (证据不齐记 blocked, 不是 failed):
    #   source != "authorized-export" / record_ref 为空 / captured_at 不是带偏移的 RFC3339 /
    #   commit 不匹配 COMMIT_RE / commit != expected_commit -> blocked "commit-mismatch:observation=<记录值>"
    #   provenance 整块缺失 或 exporter_ref/register_ref 任一为空 -> blocked "observation-shape:provenance.<字段名>"
    #   scaling_event 整块缺失 或 event_ref/load_ref 为空 / started_at|observed_at 不是带偏移的 RFC3339 /
    #   observed_at < started_at / captured_at 不在 [started_at, observed_at] 内
    #     -> blocked "observation-shape:scaling_event.<字段名>"
    #   scaling_event.trigger != "autoscaling-hpa" (含 "manual-scale" 人工调整触发)
    #     -> blocked "manual-scale-not-autoscaling"  # 人工改 desired 在此永远判不通过, 不依赖调用方诚实声明
    #   gateway.deployment != "agenticx-gateway" / 任一副本数字段不是非负整数 /
    #   replica_ref 重复或为空 / policy_status 不在冻结枚举 /
    #   image_digest 出现但不匹配 ^sha256:[0-9a-f]{64}$ / requests 三计数不全为非负整数 /
    #   requests.window_ref 为空 或 != scaling_event.load_ref -> blocked "observation-shape:requests.window_ref"
    #   -> ("blocked", ["observation-shape:<字段名>", ...])  # source 字符串只是形状字段, 真实性由独立验收核登记链
    # 再做断言 (值已成形但事实不符记 failed):
    #   扩前或扩后期望副本数不在 [hpa_min, hpa_max] 内
    #     -> failed "desired-out-of-hpa-range:before=<值>" 或 "desired-out-of-hpa-range:after=<值>"
    #   ready_replicas_before != desired_replicas_before -> failed "ready-before-mismatch"
    #   ready_replicas_after != sum(1 for r in replicas if r.ready) -> failed "ready-count-mismatch"
    #   ready_replicas_after != desired_replicas_after -> failed "ready-after-not-equal-desired"
    #   任一 ready 副本 policy_status != "applied" -> failed "replica-not-applied:<replica_ref>:<policy_status>"
    #   带 digest 的副本 digest 不全相同 -> failed "image-digest-mismatch"
    #   requests.total == 0 或 total != succeeded + failed 或 failed != 0 -> failed "request-counts:<三值>"
    #   execution_nodes 出现且 gateway_replicas_substitute is not False -> failed "gateway-substitutes-execution-nodes"
    # 最后判自动扩容事件 (形状、归属与断言全过才判):
    #   desired_after > desired_before 且 ready_after > ready_before -> ("passed", [])
    #   desired_after > desired_before 但 ready_after <= ready_before
    #     -> ("failed", ["ready-not-increased"])  # 期望已扩、就绪未增 = 自动伸缩未实际生效
    #   其余 (desired 未增) -> ("blocked", ["no-scale-up-event-recorded"])
    #     # 配置双副本、静态记录、人工改 desired 后无就绪增加的记录在此被拦
    ...

def evaluate(manifests, observation, expected_commit=None):
    cfg = config_reasons(manifests)
    config_status = "failed" if cfg else "passed"
    hpa = manifests["hpa.yaml"]["spec"]
    if observation is None:
        measured_status, m_reasons = "blocked", ["no-authorized-observation-supplied"]
    else:
        measured_status, m_reasons = measured_reasons(
            observation, hpa["minReplicas"], hpa["maxReplicas"], expected_commit)
    exec_status = "not-assessed-by-ed-125"  # 恒定输出; 执行节点计数永不进入 gateway 判定
    return {"config_status": config_status, "measured_status": measured_status,
            "execution_nodes_status": exec_status, "reasons": cfg + m_reasons}

def main(argv=None):
    # argparse: --deploy-dir (缺省为脚本所在目录) / --observation PATH (缺省 None) /
    #           --expected-commit SHA (缺省 None) / --require-measured (布尔开关)
    # 流程: 清单 load 失败 -> 打印 blocked 结果退出 2
    #       若 --require-measured: --observation 或 --expected-commit 缺失/为空 -> blocked 退出 2,
    #         不读任何默认路径、不猜记录位置; 观测文件不存在或不是合法 JSON -> blocked 退出 2.
    #       result = evaluate(manifests, observation, args.expected_commit); 单行 JSON 输出.
    #       config failed -> 1; 否则若 --require-measured 且 measured_status != "passed"
    #         -> (measured=="failed" 时 1, 否则 2); 其余 -> 0.
    # 无 --require-measured 且无观测文件时退出 0 只代表配置结论通过 (局部结果), measured_status 必为 blocked;
    # 带 --require-measured 退出 0 也只代表检查器判定通过, 整项 passed 仍须独立验收核来源 (见 §4 C-01 条).
```

- 为什么这样改：配置与实测两个结论字段分离、退出码三态对齐 C-01 的 `passed/failed/blocked`，从退出码层面堵死「清单写着 2 副本就报实测通过」；预期 SHA 只经命令行外部传入并逐字比对，记录缺失或 SHA 不符一律 `blocked`，检查器不替调用方猜提交号或记录路径；扩前扩后期望值先卡真实 HPA 区间、扩前后就绪数各自对账且严格递增，区间外或未增一律不判通过；人为改期望副本数的触发值在形状层即拒，`source` 字符串不承担真实性证明（见 §4 独立验收条）；`execution_nodes_status` 恒定字符串使任何下游汇总机械地无法把网关副本充作执行节点。

### 5.2 `tests/test_gateway_elastic_scaling_offline.py`（新增离线测试）

- 位置：新文件。模块顶部以 `importlib.util.spec_from_file_location` 载入 `enterprise/deploy/gateway/check_elastic_scaling.py` 为 `checker` 模块（脚本不在包内，不改 `sys.path`）；`REPO_ROOT = Path(__file__).resolve().parents[1]`，真实清单目录为 `REPO_ROOT / "enterprise/deploy/gateway"`；合成观测记录用 `tmp_path` 下的 JSON 文件加一个模块级工厂函数 `make_observation(**overrides)`，缺省值即 §4 冻结形状的合法同一轮自动扩容记录（`provenance` 两别名齐备、`scaling_event.trigger == "autoscaling-hpa"` 且时间窗自洽、`requests.window_ref` 等于 `scaling_event.load_ref`、before desired/ready 均 2、after desired/ready 均 3 且全 `ready` 全 `applied` 同 digest、`requests {total: 3, succeeded: 3, failed: 0}`、`commit` 用 40 位 `1` 填充的假 SHA 并在测试注释中声明其为合成样本，正例调用须以同一假 SHA 作 `--expected-commit` 传入）。合成记录的 `passed` 只证明判定逻辑对该形状放行，永不计入整项完成（§7.1）。§6 中凡以 `measured_status` 简写断言的用例，调用 `evaluate` 时必须显式传入工厂假 SHA 作 `expected_commit`（与记录 `commit` 同值），不得省略入参走缺省阻断分支冒充被测逻辑。
- 改之前：清单不变量与观测判定无任何自动化覆盖（§2 表测试行）。
- 改之后：测试函数逐条对应 §6 的 AC（条数以 §6 为准，不另行计数），全部只读本地文件；真实清单用例直接对仓库文件断言（清单数值今后漂移即测试变红，这正是要的回归信号）；合成观测永不写仓库路径。

### 5.3 `enterprise/deploy/gateway/README.md`（文档口径收口）

- 位置：「HPA」节（现第 35-37 行）之后新增「副本口径：网关副本 ≠ 执行节点」与「离线核验（配置结论与实测结论分离）」两小节；「验证」节命令块保持不变，追加一行指向离线检查器并写明其不打集群。
- 改之前：「HPA」节只说默认 CPU 70% 扩缩与自定义指标需 Prometheus Adapter；「验证」节只列 `lint-manifests.sh` 与本地探针冒烟，读者无法区分三件性质不同的事：清单写了副本数、集群里实测扩过容、执行节点有两份。
- 改之后：新小节正文定死三句话与一条命令——(1) 本目录的 replicas/HPA 只管网关副本，执行节点（agent-runtime 及桌面执行侧）有几份与此无关，ED-125 不验执行节点；(2) 离线检查器输出 `config_status` 只证明清单不变量成立，`measured_status` 非 `passed` 时不得报实测通过，缺观测记阻断；(3) 本检查器只读本地文件，不执行 `kubectl`、不发流量、不联网。命令：局部配置核对为 `python3.12 enterprise/deploy/gateway/check_elastic_scaling.py`（仅配置结论，退出 0/1/2 语义与 §5.1 同，不构成整项完成）；整项实测核对须带已授权脱敏记录与外部预期 SHA 串联运行（定式见本规划 §7.1），README 只引用该定式不另造变体；并明文写 `lint-manifests.sh` 禁止执行（它可能探测集群或联网，与离线约束冲突）。

## 6. FR / NFR / AC

- **FR-1**：对仓库内真实清单执行同名绑定、标签对齐、副本区间、HPA 资源型 CPU 指标与 `resources.requests.cpu` 存在性、values 参考值逐项一致五类不变量核对。WHEN 检查器对 `enterprise/deploy/gateway/` 四份清单求值，THEN 任一不符使 `config_status` 为 `failed` 且 `reasons` 列出固定短语，全部相符才为 `passed`。
  - AC-1.1：`tests/test_gateway_elastic_scaling_offline.py::test_gateway_manifests_satisfy_elastic_invariants` 断言 `evaluate(load_gateway_manifests(REAL_DIR), None)["config_status"] == "passed"` 且 reasons 不含任何清单类短语（构造为真实文件，无合成清单）；同函数内以深拷贝篡改副本断言区间反转（min 改为大于 desired）时 `config_status == "failed"` 且 `"hpa-range-inverted"` 在 reasons 中；再断言删 `requests.cpu` 时 `"missing-resource-requests-cpu"` 在 reasons 中。
- **FR-2**：配置结论与实测结论分离，且实测通道只认「外部预期 SHA + 实际记录路径」双入参。WHEN 未提供带 `--require-measured` 的记录路径或预期 SHA（缺一、为空、预期 SHA 不合 40 位十六进制）、记录文件不存在或非合法 JSON、记录 `commit` 与预期 SHA 不一致、或记录未证明同一轮自动扩容事件，THEN `measured_status` 恒为 `blocked`（对应退出 2），无 `--require-measured` 时退出 0 只代表配置结论且输出中的 `measured_status` 仍为 `blocked`；仅当入参齐备且 §4 形状、归属与断言全过、扩前后期望与就绪均对账递增时检查器才可输出 `measured_status == "passed"`，而整项 `passed` 另须独立验收核实来源（§4 C-01 条）。
  - AC-2.1：`tests/test_gateway_elastic_scaling_offline.py::test_config_only_never_claims_measured_pass` 断言无观测时 `measured_status == "blocked"` 且 `"no-authorized-observation-supplied"` 在 reasons 中，并断言 `main(["--deploy-dir", str(REAL_DIR), "--require-measured"]) == 2`、`main(["--deploy-dir", str(REAL_DIR)]) == 0`；`tests/test_gateway_elastic_scaling_offline.py::test_observation_without_scale_event_is_blocked` 以 desired 与 ready 扩前后均为 2 的合法同一轮记录（以工厂假 SHA 作 `--expected-commit`、`--observation` 指向 `tmp_path` 文件）断言 `measured_status == "blocked"` 且 `"no-scale-up-event-recorded"` 在 reasons 中。
  - AC-2.2：`tests/test_gateway_elastic_scaling_offline.py::test_missing_or_mismatched_expected_commit_is_blocked` 含四组断言：缺 `--expected-commit` 而带 `--require-measured` 时 `main(...) == 2` 且 reasons 含 `"expected-commit-missing-or-malformed"`；预期 SHA 为 12 位短串时同断言；记录 `commit` 为 40 位 `1` 填充而预期传入 40 位 `2` 填充时 `measured_status == "blocked"` 且含 `commit-mismatch:` 前缀；`--observation` 指向不存在的 `tmp_path` 路径时 `main(...) == 2` 且输出含 `"blocked"`。
- **FR-3**：读取已授权脱敏观测记录并按 §4 冻结形状、来源归属与同一轮事件绑定判定。WHEN 形状或归属不合（来源字符串非 `authorized-export`、别名为空、`captured_at` 无时区偏移、`commit` 非 40 位小写十六进制或与外部预期 SHA 不符、`provenance` 缺失或任一别名为空、`scaling_event` 缺失或时间窗不自洽、`trigger` 非 `"autoscaling-hpa"`（含 `"manual-scale"` 人工调整）、副本计数非非负整数、`replica_ref` 重复、`policy_status` 出枚举、`image_digest` 格式不合、`requests.window_ref` 缺失或与 `scaling_event.load_ref` 不等、三计数缺失）THEN 记 `blocked` 点名坏字段；WHEN 形状归属合格但事实不符（扩前或扩后期望副本数落在真实 HPA `[minReplicas, maxReplicas]` 之外、扩前就绪数与扩前期望不等、扩后就绪数与逐副本或扩后期望对账不一致、扩后期望已增而就绪未增、任一就绪副本 `policy_status` 非 `applied`、digest 不全等、请求三计数不满足 `total == succeeded + failed` 且 `total > 0` 且 `failed == 0`）THEN 记 `failed` 点名断言。
  - AC-3.1：`tests/test_gateway_elastic_scaling_offline.py::test_authorized_observation_with_scale_up_passes_measured` 以 §5.2 工厂缺省同一轮记录经 `main(["--observation", <tmp 文件>, "--expected-commit", <同工厂假 SHA>, "--require-measured"])` 断言退出码 0 且输出 JSON 的 `measured_status == "passed"`（此为检查器逻辑正例，不构成整项完成证据）。
  - AC-3.2：`tests/test_gateway_elastic_scaling_offline.py::test_observation_ready_replica_not_applied_fails` 把缺省记录的一副本改为 `{"ready": true, "policy_status": "pending"}` 并同步 `ready_replicas_after`，断言 `measured_status == "failed"` 且 reasons 含 `replica-not-applied:` 前缀短语；`tests/test_gateway_elastic_scaling_offline.py::test_observation_request_counts_must_add_up_and_have_no_failures` 分别以 `{window_ref 保持与 load_ref 相等, total: 3, succeeded: 2, failed: 0}` 与 `{total: 3, succeeded: 2, failed: 1}` 断言均为 `failed` 且含 `request-counts:` 短语。
  - AC-3.3：`tests/test_gateway_elastic_scaling_offline.py::test_malformed_observation_shape_is_blocked` 以六个变体（`source` 改 `"manual-fill"`、`commit` 改 12 位短串、`replica_ref` 与另一副本重复、`trigger` 改 `"manual-scale"`、`provenance` 整块删除、`requests.window_ref` 改为与 `scaling_event.load_ref` 不同的别名）逐一断言 `measured_status == "blocked"` 且 reasons 含对应的 `observation-shape:`/`manual-scale-not-autoscaling` 短语（各点名字段不同，断言短语写入 reasons 全文供验收人读）。
  - AC-3.4：`tests/test_gateway_elastic_scaling_offline.py::test_desired_outside_real_hpa_range_fails` 以真实清单的 HPA 区间 2–10 为对照构造两组反例：扩后期望改为 11（就绪同步标为 11 并补足逐副本条目）断言 `measured_status == "failed"` 且含 `desired-out-of-hpa-range:after=11`；扩前期望改为 1（扩前就绪同步标为 1、扩后保持 3）断言 `failed` 且含 `desired-out-of-hpa-range:before=1`。
  - AC-3.5：`tests/test_gateway_elastic_scaling_offline.py::test_ready_counts_must_be_reconciled_and_increase` 以三组反例断言：扩前就绪改为 1 而扩前期望保持 2 时 `failed` 且含 `ready-before-mismatch`；期望由 2 扩到 3 但扩后就绪仍为 2（逐副本同步为 2 个就绪）时 `failed` 且含 `ready-not-increased`；期望与就绪同为 3→3（扩前扩后不变）时 `blocked` 且含 `no-scale-up-event-recorded`。
- **FR-4**：网关副本与执行节点严格分账。WHEN 观测记录带 `execution_nodes` 块，THEN 其 `agent_runtime_replica_refs` 无论几项都不进入网关就绪计数，`gateway_replicas_substitute` 非 `false` 记 `failed`，结论里 `execution_nodes_status` 恒为 `"not-assessed-by-ed-125"`；记录无此块时网关判定照常、该字段同样恒定输出。
  - AC-4.1：`tests/test_gateway_elastic_scaling_offline.py::test_execution_nodes_never_count_as_gateway_replicas` 以两份记录对照：甲为缺省合法记录，乙在甲基础上加 `execution_nodes: {gateway_replicas_substitute: false, agent_runtime_replica_refs: ["exec-1", "exec-2"]}` 并把 `ready_replicas_after` 改为 5，断言乙为 `failed` 且含 `ready-count-mismatch`（执行节点被虚增进网关计数即对账失败）、甲乙两份的 `execution_nodes_status` 均等于 `"not-assessed-by-ed-125"`；再以 `gateway_replicas_substitute: true` 的变体断言 `failed` 且含 `gateway-substitutes-execution-nodes`。
- **FR-5**：离线保证机器可检。WHEN 检查器求值，THEN 只读本地清单与观测文件，不发出网络请求、不调用外部进程、不探集群；PyYAML 缺失记 `blocked` 退出 2 而非静默放行，与 `lint-manifests.sh` 的静默分支明确相反。
  - AC-5.1：`tests/test_gateway_elastic_scaling_offline.py::test_checker_source_has_no_network_or_cluster_calls` 读取检查器源码断言以下子串全不存在：`subprocess`、`socket`、`urllib`、`requests.`、`kubectl`、`docker`、`os.system`、`Popen`；`tests/test_gateway_elastic_scaling_offline.py::test_missing_yaml_is_blocked_not_passed` 以 `monkeypatch.setitem(sys.modules, "yaml", None)` 加重载模块的方式断言 `main` 退出码为 2 且输出含 `"blocked"`（实现方式以 §5.1 常量注释的口径为准，实施时两条路选一写死在测试里）。
- **FR-6**：参数参考文件漂移机器可检。WHEN 对比 `values.example.yaml` 与 HPA/Deployment，THEN `replicaCount`、`hpa.minReplicas`、`hpa.maxReplicas`、`hpa.targetCPUUtilizationPercentage` 任一与清单不符使 `config_status` 为 `failed` 并点名漂移项。
  - AC-6.1：`tests/test_gateway_elastic_scaling_offline.py::test_values_example_matches_gateway_manifests` 断言真实文件四项全一致（`config_status == "passed"` 的前提之一）；同函数内篡改深拷贝的 `replicaCount` 为 99 后断言 `failed` 且含 `values-drift:replicaCount`。

- **NFR-1**：离线、确定性、无副作用。检查器与测试只读文件、只写 `tmp_path` 临时目录与标准输出；不写记录文件、不改清单、不依赖当前时间（`captured_at` 只校验格式不与系统时钟比对），同一输入重复运行输出逐字一致（JSON 以 `sort_keys=True` 输出）。
  - AC-NFR1.1：`tests/test_gateway_elastic_scaling_offline.py::test_checker_is_deterministic_and_read_only` 对同一输入连跑两次 `evaluate` 断言结果 dict 相等，并断言求值前后四份清单文件字节不变（以运行前后 `read_bytes()` 相等断言）。

## 7. 测试命令

运行前准备：解释器固定为 Python 3.12（命令一律写 `python3.12`，不使用未锁版的 `python3`），仅需仓库根目录，依赖 PyYAML（仓库既有测试栈已含，如 `tests/test_config_yaml_cache.py` 同样导入 `yaml`）；不需集群、不需 Docker、不需联网；新文件尚未存在时先按 §5 落地再跑。下列前两条只是局部检查，任一通过都不构成整项完成。

```bash
python3.12 -m pytest tests/test_gateway_elastic_scaling_offline.py -q
python3.12 enterprise/deploy/gateway/check_elastic_scaling.py
```

期望结果逐条定死：第一条全部离线用例通过退出 0（只证明检查器逻辑与真实清单不变量，合成记录不计实测）；第二条打印含 `"config_status": "passed"` 与 `"measured_status": "blocked"` 的单行 JSON、退出 0（只证明配置结论，实测仍为阻断）。禁止执行 `bash enterprise/deploy/gateway/lint-manifests.sh`：该脚本无 kubeconform 时会运行 `kubectl cluster-info` 探测集群、并可能以 `kubectl apply --dry-run=client` 读取集群配置，是否联网取决于运行环境，与本规划离线约束冲突，实施与验收全程不得运行，不得以其输出作任何结论；本节任何命令不得用 `; echo`、`|| true` 等写法吞掉非零退出码，退出码必须原样决定串联命令成败。

### 7.1 完成判定

整项完成判定只有一条串联命令：离线测试与带实测入参的检查器必须在同一命令链内先后退出 0，缺一不可，单独任一局部结果不算完成。实际授权脱敏记录的路径由独立验收人通过环境变量 `ED125_OBSERVATION_PATH` 传入（未设置、为空或指向不存在/不合法 JSON 文件时检查器记 `blocked` 退出非零、整项不通过，不得改走默认路径猜测）；预期完整 SHA 由命令外层以 `git rev-parse HEAD` 取得后经 `--expected-commit` 传入，外层取得 SHA 的命令不属于检查器进程，检查器自身不执行 `git`、不联网，与记录中 `commit` 不一致时记 `blocked`。该串联退出 0 仍只是必要条件：独立验收人另行核实记录来源登记链（`provenance` 两别名可查证）与同一轮关系（负载窗、伸缩事件、`captured_at` 时间窗一致且触发为自动伸缩）全部成立后，才可按 §4 的 C-01 条记整项 `passed`；来源或同一轮关系无法证实记 `blocked`，核实为人工调整冒充自动伸缩记 `failed`。

- 判定命令：`python3.12 -m pytest tests/test_gateway_elastic_scaling_offline.py -q && python3.12 enterprise/deploy/gateway/check_elastic_scaling.py --require-measured --observation "$ED125_OBSERVATION_PATH" --expected-commit "$(git rev-parse HEAD)"`

## 8. 回滚方式

删除新增的 `enterprise/deploy/gateway/check_elastic_scaling.py` 与 `tests/test_gateway_elastic_scaling_offline.py`，并还原 `enterprise/deploy/gateway/README.md` 的两节新增内容，即回到实施前状态；或等价地回退本规划名下的实施提交。清单三件、`values.example.yaml`、`lint-manifests.sh`、`prod.yml` 与全部生产代码在本规划内零改动，无配置开关、无数据迁移、无运行态可回滚对象；若日后依本规划结论另立项修正清单数值，其回滚按该立项的提交范围单独界定，不在本规划内。

## 9. 越界边界（no-scope-creep）

```text
enterprise/deploy/gateway/check_elastic_scaling.py
enterprise/deploy/gateway/README.md
tests/test_gateway_elastic_scaling_offline.py
```

- 不得碰的文件或函数：`enterprise/deploy/gateway/deployment.yaml`、`hpa.yaml`、`service.yaml`、`values.example.yaml`（只读输入）、`enterprise/deploy/gateway/lint-manifests.sh`、`enterprise/deploy/docker-compose/prod.yml`、`enterprise/apps/admin-console/src/lib/gateway-replica-status.ts`（含 `classifyReplica`）、`enterprise/apps/admin-console/src/app/api/admin/gateway-instances/route.ts`、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账与登记文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
