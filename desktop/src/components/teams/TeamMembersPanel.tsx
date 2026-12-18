import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../ds/Modal";
import { Panel } from "../ds/Panel";
import { SettingsDropdown } from "../ds/SettingsDropdown";
import { useAppStore } from "../../store";
import {
  TEAM_SPACE_ACTOR,
  createMember,
  deleteMember,
  errorDetail,
  isMemberNotFound,
  isTeamForbidden,
  updateMember,
  type AvatarSync,
  type Team,
  type TeamMember,
} from "./api";
import { formatNameList, parseNameList } from "./card-utils";
import { MemberCardPanel } from "./MemberCardPanel";
import { canEditCard, isAdmin } from "./permissions";
import {
  DANGER_BUTTON_CLASS,
  FIELD_CLASS,
  MODAL_PANEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SMALL_BUTTON_CLASS,
} from "./styles";

export type TeamNotice = { kind: "ok" | "warn" | "error"; text: string };

type MemberForm = {
  mode: "add" | "edit";
  memberId: string;
  memberKind: "agent" | "human";
  avatarId: string;
  userId: string;
  roleKey: string;
  roleName: string;
  mentorUserId: string;
  coMentorsText: string;
};

type Props = {
  team: Team;
  members: TeamMember[];
  onChanged: () => Promise<void>;
  onError: (err: unknown) => void;
  /** 服务端返回该成员不存在时调用：先从本地成员列表移除，再通过 onError 重新拉取详情。 */
  onMemberRemoved: (memberId: string) => void;
  onNotice: (notice: TeamNotice) => void;
  onMemberUpdated: (member: TeamMember, avatarSync?: AvatarSync) => void;
};

