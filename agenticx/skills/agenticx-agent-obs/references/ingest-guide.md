# 观测上报与排错

本文与当前企业门户、Near 上报器和网关实现一致。示例里的尖括号都要换成实际值。不要把 PAT、网关凭证或工具参数写进对话、日志或 span。

## 桌面 ingest 契约

`POST {base_url}/api/desktop/agent-traces`

请求头：

- `Authorization: Bearer agx-pat-...`（Near 企业登录写入的 PAT；其它 Bearer 会 401，正文是「企业登录已失效，请重新登录」）
- `Content-Type: application/json`

请求体是 `{"spans":[...]}`。`spans` 为 1 到 200 个对象。成功时 HTTP 200，正文形如 `{"code":"00000","data":{"accepted":N}}`。同一租户、同一个 `trace_id`、同一个 `step_no` 再次插入会被忽略，不会更新旧行。

每个 span：

| 字段 | 规则 |
|---|---|
| `trace_id` | 匹配 `^near:[A-Za-z0-9._:-]{1,120}$`。`near:` 后面最长 120。Near 使用 `near:<session_id>:<run_id>`，超长时先截断 run 再截断 session。 |
| `step_no` | 从 1 开始的整数。 |
| `step_kind` | `model`、`tool`、`subagent`、`run` 之一。 |
| `status` | `ok`、`error`、`cancelled` 之一。 |
| `input_tokens`、`output_tokens`、`reasoning_tokens`、`total_tokens`、`duration_ms`、`cost_usd` | 非负整数。`cost_usd` 不接受小数；没有整数美元金额就填 `0`。网关那条路径才会写入带小数的真实费用。 |
| `model` | 可省略；字符串，最长 128。 |
| `provider` | 可省略；字符串，最长 64。 |
| `error_message` | 可省略；字符串，最长 2000。 |
| `metadata` | 可省略；必须是对象。 |

`metadata.parent_step_no` 用来挂树：`model` 和 `subagent` 指向 `run`，`tool` 指向触发它的 `model`（没有打开的 model 时指向 `run`）。`metadata.tool_name`、`metadata.subagent_name`、`metadata.agent_id` 可以放名称。服务端会强制写入 `metadata.user_id` 和 `metadata.source = "near"`，客户端写的同名字段会被盖掉。

`metadata.user_text`、`metadata.reply`、`metadata.thought` 各截到 500 字。租户策略 `traceContent` 不是 `true` 时，服务端直接删掉这三键。Near 本机还要 `enterprise.agent_action_policy.trace_content: true` 才会把它们放进请求。工具参数、工具输出、子智能体任务原文不要放进 metadata。

Near 自己上报时，token 只认 `assistant_output_completed` 上的 `usage` 或 `usage_metadata`（键名 `input_tokens` / `output_tokens` / `reasoning_tokens` / `total_tokens`，以及 `prompt_tokens` / `completion_tokens`）。`prompt_tokens_approx` 这类估算不算用量。

## Python

```python
import json
import urllib.error
import urllib.request
import uuid


def post_spans(base_url: str, pat: str, spans: list[dict]) -> dict:
    if not pat.startswith("agx-pat-"):
        raise ValueError("desktop ingest 只接受 agx-pat- PAT")
    if not 1 <= len(spans) <= 200:
        raise ValueError("spans 必须是 1 到 200 条")
    request = urllib.request.Request(
        base_url.rstrip("/") + "/api/desktop/agent-traces",
        data=json.dumps({"spans": spans}).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + pat,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read(500).decode("utf-8", "replace")
        raise RuntimeError(f"HTTP {exc.code}: {detail}") from None


def one_turn(base_url: str, pat: str, session_id: str, user_text: str, reply: str) -> dict:
    run_id = uuid.uuid4().hex
    trace_id = f"near:{session_id}:{run_id}"
    if len(trace_id) > len("near:") + 120:
        raise ValueError("trace_id 在 near: 之后不能超过 120 个字符")
    spans = [
        {
            "trace_id": trace_id,
            "step_no": 1,
            "step_kind": "model",
            "status": "ok",
            "model": "glm-5.3-flash",
            "provider": "zhipu",
            "input_tokens": 10,
            "output_tokens": 20,
            "reasoning_tokens": 0,
            "total_tokens": 30,
            "duration_ms": 800,
            "cost_usd": 0,
            "metadata": {"parent_step_no": 2, "reply": reply[:500]},
        },
        {
            "trace_id": trace_id,
            "step_no": 2,
            "step_kind": "run",
            "status": "ok",
            "model": "glm-5.3-flash",
            "provider": "zhipu",
            "input_tokens": 10,
            "output_tokens": 20,
            "reasoning_tokens": 0,
            "total_tokens": 30,
            "duration_ms": 800,
            "cost_usd": 0,
            "metadata": {"agent_id": "custom-agent", "user_text": user_text[:500]},
        },
    ]
    return post_spans(base_url, pat, spans)
```

LangChain 的 `on_llm_end`、LangGraph 节点结束时，调用上面的 `one_turn` 或 `post_spans`。没有名为 AgenticX observability 的安装包，也不要 `import` 一个不存在的 callback 类。

`base_url` 指向本机时，若环境里有 `HTTP_PROXY` / `HTTPS_PROXY`，给 `urlopen` 换一个空的 `ProxyHandler`，否则请求会绕进代理然后失败。Near 自己的上报器对 `localhost` 和 `127.0.0.1` 就是这样做的。

## TypeScript

