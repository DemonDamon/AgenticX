import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { QUICK_START_IDS } from "./quick-start-items";

type Props = {
  onPick: (prompt: string) => void;
};

export function QuickStartCards({ onPick }: Props) {
  const { t } = useTranslation("chat");
  return (
    <div className="grid w-full max-w-[720px] grid-cols-2 gap-2.5 text-left md:grid-cols-3">
      {QUICK_START_IDS.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(t(`quickStart.${id}.prompt`))}
          className="agx-market-card group flex flex-col rounded-xl border border-border bg-surface-cardSolid px-3.5 py-3 text-left outline-none"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-text-strong">
              {t(`quickStart.${id}.title`)}
            </span>
            <ArrowUpRight
              className="h-3.5 w-3.5 shrink-0 text-text-faint opacity-0 transition duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
          <div className="mt-1 line-clamp-2 text-[11.5px] leading-[1.5] text-text-muted">
            {t(`quickStart.${id}.desc`)}
          </div>
        </button>
      ))}
    </div>
  );
}
