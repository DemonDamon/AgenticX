# ED-129 离线部署包气隙安装取证（跟进子计划）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `06-platform` 分支 `feat/ed-platform`，两边提交都是 `f522574f0b05ad4449cffe4e9210b56d9116e538`，2026-12-16。起草前已在 06 树执行 `git merge --ff-only integration/enterprise-delivery`，由 `0cc984c14` 快进至 `f522574f0` 成功。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

本计划是 ED-129 原子计划（`2026-12-15-ed-129-offline-package.plan.md`，已实施：`8a17a4c0a feat(deploy): add offline bundle checker with closure verification`）的跟进切片，只补「断网装成」这一格证据，不重做检查器、不改清单契约。

---

## 1. Goal

在不伪造的前提下把 ED-129 的 `onsite_install_status` 从恒定 blocked 推进到本机可证范围：以仓库真实 `prod.yml` 为准，在实施者机器上完成「导出侧组装离线包（`docker save` 出真实 tar）→ 检查器对真包判 passed → 断网模拟侧 `docker load` 导入 → internal-only 网络 + `pull_policy: never` 起栈 → 健康端点全绿」的完整序列，并把做不到的部分（缺失镜像、磁盘、架构、无真断网机）逐项记 blocked。清单原文「离线部署包：无外网环境可安装」保持黄色；本切片的模拟安装通过只更新 `simulated_install` 分段，不自动划线（是否划线见 §4 决策 D-A）。

## 2. 根因与证据

对应主规划差距 G-04（目标环境依赖待实证），与 ED-129 原计划同一缺口。ED-129 在主规划子清单中属 W2 的 WT06 队列；本跟进计划的源代码归属树经复核为 **06-platform（`feat/ed-platform`）**：部署模板、检查器与 README 全在该树 `enterprise/deploy/`，ED-129 原计划白皮书口径与 `../wave0/06.md` 第 27 行（ED-129 属 06 平台线）一致。规划与台账仍在 07-integration。

原 ED-129 已落地事实（起草时在 `f522574f0` 复核，勿重做）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 离线检查器已存在，纯本地文件核对，恒输出 `onsite_install_status=blocked-not-verified-on-airgap-machine`；裸跑（无 `--bundle-dir`）打印 `manifest_status: blocked` 且退出 2（起草时实测复现） | `enterprise/deploy/offline/check_offline_bundle.py` 函数 `evaluate`、`main` | 228 至 376 |
| 检查器测试共 12 个用例函数（真实模板闭包推导、形状阻断、假包往返、缺条目、篡改、凭据禁入、插件布局、恒定分账、源码禁网扫描、缺 PyYAML 阻断、确定性只读等），合成包只住 `tmp_path` | `tests/test_offline_package_bundle.py` | 124 至 400 |
| 部署 README 已有离线包一节：包布局、清单模板（字段名定死）、导出侧 `pull/tag/save/sha256sum`、断网侧 `load` 后起栈且禁止 `pull`/`build`、三项未决面 D2/D3/D4 | `enterprise/deploy/README.md` 「离线部署包（ED-129）」节 | 306 至 387 |
| 仓内不存在任何真实离线包制品：`enterprise/deploy/` 下无 `*.tar`、无 `manifest.json`（起草时实测为空）；`docker save`/`docker load` 在实施前仅以文档命令存在 | `enterprise/deploy/` 全树 | — |

缺口归纳：检查器只能证明「包齐了」，从没有人把真实镜像存成 tar、再在无注册表可达的条件下导入并起栈并探活。「清单齐」与「断网装成」之间缺的正是这一段现场序列。本跟进计划补这段序列的取证脚本、起栈覆盖层与操作手册，并在本机先行实测可行性边界。

起草时本机只读探测证据（2026-12-16，未做任何 build/pull/run）：

- 引擎：`docker --version` 为 28.4.0，`docker compose version` 为 v2.39.2-desktop.1，`docker info` 报告 ServerVersion 28.4.0、linux/aarch64，守护进程在跑。Python 3.12.12 可用。
- 磁盘：`df -h` 显示 Data 卷总量 228Gi、可用 **15Gi**（93% 已用）。任务简报估的约 6Gi 已过期，以 15Gi 为准入账；但 `docker system df` 显示镜像 4.075GB 中可回收 2.247GB、卷 2.339GB 中可回收 1.122GB，这些空间属于正在运行的他人容器（Finnews 等），本切片禁止以 prune 换空间（见 §3 Out of scope）。
- 现有容器占用：`agenticx-postgres-dev`（:5432）、`agenticx-redis-dev`（:6379）、`finnews_*` 在跑；生产模板的 8 个容器名（`agenticx-nginx-prod` 等）无人占用，nginx 默认端口 80/443/8081/8443 无容器发布。实施前必须复核这两项，占用即停。

