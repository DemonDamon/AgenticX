import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  QUICK_START_CATEGORIES,
  QUICK_START_PROMPT_KEYS,
  type QuickStartCategoryId,
} from "./quick-start-items";

type CategoriesProps = {
  activeId: QuickStartCategoryId | null;
  onToggle: (id: QuickStartCategoryId) => void;
};

export function QuickStartCategories({ activeId, onToggle }: CategoriesProps) {
  const { t } = useTranslation("chat");
  return (
    <div
      className="flex w-full flex-wrap items-center justify-start gap-2"
      role="tablist"
      aria-label={t("quickStart.categoriesAria")}
    >
      {QUICK_START_CATEGORIES.map((id) => {
        const active = activeId === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onToggle(id)}
            className={`inline-flex shrink-0 items-center rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium leading-none transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[rgba(var(--theme-color-rgb),0.45)] ${
              active
                ? "border-transparent bg-text-strong text-surface-base"
                : "border-[var(--chat-followup-chip-border)] bg-[var(--chat-followup-chip-bg)] text-text-muted hover:bg-[var(--chat-followup-chip-bg-hover)] hover:text-text-strong"
            }`}
          >
            {t(`quickStart.categories.${id}.label`)}
          </button>
        );
      })}
    </div>
  );
}

type SuggestionsProps = {
  categoryId: QuickStartCategoryId | null;
  onPick: (prompt: string) => void;
};

export function QuickStartSuggestions({ categoryId, onPick }: SuggestionsProps) {
  const { t } = useTranslation("chat");
  const baseKey = categoryId
    ? `quickStart.categories.${categoryId}.prompts`
    : "quickStart.defaultPrompts";
  return (
    <div className="relative z-10 mt-5 flex w-full max-w-[680px] flex-col items-start gap-2.5">
      {QUICK_START_PROMPT_KEYS.map((slot) => {
        const prompt = t(`${baseKey}.${slot}`);
        return (
          <button
            key={`${categoryId ?? "default"}-${slot}`}
            type="button"
            onClick={() => onPick(prompt)}
            className="group inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--chat-followup-chip-border)] bg-[var(--chat-followup-chip-bg)] px-4 py-2 text-left text-[13px] leading-snug text-text-primary transition-colors duration-150 hover:bg-[var(--chat-followup-chip-bg-hover)] hover:text-text-strong outline-none focus-visible:ring-2 focus-visible:ring-[rgba(var(--theme-color-rgb),0.45)]"
          >
            <span className="truncate">{prompt}</span>
            <ArrowUpRight
              className="h-3.5 w-3.5 shrink-0 text-text-faint transition duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-text-strong"
              strokeWidth={1.75}
              aria-hidden
            />
          </button>
        );
      })}
    </div>
  );
}
