export const QUICK_START_CATEGORIES = [
  "docs",
  "data",
  "code",
  "minutes",
  "plan",
  "translate",
] as const;

export type QuickStartCategoryId = (typeof QUICK_START_CATEGORIES)[number];

export const QUICK_START_PROMPT_KEYS = ["p1", "p2", "p3", "p4"] as const;

export type QuickStartPromptKey = (typeof QUICK_START_PROMPT_KEYS)[number];
