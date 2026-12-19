import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Volume2 } from "lucide-react";
import { dashboardRequest } from "../app/api";
import type { Section } from "../app/App";
import type { GuestOrder, InventoryIngredient, PaymentRequestRecord, RestaurantFloor, WaiterCallInfo } from "./models";
import { getInventoryAlerts } from "./inventoryAlerts";

type Kind = "order" | "ready" | "waiter" | "payment" | "access" | "inventory";
type Alert = { id: string; kind: Kind; title: string; detail: string; createdAt: string; section: Section };
type Source = "orders" | "waiter" | "payment" | "access" | "inventory";
type Session = { id: string; status: string; approvalStatus: string; customerName: string; floorName: string; tableName: string; openedAt: string };
const sounds: Record<Kind, number[]> = {
  order: [523, 659],
  ready: [784, 988],
  waiter: [659, 659, 880],
  payment: [440, 554, 659],
  access: [587, 784, 587],
  inventory: [440, 554, 440],
};

function NotificationsBell({ csrfToken, permissions, orders, ordersReady, floors, floorsReady, syncError, floorError, ingredients, inventoryReady, inventoryError, onNavigate }: {
  csrfToken: string;
  permissions: string[];
  orders: GuestOrder[];
  ordersReady: boolean;
  floors: RestaurantFloor[];
  floorsReady: boolean;
  syncError: string;
  floorError: string;
  ingredients: InventoryIngredient[];
  inventoryReady: boolean;
  inventoryError: string;
  onNavigate: (section: Section) => void;
}) {
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<Record<Source, Alert[]>>({ orders: [], waiter: [], payment: [], access: [], inventory: [] });
  const [unread, setUnread] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Partial<Record<Source, string>>>({});
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [browserStatus, setBrowserStatus] = useState<NotificationPermission | "unsupported">(
    () => "Notification" in window && window.isSecureContext ? Notification.permission : "unsupported",
  );
  const [browserError, setBrowserError] = useState("");
  const previous = useRef<Partial<Record<Source, Set<string>>>>({});
  const audio = useRef<AudioContext | null>(null);
  const audioActive = useRef(false);
  const voiceActive = useRef(false);
  const cancelVoiceWait = useRef<(() => void) | null>(null);
  const audioNextAt = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const floorKey = floors.map((floor) => floor.id).sort().join("\u0000");
  const canOrders = permissions.includes("view_orders");
  const canKitchen = permissions.includes("view_kitchen");
  const canFloor = permissions.includes("view_floorplan");
  const canPayments = permissions.includes("view_payments");
  const orderSection: Section = canOrders ? "pedidos" : "cocina";
  const floorSection: Section = canFloor ? "salon" : canOrders ? "pedidos" : "cobros";
  const paymentSection: Section = canPayments ? "cobros" : "pedidos";

  const playSound = useCallback((kind: Kind) => {
    const context = audio.current;
    if (!context || !audioActive.current) return;
    const play = () => {
      if (!audioActive.current) return;
      const start = Math.max(context.currentTime, audioNextAt.current);
      audioNextAt.current = start + sounds[kind].length * 0.17 + 0.1;
      sounds[kind].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const at = start + index * 0.17;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.08, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + 0.15);
      });
    };
    void context.resume().then(play).catch((error: unknown) => {
      setAudioError(error instanceof Error ? `No se pudo reproducir el sonido: ${error.message}` : "No se pudo reproducir el sonido.");
    });
  }, []);

  const speak = useCallback((text: string) => {
    if (!voiceActive.current) return;
    const voice = window.speechSynthesis.getVoices().find((item) => item.localService && /^es(?:[-_]|$)/i.test(item.lang));
    if (!voice) {
      voiceActive.current = false;
      setVoiceEnabled(false);
      setVoiceError("No hay una voz local en español. Instala una voz sin conexión en el dispositivo y vuelve a activar los avisos.");
      return;
    }
    const message = new SpeechSynthesisUtterance(text);
    message.voice = voice;
    message.lang = voice.lang;
    message.onerror = (event) => {
      if (event.error === "canceled" || event.error === "interrupted") return;
      voiceActive.current = false;
      setVoiceEnabled(false);
      setVoiceError(`No se pudo reproducir la voz: ${event.error}.`);
    };
    window.speechSynthesis.speak(message);
  }, []);

  const updateSource = useCallback((source: Source, next: Alert[]) => {
    const old = previous.current[source];
    const nextIds = new Set(next.map((item) => item.id));
    const added = next.filter((item) => !old?.has(item.id));
    previous.current[source] = nextIds;
    setAlerts((current) => ({ ...current, [source]: next }));
    setUnread((current) => {
      const updated = new Set([...current].filter((id) => !old?.has(id) || nextIds.has(id)));
      for (const item of added) updated.add(item.id);
      return updated;
    });
    if (!old || added.length === 0) return;
    const kinds = new Set<Kind>();
    for (const item of added) {
      if (!kinds.has(item.kind)) {
        playSound(item.kind);
        kinds.add(item.kind);
      }
      speak(`${item.title}. ${item.detail}.`);
      if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
        try {
          const notification = new Notification(item.title, { body: item.detail, tag: item.id });
          notification.onclick = () => { window.focus(); onNavigate(item.section); notification.close(); };
        } catch (error) {
          setBrowserError(error instanceof Error ? `No se pudo mostrar el aviso del navegador: ${error.message}` : "No se pudo mostrar el aviso del navegador.");
        }
      }
    }
  }, [onNavigate, playSound, speak]);

  useEffect(() => {
    if (!ordersReady || (!canOrders && !canKitchen)) return;
    const next: Alert[] = [];
    for (const order of orders) {
      const activeItems = order.items.filter((item) => item.approvalStatus !== "rejected" && item.status !== "delivered");
      if (!activeItems.length) continue;
      const location = `${order.floorName ? `${order.floorName} · ` : ""}${order.tableName} · ${order.customer}`;
      next.push({ id: `order:${order.id}`, kind: "order", title: "Pedido nuevo", detail: location, createdAt: order.createdAt, section: orderSection });
      for (const item of activeItems.filter((line) => line.status === "ready")) {
        next.push({ id: `ready:${item.id}`, kind: "ready", title: "Producto listo para entregar", detail: `${item.quantity} × ${item.name} · ${location}`, createdAt: item.readyAt ?? order.createdAt, section: orderSection });
      }
    }
    updateSource("orders", next);
  }, [orders, ordersReady, canOrders, canKitchen, orderSection, updateSource]);

  useEffect(() => {
    if (!inventoryReady || !permissions.includes("view_inventory")) return;
    updateSource("inventory", getInventoryAlerts(ingredients).map((item) => ({
      ...item, kind: "inventory", section: "inventario",
    })));
  }, [ingredients, inventoryReady, permissions, updateSource]);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const floorIds = floorKey ? floorKey.split("\u0000") : [];
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      const sources: { source: Source; request: Promise<Alert[]> }[] = [];
      if (canOrders || canPayments) sources.push({
        source: "payment",
        request: dashboardRequest<{ paymentRequests: PaymentRequestRecord[] }>("/api/orders/payment-requests/?status=pending", "GET", csrfToken)
          .then((result) => result.paymentRequests.filter((item) => item.status === "pending").map((item) => ({
            id: `payment:${item.id}`, kind: "payment", title: "Solicitud de cobro", detail: `${item.floorName} · ${item.tableName} · ${item.customer}`, createdAt: item.createdAt, section: paymentSection,
          }))),
      });
      if (floorsReady && (canFloor || canOrders)) sources.push({
        source: "waiter",
        request: Promise.all(floorIds.map((id) => dashboardRequest<{ waiterCalls: WaiterCallInfo[] }>(`/api/orders/waiter-calls/?${new URLSearchParams({ floorId: id })}`, "GET", csrfToken)))
          .then((results) => results.flatMap((result) => result.waiterCalls.map((item) => ({
            id: `waiter:${item.id}`, kind: "waiter", title: "Llamada al mesero", detail: `${item.floorName} · ${item.tableName} · ${item.callerName}`, createdAt: item.createdAt, section: floorSection,
          })))),
      });
      if (floorsReady && (canFloor || canOrders || canPayments)) sources.push({
        source: "access",
        request: Promise.all(floorIds.map((id) => dashboardRequest<{ sessions: Session[] }>(`/api/orders/sessions/?${new URLSearchParams({ floorId: id })}`, "GET", csrfToken)))
          .then((results) => results.flatMap((result) => result.sessions.filter((item) => item.status === "open" && item.approvalStatus === "pending").map((item) => ({
            id: `access:${item.id}`, kind: "access", title: "Solicitud de acceso", detail: `${item.floorName} · ${item.tableName} · ${item.customerName}`, createdAt: item.openedAt, section: floorSection,
          })))),
      });
      const results = await Promise.allSettled(sources.map((source) => source.request));
      if (active) results.forEach((result, index) => {
        const source = sources[index].source;
        if (result.status === "fulfilled") {
          updateSource(source, result.value);
          setErrors((current) => ({ ...current, [source]: undefined }));
        } else {
          setErrors((current) => ({ ...current, [source]: `No se pudieron actualizar ${source === "waiter" ? "las llamadas" : source === "payment" ? "las solicitudes de cobro" : "los accesos"}.` }));
          console.error("No se pudieron actualizar las notificaciones.", result.reason);
        }
      });
      inFlight = false;
    };
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [csrfToken, floorKey, floorsReady, canOrders, canPayments, canFloor, floorSection, paymentSection, updateSource]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!panelRef.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  useEffect(() => {
    if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
    return () => { cancelVoiceWait.current?.(); if (audio.current) void audio.current.close(); };
  }, []);

  const enableAlerts = () => {
    setAudioError("");
    setBrowserError("");
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      void context.resume().then(() => { audioActive.current = true; setAudioEnabled(true); playSound("order"); }).catch((error: unknown) => {
        setAudioError(error instanceof Error ? `No se pudo activar el sonido: ${error.message}` : "No se pudo activar el sonido.");
      });
    } catch (error) {
      setAudioError(error instanceof Error ? `No se pudo activar el sonido: ${error.message}` : "El navegador no admite sonido.");
    }
    if (browserStatus === "default") {
      void Notification.requestPermission().then(setBrowserStatus).catch((error: unknown) => {
        setBrowserError(error instanceof Error ? `No se pudo solicitar el permiso: ${error.message}` : "No se pudo solicitar el permiso.");
      });
    }
  };

  const enableVoice = () => {
    setVoiceError("");
    if ("speechSynthesis" in window && "SpeechSynthesisUtterance" in window) {
      cancelVoiceWait.current?.();
      voiceActive.current = false;
      setVoiceEnabled(false);
      setVoiceLoading(true);
      const synthesizer = window.speechSynthesis;
      const cleanup = () => {
        window.clearTimeout(timer);
        synthesizer.removeEventListener("voiceschanged", checkVoices);
        cancelVoiceWait.current = null;
      };
      const checkVoices = () => {
        if (!synthesizer.getVoices().some((voice) => voice.localService && /^es(?:[-_]|$)/i.test(voice.lang))) return;
        cleanup();
        voiceActive.current = true;
        setVoiceLoading(false);
        setVoiceEnabled(true);
        setVoiceError("");
        speak("Avisos hablados activados.");
      };
      const timer = window.setTimeout(() => {
        cleanup();
        setVoiceLoading(false);
        setVoiceEnabled(false);
        voiceActive.current = false;
        setVoiceError("El navegador no encontró una voz local en español. Reinícialo y vuelve a probar. En Windows instala Texto a voz desde Hora e idioma; en macOS descarga una voz en Accesibilidad > Contenido hablado; en Linux instala Speech Dispatcher y eSpeak NG.");
      }, 2500);
      cancelVoiceWait.current = cleanup;
      synthesizer.addEventListener("voiceschanged", checkVoices);
      checkVoices();
    } else {
      setVoiceError("Este navegador no admite avisos hablados.");
    }
  };

  const disableVoice = () => {
    cancelVoiceWait.current?.();
    voiceActive.current = false;
    setVoiceLoading(false);
    setVoiceEnabled(false);
    setVoiceError("");
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  };

  const disableSound = () => {
    audioActive.current = false;
    setAudioEnabled(false);
    setAudioError("");
    if (audio.current) void audio.current.suspend().catch((error: unknown) => {
      setAudioError(error instanceof Error ? `No se pudo pausar el sonido: ${error.message}` : "No se pudo pausar el sonido.");
    });
  };

  const all = Object.values(alerts).flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return <div className="notification-menu" ref={panelRef}>
    <button type="button" className="icon-button notification-button" aria-label={`Notificaciones${unread.size ? `, ${unread.size} sin leer` : ""}`} aria-expanded={open} aria-controls="notification-panel" onClick={() => setOpen((value) => !value)}>
      <Bell size={18} />{unread.size > 0 && <span className="notification-badge">{unread.size > 99 ? "99+" : unread.size}</span>}
    </button>
    <section className="notification-panel" id="notification-panel" aria-label="Notificaciones" hidden={!open}>
      <header><div><h2>Notificaciones</h2><p>{unread.size} sin leer · {all.length} activas</p></div><button type="button" onClick={() => setUnread(new Set())} disabled={!unread.size}>Marcar leídas</button></header>
      <div className="notification-permissions">
        <button type="button" className="button button-light" onClick={enableAlerts}><Volume2 size={15} /> {audioEnabled ? "Probar sonido" : "Activar sonido y avisos"}</button>
        {audioEnabled && <button type="button" className="notification-mute" onClick={disableSound}>Desactivar sonido</button>}
        <button type="button" className="notification-mute" onClick={voiceEnabled || voiceLoading ? disableVoice : enableVoice}>{voiceLoading ? "Cancelar activación de voz" : voiceEnabled ? "Desactivar avisos hablados" : "Activar avisos hablados"}</button>
        <small>{voiceEnabled ? "Avisos hablados activos en esta pestaña con una voz local." : voiceLoading ? "Buscando una voz local en español." : "Avisos hablados desactivados en esta pestaña."} {browserStatus === "granted" ? "Avisos del navegador activos en segundo plano." : browserStatus === "denied" ? "Avisos del navegador bloqueados; cambia el permiso en el navegador." : browserStatus === "unsupported" ? "Avisos del navegador no disponibles; usa HTTPS o localhost." : "Al activar el sonido se solicitará permiso para avisos del navegador."}</small>
        {(audioError || voiceError || browserError) && <p className="form-error" role="alert">{audioError || voiceError || browserError}</p>}
      </div>
      {syncError && <p className="form-error" role="alert">{syncError}</p>}
      {floorError && <p className="form-error" role="alert">{floorError}</p>}
      {inventoryError && <p className="form-error" role="alert">{inventoryError}</p>}
      {!floorError && !floorsReady && (canFloor || canOrders || canPayments) && <p className="notification-empty">Esperando información de los pisos para actualizar llamadas y accesos.</p>}
      {Object.values(errors).map((error) => error && <p key={error} className="form-error" role="alert">{error}</p>)}
      <div className="notification-list">
        {all.length === 0 ? <p className="notification-empty">No hay avisos activos.</p> : all.slice(0, 40).map((item) => <button type="button" className={`notification-item ${unread.has(item.id) ? "unread" : ""}`} key={item.id} onClick={() => {
          setUnread((current) => { const next = new Set(current); next.delete(item.id); return next; });
          onNavigate(item.section);
          setOpen(false);
        }}>
          <span><strong>{item.title}</strong>{unread.has(item.id) && <i>Nuevo</i>}<small>{item.detail}</small></span><time>{new Date(item.createdAt).toLocaleString("es-CR")}</time>
        </button>)}
        {all.length > 40 && <p className="notification-empty">Se muestran las 40 notificaciones más recientes.</p>}
      </div>
    </section>
  </div>;
}

export default NotificationsBell;
