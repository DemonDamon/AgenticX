# ED-129 离线部署包（无外网环境可安装）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `12d90c0b420fc6394ccaa223b83993daaa0c1b76`；源码考证于 06 树 `feat/ed-platform` 同一提交（起草前已在该树执行 `git merge --ff-only integration/enterprise-delivery`，由 `50cba52d2` 快进至 `12d90c0b4`），2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

无外网环境可安装只交付离线可核验切片：新增纯离线检查器以仓库内真实 `prod.yml` 为准冻结离线包应携带的镜像与文件闭包，机器核对一份已授权导出的离线包清单（镜像引用、tar 文件、文件条目、sha256、大小、导出提交）是否完整且无凭据混入；清单完整只证明「包齐了」，真实断网机器上的导入与起栈永远记 blocked、须现场取证，清单通过、镜像标签写对、或合成包往返通过均不得冒充断网安装完成。

## 2. 根因与证据

对应主规划差距 G-04（目标环境依赖待实证）。ED-129 在主规划子规划清单中属 W2 的 WT06 队列（主规划第 8 节 W2 行含 WT06 的 129）；桌面打包归 WT03（主规划第 5 节线图：WT03 desktop 含「打包」、WT06 platform 含「部署」），本条只做企业服务端 compose 路径的离线包闭包，不做桌面安装器。

`../wave0/06.md` 的 ED-129 行（C 未见）与 `../wave0/06-review.md` 第 5 行口径须一并读：复核已修正 `06.md` 第 26 行对 ED-125 的依赖注记——「129 单验断网安装，不与 125 互相阻塞」。ED-106（审计证据包口径，D 待澄清）与 ED-113（发布三形态口径，D 待澄清）在复核后亦不定义离线包内容：106 是按租户时间窗导出审计证据的口径问题，113 是发布形态枚举问题，二者都不增删 compose 的镜像与文件闭包。故原记阻塞在本条的结论是：106/113 口径不阻塞本切片；ED-125 的网关双副本（`deployment.yaml:9` 的 `replicas: 2`）只决定同一网关镜像起两个副本，不改变镜像集合。本条按复核口径单验离线包，不等 106/113/125 任一定论。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 无离线包的实现实体：现有部署流全程在线——默认拉取远程注册表镜像，移动云与阿里云两节均为「在能访问公网注册表的受控机器上 pull/tag/push 到私有仓库」，全文无镜像导出/导入脚本。`06.md` ED-129 行同判 C 未见 | `enterprise/deploy/README.md`：「默认镜像与发布流水线」条、移动云第 2 节 `mirror_to_ecloud()`、阿里云第 2 节 `mirror_image()` | 61；104-125；218-237 |
| 对 06 树全仓静态检索 `docker save`、`docker load`（md/sh/yml/yaml/ps1）零命中；`offline` 在 `enterprise/deploy/` 仅命中 ED-125 检查器的状态枚举与 `lint-manifests.sh` 的离线语法检查行——即离线词形存在、离线包机制不存在 | `enterprise/deploy/` 全目录检索；`enterprise/deploy/gateway/lint-manifests.sh` 离线语法行 | lint 34 |
| 生产模板的镜像集合可枚举但含不可复现缺省：企业四镜像用 `${ENTERPRISE_IMAGE_PREFIX:-ghcr.io/demondamon}/...:${ENTERPRISE_IMAGE_TAG:-latest}`，缺省即 `:latest` 加远程注册表；基础三镜像为已钉版本裸标签。去重后共 7 个 distinct 镜像（网关双服务同镜像、Postgres 双服务同镜像） | `enterprise/deploy/docker-compose/prod.yml`：nginx、gateway-a、gateway-b、web-portal、admin-console、agent-runtime、postgres-primary、postgres-replica、redis 的 `image:` 行 | 3、28、54、80、106、141、164、184、202 |
| `agent-runtime` 在模板中是 `profiles: ["managed-agents"]` 的可选服务，且两套私有仓库覆盖层只覆盖 6 个仓库（nginx/redis/postgres/gateway/web-portal/admin-console）、不含 agent-runtime；README 两节镜像同步清单同样只列这 6 个——产品现状是「标准生产包不含 agent-runtime」，但没有任何机器判据拦截「实际起了 managed-agents profile 却漏带该镜像」 | `enterprise/deploy/docker-compose/prod.yml` agent-runtime 服务；`prod.ecloud.yml`、`prod.aliyun.yml` 覆盖层服务清单；`enterprise/deploy/README.md` 两节同步清单 | prod 139-141；ecloud 26-47；aliyun 23-44 |
| compose 的文件闭包全部是相对路径挂载：nginx 配置与证书目录、网关策略文件、插件树均以 `../`、`../../plugins` 形式挂入。离线包若只带镜像 tar，断网机器上连 compose 文件本身都无处安放——包必须保持与仓库一致的相对目录布局，且证书私钥绝不可入包只能现场签发 | `enterprise/deploy/docker-compose/prod.yml`：nginx 卷、gateway-a/b 的 policies 与 plugins 卷、admin-console 的 plugins 卷 | 20-23；48-49；74-75；135 |
| K8s 路径的网关镜像与 compose 不是同一引用：`ghcr.io/agenticx/enterprise-gateway:latest` 加 `imagePullPolicy: IfNotPresent`，注册表 owner 与 prod 缺省（demondamon）不一致且为 latest——离线 K8s 需要逐节点预拉或内网镜像中转的独立决策，本条不与 compose 闭包混算 | `enterprise/deploy/gateway/deployment.yaml`：`containers[0].image/imagePullPolicy` | 24-25 |
| 一切「装时再构建」路径在构建期都需要外网，故离线安装只能携带预构建产物：前端镜像 `pnpm install --no-frozen-lockfile` 且 `pnpm-lock.yaml` 按 `.gitignore` 不入库、06 树内该文件不存在；网关镜像 `go mod download`；agent-runtime 镜像两段 `pip install`；全部在镜像构建期联网 | `enterprise/apps/Dockerfile.next` deps 段；`enterprise/apps/gateway/Dockerfile`；`enterprise/apps/agent-runtime/Dockerfile`；`enterprise/.gitignore` | 30-32；12；20-23；9-10 |
| 桌面侧安装器是另一张面且归 WT03：PyInstaller 把 Python 依赖收成 onedir 产物、electron-builder 再打 DMG/NSIS，安装期确实自带后端，但构建期同样联网（`pip install`、`npm ci`），且仓内无桌面制品校验清单工具；「bundle」一词在 Python 侧另有所指（AGX 扩展包，含技能/MCP/头像/记忆模板），与部署离线包同名不同物 | `packaging/build_backend.sh` 依赖安装与 onedir 产物校验段；`packaging/build_dmg.sh` 的 `npm ci` 步骤；`desktop/electron-builder.yml` 的 bundled-backend 资源段；`agenticx/extensions/bundle.py` 文档串 | backend 53-60、100-110；dmg 118；builder 44-60；bundle 3-17 |
| 镜像发布只有在线注册表一条路：CI 矩阵构建 gateway/web-portal/admin-console/agent-runtime 四镜像并推送 GHCR，矩阵含 agent-runtime 而覆盖层不含——「CI 能产出」与「离线包应携带」是两个集合，须由本条机器判据显式对账 | `.github/workflows/enterprise-images.yml`：矩阵 include、build-push 步骤 | 66-88；140-152 |
| 离线检查的可复用先例已落地：ED-125 检查器只读本地文件、PyYAML 缺失记 blocked 退出 2、禁止子串扫描封堵子进程与网络调用、结论三分存储/实测分离；其规划 Out of scope 明文把 ED-129 镜像导出/导入划在本条之外。ED-129 的检查器沿用同一形状，不另造判定方言 | `enterprise/deploy/gateway/check_elastic_scaling.py` 模块头与常量段；`tests/test_gateway_elastic_scaling_offline.py` | 1-36；全文 |

