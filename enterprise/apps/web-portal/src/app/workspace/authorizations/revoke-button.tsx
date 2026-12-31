"use client";

export function RevokeGrantButton({ server }: { server: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        void fetch("/api/me/oauth/grants/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ server }),
        }).then(() => {
          window.location.reload();
        });
      }}
    >
      撤销
    </button>
  );
}
