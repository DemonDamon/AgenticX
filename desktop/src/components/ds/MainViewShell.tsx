import type { ReactNode } from "react";

/**
 * Shared scrollable container for the main-area landing views
 * (avatar gallery / projects / automation). Keeps padding, background and
 * scroll behaviour consistent across the three landing views.
 *
 * 「返回上一对话」入口在全局 Topbar，不在此壳层重复渲染。
 */
export function MainViewShell({ children }: { children: ReactNode }) {
  return (
    <div className="agx-landing-shell h-full min-h-0 w-full p-2 pt-0">
      <div className="agx-landing-panel h-full min-h-0 w-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[1080px] px-8 py-7">{children}</div>
      </div>
    </div>
  );
}
