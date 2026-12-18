import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../../ds/Modal";
import { Panel } from "../../ds/Panel";
import { useAppStore } from "../../../store";
import { TEAM_SPACE_ACTOR, type Team, type TeamMember } from "../api";
import { isAdmin } from "../permissions";
import {
  DANGER_BUTTON_CLASS,
  FIELD_CLASS,
  MODAL_PANEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SMALL_BUTTON_CLASS,
} from "../styles";
import type { TeamNotice } from "../TeamMembersPanel";
import {
  createFlow,
  deleteFlow,
  flowErrorText,
  isFlowApiError,
  isFlowNotFound,
  isFlowRouteMissing,
  listFlows,
} from "./api";
import { buildDraftDefinition, type DraftTexts } from "./flow-draft";
import type { Flow, FlowDefinition } from "./flow-types";
import { FlowCanvas } from "./FlowCanvas";

type Props = { team: Team; members: TeamMember[]; onNotice: (notice: TeamNotice) => void };
type ListStatus = "loading" | "ready" | "unavailable" | "error";
type CreateForm = { name: string; description: string; goal: string };

type Translate = (key: string, options?: Record<string, unknown>) => string;

const DRAFT_ROLES = [
  "product-manager",
  "tech-lead",
  "frontend-engineer",
  "backend-engineer",
  "api-designer",
  "test-engineer",
  "data-analyst",
  "tech-writer",
];

function draftTexts(t: Translate): DraftTexts {
  const draft = (key: string) => t(`teams.flows.draft.${key}`);
  const roles: Record<string, string> = {};
  for (const role of DRAFT_ROLES) roles[role] = t(`teams.flows.draft.roles.${role}`);
  return {
    collectName: draft("collectName"),
    collectInstruction: draft("collectInstruction"),
    draftName: draft("draftName"),
    draftRoleInstruction: draft("draftRoleInstruction"),
    draftPromptInstruction: draft("draftPromptInstruction"),
    outputContract: draft("outputContract"),
    confirmName: draft("confirmName"),
    confirmSummary: draft("confirmSummary"),
    artifactName: draft("artifactName"),
    artifactTitle: draft("artifactTitle"),
    defaultRoleName: draft("defaultRoleName"),
    roles,
  };
}

/** 新建流程时一句话目标留空所用的起始定义：只有一个 prompt 节点。 */
function starterDefinition(t: Translate): FlowDefinition {
  return {
    version: "1.1.0",
    nodes: [{ id: "start", type: "prompt", config: { instruction: t("teams.flows.starter.instruction") } }],
    edges: [],
  };
}

