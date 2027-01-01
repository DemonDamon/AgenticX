import { describe, expect, it } from "vitest";
import { routingPolicyFromChecksumPayload } from "./routing-policy";

describe("routingPolicyFromChecksumPayload", () => {
  it("reads routing_policy from checksum payload", () => {
    const payload = JSON.stringify({
      id: "ev1",
      routing_policy: { route_rule: "weight", source: "rule", switch_count: 0 },
    });
    expect(routingPolicyFromChecksumPayload(payload)).toEqual({
      route_rule: "weight",
      source: "rule",
      switch_count: 0,
    });
  });

  it("returns undefined when routing_policy absent", () => {
    expect(routingPolicyFromChecksumPayload(JSON.stringify({ id: "ev2" }))).toBeUndefined();
    expect(routingPolicyFromChecksumPayload(null)).toBeUndefined();
    expect(routingPolicyFromChecksumPayload("not-json")).toBeUndefined();
  });
});
