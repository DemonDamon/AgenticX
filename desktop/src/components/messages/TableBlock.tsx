import type { ReactNode } from "react";
import { useContext, useRef, useState } from "react";
import { Copy, Check, Download, FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HoverTip } from "../ds/HoverTip";
import { MarkdownContext } from "./markdown-components";
import {
  extractTableRows,
  rowsToCsv,
  rowsToMarkdown,
  rowsToTsv,
  triggerBlobDownload,
} from "../../utils/markdown-table-export";

type Props = {
  children: ReactNode;
  className?: string;
};

export function TableBlock({ children, className, ...rest }: Props & Record<string, unknown>) {
  const { t } = useTranslation("chat");
  const { isStreaming } = useContext(MarkdownContext);
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState<"tsv" | "md" | null>(null);

  const readRows = () => {
    if (!tableRef.current) return [] as string[][];
    return extractTableRows(tableRef.current);
  };

  const copyText = async (kind: "tsv" | "md", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // Clipboard may be unavailable in some Electron contexts.
    }
  };

  const handleCopyTsv = async () => {
    const rows = readRows();
    if (rows.length === 0) return;
    await copyText("tsv", rowsToTsv(rows));
  };

  const handleCopyMarkdown = async () => {
    const rows = readRows();
    if (rows.length === 0) return;
    await copyText("md", rowsToMarkdown(rows));
  };

  const handleDownload = () => {
    const rows = readRows();
    if (rows.length === 0) return;
    const csv = rowsToCsv(rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    triggerBlobDownload(blob, `table-${Date.now()}.csv`);
  };

  return (
    <div className="agx-table-block group/table relative my-3 w-full max-w-full">
      {!isStreaming && (
        <div className="pointer-events-none absolute right-1 top-1 z-10 flex items-center gap-0.5 rounded-lg border border-border bg-surface-popover/95 px-1 py-0.5 text-text-muted opacity-0 shadow-sm backdrop-blur-md transition-opacity duration-150 group-hover/table:pointer-events-auto group-hover/table:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
          <HoverTip label={t("table.copyTable")}>
            <button
              type="button"
              onClick={() => void handleCopyTsv()}
              className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-surface-hover hover:text-text-strong"
            >
              {copied === "tsv" ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
            </button>
          </HoverTip>
          <HoverTip label={t("table.copyMarkdown")}>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-surface-hover hover:text-text-strong"
            >
              {copied === "md" ? <Check size={12} className="text-emerald-400" /> : <FileText size={12} />}
            </button>
          </HoverTip>
          <HoverTip label={t("table.downloadCsv")}>
            <button
              type="button"
              onClick={handleDownload}
              className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-surface-hover hover:text-text-strong"
            >
              <Download size={12} />
            </button>
          </HoverTip>
        </div>
      )}
      <div className="max-w-full overflow-x-auto">
        <table ref={tableRef} className={className} {...rest}>
          {children}
        </table>
      </div>
    </div>
  );
}