镜像库存对账表（按 `agent_runtime_included=false` 的 6 镜像切片求值；`true` 时多最后一行）：

| 镜像引用（模板求值后） | 在 prod compose 中 | 本地存在 | 本地大小 | 处置 |
| --- | --- | --- | --- | --- |
| `nginx:1.27-alpine` | 是（nginx 服务裸钉标签） | 否（`docker image inspect` 无此镜像） | 未知，实施时 pull 后实测 | 导出侧 pull 后 `save` |
| `postgres:16-alpine` | 是（primary/replica 共用，`postgresql` profile） | 是 | 271,670,042 字节，linux/arm64 | 直接 `save`，无需 pull |
| `redis:7-alpine` | 是（redis 服务裸钉标签） | 是 | 39,500,988 字节，linux/arm64 | 直接 `save`，无需 pull |
| `ghcr.io/demondamon/enterprise-gateway:<钉死标签>` | 是（gateway-a/b 共用，企业族模板） | 否（`:latest` 探针不存在；钉死标签的远程可达性未探，起草轮禁止 pull） | 未知，实施时 inspect 实测 | 先验远程清单再 pull |
| `ghcr.io/demondamon/enterprise-web-portal:<钉死标签>` | 是（企业族模板） | 否（同上） | 未知，同上 | 同上 |
| `ghcr.io/demondamon/enterprise-admin-console:<钉死标签>` | 是（企业族模板） | 否（同上） | 未知，同上 | 同上 |
| `ghcr.io/demondamon/enterprise-agent-runtime:<钉死标签>` | 是（`managed-agents` profile，可选） | 否 | 未知 | 本切片选 `false`，不携带、不启用该 profile |

证据判读：本地可直接组装的只有 2/6（postgres、redis，共约 0.31GB）；其余 4 个必须在导出侧联网 pull（这与 ED-129 README 的导出侧口径一致，pull 只许发生在导出侧、组装完成时断网）。若只用本地 2 个镜像组一个部分包，检查器必然以 `missing-image-entry:` 判 failed——那是预期的诚实结果，可作负例证据，禁止改清单凑 passed。企业三镜像的大小本地未知，磁盘预算只能以「pull 后逐个 inspect 入账、入账后过闸」执行（§5.4），不能按猜测放行。另有一项真实风险：`.github/workflows/enterprise-images.yml` 在 `ubuntu-latest` 上构建且未声明多架构，企业三镜像很可能只有 amd64，在本机 arm64 上需靠 emulation 运行，起栈超时与探活时限须放宽；若 inspect 显示无 arm64 且 emulation 下容器起不来，记 blocked 并点名该镜像，不许换架构镜像冒充。

磁盘预算口径：组装阶段包内 tar 与守护进程内镜像并存，峰值占用约为镜像总量乘 2（tar 副本一份、加载后镜像一份），再加运行期卷与日志。准入闸：`sum(inspect 实测大小) × 2 ≤ df 可用空间 × 70%`（本机约 10.5Gi），不满足即停在组装阶段记 blocked，不 prune、不删他人镜像。

未决面（决策未落前对应分段保持 blocked）：

- D-A（是否划线）：本机断网模拟是「容器 internal-only 网络出不了网、且 `pull_policy: never` 保证不起栈拉取」与「宿主机本身仍联网」的组合。它能证明离线包在无注册表、无公网出口（容器侧）条件下可装，但不是一台真断网机上架。第 4 节定死：默认不划线（`sheet=yellow`），待验收人/用户按 D-A 裁定是否等同表内「无外网环境可安装」。
- D1 沿用原计划：`agent_runtime_included=false`，断网侧禁止 `--profile managed-agents`。
- D2/D3/D4 沿用原计划登记，不在本切片解：K8s 离线、桌面安装器入包、清单自动生成工具均不在范围；本切片组装清单按原冻结形状手工/`sha256sum` 填值（§5.4）。

## 3. In scope / Out of scope

### In scope

