// @vitest-environment jsdom
import assert from "node:assert/strict";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  appendDictationText,
  cancelDictation,
  parseTranscribeResponse,
  pickDictationMimeType,
  resolveSttBackend,
  startDictation,
} from "./stt.ts";

test("appendDictationText appends with spacing", () => {
  assert.equal(appendDictationText("已有内容", "新的句子"), "已有内容 新的句子");
  assert.equal(appendDictationText("", "  你好  "), "你好");
  assert.equal(appendDictationText("仅原文", ""), "仅原文");
});

test("resolveSttBackend prefers server when api auth present", () => {
  assert.equal(resolveSttBackend({ apiBase: "http://127.0.0.1:8080", apiToken: "tok" }), "server");
  assert.equal(resolveSttBackend({ apiBase: "", apiToken: "tok" }), "browser");
  assert.equal(resolveSttBackend({ apiBase: "http://127.0.0.1:8080", apiToken: "" }), "browser");
});

test("parseTranscribeResponse extracts trimmed text", () => {
  assert.equal(parseTranscribeResponse({ text: "  hello  " }), "hello");
  assert.equal(parseTranscribeResponse({ ok: true }), "");
  assert.equal(parseTranscribeResponse(null), "");
});

test("pickDictationMimeType returns empty without MediaRecorder", () => {
  assert.equal(pickDictationMimeType(), "");
});

class FakeSpeechRecognition {
  static instances: FakeSpeechRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = false;
  maxAlternatives = 0;
  onresult: ((evt: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() {
    FakeSpeechRecognition.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {}
  abort() {}
}

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

function stubMediaDenied() {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        throw new Error("denied");
      }),
    },
  });
}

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

afterEach(() => {
  cancelDictation();
  vi.unstubAllGlobals();
  if (originalMediaDevices) {
    Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  vi.clearAllMocks();
});

describe("startDictation fallback", () => {
  test("falls back to browser recognition when media access fails", async () => {
    FakeSpeechRecognition.instances = [];
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    stubMediaDenied();
    const phases: string[] = [];
    const finals: string[] = [];
    const errors: string[] = [];

    await startDictation(
      {
        onPhase: (phase) => phases.push(phase),
        onFinal: (text) => finals.push(text),
        onError: (message) => errors.push(message),
      },
      { apiBase: "http://127.0.0.1:9", apiToken: "tok" },
    );

    await vi.waitFor(() => {
      expect(FakeSpeechRecognition.instances).toHaveLength(1);
    });
    const reco = FakeSpeechRecognition.instances[0];
    expect(reco?.started).toBe(true);
    const result = Object.assign([{ transcript: "回落最终文本" }], { isFinal: true });
    reco?.onresult?.({ results: [result] });

    expect(finals).toEqual(["回落最终文本"]);
    expect(errors.some((message) => message.includes("无法访问麦克风"))).toBe(true);
    expect(phases).toContain("recording");
  });

  test("reports permission guidance when recognition class is missing", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal("webkitSpeechRecognition", undefined);
    stubMediaDenied();
    const phases: string[] = [];
    const finals: string[] = [];
    const errors: string[] = [];

    await startDictation(
      {
        onPhase: (phase) => phases.push(phase),
        onFinal: (text) => finals.push(text),
        onError: (message) => errors.push(message),
      },
      { apiBase: "http://127.0.0.1:9", apiToken: "tok" },
    );

    expect(finals).toEqual([]);
    expect(errors).toContain("当前环境不支持浏览器语音识别");
    expect(errors).toContain("无法启动浏览器语音识别，请检查麦克风权限");
    expect(phases.at(-1)).toBe("idle");
  });
});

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
