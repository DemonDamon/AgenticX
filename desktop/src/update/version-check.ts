import { APP_VERSION } from "../constants/branding";

/**
 * ED-060 窄口径版本检查缝隙（2026-12-15 用户决策）：只检查并提示手动下载，
 * 永不自动替换/安装新版本 — 本模块没有任何安装、替换或静默更新路径。
 *
 * 真实更新渠道（远端清单托管位置与形态）尚未裁决：`UPDATE_METADATA_URL`
 * 默认留空即「暂无更新源」，检查结果如实报 check-failed/no-source，
 * 绝不冒充「已是最新」。接入真实渠道时只需把清单 URL 填入该常量，
 * 或在调用处注入自定义 `fetchMetadata`。
 */

/** 远端更新清单 URL；空字符串表示尚未配置更新渠道（见模块头注）。 */
export const UPDATE_METADATA_URL = "";

/** 用户提示口径：仅提示手动下载，永不自动替换安装。 */
export const MANUAL_DOWNLOAD_ONLY_NOTICE = "请手动下载并安装，不会自动替换当前版本";

/** 远端更新清单的期望形态（合成夹具与真实清单共用此契约）。 */
export type UpdateMetadata = {
  latestVersion: string;
  downloadUrl?: string;
  releaseNotes?: string;
};

/** 元数据获取缝隙：测试注入假实现，生产默认走 `metadataFetcherForUrl`。 */
export type UpdateMetadataFetcher = () => Promise<unknown>;

export type VersionCheckFailureReason = "unreachable" | "malformed" | "no-source";

export type VersionCheckResult =
  | { kind: "up-to-date"; currentVersion: string; latestVersion: string }
  | {
      kind: "update-available";
      currentVersion: string;
      latestVersion: string;
      downloadUrl?: string;
      releaseNotes?: string;
    }
  | { kind: "check-failed"; currentVersion: string; reason: VersionCheckFailureReason; detail?: string };

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^[vV]/, "");
}

function parseVersion(version: string): number[] | null {
  const normalized = normalizeVersion(version);
  if (!/^\d+(\.\d+)*$/.test(normalized)) return null;
  return normalized.split(".").map((segment) => Number(segment));
}

/** 逐段数值比较（缺失段按 0 补齐）；任一版本不可解析时返回 null。 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function currentAppVersion(): string {
  return normalizeVersion(APP_VERSION);
}

function parseUpdateMetadata(raw: unknown): UpdateMetadata | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.latestVersion !== "string") return null;
  const latestVersion = normalizeVersion(record.latestVersion);
  if (parseVersion(latestVersion) === null) return null;

  const metadata: UpdateMetadata = { latestVersion };
  if (record.downloadUrl !== undefined) {
    if (typeof record.downloadUrl !== "string") return null;
    try {
      const url = new URL(record.downloadUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    } catch {
      return null;
    }
    metadata.downloadUrl = record.downloadUrl;
  }
  if (record.releaseNotes !== undefined) {
    if (typeof record.releaseNotes !== "string") return null;
    metadata.releaseNotes = record.releaseNotes;
  }
  return metadata;
}

/**
 * 执行一次版本检查：经注入的 `fetchMetadata` 取远端清单并与当前版比对，
 * 给出三态结论。清单不可达或损坏时报 check-failed，绝不误报「已最新」。
 */
export async function checkForUpdate(options: {
  currentVersion?: string;
  fetchMetadata: UpdateMetadataFetcher;
}): Promise<VersionCheckResult> {
  const currentVersion = normalizeVersion(options.currentVersion ?? currentAppVersion());

  let raw: unknown;
  try {
    raw = await options.fetchMetadata();
  } catch (error) {
    return {
      kind: "check-failed",
      currentVersion,
      reason: "unreachable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const metadata = parseUpdateMetadata(raw);
  if (!metadata) {
    return { kind: "check-failed", currentVersion, reason: "malformed" };
  }

  const comparison = compareVersions(metadata.latestVersion, currentVersion);
  if (comparison === null) {
    return { kind: "check-failed", currentVersion, reason: "malformed" };
  }
  if (comparison > 0) {
    return {
      kind: "update-available",
      currentVersion,
      latestVersion: metadata.latestVersion,
      downloadUrl: metadata.downloadUrl,
      releaseNotes: metadata.releaseNotes,
    };
  }
  return { kind: "up-to-date", currentVersion, latestVersion: metadata.latestVersion };
}

/** 未配置更新渠道（无 URL）时返回 null：调用方据此如实报 no-source，不发网络请求。 */
export function metadataFetcherForUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
): UpdateMetadataFetcher | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  return async () => {
    const response = await fetchImpl(trimmed, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as unknown;
  };
}

/** 以清单 URL 执行检查；URL 为空时直接报 no-source（零网络请求）。 */
export async function checkForUpdateFromUrl(options: {
  currentVersion?: string;
  metadataUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<VersionCheckResult> {
  const currentVersion = normalizeVersion(options.currentVersion ?? currentAppVersion());
  const fetchMetadata = metadataFetcherForUrl(options.metadataUrl, options.fetchImpl);
  if (!fetchMetadata) {
    return { kind: "check-failed", currentVersion, reason: "no-source" };
  }
  return checkForUpdate({ currentVersion, fetchMetadata });
}

export type VersionCheckPrompt = {
  title: string;
  body: string;
  downloadUrl?: string;
};

/** 把三态检查结果转成面向用户的提示文案；仅 update-available 附手动下载入口。 */
export function describeVersionCheckResult(result: VersionCheckResult): VersionCheckPrompt {
  switch (result.kind) {
    case "up-to-date":
      return {
        title: "已是最新版本",
        body: `当前版本 ${result.currentVersion}，远端最新版本 ${result.latestVersion}。`,
      };
    case "update-available":
      return {
        title: "发现新版本",
        body: `最新版本 ${result.latestVersion}（当前 ${result.currentVersion}）。${MANUAL_DOWNLOAD_ONLY_NOTICE}。${
          result.releaseNotes ? ` 更新说明：${result.releaseNotes}` : ""
        }`,
        downloadUrl: result.downloadUrl,
      };
    case "check-failed":
      if (result.reason === "no-source") {
        return {
          title: "暂无可用更新源",
          body: `尚未配置更新渠道，无法检查更新。当前版本 ${result.currentVersion}；${MANUAL_DOWNLOAD_ONLY_NOTICE}。`,
        };
      }
      if (result.reason === "malformed") {
        return {
          title: "检查更新失败",
          body: `更新信息格式异常，无法确认是否有新版本，可稍后重试。当前版本 ${result.currentVersion}。`,
        };
      }
      return {
        title: "检查更新失败",
        body: `无法获取更新信息（网络不可达或请求超时），可稍后重试。当前版本 ${result.currentVersion}。`,
      };
  }
}
