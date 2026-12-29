import { isValidUlid } from "../chat-history";
import type { TeamFlowShareInput } from "./types";

function hasOnly(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every((key) => fields.includes(key));
}

function validText(value: unknown, max: number): value is string {
  // Neither NUL nor unpaired surrogates can round-trip through PostgreSQL JSONB.
  return typeof value === "string" && value.length <= max && !/[\u0000\uD800-\uDFFF]/u.test(value);
}

function validLabel(value: unknown): value is string {
  return validText(value, 160) && !/[\r\n]/.test(value);
}

/** Validate both incoming previews and persisted metadata; never treat a flow definition as a preview. */
export function parseTeamFlowShare(value: unknown): TeamFlowShareInput | null {
  if (!hasOnly(value, ["team_id", "name", "description", "steps", "trigger_type"])) return null;
  const { team_id, name, description, steps, trigger_type } = value;
  if (typeof team_id !== "string" || !isValidUlid(team_id)
    || !validLabel(name) || !name.trim() || !validText(description, 4000)
    || !Array.isArray(steps) || steps.length < 1 || steps.length > 64
    || (trigger_type !== "manual" && trigger_type !== "schedule" && trigger_type !== "github")) return null;

  const preview: TeamFlowShareInput["steps"] = [];
  for (const step of steps) {
    if (!hasOnly(step, ["name", "role"]) || !validLabel(step.name) || !step.name.trim() || !validLabel(step.role)) {
      return null;
    }
    preview.push({ name: step.name.trim(), role: step.role.trim() });
  }
  return { team_id, name: name.trim(), description: description.trim(), steps: preview, trigger_type };
}
