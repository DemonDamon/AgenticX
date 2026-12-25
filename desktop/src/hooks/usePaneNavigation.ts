import { useCallback, useRef } from "react";
import { useAppStore } from "../store";
import { META_AGENT_DISPLAY_NAME } from "../constants/branding";
import { getRememberedSessionForAvatar } from "../utils/avatar-last-session";
import { getLastManagedSession, managedPaneAvatarId, type EnterpriseAgentCard } from "../utils/ma-pane";
import {
  existingGroupPaneNeedsBind,
  pickConfirmedGroupSessionId,
  pickOptimisticGroupSessionId,
  pickPreferredSessionId,
  shouldCreateGroupSession,
  shouldSkipGroupSessionListOnOpen,
  type GroupOpenSessionRow,
} from "../utils/group-pane-open";
import { scratchHistoryBlocklist } from "../utils/scratch-chat";
import { schedulePrefetchSessionTail } from "../utils/session-tail-cache";
import { resolveGroupTitle } from "../utils/quick-compose";
import { prepareFreshComposerPaneDraft } from "../utils/composer-draft-store";
import { consumeExpertAutoSendAck } from "../utils/expert-direct-route";
import { ensureTeamAssistantSession } from "../components/teams/api";

/**
 * Shared pane-navigation logic used by the nav sidebar, the avatar gallery
 * and the projects view. Extracted verbatim from the former AvatarSidebar
 * helpers so session-restore behaviour stays identical.
 */

export type OpenPaneNavOptions = { stayInProjectShell?: boolean };

type SessionListItem = GroupOpenSessionRow & {
  session_id: string;
  avatar_id: string | null;
  updated_at: number;
  provider?: string;
  model?: string;
};

