/**
 * 工作流定义的纯函数校验与规范化（ED-112；v1.1 见 Near 团队 nat-05）。
 *
 * 定义是结构化 JSON 而非代码包，按 `version` 分两套规则：
 *
 * - `1.0.0`：节点只允许 `prompt`，边不带 `branch`，整图必须是单条完整链
 *   （每节点入度/出度不超过 1、恰有一个入口、沿链走完所有节点）。规则与
 *   ED-112 落地时逐字一致，只新增一条：边带 `branch` 时拒绝（以前会被
 *   静默丢弃）。
 * - `1.1.0`：节点允许 `prompt` / `role_step` / `human_confirm` / `condition` /
 *   `artifact_out` 五种，边可带 `branch`（`true` / `false` / `return`）。
 *   前进边（默认边与 `branch: "true"`）构成的有向图必须无环；入口唯一且
 *   所有节点从入口可达（沿任意边）；`input_refs` / `source_node` /
 *   `true_target` / `false_target` 引用的节点必须已声明且不是节点自身。
 *
 * 除 `branch` 外，边上的其它条件字段、工具节点、`${}` 之外的模板语义一律
 * 不接受——校验层直接拒绝，不留部分执行或静默丢弃字段的口子。指令文本按
 * 原文注入，不做变量替换，所以 `${...}` 只是普通字符。
 *
 * 本函数不抛错：失败以 errors 数组返回，由存储层决定如何报错；成功返回
 * 规范化拷贝（节点按从入口出发的确定顺序、边按起点顺序与 branch 次序排
 * 列、指令去首尾空白、v1.1 的 `human_confirm` 补齐 `allow_return` /
 * `on_timeout` 默认值），存储与执行都只消费规范化结果。
 */

export type WorkflowDefinitionVersion = "1.0.0" | "1.1.0";

export type WorkflowNodeType =
  | "prompt"
  | "role_step"
  | "human_confirm"
  | "condition"
  | "artifact_out";

export type WorkflowPromptNode = {
  id: string;
  type: "prompt";
  name?: string;
  config: { instruction: string };
};

export type WorkflowRoleStepNode = {
  id: string;
  type: "role_step";
  name?: string;
  config: {
    agent_id: string;
    instruction: string;
    input_refs?: string[];
    output_contract?: string;
  };
};

export type WorkflowHumanConfirmTimeout = "wait" | "fail" | "return";

export type WorkflowHumanConfirmNode = {
  id: string;
  type: "human_confirm";
  name?: string;
  config: {
    approver: string;
    summary?: string;
    allow_return: boolean;
    on_timeout: WorkflowHumanConfirmTimeout;
  };
};

export type WorkflowConditionNode = {
  id: string;
  type: "condition";
  name?: string;
  config: { predicate: string; true_target: string; false_target: string };
};

export type WorkflowArtifactOutNode = {
  id: string;
  type: "artifact_out";
  name?: string;
  config: { title_template: string; path_template: string; source_node: string };
};

export type WorkflowNodeDefinition =
  | WorkflowPromptNode
  | WorkflowRoleStepNode
  | WorkflowHumanConfirmNode
  | WorkflowConditionNode
  | WorkflowArtifactOutNode;

export type WorkflowEdgeBranch = "true" | "false" | "return";

export type WorkflowEdgeDefinition = {
  source: string;
  target: string;
  branch?: WorkflowEdgeBranch;
};

/** v1.0 定义：单链 prompt 节点。 */
export type WorkflowDefinitionV1 = {
  version: "1.0.0";
  nodes: WorkflowPromptNode[];
  edges: WorkflowEdgeDefinition[];
};

/** v1.1 定义：五种节点与带 branch 的边。 */
export type WorkflowDefinitionV11 = {
  version: "1.1.0";
  nodes: WorkflowNodeDefinition[];
  edges: WorkflowEdgeDefinition[];
};