```typescript
export async function postSpans(
  baseUrl: string,
  pat: string,
  spans: unknown[],
): Promise<{ code: string; data?: { accepted: number } }> {
  if (!pat.startsWith("agx-pat-")) {
    throw new Error("desktop ingest 只接受 agx-pat- PAT");
  }
  if (spans.length < 1 || spans.length > 200) {
    throw new Error("spans 必须是 1 到 200 条");
  }
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/desktop/agent-traces`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${pat}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ spans }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as { code: string; data?: { accepted: number } };
}
```

span 字段与 Python 示例相同：整数 token、整数 `cost_usd`、`near:` 前缀的 `trace_id`。Node 访问本机门户时同样不要让请求走 `HTTP_PROXY`。

## Go

```go
func postSpans(ctx context.Context, baseURL, pat string, spans []map[string]any) error {
    if !strings.HasPrefix(pat, "agx-pat-") {
        return fmt.Errorf("desktop ingest 只接受 agx-pat- PAT")
    }
    if len(spans) < 1 || len(spans) > 200 {
        return fmt.Errorf("spans 必须是 1 到 200 条")
    }
    body, err := json.Marshal(map[string]any{"spans": spans})
    if err != nil {
        return err
    }
    req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/api/desktop/agent-traces", bytes.NewReader(body))
    if err != nil {
        return err
    }
    req.Header.Set("Authorization", "Bearer "+pat)
    req.Header.Set("Content-Type", "application/json")
    resp, err := http.DefaultClient.Do(req)
    if err != nil {
        return fmt.Errorf("连不上门户: %w", err)
    }
    defer resp.Body.Close()
    raw, _ := io.ReadAll(io.LimitReader(resp.Body, 500))
    if resp.StatusCode < 200 || resp.StatusCode >= 300 {
        return fmt.Errorf("HTTP %d: %s", resp.StatusCode, raw)
    }
    return nil
}
```

需要的标准库是 `bytes`、`context`、`encoding/json`、`fmt`、`io`、`net/http`、`strings`。本机门户若走了系统代理，把 `http.DefaultClient` 换成 `Transport.Proxy` 为 nil 的 client。

## 网关只补一条 model 步骤

把 OpenAI 兼容请求发到网关的 `/v1/chat/completions`。`Authorization` 用这个网关本来就要求的凭证，观测头不能代替鉴权。

要让这条补全出现在观测中心，两个头缺一不可：

- `X-AgenticX-Trace-Id`：非空，最长按网关侧关联 id 处理；不要求 `near:` 前缀。
- `X-AgenticX-Trace-Step`：正整数。空、0 或非数字时，网关不写观测 span。

可选：

- `X-AgenticX-Trace-Stage`：只保留字母、数字、`.`、`_`、`-`，最长 64，写入 `metadata.stage`。出现其它字符时整段丢弃。
- `X-AgenticX-Session-Id`：当前请求还没有 session 时写入 `metadata.session_id`。
- `X-AgenticX-Deployment-Id`
- `X-Agenticx-Agent-Id`（`Agenticx` 的 `x` 是小写）

网关写入的 `step_kind` 固定是 `model`。它不创建 `tool`、`subagent`、`run`。token 和 `cost_usd` 用这次补全的结算结果，费用可以是小数。提示词和补全预览默认不落库；只有网关进程把 `GATEWAY_TRACE_IO_CAPTURE` 设为 `1`、`on` 或 `true` 时，才会在 `metadata.io` 里放截断并脱敏后的预览。

错误写法 `X-Trace-Id`、`X-Trace-Step`、`X-Session-Id` 不会生成这条 model span。

## 常见问题

**管理台没有这条 run。** 先跑诊断脚本看 `enterprise_config.issues`。`enabled`、`base_url`、`agx-pat-` token 缺一个，或 `trace_upload: false`，Near 都不会送。再看 `outbox.pending_lines`：401、429、5xx 和网络失败会留在 `<数据根>/enterprise_trace/outbox.jsonl`，之后的 flush 才会再送。其它 4xx（例如 trace_id 不合法）会直接丢掉，outbox 里也找不到。

**观测里有耗时和 token，没有用户原文。** 这是默认行为。本机 `trace_content` 和租户 `traceContent` 必须都是 true。关掉任何一边都不会有 `user_text`、`reply`、`thought`。

**接口返回 400，trace_id is invalid。** `near:` 前缀、字符集和后段 120 字符上限都要满足。UUID 之间只多一个冒号通常够用；不要再加第三段。

**接口返回 400，cost_usd must be a non-negative integer。** 桌面 ingest 不接受 `0.001`。填 `0`。真实小数费用只出现在网关自己写的 model span 上。

**同一 run 改了内容再传，管理台还是旧的。** 桌面 ingest 对相同租户 + `trace_id` + `step_no` 做忽略，不覆盖。要换结果就换 `trace_id` 或 `step_no`。

**网关调用成功，观测中心没有 span。** 检查两个头的名字是不是 `X-AgenticX-Trace-Id` 和 `X-AgenticX-Trace-Step`，并且 step 是正整数。用量账单和观测 span 不是一回事：用量可以记下，span 仍会因为头不全而缺失。网关也不会补 tool 步骤。

**诊断脚本的 P90 和管理台对不上。** 脚本读的是本机账本最近 N 小时，默认只扫描最新 500 个 `events.jsonl`。管理台是已成功入库的 span。outbox 里还没送出的、以及 4xx 被丢弃的，两边都不会一致。

**config.yaml 改完脚本报解析失败。** 不要继续上报。看 `enterprise:` 的缩进。`enabled: "true"` 这种带引号的值是字符串，不算打开。

**本机门户返回连不上，浏览器却能开。** shell 或运行时把 `localhost` 送进了 `HTTP_PROXY` / `ALL_PROXY`。诊断脚本的探测对 localhost 直连；自建客户端要自己绕过代理。

**想在观测里看到工具参数。** 做不到。Near 与这份契约都不上传工具参数和工具输出。失败时只能看到截断后的 `error_message` 和 `metadata.tool_name`。
