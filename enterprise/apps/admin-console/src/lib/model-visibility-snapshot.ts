/**
 * 按租户导出用户/部门有效模型集合。
 * 求交口径复用本应用 `effective-models.ts` 的 computeEffective*，
 * 与门户 `listAvailableModelsForUser` 使用同一套级联收窄函数，不另写第二份规则。
 * 虚拟模型目标可见性比较规则与门户 `targetVisible` 相同：全名命中或最后一段模型名相同。
 */

import {
  collectUserAssignmentKeys,
  computeEffectiveDeptAllowed,
  computeEffectiveUserAllowed,
  mergeUserStoredSet,
} from "./effective-models";

export type VisibilityUser = {
  id: string;
  email: string;
  deptId: string | null;
};

export type VisibilityDept = {
  id: string;
};

export type VirtualModelVisibility = {
  name: string;
  enabled: boolean;
  targets: Array<{ model: string }>;
};

export type ModelVisibilitySnapshot = {
  version: string;
  tenantId: string;
  unrestricted: string[];
  departments: Record<string, string[]>;
  users: Record<string, { deptId: string; email: string; models: string[] }>;
};

export type ModelVisibilitySnapshotInput = {
  tenantId: string;
  allEnabledIds: readonly string[];
  userVisibleMap: Record<string, string[]>;
  departments: readonly VisibilityDept[];
  users: readonly VisibilityUser[];
  ancestorChainByDept: Record<string, readonly string[]>;
  virtualModels: readonly VirtualModelVisibility[];
  now?: Date;
};

function modelSegment(value: string): string {
  const trimmed = value.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function targetVisible(target: string, effectiveIds: Set<string>): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  if (effectiveIds.has(trimmed)) return true;
  const segment = modelSegment(trimmed);
  if (!segment) return false;
  for (const id of effectiveIds) {
    if (modelSegment(id) === segment) return true;
  }
  return false;
}

function withVirtualModels(providerIds: readonly string[], virtualModels: readonly VirtualModelVisibility[]): string[] {
  const effectiveIds = new Set(providerIds);
  const out = [...providerIds];
  for (const vm of virtualModels) {
    if (!vm.enabled) continue;
    if (vm.targets.length === 0 || !vm.targets.every((target) => targetVisible(target.model, effectiveIds))) continue;
    if (out.includes(vm.name)) continue;
    out.push(vm.name);
  }
  return out;
}

export function buildModelVisibilitySnapshot(input: ModelVisibilitySnapshotInput): ModelVisibilitySnapshot {
  const unrestricted = withVirtualModels(input.allEnabledIds, input.virtualModels);
  const departments: Record<string, string[]> = {};
  for (const dept of input.departments) {
    const chain = input.ancestorChainByDept[dept.id] ?? [dept.id];
    const deptEffective = computeEffectiveDeptAllowed({
      allEnabledIds: input.allEnabledIds,
      userVisibleMap: input.userVisibleMap,
      ancestorChain: chain,
    });
    departments[dept.id] = withVirtualModels(deptEffective, input.virtualModels);
  }
  const users: ModelVisibilitySnapshot["users"] = {};
  for (const user of input.users) {
    const deptEffective = user.deptId
      ? computeEffectiveDeptAllowed({
          allEnabledIds: input.allEnabledIds,
          userVisibleMap: input.userVisibleMap,
          ancestorChain: input.ancestorChainByDept[user.deptId] ?? [user.deptId],
        })
      : [...input.allEnabledIds];
    const stored = mergeUserStoredSet(input.userVisibleMap, collectUserAssignmentKeys(user.id, user.email));
    const models = withVirtualModels(computeEffectiveUserAllowed(deptEffective, stored), input.virtualModels);
    users[user.id] = { deptId: user.deptId ?? "", email: user.email, models };
  }
  return {
    version: (input.now ?? new Date()).toISOString(),
    tenantId: input.tenantId,
    unrestricted,
    departments,
    users,
  };
}
