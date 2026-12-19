import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Building2, Calculator, DollarSign, ImagePlus, LockKeyhole, LogOut, Printer, RefreshCw, Save, ShieldCheck, Sparkles, Trash2, Wifi } from "lucide-react";
import { dashboardRequest, dashboardUpload, fetchBusinessProfile, fetchCurrencySettings, type BusinessProfile, type CurrencySettings } from "../app/api";
import { DEFAULT_THEME_PALETTE, normalizeThemePalette, type ThemePalette } from "../app/themePalette";
import ThemePaletteSettings from "./ThemePaletteSettings";

type Props = {
  csrfToken: string;
  lanEnabled: boolean;
  lanUrl: string;
  httpsEnabled: boolean;
  canEditBusiness: boolean;
  onCurrencySettingsChange: (settings: CurrencySettings) => void;
  onBusinessNameChange: (name: string) => void;
  onBusinessLogoChange: (logoUrl: string) => void;
  onPrintSettingsChange: (paperWidth: BusinessProfile["receiptPaperWidth"]) => void;
  onThemePaletteChange: (palette: ThemePalette) => void;
  onPosLiquidGlassChange: (enabled: boolean) => void;
  onLogout: () => void;
};

function BusinessSettings({ csrfToken, lanEnabled, lanUrl, httpsEnabled, canEditBusiness, onCurrencySettingsChange, onBusinessNameChange, onBusinessLogoChange, onPrintSettingsChange, onThemePaletteChange, onPosLiquidGlassChange, onLogout }: Props) {
  const [settingsSection, setSettingsSection] = useState<"business" | "billing" | "appearance" | "security">("business");
  const [profile, setProfile] = useState<BusinessProfile>({
    name: "",
    cedulaJuridica: "",
    address: "",
    phone: "",
    email: "",
    logoUrl: "",
    currency: "CRC",
    taxEnabled: false,
    taxRate: 13,
    serviceChargeEnabled: false,
    serviceChargeRate: 10,
    receiptPaperWidth: "80",
    receiptFooter: "",
    themePalette: DEFAULT_THEME_PALETTE,
    posLiquidGlass: true,
    requireGuestOrderApproval: true,
    requireCardRequestDetails: false,
  });
  const [loading, setLoading] = useState(true);
  const [savingBusiness, setSavingBusiness] = useState(false);
  const [savingGlass, setSavingGlass] = useState(false);
  const [glassMessage, setGlassMessage] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [businessMessage, setBusinessMessage] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [error, setError] = useState("");
  const [currencySettings, setCurrencySettings] = useState<CurrencySettings>({
    currency: "CRC",
    usdExchangeRate: null,
    exchangeRateSource: "bank",
    exchangeRateUpdatedAt: null,
    showUsdEquivalent: false,
    exchangeRateError: "",
  });
  const [manualRate, setManualRate] = useState("");
  const [savingCurrency, setSavingCurrency] = useState(false);
  const [currencyMessage, setCurrencyMessage] = useState("");
  const [currencyError, setCurrencyError] = useState("");

  useEffect(() => {
    let active = true;
    fetchBusinessProfile(csrfToken)
      .then((result) => {
        if (active) setProfile({ ...result, themePalette: normalizeThemePalette(result.themePalette) });
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los datos.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [csrfToken]);

  useEffect(() => {
    let active = true;
    fetchCurrencySettings()
      .then((result) => {
        if (!active) return;
        setCurrencySettings(result);
        onCurrencySettingsChange(result);
        setManualRate(result.usdExchangeRate === null ? "" : String(result.usdExchangeRate));
        setCurrencyError(result.exchangeRateError);
      })
      .catch((requestError: unknown) => {
        if (active) setCurrencyError(requestError instanceof Error ? requestError.message : "No se pudo cargar el tipo de cambio.");
      });
    return () => { active = false; };
  }, [csrfToken, onCurrencySettingsChange]);

  const persistBusiness = async () => {
    setError("");
    setBusinessMessage("");
    setSavingBusiness(true);
    try {
      const saved = await dashboardRequest<BusinessProfile>("/api/business/", "PATCH", csrfToken, {
        name: profile.name,
        cedulaJuridica: profile.cedulaJuridica,
        address: profile.address,
        phone: profile.phone,
        email: profile.email,
        taxEnabled: profile.taxEnabled,
        taxRate: profile.taxRate,
        serviceChargeEnabled: profile.serviceChargeEnabled,
        serviceChargeRate: profile.serviceChargeRate,
        requireGuestOrderApproval: profile.requireGuestOrderApproval,
        requireCardRequestDetails: profile.requireCardRequestDetails,
        receiptPaperWidth: profile.receiptPaperWidth,
        receiptFooter: profile.receiptFooter,
      });
      setProfile(saved);
      onBusinessNameChange(saved.name);
      onBusinessLogoChange(saved.logoUrl);
      onPrintSettingsChange(saved.receiptPaperWidth);
      setBusinessMessage("Datos guardados en esta computadora.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron guardar los datos.");
    } finally {
      setSavingBusiness(false);
    }
  };

  const persistThemePalette = async (themePalette: ThemePalette) => {
    const saved = await dashboardRequest<BusinessProfile>("/api/business/", "PATCH", csrfToken, { themePalette });
    const normalizedPalette = normalizeThemePalette(saved.themePalette);
    setProfile((current) => ({ ...current, themePalette: normalizedPalette }));
    onThemePaletteChange(normalizedPalette);
  };

  const setGlassAppearance = async (enabled: boolean) => {
    setError("");
    setGlassMessage("");
    setSavingGlass(true);
    try {
      const saved = await dashboardRequest<BusinessProfile>("/api/business/", "PATCH", csrfToken, { posLiquidGlass: enabled });
      setProfile((current) => ({ ...current, posLiquidGlass: saved.posLiquidGlass }));
      onPosLiquidGlassChange(saved.posLiquidGlass);
      setGlassMessage("Apariencia del POS guardada para el negocio.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar la apariencia del POS.");
    } finally {
      setSavingGlass(false);
    }
  };

  const uploadLogo = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    setBusinessMessage("");
    setSavingBusiness(true);
    try {
      const body = new FormData();
      body.append("logo", file);
      const result = await dashboardUpload<{ logoUrl: string }>("/api/business/logo/", "POST", csrfToken, body);
      setProfile((current) => ({ ...current, logoUrl: result.logoUrl }));
      onBusinessLogoChange(result.logoUrl);
      setBusinessMessage("Logo guardado y aplicado en la aplicación.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el logo.");
    } finally {
      setSavingBusiness(false);
      event.target.value = "";
    }
  };

  const removeLogo = async () => {
    setError("");
    setBusinessMessage("");
    setSavingBusiness(true);
    try {
      await dashboardRequest("/api/business/logo/", "DELETE", csrfToken);
      setProfile((current) => ({ ...current, logoUrl: "" }));
      onBusinessLogoChange("");
      setBusinessMessage("Se restauró el logotipo de Mesa.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo quitar el logo.");
    } finally {
      setSavingBusiness(false);
    }
  };

  const saveBusiness = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void persistBusiness();
  };

  const saveCurrency = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCurrencyError("");
    setCurrencyMessage("");
    setSavingCurrency(true);
    try {
      const saved = await dashboardRequest<CurrencySettings>("/api/currency/", "PATCH", csrfToken, {
        showUsdEquivalent: currencySettings.showUsdEquivalent,
        exchangeRateSource: currencySettings.exchangeRateSource,
        manualRate: currencySettings.exchangeRateSource === "manual" ? Number(manualRate) : null,
      });
      setCurrencySettings(saved);
      onCurrencySettingsChange(saved);
      setManualRate(saved.usdExchangeRate === null ? "" : String(saved.usdExchangeRate));
      if (saved.exchangeRateError) setCurrencyError(saved.exchangeRateError);
      else setCurrencyMessage("Configuración monetaria guardada.");
    } catch (requestError) {
      setCurrencyError(requestError instanceof Error ? requestError.message : "No se pudo guardar la configuración monetaria.");
    } finally {
      setSavingCurrency(false);
    }
  };

  const refreshExchangeRate = async () => {
    setCurrencyError("");
    setCurrencyMessage("");
    setSavingCurrency(true);
    try {
      const updated = await dashboardRequest<CurrencySettings>("/api/currency/", "POST", csrfToken);
      setCurrencySettings(updated);
      onCurrencySettingsChange(updated);
      setManualRate(updated.usdExchangeRate === null ? "" : String(updated.usdExchangeRate));
      setCurrencyMessage("Tipo de cambio oficial actualizado.");
    } catch (requestError) {
      setCurrencyError(requestError instanceof Error ? requestError.message : "No se pudo actualizar el tipo de cambio.");
    } finally {
      setSavingCurrency(false);
    }
  };

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setPasswordMessage("");
    setSavingPassword(true);
    try {
      await dashboardRequest("/api/auth/password/", "POST", csrfToken, { currentPassword, newPassword, confirmation });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmation("");
      setPasswordMessage("La contraseña se actualizó correctamente.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cambiar la contraseña.");
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="page-content settings-page">
      <div className="page-heading"><div><div className="eyebrow">PERSONALIZA Y PROTEGE TU ESPACIO</div><h1>Datos del negocio</h1><p>Actualiza la información que verá tu equipo y protege el acceso al panel.</p></div><button className="button button-light" onClick={onLogout}><LogOut size={15} /> Cerrar sesión</button></div>
      {error && <div className="settings-error" role="alert">{error}</div>}
      {loading ? <div className="settings-loading">Cargando configuración…</div> : <>
      <nav className="settings-section-nav" aria-label="Secciones de datos del negocio">
        {([
          ["business", "Restaurante"],
          ["billing", "Cobros y comprobantes"],
          ["appearance", "Apariencia"],
          ["security", "Seguridad y red"],
        ] as const).map(([id, label]) => <button key={id} type="button" className={`button ${settingsSection === id ? "button-dark" : "button-light"}`} aria-pressed={settingsSection === id} onClick={() => setSettingsSection(id)}>{label}</button>)}
      </nav>
      <div className="settings-grid">
        <section className="settings-card" hidden={settingsSection !== "business"}>
          <div className="settings-card-heading"><span className="settings-card-icon"><Building2 size={18} /></span><div><h2>Información del restaurante</h2><p>Estos datos se guardan en la base local del restaurante.</p></div></div>
          <form className="settings-form" onSubmit={saveBusiness}>
            <label>Nombre del negocio<input disabled={!canEditBusiness} maxLength={100} value={profile.name} onChange={(event) => setProfile((current) => ({ ...current, name: event.target.value }))} required /></label>
            <label>Cédula jurídica<input disabled={!canEditBusiness} inputMode="numeric" maxLength={20} value={profile.cedulaJuridica} onChange={(event) => setProfile((current) => ({ ...current, cedulaJuridica: event.target.value }))} placeholder="3-101-123456" /><small>Identificación del emisor para preparar los comprobantes. Se requieren 10 dígitos; la factura electrónica de Hacienda aún no está conectada.</small></label>
            <label>Dirección<input disabled={!canEditBusiness} maxLength={240} value={profile.address} onChange={(event) => setProfile((current) => ({ ...current, address: event.target.value }))} placeholder="Calle, número, ciudad" /></label>
            <div className="settings-form-row"><label>Teléfono<input disabled={!canEditBusiness} type="tel" maxLength={32} value={profile.phone} onChange={(event) => setProfile((current) => ({ ...current, phone: event.target.value }))} placeholder="+52 ..." /></label><label>Correo<input disabled={!canEditBusiness} type="email" maxLength={254} value={profile.email} onChange={(event) => setProfile((current) => ({ ...current, email: event.target.value }))} placeholder="hola@restaurante.com" /></label></div>
            <label>Moneda base<input value="CRC · Colón costarricense" readOnly aria-readonly="true" /></label>
            <div className="business-logo-setting">
              <span>Logo de la aplicación</span>
              <div className="business-logo-controls">
                <div className="business-logo-preview">{profile.logoUrl ? <img src={profile.logoUrl} alt={`Logo de ${profile.name}`} /> : <span>mesa.</span>}</div>
                {canEditBusiness && <div>
                  <label className="button button-light button-small business-logo-upload"><ImagePlus size={14} /> Subir logo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void uploadLogo(event)} disabled={savingBusiness} /></label>
                  {profile.logoUrl && <button className="button button-light button-small" type="button" onClick={() => void removeLogo()} disabled={savingBusiness}><Trash2 size={13} /> Restaurar Mesa</button>}
                  <small>PNG, JPG o WEBP · máximo 5 MB. Se mostrará en el dashboard, menú QR e impresiones.</small>
                </div>}
              </div>
            </div>
            {businessMessage && <div className="settings-success" role="status">{businessMessage}</div>}
            {canEditBusiness && <button className="button button-dark" disabled={savingBusiness}><Save size={15} /> {savingBusiness ? "Guardando..." : "Guardar datos"}</button>}
          </form>
        </section>

        <div className="settings-stack" hidden={settingsSection === "business"}>
          <div hidden={settingsSection !== "appearance"}>
            <section className="settings-card">
              <div className="settings-card-heading"><span className="settings-card-icon"><Sparkles size={18} /></span><div><h2>Apariencia del POS</h2><p>El efecto se comparte con los dispositivos del negocio.</p></div></div>
              <label className="settings-charge-toggle"><input type="checkbox" checked={profile.posLiquidGlass} disabled={!canEditBusiness || savingGlass} onChange={(event) => void setGlassAppearance(event.target.checked)} /><span><strong>Liquid Glass flotante</strong><small>Aplica vidrio translúcido y animaciones al punto de venta.</small></span></label>
              {glassMessage && <div className="settings-success" role="status">{glassMessage}</div>}
            </section>
            <ThemePaletteSettings value={profile.themePalette} disabled={!canEditBusiness} onSave={persistThemePalette} />
          </div>
          <section className="settings-card" hidden={settingsSection !== "billing"}>
            <div className="settings-card-heading"><span className="settings-card-icon network"><Printer size={18} /></span><div><h2>Impresión y comprobantes</h2><p>Configura el ancho de papel y el mensaje final. El sistema operativo permite seleccionar la impresora al imprimir.</p></div></div>
            <form className="settings-form" onSubmit={saveBusiness}>
              <label>Ancho del papel<select value={profile.receiptPaperWidth} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, receiptPaperWidth: event.target.value as BusinessProfile["receiptPaperWidth"] }))}><option value="58">Térmico · 58 mm</option><option value="80">Térmico · 80 mm</option><option value="a4">Hoja · A4</option></select></label>
              <label>Mensaje al pie de los comprobantes<textarea rows={3} maxLength={240} value={profile.receiptFooter} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, receiptFooter: event.target.value }))} placeholder="Gracias por su visita" /></label>
              {businessMessage && <div className="settings-success" role="status">{businessMessage}</div>}
              {canEditBusiness && <button className="button button-dark" type="submit" disabled={savingBusiness}><Save size={15} /> Guardar impresión</button>}
              {!canEditBusiness && <p className="network-tip">Necesitas permiso para modificar la configuración de impresión.</p>}
            </form>
          </section>

          <section className="settings-card" hidden={settingsSection !== "security"}>
            <div className="settings-card-heading"><span className="settings-card-icon security"><ShieldCheck size={18} /></span><div><h2>Seguridad de pedidos QR</h2><p>Controla la aprobación del acceso al menú y de los pedidos enviados desde los códigos QR.</p></div></div>
            <form className="settings-form" onSubmit={saveBusiness}>
              <label className="settings-charge-toggle"><input type="checkbox" checked={profile.requireGuestOrderApproval} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, requireGuestOrderApproval: event.target.checked }))} /><span><strong>Solicitar aprobación del mesero</strong><small>Con la opción activa, el cliente no verá el menú hasta que se apruebe su acceso; además, los pedidos QR quedarán pendientes de revisión en el plano.</small></span></label>
              <label className="settings-charge-toggle"><input type="checkbox" checked={profile.requireCardRequestDetails} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, requireCardRequestDetails: event.target.checked }))} /><span><strong>Exigir autorización y marca del datáfono</strong><small>Solo para solicitudes de cobro con tarjeta. Desactívalo para confirmar sin ingresar datos después de cobrar.</small></span></label>
              {businessMessage && <div className="settings-success" role="status">{businessMessage}</div>}
              {canEditBusiness && <button className="button button-dark" type="submit" disabled={savingBusiness}><Save size={15} /> {savingBusiness ? "Guardando..." : "Guardar seguridad"}</button>}
              {!canEditBusiness && <p className="network-tip">Necesitas permiso para modificar esta configuración.</p>}
            </form>
          </section>

          <section className="settings-card" hidden={settingsSection !== "billing"}>
            <div className="settings-card-heading"><span className="settings-card-icon pricing"><DollarSign size={18} /></span><div><h2>Moneda y tipo de cambio</h2><p>Los precios se guardan en colones; el equivalente en dólares es solo informativo.</p></div></div>
            <form className="settings-form" onSubmit={(event) => void saveCurrency(event)}>
              <label className="settings-charge-toggle"><input type="checkbox" checked={currencySettings.showUsdEquivalent} disabled={!canEditBusiness} onChange={(event) => setCurrencySettings((current) => ({ ...current, showUsdEquivalent: event.target.checked }))} /><span><strong>Mostrar equivalencia en dólares</strong><small>Conservar el colón como moneda base en toda la aplicación.</small></span></label>
              <label>Fuente del tipo de cambio<select value={currencySettings.exchangeRateSource} disabled={!canEditBusiness} onChange={(event) => setCurrencySettings((current) => ({ ...current, exchangeRateSource: event.target.value === "manual" ? "manual" : "bank" }))}><option value="bank">Automática · tipo de compra del Banco Central</option><option value="manual">Ingresar manualmente</option></select></label>
              {currencySettings.exchangeRateSource === "manual" ? <label>Colones por dólar<input type="number" min="0.0001" max="100000" step="0.0001" value={manualRate} disabled={!canEditBusiness} onChange={(event) => setManualRate(event.target.value)} required /></label> : <div className="currency-rate-status"><strong>{currencySettings.usdExchangeRate ? `₡${currencySettings.usdExchangeRate.toFixed(4)} por USD` : "Tipo de cambio aún no disponible"}</strong><span>{currencySettings.exchangeRateUpdatedAt ? `Actualizado ${new Date(currencySettings.exchangeRateUpdatedAt).toLocaleString("es-CR")}` : "Se consulta automáticamente al servicio oficial."}</span></div>}
              {currencyError && <p className="settings-error" role="alert">{currencyError}</p>}
              {currencyMessage && <div className="settings-success" role="status">{currencyMessage}</div>}
              {canEditBusiness && <div className="currency-actions"><button className="button button-dark" type="submit" disabled={savingCurrency}><Save size={15} /> {savingCurrency ? "Guardando..." : "Guardar moneda"}</button>{currencySettings.exchangeRateSource === "bank" && <button className="button button-light" type="button" onClick={() => void refreshExchangeRate()} disabled={savingCurrency}><RefreshCw size={15} /> Actualizar ahora</button>}</div>}
              {!canEditBusiness && <p className="network-tip">Necesitas permiso para modificar la moneda y el tipo de cambio.</p>}
            </form>
          </section>

          <section className="settings-card" hidden={settingsSection !== "billing"}>
            <div className="settings-card-heading"><span className="settings-card-icon pricing"><Calculator size={18} /></span><div><h2>Impuestos y servicio</h2><p>Los porcentajes se aplican al subtotal y quedan guardados en cada pedido.</p></div></div>
            <form className="settings-form" onSubmit={saveBusiness}>
              <label className="settings-charge-toggle"><input type="checkbox" checked={profile.taxEnabled} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, taxEnabled: event.target.checked }))} /><span><strong>Calcular IVA</strong><small>Agregar IVA al cobro de mesas y mostrador.</small></span></label>
              <label>IVA (%)<input type="number" min="0" max="100" step="0.01" required value={profile.taxRate} disabled={!canEditBusiness || !profile.taxEnabled} onChange={(event) => setProfile((current) => ({ ...current, taxRate: Number(event.target.value) }))} /></label>
              <label className="settings-charge-toggle"><input type="checkbox" checked={profile.serviceChargeEnabled} disabled={!canEditBusiness} onChange={(event) => setProfile((current) => ({ ...current, serviceChargeEnabled: event.target.checked }))} /><span><strong>Calcular servicio a la mesa</strong><small>Aplicarlo también a ventas de mostrador.</small></span></label>
              <label>Servicio (%)<input type="number" min="0" max="100" step="0.01" required value={profile.serviceChargeRate} disabled={!canEditBusiness || !profile.serviceChargeEnabled} onChange={(event) => setProfile((current) => ({ ...current, serviceChargeRate: Number(event.target.value) }))} /></label>
              {businessMessage && <div className="settings-success" role="status">{businessMessage}</div>}
              {canEditBusiness && <button className="button button-dark" type="submit" disabled={savingBusiness}><Save size={15} /> {savingBusiness ? "Guardando..." : "Guardar cargos"}</button>}
              {!canEditBusiness && <p className="network-tip">Necesitas permiso para modificar los datos del negocio.</p>}
            </form>
          </section>

          <section className="settings-card" hidden={settingsSection !== "security"}>
            <div className="settings-card-heading"><span className="settings-card-icon security"><LockKeyhole size={18} /></span><div><h2>Contraseña del dashboard</h2><p>Mínimo 12 caracteres. Nunca se muestra ni se guarda en texto plano.</p></div></div>
            <form className="settings-form" onSubmit={savePassword}>
              <label>Contraseña actual<input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>
              <label>Nueva contraseña<input type="password" autoComplete="new-password" minLength={12} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label>
              <label>Confirmar nueva contraseña<input type="password" autoComplete="new-password" minLength={12} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required /></label>
              {passwordMessage && <div className="settings-success" role="status">{passwordMessage}</div>}
              <button className="button button-dark" disabled={savingPassword}>{savingPassword ? "Actualizando..." : "Cambiar contraseña"}</button>
            </form>
          </section>

          <section className="settings-card network-card" hidden={settingsSection !== "security"}>
            <div className="settings-card-heading"><span className="settings-card-icon network"><Wifi size={18} /></span><div><h2>Seguridad de red</h2><p>Estado de esta instancia</p></div></div>
            <div className="security-status"><ShieldCheck size={16} /><div><strong>Dashboard requiere contraseña</strong><span>Acceso con sesión segura, protección CSRF y bloqueo temporal tras varios intentos fallidos.</span></div></div>
            <div className="security-status"><LockKeyhole size={16} /><div><strong>{lanEnabled ? `Red local habilitada con ${httpsEnabled ? "HTTPS" : "HTTP"}` : "Solo esta computadora"}</strong><span>{lanEnabled && httpsEnabled ? "El servidor cifra el tráfico en la red privada." : lanEnabled ? "El menú QR y la app de mesera usan HTTP sin cifrado. La app móvil solo expone pedidos; caja y administración siguen restringidas." : "Al iniciar Mesa en una red Wi‑Fi privada, se habilitarán el menú QR y la app de mesera."}</span></div></div>
            {lanEnabled && httpsEnabled && <div className="security-status"><LockKeyhole size={16} /><div><strong>Confiar en el certificado local</strong><span>Al iniciar Mesa puedes autorizar la instalación de su CA en esta computadora. Los teléfonos requieren instalarla por separado: busca el archivo público ca-certificate.cer en %LOCALAPPDATA%\Mesa\tls (Windows), ~/Library/Application Support/Mesa/tls (macOS) o ~/.local/share/Mesa/tls (Linux) y transfiérelo de forma segura a tus dispositivos. En iPhone también activa la confianza total en Ajustes de confianza de los certificados. Reinicia el navegador y usa el QR actual.</span><span>Una CA confiable puede validar otros sitios: úsala solo en equipos propios y protege sus claves. Nunca compartas ca-private-key.pem ni private-key.pem. Si el aviso continúa, consulta las instrucciones de instalación; no lo ignores.</span></div></div>}
            {lanEnabled && lanUrl && <div className="security-status"><Wifi size={16} /><div><strong>App móvil de mesera</strong><span>En la misma Wi‑Fi, abre <a href={`${lanUrl}/waiter`} target="_blank" rel="noreferrer">{lanUrl}/waiter</a>. Asigna a la cuenta permisos de ver y administrar pedidos.</span></div></div>}
            <div className="security-status"><Wifi size={16} /><div><strong>Acceso para cocina</strong><span>El cocinero inicia sesión con su usuario y contraseña en <a href={`${lanEnabled && lanUrl ? lanUrl : ""}/kitchen`} target="_blank" rel="noreferrer">{lanEnabled && lanUrl ? lanUrl : window.location.origin}/kitchen</a>. Asígnale los permisos «Ver la comanda de cocina» y «Actualizar el estado de productos de cocina».</span></div></div>
            <p className="network-tip">Usa únicamente una Wi‑Fi privada con contraseña; HTTP no protege la contraseña ni la sesión frente a otros usuarios de esa red. No expongas Mesa a Internet.</p>
          </section>
        </div>
      </div></>}
    </div>
  );
}

export default BusinessSettings;
