"use client";

import { adminFetch } from "../../../lib/admin-client-auth";
import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  toast,
} from "@agenticx/ui";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  DEFAULT_EXTERNAL_CLAIM_MAP,
  EXTERNAL_ISSUER_ALGORITHMS,
  type ExternalIssuerRecord,
} from "../../../lib/external-issuers-shared";

type FormState = {
  id?: string;
  name: string;
  issuer: string;
  jwksUrl: string;
  audience: string;
  algorithms: string[];
  claims: Record<string, string>;
  enabled: boolean;
};

const CLAIM_FIELDS = Object.keys(DEFAULT_EXTERNAL_CLAIM_MAP) as Array<keyof typeof DEFAULT_EXTERNAL_CLAIM_MAP>;

function emptyForm(): FormState {
  return {
    name: "",
    issuer: "",
    jwksUrl: "",
    audience: "",
    algorithms: ["RS256"],
    claims: { ...DEFAULT_EXTERNAL_CLAIM_MAP },
    enabled: true,
  };
}

export default function ExternalIssuersSection() {
  const t = useTranslations("pages.admin.externalIssuers");
  const tc = useTranslations("common");
  const [rows, setRows] = useState<ExternalIssuerRecord[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm);

  const load = useCallback(async () => {
    const res = await adminFetch("/api/external-issuers", { cache: "no-store" });
    const body = await res.json();
    setRows(Array.isArray(body?.data?.issuers) ? body.data.issuers : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setForm(emptyForm());
    setOpen(true);
  }

  function openEdit(row: ExternalIssuerRecord) {
    setForm({
      id: row.id,
      name: row.name,
      issuer: row.issuer,
      jwksUrl: row.jwksUrl,
      audience: row.audience,
      algorithms: row.algorithms.length ? row.algorithms : ["RS256"],
      claims: { ...DEFAULT_EXTERNAL_CLAIM_MAP, ...row.claims },
      enabled: row.enabled,
    });
    setOpen(true);
  }

  async function save() {
    const payload = {
      name: form.name,
      issuer: form.issuer,
      jwksUrl: form.jwksUrl,
      audience: form.audience,
      algorithms: form.algorithms,
      claims: form.claims,
      enabled: form.enabled,
    };
    const res = await adminFetch(form.id ? `/api/external-issuers/${form.id}` : "/api/external-issuers", {
      method: form.id ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      toast.error(body?.message || t("saveFailed"));
      return;
    }
    setOpen(false);
    toast.success(t("saved"));
    await load();
  }

  async function toggleEnabled(row: ExternalIssuerRecord) {
    const res = await adminFetch(`/api/external-issuers/${row.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !row.enabled }),
    });
    if (!res.ok) {
      toast.error(t("saveFailed"));
      return;
    }
    await load();
  }

  async function remove(row: ExternalIssuerRecord) {
    const res = await adminFetch(`/api/external-issuers/${row.id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error(t("deleteFailed"));
      return;
    }
    toast.success(t("deleted"));
    await load();
  }

  return (
    <div className="space-y-4" data-testid="external-issuers-page">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex justify-end">
        <Button data-testid="external-issuer-create" onClick={openCreate}>
          <Plus className="mr-2 h-4 w-4" />
          {t("create")}
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("list")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : null}
          {rows.map((row) => (
            <div
              key={row.id}
              data-testid="external-issuer-row"
              className="flex items-center justify-between rounded-md border px-3 py-2"
            >
              <div>
                <div className="font-medium">{row.name}</div>
                <div className="text-sm text-muted-foreground">
                  {row.issuer} · {row.jwksUrl} · {row.audience || t("audienceEmpty")} · {row.algorithms.join(", ")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={row.enabled ? "success" : "secondary"}>
                  {row.enabled ? t("enabled") : t("disabled")}
                </Badge>
                <Button size="sm" variant="outline" onClick={() => openEdit(row)}>
                  {t("edit")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void toggleEnabled(row)}>
                  {row.enabled ? t("disable") : t("enable")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void remove(row)}>
                  {t("delete")}
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form.id ? t("editTitle") : t("create")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>{t("name")}</Label>
              <Input
                data-testid="external-issuer-name"
                value={form.name}
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            </div>
            <div>
              <Label>{t("issuer")}</Label>
              <Input
                data-testid="external-issuer-issuer"
                value={form.issuer}
                onChange={(event) => setForm((prev) => ({ ...prev, issuer: event.target.value }))}
              />
            </div>
            <div>
              <Label>{t("jwksUrl")}</Label>
              <Input
                data-testid="external-issuer-jwks"
                value={form.jwksUrl}
                onChange={(event) => setForm((prev) => ({ ...prev, jwksUrl: event.target.value }))}
              />
            </div>
            <div>
              <Label>{t("audience")}</Label>
              <Input
                data-testid="external-issuer-audience"
                value={form.audience}
                onChange={(event) => setForm((prev) => ({ ...prev, audience: event.target.value }))}
              />
            </div>
            <div>
              <Label>{t("algorithms")}</Label>
              <div className="flex flex-wrap gap-3 pt-1">
                {EXTERNAL_ISSUER_ALGORITHMS.map((alg) => (
                  <label key={alg} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.algorithms.includes(alg)}
                      onCheckedChange={(next) =>
                        setForm((prev) => ({
                          ...prev,
                          algorithms: next === true ? [...prev.algorithms, alg] : prev.algorithms.filter((item) => item !== alg),
                        }))
                      }
                    />
                    {alg}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <Label>{t("claims")}</Label>
              <div className="grid grid-cols-2 gap-2 pt-1">
                {CLAIM_FIELDS.map((field) => (
                  <div key={field}>
                    <Label className="text-xs text-muted-foreground">{t(`claim.${field}`)}</Label>
                    <Input
                      value={form.claims[field] ?? ""}
                      onChange={(event) =>
                        setForm((prev) => ({
                          ...prev,
                          claims: { ...prev.claims, [field]: event.target.value },
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.enabled}
                onCheckedChange={(next) => setForm((prev) => ({ ...prev, enabled: next === true }))}
              />
              {t("enabled")}
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {tc("actions.cancel")}
            </Button>
            <Button data-testid="external-issuer-save" onClick={() => void save()}>
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
