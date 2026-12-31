# AGW-02 托管会话校验 Agent 可见范围

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `main`，提交 `94e0a1ed3`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

持有会话写入权限的凭证也不能为不在可见范围内的用户创建 Agent 会话；可见范围判定与门户列表使用同一套分配键口径。

## 2. 根因与证据

对应主规划 E-02。第一步必须先写失败测试坐实；若测试证明已被上游拦截，停止实施并修订主规划证据。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `create_session` 只查租户、启停、版本、环境，不查可见范围 | `agenticx/managed/host/service.py` `SessionService.create_session` | 195 至 247 |
| Agent 记录已带 `assignment_keys`，运行时能拿到 | `agenticx/managed/protocol.py` `AgentRecord.assignment_keys`；管理台 `lib/ma/records.ts` `toMaAgentRecord` | protocol.py 455；records.ts 28 |
| 分配键唯一解析在 iam-core，含部门链与用户组 | `enterprise/packages/iam-core/src/repos/assignment-keys.ts` `resolveAssignmentKeysForUser` | 29 起 |
| 内部用户授权接口只返回 scopes | `enterprise/apps/admin-console/src/app/api/internal/ma/user-authorization/route.ts` GET | 全文件 |
| 运行时代表用户时主体已收敛为发起人 | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` `PrincipalAuthenticator.authenticate` 与 `_intersect_user_scopes` | 384 至 436 |
| 服务构建点 | `agenticx/managed/host/app.py` `create_ma_app` 内 `SessionService(...)` | 113 起 |

## 3. In scope / Out of scope

### In scope

- 内部 `user-authorization` 接口新增返回 `assignment_keys`（用 `resolveAssignmentKeysForUser` 计算，参数取该接口已查到的用户 email 与 deptId）。
- 框架 `SessionService` 增加可选的可见范围检查器；企业运行时注入基于控制平面的实现。
- `create_session` 在 Agent 启用检查后执行判定。
- 测试：框架单测与企业运行时单测、内部接口单测。

### Out of scope

- 已有会话续聊时重新判定：本期只管新建会话；存量会话重查另立后续项。
- 桌面领取任务时的可见范围检查（`desktop_access.py` 已有，不动）。
- 门户 Agent 列表逻辑（已有 `listAgentsVisibleToKeys`，不动）。

## 4. 契约引用

实现 C-01（业务用户是判定主体，代表用户时取发起人，与 `Principal.user_id` 收敛结果一致）、C-04（检查器未注入时框架单机模式行为不变，等价于 `off`；企业运行时始终注入）。

### 关键决策与不变量

- 判定规则：`ma:admin` 直接放行。否则检查器返回该用户的分配键集合；Agent 的 `assignment_keys` 为空列表视为存量未限定记录（生产创建侧已强制非空），不限制；非空时集合相交则放行，不相交拒绝。实施时发现测试与存量记录大量使用空列表，空列表按拒绝会导致既有链路整体中断，故采用此口径。
- 拒绝使用与 Agent 不存在相同的响应：`MAError(AGENT_NOT_FOUND, "agent not found")`，不泄露 Agent 是否存在（错误码定义在 `agenticx/managed/errors.py`，`AGENT_NOT_FOUND` 为 404)。
- 检查器返回 None（用户不存在或控制面无此用户）按拒绝处理，同样返回 `agent_not_found`。
- 检查器抛异常（网络、超时）返回 `MAError(INTERNAL, "agent access unavailable")`，不静默放行。

## 5. 改动清单

### T-1 内部接口返回分配键

- 位置：`enterprise/apps/admin-console/src/app/api/internal/ma/user-authorization/route.ts` 的 GET，在已有 `getAdminUser` 与 `getUserRolesDetail` 之后。
- 改之前：返回 `{tenant_id, user_id, scopes}`。
- 改之后：新增 `assignment_keys`，调用 `resolveAssignmentKeysForUser(tenantId, userId, user.email, user.deptId)`。字段是新增的，旧调用方不受影响。

### T-2 框架检查器与创建判定

- 位置：`agenticx/managed/host/service.py` 的 `SessionService.__init__` 与 `create_session`（195 行起）；类型定义同文件顶部。
- 改之前：构造参数为 config、event_log、registry、builder；创建时无可见范围判定。
- 改之后：新增可选参数 `assignment_keys_resolver`，类型为 `Callable[[Principal], Awaitable[frozenset[str] | None]] | None`，缺省 None。创建流程在 Agent 状态检查后加：

```python
if self._assignment_keys_resolver is not None and "ma:admin" not in principal.scopes:
    keys = await self._assignment_keys_resolver(principal)
    if keys is None or not (set(agent.assignment_keys) & keys):
        raise MAError(AGENT_NOT_FOUND, "agent not found")
