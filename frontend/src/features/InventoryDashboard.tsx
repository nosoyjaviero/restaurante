import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Boxes, Clock3, PackagePlus, Plus, Save, ShoppingCart } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import type { InventoryIngredient, InventoryUnit, Supplier } from "./models";
import { validateInventoryIngredients } from "./inventoryAlerts";
import InventoryCreateDialog, { purchaseUnits } from "./InventoryCreateDialog";

type Movement = {
  id: number;
  ingredient: string;
  kind: "purchase" | "sale" | "adjustment";
  quantityChange: number;
  unit: InventoryUnit;
  totalCost: number;
  note: string;
  createdAt: string;
};

type InventoryResponse = { ingredients: InventoryIngredient[]; movements: Movement[]; supportsCompleteCreation?: boolean };

const unitName = (unit: InventoryUnit) => unit === "g" ? "g" : unit === "ml" ? "ml" : "unidad(es)";
const movementName = (kind: Movement["kind"]) => kind === "purchase" ? "Compra" : kind === "sale" ? "Venta" : "Ajuste";

function InventoryDashboard({
  csrfToken,
  canManage,
  canViewSuppliers,
  onInventoryChange,
}: {
  csrfToken: string;
  canManage: boolean;
  canViewSuppliers: boolean;
  onInventoryChange: (ingredients: InventoryIngredient[]) => void;
}) {
  const { formatMoney } = useCurrency();
  const [inventory, setInventory] = useState<InventoryResponse>({ ingredients: [], movements: [] });
  const [loading, setLoading] = useState(true);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [purchaseId, setPurchaseId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("");
  const [purchaseUnit, setPurchaseUnit] = useState("g");
  const [totalCost, setTotalCost] = useState("");
  const [note, setNote] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [editingBatchId, setEditingBatchId] = useState<number | null>(null);
  const [editedExpiry, setEditedExpiry] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedThreshold, setEditedThreshold] = useState("");
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [suppliersLoaded, setSuppliersLoaded] = useState(false);
  const [supplierError, setSupplierError] = useState("");
  const [supplierEditId, setSupplierEditId] = useState<string | null>(null);
  const [selectedSuppliers, setSelectedSuppliers] = useState<string[]>([]);

  const loadInventory = async () => {
    try {
      const result = await dashboardRequest<InventoryResponse>("/api/menu/inventory/", "GET", csrfToken);
      validateInventoryIngredients(result.ingredients);
      setInventory(result);
      setInventoryLoaded(true);
      onInventoryChange(result.ingredients);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el inventario.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadInventory(); }, [csrfToken]);
  useEffect(() => {
    if (!canViewSuppliers) return;
    dashboardRequest<{ suppliers: Supplier[] }>("/api/menu/suppliers/", "GET", csrfToken)
      .then((result) => { setSuppliers(result.suppliers); setSuppliersLoaded(true); })
      .catch((requestError: unknown) => setSupplierError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los proveedores."));
  }, [csrfToken, canViewSuppliers]);

  const openPurchase = (ingredient: InventoryIngredient) => {
    setPurchaseId(ingredient.id);
    setPurchaseUnit(purchaseUnits(ingredient.baseUnit)[0]);
    setQuantity("");
    setTotalCost("");
    setNote("");
    setExpiresOn("");
    setError("");
  };

  const registerPurchase = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!purchaseId || saving) return;
    setSaving(true);
    try {
      await dashboardRequest(`/api/menu/inventory/${purchaseId}/purchases/`, "POST", csrfToken, {
        quantity: Number(quantity),
        unit: purchaseUnit,
        totalCost: Number(totalCost),
        note: note.trim(),
        expiresOn: expiresOn || null,
      });
      setPurchaseId(null);
      await loadInventory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo registrar la compra.");
    } finally {
      setSaving(false);
    }
  };

  const saveBatchExpiry = async (batchId: number) => {
    if (saving) return;
    setSaving(true);
    try {
      await dashboardRequest(`/api/menu/inventory/batches/${batchId}/`, "PATCH", csrfToken, { expiresOn: editedExpiry || null });
      setEditingBatchId(null);
      await loadInventory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo actualizar el vencimiento del lote.");
    } finally {
      setSaving(false);
    }
  };

  const saveThreshold = async (ingredient: InventoryIngredient) => {
    try {
      await dashboardRequest(`/api/menu/inventory/${ingredient.id}/`, "PATCH", csrfToken, {
        name: ingredient.name,
        lowStockThreshold: Number(editedThreshold),
      });
      setEditingId(null);
      await loadInventory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo actualizar el mínimo de inventario.");
    }
  };

  const saveSuppliers = async (ingredient: InventoryIngredient) => {
    if (saving) return;
    setSaving(true);
    try {
      await dashboardRequest(`/api/menu/inventory/${ingredient.id}/`, "PATCH", csrfToken, { supplierIds: selectedSuppliers });
      setSupplierEditId(null);
      await loadInventory();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron vincular los proveedores.");
    } finally {
      setSaving(false);
    }
  };

  return <div className="page-content inventory-page">
    <div className="page-heading">
      <div><div className="eyebrow">CONTROL DE EXISTENCIAS</div><h1>Insumos</h1><p>Registra compras, costos y mínimos. El inventario se descuenta cuando los pedidos quedan pagados.</p></div>
      <span className="inventory-count"><Boxes size={16} /> {inventory.ingredients.length} insumos</span>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {supplierError && <p className="form-error" role="alert">{supplierError}</p>}
    {canManage && <div className="inventory-create-action"><button className="button button-dark" type="button" disabled={loading || !inventory.supportsCompleteCreation} onClick={() => setCreating(true)}><Plus size={15} /> Registrar insumo</button>
      {inventoryLoaded && !inventory.supportsCompleteCreation && <p className="form-error" role="alert">No está disponible el registro completo de insumos. Reinicia Mesa y vuelve a cargar la página.</p>}
    </div>}
    {creating && <InventoryCreateDialog suppliers={suppliers} canViewSuppliers={canViewSuppliers} suppliersLoaded={suppliersLoaded} supplierError={supplierError}
      onCreate={async (ingredient) => { await dashboardRequest("/api/menu/inventory/", "POST", csrfToken, ingredient); }}
      onCreated={() => { void loadInventory(); }} onClose={() => setCreating(false)} />}
    {loading ? <p className="settings-loading">Cargando inventario…</p> : inventory.ingredients.length ? <>
      <section className="inventory-list" aria-label="Insumos registrados">
        {inventory.ingredients.map((ingredient) => <article className={`inventory-card ${ingredient.isLowStock ? "low" : ""}`} key={ingredient.id}>
          <div className="inventory-card-heading"><span className="inventory-icon"><Boxes size={17} /></span><div><h2>{ingredient.name}</h2><small>Costo promedio: {formatMoney(ingredient.averageUnitCost)} por {unitName(ingredient.baseUnit)}</small></div><span className={`inventory-stock-status ${ingredient.isLowStock ? "low" : ""}`}>{ingredient.isLowStock ? <><AlertTriangle size={13} /> Stock bajo</> : "En existencia"}</span></div>
          <div className="inventory-card-stats"><div><span>Utilizable{ingredient.usableStock !== ingredient.stock ? ` (total ${ingredient.stock.toLocaleString("es-CR")})` : ""}</span><strong>{ingredient.usableStock.toLocaleString("es-CR", { maximumFractionDigits: 3 })} {unitName(ingredient.baseUnit)}</strong></div><div><span>Valor estimado</span><strong>{formatMoney(ingredient.stockCost)}</strong></div><div><span>Mínimo</span><strong>{ingredient.lowStockThreshold.toLocaleString("es-CR", { maximumFractionDigits: 3 })} {unitName(ingredient.baseUnit)}</strong></div></div>
          {ingredient.batches.length > 0 && <div className="inventory-batches"><strong>Lotes disponibles</strong>{ingredient.batches.map((batch) => {
            const days = batch.daysUntilExpiry;
            const status = days === null ? "Sin fecha registrada" : days < 0 ? "Vencido · no utilizable" : days === 0 ? "Vence hoy" : days <= 7 ? `Vence en ${days} días` : `Vence el ${batch.expiresOn}`;
            return <div key={batch.id} className={`inventory-batch ${days !== null && days <= 7 ? "attention" : ""}`}>
              <span>{batch.remaining.toLocaleString("es-CR", { maximumFractionDigits: 3 })} {unitName(ingredient.baseUnit)} · {status}</span>
              {canManage && (editingBatchId === batch.id ? <><input type="date" aria-label={`Vencimiento de lote de ${ingredient.name}`} value={editedExpiry} onChange={(event) => setEditedExpiry(event.target.value)} /><button type="button" disabled={saving} onClick={() => void saveBatchExpiry(batch.id)}>Guardar</button><button type="button" onClick={() => setEditingBatchId(null)}>Cancelar</button></> : <button type="button" onClick={() => { setEditingBatchId(batch.id); setEditedExpiry(batch.expiresOn ?? ""); }}>Editar fecha</button>)}
            </div>;
          })}</div>}
          {canViewSuppliers && suppliersLoaded && <div className="inventory-suppliers"><strong>Proveedores:</strong> {suppliers.filter((supplier) => ingredient.supplierIds.includes(supplier.id)).map((supplier) => supplier.name).join(", ") || "Sin vincular"}</div>}
          {supplierEditId === ingredient.id && <fieldset className="inventory-supplier-edit"><legend>Proveedores vinculados</legend>{suppliers.length ? suppliers.map((supplier) => <label key={supplier.id}><input type="checkbox" checked={selectedSuppliers.includes(supplier.id)} onChange={(event) => setSelectedSuppliers((current) => event.target.checked ? [...current, supplier.id] : current.filter((id) => id !== supplier.id))} /> {supplier.name}</label>) : <p>Primero registra proveedores en la pestaña Proveedores.</p>}<div><button type="button" className="button button-dark button-small" disabled={saving} onClick={() => void saveSuppliers(ingredient)}>Guardar vínculos</button> <button type="button" className="button button-light button-small" onClick={() => setSupplierEditId(null)}>Cancelar</button></div></fieldset>}
          {editingId === ingredient.id && <div className="inventory-inline-edit"><label>Nuevo mínimo<input type="number" min="0" step="0.001" value={editedThreshold} onChange={(event) => setEditedThreshold(event.target.value)} /></label><button className="button button-dark button-small" onClick={() => void saveThreshold(ingredient)}><Save size={13} /> Guardar</button><button className="button button-light button-small" onClick={() => setEditingId(null)}>Cancelar</button></div>}
          {purchaseId === ingredient.id && <form className="inventory-purchase-form" onSubmit={(event) => void registerPurchase(event)}>
            <label>Cantidad<input type="number" min="0.001" step="0.001" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></label>
            <label>Unidad<select value={purchaseUnit} onChange={(event) => setPurchaseUnit(event.target.value)}>{purchaseUnits(ingredient.baseUnit).map((unit) => <option value={unit} key={unit}>{unit === "kg" ? "kg" : unit === "l" ? "L" : unit === "unit" ? "unidad(es)" : unit}</option>)}</select></label>
            <label>Costo total<input type="number" min="0" step="0.01" value={totalCost} onChange={(event) => setTotalCost(event.target.value)} required /></label>
            <label>Fecha de vencimiento<input type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} /><small>Opcional si no vence o aún no conoces la fecha.</small></label>
            <label>Nota o proveedor<input value={note} onChange={(event) => setNote(event.target.value)} maxLength={240} placeholder="Opcional" /></label>
            <div className="inventory-form-actions"><button type="button" className="button button-light button-small" disabled={saving} onClick={() => setPurchaseId(null)}>Cancelar</button><button type="submit" className="button button-dark button-small" disabled={saving}><ShoppingCart size={13} /> {saving ? "Guardando…" : "Guardar compra"}</button></div>
          </form>}
          <div className="inventory-card-actions">
            {canManage && <><button className="button button-light button-small" onClick={() => openPurchase(ingredient)}><PackagePlus size={13} /> Registrar compra</button><button className="button button-light button-small" onClick={() => { setEditingId(ingredient.id); setEditedThreshold(String(ingredient.lowStockThreshold)); }}><Save size={13} /> Editar mínimo</button>{canViewSuppliers && suppliersLoaded && <button className="button button-light button-small" onClick={() => { setSupplierEditId(ingredient.id); setSelectedSuppliers(ingredient.supplierIds); }}>Vincular proveedores</button>}</>}
          </div>
        </article>)}
      </section>
      <section className="inventory-movements"><header><div><Clock3 size={15} /><h2>Movimientos recientes</h2></div><span>Últimos 100</span></header>
        {inventory.movements.length ? <div className="inventory-movement-list">{inventory.movements.map((movement) => <article key={movement.id}><span><strong>{movement.ingredient}</strong><small>{movement.note || movementName(movement.kind)} · {new Date(movement.createdAt).toLocaleString("es-CR")}</small></span><b className={movement.quantityChange < 0 ? "negative" : ""}>{movement.quantityChange > 0 ? "+" : ""}{movement.quantityChange.toLocaleString("es-CR", { maximumFractionDigits: 3 })} {unitName(movement.unit)}</b><small>{movement.totalCost ? formatMoney(movement.totalCost) : movementName(movement.kind)}</small></article>)}</div> : <p>Aún no hay compras ni consumos registrados.</p>}
      </section>
    </> : <section className="payment-empty"><Boxes size={28} /><h2>Aún no hay insumos</h2><p>Registra un insumo y luego añade una compra para poder incluirlo en las recetas de tus productos.</p></section>}
  </div>;
}

export default InventoryDashboard;
