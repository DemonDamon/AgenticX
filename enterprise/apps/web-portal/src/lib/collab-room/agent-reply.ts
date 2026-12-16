import { ulid } from "ulid";
import type { AuthContext } from "@agenticx/auth";
import type { EnterpriseAgent } from "@agenticx/iam-core";
import { resolveGatewayMcpBase } from "../gateway-mcp-client";
import { withEnterpriseSkillContext } from "../enterprise-skill-prompt";
import { knowledgeSearchUrl } from "./agent-knowledge";
import { runCloudAgentLoop } from "./agent-executor";
import { enqueueAgentTask, hasOnlineWorker } from "../worker-tasks";
import type { TaskInput } from "../worker-tasks/types";
import type { CollabRoomContext, CollabRoomMessage, CollabRoomStore, CollabSenderType } from "./types";
import { requestMetaReply } from "./meta-reply";
import { log } from "../observability/logger";
import { isManagedEligible, runManagedAgentReply } from "./ma-agent-reply";
import type { WorkflowLoadResult } from "./agent-workflows";
import {
  resolveMaDesktopRoutingConfig,
  resolveMaRuntimeConfig,
  type MaDesktopRoutingConfig,
  type MaRuntimeConfig,
} from "./ma-runtime-client";
import { isManagedDesktopEligible, runManagedDesktopReply } from "./ma-desktop-reply";

export type AgentReplyDeps = {
  listMessages: CollabRoomStore["listMessages"];
  appendMessage: CollabRoomStore["appendMessage"];
  requestReply: typeof requestMetaReply;
  getAccessToken: () => Promise<string | null>;
  gatewayUrl: string;
  fetchImpl?: typeof fetch;
  loadMcpServers?: (
    tenantId: string,
    capabilityIds: readonly string[],
  ) => Promise<Array<{ id: string; name: string }>>;
  loadSkillBlock?: (tenantId: string, capabilityIds: readonly string[]) => Promise<string | null>;
  loadWorkflow?: (tenantId: string, capabilityIds: readonly string[]) => Promise<WorkflowLoadResult>;
  enqueueAgentTask?: (input: {
    tenantId: string;
    agentId: string;
    roomId: string;
    triggerMessageId: string;
    requestedBy: string;
    input: TaskInput;
  }) => Promise<unknown>;
  hasOnlineWorker?: (tenantId: string, agentId: string, withinSeconds?: number) => Promise<boolean>;
  /** null 表示托管运行时关闭；undefined 时由 resolveAgentReplyDeps 从环境变量解析。 */
  maRuntime?: MaRuntimeConfig | null;
  listAvailableModels?: (session: AuthContext) => Promise<string[]>;
  /** null 表示桌面切换关闭；undefined 时由 resolveAgentReplyDeps 从环境变量解析。 */
  maDesktop?: MaDesktopRoutingConfig | null;
};

const CONTENT_LIMIT = 4000;

function clipContent(content: string): string {
  if (content.length <= CONTENT_LIMIT) return content;
  return `${content.slice(0, CONTENT_LIMIT)}…`;
}

function modelDenied(name: string): string {
  return `智能体「${name}」使用的模型对你不可用，请联系管理员`;
}

function unavailable(name: string): string {
  return `智能体「${name}」暂时不可用，请稍后再试`;
}

function workflowUnavailable(name: string): string {
  return `智能体「${name}」绑定的工作流不可用，请联系管理员`;
}

const DESKTOP_QUEUE_NOTICE = "当前没有在线的桌面执行端，任务已排队";

function gatewayStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const matched = /^gateway status (\d+)$/.exec(error.message);
  const raw = matched?.[1];
  if (!raw) return null;
  const status = Number(raw);
  return Number.isInteger(status) ? status : null;
}

function buildCloudAgentPrompt(
  agent: EnterpriseAgent,
  history: CollabRoomMessage[],
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const roomNote = `你是协作房间里的智能体「${agent.displayName}」，房间里有多个成员，回复简洁并指明回应对象`;
  const systemText = agent.systemPrompt.trim() ? `${agent.systemPrompt.trim()}\n${roomNote}` : roomNote;
  const ordered = history.slice().sort((left, right) => left.seq - right.seq).slice(-30);
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemText },
  ];
  for (const item of ordered) {
    if (item.sender_type === "agent" && item.sender_id === agent.id) {
      messages.push({ role: "assistant", content: clipContent(item.content) });
      continue;
    }
    const name = item.sender_name?.trim() || item.sender_id;
    messages.push({ role: "user", content: `${name}：${clipContent(item.content)}` });
  }
  return messages;
}