```

异常不捕获，由调用层转 `internal_error`，与上条不变量一致（框架层已有的异常处理方式为准，不新增兜底）。

### T-3 企业运行时注入检查器

- 位置：`enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 的 `AdminConsoleClient.user_authorization`（160 行起）与自动认证器 `_intersect_user_scopes`（384 行起）同层新增 `assignment_keys_for(tenant_id, user_id)`；`agenticx/managed/host/app.py` `create_ma_app`（113 行）的 `SessionService(...)` 增加参数。
- 改之前：控制平面只有 scopes 解析；服务构建不传检查器。
- 改之后：`assignment_keys_for` 复用 `user_authorization` 的响应（同一短缓存，避免两次请求），取 `assignment_keys` 字段转 frozenset；字段缺失或用户不存在返回 None。企业运行时的服务构建处把该方法绑定为检查器传入；框架单机入口不传，保持原行为。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户分配键与 Agent 可见范围不相交，THEN 创建会话返回与 Agent 不存在相同的 404。
  - AC-1.1 [agent-access-denied]：`enterprise/apps/agent-runtime/tests/test_agent_access.py::test_create_session_denied_when_agent_not_visible`，注入返回不相交键集的检查器，断言抛出错误码 `agent_not_found` 且会话未落库。
  - AC-1.2 [framework-default-allow]：同文件 `test_create_session_allowed_without_resolver`，检查器为 None 时同场景创建成功（先行坐实测试，实现前此例与上一例一并断言当前行为差异）。
- **FR-2**：WHEN 用户分配键相交，或调用方有 `ma:admin`，THEN 创建成功。
  - AC-2.1 [agent-access-allowed]：`test_agent_access.py::test_create_session_allowed_when_visible`，键集含 `dept:<id>` 且 Agent 配置同键，断言创建成功；另一例 `test_create_session_allowed_for_admin` 用 `ma:admin` 主体断言成功。
- **FR-3**：WHEN 检查器返回 None，THEN 按拒绝返回 `agent_not_found`。
  - AC-3.1 [agent-access-unknown-user]：`test_agent_access.py::test_create_session_denied_when_keys_unknown`，检查器返回 None，断言 `agent_not_found`。
  - AC-3.2 [resolver-unknown-user]：`test_agent_access.py::test_assignment_keys_for_returns_none_for_unknown_user`，控制面响应缺 `assignment_keys` 或用户不存在时，企业运行时检查器返回 None（不抛给创建流程当放行）。
- **FR-4**：WHEN 内部用户授权接口被调用，THEN 响应包含用唯一解析算出的 `assignment_keys`。
  - AC-4.1 [internal-keys]：`enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/internal-routes.test.ts::user-authorization 返回 assignment_keys`，断言字段存在且含 `all` 与用户自身 id。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | agent-access-denied | REQ | T-2 | enterprise/apps/agent-runtime/tests/test_agent_access.py::test_create_session_denied_when_agent_not_visible | 错误码 agent_not_found 且无会话记录 |
| AC-1.2 | framework-default-allow | REQ | T-2 | enterprise/apps/agent-runtime/tests/test_agent_access.py::test_create_session_allowed_without_resolver | 创建成功 |
| AC-2.1 | agent-access-allowed | REQ | T-2 | enterprise/apps/agent-runtime/tests/test_agent_access.py::test_create_session_allowed_when_visible | 创建成功（含 admin 例） |
| AC-3.1 | agent-access-unknown-user | REQ | T-2 | enterprise/apps/agent-runtime/tests/test_agent_access.py::test_create_session_denied_when_keys_unknown | 错误码 agent_not_found |
| AC-3.2 | resolver-unknown-user | REQ | T-3 | enterprise/apps/agent-runtime/tests/test_agent_access.py::test_assignment_keys_for_returns_none_for_unknown_user | 检查器返回 None |
| AC-4.1 | internal-keys | REQ | T-1 | enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/internal-routes.test.ts::user-authorization 返回 assignment_keys | 响应含 all 与用户 id |

## 7. 测试命令

```bash
python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_agent_access.py -q
pnpm -C enterprise --filter @agenticx/app-admin-console test -- internal-routes
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_agent_access.py -q && pnpm -C enterprise --filter @agenticx/app-admin-console test -- internal-routes`

## 8. 回滚方式

企业运行时不注入检查器即回到原行为（删除构建处参数）；接口新增字段是加性的，无需回滚。

## 9. 越界边界（no-scope-creep）

```text
agenticx/managed/host/service.py
agenticx/managed/host/app.py
enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py
enterprise/apps/agent-runtime/tests/test_agent_access.py
enterprise/apps/agent-runtime/tests/fakes.py
enterprise/apps/agent-runtime/ma_agent_runtime/app.py
enterprise/apps/admin-console/src/app/api/internal/ma/user-authorization/route.ts
enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/internal-routes.test.ts
```

- 不得碰：`desktop_access.py` 的领取检查、门户 `listAgentsVisibleToKeys`、会话事件与状态机、代表用户收敛逻辑（`_intersect_user_scopes` 只允许复用其缓存，不改语义）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
