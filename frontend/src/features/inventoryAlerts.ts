import type { InventoryIngredient } from "./models";

export type InventoryAlert = { id: string; title: string; detail: string; createdAt: string };

export function validateInventoryIngredients(ingredients: InventoryIngredient[]): void {
  if (!Array.isArray(ingredients) || ingredients.some((item) =>
    !item || !Array.isArray(item.batches) || typeof item.usableStock !== "number"
  )) {
    throw new Error("El servidor de inventario no coincide con esta versión. Actualiza y reinicia Mesa.");
  }
}

export function getInventoryAlerts(ingredients: InventoryIngredient[]): InventoryAlert[] {
  const alerts: InventoryAlert[] = [];
  for (const ingredient of ingredients) {
    if (ingredient.isLowStock) {
      alerts.push({
        id: `stock:${ingredient.id}`, title: "Insumo bajo",
        detail: `${ingredient.name}: ${ingredient.usableStock} ${ingredient.baseUnit} utilizables; mínimo ${ingredient.lowStockThreshold}.`,
        createdAt: new Date().toISOString(),
      });
    }
    for (const batch of ingredient.batches) {
      const days = batch.daysUntilExpiry;
      if (days === null || days > 7 || batch.remaining <= 0 || !batch.expiresOn) continue;
      const stage = days < 0 ? "expired" : days === 0 ? "today" : days <= 3 ? "three" : "seven";
      const title = days < 0 ? "Lote vencido" : days === 0 ? "Lote vence hoy" : days <= 3 ? "Lote vence en 3 días o menos" : "Lote vence en 7 días o menos";
      alerts.push({
        id: `expiry:${batch.id}:${stage}`, title,
        detail: `${ingredient.name}: ${batch.remaining} ${ingredient.baseUnit}, vencimiento ${batch.expiresOn}.`,
        createdAt: `${batch.expiresOn}T12:00:00`,
      });
    }
  }
  return alerts;
}
