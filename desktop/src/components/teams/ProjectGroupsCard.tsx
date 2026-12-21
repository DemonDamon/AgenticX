import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../ds/Modal";
import { useAppStore } from "../../store";
import { createTeamGroup, errorDetail, listTeamGroups, type ProjectGroup, type Team, type TeamMember } from "./api";
import { FIELD_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

export type ProjectGroupsCardProps = {
  team: Team;
  members: TeamMember[];
  canEdit: boolean;
  onOpenGroup: (group: { id: string; name: string; avatarIds: string[] }) => void;
  onNotice: (notice: TeamNotice) => void;
  onGroupsChanged?: () => void;
};

export function ProjectGroupsCard(props: ProjectGroupsCardProps) {
  const { team, members, canEdit, onOpenGroup, onNotice, onGroupsChanged } = props;
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const avatars = useAppStore((s) => s.avatars);

  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [selectedAvatarIds, setSelectedAvatarIds] = useState<string[]>([]);
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++requestSeqRef.current;
    setGroups([]);
    void listTeamGroups(apiToken, team.id)
      .then((loaded) => {
        if (requestSeqRef.current === seq) setGroups(loaded);
      })
      .catch(() => {
        if (requestSeqRef.current === seq) setGroups([]);
      });
  }, [apiToken, team.id, team.group_id]);

  const expertMembers = useMemo(() => {
    const seen = new Set<string>();
    return members.filter((member) => {
      if (member.member_kind !== "agent" || !member.avatar_id || seen.has(member.avatar_id)) return false;
      seen.add(member.avatar_id);
      return true;
    });
  }, [members]);

  const memberDisplayName = (member: TeamMember): string =>
    member.role_name.trim() ||
    avatars.find((avatar) => avatar.id === member.avatar_id)?.name ||
    member.avatar_id;

  const openDialog = () => {
    setName("");
    setSelectedAvatarIds([]);
    setCreateError("");
    setDialogOpen(true);
  };

  const toggleMember = (avatarId: string, checked: boolean) => {
    setSelectedAvatarIds((prev) =>
      checked ? (prev.includes(avatarId) ? prev : [...prev, avatarId]) : prev.filter((id) => id !== avatarId),
    );
  };

  const submitCreate = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError("");
    try {
      const created = await createTeamGroup(apiToken, team.id, {
        name: name.trim(),
        avatar_ids: [...selectedAvatarIds],
      });
      setGroups((prev) => (prev.some((group) => group.id === created.id) ? prev : [...prev, created]));
      setDialogOpen(false);
      setName("");
      setSelectedAvatarIds([]);
      onNotice({ kind: "ok", text: t("teams.projectSpace.groups.createdNotice", { name: created.name }) });
      window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
      onGroupsChanged?.();
      onOpenGroup({ id: created.id, name: created.name, avatarIds: created.avatar_ids });
    } catch (err) {
      setCreateError(errorDetail(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-surface-card p-4" aria-label={t("teams.projectSpace.groups.title")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-text-strong">{t("teams.projectSpace.groups.title")}</h3>
          <p className="mt-1 text-xs leading-relaxed text-text-muted">{t("teams.projectSpace.groups.subtitle")}</p>
        </div>
        {canEdit ? (
          <button
            type="button"
            className={`${PRIMARY_BUTTON_CLASS} shrink-0 whitespace-nowrap`}
            onClick={openDialog}
          >
            {t("teams.projectSpace.groups.newGroup")}
          </button>
        ) : null}
      </div>

      {groups.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-text-faint">{t("teams.projectSpace.groups.empty")}</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {groups.map((group) => {
            const isMain = group.group_kind === "main" || group.id === team.group_id;
            return (
              <li key={group.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface-cardSolid px-3 py-2 text-left text-[13px] text-text-primary transition hover:border-border-strong hover:bg-surface-hover"
                  onClick={() => onOpenGroup({ id: group.id, name: group.name, avatarIds: group.avatar_ids })}
                >
                  <span className="min-w-0 flex-1 truncate font-medium text-text-strong">{group.name}</span>
                  <span className="shrink-0 rounded-md border border-border bg-surface-card px-1.5 py-0.5 text-[11px] text-text-muted">
                    {isMain ? t("teams.projectSpace.groups.mainBadge") : t("teams.projectSpace.groups.subBadge")}
                  </span>
                  <span className="shrink-0 text-[11px] text-text-faint">
                    {t("teams.projectSpace.groups.memberCount", { count: group.avatar_ids.length })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        open={dialogOpen}
        title={t("teams.projectSpace.groups.dialogTitle")}
        onClose={() => {
          if (!creating) setDialogOpen(false);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
      >
        <div role="dialog" aria-label={t("teams.projectSpace.groups.dialogTitle")} className="space-y-4 text-[13px]">
          <div>
            <label className="block text-sm text-text-muted">
              {t("teams.projectSpace.groups.nameLabel")}
              <input
                autoFocus
                className={FIELD_CLASS}
                value={name}
                autoComplete="off"
                placeholder={t("teams.projectSpace.groups.namePlaceholder")}
                onChange={(e) => {
                  setName(e.target.value);
                  setCreateError("");
                }}
              />
            </label>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-text-muted">{t("teams.projectSpace.groups.pickMembers")}</p>
              {expertMembers.length > 0 ? (
                <div className="flex shrink-0 gap-1.5">
                  <button
                    type="button"
                    className={SMALL_BUTTON_CLASS}
                    onClick={() => setSelectedAvatarIds(expertMembers.map((member) => member.avatar_id))}
                  >
                    {t("teams.projectSpace.groups.selectAll")}
                  </button>
                  <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => setSelectedAvatarIds([])}>
                    {t("teams.projectSpace.groups.clearAll")}
                  </button>
                </div>
              ) : null}
            </div>
            {expertMembers.length === 0 ? (
              <p className="text-xs leading-relaxed text-text-faint">{t("teams.projectSpace.groups.noMembers")}</p>
            ) : (
              <ul className="space-y-1.5">
                {expertMembers.map((member) => (
                  <li key={member.member_id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-card px-3 py-2 text-text-primary transition hover:bg-surface-hover">
                      <input
                        type="checkbox"
                        checked={selectedAvatarIds.includes(member.avatar_id)}
                        onChange={(e) => toggleMember(member.avatar_id, e.target.checked)}
                      />
                      <span>{memberDisplayName(member)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {createError ? (
            <p role="alert" className="text-xs text-rose-400">
              {createError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={creating}
              onClick={() => setDialogOpen(false)}
            >
              {tCommon("cancel")}
            </button>
            <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={creating} onClick={() => void submitCreate()}>
              {creating ? t("teams.projectSpace.groups.creating") : t("teams.projectSpace.groups.create")}
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