缺口归纳：应携带的镜像集合无人机检（prod 模板加一个服务、或把缺省标签改掉，离线清单立刻漂移而无人察觉）；包内文件的存在性、大小与 sha256 无人核对（断网机器上缺一个 tar 只会在起栈时以拉取超时现形）；凭据混入包内（证书、env 文件）无机器拦截；「清单齐」与「断网装成」没有强制分账。本条补这四样，不导出任何真实镜像、不碰任何注册表、不上任何机器。

未决面（决策未落前整项保持 blocked，逐项定死在本条可执行边界）：

- D1 `agent_runtime_included` 的取值：本条把布尔字段定为清单必填项（缺失或非布尔记 blocked），两种取值各有确定闭包；但首个真实导出包由导出操作者当场选定并写入清单，本条不替他预设默认值，`false` 时断网现场禁止启用 `managed-agents` profile（README 写死）。
- D2 K8s 离线路径（逐节点预拉 vs 内网镜像中转、以及两处 owner 不一致的引用以谁为准）：未决，K8s 离线安装整项 blocked，本条检查器不读 `deployment.yaml`。
- D3 桌面安装器是否进入离线包（DMG/NSIS 的 sha 条目）：归 WT03 决策，未决前本切片不收桌面制品条目，清单出现桌面安装器路径按unexpected 条目失败。
- D4 清单生成工具：本条只验不生成，清单由导出操作按 README 模板手工填写（`sha256sum` 取值）；是否另立导出脚本属后续决策，不在本条。
- D5 插件树完整性粒度：`enterprise/plugins/` 整树随包携带，检查器只断言目录存在、非空、含基线插件的 `manifest.yaml`；逐插件 sha 闭包未冻结，客户要求插件级完整性时另行立项。

## 3. In scope / Out of scope

### In scope

- 新增离线检查器 `enterprise/deploy/offline/check_offline_bundle.py`：纯本地文件读取（仓库 `prod.yml` + 一份已授权导出包的 `manifest.json` 与包内文件），预期完整提交 SHA 只由命令行 `--expected-commit` 外部传入（检查器自身不执行 `git`），输出 `manifest_status` 与恒定的 `onsite_install_status` 分离的 JSON，退出码三态（0 通过 / 1 失败 / 2 阻断）。见 §5.1 的完整契约与伪代码。
- 新增测试 `tests/test_offline_package_bundle.py`：对仓库内真实 `prod.yml` 跑镜像闭包断言，并以 `tmp_path` 合成小文件离线包覆盖通过、阻断、失败、凭据禁入、路径穿越、假包往返六类判定。合成包仅存在于测试临时目录，不落仓库、不冒充任何真实导出包。
- 修改 `enterprise/deploy/README.md`：在阿里云 ACR 一节之后新增「离线部署包（ED-129）」一节，写死包布局、清单模板、导出侧手工步骤（在线机器 pull/tag/save/sha256）、断网侧操作顺序（load 后以清单钉死标签起栈、禁止 pull 与 build）、凭据禁入清单与三项未决面（D1/D2/D3）。不改既有两节的任何命令块。

### Out of scope

