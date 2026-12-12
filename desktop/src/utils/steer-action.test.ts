import { describe, expect, it } from "vitest";
import { composerTextAfterReturnedSteer, shouldPostSteerWhileStreaming } from "./steer-action";

describe("steer while a reply is streaming", () => {
  it("posts a steer for plain text and leaves attachments on the normal send path", () => {
    const base = {
      streamActive: true,
      text: "改一下方向",
      attachmentCount: 0,
      continuation: false,
    };
    expect(shouldPostSteerWhileStreaming(base)).toBe(true);
    expect(shouldPostSteerWhileStreaming({ ...base, attachmentCount: 1 })).toBe(false);
    expect(shouldPostSteerWhileStreaming({ ...base, forceSend: true })).toBe(false);
    expect(shouldPostSteerWhileStreaming({ ...base, streamActive: false })).toBe(false);
  });

  it("refills an empty composer when the turn ends before the steer is injected", () => {
    expect(composerTextAfterReturnedSteer("", "改一下方向")).toBe("改一下方向");
    expect(composerTextAfterReturnedSteer("正在输入", "改一下方向")).toBe("正在输入\n改一下方向");
    expect(composerTextAfterReturnedSteer("正在输入\n改一下方向", "改一下方向")).toBeNull();
    expect(composerTextAfterReturnedSteer("", "")).toBeNull();
  });
});

import {
  addPendingSteer,
  removePendingSteer,
  takePendingSteers,
  type PendingSteer,
} from "./steer-action";

describe("pending steer tracking (stop must not silently lose a posted steer)", () => {
  const s1 = { sessionId: "s1", turnId: "t1", text: "改一下方向" };

  it("adds without duplicating the same steer", () => {
    const once = addPendingSteer([], s1);
    expect(addPendingSteer(once, s1)).toEqual([s1]);
  });

  it("caps the pending list, dropping the oldest", () => {
    let list: PendingSteer[] = [];
    for (let i = 0; i < 7; i += 1) {
      list = addPendingSteer(list, { sessionId: "s1", turnId: "t1", text: `m${i}` });
    }
    expect(list).toHaveLength(5);
    expect(list[0]?.text).toBe("m2");
  });

  it("removes only the matching applied/returned steer", () => {
    const list = addPendingSteer([s1], { sessionId: "s1", turnId: "t1", text: "另一个" });
    expect(removePendingSteer(list, "s1", "t1", "改一下方向")).toEqual([
      { sessionId: "s1", turnId: "t1", text: "另一个" },
    ]);
    expect(removePendingSteer(list, "s2", "t1", "改一下方向")).toEqual(list);
  });

  it("takes all pending texts for one session and keeps other sessions", () => {
    const list = [
      s1,
      { sessionId: "s1", turnId: "t1", text: "第二个" },
      { sessionId: "s2", turnId: "t9", text: "别的会话" },
    ];
    const { remaining, texts } = takePendingSteers(list, "s1");
    expect(texts).toEqual(["改一下方向", "第二个"]);
    expect(remaining).toEqual([{ sessionId: "s2", turnId: "t9", text: "别的会话" }]);
  });
});
