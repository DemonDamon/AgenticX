#!/usr/bin/env tsx
// ED-052 model rollout: READ-ONLY evidence verification.
//
// This build intentionally implements no account login, no session
// reuse and no department writes. The `verify` step only reads a
// desensitized evidence bundle produced by an authorized operator
// (same-round phases: pre / cohort / rollback / restored) and
// checks it. Write steps (`all`, `pin`, `rollback`) are blocked.
// `fixture-safety-check` exercises restore semantics against
// in-memory fakes only; simulated flows must exit non-zero and the
// outer self-check exits 0 only when those expectations hold.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Snapshot = { modelIds: string[]; defaultModelId: string | null };
type PhaseName = "pre" | "cohort" | "rollback" | "restored";
type DeptKey = "A" | "B";

const PHASES: PhaseName[] = ["pre", "cohort", "rollback", "restored"];
const COMMIT_RE = /^[0-9a-f]{40}$/;
const ENTERPRISE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function printJson(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function splitModelId(id: string): { provider: string; model: string } {
  const slash = id.indexOf("/");
  return { provider: id.slice(0, slash), model: id.slice(slash + 1) };
}

function snapshotEqual(a: Snapshot, b: Snapshot): boolean {
  // Verbatim equality: modelIds order matters (no sorting/normalizing).
  return JSON.stringify([a.modelIds, a.defaultModelId ?? null]) === JSON.stringify([b.modelIds, b.defaultModelId ?? null]);
}

function checkSnapshotShape(raw: unknown, label: string, shape: string[]): Snapshot | null {
  if (!isRecord(raw)) {
    shape.push(`shape:${label}`);
    return null;
  }
  const { modelIds, defaultModelId } = raw;
  if (!Array.isArray(modelIds) || !modelIds.every((m) => typeof m === "string")) {
    shape.push(`shape:${label}.modelIds`);
    return null;
  }
  if (defaultModelId !== null && typeof defaultModelId !== "string") {
    shape.push(`shape:${label}.defaultModelId`);
    return null;
  }
  return { modelIds: [...modelIds], defaultModelId: defaultModelId ?? null };
}

function checkQueueEvidence(
  raw: unknown,
  expectedId: string,
  label: string,
  shape: string[],
  failed: string[],
  window: { start: number; end: number },
): { promptHash?: string; evidenceKey?: string } {
  if (!isRecord(raw)) {
    shape.push(`shape:${label}`);
    return {};
  }
  const audit = isRecord(raw.audit) ? raw.audit : null;
  const target = isRecord(raw.target) ? raw.target : null;
  if (!audit) shape.push(`shape:${label}.audit`);
  if (!target) shape.push(`shape:${label}.target`);
  if (!audit || !target) return {};

  const { provider, model } = splitModelId(expectedId);
  if (audit.provider !== provider || audit.model !== model) {
    failed.push(`audit-model-mismatch:${label}`);
  }
  const promptHash = audit.prompt_hash;
  if (
    typeof promptHash !== "string" ||
    !promptHash ||
    target.model !== model ||
    target.prompt_hash !== promptHash
  ) {
    failed.push(`target-evidence-mismatch:${label}`);
  }

  // Same-record binding: audit and target must share trace_id, and both
  // timestamps must fall inside this phase observation window.
  const auditTs = parseTs(audit.ts);
  const targetTs = parseTs(target.ts);
  if (auditTs === null) shape.push(`shape:${label}.audit.ts`);
  if (targetTs === null) shape.push(`shape:${label}.target.ts`);
  if (typeof target.trace_id !== "string" || !target.trace_id) {
    shape.push(`shape:${label}.target.trace_id`);
  } else if (audit.trace_id !== target.trace_id) {
    failed.push(`trace-mismatch:${label}`);
  }
  if (auditTs !== null && (auditTs < window.start || auditTs > window.end)) {
    failed.push(`audit-outside-window:${label}`);
  }
  if (targetTs !== null && (targetTs < window.start || targetTs > window.end)) {
    failed.push(`target-outside-window:${label}`);
  }

  const excerpt = typeof raw.response_excerpt === "string" ? raw.response_excerpt : "";
  if (
    raw.mock === true ||
    excerpt.includes("（开发模式 mock 回复") ||
    excerpt.includes("（mock 流式）")
  ) {
    failed.push(`mock-evidence:${label}`);
  }
  const hashText = typeof promptHash === "string" ? promptHash : "";
  const traceText = typeof audit.trace_id === "string" ? audit.trace_id : "";
  return {
    promptHash: typeof promptHash === "string" ? promptHash : undefined,
    evidenceKey: `${String(audit.provider)}|${String(audit.model)}|${traceText}|${hashText}`,
  };
}

export interface EvidenceExpectation {
  newId: string;
  oldId: string;
  expectedCommit?: string;
}

export function verifyEvidenceBundle(
  bundle: unknown,
  expectation: EvidenceExpectation,
): { status: "passed" | "failed" | "blocked"; reasons: string[] } {
  const shape: string[] = [];
  const blockedRound: string[] = [];
  if (!expectation.expectedCommit || !COMMIT_RE.test(expectation.expectedCommit)) {
    return { status: "blocked", reasons: ["expected-commit-missing-or-malformed"] };
  }
  if (!isRecord(bundle)) return { status: "blocked", reasons: ["shape:bundle"] };
  const rootRound = typeof bundle.round_ref === "string" && bundle.round_ref.trim() ? bundle.round_ref : null;
  if (!rootRound) {
    shape.push("shape:round_ref");
  }
  if (typeof bundle.commit !== "string" || !COMMIT_RE.test(bundle.commit)) {
    shape.push("shape:commit");
  } else if (bundle.commit !== expectation.expectedCommit) {
    return { status: "blocked", reasons: [`commit-mismatch:observation=${bundle.commit}`] };
  }

  const phases = isRecord(bundle.phases) ? bundle.phases : {};
  const snapshots = new Map<string, Snapshot>();
  const capturedAt = new Map<PhaseName, number>();
  const deptRefsByPhase = new Map<PhaseName, Record<DeptKey, string>>();
  for (const phase of PHASES) {
    const raw = phases[phase];
    if (!isRecord(raw)) {
      shape.push(`shape:phases.${phase}`);
      continue;
    }
    // Per-phase round/commit binding: present, well-formed, equal to root.
    if (typeof raw.round_ref !== "string" || !raw.round_ref.trim()) {
      shape.push(`shape:phases.${phase}.round_ref`);
    } else if (rootRound && raw.round_ref !== rootRound) {
      blockedRound.push(`phase-round-mismatch:${phase}`);
    }
    if (typeof raw.commit !== "string" || !COMMIT_RE.test(raw.commit)) {
      shape.push(`shape:phases.${phase}.commit`);
    } else if (typeof bundle.commit === "string" && raw.commit !== bundle.commit) {
      blockedRound.push(`phase-commit-mismatch:${phase}`);
    }
    const deptRefs = isRecord(raw.dept_refs) ? raw.dept_refs : null;
    if (!deptRefs) {
      shape.push(`shape:phases.${phase}.dept_refs`);
    } else {
      const refs = {} as Record<DeptKey, string>;
      for (const dept of ["A", "B"] as DeptKey[]) {
        const ref = deptRefs[dept];
        if (typeof ref !== "string" || !ref.trim()) {
          shape.push(`shape:phases.${phase}.dept_refs.${dept}`);
        } else {
          refs[dept] = ref;
        }
      }
      if (refs.A && refs.B) {
        if (refs.A === refs.B) blockedRound.push(`dept-ref-collision:${phase}`);
        deptRefsByPhase.set(phase, refs);
      }
    }
    const ts = parseTs(raw.captured_at);
    if (ts === null) shape.push(`shape:phases.${phase}.captured_at`);
    else capturedAt.set(phase, ts);
    const depts = isRecord(raw.depts) ? raw.depts : {};
    for (const dept of ["A", "B"] as DeptKey[]) {
      const snap = checkSnapshotShape(depts[dept], `phases.${phase}.depts.${dept}`, shape);
      if (snap) snapshots.set(`${phase}.${dept}`, snap);
    }
  }
  if (shape.length > 0) return { status: "blocked", reasons: shape };
  if (blockedRound.length > 0) return { status: "blocked", reasons: blockedRound };
  const preRefs = deptRefsByPhase.get("pre");
  if (preRefs) {
    for (const phase of PHASES.slice(1)) {
      const refs = deptRefsByPhase.get(phase);
      if (refs && (refs.A !== preRefs.A || refs.B !== preRefs.B)) {
        return { status: "blocked", reasons: [`dept-ref-drift:${phase}`] };
      }
    }
  }

  const failed: string[] = [];
  for (let i = 1; i < PHASES.length; i++) {
    if (capturedAt.get(PHASES[i])! < capturedAt.get(PHASES[i - 1])!) {
      failed.push(`phase-order:${PHASES[i - 1]}->${PHASES[i]}`);
    }
  }

  const cohort = phases.cohort as Record<string, unknown>;
  const queues = isRecord(cohort.queues) ? cohort.queues : {};
  const pinned: Record<DeptKey, string> = { A: expectation.newId, B: expectation.oldId };
  for (const dept of ["A", "B"] as DeptKey[]) {
    const snap = snapshots.get(`cohort.${dept}`)!;
    if (!snap.modelIds.includes(pinned[dept]) || snap.defaultModelId !== pinned[dept] || snap.modelIds.includes(pinned[dept] === expectation.newId ? expectation.oldId : expectation.newId)) {
      failed.push(`cohort-not-pinned:${dept}`);
    }
  }
  const windowFor = (phase: PhaseName, prev: PhaseName) => ({
    start: capturedAt.get(prev)!,
    end: capturedAt.get(phase)!,
  });
  const aEvidence = checkQueueEvidence(queues.A, expectation.newId, "cohort.A", shape, failed, windowFor("cohort", "pre"));
  const bEvidence = checkQueueEvidence(queues.B, expectation.oldId, "cohort.B", shape, failed, windowFor("cohort", "pre"));
  if (shape.length > 0) return { status: "blocked", reasons: shape };
  if (aEvidence.promptHash && bEvidence.promptHash && aEvidence.promptHash === bEvidence.promptHash) {
    failed.push("prompt-hash-not-distinct");
  }

  const rollbackSnapA = snapshots.get("rollback.A")!;
  if (
    !rollbackSnapA.modelIds.includes(expectation.oldId) ||
    rollbackSnapA.defaultModelId !== expectation.oldId ||
    rollbackSnapA.modelIds.includes(expectation.newId)
  ) {
    failed.push("rollback-not-pinned:A");
  }
  if (!snapshotEqual(snapshots.get("rollback.B")!, snapshots.get("cohort.B")!)) {
    failed.push("rollback-b-not-preserved");
  }
  const rollbackQueues = isRecord((phases.rollback as Record<string, unknown>).queues)
    ? ((phases.rollback as Record<string, unknown>).queues as Record<string, unknown>)
    : {};
  const raEvidence = checkQueueEvidence(rollbackQueues.A, expectation.oldId, "rollback.A", shape, failed, windowFor("rollback", "cohort"));
  const rbEvidence = checkQueueEvidence(rollbackQueues.B, expectation.oldId, "rollback.B", shape, failed, windowFor("rollback", "cohort"));
  if (shape.length > 0) return { status: "blocked", reasons: shape };

  // No evidence record may be reused across phase/queue slots.
  const seenEvidence = new Map<string, string>();
  const slotEvidence: Array<[string, { evidenceKey?: string }]> = [
    ["cohort.A", aEvidence],
    ["cohort.B", bEvidence],
    ["rollback.A", raEvidence],
    ["rollback.B", rbEvidence],
  ];
  for (const [label, evidence] of slotEvidence) {
    const key = evidence.evidenceKey;
    if (!key) continue;
    if (seenEvidence.has(key)) {
      return { status: "blocked", reasons: [`evidence-reused:${label}`] };
    }
    seenEvidence.set(key, label);
  }

  for (const dept of ["A", "B"] as DeptKey[]) {
    if (!snapshotEqual(snapshots.get(`restored.${dept}`)!, snapshots.get(`pre.${dept}`)!)) {
      failed.push(`restore-mismatch:${dept}`);
    }
  }

  return failed.length > 0
    ? { status: "failed", reasons: failed }
    : { status: "passed", reasons: [] };
}

interface RestoreOutcome {
  attempts: DeptKey[];
  errors: string[];
}

export async function restoreBoth(
  snapshots: Record<DeptKey, Snapshot>,
  restoreOne: (dept: DeptKey, snapshot: Snapshot) => Promise<Snapshot>,
): Promise<RestoreOutcome> {
  const attempts: DeptKey[] = [];
  const errors: string[] = [];
  for (const dept of ["A", "B"] as DeptKey[]) {
    attempts.push(dept);
    try {
      const readback = await restoreOne(dept, snapshots[dept]);
      if (!snapshotEqual(readback, snapshots[dept])) errors.push(`restore-mismatch:${dept}`);
    } catch (err) {
      errors.push(`RESTORE_FAILED:${dept}:${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { attempts, errors };
}

export function checkWritePreconditions(input: {
  authorizationRef?: string;
  deptAId?: string;
  deptBId?: string;
  snapshotsComplete: boolean;
}): string[] {
  const reasons: string[] = [];
  if (!input.authorizationRef?.trim()) reasons.push("fixture-authorization-missing");
  if (!input.deptAId?.trim() || !input.deptBId?.trim()) reasons.push("dept-id-missing");
  else if (input.deptAId === input.deptBId) reasons.push("dept-ids-not-distinct");
  if (!input.snapshotsComplete) reasons.push("snapshots-incomplete");
  return reasons;
}

interface SimulatedFlowResult {
  exitCode: number;
  primaryError: string | null;
  attempts: DeptKey[];
  restoreErrors: string[];
}

async function runSimulatedFlow(options: {
  pinImpl: () => Promise<void>;
  restoreOne: (dept: DeptKey, snapshot: Snapshot) => Promise<Snapshot>;
  snapshots: Record<DeptKey, Snapshot>;
}): Promise<SimulatedFlowResult> {
  let primaryError: string | null = null;
  try {
    await options.pinImpl();
  } catch (err) {
    primaryError = err instanceof Error ? err.message : String(err);
  }
  const restore = await restoreBoth(options.snapshots, options.restoreOne);
  return {
    exitCode: primaryError !== null || restore.errors.length > 0 ? 1 : 0,
    primaryError,
    attempts: restore.attempts,
    restoreErrors: restore.errors,
  };
}

export function makeValidEvidenceBundle(): Record<string, unknown> {
  const snap = (ids: string[], def: string): Snapshot => ({ modelIds: ids, defaultModelId: def });
  const queue = (provider: string, model: string, trace: string, hash: string, ts: string) => ({
    audit: { provider, model, route: "private-cloud", trace_id: trace, prompt_hash: hash, ts },
    target: { model, prompt_hash: hash, trace_id: trace, ts },
  });
  const refs = { A: "dept-alias-a", B: "dept-alias-b" };
  const preA = snap(["p/old", "s/shared"], "p/old");
  const preB = snap(["p/old", "s/shared"], "p/old");
  const cohortA = snap(["p/new", "s/shared"], "p/new");
  const cohortB = snap(["p/old", "s/shared"], "p/old");
  const phase = (
    captured_at: string,
    depts: Record<DeptKey, Snapshot>,
    queues?: Record<string, unknown>,
  ) => ({
    round_ref: "ed052-round-01",
    commit: "f".repeat(40),
    captured_at,
    dept_refs: { ...refs },
    depts,
    ...(queues ? { queues } : {}),
  });
  return {
    round_ref: "ed052-round-01",
    commit: "f".repeat(40),
    phases: {
      pre: phase("2026-12-15T08:00:00+08:00", { A: preA, B: preB }),
      cohort: phase("2026-12-15T08:01:00+08:00", { A: cohortA, B: cohortB }, {
        A: queue("p", "new", "tr-a", "a".repeat(64), "2026-12-15T08:01:00+08:00"),
        B: queue("p", "old", "tr-b", "b".repeat(64), "2026-12-15T08:01:00+08:00"),
      }),
      rollback: phase("2026-12-15T08:02:00+08:00", { A: snap(["p/old", "s/shared"], "p/old"), B: cohortB }, {
        A: queue("p", "old", "tr-r", "c".repeat(64), "2026-12-15T08:02:00+08:00"),
        B: queue("p", "old", "tr-rb", "d".repeat(64), "2026-12-15T08:02:00+08:00"),
      }),
      restored: phase("2026-12-15T08:03:00+08:00", { A: preA, B: preB }),
    },
  };
}

export async function fixtureSafetyCheck(): Promise<{ ok: boolean; details: string[] }> {
  const details: string[] = [];
  const snapshots: Record<DeptKey, Snapshot> = {
    A: { modelIds: ["p/old"], defaultModelId: "p/old" },
    B: { modelIds: ["p/old"], defaultModelId: "p/old" },
  };
  const okRestore = async (_dept: DeptKey, snap: Snapshot) => snap;

  // 1) Second department pin fails: both restores attempted, primary kept, flow non-zero.
  const flow1 = await runSimulatedFlow({
    pinImpl: async () => {
      throw new Error("pin-failed:B");
    },
    restoreOne: okRestore,
    snapshots,
  });
  details.push(`sim1:exit=${flow1.exitCode}`);
  if (flow1.exitCode === 0) details.push("sim1-expected-nonzero");
  if (flow1.primaryError !== "pin-failed:B") details.push("sim1-primary-lost");
  if (flow1.attempts.join(",") !== "A,B") details.push("sim1-restore-short-circuited");

  // 2) Restore of B fails: A still attempted, flow non-zero, no pass simulated.
  const flow2 = await runSimulatedFlow({
    pinImpl: async () => undefined,
    restoreOne: async (dept, snap) => {
      if (dept === "B") throw new Error("restore-boom:B");
      return snap;
    },
    snapshots,
  });
  details.push(`sim2:exit=${flow2.exitCode}`);
  if (flow2.exitCode === 0) details.push("sim2-expected-nonzero");
  if (flow2.attempts.join(",") !== "A,B") details.push("sim2-restore-short-circuited");
  if (!flow2.restoreErrors.some((e) => e.includes("RESTORE_FAILED:B"))) {
    details.push("sim2-restore-error-missing");
  }

  // 3) Pre-write guards: no authorization / identical depts -> zero pin calls.
  for (const [label, input] of [
    ["noauth", { authorizationRef: "", deptAId: "dept-a", deptBId: "dept-b", snapshotsComplete: true }],
    ["samedep", { authorizationRef: "auth-ref-1", deptAId: "dept-a", deptBId: "dept-a", snapshotsComplete: true }],
  ] as const) {
    let pinCalls = 0;
    const reasons = checkWritePreconditions(input);
    if (reasons.length === 0) {
      pinCalls += 1;
    }
    details.push(`${label}:exit=${reasons.length > 0 ? 2 : 0}`);
    if (reasons.length === 0) details.push(`${label}-expected-blocked`);
    if (pinCalls !== 0) details.push(`${label}-pin-called`);
  }

  // 4) Evidence bundle cases: one valid bundle passes; each negative
  // mutates exactly one field and must yield exactly its own reason.
  const expectation = { newId: "p/new", oldId: "p/old", expectedCommit: "f".repeat(40) };
  const validResult = verifyEvidenceBundle(makeValidEvidenceBundle(), expectation);
  if (validResult.status !== "passed") {
    details.push(`evidence-valid-expected-passed-got-${validResult.status}:${validResult.reasons.join("|")}`);
  } else {
    details.push("evidence-valid:ok");
  }
  const cloneBundle = () => JSON.parse(JSON.stringify(makeValidEvidenceBundle())) as any;
  const evidenceCases: Array<{
    name: string;
    mutate: (bundle: any) => void;
    status: string;
    expectedReason: string;
  }> = [
    {
      name: "phase-round",
      mutate: (b) => { b.phases.rollback.round_ref = "other-round"; },
      status: "blocked",
      expectedReason: "phase-round-mismatch:rollback",
    },
    {
      name: "phase-commit",
      mutate: (b) => { b.phases.rollback.commit = "e".repeat(40); },
      status: "blocked",
      expectedReason: "phase-commit-mismatch:rollback",
    },
    {
      name: "dept-collision",
      mutate: (b) => { b.phases.cohort.dept_refs.B = b.phases.cohort.dept_refs.A; },
      status: "blocked",
      expectedReason: "dept-ref-collision:cohort",
    },
    {
      name: "dept-drift",
      mutate: (b) => { b.phases.rollback.dept_refs.B = "dept-alias-b2"; },
      status: "blocked",
      expectedReason: "dept-ref-drift:rollback",
    },
    {
      name: "target-window",
      mutate: (b) => { b.phases.cohort.queues.A.target.ts = "2020-01-01T00:00:00+00:00"; },
      status: "failed",
      expectedReason: "target-outside-window:cohort.A",
    },
    {
      name: "trace-mismatch",
      mutate: (b) => { b.phases.cohort.queues.A.target.trace_id = "tr-other"; },
      status: "failed",
      expectedReason: "trace-mismatch:cohort.A",
    },
    {
      name: "evidence-reuse",
      mutate: (b) => { b.phases.rollback.queues.A = JSON.parse(JSON.stringify(b.phases.cohort.queues.B)); },
      status: "blocked",
      expectedReason: "evidence-reused:rollback.A",
    },
    {
      name: "rollback-b",
      mutate: (b) => { b.phases.rollback.depts.B = { modelIds: ["p/new", "s/shared"], defaultModelId: "p/new" }; },
      status: "failed",
      expectedReason: "rollback-b-not-preserved",
    },
    {
      name: "restore-order",
      mutate: (b) => { b.phases.restored.depts.A.modelIds = [...b.phases.restored.depts.A.modelIds].reverse(); },
      status: "failed",
      expectedReason: "restore-mismatch:A",
    },
  ];
  for (const c of evidenceCases) {
    const bundle = cloneBundle();
    c.mutate(bundle);
    const res = verifyEvidenceBundle(bundle, expectation);
    if (res.status !== c.status || res.reasons.length !== 1 || res.reasons[0] !== c.expectedReason) {
      details.push(`evidence-${c.name}-expected:${c.status}:${c.expectedReason}-got-${res.status}:${res.reasons.join("|")}`);
    } else {
      details.push(`evidence-${c.name}:ok`);
    }
  }
  const rootCommitRes = verifyEvidenceBundle(makeValidEvidenceBundle(), {
    ...expectation,
    expectedCommit: "e".repeat(40),
  });
  if (rootCommitRes.status !== "blocked" || !rootCommitRes.reasons[0]?.startsWith("commit-mismatch:")) {
    details.push(`evidence-root-commit-expected:blocked:commit-mismatch-got-${rootCommitRes.status}:${rootCommitRes.reasons.join("|")}`);
  } else {
    details.push("evidence-root-commit:ok");
  }

  // 5) Vitest report evaluation: exact titles, boundary fallback, and
  // blocked-vs-passthrough exit-code mapping on synthetic payloads.
  const reportSpecs = [{ file: "src/lib/__tests__/x.test.ts", titles: ["Exact Title"] }];
  const reportWith = (assertions: unknown[]) => ({
    testResults: [{ name: `/repo/src/lib/__tests__/x.test.ts`, assertionResults: assertions }],
  });
  const reportCases: Array<{ name: string; payload: unknown; status: string; expectedReason?: string }> = [
    { name: "exact-title", payload: reportWith([{ title: "Exact Title", status: "passed" }]), status: "passed" },
    { name: "fullname-boundary", payload: reportWith([{ fullName: "describe Exact Title", status: "passed" }]), status: "passed" },
    { name: "glued-suffix", payload: reportWith([{ fullName: "describe XExact Title", status: "passed" }]), status: "blocked", expectedReason: "required-title-missing" },
    { name: "skipped", payload: reportWith([{ title: "Exact Title", status: "skipped" }]), status: "blocked", expectedReason: "skipped-or-pending" },
    { name: "absent-file", payload: { testResults: [] }, status: "blocked", expectedReason: "missing-test-file" },
    { name: "absent-title", payload: reportWith([{ title: "Other Title", status: "passed" }]), status: "blocked", expectedReason: "required-title-missing" },
    { name: "assertion-failed", payload: reportWith([{ title: "Exact Title", status: "failed" }]), status: "failed", expectedReason: "assertion-failed" },
  ];
  for (const c of reportCases) {
    const evaluated = evaluateVitestReport(c.payload, reportSpecs);
    const expectedReason = c.expectedReason;
    const reasonOk = expectedReason
      ? evaluated.reasons.some((r) => r.includes(expectedReason))
      : evaluated.reasons.length === 0;
    if (evaluated.status !== c.status || !reasonOk) {
      details.push(`report-${c.name}-expected:${c.status}:${c.expectedReason ?? "clean"}-got-${evaluated.status}:${evaluated.reasons.join("|")}`);
    } else {
      details.push(`report-${c.name}:ok`);
    }
  }
  const exitCases: Array<[string, number]> = [
    ["passed", exitCodeForVerifyTests("passed", 0)],
    ["blocked", exitCodeForVerifyTests("blocked", 0)],
    ["failed", exitCodeForVerifyTests("failed", 0)],
    ["exec-passthrough", exitCodeForVerifyTests("passed", 3)],
  ];
  const exitExpected: Record<string, number> = { passed: 0, blocked: 2, failed: 1, "exec-passthrough": 3 };
  for (const [label, code] of exitCases) {
    if (code !== exitExpected[label]) {
      details.push(`report-exit-${label}-expected:${exitExpected[label]}-got-${code}`);
    } else {
      details.push(`report-exit-${label}:ok`);
    }
  }

  const ok = !details.some(
    (d) => d.includes("expected") || d.includes("lost") || d.includes("short-circuited") || d.includes("missing") || d.includes("pin-called"),
  );
  return { ok, details };
}

const REQUIRED_TITLES: Record<string, string[]> = {
  "src/lib/__tests__/dept-models-store.test.ts": [
    "applyDeptModelSave rejects default outside saved set without writing",
    "applyDeptModelSave persists valid default and clears on empty",
  ],
  "src/lib/__tests__/dept-default-model.test.ts": ["returns the leaf default when it is still allowed"],
  "src/lib/__tests__/admin-providers-reader.test.ts": [
    "两同级队列有效集与默认隔离",
    "虚拟模型任一目标不可见时整体隐藏",
  ],
  "src/app/api/chat/completions/__tests__/model-access.test.ts": [
    "队列已切换时旧版请求返回 40301 且不转发",
    "rejects chat completion for a model outside the user visible set",
  ],
};

export interface VitestFileSpec {
  file: string;
  titles: string[];
}

export function assertionMatchesTitle(assertion: unknown, title: string): boolean {
  if (!isRecord(assertion)) return false;
  if (typeof assertion.title === "string" && assertion.title) {
    return assertion.title === title;
  }
  const fullName = typeof assertion.fullName === "string" ? assertion.fullName : "";
  // fullName-only fallback requires an explicit boundary: either the whole
  // fullName equals the title, or it ends with " <title>" (space boundary),
  // so a glued suffix like "XExact Title" never matches "Exact Title".
  return fullName === title || fullName.endsWith(` ${title}`);
}

export function evaluateVitestReport(
  payload: unknown,
  specs: VitestFileSpec[],
): { status: "passed" | "blocked" | "failed"; reasons: string[] } {
  const blocked: string[] = [];
  const failed: string[] = [];
  if (!isRecord(payload) || !Array.isArray(payload.testResults)) {
    return { status: "blocked", reasons: ["invalid-report"] };
  }
  for (const spec of specs) {
    const entry = payload.testResults.find(
      (r) => isRecord(r) && (String(r.name) === spec.file || String(r.name).endsWith(`/${spec.file}`)),
    );
    if (!entry || !isRecord(entry)) {
      blocked.push(`missing-test-file:${spec.file}`);
      continue;
    }
    const assertions = Array.isArray(entry.assertionResults) ? entry.assertionResults : [];
    const isSkipped = (a: unknown) =>
      isRecord(a) && (a.status === "pending" || a.status === "todo" || a.status === "skipped");
    if (assertions.some(isSkipped)) {
      blocked.push(`skipped-or-pending:${spec.file}`);
    }
    for (const title of spec.titles) {
      const hit = assertions.find((a) => assertionMatchesTitle(a, title));
      if (!hit || !isRecord(hit)) {
        blocked.push(`required-title-missing:${spec.file}:${title}`);
      } else if (hit.status === "failed") {
        failed.push(`assertion-failed:${spec.file}:${title}`);
      } else if (hit.status !== "passed" && !isSkipped(hit)) {
        blocked.push(`required-title-not-passed:${spec.file}:${title}`);
      }
    }
  }
  if (blocked.length > 0) return { status: "blocked", reasons: blocked };
  if (failed.length > 0) return { status: "failed", reasons: failed };
  return { status: "passed", reasons: [] };
}

export function exitCodeForVerifyTests(
  evaluatedStatus: "passed" | "blocked" | "failed",
  execStatus: number | null,
): number {
  if (execStatus !== null && execStatus !== 0) return execStatus;
  if (evaluatedStatus === "blocked") return 2;
  if (evaluatedStatus === "failed") return 1;
  return 0;
}

interface VitestRunOutcome {
  execStatus: number | null;
  binaryMissing: boolean;
  payload: unknown;
}

function runVitestJson(app: string, files: string[]): VitestRunOutcome {
  const appDir = join(ENTERPRISE_ROOT, "apps", app);
  const binary = join(appDir, "node_modules", ".bin", "vitest");
  if (!existsSync(binary)) return { execStatus: null, binaryMissing: true, payload: null };
  const reportDir = mkdtempSync(join(tmpdir(), "ed052-vitest-"));
  try {
    const outFile = join(reportDir, "result.json");
    const res = spawnSync(binary, ["run", "--reporter=json", `--outputFile=${outFile}`, ...files], {
      cwd: appDir,
      encoding: "utf8",
      timeout: 240000,
    });
    if (res.status !== 0) return { execStatus: res.status ?? 2, binaryMissing: false, payload: null };
    try {
      return { execStatus: 0, binaryMissing: false, payload: JSON.parse(readFileSync(outFile, "utf8")) };
    } catch {
      return { execStatus: 0, binaryMissing: false, payload: null };
    }
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

const VERIFY_SUITES: Array<{ app: string; specs: VitestFileSpec[] }> = [
  {
    app: "admin-console",
    specs: [
      { file: "src/lib/__tests__/dept-models-store.test.ts", titles: REQUIRED_TITLES["src/lib/__tests__/dept-models-store.test.ts"] },
      { file: "src/lib/__tests__/dept-default-model.test.ts", titles: REQUIRED_TITLES["src/lib/__tests__/dept-default-model.test.ts"] },
    ],
  },
  {
    app: "web-portal",
    specs: [
      { file: "src/lib/__tests__/admin-providers-reader.test.ts", titles: REQUIRED_TITLES["src/lib/__tests__/admin-providers-reader.test.ts"] },
      { file: "src/app/api/chat/completions/__tests__/model-access.test.ts", titles: REQUIRED_TITLES["src/app/api/chat/completions/__tests__/model-access.test.ts"] },
    ],
  },
];

function verifyTests(): { status: string; reasons: string[]; exitCode: number } {
  const blocked: string[] = [];
  const failed: string[] = [];
  for (const suite of VERIFY_SUITES) {
    const run = runVitestJson(suite.app, suite.specs.map((s) => s.file));
    if (run.binaryMissing) {
      blocked.push(`vitest-binary-missing:${suite.app}`);
      continue;
    }
    if (run.execStatus !== 0) {
      const code = exitCodeForVerifyTests("failed", run.execStatus);
      return { status: "failed", reasons: [`vitest-exit:${suite.app}:${run.execStatus}`], exitCode: code };
    }
    if (run.payload === null) {
      blocked.push(`invalid-report:${suite.app}`);
      continue;
    }
    const evaluated = evaluateVitestReport(run.payload, suite.specs);
    if (evaluated.status === "blocked") blocked.push(...evaluated.reasons);
    else if (evaluated.status === "failed") failed.push(...evaluated.reasons);
  }
  if (blocked.length > 0) return { status: "blocked", reasons: blocked, exitCode: 2 };
  if (failed.length > 0) return { status: "failed", reasons: failed, exitCode: 1 };
  return { status: "passed", reasons: [], exitCode: 0 };
}

export function readCurrentHeadSha(repoRoot: string): string | null {
  try {
    let gitDir = join(repoRoot, ".git");
    try {
      const dotGit = readFileSync(gitDir, "utf8").trim();
      if (dotGit.startsWith("gitdir:")) {
        const target = dotGit.slice("gitdir:".length).trim();
        gitDir = target.startsWith("/") ? target : join(repoRoot, target);
      }
    } catch {
      // .git is a directory; keep the default path.
    }
    let head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (COMMIT_RE.test(head)) return head;
    if (!head.startsWith("ref:")) return null;
    const ref = head.slice("ref:".length).trim();
    let commonDir = gitDir;
    try {
      const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
      commonDir = common.startsWith("/") ? common : join(gitDir, common);
    } catch {
      // not a linked worktree
    }
    for (const base of [commonDir, gitDir]) {
      try {
        const loose = readFileSync(join(base, ref), "utf8").trim();
        if (COMMIT_RE.test(loose)) return loose;
      } catch {
        // try packed-refs in the same base
      }
      try {
        const packed = readFileSync(join(base, "packed-refs"), "utf8");
        for (const line of packed.split("\n")) {
          const parts = line.trim().split(/\s+/);
          if (parts.length === 2 && parts[1] === ref && COMMIT_RE.test(parts[0])) return parts[0];
        }
      } catch {
        // try next base
      }
    }
    return null;
  } catch {
    return null;
  }
}

function blockedWrite(step: string): number {
  printJson({
    step,
    status: "blocked",
    reasons: [
      "write-entry-blocked:this build implements no login, session reuse or department writes; use --step verify with operator-produced desensitized evidence",
    ],
  });
  return 2;
}

async function main(argv: string[]): Promise<number> {
  const args = argv.slice(2);
  const stepIndex = args.indexOf("--step");
  const step = stepIndex >= 0 ? args[stepIndex + 1] : "verify";
  const evidenceIndex = args.indexOf("--evidence");

  if (step === "fixture-safety-check") {
    const { ok, details } = await fixtureSafetyCheck();
    printJson({
      step,
      status: ok ? "passed" : "failed",
      simulated_exit_codes: details.filter((d) => d.includes(":exit=")),
      reasons: ok ? [] : details,
    });
    return ok ? 0 : 1;
  }

  if (step === "verify-tests") {
    const result = verifyTests();
    printJson({ step, status: result.status, reasons: result.reasons, exit_code: result.exitCode });
    return result.exitCode;
  }

  if (step === "verify") {
    const evidencePath = evidenceIndex >= 0 ? args[evidenceIndex + 1] : process.env.ED052_EVIDENCE_PATH;
    const newId = process.env.ED052_NEW_MODEL_ID ?? "";
    const oldId = process.env.ED052_OLD_MODEL_ID ?? "";
    const missingEnv: string[] = [];
    if (!evidencePath?.trim()) missingEnv.push("missing-env:ED052_EVIDENCE_PATH");
    if (!newId.includes("/")) missingEnv.push("invalid-env:ED052_NEW_MODEL_ID");
    if (!oldId.includes("/")) missingEnv.push("invalid-env:ED052_OLD_MODEL_ID");
    if (newId && oldId && newId === oldId) missingEnv.push("invalid-env:ED052_NEW_MODEL_ID-equals-old");
    if (missingEnv.length > 0) {
      printJson({ step, status: "blocked", reasons: missingEnv });
      return 2;
    }
    let bundle: unknown;
    try {
      bundle = JSON.parse(readFileSync(evidencePath!, "utf8"));
    } catch {
      printJson({ step, status: "blocked", reasons: ["evidence-file-missing-or-invalid-json"] });
      return 2;
    }
    const expectedCommit =
      process.env.ED052_EXPECTED_COMMIT?.trim() || readCurrentHeadSha(join(ENTERPRISE_ROOT, "..")) || undefined;
    const result = verifyEvidenceBundle(bundle, { newId, oldId, expectedCommit });
    printJson({ step, status: result.status, reasons: result.reasons });
    return result.status === "passed" ? 0 : result.status === "failed" ? 1 : 2;
  }

  if (step === "all" || step === "rollback") return blockedWrite(step);
  printJson({ step, status: "blocked", reasons: [`unknown-step:${step}`] });
  return 2;
}

const entry = process.argv[1];
if (entry && import.meta.url === new URL(`file://${entry}`).href) {
  main(process.argv).then(
    (code) => process.exit(code),
    (err) => {
      printJson({ step: "unknown", status: "failed", reasons: [String(err)] });
      process.exit(1);
    },
  );
}
