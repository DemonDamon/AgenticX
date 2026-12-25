import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TeamMember } from "../api";
import { FIELD_CLASS } from "../styles";
import type { NodeFormState } from "./flow-editor";
import type { FlowNode, FlowNodeType } from "./flow-types";

type Props = {
  type: FlowNodeType;
  form: NodeFormState;
  onChange: (next: NodeFormState) => void;
  /** 为 false 时「节点 ID」输入框只读（编辑已有节点时）。 */
  idEditable: boolean;
  /** 为 false 时不渲染节点 ID 字段（ID 由界面自动生成）；缺省为 true 保持既有行为。 */
  showId?: boolean;
  /** 供「负责成员」下拉框使用的 agent 成员，以及供三个「选择节点」下拉框使用的全部节点。 */
  agentMembers: TeamMember[];
  nodes: FlowNode[];
};

const TIMEOUT_VALUES = ["wait", "fail", "return"] as const;

export function NodeConfigFields({ type, form, onChange, idEditable, showId = true, agentMembers, nodes }: Props) {
  const { t } = useTranslation("workspace");
  const id = useId();
  const fieldId = (name: string) => `${id}-${name}`;

  const field = (label: string, name: string, control: ReactNode, hint?: string) => (
    <div>
      <label className="block text-sm text-text-muted" htmlFor={fieldId(name)}>
        {label}
      </label>
      {control}
      {hint ? <p className="mt-1 text-[11px] leading-relaxed text-text-faint">{hint}</p> : null}
    </div>
  );

  const select = (
    name: string,
    value: string,
    options: Array<{ value: string; label: string }>,
    disabled = false,
  ) => (
    <select
      id={fieldId(name)}
      className={FIELD_CLASS}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange({ ...form, [name]: event.target.value } as NodeFormState)}
    >
      <option value="">{t("teams.flows.node.pickNode")}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );

  const nodeOptions = nodes.map((node) => ({ value: node.id, label: node.name?.trim() || node.id }));

  return (
    <div className="space-y-3">
      {showId ? field(
        t("teams.flows.node.id"),
        "id",
        <input
          id={fieldId("id")}
          className={FIELD_CLASS}
          value={form.id}
          readOnly={!idEditable}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange({ ...form, id: event.target.value })}
        />,
        t("teams.flows.node.idHint"),
      ) : null}
      {field(
        t("teams.flows.node.name"),
        "name",
        <input
          id={fieldId("name")}
          className={FIELD_CLASS}
          value={form.name}
          onChange={(event) => onChange({ ...form, name: event.target.value })}
        />,
      )}
      {type === "prompt" ? (
        field(
          t("teams.flows.node.instruction"),
          "instruction",
          <textarea
            id={fieldId("instruction")}
            className={`${FIELD_CLASS} min-h-[72px] resize-y`}
            value={form.instruction}
            onChange={(event) => onChange({ ...form, instruction: event.target.value })}
          />,
        )
      ) : null}
      {type === "role_step" ? (
        <>
          <div>
            {field(
              t("teams.flows.node.agentId"),
              "agentId",
              select(
                "agentId",
                form.agentId,
                agentMembers.map((member) => ({ value: member.member_id, label: member.role_name })),
                agentMembers.length === 0,
              ),
            )}
            {agentMembers.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-rose-400">{t("teams.flows.node.agentNone")}</p>
            ) : null}
          </div>
          {field(
            t("teams.flows.node.instruction"),
            "instruction",
            <textarea
              id={fieldId("instruction")}
              className={`${FIELD_CLASS} min-h-[72px] resize-y`}
              value={form.instruction}
              onChange={(event) => onChange({ ...form, instruction: event.target.value })}
            />,
          )}
          {field(
            t("teams.flows.node.inputRefs"),
            "inputRefs",
            <input
              id={fieldId("inputRefs")}
              className={FIELD_CLASS}
              value={form.inputRefs}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ ...form, inputRefs: event.target.value })}
            />,
            t("teams.flows.node.inputRefsHint"),
          )}
          {field(
            t("teams.flows.node.outputContract"),
            "outputContract",
            <input
              id={fieldId("outputContract")}
              className={FIELD_CLASS}
              value={form.outputContract}
              onChange={(event) => onChange({ ...form, outputContract: event.target.value })}
            />,
          )}
        </>
      ) : null}
      {type === "human_confirm" ? (
        <>
          {field(
            t("teams.flows.node.approver"),
            "approver",
            <input
              id={fieldId("approver")}
              className={FIELD_CLASS}
              value={form.approver}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ ...form, approver: event.target.value })}
            />,
          )}
          {field(
            t("teams.flows.node.summary"),
            "summary",
            <input
              id={fieldId("summary")}
              className={FIELD_CLASS}
              value={form.summary}
              onChange={(event) => onChange({ ...form, summary: event.target.value })}
            />,
          )}
          <label className="flex items-center gap-1.5 text-sm text-text-muted">
            <input
              type="checkbox"
              checked={form.allowReturn}
              onChange={(event) => onChange({ ...form, allowReturn: event.target.checked })}
            />
            {t("teams.flows.node.allowReturn")}
          </label>
          {field(
            t("teams.flows.node.onTimeout"),
            "onTimeout",
            <select
              id={fieldId("onTimeout")}
              className={FIELD_CLASS}
              value={form.onTimeout}
              onChange={(event) =>
                onChange({ ...form, onTimeout: event.target.value as NodeFormState["onTimeout"] })
              }
            >
              {TIMEOUT_VALUES.map((value) => (
                <option key={value} value={value}>
                  {t(`teams.flows.node.timeoutNames.${value}`)}
                </option>
              ))}
            </select>,
          )}
        </>
      ) : null}
      {type === "condition" ? (
        <>
          {field(
            t("teams.flows.node.predicate"),
            "predicate",
            <textarea
              id={fieldId("predicate")}
              className={`${FIELD_CLASS} min-h-[72px] resize-y`}
              value={form.predicate}
              spellCheck={false}
              onChange={(event) => onChange({ ...form, predicate: event.target.value })}
            />,
            t("teams.flows.node.predicateHint"),
          )}
          {field(t("teams.flows.node.trueTarget"), "trueTarget", select("trueTarget", form.trueTarget, nodeOptions))}
          {field(t("teams.flows.node.falseTarget"), "falseTarget", select("falseTarget", form.falseTarget, nodeOptions))}
        </>
      ) : null}
      {type === "artifact_out" ? (
        <>
          {field(
            t("teams.flows.node.titleTemplate"),
            "titleTemplate",
            <input
              id={fieldId("titleTemplate")}
              className={FIELD_CLASS}
              value={form.titleTemplate}
              onChange={(event) => onChange({ ...form, titleTemplate: event.target.value })}
            />,
          )}
          {field(
            t("teams.flows.node.pathTemplate"),
            "pathTemplate",
            <input
              id={fieldId("pathTemplate")}
              className={FIELD_CLASS}
              value={form.pathTemplate}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ ...form, pathTemplate: event.target.value })}
            />,
            t("teams.flows.node.templateHint"),
          )}
          {field(t("teams.flows.node.sourceNode"), "sourceNode", select("sourceNode", form.sourceNode, nodeOptions))}
        </>
      ) : null}
    </div>
  );
}
