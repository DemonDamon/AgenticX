"use client";
import { adminFetch } from "../../lib/admin-client-auth";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BarCard,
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
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Label,
  LineCard,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  chartPalette,
  toast,
} from "@agenticx/ui";
import { useTranslations } from "next-intl";
import { BarChart3, Download, FileSpreadsheet, Filter, RefreshCcw, Search, Trash2 } from "lucide-react";
import { TokenHeatmap, type HeatmapCell } from "../../components/metering/TokenHeatmap";
import { RidgeChart } from "../../components/metering/RidgeChart";
import { DistributionTable } from "../../components/metering/DistributionTable";
import { TraceListModal } from "../../components/metering/TraceListModal";

type MeteringRow = {
  dims: Record<string, string | null>;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost_usd: number;
};

type HeatmapDimension = "dept" | "user" | "model" | "pat" | "provider";
type HeatmapGranularity = "hour" | "day";
type HeatmapMetric = "total_tokens" | "cost_usd";

type RoiRow = {
  label: string;
  cost_usd: number;
  revenue_usd: number;
  net_usd: number;
  roi: number | null;
};

type RevenueRecord = {
  id: string;
  scenario_label: string;
  period_start: string;
  period_end: string;
  revenue_usd: number;
  notes: string | null;
};

type UserOption = { id: string; name: string; deptId: string | null };
type PatOption = { id: number; name: string; tokenPrefix: string };
type ProviderOption = { id: string; name: string; models: string[] };

// ---------- Diagnostics (new) ----------

type OverviewStats = {
  total_tokens: number;
  daily_avg_tokens: number;
  session_count: number;
  input_tokens: number;
  output_tokens: number;
  io_ratio: number;
  cached_tokens: number;
  cache_hit_rate: number;
  total_cost: number;
  record_count: number;
  day_count: number;
};

type TraceRow = {
  trace_id: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  step_count: number;
  first_seen: string | null;
  models: string[];
};

type DistRow = {
  model: string;
  request_count: number;
  avg_tokens: number;
  p50: number;
  p90: number;
  p99: number;
};

const ALL = "__all__";

// ED108 页面本地文案：metering 翻译命名空间无公司维键，不改翻译文件。
const COMPANY_SUMMARY_TITLE = "按公司汇总";
const COMPANY_COLUMN = "公司";
const COMPANY_UNATTRIBUTED = "未归属";
const COMPANY_UNAVAILABLE = "公司维度用量不可用";

// 公司行必须显式携带 dims.company（string 或 null）且金额为有限数字；
// 缺字段的行不得冒充未归属，也不得进入渲染（toFixed/toLocaleString 会崩）。
function isValidCompanyRow(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const r = row as MeteringRow;
  if (!r.dims || typeof r.dims !== "object" || !("company" in r.dims)) return false;
  const company = r.dims.company;
  return (company === null || typeof company === "string") && Number.isFinite(r.total_tokens) && Number.isFinite(r.cost_usd);
}

