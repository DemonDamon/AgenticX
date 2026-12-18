import type { FlowDefinition, FlowEdge, FlowEdgeBranch, FlowNode, FlowNodeType } from "./flow-types";

export const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export const FLOW_NODE_TYPES: readonly FlowNodeType[] = [
  "prompt",
  "role_step",
  "human_confirm",
  "condition",
  "artifact_out",
];

/** 添加节点与编辑节点共用的表单状态：所有字段都是字符串或布尔值，便于受控输入。 */
export type NodeFormState = {
  id: string;
  type: FlowNodeType;
  name: string;
  instruction: string;
  agentId: string;
  inputRefs: string;
  outputContract: string;
  approver: string;
  summary: string;
  allowReturn: boolean;
  onTimeout: "wait" | "fail" | "return";
  predicate: string;
  trueTarget: string;
  falseTarget: string;
  titleTemplate: string;
  pathTemplate: string;
  sourceNode: string;
};

export function emptyNodeForm(type: FlowNodeType): NodeFormState {
  return {
    id: "",
    type,
    name: "",
    instruction: "",
    agentId: "",
    inputRefs: "",
    outputContract: "",
    approver: "local-owner",
    summary: "",
    allowReturn: true,
    onTimeout: "wait",
    predicate: "",
    trueTarget: "",
    falseTarget: "",
    titleTemplate: "",
    pathTemplate: "",
    sourceNode: "",
  };
}

export function nodeToForm(node: FlowNode): NodeFormState {
  const defaults = emptyNodeForm(node.type);
  const config = node.config ?? {};
  const text = (key: string): string => {
    const value = config[key];
    return typeof value === "string" ? value : "";
  };
  const inputRefs = Array.isArray(config.input_refs)
    ? config.input_refs.map(String).join(", ")
    : "";
  const onTimeout = config.on_timeout;
  return {
    id: node.id,
    type: node.type,
    name: node.name ?? "",
    instruction: text("instruction"),
    agentId: text("agent_id"),
    inputRefs,
    outputContract: text("output_contract"),
    approver: text("approver") || defaults.approver,
    summary: text("summary"),
    allowReturn: typeof config.allow_return === "boolean" ? config.allow_return : defaults.allowReturn,
    onTimeout:
      onTimeout === "wait" || onTimeout === "fail" || onTimeout === "return" ? onTimeout : defaults.onTimeout,
    predicate: text("predicate"),
    trueTarget: text("true_target"),
    falseTarget: text("false_target"),
    titleTemplate: text("title_template"),
    pathTemplate: text("path_template"),
    sourceNode: text("source_node"),
  };
}

/** 按节点类型生成 config，可选项为空白时不输出这个键；name 为空白时节点不带 name。 */
export function formToNode(form: NodeFormState): FlowNode {
  const node: FlowNode = { id: form.id.trim(), type: form.type, config: {} };
  const name = form.name.trim();
  if (name) node.name = name;
  const optional = (key: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) node.config[key] = trimmed;
  };
  switch (form.type) {
    case "prompt":
      node.config.instruction = form.instruction.trim();
      break;
    case "role_step": {
      node.config.agent_id = form.agentId.trim();
      node.config.instruction = form.instruction.trim();
      const inputRefs = form.inputRefs
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (inputRefs.length > 0) node.config.input_refs = inputRefs;
      optional("output_contract", form.outputContract);
      break;
    }
    case "human_confirm":
      node.config.approver = form.approver.trim();
      optional("summary", form.summary);
      node.config.allow_return = form.allowReturn;
      node.config.on_timeout = form.onTimeout;
      break;
    case "condition":
      node.config.predicate = form.predicate.trim();
      node.config.true_target = form.trueTarget.trim();
      node.config.false_target = form.falseTarget.trim();
      break;
    case "artifact_out":
      node.config.title_template = form.titleTemplate.trim();
      node.config.path_template = form.pathTemplate.trim();
      node.config.source_node = form.sourceNode.trim();
      break;
  }
  return node;
}

export function nextNodeId(definition: FlowDefinition): string {
  const taken = new Set(definition.nodes.map((node) => node.id));
  let index = 1;
  while (taken.has(`node_${index}`)) index += 1;
  return `node_${index}`;
}

export function addNode(definition: FlowDefinition, node: FlowNode): FlowDefinition {
  return { ...definition, nodes: [...definition.nodes, node] };
}

export function updateNode(definition: FlowDefinition, nodeId: string, node: FlowNode): FlowDefinition {
  return { ...definition, nodes: definition.nodes.map((item) => (item.id === nodeId ? node : item)) };
}

export function removeNode(definition: FlowDefinition, nodeId: string): FlowDefinition {
  return {
    ...definition,
    nodes: definition.nodes.filter((node) => node.id !== nodeId),
    edges: definition.edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
  };
}

export function flowEdgeKey(edge: FlowEdge): string {
  return `${edge.source}->${edge.target}${edge.branch ? `#${edge.branch}` : ""}`;
}

export type EdgeFormState = { source: string; target: string; branch: "" | FlowEdgeBranch };

export function formToEdge(form: EdgeFormState): FlowEdge {
  const edge: FlowEdge = { source: form.source, target: form.target };
  if (form.branch) edge.branch = form.branch;
  return edge;
}

export function addEdge(definition: FlowDefinition, edge: FlowEdge): FlowDefinition {
  return { ...definition, edges: [...definition.edges, edge] };
}

export function removeEdge(definition: FlowDefinition, edgeKey: string): FlowDefinition {
  return { ...definition, edges: definition.edges.filter((edge) => flowEdgeKey(edge) !== edgeKey) };
}

export type LocalError = { key: "emptyNodes" | "entryCount" | "danglingEdge"; count: number };

export function validateLocal(definition: FlowDefinition): LocalError[] {
  const errors: LocalError[] = [];
  if (definition.nodes.length === 0) return [{ key: "emptyNodes", count: 0 }];

  const nodeIds = new Set(definition.nodes.map((node) => node.id));
  const withIncoming = new Set(definition.edges.map((edge) => edge.target));
  const entryCount = definition.nodes.filter((node) => !withIncoming.has(node.id)).length;
  if (entryCount !== 1) errors.push({ key: "entryCount", count: entryCount });

  const dangling = definition.edges.filter((edge) => !nodeIds.has(edge.source) || !nodeIds.has(edge.target));
  if (dangling.length > 0) errors.push({ key: "danglingEdge", count: dangling.length });

  return errors;
}

export function definitionEquals(a: FlowDefinition, b: FlowDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
