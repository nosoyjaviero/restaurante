import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Minus, Plus, Search, ShoppingBag, X } from "lucide-react";
import { useCurrency } from "../app/currency";
import { isProductOrderable, type CartLine, type FeeSettings, type MenuCategory, type MenuProduct, type OrderTarget, type RestaurantFloor } from "./models";

type Props = {
  open: boolean;
  floors: RestaurantFloor[];
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  initialTarget: OrderTarget | null;
  requiresPassword?: boolean;
  lockTarget?: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (target: OrderTarget, customer: string, lines: CartLine[], password: string) => Promise<void>;
};

function OrderComposer({ open, floors, categories, products, pricing, initialTarget, requiresPassword = false, lockTarget = false, error, onClose, onSubmit }: Props) {
  const { formatMoney } = useCurrency();
  const firstFloor = floors[0];
  const [floorId, setFloorId] = useState(firstFloor?.id ?? "");
  const [tableId, setTableId] = useState(firstFloor?.tables[0]?.id ?? 0);
  const [seatIndex, setSeatIndex] = useState<number | null>(null);
  const [customer, setCustomer] = useState("");
  const [password, setPassword] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);

  const initialFloor = initialTarget ? floors.find((floor) => floor.id === initialTarget.floorId) : firstFloor;
  const initialFloorId = initialFloor?.id ?? "";
  const initialTableId = initialTarget?.tableId ?? initialFloor?.tables[0]?.id ?? 0;
  const initialSeatIndex = initialTarget?.seatIndex ?? null;
  const activeFloor = floors.find((floor) => floor.id === floorId) ?? firstFloor;
  const activeTable = activeFloor?.tables.find((table) => table.id === tableId) ?? activeFloor?.tables[0];
  const menuProducts = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es");
    return products.filter((product) => {
      const category = categories.find((item) => item.id === product.categoryId)?.name ?? "";
      return !query || `${product.name} ${product.description} ${category}`.toLocaleLowerCase("es").includes(query);
    });
  }, [categories, products, search]);
  const cart = Object.entries(quantities).filter(([, quantity]) => quantity > 0);
  const cartHasUnavailable = cart.some(([productId]) => !isProductOrderable(products.find((product) => product.id === productId)));
  const subtotal = cart.reduce((sum, [productId, quantity]) => sum + (products.find((product) => product.id === productId)?.price ?? 0) * quantity, 0);
  const taxAmount = pricing.taxEnabled ? Math.round((subtotal * pricing.taxRate / 100 + Number.EPSILON) * 100) / 100 : 0;
  const serviceChargeAmount = pricing.serviceChargeEnabled
    ? Math.round((subtotal * pricing.serviceChargeRate / 100 + Number.EPSILON) * 100) / 100
    : 0;
  const total = subtotal + taxAmount + serviceChargeAmount;

  useEffect(() => {
    if (!open) return;
    setFloorId(initialFloorId);
    setTableId(initialTableId);
    setSeatIndex(initialSeatIndex);
    setQuantities({});
    setCustomer("");
    setPassword("");
    setSearch("");
  }, [open, initialFloorId, initialTableId, initialSeatIndex]);

  if (!open) return null;

  const updateQuantity = (productId: string, amount: number) => {
    setQuantities((current) => {
      const quantity = Math.min(30, Math.max(0, (current[productId] ?? 0) + amount));
      const next = { ...current };
      if (quantity) next[productId] = quantity;
      else delete next[productId];
      return next;
    });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeFloor || !activeTable || !customer.trim() || !cart.length || (requiresPassword && !password) || sending) return;
    setSending(true);
    try {
      const target = {
        floorId: activeFloor.id,
        floorName: activeFloor.name,
        tableId: activeTable.id,
        tableName: activeTable.name,
        seatIndex,
      };
      await onSubmit(target, customer.trim(), cart.map(([productId, quantity]) => ({ productId, quantity })), password);
      if (requiresPassword) setPassword("");
    } finally {
      setSending(false);
    }
  };

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className="order-composer" onSubmit={(event) => void submit(event)} aria-label="Crear pedido desde el punto de venta">
      <header className="composer-heading"><div><span className="eyebrow">{requiresPassword ? "PEDIDO PRESENCIAL · QR" : "PUNTO DE VENTA"}</span><h2>{requiresPassword ? "Pedido tomado por mesera" : "Nuevo pedido"}</h2><p>{requiresPassword ? "Esta orden no se agregará a la sesión de la app del cliente." : "Elige la mesa y registra la orden en el panel de pedidos."}</p></div><button type="button" className="icon-button" onClick={onClose} aria-label="Cerrar"><X size={17} /></button></header>
      <div className="composer-location">
        <label>Piso<select value={activeFloor?.id ?? ""} disabled={lockTarget} onChange={(event) => { const next = floors.find((floor) => floor.id === event.target.value); setFloorId(event.target.value); setTableId(next?.tables[0]?.id ?? 0); setSeatIndex(null); }} required>{floors.map((floor) => <option value={floor.id} key={floor.id}>{floor.name}</option>)}</select></label>
        <label>Mesa<select value={activeTable?.id ?? ""} disabled={lockTarget} onChange={(event) => { setTableId(Number(event.target.value)); setSeatIndex(null); }} required>{activeFloor?.tables.map((table) => <option value={table.id} key={table.id}>{table.name}</option>)}</select></label>
        <label>Asiento<select value={seatIndex === null ? "" : seatIndex} disabled={lockTarget && initialTarget?.seatIndex !== null && initialTarget?.seatIndex !== undefined} onChange={(event) => setSeatIndex(event.target.value === "" ? null : Number(event.target.value))}><option value="">Sin asignar</option>{Array.from({ length: activeTable?.seats ?? 0 }, (_, index) => <option value={index} key={index}>Silla {index + 1}</option>)}</select></label>
        <label>Comensal<input value={customer} onChange={(event) => setCustomer(event.target.value)} placeholder="Nombre del cliente" maxLength={80} required /></label>
        {requiresPassword && <label>Confirma tu contraseña<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>}
      </div>
      <div className="composer-products"><div className="composer-products-heading"><strong>Productos del menú</strong><span>{cart.reduce((sum, [, quantity]) => sum + quantity, 0)} en el pedido</span></div>
        <label className="composer-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por producto o categoría…" aria-label="Buscar productos para el pedido" /></label>
        {menuProducts.length ? menuProducts.map((product) => {
          const orderable = isProductOrderable(product);
          return <div className={`composer-product ${orderable ? "" : "composer-product-off"}`} key={product.id}><span className="composer-product-image">{product.imageUrl ? <img src={product.imageUrl} alt="" /> : product.emoji}</span><div><strong>{product.name}</strong><small>{categories.find((category) => category.id === product.categoryId)?.name}</small><b>{formatMoney(product.price)}{product.discount?.currentlyActive && <del>{formatMoney(product.basePrice ?? product.price)}</del>}</b>{!orderable && <small className="unavailable-note">{product.dailyRemaining === 0 ? "Agotado hoy" : "No disponible"}</small>}</div><div className="stepper"><button type="button" aria-label={`Quitar ${product.name}`} disabled={!quantities[product.id]} onClick={() => updateQuantity(product.id, -1)}><Minus size={13} /></button><strong>{quantities[product.id] ?? 0}</strong><button type="button" aria-label={`Agregar ${product.name}`} disabled={!orderable} onClick={() => updateQuantity(product.id, 1)}><Plus size={13} /></button></div></div>;
        }) : <p className="floor-empty-state">No hay productos en el menú.</p>}
      </div>
      {(pricing.taxEnabled || pricing.serviceChargeEnabled) && <div className="composer-pricing-breakdown">
        <span>Subtotal <b>{formatMoney(subtotal)}</b></span>
        {pricing.taxEnabled && <span>IVA ({pricing.taxRate}%) <b>{formatMoney(taxAmount)}</b></span>}
        {pricing.serviceChargeEnabled && <span>Servicio ({pricing.serviceChargeRate}%) <b>{formatMoney(serviceChargeAmount)}</b></span>}
      </div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="composer-footer"><span><ShoppingBag size={15} /> Total <strong>{formatMoney(total)}</strong></span><button className="button button-dark" type="submit" disabled={sending || !cart.length || cartHasUnavailable || !customer.trim() || !activeTable || (requiresPassword && !password)}>{sending ? "Enviando…" : cartHasUnavailable ? "Quita los no disponibles" : "Enviar pedido"}</button></footer>
    </form>
  </div>;
}

export default OrderComposer;
