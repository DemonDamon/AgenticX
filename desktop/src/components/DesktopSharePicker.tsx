import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

export type DesktopSharePickerUser = {
  id: string;
  display_name: string;
  email?: string;
  dept_name?: string;
};

export type DesktopSharePickerShareEntry = {
  shareId: string;
  desktopSourceSessionId?: string;
  granteeId: string;
  granteeDisplayName?: string;
  title?: string;
  createdAt?: string;
  expiresAt?: string;
};

export type DesktopSharePickerReceipt = {
  shareId: string;
  expiresAt: string;
};

export type DesktopSharePickerResult = {
  ok: boolean;
  status?: number;
  error?: string;
  data?: DesktopSharePickerReceipt;
};

export type DesktopSharePickerProps = {
  open: boolean;
  mode: "share" | "manage";
  messageCount?: number;
  shares?: DesktopSharePickerShareEntry[];
  onClose: () => void;
  onShareToUser: (user: DesktopSharePickerUser) => Promise<DesktopSharePickerResult>;
  onRevokeShare: (
    shareId: string,
  ) => Promise<{ ok: boolean; status?: number; error?: string }>;
};

const MENU_ITEM_CLASS =
  "rounded-lg px-2.5 py-2 text-left text-[13px] text-text-strong transition-colors hover:bg-surface-hover";

