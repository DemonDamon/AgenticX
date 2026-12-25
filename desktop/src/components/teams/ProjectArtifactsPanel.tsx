import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Search } from "lucide-react";
import { Modal } from "../ds/Modal";
import { useAppStore } from "../../store";
import {
  errorDetail,
  getTeamArtifactContent,
  listTeamArtifacts,
  type Team,
  type TeamArtifact,
} from "./api";
import { MODAL_PANEL_CLASS, SECONDARY_BUTTON_CLASS } from "./styles";

type Props = {
  team: Team;
};

export function ProjectArtifactsPanel({ team }: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);

  const [artifacts, setArtifacts] = useState<TeamArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<TeamArtifact | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewContent, setPreviewContent] = useState("");
  const [previewError, setPreviewError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const items = await listTeamArtifacts(apiToken, team.id);
      setArtifacts(items);
    } catch (err) {
      setError(errorDetail(err));
    } finally {
      setLoading(false);
    }
  }, [apiToken, team.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return artifacts;
    return artifacts.filter(
      (item) =>
        item.title.toLowerCase().includes(needle) || item.path.toLowerCase().includes(needle),
    );
  }, [artifacts, query]);

  const openPreview = async (item: TeamArtifact) => {
    setPreview(item);
    setPreviewContent("");
    setPreviewError("");
    setPreviewLoading(true);
    try {
      const text = await getTeamArtifactContent(apiToken, team.id, item.artifact_id);
      setPreviewContent(text);
    } catch {
      setPreviewError(t("teams.projectSpace.artifacts.loadContentFailed"));
    } finally {
      setPreviewLoading(false);
    }
  };

  const sourceLabel = (kind: string): string => {
    if (kind === "flow_run") return t("teams.projectSpace.artifacts.sourceFlowRun");
    if (kind === "session") return t("teams.projectSpace.artifacts.sourceSession");
    if (kind === "upload") return t("teams.projectSpace.artifacts.sourceUpload");
    return kind;
  };

  return (
    <section className="min-w-0 space-y-4 text-[13px] text-text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text-strong">
            {t("teams.projectSpace.artifacts.title")}
          </h2>
          <p className="mt-1 text-xs text-text-muted">{t("teams.projectSpace.artifacts.subtitle")}</p>
        </div>
        <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 text-text-muted focus-within:border-border-strong">
          <Search size={14} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("teams.projectSpace.artifacts.search")}
            aria-label={t("teams.projectSpace.artifacts.search")}
            className="w-48 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-faint"
          />
        </label>
      </div>

      {loading ? (
        <p className="py-12 text-center text-xs text-text-faint">{tCommon("loading")}</p>
      ) : error ? (
        <div className="flex items-center gap-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-4 text-xs text-rose-400">
          <span>{error}</span>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => void load()}>
            {tCommon("retry")}
          </button>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card px-6 py-12 text-center text-xs text-text-muted">
          {t("teams.projectSpace.artifacts.empty")}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface-cardSolid">
          <table className="w-full table-fixed text-left text-xs text-text-muted">
            <thead className="border-b border-border bg-surface-card [&_th]:px-3 [&_th]:py-2.5 [&_th]:font-medium">
              <tr>
                <th>{t("teams.projectSpace.artifacts.colName")}</th>
                <th className="w-[28%]">{t("teams.projectSpace.artifacts.colPath")}</th>
                <th className="w-24">{t("teams.projectSpace.artifacts.colSource")}</th>
                <th className="w-16">{t("teams.projectSpace.artifacts.colVersion")}</th>
                <th className="w-36">{t("teams.projectSpace.artifacts.colUpdated")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border [&_td]:px-3 [&_td]:py-2.5">
              {visible.map((item) => (
                <tr
                  key={item.artifact_id}
                  className="cursor-pointer hover:bg-surface-hover"
                  onClick={() => void openPreview(item)}
                >
                  <td>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 text-left text-[13px] font-medium text-text-strong"
                    >
                      <FileText size={14} className="shrink-0 text-text-muted" aria-hidden />
                      <span className="truncate">{item.title}</span>
                    </button>
                  </td>
                  <td className="truncate font-mono text-[11.5px]">{item.path}</td>
                  <td>{sourceLabel(item.source_kind)}</td>
                  <td className="tabular-nums">v{item.version}</td>
                  <td className="truncate tabular-nums">
                    {item.created_at ? new Date(item.created_at).toLocaleString() : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={preview !== null}
        title={preview?.title || t("teams.projectSpace.artifacts.previewTitle")}
        onClose={() => setPreview(null)}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end">
            <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setPreview(null)}>
              {tCommon("close")}
            </button>
          </div>
        }
      >
        {preview ? (
          <div className="space-y-3 text-xs">
            <div className="font-mono text-[11px] text-text-faint">{preview.path}</div>
            {previewLoading ? (
              <p className="py-6 text-center text-text-muted">
                {t("teams.projectSpace.artifacts.loadingContent")}
              </p>
            ) : previewError ? (
              <p className="text-rose-400">{previewError}</p>
            ) : (
              <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-card p-3 font-mono text-[12px] leading-relaxed text-text-primary">
                {previewContent}
              </pre>
            )}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
