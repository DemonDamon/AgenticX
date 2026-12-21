import { describe, expect, it } from "vitest";
import type { SqlClient, SqlDialect, SqlResult } from "../chat-history/sql-store";
import { SqlCollabRoomStore } from "./sql-store";
import { CollabRoomBadRequestError, CollabRoomForbiddenError, CollabRoomNotFoundError } from "./types";

const owner = { tenantId: "01HZX3NDEKTSV4RRFFQ69G5FAA", userId: "01HZX3NDEKTSV4RRFFQ69G5FAB" };
const peer = { ...owner, userId: "01HZX3NDEKTSV4RRFFQ69G5FAC" };
const third = "01HZX3NDEKTSV4RRFFQ69G5FAD";
const projectId = "01HZX3NDEKTSV4RRFFQ69G5FAE";
const foreign = "01HZX3NDEKTSV4RRFFQ69G5FAF";
type Row = Record<string, unknown>;

// Keep state across commands, and reject any command SQL outside the transaction.
function fixture(dialect: SqlDialect) {
  const room: Row = {};
  const members = new Map<string, Row>();
  const messages: Row[] = [];
  const settings: Row = { skills: ["docs"], custom: { keep: true } };
  const project = {
    id: projectId, tenant_id: owner.tenantId, owner_user_id: owner.userId, settings,
    name: "Project", created_at: new Date(), updated_at: new Date(),
  };
  const calls: string[] = [];
  const rows = (...items: Row[]) => ({ rows: items, rowCount: items.length });
  const tx: SqlClient = {
    async query(statement, params = []): Promise<SqlResult> {
      const sql = statement.replace(/\s+/g, " ").trim().toLowerCase();
      calls.push(sql);
      expect(sql.match(/\$\d+|\?/g) ?? []).toEqual(
        params.map((_, i) => dialect === "mysql" ? "?" : `$${i + 1}`),
      );
      if (sql.includes("from users")) {
        expect(sql).toContain("tenant_id =");
        expect(sql).toContain("is_deleted");
        expect(sql).toContain("deleted_at is null");
        expect(sql).toContain("status = 'active'");
        const id = [owner.userId, peer.userId, third].find((userId) => params.includes(userId));
        const display_name = id === peer.userId ? "名".repeat(90) : id;
        return id && params.includes(owner.tenantId) ? rows({ id, tenant_id: owner.tenantId, display_name }) : rows();
      }
      if (sql.startsWith("insert into enterprise_collab_rooms")) {
        const [id, tenant_id, title, created_by, project_id, parent_room_id, room_kind, archived_at, created_at, updated_at] = params;
        Object.assign(room, { id, tenant_id, title, created_by, project_id, parent_room_id, room_kind, archived_at, created_at, updated_at });
        return rows(room);
      }
      if (sql.startsWith("insert into enterprise_collab_room_members")) {
        const [id, room_id, tenant_id, member_type, member_id, display_name, room_role, joined_at, left_at] = params;
        expect(room_id).toBe(room.id);
        expect(members.has(String(member_id))).toBe(false);
        members.set(String(member_id), { id, room_id, tenant_id, member_type, member_id, display_name, room_role, joined_at, left_at });
        return rows({});
      }
      if (sql.includes("from enterprise_collab_rooms")) {
        if (sql.includes("for update")) {
          expect(sql).toContain("room_kind = 'team'");
          expect(sql).toContain("project_id is null");
          expect(sql).toContain("archived_at is null");
          if (room.archived_at || room.project_id || room.room_kind !== "team") return rows();
        }
        return params[0] === room.id && params[1] === room.tenant_id ? rows(room) : rows();
      }
      if (sql.includes("from enterprise_collab_room_members")) {
        expect(sql).toContain("member_type = 'human'");
        expect(params.slice(0, 2)).toEqual([room.id, owner.tenantId]);
        const member = members.get(String(params[2]));
        if (!member || member.member_type !== "human" || (member.left_at && sql.includes("left_at is null"))) return rows();
        return rows(member);
      }
      if (sql.startsWith("update enterprise_collab_room_members")) {
        expect(params).toContain(room.id);
        expect(params).toContain(owner.tenantId);
        if (sql.includes("set room_role")) {
          expect(sql).toContain("member_type = 'human'");
          expect(sql).toContain("left_at is null");
          const member = members.get(String(params.at(-1)))!;
          member.room_role = params[0];
        } else if (sql.includes("set left_at = null")) {
          expect(sql).toContain("room_role = 'member'");
          const member = members.get(String(params.at(-1)))!;
          Object.assign(member, { left_at: null, room_role: "member", display_name: params[0] });
        } else {
          expect(sql).toContain("set left_at =");
          expect(sql).not.toContain("member_type");
          for (const member of members.values()) member.left_at = params[0];
        }
        return rows({});
      }
      if (sql.startsWith("select coalesce(max(seq)")) {
        expect(params).toEqual([room.id]);
        return rows({ max_seq: messages.length });
      }
      if (sql.startsWith("insert into enterprise_collab_room_messages")) {
        const [id, room_id, tenant_id, seq, sender_type, sender_id, sender_name, content, model, metadata, created_at] = params;
        expect([room_id, tenant_id]).toEqual([room.id, owner.tenantId]);
        messages.push({ id, room_id, tenant_id, seq, sender_type, sender_id, sender_name, content, model, metadata, created_at });
        return rows({});
      }
      if (sql.startsWith("select * from enterprise_collab_room_messages")) {
        expect(params.slice(0, 2)).toEqual([room.id, owner.tenantId]);
        return rows(...messages);
      }
      if (sql.startsWith("update enterprise_collab_rooms set updated_at")) {
        expect(params[1]).toBe(room.id);
        return rows({});
      }
      if (sql.startsWith("update enterprise_collab_rooms")) {
        expect(sql).toContain("set archived_at =");
        expect(params.slice(-2)).toEqual([room.id, owner.tenantId]);
        room.archived_at = params[0];
        return rows({});
      }
      if (sql.includes("from enterprise_projects")) {
        expect(sql).toContain("archived_at is null");
        expect(sql).toContain("for update");
        expect(params).toEqual([projectId, owner.tenantId]);
        return rows({ ...project, settings: dialect === "mysql" ? JSON.stringify(settings) : settings });
      }
      if (sql.startsWith("update enterprise_projects")) {
        expect(sql).toContain("tenant_id =");
        expect(params).toContain(owner.tenantId);
        if (sql.includes("json_remove") || sql.includes("settings - 'team_id'")) {
          expect(sql).toContain(dialect === "mysql" ? "json_extract" : "->>");
          expect(params).toContain(room.id);
          if (settings.team_id === room.id) delete settings.team_id;
        } else {
          expect(params).toContain(projectId);
          expect(sql).toContain(dialect === "mysql" ? "json_set" : "jsonb_set");
          expect(params).toContain(room.id);
          settings.team_id = room.id;
        }
        return rows({});
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async transaction() { throw new Error("nested transaction"); },
    close() {},
  };
  const client: SqlClient = {
    async query(statement, params = []) {
      const sql = statement.replace(/\s+/g, " ").trim().toLowerCase();
      if (sql.includes("from enterprise_collab_room_messages g join")) {
        expect(sql).toContain("join enterprise_collab_rooms r on r.id = g.room_id and r.tenant_id = g.tenant_id");
        expect(sql).toContain("join enterprise_collab_room_members m on m.room_id = r.id and m.tenant_id = r.tenant_id");
        expect(sql).toContain(`r.tenant_id = ${dialect === "mysql" ? "?" : "$1"}`);
        expect(sql).toContain(`m.member_id = ${dialect === "mysql" ? "?" : "$2"}`);
        for (const clause of ["m.left_at is null", "m.member_type = 'human'", "r.archived_at is null",
          "r.room_kind = 'team'", "r.project_id is null", "g.sender_type = 'human'", "team_flow_share",
          "order by g.created_at desc"]) expect(sql).toContain(clause);
        expect(sql).toContain(dialect === "mysql" ? "json_extract" : "->");
        const member = members.get(String(params[1]));
        if (params[0] !== room.tenant_id || !member || member.left_at || member.member_type !== "human"
          || room.archived_at || room.project_id || room.room_kind !== "team") return rows();
        return rows(...messages.map((message) => ({
          ...message, team_name: room.title,
          metadata: dialect === "postgresql" && message.metadata ? JSON.parse(String(message.metadata)) : message.metadata,
        })));
      }
      if (sql.startsWith("select r.*")) {
        if (sql.includes("where r.id =")) return rows(room);
        expect(sql).toContain("m.left_at is null");
        expect(sql).toContain("r.archived_at is null");
        return room.archived_at ? rows() : rows(room);
      }
      if (sql.startsWith("select p.*")) {
        expect(sql).toContain("r.project_id = p.id");
        expect(sql).not.toContain("team_id");
        return params[1] === project.owner_user_id ? rows(project) : rows();
      }
      if (sql.startsWith("select") && !sql.includes("for update")) return tx.query(statement, params);
      throw new Error(`Outside transaction: ${sql}`);
    },
    transaction: (callback) => callback(tx),
    close() {},
  };
  const store = new SqlCollabRoomStore(dialect, client);
  return { store, room, members, messages, project, settings, calls };
}

describe.each(["postgresql", "mysql"] as const)("team workspace (%s)", (dialect) => {
  it("shares a read-only message as an ordinary member and rechecks access and authorship on each read", async () => {
    const { store, room, members, messages } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "Team" });
    const snapshot = {
      team_id, name: "周报", description: "归纳进度", steps: [{ name: "汇总", role: "编辑" }], trigger_type: "schedule" as const,
    };
    await expect(store.shareTeamFlow(peer, snapshot)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await store.teamWorkspaceCommand(owner, { action: "invite", team_id, user_id: peer.userId });
    const { id } = await store.shareTeamFlow(peer, snapshot);
    expect(messages).toHaveLength(1);
    const message = messages[0]!;
    expect(message).toMatchObject({
      id, room_id: team_id, tenant_id: owner.tenantId, sender_id: peer.userId, sender_type: "human",
      sender_name: "名".repeat(64), content: expect.stringContaining("周报"),
    });
    expect(JSON.parse(String(message.metadata))).toEqual({ team_flow_share: snapshot });
    const share = {
      ...snapshot, id, team_name: "Team", author_name: message.sender_name, mine: false,
      created_at: (message.created_at as Date).toISOString(),
    };
    for (const bad of [{ ...snapshot, team_id: foreign }, { ...snapshot, steps: [{ ...snapshot.steps[0], instruction: "hidden" }] }]) {
      messages.push({ ...message, metadata: JSON.stringify({ team_flow_share: bad }) });
    }
    expect(await store.listTeamFlowShares(owner)).toEqual([share]);
    expect(await store.listTeamFlowShares(peer)).toEqual([{ ...share, mine: true }]);
    const otherTenant = { ...owner, tenantId: foreign };
    expect(await store.listTeamFlowShares(otherTenant)).toEqual([]);
    await expect(store.shareTeamFlow(otherTenant, snapshot)).rejects.toBeInstanceOf(CollabRoomNotFoundError);
    members.get(peer.userId)!.left_at = new Date();
    expect(await store.listTeamFlowShares(peer)).toEqual([]);
    await expect(store.shareTeamFlow(peer, snapshot)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    for (const change of [{ room_kind: "room" }, { room_kind: "team", project_id: projectId }, { project_id: null, archived_at: new Date() }]) {
      Object.assign(room, change);
      expect(await store.listTeamFlowShares(owner)).toEqual([]);
      await expect(store.shareTeamFlow(owner, snapshot)).rejects.toBeInstanceOf(CollabRoomNotFoundError);
    }
    expect(messages).toHaveLength(3);
  });

  it("lets a second human continue the same assistant thread without a project", async () => {
    const { store } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "Team" });
    await store.appendMessage(owner, team_id, {
      senderType: "human", senderId: owner.userId, senderName: "Alice", content: "@Meta draft",
    });
    await expect(store.listMessages(peer, team_id)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await store.teamWorkspaceCommand(owner, { action: "invite", team_id, user_id: peer.userId });
    await store.appendMessage(owner, team_id, {
      senderType: "meta", senderId: "meta", senderName: "Meta", content: "draft ready",
    });
    expect((await store.listMessages(peer, team_id)).map((m) => m.content)).toEqual(["@Meta draft", "draft ready"]);
    await store.appendMessage(peer, team_id, {
      senderType: "human", senderId: peer.userId, senderName: "Bob", content: "@Meta revise",
    });
    expect((await store.listMessages(owner, team_id)).map((m) => [m.seq, m.sender_id])).toEqual([
      [1, owner.userId], [2, "meta"], [3, peer.userId],
    ]);
  });

  it("reinvites departed humans as members with a server name that fits the room schema", async () => {
    const { store, members } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "Team" });
    const invite = { action: "invite", team_id, user_id: peer.userId } as const;
    await store.teamWorkspaceCommand(owner, invite);
    expect((await store.getRoom(peer, team_id)).room_kind).toBe("team");
    const member = members.get(peer.userId)!;
    Object.assign(member, { left_at: new Date(), room_role: "admin" });
    await expect(store.teamWorkspaceCommand(peer, { action: "dissolve", team_id })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.teamWorkspaceCommand(owner, { ...invite, action: "transfer" })).rejects.toBeInstanceOf(CollabRoomBadRequestError);
    await store.teamWorkspaceCommand(owner, invite);
    expect(member).toMatchObject({ room_role: "member", left_at: null, display_name: "名".repeat(64) });
  });

  it("keeps the original creator, transfers authority only to another active human and revokes all access on archive", async () => {
    const { store, room, members, calls } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "  Team  " });
    expect(await store.listRooms(owner)).toMatchObject([{ id: team_id, title: "Team", room_kind: "team", project_id: null }]);
    expect(members.get(owner.userId)).toMatchObject({ room_role: "owner", member_type: "human" });
    expect(members.get("meta")?.member_type).toBe("meta");
    const invite = { action: "invite", team_id, user_id: peer.userId } as const;
    const transfer = { ...invite, action: "transfer" } as const;
    const dissolve = { action: "dissolve", team_id } as const;
    await expect(store.teamWorkspaceCommand(owner, transfer)).rejects.toBeInstanceOf(CollabRoomBadRequestError);
    await expect(store.teamWorkspaceCommand(owner, { ...transfer, user_id: owner.userId })).rejects.toBeInstanceOf(CollabRoomBadRequestError);
    await expect(store.teamWorkspaceCommand(owner, { ...invite, user_id: foreign })).rejects.toBeInstanceOf(CollabRoomNotFoundError);
    await expect(store.teamWorkspaceCommand({ ...owner, tenantId: foreign }, invite)).rejects.toBeInstanceOf(CollabRoomNotFoundError);
    await store.teamWorkspaceCommand(owner, invite);
    await store.teamWorkspaceCommand(owner, invite);
    expect(members.get(peer.userId)?.room_role).toBe("member");
    await expect(store.teamWorkspaceCommand(peer, dissolve)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.teamWorkspaceCommand(peer, { ...invite, user_id: third })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    members.get(peer.userId)!.room_role = "admin";
    await store.teamWorkspaceCommand(peer, { ...invite, user_id: third });
    await expect(store.teamWorkspaceCommand(peer, { ...transfer, user_id: third })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await store.teamWorkspaceCommand(owner, transfer);
    expect(room.created_by).toBe(owner.userId);
    expect(members.get(peer.userId)?.room_role).toBe("owner");
    expect(members.get(owner.userId)?.room_role).toBe("member");
    await expect(store.teamWorkspaceCommand(owner, dissolve)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await store.teamWorkspaceCommand(peer, dissolve);
    expect(room.archived_at).toBeInstanceOf(Date);
    expect([...members.values()].every((m) => m.left_at instanceof Date)).toBe(true);
    expect(await store.listRooms(peer)).toEqual([]);
    await expect(store.listMessages(peer, team_id)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.teamWorkspaceCommand(peer, invite)).rejects.toBeInstanceOf(CollabRoomNotFoundError);
    expect(calls.some((sql) => sql.startsWith("delete") || sql.includes("enterprise_collab_room_messages"))).toBe(false);
    expect(calls.some((sql) => sql.includes("from enterprise_collab_rooms") && sql.includes("for update"))).toBe(true);
  });

  it("requires both roles, never grants project access and clears only this team's links", async () => {
    const { store, settings, members, project } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "Team" });
    const link = { action: "link", team_id, project_id: projectId } as const;
    const unlink = { ...link, action: "unlink" } as const;
    await store.teamWorkspaceCommand(owner, { action: "invite", team_id, user_id: peer.userId });
    project.owner_user_id = peer.userId;
    await expect(store.teamWorkspaceCommand(owner, link)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.teamWorkspaceCommand(peer, link)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    project.owner_user_id = owner.userId;
    settings.team_id = foreign;
    await expect(store.teamWorkspaceCommand(owner, link)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.teamWorkspaceCommand(owner, unlink)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    delete settings.team_id;
    await store.teamWorkspaceCommand(owner, link);
    expect((await store.listProjects(owner))[0]?.settings).toMatchObject({ team_id, skills: ["docs"] });
    expect(await store.listProjects(peer)).toEqual([]);
    await store.teamWorkspaceCommand(owner, unlink);
    expect(settings).toEqual({ skills: ["docs"], custom: { keep: true } });
    await store.teamWorkspaceCommand(owner, link);
    members.get(peer.userId)!.room_role = "admin";
    await expect(store.teamWorkspaceCommand(peer, unlink)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await store.teamWorkspaceCommand(peer, { action: "dissolve", team_id });
    expect(settings).toEqual({ skills: ["docs"], custom: { keep: true } });
  });

  it("blocks generic membership and sub-room mutations on teams, and team commands on ordinary rooms", async () => {
    const { store, room } = fixture(dialect);
    const { team_id } = await store.teamWorkspaceCommand(owner, { action: "create", title: "Team" });
    await expect(store.addHumanMember(owner, team_id, { userId: peer.userId, displayName: "A", role: "admin" })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.addAgentMember(owner, team_id, { agentId: third, displayName: "Agent" })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.removeMember(owner, team_id, owner.userId)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.leaveRoom(owner, team_id)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    await expect(store.createSubRoom(owner, team_id, { title: "sub", memberUserIds: [] })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
    room.room_kind = "room";
    await expect(store.teamWorkspaceCommand(owner, { action: "dissolve", team_id })).rejects.toBeInstanceOf(CollabRoomNotFoundError);
  });
});