function buildDesktopTaskInput(
  agent: EnterpriseAgent,
  history: CollabRoomMessage[],
  trigger: CollabRoomMessage,
): TaskInput {
  const ordered = history.slice().sort((left, right) => left.seq - right.seq).slice(-30);
  const messages: TaskInput["messages"] = [];
  for (const item of ordered) {
    if (item.sender_type === "agent" && item.sender_id === agent.id) {
      messages.push({
        role: "assistant",
        name: item.sender_name?.trim() || agent.displayName,
        content: clipContent(item.content),
      });
      continue;
    }
    messages.push({
      role: "user",
      name: item.sender_name?.trim() || item.sender_id,
      content: clipContent(item.content),
    });
  }
  return { messages, instruction: trigger.content };
}

async function enqueueDesktopWorkerTask(
  ctx: CollabRoomContext,
  roomId: string,
  session: AuthContext,
  agent: EnterpriseAgent,
  triggerMessage: CollabRoomMessage,
  deps: AgentReplyDeps,
): Promise<void> {
  if (hasWorkflowCapability(agent.capabilityIds)) {
    await appendSystemNotice(ctx, roomId, workflowUnavailable(agent.displayName), deps.appendMessage);
    return;
  }
  const history = await deps.listMessages(ctx, roomId, { limit: 30 });
  if (deps.maRuntime && deps.maDesktop && isManagedDesktopEligible(agent)) {
    const outcome = await runManagedDesktopReply({
      ctx,
      roomId,
      session,
      agent,
      trigger: triggerMessage,
      history,
      deps: {
        config: deps.maRuntime,
        desktop: deps.maDesktop,
        fetchImpl: deps.fetchImpl ?? fetch,
        appendMessage: deps.appendMessage,
      },
    });
    if (outcome.kind === "handled") return;
    log("warn", { event: "room.agent_reply.ma_desktop_fallback", room_id: roomId, agent_id: agent.id, reason: outcome.reason });
  }
  const queued = deps.enqueueAgentTask ?? enqueueAgentTask;
  const online = deps.hasOnlineWorker ?? hasOnlineWorker;
  await queued({
    tenantId: ctx.tenantId,
    agentId: agent.id,
    roomId,
    triggerMessageId: triggerMessage.id,
    requestedBy: session.userId,
    input: buildDesktopTaskInput(agent, history, triggerMessage),
  });
  if (!(await online(ctx.tenantId, agent.id))) {
    await appendSystemNotice(ctx, roomId, DESKTOP_QUEUE_NOTICE, deps.appendMessage);
  }
}

async function appendSystemNotice(
  ctx: CollabRoomContext,
  roomId: string,
  content: string,
  append: AgentReplyDeps["appendMessage"],
): Promise<void> {
  await append(ctx, roomId, {
    senderType: "system" as CollabSenderType,
    senderId: "system",
    senderName: "系统",
    content,
  });
}

async function resolveAgentReplyDeps(overrides?: Partial<AgentReplyDeps>): Promise<AgentReplyDeps> {
  const needsStore = !overrides?.listMessages || !overrides?.appendMessage;
  const needsToken = overrides?.getAccessToken == null;
  // index 会拉起数据库适配器；测试注入了存储依赖时不加载，避免环和真实连接。
  const store = needsStore ? await import("./index") : null;
  const sessionMod = needsToken ? await import("../session") : null;
  const maRuntime = overrides?.maRuntime !== undefined ? overrides.maRuntime : resolveMaRuntimeConfig();
  return {
    listMessages: overrides?.listMessages ?? store!.listMessages,
    appendMessage: overrides?.appendMessage ?? store!.appendMessage,
    requestReply: overrides?.requestReply ?? requestMetaReply,
    getAccessToken:
      overrides?.getAccessToken ??
      (async () => {
        const auth = await sessionMod!.getSessionAuthFromCookies();
        return auth?.accessToken ?? null;
      }),
    gatewayUrl:
      overrides?.gatewayUrl ??
      process.env.GATEWAY_COMPLETIONS_URL ??
      "http://127.0.0.1:8088/v1/chat/completions",
    fetchImpl: overrides?.fetchImpl,
    loadMcpServers: overrides?.loadMcpServers,
    loadSkillBlock: overrides?.loadSkillBlock,
    loadWorkflow: overrides?.loadWorkflow,
    enqueueAgentTask: overrides?.enqueueAgentTask,
    hasOnlineWorker: overrides?.hasOnlineWorker,
    maRuntime,
    listAvailableModels: overrides?.listAvailableModels ?? defaultListAvailableModels,
    maDesktop: overrides?.maDesktop !== undefined ? overrides.maDesktop : resolveMaDesktopRoutingConfig(maRuntime),
  };
}

