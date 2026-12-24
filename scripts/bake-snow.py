"""Bake the snow layer for SnowTreePlate from the source photograph.

    pip install pillow numpy scipy
    python3 scripts/bake-snow.py path/to/original.jpg

Writes src/tree-source.jpg (resized photo) and src/tree-snow.webp (RGBA: the
snow as it lies when fully settled). The component reveals, wipes and refills
that layer at runtime.
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

W, H = 900, 1200
HORIZON = 0.700  # where the field meets the far treeline
rng = np.random.default_rng(4)

im = Image.open(sys.argv[1]).convert("RGB").resize((W, H), Image.LANCZOS)
im.save("src/tree-source.jpg", quality=84, optimize=True)
rgb = np.asarray(im).astype(np.float32) / 255
lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
v, u = yy / H, xx / W


def noise(sx, sy=None):
    n = ndi.gaussian_filter(rng.standard_normal((H, W)), (sy or sx, sx))
    return (n / n.std()).astype(np.float32)


def smooth(a, lo, hi):
    t = np.clip((a - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


# ---- tree: whatever is darker than the sky around it ----
sky = ndi.gaussian_filter(ndi.percentile_filter(lum[::4, ::4], 85, size=31), 6)
sky = ndi.zoom(sky, 4, order=1)[:H, :W]
tree = ((sky - lum) > 0.13) & (lum < 0.46) & (v < 0.66) & (u > 0.42)
half = 0.031 + 0.02 * smooth(v, 0.715, 0.74)  # flares into the roots
trunk = (v >= 0.64) & (v < 0.728 + 0.0035 * noise(9)[600][None, :]) & (np.abs(u - 0.836) < half)
tree = ndi.binary_opening(tree, iterations=1) | (tree & (ndi.uniform_filter(tree.astype(np.float32), 5) > 0.3))

# caps: walk up from each tree pixel to the first gap above it
wide = ndi.distance_transform_edt(tree)
size = ndi.maximum_filter(wide, 9)  # local half-width of the branch
cap = np.zeros((H, W), np.float32)
depth = np.zeros((H, W), np.float32)
for y in range(1, H):
    depth[y] = np.where(tree[y], depth[y - 1] + 1, 0)
thick = np.clip(1.5 + size * 0.8, 2, 7)
cap[(depth > 0) & (depth <= thick)] = 1
lift = np.zeros_like(cap)  # snow also stands a little proud of the branch
for d in range(1, 5):
    up = np.roll(cap * (depth == 1) * (thick * 0.55 >= d), -d, axis=0)
    lift = np.maximum(lift, up)
cap = np.maximum(cap, lift)
# wind-plastered snow on the left flank of trunk and boughs
flank = tree & ~np.roll(tree, 5, axis=1) & (size > 3) & (v < 0.645)
cap = np.maximum(cap, flank * smooth(noise(2, 5), -0.6, 0.8) * 0.75)
cap = np.clip(ndi.gaussian_filter(cap, 0.7) * 1.25, 0, 1) * (v < 0.735)

# ---- ground: deep snow, with the grass that stands up through it ----
edge = HORIZON + 0.004 * noise(60)[H // 2][None, :]
field = smooth(v, edge, edge + 0.012)
blades = lum - ndi.gaussian_filter(lum, (10, 5))
near = smooth(v, 0.70, 1.0)
poke = smooth(np.abs(blades), 0.045, 0.17) * smooth(noise(34, 14), -0.9, 0.9)
ground = field * (0.97 - poke * (0.55 + 0.35 * near))
ground *= 1 - smooth(ndi.gaussian_filter(trunk.astype(np.float32), 1.5), 0.3, 0.7)
# dusting on the far treeline
far = smooth(v, 0.655, 0.675) * (1 - field) * ~trunk
dust = far * smooth(lum + 0.06 * noise(1.2), 0.18, 0.42) * 0.6 * (lum < 0.55)

alpha = np.clip(np.maximum(np.maximum(ground, cap), dust), 0, 1)

# ---- colour: drifts lit from the left, blue in the hollows ----
# the photo's own light and shade, plus gentle wind-blown undulation
relief = ndi.gaussian_filter(lum, (9, 16)) - ndi.gaussian_filter(lum, (45, 90))
h = noise(90, 11) + 0.35 * noise(30, 5)
slope = np.diff(h, axis=0, prepend=h[:1])
lit = 0.74 + 1.5 * relief - 1.1 * slope + 0.05 * h + 0.025 * noise(0.8)
lit = np.clip(lit - 0.22 * smooth(v, 0.86, 1.0), 0, 1)
lit = np.where(v < HORIZON, 0.86, lit)
foot = np.exp(-(((u - 0.835) / 0.09) ** 2) - ((v - 0.745) / 0.014) ** 2)
lit = np.clip(lit - 0.35 * foot, 0, 1)[..., None]
col = np.array([0.50, 0.57, 0.68]) * (1 - lit) + np.array([0.93, 0.93, 0.925]) * lit

out = (np.dstack([col, alpha]) * 255).clip(0, 255).astype(np.uint8)
Image.fromarray(out, "RGBA").save("src/tree-snow.webp", quality=72, alpha_quality=80, method=6)
