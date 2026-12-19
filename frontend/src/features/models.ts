export type MenuCategory = {
  id: string;
  name: string;
};

export type FeeSettings = {
  taxEnabled: boolean;
  taxRate: number;
  serviceChargeEnabled: boolean;
  serviceChargeRate: number;
};

export type InventoryUnit = "g" | "ml" | "unit";

export type InventoryBatch = {
  id: number;
  remaining: number;
  expiresOn: string | null;
  daysUntilExpiry: number | null;
};

export type InventoryIngredient = {
  id: string;
  name: string;
  baseUnit: InventoryUnit;
  stock: number;
  usableStock: number;
  lowStockThreshold: number;
  averageUnitCost: number;
  stockCost: number;
  isLowStock: boolean;
  supplierIds: string[];
  batches: InventoryBatch[];
};

export type Supplier = {
  id: string;
  name: string;
  phone: string;
  email: string;
  notes: string;
};

export type ProductRecipeLine = {
  ingredientId: string;
  name: string;
  quantity: number;
  unit: InventoryUnit;
  stock: number;
  unitCost: number;
  lineCost: number;
};

export type MenuProduct = {
  id: string;
  name: string;
  code: string;
  categoryId: string;
  description: string;
  price: number;
  dailyLimit?: number | null;
  dailyCommitted?: number;
  dailyRemaining?: number | null;
  basePrice?: number;
  emoji: string;
  imageUrl?: string;
  imageUrls?: string[];
  available: boolean;
  fulfillment?: "kitchen" | "waiter";
  recipe?: ProductRecipeLine[];
  ingredientCost?: number;
  availableServings?: number | null;
  discount?: {
    kind: "percent" | "amount";
    value: number;
    reason: string;
    startsOn: string;
    endsOn: string;
    startsAt: string;
    endsAt: string;
    recurrence: "once" | "daily" | "weekly";
    weekdays: number[];
    active: boolean;
    currentlyActive: boolean;
    amount: number;
    price: number;
  } | null;
};

export function isProductOrderable(product: MenuProduct | null | undefined): boolean {
  return Boolean(
    product?.available
      && (product.dailyLimit == null || (product.dailyRemaining ?? 0) > 0),
  );
}

export type OrderItemStatus = "pending" | "cooking" | "ready" | "waiting" | "delivered";

export type OrderItem = {
  id: string;
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  originalUnitPrice?: number;
  discountAmount?: number;
  fulfillment?: "kitchen" | "waiter";
  status: OrderItemStatus;
  approvalStatus?: "pending" | "approved" | "rejected";
  approvalReason?: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  readySource?: "kitchen" | "waiter" | null;
  readyBy?: string | null;
  readyAt?: string | null;
  recentPreparationChange?: boolean;
  deliveredAt?: string | null;
  deliveredBy?: string | null;
  prepareQrToken?: string;
  readyQrToken?: string;
};

export type GuestOrder = {
  id: string;
  orderType?: "table" | "counter";
  floorId?: string;
  floorName?: string;
  tableId?: number;
  tableName: string;
  seatIndex?: number | null;
  sessionId?: string | null;
  sessionStatus?: "open" | "closed" | null;
  isApproved?: boolean;
  isVoided?: boolean;
  customer: string;
  createdAt: string;
  subtotal?: number;
  taxRate?: number;
  taxAmount?: number;
  serviceChargeRate?: number;
  serviceChargeAmount?: number;
  total?: number;
  paid?: number;
  balanceDue?: number;
  items: OrderItem[];
};

export function isPaidAndDeliveredOrder(order: GuestOrder): boolean {
  const chargeableItems = order.items.filter((item) => item.approvalStatus !== "rejected");
  const total = order.total ?? order.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const balanceDue = order.balanceDue ?? Math.max(0, total - (order.paid ?? 0));
  return chargeableItems.length > 0
    && chargeableItems.every((item) => item.status === "delivered")
    && balanceDue <= 0;
}

export type SeatOrderStatus = "pending" | "cooking" | "ready" | "idle";

export type FloorOrderCount = {
  floorId: string;
  tableId: number;
  seatIndex: number | null;
  pending: number;
  voided: number;
  delivered: number;
};

export type WaiterCallInfo = {
  id: number;
  floorId: string;
  floorName: string;
  tableId: number;
  seatIndex: number | null;
  tableName: string;
  sessionId: string;
  callerName: string;
  status: "pending" | "attended" | "expired";
  createdAt: string;
};

export function getSeatOrderStatus(orders: GuestOrder[]): SeatOrderStatus {
  const activeItems = orders.flatMap((order) => order.items).filter(
    (item) => item.approvalStatus !== "rejected" && item.status !== "delivered",
  );
  if (activeItems.some((item) => item.status === "pending")) return "pending";
  if (activeItems.some((item) => item.status === "cooking")) return "cooking";
  if (activeItems.some((item) => item.status === "ready" || item.status === "waiting")) return "ready";
  return "idle";
}

export type CartLine = {
  productId: string;
  quantity: number;
};

export type RestaurantTable = {
  id: number;
  name: string;
  seats: number;
  isBarChair?: boolean;
  qrEnabled?: boolean;
};