export function TeamMembersPanel({
  team,
  members,
  onChanged,
  onError,
  onMemberRemoved,
  onNotice,
  onMemberUpdated,
}: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const avatars = useAppStore((s) => s.avatars);
  const admin = isAdmin(team, TEAM_SPACE_ACTOR);
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [form, setForm] = useState<MemberForm | null>(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<TeamMember | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [removing, setRemoving] = useState(false);

  const avatarName = (avatarId: string) => avatars.find((avatar) => avatar.id === avatarId)?.name ?? avatarId;
  const displayName = (member: TeamMember) =>
    member.role_name.trim() ||
    (member.member_kind === "agent" ? avatarName(member.avatar_id) : member.user_id) ||
    t("teams.members.unnamed");

  const openAdd = () => {
    setFormError("");
    setForm({
      mode: "add",
      memberId: "",
      memberKind: "agent",
      avatarId: avatars[0]?.id ?? "",
      userId: "",
      roleKey: "",
      roleName: "",
      mentorUserId: TEAM_SPACE_ACTOR,
      coMentorsText: "",
    });
  };

  const openEditRole = (member: TeamMember) => {
    setFormError("");
    setForm({
      mode: "edit",
      memberId: member.member_id,
      memberKind: member.member_kind,
      avatarId: member.avatar_id,
      userId: member.user_id,
      roleKey: member.role_key,
      roleName: member.role_name,
      mentorUserId: member.mentor_user_id,
      coMentorsText: formatNameList(member.co_mentors),
    });
  };

  const openRemove = (member: TeamMember) => {
    setRemoveError("");
    setPendingRemove(member);
  };

  const canSave =
    form !== null &&
    !saving &&
    form.mentorUserId.trim() !== "" &&
    (form.mode === "edit" || (form.memberKind === "human" ? form.userId.trim() !== "" : form.avatarId !== ""));

  const saveForm = async () => {
    if (!form || !canSave) return;
    setSaving(true);
    setFormError("");
    const shared = {
      role_key: form.roleKey.trim(),
      role_name: form.roleName.trim(),
      mentor_user_id: form.mentorUserId.trim(),
      co_mentors: parseNameList(form.coMentorsText),
    };
    try {
      if (form.mode === "add") {
        const identity =
          form.memberKind === "agent"
            ? { member_kind: "agent" as const, avatar_id: form.avatarId }
            : { member_kind: "human" as const, user_id: form.userId.trim() };
        await createMember(apiToken, team.id, { ...identity, ...shared });
      } else {
        await updateMember(apiToken, team.id, form.memberId, shared);
      }
      setForm(null);
      onNotice({ kind: "ok", text: t("teams.members.saved") });
      await onChanged();
    } catch (err) {
      if (isTeamForbidden(err)) {
        setFormError(t("teams.error.forbidden"));
        onError(err);
        return;
      }
      if (isMemberNotFound(err)) {
        setForm(null);
        onMemberRemoved(form.memberId);
        onError(err);
        return;
      }
      setFormError(errorDetail(err));
    } finally {
      setSaving(false);
    }
  };

  const confirmRemove = async () => {
    if (!pendingRemove || removing) return;
    setRemoving(true);
    setRemoveError("");
    try {
      await deleteMember(apiToken, team.id, pendingRemove.member_id);
    } catch (err) {
      if (isTeamForbidden(err)) {
        setRemoveError(t("teams.error.forbidden"));
        onError(err);
        return;
      }
      if (isMemberNotFound(err)) {
        setPendingRemove(null);
        onMemberRemoved(pendingRemove.member_id);
        onError(err);
        return;
      }
      setRemoveError(errorDetail(err));
      return;
    } finally {
      setRemoving(false);
    }
    setPendingRemove(null);
    onNotice({ kind: "ok", text: t("teams.members.removed") });
    await onChanged();
  };

  const avatarOptions = avatars.map((avatar) => ({
    value: avatar.id,
    label: avatar.role ? `${avatar.name} · ${avatar.role}` : avatar.name,
  }));

  return (
    <Panel
      title={t("teams.members.title")}
      actions={
        admin ? (
          <button type="button" className={SMALL_BUTTON_CLASS} onClick={openAdd}>
            {t("teams.members.add")}
          </button>
        ) : null
      }
    >
      {admin ? null : (
        <p className="mb-3 text-xs leading-relaxed text-text-muted">{t("teams.readOnlyTeam")}</p>
      )}
      {members.length === 0 ? (
        <p className="text-sm text-text-muted">{t("teams.members.empty")}</p>
      ) : (
        <ul className="space-y-2">
          {members.map((member) => {
            const expanded = expandedMemberId === member.member_id;
            return (
              <li key={member.member_id} className="rounded-md border border-border bg-surface-panel px-3 py-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-text-muted">
                  <span className="text-sm font-medium text-text-strong">
                    {member.role_name.trim() || t("teams.members.unnamed")}
                  </span>
                  <span>
                    {member.member_kind === "agent" ? avatarName(member.avatar_id) : member.user_id}
                  </span>
                  <span>
                    {t("teams.members.mentor")} · {member.mentor_user_id || "—"}
                    {member.co_mentors.length > 0
                      ? ` (${t("teams.members.coMentors")} · ${formatNameList(member.co_mentors)})`
                      : ""}
                  </span>
                  {member.member_kind === "agent" ? <span>v{member.card_version}</span> : null}
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    {member.member_kind === "agent" ? (
                      <button
                        type="button"
                        className={SMALL_BUTTON_CLASS}
                        aria-expanded={expanded}
                        onClick={() => setExpandedMemberId(expanded ? null : member.member_id)}
                      >
                        {t("teams.members.cardButton")}
                      </button>
                    ) : null}
                    {admin ? (
                      <>
                        <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => openEditRole(member)}>
                          {t("teams.members.editRole")}
                        </button>
                        <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => openRemove(member)}>
                          {t("teams.members.remove")}
                        </button>
                      </>
                    ) : null}
                  </span>
                </div>
                {expanded && member.member_kind === "agent" ? (
                  <MemberCardPanel
                    key={member.member_id}
                    teamId={team.id}
                    member={member}
                    canEdit={canEditCard(member, TEAM_SPACE_ACTOR)}
                    onMemberUpdated={onMemberUpdated}
                    onError={onError}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        open={form !== null}
        title={form?.mode === "edit" ? t("teams.members.editRole") : t("teams.members.add")}
        onClose={() => {
          if (!saving) setForm(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={saving}
              onClick={() => setForm(null)}
            >
              {tCommon("cancel")}
            </button>
            <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={!canSave} onClick={() => void saveForm()}>
              {tCommon("save")}
            </button>
          </div>
        }
      >
        {form ? (
          <div className="space-y-3">
            {form.mode === "add" ? (
              <fieldset className="text-sm text-text-muted">
                <legend className="mb-1.5">{t("teams.members.kind")}</legend>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="team-member-kind"
                      checked={form.memberKind === "agent"}
                      onChange={() => setForm({ ...form, memberKind: "agent", avatarId: form.avatarId || avatars[0]?.id || "" })}
                    />
                    {t("teams.members.kindAgent")}
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="team-member-kind"
                      checked={form.memberKind === "human"}
                      onChange={() => setForm({ ...form, memberKind: "human" })}
                    />
                    {t("teams.members.kindHuman")}
                  </label>
                </div>
              </fieldset>
            ) : null}
            {form.mode === "add" && form.memberKind === "agent" ? (
              <div>
                <SettingsDropdown
                  value={form.avatarId}
                  displayLabel={
                    avatarOptions.find((option) => option.value === form.avatarId)?.label ??
                    t("teams.members.avatar")
                  }
                  options={avatarOptions}
                  disabled={avatars.length === 0}
                  onChange={(avatarId) => setForm({ ...form, avatarId })}
                />
                {avatars.length === 0 ? (
                  <p className="mt-1 text-[11px] leading-relaxed text-rose-400">{t("teams.members.noAvatars")}</p>
                ) : null}
              </div>
            ) : null}
            {form.mode === "add" && form.memberKind === "human" ? (
              <label className="block text-sm text-text-muted">
                {t("teams.members.user")}
                <input
                  className={FIELD_CLASS}
                  value={form.userId}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setForm({ ...form, userId: event.target.value })}
                />
              </label>
            ) : null}
            <label className="block text-sm text-text-muted">
              {t("teams.members.roleKey")}
              <input
                className={FIELD_CLASS}
                value={form.roleKey}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setForm({ ...form, roleKey: event.target.value })}
              />
            </label>
            <label className="block text-sm text-text-muted">
              {t("teams.members.roleName")}
              <input
                className={FIELD_CLASS}
                value={form.roleName}
                onChange={(event) => setForm({ ...form, roleName: event.target.value })}
              />
            </label>
            <div>
              <label className="block text-sm text-text-muted">
                {t("teams.members.mentor")}
                <input
                  className={FIELD_CLASS}
                  value={form.mentorUserId}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setForm({ ...form, mentorUserId: event.target.value })}
                />
              </label>
              <p className="mt-1 text-[11px] leading-relaxed text-text-faint">{t("teams.members.mentorHint")}</p>
            </div>
            <label className="block text-sm text-text-muted">
              {t("teams.members.coMentors")}
              <input
                className={FIELD_CLASS}
                value={form.coMentorsText}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setForm({ ...form, coMentorsText: event.target.value })}
              />
            </label>
            {formError ? <p className="text-[11px] leading-relaxed text-rose-400">{formError}</p> : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={pendingRemove !== null}
        title={t("teams.members.removeTitle")}
        onClose={() => {
          if (!removing) setPendingRemove(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={removing}
              onClick={() => setPendingRemove(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={DANGER_BUTTON_CLASS}
              disabled={removing}
              onClick={() => void confirmRemove()}
            >
              {tCommon("remove")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-text-muted">
          <p>{t("teams.members.removeBody", { name: pendingRemove ? displayName(pendingRemove) : "" })}</p>
          {removeError ? <p className="text-[11px] text-rose-400">{removeError}</p> : null}
        </div>
      </Modal>
    </Panel>
  );
}
