import { useEffect, useMemo, useState } from "react";
import { BarChart3, CalendarDays, Eye, ReceiptText, TrendingDown, TrendingUp } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";

type AnalyticsPeriod = "day" | "fortnight" | "quarter" | "four_months" | "semester" | "year" | "custom";
type ProductMetric = {
  id: number;
  name: string;
  category: string;
  quantitySold: number;
  revenue: string;
  views: number;
  viewSeconds: number;
  convertedViews: number;
};
type AnalyticsData = {
  startDate: string;
  endDate: string;
  products: {
    mostSold: ProductMetric[];
    mostViewed: ProductMetric[];
    leastSold: ProductMetric[];
    totalSold: number;
    totalViews: number;
    totalViewSeconds: number;
    convertedViews: number;
    visitors: {
      productId: number;
      productName: string;
      customerName: string;
      viewedAt: string;
      durationSeconds: number;
      purchased: boolean;
    }[];
  };
  income: {
    total: string;
    paymentCount: number;
    series: { date: string; amount: string }[];
  };
  demoIncluded: boolean;
};

const periods: { value: AnalyticsPeriod; label: string }[] = [
  { value: "day", label: "Día" },
  { value: "fortnight", label: "Quincena" },
  { value: "quarter", label: "Trimestre" },
  { value: "four_months", label: "Cuatrimestre" },
  { value: "semester", label: "Semestre" },
  { value: "year", label: "Año" },
  { value: "custom", label: "Rango personalizado" },
];

const localDateString = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const buildPeriodRange = (anchor: string, period: AnalyticsPeriod) => {
  const [year, month, day] = anchor.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12);
  const start = new Date(date);
  const end = new Date(date);
  if (period === "day") return { start: anchor, end: anchor };
  if (period === "fortnight") {
    start.setDate(date.getDate() <= 15 ? 1 : 16);
    end.setDate(date.getDate() <= 15 ? 15 : new Date(year, month, 0).getDate());
  } else if (period === "quarter" || period === "four_months" || period === "semester" || period === "year") {
    const monthsPerPeriod = period === "quarter" ? 3 : period === "four_months" ? 4 : period === "semester" ? 6 : 12;
    const firstMonth = Math.floor((month - 1) / monthsPerPeriod) * monthsPerPeriod;
    start.setMonth(firstMonth, 1);
    end.setFullYear(year, firstMonth + monthsPerPeriod, 0);
  }
  return { start: localDateString(start), end: localDateString(end) };
};

const dateLabel = (value: string, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) =>
  new Intl.DateTimeFormat("es-CR", options).format(new Date(`${value}T12:00:00`));

function ProductRankList({
  title,
  description,
  icon,
  products,
  metric,
}: {
  title: string;
  description: string;
  icon: "up" | "down" | "eye";
  products: ProductMetric[];
  metric: "sold" | "views";
}) {
  const Icon = icon === "up" ? TrendingUp : icon === "down" ? TrendingDown : Eye;
  const maximum = Math.max(1, ...products.map((product) => metric === "sold" ? product.quantitySold : product.views));
  return <section className="analytics-rank-card">
    <header><span className={`analytics-rank-icon ${icon}`}><Icon size={16} /></span><div><h2>{title}</h2><p>{description}</p></div></header>
    {products.length ? <ol>{products.map((product, index) => {
      const value = metric === "sold" ? product.quantitySold : product.views;
      return <li key={product.id}>
        <span className="analytics-rank-number">{String(index + 1).padStart(2, "0")}</span>
        <span className="analytics-rank-copy"><strong>{product.name}</strong><small>{product.category || "Sin categoría"}</small><i><b style={{ width: `${value ? Math.max(4, value / maximum * 100) : 0}%` }} /></i></span>
        <b className="analytics-rank-value">{value}{metric === "sold" ? " un." : " vistas"}</b>
      </li>;
    })}</ol> : <p className="analytics-empty">Aún no hay productos registrados.</p>}
  </section>;
}

