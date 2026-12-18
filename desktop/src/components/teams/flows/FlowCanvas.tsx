import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../../ds/Modal";
import { Panel } from "../../ds/Panel";
import type { InterveneRequest } from "../../graph/graph-types";
import { useAppStore } from "../../../store";
import type { TeamMember } from "../api";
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
  cancelFlowRun,
  decideFlowRun,
  deleteFlow,
  flowErrorText,
  getFlowRun,
  isFlowApiError,
  isFlowNotFound,
  isFlowRunNotFound,
  isFlowRunNotWaiting,
  startFlowRun,
  updateFlow,
} from "./api";
import {
  FLOW_NODE_TYPES,
  NODE_ID_RE,
  addEdge,
  addNode,
  definitionEquals,
  emptyNodeForm,
  flowEdgeKey,
  formToEdge,
  formToNode,
  nodeToForm,
  removeEdge,
  removeNode,
  updateNode,
  validateLocal,
  type EdgeFormState,
  type LocalError,
  type NodeFormState,
} from "./flow-editor";
import { toPaneGraphState } from "./flow-graph";
import type { Flow, FlowDefinition, FlowEdgeBranch, FlowNodeType, FlowRun } from "./flow-types";
import { NodeConfigFields } from "./NodeConfigFields";
import { useFlowRun } from "./useFlowRun";

const RunGraphCanvas = lazy(() =>
  import("../../graph/RunGraphCanvas").then((m) => ({ default: m.RunGraphCanvas })),
);

type Props = {
  flow: Flow;
  members: TeamMember[];
  canEdit: boolean;
  onBack: () => void;
  /** 流程被删除后通知父组件回到列表。 */
  onDeleted: () => void;
  onNotice: (notice: TeamNotice) => void;
};

type Translate = (key: string, options?: Record<string, unknown>) => string;

const EDGE_BRANCHES: readonly FlowEdgeBranch[] = ["true", "false", "return"];

function isRunActive(run: FlowRun | null): boolean {
  return run !== null && (run.status === "running" || run.status === "waiting_human");
}

function nodeDisplayName(definition: FlowDefinition, nodeId: string): string {
  const node = definition.nodes.find((item) => item.id === nodeId);
  return node?.name?.trim() || nodeId;
}

function SideSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-surface-card p-3">
      <h5 className="mb-2 text-xs font-medium text-text-strong">{title}</h5>
      {children}
    </section>
  );
}

