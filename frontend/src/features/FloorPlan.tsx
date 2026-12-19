import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Armchair, BellRing, Check, DoorOpen, Maximize2, Minus, Plus, ReceiptText, ScanLine, ShoppingBag, Table2, Trash2, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import { getSeatOrderStatus, type FloorOrderCount, type GuestOrder, type OrderTarget, type PaymentRequestRecord, type SeatOrderStatus, type WaiterCallInfo } from "./models";
import PaymentRequestInbox from "./PaymentRequestInbox";

type TableItem = { id: number; x: number; y: number; seats: number; chairAngles: number[]; shape: "round" | "square"; name: string; scale: number };
type LooseChair = { id: number; x: number; y: number; angle: number; pairId: string | null; qrEnabled: boolean };
type BarChair = { id: number; x: number; y: number; angle: number; qrEnabled: boolean };
type TableSessionInfo = { id: string; floorId: string; tableId: number; tableName: string; seatIndex: number | null; status: "open" | "closed"; approvalStatus: "pending" | "approved" | "rejected"; customerName: string; approvalReviewedAt?: string | null; openedAt: string; lastActivityAt?: string | null; isConnected?: boolean; closedAt: string | null };
type QrScan = { floorId: string; tableId: number; seatIndex: number | null; scannedAt: string };
type BlockedAccess = { floorId: string; tableId: number; seatIndex: number | null };
type FloorSignals = { scan: boolean; call: boolean; kitchen: boolean };
const locationKey = (floorId: string, tableId: number, seatIndex: number | null) => JSON.stringify([floorId, tableId, seatIndex]);
const signalDescription = (signals: FloorSignals) => [
  signals.scan && "Lectura reciente del QR",
  signals.call && "Llamada al mesero pendiente",
  signals.kitchen && "Cambio reciente de preparación",
].filter(Boolean).join(". ");

function FloorEventSignals({ signals }: { signals: FloorSignals }) {
  if (!signals.scan && !signals.call && !signals.kitchen) return null;
  return <span className="floor-event-signals" aria-hidden="true">
    {signals.scan && <span className="floor-event-signal scan" title="Lectura reciente del QR">QR</span>}
    {signals.call && <span className="floor-event-signal call" title="Llamada al mesero pendiente">!</span>}
    {signals.kitchen && <span className="floor-event-signal kitchen" title="Cambio reciente de preparación">C</span>}
  </span>;
}
type QrNetworkStatus = { enabled: boolean; address: string; security: "http" | "https"; message: string };
type FloorItem = {
  id: string;
  name: string;
  tables: TableItem[];
  bar: { name: string; x: number; y: number; width: number; height: number; chairs: BarChair[] } | null;
  entrance: { x: number; y: number; angle: number } | null;
  looseChairs: LooseChair[];
};
type Selection = number | "bar" | "entrance" | `bar-chair:${number}` | `loose:${number}`;
type DragItem = (
  | { kind: "table" | "chair" | "bar" | "barChair" | "entrance"; tableId?: number; chairId?: number; chairIndex?: number }
  | { kind: "looseChair"; chairId: number; pairId: string | null; pointerX: number; pointerY: number; origins: { id: number; x: number; y: number }[] }
) & { didMove?: boolean; startX?: number; startY?: number };

const isSessionConnected = (session: TableSessionInfo) => {
  if (session.status !== "open") return false;
  if (session.approvalStatus === "pending" || session.isConnected) return true;
  if (!session.lastActivityAt) return false;
  const lastActivity = Date.parse(session.lastActivityAt);
  const age = Date.now() - lastActivity;
  return Number.isFinite(lastActivity) && age >= -30_000 && age <= 45_000;
};

const createChairAngles = (count: number) => Array.from({ length: count }, (_, index) => (360 / count) * index);
const seatStatusLabels: Record<SeatOrderStatus, string> = {
  pending: "Pedido pendiente",
  cooking: "Preparando",
  ready: "Listo",
  idle: "Sin pedidos activos",
};
const seatCountStatusLabels = {
  ...seatStatusLabels,
  voided: "Pedido anulado",
  delivered: "Pedido entregado",
};
const makeTables = (items: Omit<TableItem, "chairAngles" | "scale">[]): TableItem[] =>
  items.map((table) => ({ ...table, scale: 1, chairAngles: createChairAngles(table.seats) }));
const initialFloors: FloorItem[] = [
  {
    id: "salon-principal",
    name: "Salón principal",
    tables: makeTables([
      { id: 1, x: 25, y: 29, seats: 4, shape: "round", name: "Mesa 01" },
      { id: 2, x: 53, y: 27, seats: 2, shape: "round", name: "Mesa 02" },
      { id: 3, x: 78, y: 29, seats: 4, shape: "square", name: "Mesa 03" },
      { id: 4, x: 26, y: 69, seats: 6, shape: "square", name: "Mesa 04" },
      { id: 5, x: 56, y: 69, seats: 4, shape: "round", name: "Mesa 05" },
      { id: 6, x: 81, y: 69, seats: 2, shape: "round", name: "Mesa 06" },
    ]),
    bar: {
      name: "Bar",
      x: 55,
      y: 50,
      width: 19,
      height: 15,
      chairs: [
        { id: 7, x: 46, y: 38, angle: 180, qrEnabled: true },
        { id: 8, x: 52, y: 38, angle: 180, qrEnabled: true },
        { id: 9, x: 58, y: 38, angle: 180, qrEnabled: true },
        { id: 10, x: 64, y: 38, angle: 180, qrEnabled: true },
      ],
    },
    entrance: { x: 86, y: 82, angle: 0 },
    looseChairs: [],
  },
  {
    id: "terraza",
    name: "Terraza",
    tables: makeTables([
      { id: 1, x: 28, y: 31, seats: 4, shape: "round", name: "Mesa 01" },
      { id: 2, x: 67, y: 31, seats: 4, shape: "square", name: "Mesa 02" },
      { id: 3, x: 48, y: 69, seats: 2, shape: "round", name: "Mesa 03" },
    ]),
    bar: null,
    entrance: { x: 86, y: 82, angle: 0 },
    looseChairs: [],
  },
];
const defaultSelection = (floor: FloorItem): Selection =>
  floor.tables[0]?.id ?? (floor.bar?.chairs[0] ? `bar-chair:${floor.bar.chairs[0].id}` : floor.looseChairs[0] ? `loose:${floor.looseChairs[0].id}` : "bar");

