# PROD-03 运行时多副本会话亲和

核对日期：2027-01-01  
分支：`feat/prod03-replica-affinity`  
基线提交：`a53dd8f03`  
规划：`.cursor/plans/2027-01-01-prod-03-replica-affinity.plan.md`

判定：通过（空闲会话可在另一副本续聊；进行中回合的跨副本接管未作为本轮实机路径）

网关按 session id 把同一会话固定到创建时的运行时副本。杀掉该副本后，同 session 的新请求改路由到另一副本，空闲会话可以继续第二轮对话。运行时生产代码未改：事件与会话行在共享库中，另一副本通过现有 `actor_for` 加载。虚拟模型 sticky 在真实 Redis 上由两个 store 实例读到同一键。

## 环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/Users/damon/myWork/agx-prod3-replica` |
| PostgreSQL | 容器 `agw-prod-pg3`，端口 `15633`，镜像 `postgres:16` |
| Redis | 容器 `agw-prod-redis`，端口 `16379`，镜像 `redis:7-alpine` |
| 运行时 A / B | `127.0.0.1:18101` / `127.0.0.1:18102`，`MA_RUNTIME_HOME` 分别为 `/tmp/agx-prod03/home-a` 与 `home-b` |
| 网关 | `127.0.0.1:18180`，`GATEWAY_MA_RUNTIME_URLS=http://127.0.0.1:18101,http://127.0.0.1:18102` |
| 控制面夹具 | `127.0.0.1:18190`（PAT 内省、Agent 版本、用户授权） |
| 模型夹具 | `127.0.0.1:18191/v1`（固定回复 `prod03-turn-N`） |
| 健康检查缓存 | 实机将 `GATEWAY_MA_RUNTIME_HEALTH_CACHE_MS` 设为 `500` |
| curl | 一律 `--noproxy '*'` |

本机访问 `127.0.0.1` 必须绕过代理。运行时冷启动约 50–60 秒，原因是导入渠道依赖，与亲和逻辑无关。

控制面与模型使用本机夹具进程，不启动完整管理台。会话创建仍走真实运行时、真实 PostgreSQL 与真实网关 PAT 校验。

## 逐项结果

| 编号 | 项 | 结果 |
| --- | --- | --- |
| AC-1.1 至 AC-6.2 | 网关亲和单测 | 通过。`go test ./internal/server/ ./internal/virtualmodel/ -count=1` 退出码 0；`go vet ./...` 退出码 0 |
| AC-7.1 | 空闲会话第二实例续聊 | 通过。`test_replica_takeover.py` 2 passed |
| AC-8.1 | 第二实例 startup 改写 running 会话 | 通过。断言现状，未改状态机 |
| AC-9.1 | Redis 双 store 共享 sticky | 通过。`GATEWAY_STICKY_TEST_REDIS_URL=redis://127.0.0.1:16379/0` |
| 实机创建与首轮 | 经网关 `POST /ma/v1/sessions` 得 201，session `01MB81HTX7KKWVPMWY78W3Q7Y3`；首轮回复 `prod03-turn-2`，状态 `idle/end_turn` | 通过 |
| 实机亲和 | 创建、首轮、轮询、事件列表、随后 3 次 GET 均只出现在 `18101` 访问日志；`18102` 无该 session 路径 | 通过 |
| 实机杀副本后续聊 | 杀掉 `18101` 后，同 session GET 200 且 `idle`；第二轮 HTTP 200，事件含 `prod03-turn-2` 与 `prod03-turn-3`；上述请求出现在 `18102` 日志 | 通过 |
| 恢复语义 | 杀副本时会话已是 idle。另一副本从共享库加载后接受新用户消息。未测进行中的 `running` 回合被另一副本接管 | 见下文 |
| 清理 | 本包进程端口已无监听；`agw-prod-pg3` 已删。`agw-prod-redis` 仍在，因同机并行包仍占用 `agw-prod-pg1`/`pg2` | 部分完成，见清理节 |

## 命令与退出码

### 起库与迁移

```bash
docker run -d --name agw-prod-pg3 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15633:5432 postgres:16
docker run -d --name agw-prod-redis -p 16379:6379 redis:7-alpine
# pg_isready 随后 accepting connections；redis-cli ping 返回 PONG
cd enterprise && DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15633/agenticx' DATABASE_DIALECT=postgresql pnpm --filter @agenticx/db-schema db:migrate
```

- `db:migrate` 退出码 0，`migrations applied successfully`
- `drizzle.__drizzle_migrations` 102 行

工作树当时没有 `enterprise/node_modules`，迁移前临时软链到主仓依赖目录，验证结束后已删除软链。

网关 PAT 写入 `api_tokens`。明文只放在 `/tmp/agx-prod03/session.pat`，不入库。会话表对 `enterprise_agents` 有外键，因此补了租户行与 Agent 行。运行时读 Agent 清单仍走控制面夹具。

### 单测

```bash
cd enterprise/apps/gateway && go test ./internal/server/ ./internal/virtualmodel/ -count=1 && go vet ./...
# 退出码 0

cd /Users/damon/myWork/agx-prod3-replica && /opt/miniconda3/bin/python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_replica_takeover.py -q
# 2 passed，退出码 0

cd enterprise/apps/gateway && GATEWAY_STICKY_TEST_REDIS_URL='redis://127.0.0.1:16379/0' go test ./internal/virtualmodel/ -count=1 -v -run TestStickyRedisSharedAcrossStores
# PASS，退出码 0
```

