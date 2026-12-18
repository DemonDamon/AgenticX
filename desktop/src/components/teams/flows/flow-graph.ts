import type { GraphEdgeSnapshot, GraphNodeSnapshot, GraphNodeStatus, PaneGraphState } from "../../graph/graph-types";
import { flowEdgeKey } from "./flow-editor";
import type { FlowDefinition, FlowNode, FlowRun } from "./flow-types";

/** 4.1 第（8）条。 */
export function flowNodeStatus(run: FlowRun | null, nodeId: string): GraphNodeStatus {
  if (!run) return "pending";
  if (run.status === "waiting_human" && run.current_node_id === nodeId) return "blocked";
  switch (run.node_runs[nodeId]?.status) {
    case "running":
      return "running";
    case "succeeded":
      return "done";
    case "rejected":
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "pending";
  }
}

/** 画布卡片标题：「节点名称或 id · 节点类型」，例如「起草 · role_step」。 */
export function flowNodeLabel(node: FlowNode): string {
  return `${node.name?.trim() || node.id} · ${node.type}`;
}

export function toPaneGraphState(args: {
  definition: FlowDefinition;
  run: FlowRun | null;
  selectedNodeId: string | null;
}): PaneGraphState {
  const nodeTypes = new Map(args.definition.nodes.map((node) => [node.id, node.type] as const));
  const nodes: Record<string, GraphNodeSnapshot> = {};
  for (const node of args.definition.nodes) {
    nodes[node.id] = {
      id: node.id,
      kind: node.type,
      label: flowNodeLabel(node),
      status: flowNodeStatus(args.run, node.id),
      view_role: "task",
      meta: { name: node.name ?? "" },
    };
  }
  const edges: GraphEdgeSnapshot[] = args.definition.edges.map((edge) => ({
    id: flowEdgeKey(edge),
    kind: nodeTypes.get(edge.target) === "artifact_out" ? "artifact" : "depends",
    source: edge.source,
    target: edge.target,
    label: edge.branch ?? undefined,
    meta: {},
  }));
  return {
    runId: args.run?.run_id ?? null,
    version: 0,
    status: args.run?.status ?? "",
    nodes,
    edges,
    projection: null,
    pulseEdges: {},
    selectedNodeIds: args.selectedNodeId ? [args.selectedNodeId] : [],
    lastError: null,
    toolStepsByNode: {},
  };
}