function FloorPlan({
  qrMode: initialQrMode = false,
  editable = true,
  csrfToken,
  orders,
  floorOrderCounts,
  canViewOrders,
  canManageOrders,
  canDeliver,
  canManageSessions,
  canViewPayments,
  canManagePayments,
  onOpenPayments,
  onPaymentReviewed,
  onCreateOrder,
  onApproveOrder,
  onVoidOrder,
  onReviewOrderItem,
  onChangeOrderItemStatus,
}: {
  qrMode?: boolean;
  editable?: boolean;
  csrfToken: string;
  orders: GuestOrder[];
  floorOrderCounts: FloorOrderCount[];
  canViewOrders: boolean;
  canManageOrders: boolean;
  canDeliver: boolean;
  canManageSessions: boolean;
  canViewPayments: boolean;
  canManagePayments: boolean;
  onOpenPayments: (target: OrderTarget) => void;
  onPaymentReviewed: () => Promise<void>;
  onCreateOrder: (target: OrderTarget) => void;
  onApproveOrder: (orderId: string) => Promise<void>;
  onVoidOrder: (orderId: string, reason: string) => Promise<void>;
  onReviewOrderItem: (orderId: string, itemId: string, action: "approve" | "reject", reason: string) => Promise<void>;
  onChangeOrderItemStatus: (orderId: string, itemId: string, status: "delivered") => Promise<void>;
}) {
  const [qrMode, setQrMode] = useState(initialQrMode);
  const { formatMoney } = useCurrency();
  const [floors, setFloors] = useState(initialFloors);
  const [activeFloorId, setActiveFloorId] = useState(initialFloors[0].id);
  const [selected, setSelected] = useState<Selection>(1);
  const [selectedSeatIndex, setSelectedSeatIndex] = useState<number | null>(null);
  const [floorDraft, setFloorDraft] = useState<string | null>(null);
  const [saveError, setSaveError] = useState("");
  const [layoutLoaded, setLayoutLoaded] = useState(false);
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const layoutRevision = useRef(0);
  const serverRevision = useRef(0);
  const latestFloors = useRef(floors);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveTimer = useRef<number | null>(null);
  const layoutDirtyRef = useRef(layoutDirty);
  const persistLayoutRef = useRef<(revision: number) => void>(() => undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLElement>(null);
  const draggingItem = useRef<DragItem | null>(null);
  const lastOrderActivation = useRef<{ key: string; at: number } | null>(null);
  const suppressClickUntil = useRef(0);
  const [canvasFullscreen, setCanvasFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [qrTitle, setQrTitle] = useState("");
  const [qrError, setQrError] = useState("");
  const [qrLoading, setQrLoading] = useState(false);
  const [qrNetwork, setQrNetwork] = useState<QrNetworkStatus | null>(null);
  const [qrNetworkError, setQrNetworkError] = useState("");
  const [qrNetworkRefresh, setQrNetworkRefresh] = useState(0);
  const [sessions, setSessions] = useState<TableSessionInfo[]>([]);
  const [recentScans, setRecentScans] = useState<QrScan[]>([]);
  const [blockedAccess, setBlockedAccess] = useState<BlockedAccess[]>([]);
  const [sessionError, setSessionError] = useState("");
  const [sessionUpdating, setSessionUpdating] = useState(false);
  const [waiterCalls, setWaiterCalls] = useState<WaiterCallInfo[]>([]);
  const [waiterCallError, setWaiterCallError] = useState("");
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequestRecord[]>([]);
  const [resolvingWaiterCallId, setResolvingWaiterCallId] = useState<number | null>(null);
  const [ordersModalOpen, setOrdersModalOpen] = useState(false);
  const [approvingOrderId, setApprovingOrderId] = useState<string | null>(null);
  const [deliveringItemId, setDeliveringItemId] = useState<string | null>(null);
  const [orderApprovalError, setOrderApprovalError] = useState("");
  const [reviewingAccessSessionId, setReviewingAccessSessionId] = useState<string | null>(null);
  const [accessReviewError, setAccessReviewError] = useState("");
  latestFloors.current = floors;
  layoutDirtyRef.current = layoutDirty;
  const activeFloor = floors.find((floor) => floor.id === activeFloorId) ?? floors[0];
  const tables = activeFloor.tables;
  const activeTable = typeof selected === "number" ? tables.find((table) => table.id === selected) : undefined;
  const activeBar = selected === "bar" ? activeFloor.bar : null;
  const selectedBarChairId = typeof selected === "string" && selected.startsWith("bar-chair:") ? Number(selected.slice(10)) : null;
  const selectedBarChair = selectedBarChairId === null ? null : activeFloor.bar?.chairs.find((chair) => chair.id === selectedBarChairId) ?? null;
  const selectedBarChairIndex = selectedBarChair ? activeFloor.bar?.chairs.findIndex((chair) => chair.id === selectedBarChair.id) ?? -1 : -1;
  const activeEntrance = selected === "entrance" ? activeFloor.entrance : null;
  const selectedLooseChairId = typeof selected === "string" && selected.startsWith("loose:") ? Number(selected.slice(6)) : null;
  const activeLooseChair = selectedLooseChairId === null ? null : activeFloor.looseChairs.find((chair) => chair.id === selectedLooseChairId) ?? null;
  const selectedLooseChairIndex = activeLooseChair ? activeFloor.looseChairs.findIndex((chair) => chair.id === activeLooseChair.id) : -1;
  const selectedTable = typeof selected === "number" ? tables.find((table) => table.id === selected) : undefined;
  const selectedTarget: OrderTarget | null = selectedTable ? {
    floorId: activeFloor.id,
    floorName: activeFloor.name,
    tableId: selectedTable.id,
    tableName: selectedTable.name,
    seatIndex: selectedSeatIndex,
  } : selectedBarChair && activeFloor.bar ? {
    floorId: activeFloor.id,
    floorName: activeFloor.name,
    tableId: selectedBarChair.id,
    tableName: `${activeFloor.bar.name} · Silla ${selectedBarChairIndex + 1}`,
  } : activeLooseChair ? {
    floorId: activeFloor.id,
    floorName: activeFloor.name,
    tableId: activeLooseChair.id,
    tableName: `Silla independiente ${selectedLooseChairIndex + 1}`,
  } : null;
  const selectedSession = selectedTarget
    ? sessions.find((session) => session.floorId === selectedTarget.floorId && session.tableId === selectedTarget.tableId && session.seatIndex === (selectedBarChair || activeLooseChair ? null : selectedSeatIndex))
    : undefined;
  const tableBlocked = selectedTarget && blockedAccess.some((item) =>
    item.floorId === selectedTarget.floorId && item.tableId === selectedTarget.tableId && item.seatIndex === null,
  );
  const selectedBlocked = selectedTarget && (tableBlocked || blockedAccess.some((item) =>
    item.floorId === selectedTarget.floorId && item.tableId === selectedTarget.tableId && item.seatIndex === selectedSeatIndex,
  ));
  const selectedOrderableId = selectedTable?.id ?? selectedBarChair?.id ?? activeLooseChair?.id;
  const selectedOrderSessions = selectedOrderableId === undefined
    ? []
    : sessions.filter((session) =>
      session.floorId === activeFloor.id
      && session.tableId === selectedOrderableId
      && (selectedSeatIndex === null || session.seatIndex === null || session.seatIndex === selectedSeatIndex),
    );
  const selectedOrderSessionIds = new Set(selectedOrderSessions.map((session) => session.id));
  const selectedAccessRequests = selectedOrderSessions.filter((session) =>
    session.status === "open" && session.approvalStatus === "pending",
  );
  const tableOrders = selectedOrderableId !== undefined ? orders.filter((order) =>
    order.tableId === selectedOrderableId && order.floorId === activeFloor.id
    && (!selectedOrderSessionIds.size || !order.sessionId || selectedOrderSessionIds.has(order.sessionId))
    && (selectedSeatIndex === null || order.seatIndex === selectedSeatIndex)
  ) : [];
  const selectedOrderItems = tableOrders.flatMap((order) => order.items);
  const activeFloorWaiterCalls = waiterCalls.filter((call) => call.floorId === activeFloor.id);
  const kitchenSignalLocations = new Set(orders.flatMap((order) =>
    order.floorId && order.tableId !== undefined && order.items.some((item) => item.recentPreparationChange)
      ? [locationKey(order.floorId, order.tableId, order.seatIndex ?? null)]
      : [],
  ));
  const signalsFor = (tableId: number, seatIndex: number | null): FloorSignals => ({
    scan: recentScans.some((scan) => scan.floorId === activeFloor.id && scan.tableId === tableId && scan.seatIndex === seatIndex),
    call: activeFloorWaiterCalls.some((call) => call.tableId === tableId && call.seatIndex === seatIndex),
    kitchen: kitchenSignalLocations.has(locationKey(activeFloor.id, tableId, seatIndex)),
  });
  const activeFloorPaymentRequests = paymentRequests.filter(
    (paymentRequest) => paymentRequest.floorId === activeFloor.id && paymentRequest.status === "pending",
  );
  const selectedWaiterCalls = selectedTable
    ? activeFloorWaiterCalls.filter((call) =>
      call.tableId === selectedTable.id
      && (selectedSeatIndex === null || call.seatIndex === selectedSeatIndex),
    )
    : selectedBarChair
      ? activeFloorWaiterCalls.filter((call) => call.tableId === selectedBarChair.id)
      : activeLooseChair
        ? activeFloorWaiterCalls.filter((call) => call.tableId === activeLooseChair.id)
      : [];
  const seatStatus = (tableId: number, seatIndex: number): SeatOrderStatus => {
    const tableSession = sessions.find((session) =>
      session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === null,
    );
    const seatSession = sessions.find((session) =>
      session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === seatIndex,
    );
    const currentSession = seatSession ?? tableSession;
    if (currentSession?.status === "closed") return "idle";
    const seatOrders = orders.filter((order) =>
      order.floorId === activeFloor.id
      && order.tableId === tableId
      && order.seatIndex === seatIndex
      && (currentSession
        ? order.sessionId === currentSession.id
        : !order.sessionId && (order.balanceDue ?? 0) > 0),
    );
    return getSeatOrderStatus(seatOrders);
  };
  const seatIsConnected = (tableId: number, seatIndex: number) => sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId
    && session.seatIndex === seatIndex && isSessionConnected(session),
  );
  const tableIsConnected = (tableId: number) => sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId && isSessionConnected(session),
  );
  const seatNeedsApproval = (tableId: number, seatIndex: number) => orders.some((order) =>
    order.floorId === activeFloor.id && order.tableId === tableId && order.seatIndex === seatIndex
    && !order.isApproved && !order.isVoided
    && order.items.some((item) => item.approvalStatus === "pending"),
  ) || sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === seatIndex
    && session.status === "open" && session.approvalStatus === "pending",
  );
  const tableNeedsApproval = (tableId: number) => orders.some((order) =>
    order.floorId === activeFloor.id && order.tableId === tableId && order.seatIndex === null
    && !order.isApproved && !order.isVoided
    && order.items.some((item) => item.approvalStatus === "pending"),
  ) || sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === null
    && session.status === "open" && session.approvalStatus === "pending",
  );
  const independentChairOrders = (tableId: number) => {
    const currentSession = sessions.find((session) =>
      session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === null,
    );
    if (currentSession?.status === "closed") return [];
    return orders.filter((order) =>
      order.floorId === activeFloor.id
      && order.tableId === tableId
      && order.seatIndex === null
      && (currentSession
        ? order.sessionId === currentSession.id
        : !order.sessionId && (order.balanceDue ?? 0) > 0),
    );
  };
  const independentChairStatus = (tableId: number) => getSeatOrderStatus(independentChairOrders(tableId));
  const independentChairConnected = (tableId: number) => sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId
    && session.seatIndex === null && isSessionConnected(session),
  );
  const independentChairNeedsApproval = (tableId: number) => orders.some((order) =>
    order.floorId === activeFloor.id && order.tableId === tableId && order.seatIndex === null
    && !order.isApproved && !order.isVoided
    && order.items.some((item) => item.approvalStatus === "pending"),
  ) || sessions.some((session) =>
    session.floorId === activeFloor.id && session.tableId === tableId && session.seatIndex === null
    && session.status === "open" && session.approvalStatus === "pending",
  );
  const selectOrderable = (tableId: number, seatIndex: number | null) => {
    setSelected(tableId);
    setSelectedSeatIndex(seatIndex);
    setOrderApprovalError("");
  };
  const selectBarChair = (chairId: number) => {
    setSelected(`bar-chair:${chairId}`);
    setSelectedSeatIndex(null);
    setOrderApprovalError("");
  };
  const selectLooseChair = (chairId: number) => {
    setSelected(`loose:${chairId}`);
    setSelectedSeatIndex(null);
    setOrderApprovalError("");
  };
  const activateOrderable = (key: string, tableId: number, seatIndex: number | null) => {
    selectOrderable(tableId, seatIndex);
    const now = Date.now();
    const previous = lastOrderActivation.current;
    if (previous?.key === key && now - previous.at <= 450) {
      lastOrderActivation.current = null;
      setOrdersModalOpen(true);
    } else {
      lastOrderActivation.current = { key, at: now };
    }
  };
  const openOrderableFromKeyboard = (tableId: number, seatIndex: number | null) => {
    selectOrderable(tableId, seatIndex);
    lastOrderActivation.current = null;
    setOrdersModalOpen(true);
  };
  const activateBarChair = (chairId: number) => {
    selectBarChair(chairId);
    const now = Date.now();
    const previous = lastOrderActivation.current;
    const key = `bar-chair:${chairId}`;
    if (previous?.key === key && now - previous.at <= 450) {
      lastOrderActivation.current = null;
      setOrdersModalOpen(true);
    } else {
      lastOrderActivation.current = { key, at: now };
    }
  };
  const activateLooseChair = (chairId: number) => {
    selectLooseChair(chairId);
    const now = Date.now();
    const previous = lastOrderActivation.current;
    const key = `loose-chair:${chairId}`;
    if (previous?.key === key && now - previous.at <= 450) {
      lastOrderActivation.current = null;
      setOrdersModalOpen(true);
    } else {
      lastOrderActivation.current = { key, at: now };
    }
  };
  const openIndependentChairFromKeyboard = (chairId: number) => {
    selectLooseChair(chairId);
    lastOrderActivation.current = null;
    setOrdersModalOpen(true);
  };
  const getOrderCounts = (tableId: number, seatIndex?: number | null): FloorOrderCount =>
    floorOrderCounts.filter((count) =>
      count.floorId === activeFloor.id
      && count.tableId === tableId
      && (seatIndex === undefined || count.seatIndex === seatIndex),
    ).reduce((total, count) => ({
      floorId: activeFloor.id,
      tableId,
      seatIndex: seatIndex ?? null,
      pending: total.pending + count.pending,
      voided: total.voided + count.voided,
      delivered: total.delivered + count.delivered,
    }), { floorId: activeFloor.id, tableId, seatIndex: seatIndex ?? null, pending: 0, voided: 0, delivered: 0 });
  const selectedOrderTotal = tableOrders.reduce((sum, order) => sum + (order.total ?? order.items.reduce((subtotal, item) => subtotal + item.quantity * item.unitPrice, 0)), 0);
  const selectedOrderDue = tableOrders.reduce((sum, order) => sum + (order.balanceDue ?? order.total ?? order.items.reduce((subtotal, item) => subtotal + item.quantity * item.unitPrice, 0)), 0);
  useEffect(() => {
    if (!ordersModalOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOrdersModalOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [ordersModalOpen]);
  const qrBlockedMessage = !editable
    ? "Tu usuario necesita permiso para administrar el plano y generar QR."
    : !selectedTarget
      ? "Selecciona una silla de mesa, del bar o independiente para generar su QR."
      : selectedTable && selectedSeatIndex === null
        ? "Selecciona una silla individual de la mesa para generar su QR."
      : selectedBarChair && !selectedBarChair.qrEnabled
        ? "Activa el QR de esta silla del bar en sus opciones."
      : activeLooseChair && !activeLooseChair.qrEnabled
        ? "Activa el QR de esta silla independiente en sus opciones."
        : saving
          ? "Espera a que termine de guardarse el plano."
          : layoutDirty
            ? "Guarda los cambios del plano antes de generar el QR."
            : qrNetworkError
              ? qrNetworkError
              : qrNetwork && !qrNetwork.enabled
                ? qrNetwork.message
                : !qrNetwork
                  ? "Comprobando la conexión Wi‑Fi…"
                  : "";

  const persistLayout = (revision: number) => {
    if (!layoutLoaded || !editable) return;
    setSaving(true);
    const pending = saveQueue.current.catch(() => undefined).then(async () => {
      const result = await dashboardRequest<{ floors: FloorItem[]; revision: number }>(
        "/api/floorplan/",
        "PATCH",
        csrfToken,
        { floors: latestFloors.current, revision: serverRevision.current },
      );
      serverRevision.current = result.revision;
    });
    saveQueue.current = pending;
    pending.then(() => {
      if (layoutRevision.current === revision) {
        setLayoutDirty(false);
        layoutDirtyRef.current = false;
        setSaveError("");
      }
    }).catch((error: unknown) => {
      console.error("No se pudo guardar la distribución del restaurante.", error);
      setSaveError(error instanceof Error ? error.message : "No se pudo guardar el plano.");
    }).finally(() => {
      if (layoutRevision.current === revision) setSaving(false);
    });
  };
  persistLayoutRef.current = persistLayout;

  useEffect(() => {
    const syncFullscreen = () => setCanvasFullscreen(document.fullscreenElement === canvasWrapRef.current);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  const toggleCanvasFullscreen = async () => {
    setFullscreenError("");
    try {
      if (document.fullscreenElement === canvasWrapRef.current) {
        await document.exitFullscreen();
      } else {
        await canvasWrapRef.current?.requestFullscreen();
      }
    } catch (error) {
      console.error("No se pudo ampliar el plano del salón.", error);
      setFullscreenError("Tu navegador no permitió ampliar el plano.");
    }
  };

  const rejectTableOrder = async (orderId: string, customer: string) => {
    if (!canManageOrders || approvingOrderId !== null) return;
    const reason = window.prompt(`Motivo para rechazar el pedido de ${customer} (máximo 240 caracteres):`);
    if (reason === null) return;
    if (!reason.trim()) {
      setOrderApprovalError("Escribe un motivo para rechazar el pedido.");
      return;
    }
    setApprovingOrderId(orderId);
    setOrderApprovalError("");
    try {
      await onVoidOrder(orderId, reason.trim());
    } catch (error) {
      setOrderApprovalError(error instanceof Error ? error.message : "No se pudo rechazar el pedido.");
    } finally {
      setApprovingOrderId(null);
    }
  };

  const reviewTableOrderItem = async (order: GuestOrder, item: GuestOrder["items"][number], action: "approve" | "reject") => {
    if (!canManageOrders || approvingOrderId !== null) return;
    let reason = "";
    if (action === "reject") {
      const enteredReason = window.prompt(`Motivo para rechazar ${item.name} (máximo 240 caracteres):`);
      if (enteredReason === null) return;
      reason = enteredReason.trim();
      if (!reason) {
        setOrderApprovalError("Escribe un motivo para rechazar este producto.");
        return;
      }
    }
    setApprovingOrderId(order.id);
    setOrderApprovalError("");
    try {
      await onReviewOrderItem(order.id, item.id, action, reason);
    } catch (error) {
      setOrderApprovalError(error instanceof Error ? error.message : "No se pudo actualizar este producto.");
    } finally {
      setApprovingOrderId(null);
    }
  };

  const deliverTableOrderItem = async (orderId: string, itemId: string) => {
    if (!canDeliver || deliveringItemId !== null) return;
    setDeliveringItemId(itemId);
    setOrderApprovalError("");
    try {
      await onChangeOrderItemStatus(orderId, itemId, "delivered");
    } catch (error) {
      setOrderApprovalError(error instanceof Error ? error.message : "No se pudo registrar la entrega.");
    } finally {
      setDeliveringItemId(null);
    }
  };

  const finishCanvasPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = draggingItem.current;
    draggingItem.current = null;
    if (drag?.didMove) {
      lastOrderActivation.current = null;
      suppressClickUntil.current = Date.now() + 250;
      return;
    }
    if (drag?.kind === "table" && drag.tableId !== undefined) {
      activateOrderable(`table:${drag.tableId}`, drag.tableId, null);
      return;
    }
    if (drag?.kind === "chair" && drag.tableId !== undefined && drag.chairIndex !== undefined) {
      activateOrderable(`seat:${drag.tableId}:${drag.chairIndex}`, drag.tableId, drag.chairIndex);
      return;
    }
    if (drag?.kind === "barChair" && drag.chairId !== undefined) {
      activateBarChair(drag.chairId);
      return;
    }
    if (drag?.kind === "looseChair") {
      activateLooseChair(drag.chairId);
      return;
    }
    if (Date.now() < suppressClickUntil.current) return;
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-orderable-key]")
      : null;
    const key = target?.dataset.orderableKey;
    if (!key) return;
    if (key.startsWith("seat:")) {
      const [, tableValue, seatValue] = key.split(":");
      const tableId = Number(tableValue);
      const seatIndex = Number(seatValue);
      if (Number.isInteger(tableId) && Number.isInteger(seatIndex)) activateOrderable(key, tableId, seatIndex);
    } else if (key.startsWith("table:")) {
      const tableId = Number(key.slice(6));
      if (Number.isInteger(tableId)) activateOrderable(key, tableId, null);
    } else if (key.startsWith("bar-chair:")) {
      const chairId = Number(key.slice(10));
      if (Number.isInteger(chairId)) activateBarChair(chairId);
    } else if (key.startsWith("loose-chair:")) {
      const chairId = Number(key.slice(12));
      if (Number.isInteger(chairId)) activateLooseChair(chairId);
    }
  };

  useEffect(() => {
    let active = true;
    dashboardRequest<{ floors: FloorItem[]; revision: number }>("/api/floorplan/", "GET", csrfToken)
      .then((result) => {
        if (!active || result.floors.length === 0) return;
        const loadedFloors = result.floors.map((floor) => ({
          ...floor,
          entrance: floor.entrance ?? null,
          bar: floor.bar ? { ...floor.bar, chairs: floor.bar.chairs ?? [] } : null,
          tables: floor.tables.map((table) => ({ ...table, scale: table.scale ?? 1 })),
        })).map((floor) => {
          const usedIds = new Set([
            ...floor.tables.map((table) => table.id),
            ...(floor.bar?.chairs.map((chair) => chair.id) ?? []),
          ]);
          let nextId = Math.max(0, ...usedIds);
          const looseChairs = (floor.looseChairs ?? []).map((chair) => {
            let id = chair.id;
            if (usedIds.has(id)) {
              do { nextId += 1; } while (usedIds.has(nextId));
              id = nextId;
            }
            usedIds.add(id);
            return { ...chair, id, qrEnabled: chair.qrEnabled ?? true };
          });
          return { ...floor, looseChairs };
        });
        setFloors(loadedFloors);
        setActiveFloorId(loadedFloors[0].id);
        setSelected(defaultSelection(loadedFloors[0]));
        serverRevision.current = result.revision;
      })
      .catch((error: unknown) => {
        console.error("No se pudo cargar la distribución del restaurante.", error);
        if (active) setSaveError(error instanceof Error ? error.message : "No se pudo cargar el plano.");
      })
      .finally(() => {
        if (active) setLayoutLoaded(true);
      });
    return () => { active = false; };
  }, [csrfToken]);

  useEffect(() => {
    let active = true;
    const loadSessions = async () => {
      try {
        const query = new URLSearchParams({ floorId: activeFloorId });
        const result = await dashboardRequest<{ sessions: TableSessionInfo[]; recentScans: QrScan[]; blockedAccess: BlockedAccess[] }>(`/api/orders/sessions/?${query}`, "GET", csrfToken);
        if (!Array.isArray(result.sessions) || !Array.isArray(result.recentScans) || !Array.isArray(result.blockedAccess)) {
          throw new Error("No se pudieron cargar las sesiones: el servidor no coincide con esta versión. Actualiza y reinicia Mesa.");
        }
        if (active) {
          setSessions((current) => [
            ...current.filter((session) => session.floorId !== activeFloorId),
            ...result.sessions,
          ]);
          setRecentScans(result.recentScans);
          setBlockedAccess((current) => [...current.filter((item) => item.floorId !== activeFloorId), ...result.blockedAccess]);
          setSessionError("");
        }
      } catch (error) {
        if (active) setSessionError(error instanceof Error ? error.message : "No se pudieron consultar las sesiones de las mesas.");
      }
    };
    void loadSessions();
    const timer = window.setInterval(() => void loadSessions(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeFloorId, csrfToken]);

  useEffect(() => {
    let active = true;
    const loadWaiterCalls = async () => {
      try {
        const query = new URLSearchParams({ floorId: activeFloorId });
        const result = await dashboardRequest<{ waiterCalls: WaiterCallInfo[] }>(
          `/api/orders/waiter-calls/?${query}`,
          "GET",
          csrfToken,
        );
        if (active) {
          setWaiterCalls((current) => [
            ...current.filter((call) => call.floorId !== activeFloorId),
            ...result.waiterCalls,
          ]);
          setWaiterCallError("");
        }
      } catch (error) {
        if (active) setWaiterCallError(error instanceof Error ? error.message : "No se pudieron cargar las llamadas al mesero.");
      }
    };
    void loadWaiterCalls();
    const timer = window.setInterval(() => void loadWaiterCalls(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeFloorId, csrfToken]);

  useEffect(() => {
    if (!qrMode) return;
    let active = true;
    dashboardRequest<QrNetworkStatus>("/api/orders/qr/status/", "GET", csrfToken)
      .then((result) => {
        if (active) {
          setQrNetwork(result);
          setQrNetworkError("");
        }
      })
      .catch((error: unknown) => {
        if (active) setQrNetworkError(error instanceof Error ? error.message : "No se pudo consultar la conexión de red.");
      });
    return () => { active = false; };
  }, [csrfToken, qrMode, qrNetworkRefresh]);

  useEffect(() => () => {
    const timer = saveTimer.current;
    if (timer !== null && layoutDirtyRef.current) {
      window.clearTimeout(timer);
      saveTimer.current = null;
      persistLayoutRef.current(layoutRevision.current);
    }
  }, []);

  useEffect(() => {
    if (!layoutLoaded || !editable || !layoutDirty) return;
    const revision = layoutRevision.current;
    const timer = window.setTimeout(() => {
      if (saveTimer.current === timer) saveTimer.current = null;
      persistLayoutRef.current(revision);
    }, 350);
    saveTimer.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (saveTimer.current === timer) saveTimer.current = null;
    };
  }, [csrfToken, editable, floors, layoutDirty, layoutLoaded]);

  const markLayoutDirty = () => {
    layoutRevision.current += 1;
    layoutDirtyRef.current = true;
    setLayoutDirty(true);
    setSaveError("");
  };

  const saveLayoutNow = () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    persistLayoutRef.current(layoutRevision.current);
  };

  const selectWaiterCall = (waiterCall: WaiterCallInfo) => {
    const floor = floors.find((item) => item.id === waiterCall.floorId);
    const table = floor?.tables.find((item) => item.id === waiterCall.tableId);
    if (table) {
      setSelected(table.id);
      setSelectedSeatIndex(waiterCall.seatIndex);
      return;
    }
    if (floor?.bar?.chairs.some((chair) => chair.id === waiterCall.tableId)) {
      setSelected(`bar-chair:${waiterCall.tableId}`);
      setSelectedSeatIndex(null);
      return;
    }
    if (floor?.looseChairs.some((chair) => chair.id === waiterCall.tableId)) {
      setSelected(`loose:${waiterCall.tableId}`);
      setSelectedSeatIndex(null);
    }
  };

  const attendWaiterCall = async (callId: number) => {
    if (!canManageOrders || resolvingWaiterCallId !== null) return;
    setResolvingWaiterCallId(callId);
    setWaiterCallError("");
    try {
      await dashboardRequest<{ waiterCall: WaiterCallInfo }>(
        `/api/orders/waiter-calls/${callId}/attend/`,
        "POST",
        csrfToken,
        {},
      );
      setWaiterCalls((current) => current.filter((call) => call.id !== callId));
    } catch (error) {
      setWaiterCallError(error instanceof Error ? error.message : "No se pudo marcar la llamada como atendida.");
    } finally {
      setResolvingWaiterCallId(null);
    }
  };

  const approveTableOrder = async (orderId: string) => {
    if (!canManageOrders || approvingOrderId !== null) return;
    setApprovingOrderId(orderId);
    setOrderApprovalError("");
    try {
      await onApproveOrder(orderId);
    } catch (error) {
      setOrderApprovalError(error instanceof Error ? error.message : "No se pudo aprobar el pedido.");
    } finally {
      setApprovingOrderId(null);
    }
  };

  const createQrCode = async () => {
    if (!selectedTarget || !editable || (selectedBarChair && !selectedBarChair.qrEnabled) || (activeLooseChair && !activeLooseChair.qrEnabled) || qrLoading) return;
    setQrLoading(true);
    setQrError("");
    try {
      const result = await dashboardRequest<{ url: string; tableName: string }>(
        "/api/orders/qr/",
        "POST",
        csrfToken,
        { floorId: selectedTarget.floorId, tableId: selectedTarget.tableId, seatIndex: selectedTable ? selectedSeatIndex : null },
      );
      setQrUrl(result.url);
      setQrTitle(result.tableName);
    } catch (error) {
      setQrError(error instanceof Error ? error.message : "No se pudo generar el código QR.");
    } finally {
      setQrLoading(false);
    }
  };

  const updateSession = async (action: "open" | "close") => {
    if (!selectedTarget || !canManageSessions || sessionUpdating) return;
    if (action === "close") {
      const confirmation = selectedOrderDue > 0
        ? `La cuenta todavía tiene ${formatMoney(selectedOrderDue)} pendientes. ¿Cerrar la sesión de todos modos?`
        : "¿Cerrar esta sesión? La mesa o silla seleccionada no aceptará nuevas solicitudes hasta que la habilites.";
      if (!window.confirm(confirmation)) return;
    }
    setSessionUpdating(true);
    setSessionError("");
    try {
      const result = await dashboardRequest<{ session: TableSessionInfo }>(
        "/api/orders/sessions/",
        "POST",
        csrfToken,
        { floorId: selectedTarget.floorId, tableId: selectedTarget.tableId, seatIndex: selectedSeatIndex, action },
      );
      setSessions((current) => [
        ...current.filter((session) => !(session.floorId === result.session.floorId && session.tableId === result.session.tableId && session.seatIndex === result.session.seatIndex)),
        result.session,
      ]);
      setBlockedAccess((current) => {
        const remaining = current.filter((item) => !(item.floorId === selectedTarget.floorId && item.tableId === selectedTarget.tableId && item.seatIndex === selectedSeatIndex));
        return action === "close" ? [...remaining, { floorId: selectedTarget.floorId, tableId: selectedTarget.tableId, seatIndex: selectedSeatIndex }] : remaining;
      });
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : "No se pudo actualizar la sesión.");
    } finally {
      setSessionUpdating(false);
    }
  };

  const reviewAccessRequest = async (session: TableSessionInfo, action: "approve_access" | "reject_access") => {
    if (!canManageSessions || reviewingAccessSessionId) return;
    setReviewingAccessSessionId(session.id);
    setAccessReviewError("");
    try {
      const result = await dashboardRequest<{ session: TableSessionInfo }>(
        "/api/orders/sessions/",
        "POST",
        csrfToken,
        { action, sessionId: session.id },
      );
      setSessions((current) => current.map((item) => item.id === result.session.id ? result.session : item));
    } catch (error) {
      setAccessReviewError(error instanceof Error ? error.message : "No se pudo revisar la solicitud de acceso.");
    } finally {
      setReviewingAccessSessionId(null);
    }
  };

  const updateActiveFloor = (update: (floor: FloorItem) => FloorItem) => {
    markLayoutDirty();
    setFloors((current) => current.map((floor) => floor.id === activeFloor.id ? update(floor) : floor));
  };

  const startMovingTable = (id: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    draggingItem.current = { kind: "table", tableId: id, startX: event.clientX, startY: event.clientY };
    setSelected(id);
    setSelectedSeatIndex(null);
    canvas.setPointerCapture(event.pointerId);
  };

  const startMovingChair = (tableId: number, chairIndex: number, event: ReactPointerEvent<HTMLElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    draggingItem.current = { kind: "chair", tableId, chairIndex, startX: event.clientX, startY: event.clientY };
    setSelected(tableId);
    setSelectedSeatIndex(chairIndex);
    canvas.setPointerCapture(event.pointerId);
  };

  const startMovingBar = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !activeFloor.bar) return;
    event.preventDefault();
    draggingItem.current = { kind: "bar" };
    setSelected("bar");
    setSelectedSeatIndex(null);
    canvas.setPointerCapture(event.pointerId);
  };

  const startMovingBarChair = (chair: BarChair, event: ReactPointerEvent<HTMLButtonElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    draggingItem.current = { kind: "barChair", chairId: chair.id };
    setSelected(`bar-chair:${chair.id}`);
    setSelectedSeatIndex(null);
    canvas.setPointerCapture(event.pointerId);
  };

  const startMovingEntrance = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !activeFloor.entrance) return;
    event.preventDefault();
    draggingItem.current = { kind: "entrance" };
    setSelected("entrance");
    setSelectedSeatIndex(null);
    canvas.setPointerCapture(event.pointerId);
  };

  const startMovingLooseChair = (chair: LooseChair, event: ReactPointerEvent<HTMLButtonElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = canvas.getBoundingClientRect();
    const origins = activeFloor.looseChairs
      .filter((item) => chair.pairId ? item.pairId === chair.pairId : item.id === chair.id)
      .map((item) => ({ id: item.id, x: item.x, y: item.y }));
    draggingItem.current = {
      kind: "looseChair",
      chairId: chair.id,
      pairId: chair.pairId,
      pointerX: ((event.clientX - rect.left) / rect.width) * 100,
      pointerY: ((event.clientY - rect.top) / rect.height) * 100,
      origins,
      startX: event.clientX,
      startY: event.clientY,
    };
    setSelected(`loose:${chair.id}`);
    setSelectedSeatIndex(null);
    canvas.setPointerCapture(event.pointerId);
  };

  const moveSelectedItem = (event: ReactPointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    const drag = draggingItem.current;
    if (!canvas || !drag) return;
    if ((drag.kind === "table" || drag.kind === "chair") && drag.startX !== undefined && drag.startY !== undefined && !drag.didMove) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 8) return;
      draggingItem.current = { ...drag, didMove: true };
    }
    if (drag.kind === "looseChair" && drag.startX !== undefined && drag.startY !== undefined && !drag.didMove) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 8) return;
      draggingItem.current = { ...drag, didMove: true };
    }
    const rect = canvas.getBoundingClientRect();
    if (drag.kind === "looseChair") {
      const pointerX = ((event.clientX - rect.left) / rect.width) * 100;
      const pointerY = ((event.clientY - rect.top) / rect.height) * 100;
      const deltaX = pointerX - drag.pointerX;
      const deltaY = pointerY - drag.pointerY;
      const origins = new Map(drag.origins.map((origin) => [origin.id, origin]));
      updateActiveFloor((floor) => ({
        ...floor,
        looseChairs: floor.looseChairs.map((chair) => {
          const origin = origins.get(chair.id);
          if (!origin) return chair;
          return {
            ...chair,
            x: Math.min(98, Math.max(2, origin.x + deltaX)),
            y: Math.min(94, Math.max(6, origin.y + deltaY)),
          };
        }),
      }));
      return;
    }
    if (drag.kind === "chair" && drag.tableId !== undefined && drag.chairIndex !== undefined) {
      const table = tables.find((item) => item.id === drag.tableId);
      if (!table) return;
      const centerX = rect.left + (table.x / 100) * rect.width;
      const centerY = rect.top + (table.y / 100) * rect.height;
      const angle = ((Math.atan2(event.clientY - centerY, event.clientX - centerX) * 180) / Math.PI + 90 + 360) % 360;
      updateActiveFloor((floor) => ({
        ...floor,
        tables: floor.tables.map((item) => item.id === drag.tableId
          ? { ...item, chairAngles: item.chairAngles.map((value, index) => index === drag.chairIndex ? angle : value) }
          : item),
      }));
      return;
    }
    if (drag.kind === "barChair" && drag.chairId !== undefined) {
      const x = Math.min(98, Math.max(2, ((event.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(94, Math.max(6, ((event.clientY - rect.top) / rect.height) * 100));
      updateActiveFloor((floor) => floor.bar ? {
        ...floor,
        bar: { ...floor.bar, chairs: floor.bar.chairs.map((chair) => chair.id === drag.chairId ? { ...chair, x, y } : chair) },
      } : floor);
      return;
    }
    if (drag.kind === "bar" && activeFloor.bar) {
      const x = Math.min(100 - activeFloor.bar.width / 2, Math.max(activeFloor.bar.width / 2, ((event.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(100 - activeFloor.bar.height / 2, Math.max(activeFloor.bar.height / 2, ((event.clientY - rect.top) / rect.height) * 100));
      const deltaX = x - activeFloor.bar.x;
      const deltaY = y - activeFloor.bar.y;
      updateActiveFloor((floor) => floor.bar ? {
        ...floor,
        bar: {
          ...floor.bar,
          x,
          y,
          chairs: floor.bar.chairs.map((chair) => ({
            ...chair,
            x: Math.min(98, Math.max(2, chair.x + deltaX)),
            y: Math.min(94, Math.max(6, chair.y + deltaY)),
          })),
        },
      } : floor);
      return;
    }
    if (drag.kind === "entrance" && activeFloor.entrance) {
      const x = Math.min(97, Math.max(3, ((event.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(94, Math.max(6, ((event.clientY - rect.top) / rect.height) * 100));
      updateActiveFloor((floor) => floor.entrance ? { ...floor, entrance: { ...floor.entrance, x, y } } : floor);
      return;
    }
    if (drag.kind === "table" && drag.tableId !== undefined) {
      const x = Math.min(93, Math.max(7, ((event.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(86, Math.max(14, ((event.clientY - rect.top) / rect.height) * 100));
      updateActiveFloor((floor) => ({
        ...floor,
        tables: floor.tables.map((table) => table.id === drag.tableId ? { ...table, x, y } : table),
      }));
    }
  };

  const updateSeats = (amount: number) => updateActiveFloor((floor) => ({
    ...floor,
    tables: floor.tables.map((table) => {
      if (table.id !== selected) return table;
      const seats = Math.min(10, Math.max(1, table.seats + amount));
      const chairAngles = table.chairAngles.slice(0, seats);
      while (chairAngles.length < seats) chairAngles.push((360 / seats) * chairAngles.length);
      return { ...table, seats, chairAngles };
    }),
  }));

  const addTable = () => {
    const id = Math.max(0, ...tables.map((table) => table.id), ...(activeFloor.bar?.chairs.map((chair) => chair.id) ?? []), ...activeFloor.looseChairs.map((chair) => chair.id)) + 1;
    const candidates = [[50, 78], [16, 50], [84, 50], [50, 18], [18, 78], [82, 78], [18, 18], [82, 18]];
    const [x, y] = candidates.find(([candidateX, candidateY]) =>
      tables.every((table) => Math.abs(table.x - candidateX) > 16 || Math.abs(table.y - candidateY) > 16)
      && activeFloor.looseChairs.every((chair) => Math.hypot(chair.x - candidateX, chair.y - candidateY) > 14)
      && (!activeFloor.bar || Math.abs(candidateX - activeFloor.bar.x) > activeFloor.bar.width / 2 + 12 || Math.abs(candidateY - activeFloor.bar.y) > activeFloor.bar.height / 2 + 12)
    ) ?? [50, 50];
    const table = { id, x, y, seats: 4, chairAngles: createChairAngles(4), shape: "round" as const, name: `Mesa ${String(id).padStart(2, "0")}`, scale: 1 };
    updateActiveFloor((floor) => ({ ...floor, tables: [...floor.tables, table] }));
    setSelected(id);
  };

  const findLooseChairSpot = () => {
    const candidates = [[14, 50], [36, 50], [76, 50], [90, 50], [14, 18], [36, 18], [76, 18], [90, 18], [14, 82], [36, 82], [76, 82], [90, 82]];
    return candidates.find(([x, y]) =>
      tables.every((table) => Math.abs(table.x - x) > 16 || Math.abs(table.y - y) > 16)
      && activeFloor.looseChairs.every((chair) => Math.hypot(chair.x - x, chair.y - y) > 10)
      && (!activeFloor.bar || Math.abs(x - activeFloor.bar.x) > activeFloor.bar.width / 2 + 5 || Math.abs(y - activeFloor.bar.y) > activeFloor.bar.height / 2 + 5)
    ) ?? [8, 50];
  };

  const addLooseChair = (pair = false) => {
    const nextId = Math.max(
      0,
      ...tables.map((table) => table.id),
      ...(activeFloor.bar?.chairs.map((chair) => chair.id) ?? []),
      ...activeFloor.looseChairs.map((chair) => chair.id),
    ) + 1;
    const [x, y] = findLooseChairSpot();
    const pairId = pair ? `pair-${Date.now()}-${nextId}` : null;
    const chairs: LooseChair[] = pair
      ? [
          { id: nextId, x: Math.max(2, x - 3.5), y, angle: 0, pairId, qrEnabled: true },
          { id: nextId + 1, x: Math.min(98, x + 3.5), y, angle: 0, pairId, qrEnabled: true },
        ]
      : [{ id: nextId, x, y, angle: 0, pairId: null, qrEnabled: true }];
    updateActiveFloor((floor) => ({ ...floor, looseChairs: [...floor.looseChairs, ...chairs] }));
    setSelected(`loose:${nextId}`);
    setSelectedSeatIndex(null);
  };

  const updateSelectedLooseChair = (update: (chair: LooseChair) => LooseChair) => {
    if (!activeLooseChair) return;
    const selectedPairId = activeLooseChair.pairId;
    updateActiveFloor((floor) => ({
      ...floor,
      looseChairs: floor.looseChairs.map((chair) =>
        chair.id === activeLooseChair.id || (selectedPairId !== null && chair.pairId === selectedPairId)
          ? update(chair)
          : chair
      ),
    }));
  };

  const updateSelectedLooseChairQr = (qrEnabled: boolean) => {
    if (!activeLooseChair) return;
    updateActiveFloor((floor) => ({
      ...floor,
      looseChairs: floor.looseChairs.map((chair) =>
        chair.id === activeLooseChair.id ? { ...chair, qrEnabled } : chair,
      ),
    }));
  };

  const removeSelectedLooseChair = () => {
    if (!activeLooseChair) return;
    const pairId = activeLooseChair.pairId;
    const remainingChairs = activeFloor.looseChairs.filter((chair) => pairId ? chair.pairId !== pairId : chair.id !== activeLooseChair.id);
    updateActiveFloor((floor) => ({
      ...floor,
      looseChairs: remainingChairs,
    }));
    setSelected(defaultSelection({ ...activeFloor, looseChairs: remainingChairs }));
  };

  const removeTable = () => {
    if (typeof selected !== "number" || tables.length <= 1) return;
    const remaining = tables.filter((table) => table.id !== selected);
    updateActiveFloor((floor) => ({ ...floor, tables: remaining }));
    setSelected(defaultSelection({ ...activeFloor, tables: remaining }));
  };

  const addFloor = () => {
    const name = floorDraft?.trim();
    if (!name) return;
    const floor: FloorItem = { id: `floor-${Date.now()}`, name, tables: [], bar: null, entrance: null, looseChairs: [] };
    markLayoutDirty();
    setFloors((current) => [...current, floor]);
    setActiveFloorId(floor.id);
    setSelected(defaultSelection(floor));
    setFloorDraft(null);
  };

  const removeFloor = () => {
    if (floors.length <= 1 || !window.confirm(`¿Eliminar el piso "${activeFloor.name}" y su distribución?`)) return;
    const remaining = floors.filter((floor) => floor.id !== activeFloor.id);
    markLayoutDirty();
    setFloors(remaining);
    setActiveFloorId(remaining[0].id);
    setSelected(defaultSelection(remaining[0]));
  };

  const changeFloor = (floor: FloorItem) => {
    setActiveFloorId(floor.id);
    setSelected(defaultSelection(floor));
    setSelectedSeatIndex(null);
  };

  const addBar = () => {
    const firstId = Math.max(
      0,
      ...tables.map((table) => table.id),
      ...activeFloor.looseChairs.map((chair) => chair.id),
    ) + 1;
    const chairs: BarChair[] = [46, 52, 58, 64].map((x, index) => ({
      id: firstId + index,
      x,
      y: 38,
      angle: 180,
      qrEnabled: true,
    }));
    updateActiveFloor((floor) => ({ ...floor, bar: { name: "Bar", x: 55, y: 50, width: 19, height: 15, chairs } }));
    setSelected("bar");
  };

  const addBarChair = () => {
    if (!activeFloor.bar || activeFloor.bar.chairs.length >= 30) return;
    const id = Math.max(0, ...tables.map((table) => table.id), ...activeFloor.bar.chairs.map((chair) => chair.id), ...activeFloor.looseChairs.map((chair) => chair.id)) + 1;
    const count = activeFloor.bar.chairs.length;
    const x = activeFloor.bar.x - activeFloor.bar.width / 2 + (activeFloor.bar.width * (count + 1)) / (Math.min(30, count + 2));
    const belowY = activeFloor.bar.y + activeFloor.bar.height / 2 + 5;
    const y = belowY <= 94 ? belowY : Math.max(6, activeFloor.bar.y - activeFloor.bar.height / 2 - 5);
    const chair: BarChair = { id, x: Math.min(98, Math.max(2, x)), y, angle: belowY <= 94 ? 0 : 180, qrEnabled: true };
    updateActiveFloor((floor) => floor.bar ? { ...floor, bar: { ...floor.bar, chairs: [...floor.bar.chairs, chair] } } : floor);
    setSelected(`bar-chair:${id}`);
    setSelectedSeatIndex(null);
  };

  const updateSelectedBarChair = (update: (chair: BarChair) => BarChair) => {
    if (!selectedBarChair) return;
    updateActiveFloor((floor) => floor.bar ? {
      ...floor,
      bar: { ...floor.bar, chairs: floor.bar.chairs.map((chair) => chair.id === selectedBarChair.id ? update(chair) : chair) },
    } : floor);
  };

  const removeSelectedBarChair = () => {
    if (!selectedBarChair || !activeFloor.bar) return;
    const chairs = activeFloor.bar.chairs.filter((chair) => chair.id !== selectedBarChair.id);
    updateActiveFloor((floor) => floor.bar ? { ...floor, bar: { ...floor.bar, chairs } } : floor);
    setSelected(defaultSelection({ ...activeFloor, bar: { ...activeFloor.bar, chairs } }));
    setSelectedSeatIndex(null);
  };

  const addEntrance = () => {
    updateActiveFloor((floor) => ({ ...floor, entrance: { x: 86, y: 82, angle: 0 } }));
    setSelected("entrance");
    setSelectedSeatIndex(null);
  };

  const removeEntrance = () => {
    updateActiveFloor((floor) => ({ ...floor, entrance: null }));
    setSelected(defaultSelection({ ...activeFloor, entrance: null }));
  };

  const updateTable = (update: (table: TableItem) => TableItem) => updateActiveFloor((floor) => ({
    ...floor,
    tables: floor.tables.map((table) => table.id === selected ? update(table) : table),
  }));

  const totalSeats = tables.reduce((sum, table) => sum + table.seats, 0) + activeFloor.looseChairs.length + (activeFloor.bar?.chairs.length ?? 0);

  if (!layoutLoaded) return <div className="page-content"><p className="settings-loading">Cargando distribución del restaurante…</p></div>;

  return (
    <div className="page-content floor-plan-page">
      <div className="page-heading">
        <div><div className="eyebrow">DISEÑO DEL RESTAURANTE</div><h1>Plano del salón</h1><p>{qrMode ? "Configura qué mesa abrirá cada menú digital." : "Agrega pisos y acomoda las mesas, las sillas y el bar."}</p></div>
        <div className="heading-actions"><button type="button" className={`button ${qrMode ? "button-dark" : "button-light"}`} aria-pressed={qrMode} onClick={() => setQrMode((current) => !current)}><ScanLine size={15} /> {qrMode ? "Cerrar configuración QR" : "Configurar QR"}</button><span className="save-status"><i /> {saveError || (saving ? "Guardando…" : layoutDirty ? "Cambios pendientes…" : "Distribución guardada")}</span>{editable && <button className="button button-dark" onClick={saveLayoutNow} disabled={!layoutDirty || saving}>Guardar cambios</button>}</div>
      </div>

      {qrMode && <section className={`qr-network-status ${qrNetwork?.enabled ? "ready" : "offline"}`} role="status">
        <strong>{qrNetwork?.enabled ? "Acceso QR listo" : "Acceso QR no disponible"}</strong>
        <span>{qrNetwork?.enabled
          ? `Dirección del restaurante: ${qrNetwork.address}. Los teléfonos deben estar conectados a la misma Wi‑Fi.`
          : qrNetwork?.message || qrNetworkError || "Comprobando la conexión de red…"}</span>
        {qrNetwork?.enabled && qrNetwork.security === "https" && <small>Para evitar el aviso de conexión no segura, instala y confía en la autoridad certificadora local de Mesa en cada dispositivo. Consulta las instrucciones en Datos del negocio · Seguridad de red; no ignores la advertencia.</small>}
        {qrNetwork?.enabled && qrNetwork.security === "http" && <small>Esta dirección no permite escanear con la cámara del teléfono. Usa la versión de Mesa con HTTPS y una Wi‑Fi privada con contraseña.</small>}
        <button type="button" className="button button-light button-small" onClick={() => { setQrNetwork(null); setQrNetworkError(""); setQrNetworkRefresh((current) => current + 1); }}>Revisar conexión</button>
      </section>}

      <div className="floor-toolbar">
        <div className="floor-tabs" aria-label="Pisos del restaurante">
          {floors.map((floor) => <button key={floor.id} className={`floor-tab ${floor.id === activeFloor.id ? "selected" : ""}`} onClick={() => changeFloor(floor)}>{floor.name}<span className="tab-count">{floor.tables.length}</span></button>)}
          {editable && floorDraft === null ? <button className="floor-add-area" aria-label="Agregar piso" title="Agregar piso" onClick={() => setFloorDraft("")}><Plus size={14} /></button> : editable && (
            <form className="floor-add-form" onSubmit={(event) => { event.preventDefault(); addFloor(); }}>
              <input aria-label="Nombre del piso nuevo" autoFocus value={floorDraft ?? ""} onChange={(event) => setFloorDraft(event.target.value)} placeholder="Nombre del piso" />
              <button type="submit" aria-label="Crear piso" disabled={!floorDraft?.trim()}><Check size={14} /></button>
              <button type="button" aria-label="Cancelar" onClick={() => setFloorDraft(null)}><X size={14} /></button>
            </form>
          )}
        </div>
        <div className="floor-toolbar-right">
          {editable && <button className="button button-light button-small" onClick={() => addLooseChair()}><Armchair size={14} /> Silla libre</button>}
          {editable && <button className="button button-light button-small" onClick={() => addLooseChair(true)}><Armchair size={14} /> Pareja de sillas</button>}
          {editable && <button className="button button-dark button-small" onClick={addTable}><Plus size={14} /> Agregar mesa</button>}
          {editable && !activeFloor.bar && <button className="button button-light button-small" onClick={addBar}><Plus size={14} /> Agregar bar</button>}
          {editable && !activeFloor.entrance && <button className="button button-light button-small" onClick={addEntrance}><DoorOpen size={14} /> Agregar entrada</button>}
          {qrMode && <button className="button button-light button-small" onClick={() => void createQrCode()} disabled={!editable || !selectedTarget || Boolean(selectedTable && selectedSeatIndex === null) || Boolean(selectedBarChair && !selectedBarChair.qrEnabled) || Boolean(activeLooseChair && !activeLooseChair.qrEnabled) || qrLoading || saving || layoutDirty || !qrNetwork?.enabled}><ScanLine size={15} /> {qrLoading ? "Generando…" : "Generar QR de silla"}</button>}
        </div>
      </div>
      {qrMode && qrBlockedMessage && <p className="qr-blocked-message" role="status">{qrBlockedMessage}</p>}

      <div className="floor-layout">
        <section className="floor-canvas-wrap" ref={canvasWrapRef}>
          <div className="canvas-caption"><span><i /> {activeFloor.name}</span><span>{editable ? "Arrastra mesas y sillas · doble clic o doble toque para abrir sus pedidos" : "Doble clic o doble toque para abrir los pedidos"}</span><button className="icon-button canvas-fullscreen-toggle" onClick={() => void toggleCanvasFullscreen()} aria-label={canvasFullscreen ? "Salir de pantalla grande del plano" : "Ver el plano en pantalla grande"} title={canvasFullscreen ? "Salir de pantalla grande" : "Plano en pantalla grande"}>{canvasFullscreen ? <X size={15} /> : <Maximize2 size={15} />}</button></div>
          {activeFloorWaiterCalls.length > 0 && <div className="canvas-waiter-calls" aria-live="polite">
            <strong><BellRing size={14} /> Llamadas al mesero <span>{activeFloorWaiterCalls.length}</span></strong>
            <div>{activeFloorWaiterCalls.map((call) => <button type="button" key={call.id} onClick={() => selectWaiterCall(call)}>
              <span>{call.callerName}</span><small>{call.tableName}{call.seatIndex === null ? "" : ` · Silla ${call.seatIndex + 1}`}</small>
            </button>)}</div>
          </div>}
          <div ref={canvasRef} className="floor-canvas" onPointerMove={editable ? moveSelectedItem : undefined} onPointerUp={finishCanvasPointer} onPointerCancel={() => { draggingItem.current = null; }}>
            <div className="floor-wall wall-top" /><div className="floor-wall wall-left" /><div className="floor-wall wall-right" />
            <div className="floor-window" /><div className="floor-plant plant-one">✿</div><div className="floor-plant plant-two">✿</div>
            {activeFloor.bar && <button className={`floor-zone zone-bar ${selected === "bar" ? "selected" : ""}`} style={{ left: `${activeFloor.bar.x}%`, top: `${activeFloor.bar.y}%`, width: `${activeFloor.bar.width}%`, height: `${activeFloor.bar.height}%` }} onPointerDown={editable ? startMovingBar : undefined} onClick={() => { setSelected("bar"); setSelectedSeatIndex(null); }} aria-label={editable ? `Mover ${activeFloor.bar.name}` : activeFloor.bar.name}><span>{activeFloor.bar.name}</span><i /><i /><i /></button>}
            {activeFloor.bar?.chairs.map((chair, index) => {
              const connected = independentChairConnected(chair.id);
              const counts = getOrderCounts(chair.id, null);
              const status = independentChairStatus(chair.id);
              const countStatus = status !== "idle" ? status : counts.pending > 0 ? "pending" : counts.voided > 0 ? "voided" : counts.delivered > 0 ? "delivered" : "idle";
              const approvalPending = independentChairNeedsApproval(chair.id);
              const chairPayments = activeFloorPaymentRequests.filter((request) => request.tableId === chair.id);
              const waiterCall = activeFloorWaiterCalls.find((call) => call.tableId === chair.id);
              const signals = signalsFor(chair.id, null);
              return <button
              key={`bar-chair-${chair.id}`}
              data-orderable-key={`bar-chair:${chair.id}`}
              className={`floor-bar-chair seat-status-${countStatus} ${connected ? "seat-connected" : ""} ${approvalPending ? "seat-approval-request" : ""} ${chairPayments.length ? "has-payment-request" : ""} ${selected === `bar-chair:${chair.id}` ? "selected" : ""}`}
              style={{ left: `${chair.x}%`, top: `${chair.y}%`, "--angle": `${chair.angle}deg`, transform: `translate(-50%, -50%) rotate(${chair.angle}deg)` } as CSSProperties}
              onPointerDown={editable ? (event) => startMovingBarChair(chair, event) : undefined}
              onClick={(event) => { event.stopPropagation(); selectBarChair(chair.id); }}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectBarChair(chair.id); setOrdersModalOpen(true); } }}
              aria-label={`Silla ${index + 1} del bar${chair.qrEnabled ? ", QR activado" : ", QR desactivado"}${connected ? ", cliente conectado" : ""}. ${counts.pending} pendientes, ${counts.voided} anulados, ${counts.delivered} entregados${approvalPending ? ". Solicitud pendiente de aprobación" : ""}. ${signalDescription(signals)}`}
              title={`${approvalPending ? "Pedido pendiente de aprobación. " : ""}${connected ? "Cliente conectado. " : ""}${counts.pending} pendientes, ${counts.voided} anulados, ${counts.delivered} entregados. ${editable ? "Arrastra para mover; doble clic o doble toque para abrir los pedidos." : "Doble clic o doble toque para abrir los pedidos."}`}
            ><Armchair size={17} />{chair.qrEnabled && <ScanLine size={9} />}<FloorEventSignals signals={signals} /><span className="bar-chair-order-counts" aria-hidden="true"><span className="pending">{counts.pending}</span><span className="voided">{counts.voided}</span><span className="delivered">{counts.delivered}</span></span>{waiterCall && <span className="bar-waiter-call" title={`Llamada de ${waiterCall.callerName}`}><BellRing size={9} /></span>}{chairPayments.length > 0 && <span className="chair-payment-request" title="Solicitud de cobro pendiente"><ReceiptText size={9} /></span>}</button>;
            })}
            {activeFloor.entrance && <button className={`floor-zone zone-entry ${selected === "entrance" ? "selected" : ""}`} style={{ left: `${activeFloor.entrance.x}%`, top: `${activeFloor.entrance.y}%`, transform: `translate(-50%, -50%) rotate(${activeFloor.entrance.angle}deg)` }} onPointerDown={editable ? startMovingEntrance : undefined} onClick={() => { setSelected("entrance"); setSelectedSeatIndex(null); }} aria-label={editable ? "Entrada, arrastra para mover" : "Entrada"}><DoorOpen size={18} /><span>ENTRADA</span></button>}
            {activeFloor.looseChairs.map((chair, index) => {
              const connected = independentChairConnected(chair.id);
              const counts = getOrderCounts(chair.id, null);
              const status = independentChairStatus(chair.id);
              const countStatus = status !== "idle" ? status : counts.pending > 0 ? "pending" : counts.voided > 0 ? "voided" : counts.delivered > 0 ? "delivered" : "idle";
              const approvalPending = independentChairNeedsApproval(chair.id);
              const waiterCall = activeFloorWaiterCalls.find((call) => call.tableId === chair.id);
              const chairPayments = activeFloorPaymentRequests.filter((request) => request.tableId === chair.id);
              const signals = signalsFor(chair.id, null);
              return <button
              key={`loose-${chair.id}`}
              data-orderable-key={`loose-chair:${chair.id}`}
              className={`floor-loose-chair seat-status-${countStatus} ${chair.pairId ? "paired" : ""} ${connected ? "seat-connected" : ""} ${approvalPending ? "seat-approval-request" : ""} ${chairPayments.length ? "has-payment-request" : ""} ${selected === `loose:${chair.id}` ? "selected" : ""}`}
              style={{ left: `${chair.x}%`, top: `${chair.y}%`, "--angle": `${chair.angle}deg`, transform: `translate(-50%, -50%) rotate(${chair.angle}deg)` } as CSSProperties}
              onPointerDown={editable ? (event) => startMovingLooseChair(chair, event) : undefined}
              onClick={() => selectLooseChair(chair.id)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openIndependentChairFromKeyboard(chair.id); } }}
              aria-label={`Silla independiente ${index + 1}${chair.pairId ? ", parte de una pareja" : ""}${connected ? ", cliente conectado" : ""}. ${counts.pending} pendientes, ${counts.voided} anulados, ${counts.delivered} entregados${approvalPending ? ". Solicitud pendiente de aprobación" : ""}. ${signalDescription(signals)}`}
              title={`${approvalPending ? "Solicitud pendiente de aprobación. " : ""}${connected ? "Cliente conectado. " : ""}${counts.pending} pendientes, ${counts.voided} anulados, ${counts.delivered} entregados. ${chair.pairId ? "Parte de una pareja; " : ""}${editable ? "Arrastra para mover; doble clic o doble toque para abrir los pedidos." : "Doble clic o doble toque para abrir los pedidos."}`}
            ><Armchair size={17} />{chair.qrEnabled && <ScanLine size={9} />}<FloorEventSignals signals={signals} /><span className="loose-chair-order-counts" aria-hidden="true"><span className="pending">{counts.pending}</span><span className="voided">{counts.voided}</span><span className="delivered">{counts.delivered}</span></span>{waiterCall && <span className="chair-waiter-call" title={`Llamada de ${waiterCall.callerName}`}><BellRing size={9} /></span>}{chairPayments.length > 0 && <span className="chair-payment-request" title="Solicitud de cobro pendiente"><ReceiptText size={9} /></span>}</button>;
            })}
            {tables.map((table) => {
              const tableCounts = getOrderCounts(table.id);
              const tableCountLabel = `${tableCounts.pending} pendientes, ${tableCounts.voided} anulados, ${tableCounts.delivered} entregados`;
              const tablePayments = activeFloorPaymentRequests.filter((request) => request.tableId === table.id);
              const paymentMethodLabel = (method: PaymentRequestRecord["method"]) => method === "cash" ? "Efectivo" : method === "card" ? "Tarjeta" : "SINPE";
              const paymentRequestLabel = tablePayments.map((request) => `${paymentMethodLabel(request.method)} de ${request.customer || request.tableName}`).join(", ");
              const paymentBadgeLabel = [...new Set(tablePayments.map((request) => paymentMethodLabel(request.method)))].join(" · ");
              const tableConnected = tableIsConnected(table.id);
              const tableApprovalPending = tableNeedsApproval(table.id);
              const tableSignals = signalsFor(table.id, null);
              return <button key={`${activeFloor.id}-${table.id}`} data-orderable-key={`table:${table.id}`} className={`floor-table ${table.shape} ${tablePayments.length ? "has-payment-request" : ""} ${tableConnected ? "has-active-session" : ""} ${tableApprovalPending ? "has-pending-approval" : ""} ${selected === table.id ? "chosen" : ""}`} style={{ left: `${table.x}%`, top: `${table.y}%`, "--table-scale": table.scale } as CSSProperties} onPointerDown={editable ? (event) => startMovingTable(table.id, event) : undefined} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openOrderableFromKeyboard(table.id, null); } }} aria-label={`${table.name}, ${table.seats} sillas. ${tableCountLabel}${tableConnected ? ". Cliente conectado por QR" : ""}${tableApprovalPending ? ". Solicitud pendiente de aprobación" : ""}${tablePayments.length ? `. Solicitud de pago: ${paymentRequestLabel}` : ""}. ${signalDescription(tableSignals)}`}>
                <span className="table-chairs">{table.chairAngles.map((angle, index) => {
                  const status = seatStatus(table.id, index);
                  const counts = getOrderCounts(table.id, index);
                  const seatCall = activeFloorWaiterCalls.find((call) => call.tableId === table.id && call.seatIndex === index);
                  const connected = seatIsConnected(table.id, index);
                  const approvalPending = seatNeedsApproval(table.id, index);
                  const signals = signalsFor(table.id, index);
                  const countStatus = status !== "idle"
                    ? status
                    : counts.pending > 0
                      ? "pending"
                      : counts.voided > 0
                        ? "voided"
                        : counts.delivered > 0
                          ? "delivered"
                          : "idle";
                  const countLabel = `${counts.pending} pendientes, ${counts.voided} anulados, ${counts.delivered} entregados`;
                  return <i key={index} data-orderable-key={`seat:${table.id}:${index}`} className={`seat-status-${countStatus} ${connected ? "seat-connected" : ""} ${approvalPending ? "seat-approval-request" : ""}`} role="button" tabIndex={0} aria-label={`Silla ${index + 1} de ${table.name}: ${seatCountStatusLabels[countStatus]}. ${countLabel}${connected ? ". Cliente conectado" : ""}${approvalPending ? ". Solicitud pendiente de aprobación" : ""}${seatCall ? `. Llamada al mesero de ${seatCall.callerName}.` : ""} ${signalDescription(signals)}`} title={`${approvalPending ? "Solicitud pendiente de aprobación. " : ""}${connected ? "Cliente conectado. " : ""}${seatCountStatusLabels[countStatus]}. ${countLabel}. ${seatCall ? `Llamada de ${seatCall.callerName}. ` : ""}${signalDescription(signals)}. ${editable ? "Arrastra para mover; doble toque o clic para ver los pedidos." : "Doble toque o clic para ver los pedidos."}`} onPointerDown={editable ? (event) => startMovingChair(table.id, index, event) : undefined} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); openOrderableFromKeyboard(table.id, index); } }} style={{ "--angle": `${angle}deg` } as CSSProperties}><FloorEventSignals signals={signals} /><span className="seat-order-counts" aria-hidden="true"><span className="pending">{counts.pending}</span><span className="voided">{counts.voided}</span><span className="delivered">{counts.delivered}</span></span>{seatCall && <span className="seat-waiter-call"><BellRing size={8} /><span>{seatCall.callerName}</span></span>}</i>;
                })}</span>
                <span className={`table-center ${tableConnected ? "seat-connected" : ""} ${tableApprovalPending ? "approval-request" : ""}`}>{table.shape === "round" ? <span className="table-dot" /> : <Table2 size={19} strokeWidth={1.4} />}<FloorEventSignals signals={tableSignals} /></span>
                <span className="table-label">{table.name}</span><span className="table-seat-count"><Armchair size={11} /> {table.seats}</span>
                <span className="table-order-counts" title={tableCountLabel} aria-hidden="true"><i className="pending">{tableCounts.pending}</i><i className="voided">{tableCounts.voided}</i><i className="delivered">{tableCounts.delivered}</i></span>
                {tablePayments.length > 0 && <span className="table-payment-request" title={`Cobro solicitado: ${paymentRequestLabel}`}><span aria-hidden="true">$</span>{paymentBadgeLabel}</span>}
                {activeFloorWaiterCalls.filter((call) => call.tableId === table.id && call.seatIndex === null).map((call) => <span className="table-waiter-call" key={call.id}><BellRing size={9} /> {call.callerName}</span>)}
              </button>;
            })}
            <div className="floor-scale">5 m</div>
          </div>
          <div className="canvas-legend"><span><i className="legend-table" /> Mesa disponible</span><span><i className="legend-selected" /> Seleccionada</span><span><Armchair size={14} /> Sillas</span><span><i className="seat-status-dot pending" /> Sin entregar</span><span><i className="seat-status-dot voided" /> Anulado</span><span><i className="seat-status-dot delivered" /> Entregado</span><span><i className="seat-status-dot cooking" /> Preparando</span><span><i className="seat-status-dot ready" /> Listo</span><span><i className="seat-status-dot connected" /> Cliente conectado</span><span><i className="seat-status-dot approval" /> Requiere aprobación</span><span><b>QR</b> Lectura reciente</span><span><b>!</b> Llamada pendiente</span><span><b>C</b> Cambio de preparación</span><span><DoorOpen size={14} /> Entrada</span></div>
        </section>

        <aside className="floor-side-panel">
          <div className="side-panel-header"><div><span className="eyebrow">EDITOR DE RESTAURANTE</span><h2>{activeFloor.name}</h2></div></div>
          <label className="field-label">Nombre del piso<input className="text-input" value={activeFloor.name} disabled={!editable} onChange={(event) => updateActiveFloor((floor) => ({ ...floor, name: event.target.value }))} /></label>
          <div className="room-stats"><div><strong>{tables.length}</strong><span>mesas</span></div><i /><div><strong>{totalSeats}</strong><span>asientos</span></div><i /><div><strong>{activeFloor.bar ? 1 : 0}</strong><span>bares</span></div></div>
          <div className="panel-separator" />
          {activeTable ? <>
            <div className="selected-heading"><div><span className="eyebrow">ELEMENTO SELECCIONADO</span><h3>{activeTable.name}</h3></div>{editable && <button className="icon-button delete-button" onClick={removeTable} aria-label="Eliminar mesa"><Trash2 size={16} /></button>}</div>
            <label className="field-label">Nombre de la mesa<input className="text-input" value={activeTable.name} disabled={!editable} onChange={(event) => updateTable((table) => ({ ...table, name: event.target.value }))} /></label>
            {editable && <div className="field-label">Forma de la mesa<div className="shape-options"><button className={`shape-option ${activeTable.shape === "round" ? "selected" : ""}`} onClick={() => updateTable((table) => ({ ...table, shape: "round" }))}><span className="shape-circle" /> Redonda</button><button className={`shape-option ${activeTable.shape === "square" ? "selected" : ""}`} onClick={() => updateTable((table) => ({ ...table, shape: "square" }))}><span className="shape-square" /> Cuadrada</button></div></div>}
            <div className="chairs-control"><div><span className="field-label">Número de sillas</span><span className="field-hint">{editable ? "Agrega o quita asientos (mínimo 1)" : "Distribución actual"}</span></div><div className="stepper">{editable && <button onClick={() => updateSeats(-1)} aria-label="Quitar silla" disabled={activeTable.seats <= 1}><Minus size={14} /></button>}<strong aria-live="polite">{activeTable.seats}</strong>{editable && <button onClick={() => updateSeats(1)} aria-label="Agregar silla" disabled={activeTable.seats >= 10}><Plus size={14} /></button>}</div></div>
            <label className="field-label">Tamaño de mesa <span className="field-hint">{Math.round(activeTable.scale * 100)}%</span><input className="floor-size-slider" type="range" min="0.6" max="2" step="0.1" value={activeTable.scale} disabled={!editable} onChange={(event) => updateTable((table) => ({ ...table, scale: Number(event.target.value) }))} /></label>
            {editable && <button className="button button-outline add-table-button" onClick={addTable}><Plus size={16} /> Agregar mesa</button>}
          </> : activeBar ? <>
            <div className="selected-heading"><div><span className="eyebrow">ELEMENTO SELECCIONADO</span><h3>{activeBar.name}</h3></div>{editable && <button className="icon-button delete-button" onClick={() => { updateActiveFloor((floor) => ({ ...floor, bar: null })); setSelected(defaultSelection({ ...activeFloor, bar: null })); }} aria-label="Eliminar bar"><Trash2 size={16} /></button>}</div>
            <label className="field-label">Nombre del área<input className="text-input" value={activeBar.name} disabled={!editable} onChange={(event) => updateActiveFloor((floor) => floor.bar ? { ...floor, bar: { ...floor.bar, name: event.target.value } } : floor)} /></label>
            <label className="field-label">Ancho del bar <span className="field-hint">{Math.round(activeBar.width)}%</span><input className="floor-size-slider" type="range" min="8" max="45" step="1" value={activeBar.width} disabled={!editable} onChange={(event) => updateActiveFloor((floor) => {
              if (!floor.bar) return floor;
              const width = Number(event.target.value);
              const x = Math.min(100 - width / 2, Math.max(width / 2, floor.bar.x));
              return { ...floor, bar: { ...floor.bar, width, x } };
            })} /></label>
            <label className="field-label">Alto del bar <span className="field-hint">{Math.round(activeBar.height)}%</span><input className="floor-size-slider" type="range" min="8" max="45" step="1" value={activeBar.height} disabled={!editable} onChange={(event) => updateActiveFloor((floor) => {
              if (!floor.bar) return floor;
              const height = Number(event.target.value);
              const y = Math.min(100 - height / 2, Math.max(height / 2, floor.bar.y));
              return { ...floor, bar: { ...floor.bar, height, y } };
            })} /></label>
            <p className="field-hint bar-help">{editable ? "Arrastra el bar y ajusta su tamaño para representar el área real." : "Tamaño y ubicación del bar."}</p>
            <div className="bar-chair-heading"><strong>Sillas del bar</strong><span>{activeBar.chairs.length}</span></div>
            {editable && <button className="button button-outline add-table-button" onClick={addBarChair} disabled={activeBar.chairs.length >= 30}><Plus size={16} /> Agregar silla al bar</button>}
            {editable && <button className="button button-outline add-table-button" onClick={addTable}><Plus size={16} /> Agregar mesa</button>}
          </> : selectedBarChair ? <>
            <div className="selected-heading"><div><span className="eyebrow">ASIENTO DEL BAR</span><h3>{activeFloor.bar?.name} · Silla {selectedBarChairIndex + 1}</h3></div>{editable && <button className="icon-button delete-button" onClick={removeSelectedBarChair} aria-label="Eliminar silla del bar"><Trash2 size={16} /></button>}</div>
            <p className="field-hint">Arrastra la silla para acomodarla alrededor del bar.</p>
            {editable && <label className="field-label">Orientación<input className="floor-size-slider" type="range" min="0" max="360" value={selectedBarChair.angle} onChange={(event) => updateSelectedBarChair((chair) => ({ ...chair, angle: Number(event.target.value) }))} /></label>}
            <label className="bar-qr-toggle"><input type="checkbox" checked={selectedBarChair.qrEnabled} disabled={!editable} onChange={(event) => updateSelectedBarChair((chair) => ({ ...chair, qrEnabled: event.target.checked }))} /><span><strong>Permitir pedidos por QR</strong><small>Desactívalo si este asiento solo recibe pedidos del personal.</small></span></label>
          </> : activeLooseChair ? <>
            <div className="selected-heading"><div><span className="eyebrow">SILLA INDEPENDIENTE {selectedLooseChairIndex + 1}</span><h3>{activeLooseChair.pairId ? "Silla de una pareja" : "Silla libre"}</h3></div>{editable && <button className="icon-button delete-button" onClick={removeSelectedLooseChair} aria-label="Eliminar silla libre"><Trash2 size={16} /></button>}</div>
            <p className="field-hint">{activeLooseChair.pairId ? "Esta silla recibe pedidos de forma independiente; ambas se mueven juntas." : "Esta silla puede recibir pedidos y moverse libremente en el plano."}</p>
            {editable && <label className="field-label">Orientación<input className="floor-size-slider" type="range" min="0" max="360" value={activeLooseChair.angle} onChange={(event) => updateSelectedLooseChair((chair) => ({ ...chair, angle: Number(event.target.value) }))} /></label>}
            <label className="bar-qr-toggle"><input type="checkbox" checked={activeLooseChair.qrEnabled} disabled={!editable} onChange={(event) => updateSelectedLooseChairQr(event.target.checked)} /><span><strong>Permitir pedidos por QR</strong><small>Desactívalo para que esta silla solo reciba pedidos del personal.</small></span></label>
          </> : activeEntrance ? <>
            <div className="selected-heading"><div><span className="eyebrow">ELEMENTO SELECCIONADO</span><h3>Entrada</h3></div>{editable && <button className="icon-button delete-button" onClick={removeEntrance} aria-label="Eliminar entrada"><Trash2 size={16} /></button>}</div>
            <p className="field-hint">{editable ? "Arrastra la entrada a su lugar real. Puedes quitarla y agregarla de nuevo desde la barra." : "Ubicación de acceso al restaurante."}</p>
            {editable && <label className="field-label">Orientación<input className="text-input" type="range" min="0" max="360" value={activeEntrance.angle} onChange={(event) => updateActiveFloor((floor) => floor.entrance ? { ...floor, entrance: { ...floor.entrance, angle: Number(event.target.value) } } : floor)} /></label>}
            {editable && <button className="button button-outline add-table-button" onClick={addTable}><Plus size={16} /> Agregar mesa</button>}
          </> : <>
            <p className="floor-empty-state">Selecciona una mesa para editarla o agrega elementos a este piso.</p>
            {editable && <>
              <button className="button button-outline add-table-button" onClick={addTable}><Plus size={16} /> Agregar mesa</button>
            </>}
          </>}
          {selectedWaiterCalls.length > 0 && <section className="waiter-call-panel" aria-live="polite">
            <div className="waiter-call-panel-heading"><BellRing size={15} /><strong>Llamada al mesero</strong><span>{selectedWaiterCalls.length}</span></div>
            {selectedWaiterCalls.map((call) => <article key={call.id}>
              <div><span className="waiter-call-avatar"><BellRing size={13} /></span><span><strong>{call.callerName}</strong><small>{call.tableName}{call.seatIndex === null ? "" : ` · Silla ${call.seatIndex + 1}`}</small></span><time>{new Date(call.createdAt).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}</time></div>
              {canManageOrders && <button type="button" className="button button-dark button-small" disabled={resolvingWaiterCallId !== null} onClick={() => void attendWaiterCall(call.id)}>{resolvingWaiterCallId === call.id ? "Actualizando…" : "Marcar atendido"}</button>}
            </article>)}
          </section>}
          {(canViewPayments || canManageOrders) && <PaymentRequestInbox
            csrfToken={csrfToken}
            canReview={canManagePayments || canManageOrders}
            floorId={activeFloor.id}
            includeReviewed={false}
            title="Solicitudes de cobro"
            className={`floor-payment-inbox ${activeFloorPaymentRequests.length ? "has-requests" : ""}`}
            onRequestsChange={setPaymentRequests}
            onReviewed={onPaymentReviewed}
          />}
          {(selectedTable || selectedBarChair || activeLooseChair) && selectedTarget && <section className="floor-session-card">
            <div><span className={`session-status-dot ${selectedSession?.status === "open" && !selectedBlocked ? "open" : ""}`} /><span><strong>{selectedBlocked ? "Ubicación no habilitada" : selectedSession?.approvalStatus === "pending" ? "Acceso pendiente" : selectedSession?.status === "open" ? "Sesión abierta" : selectedSession?.status === "closed" ? "Sesión cerrada" : "Sin sesión iniciada"}</strong><small>{selectedBlocked ? tableBlocked && selectedSeatIndex !== null ? "Habilita primero la mesa completa." : "El QR no aceptará solicitudes hasta habilitar esta ubicación." : selectedSession?.approvalStatus === "pending" ? `Esperando aprobación de ${selectedSession.customerName || "el cliente"}.` : selectedSession?.status === "open" ? "Los teléfonos con este QR pueden pedir." : "El cliente puede solicitar acceso con el QR."}</small></span></div>
            {canManageSessions && <button className="button button-outline" disabled={sessionUpdating || Boolean(tableBlocked && selectedSeatIndex !== null)} onClick={() => void updateSession(!selectedBlocked && selectedSession?.status === "open" ? "close" : "open")}>{sessionUpdating ? "Actualizando…" : selectedBlocked ? "Habilitar ubicación" : selectedSession?.status === "open" ? "Cerrar sesión" : selectedSession?.status === "closed" ? "Abrir nueva sesión" : "Iniciar sesión"}</button>}
            {sessionError && <p className="form-error" role="alert">{sessionError}</p>}
          </section>}
          {editable && floors.length > 1 && <button className="button button-light remove-floor-button" onClick={removeFloor}><Trash2 size={14} /> Eliminar este piso</button>}
          <div className="qr-hint"><div><ScanLine size={17} /></div><p>La distribución se guarda en el restaurante y se comparte con los equipos conectados a esta instancia.</p></div>
        </aside>
      </div>
      {waiterCallError && <p className="form-error waiter-call-error" role="alert">{waiterCallError}</p>}
      {fullscreenError && <p className="fullscreen-error" role="status">{fullscreenError}</p>}
      {qrError && <p className="form-error qr-error" role="alert">{qrError}</p>}
      {ordersModalOpen && (selectedTable || selectedBarChair || activeLooseChair) && selectedTarget && (canViewOrders || canViewPayments || canManagePayments || canManageOrders || canManageSessions) && <div className="modal-backdrop floor-orders-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOrdersModalOpen(false); }}>
        <section className="floor-orders-modal" role="dialog" aria-modal="true" aria-labelledby="floor-orders-modal-title">
          <header><div><span className="eyebrow">{selectedBarChair ? "PEDIDOS DEL BAR" : activeLooseChair ? "PEDIDOS DE SILLA INDEPENDIENTE" : selectedSeatIndex === null ? "PEDIDOS DE LA MESA" : `PEDIDOS DE SILLA ${selectedSeatIndex + 1}`}</span><h2 id="floor-orders-modal-title">{selectedBarChair || activeLooseChair ? selectedTarget.tableName : selectedSeatIndex === null ? selectedTable?.name : `Silla ${selectedSeatIndex + 1} · ${selectedTable?.name}`}</h2><p>{tableOrders.length} {tableOrders.length === 1 ? "pedido" : "pedidos"} · {selectedAccessRequests.length} solicitudes de acceso</p></div><button type="button" className="icon-button" onClick={() => setOrdersModalOpen(false)} aria-label="Cerrar pedidos"><X size={17} /></button></header>
          <div className="floor-orders-modal-body">
            {orderApprovalError && <p className="form-error" role="alert">{orderApprovalError}</p>}
            {accessReviewError && <p className="form-error" role="alert">{accessReviewError}</p>}
            {selectedAccessRequests.length > 0 && <section className="access-request-inbox" aria-live="polite">
              <header><div><strong>Solicitudes de acceso al menú</strong><small>Revisa que la persona esté en esta mesa o silla antes de aprobar.</small></div><span>{selectedAccessRequests.length}</span></header>
              {selectedAccessRequests.map((session) => <article key={session.id}>
                <div><strong>{session.customerName || "Cliente sin nombre"}</strong><small>{session.tableName} · {new Date(session.openedAt).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}</small></div>
                {canManageSessions && <div className="access-request-actions">
                  <button type="button" className="button button-dark button-small" disabled={reviewingAccessSessionId !== null} onClick={() => void reviewAccessRequest(session, "approve_access")}>{reviewingAccessSessionId === session.id ? "Guardando…" : "Aprobar"}</button>
                  <button type="button" className="order-void-action button-small" disabled={reviewingAccessSessionId !== null} onClick={() => void reviewAccessRequest(session, "reject_access")}>Rechazar</button>
                </div>}
              </article>)}
            </section>}
            {canViewOrders && (tableOrders.length ? <>
              {tableOrders.map((order) => <article className="floor-order-preview" key={order.id}>
                <div className="floor-order-preview-heading"><span className="guest-avatar">{order.customer.slice(0, 1).toUpperCase()}</span><strong>{order.customer}</strong><small>{order.seatIndex === null || order.seatIndex === undefined ? "Sin silla" : `Silla ${order.seatIndex + 1}`} · {new Date(order.createdAt).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}</small>
                  {order.isApproved === false
                    ? <span className="status-chip pending">Esperando aprobación</span>
                    : <span className="status-chip green">Aprobado</span>}
                </div>
                {order.items.map((item) => {
                  const approvalStatus = item.approvalStatus ?? (order.isApproved === false ? "pending" : "approved");
                  const itemStatusLabel = approvalStatus === "rejected"
                    ? "Rechazado · sin cobro"
                    : approvalStatus === "pending"
                      ? item.fulfillment === "waiter" ? "Pendiente de aprobación · entrega directa por el mesero" : "Pendiente de aprobación · se enviará a cocina"
                      : item.status === "delivered"
                        ? "Entregado"
                      : item.fulfillment === "waiter"
                        ? "El mesero puede entregarlo directamente; no pasa por cocina"
                        : item.status === "cooking"
                          ? "Preparando en cocina"
                          : item.status === "ready"
                            ? `Listo${item.readyAt ? ` · ${new Date(item.readyAt).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}` : ""}${item.readyBy ? ` · ${item.readyBy}` : ""}`
                            : item.status === "waiting"
                              ? "Por entregar"
                            : "Enviado a cocina";
                  return <div className={`floor-order-item ${approvalStatus}`} key={item.id}>
                    <div className="floor-order-item-description"><span>{item.quantity}× {item.name}</span><small>{itemStatusLabel}</small>{approvalStatus === "rejected" && item.approvalReason && <small className="floor-order-item-reason">{item.approvalReason}</small>}</div>
                    <div className="floor-order-item-actions">
                      <b>{approvalStatus === "rejected" ? "Sin cobro" : formatMoney(item.quantity * item.unitPrice)}</b>
                      {canManageOrders && approvalStatus === "pending" && <div>
                        <button type="button" className="button button-dark button-small" disabled={approvingOrderId !== null} onClick={() => void reviewTableOrderItem(order, item, "approve")}>{approvingOrderId === order.id ? "Guardando…" : "Aprobar"}</button>
                        <button type="button" className="order-void-action button-small" disabled={approvingOrderId !== null} onClick={() => void reviewTableOrderItem(order, item, "reject")}>Rechazar</button>
                      </div>}
                      {canDeliver && approvalStatus === "approved" && ((item.fulfillment === "waiter" && item.status === "waiting") || (item.fulfillment === "kitchen" && (item.status === "ready" || item.status === "waiting"))) && <button type="button" className="delivery-confirm button-small" disabled={deliveringItemId !== null} onClick={() => void deliverTableOrderItem(order.id, item.id)}><Check size={12} /> {deliveringItemId === item.id ? "Registrando…" : "Entregar"}</button>}
                    </div>
                  </div>;
                })}
                {canManageOrders && order.isApproved === false && <button type="button" className="button button-dark floor-order-approve" disabled={approvingOrderId !== null} onClick={() => void approveTableOrder(order.id)}>{approvingOrderId === order.id ? "Aprobando…" : "Aprobar pedido"}</button>}
                {canManageOrders && order.isApproved === false && <button type="button" className="order-void-action" disabled={approvingOrderId !== null} onClick={() => void rejectTableOrder(order.id, order.customer)}>{approvingOrderId === order.id ? "Rechazando…" : "Rechazar pedido completo"}</button>}
              </article>)}
              <div className="floor-order-total"><span>{selectedOrderItems.reduce((sum, item) => sum + item.quantity, 0)} productos · {formatMoney(selectedOrderTotal)} consumo</span><strong>{formatMoney(selectedOrderDue)} pendiente</strong></div>
            </> : <p className="floor-empty-state">Esta {selectedBarChair ? "silla del bar" : activeLooseChair ? "silla independiente" : selectedSeatIndex === null ? "mesa" : "silla"} todavía no tiene pedidos.</p>)}
            {(canViewPayments || canManagePayments || canManageOrders) && <PaymentRequestInbox
              csrfToken={csrfToken}
              canReview={canManagePayments || canManageOrders}
              floorId={activeFloor.id}
              tableId={selectedTarget.tableId}
              seatIndex={selectedTable && selectedSeatIndex !== null ? selectedSeatIndex : undefined}
              includeReviewed={false}
              title={selectedSeatIndex !== null ? `Cobros · Silla ${selectedSeatIndex + 1}` : "Solicitudes de cobro"}
              className="modal-payment-inbox"
              onRequestsChange={setPaymentRequests}
              onReviewed={onPaymentReviewed}
            />}
          </div>
          <footer className="floor-order-actions">{canManageOrders && <button className="button button-outline" onClick={() => { setOrdersModalOpen(false); onCreateOrder(selectedTarget); }}><ShoppingBag size={14} /> Registrar pedido</button>}{canViewPayments && <button className="button button-dark" onClick={() => { setOrdersModalOpen(false); onOpenPayments(selectedTarget); }} disabled={selectedOrderDue <= 0}><ReceiptText size={14} /> Cobrar</button>}</footer>
        </section>
      </div>}
      {qrUrl && <div className="modal-backdrop qr-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setQrUrl(""); }}>
        <section className="qr-modal" role="dialog" aria-modal="true" aria-labelledby="qr-modal-title">
          <button type="button" className="icon-button qr-modal-close" onClick={() => setQrUrl("")} aria-label="Cerrar código QR"><X size={17} /></button>
          <span className="eyebrow">MENÚ DIGITAL · {activeFloor.name.toLocaleUpperCase("es")}</span>
          <h2 id="qr-modal-title">{qrTitle}</h2>
          <p>El teléfono debe estar en la misma Wi‑Fi. Usa solo una red privada con contraseña; la conexión local no va cifrada.</p>
          <QRCodeSVG value={qrUrl} size={250} level="H" includeMargin />
          <a className="qr-direct-link" href={qrUrl} target="_blank" rel="noreferrer">Abrir enlace de esta mesa</a>
        </section>
      </div>}
    </div>
  );
}

export default FloorPlan;