- 真实断网机器安装：不执行 `docker load`、不执行 `docker compose up/pull/build`、不向任何注册表推送或拉取、不触发任何镜像构建。本条全部验证均为本地离线文件核对；真实导出包由规划外已授权导出流程产生后，本检查器只读取不产生，断网现场证据按 §4 的 C-01/C-03 协议另行收集评审。
- 修改 `prod.yml`、`prod.ecloud.yml`、`prod.aliyun.yml` 的任何镜像引用、缺省值或服务定义（只读输入；如实施中发现模板本身有错，停下向用户报告，不在本条内顺手改）。
- 为覆盖层补 `agent-runtime` 条目、或改动 CI 镜像矩阵：D1 只以清单必填布尔字段显式化，覆盖层与矩阵的对齐属另一立项决定。
- K8s 离线路径（D2）、桌面安装器入包（D3）、清单自动生成脚本（D4）、插件逐项 sha 闭包（D5）：全部不在本条，只在 README 与本条中登记为未决面。
- 修改 ED-125 检查器与其测试、gateway 清单四件、`lint-manifests.sh` 的任何语义：只引用 ED-125 的退出码与阻断口径作先例。
- 主规划第 3.2 节非目标中与本条相关的条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以替身冒充实测（本条的合成包只测检查器判定逻辑，本身永不计入导出或安装通过）、不预建原生应用。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02（本条无跨端任务记录，断网现场联验若日后立项再按 C-02 记录）。

- **C-01 交付记录**：证据落本地 `.rdflow/local/enterprise-delivery/ED-129/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录、不覆写。本条的检查器不直接写 `result.json`（那是验收人按 C-01 落盘的职责），检查器输出的 `manifest_status` 与退出码是验收人填 `status`/`reason` 的输入。整项记 `passed` 还须满足检查器之外的独立验收：验收人（非实施者）核对导出包来源登记可查（`provenance.register_ref` 与 `provenance.exporter_ref` 对应真实授权导出链）、包的存储介质与导出提交一致（清单 `commit` 与导出所用提交逐字相等已经检查器比对、介质交接记录另行核对）、且断网现场按第 5.3 节现场协议留下起栈与健康探针证据；任一核实失败填 `blocked`（来源或现场证据无法证实）、断言不符填 `failed`。检查器退出 0、清单字段齐全或合成包通过均单独不构成整项 `passed`，现场分项未验时整条上限 `blocked` 并在 `reason` 分段写明清单结论与安装结论。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`；不得存凭据或原始业务数据。本条的离线包清单文件基名（仅文件名，不含绝对路径）即 `sample_ref` 的候选值；`runtime_ref` 只写脱敏别名（例如 `ed129-offline-site-01`），禁止真实机器名、IP、域名；`capabilities` 只可写已实际现场验过的能力别名（例如 `"compose-offline-load"`），未现场验过的能力（如 K8s 预拉）不得写入。
- **冻结枚举与退出码映射**：检查器退出码与 C-01 `status` 对齐：退出 0 且 `manifest_status` 为 `passed` 只代表清单结论通过（安装结论恒为 blocked，见下条）；断言不符退出 1 填 `failed` 并在 `reason` 写明失败短语；其余一切（缺 PyYAML、缺清单或包目录、清单形状不合、SHA 不匹配、未提供包目录或预期提交）退出 2 填 `blocked`。
- **分账恒定项**：检查器输出恒含 `onsite_install_status`，取值恒为字符串 `"blocked-not-verified-on-airgap-machine"`，无论清单结论如何都不变；它是本条「清单齐 ≠ 装成」的机器落点，任何下游汇总不得把 `manifest_status: passed` 读成安装完成。
- **离线包清单形状（本条新增冻结契约，字段名定死）**：

```json
{
  "bundle_ref": "ed129-offline-bundle-01",
  "source": "authorized-export",
  "commit": "12d90c0b420fc6394ccaa223b83993daaa0c1b76",
  "created_at": "2026-12-15T08:00:00+08:00",
  "provenance": {
    "exporter_ref": "ed129-authorized-exporter-01",
    "register_ref": "ed129-bundle-register-01"
  },
  "enterprise_image_prefix": "ghcr.io/demondamon",
  "enterprise_image_tag": "2026.07.16-gitsha",
  "agent_runtime_included": true,
  "entries": [
    {"kind": "image", "ref": "ghcr.io/demondamon/enterprise-gateway:2026.07.16-gitsha",
     "path": "images/enterprise-gateway.tar", "sha256": "<64位小写十六进制>", "size_bytes": 12345},
    {"kind": "file", "path": "enterprise/deploy/docker-compose/prod.yml",
     "sha256": "<64位小写十六进制>", "size_bytes": 6789}
  ]
}
```

