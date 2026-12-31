"use client";

import { adminFetch } from "../../../lib/admin-client-auth";
import { useCallback, useEffect, useState } from "react";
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
import { Plus, Send } from "lucide-react";
import { useTranslations } from "next-intl";

type RuleRow = {
  id: string;
  name: string;
  template: string;
  subjectKind: string;
  subjectValue: string;
  agentChain: string[];
  resourceType: string;
  resourceValue: string;
  effect: string;
  priority: number;
  status: "draft" | "published";
};

const TEMPLATES = [
  { id: "all", label: "全员" },
  { id: "dept", label: "指定部门" },
  { id: "user", label: "指定人" },
  { id: "deny_user", label: "拒绝指定人" },
] as const;

export default function AccessRulesSection() {
  const t = useTranslations("pages.admin.accessRules");
  const [rows, setRows] = useState<RuleRow[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<(typeof TEMPLATES)[number]["id"] | "custom">("all");
  const [effect, setEffect] = useState("allow");
  const [subjectValue, setSubjectValue] = useState("");
  const [resourceType, setResourceType] = useState("model");
  const [resourceValue, setResourceValue] = useState("");
  const [chainText, setChainText] = useState("");
  const [priority, setPriority] = useState("0");
  const [simUser, setSimUser] = useState("");
  const [simChain, setSimChain] = useState("");
  const [simType, setSimType] = useState("model");
  const [simValue, setSimValue] = useState("");
  const [simResult, setSimResult] = useState("");

  const load = useCallback(async () => {
    const res = await adminFetch("/api/access-rules", { cache: "no-store" });
    const body = await res.json();
    setRows(Array.isArray(body?.data?.rules) ? body.data.rules : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveDraft() {
    const agentChain = chainText
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const res = await adminFetch("/api/access-rules", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        template: template === "custom" ? "custom" : template,
        subjectValue: template === "all" ? "all" : subjectValue,
        resourceType,
        resourceValue,
        effect: template === "custom" ? effect : undefined,
        agentChain,
        priority: Number(priority) || 0,
      }),
    });
    if (!res.ok) {
      toast.error(t("saveFailed"));
      return;
    }
    setOpen(false);
    toast.success(t("saved"));
    await load();
  }

  async function publish(id: string) {
    const res = await adminFetch("/api/access-rules/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [id] }),
    });
    if (!res.ok) {
      toast.error(t("publishFailed"));
      return;
    }
    toast.success(t("published"));
    await load();
  }

  async function simulate() {
    const res = await adminFetch("/api/access-rules/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId: simUser,
        agentChain: simChain
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        resourceType: simType,
        resourceValue: simValue,
      }),
    });
    const body = await res.json();
    if (!res.ok) {
      setSimResult(body?.message || t("simulateFailed"));
      return;
    }
    const data = body.data ?? {};
    setSimResult(
      `${data.allowed ? t("allowed") : t("denied")} · ${data.reason}${data.hitRuleId ? ` · ${data.hitRuleId}` : ""}`,
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex justify-end">
        <Button onClick={() => setOpen(true)}>
          <Plus className="mr-2 h-4 w-4" />
          {t("create")}
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("list")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center justify-between rounded-md border px-3 py-2">
              <div>
                <div className="font-medium">{row.name}</div>
                <div className="text-sm text-muted-foreground">
                  {row.subjectKind}:{row.subjectValue} · {row.resourceType}:{row.resourceValue} · {row.effect}
                  {row.agentChain.length ? ` · ${row.agentChain.join(" → ")}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge>{row.status === "published" ? t("statusPublished") : t("statusDraft")}</Badge>
                {row.status === "draft" ? (
                  <Button size="sm" variant="outline" onClick={() => void publish(row.id)}>
                    <Send className="mr-1 h-3 w-3" />
                    {t("publish")}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("simulate")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          <div>
            <Label>{t("userId")}</Label>
            <Input value={simUser} onChange={(event) => setSimUser(event.target.value)} />
          </div>
          <div>
            <Label>{t("chain")}</Label>
            <Input value={simChain} onChange={(event) => setSimChain(event.target.value)} />
          </div>
          <div>
            <Label>{t("resourceType")}</Label>
            <Input value={simType} onChange={(event) => setSimType(event.target.value)} />
          </div>
          <div>
            <Label>{t("resourceValue")}</Label>
            <Input value={simValue} onChange={(event) => setSimValue(event.target.value)} />
          </div>
          <div className="md:col-span-2 flex items-center gap-3">
            <Button onClick={() => void simulate()}>{t("runSimulate")}</Button>
            {simResult ? <span>{simResult}</span> : null}
          </div>
        </CardContent>
      </Card>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("create")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>{t("name")}</Label>
              <Input value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="flex flex-wrap gap-2">
              {TEMPLATES.map((item) => (
                <Button key={item.id} size="sm" variant={template === item.id ? "default" : "outline"} onClick={() => setTemplate(item.id)}>
                  {item.label}
                </Button>
              ))}
              <Button size="sm" variant={template === "custom" ? "default" : "outline"} onClick={() => setTemplate("custom")}>
                自定义
              </Button>
            </div>
            {template === "custom" ? (
              <div>
                <Label>效果</Label>
                <Input value={effect} onChange={(event) => setEffect(event.target.value)} placeholder="allow / deny / require_approval" />
              </div>
            ) : null}
            {template !== "all" ? (
              <div>
                <Label>{t("subjectValue")}</Label>
                <Input value={subjectValue} onChange={(event) => setSubjectValue(event.target.value)} />
              </div>
            ) : null}
            <div>
              <Label>{t("resourceType")}</Label>
              <Input value={resourceType} onChange={(event) => setResourceType(event.target.value)} />
            </div>
            <div>
              <Label>{t("resourceValue")}</Label>
              <Input value={resourceValue} onChange={(event) => setResourceValue(event.target.value)} />
            </div>
            <div>
              <Label>{t("chain")}</Label>
              <Input value={chainText} onChange={(event) => setChainText(event.target.value)} />
            </div>
            <div>
              <Label>{t("priority")}</Label>
              <Input value={priority} onChange={(event) => setPriority(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void saveDraft()}>{t("saveDraft")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