export function usePaneNavigation() {
  const panes = useAppStore((s) => s.panes);
  const addPane = useAppStore((s) => s.addPane);
  const setActivePaneId = useAppStore((s) => s.setActivePaneId);
  const setActiveAvatarId = useAppStore((s) => s.setActiveAvatarId);
  const setPaneSessionId = useAppStore((s) => s.setPaneSessionId);
  const setMainView = useAppStore((s) => s.setMainView);
  const openingRef = useRef(false);

  /** Open or focus the meta-agent / a normal avatar pane, restoring the most-recent session. */
  const openMetaOrAvatarPane = useCallback(
    (avatarId: string | null, avatarName: string, opts?: OpenPaneNavOptions) => {
      if (opts?.stayInProjectShell) {
        useAppStore.getState().setProjectShellChatActive(true);
      } else {
        setMainView("chat");
      }
      const existing = panes.find((item) => item.avatarId === avatarId && !item.composePreview);
      if (existing) {
        setActivePaneId(existing.id);
        setActiveAvatarId(avatarId);
        void (async () => {
          const listed = await window.agenticxDesktop
            .listSessions(avatarId ?? undefined)
            .catch(() => ({ ok: false, sessions: [] as SessionListItem[] }));
          const blocked = scratchHistoryBlocklist(
            useAppStore.getState().panes,
            useAppStore.getState().hiddenScratchSessionIds,
          );
          const currentSid = String(existing.sessionId ?? "").trim();
          if (currentSid && !blocked.has(currentSid) && listed.ok && Array.isArray(listed.sessions)) {
            const currentRow = listed.sessions.find(
              (item) => String(item.session_id ?? "").trim() === currentSid
            );
            if (currentRow) {
              setPaneSessionId(existing.id, currentSid, {
                provider: currentRow.provider,
                model: currentRow.model,
              });
              return;
            }
          }
          if (!currentSid || blocked.has(currentSid)) {
            const rows = listed.ok && Array.isArray(listed.sessions) ? listed.sessions : [];
            const preferredSid = pickPreferredSessionId({
              sessions: rows,
              avatarId,
              rememberedSid: getRememberedSessionForAvatar(avatarId),
              blockedIds: blocked,
            });
            const preferredRow = preferredSid
              ? rows.find((item) => String(item.session_id ?? "").trim() === preferredSid)
              : undefined;
            if (preferredSid) {
              const latestPane = useAppStore
                .getState()
                .panes.find((item) => item.id === existing.id);
              const latestSid = String(latestPane?.sessionId ?? "").trim();
              if (!latestSid || blocked.has(latestSid)) {
                setPaneSessionId(existing.id, preferredSid, {
                  provider: preferredRow?.provider,
                  model: preferredRow?.model,
                });
              }
            }
          }
        })();
        return;
      }

      if (openingRef.current) return;
      openingRef.current = true;

      const paneId = addPane(avatarId, avatarName, "");
      setActivePaneId(paneId);
      setActiveAvatarId(avatarId);

      void (async () => {
        try {
          const listed = await window.agenticxDesktop
            .listSessions(avatarId ?? undefined)
            .catch(() => ({ ok: false, sessions: [] as SessionListItem[] }));
          const blocked = scratchHistoryBlocklist(
            useAppStore.getState().panes,
            useAppStore.getState().hiddenScratchSessionIds,
          );
          const rows = listed.ok && Array.isArray(listed.sessions) ? listed.sessions : [];
          const preferredSid = pickPreferredSessionId({
            sessions: rows,
            avatarId,
            rememberedSid: getRememberedSessionForAvatar(avatarId),
            blockedIds: blocked,
          });
          const preferredRow = preferredSid
            ? rows.find((item) => String(item.session_id ?? "").trim() === preferredSid)
            : undefined;
          if (preferredSid) {
            setPaneSessionId(paneId, preferredSid, {
              provider: preferredRow?.provider,
              model: preferredRow?.model,
            });
            return;
          }
          // Lazy session: first real send in ChatPane will createSession.
        } finally {
          openingRef.current = false;
        }
      })();
    },
    [panes, addPane, setActivePaneId, setActiveAvatarId, setPaneSessionId, setMainView]
  );

  /** Open or focus a group-chat pane. */
  const openGroupPane = useCallback(
    (group: { id: string; name: string; avatarIds?: string[] }, opts?: OpenPaneNavOptions) => {
      if (opts?.stayInProjectShell) {
        useAppStore.getState().setProjectShellChatActive(true);
      } else {
        setMainView("chat");
      }
      const groupAvatarId = `group:${group.id}`;
      const memberNames = (group.avatarIds ?? []).map(
        (id) => useAppStore.getState().avatars.find((item) => item.id === id)?.name ?? "",
      );
      const title = resolveGroupTitle(group.name, memberNames);
      const existing = panes.find((item) => item.avatarId === groupAvatarId && !item.composePreview);

      const bindGroupPaneSession = async (paneId: string) => {
        const rememberedSid = getRememberedSessionForAvatar(groupAvatarId);
        const readCurrentSid = () =>
          String(
            useAppStore.getState().panes.find((item) => item.id === paneId)?.sessionId ?? ""
          ).trim();
        const blocked = scratchHistoryBlocklist(
          useAppStore.getState().panes,
          useAppStore.getState().hiddenScratchSessionIds,
        );
        const optimisticSid = pickOptimisticGroupSessionId(rememberedSid);
        if (optimisticSid && !blocked.has(optimisticSid) && !readCurrentSid()) {
          setPaneSessionId(paneId, optimisticSid);
          schedulePrefetchSessionTail(optimisticSid);
        }
        if (
          shouldSkipGroupSessionListOnOpen({
            optimisticSid,
            currentSid: readCurrentSid(),
          })
        ) {
          return;
        }

        const listed = await window.agenticxDesktop
          .listSessions(groupAvatarId)
          .catch(() => ({ ok: false, sessions: [] as SessionListItem[] }));
        const listedRows =
          listed.ok && Array.isArray(listed.sessions) ? listed.sessions : [];
        const confirmedSid = pickConfirmedGroupSessionId({
          rememberedSid,
          listed: listedRows,
          groupAvatarId,
          blockedIds: blocked,
        });
        if (confirmedSid) {
          if (readCurrentSid() !== confirmedSid) {
            setPaneSessionId(paneId, confirmedSid);
          }
          return;
        }
        if (!shouldCreateGroupSession({ confirmedSid, currentSid: readCurrentSid() })) {
          return;
        }
        const created = await window.agenticxDesktop.createSession({
          avatar_id: groupAvatarId,
          name: group.name,
        });
        if (created.ok && created.session_id) {
          setPaneSessionId(paneId, created.session_id);
        }
      };

      if (existing) {
        const nextTitle = `群聊 · ${title}`;
        if (existing.avatarName !== nextTitle) {
          useAppStore.setState((state) => ({
            panes: state.panes.map((pane) =>
              pane.id === existing.id ? { ...pane, avatarName: nextTitle } : pane,
            ),
          }));
        }
        setActivePaneId(existing.id);
        setActiveAvatarId(null);
        const existingSid = String(existing.sessionId ?? "").trim();
        const blockedExisting = scratchHistoryBlocklist(
          useAppStore.getState().panes,
          useAppStore.getState().hiddenScratchSessionIds,
        );
        if (!existingGroupPaneNeedsBind(existing.sessionId) && !blockedExisting.has(existingSid)) return;
        void bindGroupPaneSession(existing.id);
        return;
      }

      if (openingRef.current) return;
      openingRef.current = true;

      const rememberedSid = getRememberedSessionForAvatar(groupAvatarId);
      const blocked = scratchHistoryBlocklist(
        useAppStore.getState().panes,
        useAppStore.getState().hiddenScratchSessionIds,
      );
      const rawOptimistic = pickOptimisticGroupSessionId(rememberedSid) ?? "";
      const optimisticSid = rawOptimistic && !blocked.has(rawOptimistic) ? rawOptimistic : "";
      const paneId = addPane(groupAvatarId, `群聊 · ${title}`, optimisticSid);
      setActivePaneId(paneId);
      setActiveAvatarId(null);
      if (optimisticSid) {
        schedulePrefetchSessionTail(optimisticSid);
      }

      void bindGroupPaneSession(paneId).finally(() => {
        openingRef.current = false;
      });
    },
    [panes, addPane, setActivePaneId, setActiveAvatarId, setPaneSessionId, setMainView]
  );

  /**
   * "新建任务": focus the meta pane and start a brand-new conversation.
   * Optional `draftText` pre-fills the composer (editable, not auto-sent) —
   * used by the avatar gallery's "AI 创建" flow to hand off a template prompt.
   */
  const newMetaTask = useCallback(
    (
      draftText?: string,
      opts?: { spaceId?: string; draftHandoffNotice?: boolean },
    ) => {
      setMainView("chat");
      const metaPane = panes.find((item) => item.avatarId === null);
      let paneId = metaPane?.id;
      if (metaPane) {
        setActivePaneId(metaPane.id);
      } else {
        paneId = addPane(null, META_AGENT_DISPLAY_NAME, "");
        setActivePaneId(paneId);
      }
      setActiveAvatarId(null);
      const targetPaneId = paneId;
      if (!targetPaneId) return;
      const spaceId = opts?.spaceId?.trim() ?? "";
      const trimmedDraft = String(draftText ?? "").trim();
      if (trimmedDraft) {
        // Persist before new-topic clears/reapplies so gallery handoff survives mount races.
        prepareFreshComposerPaneDraft(targetPaneId, trimmedDraft);
      }
      const dispatch = () =>
        window.dispatchEvent(
          new CustomEvent("agenticx:pane:new-topic", {
            detail: {
              paneId: targetPaneId,
              draftText: trimmedDraft || undefined,
              ...(spaceId ? { spaceId } : {}),
              ...(opts?.draftHandoffNotice ? { draftHandoffNotice: true } : {}),
            },
          }),
        );
      // Defer so the pane is mounted/focused before it handles the new-topic event.
      window.setTimeout(dispatch, 0);
      if (trimmedDraft) {
        window.setTimeout(dispatch, 120);
      }
    },
    [panes, addPane, setActivePaneId, setActiveAvatarId, setMainView],
  );

  const openManagedAgentPane = useCallback((agent: EnterpriseAgentCard) => {
    setMainView("chat");
    const avatarId = managedPaneAvatarId(agent.id);
    const existing = panes.find((item) => item.avatarId === avatarId && !item.composePreview);
    if (existing) {
      setActivePaneId(existing.id);
      setActiveAvatarId(null);
      return;
    }
    const paneId = addPane(avatarId, agent.displayName, getLastManagedSession(agent.id) ?? "");
    setActivePaneId(paneId);
    setActiveAvatarId(null);
  }, [panes, addPane, setActivePaneId, setActiveAvatarId, setMainView]);

  /**
   * 专家指令直达：打开/聚焦专家专属 pane 并把指令送进其对话。
   * autoSend=true 时在新话题里自动发送（专家直接执行）；pane 尚未挂载时
   * 用 ack-retry 兜底派发，草稿先行持久化避免指令丢失。
   */
  const deliverExpertInstruction = useCallback(
    (
      avatarId: string,
      avatarName: string,
      instruction: string,
      opts?: { autoSend?: boolean },
    ) => {
      if (!avatarId || !instruction.trim()) return;
      setMainView("chat");
      const existing = panes.find((item) => item.avatarId === avatarId && !item.composePreview);
      const paneId = existing?.id ?? addPane(avatarId, avatarName, "");
      setActivePaneId(paneId);
      setActiveAvatarId(avatarId);
      // 草稿先持久化：目标 pane 未挂载、事件未被消费时，挂载后恢复草稿兜底。
      prepareFreshComposerPaneDraft(paneId, instruction);
      const dispatch = () =>
        window.dispatchEvent(
          new CustomEvent("agenticx:pane:new-topic", {
            detail: { paneId, draftText: instruction, autoSend: opts?.autoSend ?? false },
          }),
        );
      if (!opts?.autoSend) {
        window.setTimeout(dispatch, 0);
        return;
      }
      void (async () => {
        for (let attempt = 0; attempt < 20; attempt++) {
          dispatch();
          await new Promise((resolve) => window.setTimeout(resolve, 150));
          if (consumeExpertAutoSendAck(paneId)) return;
        }
        // 20 次均未确认（pane 一直未挂载）：草稿已持久化，降级为预填不丢指令。
      })();
    },
    [panes, addPane, setActivePaneId, setActiveAvatarId, setMainView]
  );

  /** Open or focus the project's Super Agent (team-pm) 1:1 pane. */
  const openTeamAssistantPane = useCallback(
    (
      team: {
        id: string;
        name: string;
        avatar_url?: string;
        assistant?: { name?: string; session_id?: string };
      },
      opts?: OpenPaneNavOptions,
    ) => {
      if (opts?.stayInProjectShell) {
        useAppStore.getState().setProjectShellChatActive(true);
      } else {
        // Project assistants always live inside the 3-column Project Space shell.
        useAppStore
          .getState()
          .openTeamSpace(team.id, "dialogue", { autoOpenAssistant: true });
        return;
      }
      const pmAvatarId = `team-pm:${team.id}`;
      const assistantName = (team.assistant?.name || "").trim() || "团队助理";
      const displayTitle = `${team.name} · ${assistantName}`;
      const ensureSession = (paneId: string) => {
        void (async () => {
          try {
            const res = await ensureTeamAssistantSession(useAppStore.getState().apiToken, team.id);
            if (res?.session_id) {
              setPaneSessionId(paneId, res.session_id);
            }
            const nextName = (res?.assistant_name || "").trim();
            if (nextName) {
              const nextTitle = `${team.name} · ${nextName}`;
              useAppStore.setState((state) => ({
                panes: state.panes.map((pane) =>
                  pane.id === paneId ? { ...pane, avatarName: nextTitle } : pane,
                ),
              }));
            }
          } catch {
            // Backend route may be unavailable; pane still opens and ChatPane
            // will create/bind a session lazily on first send.
          }
        })();
      };
      const existing = panes.find(
        (item) => item.avatarId === pmAvatarId && !item.composePreview,
      );
      if (existing) {
        if (existing.avatarName !== displayTitle) {
          useAppStore.setState((state) => ({
            panes: state.panes.map((pane) =>
              pane.id === existing.id ? { ...pane, avatarName: displayTitle } : pane,
            ),
          }));
        }
        setActivePaneId(existing.id);
        setActiveAvatarId(null);
        ensureSession(existing.id);
        return;
      }
      const paneId = addPane(pmAvatarId, displayTitle, (team.assistant?.session_id || "").trim());
      setActivePaneId(paneId);
      setActiveAvatarId(null);
      ensureSession(paneId);
    },
    [panes, addPane, setActivePaneId, setActiveAvatarId, setPaneSessionId, setMainView],
  );

  return { openMetaOrAvatarPane, openGroupPane, openManagedAgentPane, newMetaTask, deliverExpertInstruction, openTeamAssistantPane };
}