export function FlowCanvas({ flow, members, canEdit, onBack, onDeleted, onNotice }: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const uid = useId();
  // i18next 的类型只接受字面量键；查表得到的键经由这个包装传入。
  const tx: Translate = (key, options) => t(key, { defaultValue: key, ...options });
  const agentMembers = useMemo(() => members.filter((member) => member.member_kind === "agent"), [members]);
  const flowRun = useFlowRun(apiToken);

  const [definition, setDefinition] = useState<FlowDefinition>(flow.definition);
  const [saved, setSaved] = useState<FlowDefinition>(flow.definition);
  const dirty = !definitionEquals(definition, saved);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [addForm, setAddForm] = useState<NodeFormState>(() => emptyNodeForm("prompt"));
  const [editForm, setEditForm] = useState<NodeFormState | null>(null);
  const [edgeForm, setEdgeForm] = useState<EdgeFormState>({ source: "", target: "", branch: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [actionError, setActionError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [decisionComment, setDecisionComment] = useState("");
  const [dismissedRunKey, setDismissedRunKey] = useState<string | null>(null);

  // 卸载后不再更新状态：请求返回时先检查这个标记。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = flowRun.run;
  const runActive = isRunActive(run);
  const waitingNodeId = run?.status === "waiting_human" ? run.current_node_id : null;
  // 同一次等待只弹出一次确认框；运行记录推进后（键变化）重新弹出。
  const runKey = run ? `${run.run_id}:${run.status}:${run.current_node_id ?? ""}` : "";
  const decisionNeeded = waitingNodeId !== null;
  const decisionOpen = decisionNeeded && dismissedRunKey !== runKey;
  const waitingNode = waitingNodeId
    ? (run?.definition.nodes.find((item) => item.id === waitingNodeId) ??
      definition.nodes.find((item) => item.id === waitingNodeId))
    : undefined;
  const waitingSummary = typeof waitingNode?.config.summary === "string" ? waitingNode.config.summary : "";

  const graphState = useMemo(
    () => toPaneGraphState({ definition, run, selectedNodeId }),
    [definition, run, selectedNodeId],
  );

  const onIntervene = useCallback(async () => {
    // 右键菜单与拖线一律不生效、不发请求，只提示一次
    onNotice({ kind: "warn", text: t("teams.flows.canvas.interveneUnsupported") });
    return { ok: false, warnings: [] as string[] };
  }, [onNotice, t]);

  const onSelectIds = (ids: string[]) => {
    const id = ids[0] ?? null;
    const node = id ? definition.nodes.find((item) => item.id === id) : undefined;
    setSelectedNodeId(id);
    setEditForm(id && node ? nodeToForm(node) : null);
  };

  const localErrorText = (error: LocalError) => tx(`teams.flows.localError.${error.key}`, { count: error.count });

  const submitAdd = () => {
    const id = addForm.id.trim();
    if (!NODE_ID_RE.test(id)) {
      setErrors([t("teams.flows.node.idRequired")]);
      return;
    }
    if (definition.nodes.some((node) => node.id === id)) {
      setErrors([t("teams.flows.node.idTaken", { id })]);
      return;
    }
    if (addForm.type === "role_step" && agentMembers.length === 0) {
      setErrors([t("teams.flows.node.agentNone")]);
      return;
    }
    const node = formToNode({ ...addForm, id });
    setDefinition(addNode(definition, node));
    setSelectedNodeId(id);
    setEditForm(nodeToForm(node));
    setAddForm(emptyNodeForm(addForm.type));
    setErrors([]);
  };

  const applyEdit = () => {
    if (selectedNodeId === null || !editForm) return;
    setDefinition(updateNode(definition, selectedNodeId, formToNode(editForm)));
    setErrors([]);
  };

  const deleteNode = () => {
    if (selectedNodeId === null) return;
    setDefinition(removeNode(definition, selectedNodeId));
    setSelectedNodeId(null);
    setEditForm(null);
    setErrors([]);
  };

  const submitEdge = () => {
    if (edgeForm.source.trim() === "" || edgeForm.target.trim() === "") return;
    setDefinition(addEdge(definition, formToEdge(edgeForm)));
    setEdgeForm({ source: "", target: "", branch: "" });
  };

  const removeEdgeByKey = (key: string) => setDefinition(removeEdge(definition, key));

  const save = async () => {
    const localErrors = validateLocal(definition);
    if (localErrors.length > 0) {
      setErrors(localErrors.map(localErrorText));
      return;
    }
    setSaving(true);
    setActionError("");
    try {
      const response = await updateFlow(apiToken, flow.flow_id, { team_id: flow.team_id, definition });
      if (!mountedRef.current) return;
      setDefinition(response.definition);
      setSaved(response.definition);
      setErrors([]);
      setEditForm((current) => {
        const node = selectedNodeId
          ? response.definition.nodes.find((item) => item.id === selectedNodeId)
          : undefined;
        return current && node ? nodeToForm(node) : current;
      });
      onNotice({ kind: "ok", text: t("teams.flows.canvas.saved") });
    } catch (err) {
      if (!mountedRef.current) return;
      if (isFlowApiError(err) && err.errors.length > 0) setErrors(err.errors);
      else setErrors([isFlowApiError(err) ? flowErrorText(err, tx) : t("teams.flows.saveFailed")]);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const removeFlow = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteFlow(apiToken, flow.team_id, flow.flow_id);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isFlowNotFound(err)) {
        onDeleted();
        return;
      }
      setDeleteError(isFlowApiError(err) ? flowErrorText(err, tx) : t("teams.flows.deleteFailed"));
      return;
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
    if (!mountedRef.current) return;
    onNotice({ kind: "ok", text: t("teams.flows.deleted") });
    onDeleted();
  };

  const startRun = async () => {
    setBusy(true);
    setActionError("");
    try {
      const response = await startFlowRun(apiToken, flow.team_id, flow.flow_id);
      if (!mountedRef.current) return;
      flowRun.track(response);
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(isFlowApiError(err) ? flowErrorText(err, tx) : t("teams.flows.run.startFailed"));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const cancelRun = async () => {
    if (!run) return;
    setBusy(true);
    setActionError("");
    try {
      const response = await cancelFlowRun(apiToken, run.run_id);
      if (!mountedRef.current) return;
      flowRun.track(response);
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(isFlowApiError(err) ? flowErrorText(err, tx) : t("teams.flows.run.cancelFailed"));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const decide = async (approved: boolean) => {
    if (!run) return;
    setBusy(true);
    setActionError("");
    try {
      const response = await decideFlowRun(apiToken, run.run_id, { approved, comment: decisionComment.trim() });
      if (!mountedRef.current) return;
      flowRun.track(response);
      setDecisionComment("");
      setDismissedRunKey(null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isFlowRunNotFound(err)) {
        // 运行已不存在：清空运行记录并提示。运行面板里的轮询提示只在有运行记录时才显示，所以提示放在这里。
        flowRun.reset();
        setActionError(t("teams.flows.error.runMissing"));
        return;
      }
      if (isFlowRunNotWaiting(err)) {
        setActionError(flowErrorText(err, tx));
        try {
          const latest = await getFlowRun(apiToken, run.run_id);
          if (mountedRef.current) flowRun.track(latest);
        } catch (refreshErr) {
          if (mountedRef.current) setActionError(flowErrorText(refreshErr, tx));
        }
        return;
      }
      setActionError(isFlowApiError(err) ? flowErrorText(err, tx) : t("teams.flows.run.decisionFailed"));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleBack = () => {
    flowRun.reset();
    onBack();
  };

  const nodeOptions = definition.nodes.map((node) => ({ value: node.id, label: node.name?.trim() || node.id }));
  const runStatusName = run ? tx(`teams.flows.run.statusNames.${run.status}`) : "";

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold text-text-strong">{flow.name}</h4>
          {flow.description ? <p className="mt-1 text-xs leading-relaxed text-text-muted">{flow.description}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button type="button" className={SMALL_BUTTON_CLASS} onClick={handleBack}>
            {t("teams.flows.canvas.back")}
          </button>
          {dirty && canEdit ? (
            <button type="button" className={SMALL_BUTTON_CLASS} disabled={saving} onClick={() => void save()}>
              {t("teams.flows.canvas.save")}
            </button>
          ) : null}
          {canEdit ? (
            <button
              type="button"
              className={SMALL_BUTTON_CLASS}
              onClick={() => {
                setDeleteError("");
                setConfirmDelete(true);
              }}
            >
              {t("teams.flows.delete")}
            </button>
          ) : null}
          {canEdit && !runActive ? (
            <button type="button" className={SMALL_BUTTON_CLASS} disabled={busy} onClick={() => void startRun()}>
              {t("teams.flows.canvas.startRun")}
            </button>
          ) : null}
          {canEdit && runActive ? (
            <button type="button" className={SMALL_BUTTON_CLASS} disabled={busy} onClick={() => void cancelRun()}>
              {t("teams.flows.canvas.cancelRun")}
            </button>
          ) : null}
        </div>
      </div>

      {dirty ? <p className="text-[11px] text-text-faint">{t("teams.flows.canvas.dirty")}</p> : null}
      {!canEdit ? (
        <p className="text-xs leading-relaxed text-text-muted">{t("teams.flows.canvas.readOnlyHint")}</p>
      ) : null}

      {errors.length > 0 ? (
        <div className="text-xs text-rose-400">
          <p>{t("teams.flows.validationTitle")}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {errors.map((error, index) => (
              <li key={`${index}-${error}`}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {actionError ? <p className="text-[11px] text-rose-400">{actionError}</p> : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="h-[420px] rounded-lg border border-border">
          <Suspense fallback={<p className="p-3 text-sm text-text-muted">{t("graph.loadingCanvas")}</p>}>
            <RunGraphCanvas
              state={graphState}
              preferAgentView={false}
              onSelectIds={onSelectIds}
              onIntervene={onIntervene}
              onRequestForceReassign={() => undefined}
            />
          </Suspense>
        </div>

        {canEdit ? (
          <aside className="space-y-3">
            <SideSection title={t("teams.flows.node.editTitle")}>
              {selectedNodeId === null || !editForm ? (
                <p className="text-xs leading-relaxed text-text-muted">{t("teams.flows.node.selectPrompt")}</p>
              ) : (
                <div className="space-y-3">
                  <NodeConfigFields
                    type={editForm.type}
                    form={editForm}
                    onChange={setEditForm}
                    idEditable={false}
                    agentMembers={agentMembers}
                    nodes={definition.nodes}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className={SMALL_BUTTON_CLASS} onClick={applyEdit}>
                      {t("teams.flows.node.apply")}
                    </button>
                    <button type="button" className={SMALL_BUTTON_CLASS} onClick={deleteNode}>
                      {t("teams.flows.node.delete")}
                    </button>
                  </div>
                </div>
              )}
            </SideSection>

            <SideSection title={t("teams.flows.node.addTitle")}>
              <div className="space-y-3">
                <div>
                  <label className="block text-sm text-text-muted" htmlFor={`${uid}-node-type`}>
                    {t("teams.flows.node.type")}
                  </label>
                  <select
                    id={`${uid}-node-type`}
                    className={FIELD_CLASS}
                    value={addForm.type}
                    onChange={(event) => setAddForm(emptyNodeForm(event.target.value as FlowNodeType))}
                  >
                    {FLOW_NODE_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`teams.flows.node.typeNames.${type}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <NodeConfigFields
                  type={addForm.type}
                  form={addForm}
                  onChange={setAddForm}
                  idEditable={true}
                  agentMembers={agentMembers}
                  nodes={definition.nodes}
                />
                <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={submitAdd}>
                  {t("teams.flows.node.add")}
                </button>
              </div>
            </SideSection>

            <SideSection title={t("teams.flows.edge.title")}>
              <div className="space-y-3">
                {definition.edges.length === 0 ? (
                  <p className="text-xs text-text-muted">{t("teams.flows.edge.none")}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {definition.edges.map((edge) => {
                      const key = flowEdgeKey(edge);
                      return (
                        <li key={key} className="flex items-center gap-2 text-xs text-text-muted">
                          <span className="min-w-0 flex-1 truncate">
                            {edge.source} → {edge.target} ·{" "}
                            {t(`teams.flows.edge.branchNames.${edge.branch ?? "default"}`)}
                          </span>
                          <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => removeEdgeByKey(key)}>
                            {t("teams.flows.edge.remove")}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="space-y-3 border-t border-border pt-3">
                  <h6 className="text-[11px] font-medium text-text-subtle">{t("teams.flows.edge.addTitle")}</h6>
                  <div>
                    <label className="block text-sm text-text-muted" htmlFor={`${uid}-edge-source`}>
                      {t("teams.flows.edge.source")}
                    </label>
                    <select
                      id={`${uid}-edge-source`}
                      className={FIELD_CLASS}
                      value={edgeForm.source}
                      onChange={(event) => setEdgeForm({ ...edgeForm, source: event.target.value })}
                    >
                      <option value="">{t("teams.flows.edge.pickNode")}</option>
                      {nodeOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm text-text-muted" htmlFor={`${uid}-edge-target`}>
                      {t("teams.flows.edge.target")}
                    </label>
                    <select
                      id={`${uid}-edge-target`}
                      className={FIELD_CLASS}
                      value={edgeForm.target}
                      onChange={(event) => setEdgeForm({ ...edgeForm, target: event.target.value })}
                    >
                      <option value="">{t("teams.flows.edge.pickNode")}</option>
                      {nodeOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm text-text-muted" htmlFor={`${uid}-edge-branch`}>
                      {t("teams.flows.edge.branch")}
                    </label>
                    <select
                      id={`${uid}-edge-branch`}
                      className={FIELD_CLASS}
                      value={edgeForm.branch}
                      onChange={(event) =>
                        setEdgeForm({ ...edgeForm, branch: event.target.value as EdgeFormState["branch"] })
                      }
                    >
                      <option value="">{t("teams.flows.edge.branchNames.default")}</option>
                      {EDGE_BRANCHES.map((branch) => (
                        <option key={branch} value={branch}>
                          {t(`teams.flows.edge.branchNames.${branch}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={submitEdge}>
                    {t("teams.flows.edge.add")}
                  </button>
                </div>
              </div>
            </SideSection>
          </aside>
        ) : null}
      </div>

      <p className="text-[11px] text-text-faint">{t("teams.flows.canvas.legend")}</p>

      <Panel title={t("teams.flows.run.title")}>
        {run === null ? (
          <p className="text-sm text-text-muted">{t("teams.flows.run.idle")}</p>
        ) : (
          <div className="space-y-3 text-xs text-text-muted">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                {t("teams.flows.run.status")}:{" "}
                <span className="font-medium text-text-strong">{runStatusName}</span>
              </span>
              {run.current_node_id ? (
                <span>
                  {t("teams.flows.run.currentNode")}:{" "}
                  <span className="font-medium text-text-strong">
                    {nodeDisplayName(run.definition, run.current_node_id)}
                  </span>
                </span>
              ) : null}
              {decisionNeeded && !decisionOpen ? (
                <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => setDismissedRunKey(null)}>
                  {t("teams.flows.run.decisionOpen")}
                </button>
              ) : null}
            </div>
            {run.error ? (
              <p className="text-rose-400">{t("teams.flows.run.failed", { message: run.error.message })}</p>
            ) : null}
            <div>
              <h6 className="mb-1 text-[11px] font-medium text-text-subtle">{t("teams.flows.run.nodeTitle")}</h6>
              <ul className="space-y-1">
                {Object.entries(run.node_runs).map(([nodeId, record]) => (
                  <li key={nodeId} className="flex flex-wrap gap-x-3">
                    <span className="text-text-strong">{nodeDisplayName(run.definition, nodeId)}</span>
                    <span>{t(`teams.flows.run.nodeStatusNames.${record.status}`)}</span>
                    <span>{t("teams.flows.run.attempts", { count: record.attempts })}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h6 className="mb-1 text-[11px] font-medium text-text-subtle">{t("teams.flows.run.returns")}</h6>
              {run.returns.length === 0 ? (
                <p>{t("teams.flows.run.returnsNone")}</p>
              ) : (
                <ul className="space-y-1">
                  {run.returns.map((item, index) => (
                    <li key={index}>
                      {item.from_node_id} → {item.to_node_id ?? "—"} · {item.reason}
                      {item.comment ? ` · ${item.comment}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h6 className="mb-1 text-[11px] font-medium text-text-subtle">{t("teams.flows.run.artifacts")}</h6>
              {run.artifact_refs.length === 0 ? (
                <p>{t("teams.flows.run.noArtifacts")}</p>
              ) : (
                <ul className="space-y-1">
                  {run.artifact_refs.map((artifact) => (
                    <li key={artifact.artifact_id} className="flex flex-wrap gap-x-3">
                      <span className="text-text-strong">{artifact.title}</span>
                      <span className="font-mono">{artifact.path}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {flowRun.errorKey ? (
              <p className="text-rose-400">
                {flowRun.errorKey === "runMissing"
                  ? t("teams.flows.error.runMissing")
                  : t("teams.flows.loadFailed")}
              </p>
            ) : null}
          </div>
        )}
      </Panel>

      <Modal
        open={confirmDelete}
        title={t("teams.flows.delete")}
        onClose={() => {
          if (!deleting) setConfirmDelete(false);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
            >
              {tCommon("cancel")}
            </button>
            <button type="button" className={DANGER_BUTTON_CLASS} disabled={deleting} onClick={() => void removeFlow()}>
              {tCommon("delete")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-text-muted">
          <p>{t("teams.flows.deleteBody", { name: flow.name })}</p>
          {deleteError ? <p className="text-[11px] text-rose-400">{deleteError}</p> : null}
        </div>
      </Modal>

      <Modal
        open={decisionOpen}
        title={t("teams.flows.run.decisionTitle")}
        onClose={() => setDismissedRunKey(runKey)}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setDismissedRunKey(runKey)}>
              {t("teams.flows.run.later")}
            </button>
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={busy}
              onClick={() => void decide(false)}
            >
              {t("teams.flows.run.reject")}
            </button>
            <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={busy} onClick={() => void decide(true)}>
              {t("teams.flows.run.approve")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-text-muted">
          <p>{t("teams.flows.run.decisionBody", { node: waitingNode?.name?.trim() || (waitingNodeId ?? "") })}</p>
          {waitingSummary ? <p>{waitingSummary}</p> : null}
          <label className="block text-sm text-text-muted">
            {t("teams.flows.run.comment")}
            <input
              className={FIELD_CLASS}
              value={decisionComment}
              placeholder={t("teams.flows.run.commentPlaceholder")}
              onChange={(event) => setDecisionComment(event.target.value)}
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