字段口径：`bundle_ref` 非空字符串脱敏别名；`source` 恒为 `"authorized-export"`（写别的值记 blocked，但该字符串本身不证明来源真实性，真实性由独立验收核对 `provenance` 登记链）；`commit` 为 40 位小写十六进制完整 SHA，必须与命令行 `--expected-commit` 外部传入的预期 SHA（验收人以 `git rev-parse HEAD` 取得）逐字相等，不符记 blocked；`created_at` 为带时区偏移的 RFC3339；`provenance.exporter_ref`、`provenance.register_ref` 均为非空字符串；`enterprise_image_prefix` 为非空字符串且不以 `/` 结尾、不含空白；`enterprise_image_tag` 为非空字符串且不等于 `"latest"`（等于 `latest` 记 blocked，与 prod 缺省的不可复现风险同源拦截）；`agent_runtime_included` 必填且必须是布尔值（D1）；`entries` 为数组，每项 `kind` 只取值 `"image"` 或 `"file"`，`path` 为包内相对路径（以 `/` 分隔，不以 `/` 开头、不含 `..` 段、不含绝对盘符），`sha256` 为 64 位小写十六进制，`size_bytes` 为非负整数；`kind` 为 `"image"` 时 `ref` 必填非空，`kind` 为 `"file"` 时 `ref` 必须缺省。
- **镜像引用解析口径（检查器与清单的共同基准）**：检查器解析仓库 `prod.yml` 每个服务的 `image:` 模板。模板含 `ENTERPRISE_IMAGE_TAG` 的为企业族：把模板中的 `${ENTERPRISE_IMAGE_PREFIX:-<缺省>}` 替换为清单的 `enterprise_image_prefix`、把 `${ENTERPRISE_IMAGE_TAG:-latest}` 替换为清单的 `enterprise_image_tag`，得到要求引用（替换只认这两种既有写法，出现其他变量写法记 blocked 并点名模板原文）。其余模板（nginx/postgres/redis 的裸钉版本）要求引用即模板原文。要求集合为去重后的引用全集；服务名 `agent-runtime` 的模板单独归类，`agent_runtime_included` 为 `true` 时进入要求集合、为 `false` 时移出要求集合并在输出的 `agent_runtime_included` 回显 `false`。清单中出现要求集合之外的 image 条目（多带、错前缀、错标签、`latest` 标签）一律按失败处理，见第 6 节短语表。
- **文件条目闭包（定死）**：必填文件共 5 项——`enterprise/deploy/docker-compose/prod.yml`、`enterprise/deploy/nginx/gateway.conf`、`enterprise/deploy/nginx/includes/admin-locations.conf`、`enterprise/deploy/nginx/includes/portal-locations.conf`、`enterprise/deploy/config/policies.yaml`。允许出现但不要求的文件只有 `enterprise/deploy/nginx/gateway.tls.conf` 一项。禁止条目：`path` 任一路径段等于 `certs`、或以 `.pem`、`.key` 结尾、或基名等于 `.env` 或以 `.env.` 开头的条目，一律按失败处理并点名 `forbidden-entry:<path>`（证书与环境变量文件只能在断网现场生成，绝不入包）。包根目录下必须存在目录 `enterprise/plugins/` 且非空、且含文件 `enterprise/plugins/moderation-pii-baseline/manifest.yaml`（D5 粒度）；目录缺失类问题记 blocked 而非 failed（包布局不完整属证据不齐，见 §5.1）；插件目录内的其余文件不逐项 sha，但目录里出现以 `.pem`、`.key` 结尾的文件名同样触发 forbidden（现场扫描插件目录文件名，不读其内容）。

## 5. 改动清单

### 5.1 `enterprise/deploy/offline/check_offline_bundle.py`（新增离线检查器）

- 位置：新文件。顶层函数 `load_prod_images(prod_path)`、`required_images(prod, manifest)`、`evaluate(bundle_dir, manifest, prod, expected_commit=None)`、`main(argv)`；模块级常量 `EXIT_OK=0`、`EXIT_FAILED=1`、`EXIT_BLOCKED=2`、`COMMIT_RE=re.compile(r"^[0-9a-f]{40}$")`、`SHA256_RE=re.compile(r"^[0-9a-f]{64}$")`、`ONSITE_STATUS="blocked-not-verified-on-airgap-machine"`、`REQUIRED_FILES`（§4 五项元组）、`ALLOWED_OPTIONAL_FILES`（§4 一项元组）、`REQUIRED_PLUGIN_FILE="enterprise/plugins/moderation-pii-baseline/manifest.yaml"`。导入仅限标准库 `argparse/hashlib/json/re/sys` 加 `yaml`（PyYAML）一个可选依赖；文件内不得出现 `subprocess`、`socket`、`urllib`、`requests.`、`kubectl`、`docker`、`os.system`、`Popen` 子串，不得以任何方式调用外部命令或访问网络（§6 FR-5 以源码扫描断言；预期 SHA 与包目录都由调用方传入，检查器不猜默认路径、不执行 `git`）。
- 改之前：无任何机器可执行的离线包完整性检查；导出侧只有 README 的在线 `pull/tag/push` 手工命令，断网侧无闭包定义，缺镜像、缺文件、sha 对不上、证书混入四类问题全部要到起栈时才爆。
- 改之后（伪代码，实施时按此结构落地）：

