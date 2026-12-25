import { Bot, Maximize2, Minus, Plus, Workflow, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../../store";
import { ThemedAvatarImage } from "../../ds/ThemedAvatarImage";
import type { TeamMember } from "../api";
import type { FlowDefinition, FlowNode } from "./flow-types";

type Props = { definition: FlowDefinition; members: TeamMember[] };

const WIDTH = 188;
const HEIGHT = 52;
const STEP_X = WIDTH + 60;
const STEP_Y = HEIGHT + 36;
const ICON_BUTTON = "agx-topbar-btn agx-topbar-btn--icon-only";

// Only forward dependencies assign columns. A return edge must not move its target.
function layout({ nodes, edges }: FlowDefinition) {
  const pending = new Map(nodes.map((node) => [node.id, node]));
  const columns: FlowNode[][] = [];
  const forward = edges.filter((edge) => edge.branch !== "return");
  while (pending.size) {
    const blocked = new Set(forward.filter((edge) => pending.has(edge.source)).map((edge) => edge.target));
    const next = Array.from(pending.values()).filter((node) => !blocked.has(node.id));
    // Keep malformed legacy cycles visible without looping indefinitely.
    if (!next.length) next.push(...pending.values());
    columns.push(next);
    next.forEach((node) => pending.delete(node.id));
  }
  const height = Math.max(1, ...columns.map((column) => column.length)) * STEP_Y + 36;
  const width = Math.max(1, columns.length) * STEP_X;
  const positions = new Map<string, { x: number; y: number }>();
  columns.forEach((column, i) => column.forEach((node, j) => {
    positions.set(node.id, {
      x: i * STEP_X + STEP_X / 2,
      y: height / 2 + (j - (column.length - 1) / 2) * STEP_Y,
    });
  }));
  return { positions, width, height };
}

function Graph({ definition, members, zoom }: Props & { zoom?: number }) {
  const { t } = useTranslation("workspace");
  const avatars = useAppStore((s) => s.avatars);
  const arrow = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  const { positions, width, height } = useMemo(() => layout(definition), [definition]);

  useEffect(() => {
    const element = viewport.current;
    if (!element || zoom !== undefined || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setFit(Math.max(0.75, Math.min(1, element.clientWidth / width, element.clientHeight / height)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width, height, zoom]);

  return (
    <div ref={viewport} className="h-full w-full overflow-auto rounded-[inherit] bg-surface-card"
      style={{ backgroundImage: "radial-gradient(var(--border-strong) 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
      <div className="flex min-h-full min-w-full items-center justify-center" style={{ width: "max-content" }}>
        <div className="relative shrink-0" style={{ width, height, zoom: zoom ?? fit }}>
          <svg width={width} height={height} className="absolute inset-0 text-text-faint" aria-hidden="true">
            <defs>
              <marker id={arrow} markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
                <path d="M0 0L6 3L0 6Z" fill="currentColor" />
              </marker>
            </defs>
            {definition.edges.map(({ source, target, branch }, index) => {
              const from = positions.get(source);
              const to = positions.get(target);
              if (!from || !to) return null;
              const right = from.x + WIDTH / 2;
              const left = to.x - WIDTH / 2;
              const adjacent = to.x - from.x === STEP_X;
              const lane = to.x > from.x ? 14 : height - 14;
              const path = adjacent
                ? `M${right} ${from.y} C${right + 30} ${from.y} ${left - 30} ${to.y} ${left} ${to.y}`
                : `M${right} ${from.y} h14 V${lane} H${left - 14} V${to.y} H${left}`;
              return (
                <g key={index}>
                  <path d={path} stroke="currentColor" strokeWidth="1.5" fill="none"
                    strokeDasharray={branch === "return" ? "4 3" : undefined} markerEnd={`url(#${arrow})`} />
                  {branch && (
                    <text x={(right + left) / 2} y={(adjacent ? (from.y + to.y) / 2 : lane) - 4}
                      textAnchor="middle" fontSize="10" fill="var(--text-muted)">
                      {t(`teams.flows.edge.branchNames.${branch}`)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {definition.nodes.map((node) => {
            const position = positions.get(node.id)!;
            const member = members.find((item) => item.member_kind === "agent" && item.member_id === node.config.agent_id);
            const avatar = member && avatars.find((item) => item.id === member.avatar_id);
            const agent = avatar?.name.trim() || member?.role_name.trim() || t("teams.members.unnamed");
            const type = t(`teams.flows.node.typeNames.${node.type}`);
            const name = node.name?.trim() && node.name.trim() !== node.id ? node.name.trim() : type;
            return (
              <div key={node.id} className="absolute flex items-center gap-2 rounded-xl border border-border bg-[var(--surface-popover)] px-2"
                style={{ width: WIDTH, height: HEIGHT, left: position.x - WIDTH / 2, top: position.y - HEIGHT / 2 }}>
                <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-card text-text-muted">
                  {avatar?.avatarUrl
                    ? <ThemedAvatarImage src={avatar.avatarUrl} alt={agent} className="size-full object-cover" />
                    : node.type === "role_step" ? <Bot size={17} /> : <Workflow size={16} />}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-text-strong" title={name}>{name}</p>
                  {node.type === "role_step" ? (
                    <p className="truncate text-[11px] text-text-muted" title={agent}>@{agent}</p>
                  ) : name !== type && <p className="truncate text-[11px] text-text-muted">{type}</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function FlowPreview({ definition, members }: Props) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const title = t("teams.flows.detail.preview");
  const expanded = zoom !== null;

  useEffect(() => {
    const element = dialog.current;
    if (!element || !expanded) return;
    if (element.showModal) element.showModal();
    else element.open = true;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setZoom(null);
    };
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("keydown", close, true);
      if (element.close) element.close();
      else element.open = false;
    };
  }, [expanded]);

  return (
    <div role="group" aria-label={title} className="relative h-52 min-w-0 rounded-xl border border-border">
      <Graph definition={definition} members={members} />
      <div className="absolute right-2 top-2 rounded-lg border border-border bg-[var(--surface-popover)]">
        <button type="button" className={ICON_BUTTON} aria-label={t("teams.flows.detail.expand")}
          onClick={() => setZoom(100)}>
          <Maximize2 size={15} />
        </button>
      </div>
      <dialog ref={dialog} aria-label={title}
        className="fixed inset-0 z-modal m-0 h-screen max-h-none w-screen max-w-none bg-[var(--surface-base)] p-0 text-text-primary"
        onCancel={() => setZoom(null)}>
        {zoom !== null && (
          <>
            <Graph definition={definition} members={members} zoom={zoom / 100} />
            <div className="absolute right-3 top-3 flex items-center gap-[var(--agx-topbar-icon-gap)] rounded-lg border border-border bg-[var(--surface-popover)] p-1">
              <button type="button" className={ICON_BUTTON} aria-label={t("teams.flows.detail.zoomOut")}
                disabled={zoom <= 20} onClick={() => setZoom(zoom - 20)}><Minus size={15} /></button>
              <span className="w-10 text-center text-xs tabular-nums">{zoom}%</span>
              <button type="button" className={ICON_BUTTON} aria-label={t("teams.flows.detail.zoomIn")}
                disabled={zoom >= 200} onClick={() => setZoom(zoom + 20)}><Plus size={15} /></button>
              <button type="button" aria-label={common("close")} className={ICON_BUTTON}
                onClick={() => setZoom(null)}><X size={16} /></button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
