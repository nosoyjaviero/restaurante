export type DashboardAuthStatus = {
  configured: boolean;
  authenticated: boolean;
  isOwner: boolean;
  csrfToken: string;
  lanEnabled: boolean;
  lanUrl: string;
  https: boolean;
  username: string;
  permissions: string[];
};

export type BusinessProfile = {
  name: string;
  cedulaJuridica: string;
  address: string;
  phone: string;
  email: string;
  logoUrl: string;
  currency: "CRC";
  taxEnabled: boolean;
  taxRate: number;
  serviceChargeEnabled: boolean;
  serviceChargeRate: number;
  receiptPaperWidth: "58" | "80" | "a4";
  receiptFooter: string;
};

export type CurrencySettings = {
  currency: "CRC";
  usdExchangeRate: number | null;
  exchangeRateSource: "bank" | "manual";
  exchangeRateUpdatedAt: string | null;
  showUsdEquivalent: boolean;
  exchangeRateError: string;
};

export class DashboardRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "DashboardRequestError";
  }
}

export async function fetchAuthStatus(): Promise<DashboardAuthStatus> {
  const response = await fetch("/api/auth/status/", { credentials: "same-origin" });
  if (!response.ok) throw new Error("No se pudo comprobar el acceso al dashboard.");
  return response.json() as Promise<DashboardAuthStatus>;
}

export async function dashboardRequest<T>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  csrfToken: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-CSRFToken": csrfToken,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new DashboardRequestError(result.error ?? "No se pudo completar la solicitud.", response.status);
  return result;
}

export async function dashboardUpload<T>(
  path: string,
  method: "POST" | "PATCH",
  csrfToken: string,
  body: FormData,
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "X-CSRFToken": csrfToken },
    body,
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? "No se pudo completar la carga.");
  return result;
}

export async function fetchBusinessProfile(csrfToken: string): Promise<BusinessProfile> {
  return dashboardRequest<BusinessProfile>("/api/business/", "GET", csrfToken);
}

export async function fetchCurrencySettings(): Promise<CurrencySettings> {
  const response = await fetch("/api/currency/", { credentials: "same-origin" });
  const result = await response.json() as CurrencySettings & { error?: string };
  if (!response.ok) throw new Error(result.error ?? "No se pudo cargar el tipo de cambio.");
  return result;
}