export function TeamFlowsPanel({ team, members, onNotice }: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const uid = useId();
  // i18next 的类型只接受字面量键；查表得到的键经由这个包装传入。
  const tx: Translate = (key, options) => t(key, { defaultValue: key, ...options });
  const admin = isAdmin(team, TEAM_SPACE_ACTOR);
  const agentMembers = useMemo(() => members.filter((member) => member.member_kind === "agent"), [members]);
  const [listStatus, setListStatus] = useState<ListStatus>("loading");
  const [flows, setFlows] = useState<Flow[]>([]);
  const [openFlow, setOpenFlow] = useState<Flow | null>(null);
  const [createForm, setCreateForm] = useState<CreateForm | null>(null);
  const [createErrors, setCreateErrors] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Flow | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const requestSeq = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadFlows = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const items = await listFlows(apiToken, team.id);
      if (seq !== requestSeq.current || !mountedRef.current) return;
      setFlows(items);
      setListStatus("ready");
    } catch (err) {
      if (seq !== requestSeq.current || !mountedRef.current) return;
      setListStatus(isFlowRouteMissing(err) ? "unavailable" : "error");
    }
  }, [apiToken, team.id]);

  useEffect(() => {
    void loadFlows();
  }, [loadFlows]);

  const canCreate = createForm !== null && createForm.name.trim() !== "" && !creating;

  const submitCreate = async () => {
    if (!createForm || !canCreate) return;
    setCreating(true);
    setCreateErrors([]);
    const goal = createForm.goal.trim();
    const definition = goal
      ? buildDraftDefinition({ goal, agentMembers, texts: draftTexts(tx) })
      : starterDefinition(tx);
    const body: { team_id: string; name: string; description?: string; definition: FlowDefinition } = {
      team_id: team.id,
      name: createForm.name.trim(),
      definition,
    };
    const description = createForm.description.trim();
    if (description) body.description = description;
    try {
      const created = await createFlow(apiToken, body);
      if (!mountedRef.current) return;
      setCreateForm(null);
      setCreateErrors([]);
      onNotice({ kind: "ok", text: t("teams.flows.created") });
      setOpenFlow(created);
      void loadFlows();
    } catch (err) {
      if (!mountedRef.current) return;
      setCreateErrors(isFlowApiError(err) && err.errors.length > 0 ? err.errors : [flowErrorText(err, tx)]);
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteFlow(apiToken, team.id, pendingDelete.flow_id);
    } catch (err) {
      if (!mountedRef.current) return;
      setDeleteError(
        isFlowNotFound(err)
          ? t("teams.flows.error.flowMissing")
          : isFlowApiError(err)
            ? flowErrorText(err, tx)
            : t("teams.flows.deleteFailed"),
      );
      return;
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
    if (!mountedRef.current) return;
    setPendingDelete(null);
    onNotice({ kind: "ok", text: t("teams.flows.deleted") });
    void loadFlows();
  };

  if (openFlow !== null) {
    return (
      <FlowCanvas
        key={openFlow.flow_id}
        flow={openFlow}
        members={members}
        canEdit={admin}
        onBack={() => {
          setOpenFlow(null);
          void loadFlows();
        }}
        onDeleted={() => {
          setOpenFlow(null);
          void loadFlows();
        }}
        onNotice={onNotice}
      />
    );
  }

  return (
    <Panel
      title={t("teams.flows.title")}
      actions={
        admin && listStatus !== "unavailable" ? (
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() => {
              setCreateErrors([]);
              setCreateForm({ name: "", description: "", goal: "" });
            }}
          >
            {t("teams.flows.newFlow")}
          </button>
        ) : null
      }
    >
      <p className="mb-3 text-xs leading-relaxed text-text-muted">{t("teams.flows.subtitle")}</p>
      {admin ? null : (
        <p className="mb-3 text-xs leading-relaxed text-text-muted">{t("teams.flows.readOnly")}</p>
      )}

      {listStatus === "loading" ? (
        <p className="text-sm text-text-muted">{tCommon("loading")}</p>
      ) : null}
      {listStatus === "unavailable" ? (
        <p className="text-sm leading-relaxed text-text-muted">{t("teams.flows.unavailable")}</p>
      ) : null}
      {listStatus === "error" ? (
        <div className="space-y-3">
          <p className="text-sm text-rose-400">{t("teams.flows.loadFailed")}</p>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => {
              setListStatus("loading");
              void loadFlows();
            }}
          >
            {t("teams.flows.reload")}
          </button>
        </div>
      ) : null}
      {listStatus === "ready" && flows.length === 0 ? (
        <p className="text-sm leading-relaxed text-text-muted">{t("teams.flows.empty")}</p>
      ) : null}
      {listStatus === "ready" && flows.length > 0 ? (
        <ul aria-label={t("teams.flows.listTitle")} className="space-y-2">
          {flows.map((flow) => (
            <li
              key={flow.flow_id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-border bg-surface-panel px-3 py-2"
            >
              <span className="text-sm font-medium text-text-strong">{flow.name}</span>
              {flow.description ? (
                <span className="min-w-0 truncate text-xs text-text-muted">{flow.description}</span>
              ) : null}
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => setOpenFlow(flow)}>
                  {t("teams.flows.open")}
                </button>
                {admin ? (
                  <button
                    type="button"
                    className={SMALL_BUTTON_CLASS}
                    onClick={() => {
                      setDeleteError("");
                      setPendingDelete(flow);
                    }}
                  >
                    {t("teams.flows.delete")}
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <Modal
        open={createForm !== null}
        title={t("teams.flows.newFlow")}
        onClose={() => {
          if (!creating) setCreateForm(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={creating}
              onClick={() => setCreateForm(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={!canCreate}
              onClick={() => void submitCreate()}
            >
              {creating ? t("teams.flows.form.saving") : tCommon("save")}
            </button>
          </div>
        }
      >
        {createForm ? (
          <div className="space-y-3">
            <div>
              <label className="block text-sm text-text-muted" htmlFor={`${uid}-flow-name`}>
                {t("teams.flows.form.name")}
              </label>
              <input
                id={`${uid}-flow-name`}
                className={FIELD_CLASS}
                value={createForm.name}
                autoComplete="off"
                placeholder={t("teams.flows.form.namePlaceholder")}
                onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })}
              />
              {createForm.name.trim() === "" ? (
                <p className="mt-1 text-[11px] text-text-faint">{t("teams.flows.form.nameRequired")}</p>
              ) : null}
            </div>
            <label className="block text-sm text-text-muted" htmlFor={`${uid}-flow-description`}>
              {t("teams.flows.form.description")}
              <input
                id={`${uid}-flow-description`}
                className={FIELD_CLASS}
                value={createForm.description}
                onChange={(event) => setCreateForm({ ...createForm, description: event.target.value })}
              />
            </label>
            <div>
              <label className="block text-sm text-text-muted" htmlFor={`${uid}-flow-goal`}>
                {t("teams.flows.form.goal")}
                <textarea
                  id={`${uid}-flow-goal`}
                  className={`${FIELD_CLASS} min-h-[72px] resize-y`}
                  value={createForm.goal}
                  placeholder={t("teams.flows.form.goalPlaceholder")}
                  onChange={(event) => setCreateForm({ ...createForm, goal: event.target.value })}
                />
              </label>
              <p className="mt-1 text-[11px] leading-relaxed text-text-faint">{t("teams.flows.form.goalHint")}</p>
            </div>
            {createErrors.length > 0 ? (
              <div className="text-[11px] leading-relaxed text-rose-400">
                <p>{t("teams.flows.validationTitle")}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {createErrors.map((error, index) => (
                    <li key={`${index}-${error}`}>{error}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={pendingDelete !== null}
        title={t("teams.flows.delete")}
        onClose={() => {
          if (!deleting) setPendingDelete(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={deleting}
              onClick={() => setPendingDelete(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={DANGER_BUTTON_CLASS}
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {tCommon("delete")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-text-muted">
          <p>{t("teams.flows.deleteBody", { name: pendingDelete?.name ?? "" })}</p>
          {deleteError ? <p className="text-[11px] text-rose-400">{deleteError}</p> : null}
        </div>
      </Modal>
    </Panel>
  );
}
