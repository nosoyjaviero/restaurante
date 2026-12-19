import { Banknote } from "lucide-react";
import { useCurrency } from "../app/currency";
import MoneyCalculator from "./MoneyCalculator";

type Props = {
  amount: number;
  value: string;
  onChange: (value: string) => void;
};

export default function CashTender({ amount, value, onChange }: Props) {
  const { formatMoney } = useCurrency();
  const received = value.trim() ? Number(value) : NaN;
  const difference = Number.isFinite(received) ? Math.round((received - amount) * 100) / 100 : null;
  const denominations = [500, 1000, 2000, 5000, 10000, 20000, 50000].filter((item) => item >= amount).slice(0, 4);

  return <section className="cash-tender" aria-label="Calculadora de efectivo">
    <div className="cash-tender-heading"><span><Banknote size={17} /> Cobro en efectivo</span><strong>Total: {formatMoney(amount)}</strong></div>
    <label>Efectivo recibido
      <input type="number" inputMode="decimal" min={amount} max="99999999.99" step="0.01" value={value} onChange={(event) => onChange(event.target.value)} placeholder="Ingresa el monto recibido" required />
    </label>
    <div className="cash-tender-quick" aria-label="Montos rápidos">
      <button type="button" onClick={() => onChange(amount.toFixed(2))}>Pago exacto</button>
      {denominations.map((item) => <button type="button" key={item} onClick={() => onChange(item.toFixed(2))}>{formatMoney(item)}</button>)}
    </div>
    <MoneyCalculator onUse={onChange} initiallyOpen />
    <div className={`cash-tender-result ${difference !== null && difference < 0 ? "short" : ""}`} aria-live="polite">
      <span>{difference === null ? "Ingresa el efectivo recibido" : difference < 0 ? "Falta por recibir" : "Vuelto para entregar"}</span>
      <strong>{difference === null ? "—" : formatMoney(Math.abs(difference))}</strong>
    </div>
    <small>El efectivo recibido y el vuelto se guardan al confirmar el pago.</small>
  </section>;
}
