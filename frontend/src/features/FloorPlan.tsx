import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Armchair, BellRing, Check, DoorOpen, Maximize2, Minus, Plus, ReceiptText, ScanLine, ShoppingBag, Table2, Trash2, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import { getSeatOrderStatus, type FloorOrderCount, type GuestOrder, type OrderTarget, type PaymentRequestRecord, type SeatOrderStatus, type WaiterCallInfo } from "./models";
import PaymentRequestInbox from "./PaymentRequestInbox";

type TableItem = { id: number; x: number; y: number; seats: number; chairAngles: number[]; shape: "round" | "square"; name: string; scale: number };
type LooseChair = { id: number; x: number; y: number; angle: number; pairId: string | null };
type BarChair = { id: number; x: number; y: number; angle: number; qrEnabled: boolean };
type TableSessionInfo = { id: string; floorId: string; tableId: number; tableName: string; seatIndex: number | null; status: "open" | "closed"; openedAt: string; closedAt: string | null };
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
    bar: { name: "Bar", x: 55, y: 50, width: 19, height: 15, chairs: [] },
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
  qrMode = false,
  editable = true,
  csrfToken,
  orders,
  floorOrderCounts,
  canViewOrders,
  canManageOrders,
  canManageSessions,
  canViewPayments,
  canManagePayments,
  onOpenPayments,
  onPaymentReviewed,
  onCreateOrder,
  onApproveOrder,
  onVoidOrder,
  onReviewOrderItem,
}: {
  qrMode?: boolean;
  editable?: boolean;
  csrfToken: string;
  orders: GuestOrder[];
  floorOrderCounts: FloorOrderCount[];
  canViewOrders: boolean;
  canManageOrders: boolean;
  canManageSessions: boolean;
  canViewPayments: boolean;
  canManagePayments: boolean;
  onOpenPayments: (target: OrderTarget) => void;
  onPaymentReviewed: () => Promise<void>;
  onCreateOrder: (target: OrderTarget) => void;
  onApproveOrder: (orderId: string) => Promise<void>;
  onVoidOrder: (orderId: string, reason: string) => Promise<void>;
  onReviewOrderItem: (orderId: string, itemId: string, action: "approve" | "reject", reason: string) => Promise<void>;
}) {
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
  const [sessionError, setSessionError] = useState("");
  const [sessionUpdating, setSessionUpdating] = useState(false);
  const [waiterCalls, setWaiterCalls] = useState<WaiterCallInfo[]>([]);
  const [waiterCallError, setWaiterCallError] = useState("");
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequestRecord[]>([]);
  const [resolvingWaiterCallId, setResolvingWaiterCallId] = useState<number | null>(null);
  const [ordersModalOpen, setOrdersModalOpen] = useState(false);
  const [approvingOrderId, setApprovingOrderId] = useState<string | null>(null);
  const [orderApprovalError, setOrderApprovalError] = useState("");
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
  } : null;
  const selectedSession = selectedTarget
    ? sessions.find((session) => session.floorId === selectedTarget.floorId && session.tableId === selectedTarget.tableId && session.seatIndex === (selectedBarChair ? null : selectedSeatIndex))
    : undefined;
  const selectedOrderableId = selectedTable?.id ?? selectedBarChair?.id;
  const selectedOrderSessions = selectedOrderableId === undefined
    ? []
    : sessions.filter((session) =>
      session.floorId === activeFloor.id
      && session.tableId === selectedOrderableId
      && (selectedSeatIndex === null || session.seatIndex === null || session.seatIndex === selectedSeatIndex),
    );
  const selectedOrderSessionIds = new Set(selectedOrderSessions.map((session) => session.id));
  const tableOrders = selectedOrderableId !== undefined ? orders.filter((order) =>
    order.tableId === selectedOrderableId && order.floorId === activeFloor.id
    && (!selectedOrderSessionIds.size || !order.sessionId || selectedOrderSessionIds.has(order.sessionId))
    && (selectedSeatIndex === null || order.seatIndex === selectedSeatIndex)
  ) : [];
  const selectedOrderItems = tableOrders.flatMap((order) => order.items);
  const activeFloorWaiterCalls = waiterCalls.filter((call) => call.floorId === activeFloor.id);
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
  const getOrderCounts = (tableId: number, seatIndex?: number): FloorOrderCount =>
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
      ? "Selecciona una silla de mesa o del bar para generar su QR."
      : selectedTable && selectedSeatIndex === null
        ? "Selecciona una silla individual de la mesa para generar su QR."
      : selectedBarChair && !selectedBarChair.qrEnabled
        ? "Activa el QR de esta silla del bar en sus opciones."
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

  const finishCanvasPointer = () => {
    const drag = draggingItem.current;
    if (drag && !drag.didMove && drag.kind === "table" && drag.tableId !== undefined) {
      setSelected(drag.tableId);
      setSelectedSeatIndex(null);
      setOrderApprovalError("");
      setOrdersModalOpen(true);
    } else if (drag && !drag.didMove && drag.kind === "chair" && drag.tableId !== undefined && drag.chairIndex !== undefined) {
      setSelected(drag.tableId);
      setSelectedSeatIndex(drag.chairIndex);
      setOrderApprovalError("");
      setOrdersModalOpen(true);
    }
    draggingItem.current = null;
  };

  useEffect(() => {
    let active = true;
    dashboardRequest<{ floors: FloorItem[]; revision: number }>("/api/floorplan/", "GET", csrfToken)
      .then((result) => {
        if (!active || result.floors.length === 0) return;
        const loadedFloors = result.floors.map((floor) => ({
          ...floor,
          entrance: floor.entrance ?? null,
          looseChairs: floor.looseChairs ?? [],
          bar: floor.bar ? { ...floor.bar, chairs: floor.bar.chairs ?? [] } : null,
          tables: floor.tables.map((table) => ({ ...table, scale: table.scale ?? 1 })),
        }));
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
        const result = await dashboardRequest<{ sessions: TableSessionInfo[] }>(`/api/orders/sessions/?${query}`, "GET", csrfToken);
        if (active) {
          setSessions((current) => [
            ...current.filter((session) => session.floorId !== activeFloorId),
            ...result.sessions,
          ]);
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
    if (!selectedTarget || !editable || (selectedBarChair && !selectedBarChair.qrEnabled) || qrLoading) return;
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
        : "¿Cerrar la sesión de esta mesa? Los teléfonos conectados ya no podrán enviar pedidos.";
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
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : "No se pudo actualizar la sesión.");
    } finally {
      setSessionUpdating(false);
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
    const id = Math.max(0, ...tables.map((table) => table.id), ...(activeFloor.bar?.chairs.map((chair) => chair.id) ?? [])) + 1;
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
    const nextId = Math.max(0, ...activeFloor.looseChairs.map((chair) => chair.id)) + 1;
    const [x, y] = findLooseChairSpot();
    const pairId = pair ? `pair-${Date.now()}-${nextId}` : null;
    const chairs: LooseChair[] = pair
      ? [
          { id: nextId, x: Math.max(2, x - 3.5), y, angle: 0, pairId },
          { id: nextId + 1, x: Math.min(98, x + 3.5), y, angle: 0, pairId },
        ]
      : [{ id: nextId, x, y, angle: 0, pairId: null }];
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
    updateActiveFloor((floor) => ({ ...floor, bar: { name: "Bar", x: 55, y: 50, width: 19, height: 15, chairs: [] } }));
    setSelected("bar");
  };

  const addBarChair = () => {
    if (!activeFloor.bar || activeFloor.bar.chairs.length >= 30) return;
    const id = Math.max(0, ...tables.map((table) => table.id), ...activeFloor.bar.chairs.map((chair) => chair.id)) + 1;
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
        <div><div className="eyebrow">DISEÑO DEL RESTAURANTE</div><h1>{qrMode ? "Mesas y códigos QR" : "Plano del salón"}</h1><p>{qrMode ? "Configura qué mesa abrirá cada menú digital." : "Agrega pisos y acomoda las mesas, las sillas y el bar."}</p></div>
        <div className="heading-actions"><span className="save-status"><i /> {saveError || (saving ? "Guardando…" : layoutDirty ? "Cambios pendientes…" : "Distribución guardada")}</span>{editable && <button className="button button-dark" onClick={saveLayoutNow} disabled={!layoutDirty || saving}>Guardar cambios</button>}</div>
      </div>

      {qrMode && <section className={`qr-network-status ${qrNetwork?.enabled ? "ready" : "offline"}`} role="status">
        <strong>{qrNetwork?.enabled ? "Acceso QR listo" : "Acceso QR no disponible"}</strong>
        <span>{qrNetwork?.enabled
          ? `Dirección del restaurante: ${qrNetwork.address}. Los teléfonos deben estar conectados a la misma Wi‑Fi.`
          : qrNetwork?.message || qrNetworkError || "Comprobando la conexión de red…"}</span>
        {qrNetwork?.enabled && qrNetwork.security === "https" && <small>La conexión está cifrada. En cada teléfono, abre esta dirección y continúa después de la advertencia inicial del certificado de Mesa para que el navegador permita usar la cámara.</small>}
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
          {qrMode && <button className="button button-light button-small" onClick={() => void createQrCode()} disabled={!editable || !selectedTarget || Boolean(selectedTable && selectedSeatIndex === null) || Boolean(selectedBarChair && !selectedBarChair.qrEnabled) || qrLoading || saving || layoutDirty || !qrNetwork?.enabled}><ScanLine size={15} /> {qrLoading ? "Generando…" : "Generar QR de silla"}</button>}
        </div>
      </div>
      {qrMode && qrBlockedMessage && <p className="qr-blocked-message" role="status">{qrBlockedMessage}</p>}

      <div className="floor-layout">
        <section className="floor-canvas-wrap" ref={canvasWrapRef}>
          <div className="canvas-caption"><span><i /> {activeFloor.name}</span><span>{editable ? "Arrastra mesas, sillas, bar y entrada · toca una mesa o silla para ver sus pedidos" : "Toca una mesa o silla para consultar sus pedidos"}</span><button className="icon-button canvas-fullscreen-toggle" onClick={() => void toggleCanvasFullscreen()} aria-label={canvasFullscreen ? "Salir de pantalla grande del plano" : "Ver el plano en pantalla grande"} title={canvasFullscreen ? "Salir de pantalla grande" : "Plano en pantalla grande"}>{canvasFullscreen ? <X size={15} /> : <Maximize2 size={15} />}</button></div>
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
            {activeFloor.bar?.chairs.map((chair, index) => <button
              key={`bar-chair-${chair.id}`}
              className={`floor-bar-chair ${selected === `bar-chair:${chair.id}` ? "selected" : ""}`}
              style={{ left: `${chair.x}%`, top: `${chair.y}%`, transform: `translate(-50%, -50%) rotate(${chair.angle}deg)` }}
              onPointerDown={editable ? (event) => startMovingBarChair(chair, event) : undefined}
              onClick={(event) => { event.stopPropagation(); setSelected(`bar-chair:${chair.id}`); setSelectedSeatIndex(null); }}
              aria-label={`Silla ${index + 1} del bar${chair.qrEnabled ? ", QR activado" : ", QR desactivado"}`}
              title={chair.qrEnabled ? "Silla del bar · QR activado" : "Silla del bar · sin QR"}
            ><Armchair size={17} />{chair.qrEnabled && <ScanLine size={9} />}{activeFloorWaiterCalls.some((call) => call.tableId === chair.id) && <span className="bar-waiter-call" title={`Llamada de ${activeFloorWaiterCalls.find((call) => call.tableId === chair.id)?.callerName}`}><BellRing size={9} /></span>}</button>)}
            {activeFloor.entrance && <button className={`floor-zone zone-entry ${selected === "entrance" ? "selected" : ""}`} style={{ left: `${activeFloor.entrance.x}%`, top: `${activeFloor.entrance.y}%`, transform: `translate(-50%, -50%) rotate(${activeFloor.entrance.angle}deg)` }} onPointerDown={editable ? startMovingEntrance : undefined} onClick={() => { setSelected("entrance"); setSelectedSeatIndex(null); }} aria-label={editable ? "Entrada, arrastra para mover" : "Entrada"}><DoorOpen size={18} /><span>ENTRADA</span></button>}
            {activeFloor.looseChairs.map((chair) => <button
              key={`loose-${chair.id}`}
              className={`floor-loose-chair ${chair.pairId ? "paired" : ""} ${selected === `loose:${chair.id}` ? "selected" : ""}`}
              style={{ left: `${chair.x}%`, top: `${chair.y}%`, transform: `translate(-50%, -50%) rotate(${chair.angle}deg)` }}
              onPointerDown={editable ? (event) => startMovingLooseChair(chair, event) : undefined}
              onClick={() => { setSelected(`loose:${chair.id}`); setSelectedSeatIndex(null); }}
              aria-label={chair.pairId ? "Silla de una pareja, arrastra para mover el conjunto" : "Silla libre, arrastra para mover"}
              title={chair.pairId ? "Pareja de sillas; arrastra para mover ambas" : "Silla sin mesa"}
            ><Armchair size={17} /></button>)}
            {tables.map((table) => {
              const tableCounts = getOrderCounts(table.id);
              const tableCountLabel = `${tableCounts.pending} pendientes, ${tableCounts.voided} anulados, ${tableCounts.delivered} entregados`;
              const tablePayments = activeFloorPaymentRequests.filter((request) => request.tableId === table.id);
              const paymentMethodLabel = (method: PaymentRequestRecord["method"]) => method === "cash" ? "Efectivo" : method === "card" ? "Tarjeta" : "SINPE";
              const paymentRequestLabel = tablePayments.map((request) => `${paymentMethodLabel(request.method)} de ${request.customer || request.tableName}`).join(", ");
              const paymentBadgeLabel = [...new Set(tablePayments.map((request) => paymentMethodLabel(request.method)))].join(" · ");
              return <button key={`${activeFloor.id}-${table.id}`} className={`floor-table ${table.shape} ${tablePayments.length ? "has-payment-request" : ""} ${selected === table.id ? "chosen" : ""}`} style={{ left: `${table.x}%`, top: `${table.y}%`, "--table-scale": table.scale } as CSSProperties} onPointerDown={editable ? (event) => startMovingTable(table.id, event) : undefined} onClick={() => { setSelected(table.id); setSelectedSeatIndex(null); setOrderApprovalError(""); setOrdersModalOpen(true); }} aria-label={`${table.name}, ${table.seats} sillas. ${tableCountLabel}${tablePayments.length ? `. Solicitud de pago: ${paymentRequestLabel}` : ""}`}>
                <span className="table-chairs">{table.chairAngles.map((angle, index) => {
                  const status = seatStatus(table.id, index);
                  const counts = getOrderCounts(table.id, index);
                  const seatCall = activeFloorWaiterCalls.find((call) => call.tableId === table.id && call.seatIndex === index);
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
                  return <i key={index} className={`seat-status-${countStatus}`} role="button" tabIndex={0} aria-label={`Silla ${index + 1} de ${table.name}: ${seatCountStatusLabels[countStatus]}. ${countLabel}${seatCall ? `. Llamada al mesero de ${seatCall.callerName}.` : ""}`} title={`${seatCountStatusLabels[countStatus]}. ${countLabel}. ${seatCall ? `Llamada de ${seatCall.callerName}. ` : ""}${editable ? "Arrastra para acomodar esta silla; toca para ver su pedido." : "Toca para ver su pedido."}`} onPointerDown={editable ? (event) => startMovingChair(table.id, index, event) : undefined} onClick={(event) => { event.stopPropagation(); setSelected(table.id); setSelectedSeatIndex(index); setOrderApprovalError(""); setOrdersModalOpen(true); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); setSelected(table.id); setSelectedSeatIndex(index); setOrderApprovalError(""); setOrdersModalOpen(true); } }} style={{ "--angle": `${angle}deg` } as CSSProperties}><b>{counts.pending + counts.voided + counts.delivered || ""}</b>{seatCall && <span className="seat-waiter-call"><BellRing size={8} /><span>{seatCall.callerName}</span></span>}</i>;
                })}</span>
                <span className="table-center">{table.shape === "round" ? <span className="table-dot" /> : <Table2 size={19} strokeWidth={1.4} />}</span>
                <span className="table-label">{table.name}</span><span className="table-seat-count"><Armchair size={11} /> {table.seats}</span>
                <span className="table-order-counts" title={tableCountLabel} aria-hidden="true"><i className="pending">{tableCounts.pending}</i><i className="voided">{tableCounts.voided}</i><i className="delivered">{tableCounts.delivered}</i></span>
                {tablePayments.length > 0 && <span className="table-payment-request" title={`Cobro solicitado: ${paymentRequestLabel}`}><span aria-hidden="true">$</span>{paymentBadgeLabel}</span>}
                {activeFloorWaiterCalls.filter((call) => call.tableId === table.id && call.seatIndex === null).map((call) => <span className="table-waiter-call" key={call.id}><BellRing size={9} /> {call.callerName}</span>)}
              </button>;
            })}
            <div className="floor-scale">5 m</div>
          </div>
          <div className="canvas-legend"><span><i className="legend-table" /> Mesa disponible</span><span><i className="legend-selected" /> Seleccionada</span><span><Armchair size={14} /> Sillas</span><span><i className="seat-status-dot pending" /> Sin entregar</span><span><i className="seat-status-dot voided" /> Anulado</span><span><i className="seat-status-dot delivered" /> Entregado</span><span><i className="seat-status-dot cooking" /> Preparando</span><span><i className="seat-status-dot ready" /> Listo</span><span><DoorOpen size={14} /> Entrada</span></div>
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
            <div className="selected-heading"><div><span className="eyebrow">ELEMENTO SELECCIONADO</span><h3>{activeLooseChair.pairId ? "Pareja de sillas" : "Silla sin mesa"}</h3></div>{editable && <button className="icon-button delete-button" onClick={removeSelectedLooseChair} aria-label="Eliminar silla libre"><Trash2 size={16} /></button>}</div>
            <p className="field-hint">{activeLooseChair.pairId ? "Las dos sillas de esta pareja se mueven juntas." : "Esta silla se puede ubicar libremente en el plano."}</p>
            {editable && <label className="field-label">Orientación<input className="floor-size-slider" type="range" min="0" max="360" value={activeLooseChair.angle} onChange={(event) => updateSelectedLooseChair((chair) => ({ ...chair, angle: Number(event.target.value) }))} /></label>}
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
          {(selectedTable || selectedBarChair) && selectedTarget && <section className="floor-session-card">
            <div><span className={`session-status-dot ${selectedSession?.status === "open" ? "open" : ""}`} /><span><strong>{selectedSession?.status === "open" ? "Sesión abierta" : selectedSession?.status === "closed" ? "Sesión cerrada" : "Sin sesión iniciada"}</strong><small>{selectedSession?.status === "open" ? "Los teléfonos con este QR pueden pedir." : "El QR no aceptará pedidos hasta iniciar una sesión."}</small></span></div>
            {canManageSessions && <button className="button button-outline" disabled={sessionUpdating} onClick={() => void updateSession(selectedSession?.status === "open" ? "close" : "open")}>{sessionUpdating ? "Actualizando…" : selectedSession?.status === "open" ? "Cerrar sesión" : selectedSession?.status === "closed" ? "Abrir nueva sesión" : "Iniciar sesión"}</button>}
            {sessionError && <p className="form-error" role="alert">{sessionError}</p>}
          </section>}
          {editable && floors.length > 1 && <button className="button button-light remove-floor-button" onClick={removeFloor}><Trash2 size={14} /> Eliminar este piso</button>}
          <div className="qr-hint"><div><ScanLine size={17} /></div><p>La distribución se guarda en el restaurante y se comparte con los equipos conectados a esta instancia.</p></div>
        </aside>
      </div>
      {waiterCallError && <p className="form-error waiter-call-error" role="alert">{waiterCallError}</p>}
      {fullscreenError && <p className="fullscreen-error" role="status">{fullscreenError}</p>}
      {qrError && <p className="form-error qr-error" role="alert">{qrError}</p>}
      {ordersModalOpen && (selectedTable || selectedBarChair) && selectedTarget && canViewOrders && <div className="modal-backdrop floor-orders-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOrdersModalOpen(false); }}>
        <section className="floor-orders-modal" role="dialog" aria-modal="true" aria-labelledby="floor-orders-modal-title">
          <header><div><span className="eyebrow">{selectedBarChair ? "PEDIDOS DEL BAR" : selectedSeatIndex === null ? "PEDIDOS DE LA MESA" : `PEDIDOS DE SILLA ${selectedSeatIndex + 1}`}</span><h2 id="floor-orders-modal-title">{selectedBarChair ? selectedTarget.tableName : selectedSeatIndex === null ? selectedTable?.name : `Silla ${selectedSeatIndex + 1} · ${selectedTable?.name}`}</h2><p>{tableOrders.length} {tableOrders.length === 1 ? "pedido" : "pedidos"} de clientes</p></div><button type="button" className="icon-button" onClick={() => setOrdersModalOpen(false)} aria-label="Cerrar pedidos"><X size={17} /></button></header>
          <div className="floor-orders-modal-body">
            {orderApprovalError && <p className="form-error" role="alert">{orderApprovalError}</p>}
            {tableOrders.length ? <>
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
                      ? "Pendiente de aprobación"
                      : item.fulfillment === "waiter"
                        ? "Entrega del mesero"
                        : item.status === "cooking"
                          ? "Preparando en cocina"
                          : item.status === "ready"
                            ? "Listo"
                            : item.status === "delivered"
                              ? "Entregado"
                              : "Enviado a cocina";
                  return <div className={`floor-order-item ${approvalStatus}`} key={item.id}>
                    <div className="floor-order-item-description"><span>{item.quantity}× {item.name}</span><small>{itemStatusLabel}</small>{approvalStatus === "rejected" && item.approvalReason && <small className="floor-order-item-reason">{item.approvalReason}</small>}</div>
                    <div className="floor-order-item-actions">
                      <b>{approvalStatus === "rejected" ? "Sin cobro" : formatMoney(item.quantity * item.unitPrice)}</b>
                      {canManageOrders && approvalStatus === "pending" && <div>
                        <button type="button" className="button button-dark button-small" disabled={approvingOrderId !== null} onClick={() => void reviewTableOrderItem(order, item, "approve")}>{approvingOrderId === order.id ? "Guardando…" : "Aprobar"}</button>
                        <button type="button" className="order-void-action button-small" disabled={approvingOrderId !== null} onClick={() => void reviewTableOrderItem(order, item, "reject")}>Rechazar</button>
                      </div>}
                    </div>
                  </div>;
                })}
                {canManageOrders && order.isApproved === false && <button type="button" className="button button-dark floor-order-approve" disabled={approvingOrderId !== null} onClick={() => void approveTableOrder(order.id)}>{approvingOrderId === order.id ? "Aprobando…" : "Aprobar pedido"}</button>}
                {canManageOrders && order.isApproved === false && <button type="button" className="order-void-action" disabled={approvingOrderId !== null} onClick={() => void rejectTableOrder(order.id, order.customer)}>{approvingOrderId === order.id ? "Rechazando…" : "Rechazar pedido completo"}</button>}
              </article>)}
              <div className="floor-order-total"><span>{selectedOrderItems.reduce((sum, item) => sum + item.quantity, 0)} productos · {formatMoney(selectedOrderTotal)} consumo</span><strong>{formatMoney(selectedOrderDue)} pendiente</strong></div>
            </> : <p className="floor-empty-state">Este {selectedBarChair ? "asiento del bar" : selectedSeatIndex === null ? "mesa" : "asiento"} todavía no tiene pedidos.</p>}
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