function IncomeChart({ series }: { series: AnalyticsData["income"]["series"] }) {
  const amounts = series.map((item) => Number(item.amount));
  const maximum = Math.max(1, ...amounts);
  const width = 720;
  const left = 54;
  const right = 12;
  const top = 18;
  const bottom = 38;
  const chartWidth = width - left - right;
  const chartHeight = 190 - top - bottom;
  const points = amounts.map((amount, index) => ({
    x: left + (index / Math.max(1, amounts.length - 1)) * chartWidth,
    y: top + chartHeight - (amount / maximum) * chartHeight,
    amount,
    date: series[index]?.date ?? "",
  }));
  const line = points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" ");
  const area = points.length ? `${line} L${points[points.length - 1].x},${top + chartHeight} L${points[0].x},${top + chartHeight} Z` : "";
  const labelIndexes = [...new Set([0, Math.floor((series.length - 1) / 2), Math.max(0, series.length - 1)])];
  return <div className="analytics-chart-wrap">
    {series.length ? <svg className="analytics-income-chart" viewBox={`0 0 ${width} 190`} preserveAspectRatio="none" role="img" aria-label="Ingresos confirmados por día">
      {[0, 0.5, 1].map((ratio) => {
        const y = top + chartHeight - ratio * chartHeight;
        return <g key={ratio}><line x1={left} x2={width - right} y1={y} y2={y} /><text x={left - 8} y={y + 3} textAnchor="end">{Math.round(maximum * ratio).toLocaleString("es-CR")}</text></g>;
      })}
      <path className="analytics-chart-area" d={area} />
      <path className="analytics-chart-line" d={line} />
      {points.length < 50 && points.map((point) => <circle key={point.date} cx={point.x} cy={point.y} r="2.5"><title>{dateLabel(point.date)}: {point.amount.toLocaleString("es-CR")}</title></circle>)}
      {labelIndexes.map((index) => <text key={index} className="analytics-chart-date" x={points[index]?.x ?? left} y={184} textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}>{points[index] ? dateLabel(points[index].date) : ""}</text>)}
    </svg> : <p className="analytics-empty">No hay pagos en este rango.</p>}
  </div>;
}

