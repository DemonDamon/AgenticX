import {
  DndContext,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy } from "@dnd-kit/sortable";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { listSessionsCoalesced } from "../utils/list-sessions-coalesce";
import { shouldUsePaneTabs } from "../utils/pane-tab-mode";
import { useAppStore, type Avatar, type ChatPane as ChatPaneState } from "../store";
import { ChatPane } from "./ChatPane";
import { ManagedChatPane } from "./managed/ManagedChatPane";
import { isManagedPaneAvatarId } from "../utils/ma-pane";
import { PaneDivider } from "./PaneDivider";
import { SortablePaneWrapper } from "./SortablePaneWrapper";

function resolvePaneTabName(pane: ChatPaneState, avatars: Avatar[]): string {
  const aid = pane.avatarId;
  if (!aid || aid.startsWith("group:")) {
    return pane.avatarName;
  }
  return avatars.find((avatar) => avatar.id === aid)?.name || pane.avatarName;
}

type Props = {
  onOpenConfirm: (
    requestId: string,
    question: string,
    diff?: string,
    agentId?: string,
    context?: Record<string, unknown>
  ) => Promise<boolean>;
  onOpenClarification?: (
    requestId: string,
    prompt: string,
    options: string[],
    allowFreeText: boolean,
    agentId?: string,
    context?: Record<string, unknown>
  ) => Promise<{ answerText: string; selectedOptions: string[] } | null>;
  onSubmitClarification?: (
    requestId: string,
    answer: { answerText: string; selectedOptions: string[] },
    sessionId?: string,
    agentId?: string
  ) => Promise<boolean> | boolean;
  /** Project-shell mode: keep every pane mounted, show only the active one full-bleed (no tab strip / split). */
  focusedOnly?: boolean;
};

