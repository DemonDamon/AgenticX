import { useEffect, useState } from "react";
import { useAppStore } from "../../store";
import { listTeams } from "./api";

export type TeamSpaceAvailability = "unknown" | "available" | "unavailable";

/**
 * 探测 Studio 是否提供团队接口：成功为 available，任何异常为 unavailable。
 * 初值 unknown 时入口按可用渲染，接口缺失由视图内部再处理。
 */
export function useTeamSpaceAvailability(enabled: boolean): TeamSpaceAvailability {
  const apiToken = useAppStore((s) => s.apiToken);
  const [availability, setAvailability] = useState<TeamSpaceAvailability>("unknown");

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    listTeams(apiToken)
      .then(() => {
        if (!cancelled) setAvailability("available");
      })
      .catch(() => {
        if (!cancelled) setAvailability("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [apiToken, enabled]);

  return availability;
}
