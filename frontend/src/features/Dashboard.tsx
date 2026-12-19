import {
  ArrowRight,
  ArrowUpRight,
  Clock3,
  Coffee,
  MoreHorizontal,
  Plus,
  Sparkles,
  Users,
} from "lucide-react";
import { useState } from "react";
import type { Section } from "../app/App";
import { useCurrency } from "../app/currency";
import type { GuestOrder, InventoryIngredient, MenuProduct, RestaurantFloor } from "./models";
import { getInventoryAlerts } from "./inventoryAlerts";
import ExpiryPromotions from "./ExpiryPromotions";

type Props = { setSection: (section: Section) => void; orders: GuestOrder[]; floors?: RestaurantFloor[]; menuPreview?: boolean; ingredients: InventoryIngredient[]; inventoryReady: boolean; inventoryError: string; canViewInventory: boolean; products: MenuProduct[]; catalogReady: boolean; catalogError: string; canViewCatalog: boolean; canManageMenu: boolean; onCreateExpiryPromotion: (productId: string, promotion: { batchId: number; percentage: number; endsOn: string; endsAt: string }) => Promise<void> };

function Dashboard({ setSection, orders, floors = [], menuPreview = false, ingredients, inventoryReady, inventoryError, canViewInventory, products, catalogReady, catalogError, canViewCatalog, canManageMenu, onCreateExpiryPromotion }: Props) {
  const { formatMoney } = useCurrency();
  const [showExpiryPromotions, setShowExpiryPromotions] = useState(false);
  if (menuPreview) {
    return (
      <div className="page-content">
        <div className="page-heading">
          <div><div className="eyebrow">TU CARTA, EN UN SOLO LUGAR</div><h1>Menú digital</h1><p>Administra lo que tus clientes ven y piden desde su mesa.</p></div>
          <button className="button button-dark" onClick={() => setSection("cliente")}><Sparkles size={16} /> Previsualizar menú</button>
        </div>
        <div className="menu-admin-grid">
          <div className="panel menu-preview-card">
            <div className="preview-phone">
              <div className="phone-notch" />
              <div className="preview-food">🍝</div>
              <div className="preview-tag">MÁS PEDIDO</div>
              <h2>Pasta al pomodoro</h2>
              <p>Tomates frescos, albahaca y parmesano.</p>
              <strong>{formatMoney(189)}</strong>
              <button onClick={() => setSection("cliente")}>Ver menú como cliente <ArrowRight size={14} /></button>
            </div>
          </div>
          <div className="panel menu-list-panel">
            <div className="panel-heading"><div><h2>Tu carta</h2><p>8 productos · 3 categorías</p></div><button className="button button-dark button-small"><Plus size={15} /> Nuevo producto</button></div>
            {[
              ["🍝", "Pasta al pomodoro", "Pasta · Principal", formatMoney(189)],
              ["🥑", "Tostada de aguacate", "Desayunos", formatMoney(145)],
              ["🍰", "Tarta de limón", "Postres", formatMoney(95)],
            ].map(([emoji, name, category, price]) => <div className="product-row" key={name}><span className="product-emoji">{emoji}</span><div className="product-copy"><strong>{name}</strong><span>{category}</span></div><strong>{price}</strong><span className="published-dot" /></div>)}
          </div>
        </div>
      </div>
    );
  }

  const activeOrders = orders.filter((order) => order.items.some((item) => item.status !== "ready" && item.status !== "delivered")).length;
  const occupiedTables = new Set(orders.filter((order) => (order.balanceDue ?? 0) > 0).map((order) => `${order.floorId}:${order.tableId}`)).size;
  const totalTables = floors.reduce((sum, floor) => sum + floor.tables.length, 0);
  const registeredPayments = orders.reduce((sum, order) => sum + (order.paid ?? 0), 0);
  const topOrderedItem = orders.flatMap((order) => order.items).reduce<Map<string, number>>((counts, item) => {
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.quantity);
    return counts;
  }, new Map());
  const topProduct = [...topOrderedItem.entries()].sort((first, second) => second[1] - first[1])[0];
  const today = new Date().toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });
  const inventoryAlerts = getInventoryAlerts(ingredients);

  return (
    <div className="page-content dashboard-glass">
      <div className="page-heading">
        <div><div className="eyebrow">{today.toLocaleUpperCase("es-MX")}</div><h1>¡Buen día! <span className="wave">✳</span></h1><p>Esto es lo que está pasando hoy en tu restaurante.</p></div>
        <button className="button button-dark" onClick={() => setSection("salon")}><Plus size={16} /> Configurar salón</button>
      </div>

      {canViewInventory && <section className="panel inventory-quick-panel" aria-label="Alertas de inventario">
        <header><div><h2>Inventario · vista rápida</h2><p>Existencias bajas y lotes próximos a vencer</p></div><button type="button" className="text-button" onClick={() => setSection("inventario")}>Ver insumos <ArrowRight size={15} /></button></header>
        {inventoryError ? <p className="form-error" role="alert">{inventoryError}</p> : !inventoryReady ? <p>Consultando inventario…</p> : inventoryAlerts.length ? <div className="inventory-quick-list">{inventoryAlerts.slice(0, 5).map((alert) => <button type="button" key={alert.id} onClick={() => setSection("inventario")}><strong>{alert.title}</strong><span>{alert.detail}</span></button>)}</div> : <p>No hay insumos bajos ni lotes próximos a vencer.</p>}
        <div className="expiry-quick-action">
          <div><strong>Insumos próximos a vencer</strong><span>Consulta los productos vinculados y crea promociones.</span></div>
          <button type="button" className="button button-dark" onClick={() => setShowExpiryPromotions(true)}><Sparkles size={15} /> Ver y promocionar</button>
        </div>
      </section>}

      {showExpiryPromotions && <ExpiryPromotions ingredients={ingredients} inventoryReady={inventoryReady} inventoryError={inventoryError} products={products} catalogReady={catalogReady} catalogError={catalogError} canViewCatalog={canViewCatalog} canManageMenu={canManageMenu} onCreate={onCreateExpiryPromotion} onClose={() => setShowExpiryPromotions(false)} />}

      <section className="metric-grid" aria-label="Resumen del día">
        <article className="metric-card">
          <div className="metric-top"><span>Pagos registrados</span><span className="metric-icon peach"><ArrowUpRight size={17} /></span></div>
          <div className="metric-number">{formatMoney(registeredPayments)}</div>
          <div className="metric-foot">Cobros registrados en las mesas</div>
          <div className="sparkline spark-one"><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
        </article>
        <article className="metric-card">
          <div className="metric-top"><span>Pedidos activos</span><span className="metric-icon lilac"><Coffee size={17} /></span></div>
          <div className="metric-number">{activeOrders} <span className="metric-sub">en curso</span></div>
          <div className="metric-foot">{orders.length} órdenes registradas</div>
          <div className="mini-order-bars"><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
        </article>
        <article className="metric-card">
          <div className="metric-top"><span>Mesas con cuenta</span><span className="metric-icon sage"><Users size={17} /></span></div>
          <div className="metric-number">{occupiedTables} <span className="metric-sub">/ {totalTables} mesas</span></div>
          <div className="metric-foot">{totalTables ? `${Math.round((occupiedTables / totalTables) * 100)}% con saldo pendiente` : "Agrega mesas en el plano"}</div>
          <div className="occupancy-track"><span style={{ width: `${totalTables ? Math.min(100, (occupiedTables / totalTables) * 100) : 0}%` }} /></div>
        </article>
      </section>

      <section className="content-grid">
        <article className="panel orders-panel">
          <div className="panel-heading">
          <div><h2>Pedidos recientes <span className="count-pill">{orders.length}</span></h2><p>Lo que está pasando en tu salón</p></div>
            <button className="text-button" onClick={() => setSection("pedidos")}>Ver todos <ArrowRight size={15} /></button>
          </div>
          <div className="table-head"><span>PEDIDO</span><span>CLIENTE</span><span>ESTADO</span><span>TOTAL</span></div>
          {orders.slice(0, 3).map((order) => {
            const orderStatus = order.items.every((item) => item.status === "ready" || item.status === "delivered")
              ? { label: "Listo", tone: "blue" }
              : order.items.some((item) => item.status === "cooking")
                ? { label: "En preparación", tone: "amber" }
                : order.items.some((item) => item.status === "pending")
                  ? { label: "Por preparar", tone: "green" }
                  : { label: "Por entregar", tone: "amber" };
            const total = order.total ?? order.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
            return <div className="order-row" key={order.id}>
              <div className="order-id"><strong>{order.id}</strong><span>{order.tableName}</span></div>
              <div className="customer-cell"><div className="customer-avatar">{order.customer.slice(0, 1)}</div><div><strong>{order.customer}</strong><span><Clock3 size={11} /> {new Date(order.createdAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}</span></div></div>
              <div><span className={`status-chip ${orderStatus.tone}`}><i />{orderStatus.label}</span></div>
              <strong>{formatMoney(total)}</strong>
            </div>;
          })}
          {!orders.length && <p className="floor-empty-state dashboard-no-orders">Aún no se han recibido pedidos.</p>}
          <button className="orders-footer" onClick={() => setSection("pedidos")}>Abrir centro de pedidos <ArrowRight size={15} /></button>
        </article>

        <article className="panel highlight-panel">
          <div className="highlight-top"><span className="highlight-label"><Sparkles size={13} /> INSIGHT DE HOY</span><MoreHorizontal size={19} /></div>
          <div className="highlight-illustration"><span>🥐</span><i /><i /><i /><i /></div>
          <h2>{topProduct ? `${topProduct[0]} es lo más pedido.` : "Tus productos más pedidos aparecerán aquí."}</h2>
          <p>{topProduct ? `${topProduct[1]} unidades en las órdenes registradas.` : "Cuando tus mesas empiecen a ordenar, verás aquí los favoritos."}</p>
          <button className="highlight-link" onClick={() => setSection("menu")}>Abrir catálogo <ArrowRight size={14} /></button>
          <div className="highlight-bottom"><span>RESUMEN DE PEDIDOS</span><span>{topProduct?.[1] ?? 0} unidades</span></div>
        </article>
      </section>

      <section className="bottom-grid">
        <div className="panel bottom-card">
          <div className="bottom-icon table-illustration"><span /><span /><span /></div>
          <div><strong>Tu salón, a tu manera</strong><span>Organiza mesas y sillas como en tu restaurante.</span></div>
          <button className="circle-arrow" onClick={() => setSection("salon")} aria-label="Configurar salón"><ArrowRight size={16} /></button>
        </div>
        <div className="panel bottom-card qr-card">
          <div className="bottom-icon qr-illustration"><span>▦</span></div>
          <div><strong>Una mesa. Un menú. Cero esperas.</strong><span>Comparte tu menú digital con un código QR.</span></div>
          <button className="circle-arrow" onClick={() => setSection("qr")} aria-label="Configurar QR"><ArrowRight size={16} /></button>
        </div>
      </section>
    </div>
  );
}

export default Dashboard;
