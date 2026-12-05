export type PluginManifestView = {
  name: string;
  display_name: string;
  version: string;
  description: string;
  author: string;
  license: string;
  format: string;
};

export type PluginPreview = {
  ok: boolean;
  error?: string;
  error_code?: string;
  manifest?: PluginManifestView;
  skills?: string[];
  commands?: string[];
  bootstrap_candidate?: string | null;
  warnings?: string[];
  scan?: { overall?: string; skills?: unknown[] };
};

export type PluginInstallBody = {
  ok: boolean;
  name?: string;
  display_name?: string;
  skills_installed?: string[];
  commands_imported?: string[];
  bootstrap_candidate?: string | null;
  error?: string;
  error_code?: string;
  scan_summary?: { overall?: string };
};

export type InstalledPlugin = {
  name: string;
  display_name?: string;
  version?: string;
  source?: string;
  skills?: string[];
  commands?: string[];
  bootstrap_candidate?: string | null;
};

function headers(token: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    ...(token ? { "x-agx-desktop-token": token } : {}),
  };
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string; error?: string };
    return body.detail || body.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function safeJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function previewPlugin(apiBase: string, token: string, source: string): Promise<PluginPreview> {
  const res = await fetch(`${apiBase}/api/plugins/preview`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ source }),
  });
  const body = await safeJson<PluginPreview>(res);
  if (body) {
    if (!res.ok && !body.error) body.error = `HTTP ${res.status}`;
    return body;
  }
  return { ok: false, error: `HTTP ${res.status}`, error_code: "request_failed" };
}

export async function installPlugin(
  apiBase: string,
  token: string,
  source: string,
  flags: { acknowledgeHighRisk?: boolean; confirmNonHighRisk?: boolean } = {},
): Promise<PluginInstallBody> {
  const res = await fetch(`${apiBase}/api/plugins/install`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({
      source,
      acknowledge_high_risk: Boolean(flags.acknowledgeHighRisk),
      confirm_non_high_risk: Boolean(flags.confirmNonHighRisk),
    }),
  });
  const body = await safeJson<PluginInstallBody>(res);
  if (body) {
    if (!res.ok && !body.error) body.error = `HTTP ${res.status}`;
    return body;
  }
  return { ok: false, error: `HTTP ${res.status}`, error_code: "request_failed" };
}

export async function listPlugins(apiBase: string, token: string): Promise<InstalledPlugin[]> {
  const res = await fetch(`${apiBase}/api/plugins`, { headers: headers(token) });
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { items?: InstalledPlugin[] };
  return Array.isArray(body.items) ? body.items : [];
}

export async function deletePlugin(apiBase: string, token: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase}/api/plugins/${encodeURIComponent(name)}`, {
    method: "DELETE",
    headers: headers(token),
  });
  if (!res.ok) throw new Error(await readError(res));
}
