import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderGit2 } from "lucide-react";
import { getTeam, updateTeam } from "../teams/api";

type Props = {
  teamId: string;
  teamName: string;
  apiToken: string;
  onBoundRepo?: (path: string) => void;
  onDismiss?: () => void;
};

export function ProjectOnboardingCard({ teamId, teamName, apiToken, onBoundRepo, onDismiss }: Props) {
  const { t } = useTranslation("common");
  const [dismissed, setDismissed] = useState(false);
  const [boundPath, setBoundPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (dismissed) return null;

  const handleSkip = () => {
    setDismissed(true);
    onDismiss?.();
  };

  const handleBind = async () => {
    if (busy || boundPath) return;
    setBusy(true);
    setError("");
    try {
      const picked = await window.agenticxDesktop.chooseDirectory();
      if (!picked.ok || picked.canceled || !picked.path) return;
      const dirPath = picked.path;
      const detail = await getTeam(apiToken, teamId);
      const existing = detail.team?.repo_bindings ?? [];
      const deduped = existing.filter((item) => item.path !== dirPath);
      await updateTeam(apiToken, teamId, {
        repo_bindings: [...deduped, { path: dirPath, kind: "local" }],
      });
      setBoundPath(dirPath);
      onBoundRepo?.(dirPath);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : t("projectOnboarding.bindFailed", { defaultValue: "关联目录失败，请重试。" }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="mt-2 w-full max-w-[560px] rounded-xl border border-border bg-surface-card p-4 shadow-sm"
      data-testid="project-onboarding-card"
    >
      <div className="text-[11px] font-medium uppercase tracking-wide text-text-faint">
        {t("projectOnboarding.kicker", { defaultValue: "项目 {{name}}", name: teamName })}
      </div>
      {boundPath ? (
        <div className="mt-3 flex items-center gap-2 text-[13px] text-text-strong">
          <span className="h-2 w-2 shrink-0 rounded-full bg-status-success" aria-hidden />
          <span>
            {t("projectOnboarding.bound", { defaultValue: "已关联目录：" })}
            <code className="font-mono text-[12px]">{boundPath}</code>
          </span>
        </div>
      ) : (
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-lg bg-surface-hover px-4 py-2 text-[13px] font-medium text-text-strong transition-colors hover:bg-surface-card-strong disabled:opacity-60"
            disabled={busy}
            onClick={() => void handleBind()}
          >
            <FolderGit2 className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
            {t("projectOnboarding.bindRepo", { defaultValue: "关联代码仓库 / 本地目录" })}
          </button>
        </div>
      )}
      {error ? <div className="mt-2 text-center text-[12px] text-status-error">{error}</div> : null}
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[12px] text-text-faint">
          {t("projectOnboarding.hint", { defaultValue: "有别的想法？也可以直接在输入框告诉我。" })}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-md px-2 py-1 text-[12px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
          onClick={handleSkip}
        >
          {t("projectOnboarding.skip", { defaultValue: "跳过" })}
        </button>
      </div>
    </div>
  );
}
