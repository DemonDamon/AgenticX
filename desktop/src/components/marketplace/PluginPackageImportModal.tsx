import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen } from "lucide-react";
import { Modal } from "../ds/Modal";
import { installPlugin, previewPlugin, type PluginPreview } from "../../services/pluginsApi";
import { InstallConfirmBar } from "./InstallConfirmBar";

type Props = {
  open: boolean;
  apiBase: string;
  apiToken: string;
  onClose: () => void;
  onInstalled: (message: string) => void;
  initialPreview?: PluginPreview | null;
  initialError?: string;
  initialErrorCode?: string;
};

function formatError(error: string, errorCode: string): string {
  const text = error.trim();
  const code = errorCode.trim();
  if (text && code && text !== code) return `${text} (${code})`;
  return text || code;
}

export function PluginPackageImportModal({
  open,
  apiBase,
  apiToken,
  onClose,
  onInstalled,
  initialPreview = null,
  initialError = "",
  initialErrorCode = "",
}: Props) {
  const { t } = useTranslation("marketplace");
  const [source, setSource] = useState("");
  const [phase, setPhase] = useState("");
  const [preview, setPreview] = useState<PluginPreview | null>(initialPreview);
  const [error, setError] = useState(initialError);
  const [errorCode, setErrorCode] = useState(initialErrorCode);
  const [confirm, setConfirm] = useState<"non_high" | "high" | null>(null);
  const [showSkills, setShowSkills] = useState(false);

  useEffect(() => {
    if (!open) return;
    setConfirm(null);
    setPhase("");
    if (initialPreview === null) setPreview(null);
    if (!initialError) setError("");
    if (!initialErrorCode) setErrorCode("");
  }, [open, initialPreview, initialError, initialErrorCode]);

  if (!open) return null;

  const busy = phase.length > 0;
  const errorText = formatError(error, errorCode);

  const chooseFolder = async () => {
    const picker = typeof window !== "undefined" ? window.agenticxDesktop?.chooseDirectory : undefined;
    if (!picker) return;
    try {
      const res = await picker();
      if (res?.ok && res.path) {
        setSource(res.path);
        setPreview(null);
        setConfirm(null);
        setError("");
        setErrorCode("");
      }
    } catch (err) {
      setError(String(err));
      setErrorCode("");
    }
  };

  const runPreview = async () => {
    setError("");
    setErrorCode("");
    setPreview(null);
    setConfirm(null);
    const text = source.trim();
    if (!text) return;
    setPhase(text.startsWith("/") || text.startsWith("~") ? t("pluginImport.scanning") : t("pluginImport.downloading"));
    try {
      const body = await previewPlugin(apiBase, apiToken, text);
      setPreview(body);
      if (!body.ok) {
        setError(body.error || t("pluginImport.failed"));
        setErrorCode(body.error_code || "");
      }
    } catch (err) {
      setError(String(err));
      setErrorCode("request_failed");
    } finally {
      setPhase("");
    }
  };

  const runInstall = async (flags: { acknowledgeHighRisk?: boolean; confirmNonHighRisk?: boolean } = {}) => {
    setError("");
    setErrorCode("");
    setPhase(t("pluginImport.installing"));
    try {
      const body = await installPlugin(apiBase, apiToken, source.trim(), flags);
      if (body.error_code === "high_risk_confirm_required") {
        setConfirm("high");
        return;
      }
      if (body.error_code === "non_high_risk_confirm_required") {
        setConfirm("non_high");
        return;
      }
      if (!body.ok) {
        setConfirm(null);
        setError(body.error || t("pluginImport.failed"));
        setErrorCode(body.error_code || "");
        return;
      }
      const count = body.skills_installed?.length ?? 0;
      onInstalled(t("pluginImport.installed", { name: body.display_name || body.name || "", count }));
      setSource("");
      setPreview(null);
      setConfirm(null);
      onClose();
    } catch (err) {
      setError(String(err));
      setErrorCode("request_failed");
    } finally {
      setPhase("");
    }
  };

  return (
    <Modal
      open={open}
      title={t("pluginImport.title")}
      onClose={busy ? undefined : onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-xs text-text-muted transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-40"
            disabled={busy}
            onClick={onClose}
          >
            {t("pluginImport.cancel")}
          </button>
          <button
            type="button"
            className="rounded-md bg-btnPrimary px-3 py-1.5 text-xs font-medium text-btnPrimary-text transition hover:bg-btnPrimary-hover disabled:opacity-40"
            disabled={busy || !source.trim()}
            onClick={() => void runInstall()}
          >
            {phase || t("pluginImport.import")}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          <input
            className="min-w-0 flex-1 rounded-md border border-border bg-surface-card px-2.5 py-1.5 text-[13px] text-text-primary outline-none"
            placeholder={t("pluginImport.placeholder")}
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setConfirm(null);
            }}
          />
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs text-text-muted transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-40"
            disabled={busy}
            onClick={() => void chooseFolder()}
            title={t("pluginImport.chooseFolder")}
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden />
            {t("pluginImport.chooseFolder")}
          </button>
          <button
            type="button"
            className="shrink-0 rounded-md border border-border px-2.5 py-1.5 text-xs text-text-muted transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-40"
            disabled={busy || !source.trim()}
            onClick={() => void runPreview()}
          >
            {phase || t("pluginImport.preview")}
          </button>
        </div>
        {preview?.ok && preview.manifest ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-surface-card p-3 text-[12px] text-text-muted">
            <div className="font-medium text-text-strong">
              {preview.manifest.display_name}
              {preview.manifest.version ? ` ${preview.manifest.version}` : ""}
            </div>
            {preview.manifest.author || preview.manifest.license ? (
              <div className="text-text-faint">
                {[preview.manifest.author, preview.manifest.license].filter(Boolean).join(" · ")}
              </div>
            ) : null}
            <div>
              <button
                type="button"
                className="text-text-primary underline-offset-2 hover:underline"
                onClick={() => setShowSkills((v) => !v)}
              >
                {t("pluginImport.skillCount", { count: preview.skills?.length ?? 0 })}
              </button>
              <span className="ml-3">
                {t("pluginImport.commandCount", { count: preview.commands?.length ?? 0 })}
              </span>
            </div>
            {showSkills ? (
              <ul className="max-h-28 list-disc overflow-auto pl-4 text-text-subtle">
                {(preview.skills ?? []).map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            ) : null}
            {(preview.warnings ?? []).map((warning) => (
              <div key={warning} className="text-amber-500">
                {warning}
              </div>
            ))}
            {preview.bootstrap_candidate ? (
              <div className="text-text-subtle">
                {t("pluginImport.bootstrapHint", { name: preview.bootstrap_candidate })}
              </div>
            ) : null}
          </div>
        ) : null}
        {errorText ? (
          <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[12px] text-rose-400">
            {errorText}
          </div>
        ) : null}
        {confirm ? (
          <InstallConfirmBar
            kind={confirm}
            busy={busy}
            onCancel={() => setConfirm(null)}
            onConfirm={() =>
              void runInstall(
                confirm === "high" ? { acknowledgeHighRisk: true } : { confirmNonHighRisk: true },
              )
            }
          />
        ) : null}
      </div>
    </Modal>
  );
}
