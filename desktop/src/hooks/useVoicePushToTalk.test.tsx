// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startPushToTalkStream,
  type PushToTalkStreamCallbacks,
  type PushToTalkStreamSession,
} from "../voice/stt-ptt";
import { useVoicePushToTalk } from "./useVoicePushToTalk";

vi.mock("../voice/stt-ptt", () => ({
  startPushToTalkStream: vi.fn(),
}));

type FakeSession = PushToTalkStreamSession & {
  callbacks: PushToTalkStreamCallbacks;
  stop: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
};

function fakeSession(stopImpl: () => Promise<string>): FakeSession {
  return {
    callbacks: { onInterim: () => undefined },
    stop: vi.fn(stopImpl),
    cancel: vi.fn(() => undefined),
  };
}

function installFakeSession(session: FakeSession) {
  vi.mocked(startPushToTalkStream).mockImplementation(async (callbacks) => {
    session.callbacks = callbacks;
    return session;
  });
}

describe("useVoicePushToTalk", () => {
  beforeEach(() => {
    vi.mocked(startPushToTalkStream).mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(["keyup", "blur"])("stop via %s commits the final text exactly once", async (eventType) => {
    const session = fakeSession(async () => "你好最终文本");
    installFakeSession(session);
    const onCommit = vi.fn();
    const onError = vi.fn();
    const { result, unmount } = renderHook(() =>
      useVoicePushToTalk({ composerEmpty: true, onCommit, onError }),
    );

    // Drive start through the hook's own keydown path with the default
    // shortcut cleared of composer guards (composerEmpty=true above).
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", ctrlKey: true, bubbles: true }));
    });
    await waitFor(() => expect(result.current.pttActive).toBe(true));

    act(() => {
      session.callbacks.onInterim("你好中间文本");
    });
    expect(result.current.pttLiveText).toBe("你好中间文本");

    await act(async () => {
      window.dispatchEvent(eventType === "keyup"
        ? new KeyboardEvent("keyup", { code: "Space", ctrlKey: true })
        : new Event("blur"));
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("你好最终文本");
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.pttActive).toBe(false);
    expect(result.current.pttLiveText).toBe("");

    // Losing focus after stop must not submit the same transcript again.
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(session.stop).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("surfaces stream errors, stops without committing, and clears live text", async () => {
    // Mirrors stt-ptt.ts browser session: on recognition error the pending
    // stop promise is rejected (rejectStop), so the hook's stopPtt catch
    // runs and reports the stop failure as a second error.
    const session = fakeSession(async () => {
      throw new Error("speech recognition error");
    });
    installFakeSession(session);
    const onCommit = vi.fn();
    const onError = vi.fn();
    const { result, unmount } = renderHook(() =>
      useVoicePushToTalk({ composerEmpty: true, onCommit, onError }),
    );

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", ctrlKey: true, bubbles: true }));
    });
    await waitFor(() => expect(result.current.pttActive).toBe(true));

    act(() => {
      session.callbacks.onInterim("中间文本不应提交");
    });
    expect(result.current.pttLiveText).toBe("中间文本不应提交");

    act(() => {
      session.callbacks.onError?.("流式语音识别失败，请检查麦克风权限");
    });

    await waitFor(() => {
      expect(result.current.pttActive).toBe(false);
      expect(result.current.pttLiveText).toBe("");
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith("流式语音识别失败，请检查麦克风权限");
    expect(onError).toHaveBeenCalledWith("语音输入结束失败，请重试");
    unmount();
  });
});
