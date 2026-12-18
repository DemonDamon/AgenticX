import type { AvatarSync, CardDiff, CardDiffChange, RoleCard } from "./api";

/** 与后端 _CARD_FIELD_ORDER 一致：差异只按这个顺序输出不相等的字段。 */
export const CARD_FIELD_ORDER = ["prompt", "tools", "skills", "brains"] as const;

function nameListsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function diffCards(current: RoleCard, target: RoleCard): CardDiffChange[] {
  const changes: CardDiffChange[] = [];
  for (const field of CARD_FIELD_ORDER) {
    if (field === "prompt") {
      if (current.prompt !== target.prompt) {
        changes.push({ field, before: current.prompt, after: target.prompt });
      }
      continue;
    }
    const before = current[field];
    const after = target[field];
    if (!nameListsEqual(before, after)) changes.push({ field, before, after });
  }
  return changes;
}

export function previewCardDiff(current: RoleCard, currentVersion: number, draft: RoleCard): CardDiff {
  return { from_version: currentVersion, to_version: currentVersion + 1, changes: diffCards(current, draft) };
}

export function parseNameList(text: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of text.split(/[,，;；\n]/)) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

export function formatNameList(list: string[]): string {
  return list.join(", ");
}

export function formatCardValue(value: unknown): string {
  if (Array.isArray(value)) return formatNameList(value.map(String));
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function formatTimestamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** avatar_sync 的三种可达结果对应的文案键（skipped 只出现在真人成员上，这里不会收到）。 */
export function avatarSyncNoticeKey(
  sync: AvatarSync,
): "teams.card.syncApplied" | "teams.card.syncAvatarNotFound" | "teams.card.syncDisabled" {
  if (sync.status === "avatar_not_found") return "teams.card.syncAvatarNotFound";
  if (sync.status === "disabled") return "teams.card.syncDisabled";
  return "teams.card.syncApplied";
}