- 新增只读库存脚本 `enterprise/deploy/offline/inventory_local_images.py`：复用检查器的 `load_prod_images`/`required_images` 求出要求集合（不在脚本内手抄镜像清单），逐个以 `docker image inspect` 只读探测存在性、ID、Os/Arch 与大小，并报告 `df` 可用空间；缺失即输出 `present=false` 与建议处置，永不 pull/load/run。输出单行 JSON 供证据落盘。
- 新增测试 `tests/test_offline_airgap_inventory.py`：以打桩的 inspect 结果驱动库存脚本的纯判定部分（存在/缺失/大小/架构汇总、磁盘闸算术），并断言库存脚本对真实 `prod.yml` 求出的集合与检查器 `required_images` 在 `agent_runtime_included=false` 时逐字相等（6 个引用）。
- 新增气隙覆盖层 `enterprise/deploy/offline/compose.airgap.yml`：只叠加两件事——全部生产服务（基表 6 镜像对应的 8 个服务条目）设 `pull_policy: never`；网络 `agenticx-backbone` 设 `internal: true`。不改任何镜像引用、端口、环境变量与卷定义。
- 修改 `enterprise/deploy/README.md`：在离线包一节「未决面」之后新增「气隙安装证明（ED-129 跟进）」小节，写死 §5.4 的完整序列、准入闸、Abort 条件、证据采集与拆栈命令；不改既有任何命令块。
- 在实施者机器上执行 §5.4 全序列（导出侧组装 → 检查器验真包 → 本机断网模拟起栈 → 探活 → 拆栈），证据落 06 树本地 `.rdflow/local/enterprise-delivery/ED-129/<完整提交SHA>/`（含 `result.json`、`environment.json` 与脱敏日志），包本体与现场 env 只住 `/tmp`，绝不入仓。

### Out of scope

- 任何真断网机器/虚拟机上的安装取证（本机模拟与真断网机分账，见 D-A）；K8s 离线路径（D2）、桌面安装器入包（D3）、清单自动生成脚本（D4）。
- 修改 `check_offline_bundle.py` 的判定逻辑、清单形状、退出码与恒定 `onsite_install_status`（只读复用）；修改 `prod.yml`、两套云覆盖层、gateway 清单四件与全部 Dockerfile（只读输入，如发现模板本身有错停工回报）。
- 携带 `enterprise-agent-runtime`（D1=false）、启用 `managed-agents` profile、验证 MySQL profile（模板只有 `postgresql`）。
- 在断网模拟阶段执行任何 `pull`/`build`；以 `latest` 标签组包（检查器本就拦截）；为凑 passed 编辑清单删条目或改引用。
- 清理本机 Docker 空间（禁止 `docker prune`/`rmi`/`volume rm` 他人容器与镜像；本切片只许拆自己 `ed129airgap` 项目的资源）。
- 主规划第 3.2 节非目标中与本条相关的条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以替身冒充实测（本机模拟明示命名为 `simulated`，永不冒充真断网机）、不预建原生应用。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03** 的记账口径（与 ED-129 原计划同一字段集，不另造方言），以分段 `reason` 区分清单结论、模拟安装结论与真断网结论。不实现 C-02（无跨端任务记录）。

