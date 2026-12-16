import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { Panel } from "../../ds/Panel";
import type { KBApi, QAPairRecord } from "./api";
import { KB_FIELD_BASE } from "./kb-field-classes";
import { i18n } from "../../../i18n/i18n";

function st(key: string, opts?: Record<string, unknown>): string {
  return String(i18n.t(key, { ns: "settings", ...(opts ?? {}) }));
}

type Props = {
  api: KBApi;
};

export function QAPairsPanel({ api }: Props) {
  const [pairs, setPairs] = useState<QAPairRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importFailed, setImportFailed] = useState<{ index: number; error: string }[]>([]);

  const reload = useCallback(async () => {
    try {
      const rows = await api.listQAPairs();
      setPairs(rows);
      setError(null);
    } catch (exc) {
      setError(String((exc as Error).message ?? exc));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function addPair() {
    setAdding(true);
    setError(null);
    try {
      const pair = await api.addQAPair(question.trim(), answer.trim());
      setPairs((prev) => [pair, ...prev]);
      setQuestion("");
      setAnswer("");
    } catch (exc) {
      setError(String((exc as Error).message ?? exc));
    } finally {
      setAdding(false);
    }
  }

  async function removePair(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      await api.deleteQAPair(id);
      setPairs((prev) => prev.filter((p) => p.id !== id));
    } catch (exc) {
      setError(String((exc as Error).message ?? exc));
    } finally {
      setDeletingId(null);
    }
  }

  async function importPairs() {
    setImporting(true);
    setError(null);
    setImportNotice(null);
    setImportFailed([]);
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch (exc) {
      setError(st("knowledge.qaImportParseFailed", { reason: String((exc as Error).message ?? exc) }));
      setImporting(false);
      return;
    }
    if (!Array.isArray(parsed)) {
      setError(st("knowledge.qaImportNotArray"));
      setImporting(false);
      return;
    }
    try {
      const result = await api.importQAPairs(
        parsed as { question: string; answer: string }[],
      );
      setImportNotice(
        st("knowledge.qaImportResult", { created: result.created, failed: result.failed.length }),
      );
      setImportFailed(result.failed ?? []);
      if (result.created > 0) {
        setImportText("");
      }
      await reload();
    } catch (exc) {
      setError(String((exc as Error).message ?? exc));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-3">
      {error ? (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      ) : null}

      <Panel title={st("knowledge.qaAddTitle")}>
        <div className="space-y-2">
          <input
            className={`${KB_FIELD_BASE} w-full`}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={st("knowledge.qaQuestionPh")}
          />
          <textarea
            className={`${KB_FIELD_BASE} w-full`}
            rows={3}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={st("knowledge.qaAnswerPh")}
          />
          <div className="flex justify-end">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
              disabled={adding || !question.trim() || !answer.trim()}
              onClick={() => void addPair()}
            >
              {adding ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              {st("knowledge.qaAdd")}
            </button>
          </div>
        </div>
      </Panel>

      <Panel
        title={st("knowledge.qaListTitle", { count: pairs.length })}
        actions={
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs"
            onClick={() => void reload()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {st("knowledge.refresh")}
          </button>
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-text-subtle">
            <Loader2 className="h-4 w-4 animate-spin" /> {st("knowledge.loading")}
          </div>
        ) : pairs.length === 0 ? (
          <div className="text-sm text-text-subtle">{st("knowledge.qaEmpty")}</div>
        ) : (
          <ul className="divide-y divide-border">
            {pairs.map((pair) => (
              <li key={pair.id} className="flex min-w-0 items-start gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="truncate font-medium" title={pair.question}>
                    {pair.question}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-text-subtle" title={pair.answer}>
                    {pair.answer}
                  </div>
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded border border-border px-2 py-1 text-xs text-rose-600 disabled:opacity-50"
                  onClick={() => void removePair(pair.id)}
                  disabled={deletingId === pair.id}
                  title={st("knowledge.deleteTitle")}
                >
                  {deletingId === pair.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={st("knowledge.qaImportTitle")}>
        <div className="space-y-2">
          <textarea
            className={`${KB_FIELD_BASE} w-full font-mono text-xs`}
            rows={6}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={st("knowledge.qaImportPh")}
          />
          {importNotice ? (
            <div className="text-xs text-text-subtle">{importNotice}</div>
          ) : null}
          {importFailed.length > 0 ? (
            <ul className="space-y-1 text-xs text-rose-600 dark:text-rose-400">
              {importFailed.map((f) => (
                <li key={f.index}>
                  #{f.index}: {f.error}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex justify-end">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
              disabled={importing || !importText.trim()}
              onClick={() => void importPairs()}
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {st("knowledge.qaImportBtn")}
            </button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