const COLUMNS = 2;
const MIN_PCT = 15;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/** session_id → session_name for the panes' sessions; refetched only when that id set changes. */
function usePaneSessionTitles(panes: ChatPaneState[]): Record<string, string> {
  const [titles, setTitles] = useState<Record<string, string>>({});
  const idsKey = panes
    .map((p) => (p.sessionId || "").trim())
    .filter(Boolean)
    .sort()
    .join(",");
  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;
    void listSessionsCoalesced(undefined)
      .then((r) => {
        if (cancelled || !r?.ok) return;
        const next: Record<string, string> = {};
        for (const row of r.sessions ?? []) {
          const name = String(row.session_name ?? "").trim();
          if (row.session_id && name) next[row.session_id] = name;
        }
        setTitles(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [idsKey]);
  return titles;
}

function PaneTabStrip({
  panes,
  activePaneId,
  onSelect,
}: {
  panes: ChatPaneState[];
  activePaneId: string;
  onSelect: (paneId: string) => void;
}) {
  const { t } = useTranslation("common");
  const avatars = useAppStore((s) => s.avatars);
  const removePane = useAppStore((s) => s.removePane);
  const titles = usePaneSessionTitles(panes);
  return (
    <div
      className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface-base/80 px-2 backdrop-blur-sm"
      role="tablist"
      aria-label={t("chatPanes")}
    >
      {panes.map((pane) => {
        const active = pane.id === activePaneId;
        const avatarLabel = resolvePaneTabName(pane, avatars);
        const title = titles[(pane.sessionId || "").trim()] || "";
        const label = title || avatarLabel;
        return (
          <div
            key={pane.id}
            className={`group flex max-w-[12rem] shrink-0 items-center rounded-md text-xs transition ${
              active
                ? "bg-surface-hover font-medium text-text-strong"
                : "text-text-muted hover:bg-surface-hover/60 hover:text-text-strong"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="min-w-0 truncate py-1 pl-2.5 pr-1"
              title={title ? `${avatarLabel} · ${title}` : avatarLabel}
              onClick={() => onSelect(pane.id)}
            >
              {label}
            </button>
            <button
              type="button"
              aria-label={t("closePane", { defaultValue: "Close pane" })}
              className={`mr-1 flex h-4 w-4 shrink-0 items-center justify-center rounded text-[11px] leading-none text-text-faint hover:bg-surface-card hover:text-text-strong ${
                active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                removePane(pane.id);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

function PaneDragOverlayPreview({ pane }: { pane: ChatPaneState }) {
  const avatars = useAppStore((s) => s.avatars);
  const label = resolvePaneTabName(pane, avatars);
  return (
    <div
      className="flex min-h-[40px] min-w-[200px] max-w-md cursor-grabbing flex-col justify-center rounded-lg border border-border bg-surface-card/95 px-4 py-2 shadow-lg shadow-black/40 backdrop-blur-sm"
      style={{ width: "min(100%, 360px)" }}
    >
      <div className="truncate text-sm font-medium text-text-strong">{label}</div>
    </div>
  );
}

function isProjectAssistantPane(pane: ChatPaneState): boolean {
  return Boolean(pane.avatarId?.startsWith("team-pm:"));
}

export function PaneManager({ onOpenConfirm, onOpenClarification, onSubmitClarification, focusedOnly }: Props) {
  const panes = useAppStore((s) => s.panes);
  const activePaneId = useAppStore((s) => s.activePaneId);
  const setActivePaneId = useAppStore((s) => s.setActivePaneId);
  const reorderPanes = useAppStore((s) => s.reorderPanes);
  const allDurablePanes = panes.filter((pane) => !pane.composePreview);
  // Ordinary chat view never splits or mixes project assistants (team-pm:*)
  // alongside regular tasks; keep them hidden-mounted so background streams survive.
  const durablePanes = focusedOnly
    ? allDurablePanes
    : allDurablePanes.filter((pane) => !isProjectAssistantPane(pane));
  const hiddenProjectPanes = focusedOnly
    ? []
    : allDurablePanes.filter((pane) => isProjectAssistantPane(pane));
  const previewPane = panes.find((pane) => pane.composePreview && pane.id === activePaneId);

  const paneCount = durablePanes.length;
  const rows = Math.ceil(paneCount / COLUMNS);

  const [colSizes, setColSizes] = useState<number[][]>(() =>
    Array.from({ length: rows }, () => [50, 50])
  );
  const [rowSizes, setRowSizes] = useState<number[]>(() =>
    Array.from({ length: rows }, () => 100 / rows)
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setContainerWidth(w);
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    })
  );

  const resetLayoutSizes = useCallback((count: number) => {
    const r = Math.ceil(count / COLUMNS);
    setColSizes(Array.from({ length: r }, () => [50, 50]));
    setRowSizes(Array.from({ length: r }, () => 100 / r));
  }, []);

  useEffect(() => {
    const newRows = Math.ceil(paneCount / COLUMNS);
    setColSizes((prev) =>
      Array.from({ length: newRows }, (_, i) => prev[i] ?? [50, 50])
    );
    setRowSizes((prev) => {
      const newEqual = 100 / newRows;
      // 行数变化时必须整行重算：从 1 行(100%) 增到 2 行时若沿用 prev[0]=100 会得到 [100,50]，合计 150%，
      // 多行布局底部会出现大块空白（第二行被挤出可视区域）。
      if (prev.length !== newRows) {
        return Array.from({ length: newRows }, () => newEqual);
      }
      return Array.from({ length: newRows }, (_, i) => prev[i] ?? newEqual);
    });
  }, [paneCount]);

  const handleColDrag = (rowIndex: number, delta: number) => {
    const width = containerRef.current?.clientWidth ?? 1;
    const deltaPct = (delta / width) * 100;
    setColSizes((prev) => {
      const next = prev.map((row) => [...row]);
      const left = next[rowIndex][0];
      const right = next[rowIndex][1];
      const newLeft = clamp(left + deltaPct, MIN_PCT, 100 - MIN_PCT);
      next[rowIndex][0] = newLeft;
      next[rowIndex][1] = clamp(left + right - newLeft, MIN_PCT, 100 - MIN_PCT);
      return next;
    });
  };

  const handleRowDrag = (topRowIndex: number, delta: number) => {
    const height = containerRef.current?.clientHeight ?? 1;
    const deltaPct = (delta / height) * 100;
    setRowSizes((prev) => {
      const next = [...prev];
      const top = next[topRowIndex];
      const bottom = next[topRowIndex + 1];
      const newTop = clamp(top + deltaPct, MIN_PCT, 100 - MIN_PCT);
      next[topRowIndex] = newTop;
      next[topRowIndex + 1] = clamp(top + bottom - newTop, MIN_PCT, 100 - MIN_PCT);
      return next;
    });
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  };

  const clearDrag = () => setActiveDragId(null);

  const handleDragEnd = (event: DragEndEvent) => {
    clearDrag();
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const fromIndex = panes.findIndex((p) => p.id === active.id);
    const toIndex = panes.findIndex((p) => p.id === over.id);
    if (fromIndex < 0 || toIndex < 0) return;
    reorderPanes(fromIndex, toIndex);
    resetLayoutSizes(paneCount);
  };

  const isMulti = paneCount >= 2;
  const paneTabMode = shouldUsePaneTabs({
    containerWidth,
    paneCount,
    windowWidth: typeof window !== "undefined" ? window.innerWidth : 0,
  });
  const paneIds = durablePanes.map((p) => p.id);
  const activeDragPane = activeDragId ? durablePanes.find((p) => p.id === activeDragId) : undefined;

  const renderChatPane = (pane: ChatPaneState, isFocused: boolean) =>
    isManagedPaneAvatarId(pane.avatarId) ? (
      <ManagedChatPane paneId={pane.id} focused={isFocused} onFocus={() => setActivePaneId(pane.id)} />
    ) : (
      <ChatPane
        paneId={pane.id}
        focused={isFocused}
        onFocus={() => setActivePaneId(pane.id)}
        onOpenConfirm={onOpenConfirm}
        onOpenClarification={onOpenClarification}
        onSubmitClarification={onSubmitClarification}
      />
    );

  if (focusedOnly) {
    return (
      <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {previewPane ? (
          <div className="flex h-full min-h-0 flex-1 overflow-hidden">
            {renderChatPane(previewPane, true)}
          </div>
        ) : (
          durablePanes.map((pane) => {
            const isFocused = activePaneId === pane.id;
            return (
              <div
                key={pane.id}
                className={
                  isFocused ? "flex h-full min-h-0 flex-1 overflow-hidden" : "hidden"
                }
                aria-hidden={!isFocused}
              >
                {renderChatPane(pane, isFocused)}
              </div>
            );
          })
        )}
      </div>
    );
  }

  const hiddenProjectHost =
    hiddenProjectPanes.length > 0 ? (
      <div className="hidden" aria-hidden>
        {hiddenProjectPanes.map((pane) => (
          <div key={pane.id}>{renderChatPane(pane, false)}</div>
        ))}
      </div>
    ) : null;

  if (previewPane) {
    return (
      <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {durablePanes.length >= 2 ? (
          <PaneTabStrip
            panes={durablePanes}
            activePaneId={activePaneId}
            onSelect={setActivePaneId}
          />
        ) : null}
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          {renderChatPane(previewPane, true)}
        </div>
        {hiddenProjectHost}
      </div>
    );
  }

  const multiPaneMinWidth = isMulti
    ? clamp(Math.floor((containerWidth || 680) / paneCount) - 8, 240, 320)
    : undefined;

  const tabBody = paneTabMode ? (
    <>
      <PaneTabStrip
        panes={durablePanes}
        activePaneId={activePaneId}
        onSelect={setActivePaneId}
      />
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {durablePanes.map((pane) => {
          const isFocused = activePaneId === pane.id;
          return (
            <div
              key={pane.id}
              className={
                isFocused
                  ? "flex h-full min-w-0 overflow-hidden"
                  : "pointer-events-none absolute inset-0 hidden overflow-hidden"
              }
              aria-hidden={!isFocused}
            >
              {renderChatPane(pane, isFocused)}
            </div>
          );
        })}
      </div>
    </>
  ) : null;

  const layoutTwoOrFewer = (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      {durablePanes.map((pane, index) => {
        const widthPct =
          paneCount === 1 ? 100 : colSizes[0]?.[index] ?? 100 / paneCount;
        const isLast = index === durablePanes.length - 1;
        const isFocused = activePaneId === pane.id;
        const outerStyle = {
          width: `${widthPct}%`,
          minWidth: multiPaneMinWidth,
        } as const;

        const inner = (
          <>
            <div
              className={`flex h-full min-w-0 flex-1 overflow-hidden ${
                isFocused && isMulti ? "bg-[rgba(255,255,255,0.015)]" : ""
              }`}
            >
              {renderChatPane(pane, isFocused)}
            </div>
            {!isLast && paneCount === 2 ? (
              <PaneDivider direction="horizontal" onDrag={(delta) => handleColDrag(0, delta)} />
            ) : null}
          </>
        );

        if (paneCount < 2) {
          return (
            <div
              key={pane.id}
              className="flex h-full min-w-0 overflow-hidden"
              style={outerStyle}
            >
              {inner}
            </div>
          );
        }

        return (
          <SortablePaneWrapper
            key={pane.id}
            id={pane.id}
            className="flex h-full min-w-0 overflow-hidden"
            style={outerStyle}
          >
            {inner}
          </SortablePaneWrapper>
        );
      })}
    </div>
  );

  const layoutMultiRow = (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      {Array.from({ length: rows }, (_, rowIndex) => {
        const rowPanes = durablePanes.slice(rowIndex * COLUMNS, rowIndex * COLUMNS + COLUMNS);
        const rowHeightPct = rowSizes[rowIndex] ?? 100 / rows;
        const isLastRow = rowIndex === rows - 1;

        return (
          <div
            key={rowIndex}
            className="flex min-h-0 min-w-0 flex-col"
            style={{ height: `${rowHeightPct}%` }}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
              {rowPanes.map((pane, colIndex) => {
                const colPcts = colSizes[rowIndex] ?? [50, 50];
                const widthPct = colPcts[colIndex] ?? 50;
                const isLastCol = colIndex === rowPanes.length - 1;
                const isFocused = activePaneId === pane.id;

                const outerStyle = {
                  width: `${widthPct}%`,
                  minWidth: multiPaneMinWidth ?? 240,
                } as const;

                return (
                  <SortablePaneWrapper
                    key={pane.id}
                    id={pane.id}
                    className="flex h-full min-w-0 overflow-hidden"
                    style={outerStyle}
                  >
                    <div
                      className={`flex h-full min-w-0 flex-1 overflow-hidden ${
                        isFocused ? "bg-[rgba(255,255,255,0.015)]" : ""
                      }`}
                    >
                      {renderChatPane(pane, isFocused)}
                    </div>
                    {!isLastCol && rowPanes.length === 2 ? (
                      <PaneDivider
                        direction="horizontal"
                        onDrag={(delta) => handleColDrag(rowIndex, delta)}
                      />
                    ) : null}
                  </SortablePaneWrapper>
                );
              })}
            </div>

            {!isLastRow ? (
              <PaneDivider
                direction="vertical"
                onDrag={(delta) => handleRowDrag(rowIndex, delta)}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );

  if (paneCount <= 2) {
    if (paneCount < 2) {
      return (
        <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {layoutTwoOrFewer}
          {hiddenProjectHost}
        </div>
      );
    }
    if (paneTabMode) {
      return (
        <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {tabBody}
          {hiddenProjectHost}
        </div>
      );
    }
    return (
      <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={clearDrag}
        >
          <SortableContext items={paneIds} strategy={rectSortingStrategy}>
            {layoutTwoOrFewer}
          </SortableContext>
          <DragOverlay dropAnimation={{ duration: 200, easing: "cubic-bezier(0.25,1,0.5,1)" }}>
            {activeDragPane ? <PaneDragOverlayPreview pane={activeDragPane} /> : null}
          </DragOverlay>
        </DndContext>
        {hiddenProjectHost}
      </div>
    );
  }

  if (paneTabMode) {
    return (
      <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {tabBody}
        {hiddenProjectHost}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={clearDrag}
      >
        <SortableContext items={paneIds} strategy={rectSortingStrategy}>
          {layoutMultiRow}
        </SortableContext>
        <DragOverlay dropAnimation={{ duration: 200, easing: "cubic-bezier(0.25,1,0.5,1)" }}>
          {activeDragPane ? <PaneDragOverlayPreview pane={activeDragPane} /> : null}
        </DragOverlay>
      </DndContext>
      {hiddenProjectHost}
    </div>
  );
}
