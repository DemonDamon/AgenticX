import fs from "node:fs";
import path from "node:path";
import { agxHomePath } from "./agx-home";

export type DesktopShareRegistryEntry = {
  shareId: string;
  desktopSourceSessionId: string;
  granteeId: string;
  granteeDisplayName: string;
  title: string;
  createdAt: string; // ISO，本机登记时间
  expiresAt: string; // 服务端回执原样
};

type RegistryFile = { version: 1; shares: DesktopShareRegistryEntry[] };

export function desktopShareRegistryPath(home?: string): string {
  return home ? path.join(home, "desktop-shares.json") : agxHomePath("desktop-shares.json");
}

function readRegistry(home?: string): RegistryFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(desktopShareRegistryPath(home), "utf-8")) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as RegistryFile).version === 1 &&
      Array.isArray((parsed as RegistryFile).shares)
    ) {
      return parsed as RegistryFile;
    }
  } catch {
    /* 缺失/损坏一律空表，不崩 */
  }
  return { version: 1, shares: [] };
}

function writeRegistry(reg: RegistryFile, home?: string): void {
  const file = desktopShareRegistryPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export function recordDesktopShare(entry: DesktopShareRegistryEntry, home?: string): void {
  const reg = readRegistry(home);
  reg.shares = reg.shares.filter((s) => s.shareId !== entry.shareId);
  reg.shares.push(entry);
  writeRegistry(reg, home);
}

export function listDesktopSharesForSession(sessionId: string, home?: string): DesktopShareRegistryEntry[] {
  const sid = String(sessionId || "").trim();
  if (!sid) return [];
  return readRegistry(home).shares.filter((s) => s.desktopSourceSessionId === sid);
}

export function removeDesktopShare(shareId: string, home?: string): boolean {
  const reg = readRegistry(home);
  const next = reg.shares.filter((s) => s.shareId !== shareId);
  if (next.length === reg.shares.length) return false;
  reg.shares = next;
  writeRegistry(reg, home);
  return true;
}
