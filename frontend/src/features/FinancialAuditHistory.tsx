import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { dashboardRequest } from "../app/api";

type AuditEvent = {
  id: number;
  action: "created" | "updated" | "voided";
  actor: string;
  reason: string;
  createdAt: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

const actionLabel: Record<AuditEvent["action"], string> = {
  created: "Registro inicial",
  updated: "Editado",
  voided: "Anulado",
};

function FinancialAuditHistory({ csrfToken, entityType, entityId, onClose }: {
  csrfToken: string;
  entityType: "order" | "expense";
  entityId: string;
  onClose: () => void;
}) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ entityType, entityId });
    dashboardRequest<{ events: AuditEvent[] }>(`/api/financial-audit/?${query}`, "GET", csrfToken)
      .then((result) => { if (active) setEvents(result.events); })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el historial.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [csrfToken, entityId, entityType]);

  return <div className="audit-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="audit-modal" role="dialog" aria-modal="true" aria-labelledby="audit-modal-title">
      <header><div><span className="eyebrow">REGISTRO INMUTABLE</span><h2 id="audit-modal-title">Historial de cambios</h2></div><button className="icon-button" onClick={onClose} aria-label="Cerrar historial"><X size={16} /></button></header>
      {error && <p className="form-error" role="alert">{error}</p>}
      {loading ? <p className="settings-loading">Cargando historial…</p> : events.length ? <div className="audit-event-list">{events.map((event) => <article key={event.id}>
        <div><strong>{actionLabel[event.action]}</strong><span>{new Date(event.createdAt).toLocaleString("es-CR")} · {event.actor}</span></div>
        <p>Motivo: {event.reason}</p>
        {event.action !== "created" && <details><summary>Ver datos anteriores y posteriores</summary><div className="audit-data-grid"><section><strong>Antes</strong><pre>{JSON.stringify(event.before, null, 2)}</pre></section><section><strong>Después</strong><pre>{JSON.stringify(event.after, null, 2)}</pre></section></div></details>}
      </article>)}</div> : <p className="payment-empty">No hay cambios registrados para este movimiento.</p>}
    </section>
  </div>;
}

export default FinancialAuditHistory;