export default function AnalyticsDashboard({ csrfToken, kind }: { csrfToken: string; kind: "products" | "income" }) {
  const { formatMoney } = useCurrency();
  const today = localDateString(new Date());
  const [period, setPeriod] = useState<AnalyticsPeriod>("day");
  const [anchorDate, setAnchorDate] = useState(today);
  const [customStart, setCustomStart] = useState(today);
  const [customEnd, setCustomEnd] = useState(today);
  const [includeDemoSales, setIncludeDemoSales] = useState(false);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const range = useMemo(
    () => period === "custom" ? { start: customStart, end: customEnd } : buildPeriodRange(anchorDate, period),
    [period, anchorDate, customStart, customEnd],
  );
  const invalidRange = !range.start || !range.end || range.start > range.end;

  useEffect(() => {
    if (invalidRange) {
      setError("Selecciona un rango de fechas válido.");
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({
      startDate: range.start,
      endDate: range.end,
      ...(includeDemoSales ? { includeDemo: "1" } : {}),
    });
    dashboardRequest<AnalyticsData>(`/api/orders/analytics/?${query}`, "GET", csrfToken)
      .then((result) => { if (active) setData(result); })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los análisis.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [csrfToken, includeDemoSales, invalidRange, range.end, range.start]);

  const title = kind === "products" ? "Análisis de productos" : "Análisis de ingresos";
  const periodLabel = range.start === range.end
    ? dateLabel(range.start, { day: "numeric", month: "long", year: "numeric" })
    : `${dateLabel(range.start, { day: "numeric", month: "short", year: "numeric" })} – ${dateLabel(range.end, { day: "numeric", month: "short", year: "numeric" })}`;
  const averagePayment = data?.income.paymentCount
    ? Number(data.income.total) / data.income.paymentCount
    : 0;
  const peakDay = data?.income.series.reduce((peak, item) => Number(item.amount) > Number(peak.amount) ? item : peak, { date: "", amount: "0" });

  return <main className="page-content analytics-page">
    <div className="page-heading">
      <div><div className="eyebrow">RENDIMIENTO DEL NEGOCIO</div><h1>{title}</h1><p>Consulta ventas observadas y cobradas en un período específico.</p></div>
      <span className="analytics-period-summary"><CalendarDays size={15} />{periodLabel}</span>
    </div>
    <section className="analytics-filters" aria-label="Filtros del análisis">
      <label>Período<select value={period} onChange={(event) => setPeriod(event.target.value as AnalyticsPeriod)}>{periods.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      {period === "custom" ? <>
        <label>Desde<input type="date" value={customStart} onChange={(event) => setCustomStart(event.target.value)} /></label>
        <label>Hasta<input type="date" value={customEnd} onChange={(event) => setCustomEnd(event.target.value)} /></label>
      </> : <label>Fecha de referencia<input type="date" value={anchorDate} onChange={(event) => setAnchorDate(event.target.value)} /></label>}
      <label className="analytics-demo-toggle"><input type="checkbox" checked={includeDemoSales} onChange={(event) => setIncludeDemoSales(event.target.checked)} /> Incluir ventas ficticias de evaluación</label>
      {loading && <span className="analytics-loading">Actualizando…</span>}
    </section>
    {includeDemoSales && <p className="analytics-demo-notice" role="status">Las ventas ficticias se almacenan aparte y no afectan caja, pedidos ni inventario.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {kind === "products" ? <>
      <section className="analytics-summary-grid">
        <article><span><BarChart3 size={15} /> Unidades vendidas</span><strong>{data?.products.totalSold ?? "—"}</strong><small>En pedidos pagados del período</small></article>
        <article><span><Eye size={15} /> Productos observados</span><strong>{data?.products.totalViews ?? "—"}</strong><small>Vistas únicas al detalle por sesión</small></article>
        <article><span><CalendarDays size={15} /> Tiempo de consulta</span><strong>{data ? `${(data.products.totalViewSeconds / 60).toFixed(1)} min` : "—"}</strong><small>Tiempo total registrado en fichas</small></article>
        <article><span><ReceiptText size={15} /> Compras finalizadas</span><strong>{data ? `${data.products.convertedViews} / ${data.products.visitors.length}` : "—"}</strong><small>Usuarios que pagaron el producto consultado</small></article>
      </section>
      <p className="analytics-explainer">El tiempo se mide mientras el detalle permanece abierto y la página está activa. Cada fila representa un usuario, producto y sesión; la compra cuenta solo cuando el pedido quedó completamente pagado. {includeDemoSales ? "Las ventas combinan pedidos pagados y datos ficticios aislados." : "Las ventas se cuentan cuando el pedido está completamente pagado."}</p>
      <div className="analytics-rank-grid">
        <ProductRankList title="Más vendidos" description="Productos con más unidades pagadas" icon="up" products={data?.products.mostSold ?? []} metric="sold" />
        <ProductRankList title="Más observados" description="Productos cuyo detalle abrió más clientes" icon="eye" products={data?.products.mostViewed ?? []} metric="views" />
        <ProductRankList title="Menos vendidos" description="Incluye productos sin ventas en el período" icon="down" products={data?.products.leastSold ?? []} metric="sold" />
      </div>
      <section className="analytics-visitor-card">
        <header><div><h2>Tiempo y compras por usuario</h2><p>Detalle de vistas de producto en el período</p></div></header>
        {data?.products.visitors.length ? <div className="analytics-visitor-table-wrap"><table className="analytics-visitor-table">
          <thead><tr><th>Usuario</th><th>Producto</th><th>Tiempo</th><th>Compra pagada</th><th>Consulta</th></tr></thead>
          <tbody>{data.products.visitors.map((visitor, index) => <tr key={`${visitor.productId}-${visitor.customerName}-${visitor.viewedAt}-${index}`}>
            <td>{visitor.customerName}</td>
            <td>{visitor.productName}</td>
            <td>{(visitor.durationSeconds / 60).toFixed(1)} min</td>
            <td><span className={`analytics-purchase-status ${visitor.purchased ? "yes" : "no"}`}>{visitor.purchased ? "Sí" : "No"}</span></td>
            <td>{new Date(visitor.viewedAt).toLocaleString("es-CR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
          </tr>)}</tbody>
        </table></div> : <p className="analytics-empty">No hay consultas de producto registradas en este período.</p>}
      </section>
    </> : <>
      <section className="analytics-summary-grid income-summary-grid">
        <article><span><TrendingUp size={15} /> {includeDemoSales ? "Ingresos y demo" : "Ingresos confirmados"}</span><strong>{data ? formatMoney(Number(data.income.total)) : "—"}</strong><small>{includeDemoSales ? "Pagos reales más ventas ficticias" : "Según la fecha de cada pago"}</small></article>
        <article><span><ReceiptText size={15} /> {includeDemoSales ? "Pagos y ventas demo" : "Pagos"}</span><strong>{data?.income.paymentCount ?? "—"}</strong><small>{includeDemoSales ? "Transacciones reales y de evaluación" : "Transacciones confirmadas"}</small></article>
        <article><span><BarChart3 size={15} /> Promedio por pago</span><strong>{data ? formatMoney(averagePayment) : "—"}</strong><small>Ingresos divididos entre pagos</small></article>
        <article><span><CalendarDays size={15} /> Día de mayor ingreso</span><strong>{peakDay?.date && Number(peakDay.amount) > 0 ? formatMoney(Number(peakDay.amount)) : "—"}</strong><small>{peakDay?.date && Number(peakDay.amount) > 0 ? dateLabel(peakDay.date, { day: "numeric", month: "short" }) : "Sin pagos en el período"}</small></article>
      </section>
      <section className="analytics-income-card">
        <header><div><h2>Ingresos por día</h2><p>Total recibido dentro del período seleccionado</p></div><strong>{data ? formatMoney(Number(data.income.total)) : "—"}</strong></header>
        <IncomeChart series={data?.income.series ?? []} />
      </section>
    </>}
  </main>;
}