/** 校验器接受的全部定义，按 `version` 区分。 */
export type WorkflowDefinition = WorkflowDefinitionV1 | WorkflowDefinitionV11;

export type WorkflowDefinitionValidation =
  | { ok: true; definition: WorkflowDefinition }
  | { ok: false; errors: string[] };

export const WORKFLOW_NODE_MAX = 20;
export const WORKFLOW_INSTRUCTION_MAX = 4000;
/** v1.1 节点 config 里长文本字段（predicate、summary、output_contract、title_template、path_template）的字数上限。 */
export const WORKFLOW_CONFIG_TEXT_MAX = 2000;

const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const NODE_NAME_MAX = 64;
/** v1.1 的 agent_id、approver 去首尾空白后的字数上限。 */
const ACTOR_TEXT_MAX = 64;
const V11_NODE_TYPES: ReadonlySet<string> = new Set([
  "prompt",
  "role_step",
  "human_confirm",
  "condition",
  "artifact_out",
]);
const HUMAN_CONFIRM_TIMEOUTS: ReadonlySet<string> = new Set(["wait", "fail", "return"]);
/** 出边的固定次序：默认边 0，true 1，false 2，return 3。 */
const EDGE_BRANCH_RANK: Record<WorkflowEdgeBranch, number> = { true: 1, false: 2, return: 3 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function edgeRank(branch: WorkflowEdgeBranch | undefined): number {
  return branch === undefined ? 0 : EDGE_BRANCH_RANK[branch];
}

function isBranch(value: unknown): value is WorkflowEdgeBranch {
  return value === "true" || value === "false" || value === "return";
}

export function validateWorkflowDefinition(input: unknown): WorkflowDefinitionValidation {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["工作流定义须为对象"] };
  }
  if (input.version === "1.1.0") {
    return validateV11Definition(input);
  }

  if (input.version !== "1.0.0") {
    errors.push("工作流定义版本不合法");
  }

  const rawNodes = input.nodes;
  if (!Array.isArray(rawNodes)) {
    return { ok: false, errors: [...errors, "工作流节点须为数组"] };
  }
  if (rawNodes.length < 1 || rawNodes.length > WORKFLOW_NODE_MAX) {
    errors.push(`工作流节点数量须为 1 至 ${WORKFLOW_NODE_MAX} 个，实际 ${rawNodes.length} 个`);
  }

  const declaredIds = new Set<string>();
  const nodesById = new Map<string, WorkflowPromptNode>();
  rawNodes.forEach((rawNode, index) => {
    if (!isRecord(rawNode)) {
      errors.push(`工作流节点[${index}]须为对象`);
      return;
    }
    const id = typeof rawNode.id === "string" ? rawNode.id : "";
    const label = id || `#${index}`;
    if (!NODE_ID_RE.test(id)) {
      errors.push(`节点 ${label} 的 id 不合法`);
    } else if (declaredIds.has(id)) {
      errors.push(`节点 id 重复：${id}`);
    } else {
      declaredIds.add(id);
    }

    if (rawNode.type !== "prompt") {
      errors.push(`节点 ${label} 的类型 ${String(rawNode.type)} 不被支持`);
    }

    let instruction: string | null = null;
    if (!isRecord(rawNode.config)) {
      errors.push(`节点 ${label} 的 config 须为对象`);
    } else if (typeof rawNode.config.instruction !== "string") {
      errors.push(`节点 ${label} 的指令须为字符串`);
    } else {
      instruction = rawNode.config.instruction.trim();
      if (instruction.length < 1 || instruction.length > WORKFLOW_INSTRUCTION_MAX) {
        errors.push(
          `节点 ${label} 的指令长度须为 1 至 ${WORKFLOW_INSTRUCTION_MAX} 字，实际 ${instruction.length} 字`,
        );
      }
    }

    let name: string | undefined;
    if (rawNode.name !== undefined) {
      if (typeof rawNode.name !== "string" || rawNode.name.length > NODE_NAME_MAX) {
        errors.push(`节点 ${label} 的名称须为不超过 ${NODE_NAME_MAX} 字的字符串`);
      } else {
        name = rawNode.name;
      }
    }

    if (id && instruction !== null && rawNode.type === "prompt") {
      const normalized: WorkflowNodeDefinition = {
        id,
        type: "prompt",
        ...(name !== undefined ? { name } : {}),
        config: { instruction },
      };
      if (!nodesById.has(id)) nodesById.set(id, normalized);
    }
  });

  const rawEdges = input.edges === undefined ? [] : input.edges;
  if (!Array.isArray(rawEdges)) {
    return { ok: false, errors: [...errors, "工作流边须为数组"] };
  }
  const edges: WorkflowEdgeDefinition[] = [];
  const seenEdges = new Set<string>();
  const outBySource = new Map<string, string>();
  const inDegree = new Map<string, number>();
  for (const id of declaredIds) inDegree.set(id, 0);

  rawEdges.forEach((rawEdge, index) => {
    if (!isRecord(rawEdge)) {
      errors.push(`工作流边[${index}]须为对象`);
      return;
    }
    const source = typeof rawEdge.source === "string" ? rawEdge.source : "";
    const target = typeof rawEdge.target === "string" ? rawEdge.target : "";
    if (rawEdge.condition !== undefined) {
      errors.push(`边 ${source} -> ${target} 不支持 condition`);
    }
    if (rawEdge.branch !== undefined) {
      errors.push(`边 ${source} -> ${target} 不支持 branch`);
    }
    if (!declaredIds.has(source) || !declaredIds.has(target)) {
      errors.push(`边 ${source} -> ${target} 指向未声明的节点`);
      return;
    }
    if (source === target) {
      errors.push(`边 ${source} -> ${target} 不允许自边`);
      return;
    }
    const key = `${source}->${target}`;
    if (seenEdges.has(key)) {
      errors.push(`边 ${source} -> ${target} 重复`);
      return;
    }
    seenEdges.add(key);
    edges.push({ source, target });
    inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
    const existingOut = outBySource.get(source);
    if (existingOut !== undefined) {
      errors.push(`节点 ${source} 有多条出边，不支持分支`);
    } else {
      outBySource.set(source, target);
    }
  });

  for (const [id, degree] of inDegree) {
    if (degree > 1) {
      errors.push(`节点 ${id} 有多条入边，不支持汇合`);
    }
  }

  const entries = [...declaredIds].filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (declaredIds.size > 0 && entries.length !== 1) {
    errors.push(`工作流须恰有一个入口节点，实际 ${entries.length} 个`);
  }

  const chainOrder: string[] = [];
  if (entries.length === 1) {
    const visited = new Set<string>();
    let cursor: string | undefined = entries[0];
    while (cursor !== undefined && !visited.has(cursor)) {
      visited.add(cursor);
      chainOrder.push(cursor);
      cursor = outBySource.get(cursor);
    }
    if (chainOrder.length !== declaredIds.size) {
      errors.push(
        `工作流不是单条完整链：沿入口只能遍历 ${chainOrder.length}/${declaredIds.size} 个节点`,
      );
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const normalizedNodes = chainOrder.map((id) => nodesById.get(id)!);
  const normalizedEdges: WorkflowEdgeDefinition[] = [];
  for (let i = 0; i + 1 < chainOrder.length; i += 1) {
    normalizedEdges.push({ source: chainOrder[i]!, target: chainOrder[i + 1]! });
  }

  return {
    ok: true,
    definition: { version: "1.0.0", nodes: normalizedNodes, edges: normalizedEdges },
  };
}

type V11Edge = { source: string; target: string; branch: WorkflowEdgeBranch | undefined };
type NodeRef = { label: string; key: string; ref: string; owner: string };

/** instruction 字段：与 v1.0 同一条规则、同一组文案。 */
function readInstruction(config: Record<string, unknown>, label: string, errors: string[]): string | null {
  if (typeof config.instruction !== "string") {
    errors.push(`节点 ${label} 的指令须为字符串`);
    return null;
  }
  const instruction = config.instruction.trim();
  if (instruction.length < 1 || instruction.length > WORKFLOW_INSTRUCTION_MAX) {
    errors.push(
      `节点 ${label} 的指令长度须为 1 至 ${WORKFLOW_INSTRUCTION_MAX} 字，实际 ${instruction.length} 字`,
    );
    return null;
  }
  return instruction;
}

/** 必填文本字段：去首尾空白后长度须为 1 至 max；通过返回去空白后的文本，否则返回 null。 */
function readRequiredText(
  config: Record<string, unknown>,
  key: string,
  label: string,
  max: number,
  errors: string[],
): string | null {
  const raw = config[key];
  if (typeof raw !== "string") {
    errors.push(`节点 ${label} 的 ${key} 须为字符串`);
    return null;
  }
  const text = raw.trim();
  if (text.length < 1 || text.length > max) {
    errors.push(`节点 ${label} 的 ${key} 长度须为 1 至 ${max} 字，实际 ${text.length} 字`);
    return null;
  }
  return text;
}

/** 可选文本字段：缺省返回 undefined 且不报错；给了就调用 readRequiredText。 */
function readOptionalText(
  config: Record<string, unknown>,
  key: string,
  label: string,
  max: number,
  errors: string[],
): string | undefined {
  if (config[key] === undefined) return undefined;
  return readRequiredText(config, key, label, max, errors) ?? undefined;
}

/** 引用其它节点的字段：只查 id 形状（NODE_ID_RE），存在性由 validateV11Definition 统一核对。 */
function readNodeRef(config: Record<string, unknown>, key: string, label: string, errors: string[]): string | null {
  const ref = config[key];
  if (typeof ref !== "string" || !NODE_ID_RE.test(ref)) {
    errors.push(`节点 ${label} 的 ${key} 须为合法的节点 id`);
    return null;
  }
  return ref;
}

function isSafePathTemplate(value: string): boolean {
  if (value.startsWith("/") || value.includes("\\")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function validateV11Definition(input: Record<string, unknown>): WorkflowDefinitionValidation {
  const errors: string[] = [];
  const rawNodes = input.nodes;
  if (!Array.isArray(rawNodes)) {
    return { ok: false, errors: ["工作流节点须为数组"] };
  }
  if (rawNodes.length < 1 || rawNodes.length > WORKFLOW_NODE_MAX) {
    errors.push(`工作流节点数量须为 1 至 ${WORKFLOW_NODE_MAX} 个，实际 ${rawNodes.length} 个`);
  }

  const declaredIds = new Set<string>();
  const nodesById = new Map<string, WorkflowNodeDefinition>();
  const nodeRefs: NodeRef[] = [];

  rawNodes.forEach((rawNode, index) => {
    if (!isRecord(rawNode)) {
      errors.push(`工作流节点[${index}]须为对象`);
      return;
    }
    const id = typeof rawNode.id === "string" ? rawNode.id : "";
    const label = id || `#${index}`;
    let idAccepted = false;
    if (!NODE_ID_RE.test(id)) {
      errors.push(`节点 ${label} 的 id 不合法`);
    } else if (declaredIds.has(id)) {
      errors.push(`节点 id 重复：${id}`);
    } else {
      declaredIds.add(id);
      idAccepted = true;
    }

    const type = rawNode.type;
    const typeKnown = typeof type === "string" && V11_NODE_TYPES.has(type);
    if (!typeKnown) {
      errors.push(`节点 ${label} 的类型 ${String(type)} 不被支持`);
    }

    let name: string | undefined;
    if (rawNode.name !== undefined) {
      if (typeof rawNode.name !== "string" || rawNode.name.length > NODE_NAME_MAX) {
        errors.push(`节点 ${label} 的名称须为不超过 ${NODE_NAME_MAX} 字的字符串`);
      } else {
        name = rawNode.name;
      }
    }

    // config 的字段含义取决于类型，类型未知时无从校验。
    if (!typeKnown) return;
    if (!isRecord(rawNode.config)) {
      errors.push(`节点 ${label} 的 config 须为对象`);
      return;
    }
    const config = rawNode.config;
    const configStart = errors.length;
    let normalized: WorkflowNodeDefinition | undefined;
    switch (type as WorkflowNodeType) {
      case "prompt": {
        const instruction = readInstruction(config, label, errors);
        if (instruction !== null) {
          normalized = {
            id,
            type: "prompt",
            ...(name !== undefined ? { name } : {}),
            config: { instruction },
          };
        }
        break;
      }
      case "role_step": {
        const agentId = readRequiredText(config, "agent_id", label, ACTOR_TEXT_MAX, errors);
        const instruction = readInstruction(config, label, errors);
        const rawInputRefs = config.input_refs;
        let inputRefs: string[] | undefined;
        if (rawInputRefs !== undefined) {
          if (!Array.isArray(rawInputRefs)) {
            errors.push(`节点 ${label} 的 input_refs 须为数组`);
          } else {
            const refs: string[] = [];
            const seenRefs = new Set<string>();
            rawInputRefs.forEach((ref, i) => {
              if (typeof ref !== "string" || !NODE_ID_RE.test(ref)) {
                errors.push(`节点 ${label} 的 input_refs[${i}] 须为合法的节点 id`);
                return;
              }
              if (seenRefs.has(ref)) {
                errors.push(`节点 ${label} 的 input_refs 重复引用：${ref}`);
                return;
              }
              seenRefs.add(ref);
              refs.push(ref);
              nodeRefs.push({ label, key: "input_refs", ref, owner: id });
            });
            inputRefs = refs;
          }
        }
        const outputContract = readOptionalText(
          config,
          "output_contract",
          label,
          WORKFLOW_CONFIG_TEXT_MAX,
          errors,
        );
        if (agentId !== null && instruction !== null) {
          normalized = {
            id,
            type: "role_step",
            ...(name !== undefined ? { name } : {}),
            config: {
              agent_id: agentId,
              instruction,
              ...(inputRefs !== undefined ? { input_refs: inputRefs } : {}),
              ...(outputContract !== undefined ? { output_contract: outputContract } : {}),
            },
          };
        }
        break;
      }
      case "human_confirm": {
        const approver = readRequiredText(config, "approver", label, ACTOR_TEXT_MAX, errors);
        const summary = readOptionalText(config, "summary", label, WORKFLOW_CONFIG_TEXT_MAX, errors);
        let allowReturn = true;
        if (config.allow_return !== undefined) {
          if (typeof config.allow_return !== "boolean") {
            errors.push(`节点 ${label} 的 allow_return 须为布尔值`);
          } else {
            allowReturn = config.allow_return;
          }
        }
        let onTimeout: WorkflowHumanConfirmTimeout = "wait";
        const rawOnTimeout = config.on_timeout;
        if (rawOnTimeout !== undefined) {
          if (typeof rawOnTimeout !== "string" || !HUMAN_CONFIRM_TIMEOUTS.has(rawOnTimeout)) {
            errors.push(`节点 ${label} 的 on_timeout 取值 ${String(rawOnTimeout)} 不被支持`);
          } else {
            onTimeout = rawOnTimeout as WorkflowHumanConfirmTimeout;
          }
        }
        // 两者互相矛盾：有退回边违反 allow_return=false，没有退回边违反 on_timeout=return。
        // 在出边检查之前报出来，后面不再叠加出边错误。
        if (!allowReturn && onTimeout === "return") {
          errors.push(`节点 ${label} 的 allow_return=false 与 on_timeout=return 不能同时配置`);
        }
        if (approver !== null) {
          normalized = {
            id,
            type: "human_confirm",
            ...(name !== undefined ? { name } : {}),
            config: {
              approver,
              ...(summary !== undefined ? { summary } : {}),
              allow_return: allowReturn,
              on_timeout: onTimeout,
            },
          };
        }
        break;
      }
      case "condition": {
        const predicate = readRequiredText(config, "predicate", label, WORKFLOW_CONFIG_TEXT_MAX, errors);
        const trueTarget = readNodeRef(config, "true_target", label, errors);
        const falseTarget = readNodeRef(config, "false_target", label, errors);
        if (trueTarget !== null) nodeRefs.push({ label, key: "true_target", ref: trueTarget, owner: id });
        if (falseTarget !== null) nodeRefs.push({ label, key: "false_target", ref: falseTarget, owner: id });
        if (predicate !== null && trueTarget !== null && falseTarget !== null) {
          normalized = {
            id,
            type: "condition",
            ...(name !== undefined ? { name } : {}),
            config: { predicate, true_target: trueTarget, false_target: falseTarget },
          };
        }
        break;
      }
      case "artifact_out": {
        const titleTemplate = readRequiredText(
          config,
          "title_template",
          label,
          WORKFLOW_CONFIG_TEXT_MAX,
          errors,
        );
        const pathTemplate = readRequiredText(config, "path_template", label, WORKFLOW_CONFIG_TEXT_MAX, errors);
        if (pathTemplate !== null && !isSafePathTemplate(pathTemplate)) {
          errors.push(
            `节点 ${label} 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠`,
          );
        }
        const sourceNode = readNodeRef(config, "source_node", label, errors);
        if (sourceNode !== null) nodeRefs.push({ label, key: "source_node", ref: sourceNode, owner: id });
        if (titleTemplate !== null && pathTemplate !== null && sourceNode !== null) {
          normalized = {
            id,
            type: "artifact_out",
            ...(name !== undefined ? { name } : {}),
            config: { title_template: titleTemplate, path_template: pathTemplate, source_node: sourceNode },
          };
        }
        break;
      }
    }

    if (normalized !== undefined && idAccepted && errors.length === configStart) {
      nodesById.set(id, normalized);
    }
  });

  for (const nodeRef of nodeRefs) {
    if (!declaredIds.has(nodeRef.ref)) {
      errors.push(`节点 ${nodeRef.label} 的 ${nodeRef.key} 引用了未声明的节点：${nodeRef.ref}`);
    } else if (nodeRef.ref === nodeRef.owner) {
      errors.push(`节点 ${nodeRef.label} 的 ${nodeRef.key} 不得引用节点自身：${nodeRef.ref}`);
    }
  }

  const rawEdges = input.edges === undefined ? [] : input.edges;
  if (!Array.isArray(rawEdges)) {
    return { ok: false, errors: [...errors, "工作流边须为数组"] };
  }
  const seenEdges = new Set<string>();
  // 每个起点的出边按 edgeRank 升序，遍历与规范化都用这个次序。
  const outBySource = new Map<string, V11Edge[]>();
  rawEdges.forEach((rawEdge, index) => {
    if (!isRecord(rawEdge)) {
      errors.push(`工作流边[${index}]须为对象`);
      return;
    }
    const source = typeof rawEdge.source === "string" ? rawEdge.source : "";
    const target = typeof rawEdge.target === "string" ? rawEdge.target : "";
    if (rawEdge.condition !== undefined) {
      errors.push(`边 ${source} -> ${target} 不支持 condition`);
    }
    let branch: WorkflowEdgeBranch | undefined;
    if (rawEdge.branch !== undefined) {
      if (isBranch(rawEdge.branch)) {
        branch = rawEdge.branch;
      } else {
        errors.push(`边 ${source} -> ${target} 的 branch 取值 ${String(rawEdge.branch)} 不被支持`);
      }
    }
    if (!declaredIds.has(source) || !declaredIds.has(target)) {
      errors.push(`边 ${source} -> ${target} 指向未声明的节点`);
      return;
    }
    if (source === target) {
      errors.push(`边 ${source} -> ${target} 不允许自边`);
      return;
    }
    const key = `${source}->${target}#${branch ?? ""}`;
    if (seenEdges.has(key)) {
      errors.push(`边 ${source} -> ${target} 重复`);
      return;
    }
    seenEdges.add(key);
    const outEdges = outBySource.get(source);
    if (outEdges === undefined) outBySource.set(source, [{ source, target, branch }]);
    else outEdges.push({ source, target, branch });
  });
  for (const outEdges of outBySource.values()) {
    outEdges.sort((left, right) => edgeRank(left.branch) - edgeRank(right.branch));
  }

  // 对全部节点执行，没有出边时按空出边列表检查；config 有错误的节点不登记在 nodesById 里，
  // 那里已经报过，这里不再叠加出边错误。
  for (const [source, node] of nodesById) {
    const outEdges = outBySource.get(source) ?? [];
    if (node.type === "prompt" || node.type === "role_step" || node.type === "artifact_out") {
      for (const outEdge of outEdges) {
        if (outEdge.branch !== undefined) {
          errors.push(`边 ${source} -> ${outEdge.target} 不允许带 branch`);
        }
      }
      if (outEdges.length > 1) {
        errors.push(`节点 ${source} 最多只能有一条出边，实际 ${outEdges.length} 条`);
      }
    } else if (node.type === "condition") {
      const trueEdges = outEdges.filter((outEdge) => outEdge.branch === "true");
      const falseEdges = outEdges.filter((outEdge) => outEdge.branch === "false");
      for (const outEdge of outEdges) {
        if (outEdge.branch !== "true" && outEdge.branch !== "false") {
          errors.push(`边 ${source} -> ${outEdge.target} 的 branch 须为 true 或 false`);
        }
      }
      if (trueEdges.length !== 1 || falseEdges.length !== 1) {
        errors.push(
          `节点 ${source} 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true ${trueEdges.length} 条、false ${falseEdges.length} 条`,
        );
      }
      const trueEdge = trueEdges[0];
      if (trueEdges.length === 1 && trueEdge !== undefined && trueEdge.target !== node.config.true_target) {
        errors.push(
          `节点 ${source} 的 branch 为 true 的出边指向 ${trueEdge.target}，与 true_target ${node.config.true_target} 不一致`,
        );
      }
      const falseEdge = falseEdges[0];
      if (falseEdges.length === 1 && falseEdge !== undefined && falseEdge.target !== node.config.false_target) {
        errors.push(
          `节点 ${source} 的 branch 为 false 的出边指向 ${falseEdge.target}，与 false_target ${node.config.false_target} 不一致`,
        );
      }
    } else {
      let defaultCount = 0;
      let returnCount = 0;
      for (const outEdge of outEdges) {
        if (outEdge.branch === undefined) defaultCount += 1;
        else if (outEdge.branch === "return") returnCount += 1;
        else errors.push(`边 ${source} -> ${outEdge.target} 的 branch 须为 return`);
      }
      if (defaultCount > 1) {
        errors.push(`节点 ${source} 最多只能有一条默认出边，实际 ${defaultCount} 条`);
      }
      if (returnCount > 1) {
        errors.push(`节点 ${source} 最多只能有一条退回边，实际 ${returnCount} 条`);
      }
      if (!node.config.allow_return && returnCount > 0) {
        errors.push(`节点 ${source} 配置了 allow_return=false，不允许退回边`);
      }
      if (node.config.on_timeout === "return" && returnCount === 0) {
        errors.push(`节点 ${source} 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边`);
      }
    }
  }

  const forwardInDegree = new Map<string, number>();
  for (const id of declaredIds) forwardInDegree.set(id, 0);
  for (const outEdges of outBySource.values()) {
    for (const outEdge of outEdges) {
      if (outEdge.branch === undefined || outEdge.branch === "true") {
        forwardInDegree.set(outEdge.target, (forwardInDegree.get(outEdge.target) ?? 0) + 1);
      }
    }
  }

  // 沿任意边（含 false 与 return 边）能到达的全部节点，含起点自身。
  const reachableFrom = (start: string): Set<string> => {
    const reachable = new Set<string>([start]);
    const pending = [start];
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const outEdge of outBySource.get(current) ?? []) {
        if (!reachable.has(outEdge.target)) {
          reachable.add(outEdge.target);
          pending.push(outEdge.target);
        }
      }
    }
    return reachable;
  };

  // 判定边可以指回更早的节点，只按前进入度会多出入口候选；真正的入口须能到达全部候选。
  const entryCandidates = [...declaredIds].filter((id) => forwardInDegree.get(id) === 0);
  const entries = entryCandidates.filter((id) => {
    const reachable = reachableFrom(id);
    return entryCandidates.every((candidate) => reachable.has(candidate));
  });
  if (declaredIds.size > 0 && entries.length !== 1) {
    errors.push(`工作流须恰有一个入口节点，实际 ${entryCandidates.length} 个`);
  }

  const entry = entries.length === 1 ? entries[0] : undefined;
  if (entry !== undefined) {
    const state = new Map<string, number>();
    for (const id of declaredIds) state.set(id, 0);
    // 入口先遍历；只能经 false 或 return 边到达的区域里也可能有纯前进边环路，
    // 所以再对每个遍历状态仍为未访问的节点各做一遍同样的遍历。
    for (const start of [entry, ...declaredIds]) {
      if (state.get(start) !== 0) continue;
      const path: string[] = [];
      const frames: Array<{ id: string; leaving: boolean }> = [{ id: start, leaving: false }];
      while (frames.length > 0) {
        const frame = frames.pop()!;
        if (frame.leaving) {
          state.set(frame.id, 2);
          path.pop();
          continue;
        }
        if (state.get(frame.id) !== 0) continue;
        state.set(frame.id, 1);
        path.push(frame.id);
        frames.push({ id: frame.id, leaving: true });
        const forwardTargets = (outBySource.get(frame.id) ?? [])
          .filter((outEdge) => outEdge.branch === undefined || outEdge.branch === "true")
          .map((outEdge) => outEdge.target);
        for (let i = forwardTargets.length - 1; i >= 0; i -= 1) {
          const target = forwardTargets[i]!;
          if (state.get(target) === 1) {
            errors.push(
              `工作流存在只由默认边或 branch 为 true 的边闭合的环路：${[
                ...path.slice(path.indexOf(target)),
                target,
              ].join(" -> ")}`,
            );
          } else if (state.get(target) === 0) {
            frames.push({ id: target, leaving: false });
          }
        }
      }
    }

    const unreachable = [...declaredIds].filter((id) => !reachableFrom(entry).has(id));
    if (unreachable.length > 0) {
      errors.push(`工作流有 ${unreachable.length} 个节点从入口不可达：${unreachable.join("、")}`);
    }

    if (errors.length === 0) {
      // 先序深度优先：从入口出发，出边按 edgeRank 升序依次访问。
      const order: string[] = [];
      const visited = new Set<string>();
      const pending = [entry];
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        order.push(current);
        const targets = (outBySource.get(current) ?? []).map((outEdge) => outEdge.target);
        for (let i = targets.length - 1; i >= 0; i -= 1) pending.push(targets[i]!);
      }
      const normalizedEdges: WorkflowEdgeDefinition[] = [];
      for (const id of order) {
        for (const outEdge of outBySource.get(id) ?? []) {
          normalizedEdges.push(
            outEdge.branch === undefined
              ? { source: outEdge.source, target: outEdge.target }
              : { source: outEdge.source, target: outEdge.target, branch: outEdge.branch },
          );
        }
      }
      return {
        ok: true,
        definition: { version: "1.1.0", nodes: order.map((id) => nodesById.get(id)!), edges: normalizedEdges },
      };
    }
  }

  return { ok: false, errors };
}
