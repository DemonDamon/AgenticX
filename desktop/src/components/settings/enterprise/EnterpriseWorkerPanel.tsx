import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useAppStore } from "../../../store";
import { studioFetch } from "../../../utils/studio-fetch";
import { SettingsSwitch } from "../SettingsSwitch";
import {
  parseEnterpriseWorkerStatus,
  workerStateLabelKey,
  type EnterpriseWorkerStatus,
} from "./enterprise-worker-status";
import {
  parseEnterpriseEdgeStatus,
  type EnterpriseEdgeStatus,
} from "./enterprise-edge-status";

type ToggleField = "enabled" | "ma_enabled";

function patchStatus(field: ToggleField, next: boolean, current: EnterpriseWorkerStatus): EnterpriseWorkerStatus {
  switch (field) {
    case "enabled":
      return { ...current, enabled: next };
    case "ma_enabled":
      return { ...current, maEnabled: next };
    default: {
      const unreachable: never = field;
      return unreachable;
    }
  }
}

function formatStarted(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function httpStatus(error: unknown): number {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return 0;
}

function toolKey(localName: string, name: string): string {
  return `${localName}::${name}`;
}

function expiresAtFromHours(hours: number): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function selectedFromShares(edge: EnterpriseEdgeStatus): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const share of edge.shares) {
    for (const tool of share.tools) {
      next[toolKey(share.localName, tool)] = true;
    }
  }
  return next;
}