function hasMcpCapability(capabilityIds: readonly string[]): boolean {
  return capabilityIds.some((id) => id.trim().startsWith("mcp:"));
}

function hasSkillCapability(capabilityIds: readonly string[]): boolean {
  return capabilityIds.some((id) => id.trim().startsWith("skill:"));
}

function hasWorkflowCapability(capabilityIds: readonly string[]): boolean {
  return capabilityIds.some((id) => id.trim().startsWith("workflow:"));
}

async function defaultLoadMcpServers(
  tenantId: string,
  capabilityIds: readonly string[],
): Promise<Array<{ id: string; name: string }>> {
  const { loadActiveMcpServers } = await import("./agent-mcp-servers");
  return loadActiveMcpServers(tenantId, capabilityIds);
}

async function defaultLoadSkillBlock(
  tenantId: string,
  capabilityIds: readonly string[],
): Promise<string | null> {
  const { loadAgentSkillBlock } = await import("./agent-skills");
  return loadAgentSkillBlock(tenantId, capabilityIds);
}

async function defaultLoadWorkflow(
  tenantId: string,
  capabilityIds: readonly string[],
): Promise<WorkflowLoadResult> {
  const { loadAgentWorkflow } = await import("./agent-workflows");
  return loadAgentWorkflow(tenantId, capabilityIds);
}

async function defaultListAvailableModels(session: AuthContext): Promise<string[]> {
  // 延迟加载：该模块会读运行时配置表；测试注入 listAvailableModels 时不触达数据库（同 defaultLoadMcpServers）。
  const { listAvailableModelsForUser } = await import("../admin-providers-reader");
  const options = await listAvailableModelsForUser(session.userId, session.email, session.deptId ?? null);
  return options.map((option) => option.id);
}

