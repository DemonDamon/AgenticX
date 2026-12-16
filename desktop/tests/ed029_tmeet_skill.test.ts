import { describe, expect, it } from "vitest";

import { buildTmeetManagedSkill } from "../electron/native-connectors-core";

const BIN = "/opt/tmeet/tmeet-macOS-AppleSilicon";

describe("buildTmeetManagedSkill (ED-029 pin)", () => {
  it("carries the meeting command forms verbatim", () => {
    const body = buildTmeetManagedSkill(BIN);
    expect(body).toContain(`"${BIN}" --format json meeting list`);
    expect(body).toContain("meeting get --meeting-code");
    expect(body).toContain("meeting update --meeting-id");
    expect(body).toContain("meeting cancel --meeting-id");
    expect(body).not.toContain("meetings create");
  });

  it("keeps create parameters as subject/start/end only", () => {
    const body = buildTmeetManagedSkill(BIN);
    const createLines = body
      .split("\n")
      .filter((line) => line.includes("--format json meeting create"));
    expect(createLines).toHaveLength(1);
    expect(createLines[0]).toContain("--subject");
    expect(createLines[0]).toContain("--start");
    expect(createLines[0]).toContain("--end");
    expect(createLines[0]).not.toContain("--duration");
    expect(createLines[0]).not.toContain("--start-time");
  });

  it("keeps confirmation and credential bans", () => {
    const body = buildTmeetManagedSkill(BIN);
    expect(body).toContain("先向用户展示参数并确认");
    expect(body).toContain("不得输出或读取腾讯会议本地凭证文件");
    expect(body).toContain("`record`");
    expect(body).toContain("`report`");
  });

  it("escapes quotes in the binary path", () => {
    const body = buildTmeetManagedSkill('/tmp/a"b');
    expect(body).toContain('a\\"b');
    expect(body).not.toContain('/tmp/a"b');
  });
});
