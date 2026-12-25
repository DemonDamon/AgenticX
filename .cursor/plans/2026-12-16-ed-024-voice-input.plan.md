# ED-024 语音输入：转文字交给智能体（离线钉子子规划）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 源码树 `03-desktop` 分支 `feat/ed-desktop`，规划树 `07-integration` 分支 `integration/enterprise-delivery`，两边提交都是 `a83316e154b098bf6bf62e85d09909ea787d060d`，2026-12-16（起草前已在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本次仅只读核对源码与既有测试，并以假录音对象、假传输在进程内探针（未开麦克风、未启桌面、未联网、未读真实配置或账号）；未修改两棵树的任何文件，未激活本规划，未提交。
---

## 1. Goal

在不新增 ASR 引擎、不自动发送的前提下，把「服务端录音听写」这条尚未被仓库测试钉住的离线段补齐：假 `MediaRecorder` 攒出音频块后，请求以 `x-agx-desktop-token` 头提交到既有 `/api/voice/transcribe`，归一后的最终文本经既有 `onFinal` 回调进入输入框，并停在「用户主动发送」语义上；空录音不发请求、只报错；服务端失败回落浏览器识别。清单原文「语音输入：语音转成文字后交给智能体执行」保持黄色，真实麦克风与真实服务往返保持 blocked。

## 2. 根因与证据

对应主规划 G-02（执行待实证）与 G-04（环境依赖待实证）。复核口径优先：`../wave0/03-review.md` 第 9 行定调「ED-024、070：语音转文字后发送并执行真实任务，024 核执行结果、070 核桌面输入入口。焦点通话摘要不可替代。」原起草任务书提到的 `wave0/01.md` 经核对并无 ED-024 条目，ED-024 原条目在 `../wave0/03.md` 第 5 行（起草时与路径写更正于此，父规划 `2026-12-15-ed-024-voice-task.plan.md` 第 15 至 18 行同口径）：`startDictation` 与 `useVoicePushToTalk` 已有，缺口是 Web Speech 可用性、真实麦克风权限与服务端转写配置未验。

父规划已激活但零实施提交（现场段授权本机 Mac 验、Windows 递延）。本子规划是它的后续离线切片：父规划第 3 节判定「转写文本 → 输入框字符串」接缝已有纯函数证据（ED-070 已合入），并判定 `ChatPane` 发送段不可离线挂载；本子规划不推翻该判定，只补父规划未覆盖的一个可离线测接缝——`stt.ts` 服务端录音主路（`beginServerDictation → finalizeRecordedAudio → transcribeViaServer → onFinal`），该主路在仓库测试中只有「取麦克风被拒回落浏览器」一例（ED-070），成功、空录音、服务端失败三例均无。

