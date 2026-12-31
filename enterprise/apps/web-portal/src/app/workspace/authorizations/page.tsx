import Link from "next/link";
import { redirect } from "next/navigation";

import { getWorkspaceSessionFromCookies } from "../../../lib/session";
import { listUserGrants } from "../../../lib/user-oauth-store";
import { RevokeGrantButton } from "./revoke-button";

export default async function AuthorizationsPage() {
  const result = await getWorkspaceSessionFromCookies();
  if (result.status === "unauthenticated") {
    redirect("/auth");
  }
  if (result.status === "password_change_required") {
    redirect("/auth/change-password");
  }
  const grants = await listUserGrants(result.session.tenantId, result.session.userId);
  return (
    <main className="mx-auto max-w-[720px] space-y-4 p-6" data-testid="portal-authorizations-page">
      <h1 className="text-2xl font-semibold tracking-tight">我的授权</h1>
      {grants.length === 0 ? <p>当前没有已授权的外部服务。</p> : null}
      <ul className="space-y-3">
        {grants.map((grant) => (
          <li key={grant.server} className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <div className="font-medium">{grant.displayName}</div>
              <div className="text-sm text-muted-foreground">
                {grant.expiresAt ? `到期时间 ${grant.expiresAt}` : "未提供到期时间"}
              </div>
            </div>
            <RevokeGrantButton server={grant.server} />
          </li>
        ))}
      </ul>
      <Link href="/workspace">返回工作区</Link>
    </main>
  );
}
