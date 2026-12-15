# Gateway Kubernetes 部署

Enterprise Go 网关的容器化交付资产：Deployment、Service、HPA 与探针配置。

## 前置

- 已构建镜像：`bash enterprise/apps/gateway/scripts/build-image.sh`
- 集群内创建 Secret（示例）：

```bash
kubectl create secret generic agenticx-gateway-env \
  --from-literal=DATABASE_URL='postgresql://...' \
  --from-literal=REDIS_URL='redis://...' \
  --from-literal=AUTH_JWT_PUBLIC_KEY="$(cat jwt.pub)"
```

## 应用清单

```bash
kubectl apply -f deployment.yaml -f service.yaml -f hpa.yaml
```

参数模板见 `values.example.yaml`（供 Helm/Kustomize 迁移参考，本目录为 plain YAML）。

## 探针与指标

| 路径 | 用途 |
|------|------|
| `GET /healthz` | 存活探针 — 进程可用即 200 |
| `GET /readyz` | 就绪探针 — 检查 PG / Redis（若配置）与策略快照 |
| `GET /metrics` | Prometheus — `agx_gateway_http_requests_total`、`agx_gateway_http_request_duration_seconds`、`agx_gateway_active_streams` 等 |

环境变量 `GATEWAY_METRICS=off` 可关闭 `/metrics`（默认 on）。

## HPA

默认 CPU 70% 扩缩；`hpa.yaml` 内注释块展示如何接入 `agx_gateway_active_streams` 自定义指标（需 Prometheus Adapter）。

### 副本口径：网关副本 ≠ 执行节点

本目录的 `replicas` 与 HPA 只管网关副本，执行节点（agent-runtime 及桌面执行侧）有几份与此无关；ED-125 只核验网关侧，不验执行节点数，网关副本数不得充作执行节点数。compose 模板中的 `gateway-a`/`gateway-b` 双实例是手工双份，不是弹性扩缩。

### 离线核验（配置结论与实测结论分离）

`check_elastic_scaling.py` 只读本地清单文件（以及显式传入的已授权脱敏观测记录），不打集群、不发流量、不联网。它的 `config_status` 只证明清单不变量成立；`measured_status` 非 `passed` 时不得报实测通过，缺记录、记录与外部传入的预期完整 SHA 不符、或证据不完整一律记阻断。局部配置核对：

```bash
python3.12 enterprise/deploy/gateway/check_elastic_scaling.py
```

整项实测核对须带已授权脱敏记录与外部预期 SHA 串联运行（定式见 ED-125 规划 §7.1），且仍须独立验收核实记录来源与同一轮负载/自动伸缩事件；合成测试样本永远不构成实测证据。

## 混合部署

公私云 + 私有化词元池路由样例见 [`hybrid/README.md`](./hybrid/README.md)。

## 验证

```bash
# 清单 lint（需 kubeconform 或 kubectl）
bash lint-manifests.sh

# 本地探针冒烟（需 gateway 进程）
bash ../../scripts/smoke-gateway-probes.sh http://127.0.0.1:8088
```

离线核验使用上面的 `python3.12 enterprise/deploy/gateway/check_elastic_scaling.py`，不走集群探测。禁止执行 `lint-manifests.sh` 作为验收依据：它在无 kubeconform 时会探测集群配置，是否联网取决于运行环境，与离线约束冲突。

## 相关

- 生产 compose 模板：`../docker-compose/prod.yml`
- 压测基线：`../../docs/perf-baselines/gateway-baseline-report.md`
