import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Pencil, Plus, Shield, UserRound, UserRoundX } from "lucide-react";
import { dashboardRequest } from "../app/api";

type StaffUser = {
  id: number;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  isSuperuser: boolean;
  isCurrentUser: boolean;
  roles: string[];
};
type StaffRole = { id: number; name: string; permissions: string[] };
type CapabilityGroup = { key: string; label: string; permissions: { codename: string; label: string }[] };
type StaffData = { users: StaffUser[]; roles: StaffRole[]; capabilities: CapabilityGroup[]; assignablePermissions: string[]; canManage: boolean };
type UserDraft = { username: string; email: string; firstName: string; lastName: string; password: string; roleIds: number[]; isActive: boolean };

const emptyUser: UserDraft = { username: "", email: "", firstName: "", lastName: "", password: "", roleIds: [], isActive: true };

function StaffManagement({ csrfToken }: { csrfToken: string }) {
  const [data, setData] = useState<StaffData | null>(null);
  const [tab, setTab] = useState<"users" | "roles">("users");
  const [userDraft, setUserDraft] = useState<UserDraft>(emptyUser);
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [roleDraft, setRoleDraft] = useState({ name: "", permissions: [] as string[] });
  const [editingRoleId, setEditingRoleId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const loadData = async () => {
    try {
      setData(await dashboardRequest<StaffData>("/api/staff/", "GET", csrfToken));
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el personal.");
    }
  };

  useEffect(() => { void loadData(); }, [csrfToken]);

  const roleIdsByName = useMemo(() => new Map(data?.roles.map((role) => [role.name, role.id]) ?? []), [data?.roles]);

  const applyRolePreset = (name: string, permission: string) => {
    if (!data?.assignablePermissions.includes(permission)) return;
    setEditingRoleId(null);
    setRoleDraft({ name, permissions: [permission] });
    setError("");
    setNotice(`Plantilla «${name}» lista; guarda el rol para poder asignarlo a un usuario.`);
  };

  const saveUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data?.canManage) return;
    setBusy(true);
    setError("");
    setNotice("");
    const body = { ...userDraft, password: userDraft.password || undefined };
    try {
      await dashboardRequest(
        editingUserId ? `/api/staff/users/${editingUserId}/` : "/api/staff/users/",
        editingUserId ? "PATCH" : "POST",
        csrfToken,
        body,
      );
      setUserDraft(emptyUser);
      setEditingUserId(null);
      setNotice(editingUserId ? "Usuario actualizado." : "Usuario creado.");
      await loadData();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el usuario.");
    } finally {
      setBusy(false);
    }
  };

  const editUser = (user: StaffUser) => {
    setEditingUserId(user.id);
    setUserDraft({
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      password: "",
      roleIds: user.roles.map((role) => roleIdsByName.get(role)).filter((id): id is number => id !== undefined),
      isActive: user.isActive,
    });
  };

  const saveRole = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data?.canManage) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await dashboardRequest(
        editingRoleId ? `/api/staff/roles/${editingRoleId}/` : "/api/staff/roles/",
        editingRoleId ? "PATCH" : "POST",
        csrfToken,
        roleDraft,
      );
      setRoleDraft({ name: "", permissions: [] });
      setEditingRoleId(null);
      setNotice(editingRoleId ? "Rol actualizado." : "Rol creado.");
      await loadData();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el rol.");
    } finally {
      setBusy(false);
    }
  };

  const deleteRole = async (roleId: number) => {
    if (!window.confirm("¿Eliminar este rol? Los usuarios deben dejar de usarlo primero.")) return;
    setBusy(true);
    setError("");
    try {
      await dashboardRequest(`/api/staff/roles/${roleId}/`, "DELETE", csrfToken);
      if (editingRoleId === roleId) {
        setEditingRoleId(null);
        setRoleDraft({ name: "", permissions: [] });
      }
      setNotice("Rol eliminado.");
      await loadData();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo eliminar el rol.");
    } finally {
      setBusy(false);
    }
  };

  if (!data && !error) return <div className="page-content"><p className="settings-loading">Cargando usuarios y permisos…</p></div>;

  return (
    <div className="page-content staff-page">
      <div className="page-heading">
        <div><div className="eyebrow">EQUIPO Y ACCESOS</div><h1>Gestión de usuarios</h1><p>Administra el personal y configura a qué áreas puede entrar cada rol.</p></div>
        {data?.canManage && <button className="button button-dark" onClick={() => { setTab("users"); setEditingUserId(null); setUserDraft(emptyUser); }}><Plus size={15} /> Nuevo usuario</button>}
      </div>
      <div className="staff-tabs" role="tablist" aria-label="Administración del equipo">
        <button role="tab" aria-selected={tab === "users"} className={tab === "users" ? "selected" : ""} onClick={() => setTab("users")}><UserRound size={15} /> Usuarios</button>
        <button role="tab" aria-selected={tab === "roles"} className={tab === "roles" ? "selected" : ""} onClick={() => setTab("roles")}><Shield size={15} /> Roles y permisos</button>
      </div>
      {data && !data.canManage && <div className="staff-permission-notice" role="note">Tu cuenta puede consultar el personal, pero no crear usuarios ni roles. El administrador debe asignarte «Administrar usuarios y roles».</div>}
      {error && <div className="settings-error" role="alert">{error}</div>}
      {notice && <div className="settings-success" role="status">{notice}</div>}

      {tab === "users" && <div className={`staff-grid ${data?.canManage ? "" : "read-only"}`}>
        <section className="settings-card staff-list-card">
          <div className="settings-card-heading"><span className="settings-card-icon"><UserRound size={17} /></span><div><h2>Personal del restaurante</h2><p>Las cuentas inactivas no pueden iniciar sesión.</p></div></div>
          <div className="staff-user-list">
            {data?.users.map((user) => <article className={`staff-user-row ${!user.isActive ? "inactive" : ""}`} key={user.id}>
              <span className="staff-avatar">{user.firstName ? user.firstName[0].toLocaleUpperCase() : user.username[0].toLocaleUpperCase()}</span>
              <div className="staff-user-info"><strong>{user.firstName || user.lastName ? `${user.firstName} ${user.lastName}`.trim() : user.username}{user.isCurrentUser && <small> · Tú</small>}</strong><span>@{user.username} · {user.email || "Sin correo"}</span><small>{user.isSuperuser ? "Administrador principal" : user.roles.length ? user.roles.join(", ") : "Sin rol asignado"}</small></div>
              <span className={`staff-status ${user.isActive ? "active" : ""}`}>{user.isActive ? "Activo" : "Inactivo"}</span>
              {data?.canManage && <button className="icon-button" aria-label={`Editar ${user.username}`} onClick={() => editUser(user)}><Pencil size={15} /></button>}
            </article>)}
            {!data?.users.length && <p className="staff-empty">Todavía no hay usuarios del equipo.</p>}
          </div>
        </section>

        {data?.canManage && <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-card-icon"><Pencil size={17} /></span><div><h2>{editingUserId ? "Editar usuario" : "Crear usuario"}</h2><p>El usuario iniciará sesión con su propio nombre y contraseña.</p></div></div>
          <form className="settings-form" onSubmit={saveUser}>
            <label>Nombre de usuario<input autoComplete="off" value={userDraft.username} onChange={(event) => setUserDraft({ ...userDraft, username: event.target.value })} required /></label>
            <div className="settings-form-row"><label>Nombre<input value={userDraft.firstName} onChange={(event) => setUserDraft({ ...userDraft, firstName: event.target.value })} /></label><label>Apellido<input value={userDraft.lastName} onChange={(event) => setUserDraft({ ...userDraft, lastName: event.target.value })} /></label></div>
            <label>Correo electrónico<input type="email" autoComplete="email" value={userDraft.email} onChange={(event) => setUserDraft({ ...userDraft, email: event.target.value })} /></label>
            <label>{editingUserId ? "Nueva contraseña (opcional)" : "Contraseña temporal"}<input type="password" autoComplete="new-password" minLength={12} value={userDraft.password} onChange={(event) => setUserDraft({ ...userDraft, password: event.target.value })} required={!editingUserId} /><small className="staff-field-hint">Debe tener al menos 12 caracteres.</small></label>
            <fieldset className="staff-role-choice"><legend>Roles asignados</legend>{data?.users.find((user) => user.id === editingUserId)?.isSuperuser ? <small>El administrador principal tiene acceso completo al panel.</small> : <>{data?.roles.map((role) => <label key={role.id}><input type="checkbox" checked={userDraft.roleIds.includes(role.id)} onChange={(event) => setUserDraft({ ...userDraft, roleIds: event.target.checked ? [...userDraft.roleIds, role.id] : userDraft.roleIds.filter((id) => id !== role.id) })} />{role.name}</label>)}{!data?.roles.length && <small>Primero crea un rol Mesero o Cocinero en «Roles y permisos» y luego asígnalo aquí.</small>}</>}</fieldset>
            {editingUserId && <label className="staff-active-toggle"><input type="checkbox" checked={userDraft.isActive} disabled={data?.users.find((user) => user.id === editingUserId)?.isCurrentUser} onChange={(event) => setUserDraft({ ...userDraft, isActive: event.target.checked })} /> Cuenta activa</label>}
            <div className="staff-form-actions"><button className="button button-dark" disabled={busy}>{busy ? "Guardando…" : editingUserId ? "Guardar cambios" : "Crear usuario"}</button>{editingUserId && <button type="button" className="button button-light" onClick={() => { setEditingUserId(null); setUserDraft(emptyUser); }}>Cancelar</button>}</div>
          </form>
        </section>}
      </div>}

      {tab === "roles" && <div className={`staff-grid staff-role-grid ${data?.canManage ? "" : "read-only"}`}>
        <section className="settings-card staff-list-card">
          <div className="settings-card-heading"><span className="settings-card-icon security"><Shield size={17} /></span><div><h2>Roles del equipo</h2><p>Un rol define las áreas y acciones habilitadas.</p></div></div>
          <div className="staff-role-list">
            {data?.roles.map((role) => <article className="staff-role-row" key={role.id}><div><strong>{role.name}</strong><span>{role.permissions.length} permisos asignados</span></div>{data?.canManage && <><button className="icon-button" aria-label={`Editar rol ${role.name}`} onClick={() => { setEditingRoleId(role.id); setRoleDraft({ name: role.name, permissions: role.permissions }); }}><Pencil size={15} /></button><button className="icon-button delete-button" aria-label={`Eliminar rol ${role.name}`} onClick={() => void deleteRole(role.id)} disabled={busy}><UserRoundX size={15} /></button></>}</article>)}
            {!data?.roles.length && <p className="staff-empty">Crea roles como Mesero, Cocina o Gerente y selecciona sus permisos.</p>}
            {data?.canManage && <button className="button button-outline add-table-button" onClick={() => { setEditingRoleId(null); setRoleDraft({ name: "", permissions: [] }); }}><Plus size={15} /> Crear rol</button>}
          </div>
        </section>
        {data?.canManage && <section className="settings-card">
          <div className="settings-card-heading"><span className="settings-card-icon security"><Shield size={17} /></span><div><h2>{editingRoleId ? "Editar permisos del rol" : "Nuevo rol"}</h2><p>Solo puedes conceder permisos que tu propia cuenta tiene.</p></div></div>
          <form className="settings-form" onSubmit={saveRole}>
            <label>Nombre del rol<input value={roleDraft.name} onChange={(event) => setRoleDraft({ ...roleDraft, name: event.target.value })} required /></label>
            {!editingRoleId && <div className="staff-role-presets"><span>Plantillas rápidas</span><button type="button" className="button button-outline" disabled={!data?.assignablePermissions.includes("manage_orders")} onClick={() => applyRolePreset("Mesero", "manage_orders")}>Mesero</button><button type="button" className="button button-outline" disabled={!data?.assignablePermissions.includes("manage_kitchen")} onClick={() => applyRolePreset("Cocinero", "manage_kitchen")}>Cocinero</button>{(!data?.assignablePermissions.includes("manage_orders") || !data?.assignablePermissions.includes("manage_kitchen")) && <small>Solo puedes usar las plantillas para permisos que tu cuenta tenga asignados.</small>}</div>}
            <div className="permission-groups">{data?.capabilities.map((group) => {
              const assignable = group.permissions.filter((permission) => data.assignablePermissions.includes(permission.codename));
              if (!assignable.length) return null;
              return <fieldset className="permission-group" key={group.key}><legend>{group.label}</legend>{assignable.map((permission) => <label key={permission.codename}><input type="checkbox" checked={roleDraft.permissions.includes(permission.codename)} onChange={(event) => setRoleDraft({ ...roleDraft, permissions: event.target.checked ? [...roleDraft.permissions, permission.codename] : roleDraft.permissions.filter((code) => code !== permission.codename) })} /><span>{permission.label}</span></label>)}</fieldset>;
            })}</div>
            <div className="staff-form-actions"><button className="button button-dark" disabled={busy}>{busy ? "Guardando…" : editingRoleId ? "Guardar rol" : "Crear rol"}</button>{editingRoleId && <button type="button" className="button button-light" onClick={() => { setEditingRoleId(null); setRoleDraft({ name: "", permissions: [] }); }}>Cancelar</button>}</div>
          </form>
        </section>}
      </div>}
    </div>
  );
}

export default StaffManagement;
