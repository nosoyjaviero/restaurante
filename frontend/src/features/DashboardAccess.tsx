import { useState, type FormEvent } from "react";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import { dashboardRequest, type DashboardAuthStatus } from "../app/api";
import BrandLogo from "../app/BrandLogo";

type Props = {
  status: DashboardAuthStatus;
  mode?: "dashboard" | "kitchen" | "waiter";
  businessName: string;
  logoUrl: string;
  onAuthenticated: () => void;
};

function DashboardAccess({ status, mode = "dashboard", businessName, logoUrl, onAuthenticated }: Props) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (!status.configured) {
        await dashboardRequest("/api/auth/setup/", "POST", status.csrfToken, { password, confirmation });
      } else {
        await dashboardRequest("/api/auth/login/", "POST", status.csrfToken, { username, password });
      }
      onAuthenticated();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo validar la contraseña.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="access-page">
      <section className="access-card">
        <a className="brand access-brand" href="/"><BrandLogo logoUrl={logoUrl} businessName={businessName} />{!logoUrl && <span className="brand-name">mesa<span>.</span></span>}</a>
        <div className="access-icon"><LockKeyhole size={21} /></div>
        <span className="eyebrow">{status.configured ? "ACCESO PROTEGIDO" : "CONFIGURACIÓN INICIAL"}</span>
        <h1>{status.configured ? mode === "kitchen" ? "Entrar a cocina" : "Bienvenida de vuelta" : "Protege tu negocio"}</h1>
        <p>{status.configured ? mode === "kitchen" ? "Ingresa el usuario y la contraseña asignados por el administrador para ver las comandas." : "Ingresa la contraseña del dashboard para continuar." : "Crea una contraseña para proteger el panel del restaurante. Usa al menos 12 caracteres."}</p>
        <form onSubmit={submit} className="access-form">
          {status.configured && <label>Usuario<input autoFocus autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>}
          <label>Contraseña<input autoFocus={!status.configured} type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} autoComplete={status.configured ? "current-password" : "new-password"} required /></label>
          {!status.configured && <label>Confirmar contraseña<input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} minLength={12} autoComplete="new-password" required /></label>}
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="button button-dark" disabled={busy}>{busy ? "Verificando..." : status.configured ? "Entrar al dashboard" : "Crear contraseña"}</button>
        </form>
        {mode === "dashboard" && status.configured && <a className="access-workspace-link" href="/kitchen">¿Eres parte de cocina? Abrir acceso de cocina</a>}
        <div className="access-security-note"><ShieldCheck size={16} /><span>{mode === "waiter" ? "App móvil de pedidos. Usa solo la Wi‑Fi privada del restaurante: HTTP no cifra tu contraseña ni esta sesión." : mode === "kitchen" ? "Este acceso muestra únicamente la comanda de cocina según los permisos de tu cuenta." : "El menú público del QR no muestra ni da acceso a este panel. En la primera configuración, usa esta computadora."}</span></div>
      </section>
    </main>
  );
}

export default DashboardAccess;
