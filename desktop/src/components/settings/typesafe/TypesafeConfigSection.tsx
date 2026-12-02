import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../../store";
import { IconButton } from "../../ds/IconButton";
import { Panel } from "../../ds/Panel";
import { SETTINGS_INPUT_CLASS, SettingsGroupCard } from "../../ds/SettingsGroup";
import { Switch } from "../../ds/Switch";
import { SETTINGS_HINT_CLASS, SETTINGS_LABEL_CLASS } from "../../ds/settings-typography";
import { rememberTypesafeSettings } from "../../../hooks/useTypesafeSettings";
import { TypesafeIcon } from "../../../utils/provider-icons";
import {
  DEFAULT_TYPESAFE_PUBLIC_SETTINGS,
  parseTypesafeApiKey,
  parseTypesafePublicSettings,
  type TypesafePublicSettings,
} from "../../../utils/typesafe-settings";

const PRIMARY_BTN =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-md bg-[var(--ui-btn-primary-bg)] px-3 text-[12px] font-medium text-[var(--ui-btn-primary-text)] transition hover:bg-[var(--ui-btn-primary-hover)] disabled:opacity-40";
const GHOST_BTN =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-panel px-3 text-[12px] font-medium text-text-subtle transition hover:bg-surface-hover hover:text-text-primary disabled:opacity-40";

function authHeaders(apiToken: string): HeadersInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiToken) headers["x-agx-desktop-token"] = apiToken;
  return headers;
}

