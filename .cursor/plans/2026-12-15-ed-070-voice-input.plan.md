# ED-070 桌面语音输入

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `44e3bbe6791f29d08e7e1f483e8160eb21b675a8`，2026-12-15。下文行号是核对时的行号，实施时以锚点符号为准。本次仅只读核对源码与既有单测：未开麦克风、未联网、未启桌面、未读真实配置或账号。

---

## 1. Goal

用户在桌面输入框点麦克风或按住说话时，实时文字与最终文本真实回显进输入框并可直接发送；焦点通话摘要与发送后的任务执行结果不冒充本入口证据。

## 2. 根因与证据

对应总规划 G-02（执行与恢复待实证）与 G-04（目标环境依赖待实证），交付用例 TC-03 文件操作组外另与 024 配对。复核口径优先：`../wave0/03-review.md` 第 9 行定调「ED-024、070：语音转文字后发送并执行真实任务，024 核执行结果、070 核桌面输入入口。焦点通话摘要不可替代。」`03.md` 原条目则把 070 挂在焦点模式双实时通道上（该面与本规划的输入入口是两个产品面，见下「区分」）。

**三面区分（核对结论）：**

| 面 | 入口与路径 | 本规划地位 |
| --- | --- | --- |
| 桌面语音输入（本项对象） | 输入框麦克风点击听写与按住说话流式两条路，最终文本都经同一追加函数进输入框，再走普通发送路径 | 核输入回显（interim 与最终文本）、追加语义、错误提示、发送接续 |
| 焦点通话（不可替代） | 顶栏焦点入口进入的实时对话胶囊，退出后把摘要消息以来源标记写入当前会话 | 另一产品面；其摘要写入会话不能证明听写入口可用，反之亦然 |
| 发送后任务执行（024 对象） | 输入框文本发送后智能体真实执行并产出结果 | 本项只锚到「文本进输入框且可发送」为止，执行结果归 024 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 两条入口共用同一落点：最终文本经追加函数拼进现有输入并回填输入框 | `desktop/src/components/ChatPane.tsx` 的 `applyVoiceTranscript`（内部调用 `appendDictationText`） | 10529 |
| 点击听写主路：有服务端地址与令牌走服务端录制转写，否则走浏览器识别；服务端录音失败回落浏览器识别，再失败给麦克风权限错误提示 | `desktop/src/voice/stt.ts` 的 `resolveSttBackend`、`beginServerDictation`、`beginBrowserDictation`、`startDictation` | 65、228、209、275 |
| 服务端转写路径：录音分片攒齐后以表单提交转写接口，响应按文本字段归一 | `desktop/src/voice/stt.ts` 的 `transcribeViaServer`、`parseTranscribeResponse` | 127、71 |
| 中间结果与错误都经提示位回显：中间文本进输入提示位并自动消退，最终文本清空提示并落输入框，错误原样提示 | `desktop/src/components/ChatPane.tsx` 的 `onMicClick` 回调组与提示自动消退逻辑 | 10551、10525 |
| 按住说话流式路：快捷键守卫（输入非空时不启）、开始后中间文本入实时位、松开以最终文本回调落输入框，错误回调停流 | `desktop/src/hooks/useVoicePushToTalk.ts` 的 `useVoicePushToTalk`、`startPtt`/`stopPtt`；快捷键配置 `desktop/src/voice/ptt-config.ts` | 16、48、62 |
| 麦克风入口按钮状态机：空输入且非流式时显麦克风，录音显停录、转写中显忙转圈，有输入则切发送 | `desktop/src/components/ChatPane.tsx` 的 `ActionCircleButton` 状态分支 | 2497 |
| 焦点通话面（对照组）：实时会话两路通道，退出写入带来源标记的摘要消息 | `desktop/src/components/VoiceFocusMode.tsx` 的 `VoiceFocusMode` 与摘要写入段；`desktop/src/voice/realtime/openai-realtime.ts`、`doubao-realtime.ts` | 143、513；17、89 |
| 既有离线基线（纯函数层）：文本追加、后端选择、响应归一、录音类型挑选、快捷键守卫与键松判定 | `desktop/src/voice/stt.test.ts`、`desktop/src/voice/ptt-config.test.ts` | 全文 |

**未验缺口：**

