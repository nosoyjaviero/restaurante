import { useEffect, useRef, useState, type FormEvent } from "react";
import { Boxes, PackagePlus, X } from "lucide-react";
import type { InventoryUnit, Supplier } from "./models";

export const purchaseUnits = (unit: InventoryUnit) => unit === "g" ? ["g", "kg"] : unit === "ml" ? ["ml", "l"] : ["unit"];

type CreateIngredient = {
  name: string;
  baseUnit: InventoryUnit;
  lowStockThreshold: number;
  supplierIds?: string[];
  initialPurchase?: { quantity: number; unit: string; totalCost: number; expiresOn: string | null; note: string };
};

function InventoryCreateDialog({ suppliers, canViewSuppliers, suppliersLoaded, supplierError, onCreate, onCreated, onClose }: {
  suppliers: Supplier[];
  canViewSuppliers: boolean;
  suppliersLoaded: boolean;
  supplierError: string;
  onCreate: (ingredient: CreateIngredient) => Promise<void>;
  onCreated: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [baseUnit, setBaseUnit] = useState<InventoryUnit>("g");
  const [threshold, setThreshold] = useState("0");
  const [selectedSuppliers, setSelectedSuppliers] = useState<string[]>([]);
  const [includePurchase, setIncludePurchase] = useState(false);
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState("g");
  const [totalCost, setTotalCost] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
    nameRef.current?.focus();
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onCreate({
        name: name.trim(), baseUnit, lowStockThreshold: Number(threshold),
        ...(canViewSuppliers && suppliersLoaded && selectedSuppliers.length ? { supplierIds: selectedSuppliers } : {}),
        ...(includePurchase ? { initialPurchase: {
          quantity: Number(quantity), unit, totalCost: Number(totalCost), expiresOn: expiresOn || null, note: note.trim(),
        } } : {}),
      });
      dialogRef.current?.close();
      onCreated();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo registrar el insumo.");
    } finally {
      setBusy(false);
    }
  };

  return <dialog ref={dialogRef} className="expiry-dialog inventory-create-dialog" aria-labelledby="inventory-create-title" onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header className="expiry-dialog-heading">
      <div><span className="expiry-eyebrow"><Boxes size={15} /> INVENTARIO</span><h2 id="inventory-create-title">Registrar insumo</h2><p>Configura sus existencias y, si ya lo compraste, registra el primer lote.</p></div>
      <button type="button" className="expiry-close" aria-label="Cerrar" disabled={busy} onClick={() => dialogRef.current?.close()}><X size={19} /></button>
    </header>
    <form className="inventory-modal-form" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy}>
        <section className="inventory-modal-section">
          <h3>Datos del insumo</h3>
          <div className="inventory-modal-grid">
            <label>Nombre<input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder="Ej. Queso mozzarella" maxLength={120} required /></label>
            <label>Unidad base<select value={baseUnit} onChange={(event) => { const next = event.target.value as InventoryUnit; setBaseUnit(next); setUnit(purchaseUnits(next)[0]); }}><option value="g">Gramos (g)</option><option value="ml">Mililitros (ml)</option><option value="unit">Unidades</option></select><small>La unidad en la que se controlan las existencias.</small></label>
            <label>Avisar cuando queden<input type="number" min="0" max="99999999999" step="0.001" value={threshold} onChange={(event) => setThreshold(event.target.value)} required /><small>Se avisará cuando el saldo utilizable sea igual o menor a esta cantidad en {baseUnit === "unit" ? "unidades" : baseUnit}. Con 0, el aviso aparece cuando se agota.</small></label>
          </div>
        </section>
        <section className="inventory-modal-section">
          <h3>Proveedores <span>Opcional</span></h3>
          {!canViewSuppliers ? <p>Necesitas permiso para consultar proveedores y vincularlos.</p> : supplierError ? <p className="form-error" role="alert">No se pudieron cargar los proveedores: {supplierError}</p> : !suppliersLoaded ? <p>Cargando proveedores…</p> : !suppliers.length ? <p>Primero registra proveedores en la pestaña Proveedores.</p> : <div className="inventory-modal-suppliers">{suppliers.map((supplier) => <label key={supplier.id}><input type="checkbox" checked={selectedSuppliers.includes(supplier.id)} onChange={(event) => setSelectedSuppliers((current) => event.target.checked ? [...current, supplier.id] : current.filter((id) => id !== supplier.id))} /> {supplier.name}</label>)}</div>}
        </section>
        <section className="inventory-modal-section">
          <label className="inventory-modal-toggle"><input type="checkbox" checked={includePurchase} onChange={(event) => setIncludePurchase(event.target.checked)} /><span><strong>Registrar compra inicial</strong><small>Añade existencias y costo desde ahora. También puedes hacerlo después.</small></span></label>
          {includePurchase && <div className="inventory-modal-grid inventory-modal-purchase">
            <label>Cantidad<input type="number" min="0.001" max="99999999999" step="0.001" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></label>
            <label>Unidad de compra<select value={unit} onChange={(event) => setUnit(event.target.value)}>{purchaseUnits(baseUnit).map((item) => <option value={item} key={item}>{item === "unit" ? "unidades" : item === "l" ? "L" : item}</option>)}</select></label>
            <label>Costo total<input type="number" min="0" max="999999999999" step="0.01" value={totalCost} onChange={(event) => setTotalCost(event.target.value)} required /></label>
            <label>Fecha de vencimiento<input type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} /><small>Opcional si no vence o aún no conoces la fecha.</small></label>
            <label className="inventory-modal-wide">Nota o proveedor<input value={note} onChange={(event) => setNote(event.target.value)} maxLength={240} placeholder="Opcional" /></label>
          </div>}
        </section>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="inventory-modal-actions"><button type="button" className="button button-light" disabled={busy} onClick={() => dialogRef.current?.close()}>Cancelar</button><button type="submit" className="button button-dark" disabled={busy}><PackagePlus size={15} /> {busy ? "Guardando…" : "Registrar insumo"}</button></footer>
    </form>
  </dialog>;
}

export default InventoryCreateDialog;
