import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Sparkles, X } from "lucide-react";
import { useCurrency } from "../app/currency";
import type { InventoryIngredient, MenuProduct } from "./models";

type Props = {
  ingredients: InventoryIngredient[];
  inventoryReady: boolean;
  inventoryError: string;
  products: MenuProduct[];
  catalogReady: boolean;
  catalogError: string;
  canViewCatalog: boolean;
  canManageMenu: boolean;
  onCreate: (productId: string, promotion: { batchId: number; percentage: number; endsOn: string; endsAt: string }) => Promise<void>;
  onClose: () => void;
};

function ExpiryPromotions({ ingredients, inventoryReady, inventoryError, products, catalogReady, catalogError, canViewCatalog, canManageMenu, onCreate, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const percentageRef = useRef<HTMLInputElement>(null);
  const { formatMoney } = useCurrency();
  const [selection, setSelection] = useState<{ productId: string; ingredientId: string; batchId: number } | null>(null);
  const [percentage, setPercentage] = useState("10");
  const [endsOn, setEndsOn] = useState("");
  const [endsAt, setEndsAt] = useState("23:59");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);
  useEffect(() => {
    if (selection) percentageRef.current?.focus();
  }, [selection]);

  const expiring = ingredients.map((ingredient) => ({
    ingredient,
    batches: ingredient.batches.filter((batch) => batch.remaining > 0 && batch.expiresOn && batch.daysUntilExpiry !== null && batch.daysUntilExpiry >= 0 && batch.daysUntilExpiry <= 7)
      .sort((a, b) => (a.daysUntilExpiry ?? 0) - (b.daysUntilExpiry ?? 0)),
  })).filter((entry) => entry.batches.length > 0)
    .sort((a, b) => (a.batches[0].daysUntilExpiry ?? 0) - (b.batches[0].daysUntilExpiry ?? 0));
  const recipesReady = canViewCatalog && catalogReady && !catalogError && products.every((product) => Array.isArray(product.recipe));
  const selectedEntry = expiring.find(({ ingredient, batches }) => ingredient.id === selection?.ingredientId && batches.some((batch) => batch.id === selection.batchId));
  const selectedProduct = products.find((product) => product.id === selection?.productId && product.recipe?.some((line) => line.ingredientId === selection.ingredientId));
  const canSubmit = !!selection && !!selectedEntry && !!selectedProduct && selectedProduct.available && !selectedProduct.discount
    && recipesReady && inventoryReady && !inventoryError && canManageMenu;

  const selectProduct = (product: MenuProduct, ingredient: InventoryIngredient, batchId: number, expiry: string) => {
    setSelection({ productId: product.id, ingredientId: ingredient.id, batchId });
    setEndsOn(expiry);
    setEndsAt("23:59");
    setPercentage("10");
    setError("");
    setNotice("");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || !selection) {
      setError("Los datos cambiaron. Revisa el inventario y selecciona de nuevo el producto.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await onCreate(selection.productId, { batchId: selection.batchId, percentage: Number(percentage), endsOn, endsAt });
      setNotice(`Promoción creada para ${selectedProduct.name}. Ya aparece en el menú y sus promociones.`);
      setSelection(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo crear la promoción.");
    } finally {
      setBusy(false);
    }
  };

  return <dialog ref={dialogRef} className="expiry-dialog" aria-labelledby="expiry-dialog-title" onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header className="expiry-dialog-heading">
      <div><span className="expiry-eyebrow"><CalendarClock size={15} /> INVENTARIO INTELIGENTE</span><h2 id="expiry-dialog-title">Próximos a vencer</h2><p>Lotes con existencias que vencen hoy o en los próximos 7 días.</p></div>
      <button type="button" className="expiry-close" aria-label="Cerrar" disabled={busy} onClick={() => dialogRef.current?.close()}><X size={19} /></button>
    </header>
    <div className="expiry-dialog-body">
      <p className="expiry-explanation">Revisa los productos de cada receta y crea una promoción sin reemplazar las existentes. Los lotes vencidos no se incluyen.</p>
      {notice && <p className="expiry-notice" role="status">{notice}</p>}
      {inventoryError ? <p className="form-error" role="alert">{inventoryError}</p> : !inventoryReady ? <p>Consultando inventario…</p> : <>
        {!canViewCatalog ? <p className="expiry-explanation">Necesitas permiso para consultar el menú o los pedidos para ver los productos vinculados.</p>
          : catalogError ? <p className="form-error" role="alert">No se pudieron consultar los productos vinculados: {catalogError}</p>
            : !catalogReady ? <p>Consultando productos vinculados…</p>
              : !recipesReady ? <p className="form-error" role="alert">No están disponibles las recetas del catálogo. Actualiza y reinicia Mesa.</p>
                : !canManageMenu && <p className="expiry-explanation">Necesitas permiso para administrar el menú para crear promociones.</p>}
        {!expiring.length ? <p className="expiry-empty">No hay lotes disponibles próximos a vencer.</p> : <div className="expiry-ingredient-list">
          {expiring.map(({ ingredient, batches }) => {
            const linked = recipesReady ? products.filter((product) => product.recipe?.some((line) => line.ingredientId === ingredient.id)) : [];
            return <article className="expiry-ingredient" key={ingredient.id}>
              <div className="expiry-ingredient-header"><div><h3>{ingredient.name}</h3><span>{batches.length} {batches.length === 1 ? "lote próximo a vencer" : "lotes próximos a vencer"}</span></div><CalendarClock size={20} /></div>
              <div className="expiry-batches">{batches.map((batch) => <span key={batch.id}>{batch.daysUntilExpiry === 0 ? "Vence hoy" : `Vence en ${batch.daysUntilExpiry} días`} · {batch.expiresOn} · {batch.remaining} {ingredient.baseUnit}</span>)}</div>
              {recipesReady && <div className="expiry-products"><strong>Productos vinculados</strong>
                {!linked.length ? <p>Este insumo no está vinculado a productos del menú.</p> : linked.map((product) => <div className="expiry-product" key={product.id}>
                  <span><b>{product.emoji} {product.name}</b><small>{formatMoney(product.basePrice ?? product.price)}</small></span>
                  {product.discount ? <small>Ya tiene una promoción</small> : !product.available ? <small>Producto no disponible</small>
                    : <button type="button" className="button button-small" disabled={!canManageMenu || busy} onClick={() => selectProduct(product, ingredient, batches[0].id, batches[0].expiresOn ?? "")}>Promocionar</button>}
                </div>)}
              </div>}
            </article>;
          })}
        </div>}
      </>}
      {selection && <form className="expiry-form" onSubmit={(event) => void submit(event)}>
        <div><span className="expiry-eyebrow"><Sparkles size={14} /> PROMOCIÓN RÁPIDA</span><h3>{selectedProduct?.name ?? "Producto no disponible"}</h3><p>Insumo: {selectedEntry?.ingredient.name ?? "lote ya no disponible"}</p></div>
        <div className="expiry-form-fields">
          <label>Descuento (%)<input ref={percentageRef} type="number" min="0.01" max="100" step="0.01" required value={percentage} onChange={(event) => setPercentage(event.target.value)} /></label>
          <label>Fecha final<input type="date" required value={endsOn} onChange={(event) => setEndsOn(event.target.value)} /></label>
          <label>Hora final<input type="time" required value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></label>
        </div>
        <p>Empieza inmediatamente y termina a la fecha y hora elegidas (hora del restaurante). No se desactiva automáticamente al vencer o agotarse el lote.</p>
        {selectedProduct && Number(percentage) > 0 && Number(percentage) <= 100 && <p>Precio estimado: <strong>{formatMoney((selectedProduct.basePrice ?? selectedProduct.price) * (1 - Number(percentage) / 100))}</strong></p>}
        {!canSubmit && <p className="form-error" role="alert">El producto, el lote o los datos ya no están disponibles para promocionar.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="expiry-form-actions"><button type="button" className="button" disabled={busy} onClick={() => { setSelection(null); setError(""); }}>Cancelar</button><button type="submit" className="button button-dark" disabled={busy || !canSubmit}>{busy ? "Creando…" : "Crear promoción"}</button></div>
      </form>}
    </div>
  </dialog>;
}

export default ExpiryPromotions;