```mermaid
flowchart LR
  mic["ActionCircleButton 麦克风钮"] --> micClick["onMicClick 启动听写"]
  micClick -->|"有 apiBase+token"| server["beginServerDictation 录音"]
  micClick -->|"无"| browser["浏览器识别回落 beginBrowserDictation"]
  server --> fin["finalizeRecordedAudio"]
  fin -->|"空音频"| err1["onError 未录到有效音频"]
  fin -->|"有音频"| post["POST /api/voice/transcribe"]
  post -->|"ok 有文本"| final["onFinal 文本"]
  post -->|"失败"| fallback["回落浏览器识别"]
  final --> append["applyVoiceTranscript 拼进输入框"]
  append -->|"用户点发送或回车"| send["sendChat → POST /api/chat user_input"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 子主张 (a) 采集入口已存在：空输入非流式时显示麦克风钮，录音中显示停录、转写中转圈；点击走 `onMicClick`，有服务端地址与令牌时记录会话以便停录；按住说话快捷键路共用同一落点回调 | `desktop/src/components/ChatPane.tsx` 的 `ActionCircleButton` 分支、`onMicClick`；`desktop/src/components/ChatView.tsx` 的同名 `onMicClick`（平行的第二处接线） | 2475 至 2536；10551 至 10590；ChatView.tsx 2558 至 2600 |
| 子主张 (a) 续：服务端录音用 `MediaRecorder`（优先 `audio/ogg;codecs=opus` 抗豆包格式、`audio/webm` 兜底），`getUserMedia` 失败回落浏览器识别 | `desktop/src/voice/stt.ts` 的 `pickDictationMimeType`、`beginServerDictation`、`DICTATION_MIME_CANDIDATES` | 27 至 39、230 至 272 |
| 子主张 (b) 转写路径已存在且无本地 ASR 引擎：全仓搜 `whisper/faster_whisper/vosk/funasr` 除服务商调用外无本地实现；服务端按 `voice:` 配置选 OpenAI Whisper（`whisper-1`）或豆包 Flash，任一就绪即可、另一方优先时可交叉回落，两边都没配返回空 | `agenticx/studio/voice_endpoints.py` 的 `_resolve_transcribe_provider`、`_transcribe_openai_whisper`、`_transcribe_doubao_flash`、路由 `POST /api/voice/transcribe` | 217 至 245、259 至 295、297 至 340、458 至 506 |
| 子主张 (b) 凭据与配置面：`voice:` 节的 `provider`、`openai_realtime.api_key/base_url`、`doubao_realtime.app_id/access_key`；OpenAI 密钥缺失时回落环境变量 `OPENAI_API_KEY`。本机模型通道当前报错一事按任务书只记余项，不在本规划修凭据 | 同上 `_voice_section`、`_openai_transcribe_credentials`、`_doubao_transcribe_credentials`、`_voice_configured_flags`；设置面 `desktop/src/components/settings/voice/VoiceSettingsPanel.tsx` | 195 至 216、343 至 351；VoiceSettingsPanel 51 至 65 附近 |
| 子主张 (b) 离线可测面已部分存在：后端路由层已有令牌、无服务商、无密钥、OpenAI 成功、豆包成功、豆包拒 webm、空文件七例（假 httpx 传输、假音频字节），流式 WS 两例另计；起草时在 03-desktop 复跑全绿（见下探针记录） | `tests/test_voice_transcribe.py` | 全文（9 例） |
| 子主张 (b) 未钉面：前端服务端录音主路（成功、空录音、服务端失败回落）无仓库用例；`stt.test.ts` 只有纯函数三例加「取麦克风被拒回落浏览器」「无识别类报错」两例。父规划第 39 行称听写与流式两路回调链已由 070 补齐，但经核对 070 合入的 `stt.test.ts`（提交 `5697622d9`）并未含服务端录音成功路 | `desktop/src/voice/stt.ts` 的 `finalizeRecordedAudio`、`transcribeViaServer`；`desktop/src/voice/stt.test.ts` | stt.ts 127 至 205；stt.test.ts 17 至 134 |
| 子主张 (c) 转文字后交给智能体已存在（组合式、用户主动发送）：`onFinal` 只经 `applyVoiceTranscript → appendDictationText` 改输入框文本、不自动发送；有输入后麦克风钮切发送钮；发送经 `extractComposerSendText → sendChat`，请求体 `user_input` 与语音专用分支无关，同一窗格会话标识提交；404 恢复会换绑会话（父规划已裁定须如实记录） | `desktop/src/components/ChatPane.tsx` 的 `applyVoiceTranscript`、`sendChat`、`sendChatRequest` 与请求体组装段、`ActionCircleButton` 的 `hasInput` 分支 | 10529 至 10537；10736 起；11627；11806 起；2497 至 2510 |
| 子主张 (c) 的不可替代面（对照组）：焦点通话是独立实时面（OpenAI Realtime 与豆包实时两路），退出把摘要以来源标记 `voice-focus` 写回会话，不经过听写落框路径；其摘要不能充当本条证据，父规划第 9 节亦明令不得碰 | `desktop/src/components/VoiceFocusMode.tsx` 摘要写入段；`desktop/src/voice/realtime/` 两实现；后端 `/ws/voice/doubao` 系路由在 `voice_endpoints.py` | VoiceFocusMode 513、527 附近；voice_endpoints 729、790 附近 |
| 子主张 (d) 错误与空音频处理已存在：前端空 blob 报「未录到有效音频，请重试」且不发请求；服务端失败报「云端转写失败，已切换浏览器语音识别，请继续说话」并启动回落；取麦克风失败报「无法访问麦克风，尝试浏览器语音识别」；后端空文件 400「empty audio file」、无服务商 400、豆包格式不合 400 均已有路由断言 | `desktop/src/voice/stt.ts` 的 `finalizeRecordedAudio`、`beginServerDictation`；`agenticx/studio/voice_endpoints.py` 路由段 | stt.ts 168、179、269；voice_endpoints 465 至 506 |
| 按住说话流式路（不重复钉）：快捷键守卫只在空输入启动，松开或失焦以最终文本回调落框且恰提交一次，识别错误停流不提交；后端走 `/ws/voice/stream-transcribe` 豆包流式 | `desktop/src/hooks/useVoicePushToTalk.ts` 的 `useVoicePushToTalk`；仓库用例「stop via keyup/blur commits exactly once」「surfaces stream errors」 | useVoicePushToTalk.ts 48 至 67；useVoicePushToTalk.test.tsx 42 起 |
| 起草时进程内探针（只读，未改两棵树）：后端 `tests/test_voice_transcribe.py` 9 例全过；`stt.test.ts` 与 `ptt-config.test.ts` 共 10 例全过（借主仓 `AgenticX/desktop/node_modules` 的 vitest 与 /tmp 极简配置运行，因 03-desktop 工作树未装桌面依赖）；`useVoicePushToTalk.test.tsx` 在该借用环境因 `@testing-library/react` 无法从 03-desktop 解析而未跑通，属探针环境缺依赖、非代码结论，实施前须在 03-desktop 装好桌面依赖；一次性 /tmp 探针以假 `MediaRecorder` 加假 fetch 复现三例（成功 `onFinal` 得归一.text、空录音不发请求、服务端 400 回落浏览器识别）3/3 通过，探针文件不在仓库内、不计入实施证据；`_resolve_transcribe_provider` 五组合进程内探针（两方各自优先、交叉回落、双空）5/5 与预期一致 | 同上各文件，进程内观测 | 见左列 |

结论：(a)(b)(c)(d) 四个子主张在生产代码上均已连通。本子规划只新增离线用例钉住 (b) 的前端服务端主路三例与后端服务商选择四组合（后者现只被路由层测试以打桩方式绕过、无直测），生产代码保持不动。(c) 的「发送后同会话执行结果」仍无离线接缝，沿父规划现场段留痕，整条清单项保持 yellow/blocked。

## 3. In scope / Out of scope

### In scope

- 在 03-desktop 仓库内给 `desktop/src/voice/stt.test.ts` 追加 `startDictation server recording` 一组三例（假 `MediaRecorder`、假媒体流、桩 `fetch`）：成功主路、空录音、服务端失败回落（见 5.1）。
- 在 `tests/test_voice_transcribe.py` 追加 `_resolve_transcribe_provider` 直测（清掉 `OPENAI_API_KEY` 环境变量后按 `voice:` 节组合断言，见 5.2）。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`voice_task_real` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 新增自动发送。父规划已裁定转写后保持用户主动发送语义，本子规划不改 `applyVoiceTranscript` 的只落框行为。
- 新的 ASR 引擎、本地离线识别、模型下载。无本地引擎是现状结论，不在本条补造。
- 真实麦克风、真实服务商往返、本机模型通道报错的凭据修复。现场段沿父规划第 5.2 节（本机 Mac 操作、Windows 递延），凭据问题只记余项。
- 焦点通话面（OpenAI Realtime WebRTC、豆包实时 WS 及其摘要写回）、按住说话流式面（ED-070 已钉，不重复）。
- `ChatPane.tsx`/`ChatView.tsx` 的发送与会话恢复逻辑、`stt.ts`/`stt-ptt*.ts`/`useVoicePushToTalk.ts` 的产品实现、`voice_endpoints.py` 的生产行为、设置面板与 `voice:` 配置写路径。
- 挂载 `ChatPane` 的离线镜像测试。父规划已判定发送段无挂载基座、强行伪造易成自证镜像，本条不重开此判定。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。
## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务；目标环境真实语音往返仍缺，不产出 `voice-task-real` 能力。`environment.json` 的 `capabilities` 离线段沿父规划口径最多列 `voice-entry-offline`，本子规划不新增能力名。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：
- `id` 为 `ED-024`。`plan` 为 `2026-12-16-ed-024-voice-input`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「语音输入：语音转成文字后交给智能体执行」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、新用例全过且无跳过时，仍不得把 `status` 写成 `passed`。桌面依赖未装、命令无法运行同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`voice_task_real=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是真实链：说一句话、转成文字、交给智能体执行并返回可核对结果。本条用假录音对象与桩 `fetch` 只钉到 `onFinal` 文本，未证明真实麦克风采音、真实服务商转写与发送后执行结果。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. 父规划复核口径要求 024 核执行结果、焦点摘要不可替代；该现场段尚未留证。
4. 本条明确把真实往返留在 blocked。虽本机 Mac 现场验证在父规划中已获授权，但执行人与留痕不在本条。

