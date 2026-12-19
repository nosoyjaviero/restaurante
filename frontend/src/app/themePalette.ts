export type ThemeMode = "light" | "dark";

export type ThemeColors = {
  accent: string;
  background: string;
  surface: string;
  elevatedSurface: string;
  text: string;
  mutedText: string;
  border: string;
  success: string;
  warning: string;
  danger: string;
};

export type ThemePalette = Record<ThemeMode, ThemeColors>;

export const DEFAULT_THEME_PALETTE: ThemePalette = {
  light: {
    accent: "#71816A",
    background: "#F6F5F1",
    surface: "#FFFFFF",
    elevatedSurface: "#F0EEE8",
    text: "#25251F",
    mutedText: "#77766F",
    border: "#E2DED4",
    success: "#2F7957",
    warning: "#B77A25",
    danger: "#B4463A",
  },
  dark: {
    accent: "#A4BC96",
    background: "#151A17",
    surface: "#222925",
    elevatedSurface: "#2B342E",
    text: "#EDF0EB",
    mutedText: "#AFB8AE",
    border: "#3B463F",
    success: "#63B78A",
    warning: "#E0B363",
    danger: "#E17F75",
  },
};

export const THEME_COLOR_FIELDS: { key: keyof ThemeColors; label: string }[] = [
  { key: "accent", label: "Acento" },
  { key: "background", label: "Fondo" },
  { key: "surface", label: "Superficie" },
  { key: "elevatedSurface", label: "Superficie elevada" },
  { key: "text", label: "Texto" },
  { key: "mutedText", label: "Texto secundario" },
  { key: "border", label: "Bordes" },
  { key: "success", label: "Éxito" },
  { key: "warning", label: "Advertencia" },
  { key: "danger", label: "Error" },
];

export const THEME_PALETTE_PRESETS: { name: string; palette: ThemePalette; darkOnly?: boolean }[] = [
  {
    name: "Olivo",
    palette: DEFAULT_THEME_PALETTE,
  },
  {
    name: "Costa tropical",
    palette: {
      light: {
        accent: "#167D75",
        background: "#F2F8F5",
        surface: "#FFFFFF",
        elevatedSurface: "#E5F0EA",
        text: "#17312D",
        mutedText: "#607A73",
        border: "#C9DDD5",
        success: "#23764E",
        warning: "#A66B18",
        danger: "#B54640",
      },
      dark: {
        accent: "#73C8B2",
        background: "#10211F",
        surface: "#1B302D",
        elevatedSurface: "#25403B",
        text: "#E4F3ED",
        mutedText: "#A5C2B8",
        border: "#38564F",
        success: "#6BD39B",
        warning: "#E7BC69",
        danger: "#F08B80",
      },
    },
  },
  {
    name: "Atardecer",
    palette: {
      light: {
        accent: "#B45E3C",
        background: "#FAF4EF",
        surface: "#FFFFFF",
        elevatedSurface: "#F2E7DE",
        text: "#382720",
        mutedText: "#827066",
        border: "#E6D4C7",
        success: "#397850",
        warning: "#AA6E1E",
        danger: "#B44239",
      },
      dark: {
        accent: "#E59A6D",
        background: "#241A17",
        surface: "#342621",
        elevatedSurface: "#443029",
        text: "#F5E9DF",
        mutedText: "#C1A99A",
        border: "#5A4035",
        success: "#76C48B",
        warning: "#E8B75F",
        danger: "#EF887D",
      },
    },
  },
  {
    name: "Azul noche",
    darkOnly: true,
    palette: {
      light: DEFAULT_THEME_PALETTE.light,
      dark: {
        accent: "#ACC2EF", background: "#0F1C2E", surface: "#1F2B3E", elevatedSurface: "#374357",
        text: "#FFFFFF", mutedText: "#E0E0E0", border: "#4D648D",
        success: "#7DCEAB", warning: "#F1C879", danger: "#FF9292",
      },
    },
  },
  {
    name: "Océano",
    darkOnly: true,
    palette: {
      light: DEFAULT_THEME_PALETTE.light,
      dark: {
        accent: "#AFFFFF", background: "#0D1F2D", surface: "#1D2E3D", elevatedSurface: "#354656",
        text: "#FFFFFF", mutedText: "#E0E0E0", border: "#4A9D9C",
        success: "#80D4AB", warning: "#FFD28C", danger: "#FF6B6B",
      },
    },
  },
  {
    name: "Violeta",
    darkOnly: true,
    palette: {
      light: DEFAULT_THEME_PALETTE.light,
      dark: {
        accent: "#CB80FF", background: "#241B35", surface: "#342A45", elevatedSurface: "#4D425F",
        text: "#FFFFFF", mutedText: "#E0E0E0", border: "#A364FF",
        success: "#8AD5AD", warning: "#FFD287", danger: "#FF9696",
      },
    },
  },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);

