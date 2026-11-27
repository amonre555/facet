"""Génère le logo de Pioche en pixel art (aucune image externe) :
  - app/ui/assets/pickaxe.png      pioche 16x16 (affichée agrandie dans l'interface)
  - app/src-tauri/icons/icon.png   icône de l'app 1024x1024
  - docs/logo.png                  logo complet (icône + nom) 
Lancer : python3 scripts/logo.py
"""
import math, struct, zlib, random

# ---------- Palette ----------
OUT   = (24, 16, 40)        # contour
HEAD  = [(246, 214, 255), (205, 150, 255), (157, 92, 240), (108, 54, 186)]  # améthyste, du clair au sombre
WOOD  = [(214, 158, 96), (160, 105, 56), (110, 70, 36)]                     # bois

# ---------- Pioche 16x16 ----------
N = 16
grid = [[None] * N for _ in range(N)]
cx, cy = 2.5, 13.5  # centre de l'arc (coin bas-gauche)

# manche : bande autour de la diagonale, du coin bas-gauche jusque dans la tête
for y in range(N):
    for x in range(N):
        px, py = x + .5, y + .5
        d = ((px - cx) + (py - cy)) / math.sqrt(2)      # écart perpendiculaire au manche
        along = ((px - cx) - (py - cy)) / math.sqrt(2)   # position le long du manche
        if abs(d) <= .72 and 1.0 <= along <= 10.2:
            grid[y][x] = WOOD[0] if d < -0.1 else WOOD[1] if d < .4 else WOOD[2]

# tête : arc épais au centre, très effilé vers les deux pointes
for y in range(N):
    for x in range(N):
        dx, dy = x + .5 - cx, cy - (y + .5)
        r = math.hypot(dx, dy)
        a = math.degrees(math.atan2(dy, dx))  # 0° = droite, 90° = haut
        if not (2 <= a <= 88):
            continue
        t = math.sin(math.radians(a) * 2) ** 1.6       # 0 aux pointes, 1 au milieu
        outer = 10.2 + 0.9 * t
        inner = outer - (0.9 + 2.6 * t)
        if inner <= r <= outer:
            k = (outer - r) / (outer - inner)
            grid[y][x] = HEAD[0] if k < .25 else HEAD[1] if k < .55 else HEAD[2] if k < .82 else HEAD[3]

# bague de métal sombre là où le manche entre dans la tête
for (x, y) in [(8, 7), (7, 8)]:
    if grid[y][x] in WOOD:
        grid[y][x] = HEAD[3]

# contour : chaque case vide touchant une case pleine
filled = [[c is not None for c in row] for row in grid]
for y in range(N):
    for x in range(N):
        if not filled[y][x] and any(
            0 <= x + i < N and 0 <= y + j < N and filled[y + j][x + i]
            for i, j in ((1, 0), (-1, 0), (0, 1), (0, -1))
        ):
            grid[y][x] = OUT

# ---------- Police pixel (lettres de PIOCHE) ----------
FONT = {
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "I": ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "C": ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
}

# ---------- Écriture PNG minimaliste ----------
def png(path, w, h, pixel):
    rows = []
    for y in range(h):
        row = bytearray(b"\x00")
        for x in range(w):
            row += bytes(pixel(x, y))
        rows.append(bytes(row))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    data += chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b"")
    open(path, "wb").write(data)

def cell(x, y):
    c = grid[y][x]
    return c + (255,) if c else (0, 0, 0, 0)

png("app/ui/assets/pickaxe.png", N, N, cell)

# ---------- Icône 1024 : nuit violette étoilée + halo + pioche ----------
S = 1024
P = 32                     # grille 32x32, 1 case = 32 px
rnd = random.Random(11)
stars = {(rnd.randrange(2, P - 2), rnd.randrange(2, P - 2)) for _ in range(22)}
RAD = 6                    # coins arrondis (en cases)

def icon(x, y):
    gx, gy = x // P, y // P
    cxr, cyr = min(gx, P - 1 - gx), min(gy, P - 1 - gy)
    if cxr < RAD and cyr < RAD and (RAD - cxr - .5) ** 2 + (RAD - cyr - .5) ** 2 > RAD ** 2 + 1:
        return (0, 0, 0, 0)
    # pioche : 16 cases -> 22 cases de fond, centrée (en pixels réels pour garder des carrés nets)
    size = 22 * P
    off = (S - size) // 2
    u = size // 16
    px, py = (x - off) // u, (y - off - u // 2) // u
    if 0 <= px < 16 and 0 <= py < 16 and grid[py][px]:
        return grid[py][px] + (255,)
    # ombre portée
    sx, sy = (x - off - u // 2) // u, (y - off - u) // u
    if 0 <= sx < 16 and 0 <= sy < 16 and grid[sy][sx]:
        return (20, 10, 38, 255)
    # fond : dégradé en bandes + halo central + étoiles
    t = gy / P
    base = (int(40 + 30 * t), int(26 + 10 * t), int(78 + 20 * t))
    d = math.hypot(gx - 15.5, gy - 15.5)
    if d < 9:
        base = (base[0] + 22, base[1] + 14, base[2] + 34)
    elif d < 12:
        base = (base[0] + 10, base[1] + 6, base[2] + 16)
    if (gx, gy) in stars and d > 12:
        return (255, 236, 190, 255) if (gx + gy) % 3 else (200, 170, 255, 255)
    return base + (255,)

png("app/src-tauri/icons/icon.png", S, S, icon)

# ---------- Logo complet : icône + PIOCHE ----------
U = 12                       # taille d'un pixel de lettre
text = "PIOCHE"
tw = len(text) * 7 - 2       # 5 colonnes + 2 d'espace
W, H = 16 * U + 3 * U + (tw + 2) * U, 16 * U
ox = 16 * U + 4 * U
oy = (H - 7 * U) // 2 - U // 2
TOP, MID, LOW, SH, OUTL = (255, 255, 255), (236, 222, 255), (205, 170, 255), (110, 60, 190), (24, 16, 40)

def letter_at(lx, ly):
    if not (0 <= ly < 7 and 0 <= lx < tw):
        return False
    i, col = divmod(lx, 7)
    return col < 5 and FONT[text[i]][ly][col] == "1"

def shadow_at(lx, ly):
    return letter_at(lx, ly - 1) and not letter_at(lx, ly)

def logo(x, y):
    if x < 16 * U:
        c = grid[y // U][x // U]
        return c + (255,) if c else (0, 0, 0, 0)
    lx, ly = (x - ox) // U, (y - oy) // U
    if letter_at(lx, ly):
        return (TOP if ly < 2 else MID if ly < 5 else LOW) + (255,)
    if shadow_at(lx, ly):
        return SH + (255,)
    near = any(letter_at(lx + i, ly + j) or shadow_at(lx + i, ly + j) for i, j in ((1, 0), (-1, 0), (0, 1), (0, -1)))
    return OUTL + (255,) if near else (0, 0, 0, 0)

png("docs/logo.png", W, H, logo)
print("ok")
