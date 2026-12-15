import { useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Panel } from "../ds/Panel";
import { SETTINGS_HINT_CLASS, SETTINGS_LABEL_CLASS } from "../ds/settings-typography";
import {
  UPDATE_METADATA_URL,
  checkForUpdate,
  checkForUpdateFromUrl,
  currentAppVersion,
  describeVersionCheckResult,
  type UpdateMetadataFetcher,
  type VersionCheckPrompt,
  type VersionCheckResult,
} from "../../update/version-check";

/**
 * ED-060 版本检查提示卡（设置 → 通用）：用户点「检查更新」后按三态呈现结论；
 * 有新版本时仅提供手动下载入口，永不自动替换/安装（2026-12-15 窄口径决策）。
 */
export function UpdatePromptView(props: {
  currentVersionLabel: string;
  checking: boolean;
  prompt: VersionCheckPrompt | null;
  onCheck: () => void;
}) {
  const { currentVersionLabel, checking, prompt, onCheck } = props;
  return (
    <Panel title="版本更新">
      <div className="flex flex-col gap-3">
        <div className="flex min-h-14 items-center justify-between gap-6 py-1">
          <div>
            <div className={SETTINGS_LABEL_CLASS}>当前版本</div>
            <div className={`mt-0.5 ${SETTINGS_HINT_CLASS}`}>{currentVersionLabel}</div>
          </div>
          <button
            type="button"
            onClick={onCheck}
            disabled={checking}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-card-strong px-3 py-1.5 text-[12.5px] font-medium text-text-strong transition hover:text-text-primary disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} aria-hidden="true" />
            {checking ? "正在检查更新…" : "检查更新"}
          </button>
        </div>
        {prompt ? (
          <div className="flex flex-col gap-1.5 border-t border-border pt-3">
            <div className={SETTINGS_LABEL_CLASS}>{prompt.title}</div>
            <p className={SETTINGS_HINT_CLASS}>{prompt.body}</p>
            {prompt.downloadUrl ? (
              <a
                href={prompt.downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-surface-card-strong px-3 py-1.5 text-[12.5px] font-medium text-text-strong transition hover:text-text-primary"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                手动下载新版本
              </a>
            ) : null}
          </div>
        ) : (
          <p className={`${SETTINGS_HINT_CLASS} border-t border-border pt-3`}>
            点击「检查更新」获取远端版本信息；发现新版本时将提示手动下载，不会自动替换当前版本。
          </p>
        )}
      </div>
    </Panel>
  );
}

export function UpdatePromptCard(props: {
  metadataUrl?: string;
  fetchMetadata?: UpdateMetadataFetcher;
}) {
  const metadataUrl = props.metadataUrl ?? UPDATE_METADATA_URL;
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<VersionCheckResult | null>(null);

  const handleCheck = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const next = props.fetchMetadata
        ? await checkForUpdate({ fetchMetadata: props.fetchMetadata })
        : await checkForUpdateFromUrl({ metadataUrl });
      setResult(next);
    } finally {
      setChecking(false);
    }
  };

  return (
    <UpdatePromptView
      currentVersionLabel={currentAppVersion()}
      checking={checking}
      prompt={result ? describeVersionCheckResult(result) : null}
      onCheck={() => void handleCheck()}
    />
  );
}
