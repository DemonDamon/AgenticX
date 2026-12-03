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
