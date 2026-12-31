"use client";

import { adminFetch } from "../../../lib/admin-client-auth";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader, toast } from "@agenticx/ui";

type Ticket = {
  id: string;
  requesterId: string;
  resourceValue: string;
  status: string;
};

export default function ApprovalTicketsSection() {
  const [rows, setRows] = useState<Ticket[]>([]);
  const load = useCallback(async () => {
    const res = await adminFetch("/api/approval-tickets", { cache: "no-store" });
    const body = await res.json();
    setRows(Array.isArray(body?.data?.tickets) ? body.data.tickets : []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, decision: "approve" | "reject") {
    const res = await adminFetch(`/api/approval-tickets/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    if (!res.ok) {
      toast.error("处理失败");
      return;
    }
    toast.success(decision === "approve" ? "已批准" : "已拒绝");
    await load();
  }

  return (
    <div className="space-y-4">
      <PageHeader title="调用审批" description="高风险工具调用需批准后才能继续。批准一次有效。" />
      <Card>
        <CardHeader>
          <CardTitle>待处理与历史</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center justify-between rounded-md border px-3 py-2">
              <div>
                <div className="font-medium">{row.resourceValue}</div>
                <div className="text-sm text-muted-foreground">
                  发起人 {row.requesterId} · {row.status === "pending" ? "等待批准" : row.status}
                </div>
              </div>
              {row.status === "pending" ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => void decide(row.id, "reject")}>
                    拒绝
                  </Button>
                  <Button size="sm" onClick={() => void decide(row.id, "approve")}>
                    批准
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
