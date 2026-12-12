# Genera app.ico: hexágono turquesa con un triángulo de "reproducir" sobre fondo oscuro.
# Uso: python herramientas/generar_icono.py
import math
from PIL import Image, ImageDraw

BG = (13, 17, 23, 255)
ACCENT = (56, 209, 191, 255)


def draw(size):
    s = size * 4  # dibujar grande y reducir = bordes suaves
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = s * 0.22
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=BG)
    cx, cy, R = s / 2, s / 2, s * 0.38
    def hexagon(radius):
        return [(cx + radius * math.cos(math.radians(a)), cy + radius * math.sin(math.radians(a))) for a in range(-90, 270, 60)]
    d.polygon(hexagon(R), fill=ACCENT)
    d.polygon(hexagon(R - s * 0.075), fill=BG)
    t = s * 0.16
    d.polygon([(cx - t * 0.75, cy - t), (cx - t * 0.75, cy + t), (cx + t * 1.05, cy)], fill=ACCENT)
    return img.resize((size, size), Image.LANCZOS)


sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
imgs = [draw(n) for n in sizes]
imgs[-1].save("app.ico", sizes=[(n, n) for n in sizes], append_images=imgs[:-1])
draw(512).save("herramientas/icono.png")
