#!/usr/bin/env python3
"""Gera todos os ícones Android (mipmap + adaptive icon) a partir de src/icon-512.png."""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_ICON = os.path.join(ROOT, "src", "icon-512.png")
RES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "res")

DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}

def make_round_icon(img: Image.Image, size: int) -> Image.Image:
    base = img.resize((size, size), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse((0, 0, size - 1, size - 1), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    return out

def make_adaptive_foreground(img: Image.Image, fg_size: int) -> Image.Image:
    # Adaptive icon safe zone is ~66% of the 108dp canvas; pad nicely so the circular logo never clips.
    canvas = Image.new("RGBA", (fg_size, fg_size), (0, 0, 0, 0))
    inner = int(round(fg_size * 0.70))
    resized = img.resize((inner, inner), Image.Resampling.LANCZOS).convert("RGBA")
    offset = (fg_size - inner) // 2
    canvas.paste(resized, (offset, offset), resized)
    return canvas

def make_chat_ai_icon(size: int) -> Image.Image:
    """Desenha ícone exclusivo do Chat Papaléguas IA (balão de chat neon + raio ⚡) em alta definição."""
    scale = 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (11, 18, 32, 255))
    draw = ImageDraw.Draw(img)

    # Halo suave azul-ciano ao fundo
    pad_halo = int(S * 0.08)
    draw.ellipse((pad_halo, pad_halo, S - pad_halo, S - pad_halo), fill=(15, 32, 62, 255))

    # Balão de chat arredondado principal (azul ciano vibrante)
    bx0, by0 = int(S * 0.16), int(S * 0.18)
    bx1, by1 = int(S * 0.84), int(S * 0.72)
    rad = int(S * 0.14)
    draw.rounded_rectangle((bx0, by0, bx1, by1), radius=rad, fill=(37, 99, 235, 255), outline=(56, 189, 248, 255), width=max(2, int(S * 0.024)))

    # Pontinha (cauda) do balão de chat embaixo à esquerda
    tail = [
        (int(S * 0.27), int(S * 0.69)),
        (int(S * 0.20), int(S * 0.86)),
        (int(S * 0.43), int(S * 0.71)),
    ]
    draw.polygon(tail, fill=(37, 99, 235, 255))
    draw.line([tail[0], tail[1], tail[2]], fill=(56, 189, 248, 255), width=max(2, int(S * 0.022)))

    # Raio Papaléguas (amarelo-ouro brilhante com contorno claro) no centro do balão
    bolt = [
        (int(S * 0.54), int(S * 0.25)),
        (int(S * 0.37), int(S * 0.48)),
        (int(S * 0.49), int(S * 0.48)),
        (int(S * 0.45), int(S * 0.66)),
        (int(S * 0.64), int(S * 0.42)),
        (int(S * 0.51), int(S * 0.42)),
    ]
    draw.polygon(bolt, fill=(250, 204, 21, 255), outline=(255, 255, 255, 255))

    # Pontinhos de IA (brilho sutil no canto superior direito do balão)
    r_dot = max(2, int(S * 0.028))
    cx, cy = int(S * 0.72), int(S * 0.31)
    draw.ellipse((cx - r_dot, cy - r_dot, cx + r_dot, cy + r_dot), fill=(186, 230, 253, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main():
    if not os.path.exists(SRC_ICON):
        raise FileNotFoundError(f"Ícone fonte não encontrado: {SRC_ICON}")
    src = Image.open(SRC_ICON).convert("RGBA")
    chat_master = make_chat_ai_icon(512)

    for name, (launcher_px, fg_px) in DENSITIES.items():
        d = os.path.join(RES_DIR, f"mipmap-{name}")
        os.makedirs(d, exist_ok=True)

        # Standard square/rounded launcher icon on dark Papaléguas background
        bg = Image.new("RGBA", (launcher_px, launcher_px), (11, 13, 20, 255))
        pad = max(2, int(round(launcher_px * 0.05)))
        inner = launcher_px - pad * 2
        logo = src.resize((inner, inner), Image.Resampling.LANCZOS)
        bg.paste(logo, (pad, pad), logo)
        bg.save(os.path.join(d, "ic_launcher.png"), "PNG", optimize=True)

        # Round launcher icon
        round_icon = make_round_icon(bg, launcher_px)
        round_icon.save(os.path.join(d, "ic_launcher_round.png"), "PNG", optimize=True)

        # Adaptive icon foreground layer
        fg = make_adaptive_foreground(src, fg_px)
        fg.save(os.path.join(d, "ic_launcher_foreground.png"), "PNG", optimize=True)

        # Chat IA launcher icons (quadrado, redondo e adaptive foreground)
        chat_sq = chat_master.resize((launcher_px, launcher_px), Image.Resampling.LANCZOS)
        chat_sq.save(os.path.join(d, "ic_chat_launcher.png"), "PNG", optimize=True)
        chat_rd = make_round_icon(chat_master, launcher_px)
        chat_rd.save(os.path.join(d, "ic_chat_launcher_round.png"), "PNG", optimize=True)
        chat_fg = make_adaptive_foreground(chat_master, fg_px)
        chat_fg.save(os.path.join(d, "ic_chat_launcher_foreground.png"), "PNG", optimize=True)

    print(f"OK: gerados mipmaps Android (Navegador + Chat IA) em {RES_DIR}")

if __name__ == "__main__":
    main()
