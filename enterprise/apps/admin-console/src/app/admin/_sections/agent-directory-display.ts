export function formatAgentOriginLabel(origin: string | undefined): string {
  if (origin === "external") return "外部";
  if (origin === "employee") return "员工";
  return "企业";
}

export function formatAgentSpaceLabel(spaceId: string | null | undefined, slug?: string | null): string {
  if (!spaceId || slug === "default" || !slug) return "缺省空间";
  return slug;
}
