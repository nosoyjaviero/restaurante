"""Genera los íconos de Mesa (.png, .ico, .icns) a partir del diseño oficial."""

from pathlib import Path
from PIL import Image, ImageDraw


def render_mesa_icon(size: int = 512) -> Image.Image:
    scale = 4
    canvas_size = size * scale
    image = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    def px(value: float) -> float:
        return value * (canvas_size / 512.0)

    # Fondo verde salvia redondeado (#728168)
    draw.rounded_rectangle(
        [0, 0, canvas_size - 1, canvas_size - 1],
        radius=px(112),
        fill=(114, 129, 104, 255),
    )

    # Anillo blanco central
    stroke = max(1, round(px(24)))
    center = px(256)
    ring_r = px(118)
    draw.ellipse(
        [center - ring_r, center - ring_r, center + ring_r, center + ring_r],
        outline=(255, 255, 255, 255),
        width=stroke,
    )

    # Cuatro líneas cardinales con extremos redondeados
    segments = [
        ((256, 120), (256, 178)),
        ((134, 256), (192, 256)),
        ((378, 256), (320, 256)),
        ((256, 378), (256, 320)),
    ]
    cap_r = stroke / 2
    for (x1, y1), (x2, y2) in segments:
        sx1, sy1 = px(x1), px(y1)
        sx2, sy2 = px(x2), px(y2)
        draw.line([(sx1, sy1), (sx2, sy2)], fill=(255, 255, 255, 255), width=stroke)
        for cx, cy in ((sx1, sy1), (sx2, sy2)):
            draw.ellipse(
                [cx - cap_r, cy - cap_r, cx + cap_r, cy + cap_r],
                fill=(255, 255, 255, 255),
            )

    # Punto central
    dot_r = px(20)
    draw.ellipse(
        [center - dot_r, center - dot_r, center + dot_r, center + dot_r],
        fill=(255, 255, 255, 255),
    )

    return image.resize((size, size), Image.Resampling.LANCZOS)


def generate_icons(output_dir: Path | None = None) -> dict[str, Path]:
    if output_dir is None:
        output_dir = Path(__file__).resolve().parent / "icons"
    output_dir.mkdir(parents=True, exist_ok=True)

    icon_512 = render_mesa_icon(512)
    icon_tray = icon_512.resize((64, 64), Image.Resampling.LANCZOS)

    png_path = output_dir / "mesa.png"
    tray_path = output_dir / "mesa-tray.png"
    ico_path = output_dir / "mesa.ico"
    icns_path = output_dir / "mesa.icns"

    icon_512.save(png_path, format="PNG")
    icon_tray.save(tray_path, format="PNG")
    icon_512.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    icon_512.save(icns_path, format="ICNS")

    return {
        "png": png_path,
        "tray": tray_path,
        "ico": ico_path,
        "icns": icns_path,
    }


if __name__ == "__main__":
    generated = generate_icons()
    for name, path in generated.items():
        print(f"{name}: {path}")