- 输入入口无挂载级用例：听写回调链（中间提示、最终落框、错误提示）与按住说话钩子（中间文本、停流提交、错误停流）在 `ChatPane` 与钩子层均无直接断言；现有两文件只覆盖纯函数。
- 服务端转写依赖设置中的服务商凭据配置，浏览器回落依赖桌面运行时是否存在可用语音识别实现——两条真实可用性均未验（B-1）。
- 权限拒绝路径只有代码兜底分支，无离线断言（录音失败回落浏览器、再失败转错误提示）。

**架构决策阻塞：**

- **B-1 转写后端与凭据来源**：服务端转写配置（服务商与密钥存放位置）、浏览器识别在桌面运行时的可用性、失败时优先哪条回落，涉及凭据与网络面，未决策前现场段只记录实际走通的那条路，不新加后端、不改回落顺序。
- **B-2 按住说话流式通道供应商**：流式路的后端形态（既有流式转写模块的通道选择）与配置口径未统一，现场段以实际配置为准记录；若需新增供应商通道须另行决策，不在本规划扩面。

## 3. In scope / Out of scope

### In scope

- 离线补测（无麦克风、无网络、无桌面进程）：按住说话钩子以假流式会话驱动（中间文本、停流提交、错误停流）；听写服务端失败回落浏览器识别的回调链断言（以伪造媒体设备与识别类在测试内注入，产品模块不设测试后门）。
- 复跑既有纯函数基线；现场段清单（第 5.2 节）：用户本人在桌面端说一句中文，核输入提示位中间文本、最终文本进输入框、发送接续（执行结果归 024）。

### Out of scope

- 不做焦点通话本身（其实时通道、回声打断与摘要回写属其产品面）；其证据在本项一律不采信也不否定。
- 不核发送后的任务执行质量（024 对象）；不以模型回复冒充入口通过。
- 不改转写后端选择、回落顺序、凭据存储与快捷键默认；B-1/B-2 未拍板前不动该面。
- 不新增语音供应商通道；总规划第 3.2 节非目标同样适用。

## 4. 契约引用

继承总规划 C-01 与 C-03 的记录规约（字段与状态枚举照抄）；本项为桌面单端入口取证，不产生 C-02 跨端记录。

- C-01：记录落 `.rdflow/local/enterprise-delivery/ED-070/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`；离线段与现场段分别留痕，现场段无麦克风或无环境记 `blocked`。
- C-03：同目录 `environment.json` 的 `capabilities` 离线段最多列 `voice-entry-offline`；现场段完成后才可列 `voice-input-real`。
- 现行接口与状态名照抄、不新增：转写接口相对路径 `/api/voice/transcribe`；听写阶段 `recording|transcribing|idle`；后端选择 `server|browser`；按住说话钩子回调语义（中间文本、最终提交、错误停流）不变。

## 5. 改动清单

生产代码零改动；只在下表两个测试文件补最小用例。已有纯函数用例直接复用，不复制一份镜像测试逻辑。

### 5.1 `desktop/src/hooks/useVoicePushToTalk.test.tsx`（新建，唯一新增文件）

- 位置：新文件，沿用其同目录钩子测试的渲染与假模块注入风格（模块存根只替流式会话工厂这一叶子边界，钩子本体真实执行）。
- 改之前：按住说话钩子无直接用例——启动守卫、中间文本、停流提交、错误停流均未锁。
- 改之后：新增用例（伪代码）：

```tsx
it("commits final text on stop and surfaces errors", async () => {
  const session = fakeStreamSession(); // 暴露 emitInterim(text) 与受控 stop() 结果
  startPushToTalkStreamMock.mockResolvedValue(session);
  const onCommit = vi.fn(); const onError = vi.fn();
  const { result } = renderHook(() => useVoicePushToTalk({ composerEmpty: true, onCommit, onError }));
  await act(() => result.current.startPtt());
  expect(result.current.pttActive).toBe(true);
  act(() => session.emitInterim("你好中间文本"));
  expect(result.current.pttLiveText).toBe("你好中间文本");
  session.resolveStop("你好最终文本");
  await act(() => result.current.stopPtt());
  expect(onCommit).toHaveBeenCalledWith("你好最终文本");
  expect(result.current.pttActive).toBe(false);
});
```

另加错误停流用例：假会话以错误回调驱动时断言钩子转调错误处理器且最终非激活态。为什么这样写：只锁钩子层状态机，流式通道本身、麦克风与网络均在现场段。

