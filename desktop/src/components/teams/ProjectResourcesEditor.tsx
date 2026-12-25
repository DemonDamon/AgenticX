import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../store";
import { errorDetail, updateTeam, type Team } from "./api";
import { FIELD_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

export type ProjectResourcesSection = "all" | "norms" | "repos" | "env";

export type ProjectResourcesEditorProps = {
  team: Team;
  canEdit: boolean;
  section?: ProjectResourcesSection;
  onUpdated: (team: Team) => void;
  onNotice: (notice: TeamNotice) => void;
};

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|access[_-]?key|credential)/i;

type RepoBindingDraft = { path: string; kind: string };

function copyRepos(team: Team): RepoBindingDraft[] {
  return (team.repo_bindings ?? []).map((binding) => ({ path: binding.path, kind: binding.kind }));
}

function copyEnv(team: Team): Record<string, unknown> {
  return { ...(team.cloud_env ?? {}) };
}

function formatEnvValue(value: unknown): string {
  if (typeof value === "string") return value;
  const text = JSON.stringify(value);
  return text ?? String(value);
}

export function ProjectResourcesEditor(props: ProjectResourcesEditorProps) {
  const { team, canEdit, section = "all", onUpdated, onNotice } = props;
  const { t } = useTranslation("workspace");
  const apiToken = useAppStore((s) => s.apiToken);
  const normsId = useId().replace(/:/g, "");
  const descriptionId = `${normsId}-description`;
  const showNorms = section === "all" || section === "norms";
  const showRepos = section === "all" || section === "repos";
  const showEnv = section === "all" || section === "env";

  const [draftDescription, setDraftDescription] = useState(team.description ?? "");
  const [draftNorms, setDraftNorms] = useState(team.norms ?? "");
  const [draftRepos, setDraftRepos] = useState<RepoBindingDraft[]>(() => copyRepos(team));
  const [draftEnv, setDraftEnv] = useState<Record<string, unknown>>(() => copyEnv(team));
  const [newRepoPath, setNewRepoPath] = useState("");
  const [newRepoKind, setNewRepoKind] = useState("git");
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvValue, setNewEnvValue] = useState("");
  const [repoError, setRepoError] = useState("");
  const [secretError, setSecretError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftDescription(team.description ?? "");
    setDraftNorms(team.norms ?? "");
    setDraftRepos(copyRepos(team));
    setDraftEnv(copyEnv(team));
    setNewRepoPath("");
    setNewRepoKind("git");
    setNewEnvKey("");
    setNewEnvValue("");
    setRepoError("");
    setSecretError("");
    setSaveError("");
    setSaving(false);
    // Only a team switch resets the draft; edits for the same team stay put.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team.id]);

  const repoKindLabel = (kind: string): string => {
    if (kind === "git") return t("teams.projectSpace.resources.repoKindGit");
    if (kind === "local") return t("teams.projectSpace.resources.repoKindLocal");
    return kind;
  };

  const addRepo = () => {
    const path = newRepoPath.trim();
    if (!path) return;
    if (draftRepos.some((binding) => binding.path.trim() === path)) {
      setRepoError(t("teams.projectSpace.resources.duplicateRepo"));
      return;
    }
    setRepoError("");
    setDraftRepos([...draftRepos, { path, kind: newRepoKind }]);
    setNewRepoPath("");
  };

  const removeRepo = (index: number) => {
    setRepoError("");
    setDraftRepos(draftRepos.filter((_, i) => i !== index));
  };

  const chooseRepoDirectory = async () => {
    try {
      const picked = await window.agenticxDesktop?.chooseDirectory?.();
      if (picked?.ok && picked.path) {
        setRepoError("");
        setNewRepoPath(picked.path);
      }
    } catch {
      // Directory picker unavailable (e.g. web preview); manual input still works.
    }
  };

  const addEnv = () => {
    const key = newEnvKey.trim();
    if (!key) return;
    if (SECRET_KEY_RE.test(key)) {
      setSecretError(t("teams.projectSpace.resources.secretRejected", { key }));
      return;
    }
    setSecretError("");
    setDraftEnv({ ...draftEnv, [key]: newEnvValue });
    setNewEnvKey("");
    setNewEnvValue("");
  };

  const removeEnv = (key: string) => {
    const next = { ...draftEnv };
    delete next[key];
    setDraftEnv(next);
  };

  const save = async () => {
    if (saving) return;
    const pendingKey = newEnvKey.trim();
    if (pendingKey && SECRET_KEY_RE.test(pendingKey)) {
      setSecretError(t("teams.projectSpace.resources.secretRejected", { key: pendingKey }));
      return;
    }
    const secretKey = Object.keys(draftEnv).find((key) => SECRET_KEY_RE.test(key));
    if (secretKey) {
      setSecretError(t("teams.projectSpace.resources.secretRejected", { key: secretKey }));
      return;
    }
    setSecretError("");
    setSaveError("");
    setSaving(true);
    try {
      const patch: {
        description?: string;
        norms?: string;
        repo_bindings?: Array<{ path: string; kind: string }>;
        cloud_env?: Record<string, unknown>;
      } = {};
      if (showNorms) {
        patch.norms = draftNorms;
        if (draftDescription !== (team.description ?? "")) {
          patch.description = draftDescription;
        }
      }
      if (showRepos) patch.repo_bindings = draftRepos;
      if (showEnv) patch.cloud_env = draftEnv;
      const updated = await updateTeam(apiToken, team.id, patch);
      onUpdated(updated);
      onNotice({ kind: "ok", text: t("teams.projectSpace.resources.saved") });
    } catch (err) {
      setSaveError(errorDetail(err));
    } finally {
      setSaving(false);
    }
  };

  if (!canEdit) {
    const envEntries = Object.entries(team.cloud_env ?? {});
    return (
      <div className="space-y-5 text-[13px] text-text-primary">
        {showNorms ? (
          <section>
            {team.description ? (
              <>
                <h3 className="text-xs font-medium text-text-subtle">
                  {t("teams.projectSpace.resources.descriptionTitle", { defaultValue: "项目目标" })}
                </h3>
                <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-text-primary">{team.description}</p>
              </>
            ) : null}
            <h3 className="mt-4 text-xs font-medium text-text-subtle">{t("teams.form.norms")}</h3>
            <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-text-primary">
              {team.norms || t("teams.projectSpace.settings.noNorms")}
            </p>
          </section>
        ) : null}
        {showRepos ? (
        <section className={showNorms ? "border-t border-border pt-4" : ""}>
          <h3 className="text-xs font-medium text-text-subtle">
            {t("teams.projectSpace.resources.repoTitle")}
          </h3>
          {team.repo_bindings.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {team.repo_bindings.map((binding) => (
                <li key={`${binding.path}-${binding.kind}`} className="flex items-center gap-2">
                  <span className="rounded-full bg-surface-cardStrong px-2 py-0.5 text-[11px] text-text-muted">
                    {repoKindLabel(binding.kind)}
                  </span>
                  <span className="font-mono text-xs text-text-primary">{binding.path}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-xs text-text-muted">{t("teams.projectSpace.settings.noRepos")}</p>
          )}
        </section>
        ) : null}
        {showEnv ? (
        <section className={showNorms || showRepos ? "border-t border-border pt-4" : ""}>
          <h3 className="text-xs font-medium text-text-subtle">
            {t("teams.projectSpace.resources.cloudTitle")}
          </h3>
          {envEntries.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {envEntries.map(([key, value]) => (
                <li key={key} className="flex items-center gap-2 font-mono text-xs">
                  <span className="text-text-primary">{key}</span>
                  <span className="text-text-muted">{formatEnvValue(value)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-xs text-text-muted">
              {t("teams.projectSpace.settings.noCloudEnv")}
            </p>
          )}
        </section>
        ) : null}
      </div>
    );
  }

  const envEntries = Object.entries(draftEnv);

  return (
    <div className="space-y-5 text-[13px] text-text-primary">
      {showNorms ? (
      <section>
        <label htmlFor={descriptionId} className="text-xs font-medium text-text-subtle">
          {t("teams.projectSpace.resources.descriptionTitle", { defaultValue: "项目目标" })}
        </label>
        <input
          id={descriptionId}
          type="text"
          aria-label={t("teams.projectSpace.resources.descriptionTitle", { defaultValue: "项目目标" })}
          value={draftDescription}
          onChange={(e) => setDraftDescription(e.target.value)}
          className={`${FIELD_CLASS} mt-1.5`}
        />
        <label htmlFor={normsId} className="mt-4 block text-xs font-medium text-text-subtle">
          {t("teams.form.norms")}
        </label>
        <p className="mt-1 text-xs text-text-faint">{t("teams.projectSpace.resources.normsHint")}</p>
        <textarea
          id={normsId}
          aria-label={t("teams.form.norms")}
          value={draftNorms}
          onChange={(e) => setDraftNorms(e.target.value)}
          rows={5}
          className={`${FIELD_CLASS} resize-y leading-relaxed`}
        />
      </section>
      ) : null}

      {showRepos ? (
      <section className={showNorms ? "border-t border-border pt-4" : ""}>
        <h3 className="text-xs font-medium text-text-subtle">
          {t("teams.projectSpace.resources.repoTitle")}
        </h3>
        {draftRepos.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {draftRepos.map((binding, index) => (
              <li
                key={`${binding.path}-${binding.kind}-${index}`}
                className="flex items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 py-1.5"
              >
                <span className="rounded-full bg-surface-cardStrong px-2 py-0.5 text-[11px] text-text-muted">
                  {repoKindLabel(binding.kind)}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">
                  {binding.path}
                </span>
                <button
                  type="button"
                  className={SMALL_BUTTON_CLASS}
                  onClick={() => removeRepo(index)}
                >
                  {t("teams.projectSpace.resources.removeRepo")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <select
            aria-label={t("teams.projectSpace.resources.repoKindGit")}
            value={newRepoKind}
            onChange={(e) => setNewRepoKind(e.target.value)}
            className="h-8 rounded-lg border border-border bg-surface-card px-2 text-[13px] text-text-primary outline-none focus:border-border-strong"
          >
            <option value="git">{t("teams.projectSpace.resources.repoKindGit")}</option>
            <option value="local">{t("teams.projectSpace.resources.repoKindLocal")}</option>
          </select>
          <input
            type="text"
            value={newRepoPath}
            onChange={(e) => setNewRepoPath(e.target.value)}
            placeholder={t("teams.projectSpace.resources.repoPathPlaceholder")}
            aria-label={t("teams.projectSpace.resources.repoPathPlaceholder")}
            className={`${FIELD_CLASS} mt-0 min-w-0 flex-1 font-mono`}
          />
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => void chooseRepoDirectory()}>
            {t("teams.projectSpace.resources.chooseDirectory", { defaultValue: "选择本地目录" })}
          </button>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={addRepo}>
            {t("teams.projectSpace.resources.addRepo")}
          </button>
        </div>
        {repoError ? (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {repoError}
          </p>
        ) : null}
      </section>
      ) : null}

      {showEnv ? (
      <section className={showNorms || showRepos ? "border-t border-border pt-4" : ""}>
        <h3 className="text-xs font-medium text-text-subtle">
          {t("teams.projectSpace.resources.cloudTitle")}
        </h3>
        <p className="mt-1 text-xs text-text-faint">{t("teams.projectSpace.resources.cloudHint")}</p>
        {envEntries.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {envEntries.map(([key, value]) => (
              <li
                key={key}
                className="flex items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 py-1.5 font-mono text-xs"
              >
                <span className="text-text-primary">{key}</span>
                <span className="min-w-0 flex-1 truncate text-text-muted">{formatEnvValue(value)}</span>
                <button
                  type="button"
                  className={SMALL_BUTTON_CLASS}
                  onClick={() => removeEnv(key)}
                >
                  {t("teams.projectSpace.resources.removeEnv")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <input
            type="text"
            value={newEnvKey}
            onChange={(e) => setNewEnvKey(e.target.value)}
            placeholder={t("teams.projectSpace.resources.cloudKeyPlaceholder")}
            aria-label={t("teams.projectSpace.resources.cloudKeyPlaceholder")}
            className={`${FIELD_CLASS} mt-0 min-w-0 flex-1 font-mono`}
          />
          <input
            type="text"
            value={newEnvValue}
            onChange={(e) => setNewEnvValue(e.target.value)}
            placeholder={t("teams.projectSpace.resources.cloudValPlaceholder")}
            aria-label={t("teams.projectSpace.resources.cloudValPlaceholder")}
            className={`${FIELD_CLASS} mt-0 min-w-0 flex-1 font-mono`}
          />
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={addEnv}>
            {t("teams.projectSpace.resources.addEnv")}
          </button>
        </div>
        {secretError ? (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {secretError}
          </p>
        ) : null}
      </section>
      ) : null}

      {saveError ? (
        <p role="alert" className="text-xs text-rose-400">
          {saveError}
        </p>
      ) : null}

      <div className="flex items-center justify-end border-t border-border pt-4">
        <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={saving} onClick={() => void save()}>
          {saving ? t("teams.projectSpace.resources.saving") : t("teams.projectSpace.resources.save")}
        </button>
      </div>
    </div>
  );
}