export function EnterpriseWorkerPanel() {
  const { t } = useTranslation("settings");
  const apiToken = useAppStore((s) => s.apiToken);
  const [status, setStatus] = useState<EnterpriseWorkerStatus>(() => parseEnterpriseWorkerStatus(null));
  const [edge, setEdge] = useState<EnterpriseEdgeStatus>(() => parseEnterpriseEdgeStatus(null));
  const [saveError, setSaveError] = useState<{ field: ToggleField; message: string } | null>(null);
  const [selectedTools, setSelectedTools] = useState<Record<string, boolean>>({});
  const [expiryHours, setExpiryHours] = useState("8");
  const [shareError, setShareError] = useState("");
  const saveGen = useRef(0);
  const hydratedShares = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setInterval(() => {
      void refresh();
    }, 5000);
    void refresh();

    async function refresh() {
      const gen = saveGen.current;
      try {
        const response = await studioFetch("/api/enterprise-worker/status", { apiToken });
        if (!response.ok || cancelled || gen !== saveGen.current) return;
        const data: unknown = await response.json();
        if (cancelled || gen !== saveGen.current) return;
        setStatus(parseEnterpriseWorkerStatus(data));
      } catch {
        // Keep the last visible status when a refresh fails.
      }
      try {
        const edgeResponse = await studioFetch("/api/enterprise-edge/status", { apiToken });
        if (!edgeResponse.ok || cancelled) return;
        const edgeData: unknown = await edgeResponse.json();
        if (cancelled) return;
        const parsed = parseEnterpriseEdgeStatus(edgeData);
        setEdge(parsed);
        if (!hydratedShares.current && (parsed.shares.length > 0 || parsed.availableTools.length > 0)) {
          setSelectedTools(selectedFromShares(parsed));
          hydratedShares.current = true;
        }
      } catch {
        // Keep the last visible edge status when a refresh fails.
      }
    }

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiToken]);

  async function toggle(field: ToggleField, next: boolean) {
    const previous = status;
    const gen = saveGen.current + 1;
    saveGen.current = gen;
    setSaveError(null);
    setStatus(patchStatus(field, next, status));
    const body = field === "enabled" ? { enabled: next } : { ma_enabled: next };
    try {
      const response = await studioFetch("/api/enterprise-worker", {
        apiToken,
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const failed = new Error("save failed");
        (failed as Error & { status: number }).status = response.status;
        throw failed;
      }
      const data: unknown = await response.json();
      if (gen !== saveGen.current) return;
      setStatus(parseEnterpriseWorkerStatus(data));
    } catch (error) {
      if (gen !== saveGen.current) return;
      setStatus(previous);
      setSaveError({ field, message: t("enterpriseWorker.saveFailed", { status: httpStatus(error) }) });
    }
  }

  async function saveEdge(body: Record<string, unknown>) {
    try {
      const response = await studioFetch("/api/enterprise-edge/share", {
        apiToken,
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) return;
      const parsed = parseEnterpriseEdgeStatus(await response.json());
      setEdge(parsed);
      if (parsed.shares.length > 0) {
        setSelectedTools(selectedFromShares(parsed));
        hydratedShares.current = true;
      }
    } catch {
      // Keep the previous edge state when save fails.
    }
  }

  async function disconnectEdge() {
    try {
      await studioFetch("/api/enterprise-edge/disconnect", { apiToken, method: "POST" });
      setEdge((current) => ({ ...current, enabled: false, connected: false, pending: [] }));
    } catch {
      // Keep the previous edge state when disconnect fails.
    }
  }

  async function confirmEdge(requestId: string, approved: boolean) {
    try {
      await studioFetch("/api/enterprise-edge/confirm", {
        apiToken,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, approved }),
      });
      setEdge((current) => ({
        ...current,
        pending: current.pending.filter((item) => item.requestId !== requestId),
      }));
    } catch {
      // Keep the pending row when confirm fails.
    }
  }

  async function saveShares() {
    const hours = Number(expiryHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
      setShareError(t("enterpriseWorker.edgeHoursInvalid"));
      return;
    }
    setShareError("");
    const grouped = new Map<string, Array<{ name: string; write: boolean }>>();
    for (const tool of edge.availableTools) {
      if (!selectedTools[toolKey(tool.localName, tool.name)]) continue;
      const list = grouped.get(tool.localName) ?? [];
      list.push({ name: tool.name, write: tool.write });
      grouped.set(tool.localName, list);
    }
    const shares = Array.from(grouped.entries()).map(([local_name, tools]) => ({
      local_name,
      tools,
    }));
    await saveEdge({ shares, expires_at: expiresAtFromHours(hours) });
  }

  const stateKey = workerStateLabelKey(status);

  return (
    <div className="space-y-4 text-sm text-text-strong">
      <div>
        <div className="text-[16px] font-semibold text-text-primary">{t("enterpriseWorker.title")}</div>
        <p className="mt-1 text-xs text-text-subtle leading-relaxed">{t("enterpriseWorker.intro")}</p>
      </div>

      <section className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-medium">{t("enterpriseWorker.acceptTitle")}</div>
            <p className="mt-1 text-xs text-text-subtle">{t(`enterpriseWorker.state.${stateKey}`)}</p>
          </div>
          <SettingsSwitch
            checked={status.enabled}
            onChange={(next) => void toggle("enabled", next)}
            aria-label={t("enterpriseWorker.acceptTitle")}
          />
        </div>
        {saveError?.field === "enabled" ? (
          <p className="mt-2 text-xs text-amber-500">{saveError.message}</p>
        ) : null}
      </section>

      <section className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-medium">{t("enterpriseWorker.maTitle")}</div>
            <p className="mt-1 text-xs text-text-subtle leading-relaxed">{t("enterpriseWorker.maHint")}</p>
          </div>
          <SettingsSwitch
            checked={status.maEnabled}
            onChange={(next) => void toggle("ma_enabled", next)}
            aria-label={t("enterpriseWorker.maTitle")}
          />
        </div>
        {saveError?.field === "ma_enabled" ? (
          <p className="mt-2 text-xs text-amber-500">{saveError.message}</p>
        ) : null}
      </section>

      <section className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <div className="font-medium">{t("enterpriseWorker.environments")}</div>
        {!status.maEnabled ? (
          <p className="mt-2 text-xs text-text-subtle">{t("enterpriseWorker.maOff")}</p>
        ) : status.environments.length === 0 ? (
          <p className="mt-2 text-xs text-text-subtle">{t("enterpriseWorker.noEnvironments")}</p>
        ) : (
          <ul className="mt-2 space-y-1 text-xs text-text-strong">
            {status.environments.map((item) => (
              <li key={item.id}>{item.name}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <div className="font-medium">{t("enterpriseWorker.work")}</div>
        {status.work.length === 0 ? (
          <p className="mt-2 text-xs text-text-subtle">{t("enterpriseWorker.noWork")}</p>
        ) : (
          <table className="mt-2 w-full text-left text-xs">
            <thead className="text-text-subtle">
              <tr>
                <th className="py-1 pr-2 font-medium">{t("enterpriseWorker.col.agent")}</th>
                <th className="py-1 pr-2 font-medium">{t("enterpriseWorker.col.startedAt")}</th>
                <th className="py-1 pr-2 font-medium">{t("enterpriseWorker.col.source")}</th>
                <th className="py-1 font-medium">{t("enterpriseWorker.col.workdir")}</th>
              </tr>
            </thead>
            <tbody>
              {status.work.map((item) => (
                <tr key={item.workId}>
                  <td className="py-1 pr-2">
                    {item.agentId.slice(0, 8)}v{item.agentVersion}
                  </td>
                  <td className="py-1 pr-2">{formatStarted(item.startedAt)}</td>
                  <td className="py-1 pr-2">
                    {item.interactive
                      ? t("enterpriseWorker.source.interactive")
                      : t("enterpriseWorker.source.dispatched")}
                  </td>
                  <td className="py-1 font-mono" title={item.workdir}>
                    {item.workdir}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="space-y-1 text-xs text-text-subtle">
        <div>
          {t("enterpriseWorker.lastHeartbeat")}：{status.lastHeartbeatAt || t("enterpriseWorker.none")}
        </div>
        {status.lastError ? (
          <div className="text-amber-500">
            {t("enterpriseWorker.lastError")}：{status.lastError}
          </div>
        ) : null}
      </div>

      <section className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-medium">{t("enterpriseWorker.edgeTitle")}</div>
            <p className="mt-1 text-xs text-text-subtle leading-relaxed">{t("enterpriseWorker.edgeHint")}</p>
            <p className="mt-1 text-xs text-text-subtle">
              {edge.connected ? t("enterpriseWorker.edgeConnected") : t("enterpriseWorker.edgeDisconnected")}
            </p>
          </div>
          <SettingsSwitch
            checked={edge.enabled}
            onChange={(next) => void saveEdge({ enabled: next })}
            aria-label={t("enterpriseWorker.edgeTitle")}
          />
        </div>
        <label className="mt-3 block text-xs text-text-subtle">
          {t("enterpriseWorker.edgeCaller")}
          <select
            className="mt-1 w-full rounded border border-border bg-surface-card px-2 py-1 text-sm text-text-strong"
            value={edge.callerScope}
            onChange={(event) => void saveEdge({ caller_scope: event.target.value })}
          >
            <option value="self">{t("enterpriseWorker.edgeCallerSelf")}</option>
            <option value="department">{t("enterpriseWorker.edgeCallerDept")}</option>
            <option value="tenant">{t("enterpriseWorker.edgeCallerTenant")}</option>
          </select>
        </label>
        <p className="mt-2 text-xs text-text-subtle">
          {t("enterpriseWorker.edgeExpiry")}：{edge.expiresAt || t("enterpriseWorker.edgeExpiryDefault")}
        </p>
        <label className="mt-3 block text-xs text-text-subtle">
          {t("enterpriseWorker.edgeExpiryHours")}
          <input
            type="number"
            min={1}
            max={168}
            step={1}
            className="mt-1 w-full rounded border border-border bg-surface-card px-2 py-1 text-sm text-text-strong"
            value={expiryHours}
            onChange={(event) => setExpiryHours(event.target.value)}
            aria-label={t("enterpriseWorker.edgeExpiryHours")}
          />
        </label>
        <div className="mt-3">
          <div className="text-xs text-text-subtle">{t("enterpriseWorker.edgeTools")}</div>
          {edge.availableTools.length === 0 ? (
            <p className="mt-2 text-xs text-text-subtle">{t("enterpriseWorker.edgeNoShares")}</p>
          ) : (
            <ul className="mt-2 space-y-1 text-xs">
              {edge.availableTools.map((tool) => {
                const key = toolKey(tool.localName, tool.name);
                return (
                  <li key={key}>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedTools[key])}
                        aria-label={tool.name}
                        onChange={(event) =>
                          setSelectedTools((current) => ({ ...current, [key]: event.target.checked }))
                        }
                      />
                      <span>{tool.name}</span>
                      <span className="text-text-subtle">
                        {tool.write ? t("enterpriseWorker.edgeToolWrite") : t("enterpriseWorker.edgeToolRead")}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {shareError ? <p className="mt-2 text-xs text-amber-500">{shareError}</p> : null}
        <button
          type="button"
          className="mt-3 rounded border border-border px-3 py-1 text-xs"
          onClick={() => void saveShares()}
        >
          {t("enterpriseWorker.edgeSaveShares")}
        </button>
        {edge.shares.length === 0 ? (
          <p className="mt-2 text-xs text-text-subtle">{t("enterpriseWorker.edgeNoShares")}</p>
        ) : (
          <ul className="mt-2 space-y-1 text-xs">
            {edge.shares.map((item) => (
              <li key={item.localName}>{item.localName}</li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="mt-3 rounded border border-border px-3 py-1 text-xs"
          onClick={() => void disconnectEdge()}
        >
          {t("enterpriseWorker.edgeDisconnect")}
        </button>
        {edge.pending.map((item) => (
          <div key={item.requestId} className="mt-3 flex items-center gap-2 text-xs">
            <span>{t("enterpriseWorker.edgeConfirm")}</span>
            <button type="button" className="rounded border border-border px-2 py-1" onClick={() => void confirmEdge(item.requestId, true)}>
              {t("enterpriseWorker.edgeApprove")}
            </button>
            <button type="button" className="rounded border border-border px-2 py-1" onClick={() => void confirmEdge(item.requestId, false)}>
              {t("enterpriseWorker.edgeReject")}
            </button>
          </div>
        ))}
      </section>

      <details className="rounded-lg border border-border bg-surface-card px-4 py-3">
        <summary className="cursor-pointer text-xs text-text-subtle">{t("enterpriseWorker.legacy")}</summary>
        <div className="mt-2 text-xs text-text-subtle">
          {t("enterpriseWorker.legacyAgents")}：
          {status.legacyAgents.length > 0 ? status.legacyAgents.join("、") : t("enterpriseWorker.none")}
        </div>
      </details>
    </div>
  );
}
