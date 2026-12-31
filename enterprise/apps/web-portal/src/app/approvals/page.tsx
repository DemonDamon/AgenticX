"use client";

import { useCallback, useEffect, useState } from "react";

type Ticket = {
  id: string;
  requesterId: string;
  resourceValue: string;
  status: string;
};

export default function ApprovalsPage() {
  const [rows, setRows] = useState<Ticket[]>([]);
  const load = useCallback(async () => {
    const res = await fetch("/api/approval-tickets", { cache: "no-store" });
    const body = await res.json();
    setRows(Array.isArray(body?.data?.tickets) ? body.data.tickets : []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, decision: "approve" | "reject") {
    await fetch(`/api/approval-tickets/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    await load();
  }

  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-xl font-semibold">调用审批</h1>
      <p className="text-sm text-muted-foreground">高风险工具调用需批准后，用相同参数重试。</p>
      {rows.map((row) => (
        <div key={row.id} className="flex items-center justify-between rounded-md border px-3 py-2">
          <div>
            <div>{row.resourceValue}</div>
            <div className="text-sm">{row.status === "pending" ? "等待批准" : row.status}</div>
          </div>
          {row.status === "pending" ? (
            <div className="flex gap-2">
              <button type="button" onClick={() => void decide(row.id, "reject")}>
                拒绝
              </button>
              <button type="button" onClick={() => void decide(row.id, "approve")}>
                批准
              </button>
            </div>
          ) : null}
        </div>
      ))}
    </main>
  );
}