- **C-01 交付记录**：证据落本地 `.rdflow/local/enterprise-delivery/ED-129/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录、不覆写。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。`runtime_ref` 只写脱敏别名（本切片固定 `ed129-simulated-airgap-01`，不得写真实机器名、IP、域名）；`capabilities` 只可列已实际现场验过的能力别名（模拟起栈全绿时才可写 `compose-offline-load`、`compose-internal-network`、`healthz-probe`）；未验过的能力（如真断网机安装、K8s 预拉）不得写入。
- **分段记账（本跟进计划新增，字段名定死）**：`reason` 固定四段、分号连接、顺序不变。第一段 `assembly=<passed|blocked|failed>`（真包组装加检查器 manifest 结论）；第二段 `simulated_install=<passed|blocked|failed>`（load 加 internal 起栈加探活）；第三段 `true_airgap=blocked`（本切片恒为此值）；第四段 `sheet=yellow`（本切片恒为此值）。整项 `status` 在第三段非 passed 时恒为 `blocked`（assembly/simulated 任一段为 failed 时整项为 `failed`）。D-A 裁定改判划线时，须由验收人另行改写本条记录的第三、四段并注明裁定引用，实施者不得自改。
- **沿用既有字符串，不新造同义名**：检查器恒定值 `blocked-not-verified-on-airgap-machine`；清单形状与镜像集合求值口径以 ED-129 原计划 §4 冻结契约逐字为准（`bundle_ref`、`source=authorized-export`、`enterprise_image_prefix/tag`、`agent_runtime_included`、`entries[{kind,ref,path,sha256,size_bytes}]`、五项必填文件、`images/*.tar` 约定）；检查器退出码 0/1/2 与 `manifest_status` 三态（`passed` 只代表清单结论）。
- **探活口径（既有端点，不新造）**：`GET http://127.0.0.1/healthz`（nginx 转发至 gateway 的 `/healthz`，见 `enterprise/deploy/nginx/includes/portal-locations.conf` 的 `location = /healthz` 与 README 既有 `curl --fail http://127.0.0.1/healthz` 用法）；PostgreSQL 就绪以 `pg_isready -U agenticx -d agenticx`（`prod.yml` healthcheck 原样）为准。管理台独立端口 `:8081` 的可达性只作辅助记录，不单独决定分段结论。

## 5. 改动清单

### 5.1 新增库存脚本 `enterprise/deploy/offline/inventory_local_images.py`

- 位置：新文件。顶层函数 `required_refs(prod_path, prefix, tag, agent_runtime_included)`、`inspect_one(ref, runner)`、`disk_gate(sizes_bytes, free_bytes)`、`main(argv)`。`required_refs` 以 `importlib.util.spec_from_file_location` 载入同目录检查器模块并调用其 `load_prod_images` 与 `required_images`（与 `tests/test_offline_package_bundle.py` 同法），不在本文件内复制模板解析逻辑。`runner` 是可注入的命令执行函数，默认实现只允许发出 `docker image inspect` 与 `docker compose version` 两类只读命令；文件头注明「只读探测，永不 pull/load/run」。
- 改之前：镜像缺失情况只能靠人肉 `docker images` 目测并手抄进证据，结论不可复跑、不可机检。
- 改之后（伪代码，实施时按此结构落地）：

```python
# 常量: EXIT_OK=0 / EXIT_BLOCKED=2; 允许的只读命令白名单写死在 _default_runner.
# 缺 PyYAML 或 prod.yml 不可读 -> 打印 blocked JSON 退出 2 (与检查器同口径).

def required_refs(prod_path, prefix, tag, agent_runtime_included):
    checker = _load_checker_module()   # importlib 载入同目录 check_offline_bundle.py
    prod = checker.load_prod_images(prod_path)
    manifest = {"enterprise_image_prefix": prefix,
                "enterprise_image_tag": tag,
                "agent_runtime_included": agent_runtime_included}
    return sorted(checker.required_images(prod, manifest))

def inspect_one(ref, runner):
    # 成功: {"ref": ref, "present": True, "id": ..., "platform": "linux/arm64",
    #        "size_bytes": <int>}   (取 docker image inspect 的 .Size)
    # 退出码非 0: {"ref": ref, "present": False, "id": None,
    #              "platform": None, "size_bytes": None,
    #              "disposition": "export-pull-then-save"}
    ...

def disk_gate(sizes_bytes, free_bytes):
    # 已知大小之和乘 2 与可用空间 70% 比; 任一未知大小(缺失镜像未入账)返回 False
    # 并在 reasons 记 "unknown-image-size:<ref>" (入账前不得放行组包).
    ...

def main(argv=None):
    # argparse: --prod-file (默认同检查器) / --prefix / --tag /
    #           --agent-runtime-included (store_true 双选项, 默认 False) /
    #           --disk-path (默认脚本所在仓库根)
    # 输出单行 JSON (sort_keys=True): {"required": [...6 项...],
    #   "images": [inspect_one 结果...], "missing": [<缺失引用>...],
    #   "known_size_bytes": <int 或 null>, "disk_free_bytes": <int>,
    #   "on_disk_gate": <bool>, "status": "inventory-ok"|"blocked"}
    # present 覆盖全部要求时 status=inventory-ok 退出 0; 有缺失退出 0 但
    # status=inventory-incomplete 并列全 missing (库存不全是证据事实, 不是错误);
    # 环境不可用(无 docker / 无 PyYAML)退出 2.
    ...
```

- 为什么这样改：要求集合与检查器共用同一求值代码，模板漂移时库存表自动跟随、与 §6 的对账断言一致；注入式 `runner` 让探测判定逻辑可以在无守护进程的 CI 里以假结果单测（判定逻辑钉死），真探测只在实施者机器上跑出证据行。脚本与检查器分文件，是因为检查器源码受原计划「禁 `docker` 子串」源码扫描约束，任何 docker 调用都不许进检查器文件。

### 5.2 新增气隙覆盖层 `enterprise/deploy/offline/compose.airgap.yml`

- 位置：新文件。叠加方式固定为 `docker compose -f prod.yml -f ../offline/compose.airgap.yml`（在 `enterprise/deploy/docker-compose/` 目录执行时相对路径为 `../offline/compose.airgap.yml`），不带此文件即恢复原生产行为。
- 改之前：`prod.yml` 的网络 `agenticx-backbone` 是普通 bridge（容器可经 NAT 出公网），且 compose 在镜像缺失时默认允许尝试 pull——两点都使「无外网」不可证。
- 改之后：文件字面量定死如下（实施时逐字落盘，服务清单以 `prod.yml` 起草时版本为准；agent-runtime 不列，因 profile 关闭）——

```yaml
# ED-129 airgap proof overlay: never pull, internal network only.
# Usage:
#   docker compose -f prod.yml -f ../offline/compose.airgap.yml \
#     --profile postgresql up -d
services:
  nginx:
    pull_policy: never
  gateway-a:
    pull_policy: never
  gateway-b:
    pull_policy: never
  web-portal:
    pull_policy: never
  admin-console:
    pull_policy: never
  postgres-primary:
    pull_policy: never
  postgres-replica:
    pull_policy: never
  redis:
    pull_policy: never
networks:
  agenticx-backbone:
    internal: true
```

- 为什么这样改：`pull_policy: never` 把「不得联网补拉」从口头纪律变成 compose 的机器拒绝——镜像缺一个引用时 `up` 直接失败而非偷偷 pull；`internal: true` 使容器网络无默认路由到外网，NAT egress 不存在，注册表与公网在容器侧不可达，宿主机在线与否不再影响证明力。nginx 的宿主机发布端口（80/8081）在 internal 网络下仍可由宿主机经端口映射访问，探活不受影响。覆盖层不进任何既有云覆盖层链路（`prod.ecloud.yml`/`prod.aliyun.yml` 一律不与之叠加）。

### 5.3 新增库存测试 `tests/test_offline_airgap_inventory.py`

- 位置：新文件（06-platform 仓库根 `tests/`）。模块顶部以 `importlib.util.spec_from_file_location` 同时载入检查器模块与库存脚本模块（脚本不在包内，不改 `sys.path`，与既有两份测试同法）；`REPO_ROOT`、`REAL_PROD` 取法同 `test_offline_package_bundle.py`。假 runner 按引用查表返回（退出码、stdout 字典），只喂 `inspect_one` 与 `main` 的判定分支；真实模板用例直接读仓库 `prod.yml`，不联网、不连守护进程。
- 改之前：库存探测无任何自动化覆盖（§2 表首行）。
- 改之后：测试函数逐条对应 §6 的 AC（条数以 §6 为准，不另行计数）；全部期望值（6 引用字面量集合、大小求和字面量、闸值算术）独立写死，不读取库存脚本内的常量表。

### 5.4 修改部署 README 并执行现场序列

- 位置：`enterprise/deploy/README.md` 离线包一节末尾（现「未决面」三 bullet 之后、`## Local Development Startup Order` 之前）新增「气隙安装证明（ED-129 跟进）」小节；现场序列本体不落仓内代码，只落 README 步骤与 `.rdflow/local` 证据。
- 改之前：README 只写了「断网侧顺序」的原则步骤（核 sha、逐个 `load`、带 profile 起栈、禁 `pull`/`build`），没有可复跑的准入闸、覆盖层、探活清单与拆栈命令，实施者仍需现场发明。
- 改之后：新小节正文定死以下可复跑序列（命令里的 `<TAG>` 为钉死标签，禁止 `latest`；包目录固定 `/tmp/ed129-airgap-bundle/`，现场 env 固定 `/tmp/ed129-airgap.env` 权限 600）：

```bash
# ── 前置闸（任一不过即停，记 assembly=blocked 并在 reason 点名，禁止跳过）──
# G1 容器名与端口未被既有容器占用（docker ps 人工核对 8 个 agenticx-*-prod 名单）
# G2 df 可用空间与 §2 预算对账；G3 远程清单可达性（导出侧专用先行命令）:
docker manifest inspect ghcr.io/demondamon/enterprise-gateway:<TAG> >/dev/null
python3.12 enterprise/deploy/offline/inventory_local_images.py \
  --prefix ghcr.io/demondamon --tag <TAG>   # 输出落盘作库存行证据

# ── 导出侧组装（在线机器，只此阶段允许 pull）──
mkdir -p /tmp/ed129-airgap-bundle/images
for ref in <要求集合 6 引用>; do docker pull "$ref"; done        # 已存在者 pull 为无操作
for ref in <6 引用>; do
  repo=$(basename "${ref%%:*}"); docker save -o "/tmp/ed129-airgap-bundle/images/$repo.tar" "$ref"
done
# 企业三镜像从已发布源标签 retag 到清单 prefix/tag 后再 save（源标签由实施者当场报备并记证据，
# retag 只在导出侧；基础三镜像保持模板原引用不改名）

# 五项必填文件与 enterprise/plugins/ 整树按仓库相对路径复制入包（cp -R，布局不压扁），
# 逐文件 sha256sum 取值手工填 manifest.json：commit=$(git rev-parse HEAD)、
# agent_runtime_included=false、enterprise_image_tag=<TAG>（非 latest）、
# provenance 两别名按 ED-129 原模板填脱敏值，created_at 带时区偏移。

# ── 组装闸 A：检查器对真包定式 ──
python3.12 enterprise/deploy/offline/check_offline_bundle.py \
  --bundle-dir /tmp/ed129-airgap-bundle --expected-commit "$(git rev-parse HEAD)"
# 期望退出 0 且 manifest_status=passed、onsite_install_status 仍为
# blocked-not-verified-on-airgap-machine（该恒定值在模拟阶段改判见 §4 分段，
# 不改检查器输出）<-- 任一不符: assembly=blocked/failed, 停, 不进起栈.

# ── 断网模拟侧（禁止 pull/build；镜像只许来自 load）──
for tar in /tmp/ed129-airgap-bundle/images/*.tar; do docker load -i "$tar"; done
# 现场 env（0600，只住 /tmp，值全用 openssl rand -hex 32 现场生成并 URL 编码密码；
# JWT 密钥对现场 openssl genpkey 生成；必填项以 prod.yml 的 :? 变量为准：
# POSTGRES_PASSWORD / DATABASE_URL / DEFAULT_TENANT_ID / GATEWAY_INTERNAL_TOKEN /
# AGX_PROVIDER_SECRET_KEY / SSO_PROVIDER_SECRET_KEY /
# ADMIN_CONSOLE_LOGIN_PASSWORD / ADMIN_CONSOLE_SESSION_SECRET)
/usr/bin/openssl rand -hex 32   # 每项密钥各取一次，禁止复用，禁止写入任何证据文件

cd enterprise/deploy/docker-compose
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql \
  config --images
# 期望输出集合与要求集合逐字相等（6 引用）；不等即停.

docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql up -d
# 期望: 8 个服务（postgresql profile）全部 Running/Healthy；
# docker network inspect 断言 agenticx-backbone 的 Internal=true.

# ── 探活闸 B（全绿才许 simulated_install=passed）──
curl --fail http://127.0.0.1/healthz
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql ps
docker exec agenticx-postgres-primary pg_isready -U agenticx -d agenticx
# 任一非预期退出/非 200: simulated_install=failed(断言不符) 或 blocked(环境项缺失),
# 点名失败服务与端点后停工回报；禁止改走 pull 或升格为真断网结论.

# ── 拆栈（证据落盘确认后执行；包与 env 在验收人确认前保留在 /tmp）──
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql down -v
```

- 为什么这样改：把原则步骤细化成带闸口的可复跑序列——G1/G2 防误伤既有容器与磁盘打满，G3 在 pull 前先证远程清单存在（钉死标签可达才谈组装），闸 A 用既有检查器机检真包（不许手改清单凑数），闸 B 用既有探活端点（不新造健康面）。replica 只要求容器 Running，不要求主从复制成立（README 已声明复制参数由客户脚本注入），避免把模板未承诺的能力写成闸门。

## 6. FR / NFR / AC

- **FR-1**：库存脚本要求集合与检查器共用求值口径。WHEN 以字面量 prefix `ghcr.io/demondamon`、tag `2026.07.16-test` 与 `agent_runtime_included=false` 对真实 `prod.yml` 求值，THEN 集合恰为 6 个引用：`nginx:1.27-alpine`、`postgres:16-alpine`、`redis:7-alpine` 及企业三仓库的 `ghcr.io/demondamon/enterprise-{gateway,web-portal,admin-console}:2026.07.16-test`（gateway 在配置比对里只算一次集合成员），且与 `required_images(load_prod_images(REAL_PROD), manifest)` 的返回值逐字相等。
  - AC-1.1：`tests/test_offline_airgap_inventory.py::test_required_refs_match_checker` 以独立写死的 6 引用字面量集合断言库存脚本的 `required_refs` 结果与其相等，并断言 `set(refs) == checker.required_images(...)`；期望集合不读取任一被测模块的常量。
- **FR-2**：库存判定如实分账。WHEN 假 runner 对 `postgres:16-alpine` 返回存在（大小 271,670,042）且对 `nginx:1.27-alpine` 返回退出码非 0，THEN `inspect_one` 分别给出 `present=true` 带整型 `size_bytes` 与平台字符串、以及 `present=false` 带 `disposition=export-pull-then-save`；`main` 的汇总因此把 nginx 列入 `missing`、把 postgres 计入 `known_size_bytes`，且因仍有未知大小项，磁盘闸结论为假并在理由中点名未知项引用。
  - AC-2.1：`tests/test_offline_airgap_inventory.py::test_inspect_one_present_and_missing` 与 `::test_disk_gate_blocks_unknown_sizes` 以查表假 runner 断言上述字段逐字（`present`、`size_bytes`、`platform`、`disposition`、闸结论与未知项点名），并断言闸算术字面对照：已知和为 311,171,030 字节（271,670,042 加 39,500,988，两数取自起草时实测）乘 2 后与任意给定可用空间比较的真假各一例。
- **FR-3**：组装侧真包必须过既有检查器闸。WHEN 实施者在导出侧按 §5.4 完成 6 引用组包（基础三镜像原引用、企业三镜像经导出侧 retag 到清单 prefix/钉死 tag、五项必填文件与插件整树按相对路径、manifest 的 `commit` 为当时 HEAD 且 `agent_runtime_included=false`），THEN 检查器退出 0、`manifest_status=passed`；只用本地已有 2 镜像的部分组包则退出 1 且 reasons 含其余 4 个引用的 `missing-image-entry:` 前缀（负例须如实留档，禁止改清单删要求凑过）。
  - AC-3.1：既有 `tests/test_offline_package_bundle.py` 全绿（12 用例，检查器逻辑未受本切片影响）加 §7.1 判定命令的检查器分段退出 0；负例以 §5.4 现场记录的退出码与 reasons 全文核对（本条无新增逻辑测试，证据为现场 transcript，验收人按 §7.1 复跑判定命令核对）。
- **FR-4**：断网模拟起栈与探活。WHEN 包通过闸 A 后逐个 `docker load`、以现场 env（全部 `:?` 项齐备）执行 §5.4 的 `config --images` 与 `up -d`（带覆盖层与 `ed129airgap` 项目名），THEN `config --images` 输出集合与要求集合逐字相等；8 个 `postgresql` profile 服务容器全部进入 Running（postgres-primary 为 Healthy）；`agenticx-backbone` 网络的 `Internal` 为真；`GET http://127.0.0.1/healthz` 返回 200；`pg_isready` 输出 accepting connections；全程 transcript 中不出现 `pull` 与 `build` 子命令。
  - AC-4.1：验收人按 §5.4 复跑并核对：`config --images` 集合字面量相等、`docker compose ps` 状态逐项、网络 inspect 的 `Internal=true`、`/healthz` 的 HTTP 200、`pg_isready` 输出四项；transcript 中 `pull`/`build` 子命令零出现（导出侧的 pull 记录与模拟侧记录分文件存，验收时按阶段拆开核对）。任一断言不符按 §4 分段记 `failed` 并点名服务。
- **FR-5**：分段记账与恒定黄行。WHEN 证据落盘，THEN `reason` 四段顺序与取值域同 §4，第三段恒 `true_airgap=blocked`、第四段恒 `sheet=yellow`；`capabilities` 只列实测过的别名。检查器输出的 `onsite_install_status` 仍为 `blocked-not-verified-on-airgap-machine`（检查器不改），模拟结论只进 C-01 分段而不回写检查器。
  - AC-5.1：验收人核对 `result.json` 的四段字面量与顺序、`status` 与分段的映射（全绿时 `status=blocked` 因第三段未过；assembly/simulated 任一 failed 时 `status=failed`）、`environment.json` 的 `runtime_ref` 为脱敏别名且 `capabilities` 不含未验能力；出现把 `sheet` 改判或第三段写 passed 而无真断网证据时，该记录判不合格。
- **NFR-1**：不造假与不伤人。组包只许用钉死标签（清单 tag 为 `latest` 由检查器拦截）；断网阶段零 pull/build；禁止 prune/rmi 他人资源；现场 env 与 JWT 私钥只住 `/tmp` 且 0600，证据日志只记命令名、退出码与 HTTP 状态码，不记密钥值；包本体与 tar 不入仓（`git status` 在 06 树不得出现 `*.tar`/`manifest.json` 新增）。
  - AC-NFR1.1：在 06 树执行 `git status --short` 与 `find enterprise/deploy -name "*.tar" -o -name "manifest.json"` 期望均为空（`.rdflow/local` 本地证据目录除外，该目录按 C-01 约定本就不入仓）；检查器源码扫描断言仍由既有 `test_checker_source_has_no_network_or_external_calls` 覆盖。
- **NFR-2**：差异只许出现在 §9 清单内，06 树为实施树、07 树只有本计划文件。检查器、`prod.yml`、云覆盖层、既有测试文件、Dockerfile 全部只读不动。
  - AC-NFR2.1：06 树 `git diff --name-only` 与 `git status --short` 的产品改动恰为 §9 四项（两新代码文件、一新测试、一 README 节），无依赖清单与 lock 文件变更。

## 7. 测试命令

运行前准备：在 06-platform 仓库根执行，解释器固定 `python3.12`（仅需 PyYAML，与 ED-129 测试同栈）。下列前两条只是逻辑层检查（离线可跑、无需守护进程），通过不构成组装或安装完成。现场序列另按 §5.4 在实施者机器执行，其闸 A/B 命令与本节判定命令共享同一检查器定式。

```bash
python3.12 -m pytest tests/test_offline_airgap_inventory.py tests/test_offline_package_bundle.py -q
python3.12 enterprise/deploy/offline/check_offline_bundle.py
```

期望结果逐条定死：第一条全部用例通过退出 0（只证明库存判定逻辑、磁盘闸算术与既有检查器逻辑未受影响）；第二条打印含 `"manifest_status": "blocked"` 与 `"onsite_install_status": "blocked-not-verified-on-airgap-machine"` 的单行 JSON、退出 2（未给包目录的预期阻断，禁止以吞退出码写法掩盖）。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_offline_airgap_inventory.py tests/test_offline_package_bundle.py -q && python3.12 enterprise/deploy/offline/check_offline_bundle.py --bundle-dir "/tmp/ed129-airgap-bundle" --expected-commit "$(git rev-parse HEAD)"`
- 说明：在 06-platform 仓库根执行。退出码为 0 表示逻辑层全绿且真包清单结论 passed（assembly 分段首要条件），此时再按 §5.4 闸 B 核对模拟起栈与探活证据，四项全齐才把第二段记 `simulated_install=passed`。第三、四段仍恒为 `true_airgap=blocked;sheet=yellow`，整项 `status` 仍为 `blocked`；退出码 0 不表示清单项「离线部署包：无外网环境可安装」可以划掉（D-A 裁定权在验收人/用户）。任一远程钉死标签不可达、磁盘闸不过、架构 emulation 起不来、包不完整，按 §4 分段记 blocked/failed 并点名缺失引用，禁止降级为部分通过冒充。

## 8. 回滚方式

删除新增的 `enterprise/deploy/offline/inventory_local_images.py`、`enterprise/deploy/offline/compose.airgap.yml`、`tests/test_offline_airgap_inventory.py`，并还原 `enterprise/deploy/README.md` 新增的气隙证明小节，即回到实施前状态；或等价地回退本规划名下在 06 树的实施提交。现场侧回滚为 §5.4 的拆栈命令加删除 `/tmp/ed129-airgap-bundle/` 与 `/tmp/ed129-airgap.env`（验收确认后）；已拉取到守护进程的镜像若需回收，只许按引用精确 `docker rmi` 本切片的 6 引用，禁止批量 prune。C-01 记录按提交保留、不覆写。`prod.yml` 与检查器零改动，无配置开关与数据迁移。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。路径相对 06-platform 仓库根（源代码实施树）：

```text
enterprise/deploy/offline/inventory_local_images.py
enterprise/deploy/offline/compose.airgap.yml
enterprise/deploy/README.md
tests/test_offline_airgap_inventory.py
```

- 不得碰的文件或函数：`enterprise/deploy/offline/check_offline_bundle.py` 的全部判定与常量（`evaluate`、`required_images`、`load_prod_images`、`ONSITE_STATUS` 与退出码）；`enterprise/deploy/docker-compose/prod.yml`、`prod.ecloud.yml`、`prod.aliyun.yml`（只读输入）；`tests/test_offline_package_bundle.py`；`enterprise/deploy/gateway/` 全部文件（ED-125 面）；全部 Dockerfile 与 `.github/workflows/enterprise-images.yml`；主规划文件、台账与登记文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-129，协调方 2026-12-16 确认）

- agent_runtime_included=false（6 镜像集合）。钉死标签 enterprise-v0.7.0 经 manifest 可达闸后采用，禁 latest。
- 划线口径：模拟安装（internal 网络 + pull_policy never + load/migrate/up 探活全绿）成立即划线；真断网机单列缺口。宿主端口探活以容器内经 nginx 链路为准（internal 网络不绑定发布端口为已证事实）。
- 模板修复：新建库须先跑 db-migrate 一次性服务建表（journal 顺序、幂等跳过已建表），同步 prod.yml 与覆盖层；初始租户/管理员 seed 不在本条。
