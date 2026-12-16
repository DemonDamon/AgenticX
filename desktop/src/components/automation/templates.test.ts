import { describe, expect, it } from "vitest";

import { AUTOMATION_TEMPLATES } from "./templates";

/**
 * ED-096 (周期报告实际产出核验) — template-definition pins, pure data only.
 *
 * D2 (coordinator default, 2026-12-16): acceptance is the built-in
 * automation template-task chain, NOT an installable skill. This file pins
 * the template's current prompt/frequency verbatim and records that the
 * template is not a skill (no skill-shaped fields): template presence must
 * never be claimed as skill presence. Real report generation from this
 * prompt stays blocked (D3) and is not asserted here.
 *
 * D1: the statistical window ("本周") exists only in prompt text; the
 * frequency fields express the dispatch clock, not the period. The exact
 * key-set assertions lock that boundary.
 */

const WEEKLY = AUTOMATION_TEMPLATES.filter((tpl) => tpl.id === "weekly-work-report");

describe("ED-096 weekly-work-report template", () => {
  it("test_weekly_work_report_template_semantics: exists once with verbatim prompt semantics", () => {
    expect(WEEKLY).toHaveLength(1);
    const tpl = WEEKLY[0];

    expect(tpl.name).toBe("每周工作周报");
    expect(tpl.icon).toBe("FileText");
    expect(tpl.description).toBe("每周五汇总仓库 PR 与 Issue 进展，生成结构化周报。");
    expect(tpl.defaultPrompt).toBe(
      "汇总本周的工作进展，整理代码提交、PR 合并、Issue 关闭情况，按模块分类输出结构化周报。",
    );

    // AC-1.1 semantic substrings (prompt-text weekly window per D1).
    for (const fragment of ["本周", "代码提交", "PR 合并", "Issue 关闭", "按模块分类", "结构化周报"]) {
      expect(tpl.defaultPrompt).toContain(fragment);
    }
  });

  it("test_weekly_work_report_schedule_is_dispatch_not_period: Friday 17:00 dispatch, no structured period fields", () => {
    const tpl = WEEKLY[0];

    expect(tpl.defaultFrequency).toEqual({ type: "daily", time: "17:00", days: [5] });

    // Exact key sets: the template carries no structured period window
    // (no start/end/week fields) and no skill-shaped fields (D1/D2).
    expect(Object.keys(tpl).sort()).toEqual([
      "defaultFrequency",
      "defaultPrompt",
      "description",
      "icon",
      "id",
      "name",
    ]);
    expect(Object.keys(tpl.defaultFrequency).sort()).toEqual(["days", "time", "type"]);
    for (const periodKey of [
      "period",
      "periodStart",
      "periodEnd",
      "startDate",
      "endDate",
      "weekStart",
      "skillId",
      "skill",
    ]) {
      expect(tpl).not.toHaveProperty(periodKey);
      expect(tpl.defaultFrequency).not.toHaveProperty(periodKey);
    }
  });

  it("template-to-draft mapping fields mirror AutomationTab handleTemplateSelect verbatim", () => {
    // Anchor (code-read, not imported): AutomationTab.tsx handleTemplateSelect
    // builds { prompt: tpl.defaultPrompt, frequency: { ...tpl.defaultFrequency },
    // enabled: true, fromTemplate: tpl.id }. The draft shape pinned here is
    // what tests/ed096_periodic_report.check.py mirrors on the server side.
    const tpl = WEEKLY[0];
    const draft = {
      prompt: tpl.defaultPrompt,
      frequency: { ...tpl.defaultFrequency },
      enabled: true,
      fromTemplate: tpl.id,
    };

    expect(draft.prompt).toBe(
      "汇总本周的工作进展，整理代码提交、PR 合并、Issue 关闭情况，按模块分类输出结构化周报。",
    );
    expect(draft.frequency).toEqual({ type: "daily", time: "17:00", days: [5] });
    expect(draft.fromTemplate).toBe("weekly-work-report");
    // The frequency is copied, not aliased to the template constant.
    expect(draft.frequency).not.toBe(tpl.defaultFrequency);
  });
});