export function isValidThemePalette(value: unknown): value is ThemePalette {
  if (!isRecord(value)) return false;
  return (["light", "dark"] as const).every((mode) => {
    const colors = value[mode];
    return isRecord(colors)
      && Object.keys(colors).length === THEME_COLOR_FIELDS.length
      && THEME_COLOR_FIELDS.every(({ key }) => isHexColor(colors[key]));
  });
}

export function normalizeThemePalette(value: unknown): ThemePalette {
  if (!isRecord(value)) return DEFAULT_THEME_PALETTE;
  const normalizeMode = (mode: ThemeMode): ThemeColors => {
    const colors = value[mode];
    if (!isRecord(colors)) return DEFAULT_THEME_PALETTE[mode];
    return {
      accent: isHexColor(colors.accent) ? colors.accent.toUpperCase() : DEFAULT_THEME_PALETTE[mode].accent,
      background: isHexColor(colors.background) ? colors.background.toUpperCase() : DEFAULT_THEME_PALETTE[mode].background,
      surface: isHexColor(colors.surface) ? colors.surface.toUpperCase() : DEFAULT_THEME_PALETTE[mode].surface,
      elevatedSurface: isHexColor(colors.elevatedSurface) ? colors.elevatedSurface.toUpperCase() : DEFAULT_THEME_PALETTE[mode].elevatedSurface,
      text: isHexColor(colors.text) ? colors.text.toUpperCase() : DEFAULT_THEME_PALETTE[mode].text,
      mutedText: isHexColor(colors.mutedText) ? colors.mutedText.toUpperCase() : DEFAULT_THEME_PALETTE[mode].mutedText,
      border: isHexColor(colors.border) ? colors.border.toUpperCase() : DEFAULT_THEME_PALETTE[mode].border,
      success: isHexColor(colors.success) ? colors.success.toUpperCase() : DEFAULT_THEME_PALETTE[mode].success,
      warning: isHexColor(colors.warning) ? colors.warning.toUpperCase() : DEFAULT_THEME_PALETTE[mode].warning,
      danger: isHexColor(colors.danger) ? colors.danger.toUpperCase() : DEFAULT_THEME_PALETTE[mode].danger,
    };
  };
  return { light: normalizeMode("light"), dark: normalizeMode("dark") };
}

export function accentTextColor(hexColor: string): string {
  const luminance = (color: string) => {
    const linear = [1, 3, 5].map((offset) => {
      const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const accent = luminance(hexColor);
  const dark = luminance("#1D241C");
  const darkContrast = (Math.max(accent, dark) + 0.05) / (Math.min(accent, dark) + 0.05);
  const lightContrast = 1.05 / (accent + 0.05);
  return darkContrast > lightContrast ? "#1D241C" : "#FFFFFF";
}

export function applyThemePalette(palette: ThemePalette, mode: ThemeMode): void {
  const colors = palette[mode];
  const root = document.documentElement;
  root.style.setProperty("--palette-accent", colors.accent);
  root.style.setProperty("--palette-background", colors.background);
  root.style.setProperty("--palette-surface", colors.surface);
  root.style.setProperty("--palette-elevated-surface", colors.elevatedSurface);
  root.style.setProperty("--palette-text", colors.text);
  root.style.setProperty("--palette-muted-text", colors.mutedText);
  root.style.setProperty("--palette-border", colors.border);
  root.style.setProperty("--palette-success", colors.success);
  root.style.setProperty("--palette-warning", colors.warning);
  root.style.setProperty("--palette-danger", colors.danger);
  root.style.setProperty("--palette-on-accent", accentTextColor(colors.accent));
}