本条沿用的既有字符串，不新造同义名：

- 转写接口：`/api/voice/transcribe`，方法 POST，令牌头 `x-agx-desktop-token`，成功响应键 `ok`、`text`、`provider`，`provider` 取 `openai_whisper` 或 `doubao_flash`
- 空音频错误：前端「未录到有效音频，请重试」；后端 400 明细 `empty audio file`
- 服务端失败回落提示：「云端转写失败，已切换浏览器语音识别，请继续说话」
- 聊天发送接口：`/api/chat`，请求体键 `user_input` 与 `session_id`（只引用、不新增）
## 5. 改动清单

### 5.1 `desktop/src/voice/stt.test.ts` 追加服务端录音三例（预期零生产改动）

- 位置：03-desktop 仓库根下 `desktop/src/voice/stt.test.ts`。在既有 `FakeSpeechRecognition` 类与 `stubMediaDenied` 之后新增假 `MediaRecorder` 类与 `stubMediaOk` 帮手，在文件末尾（既有 `describe("startDictation fallback", ...)` 之后）追加 `describe("startDictation server recording", ...)`。不修改既有五例与 `afterEach`（其 `cancelDictation`、`vi.unstubAllGlobals()` 与媒体设备描述符恢复已能收拾新用例的全局桩）。
- 改之前：服务端录音主路无用例；已有「取麦克风被拒回落浏览器识别」与「无识别类时双错误」两例。
- 改之后：写入下面代码。用例内期望值全部是独立字面量；桩 `fetch` 只活在用例内，不联网。断言不符时停工并回报，禁止为让断言变绿去改 `desktop/src/voice/stt.ts`。

