import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type CurrencySettings = {
  currency: "CRC";
  usdExchangeRate: number | null;
  exchangeRateSource: "bank" | "manual";
  exchangeRateUpdatedAt: string | null;
  showUsdEquivalent: boolean;
  exchangeRateError: string;
};

const initialSettings: CurrencySettings = {
  currency: "CRC",
  usdExchangeRate: null,
  exchangeRateSource: "bank",
  exchangeRateUpdatedAt: null,
  showUsdEquivalent: false,
  exchangeRateError: "",
};

type CurrencyContextValue = {
  settings: CurrencySettings;
  setSettings: (settings: CurrencySettings) => void;
  formatMoney: (amount: number) => string;
};

const CurrencyContext = createContext<CurrencyContextValue>({
  settings: initialSettings,
  setSettings: () => undefined,
  formatMoney: (amount) => new Intl.NumberFormat("es-CR", {
    style: "currency",
    currency: "CRC",
    maximumFractionDigits: 2,
  }).format(amount),
});

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(initialSettings);

  useEffect(() => {
    let active = true;
    fetch("/api/currency/", { credentials: "same-origin" })
      .then(async (response) => {
        const result = await response.json() as CurrencySettings & { error?: string };
        if (!response.ok) throw new Error(result.error ?? "No se pudo cargar el tipo de cambio.");
        if (active) setSettings(result);
      })
      .catch((error: unknown) => {
        if (active) setSettings((current) => ({
          ...current,
          exchangeRateError: error instanceof Error ? error.message : "No se pudo cargar el tipo de cambio.",
        }));
      });
    return () => { active = false; };
  }, []);

  const value = useMemo<CurrencyContextValue>(() => ({
    settings,
    setSettings,
    formatMoney: (amount) => {
      const colones = new Intl.NumberFormat("es-CR", {
        style: "currency",
        currency: "CRC",
        maximumFractionDigits: 2,
      }).format(amount);
      if (!settings.showUsdEquivalent || !settings.usdExchangeRate) return colones;
      const dollars = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }).format(amount / settings.usdExchangeRate);
      return `${colones} (≈ ${dollars})`;
    },
  }), [settings]);

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency() {
  return useContext(CurrencyContext);
}
