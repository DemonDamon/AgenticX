import { describe, expect, it } from "vitest";
import {
  activeAvatarIdForSidebarRow,
  applySidebarSessionHistoryHints,
  bucketSidebarHistoryNodes,
  bucketSidebarHistoryRows,
  includeContinueSearchAncestors,
  flattenSidebarHistoryNodes,
  nestContinueSessionRows,
  findPaneForSidebarSession,
  formatSidebarRelativeTime,
  excludeProjectScopedSidebarRows,
  isProjectScopedSidebarRow,
  matchesSidebarAvatarFilter,
  normalizeSidebarSessionRows,
  resolveSidebarAvatarChipName,
  sidebarLoopReviewFetchIds,
  sidebarSessionHasRenderableMessages,
  sidebarSessionLabel,
  splitRowsBySpace,
  buildSessionsByGroup,
  SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT,
  notifySidebarSessionCatalogChangedForAutomationProgress,
} from "./sidebar-session-history";

describe("sidebar-session-history utils", () => {
  it("keeps automation runs in global history while dropping archived rows", () => {
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "a",
        avatar_id: null,
        session_name: "你好世界",
        updated_at: 100,
        pinned: false,
      },
      {
        session_id: "b",
        avatar_id: "automation:t1",
        session_name: "auto",
        updated_at: 200,
      },
      {
        session_id: "c",
        avatar_id: "av1",
        session_name: "旧",
        updated_at: 50,
        archived: true,
      },
    ]);
    expect(rows.map((r) => r.session_id)).toEqual(["b", "a"]);
    expect(rows.find((r) => r.session_id === "b")?.avatar_id).toBe("automation:t1");
    expect(sidebarSessionLabel(rows.find((r) => r.session_id === "a")!)).toBe("你好世界");
  });

  it("keeps automation history opens on the task pane identity", () => {
    const panes = [
      { id: "meta", sessionId: "run-1", avatarId: null },
      { id: "automation-old", sessionId: "run-old", avatarId: "automation:t1" },
      { id: "automation", sessionId: "run-1", avatarId: "automation:t1" },
    ];
    const found = findPaneForSidebarSession(panes, {
      session_id: "run-1",
      avatar_id: "automation:t1",
    });
    expect(found?.id).toBe("automation");
    expect(
      findPaneForSidebarSession([{ id: "meta", sessionId: "run-1", avatarId: null }], {
        session_id: "run-1",
        avatar_id: "automation:t1",
      }),
    ).toBeUndefined();
  });

  it("bumps the global history catalog for durable automation events", () => {
    const bumps: string[] = [];
    expect(
      notifySidebarSessionCatalogChangedForAutomationProgress(
        { sessionId: "run-1" },
        () => bumps.push("bump"),
      ),
    ).toBe(true);
    expect(bumps).toEqual(["bump"]);
    expect(
      notifySidebarSessionCatalogChangedForAutomationProgress(
        { sessionId: "" },
        () => bumps.push("unexpected"),
      ),
    ).toBe(false);
    expect(bumps).toEqual(["bump"]);
  });

  it("buckets pinned / today / earlier and skips special ids", () => {
    const now = Date.now() / 1000;
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "im",
        avatar_id: null,
        session_name: "绑定会话",
        updated_at: now,
        pinned: true,
      },
      {
        session_id: "p1",
        avatar_id: "av1",
        session_name: "置顶一",
        updated_at: now - 10,
        pinned: true,
      },
      {
        session_id: "t1",
        avatar_id: null,
        session_name: "今日",
        updated_at: now - 60,
      },
      {
        session_id: "o1",
        avatar_id: "av1",
        session_name: "更早",
        updated_at: now - 86400 * 3,
      },
    ]);
    const buckets = bucketSidebarHistoryRows(rows, new Set(["im"]), now);
    expect(buckets.pinned.map((r) => r.session_id)).toEqual(["p1"]);
    expect(buckets.today.map((r) => r.session_id)).toEqual(["t1"]);
    expect(buckets.earlier.map((r) => r.session_id)).toEqual(["o1"]);
  });

  it("filters by avatar including meta", () => {
    const rowMeta = { avatar_id: null as string | null };
    const rowAv = { avatar_id: "av1" };
    expect(matchesSidebarAvatarFilter(rowMeta, "all")).toBe(true);
    expect(matchesSidebarAvatarFilter(rowAv, "all")).toBe(true);
    expect(matchesSidebarAvatarFilter(rowMeta, "__meta__")).toBe(true);
    expect(matchesSidebarAvatarFilter(rowAv, "__meta__")).toBe(false);
    expect(matchesSidebarAvatarFilter(rowAv, "av1")).toBe(true);
  });

  it("excludes project-scoped rows (team assistant and project groups) from global history", () => {
    const projectGroupIds = new Set(["g-proj"]);
    const rows = normalizeSidebarSessionRows([
      { session_id: "pm-1", avatar_id: "team-pm:t1", session_name: "test · 团队助理", updated_at: 300 },
      { session_id: "pm-2", avatar_id: " team-pm:t2 ", session_name: "主从模式与多智能体的区别", updated_at: 290 },
      { session_id: "pg-1", avatar_id: "group:g-proj", session_name: "项目群聊", updated_at: 280 },
      { session_id: "fg-1", avatar_id: "group:g-free", session_name: "自由群聊", updated_at: 270 },
      { session_id: "meta-1", avatar_id: null, session_name: "元智能体会话", updated_at: 260 },
      { session_id: "av-1", avatar_id: "av1", session_name: "专家私聊", updated_at: 250 },
      { session_id: "auto-1", avatar_id: "automation:t9", session_name: "定时任务", updated_at: 240 },
    ]);
    expect(isProjectScopedSidebarRow({ avatar_id: "team-pm:t1" }, projectGroupIds)).toBe(true);
    expect(isProjectScopedSidebarRow({ avatar_id: "group:g-proj" }, projectGroupIds)).toBe(true);
    expect(isProjectScopedSidebarRow({ avatar_id: "group:g-free" }, projectGroupIds)).toBe(false);
    expect(isProjectScopedSidebarRow({ avatar_id: null }, projectGroupIds)).toBe(false);
    expect(
      excludeProjectScopedSidebarRows(rows, projectGroupIds)
        .map((r) => r.session_id)
        .sort(),
    ).toEqual(["auto-1", "av-1", "fg-1", "meta-1"]);
  });

  it("resolves chip names", () => {
    const map = new Map([
      ["av1", "飞廉"],
      ["group:g1", "Graph难用例突击队"],
    ]);
    expect(resolveSidebarAvatarChipName({ avatar_id: null }, map)).toBe("Near");
    expect(resolveSidebarAvatarChipName({ avatar_id: "av1" }, map)).toBe("飞廉");
    expect(
      resolveSidebarAvatarChipName({ avatar_id: "group:g1", avatar_name: "项目组" }, map)
    ).toBe("Graph难用例突击队");
    expect(
      resolveSidebarAvatarChipName({ avatar_id: "group:g1", avatar_name: null }, map)
    ).toBe("Graph难用例突击队");
    expect(
      resolveSidebarAvatarChipName({ avatar_id: "group:unknown", avatar_name: null }, map)
    ).toBe("群聊");
  });

  it("formats relative activity time", () => {
    const now = Date.parse("2026-07-19T12:00:00.000Z");
    expect(formatSidebarRelativeTime(now / 1000 - 30, now)).toBe("刚刚");
    expect(formatSidebarRelativeTime(now / 1000 - 3600 * 5, now)).toBe("5 小时前");
    expect(formatSidebarRelativeTime(now / 1000 - 86400 * 3, now)).toBe("3 天前");
  });

  it("preserves execution_state from list API", () => {
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "r1",
        avatar_id: null,
        session_name: "跑着",
        updated_at: 100,
        execution_state: "running",
      },
      {
        session_id: "i1",
        avatar_id: null,
        session_name: "中断",
        updated_at: 90,
        execution_state: "interrupted",
      },
    ]);
    expect(rows.find((r) => r.session_id === "r1")?.execution_state).toBe("running");
    expect(rows.find((r) => r.session_id === "i1")?.execution_state).toBe("interrupted");
  });

  it("applies optimistic running hint until backend catches up", () => {
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "s1",
        avatar_id: null,
        session_name: "会话",
        updated_at: 100,
        execution_state: "idle",
      },
    ]);
    const hinted = applySidebarSessionHistoryHints(rows, {
      s1: { activityAt: 200, running: true },
    });
    expect(hinted[0]?.execution_state).toBe("running");
    expect(hinted[0]?.updated_at).toBe(200);

    const caughtUp = applySidebarSessionHistoryHints(
      normalizeSidebarSessionRows([
        {
          session_id: "s1",
          avatar_id: null,
          session_name: "会话",
          updated_at: 200,
          execution_state: "idle",
        },
      ]),
      { s1: { activityAt: 200, running: true } }
    );
    expect(caughtUp[0]?.execution_state).toBe("idle");
  });

  it("finds sidebar open target by session before avatar", () => {
    const panes = [
      { id: "zombie", sessionId: "old", avatarId: "group:g1" },
      { id: "live", sessionId: "sid-1", avatarId: "group:g1" },
    ];
    const found = findPaneForSidebarSession(panes, {
      session_id: "sid-1",
      avatar_id: "group:g1",
    });
    expect(found?.id).toBe("live");
  });

  it("treats untagged messages as non-renderable for early-open skip", () => {
    expect(
      sidebarSessionHasRenderableMessages(
        [{ ownerSessionId: undefined }, { ownerSessionId: "other" }],
        "sid-1"
      )
    ).toBe(false);
    expect(
      sidebarSessionHasRenderableMessages([{ ownerSessionId: "sid-1" }], "sid-1")
    ).toBe(true);
  });

  it("clears activeAvatarId for group/automation rows", () => {
    expect(activeAvatarIdForSidebarRow("group:g1")).toBeNull();
    expect(activeAvatarIdForSidebarRow("automation:t1")).toBeNull();
    expect(activeAvatarIdForSidebarRow("av1")).toBe("av1");
    expect(activeAvatarIdForSidebarRow(null)).toBeNull();
  });

  it("only fetches loop-review for visible ids not already fetched", () => {
    // The component passes fetched + pending ids together, so a slow request
    // is not duplicated when the visible page changes before it settles.
    const already = new Set(["a", "c", "pending"]);
    expect(sidebarLoopReviewFetchIds(["a", "b", "b", "", "c", "d"], already)).toEqual([
      "b",
      "d",
    ]);
    expect(sidebarLoopReviewFetchIds(["a", "c"], already)).toEqual([]);
    expect(sidebarLoopReviewFetchIds(["a", "pending", "c"], already)).toEqual([]);
  });

  it("nests continue-from children under the parent session", () => {
    const now = Date.now() / 1000;
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "parent",
        avatar_id: null,
        session_name: "你好",
        updated_at: now - 120,
      },
      {
        session_id: "child",
        avatar_id: null,
        session_name: "你好 (Fork)",
        updated_at: now,
        parent_session_id: "parent",
      },
      {
        session_id: "other",
        avatar_id: null,
        session_name: "别的",
        updated_at: now - 30,
      },
    ]);
    const tree = nestContinueSessionRows(rows);
    expect(tree.map((node) => node.row.session_id)).toEqual(["other", "parent"]);
    const parent = tree.find((node) => node.row.session_id === "parent");
    expect(parent?.children.map((node) => node.row.session_id)).toEqual(["child"]);
    expect(sidebarSessionLabel(parent!.children[0]!.row, { nestedChild: true })).toBe("你好");
    const nodes = bucketSidebarHistoryNodes(tree, new Set(), now);
    expect(nodes.today.map((node) => node.row.session_id)).toEqual(["other", "parent"]);
    expect(nodes.today.find((node) => node.row.session_id === "parent")?.children).toHaveLength(1);
  });

  it("nests continue-from grandchildren under the child session", () => {
    const now = Date.now() / 1000;
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "parent",
        avatar_id: null,
        session_name: "你好",
        updated_at: now - 180,
      },
      {
        session_id: "child",
        avatar_id: null,
        session_name: "你好",
        updated_at: now - 60,
        parent_session_id: "parent",
      },
      {
        session_id: "grandchild",
        avatar_id: null,
        session_name: "你好",
        updated_at: now,
        parent_session_id: "child",
      },
    ]);
    const tree = nestContinueSessionRows(rows);
    expect(tree.map((node) => node.row.session_id)).toEqual(["parent"]);
    expect(tree[0]?.children.map((node) => node.row.session_id)).toEqual(["child"]);
    expect(tree[0]?.children[0]?.children.map((node) => node.row.session_id)).toEqual([
      "grandchild",
    ]);
    expect(flattenSidebarHistoryNodes(tree).map((row) => row.session_id)).toEqual([
      "parent",
      "child",
      "grandchild",
    ]);
    const nodes = bucketSidebarHistoryNodes(tree, new Set(), now);
    expect(nodes.today.map((node) => node.row.session_id)).toEqual(["parent"]);
  });

  it("keeps a matching child visible by bringing its parent into search results", () => {
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "parent",
        avatar_id: null,
        session_name: "源会话",
        updated_at: 10,
      },
      {
        session_id: "child",
        avatar_id: null,
        session_name: "续写分支",
        updated_at: 20,
        parent_session_id: "parent",
      },
    ]);
    const kept = includeContinueSearchAncestors(rows, new Set(["child"]));
    expect(kept.map((row) => row.session_id).sort()).toEqual(["child", "parent"]);
  });

  it("keeps the full ancestor path when a grandchild matches search", () => {
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "parent",
        avatar_id: null,
        session_name: "源会话",
        updated_at: 10,
      },
      {
        session_id: "child",
        avatar_id: null,
        session_name: "一层",
        updated_at: 20,
        parent_session_id: "parent",
      },
      {
        session_id: "grandchild",
        avatar_id: null,
        session_name: "二层专题",
        updated_at: 30,
        parent_session_id: "child",
      },
    ]);
    const kept = includeContinueSearchAncestors(rows, new Set(["grandchild"]));
    expect(kept.map((row) => row.session_id).sort()).toEqual([
      "child",
      "grandchild",
      "parent",
    ]);
  });
});

