import { useEffect, useState, type FormEvent } from "react";
import { Plus, Save, Truck } from "lucide-react";
import { dashboardRequest } from "../app/api";
import type { Supplier } from "./models";

const emptySupplier = { name: "", phone: "", email: "", notes: "" };

export default function SuppliersDashboard({ csrfToken, canManage }: { csrfToken: string; canManage: boolean }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [form, setForm] = useState(emptySupplier);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadSuppliers = async () => {
    try {
      const result = await dashboardRequest<{ suppliers: Supplier[] }>("/api/menu/suppliers/", "GET", csrfToken);
      setSuppliers(result.suppliers);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los proveedores.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void loadSuppliers(); }, [csrfToken]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await dashboardRequest<{ supplier: Supplier }>(editingId ? `/api/menu/suppliers/${editingId}/` : "/api/menu/suppliers/", editingId ? "PATCH" : "POST", csrfToken, form);
      setSuppliers((current) => [...current.filter((supplier) => supplier.id !== result.supplier.id), result.supplier].sort((a, b) => a.name.localeCompare(b.name, "es")));
      setForm(emptySupplier);
      setEditingId(null);
      setNotice("Proveedor guardado. Puedes vincularlo desde Insumos.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el proveedor.");
    } finally {
      setSaving(false);
    }
  };

  return <div className="page-content suppliers-page">
    <div className="page-heading"><div><div className="eyebrow">COMPRAS E INVENTARIO</div><h1>Proveedores</h1><p>Registra tus contactos y vincúlalos a uno o varios insumos desde Inventario.</p></div><span className="inventory-count"><Truck size={16} /> {suppliers.length} proveedores</span></div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="settings-success" role="status">{notice}</p>}
    {canManage && <form className="supplier-form" onSubmit={(event) => void submit(event)}>
      <h2>{editingId ? "Editar proveedor" : "Nuevo proveedor"}</h2>
      <div className="supplier-form-fields">
        <label>Nombre<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={120} required /></label>
        <label>Teléfono<input type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} maxLength={40} /></label>
        <label>Correo<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} maxLength={254} /></label>
        <label>Notas<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} maxLength={2000} rows={2} /></label>
      </div>
      <div className="supplier-form-actions">{editingId && <button className="button button-light" type="button" onClick={() => { setEditingId(null); setForm(emptySupplier); }}>Cancelar</button>}<button className="button button-dark" disabled={saving} type="submit">{editingId ? <Save size={15} /> : <Plus size={15} />}{saving ? "Guardando…" : editingId ? "Guardar cambios" : "Añadir proveedor"}</button></div>
    </form>}
    {loading ? <p className="settings-loading">Cargando proveedores…</p> : <section className="supplier-list" aria-label="Proveedores registrados">
      {suppliers.length ? suppliers.map((supplier) => <article className="supplier-card" key={supplier.id}><div><h2>{supplier.name}</h2><p>{[supplier.phone, supplier.email].filter(Boolean).join(" · ") || "Sin datos de contacto"}</p>{supplier.notes && <p className="supplier-notes">{supplier.notes}</p>}</div>{canManage && <button type="button" className="button button-light button-small" onClick={() => { setEditingId(supplier.id); setForm({ name: supplier.name, phone: supplier.phone, email: supplier.email, notes: supplier.notes }); setNotice(""); }}>Editar</button>}</article>) : <p>Aún no hay proveedores registrados.</p>}
    </section>}
  </div>;
}
