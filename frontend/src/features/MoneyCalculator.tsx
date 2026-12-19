import { useState } from "react";

type Operator = "+" | "−" | "×" | "÷";

export default function MoneyCalculator({ onUse, initiallyOpen = false }: { onUse: (value: string) => void; initiallyOpen?: boolean }) {
  const [display, setDisplay] = useState("0");
  const [previous, setPrevious] = useState<number | null>(null);
  const [operator, setOperator] = useState<Operator | null>(null);
  const [replace, setReplace] = useState(true);
  const [error, setError] = useState("");
  const [failedCalculation, setFailedCalculation] = useState(false);

  const calculate = (left: number, right: number, operation: Operator): number => {
    if (operation === "+") return left + right;
    if (operation === "−") return left - right;
    if (operation === "×") return left * right;
    return left / right;
  };

  const clear = () => {
    setDisplay("0");
    setPrevious(null);
    setOperator(null);
    setReplace(true);
    setError("");
    setFailedCalculation(false);
  };

  const digit = (key: string) => {
    if (failedCalculation) clear();
    else setError("");
    const current = replace || failedCalculation ? "0" : display;
    if (key === "." && current.includes(".")) return;
    const next = key === "." ? `${current}.` : current === "0" ? key : current + key;
    if (next.length <= 16) setDisplay(next);
    setReplace(false);
  };

  const operate = (nextOperator: Operator | null) => {
    setError("");
    setFailedCalculation(false);
    let result = Number(display);
    if (operator && previous !== null && !replace) result = calculate(previous, result, operator);
    else if (operator && previous !== null) result = previous;
    if (!Number.isFinite(result) || Math.abs(result) > 9999999999.99) {
      setError("Operación inválida o resultado demasiado grande.");
      setFailedCalculation(true);
      return;
    }
    result = Number(result.toPrecision(12));
    setDisplay(String(result));
    setPrevious(nextOperator ? result : null);
    setOperator(nextOperator);
    setReplace(true);
  };

  const useResult = () => {
    if (operator) {
      setError("Presiona = para completar la operación.");
      return;
    }
    const value = Number(display);
    if (!Number.isFinite(value) || value < 0 || value > 9999999999.99) {
      setError("El monto debe ser positivo y estar dentro del límite permitido.");
      return;
    }
    const rounded = Math.round((value + Number.EPSILON * Math.max(1, value)) * 100) / 100;
    onUse(rounded.toFixed(2));
    setError("");
  };

  return <details className="money-calculator" open={initiallyOpen || undefined}>
    <summary>Calculadora</summary>
    <div className="money-calculator-body">
      <div className="money-calculator-display" aria-live="polite">
        <small>{previous !== null && operator ? `${previous} ${operator}` : "Resultado"}</small>
        <output>{display}</output>
      </div>
      <div className="money-calculator-keys" aria-label="Teclas de la calculadora">
        <button type="button" onClick={clear}>C</button>
        <button type="button" onClick={() => { if (failedCalculation) { clear(); return; } setError(""); setDisplay((current) => current.length > 1 ? current.slice(0, -1) : "0"); setReplace(false); }} aria-label="Borrar último dígito">⌫</button>
        <button type="button" onClick={() => operate("÷")} aria-label="Dividir">÷</button>
        <button type="button" onClick={() => operate("×")} aria-label="Multiplicar">×</button>
        {["7", "8", "9"].map((key) => <button type="button" key={key} onClick={() => digit(key)}>{key}</button>)}
        <button type="button" onClick={() => operate("−")} aria-label="Restar">−</button>
        {["4", "5", "6"].map((key) => <button type="button" key={key} onClick={() => digit(key)}>{key}</button>)}
        <button type="button" onClick={() => operate("+")} aria-label="Sumar">+</button>
        {["1", "2", "3"].map((key) => <button type="button" key={key} onClick={() => digit(key)}>{key}</button>)}
        <button type="button" className="money-calculator-equals" onClick={() => operate(null)} aria-label="Igual">=</button>
        <button type="button" className="money-calculator-zero" onClick={() => digit("0")}>0</button>
        <button type="button" onClick={() => digit(".")}>.</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="button" className="button button-dark money-calculator-use" onClick={useResult}>Usar resultado</button>
    </div>
  </details>;
}