describe("splitRowsBySpace", () => {
  it("drops space sessions from today and earlier and counts the remaining tasks", () => {
    const now = Date.now() / 1000;
    const rows = normalizeSidebarSessionRows([
      {
        session_id: "task-today",
        avatar_id: null,
        session_name: "独立任务",
        updated_at: now,
        pinned: false,
      },
      {
        session_id: "space-today",
        avatar_id: null,
        session_name: "空间今天",
        updated_at: now,
        pinned: false,
      },
      {
        session_id: "task-old",
        avatar_id: null,
        session_name: "更早任务",
        updated_at: now - 86400 * 3,
        pinned: false,
      },
      {
        session_id: "space-old",
        avatar_id: null,
        session_name: "空间更早",
        updated_at: now - 86400 * 3,
        pinned: false,
      },
      {
        session_id: "space-pin",
        avatar_id: null,
        session_name: "空间置顶",
        updated_at: now,
        pinned: true,
      },
    ]);
    const { taskRows, rowsBySpace } = splitRowsBySpace(rows, {
      "space-today": "space-a",
      "space-old": "space-a",
      "space-pin": "space-a",
    });
    const buckets = bucketSidebarHistoryNodes(nestContinueSessionRows(taskRows), new Set());
    const pinnedIds = flattenSidebarHistoryNodes(buckets.pinned).map((row) => row.session_id);
    const todayIds = flattenSidebarHistoryNodes(buckets.today).map((row) => row.session_id);
    const earlierIds = flattenSidebarHistoryNodes(buckets.earlier).map((row) => row.session_id);
    expect(pinnedIds).not.toContain("space-pin");
    expect(todayIds).toEqual(["task-today"]);
    expect(earlierIds).toEqual(["task-old"]);
    expect(todayIds.concat(earlierIds, pinnedIds)).not.toEqual(
      expect.arrayContaining(["space-today", "space-old", "space-pin"]),
    );
    expect(taskRows.map((row) => row.session_id).sort()).toEqual(["task-old", "task-today"]);
    expect(rowsBySpace["space-a"].map((row) => row.session_id).sort()).toEqual([
      "space-old",
      "space-pin",
      "space-today",
    ]);
  });
});