```python
# 常量与错误口径:
#   ConfigError -> 退出 2 (blocked): PyYAML 未安装 / prod.yml 缺失或解析失败 /
#   模板出现 ENTERPRISE_IMAGE_PREFIX/TAG 之外的变量写法.
#   根因: 与 ED-125 检查器同判据 — 环境缺失记 blocked 不静默放行 (见 §2 先例行).

def load_prod_images(prod_path):
    doc = yaml.safe_load(prod_path.read_text("utf-8"))
    base_refs, enterprise_templates = set(), {}   # 服务名 -> 模板原文
    for svc_name, svc in (doc.get("services") or {}).items():
        template = str(svc["image"])
        if "ENTERPRISE_IMAGE_TAG" in template or "ENTERPRISE_IMAGE_PREFIX" in template:
            enterprise_templates[svc_name] = template
        else:
            base_refs.add(template)
    # 例外: 模板缺 image 键的服务直接抛 ConfigError("prod-service-image-missing:<svc_name>")
    return {"base_refs": base_refs, "enterprise_templates": enterprise_templates}

def _resolve(template, prefix, tag):
    # 把 ${ENTERPRISE_IMAGE_PREFIX:-...} 整体换成清单 prefix,
    # 把 ${ENTERPRISE_IMAGE_TAG:-...} 整体换成清单 tag; 其余 ${...} 原样检出触发 blocked.
    out = re.sub(r"\$\{ENTERPRISE_IMAGE_PREFIX(?::-[^}]*)?\}", prefix, template)
    out = re.sub(r"\$\{ENTERPRISE_IMAGE_TAG(?::-[^}]*)?\}", tag, out)
    if "${" in out:
        raise ConfigError("prod-template-variable:<原模板>")
    return out

def required_images(prod, manifest):
    refs = set(prod["base_refs"])
    for svc_name, template in prod["enterprise_templates"].items():
        if svc_name == "agent-runtime" and manifest.get("agent_runtime_included") is False:
            continue
        refs.add(_resolve(template, manifest["enterprise_image_prefix"],
                           manifest["enterprise_image_tag"]))
    return refs

def evaluate(bundle_dir, manifest, prod, expected_commit=None):
    # 返回 {"manifest_status": ..., "onsite_install_status": ONSITE_STATUS,
    #       "agent_runtime_included": <回显或 None>, "reasons": [...]}
    # 前置形状校验 (证据不齐记 blocked, 不抛异常):
    #   expected_commit 缺失/不合 COMMIT_RE -> blocked "expected-commit-missing-or-malformed"
    #   manifest 非 dict / source != "authorized-export" / bundle_ref 为空 /
    #   created_at 不是带偏移的 RFC3339 / commit 不合 COMMIT_RE /
    #   commit != expected_commit -> blocked "commit-mismatch:manifest=<记录值>"
    #   provenance 缺失或任一别名为空 -> blocked "manifest-shape:provenance.<字段名>"
    #   enterprise_image_prefix 为空/以 / 结尾/含空白 -> blocked "manifest-shape:enterprise_image_prefix"
    #   enterprise_image_tag 为空或 == "latest" -> blocked "manifest-shape:enterprise_image_tag"
    #   agent_runtime_included 缺失或不是 bool -> blocked "manifest-shape:agent_runtime_included"
    #   entries 不是数组 / 任一项 kind 不在 {image,file} / path 为绝对路径或含 .. 段 /
    #   sha256 不合 SHA256_RE / size_bytes 不是非负整数 /
    #   image 项 ref 为空 / file 项带 ref -> blocked "manifest-shape:entries[<下标>].<字段名>"
    #   插件目录 enterprise/plugins 不存在、为空、或缺 REQUIRED_PLUGIN_FILE
    #     -> blocked "plugins-layout-incomplete"
    #   bundle_dir 不存在或 manifest.json 缺失/非合法 JSON -> blocked "bundle-not-loadable"
    # 事实断言 (值已成形但事实不符记 failed):
    #   要求集合中缺任一引用 (清单无对应 image 条目或 ref 对不上)
    #     -> failed "missing-image-entry:<要求引用>"
    #   image 条目 ref 不在要求集合内 -> failed "unexpected-image-entry:<ref>"
    #   image 条目 path 不在 images/ 目录下或不以 .tar 结尾
    #     -> failed "image-path-shape:<path>"      # tar 只许放 images/ 约定目录
    #   任一条目 path 重复 或 image 条目 ref 重复 -> failed "duplicate-entry:<path 或 ref>"
    #   必填五文件缺任一条目 -> failed "missing-file-entry:<path>"
    #   file 条目 path 不在 必填五项+允许一项 之内 -> failed "unexpected-file-entry:<path>"
    #   任一条目在包内文件不存在 -> failed "bundle-file-missing:<path>"
    #   任一条目 size_bytes != 实际字节数 -> failed "size-mismatch:<path>"
    #   任一条目 sha256 != 包内文件实时计算 sha256 -> failed "sha256-mismatch:<path>"
    #   任一条目命中禁止规则 (certs 段/.pem/.key/.env 类)
    #     -> failed "forbidden-entry:<path>"      # 先于存在性判定, 禁入物存在与否都不放行
    #   插件目录内文件名以 .pem/.key 结尾 -> failed "forbidden-entry:enterprise/plugins/<文件名>"
    # 全部通过 -> manifest_status = "passed"; reasons 收集全部再判定, 不短路.
    ...

def main(argv=None):
    # argparse: --bundle-dir (缺省 None) / --prod-file (缺省为脚本相对仓库的
    #           enterprise/deploy/docker-compose/prod.yml) / --expected-commit (缺省 None)
    # 流程: --bundle-dir 缺失/为空 -> 打印 blocked JSON 退出 2, 不读任何默认包路径;
    #       清单 load 失败 (缺失/非 JSON) -> blocked 退出 2;
    #       result = evaluate(...); 单行 JSON (sort_keys=True) 输出, 恒含 onsite_install_status.
    #       manifest_status failed -> 1; blocked -> 2; passed -> 0.
    # 退出 0 只代表清单结论通过; onsite_install_status 永远是 blocked-not-verified 字样.
```

- 为什么这样改：要求集合由真实 `prod.yml` 机器导出而非手写镜像清单，模板今后增删服务时检查器自动跟随、漂移即测试变红（与 §2 的 ED-125 清单不变量同思路）；企业族引用去掉 `:-latest` 缺省、改由清单钉死标签并双向比对（缺条目、错标签、多条目三向都失败），杜绝「包里带了 latest、现场拉到别的版本」；禁入规则先于存在性判定，证书混入无论文件在不在包里都判失败；sha 与大小实时复算而非只信清单自报，清单造假在本地即可拆穿；形状问题记 blocked、事实不符记 failed，与 C-01 的状态语义逐字对齐。

### 5.2 `tests/test_offline_package_bundle.py`（新增离线测试）

