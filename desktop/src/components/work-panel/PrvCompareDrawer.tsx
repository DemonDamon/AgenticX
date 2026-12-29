export type CompareStepStatus = "matched" | "drifted" | "failed" | "missing" | "extra";

export type PrvCompareStepItem = {
  step_index: number;
  status: CompareStepStatus;
  reason?: string;
  baseline_action?: string | null;
  acceptance_action?: string | null;
  baseline_target_label?: string | null;
  acceptance_target_label?: string | null;
  baseline_verify_status?: string | null;
  acceptance_verify_status?: string | null;
  visual_diff?: number | null;
};

export type PrvCompareReport = {
  baseline_run_id: string;
  acceptance_run_id: string;
  baseline_step_count: number;
  acceptance_step_count: number;
  matched_count: number;
  pass_rate: number;
  overall_status: string;
  items: PrvCompareStepItem[];
  visual_diff_threshold?: number;
};

export type PrvCompareDrawerProps = {
  open: boolean;
  report: PrvCompareReport | null;
  compareHtmlUrl?: string;
  compareJsonPath?: string;
  compareHtmlPath?: string;
  onClose: () => void;
};

function assertNever(value: never): never {
  throw new Error(`unexpected compare step status: ${String(value)}`);
}

export function compareStepStatusLabel(status: CompareStepStatus): string {
  switch (status) {
    case "matched":
      return "matched";
    case "drifted":
      return "drifted";
    case "failed":
      return "failed";
    case "missing":
      return "missing";
    case "extra":
      return "extra";
    default:
      return assertNever(status);
  }
}

function compareStepBadgeClass(status: CompareStepStatus): string {
  switch (status) {
    case "matched":
      return "bg-status-success/20 text-text-strong";
    case "drifted":
      return "bg-status-warning/20 text-text-strong";
    case "failed":
      return "bg-status-error/20 text-text-strong";
    case "missing":
      return "bg-surface-hover text-text-muted";
    case "extra":
      return "bg-surface-hover text-text-muted";
    default:
      return assertNever(status);
  }
}

function formatPassRate(passRate: number): string {
  const pct = Number.isFinite(passRate) ? Math.round(passRate * 100) : 0;
  return `${pct}%`;
}

export function PrvCompareDrawer({
  open,
  report,
  compareHtmlUrl,
  compareJsonPath,
  compareHtmlPath,
  onClose,
}: PrvCompareDrawerProps) {
  if (!open || !report) return null;

  return (
    <div className="pointer-events-auto fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4">
      <div className="flex max-h-[84vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-surface-popover text-text-strong shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <div className="text-[13px] font-medium">需求 PRV 与验收实录并排对比</div>
            <div className="mt-1 text-[12px] text-text-muted">
              通过率 <span className="text-text-strong">{formatPassRate(report.pass_rate)}</span>
              <span className="mx-1.5">·</span>
              {report.overall_status}
            </div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="mb-2 grid grid-cols-2 gap-2 text-[11px] text-text-muted">
            <div>需求 PRV</div>
            <div>验收实录</div>
          </div>
          <ul className="space-y-2">
            {report.items.map((item) => (
              <li
                key={item.step_index}
                className="grid grid-cols-2 gap-2 rounded-lg border border-border px-3 py-2"
              >
                <div>
                  <div className="text-[12px] text-text-strong">
                    {item.baseline_target_label || `步骤 ${item.step_index}`}
                  </div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    {item.baseline_action || "—"}
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[12px] text-text-strong">
                      {item.acceptance_target_label || `步骤 ${item.step_index}`}
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${compareStepBadgeClass(item.status)}`}
                    >
                      {compareStepStatusLabel(item.status)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    {item.acceptance_action || item.reason || "—"}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {(compareHtmlPath || compareJsonPath || compareHtmlUrl) && (
            <div className="mt-3 space-y-1 text-[11px] text-text-muted">
              {compareHtmlPath ? <div>报告路径：{compareHtmlPath}</div> : null}
              {compareJsonPath ? <div>JSON 路径：{compareJsonPath}</div> : null}
              {compareHtmlUrl ? (
                <a
                  className="text-text-strong underline"
                  href={compareHtmlUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  打开离线对比页
                </a>
              ) : null}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
          <button
            type="button"
            className="rounded-lg border border-border bg-surface-hover px-3 py-1.5 text-[12px] text-text-strong"
            onClick={onClose}
          >
            关闭
          </button>
          {compareHtmlPath ? (
            <button
              type="button"
              className="rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 py-1.5 text-[12px] text-[var(--ui-btn-primary-fg,#fff)]"
              onClick={() => {
                void window.agenticxDesktop?.shellOpenPath?.(compareHtmlPath);
              }}
            >
              查看报告
            </button>
          ) : compareHtmlUrl ? (
            <a
              className="rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 py-1.5 text-[12px] text-[var(--ui-btn-primary-fg,#fff)]"
              href={compareHtmlUrl}
              target="_blank"
              rel="noreferrer"
            >
              查看报告
            </a>
          ) : (
            <button
              type="button"
              className="rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 py-1.5 text-[12px] text-[var(--ui-btn-primary-fg,#fff)]"
              onClick={onClose}
            >
              完成
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
