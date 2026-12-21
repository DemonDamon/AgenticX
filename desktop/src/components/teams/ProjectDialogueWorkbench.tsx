import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, FolderOpen, Kanban, MessageSquare, Sparkles, Workflow } from "lucide-react";
import { META_AGENT_DISPLAY_NAME } from "../../constants/branding";
import { useAppStore } from "../../store";
import type { WorkItem } from "../../utils/work-items";
import {
  applyTeamRoles,
  errorDetail,
  getTeamAssistant,
  listGroupWorkItems,
  listTeamArtifacts,
  proposeTeamRoles,
  TEAM_SPACE_ACTOR,
  updateMember,
  updateTeamAssistant,
  type AvatarSync,
  type ProposedRole,
  type Team,
  type TeamAssistantConfig,
  type TeamArtifact,
  type TeamMember,
} from "./api";
import { formatNameList, parseNameList } from "./card-utils";
import { listFlowRuns } from "./flows/api";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import type { FlowRun } from "./flows/flow-types";
import { canEditCard } from "./permissions";
import { ProjectGroupsCard } from "./ProjectGroupsCard";
import { FIELD_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

export type ProjectDialogueWorkbenchProps = {
  team: Team;
  members: TeamMember[];
  canEdit: boolean;
  enablingGroup: boolean;
  onEnterGroupChat: () => void;
  onEnableGroupChat: () => void;
  onOpenGroup?: (group: { id: string; name: string; avatarIds: string[] }) => void;
  onGroupsChanged?: () => void;
  onOpenTasks: () => void;
  onOpenFlows: () => void;
  onOpenArtifacts: () => void;
  onManageMembers: () => void;
  onMembersChanged: () => Promise<void> | void;
  onMemberUpdated: (member: TeamMember, avatarSync?: AvatarSync) => void;
  onNotice: (notice: TeamNotice) => void;
};

type RightTab = "work" | "capabilities";

type SelectedTarget = { kind: "assistant" } | { kind: "member"; member: TeamMember };

type RecentTaskRow = { key: string; title: string };

type MemberDraft = {
  member_id: string;
  card_version: number;
  prompt: string;
  toolsText: string;
  skillsText: string;
  brainsText: string;
};

function flowRunTitle(run: FlowRun): string {
  const first = run.definition?.nodes?.[0];
  return first?.name?.trim() || run.event_context?.trim() || run.flow_id;
}

function targetName(target: SelectedTarget, assistantLabel: string): string {
  switch (target.kind) {
    case "assistant":
      return assistantLabel;
    case "member":
      return target.member.role_name || target.member.role_key;
    default: {
      const exhaustive: never = target;
      throw new Error(`Unhandled selected target: ${JSON.stringify(exhaustive)}`);
    }
  }
}

function derivedMemberDraft(member: TeamMember): MemberDraft {
  return {
    member_id: member.member_id,
    card_version: member.card_version,
    prompt: member.card.prompt,
    toolsText: formatNameList(member.card.tools),
    skillsText: formatNameList(member.card.skills),
    brainsText: formatNameList(member.card.brains),
  };
}

export function ProjectDialogueWorkbench(props: ProjectDialogueWorkbenchProps) {
  const {
    team,
    members,
    canEdit,
    enablingGroup,
    onEnterGroupChat,
    onEnableGroupChat,
    onOpenGroup,
    onGroupsChanged,
    onOpenTasks,
    onOpenFlows,
    onOpenArtifacts,
    onManageMembers,
    onMembersChanged,
    onMemberUpdated,
    onNotice,
  } = props;
  const { t } = useTranslation("workspace");
  const apiToken = useAppStore((s) => s.apiToken);

  const [selectedKey, setSelectedKey] = useState<string>("assistant");
  const [rightTab, setRightTab] = useState<RightTab>("work");

  const [recentTasks, setRecentTasks] = useState<RecentTaskRow[]>([]);
  const [recentArtifacts, setRecentArtifacts] = useState<TeamArtifact[]>([]);

  const [assistant, setAssistant] = useState<TeamAssistantConfig>({});
  const [assistantModel, setAssistantModel] = useState("");
  const [assistantLoaded, setAssistantLoaded] = useState(false);
  const [memberDraft, setMemberDraft] = useState<MemberDraft | null>(null);
  const [savingCapabilities, setSavingCapabilities] = useState(false);
  const [capabilityError, setCapabilityError] = useState("");

  const [proposeGoal, setProposeGoal] = useState("");
  const [proposeRepoPath, setProposeRepoPath] = useState("");
  const [proposedRoles, setProposedRoles] = useState<ProposedRole[] | null>(null);
  const [proposing, setProposing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [proposeError, setProposeError] = useState("");

  const workReqSeq = useRef(0);

  const agentMembers = useMemo(() => members.filter((m) => m.member_kind === "agent"), [members]);
  const selectedMember =
    selectedKey === "assistant" ? undefined : agentMembers.find((m) => m.member_id === selectedKey);
  const target: SelectedTarget = selectedMember ? { kind: "member", member: selectedMember } : { kind: "assistant" };
  const assistantLabel = t("teams.projectSpace.dialogue.workbench.assistantLabel");
  const badgeName = targetName(target, assistantLabel);

  const effectiveMemberDraft = useMemo<MemberDraft | null>(() => {
    if (!selectedMember) return null;
    if (
      memberDraft &&
      memberDraft.member_id === selectedMember.member_id &&
      memberDraft.card_version === selectedMember.card_version
    ) {
      return memberDraft;
    }
    return derivedMemberDraft(selectedMember);
  }, [memberDraft, selectedMember]);

  const memberEditable = selectedMember ? canEdit && canEditCard(selectedMember, TEAM_SPACE_ACTOR) : false;

  // Reset transient UI state whenever the project switches.
  useEffect(() => {
    setSelectedKey("assistant");
    setRightTab("work");
    setMemberDraft(null);
    setCapabilityError("");
    setSavingCapabilities(false);
    setProposeGoal("");
    setProposeRepoPath("");
    setProposedRoles(null);
    setProposeError("");
    setProposing(false);
    setApplying(false);
  }, [team.id]);

  // Load real recent tasks + artifacts; stale responses for a previous team are discarded.
  useEffect(() => {
    const seq = ++workReqSeq.current;
    setRecentTasks([]);
    setRecentArtifacts([]);
    void (async () => {
      const [itemsRes, runsRes, artifactsRes] = await Promise.all([
        team.group_id
          ? listGroupWorkItems(apiToken, team.group_id).catch(() => [] as WorkItem[])
          : Promise.resolve([] as WorkItem[]),
        FLOW_CANVAS_ENTRY_ENABLED
          ? listFlowRuns(apiToken, team.id).catch(() => [] as FlowRun[])
          : Promise.resolve([] as FlowRun[]),
        listTeamArtifacts(apiToken, team.id).catch(() => [] as TeamArtifact[]),
      ]);
      if (seq !== workReqSeq.current) return;
      const rows: RecentTaskRow[] = [
        ...itemsRes.map((item) => ({ key: `wi:${item.id}`, title: item.title })),
        ...runsRes.map((run) => ({ key: `run:${run.run_id}`, title: flowRunTitle(run) })),
      ];
      setRecentTasks(rows.slice(0, 5));
      setRecentArtifacts(artifactsRes.slice(0, 5));
    })();
    return () => {
      workReqSeq.current += 1;
    };
  }, [apiToken, team.id, team.group_id]);

  // Load the assistant config so its model can be shown and preserved on save.
  useEffect(() => {
    let cancelled = false;
    setAssistant({});
    setAssistantModel("");
    setAssistantLoaded(false);
    void getTeamAssistant(apiToken, team.id)
      .then((cfg) => {
        if (cancelled) return;
        setAssistant(cfg);
        setAssistantModel(cfg.model ?? "");
        setAssistantLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setAssistant({});
        setAssistantModel("");
        setAssistantLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiToken, team.id]);

  const updateMemberDraft = (patch: Partial<MemberDraft>) => {
    if (!effectiveMemberDraft) return;
    setMemberDraft({ ...effectiveMemberDraft, ...patch });
    setCapabilityError("");
  };

  const handleSelectTarget = (key: string) => {
    setSelectedKey(key);
    setCapabilityError("");
  };

  const handlePropose = async () => {
    if (proposing || !proposeGoal.trim()) return;
    setProposing(true);
    setProposeError("");
    try {
      const roles = await proposeTeamRoles(apiToken, team.id, {
        goal: proposeGoal,
        ...(proposeRepoPath ? { repo_path: proposeRepoPath } : {}),
      });
      setProposedRoles(roles);
    } catch (err) {
      setProposeError(errorDetail(err));
    } finally {
      setProposing(false);
    }
  };

  const handleApply = async () => {
    if (!proposedRoles || proposedRoles.length === 0 || applying) return;
    setApplying(true);
    setProposeError("");
    try {
      const created = await applyTeamRoles(apiToken, team.id, proposedRoles);
      setProposedRoles(null);
      setProposeGoal("");
      setProposeRepoPath("");
      onNotice({
        kind: "ok",
        text: t("teams.projectSpace.dialogue.workbench.appliedNotice", { count: created.length }),
      });
      await onMembersChanged();
    } catch (err) {
      setProposeError(errorDetail(err));
    } finally {
      setApplying(false);
    }
  };

  const handleSaveAssistant = async () => {
    if (savingCapabilities || !assistantLoaded) return;
    setSavingCapabilities(true);
    setCapabilityError("");
    try {
      const saved = await updateTeamAssistant(apiToken, team.id, { ...assistant, model: assistantModel });
      setAssistant(saved);
      if (typeof saved.model === "string") setAssistantModel(saved.model);
      onNotice({ kind: "ok", text: t("teams.projectSpace.dialogue.workbench.savedCapabilities") });
    } catch (err) {
      setCapabilityError(errorDetail(err));
    } finally {
      setSavingCapabilities(false);
    }
  };

  const handleSaveMember = async () => {
    if (!selectedMember || !effectiveMemberDraft || savingCapabilities || !memberEditable) return;
    setSavingCapabilities(true);
    setCapabilityError("");
    try {
      const res = await updateMember(apiToken, team.id, selectedMember.member_id, {
        card: {
          prompt: effectiveMemberDraft.prompt,
          tools: parseNameList(effectiveMemberDraft.toolsText),
          skills: parseNameList(effectiveMemberDraft.skillsText),
          brains: parseNameList(effectiveMemberDraft.brainsText),
        },
      });
      onMemberUpdated(res.member, res.avatar_sync);
      onNotice({ kind: "ok", text: t("teams.projectSpace.dialogue.workbench.savedCapabilities") });
    } catch (err) {
      setCapabilityError(errorDetail(err));
    } finally {
      setSavingCapabilities(false);
    }
  };

  const renderWorkTab = () => (
    <div className="space-y-5">
      <section>
        <h3 className="text-[13px] font-semibold text-text-strong">
          {t("teams.projectSpace.dialogue.workbench.recentTasks")}
        </h3>
        {recentTasks.length === 0 ? (
          <p className="mt-2 text-xs leading-relaxed text-text-muted">
            {t("teams.projectSpace.dialogue.workbench.recentTasksEmpty")}
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {recentTasks.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  onClick={onOpenTasks}
                  className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface-card px-3 py-2 text-left text-[13px] text-text-primary transition hover:border-border-strong hover:bg-surface-cardSolid"
                >
                  <Kanban size={14} className="shrink-0 text-text-faint" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="text-[13px] font-semibold text-text-strong">
          {t("teams.projectSpace.dialogue.workbench.recentArtifacts")}
        </h3>
        {recentArtifacts.length === 0 ? (
          <p className="mt-2 text-xs leading-relaxed text-text-muted">
            {t("teams.projectSpace.dialogue.workbench.recentArtifactsEmpty")}
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {recentArtifacts.map((artifact) => (
              <li key={artifact.artifact_id}>
                <button
                  type="button"
                  onClick={onOpenArtifacts}
                  className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface-card px-3 py-2 text-left text-[13px] text-text-primary transition hover:border-border-strong hover:bg-surface-cardSolid"
                >
                  <FolderOpen size={14} className="shrink-0 text-text-faint" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{artifact.title || artifact.path}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );

  const renderAssistantCapabilities = () => (
    <div className="space-y-3">
      <label className="block text-[13px] text-text-muted">
        {t("teams.projectSpace.dialogue.workbench.assistantModel")}
        <input
          className={FIELD_CLASS}
          value={assistantModel}
          disabled={!canEdit || !assistantLoaded || savingCapabilities}
          placeholder={t("teams.projectSpace.dialogue.workbench.assistantModelPlaceholder")}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setAssistantModel(e.target.value);
            setCapabilityError("");
          }}
        />
      </label>
      {canEdit ? (
        <button
          type="button"
          className={PRIMARY_BUTTON_CLASS}
          disabled={savingCapabilities || !assistantLoaded}
          onClick={() => void handleSaveAssistant()}
        >
          {savingCapabilities
            ? t("teams.projectSpace.dialogue.workbench.savingCapabilities")
            : t("teams.projectSpace.dialogue.workbench.saveCapabilities")}
        </button>
      ) : null}
    </div>
  );

  const renderMemberCapabilities = () =>
    selectedMember && effectiveMemberDraft ? (
      <div className="space-y-3">
        <label className="block text-[13px] text-text-muted">
          {t("teams.projectSpace.dialogue.workbench.rolePrompt")}
          <textarea
            className={`${FIELD_CLASS} min-h-[88px] resize-y`}
            value={effectiveMemberDraft.prompt}
            disabled={!memberEditable || savingCapabilities}
            placeholder={t("teams.projectSpace.dialogue.workbench.rolePromptPlaceholder")}
            spellCheck={false}
            onChange={(e) => updateMemberDraft({ prompt: e.target.value })}
          />
        </label>

        <h4 className="pt-1 text-[13px] font-semibold text-text-strong">
          {t("teams.projectSpace.dialogue.workbench.toolbox")}
        </h4>
        <label className="block text-[13px] text-text-muted">
          {t("teams.projectSpace.dialogue.workbench.toolsLabel")}
          <input
            className={FIELD_CLASS}
            value={effectiveMemberDraft.toolsText}
            disabled={!memberEditable || savingCapabilities}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => updateMemberDraft({ toolsText: e.target.value })}
          />
        </label>
        <label className="block text-[13px] text-text-muted">
          {t("teams.projectSpace.dialogue.workbench.skillsLabel")}
          <input
            className={FIELD_CLASS}
            value={effectiveMemberDraft.skillsText}
            disabled={!memberEditable || savingCapabilities}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => updateMemberDraft({ skillsText: e.target.value })}
          />
        </label>
        <label className="block text-[13px] text-text-muted">
          {t("teams.projectSpace.dialogue.workbench.brainsLabel")}
          <input
            className={FIELD_CLASS}
            value={effectiveMemberDraft.brainsText}
            disabled={!memberEditable || savingCapabilities}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => updateMemberDraft({ brainsText: e.target.value })}
          />
        </label>

        {memberEditable ? (
          <button
            type="button"
            className={PRIMARY_BUTTON_CLASS}
            disabled={savingCapabilities}
            onClick={() => void handleSaveMember()}
          >
            {savingCapabilities
              ? t("teams.projectSpace.dialogue.workbench.savingCapabilities")
              : t("teams.projectSpace.dialogue.workbench.saveCapabilities")}
          </button>
        ) : null}
      </div>
    ) : null;

  const renderCapabilitiesTab = () => (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-card px-3.5 py-3">
        <span className="inline-flex min-w-0 items-center gap-2 text-[13px] text-text-primary">
          <Sparkles size={14} className="shrink-0 text-text-faint" aria-hidden />
          <span>{t("teams.projectSpace.dialogue.workbench.chatConfigBanner")}</span>
        </span>
        {team.group_id ? (
          <button type="button" className={SMALL_BUTTON_CLASS} onClick={onEnterGroupChat}>
            <MessageSquare size={13} aria-hidden />
            <span>{t("teams.projectSpace.dialogue.workbench.goChat")}</span>
          </button>
        ) : null}
      </div>

      {target.kind === "assistant" ? renderAssistantCapabilities() : renderMemberCapabilities()}

      {capabilityError ? (
        <p role="alert" className="text-[11px] leading-relaxed text-rose-400">
          {capabilityError}
        </p>
      ) : null}
    </div>
  );

  const renderRightTab = () => {
    switch (rightTab) {
      case "work":
        return renderWorkTab();
      case "capabilities":
        return renderCapabilitiesTab();
      default: {
        const exhaustive: never = rightTab;
        throw new Error(`Unhandled right tab: ${JSON.stringify(exhaustive)}`);
      }
    }
  };

  const rosterButtonClass = (selected: boolean) =>
    `flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${
      selected
        ? "border-border-strong bg-surface-cardSolid"
        : "border-border bg-surface-card hover:border-border-strong"
    }`;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      {/* Left column: assistant entry, roster, propose */}
      <div className="min-w-0 space-y-5">
        <section className="rounded-2xl border border-border bg-surface-cardSolid p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-card px-2.5 py-0.5 text-[11px] font-medium text-text-muted">
                <Sparkles size={12} aria-hidden />
                <span>{META_AGENT_DISPLAY_NAME}</span>
                <span>·</span>
                <span>{t("teams.projectSpace.dialogue.assistantTitle")}</span>
              </div>
              <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-text-strong">{team.name}</h2>
              <p className="max-w-2xl text-[13px] leading-relaxed text-text-muted">
                {team.description || t("teams.projectSpace.dialogue.assistantBody")}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {team.group_id ? (
                <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={onEnterGroupChat}>
                  <MessageSquare size={14} aria-hidden />
                  <span>{t("teams.projectSpace.dialogue.enterGroupChat")}</span>
                </button>
              ) : canEdit ? (
                <button
                  type="button"
                  className={PRIMARY_BUTTON_CLASS}
                  disabled={enablingGroup}
                  onClick={onEnableGroupChat}
                >
                  <MessageSquare size={14} aria-hidden />
                  <span>
                    {enablingGroup
                      ? t("teams.projectSpace.dialogue.enablingGroupChat")
                      : t("teams.projectSpace.dialogue.enableGroupChat")}
                  </span>
                </button>
              ) : null}
              <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onOpenTasks}>
                {t("teams.projectSpace.dialogue.goTasks")}
              </button>
              {FLOW_CANVAS_ENTRY_ENABLED ? (
                <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onOpenFlows}>
                  <Workflow size={14} aria-hidden />
                  <span>{t("teams.projectSpace.dialogue.goFlows")}</span>
                </button>
              ) : null}
            </div>
          </div>

          {!team.group_id && canEdit ? (
            <p className="mt-4 rounded-xl border border-border bg-surface-card px-3.5 py-2.5 text-xs text-text-muted">
              {t("teams.projectSpace.dialogue.legacyHint")}
            </p>
          ) : null}
        </section>

        <ProjectGroupsCard
          team={team}
          members={members}
          canEdit={canEdit}
          onOpenGroup={onOpenGroup ?? (() => onEnterGroupChat())}
          onNotice={onNotice}
          onGroupsChanged={onGroupsChanged}
        />

        <section className="rounded-2xl border border-border bg-surface-card p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-text-strong">
              {t("teams.projectSpace.dialogue.rosterTitle")}
            </h3>
            {canEdit ? (
              <button type="button" className={SMALL_BUTTON_CLASS} onClick={onManageMembers}>
                {t("teams.projectSpace.dialogue.manageMembers")}
              </button>
            ) : null}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              aria-pressed={target.kind === "assistant"}
              onClick={() => handleSelectTarget("assistant")}
              className={rosterButtonClass(target.kind === "assistant")}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-cardStrong text-text-muted">
                <Bot size={16} aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-text-strong">{assistantLabel}</span>
                <span className="block truncate text-[11px] text-text-muted">{META_AGENT_DISPLAY_NAME}</span>
              </span>
            </button>

            {agentMembers.map((member) => {
              const selected = target.kind === "member" && target.member.member_id === member.member_id;
              return (
                <button
                  key={member.member_id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectTarget(member.member_id)}
                  className={rosterButtonClass(selected)}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-cardStrong text-text-muted">
                    <Bot size={16} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-text-strong">
                      {member.role_name || member.role_key}
                    </span>
                    <span className="block truncate text-[11px] text-text-muted">
                      {`${member.role_key} · v${member.card_version}`}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {agentMembers.length === 0 ? (
            <p className="mt-3 text-xs leading-relaxed text-text-muted">
              {t("teams.projectSpace.dialogue.rosterEmpty")}
            </p>
          ) : null}
        </section>

        {canEdit ? (
          <section className="rounded-2xl border border-border bg-surface-card p-5">
            <h3 className="text-[13px] font-semibold text-text-strong">
              {t("teams.projectSpace.dialogue.workbench.proposeTitle")}
            </h3>
            <div className="mt-3 space-y-2.5">
              <input
                className={FIELD_CLASS}
                value={proposeGoal}
                disabled={proposing || applying}
                placeholder={t("teams.projectSpace.dialogue.workbench.proposeGoalPlaceholder")}
                aria-label={t("teams.projectSpace.dialogue.workbench.proposeGoalPlaceholder")}
                autoComplete="off"
                onChange={(e) => {
                  setProposeGoal(e.target.value);
                  setProposeError("");
                }}
              />
              <input
                className={FIELD_CLASS}
                value={proposeRepoPath}
                disabled={proposing || applying}
                placeholder={t("teams.projectSpace.dialogue.workbench.proposeRepoPlaceholder")}
                aria-label={t("teams.projectSpace.dialogue.workbench.proposeRepoPlaceholder")}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setProposeRepoPath(e.target.value)}
              />
              <button
                type="button"
                className={PRIMARY_BUTTON_CLASS}
                disabled={!proposeGoal.trim() || proposing || applying}
                onClick={() => void handlePropose()}
              >
                {proposing
                  ? t("teams.projectSpace.dialogue.workbench.proposing")
                  : t("teams.projectSpace.dialogue.workbench.proposeAction")}
              </button>
            </div>

            {proposeError ? (
              <p role="alert" className="mt-3 text-[11px] leading-relaxed text-rose-400">
                {proposeError}
              </p>
            ) : null}

            {proposedRoles && proposedRoles.length > 0 ? (
              <div className="mt-4 space-y-3">
                <ul className="space-y-2">
                  {proposedRoles.map((role) => (
                    <li
                      key={role.role_key}
                      className="rounded-xl border border-border bg-surface-cardSolid px-3.5 py-2.5"
                    >
                      <div className="text-[13px] font-medium text-text-strong">{role.role_name}</div>
                      {role.deliverables.length > 0 ? (
                        <div className="mt-1 text-xs leading-relaxed text-text-muted">
                          {role.deliverables.join("、")}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={PRIMARY_BUTTON_CLASS}
                    disabled={applying}
                    onClick={() => void handleApply()}
                  >
                    {applying
                      ? t("teams.projectSpace.dialogue.workbench.applying")
                      : t("teams.projectSpace.dialogue.workbench.applyAction")}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON_CLASS}
                    disabled={applying}
                    onClick={() => {
                      setProposedRoles(null);
                      setProposeError("");
                    }}
                  >
                    {t("teams.projectSpace.dialogue.workbench.cancelProposal")}
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      {/* Right column: badge card + workbench drawer */}
      <aside className="min-w-0 space-y-4">
        <section className="rounded-2xl border border-border bg-surface-cardSolid p-4">
          <div className="flex items-start gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-cardStrong text-text-muted">
              <Bot size={20} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="min-w-0 truncate text-[15px] font-semibold text-text-strong">{badgeName}</span>
                {target.kind === "member" ? (
                  <span className="text-[11px] font-medium text-text-muted">{`v${target.member.card_version}`}</span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-xs text-text-muted">@{team.name}</div>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2 border-t border-border pt-3 text-xs text-text-muted">
            <span
              className={`size-2 shrink-0 rounded-full ${team.group_id ? "bg-emerald-500" : "bg-amber-500"}`}
              aria-hidden
            />
            <span>
              {team.group_id
                ? t("teams.projectSpace.dialogue.workbench.imReady")
                : t("teams.projectSpace.dialogue.workbench.imPending")}
            </span>
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-surface-card p-4">
          <div className="mb-4 flex gap-1 border-b border-border">
            <button
              type="button"
              aria-pressed={rightTab === "work"}
              onClick={() => setRightTab("work")}
              className="rounded-t-lg px-3 py-2 text-[13px] text-text-muted transition hover:bg-surface-hover hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              {t("teams.projectSpace.dialogue.workbench.tabWork")}
            </button>
            <button
              type="button"
              aria-pressed={rightTab === "capabilities"}
              onClick={() => setRightTab("capabilities")}
              className="rounded-t-lg px-3 py-2 text-[13px] text-text-muted transition hover:bg-surface-hover hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              {t("teams.projectSpace.dialogue.workbench.tabCapabilities")}
            </button>
          </div>
          {renderRightTab()}
        </section>
      </aside>
    </div>
  );
}