```ts
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(_mimeType: string): boolean {
    return true;
  }
  ondataavailable: ((evt: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = "inactive";
  mimeType = "";
  constructor(_stream: unknown, opts?: { mimeType?: string }) {
    this.mimeType = opts?.mimeType ?? "";
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
  emitChunk() {
    this.ondataavailable?.({
      data: new Blob(["fake-audio-bytes"], { type: this.mimeType || "audio/webm" }),
    });
  }
}

function stubMediaOk() {
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });
}

describe("startDictation server recording", () => {
  const opts = { apiBase: "http://127.0.0.1:9", apiToken: "tok", language: "zh" };

  test("recorded audio posts to the transcribe endpoint and commits trimmed final text", async () => {
    FakeMediaRecorder.instances = [];
    stubMediaOk();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, text: "  你好世界  ", provider: "openai_whisper" }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const finals: string[] = [];
    const phases: string[] = [];
    const errors: string[] = [];

    const session = await startDictation(
      {
        onPhase: (phase) => phases.push(phase),
        onFinal: (text) => finals.push(text),
        onError: (message) => errors.push(message),
      },
      opts,
    );
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    FakeMediaRecorder.instances[0]?.emitChunk();
    session.stop();

    await vi.waitFor(() => {
      expect(finals).toEqual(["你好世界"]);
    });
    expect(errors).toEqual([]);
    expect(phases).toContain("transcribing");
    expect(phases.at(-1)).toBe("idle");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url).endsWith("/api/voice/transcribe")).toBe(true);
    expect((init as RequestInit).headers).toMatchObject({ "x-agx-desktop-token": "tok" });
  });

  test("empty recording reports an error without calling the endpoint", async () => {
    FakeMediaRecorder.instances = [];
    stubMediaOk();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ text: "不应出现的文本" }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const finals: string[] = [];
    const errors: string[] = [];

    const session = await startDictation(
      {
        onFinal: (text) => finals.push(text),
        onError: (message) => errors.push(message),
      },
      opts,
    );
    session.stop();

    await vi.waitFor(() => {
      expect(errors).toContain("未录到有效音频，请重试");
    });
    expect(finals).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("transcribe failure falls back to browser recognition", async () => {
    FakeMediaRecorder.instances = [];
    FakeSpeechRecognition.instances = [];
    stubMediaOk();
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({}),
      text: async () => "No transcription provider configured",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const finals: string[] = [];
    const errors: string[] = [];

    const session = await startDictation(
      {
        onFinal: (text) => finals.push(text),
        onError: (message) => errors.push(message),
      },
      opts,
    );
    FakeMediaRecorder.instances[0]?.emitChunk();
    session.stop();

    await vi.waitFor(() => {
      expect(FakeSpeechRecognition.instances).toHaveLength(1);
    });
    expect(errors.some((message) => message.includes("云端转写失败"))).toBe(true);
    expect(finals).toEqual([]);
  });
});
```

