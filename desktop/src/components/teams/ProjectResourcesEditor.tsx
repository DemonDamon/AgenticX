import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../store";
import { Button } from "../ds/Button";
import { FormRow, Input, Select, Textarea } from "../ds/FormControls";
import { SettingsGroupCard } from "../ds/SettingsGroup";
import { errorDetail, updateTeam, type Team } from "./api";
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

  const saveLabel = (() => {
    if (saving) return t("teams.projectSpace.resources.saving");
    switch (section) {
      case "norms":
        return t("teams.projectSpace.resources.saveNorms", { defaultValue: "保存工作规范" });
      case "repos":
        return t("teams.projectSpace.resources.saveRepos", { defaultValue: "保存仓库配置" });
      case "env":
        return t("teams.projectSpace.resources.saveEnv", { defaultValue: "保存环境配置" });
      case "all":
        return t("teams.projectSpace.resources.save");
      default: {
        const _exhaustive: never = section;
        return _exhaustive;
      }
    }
  })();

  return (
    <SettingsGroupCard padded={false} divided className="text-[13px] text-text-primary">
      {showNorms ? (
        <>
          <FormRow
            layout="stack"
            htmlFor={descriptionId}
            label={t("teams.projectSpace.resources.descriptionTitle", { defaultValue: "项目目标" })}
          >
            <Input
              id={descriptionId}
              type="text"
              aria-label={t("teams.projectSpace.resources.descriptionTitle", { defaultValue: "项目目标" })}
              value={draftDescription}
              onChange={(e) => setDraftDescription(e.target.value)}
            />
          </FormRow>
          <FormRow
            layout="stack"
            htmlFor={normsId}
            label={t("teams.form.norms")}
            description={t("teams.projectSpace.resources.normsHint")}
          >
            <Textarea
              id={normsId}
              aria-label={t("teams.form.norms")}
              value={draftNorms}
              onChange={(e) => setDraftNorms(e.target.value)}
              rows={5}
              className="resize-y"
            />
          </FormRow>
        </>
      ) : null}

      {showRepos ? (
        <FormRow
          layout="stack"
          label={t("teams.projectSpace.resources.repoTitle")}
          description={t("teams.projectSpace.resources.repoHint", {
            defaultValue: "绑定本地工作目录或 Git 仓库，供项目成员与工作流直接访问。",
          })}
        >
          <div className="space-y-3">
            {draftRepos.length > 0 ? (
              <ul className="divide-y divide-border-muted overflow-hidden rounded-lg border border-border bg-surface-card/45">
                {draftRepos.map((binding, index) => (
                  <li
                    key={`${binding.path}-${binding.kind}-${index}`}
                    className="flex items-center gap-2.5 px-3 py-2"
                  >
                    <span className="shrink-0 rounded bg-surface-cardStrong px-1.5 py-0.5 text-[11px] font-medium text-text-muted">
                      {repoKindLabel(binding.kind)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-text-primary">
                      {binding.path}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => removeRepo(index)}>
                      {t("teams.projectSpace.resources.removeRepo")}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t("teams.projectSpace.resources.repoKindGit")}
                value={newRepoKind}
                onChange={(e) => setNewRepoKind(e.target.value)}
              >
                <option value="git">{t("teams.projectSpace.resources.repoKindGit")}</option>
                <option value="local">{t("teams.projectSpace.resources.repoKindLocal")}</option>
              </Select>
              <Input
                type="text"
                mono
                value={newRepoPath}
                onChange={(e) => setNewRepoPath(e.target.value)}
                placeholder={t("teams.projectSpace.resources.repoPathPlaceholder")}
                aria-label={t("teams.projectSpace.resources.repoPathPlaceholder")}
                className="min-w-[200px] flex-1"
              />
              <Button variant="secondary" onClick={() => void chooseRepoDirectory()}>
                {t("teams.projectSpace.resources.chooseDirectory", { defaultValue: "选择本地目录" })}
              </Button>
              <Button variant="secondary" onClick={addRepo}>
                {t("teams.projectSpace.resources.addRepo")}
              </Button>
            </div>
            {repoError ? (
              <p role="alert" className="text-xs text-rose-500 dark:text-rose-400">
                {repoError}
              </p>
            ) : null}
          </div>
        </FormRow>
      ) : null}

      {showEnv ? (
        <FormRow
          layout="stack"
          label={t("teams.projectSpace.resources.cloudTitle")}
          description={t("teams.projectSpace.resources.cloudHint")}
        >
          <div className="space-y-3">
            {envEntries.length > 0 ? (
              <ul className="divide-y divide-border-muted overflow-hidden rounded-lg border border-border bg-surface-card/45">
                {envEntries.map(([key, value]) => (
                  <li
                    key={key}
                    className="flex items-center gap-2.5 px-3 py-2 font-mono text-[12px]"
                  >
                    <span className="shrink-0 font-medium text-text-primary">{key}</span>
                    <span className="min-w-0 flex-1 truncate text-text-muted">
                      {formatEnvValue(value)}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => removeEnv(key)}>
                      {t("teams.projectSpace.resources.removeEnv")}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="text"
                mono
                value={newEnvKey}
                onChange={(e) => setNewEnvKey(e.target.value)}
                placeholder={t("teams.projectSpace.resources.cloudKeyPlaceholder")}
                aria-label={t("teams.projectSpace.resources.cloudKeyPlaceholder")}
                className="min-w-[160px] flex-1"
              />
              <Input
                type="text"
                mono
                value={newEnvValue}
                onChange={(e) => setNewEnvValue(e.target.value)}
                placeholder={t("teams.projectSpace.resources.cloudValPlaceholder")}
                aria-label={t("teams.projectSpace.resources.cloudValPlaceholder")}
                className="min-w-[160px] flex-1"
              />
              <Button variant="secondary" onClick={addEnv}>
                {t("teams.projectSpace.resources.addEnv")}
              </Button>
            </div>
            {secretError ? (
              <p role="alert" className="text-xs text-rose-500 dark:text-rose-400">
                {secretError}
              </p>
            ) : null}
          </div>
        </FormRow>
      ) : null}

      <div className="flex items-center justify-between gap-3 bg-surface-card/35 px-4 py-3">
        <div className="min-w-0 flex-1">
          {saveError ? (
            <p role="alert" className="text-xs text-rose-500 dark:text-rose-400">
              {saveError}
            </p>
          ) : null}
        </div>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </div>
    </SettingsGroupCard>
  );
}
