# GitHub Security Advisories 批量修复（总规划）

Planned-with: Muse Ember 1.1（基于 Opus 5.6 分诊结论，在 `origin/main@63ed81862` 上逐条复核后立项）
Suggested-Impl-Model: Muse Ember 1.1（代码修复与回归测试同批完成）

## 背景

仓库 `DemonDamon/AgenticX` 的 Security Advisories 页面有 12 条待分诊报告（截至 2027-01-02 均未被 accept）。合并重复后是 8 个独立问题，本机已在 `origin/main@63ed81862` 上用无害输入逐条复现确认全部成立（Docker `mkdir` 一条经代码确认）：

| 子规划 | 合并的 GHSA | 优先级 | 一句话 |
|---|---|---|---|
| feishu-webhook-auth | 2668 / 8gvq / pc56 / 39x4 | P0 | 飞书 webhook 从不校验 verification_token 与签名，明文伪造事件可绑定设备并远程驱动桌面 agent |
| command-safety-bypass | 396p / 9rrh | P0 | `command` 前缀等 10 个向量绕过 bash_exec 确认门 |
| sandbox-escape-hardening | whvh / 8p9j / v83v / cxx9（残余） | P1 | 换行骗 `~/.ssh` 只读挂载、只读档可写连接器凭据目录、显式沙箱模式不可用时静默回退宿主机、Docker 修复漏了 `mkdir` |
| studio-token-openapi | mpcw / rcp5 | P2 | `create_studio_app()` 无 token 时 fail-open；OpenAPI 路径参数未编码可同主机路径穿越 |

## 子规划 → 推荐模型

| 子规划 | 推荐实施模型 | 理由 |
|---|---|---|
| feishu-webhook-auth | Muse Ember 1.1 | 改动集中在单个适配器 + 一个路由出口，协议细节明确 |
| command-safety-bypass | Muse Ember 1.1 | 纯分类器逻辑，判定表驱动，回归测试矩阵现成 |
| sandbox-escape-hardening | Muse Ember 1.1 | 四处小而独立的收口点 |
| studio-token-openapi | Muse Ember 1.1 | 工厂函数加一处守卫 + 两处 URL 替换点 |

## 实施顺序与发版

1. 四个子规划各写回归测试先失败、再修绿；每条一个 commit，trailer 按子规划的 Plan-Id 归档。
2. 8 个问题修完后统一发补丁版本，在 GitHub 公开公告（飞书留 2668 为主公告、其余三条标 duplicate；9rrh 标 duplicate 并入 396p；cxx9 补注 `a1f839425` 部分修复与残余修复提交），并为 P0/P1 申请 CVE。
3. 公开前给全部报告人发感谢与修复链接；2668 的 90 天窗口于 2027-03-29 到期，需在此之前完成公开。

## In scope

- 上述 8 个问题的代码修复与回归测试；为修复必须迁移的现有测试（断言了不安全行为的、构造参数缺失的）。

## Out of scope

- 绑定码生成侧改造（桌面设置页生成逻辑）、长连接模式 `feishu_longconn.py`（不受影响）、企业网关 `enterprise/`、任何顺手重构与风格清理。
- 发布、公告公开、CVE 申请等对外动作在本规划代码合入后另行执行，不在本批 commit 内。