- 位置：新文件。模块顶部以 `importlib.util.spec_from_file_location` 载入 `enterprise/deploy/offline/check_offline_bundle.py` 为 `checker` 模块（脚本不在包内，不改 `sys.path`，与 ED-125 测试同法）；`REPO_ROOT = Path(__file__).resolve().parents[1]`，真实模板为 `REPO_ROOT / "enterprise/deploy/docker-compose/prod.yml"`，真实必填文件从仓库根按 §4 五项相对路径读取其字节。模块级工厂：`make_manifest(**overrides)` 返回 §4 冻结形状的合法清单（`commit` 用 40 位 `1` 填充的假 SHA 并在注释中声明其为合成样本，`enterprise_image_prefix` 取 `"ghcr.io/demondamon"`、`enterprise_image_tag` 取 `"2026.07.16-test"` 字面量，`agent_runtime_included` 缺省 `True`，`entries` 由 `make_fake_bundle` 在回填后组装）；`make_fake_bundle(tmp_path)` 在临时目录建包：按真实相对路径复制五项必填文件与允许项的仓库字节、建 `enterprise/plugins/moderation-pii-baseline/manifest.yaml` 写合成小文本、为期望引用逐个写 `images/<repo>.tar` 小文件（内容为字面量 `b"fake-image-tar:<repo>"`），再以 `hashlib.sha256` 对落盘字节计算生成条目，写 `manifest.json` 并返回（包目录, 清单 dict）。合成包的 passed 只证明判定逻辑对该形状放行，永不计入真实导出或断网安装通过（§7.1）；§6 中凡以 `manifest_status` 简写断言的用例，调用 `evaluate` 时必须显式传入工厂假 SHA 作 `expected_commit`（与清单 `commit` 同值），不得省略入参走缺省阻断分支冒充被测逻辑。
- 改之前：离线包闭包、sha 复算、禁入拦截均无任何自动化覆盖（§2 表首行）。
- 改之后：测试函数逐条对应 §6 的 AC（条数以 §6 为准，不另行计数），全部只读本地文件；真实模板用例直接对仓库 `prod.yml` 断言闭包推导，镜像集合今后漂移即测试变红，这正是要的回归信号；合成文件永不写仓库路径。

### 5.3 `enterprise/deploy/README.md`（文档口径收口）

- 位置：阿里云 ACR 一节结束处（现「## Local Development Startup Order」之前）新增「离线部署包（ED-129）」一节，含四块：包布局、清单模板、导出侧步骤、断网侧顺序。不改既有任何命令块的其余内容。
- 改之前：两套私有仓库流程都以「部署主机与仓库网络可达」为前提，断网场景不在文档口径内；读者无法区分三件性质不同的事：包里该带哪些镜像、清单齐与装成是两回事、证书与 env 为何不能入包。
- 改之后：新一节正文定死以下口径——(1) 包布局：包根含 `manifest.json`、`images/*.tar`、按仓库相对路径保存的五项必填文件（§4 定死清单）、`enterprise/plugins/` 整树；相对布局不许压扁，否则 compose 的 `../` 挂载在现场无处可指。(2) 导出侧（在线机器）：对要求集合中每个引用依次拉取、原样 `save` 为条目声明的 tar 路径记录、并把条目 `ref` 改写为清单前缀加钉死标签后重新保存（标签改写须在导出机器完成，断网侧不做任何 retag）；逐文件以 `sha256sum` 取值手工填清单（本节附 §4 清单的脱敏模板抄本），清单 `commit` 填导出所用完整提交 SHA、`agent_runtime_included` 由导出操作者当场选定（D1，选 `false` 时同节明文禁止现场启用 managed-agents profile）；导出完成后在导出机器先跑 §7.1 的检查器定式自验一遍，清单结论非 passed 的包不得出门。(3) 断网侧顺序（现场执行，本条不验）：先离线核 sha（用系统自带 `sha256sum -c` 形态逐项对），再逐个 `load` 条目的 tar，再以清单的 prefix/tag 写入现场 env 文件并执行带 `--profile postgresql`（含 agent-runtime 时另加该 profile）的 compose 起栈命令，全程禁止 `pull` 与 `build` 子命令（缺镜像立即停手回查包完整性，不许联网补拉）；证书与 env 文件、JWT 密钥全部现场生成，包内出现即整包作废重导。(4) 三项未决面：K8s 路径（D2）、桌面安装器入包（D3）、清单生成脚本（D4）未决前均不在断网操作范围内，现有桌面 DMG/NSIS 自带后端属 WT03 制品、不得当作企业服务端离线包交付。

## 6. FR / NFR / AC

- **FR-1**：要求镜像集合由真实 `prod.yml` 机器导出而非手写清单。WHEN 检查器解析仓库 `prod.yml` 并以清单声明的 prefix/tag 求值，THEN 要求集合等于裸钉三镜像（nginx/postgres/redis 的原文引用）加企业族四仓库（gateway/web-portal/admin-console/agent-runtime，各取清单 prefix 与钉死 tag）的去重全集；清单 `agent_runtime_included` 为 `false` 时集合减去 agent-runtime 一项并在输出回显 `false`，为 `true` 时全数在册。
  - AC-1.1：`tests/test_offline_package_bundle.py::test_required_images_derived_from_real_prod` 以工厂清单的字面量 prefix/tag（`ghcr.io/demondamon` 与 `2026.07.16-test`）断言 `required_images(load_prod_images(REAL_PROD), manifest)` 等于独立写死的期望集合字面量（八行引用：`nginx:1.27-alpine`、`postgres:16-alpine`、`redis:7-alpine` 及企业四仓库的 `ghcr.io/demondamon/enterprise-<repo>:2026.07.16-test`，gateway 只出现一次），并断言同一集合在 `agent_runtime_included` 置 `false` 后恰少 `enterprise-agent-runtime` 一项；期望集合不读取检查器常量。
