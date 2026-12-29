import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../ds/Modal";
import { useAppStore } from "../../store";
import {
  diffMemberCard,
  errorDetail,
  isCardVersionNotFound,
  isTeamApiError,
  isTeamForbidden,
  rollbackMemberCard,
  updateMember,
  type AvatarSync,
  type CardDiff,
  type RoleCard,
  type TeamMember,
} from "./api";
import { CardDiffTable } from "./CardDiffTable";
import { formatNameList, formatTimestamp, parseNameList, previewCardDiff } from "./card-utils";
import { FIELD_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";

type ListField = "tools" | "skills" | "brains";

const LIST_FIELDS: ReadonlyArray<{ field: ListField; labelKey: string }> = [
  { field: "tools", labelKey: "teams.card.tools" },
  { field: "skills", labelKey: "teams.card.skills" },
  { field: "brains", labelKey: "teams.card.brains" },
];

type Props = {
  teamId: string;
  /** 调用方保证 member_kind === "agent"。 */
  member: TeamMember;
  canEdit: boolean;
  onMemberUpdated: (member: TeamMember, avatarSync?: AvatarSync) => void;
  onError: (err: unknown) => void;
};

type HistoryDiff = { version: number; diff: CardDiff | null; error: string };

function listTextOf(card: RoleCard): Record<ListField, string> {
  return { tools: formatNameList(card.tools), skills: formatNameList(card.skills), brains: formatNameList(card.brains) };
}

export function MemberCardPanel({ teamId, member, canEdit, onMemberUpdated, onError }: Props) {
  const { t, i18n } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const [draft, setDraft] = useState<RoleCard>(member.card);
  // 输入框保留用户正在键入的原文，否则末尾的分隔符会被立即格式化掉。
  const [listText, setListText] = useState<Record<ListField, string>>(() => listTextOf(member.card));
  const [preview, setPreview] = useState<CardDiff | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [historyDiff, setHistoryDiff] = useState<HistoryDiff | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);
  const [rollbackDiff, setRollbackDiff] = useState<CardDiff | null>(null);
  const [rollbackError, setRollbackError] = useState("");
  const [rollingBack, setRollingBack] = useState(false);
  const [syncToAvatar, setSyncToAvatar] = useState(false);
  // 记住回滚弹窗当前预览的目标版本：用户换了目标或关掉弹窗之后，旧请求晚到的响应会被丢弃。
  const rollbackPreviewVersion = useRef<number | null>(null);

  useEffect(() => {
    setDraft(member.card);
    setListText(listTextOf(member.card));
    setPreview(null);
    setPublishError("");
    setHistoryDiff(null);
    setRollbackTarget(null);
    setSyncToAvatar(false);
  }, [member.member_id, member.card_version]);

  const updateDraft = (patch: Partial<RoleCard>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setPreview(null);
    setPublishError("");
  };

  // 只有这几类失败需要通知上层重新拉取详情，其余错误只在面板内展示后端文本。
  const reportableFailureText = (err: unknown): string | null => {
    if (isTeamForbidden(err)) return t("teams.error.forbidden");
    if (isCardVersionNotFound(err)) return t("teams.error.cardVersionNotFound");
    if (isTeamApiError(err) && err.detail === "avatar_sync_failed") return t("teams.card.syncFailed");
    return null;
  };

  const publish = async () => {
    if (!preview || preview.changes.length === 0 || publishing) return;
    setPublishing(true);
    setPublishError("");
    try {
      const response = await updateMember(apiToken, teamId, member.member_id, { card: draft }, syncToAvatar);
      setPreview(null);
      onMemberUpdated(response.member, response.avatar_sync);
    } catch (err) {
      const reportable = reportableFailureText(err);
      if (reportable !== null) {
        setPublishError(reportable);
        onError(err);
      } else {
        setPublishError(errorDetail(err));
      }
    } finally {
      setPublishing(false);
    }
  };

  const loadHistoryDiff = async (version: number) => {
    setHistoryDiff({ version, diff: null, error: "" });
    try {
      const diff = await diffMemberCard(apiToken, teamId, member.member_id, version);
      setHistoryDiff({ version, diff, error: "" });
    } catch (err) {
      const reportable = reportableFailureText(err);
      setHistoryDiff({ version, diff: null, error: reportable ?? errorDetail(err) });
      if (reportable !== null) onError(err);
    }
  };

  const openRollback = async (version: number) => {
    rollbackPreviewVersion.current = version;
    setRollbackTarget(version);
    setRollbackDiff(null);
    setRollbackError("");
    try {
      const diff = await diffMemberCard(apiToken, teamId, member.member_id, version);
      if (rollbackPreviewVersion.current !== version) return;
      setRollbackDiff(diff);
    } catch (err) {
      if (rollbackPreviewVersion.current !== version) return;
      const reportable = reportableFailureText(err);
      setRollbackError(reportable ?? errorDetail(err));
      if (reportable !== null) onError(err);
    }
  };

  const closeRollback = () => {
    if (rollingBack) return;
    rollbackPreviewVersion.current = null;
    setRollbackTarget(null);
  };

  const confirmRollback = async () => {
    if (rollbackTarget === null || rollbackDiff === null || rollingBack) return;
    setRollingBack(true);
    setRollbackError("");
    try {
      const response = await rollbackMemberCard(
        apiToken,
        teamId,
        member.member_id,
        rollbackTarget,
        syncToAvatar,
      );
      setRollbackTarget(null);
      onMemberUpdated(response.member, response.avatar_sync);
    } catch (err) {
      const reportable = reportableFailureText(err);
      if (reportable !== null) {
        setRollbackError(reportable);
        onError(err);
      } else {
        setRollbackError(errorDetail(err));
      }
    } finally {
      setRollingBack(false);
    }
  };

  const history = [...member.card_history].sort((a, b) => b.version - a.version);
  const publishDisabled = preview === null || preview.changes.length === 0 || publishing;

  return (
    <section className="mt-2 rounded-lg border border-border bg-surface-panel p-3">
      <h5 className="text-sm font-semibold text-text-strong">{t("teams.card.title")}</h5>
      {canEdit ? null : (
        <p className="mt-1.5 text-xs leading-relaxed text-text-muted">{t("teams.card.readOnly")}</p>
      )}

      <div className="mt-3 space-y-3">
        <label className="block text-sm text-text-muted">
          {t("teams.card.prompt")}
          <textarea
            className={`${FIELD_CLASS} min-h-[72px] resize-y`}
            value={draft.prompt}
            disabled={!canEdit}
            spellCheck={false}
            onChange={(event) => updateDraft({ prompt: event.target.value })}
          />
        </label>
        {LIST_FIELDS.map(({ field, labelKey }) => (
          <label key={field} className="block text-sm text-text-muted">
            {t(labelKey)}
            <input
              className={FIELD_CLASS}
              value={listText[field]}
              disabled={!canEdit}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const text = event.target.value;
                const patch: Partial<RoleCard> = { [field]: parseNameList(text) };
                setListText((current) => ({ ...current, [field]: text }));
                updateDraft(patch);
              }}
            />
          </label>
        ))}
        <p className="text-[11px] leading-relaxed text-text-faint">{t("teams.card.listHint")}</p>
      </div>

      {canEdit ? (
        <div className="mt-3">
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <input
              type="checkbox"
              checked={syncToAvatar}
              onChange={(event) => setSyncToAvatar(event.target.checked)}
            />
            <span>
              {t("teams.card.syncToAvatar", {
                defaultValue: "同时更新基础分身（对所有项目和单聊生效）",
              })}
            </span>
          </label>
          <p className="mt-1 text-[11px] leading-relaxed text-text-faint">
            {t("teams.card.projectOnlyHint", {
              defaultValue: "不勾选时仅在当前项目生效",
            })}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              onClick={() => setPreview(previewCardDiff(member.card, member.card_version, draft))}
            >
              {t("teams.card.preview")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={publishDisabled}
              onClick={() => void publish()}
            >
              {publishing ? t("teams.card.publishing") : t("teams.card.publish")}
            </button>
          </div>
        </div>
      ) : null}
      {canEdit && preview && preview.changes.length === 0 ? (
        <p className="mt-2 text-[11px] leading-relaxed text-text-muted">{t("teams.card.noChanges")}</p>
      ) : null}
      {canEdit && !preview ? (
        <p className="mt-2 text-[11px] leading-relaxed text-text-faint">{t("teams.card.publishHint")}</p>
      ) : null}
      {publishError ? <p className="mt-2 text-[11px] leading-relaxed text-rose-400">{publishError}</p> : null}

      {canEdit && preview && preview.changes.length > 0 ? (
        <div className="mt-3 rounded-md bg-surface-card-strong p-2">
          <h6 className="mb-1.5 text-xs font-medium text-text-subtle">{t("teams.card.previewTitle")}</h6>
          <CardDiffTable
            diff={preview}
            beforeLabel={t("teams.card.diffFrom", { from: preview.from_version })}
            afterLabel={t("teams.card.publishTo", { to: preview.to_version })}
            emptyText={t("teams.card.noChanges")}
          />
        </div>
      ) : null}

      <div className="mt-4">
        <h6 className="mb-1.5 text-xs font-medium text-text-subtle">{t("teams.card.historyTitle")}</h6>
        <ul
          className="divide-y divide-border rounded-md border border-border"
          aria-label={t("teams.card.historyTitle")}
        >
          {history.map((entry) => {
            const current = entry.version === member.card_version;
            const rowDiff = historyDiff?.version === entry.version ? historyDiff : null;
            return (
              <li key={entry.version} className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-text-muted">
                  <span className="font-medium text-text-strong">v{entry.version}</span>
                  <span>{entry.updated_by}</span>
                  <span>{formatTimestamp(entry.updated_at, i18n.language)}</span>
                  {current ? (
                    <span className="rounded bg-surface-card-strong px-1.5 py-0.5 text-[11px] text-text-subtle">
                      {t("teams.card.currentVersion")}
                    </span>
                  ) : null}
                  {!current && canEdit ? (
                    <span className="ml-auto flex items-center gap-1.5">
                      <button
                        type="button"
                        className={SMALL_BUTTON_CLASS}
                        onClick={() => void (rowDiff ? setHistoryDiff(null) : loadHistoryDiff(entry.version))}
                      >
                        {t("teams.card.viewDiff")}
                      </button>
                      <button
                        type="button"
                        className={SMALL_BUTTON_CLASS}
                        onClick={() => void openRollback(entry.version)}
                      >
                        {t("teams.card.rollbackTo")}
                      </button>
                    </span>
                  ) : null}
                </div>
                {rowDiff ? (
                  <div className="mt-2 rounded-md bg-surface-card-strong p-2">
                    {rowDiff.diff ? (
                      <CardDiffTable
                        diff={rowDiff.diff}
                        beforeLabel={t("teams.card.diffFrom", { from: rowDiff.diff.from_version })}
                        afterLabel={t("teams.card.targetTo", { to: rowDiff.diff.to_version })}
                        emptyText={t("teams.card.noChanges")}
                      />
                    ) : null}
                    {rowDiff.error ? (
                      <p className="text-[11px] leading-relaxed text-rose-400">{rowDiff.error}</p>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      <Modal
        open={rollbackTarget !== null}
        title={t("teams.card.rollbackTitle")}
        onClose={closeRollback}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button type="button" className={SECONDARY_BUTTON_CLASS} disabled={rollingBack} onClick={closeRollback}>
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={rollbackDiff === null || rollingBack}
              onClick={() => void confirmRollback()}
            >
              {rollingBack ? t("teams.card.rollingBack") : t("teams.card.rollbackConfirm")}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-text-muted">
            {t("teams.card.rollbackBody", { version: rollbackTarget ?? 0 })}
          </p>
          {rollbackDiff ? (
            <div className="rounded-md bg-surface-card-strong p-2">
              <CardDiffTable
                diff={rollbackDiff}
                beforeLabel={t("teams.card.diffFrom", { from: rollbackDiff.from_version })}
                afterLabel={t("teams.card.targetTo", { to: rollbackDiff.to_version })}
                emptyText={t("teams.card.noChanges")}
              />
            </div>
          ) : null}
          {rollbackError ? (
            <p className="text-[11px] leading-relaxed text-rose-400">{rollbackError}</p>
          ) : null}
        </div>
      </Modal>
    </section>
  );
}