async function readJsonBody<T>(res: Response, fallback: T): Promise<T> {
  const raw = await res.text();
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface FeatureUsageTotalsView {
  searchCalls?: number | null;
  researchRuns?: number | null;
  qaRounds?: number | null;
  deepResearchRounds?: number | null;
  historicalUnclassified?: number | null;
  unknownSource?: number | null;
  qaUnavailableReason?: string | null;
  skillCalls?: number | null;
  skillFailures?: number | null;
  skillCancelled?: number | null;
  skillUnattributed?: number | null;
  skillUnavailableReason?: string | null;
}

function FeatureUsagePanel(props: { totals: FeatureUsageTotalsView | null; error: string | null }) {
  const { totals, error } = props;
  const reasonText = (reason?: string | null) =>
    reason === "dept_filter_unsupported"
      ? "已选部门，技能统计不可用"
      : reason === "skill_source_unavailable"
        ? "技能数据源不可用"
        : reason === "qa_source_unavailable"
          ? "问答数据源不可用"
          : "暂不可用";
  const num = (v: number | null | undefined, reason?: string | null) =>
    v === null || v === undefined ? reasonText(reason) : String(v);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>功能用量（技能 / 问答）</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        {error ? (
          <p className="px-4 py-3 text-sm text-destructive">{error}</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {[
                ["问答轮次", num(totals?.qaRounds, totals?.qaUnavailableReason)],
                ["深研轮次", num(totals?.deepResearchRounds, totals?.qaUnavailableReason)],
                ["历史未分类", num(totals?.historicalUnclassified, totals?.qaUnavailableReason)],
                ["新写入缺失标记", num(totals?.unknownSource, totals?.qaUnavailableReason)],
                ["技能成功", num(totals?.skillCalls, totals?.skillUnavailableReason)],
                ["技能失败", num(totals?.skillFailures, totals?.skillUnavailableReason)],
                ["技能取消", num(totals?.skillCancelled, totals?.skillUnavailableReason)],
                ["技能未归属", num(totals?.skillUnattributed, totals?.skillUnavailableReason)],
                ["搜索调用", num(totals?.searchCalls)],
                ["深研运行", num(totals?.researchRuns)],
              ].map(([label, value]) => (
                <tr key={label} className="border-b border-border last:border-0">
                  <td className="px-4 py-2.5 text-muted-foreground">{label}</td>
                  <td className="px-4 py-2.5 text-right font-medium">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

export default function MeteringPage() {
  const t = useTranslations("pages.ops.metering");
  const tc = useTranslations("common");
  const ts = useTranslations("shell");
  const [dept, setDept] = useState(ALL);
  const [user, setUser] = useState(ALL);
  const [apiToken, setApiToken] = useState(ALL);
  const [provider, setProvider] = useState(ALL);
  const [model, setModel] = useState(ALL);
  const [start, setStart] = useState(new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10));
  const [end, setEnd] = useState(new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<MeteringRow[]>([]);
  const [companyRows, setCompanyRows] = useState<MeteringRow[]>([]);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [featureTotals, setFeatureTotals] = useState<FeatureUsageTotalsView | null>(null);
  const [featureError, setFeatureError] = useState<string | null>(null);
  const featureRequestSeq = useRef(0);
  const companyRequestSeq = useRef(0);
  const [heatmapDimensions, setHeatmapDimensions] = useState<string[]>([]);
  const [heatmapTimeSlots, setHeatmapTimeSlots] = useState<string[]>([]);
  const [heatmapCells, setHeatmapCells] = useState<HeatmapCell[]>([]);
  const [heatmapDimension, setHeatmapDimension] = useState<HeatmapDimension>("dept");
  const [heatmapGranularity, setHeatmapGranularity] = useState<HeatmapGranularity>("day");
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>("total_tokens");
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [roiRows, setRoiRows] = useState<RoiRow[]>([]);
  const [roiDimension, setRoiDimension] = useState<HeatmapDimension>("dept");
  const [roiLoading, setRoiLoading] = useState(false);
  const [revenues, setRevenues] = useState<RevenueRecord[]>([]);
  const [revenueLabel, setRevenueLabel] = useState("");
  const [revenueStart, setRevenueStart] = useState(start);
  const [revenueEnd, setRevenueEnd] = useState(end);
  const [revenueAmount, setRevenueAmount] = useState("");
  const [revenueNotes, setRevenueNotes] = useState("");
  const [revenueSaving, setRevenueSaving] = useState(false);
  const [usersData, setUsersData] = useState<UserOption[]>([]);
  const [patOptions, setPatOptions] = useState<PatOption[]>([]);
  const [providersData, setProvidersData] = useState<ProviderOption[]>([]);
  const [loading, setLoading] = useState(false);

  // ---------- Diagnostics state ----------
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [traceModalOpen, setTraceModalOpen] = useState(false);
  const [traceRows, setTraceRows] = useState<TraceRow[]>([]);
  const [ridgeHours, setRidgeHours] = useState<number[]>(Array.from({ length: 24 }, (_, i) => i));
  const [ridgeModels, setRidgeModels] = useState<string[]>([]);
  const [ridgeSeries, setRidgeSeries] = useState<Record<string, number[]>>({});
  const [distRows, setDistRows] = useState<DistRow[]>([]);

  const deptOptions = useMemo(() => {
    const buckets = new Set<string>();
    for (const row of rows) if (row.dims.dept) buckets.add(row.dims.dept);
    for (const item of usersData) if (item.deptId) buckets.add(item.deptId);
    return Array.from(buckets).sort();
  }, [rows, usersData]);

  const users = useMemo(() => {
    if (dept === ALL) return usersData;
    return usersData.filter((item) => item.deptId === dept);
  }, [dept, usersData]);

  const providers = useMemo(() => providersData, [providersData]);

  const models = useMemo(() => {
    if (provider === ALL) {
      const allModels = new Set<string>();
      for (const p of providersData) for (const m of p.models) allModels.add(m);
      return Array.from(allModels).sort();
    }
    return providersData.find((item) => item.id === provider)?.models ?? [];
  }, [provider, providersData]);

  useEffect(() => {
    let active = true;
    const loadMeta = async () => {
      try {
        const [usersRes, providersRes, patRes] = await Promise.all([
          adminFetch("/api/admin/users?limit=200", { cache: "no-store" }),
          adminFetch("/api/admin/providers", { cache: "no-store" }),
          adminFetch("/api/admin/api-tokens", { cache: "no-store" }),
        ]);
        const emptyUsers = { data: { items: [] as Array<{ id: string; displayName: string; deptId: string | null }> } };
        const emptyProviders = {
          data: {
            providers: [] as Array<{ id: string; displayName: string; enabled: boolean; models?: Array<{ name: string; enabled: boolean }> }>,
          },
        };
        const emptyPats = { data: { tokens: [] as Array<{ id: number; name: string; tokenPrefix: string }> } };
        const usersJson = await readJsonBody(usersRes, emptyUsers);
        const providersJson = await readJsonBody(providersRes, emptyProviders);
        const patJson = await readJsonBody(patRes, emptyPats);
        if (!active) return;
        setUsersData(
          (usersJson.data?.items ?? []).map((item) => ({
            id: item.id,
            name: item.displayName || item.id,
            deptId: item.deptId ?? null,
          }))
        );
        setPatOptions(
          (patJson.data?.tokens ?? []).map((item) => ({
            id: item.id,
            name: item.name,
            tokenPrefix: item.tokenPrefix,
          }))
        );
        setProvidersData(
          (providersJson.data?.providers ?? [])
            .filter((item) => item.enabled)
            .map((item) => ({
              id: item.id,
              name: item.displayName || item.id,
              models: (item.models ?? []).filter((modelItem) => modelItem.enabled).map((modelItem) => modelItem.name),
            }))
        );
      } catch {
        if (!active) return;
        setUsersData([]);
        setPatOptions([]);
        setProvidersData([]);
      }
    };
    void loadMeta();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (user !== ALL && !users.find((item) => item.id === user)) {
      setUser(ALL);
    }
  }, [users, user]);

  useEffect(() => {
    if (model !== ALL && !models.includes(model)) {
      setModel(ALL);
    }
  }, [models, model]);

  const query = useCallback(async () => {
    // 入口先于任何 await 分配序号并清除上一筛选的公司数据/失败态：
    // 筛选切换并发时，旧请求晚回不得凭晚分配的序号覆盖新公司结果。
    const seq = ++companyRequestSeq.current;
    const featureSeq = ++featureRequestSeq.current;
    setCompanyRows([]);
    setCompanyError(null);
    setFeatureTotals(null);
    setFeatureError(null);
    setLoading(true);
    const filterBody = {
      dept_id: dept !== ALL ? [dept] : [],
      user_id: user !== ALL ? [user] : [],
      api_token_id: apiToken !== ALL ? [apiToken] : [],
      provider: provider !== ALL ? [provider] : [],
      model: model !== ALL ? [model] : [],
      start: `${start}T00:00:00.000Z`,
      end: `${end}T23:59:59.999Z`,
    };
    const failCompany = () => {
      if (seq !== companyRequestSeq.current) return;
      setCompanyRows([]);
      setCompanyError(COMPANY_UNAVAILABLE);
      toast.error(COMPANY_UNAVAILABLE);
    };
    // 公司汇总独立查询立即并行发出，不等明细；同窗同筛选仅 group_by=["company"]。
    const companyTask = (async () => {
      try {
        const response = await adminFetch("/api/metering/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...filterBody, group_by: ["company"] }),
        });
        const payload = await readJsonBody<{ code?: string; data?: { rows?: MeteringRow[] } }>(response, {
          code: "",
          data: { rows: [] },
        });
        if (seq !== companyRequestSeq.current) return;
        const companyPayloadRows = payload.data?.rows;
        if (
          !response.ok ||
          payload.code !== "00000" ||
          !Array.isArray(companyPayloadRows) ||
          !companyPayloadRows.every(isValidCompanyRow)
        ) {
          failCompany();
          return;
        }
        setCompanyRows(companyPayloadRows);
        setCompanyError(null);
      } catch {
        failCompany();
      }
    })();
    const featureTask = (async () => {
      try {
        const response = await adminFetch("/api/metering/feature-usage", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: `${start}T00:00:00.000Z`,
            end: `${end}T23:59:59.999Z`,
            dept_id: filterBody.dept_id,
            user_id: filterBody.user_id,
          }),
        });
        const payload = await readJsonBody<{ code?: string; data?: { totals?: FeatureUsageTotalsView } }>(response, {});
        if (featureSeq !== featureRequestSeq.current) return;
        if (!response.ok || payload.code !== "00000" || !payload.data?.totals) {
          setFeatureError("功能用量暂时无法汇总");
          return;
        }
        setFeatureTotals(payload.data.totals);
      } catch {
        if (featureSeq !== featureRequestSeq.current) return;
        setFeatureError("功能用量暂时无法汇总");
      }
    })();
    try {
      const response = await adminFetch("/api/metering/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // 原默认明细分组（export/route.ts 无公司列）：不追加 company，部门连接失败不连带明细。
        body: JSON.stringify({
          ...filterBody,
          group_by: ["day", "dept", "user", "pat", "provider", "model"],
        }),
      });
      const payload = await readJsonBody<{ data?: { rows?: MeteringRow[] } }>(response, { data: { rows: [] } });
      setRows(payload.data?.rows ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toast.queryFailed"));
    } finally {
      setLoading(false);
    }
    await Promise.all([companyTask, featureTask]);
  }, [dept, user, apiToken, provider, model, start, end, t]);

  const filterPayload = useMemo(
    () => ({
      dept_id: dept !== ALL ? [dept] : [],
      user_id: user !== ALL ? [user] : [],
      api_token_id: apiToken !== ALL ? [apiToken] : [],
      provider: provider !== ALL ? [provider] : [],
      model: model !== ALL ? [model] : [],
      start: `${start}T00:00:00.000Z`,
      end: `${end}T23:59:59.999Z`,
    }),
    [dept, user, apiToken, provider, model, start, end]
  );

  // ---------- Diagnostics queries (new) ----------

  const queryOverview = useCallback(async () => {
    try {
      const res = await adminFetch("/api/metering/overview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(filterPayload),
      });
      const json = await readJsonBody<{ data?: OverviewStats }>(res, {});
      setOverview(json.data ?? null);
    } catch {
      setOverview(null);
    }
  }, [filterPayload]);

  const queryRidge = useCallback(async () => {
    try {
      const res = await adminFetch("/api/metering/hourly-ridge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...filterPayload, top_n: 10 }),
      });
      const json = await readJsonBody<{ data?: { hours: number[]; models: string[]; series: Record<string, number[]> } }>(res, {});
      const d = json.data;
      if (d) {
        setRidgeHours(d.hours);
        setRidgeModels(d.models);
        setRidgeSeries(d.series);
      }
    } catch { /* noop */ }
  }, [filterPayload]);

  const queryDist = useCallback(async () => {
    try {
      const res = await adminFetch("/api/metering/request-distribution", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...filterPayload, top_n: 15 }),
      });
      const json = await readJsonBody<{ data?: { rows: DistRow[] } }>(res, {});
      setDistRows(json.data?.rows ?? []);
    } catch {
      setDistRows([]);
    }
  }, [filterPayload]);

  const openTraceModal = useCallback(async () => {
    try {
      const res = await adminFetch("/api/metering/traces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...filterPayload, limit: 200 }),
      });
      const json = await readJsonBody<{ data?: { rows: TraceRow[] } }>(res, {});
      setTraceRows(json.data?.rows ?? []);
      setTraceModalOpen(true);
    } catch {
      setTraceRows([]);
      setTraceModalOpen(true);
    }
  }, [filterPayload]);

  const queryHeatmap = useCallback(async () => {
    setHeatmapLoading(true);
    try {
      const response = await adminFetch("/api/metering/heatmap", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...filterPayload,
          dimension: heatmapDimension,
          time_granularity: heatmapGranularity,
          metric: heatmapMetric,
        }),
      });
      const payload = await readJsonBody<{
        data?: { dimensions?: string[]; time_slots?: string[]; cells?: HeatmapCell[] };
      }>(response, { data: { dimensions: [], time_slots: [], cells: [] } });
      setHeatmapDimensions(payload.data?.dimensions ?? []);
      setHeatmapTimeSlots(payload.data?.time_slots ?? []);
      setHeatmapCells(payload.data?.cells ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toast.queryFailed"));
      setHeatmapDimensions([]);
      setHeatmapTimeSlots([]);
      setHeatmapCells([]);
    } finally {
      setHeatmapLoading(false);
    }
  }, [filterPayload, heatmapDimension, heatmapGranularity, heatmapMetric, t]);

  const loadRevenues = useCallback(async () => {
    try {
      const response = await adminFetch("/api/metering/roi?mode=revenues", { cache: "no-store" });
      const payload = await readJsonBody<{ data?: { items?: RevenueRecord[] } }>(response, { data: { items: [] } });
      setRevenues(payload.data?.items ?? []);
    } catch {
      setRevenues([]);
    }
  }, []);

  const queryRoi = useCallback(async () => {
    setRoiLoading(true);
    try {
      const params = new URLSearchParams({
        dimension: roiDimension,
        start: filterPayload.start,
        end: filterPayload.end,
      });
      for (const key of ["dept_id", "user_id", "api_token_id", "provider", "model"] as const) {
        for (const value of filterPayload[key]) {
          params.append(key, value);
        }
      }
      const response = await adminFetch(`/api/metering/roi?${params.toString()}`, { cache: "no-store" });
      const payload = await readJsonBody<{ data?: { rows?: RoiRow[] } }>(response, { data: { rows: [] } });
      setRoiRows(payload.data?.rows ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toast.queryFailed"));
      setRoiRows([]);
    } finally {
      setRoiLoading(false);
    }
  }, [filterPayload, roiDimension, t]);

  useEffect(() => {
    void query();
    void queryHeatmap();
    void queryRoi();
    void loadRevenues();
    void queryOverview();
    void queryRidge();
    void queryDist();
  }, [query, queryHeatmap, queryRoi, loadRevenues, queryOverview, queryRidge, queryDist]);

  const exportCsv = async () => {
    const response = await adminFetch("/api/metering/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dept_id: dept !== ALL ? [dept] : [],
        user_id: user !== ALL ? [user] : [],
        provider: provider !== ALL ? [provider] : [],
        model: model !== ALL ? [model] : [],
        start: `${start}T00:00:00.000Z`,
        end: `${end}T23:59:59.999Z`,
        group_by: ["day", "dept", "user", "provider", "model"],
      }),
    });
    const csv = await response.text();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `metering-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success(t("toast.exportSuccess", { count: rows.length }));
  };

  const exportRoiCsv = async () => {
    const params = new URLSearchParams({
      dimension: roiDimension,
      start: filterPayload.start,
      end: filterPayload.end,
      format: "csv",
    });
    for (const key of ["dept_id", "user_id", "api_token_id", "provider", "model"] as const) {
      for (const value of filterPayload[key]) {
        params.append(key, value);
      }
    }
    const response = await adminFetch(`/api/metering/roi?${params.toString()}`, { cache: "no-store" });
    const csv = await response.text();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `roi-report-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success(t("roi.toast.exportSuccess"));
  };

  const saveRevenue = async () => {
    if (!revenueLabel.trim()) {
      toast.error(t("roi.toast.labelRequired"));
      return;
    }
    const amount = Number(revenueAmount);
    if (!Number.isFinite(amount)) {
      toast.error(t("roi.toast.amountInvalid"));
      return;
    }
    setRevenueSaving(true);
    try {
      const response = await adminFetch("/api/metering/roi", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scenario_label: revenueLabel.trim(),
          period_start: `${revenueStart}T00:00:00.000Z`,
          period_end: `${revenueEnd}T23:59:59.999Z`,
          revenue_usd: amount,
          notes: revenueNotes.trim() || null,
        }),
      });
      const payload = await readJsonBody<{ code?: string; message?: string }>(response, {});
      if (payload.code && payload.code !== "00000") {
        throw new Error(payload.message ?? t("roi.toast.saveFailed"));
      }
      setRevenueLabel("");
      setRevenueAmount("");
      setRevenueNotes("");
      toast.success(t("roi.toast.saveSuccess"));
      await loadRevenues();
      await queryRoi();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("roi.toast.saveFailed"));
    } finally {
      setRevenueSaving(false);
    }
  };

  const removeRevenue = async (id: string) => {
    try {
      const response = await adminFetch(`/api/metering/roi?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const payload = await readJsonBody<{ code?: string; message?: string }>(response, {});
      if (payload.code && payload.code !== "00000") {
        throw new Error(payload.message ?? t("roi.toast.deleteFailed"));
      }
      toast.success(t("roi.toast.deleteSuccess"));
      await loadRevenues();
      await queryRoi();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("roi.toast.deleteFailed"));
    }
  };

  const callsSeriesKey = t("callsSeries");
  const costSeriesKey = t("costSeries");

  const trendData = useMemo(
    () =>
      rows.map((row, index) => ({
        day: row.dims.day ?? `slot-${index + 1}`,
        [callsSeriesKey]: row.total_tokens,
        [costSeriesKey]: Number(row.cost_usd.toFixed(4)),
      })),
    [rows, callsSeriesKey, costSeriesKey]
  );

  const deptBarData = useMemo(
    () =>
      rows.map((row, index) => ({
        name: row.dims.day ?? `slot-${index + 1}`,
        tokens: row.total_tokens,
      })),
    [rows]
  );

  const totalTokens = rows.reduce((sum, row) => sum + row.total_tokens, 0);
  const totalCost = rows.reduce((sum, row) => sum + row.cost_usd, 0);

  // 公司维汇总：只由独立 company 请求的 companyRows 聚合（含 null 未归属桶单列），
  // 合计从公司行求，不借明细行集；明细/导出保持原分组与统计口径。
  const companySummary = useMemo(() => {
    const buckets = new Map<string | null, { company: string | null; total_tokens: number; cost_usd: number }>();
    for (const row of companyRows) {
      const company = row.dims.company ?? null;
      const current = buckets.get(company) ?? { company, total_tokens: 0, cost_usd: 0 };
      current.total_tokens += row.total_tokens;
      current.cost_usd += row.cost_usd;
      buckets.set(company, current);
    }
    return Array.from(buckets.values()).sort((a, b) => b.total_tokens - a.total_tokens);
  }, [companyRows]);
  const companyTotalTokens = companyRows.reduce((sum, row) => sum + row.total_tokens, 0);
  const companyTotalCost = companyRows.reduce((sum, row) => sum + row.cost_usd, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href="/dashboard">Admin</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>{t("breadcrumbOps")}</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{t("breadcrumbMetering")}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        }
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void query();
                void queryHeatmap();
                void queryRoi();
                void loadRevenues();
                void queryOverview();
                void queryRidge();
                void queryDist();
              }}
              disabled={loading || heatmapLoading || roiLoading}
            >
              <RefreshCcw />
              {tc("actions.refresh")}
            </Button>
            <Button size="sm" onClick={exportCsv}>
              <Download />
              {t("exportCsv")}
            </Button>
          </>
        }
      />

      {/* 筛选 chip 行 */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Filter className="h-4 w-4" />
            {t("filtersTitle")}
          </CardTitle>
          <CardDescription>{t("filtersDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
          <div className="space-y-1.5">
            <Label>{t("dept")}</Label>
            <Select value={dept} onValueChange={setDept}>
              <SelectTrigger>
                <SelectValue placeholder={t("allDept")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("all")}</SelectItem>
                {deptOptions.map((deptId) => (
                  <SelectItem key={deptId} value={deptId}>
                    {deptId}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("user")}</Label>
            <Select value={user} onValueChange={setUser}>
              <SelectTrigger>
                <SelectValue placeholder={t("allUser")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("all")}</SelectItem>
                {users.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("apiToken")}</Label>
            <Select value={apiToken} onValueChange={setApiToken}>
              <SelectTrigger>
                <SelectValue placeholder={t("allPat")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("all")}</SelectItem>
                {patOptions.map((item) => (
                  <SelectItem key={item.id} value={String(item.id)}>
                    {item.name} ({item.tokenPrefix}…)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("provider")}</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger>
                <SelectValue placeholder={t("allProvider")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("all")}</SelectItem>
                {providers.map((providerItem) => (
                  <SelectItem key={providerItem.id} value={providerItem.id}>
                    {providerItem.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("model")}</Label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger>
                <SelectValue placeholder={t("allModel")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("all")}</SelectItem>
                {models.map((modelName) => (
                  <SelectItem key={modelName} value={modelName}>
                    {modelName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mt-start">{t("startDate")}</Label>
            <Input id="mt-start" type="date" value={start} onChange={(event) => setStart(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mt-end">{t("endDate")}</Label>
            <Input id="mt-end" type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
          </div>
        </CardContent>
      </Card>

      {/* Summary — 7 KPI cards */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary">
              <BarChart3 className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("totalTokens")}</div>
              <div className="text-xl font-semibold">{(overview?.total_tokens ?? totalTokens).toLocaleString()}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary">
              <BarChart3 className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("diagnostics.dailyAvg")}</div>
              <div className="text-xl font-semibold">{(overview?.daily_avg_tokens ?? 0).toLocaleString()}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-success-soft text-success">
              <Search className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("diagnostics.sessions")}</div>
              <div className="text-xl font-semibold">{(overview?.session_count ?? 0).toLocaleString()}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-success-soft text-success">
              <Search className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("diagnostics.ioRatio")}</div>
              <div className="text-xl font-semibold">{overview ? overview.io_ratio.toFixed(2) : "—"}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-success-soft text-success">
              <Search className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("diagnostics.cacheHit")}</div>
              <div className="text-xl font-semibold">{overview ? `${(overview.cache_hit_rate * 100).toFixed(1)}%` : "—"}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-success-soft text-success">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("totalCost")}</div>
              <div className="text-xl font-semibold">${(overview?.total_cost ?? totalCost).toFixed(4)}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-warning-soft text-warning-foreground">
              <Search className="h-5 w-5" />
            </span>
            <div>
              <div className="text-xs text-muted-foreground">{t("recordCount")}</div>
              <div className="text-xl font-semibold">{overview?.record_count ?? rows.length}</div>
            </div>
          </CardContent>
        </Card>
      </section>

      <FeatureUsagePanel totals={featureTotals} error={featureError} />

      {companyError ? (
        <Card>
          <CardContent className="py-3 text-sm text-destructive">{companyError}</CardContent>
        </Card>
      ) : null}

      {companySummary.length > 0 ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{COMPANY_SUMMARY_TITLE}</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-muted/40">
                <tr className="border-b border-border">
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{COMPANY_COLUMN}</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("totalTokens")}</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("totalCost")}</th>
                </tr>
              </thead>
              <tbody>
                {companySummary.map((item) => (
                  <tr key={item.company ?? "__unattributed__"} className="border-b border-border last:border-0 hover:bg-muted/30">
                    <td className="px-4 py-2.5">
                      {item.company ? (
                        <Badge variant="soft">{item.company}</Badge>
                      ) : (
                        <span className="text-muted-foreground">{COMPANY_UNATTRIBUTED}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">{item.total_tokens.toLocaleString()}</td>
                    <td className="px-4 py-2.5 text-right font-mono">${item.cost_usd.toFixed(6)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-muted/40 font-medium">
                  <td className="px-4 py-2.5 text-right text-muted-foreground">{t("table.total")}</td>
                  <td className="px-4 py-2.5 text-right font-mono">{companyTotalTokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right font-mono">${companyTotalCost.toFixed(4)}</td>
                </tr>
              </tfoot>
            </table>
          </CardContent>
        </Card>
      ) : null}

      {/* 图表 + 表格 切换 */}
      <Tabs defaultValue="charts" className="space-y-4">
        <TabsList>
          <TabsTrigger value="charts">{t("tabCharts")}</TabsTrigger>
          <TabsTrigger value="distribution">{t("diagnostics.distributionTitle")}</TabsTrigger>
          <TabsTrigger value="heatmap">{t("tabHeatmap")}</TabsTrigger>
          <TabsTrigger value="roi">{t("tabRoi")}</TabsTrigger>
          <TabsTrigger value="table">{t("tabTable")}</TabsTrigger>
        </TabsList>

        <TabsContent value="charts" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <LineCard
              title={t("trendTitle")}
              description={t("trendDescription")}
              variant="area"
              data={trendData}
              xKey="day"
              series={[
                { key: t("callsSeries"), color: chartPalette[0] },
                { key: t("costSeries"), color: chartPalette[2] },
              ]}
              height={280}
            />
            <BarCard
              title={t("dailyTitle")}
              description={t("dailyDescription")}
              data={deptBarData}
              xKey="name"
              series={[{ key: "tokens", label: "Token", color: chartPalette[4] }]}
              height={280}
              hideLegend
            />
          </div>
          {/* Ridge chart: 0-24h model distribution */}
          <RidgeChart
            title={t("diagnostics.hourlyRidgeTitle")}
            description={t("diagnostics.hourlyRidgeDescription")}
            hours={ridgeHours}
            models={ridgeModels}
            series={ridgeSeries}
            emptyLabel={t("emptyTitle")}
          />
        </TabsContent>

        <TabsContent value="distribution" className="space-y-4">
          <DistributionTable
            title={t("diagnostics.distributionTitle")}
            description={t("diagnostics.distributionDescription")}
            rows={distRows}
            emptyLabel={t("emptyTitle")}
            colModel={t("diagnostics.colModel")}
            colRequests={t("diagnostics.colRequests")}
            colAvg={t("diagnostics.colAvg")}
          />
        </TabsContent>

        <TabsContent value="heatmap" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{t("heatmap.title")}</CardTitle>
              <CardDescription>{t("heatmap.description")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("heatmap.dimension")}</Label>
                  <Select value={heatmapDimension} onValueChange={(value) => setHeatmapDimension(value as HeatmapDimension)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="dept">{t("dept")}</SelectItem>
                      <SelectItem value="user">{t("user")}</SelectItem>
                      <SelectItem value="pat">{t("apiToken")}</SelectItem>
                      <SelectItem value="provider">{t("provider")}</SelectItem>
                      <SelectItem value="model">{t("model")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("heatmap.granularity")}</Label>
                  <Select value={heatmapGranularity} onValueChange={(value) => setHeatmapGranularity(value as HeatmapGranularity)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="day">{t("heatmap.granularityDay")}</SelectItem>
                      <SelectItem value="hour">{t("heatmap.granularityHour")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("heatmap.metric")}</Label>
                  <Select value={heatmapMetric} onValueChange={(value) => setHeatmapMetric(value as HeatmapMetric)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="total_tokens">{t("totalTokens")}</SelectItem>
                      <SelectItem value="cost_usd">{t("costSeries")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <TokenHeatmap
                dimensions={heatmapDimensions}
                timeSlots={heatmapTimeSlots}
                cells={heatmapCells}
                metric={heatmapMetric}
                loading={heatmapLoading}
                emptyTitle={heatmapLoading ? t("emptyLoadingTitle") : t("emptyTitle")}
                emptyDescription={heatmapLoading ? t("emptyLoadingDescription") : t("emptyDescription")}
                dimHeader={t("heatmap.dimHeader")}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="roi" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base">{t("roi.title")}</CardTitle>
                  <CardDescription>{t("roi.description")}</CardDescription>
                </div>
                <Button variant="outline" size="sm" onClick={() => void exportRoiCsv()}>
                  <Download className="mr-1.5 h-4 w-4" />
                  {t("roi.exportCsv")}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>{t("roi.dimension")}</Label>
                  <Select value={roiDimension} onValueChange={(value) => setRoiDimension(value as HeatmapDimension)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="dept">{t("dept")}</SelectItem>
                      <SelectItem value="user">{t("user")}</SelectItem>
                      <SelectItem value="pat">{t("apiToken")}</SelectItem>
                      <SelectItem value="provider">{t("provider")}</SelectItem>
                      <SelectItem value="model">{t("model")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {roiRows.length === 0 ? (
                <EmptyState
                  icon={<FileSpreadsheet className="h-5 w-5" />}
                  title={roiLoading ? t("emptyLoadingTitle") : t("roi.emptyTitle")}
                  description={roiLoading ? t("emptyLoadingDescription") : t("roi.emptyDescription")}
                  size="default"
                  className="border border-dashed"
                />
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40">
                      <tr className="border-b border-border">
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.label")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("costSeries")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.revenue")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.net")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.roi")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {roiRows.map((row) => (
                        <tr key={row.label} className="border-b border-border last:border-0 hover:bg-muted/30">
                          <td className="px-4 py-2.5 font-medium">{row.label}</td>
                          <td className="px-4 py-2.5 text-right font-mono">${row.cost_usd.toFixed(6)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">${row.revenue_usd.toFixed(6)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">${row.net_usd.toFixed(6)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">{row.roi == null ? "—" : `${(row.roi * 100).toFixed(2)}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{t("roi.revenueTitle")}</CardTitle>
              <CardDescription>{t("roi.revenueDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="space-y-1.5 lg:col-span-2">
                  <Label htmlFor="roi-label">{t("roi.form.label")}</Label>
                  <Input id="roi-label" value={revenueLabel} onChange={(event) => setRevenueLabel(event.target.value)} placeholder={t("roi.form.labelPlaceholder")} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="roi-rev-start">{t("startDate")}</Label>
                  <Input id="roi-rev-start" type="date" value={revenueStart} onChange={(event) => setRevenueStart(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="roi-rev-end">{t("endDate")}</Label>
                  <Input id="roi-rev-end" type="date" value={revenueEnd} onChange={(event) => setRevenueEnd(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="roi-amount">{t("roi.form.amount")}</Label>
                  <Input id="roi-amount" type="number" step="0.01" value={revenueAmount} onChange={(event) => setRevenueAmount(event.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="roi-notes">{t("roi.form.notes")}</Label>
                <Input id="roi-notes" value={revenueNotes} onChange={(event) => setRevenueNotes(event.target.value)} />
              </div>
              <Button onClick={() => void saveRevenue()} disabled={revenueSaving}>
                {revenueSaving ? t("roi.form.saving") : t("roi.form.save")}
              </Button>
              {revenues.length === 0 ? (
                <EmptyState
                  icon={<FileSpreadsheet className="h-5 w-5" />}
                  title={t("roi.revenueEmptyTitle")}
                  description={t("roi.revenueEmptyDescription")}
                  size="sm"
                  className="border border-dashed"
                />
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40">
                      <tr className="border-b border-border">
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.label")}</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("startDate")}</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("endDate")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.revenue")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("roi.table.actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {revenues.map((item) => (
                        <tr key={item.id} className="border-b border-border last:border-0 hover:bg-muted/30">
                          <td className="px-4 py-2.5 font-medium">{item.scenario_label}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{item.period_start.slice(0, 10)}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{item.period_end.slice(0, 10)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">${item.revenue_usd.toFixed(6)}</td>
                          <td className="px-4 py-2.5 text-right">
                            <Button variant="ghost" size="icon" onClick={() => void removeRevenue(item.id)} aria-label={t("roi.form.delete")}>
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="table">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-3">
              <div>
                <CardTitle className="text-base">{t("tabTable")}</CardTitle>
              </div>
              <Button variant="outline" size="sm" onClick={openTraceModal}>
                <Search className="mr-1.5 h-4 w-4" />
                {t("diagnostics.tracesButton")}
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {rows.length === 0 ? (
                <EmptyState
                  icon={<FileSpreadsheet className="h-5 w-5" />}
                  title={loading ? t("emptyLoadingTitle") : t("emptyTitle")}
                  description={loading ? t("emptyLoadingDescription") : t("emptyDescription")}
                  size="default"
                  className="m-6 border-0"
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40">
                      <tr className="border-b border-border">
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.date")}</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("dept")}</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.user")}</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("model")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.tokens")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.cached")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.cacheRead")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("table.cacheWrite")}</th>
                        <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("costSeries")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, index) => (
                        <tr
                          key={`${row.dims.day ?? "na"}-${index}`}
                          className="border-b border-border last:border-0 hover:bg-muted/30"
                        >
                          <td className="px-4 py-2.5 font-mono text-xs">{row.dims.day ?? "-"}</td>
                          <td className="px-4 py-2.5">
                            <Badge variant="soft">{row.dims.dept ?? "—"}</Badge>
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">{row.dims.user ?? "—"}</td>
                          <td className="px-4 py-2.5">
                            <Badge variant="soft" className="font-mono text-[10px]">
                              {row.dims.model ?? "—"}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono">{row.total_tokens.toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">{(row.cached_tokens ?? 0).toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">{(row.cache_read_input_tokens ?? 0).toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">{(row.cache_creation_input_tokens ?? 0).toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-right font-mono">${row.cost_usd.toFixed(6)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-muted/40 font-medium">
                        <td colSpan={4} className="px-4 py-2.5 text-right text-muted-foreground">
                          {t("table.total")}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">{totalTokens.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">—</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">—</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">—</td>
                        <td className="px-4 py-2.5 text-right font-mono">${totalCost.toFixed(4)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <TraceListModal
        open={traceModalOpen}
        onOpenChange={setTraceModalOpen}
        rows={traceRows}
        title={t("diagnostics.tracesTitle")}
        description={t("diagnostics.tracesDescription")}
        emptyTitle={t("diagnostics.tracesEmpty")}
        emptyDescription={t("diagnostics.tracesEmptyDescription")}
        colTraceId={t("diagnostics.colTraceId")}
        colTokens={t("diagnostics.colTraceTokens")}
        colCost={t("diagnostics.colTraceCost")}
        colSteps={t("diagnostics.colTraceSteps")}
        colFirstSeen={t("diagnostics.colTraceFirstSeen")}
        colModels={t("diagnostics.colTraceModels")}
      />
    </div>
  );
}
