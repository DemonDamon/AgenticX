"use client";
import { adminFetch, adminFetchOrTimeout } from "../../lib/admin-client-auth";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { AuditEvent } from "@agenticx/core-api";
import {
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  CardContent,
  DataTable,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@agenticx/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { Copy, FileWarning, Filter, Inbox, RefreshCcw, Search, ShieldAlert, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { auditListLoadPolicy } from "./audit-list-load";
import { buildTaskTimeline } from "../../lib/task-timeline";
import { AlertChannelsCard } from "./alert-channels-card";
import { ModerationCard } from "./moderation-card";
import { SecurityIncidentsCard } from "./security-incidents-card";

const AUDIT_EVENT_TYPE_OPTIONS = [
  { value: "", label: "全部" },
  { value: "desktop_agent_action", label: "桌面智能体操作" },
  { value: "mcp_tool_call", label: "mcp_tool_call" },
] as const;

function desktopAuditEventLabel(eventType: string): string {
  if (eventType === "desktop_agent_action") return "桌面智能体操作";
  return eventType;
}

type QueryResult = {
  total: number;
  items: AuditEvent[];
  chain_valid: boolean;
  chain_error_at?: string;
  chain_error_reason?: string;
};

type TraceSpanRow = {
  step_no: number;
  step_kind: string;
  status: string;
  model: string | null;
  total_tokens: number;
  duration_ms: number;
  error_message: string | null;
};

type TracePanelState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "forbidden" }
  | { status: "not_found" }
  | { status: "error"; message: string }
  | { status: "ok"; spans: TraceSpanRow[] };

function AuditPageContent({ embedded = false }: { embedded?: boolean }) {
  const t = useTranslations("pages.ops.audit");
  const ts = useTranslations("shell");
  const tc = useTranslations("common");
  const searchParams = useSearchParams();
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const [chainValid, setChainValid] = useState(true);
  const [chainError, setChainError] = useState<{ at?: string; reason?: string } | null>(null);
  const [traceId, setTraceId] = useState(() => searchParams.get("trace_id")?.trim() ?? "");
  const [sessionId, setSessionId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [userId, setUserId] = useState("");
  const [model, setModel] = useState("");
  const [policyHit, setPolicyHit] = useState("");
  const [eventType, setEventType] = useState("");
  const [crossBorderOnly, setCrossBorderOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tracePanel, setTracePanel] = useState<TracePanelState>({ status: "idle" });

  const [chainFull, setChainFull] = useState<{
    valid: boolean;
    at?: string;
    reason?: string;
    scanned?: number;
    verification?: "full" | "partial";
    verified?: number;
    legacy_unverified?: number;
  } | null>(null);
  const [chainVerifyState, setChainVerifyState] = useState<"idle" | "pending" | "done" | "failed">("idle");

  const loadChainVerify = useCallback(async () => {
    setChainVerifyState("pending");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await adminFetch("/api/audit/chain-verify", { signal: controller.signal });
      if (!response.ok) {
        setChainFull(null);
        setChainVerifyState("failed");
        return;
      }
      const payload = (await response.json()) as {
        data?: {
          valid: boolean;
          at?: string;
          reason?: string;
          scanned: number;
          verification?: "full" | "partial";
          verified?: number;
          legacy_unverified?: number;
        };
      };
      if (!payload.data) {
        setChainFull(null);
        setChainVerifyState("failed");
        return;
      }
      setChainFull(payload.data);
      setChainVerifyState("done");
    } catch {
      setChainFull(null);
      setChainVerifyState("failed");
    } finally {
      window.clearTimeout(timer);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await adminFetchOrTimeout(
        "/api/audit/query",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            trace_id: traceId || undefined,
            session_id: sessionId || undefined,
            task_id: taskId || undefined,
            user_id: userId || undefined,
            model: model || undefined,
            policy_hit: policyHit || undefined,
            event_type: eventType || undefined,
            cross_border: crossBorderOnly ? true : undefined,
          }),
        },
        15_000,
      );
      const payload = (await response.json()) as { code?: string; data?: QueryResult; message?: string };
      if (!response.ok) {
        throw new Error(payload.message || t("toast.loadFailed"));
      }
      const data = payload.data;
      const items = data?.items ?? [];
      setItems(items);
      setChainValid(data?.chain_valid ?? true);
      setChainError(
        data?.chain_valid
          ? null
          : {
              at: data?.chain_error_at,
              reason: data?.chain_error_reason,
            }
      );
      const policy = auditListLoadPolicy(items.length);
      if (policy.immediateChain) {
        setChainFull(policy.immediateChain);
        setChainVerifyState("done");
      } else if (policy.requestFullChainVerify) {
        setChainFull(null);
        void loadChainVerify();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toast.loadFailed"));
      setChainVerifyState("failed");
    } finally {
      setLoading(false);
    }
  }, [traceId, sessionId, taskId, userId, model, policyHit, eventType, crossBorderOnly, loadChainVerify, t]);

  useEffect(() => {
    const fromQuery = searchParams.get("trace_id")?.trim() ?? "";
    if (fromQuery) setTraceId(fromQuery);
  }, [searchParams]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setTracePanel({ status: "idle" });
  }, [selected?.id]);

  const loadTraceDetail = useCallback(
    async (id: string) => {
      setTracePanel({ status: "loading" });
      try {
        const response = await adminFetch(`/api/agent-traces?trace_id=${encodeURIComponent(id)}`);
        if (response.status === 401 || response.status === 403) {
          setTracePanel({ status: "forbidden" });
          return;
        }
        if (response.status === 404) {
          setTracePanel({ status: "not_found" });
          return;
        }
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { message?: string };
          setTracePanel({
            status: "error",
            message: payload.message ?? t("detail.traceLoadFailed"),
          });
          return;
        }
        const payload = (await response.json()) as {
          data?: { spans?: TraceSpanRow[] };
        };
        const spans = Array.isArray(payload.data?.spans) ? payload.data.spans : [];
        setTracePanel({ status: "ok", spans });
      } catch (error) {
        setTracePanel({
          status: "error",
          message: error instanceof Error ? error.message : t("detail.traceLoadFailed"),
        });
      }
    },
    [t],
  );

  const handleExport = async () => {
    const response = await adminFetch("/api/audit/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        trace_id: traceId || undefined,
        session_id: sessionId || undefined,
        user_id: userId || undefined,
        model: model || undefined,
        policy_hit: policyHit || undefined,
        event_type: eventType || undefined,
        cross_border: crossBorderOnly ? true : undefined,
      }),
    });
    const csv = await response.text();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `audit-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success(t("exportSuccess", { count: items.length }));
  };

  const columns = useMemo<ColumnDef<AuditEvent>[]>(
    () => [
      {
        accessorKey: "event_time",
        header: t("columns.time"),
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">{row.original.event_time}</span>
        ),
      },
      {
        accessorKey: "event_type",
        header: t("columns.event"),
        cell: ({ row }) => (
          <span className="font-medium">{desktopAuditEventLabel(row.original.event_type)}</span>
        ),
      },
      {
        accessorKey: "user_id",
        header: t("columns.user"),
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[10px] font-semibold text-primary">
              {row.original.user_id?.slice(0, 1)?.toUpperCase() ?? "?"}
            </span>
            <span className="truncate text-sm">{row.original.user_id ?? "—"}</span>
          </div>
        ),
      },
      {
        accessorKey: "model",
        header: t("columns.model"),
        cell: ({ row }) =>
          row.original.model ? (
            <Badge variant="soft" className="font-mono text-[10px]">
              {row.original.model}
            </Badge>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "cross_border",
        header: t("columns.crossBorder"),
        cell: ({ row }) =>
          row.original.cross_border ? (
            <Badge variant="warning" className="font-mono text-[10px]">
              {row.original.src_region ?? "?"}→{row.original.dst_region ?? "?"}
            </Badge>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "policies_hit",
        header: t("columns.policy"),
        cell: ({ row }) => {
          const count = row.original.policies_hit?.length ?? 0;
          if (count === 0) {
            return (
              <Badge variant="success" className="gap-1">
                <ShieldCheck className="h-3 w-3" />
                {t("compliant")}
              </Badge>
            );
          }
          return (
            <Badge variant="destructive" className="gap-1">
              <ShieldAlert className="h-3 w-3" />
              {t("hit")} {count}
            </Badge>
          );
        },
      },
    ],
    [t]
  );

  const activeFilters = useMemo(() => {
    const list = [];
    if (traceId) list.push({ id: "trace", label: `${t("filterLabels.trace")}${traceId}`, onRemove: () => setTraceId("") });
    if (sessionId) list.push({ id: "session", label: `${t("filterLabels.session")}${sessionId}`, onRemove: () => setSessionId("") });
    if (userId) list.push({ id: "user", label: `${t("filterLabels.user")}${userId}`, onRemove: () => setUserId("") });
    if (model) list.push({ id: "model", label: `${t("filterLabels.model")}${model}`, onRemove: () => setModel("") });
    if (policyHit) list.push({ id: "policy", label: `${t("filterLabels.policy")}${policyHit}`, onRemove: () => setPolicyHit("") });
    if (eventType) {
      list.push({
        id: "event-type",
        label: desktopAuditEventLabel(eventType),
        onRemove: () => setEventType(""),
      });
    }
    if (crossBorderOnly) list.push({ id: "cross", label: t("filterLabels.cross"), onRemove: () => setCrossBorderOnly(false) });
    return list;
  }, [traceId, sessionId, userId, model, policyHit, eventType, crossBorderOnly, t]);

  const headerChainOk = chainFull != null ? chainFull.valid : chainValid;
  const headerChainPartial = chainFull?.valid === true && chainFull.verification === "partial";
  const headerChainAt =
    chainFull != null && !chainFull.valid ? chainFull.at : chainFull == null && !chainValid ? chainError?.at : undefined;

  const headerDescription = useMemo(() => {
    const prefix = t("description.count", { count: items.length });
    if (chainFull != null) {
      const chainPart = chainFull.valid
        ? headerChainPartial
          ? t("description.chainPartial", { count: chainFull.legacy_unverified ?? 0 })
          : t("description.chainOk")
        : `${t("description.chainFail")}${chainFull.reason ? `（${chainFull.reason}）` : ""}`;
      return `${prefix} ${chainPart} · ${t("description.scanned", { count: chainFull.scanned ?? 0 })}`;
    }
    if (chainVerifyState === "pending") {
      return `${prefix} ${t("description.chainLoading")}`;
    }
    if (chainVerifyState === "failed") {
      return `${prefix} ${t("description.chainUnavailable")}`;
    }
    if (chainValid) {
      return prefix;
    }
    return `${prefix} ${t("description.pageChainFail")}${chainError?.reason ? `（${chainError.reason}）` : ""}`;
  }, [items.length, chainFull, chainValid, chainError, chainVerifyState, t]);

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          embedded ? undefined : (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href="/dashboard">{ts("adminLabel")}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{t("breadcrumbAudit")}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          )
        }
        title={embedded ? null : t("title")}
        description={embedded ? undefined : headerDescription}
        actions={
          <>
            <Badge variant={headerChainOk ? (headerChainPartial ? "warning" : "success") : "destructive"} className="gap-1">
              <ShieldCheck className="h-3 w-3" />
              {headerChainOk ? (headerChainPartial ? t("chainPartial") : t("chainOk")) : t("chainBad")}
            </Badge>
            {!headerChainOk && headerChainAt ? (
              <Badge variant="warning" className="font-mono text-[10px]">
                {headerChainAt}
              </Badge>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCcw />
              {t("refresh")}
            </Button>
          </>
        }
      />

      <AlertChannelsCard />

      <ModerationCard />

      <SecurityIncidentsCard />

      <Card>
        <CardContent className="space-y-3 pt-5">
          <div className="text-sm font-semibold">任务过程</div>
          <p className="text-xs text-muted-foreground">
            按任务编号查看模型、工具、委派与审批顺序。链头签名用于发现整体替换；校验失败表示记录可能被改过，属于可发现篡改。
          </p>
          <div className="flex gap-2">
            <Input value={taskId} onChange={(event) => setTaskId(event.target.value)} placeholder="任务编号" />
            <Button variant="outline" size="sm" onClick={() => void load()}>
              查看
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void adminFetch("/api/audit/evidence-export", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ task_id: taskId || undefined }),
                }).then(async (response) => {
                  const payload = await response.json();
                  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
                  const url = URL.createObjectURL(blob);
                  const anchor = document.createElement("a");
                  anchor.href = url;
                  anchor.download = "audit-evidence.json";
                  anchor.click();
                  URL.revokeObjectURL(url);
                });
              }}
            >
              导出证据包
            </Button>
          </div>
          <div className="space-y-1">
            {buildTaskTimeline(items.filter((item) => !taskId || item.task_id === taskId)).map((row) => (
              <div key={row.event.id} className="font-mono text-xs" style={{ paddingLeft: row.depth * 16 }}>
                {row.gap ? <Badge variant="warning">缺口</Badge> : null} {row.event.event_time} {row.summary}
                {row.event.rule_version ? ` · 规则 ${row.event.rule_version}` : ""}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-5">
          <DataTable
            columns={columns}
            data={items}
            searchPlaceholder={t("searchPlaceholder")}
            activeFilters={activeFilters}
            onClearFilters={() => {
              setTraceId("");
              setSessionId("");
              setUserId("");
              setModel("");
              setPolicyHit("");
              setEventType("");
              setCrossBorderOnly(false);
            }}
            onRowClick={(row) => setSelected(row.original)}
            onExport={handleExport}
            emptyState={
              <EmptyState
                icon={<FileWarning className="h-5 w-5" />}
                title={loading ? t("emptyLoadingTitle") : t("emptyTitle")}
                description={loading ? t("emptyLoadingDescription") : t("emptyDescription")}
                size="sm"
                className="border-0"
              />
            }
            toolbarLeft={
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <Filter />
                    {t("advancedFilter")}
                    {activeFilters.length > 0 ? (
                      <Badge variant="default" className="ml-1 h-4 min-w-4 px-1 text-[10px]">
                        {activeFilters.length}
                      </Badge>
                    ) : null}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80">
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      <SlidersHorizontal className="h-4 w-4" />
                      {t("advancedFilter")}
                    </div>
                    <Separator />
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-trace">{t("filterTraceId")}</Label>
                      <Input
                        id="flt-trace"
                        value={traceId}
                        onChange={(event) => setTraceId(event.target.value)}
                        placeholder="01JABCDEFGHJKMNPQRSTVWXYZ"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-session">{t("filterSessionId")}</Label>
                      <Input
                        id="flt-session"
                        value={sessionId}
                        onChange={(event) => setSessionId(event.target.value)}
                        placeholder="sess_..."
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-user">{t("filterUserId")}</Label>
                      <Input
                        id="flt-user"
                        value={userId}
                        onChange={(event) => setUserId(event.target.value)}
                        placeholder="user_demo"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-model">{t("filterModel")}</Label>
                      <Input
                        id="flt-model"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder="deepseek-chat"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-event-type">事件类型</Label>
                      <select
                        id="flt-event-type"
                        value={eventType}
                        onChange={(event) => setEventType(event.target.value)}
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                      >
                        {AUDIT_EVENT_TYPE_OPTIONS.map((option) => (
                          <option key={option.value || "all"} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="flt-policy">{t("filterPolicy")}</Label>
                      <Input
                        id="flt-policy"
                        value={policyHit}
                        onChange={(event) => setPolicyHit(event.target.value)}
                        placeholder="finance-keyword-insider"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={crossBorderOnly}
                        onChange={(e) => setCrossBorderOnly(e.target.checked)}
                      />
                      {t("filterCrossBorder")}
                    </label>
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setTraceId("");
                          setSessionId("");
                          setUserId("");
                          setModel("");
                          setPolicyHit("");
                          setEventType("");
                          setCrossBorderOnly(false);
                        }}
                      >
                        {t("clearFilters")}
                      </Button>
                      <Button size="sm" onClick={() => void load()}>
                        <Search />
                        {t("applyFilters")}
                      </Button>
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            }
            getRowId={(row) => row.id}
          />
        </CardContent>
      </Card>

      {/* 详情抽屉 */}
      <Sheet open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent className="w-full sm:max-w-2xl">
          {selected ? (
            <div className="flex h-full flex-col gap-4">
              <SheetHeader>
                <div className="flex items-center gap-2">
                  <Badge
                    variant={(selected.policies_hit?.length ?? 0) > 0 ? "destructive" : "success"}
                    className="gap-1"
                  >
                    {(selected.policies_hit?.length ?? 0) > 0 ? (
                      <>
                        <ShieldAlert className="h-3 w-3" />
                        {t("hit")} {selected.policies_hit?.length ?? 0}
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3 w-3" />
                        {t("compliant")}
                      </>
                    )}
                  </Badge>
                  <SheetTitle>{selected.event_type}</SheetTitle>
                </div>
                <SheetDescription className="font-mono text-xs">{selected.id}</SheetDescription>
              </SheetHeader>

              <Tabs defaultValue="summary" className="flex flex-1 flex-col">
                <TabsList>
                  <TabsTrigger value="summary">{t("detail.tabSummary")}</TabsTrigger>
                  <TabsTrigger value="policies">{t("detail.tabPolicies")} ({selected.policies_hit?.length ?? 0})</TabsTrigger>
                  <TabsTrigger value="routing">{t("detail.tabRouting")}</TabsTrigger>
                  <TabsTrigger value="raw">{t("detail.tabRaw")}</TabsTrigger>
                </TabsList>

                <TabsContent value="summary" className="flex-1 overflow-y-auto pr-1">
                  <dl className="divide-y divide-border text-sm">
                    <DetailField label={t("detail.time")} value={<span className="font-mono text-xs">{selected.event_time}</span>} />
                    <DetailField label={t("detail.user")} value={selected.user_id ?? "—"} />
                    <DetailField label={t("detail.model")} value={selected.model ?? "—"} />
                    <DetailField label={t("detail.provider")} value={selected.provider ?? "—"} />
                    <DetailField label={t("detail.tenant")} value={<span className="font-mono text-xs">{selected.tenant_id}</span>} />
                    <DetailField label={t("detail.session")} value={<span className="font-mono text-xs">{selected.session_id ?? "—"}</span>} />
                    {selected.trace_id ? (
                      <DetailField
                        label={t("detail.requestId")}
                        value={
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs">{selected.trace_id}</span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2"
                                onClick={() => {
                                  void navigator.clipboard.writeText(selected.trace_id ?? "").then(() => {
                                    toast.success(t("toast.copied"));
                                  });
                                }}
                              >
                                <Copy className="h-3.5 w-3.5" />
                                {t("detail.copyRequestId")}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7"
                                disabled={tracePanel.status === "loading"}
                                onClick={() => void loadTraceDetail(selected.trace_id!)}
                              >
                                {t("detail.viewTrace")}
                              </Button>
                              <Button type="button" variant="outline" size="sm" className="h-7" asChild>
                                <Link
                                  href={`/portal-logs?trace_id=${encodeURIComponent(selected.trace_id)}`}
                                  prefetch={process.env.NEXT_PUBLIC_ADMIN_NAV_PREFETCH === "1"}
                                >
                                  {t("detail.viewPortalLogs")}
                                </Link>
                              </Button>
                              <Button type="button" variant="outline" size="sm" className="h-7" asChild>
                                <Link
                                  href={`/traces/${encodeURIComponent(selected.trace_id)}`}
                                  prefetch={process.env.NEXT_PUBLIC_ADMIN_NAV_PREFETCH === "1"}
                                >
                                  {t("detail.viewRuntime")}
                                </Link>
                              </Button>
                            </div>
                            {tracePanel.status === "loading" ? (
                              <p className="text-xs text-muted-foreground">{t("detail.traceLoading")}</p>
                            ) : null}
                            {tracePanel.status === "forbidden" ? (
                              <p className="text-xs text-muted-foreground">{t("detail.traceNoPermission")}</p>
                            ) : null}
                            {tracePanel.status === "not_found" ? (
                              <p className="text-xs text-muted-foreground">{t("detail.traceNotFound")}</p>
                            ) : null}
                            {tracePanel.status === "error" ? (
                              <p className="text-xs text-danger">{tracePanel.message}</p>
                            ) : null}
                            {tracePanel.status === "ok" && tracePanel.spans.length === 0 ? (
                              <p className="text-xs text-muted-foreground">{t("detail.traceEmpty")}</p>
                            ) : null}
                            {tracePanel.status === "ok" && tracePanel.spans.length > 0 ? (
                              <div className="overflow-x-auto rounded-md border border-border">
                                <table className="w-full min-w-[520px] text-left text-xs">
                                  <thead className="bg-muted/50 text-muted-foreground">
                                    <tr>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.stepNo")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.stepKind")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.status")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.model")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.totalTokens")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.durationMs")}</th>
                                      <th className="px-2 py-1.5 font-medium">{t("detail.traceColumns.error")}</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {[...tracePanel.spans]
                                      .sort((a, b) => a.step_no - b.step_no)
                                      .map((span) => (
                                        <tr key={`${span.step_no}-${span.step_kind}`} className="border-t border-border">
                                          <td className="px-2 py-1.5 font-mono">{span.step_no}</td>
                                          <td className="px-2 py-1.5">{span.step_kind}</td>
                                          <td className="px-2 py-1.5">{span.status}</td>
                                          <td className="px-2 py-1.5 font-mono">{span.model ?? "—"}</td>
                                          <td className="px-2 py-1.5 font-mono">{span.total_tokens}</td>
                                          <td className="px-2 py-1.5 font-mono">{span.duration_ms}</td>
                                          <td className="max-w-[180px] truncate px-2 py-1.5 text-muted-foreground">
                                            {span.error_message ?? "—"}
                                          </td>
                                        </tr>
                                      ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : null}
                          </div>
                        }
                      />
                    ) : null}
                    <DetailField label={t("detail.inputTokens")} value={<span className="font-mono">{selected.input_tokens ?? "—"}</span>} />
                    <DetailField label={t("detail.outputTokens")} value={<span className="font-mono">{selected.output_tokens ?? "—"}</span>} />
                    <DetailField label={t("detail.totalTokens")} value={<span className="font-mono">{selected.total_tokens ?? "—"}</span>} />
                    <DetailField label={t("detail.latency")} value={selected.latency_ms ? `${selected.latency_ms} ms` : "—"} />
                    <DetailField label={t("detail.apiToken")} value={<span className="font-mono">{selected.api_token_id ?? "—"}</span>} />
                    <DetailField label={t("detail.promptSummary")} value={selected.digest?.prompt_summary ?? "—"} />
                    <DetailField label={t("detail.responseSummary")} value={selected.digest?.response_summary ?? "—"} />
                    <DetailField label={t("detail.toolsCalled")} value={selected.tools_called?.join(", ") || selected.mcp_tool_name || "—"} />
                    <DetailField label={t("detail.toolStatus")} value={selected.mcp_status ?? "—"} />
                    <DetailField
                      label={t("detail.dataRegion")}
                      value={
                        selected.cross_border
                          ? `${selected.src_region ?? "?"} → ${selected.dst_region ?? "?"} (${selected.residency_rule ?? "cross_border"})`
                          : "—"
                      }
                    />
                  </dl>
                </TabsContent>

                <TabsContent value="policies" className="flex-1 overflow-y-auto pr-1">
                  {(selected.policies_hit?.length ?? 0) === 0 ? (
                    <EmptyState
                      icon={<ShieldCheck className="h-5 w-5" />}
                      title={t("detail.noPolicyTitle")}
                      description={t("detail.noPolicyDescription")}
                      size="sm"
                      className="border-0"
                    />
                  ) : (
                    <div className="space-y-2">
                      {selected.policies_hit?.map((hit) => (
                        <div
                          key={hit.policy_id}
                          className="rounded-lg border border-danger/30 bg-danger-soft/30 p-3"
                        >
                          <div className="flex items-center gap-2">
                            <ShieldAlert className="h-4 w-4 text-danger" />
                            <span className="text-sm font-medium text-danger">{hit.policy_id}</span>
                            <Badge variant="soft" className="ml-auto text-[10px] uppercase">
                              {hit.severity}
                            </Badge>
                            <Badge
                              variant={hit.action === "block" ? "destructive" : hit.action === "redact" ? "warning" : "soft"}
                              className="text-[10px] uppercase"
                            >
                              {hit.action}
                            </Badge>
                          </div>
                          {hit.matched_rule ? (
                            <div className="mt-1 font-mono text-xs text-muted-foreground">rule: {hit.matched_rule}</div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="routing" className="flex-1 overflow-y-auto pr-1">
                  <dl className="divide-y divide-border text-sm" data-testid="audit-routing-decision">
                    <DetailField label={t("detail.routeRule")} value={formatRoutingField(selected.routing_policy, "route_rule")} />
                    <DetailField label={t("detail.filtered")} value={formatRoutingFiltered(selected.routing_policy)} />
                    <DetailField label={t("detail.routeSource")} value={formatRoutingField(selected.routing_policy, "source")} />
                    <DetailField label={t("detail.switchCount")} value={formatRoutingField(selected.routing_policy, "switch_count")} />
                    <DetailField label={t("detail.candidateCount")} value={formatRoutingField(selected.routing_policy, "candidate_count")} />
                    <DetailField label={t("detail.pointsEstimate")} value={formatRoutingField(selected.routing_policy, "points_estimate")} />
                    <DetailField label={t("detail.requestedModel")} value={formatRoutingField(selected.routing_policy, "requested_model")} />
                  </dl>
                </TabsContent>

                <TabsContent value="raw" className="flex-1 overflow-y-auto">
                  <pre className="whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs">
                    {JSON.stringify(selected, null, 2)}
                  </pre>
                </TabsContent>
              </Tabs>
            </div>
          ) : (
            <EmptyState
              icon={<Inbox className="h-5 w-5" />}
              title={t("detail.selectTitle")}
              description={t("detail.selectDescription")}
              size="sm"
              className="border-0"
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function formatRoutingField(policy: Record<string, unknown> | undefined, key: string): string {
  if (!policy || !(key in policy) || policy[key] === null || policy[key] === undefined || policy[key] === "") {
    return "—";
  }
  return String(policy[key]);
}

function formatRoutingFiltered(policy: Record<string, unknown> | undefined): string {
  if (!policy || !("filtered" in policy) || policy.filtered === null || policy.filtered === undefined) {
    return "—";
  }
  const raw = policy.filtered;
  if (!Array.isArray(raw) || raw.length === 0) return "—";
  const reasons = raw
    .map((item) => {
      if (typeof item === "string") return item.trim();
      if (item && typeof item === "object" && "reason" in item && typeof (item as { reason?: unknown }).reason === "string") {
        return ((item as { reason: string }).reason ?? "").trim();
      }
      return "";
    })
    .filter(Boolean);
  return reasons.length ? reasons.join("、") : "—";
}

function DetailField({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{value}</dd>
    </div>
  );
}

export function AuditPage({ embedded = false }: { embedded?: boolean }) {
  const t = useTranslations("pages.ops.audit");
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-muted-foreground">{t("emptyLoadingTitle")}</div>
      }
    >
      <AuditPageContent embedded={embedded} />
    </Suspense>
  );
}
