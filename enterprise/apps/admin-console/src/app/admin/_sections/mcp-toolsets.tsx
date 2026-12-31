"use client";

import { adminFetch } from "../../../lib/admin-client-auth";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  toast,
} from "@agenticx/ui";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

type Candidate = {
  sourceServerId: string;
  sourceServerName: string;
  sourceVersionId: string | null;
  sourceToolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

type ItemDraft = Candidate & { publicName: string; tags: string; enabled: boolean };

type ToolsetRow = {
  id: string;
  name: string;
  displayName: string;
  returnMode: string;
  returnTags: string[];
  status: "active" | "disabled";
  sourceChanged: boolean;
  items: Array<{
    sourceServerId: string;
    sourceServerName: string;
    sourceVersionId: string | null;
    sourceToolName: string;
    publicName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    tags: string[];
    enabled: boolean;
  }>;
};

const MODES = [
  { id: "search", labelKey: "modeSearch" },
  { id: "full", labelKey: "modeFull" },
  { id: "tag", labelKey: "modeTag" },
] as const;

export default function McpToolsetsSection() {
  const t = useTranslations("pages.admin.mcpToolsets");
  const [rows, setRows] = useState<ToolsetRow[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [returnMode, setReturnMode] = useState<(typeof MODES)[number]["id"]>("search");
  const [returnTags, setReturnTags] = useState("");
  const [items, setItems] = useState<ItemDraft[]>([]);

  const load = useCallback(async () => {
    const [listRes, candRes] = await Promise.all([
      adminFetch("/api/admin/mcp-toolsets", { cache: "no-store" }),
      adminFetch("/api/admin/mcp-toolsets?candidates=1", { cache: "no-store" }),
    ]);
    const listBody = await listRes.json();
    const candBody = await candRes.json();
    setRows(Array.isArray(listBody?.data?.toolsets) ? listBody.data.toolsets : []);
    setCandidates(Array.isArray(candBody?.data?.candidates) ? candBody.data.candidates : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedKeys = useMemo(
    () => new Set(items.map((item) => `${item.sourceServerId}:${item.sourceToolName}`)),
    [items],
  );

  function resetForm() {
    setEditingId(null);
    setName("");
    setDisplayName("");
    setReturnMode("search");
    setReturnTags("");
    setItems([]);
  }

  function startCreate() {
    resetForm();
    setOpen(true);
  }

  function startEdit(row: ToolsetRow) {
    setEditingId(row.id);
    setName(row.name);
    setDisplayName(row.displayName);
    setReturnMode(row.returnMode === "full" || row.returnMode === "tag" ? row.returnMode : "search");
    setReturnTags((row.returnTags || []).join(","));
    setItems(
      row.items.map((item) => ({
        sourceServerId: item.sourceServerId,
        sourceServerName: item.sourceServerName,
        sourceVersionId: item.sourceVersionId,
        sourceToolName: item.sourceToolName,
        description: item.description,
        inputSchema: item.inputSchema,
        publicName: item.publicName,
        tags: (item.tags || []).join(","),
        enabled: item.enabled,
      })),
    );
    setOpen(true);
  }

  function toggleCandidate(candidate: Candidate) {
    const key = `${candidate.sourceServerId}:${candidate.sourceToolName}`;
    if (selectedKeys.has(key)) {
      setItems((prev) => prev.filter((item) => `${item.sourceServerId}:${item.sourceToolName}` !== key));
      return;
    }
    setItems((prev) => [
      ...prev,
      { ...candidate, publicName: candidate.sourceToolName, tags: "", enabled: true },
    ]);
  }

  async function save() {
    const payload = {
      name,
      displayName,
      returnMode,
      returnTags: returnTags
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      status: "active" as const,
      items: items.map((item) => ({
        sourceServerId: item.sourceServerId,
        sourceServerName: item.sourceServerName,
        sourceVersionId: item.sourceVersionId,
        sourceToolName: item.sourceToolName,
        publicName: item.publicName,
        description: item.description,
        inputSchema: item.inputSchema,
        tags: item.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        enabled: item.enabled,
      })),
    };
    const res = await adminFetch(editingId ? `/api/admin/mcp-toolsets/${editingId}` : "/api/admin/mcp-toolsets", {
      method: editingId ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      toast.error(body?.message || t("saveFailed"));
      return;
    }
    toast.success(t("saved"));
    setOpen(false);
    await load();
  }

  async function toggleStatus(row: ToolsetRow) {
    const res = await adminFetch(`/api/admin/mcp-toolsets/${row.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: row.status === "active" ? "disabled" : "active" }),
    });
    const body = await res.json();
    if (!res.ok) {
      toast.error(body?.message || t("saveFailed"));
      return;
    }
    await load();
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex justify-end">
        <Button onClick={startCreate}>
          <Plus className="mr-2 h-4 w-4" />
          {t("create")}
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("list")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : null}
          {rows.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
              <div>
                <div className="font-medium">{row.displayName || row.name}</div>
                <div className="text-sm text-muted-foreground">
                  {row.name} · {row.returnMode === "full" ? t("modeFull") : row.returnMode === "tag" ? t("modeTag") : t("modeSearch")}
                </div>
                {row.sourceChanged ? <div className="text-sm text-amber-600">{t("sourceChanged")}</div> : null}
              </div>
              <div className="flex items-center gap-2">
                <Badge>{row.status === "active" ? t("enabled") : t("disabled")}</Badge>
                <Button size="sm" variant="outline" onClick={() => startEdit(row)}>
                  {t("edit")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void toggleStatus(row)}>
                  {row.status === "active" ? t("disable") : t("enable")}
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? t("edit") : t("create")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>{t("name")}</Label>
              <Input value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div>
              <Label>{t("displayName")}</Label>
              <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
            </div>
            <div>
              <Label>{t("returnMode")}</Label>
              <select
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={returnMode}
                onChange={(event) => setReturnMode(event.target.value as (typeof MODES)[number]["id"])}
              >
                {MODES.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {t(mode.labelKey)}
                  </option>
                ))}
              </select>
            </div>
            {returnMode === "tag" ? (
              <div>
                <Label>{t("returnTags")}</Label>
                <Input value={returnTags} onChange={(event) => setReturnTags(event.target.value)} />
              </div>
            ) : null}
            <div>
              <Label>{t("pickTools")}</Label>
              <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
                {candidates.map((candidate) => {
                  const key = `${candidate.sourceServerId}:${candidate.sourceToolName}`;
                  return (
                    <label key={key} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={selectedKeys.has(key)} onChange={() => toggleCandidate(candidate)} />
                      <span>
                        {candidate.sourceServerName}/{candidate.sourceToolName}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            {items.map((item, index) => (
              <div key={`${item.sourceServerId}:${item.sourceToolName}`} className="grid gap-2 rounded-md border p-2">
                <div className="text-sm text-muted-foreground">
                  {item.sourceServerName}/{item.sourceToolName}
                </div>
                <div>
                  <Label>{t("publicName")}</Label>
                  <Input
                    value={item.publicName}
                    onChange={(event) =>
                      setItems((prev) => prev.map((row, i) => (i === index ? { ...row, publicName: event.target.value } : row)))
                    }
                  />
                </div>
                <div>
                  <Label>{t("tags")}</Label>
                  <Input
                    value={item.tags}
                    onChange={(event) =>
                      setItems((prev) => prev.map((row, i) => (i === index ? { ...row, tags: event.target.value } : row)))
                    }
                  />
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void save()}>{t("save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