- **FR-2**：清单形状、来源归属与提交绑定只认冻结形状。WHEN 清单出现缺包目录、缺 `--expected-commit`、预期 SHA 不合 40 位十六进制、清单 `commit` 与预期不符、`source` 非 `authorized-export`、`enterprise_image_tag` 为 `latest` 或空、`agent_runtime_included` 缺失或非布尔、`created_at` 无时区偏移、`provenance` 任一别名为空、或条目字段畸形（kind 出枚举、path 绝对或含 `..` 段、sha 非 64 位小写十六进制、size 非非负整数、image 项缺 `ref`、file 项多带 `ref`），THEN `manifest_status` 恒为 `blocked`（对应退出 2）并点名字段；仅形状全合且 `commit` 逐字相符时才进入事实断言。
  - AC-2.1：`tests/test_offline_package_bundle.py::test_malformed_manifest_shape_is_blocked` 以七个变体逐一断言 `manifest_status == "blocked"` 且 reasons 含对应短语（`source` 改 `"manual-fill"`、`enterprise_image_tag` 改 `"latest"`、`agent_runtime_included` 删除、`commit` 改 12 位短串、条目 path 改 `"../escape.tar"`、条目 sha256 改大写、file 项多带 `ref`）；`tests/test_offline_package_bundle.py::test_missing_or_mismatched_expected_commit_is_blocked` 断言缺 `--expected-commit` 而带 `--bundle-dir` 时 `main(...) == 2`、预期传 40 位 `2` 填充而清单为 40 位 `1` 填充时含 `commit-mismatch:` 前缀、`--bundle-dir` 指向不存在的 `tmp_path` 时 `main(...) == 2`。
- **FR-3**：包完整性按事实断言三向核对。WHEN 清单形状合格，THEN 要求镜像缺条目、清单多带未要求引用或 `latest` 引用、image 条目落在 `images/` 之外或非 `.tar` 结尾、必填五文件缺条目、清单多带闭包外文件条目、任一条目在包内不存在、大小或 sha256 与包内文件实时值不符、条目路径或引用重复，任一发生使 `manifest_status` 为 `failed` 并点名对应短语（§5.1 短语表逐字为准）；全部相符才可为 `passed`。
  - AC-3.1：`tests/test_offline_package_bundle.py::test_fake_bundle_roundtrip_passes` 以 §5.2 工厂的合成包经 `main(["--bundle-dir", <tmp 包>, "--expected-commit", <工厂假 SHA>])` 断言退出码 0 且输出 JSON 的 `manifest_status == "passed"`（此为检查器逻辑正例，不构成真实导出证据）；`tests/test_offline_package_bundle.py::test_missing_image_entry_fails` 从工厂清单删去 gateway 条目后断言 `failed` 且含 `missing-image-entry:` 前缀，删必填文件 `policies.yaml` 条目后断言含 `missing-file-entry:enterprise/deploy/config/policies.yaml`。
  - AC-3.2：`tests/test_offline_package_bundle.py::test_tampered_bundle_content_fails` 以三组篡改分别断言 `failed`：改写某个 tar 文件一字节（清单不变）含 `sha256-mismatch:` 前缀；把某 tar 文件截短（含 `size-mismatch:` 或 `sha256-mismatch:` 前缀，两者在理由中同时出现亦可、断言时取其一并在测试注释写明）；把 gateway 条目 `ref` 的标签改成 `latest` 含 `unexpected-image-entry:` 前缀；删去包内某个 tar 文件含 `bundle-file-missing:` 前缀。
- **FR-4**：凭据禁入与路径安全机器拦截。WHEN 条目 `path` 命中 `certs` 路径段、`.pem`/`.key` 结尾、`.env` 类基名，THEN 无论该文件是否存在都判 `failed` 并点名 `forbidden-entry:<path>`；插件目录内出现 `.pem`/`.key` 结尾文件名同样判失败；`enterprise/plugins` 目录缺失、为空或缺基线 `manifest.yaml` 记 `blocked` 的 `plugins-layout-incomplete`。
  - AC-4.1：`tests/test_offline_package_bundle.py::test_forbidden_entries_fail_even_when_absent` 以两组断言：向工厂清单追加 file 条目 `enterprise/deploy/nginx/certs/privkey.pem`（包内不建该文件）断言 `failed` 且含 `forbidden-entry:enterprise/deploy/nginx/certs/privkey.pem`；向 `tmp_path` 的插件目录放入文件 `evil.key` 后断言 `failed` 且含 `forbidden-entry:enterprise/plugins/evil.key`。
  - AC-4.2：`tests/test_offline_package_bundle.py::test_plugins_layout_incomplete_is_blocked` 删去工厂包的 `enterprise/plugins` 整目录后断言 `manifest_status == "blocked"` 且含 `plugins-layout-incomplete`。
- **FR-5**：分账落点恒定输出。WHEN 检查器求值（无论通过、失败还是阻断），THEN 输出恒含 `onsite_install_status` 等于 `"blocked-not-verified-on-airgap-machine"` 且恒不含任何可读作「已在断网机器装成」的字段取值；`agent_runtime_included` 为 `false` 时输出回显 `false`，为 `true` 时回显 `true`，形状未过时回显 `null`。
  - AC-5.1：`tests/test_offline_package_bundle.py::test_onsite_status_never_claims_install` 对工厂正例、缺条目反例、形状畸形例三份结果统一断言三者的 `onsite_install_status` 均等于字面量 `"blocked-not-verified-on-airgap-machine"`，并断言 `agent_runtime_included` 回显依次为 `true`、`true`、`null`。
- **FR-6**：离线保证机器可检。WHEN 检查器求值，THEN 只读本地模板、清单与包内文件并实时计算 sha256，不发出网络请求、不调用外部进程、不探注册表；PyYAML 缺失记 `blocked` 退出 2 而非放行，与 ED-125 检查器的阻断口径一致。
  - AC-6.1：`tests/test_offline_package_bundle.py::test_checker_source_has_no_network_or_external_calls` 读取检查器源码断言以下子串全不存在：`subprocess`、`socket`、`urllib`、`requests.`、`kubectl`、`docker`、`os.system`、`Popen`；`tests/test_offline_package_bundle.py::test_missing_yaml_is_blocked_not_passed` 以 `monkeypatch.setitem(sys.modules, "yaml", None)` 加重载模块的方式断言 `main` 退出码为 2 且输出含 `"blocked"`（实现方式以 §5.1 常量注释的口径为准，实施时两条路选一写死在测试里）。