export function TypesafeConfigSection({
  variant = "panel",
}: {
  variant?: "panel" | "embedded";
} = {}) {
  const { t } = useTranslation("workspace");
  const { t: ts } = useTranslation("settings");
  const apiBase = useAppStore((s) => s.apiBase);
  const apiToken = useAppStore((s) => s.apiToken);
  const [draft, setDraft] = useState<TypesafePublicSettings>(DEFAULT_TYPESAFE_PUBLIC_SETTINGS);
  const [apiKey, setApiKey] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState(false);
  const [patching, setPatching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState<boolean | null>(null);
  const [testModel, setTestModel] = useState("");
  const [error, setError] = useState("");
  const [keyMessage, setKeyMessage] = useState("");

  const resolveBase = useCallback(async () => {
    const fromStore = String(apiBase ?? "").trim().replace(/\/+$/, "");
    if (fromStore) return fromStore;
    const raw = String((await window.agenticxDesktop.getApiBase()) || "").trim();
    return raw.replace(/\/+$/, "");
  }, [apiBase]);

  const applyPublic = useCallback((next: TypesafePublicSettings) => {
    setDraft(next);
    rememberTypesafeSettings(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      try {
        const base = await resolveBase();
        if (!base) return;
        const resp = await fetch(`${base}/api/typesafe/settings`, { headers: authHeaders(apiToken) });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const raw = await resp.json();
        const next = parseTypesafePublicSettings(raw);
        if (!cancelled) {
          applyPublic(next);
          setApiKey(parseTypesafeApiKey(raw));
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : t("typesafe.saveFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [apiToken, applyPublic, resolveBase, t]);

  const patchSettings = async (partial: Record<string, unknown>) => {
    setPatching(true);
    setError("");
    try {
      const base = await resolveBase();
      const resp = await fetch(`${base}/api/typesafe/settings`, {
        method: "PUT",
        headers: authHeaders(apiToken),
        body: JSON.stringify(partial),
      });
      const text = await resp.text();
      if (!resp.ok) throw new Error(text || `HTTP ${resp.status}`);
      const next = parseTypesafePublicSettings(JSON.parse(text || "{}"));
      applyPublic(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("typesafe.saveFailed"));
    } finally {
      setPatching(false);
    }
  };

  const saveKey = async () => {
    setSavingKey(true);
    setError("");
    setKeyMessage("");
    try {
      const base = await resolveBase();
      const resp = await fetch(`${base}/api/typesafe/settings`, {
        method: "PUT",
        headers: authHeaders(apiToken),
        body: JSON.stringify({ api_key: apiKey }),
      });
      const text = await resp.text();
      if (!resp.ok) throw new Error(text || `HTTP ${resp.status}`);
      const raw = JSON.parse(text || "{}");
      const next = parseTypesafePublicSettings(raw);
      applyPublic(next);
      setApiKey(parseTypesafeApiKey(raw));
      setKeyMessage(apiKey.trim() ? t("typesafe.keySaved") : t("typesafe.keyCleared"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("typesafe.saveFailed"));
    } finally {
      setSavingKey(false);
    }
  };

  const testConnectivity = async () => {
    setTesting(true);
    setTestOk(null);
    setTestModel("");
    setError("");
    try {
      const base = await resolveBase();
      const resp = await fetch(`${base}/api/typesafe/test`, {
        method: "POST",
        headers: authHeaders(apiToken),
      });
      const body = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        model?: string;
        error?: string;
      };
      if (!resp.ok || body.ok !== true) {
        setTestOk(false);
        setError(String(body.error || `HTTP ${resp.status}`));
        return;
      }
      setTestOk(true);
      setTestModel(String(body.model || draft.model));
    } catch (e) {
      setTestOk(false);
      setError(e instanceof Error ? e.message : t("typesafe.testFailed"));
    } finally {
      setTesting(false);
    }
  };

  const toggle = (key: keyof TypesafePublicSettings, next: boolean) => {
    setDraft((prev) => ({ ...prev, [key]: next }));
    void patchSettings({ [key]: next });
  };

  const body = (
    <div className="space-y-4">
      {variant === "embedded" ? (
        <div className="flex items-center gap-3 pb-1">
          <span
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-[#111] text-white shadow-sm ring-1 ring-black/10"
            aria-hidden
          >
            <TypesafeIcon size={22} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold leading-tight tracking-[-0.01em] text-text-primary">
              {t("typesafe.listName")}
            </h2>
            <p className={`${SETTINGS_HINT_CLASS} mt-0.5`}>{t("typesafe.hint")}</p>
          </div>
          <Switch
            checked={draft.enabled}
            disabled={loading || patching}
            onChange={() => toggle("enabled", !draft.enabled)}
            label={t("typesafe.enabled")}
            labelPosition="left"
            ariaLabel={t("typesafe.enabled")}
          />
        </div>
      ) : (
        <p className={SETTINGS_HINT_CLASS}>{t("typesafe.hint")}</p>
      )}

      <SettingsGroupCard className="space-y-2.5">
        <label className={`${SETTINGS_LABEL_CLASS} block`}>
          {t("typesafe.apiKey")}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <input
              type={keyVisible ? "text" : "password"}
              autoComplete="off"
              className={`${SETTINGS_INPUT_CLASS} pr-9 font-mono text-[12.5px]`}
              value={apiKey}
              placeholder={t("typesafe.apiKeyPlaceholder")}
              onChange={(e) => setApiKey(e.target.value)}
              disabled={loading}
            />
            <div className="absolute right-1 top-1/2 -translate-y-1/2">
              <IconButton
                variant="ghost"
                size="xs"
                tabIndex={-1}
                aria-label={keyVisible ? ts("commonSettings.hideKey") : ts("commonSettings.showKey")}
                onClick={() => setKeyVisible((v) => !v)}
              >
                {keyVisible ? (
                  <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
                ) : (
                  <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden />
                )}
              </IconButton>
            </div>
          </div>
          <button type="button" className={GHOST_BTN} disabled={testing || loading} onClick={() => void testConnectivity()}>
            {testing ? t("typesafe.testing") : t("typesafe.test")}
          </button>
          <button type="button" className={PRIMARY_BTN} disabled={savingKey || loading} onClick={() => void saveKey()}>
            {t("typesafe.saveKey")}
          </button>
        </div>
        {testOk === true ? (
          <div className="text-[12px] text-emerald-500">{t("typesafe.connected", { model: testModel || draft.model })}</div>
        ) : null}
        {keyMessage ? <div className="text-[12px] text-text-faint">{keyMessage}</div> : null}
        {error ? <div className="text-[12px] text-rose-500">{error}</div> : null}
      </SettingsGroupCard>

      <SettingsGroupCard padded={false} divided>
        {variant === "panel" ? (
          <SwitchRow
            label={t("typesafe.enabled")}
            checked={draft.enabled}
            disabled={loading || patching}
            onChange={(v) => toggle("enabled", v)}
          />
        ) : null}
        <SwitchRow
          label={t("typesafe.groupRouting")}
          checked={draft.group_routing}
          disabled={loading || patching}
          onChange={(v) => toggle("group_routing", v)}
        />
        <SwitchRow
          label={t("typesafe.kbAuto")}
          checked={draft.kb_auto}
          disabled={loading || patching}
          onChange={(v) => toggle("kb_auto", v)}
        />
        <SwitchRow
          label={t("typesafe.showCard")}
          checked={draft.show_decision_card}
          disabled={loading || patching}
          onChange={(v) => toggle("show_decision_card", v)}
        />
      </SettingsGroupCard>
    </div>
  );

  if (variant === "embedded") {
    return body;
  }
  return <Panel title={t("typesafe.title")}>{body}</Panel>;
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="text-[13px] font-medium text-text-strong">{label}</span>
      <Switch
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(!checked)}
        ariaLabel={label}
      />
    </div>
  );
}
