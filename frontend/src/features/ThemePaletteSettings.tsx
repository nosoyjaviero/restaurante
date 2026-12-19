import { useEffect, useState } from "react";
import { Palette, Save } from "lucide-react";
import { accentTextColor, isValidThemePalette, normalizeThemePalette, THEME_COLOR_FIELDS, THEME_PALETTE_PRESETS, type ThemeMode, type ThemePalette } from "../app/themePalette";

type Props = {
  value: ThemePalette;
  disabled: boolean;
  onSave: (palette: ThemePalette) => Promise<void>;
};

function ThemePaletteSettings({ value, disabled, onSave }: Props) {
  const [mode, setMode] = useState<ThemeMode>("light");
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => setDraft(normalizeThemePalette(value)), [value]);

  const updateColor = (key: keyof ThemePalette[ThemeMode], color: string) => {
    setDraft((current) => ({ ...current, [mode]: { ...current[mode], [key]: color } }));
    setMessage("");
    setError("");
  };

  const save = async () => {
    setMessage("");
    setError("");
    if (!isValidThemePalette(draft)) {
      setError("Revisa los colores: todos deben usar el formato HEX #RRGGBB.");
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
      setMessage("La paleta se guardó y se aplicó en los dos modos.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar la paleta.");
    } finally {
      setSaving(false);
    }
  };

  const colors = draft[mode];

  return (
    <section className="settings-card theme-palette-settings">
      <div className="settings-card-heading">
        <span className="settings-card-icon pricing"><Palette size={18} /></span>
        <div><h2>Paleta de colores</h2><p>Personaliza el dashboard y el menú QR en modo claro y oscuro.</p></div>
      </div>
      <div className="settings-form">
        <div className="theme-palette-presets" aria-label="Paletas prediseñadas">
          {THEME_PALETTE_PRESETS.map((preset) => (
            <button key={preset.name} className="button button-light button-small" type="button" disabled={disabled || saving} onClick={() => { setDraft((current) => preset.darkOnly ? { ...current, dark: { ...preset.palette.dark } } : normalizeThemePalette(preset.palette)); if (preset.darkOnly) setMode("dark"); setMessage(""); setError(""); }}>
              <span className="theme-palette-preset-dot" style={{ background: preset.darkOnly ? preset.palette.dark.accent : preset.palette.light.accent }} />
              {preset.name}{preset.darkOnly ? " · oscuro" : ""}
            </button>
          ))}
        </div>
        <div className="theme-palette-modes" role="group" aria-label="Modo que se va a editar">
          {(["light", "dark"] as const).map((themeMode) => (
            <button key={themeMode} type="button" className={`button button-small ${mode === themeMode ? "button-dark" : "button-light"}`} aria-pressed={mode === themeMode} onClick={() => setMode(themeMode)}>
              {themeMode === "light" ? "Modo claro" : "Modo oscuro"}
            </button>
          ))}
        </div>
        <div className="theme-palette-preview" style={{ background: colors.background, color: colors.text, borderColor: colors.border }}>
          <div className="theme-palette-preview-app" style={{ background: colors.surface, borderColor: colors.border }}>
            <header><strong>CASA OLIVA</strong><span style={{ color: colors.mutedText }}>Menú · Ofertas · Mi pedido</span></header>
            <article style={{ background: colors.elevatedSurface, borderColor: colors.border }}>
              <small style={{ color: colors.mutedText }}>PLATILLO DESTACADO</small>
              <strong>Casado con pollo</strong>
              <span style={{ color: colors.mutedText }}>Arroz, frijoles y acompañamientos</span>
              <footer><b>₡5 200</b><button type="button" style={{ background: colors.accent, color: accentTextColor(colors.accent) }}>Agregar</button></footer>
            </article>
            <div className="theme-palette-preview-statuses">
              <span style={{ color: colors.success }}>Listo</span>
              <span style={{ color: colors.warning }}>Pendiente</span>
              <span style={{ color: colors.danger }}>Rechazado</span>
            </div>
          </div>
          <small className="theme-palette-preview-label" style={{ color: colors.mutedText }}>VISTA PREVIA · {mode === "light" ? "MODO CLARO" : "MODO OSCURO"}</small>
        </div>
        <div className="theme-palette-fields">
          {THEME_COLOR_FIELDS.map(({ key, label }) => (
            <label key={key} className="theme-palette-field">
              <span>{label}</span>
              <span className="theme-palette-color-control">
                <input aria-label={`${label} modo ${mode === "light" ? "claro" : "oscuro"}`} type="color" value={/^#[0-9a-fA-F]{6}$/.test(colors[key]) ? colors[key] : "#ffffff"} disabled={disabled || saving} onChange={(event) => updateColor(key, event.target.value.toUpperCase())} />
                <input aria-label={`Código HEX para ${label}`} type="text" value={colors[key]} maxLength={7} placeholder="#RRGGBB" disabled={disabled || saving} onChange={(event) => updateColor(key, event.target.value)} />
              </span>
            </label>
          ))}
        </div>
        {error && <p className="settings-error" role="alert">{error}</p>}
        {message && <div className="settings-success" role="status">{message}</div>}
        {disabled
          ? <p className="network-tip">Necesitas permiso para modificar la apariencia del restaurante.</p>
          : <button className="button button-dark" type="button" onClick={() => void save()} disabled={saving}><Save size={15} /> {saving ? "Guardando..." : "Guardar y aplicar paleta"}</button>}
      </div>
    </section>
  );
}

export default ThemePaletteSettings;