- **NFR-1**：离线、确定性、无副作用。检查器与测试只读文件、只写 `tmp_path` 临时目录与标准输出；不写清单、不改模板、不依赖当前时间（`created_at` 只校验格式不与系统时钟比对），同一输入重复运行输出逐字一致（JSON 以 `sort_keys=True` 输出）。
  - AC-NFR1.1：`tests/test_offline_package_bundle.py::test_checker_is_deterministic_and_read_only` 对同一合成包连跑两次 `evaluate` 断言结果 dict 相等，并断言求值前后仓库 `prod.yml` 与清单文件字节不变（以运行前后 `read_bytes()` 相等断言）。
- **NFR-2**：不造面门：本条不新增导出脚本、不改两套覆盖层与 CI 矩阵、不碰 gateway 清单与桌面打包面；差异清单全部落在第 9 节允许范围内。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。

## 7. 测试命令

运行前准备：解释器固定为 Python 3.12（命令一律写 `python3.12`，不使用未锁版的 `python3`），仅需仓库根目录，依赖 PyYAML（仓库既有测试栈已含，如 ED-125 检查器同样导入 `yaml`）；不需网络、不需容器运行时、不需任何镜像；新文件尚未存在时先按 §5 落地再跑。下列前两条只是局部检查，任一通过都不构成整项完成。

```bash
python3.12 -m pytest tests/test_offline_package_bundle.py -q
python3.12 enterprise/deploy/offline/check_offline_bundle.py
```

期望结果逐条定死：第一条全部离线用例通过退出 0（只证明检查器逻辑与真实模板闭包推导，合成包不计任何真实进度）；第二条打印含 `"manifest_status": "blocked"` 与 `"onsite_install_status": "blocked-not-verified-on-airgap-machine"` 的单行 JSON、退出 2（本条预期结果就是阻断：未给包目录时检查器不猜路径，退出非零是正确行为，禁止以 `; echo`、`|| true` 等写法吞掉该退出码、禁止把第二条改成期望退出 0）。本节任何命令不得联网拉镜像、不得执行 `pull`/`build`/`load` 类子命令，实施与验收全程不得运行。

### 7.1 完成判定

整项的清单侧完成判定只有一条串联命令：离线测试与带包目录入参的检查器必须在同一命令链内先后退出 0，缺一不可，单独任一局部结果不算完成。真实导出包的路径由独立验收人通过环境变量 `ED129_BUNDLE_DIR` 传入（未设置、为空或指向不存在/不合法清单的目录时检查器记 `blocked` 退出非零、整项不通过，不得改走默认路径猜测）；预期完整 SHA 由命令外层以 `git rev-parse HEAD` 取得后经 `--expected-commit` 传入，外层取得 SHA 的命令不属于检查器进程，检查器自身不执行 `git`、不联网，与清单 `commit` 不一致时记 `blocked`。该串联退出 0 仍只是必要条件：独立验收人另行核实来源登记链（`provenance` 两别名可查证）、导出介质交接一致、且断网现场证据（按 §5.3 顺序的 load 与起栈记录、健康探针结果，脱敏后落 C-03 旁文件并与同次运行对应）齐备后，才可按 §4 的 C-01 条记整项 `passed`；来源或现场证据无法证实记 `blocked`，核实现场实际联网补拉过镜像记 `failed`。在现场证据补齐之前，整条结论上限恒为 `blocked`，`reason` 分段写明清单结论与安装结论，不因串联退出 0 而升格。

- 判定命令：`python3.12 -m pytest tests/test_offline_package_bundle.py -q && python3.12 enterprise/deploy/offline/check_offline_bundle.py --bundle-dir "$ED129_BUNDLE_DIR" --expected-commit "$(git rev-parse HEAD)"`

## 8. 回滚方式

删除新增的 `enterprise/deploy/offline/check_offline_bundle.py` 与 `tests/test_offline_package_bundle.py`，并还原 `enterprise/deploy/README.md` 的离线部署包新增一节，即回到实施前状态；或等价地回退本规划名下的实施提交。`prod.yml`、两套覆盖层、gateway 清单四件、全部 Dockerfile 与生产代码在本规划内零改动，无配置开关、无数据迁移、无运行态可回滚对象；已导出的离线包是运营侧介质（包内文件按其自身清单提交留存），不在本条回滚范围，若日后依本规划结论另立导出脚本立项，其回滚按该立项的提交范围单独界定。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/deploy/offline/check_offline_bundle.py
enterprise/deploy/README.md
tests/test_offline_package_bundle.py
```

- 不得碰的文件或函数：`enterprise/deploy/docker-compose/prod.yml`、`prod.ecloud.yml`、`prod.aliyun.yml`（只读输入）、`enterprise/deploy/gateway/deployment.yaml`、`hpa.yaml`、`service.yaml`、`values.example.yaml`、`check_elastic_scaling.py`、`lint-manifests.sh`（ED-125 面，只读引用口径）、`enterprise/apps/Dockerfile.next`、`enterprise/apps/gateway/Dockerfile`、`enterprise/apps/agent-runtime/Dockerfile`、`.github/workflows/enterprise-images.yml`、`.github/workflows/build-desktop.yml`、`packaging/` 全部脚本与 spec、`desktop/` 全部构建配置（含 `electron-builder.yml`、`package.json`）、主规划文件、台账与登记文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
