# 分屏窗格滚动锚定与末行尾随空白修复

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 背景与根因（CDP 实测）

左右分屏/关闭窗格切换时出现两类视觉故障，测量数据如下：

1. 挂载脱钩的大片空白：切换窗格布局时列表 DOM 节点被替换，但
   `VirtualizedMessageList` 只在挂载时同步一次滚动元素（ref 对象恒定），
   虚拟器永远监听已脱离文档的旧节点，内部偏移冻结在顶部，只挂载顶部行；
   DOM 已贴底时视口落在未挂载行的空白区（实测视口内空白 4598px）。
   手动改 scrollTop 到顶/底/60% 时挂载行纹丝不动，证实监听绑错元素。
2. 宽度变化跟随丢失：窗格变窄后单行高达 4169px、总高分步增长
   （17397→22126px）。程序滚动保护原只保 1 帧，行在多帧内陆续重测时，
   滞后的 scroll 事件按中间几何把跟随误判为未固定，停在距底 449px。
3. 末行尾随空白：全会话最后一行内有两处 `mb-6` 回合间距叠加（48px），
   叠加列表底 padding 与输入框上边距后，推荐问与输入框间空出 86px。

## In scope

- FR-1 `VirtualizedMessageList` 每渲染同步滚动元素节点（镜像 ref 比对后
  setState），节点被替换时能重新绑定；元素挂载时把当前真实 scrollTop
  同步给虚拟器（`scrollToOffset`），消除挂载时序脱钩。
- FR-2 程序滚动保护改为可续期定时器（`PROGRAMMATIC_SCROLL_GUARD_MS=1500`，
  `chat-scroll-pin.ts`）：每次滚底与每次 ResizeObserver 回调续期；
  guard 期间的 scroll 事件不记录几何、不重算 pin，防滞后事件污染；
  订阅 effect 清理不再清除 guard（loadingMessages 等依赖翻转正发生在
  级联中途）；滚轮上滚与抓滚动条仍立即解除并置粘底记忆为无效值。
- FR-3 几何记忆粘底：`lastScrollRemainRef` 记录最后一次真实滚动的距底量，
  RO 与内容变化处理在 pin 或距底 ≤96px 时恢复滚底跟随。
- FR-4 最后一行尾随 margin 清零：虚拟行标记 `data-virtual-last`，
  `index.css` 仅对最后一行的 `.agx-assistant-action-rhythm` 清零
  margin-bottom；轮间间距不变。

## Out of scope

- 不改虚拟列表的估高/overscan 策略与行渲染结构。
- 不改消息区与输入框的常规间距（列表底 padding、输入框上边距保留）。
- 群聊预测览、历史回滚等其它滚动入口不改。

## Acceptance criteria

- AC-1 CDP 实测真实切换：重开右窗格 → 点关闭，关后左侧 remain=0、挂载行
  同步为底部行（8–16）、无空白；此前同路径为顶部行冻结 + 视口全空白。
- AC-2 CDP 实测滚轮：上滚停距底 1200px 不回吸；滚回底部恢复跟随。
- AC-3 CDP 实测末行留白：修复后最后一行高度减少 48px，推荐问芯片贴行底，
  芯片到输入框间距为 38px 常规呼吸距（修复前 86px）。
- AC-4 单测：`chat-scroll-pin.test.ts` 13 passed（含 guard 时长边界）；
  `VirtualizedMessageList.test.tsx` 2 passed（含 data-virtual-last 标记）。
- AC-5 改动文件 tsc 筛选无新增报错。

## 文件落点

- `desktop/src/components/messages/VirtualizedMessageList.tsx`（+ test）
- `desktop/src/components/ChatPane.tsx`（guard、几何记忆、RO/滚轮处理）
- `desktop/src/utils/chat-scroll-pin.ts`（+ test）
- `desktop/src/index.css`（末行 margin 清零）
