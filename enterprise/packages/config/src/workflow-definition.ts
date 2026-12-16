/**
 * 工作流定义的纯函数校验与规范化（ED-112）。
 *
 * 定义是结构化 JSON 而非代码包：节点只允许 `prompt` 一种，整图必须是单条
 * 完整链（每节点入度/出度不超过 1、恰有一个入口、沿链走完所有节点）。
 * 分支、条件边、工具节点、`${}` 之外的模板语义一律不接受——校验层直接
 * 拒绝，不留部分执行或静默丢弃字段的口子。指令文本按原文注入，不做
 * 变量替换，所以 `${...}` 只是普通字符。
 *
 * 本函数不抛错：失败以 errors 数组返回，由存储层决定如何报错；成功返回
 * 规范化拷贝（节点按链序、边按链升序、指令去首尾空白），存储与执行都
 * 只消费规范化结果。
 */

export type WorkflowNodeType = "prompt";

export type WorkflowNodeDefinition = {
  id: string;
  type: WorkflowNodeType;
  name?: string;
  config: { instruction: string };
};

export type WorkflowEdgeDefinition = { source: string; target: string };

export type WorkflowDefinition = {
  version: "1.0.0";
  nodes: WorkflowNodeDefinition[];
  edges: WorkflowEdgeDefinition[];
};

export type WorkflowDefinitionValidation =
  | { ok: true; definition: WorkflowDefinition }
  | { ok: false; errors: string[] };

export const WORKFLOW_NODE_MAX = 20;
export const WORKFLOW_INSTRUCTION_MAX = 4000;

const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const NODE_NAME_MAX = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateWorkflowDefinition(input: unknown): WorkflowDefinitionValidation {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["工作流定义须为对象"] };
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
  const nodesById = new Map<string, WorkflowNodeDefinition>();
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
