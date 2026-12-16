import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, setViewport } from "../../../../../../features/chat/src/__tests__/viewport-test-utils";

/**
 * ED-073 follow-up: login page at a 390px mobile viewport (offline synthetic).
 * Mounts the REAL AuthPage at 390x844. Provider parsing, return-to
 * validation and start-path building are the real functions; only five
 * seams are doubled (search params, i18n key echo, QR data URL, OIDC error
 * messages, UI kit passthroughs). jsdom has no layout engine, so this pins
 * presence / enabled state / click navigation only — no pixel assertions.
 */

const mocks = vi.hoisted(() => ({ setLocale: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("returnTo=%2Fworkspace"),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("qrcode", () => ({
  default: { toDataURL: async () => "data:image/png;base64,synthetic-qr" },
}));

vi.mock("@agenticx/auth/src/services/oidc-error-codes", () => ({
  getPortalSsoErrorMessageEn: () => "",
  getPortalSsoErrorMessageZh: () => "",
}));

vi.mock("@agenticx/ui", async () => {
  const React = await import("react");
  const Block = ({ children, className }: { children?: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  );
  const Button = ({
    children,
    type,
    disabled,
    onClick,
    className,
  }: {
    children?: React.ReactNode;
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    onClick?: () => void;
    className?: string;
  }) => (
    <button type={type} disabled={disabled} onClick={onClick} className={className}>
      {children}
    </button>
  );
  const Input = (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />;
  return {
    Alert: Block,
    AlertDescription: Block,
    Badge: Block,
    Button,
    Card: Block,
    CardContent: Block,
    CardDescription: Block,
    CardHeader: Block,
    CardTitle: Block,
    GridBackdrop: Block,
    Input,
    Label: Block,
    MachiAvatar: Block,
    Separator: Block,
    Tabs: Block,
    TabsContent: Block,
    TabsList: Block,
    TabsTrigger: Block,
    useLocale: () => ({ locale: "zh", setLocale: mocks.setLocale }),
  };
});

import AuthPage from "../page";

let view: Awaited<ReturnType<typeof mount>> | undefined;
let fakeLocation: { href: string; assign: ReturnType<typeof vi.fn> } | undefined;

function findEnterpriseSsoButton(container: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((node) =>
    node.textContent?.includes("enterpriseSso"),
  );
}

beforeEach(() => {
  setViewport(390, 844);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    }),
  );
  delete process.env.NEXT_PUBLIC_SSO_PROVIDERS;
  delete process.env.SSO_RETURN_TO_ALLOWLIST;
  fakeLocation = {
    href: "https://portal.example.com/auth?returnTo=%2Fworkspace",
    assign: vi.fn(),
  };
  Object.defineProperty(window, "location", {
    value: fakeLocation,
    configurable: true,
    writable: true,
  });
});

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("portal login page at mobile viewport (ED-073 follow-up)", () => {
  it("renders an enabled enterprise SSO button at 390px whose click composes the standard start path", async () => {
    vi.stubEnv("NEXT_PUBLIC_SSO_PROVIDERS", "feishu-synthetic:Feishu Synthetic:oidc");

    view = await mount(<AuthPage />);

    const button = findEnterpriseSsoButton(view.container);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);

    await click(button!);
    expect(fakeLocation!.href).toBe(
      "/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace",
    );
  });

  it("disables the enterprise SSO button at 390px when no provider is registered", async () => {
    delete process.env.NEXT_PUBLIC_SSO_PROVIDERS;

    view = await mount(<AuthPage />);

    const button = findEnterpriseSsoButton(view.container);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(true);
  });
});
