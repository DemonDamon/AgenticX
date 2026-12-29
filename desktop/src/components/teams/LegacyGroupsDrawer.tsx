import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { useAppStore, type GroupChat } from "../../store";
import { adoptGroupToTeam, errorDetail, promoteGroupToTeam, type Team } from "./api";
import { SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

export type LegacyGroupsDrawerProps = {
  groups: GroupChat[];
  teams: Team[];
  onOpenGroup: (group: GroupChat) => void;
  onAdopted: (groupId: string, teamId: string) => Promise<void> | void;
  onPromoted: (team: Team) => Promise<void> | void;
  onNotice: (notice: TeamNotice) => void;
};

const SELECT_CLASS =
  "h-7 rounded-lg border border-border bg-surface-card px-2 text-[12px] text-text-primary outline-none transition focus:border-border-strong disabled:opacity-40";

export function LegacyGroupsDrawer(props: LegacyGroupsDrawerProps) {
  const { groups, teams, onOpenGroup, onAdopted, onPromoted, onNotice } = props;
  const { t } = useTranslation("workspace");
  const apiToken = useAppStore((s) => s.apiToken);

  const [expanded, setExpanded] = useState(false);
  const [selectedTeamByGroup, setSelectedTeamByGroup] = useState<Record<string, string>>({});
  const [errorByGroup, setErrorByGroup] = useState<Record<string, string>>({});
  const [busyByGroup, setBusyByGroup] = useState<Record<string, boolean>>({});

  if (groups.length === 0) return null;

  const setGroupBusy = (groupId: string, busy: boolean) => {
    setBusyByGroup((prev) => ({ ...prev, [groupId]: busy }));
  };

  const clearGroupError = (groupId: string) => {
    setErrorByGroup((prev) => {
      if (!prev[groupId]) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
  };

  const handleAdopt = async (group: GroupChat) => {
    const targetTeamId = selectedTeamByGroup[group.id] ?? "";
    if (!targetTeamId || busyByGroup[group.id]) return;
    setGroupBusy(group.id, true);
    clearGroupError(group.id);
    try {
      await adoptGroupToTeam(apiToken, targetTeamId, group.id);
      const targetTeam = teams.find((team) => team.id === targetTeamId);
      onNotice({
        kind: "ok",
        text: t("teams.projectSpace.legacyGroups.adoptedNotice", {
          group: group.name,
          project: targetTeam?.name ?? targetTeamId,
        }),
      });
      try {
        await onAdopted(group.id, targetTeamId);
      } catch {
        // 父级刷新失败不应把已成功的归入操作误报为失败。
      }
      window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
    } catch (err) {
      setErrorByGroup((prev) => ({ ...prev, [group.id]: errorDetail(err) }));
    } finally {
      setGroupBusy(group.id, false);
    }
  };

  const handlePromote = async (group: GroupChat) => {
    if (busyByGroup[group.id]) return;
    setGroupBusy(group.id, true);
    clearGroupError(group.id);
    try {
      const res = await promoteGroupToTeam(apiToken, group.id);
      onNotice({
        kind: "ok",
        text: t("teams.projectSpace.legacyGroups.promotedNotice", { name: res.group?.name || group.name }),
      });
      try {
        await onPromoted(res.team);
      } catch {
        // 父级刷新失败不应把已成功的升级操作误报为失败。
      }
      window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
    } catch (err) {
      setErrorByGroup((prev) => ({ ...prev, [group.id]: errorDetail(err) }));
    } finally {
      setGroupBusy(group.id, false);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-surface-card p-3" aria-label={t("teams.projectSpace.legacyGroups.toggle", { count: groups.length })}>
      <button
        type="button"
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
        onClick={() => setExpanded((prev) => !prev)}
      >
        <ChevronDown size={14} aria-hidden className={`shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} />
        <span>{t("teams.projectSpace.legacyGroups.toggle", { count: groups.length })}</span>
      </button>

      {expanded ? (
        <>
          <p className="mt-2 px-2 text-xs leading-relaxed text-text-faint">{t("teams.projectSpace.legacyGroups.hint")}</p>
          <ul className="mt-3 space-y-2">
            {groups.map((group) => {
              const targetTeamId = selectedTeamByGroup[group.id] ?? "";
              const busy = busyByGroup[group.id] ?? false;
              const error = errorByGroup[group.id];
              return (
                <li key={group.id} className="rounded-lg border border-border bg-surface-cardSolid px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-text-strong">{group.name}</div>
                      <div className="mt-0.5 text-[11px] text-text-faint">
                        {t("teams.projectSpace.memberCount", { count: group.avatarIds.length })}
                      </div>
                    </div>
                    <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => onOpenGroup(group)}>
                      {t("teams.projectSpace.legacyGroups.open")}
                    </button>
                    {teams.length > 0 ? (
                      <>
                        <select
                          aria-label={t("teams.projectSpace.legacyGroups.adoptPlaceholder")}
                          className={SELECT_CLASS}
                          value={targetTeamId}
                          disabled={busy}
                          onChange={(e) => {
                            setSelectedTeamByGroup((prev) => ({ ...prev, [group.id]: e.target.value }));
                            clearGroupError(group.id);
                          }}
                        >
                          <option value="">{t("teams.projectSpace.legacyGroups.adoptPlaceholder")}</option>
                          {teams.map((team) => (
                            <option key={team.id} value={team.id}>
                              {team.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className={SMALL_BUTTON_CLASS}
                          disabled={!targetTeamId || busy}
                          onClick={() => void handleAdopt(group)}
                        >
                          {t("teams.projectSpace.legacyGroups.adopt")}
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className={SMALL_BUTTON_CLASS}
                      disabled={busy}
                      onClick={() => void handlePromote(group)}
                    >
                      {t("teams.projectSpace.legacyGroups.promote")}
                    </button>
                  </div>
                  {error ? (
                    <p role="alert" className="mt-2 text-xs text-rose-400">
                      {error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}