describe("buildSessionsByGroup", () => {
  it("buckets group rows by group id sorted by activity desc, ignoring non-group and empty suffix rows", () => {
    const now = Date.now() / 1000;
    const rows = normalizeSidebarSessionRows([
      { session_id: "g1-old", avatar_id: "group:g1", session_name: "群旧会话", updated_at: now - 300 },
      { session_id: "g1-new", avatar_id: " group:g1 ", session_name: "群新会话", updated_at: now - 10 },
      { session_id: "g2-one", avatar_id: "group:g2", session_name: "二群会话", updated_at: now - 100 },
      { session_id: "empty-group", avatar_id: "group:", session_name: "空群", updated_at: now },
      { session_id: "spaces", avatar_id: "group:  ", session_name: "空格群", updated_at: now },
      { session_id: "meta", avatar_id: null, session_name: "单聊", updated_at: now },
      { session_id: "av", avatar_id: "av1", session_name: "分身会话", updated_at: now },
    ]);
    const byGroup = buildSessionsByGroup(rows);
    expect(Object.keys(byGroup).sort()).toEqual(["g1", "g2"]);
    expect(byGroup["g1"].map((r) => r.session_id)).toEqual(["g1-new", "g1-old"]);
    expect(byGroup["g2"].map((r) => r.session_id)).toEqual(["g2-one"]);
    expect(byGroup["g1"][0]).toBe(rows.find((r) => r.session_id === "g1-new"));
    expect(SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT).toBe(8);
  });

  it("returns empty record for empty / non-group input", () => {
    expect(buildSessionsByGroup([])).toEqual({});
    const rows = normalizeSidebarSessionRows([
      { session_id: "m1", avatar_id: null, session_name: "单聊", updated_at: 100 },
    ]);
    expect(buildSessionsByGroup(rows)).toEqual({});
  });
});