async function triggerCloudAgentReply(
  ctx: CollabRoomContext,
  roomId: string,
  session: AuthContext,
  agent: EnterpriseAgent,
  triggerMessage: CollabRoomMessage,
  deps: AgentReplyDeps,
): Promise<void> {
  const history = await deps.listMessages(ctx, roomId, { limit: 30 });
  if (deps.maRuntime && isManagedEligible(agent)) {
    const outcome = await runManagedAgentReply({
      ctx,
      roomId,
      session,
      agent,
      trigger: triggerMessage,
      history,
      deps: {
        config: deps.maRuntime,
        fetchImpl: deps.fetchImpl ?? fetch,
        appendMessage: deps.appendMessage,
        listAvailableModels: deps.listAvailableModels ?? defaultListAvailableModels,
      },
    });
    if (outcome.kind === "handled") return;
    log("warn", { event: "room.agent_reply.ma_fallback", room_id: roomId, agent_id: agent.id, reason: outcome.reason });
  }
  const accessToken = await deps.getAccessToken();
  if (!accessToken) {
    await appendSystemNotice(ctx, roomId, unavailable(agent.displayName), deps.appendMessage);
    return;
  }
  const [providerId, ...rest] = agent.model.split("/");
  const modelName = rest.join("/") || agent.model;
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${accessToken}`,
    "x-tenant-id": session.tenantId,
    "x-user-id": session.userId,
    "x-dept-id": session.deptId ?? "",
    "x-user-email": session.email,
    "x-session-id": session.sessionId,
    "x-agenticx-trace-id": ulid().toLowerCase(),
    "x-agenticx-trace-step": "1",
    "x-agenticx-trace-stage": "room.agent",
    "x-agenticx-agent-id": agent.id,
    ...(providerId ? { "x-agenticx-provider": providerId } : {}),
  };
  try {
    const workflowLoad: WorkflowLoadResult = hasWorkflowCapability(agent.capabilityIds)
      ? await (deps.loadWorkflow ?? defaultLoadWorkflow)(session.tenantId, agent.capabilityIds)
      : { state: "none" };
    if (workflowLoad.state === "unavailable") {
      await appendSystemNotice(ctx, roomId, workflowUnavailable(agent.displayName), deps.appendMessage);
      return;
    }
    const mcpServers = hasMcpCapability(agent.capabilityIds)
      ? await (deps.loadMcpServers ?? defaultLoadMcpServers)(session.tenantId, agent.capabilityIds)
      : [];
    const kbUrl = knowledgeSearchUrl(agent);
    const skillBlock = hasSkillCapability(agent.capabilityIds)
      ? await (deps.loadSkillBlock ?? defaultLoadSkillBlock)(session.tenantId, agent.capabilityIds)
      : null;
    const prompts = withEnterpriseSkillContext(buildCloudAgentPrompt(agent, history), skillBlock);
    if (mcpServers.length === 0 && !kbUrl && !skillBlock && workflowLoad.state === "none") {
      const reply = await deps.requestReply(prompts, {
        gatewayUrl: deps.gatewayUrl,
        model: modelName,
        fetchImpl: deps.fetchImpl,
        headers,
      });
      await deps.appendMessage(ctx, roomId, {
        senderType: "agent",
        senderId: agent.id,
        senderName: agent.displayName,
        content: reply,
        model: agent.model,
        metadata: {
          agent_slug: agent.slug,
          runtime: "cloud",
          reply_to: triggerMessage.id,
        },
      });
      return;
    }
    if (workflowLoad.state === "ready") {
      const workflow = workflowLoad.workflow;
      const { buildWorkflowStepMessages } = await import("./agent-workflows");
      const workflowSteps: Array<{ nodeId: string; name: string }> = [];
      const toolSteps: Awaited<ReturnType<typeof runCloudAgentLoop>>["steps"] = [];
      let priorNodeId: string | null = null;
      let priorOutput: string | null = null;
      let finalContent = "";
      for (let index = 0; index < workflow.definition.nodes.length; index += 1) {
        const node = workflow.definition.nodes[index]!;
        const stepMessages = buildWorkflowStepMessages(prompts, workflow, index, priorNodeId, priorOutput);
        const stepLoop = await runCloudAgentLoop({
          agent,
          messages: stepMessages,
          modelHeaders: headers,
          model: modelName,
          mcpServers,
          deps: {
            fetchImpl: deps.fetchImpl,
            gatewayCompletionsUrl: deps.gatewayUrl,
            gatewayMcpBase: resolveGatewayMcpBase(deps.gatewayUrl, process.env.GATEWAY_INTERNAL_BASE_URL),
            requestReply: deps.requestReply,
          },
        });
        finalContent = stepLoop.content;
        priorOutput = stepLoop.content;
        priorNodeId = node.id;
        workflowSteps.push({ nodeId: node.id, name: node.name || node.id });
        toolSteps.push(...stepLoop.steps);
      }
      await deps.appendMessage(ctx, roomId, {
        senderType: "agent",
        senderId: agent.id,
        senderName: agent.displayName,
        content: finalContent,
        model: agent.model,
        metadata: {
          agent_slug: agent.slug,
          runtime: "cloud",
          reply_to: triggerMessage.id,
          ...(toolSteps.length > 0 ? { tool_steps: toolSteps } : {}),
          workflow: { id: workflow.id, slug: workflow.slug, steps: workflowSteps },
        },
      });
      return;
    }
    const loop = await runCloudAgentLoop({
      agent,
      messages: prompts,
      modelHeaders: headers,
      model: modelName,
      mcpServers,
      deps: {
        fetchImpl: deps.fetchImpl,
        gatewayCompletionsUrl: deps.gatewayUrl,
        gatewayMcpBase: resolveGatewayMcpBase(deps.gatewayUrl, process.env.GATEWAY_INTERNAL_BASE_URL),
        requestReply: deps.requestReply,
      },
    });
    await deps.appendMessage(ctx, roomId, {
      senderType: "agent",
      senderId: agent.id,
      senderName: agent.displayName,
      content: loop.content,
      model: agent.model,
      metadata: {
        agent_slug: agent.slug,
        runtime: "cloud",
        reply_to: triggerMessage.id,
        ...(loop.steps.length > 0 ? { tool_steps: loop.steps } : {}),
      },
    });
  } catch (error) {
    const status = gatewayStatus(error);
    const content = status === 401 || status === 403 ? modelDenied(agent.displayName) : unavailable(agent.displayName);
    await appendSystemNotice(ctx, roomId, content, deps.appendMessage);
  }
}

export async function dispatchAgentMention(
  ctx: CollabRoomContext,
  roomId: string,
  session: AuthContext,
  agent: EnterpriseAgent,
  triggerMessage: CollabRoomMessage,
  overrides?: Partial<AgentReplyDeps>,
): Promise<void> {
  const deps = await resolveAgentReplyDeps(overrides);
  switch (agent.runtime) {
    case "cloud":
      await triggerCloudAgentReply(ctx, roomId, session, agent, triggerMessage, deps);
      return;
    case "desktop_worker":
      await enqueueDesktopWorkerTask(ctx, roomId, session, agent, triggerMessage, deps);
      return;
    default: {
      const _never: never = agent.runtime;
      throw new Error(`unsupported agent runtime: ${String(_never)}`);
    }
  }
}