实施注意：既有 `afterEach` 中媒体设备描述符恢复用的是 `originalMediaDevices`；新用例以 `Object.defineProperty(navigator, "mediaDevices", ...)` 覆盖后由它还原，与既有 `stubMediaDenied` 同法。`FakeMediaRecorder.instances` 在每例开头清零，避免跨例串扰。若实施环境运行既有用例时发现 `Blob` 类型问题，按既有文件风格以 `new Blob(["fake-audio-bytes"])` 即可，不得改动 `stt.ts` 的类型面。

### 5.2 `tests/test_voice_transcribe.py` 追加服务商选择直测

- 位置：03-desktop 仓库根下 `tests/test_voice_transcribe.py` 末尾（既有流式 WS 两例之后）。新测只打桩 `_voice_section` 读数并清除 `OPENAI_API_KEY`，不构造真实配置、不联网、不启动宿主。
- 改之前：`_resolve_transcribe_provider` 的优先与交叉回落逻辑只有路由层间接覆盖（路由测试把该函数本身打桩掉）。
- 改之后：追加一个四组合直测函数。断言不符时停工并回报，禁止为让断言变绿去改 `agenticx/studio/voice_endpoints.py`。

```python
def test_resolve_transcribe_provider_priority_and_fallback(monkeypatch) -> None:
    from agenticx.studio import voice_endpoints

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    cases = [
        (
            {"provider": "openai_realtime", "openai_realtime": {"api_key": "sk-x"}, "doubao_realtime": {}},
            "openai_whisper",
        ),
        (
            {"provider": "doubao_realtime", "openai_realtime": {}, "doubao_realtime": {"app_id": "a", "access_key": "k"}},
            "doubao_flash",
        ),
        (
            {"provider": "doubao_realtime", "openai_realtime": {"api_key": "sk-x"}, "doubao_realtime": {}},
            "openai_whisper",
        ),
        (
            {"provider": "", "openai_realtime": {}, "doubao_realtime": {}},
            "",
        ),
    ]
    for raw, expected in cases:
        monkeypatch.setattr(voice_endpoints, "_voice_section", lambda raw=raw: raw)
        assert voice_endpoints._resolve_transcribe_provider() == expected
```

### 5.3 生产路径保持原样（零生产改动）

- 位置：不修改 `desktop/src/voice/stt.ts` 的 `startDictation`、`finalizeRecordedAudio`、`transcribeViaServer`；不修改 `desktop/src/components/ChatPane.tsx` 的 `applyVoiceTranscript` 与 `sendChat`；不修改 `agenticx/studio/voice_endpoints.py` 的路由与服务商选择。
- 改之前：录音攒块、空音频报错、回落提示、文本落框、用户主动发送均已连通，仅前端主路与服务商选择无直测。
- 改之后：仍是这样。本条不增加自动发送，不新增接口，不改 `voice:` 配置键。

## 6. FR / NFR / AC

- **FR-1**：WHEN 服务端录音攒到一个音频块并停录，THEN `transcribeViaServer` 以 POST 与 `x-agx-desktop-token` 头提交到以 `/api/voice/transcribe` 结尾的地址，响应文本经归一后由 `onFinal` 回调给出「你好世界」（桩响应带首尾空白），阶段含 `transcribing` 并以 `idle` 收尾，错误回调为空。
  - AC-1.1：`desktop/src/voice/stt.test.ts::recorded audio posts to the transcribe endpoint and commits trimmed final text` 断言最终文本、阶段、请求地址与令牌头。
- **FR-2**：WHEN 停录时没有攒到任何音频块，THEN 只报「未录到有效音频，请重试」，`onFinal` 不触发，桩 `fetch` 未被调用。
  - AC-2.1：`desktop/src/voice/stt.test.ts::empty recording reports an error without calling the endpoint` 断言错误文本、空最终文本与未调用。
- **FR-3**：WHEN 转写请求返回不成功（桩 400 带「No transcription provider configured」正文），THEN 先报含「云端转写失败」的回落提示并启动浏览器识别实例，最终文本回调不触发。
  - AC-3.1：`desktop/src/voice/stt.test.ts::transcribe failure falls back to browser recognition` 断言回落实例数、错误子串与空最终文本。
- **FR-4**：WHEN `OPENAI_API_KEY` 不存在，THEN `_resolve_transcribe_provider` 在 OpenAI 优先且已配密钥时返 `openai_whisper`、豆包优先且已配齐时返 `doubao_flash`、豆包优先但未配豆包而配了 OpenAI 时交叉回落 `openai_whisper`、两侧未配时返空串。
  - AC-4.1：`tests/test_voice_transcribe.py::test_resolve_transcribe_provider_priority_and_fallback` 以四组合字面量断言上述四值。