未设置 `GATEWAY_STICKY_TEST_REDIS_URL` 时，该用例按仓库惯例 skip。

### 实机：创建、亲和、杀副本

两个运行时先于业务流量启动，避免后启动副本的 `SessionService.startup` 扫到另一副本上的 `running` 会话。

创建：

```bash
curl --noproxy '*' -X POST http://127.0.0.1:18180/ma/v1/sessions \
  -H "Authorization: Bearer $PAT" -H 'Content-Type: application/json' \
  -H "X-AgenticX-On-Behalf-Of: $USER" \
  -d '{"agent_id":"01MB81D20MDJQBXS16A22B0X71","source":"api"}'
```

- HTTP 201，正文 `id=01MB81HTX7KKWVPMWY78W3Q7Y3`，`status=idle`
- 运行时 A 日志：`POST /ma/v1/sessions HTTP/1.1" 201 Created`

首轮：

```bash
curl --noproxy '*' -X POST http://127.0.0.1:18180/ma/v1/sessions/01MB81HTX7KKWVPMWY78W3Q7Y3/events \
  -H "Authorization: Bearer $PAT" -H 'Content-Type: application/json' \
  -d '{"events":[{"type":"user.message","content":[{"type":"text","text":"first-turn"}]}]}'
```

- HTTP 200
- 轮询第 6 次得到 `idle end_turn`
- 事件文本 `prod03-turn-2`
- 随后对该 session 的 GET/events 只出现在 `/tmp/agx-prod03/rt-a.log`（端口 18101）。`rt-b.log` 在杀副本前没有该 session id

取证方式：对比两个运行时 uvicorn 访问日志中的路径与 session id，不以网关日志代替落点。

杀掉副本 A 后：

- `GET http://127.0.0.1:18101/healthz` 连接失败
- `GET http://127.0.0.1:18102/healthz` HTTP 200
- 等待约 1 秒（健康缓存 500ms）
- 同 session GET HTTP 200，`status=idle`，`stop_reason.type=end_turn`
- 第二轮 `POST .../events` HTTP 200
- 轮询后 `idle end_turn`
- 事件文本 `['prod03-turn-2', 'prod03-turn-3']`
- `/tmp/agx-prod03/rt-b.log` 出现该 session 的 GET/POST

### Redis 共享

```bash
docker exec agw-prod-redis redis-cli SET agx:vmsticky:prod03-live model-live EX 30
# OK
docker exec agw-prod-redis redis-cli GET agx:vmsticky:prod03-live
# model-live
docker exec agw-prod-redis redis-cli DEL agx:vmsticky:prod03-live
# 1
```

Go 用例构造两个 `NewStickyStoreFromEnv()`，实例 A `Set("prod03-sticky","model-a",...)`，实例 B `Get` 得到 `model-a`。

## 恢复语义的真实结论

1. **空闲会话**：第一轮结束后状态为 `idle`。杀掉原副本后，网关把后续请求改到另一副本。另一副本从共享 PostgreSQL 读会话与事件，接受新的 `user.message`，第二轮正常结束。本包没有改运行时生产代码，也没有改 `recover_after_restart`。
2. **进行中回合**：本轮实机在首轮已经 `idle` 之后才杀进程，没有把 `running` 中的回合交给另一副本。单元测试 `test_second_startup_recovers_running_session` 记录的是另一条现状：第二个进程执行 `startup` 时，会按现有重启恢复改写库里的 `running` 会话。因此两个副本必须先于流量启动；滚动拉起新副本会碰到这一层，本包不改该语义。
3. **工作目录**：两副本 `MA_RUNTIME_HOME` 隔离。本轮续聊只依赖共享库中的事件与状态，不依赖原副本本地工作目录文件。
4. **SSE**：单测证明绑定副本退出后已建立的流结束。实机杀副本发生在无活跃 SSE 的空闲窗口。已建立 SSE 在目标进程退出后断开，这是既定行为。

## 偏离与遗留

- A2A 入口仍只读 `GATEWAY_MA_RUNTIME_URL`，不走多副本列表。
- MA 亲和绑定存在网关进程内存，TTL 默认 3600 秒。网关重启后绑定丢失，下一次带 session id 的请求重新选择健康副本。
- 运行时 README 仍写固定单副本。本包边界不含该文档。
- 实机未覆盖：杀副本时会话仍为 `running`、跨副本共享工作目录、多网关进程共享 MA 亲和表。
- Redis 容器在本包结束时仍保留，避免打断同机并行包。PostgreSQL 容器 `agw-prod-pg3` 已删除。

## 清理

```bash
# 本包监听端口 18101/18102/18180/18190/18191 已无进程
docker rm -f agw-prod-pg3
# 退出码 0
# 未删除 agw-prod-redis：同期仍有 agw-prod-pg1、agw-prod-pg2
# 未删除并行包的数据库容器
```

清理后 `docker ps` 仍见 `agw-prod-pg1`、`agw-prod-pg2`、`agw-prod-redis`。
