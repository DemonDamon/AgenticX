/** User-visible product / meta-agent display name. */
export const DEFAULT_APP_DISPLAY_NAME = "Near";

/**
 * ED-071: single display-name knob shared with the Electron main process,
 * which reads the same variable name from process.env. Unset, empty, or
 * whitespace-only values fall back to the default brand name.
 */
export function resolveBrandingDisplayName(
  raw: string | null | undefined,
): string {
  const trimmed = String(raw ?? "").trim();
  return trimmed || DEFAULT_APP_DISPLAY_NAME;
}

export const APP_DISPLAY_NAME = resolveBrandingDisplayName(
  import.meta.env?.VITE_AGX_DISPLAY_NAME as string | undefined,
);
export const META_AGENT_DISPLAY_NAME = APP_DISPLAY_NAME;
export const APP_DESCRIPTION = "Near — AgenticX Desktop";
export const APP_TAGLINE = "Near, Always Near.";
/** Keep in sync with desktop/package.json `version`. */
export const APP_VERSION = "v0.6.5";

/** Legacy product names that should still resolve to the current brand. */
export const LEGACY_META_DISPLAY_NAMES = new Set<string>(["Machi", "machi", "meta"]);
