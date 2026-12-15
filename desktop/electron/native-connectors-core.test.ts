/**
 * ED-086 offline contract slice (plan §5.1, Layer P only).
 *
 * Scope note (no-scope-creep §9): this file is the single allowed test file.
 * Existing coverage in tests/native-connectors-core.test.ts already proves
 * darwin-arm64 / win32-* package mapping and the confirmation-token happy
 * path; the assertions below fill only the remaining gaps named in plan
 * §5.1 (six-platform mapping item-by-item, skill query/write command
 * segments, confirmation-suspended branch, exit-code receipt table).
 * A green run here proves generated-text shape only — never delivery (FR-4).
 *
 * Blocked surfaces (no offline seam in this module; see final report):
 * - Calendar: no builder/entry in native-connectors-core.ts; names in
 *   agenticx/runtime/replay_ledger/effects.py are classification only.
 * - User-active message send: no send/query builder exported here; gateway
 *   adapter send_reply faces (agenticx/gateway/adapters/*) are the robot
 *   reply surface owned by ED-114 and must not be counted as ED-086 proof.
 *
 * Imports stay limited to the pure native-connectors-core module (NFR-1):
 * no Electron, network, filesystem, or credential access.
 */
import { describe, expect, it } from "vitest";

import {
  buildQqmailManagedSkill,
  qqmailNpmPlatformPackage,
} from "./native-connectors-core";

describe("ED-086 qqmailNpmPlatformPackage remaining platforms", () => {
  it("maps darwin-x64 and both linux architectures", () => {
    expect(qqmailNpmPlatformPackage("darwin", "x64")).toBe(
      "@tencent-qqmail/agently-cli-darwin-x64",
    );
    expect(qqmailNpmPlatformPackage("linux", "arm64")).toBe(
      "@tencent-qqmail/agently-cli-linux-arm64",
    );
    expect(qqmailNpmPlatformPackage("linux", "x64")).toBe(
      "@tencent-qqmail/agently-cli-linux-x64",
    );
  });
});

describe("ED-086 buildQqmailManagedSkill query commands", () => {
  it("emits +me and message list/read/search behind the quoted binary", () => {
    const binary = "/opt/agently-cli";
    const skill = buildQqmailManagedSkill(binary);
    for (const command of [
      "+me",
      "message +list --limit 10",
      "message +read --id msg_xxx",
      "message +search --q",
    ]) {
      expect(skill).toContain(`"${binary}" ${command}`);
    }
  });
});

describe("ED-086 buildQqmailManagedSkill write commands", () => {
  it("emits send/reply/forward/trash and attachment download behind the quoted binary", () => {
    const binary = "/opt/agently-cli";
    const skill = buildQqmailManagedSkill(binary);
    for (const command of [
      "message +send --to",
      "message +reply --id",
      "message +forward --id",
      "message +trash --id",
      "attachment +download --msg",
    ]) {
      expect(skill).toContain(`"${binary}" ${command}`);
    }
  });

  it("requires the confirmation-suspended branch to stop sending", () => {
    const skill = buildQqmailManagedSkill("/opt/agently-cli");
    expect(skill).toContain("[ACTION_CONFIRMATION_SUSPENDED]");
    expect(skill).toContain("不得继续发送");
  });
});

describe("ED-086 buildQqmailManagedSkill exit-code receipt table", () => {
  it("maps every documented exit code and forbids claiming success on non-zero", () => {
    const skill = buildQqmailManagedSkill("/opt/agently-cli");
    for (const row of [
      "| 0 | 成功 |",
      "| 1 / 4 | 服务端/网络抖动 |",
      "| 2 | 参数不合规 |",
      "| 3 | 授权失效 |",
      "| 6 | 业务永久拒绝 |",
      "| 7 | 限频 |",
      "| 8 | 缺少 confirmation-token |",
    ]) {
      expect(skill).toContain(row);
    }
    expect(skill).toContain("最多重试 2 次");
    expect(skill).toContain("任何非 0 退出，不得在同一轮声称「已发送/已完成」。");
  });
});

describe("ED-086 buildQqmailManagedSkill binary quoting", () => {
  it("escapes backslashes and double quotes in the binary path", () => {
    const skill = buildQqmailManagedSkill('/opt/a"b\\c');
    expect(skill).toContain('"/opt/a\\"b\\\\c"');
  });
});
