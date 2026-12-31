"use client";

import { adminFetch } from "../../../lib/admin-client-auth";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader } from "@agenticx/ui";

export default function ReplaySection() {
  const [kind, setKind] = useState<"access_rules" | "routing">("access_rules");
  const [draft, setDraft] = useState("[]");
  const [result, setResult] = useState("");

  async function run() {
    const parsed = JSON.parse(draft) as unknown;
    const body =
      kind === "routing"
        ? { kind, draftVirtualModels: parsed }
        : { kind, draftAccessRules: parsed };
    const res = await adminFetch("/api/replay-jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await res.json();
    setResult(JSON.stringify(payload.data?.result ?? payload, null, 2));
  }

  return (
    <div className="space-y-4">
      <PageHeader title="发布前回放" description="只读历史记录。路由分布与成本为估算。缺少判定字段的记录计入无法判断。" />
      <Card>
        <CardHeader>
          <CardTitle>回放任务</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Button variant={kind === "access_rules" ? "default" : "outline"} onClick={() => setKind("access_rules")}>
              访问规则
            </Button>
            <Button variant={kind === "routing" ? "default" : "outline"} onClick={() => setKind("routing")}>
              路由规则
            </Button>
          </div>
          <textarea className="min-h-40 w-full rounded-md border p-2 font-mono text-xs" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <Button onClick={() => void run()}>开始回放</Button>
          {result ? <pre className="overflow-auto rounded-md border p-2 text-xs">{result}</pre> : null}
        </CardContent>
      </Card>
    </div>
  );
}
