export type HostedPublicView = {
  id: string;
  name: string;
  status: string;
  image?: string;
  version?: string;
};

export function sanitizeHostedResponse(input: Record<string, unknown> | null | undefined): HostedPublicView {
  const row = input ?? {};
  return {
    id: typeof row.id === "string" ? row.id : "",
    name: typeof row.name === "string" ? row.name : "",
    status: typeof row.status === "string" ? row.status : "",
    image: typeof row.image === "string" ? row.image : undefined,
    version: typeof row.version === "string" ? row.version : undefined,
  };
}

export function runnerBaseUrl(): string {
  return (process.env.MCP_RUNNER_URL ?? "http://127.0.0.1:8093").replace(/\/+$/, "");
}

export function runnerInternalToken(): string {
  return (process.env.MCP_RUNNER_INTERNAL_TOKEN ?? "").trim();
}

export function hostedGatewayUrl(instanceId: string): string {
  return `${runnerBaseUrl()}/v1/instances/${instanceId}/mcp`;
}
