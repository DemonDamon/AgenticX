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