### 5.2 `desktop/src/voice/stt.test.ts`（追加服务端失败回落用例）

- 位置：既有文件尾部。
- 改之前：四条纯函数用例；录音失败回落浏览器、浏览器不可用转错误提示无断言。
- 改之后：新增用例断言：令牌齐备选服务端时 `getUserMedia` 拒绝后转入浏览器路径（以测试内注入的假识别类接住并给出最终文本）；识别类缺失时回调错误提示含麦克风权限语义且阶段收尾。禁止以新造替身模块绕开失败分支。
- 现场段（无代码文件）：用户在桌面端于安静环境说一句中文测试句，依次记录中间提示出现、最终文本进输入框、点击发送后该消息作为普通用户消息发出（执行结果留 024 对照）；拒绝麦克风权限后重复一次记录错误提示。无麦克风或无桌面环境记 `blocked`。

## 6. FR / NFR / AC

- **FR-1**：按住说话入口状态机。WHEN 快捷键守卫通过并启动假流式会话，THEN 中间文本实时回显至实时位，松开停流后仅以非空最终文本提交恰一次，退出后非激活态。
  - AC-1.1：`desktop/src/hooks/useVoicePushToTalk.test.tsx::commits final text on stop and surfaces errors`（第 5.1 节新增）必须通过。
- **FR-2**：错误停流。WHEN 流式会话报错，THEN 钩子转调错误处理并随即停流回非激活态，不把中间文本误提交为最终文本。
  - AC-2.1：同一测试文件的错误用例必须通过（`onError` 被调用、最终文本提交未发生、激活态为假）。
- **FR-3**：听写回落链。WHEN 服务端录音获取失败，THEN 转入浏览器识别路径继续交付文本；浏览器识别不可用时以麦克风权限错误收尾且阶段归空闲。
  - AC-3.1：`desktop/src/voice/stt.test.ts::falls back to browser recognition when media access fails`（第 5.2 节新增）必须通过。
- **FR-4**：桌面输入入口真回显（现场段）。WHEN 用户在桌面端说一句中文，THEN 输入提示位先显中间文本、停止后最终文本追加进现有输入框（沿既有追加语义），发送按钮随输入非空出现，发送后消息与手打文本同路径。
  - AC-4.1：现场留证含中间与最终两态截图或录屏要点及发送后消息记录；无麦克风/无桌面记 `blocked`，焦点通话摘要不计入本条。
- **NFR-1**：离线用例禁止真实麦克风、网络与凭据读取；假会话与假媒体设备只在测试内注入，不进产品路径。
  - AC-NFR1.1：`desktop/src/hooks/useVoicePushToTalk.test.tsx` 与 `desktop/src/voice/stt.test.ts` 新增用例在无媒体设备环境可跑通即为证，且第 9 节范围外文件无变更。

## 7. 测试命令

离线阶段（本机可执行、无需麦克风与网络；依赖缺失记 `blocked`）：

```bash
(cd ../03-desktop && npx vitest run desktop/src/voice/stt.test.ts desktop/src/voice/ptt-config.test.ts desktop/src/hooks/useVoicePushToTalk.test.tsx)
```

现场阶段见第 5.2 节末段，不在本判定命令内。

### 7.1 完成判定

- 判定命令：`(cd ../03-desktop && npx vitest run desktop/src/voice/stt.test.ts desktop/src/voice/ptt-config.test.ts desktop/src/hooks/useVoicePushToTalk.test.tsx)`
- 判定标准：退出码为 0 只代表离线段通过（FR-1/2/3/NFR-1）；整项 `passed` 另须现场段 FR-4 真实回显留证与 B-1 拍板记录，缺任一记 `blocked`。024 的执行结果证据与本项入口证据分开记录，不得互相冒充。

## 8. 回滚方式

删除新建钩子测试文件并还原 `stt.test.ts` 的追加用例即恢复原状；生产代码无改动，无配置迁移。现场段不产生持久文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/hooks/useVoicePushToTalk.test.tsx
desktop/src/voice/stt.test.ts
```

- 不得碰的文件或函数：`ChatPane.tsx` 的听写回调与发送路径、`VoiceFocusMode.tsx` 焦点面、转写后端选择与回落顺序、实时通道模块、024 的执行结果用例面。离线补测若复现生产缺陷只停报不修。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