export function DesktopSharePicker({
  open,
  mode,
  messageCount = 0,
  shares = [],
  onClose,
  onShareToUser,
  onRevokeShare,
}: DesktopSharePickerProps) {
  const { t } = useTranslation("chat");
  const { t: tCommon } = useTranslation("common");
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<DesktopSharePickerUser[]>([]);
  const [searchError, setSearchError] = useState("");
  const [selectedUser, setSelectedUser] = useState<DesktopSharePickerUser | null>(null);
  const [createError, setCreateError] = useState("");
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<{ name: string; shareId: string; expiresAt: string } | null>(null);
  const [hiddenShareIds, setHiddenShareIds] = useState<Set<string>>(new Set());
  const [revokingShareId, setRevokingShareId] = useState("");
  const [manageError, setManageError] = useState("");
  const [revokedNote, setRevokedNote] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setUsers([]);
    setSearchError("");
    setSelectedUser(null);
    setCreateError("");
    setSending(false);
    setReceipt(null);
    setHiddenShareIds(new Set());
    setRevokingShareId("");
    setManageError("");
    setRevokedNote(false);
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "share" || receipt || selectedUser) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await window.agenticxDesktop.collabDirectorySearch(query);
          if (!res.ok) {
            setSearchError(res.error || t("share.toEnterpriseUserFailed"));
            setUsers([]);
            return;
          }
          setSearchError("");
          setUsers(res.data?.users ?? []);
        } catch {
          setSearchError(t("share.toEnterpriseUserFailed"));
          setUsers([]);
        }
      })();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [mode, open, query, receipt, selectedUser, t]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const confirmShare = async () => {
    if (!selectedUser || sending) return;
    setSending(true);
    setCreateError("");
    try {
      const result = await onShareToUser(selectedUser);
      if (result.ok && result.data) {
        setReceipt({
          name: selectedUser.display_name || selectedUser.id,
          shareId: result.data.shareId,
          expiresAt: result.data.expiresAt,
        });
      } else {
        setCreateError(result.error || t("share.toEnterpriseUserFailed"));
      }
    } catch {
      setCreateError(t("share.toEnterpriseUserFailed"));
    } finally {
      setSending(false);
    }
  };

  const revokeShare = async (shareId: string) => {
    if (revokingShareId) return;
    setRevokingShareId(shareId);
    setManageError("");
    setRevokedNote(false);
    try {
      const result = await onRevokeShare(shareId);
      if (result.ok || result.status === 404) {
        setHiddenShareIds((prev) => new Set(prev).add(shareId));
        if (result.status === 404) setRevokedNote(true);
      } else {
        setManageError(result.error || t("share.toEnterpriseUserFailed"));
      }
    } catch {
      setManageError(t("share.toEnterpriseUserFailed"));
    } finally {
      setRevokingShareId("");
    }
  };

  const visibleShares = shares.filter((entry) => !hiddenShareIds.has(entry.shareId));
  const title =
    mode === "share"
      ? t("share.toEnterpriseUser")
      : t("share.manageShares", { count: visibleShares.length });
  const expiresDate = receipt?.expiresAt ? receipt.expiresAt.slice(0, 10) : "";
  const shareTail = receipt?.shareId ? receipt.shareId.slice(-8) : "";

  const modal = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[min(92vh,720px)] w-[min(100%,460px)] flex-col overflow-hidden rounded-2xl border border-border bg-surface-panel shadow-2xl">
        <div className="flex items-center justify-between px-5 py-3.5">
          <h3 className="text-sm font-semibold text-text-strong">{title}</h3>
          <button
            type="button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
            aria-label={tCommon("close")}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {mode === "share" && receipt ? (
          <div className="flex flex-col items-center gap-3 px-5 pb-6 pt-2 text-center">
            <div className="text-[14px] font-medium text-text-strong">
              {t("share.shareReceiptTitle", { name: receipt.name })}
            </div>
            {shareTail ? <div className="text-[12px] text-text-muted">#{shareTail}</div> : null}
            {expiresDate ? (
              <div className="text-[12px] text-text-muted">
                {t("share.shareExpiresOn", { date: expiresDate })}
              </div>
            ) : null}
            <button
              type="button"
              className={`${MENU_ITEM_CLASS} mt-2 px-5 font-medium`}
              onClick={onClose}
            >
              {t("share.pickerDone")}
            </button>
          </div>
        ) : mode === "share" && selectedUser ? (
          <div className="flex flex-col gap-3 px-5 pb-5">
            <div className="text-[13px] text-text-strong">
              <span className="font-medium">{selectedUser.display_name || selectedUser.id}</span>
              {selectedUser.dept_name ? (
                <span className="text-text-muted"> · {selectedUser.dept_name}</span>
              ) : null}
            </div>
            <div className="text-[12px] text-text-muted">
              {t("share.pickerMessageCount", { count: messageCount })}
            </div>
            <div className="text-[12px] text-text-muted">{t("share.pickerNoDownloadNote")}</div>
            {createError ? (
              <div className="text-[12px] text-red-600 [html[data-theme=dark]_&]:text-red-400">{createError}</div>
            ) : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                className={MENU_ITEM_CLASS}
                disabled={sending}
                onClick={() => {
                  setSelectedUser(null);
                  setCreateError("");
                }}
              >
                {t("share.pickerBack")}
              </button>
              <button
                type="button"
                className={`${MENU_ITEM_CLASS} font-medium disabled:opacity-40`}
                disabled={sending}
                onClick={() => void confirmShare()}
              >
                {sending ? t("share.pickerSending") : t("share.pickerSend")}
              </button>
            </div>
          </div>
        ) : mode === "share" ? (
          <div className="flex min-h-0 flex-col gap-2 px-5 pb-5">
            <input
              value={query}
              placeholder={t("share.pickerSearchPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
              className="w-full rounded-lg border border-border bg-surface-card px-3 py-2 text-[13px] text-text-strong outline-none"
            />
            {searchError ? (
              <div className="text-[12px] text-red-600 [html[data-theme=dark]_&]:text-red-400">{searchError}</div>
            ) : null}
            <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
              {users.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  className="rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-hover"
                  onClick={() => {
                    setSelectedUser(user);
                    setCreateError("");
                  }}
                >
                  <span className="block text-[13px] text-text-strong">
                    {user.display_name || user.id}
                  </span>
                  {user.dept_name || user.email ? (
                    <span className="block text-[12px] text-text-muted">
                      {[user.dept_name, user.email].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </button>
              ))}
              {!searchError && users.length === 0 ? (
                <div className="px-2.5 py-3 text-[12px] text-text-muted">
                  {t("share.pickerSearchEmpty")}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-col gap-2 px-5 pb-5">
            {revokedNote ? (
              <div className="text-[12px] text-text-muted">{t("share.revokedNote")}</div>
            ) : null}
            {manageError ? (
              <div className="text-[12px] text-red-600 [html[data-theme=dark]_&]:text-red-400">{manageError}</div>
            ) : null}
            <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
              {visibleShares.map((entry) => (
                <div
                  key={entry.shareId}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] text-text-strong">
                      {entry.granteeDisplayName?.trim() || entry.granteeId}
                    </div>
                    {entry.title?.trim() ? (
                      <div className="truncate text-[12px] text-text-muted">{entry.title}</div>
                    ) : null}
                    {entry.expiresAt ? (
                      <div className="text-[12px] text-text-muted">
                        {t("share.shareExpiresOn", { date: entry.expiresAt.slice(0, 10) })}
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className={`${MENU_ITEM_CLASS} shrink-0 disabled:opacity-40`}
                    disabled={revokingShareId === entry.shareId}
                    onClick={() => void revokeShare(entry.shareId)}
                  >
                    {t("share.revokeShare")}
                  </button>
                </div>
              ))}
              {visibleShares.length === 0 ? (
                <div className="px-2.5 py-3 text-[12px] text-text-muted">
                  {t("share.manageEmpty")}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
