// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/i18n";
import { AccountTab } from "./AccountTab";

const state = vi.hoisted(() => ({
  agxAccount: { loggedIn: false, email: "", displayName: "" },
  setAgxAccount: vi.fn(),
}));

vi.mock("../store", () => {
  const useAppStore = Object.assign(
    (selector: (s: typeof state) => unknown) => selector(state),
    { getState: () => ({ openSettings: vi.fn(), ...state }) },
  );
  return { useAppStore };
});

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async (text: string) => `data:image/png;base64,fake:${text}`),
  },
}));

const SYNTHETIC_VERIFY_URL = "http://127.0.0.1:3000/auth/desktop?device=synthetic";
let loginFailedHandler: ((payload: { error?: string }) => void) | undefined;
let loginTimeoutHandler: (() => void) | undefined;
let bridgeMock: Record<string, ReturnType<typeof vi.fn>> | undefined;

function installBridgeMock() {
  loginFailedHandler = undefined;
  loginTimeoutHandler = undefined;
  const off = () => undefined;
  bridgeMock = {
    loadEnterpriseAccount: vi.fn(async () => ({
      loggedIn: false,
      email: "",
      displayName: "",
      portalUrl: "",
      traceUpload: true,
      traceContent: false,
    })),
    onEnterpriseAccountChanged: vi.fn(() => off),
    onEnterpriseLoginFailed: vi.fn(
      (handler: (payload: { error?: string }) => void) => {
        loginFailedHandler = handler;
        return off;
      },
    ),
    onEnterpriseLoginTimeout: vi.fn((handler: () => void) => {
      loginTimeoutHandler = handler;
      return off;
    }),
    onAgxAccountLoginTimeout: vi.fn(() => off),
    enterpriseLoginStart: vi.fn(async () => ({
      ok: true,
      verification_url: SYNTHETIC_VERIFY_URL,
    })),
    enterpriseLoginCancel: vi.fn(async () => ({ ok: true })),
    enterpriseLogout: vi.fn(async () => ({ ok: true })),
    setEnterpriseTraceUpload: vi.fn(async () => ({ ok: true })),
    confirmDialog: vi.fn(async () => ({ confirmed: false })),
  };
  (window as unknown as { agenticxDesktop: unknown }).agenticxDesktop = bridgeMock;
}

describe("AccountTab enterprise login QR", () => {
  beforeEach(async () => {
    installBridgeMock();
    await i18n.changeLanguage("zh");
  });

  afterEach(() => {
    cleanup();
  });

  async function startWaiting() {
    render(<AccountTab />);
    expect(screen.queryByRole("img")).toBeNull();
    const loginText = String(i18n.t("account.loginEnterprise", { ns: "settings" }));
    fireEvent.click(screen.getByText(loginText));
    await waitFor(() => {
      const link = screen.getByText(SYNTHETIC_VERIFY_URL);
      expect(link.getAttribute("href")).toBe(SYNTHETIC_VERIFY_URL);
    });
    await waitFor(() => {
      const img = screen.getByRole("img");
      expect(img.getAttribute("src")).toContain(`fake:${SYNTHETIC_VERIFY_URL}`);
    });
  }

  it("shows qr code of verification url while enterprise login waits", async () => {
    await startWaiting();

    const waitingHint = String(i18n.t("account.waitingAuth", { ns: "settings" }));
    expect(screen.getByText(waitingHint)).toBeTruthy();
    const manualHint = String(i18n.t("account.openManually", { ns: "settings" }));
    expect(screen.getByText(manualHint)).toBeTruthy();

    // Failure event clears waiting state and the QR must not linger.
    loginFailedHandler?.({ error: "synthetic failure" });
    await waitFor(() => {
      expect(screen.queryByRole("img")).toBeNull();
    });
  });

  it("hides qr code when enterprise login is not waiting", async () => {
    await startWaiting();

    const cancelText = String(i18n.t("account.cancelWait", { ns: "settings" }));
    fireEvent.click(screen.getByText(cancelText));

    expect(bridgeMock?.enterpriseLoginCancel).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole("img")).toBeNull();
      expect(screen.queryByText(SYNTHETIC_VERIFY_URL)).toBeNull();
    });
  });

  it("does not show a qr code that resolves after cancel", async () => {
    let resolveQr: ((url: string) => void) | undefined;
    const toDataURL = vi.mocked(QRCode.toDataURL);
    toDataURL.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveQr = resolve;
        }),
    );
    try {
      render(<AccountTab />);
      const loginText = String(i18n.t("account.loginEnterprise", { ns: "settings" }));
      fireEvent.click(screen.getByText(loginText));
      await waitFor(() => {
        expect(screen.getByText(SYNTHETIC_VERIFY_URL)).toBeTruthy();
      });
      expect(screen.queryByRole("img")).toBeNull();

      const cancelText = String(i18n.t("account.cancelWait", { ns: "settings" }));
      fireEvent.click(screen.getByText(cancelText));
      expect(bridgeMock?.enterpriseLoginCancel).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(screen.queryByText(SYNTHETIC_VERIFY_URL)).toBeNull();
      });

      // Late async QR result arrives after cancel and must stay invisible.
      await act(async () => {
        resolveQr?.(`data:image/png;base64,fake:${SYNTHETIC_VERIFY_URL}`);
      });
      expect(screen.queryByRole("img")).toBeNull();
    } finally {
      toDataURL.mockReset();
      toDataURL.mockImplementation(
        async (text: string) => `data:image/png;base64,fake:${text}`,
      );
    }
  });

  it("hides qr code and link after login timeout", async () => {
    await startWaiting();
    expect(loginTimeoutHandler).toBeTypeOf("function");

    loginTimeoutHandler?.();

    await waitFor(() => {
      expect(screen.queryByRole("img")).toBeNull();
      expect(screen.queryByText(SYNTHETIC_VERIFY_URL)).toBeNull();
    });
  });

  it("shows no qr code before waiting starts", () => {
    render(<AccountTab />);
    expect(screen.queryByRole("img")).toBeNull();

    const loginText = String(i18n.t("account.loginEnterprise", { ns: "settings" }));
    expect(screen.getByText(loginText)).toBeTruthy();
  });
});
