import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store";
import { isTeamRouteMissing, listTeams, type Team } from "./api";
import { PersonalProjectWorkspace, type PersonalProjectTab } from "./PersonalProjectWorkspace";
import { ProjectSpaceHome } from "./ProjectSpaceHome";
import { SharedTeamWorkspace } from "./SharedTeamWorkspace";

type ListStatus = "loading" | "ready" | "unavailable" | "error";

type ActiveView =
  | { kind: "home" }
  | {
      kind: "personal";
      teamId: string;
      initialTab?: PersonalProjectTab;
      autoOpenAssistant?: boolean;
      openNonce?: number;
    }
  | { kind: "sharedTeam"; teamId: string };

const VALID_PERSONAL_TABS = new Set<string>([
  "overview",
  "dialogue",
  "tasks",
  "flows",
  "artifacts",
  "settings",
]);

function parsePersonalTab(tab: string): PersonalProjectTab {
  return VALID_PERSONAL_TABS.has(tab) ? (tab as PersonalProjectTab) : "overview";
}

export function TeamSpaceView() {
  const apiToken = useAppStore((s) => s.apiToken);
  const pendingTeamOpen = useAppStore((s) => s.pendingTeamOpen);
  const setProjectShellChatActive = useAppStore((s) => s.setProjectShellChatActive);
  const consumedNonce = useRef(0);
  const [localStatus, setLocalStatus] = useState<ListStatus>("loading");
  const [teams, setTeams] = useState<Team[]>([]);
  const [activeView, setActiveView] = useState<ActiveView>({ kind: "home" });
  const listRequest = useRef(0);

  const loadLocalTeams = useCallback(async () => {
    const reqId = ++listRequest.current;
    try {
      const items = await listTeams(apiToken);
      if (reqId !== listRequest.current) return;
      setTeams(items);
      setLocalStatus("ready");
    } catch (err) {
      if (reqId !== listRequest.current) return;
      setLocalStatus(isTeamRouteMissing(err) ? "unavailable" : "error");
    }
  }, [apiToken]);

  useEffect(() => {
    void loadLocalTeams();
  }, [loadLocalTeams]);

  useEffect(() => {
    if (!pendingTeamOpen) return;
    if (pendingTeamOpen.nonce === consumedNonce.current) return;
    consumedNonce.current = pendingTeamOpen.nonce;
    setActiveView({
      kind: "personal",
      teamId: pendingTeamOpen.team_id,
      initialTab: parsePersonalTab(pendingTeamOpen.tab),
      autoOpenAssistant: pendingTeamOpen.auto_open_assistant === true,
      openNonce: pendingTeamOpen.nonce,
    });
  }, [pendingTeamOpen]);

  const retryLocal = () => {
    setLocalStatus("loading");
    void loadLocalTeams();
  };

  switch (activeView.kind) {
    case "home":
      return (
        <ProjectSpaceHome
          teams={teams}
          localStatus={localStatus}
          onRetryLocal={retryLocal}
          onOpenPersonal={(teamId, initialTab) =>
            setActiveView({ kind: "personal", teamId, initialTab: initialTab ?? "dialogue" })
          }
          onOpenSharedTeam={(teamId) => setActiveView({ kind: "sharedTeam", teamId })}
          onCreatedPersonal={(created) => {
            setTeams((prev) => (prev.some((item) => item.id === created.id) ? prev : [...prev, created]));
            setActiveView({
              kind: "personal",
              teamId: created.id,
              initialTab: "overview",
              autoOpenAssistant: true,
            });
            void loadLocalTeams();
          }}
        />
      );
    case "personal":
      return (
        <PersonalProjectWorkspace
          key={`${activeView.teamId}:${activeView.openNonce ?? 0}`}
          teamId={activeView.teamId}
          teams={teams}
          initialTab={activeView.initialTab}
          autoOpenAssistant={activeView.autoOpenAssistant}
          onSelectTeam={(teamId) => setActiveView({ kind: "personal", teamId, initialTab: "dialogue" })}
          onBack={() => {
            setProjectShellChatActive(false);
            setActiveView({ kind: "home" });
          }}
          onTeamsChanged={loadLocalTeams}
        />
      );
    case "sharedTeam":
      return (
        <div className="agx-landing-panel mx-2 mb-2 flex h-full min-h-0 flex-1 flex-col">
          <SharedTeamWorkspace
            initialTeamId={activeView.teamId}
            onBack={() => setActiveView({ kind: "home" })}
          />
        </div>
      );
    default: {
      const exhaustive: never = activeView;
      return exhaustive;
    }
  }
}