export type RestaurantFloor = {
  id: string;
  name: string;
  tables: RestaurantTable[];
};

export type OrderTarget = {
  floorId: string;
  floorName: string;
  tableId: number;
  tableName: string;
  seatIndex?: number | null;
};

export type PaymentRequestMethod = "cash" | "card" | "sinpe";
export type PaymentRequestScope = "customer" | "table";
export type PaymentRequestStatus = "pending" | "approved" | "rejected";

export type GuestReceiptSnapshot = {
  documentTitle: string;
  fiscalNotice: string;
  issuedAt?: string;
  location?: { floorName: string; tableName: string };
  exchangeRate?: { usdToCrc: string | null; source: string; updatedAt: string | null };
  business: { name: string; cedulaJuridica: string; address: string; phone: string; email: string; logoUrl?: string };
  tableName?: string;
  orders: {
    id?: string;
    customer: string;
    tableName: string;
    seatIndex: number | null;
    createdAt: string;
    subtotal: string;
    taxRate: string;
    taxAmount: string;
    serviceChargeRate: string;
    serviceChargeAmount: string;
    total: string;
    items: { name: string; quantity: number; unitPrice: string; lineTotal: string }[];
  }[];
  payments: { method: string; customer: string; amount: string; createdAt: string; details?: Record<string, string> }[];
  summary: { subtotal: string; taxAmount: string; serviceChargeAmount: string; total: string; paid: string; balanceDue: string };
  footer: string;
  paperWidth?: "58" | "80" | "a4";
};

export type GuestPaymentReceipt = {
  number: string;
  isFinal: boolean;
  createdAt: string;
  snapshot: GuestReceiptSnapshot;
};

export type GuestPaymentRequestStatus = {
  id: string;
  folio: string;
  status: PaymentRequestStatus;
  method: PaymentRequestMethod;
  amount: number;
  rejectionReason: string;
  reviewedAt: string | null;
  receipt?: GuestPaymentReceipt | null;
};

export type PaymentRequestRecord = GuestPaymentRequestStatus & {
  cashDetails?: { amountReceived?: string; change?: string } | null;
  floorId: string;
  floorName: string;
  tableId: number;
  seatIndex: number | null;
  tableName: string;
  scope: PaymentRequestScope;
  customer: string;
  allocations: { orderId: string; amount: string }[];
  details: Record<string, string>;
  proofAvailable: boolean;
  createdAt: string;
};

export const initialCategories: MenuCategory[] = [
  { id: "entradas", name: "Entradas" },
  { id: "principales", name: "Principales" },
  { id: "bebidas", name: "Bebidas" },
  { id: "postres", name: "Postres" },
];

export const initialProducts: MenuProduct[] = [
  { id: "pasta", code: "", name: "Pasta al pomodoro", categoryId: "principales", description: "Tomates frescos, albahaca y parmesano.", price: 189, emoji: "🍝", available: true },
  { id: "tostada", code: "", name: "Tostada de aguacate", categoryId: "entradas", description: "Masa madre, aguacate y huevo pochado.", price: 145, emoji: "🥑", available: true },
  { id: "croissant", code: "", name: "Croissant de almendra", categoryId: "postres", description: "Hojaldre de mantequilla, recién horneado.", price: 95, emoji: "🥐", available: true },
  { id: "limonada", code: "", name: "Limonada de la casa", categoryId: "bebidas", description: "Limón natural, hierbabuena y hielo.", price: 68, emoji: "🍋", available: true },
  { id: "ensalada", code: "", name: "Ensalada de temporada", categoryId: "entradas", description: "Hojas frescas, fruta y vinagreta cítrica.", price: 155, emoji: "🥗", available: true },
  { id: "tarta", code: "", name: "Tarta de limón", categoryId: "postres", description: "Crema de limón y base crujiente.", price: 88, emoji: "🍰", available: false },
];

export const initialOrders: GuestOrder[] = [
  {
    id: "#1048",
    tableName: "Mesa 04",
    customer: "Sofía",
    createdAt: "hace 2 min",
    items: [
      { id: "1048-1", productId: "pasta", name: "Pasta al pomodoro", quantity: 1, unitPrice: 189, status: "cooking" },
      { id: "1048-2", productId: "limonada", name: "Limonada de la casa", quantity: 1, unitPrice: 68, status: "pending" },
    ],
  },
  {
    id: "#1047",
    tableName: "Mesa 04",
    customer: "Luis",
    createdAt: "hace 5 min",
    items: [
      { id: "1047-1", productId: "tostada", name: "Tostada de aguacate", quantity: 1, unitPrice: 145, status: "ready" },
      { id: "1047-2", productId: "limonada", name: "Limonada de la casa", quantity: 1, unitPrice: 68, status: "pending" },
    ],
  },
  {
    id: "#1046",
    tableName: "Mesa 11",
    customer: "Ana",
    createdAt: "hace 8 min",
    items: [
      { id: "1046-1", productId: "ensalada", name: "Ensalada de temporada", quantity: 1, unitPrice: 155, status: "ready" },
    ],
  },
];