- **FR-5**：转文字后交给智能体的发送接续（组合式，不新增用例）。WHEN 最终文本经 `onFinal` 落入输入框且用户主动发送，THEN 文本走普通 `sendChat` 路径以 `user_input` 提交 `/api/chat`、绑定窗格会话标识、无语音专用发送分支；同会话执行结果沿父规划现场段核对。
  - AC-5.1：以代码锚点核对（`ChatPane.tsx` 的 `applyVoiceTranscript` 只改输入文本、`ActionCircleButton` 有输入切发送、请求体 `user_input` 组装段）并记 `voice_task_real=blocked`；不以代码阅读充当真实发送证据，现场三步（真采音进框、主动发送同会话、终态可核对）按父规划第 5.2 节另行留证。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不开麦克风、不联网、不读真实凭据；新用例的全局桩只活在用例内并由既有 `afterEach` 收拾。
  - AC-NFR1.1：完成判定命令输出不含 `skipped`；`desktop/src/voice/stt.test.ts` 的新三例在无媒体设备环境可运行即为证（探针已用假 `MediaRecorder` 与假媒体流复现）。
- **NFR-2**：差异只允许出现第 9 节那两个文件，且只加在 03-desktop。既有五例（前端）与九例（后端）保持原样。
  - AC-NFR2.1：在 03-desktop 执行 `git diff --name-only` 与 `git status --short`，产品改动只有第 9 节两个文件，没有依赖清单变更。
## 7. 测试命令

运行前准备：在 03-desktop 工作树装好桌面依赖（在 `desktop/` 目录执行该树既有安装方式，使 `node_modules` 就绪），后端需 Python 3.12 与 pytest。不需要网络、麦克风、模型凭据或目标机。在 07-integration 规划树执行：

```bash
(cd ../03-desktop/desktop && npx vitest run src/voice/stt.test.ts src/voice/ptt-config.test.ts src/hooks/useVoicePushToTalk.test.tsx) && (cd ../03-desktop && python3.12 -m pytest tests/test_voice_transcribe.py -q --no-cov -p no:cacheprovider)
```

前端三文件含 ED-070 已合入用例（入口段回归锁，不许改写其断言）；期望两段退出码均为 0、前端新三例在列、后端至少 10 例通过且不含 `skipped`。依赖未装导致命令无法运行时整项记 `blocked`，不以借用其它工作树依赖的探针结果充数。

### 7.1 完成判定

- 判定命令：`(cd ../03-desktop/desktop && npx vitest run src/voice/stt.test.ts src/voice/ptt-config.test.ts src/hooks/useVoicePushToTalk.test.tsx) && (cd ../03-desktop && python3.12 -m pytest tests/test_voice_transcribe.py -q --no-cov -p no:cacheprovider)`
- 说明：在 07-integration 规划树执行。退出码为 0、前端（含新三例）与后端（含新直测一例）全过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `voice_task_real=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项可以划掉。收集到的后端用例少于 10 个、前端新三例缺失，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 与 5.2 节停工，不改生产代码。验收人运行的就是这一条命令。
## 8. 回滚方式

删除 03-desktop 中两处追加（`stt.test.ts` 的假录音类、帮手、服务端录音三例；`test_voice_transcribe.py` 的直测函数）即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
desktop/src/voice/stt.test.ts
tests/test_voice_transcribe.py
```

- 不得碰的文件或函数：`desktop/src/voice/stt.ts` 的 `startDictation`、`beginServerDictation`、`finalizeRecordedAudio`、`transcribeViaServer`、`appendDictationText`；`desktop/src/components/ChatPane.tsx` 的 `applyVoiceTranscript`、`onMicClick`、`sendChat`；`desktop/src/components/ChatView.tsx` 的语音接线；`desktop/src/hooks/useVoicePushToTalk.ts` 与 `desktop/src/hooks/useVoicePushToTalk.test.tsx`；`desktop/src/voice/stt-ptt.ts` 与 `desktop/src/voice/stt-ptt-doubao.ts`；`desktop/src/components/VoiceFocusMode.tsx`；`desktop/src/components/settings/voice/VoiceSettingsPanel.tsx`；`agenticx/studio/voice_endpoints.py` 的 `_resolve_transcribe_provider` 与路由；`~/.agenticx/config.yaml` 的 `voice:` 节与任何真实凭据；父规划与 ED-070 既有测试断言。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
