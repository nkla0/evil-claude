"""Usage: python3 scripts/icon.py. Turns build/icon-source.png into build/icon.png and build/icon.icns. Needs Pillow."""
import os, shutil, subprocess
from PIL import Image, ImageDraw
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build'))
im = Image.open('icon-source.png').convert('RGBA'); px = im.load()
purple = lambda p: p[3] > 200 and p[2] > 200 and p[1] < 120
cx, cy = im.width // 2, im.height // 2
xs = [x for x in range(im.width) if purple(px[x, cy])]; ys = [y for y in range(im.height) if purple(px[cx, y])]
S = 824 * 2  # macOS icon grid: an 824 tile on a 1024 canvas, drawn at twice the size
tile = im.crop((xs[0], ys[0], xs[-1] + 1, ys[-1] + 1)).resize((S, S), Image.LANCZOS)
def rounded(inset, radius):
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((inset, inset, S - 1 - inset, S - 1 - inset), radius=int(radius), fill=255)
    return mask
full = Image.new('RGBA', (S, S), px[cx, ys[0] + 3])
full.paste(tile, (0, 0), rounded(8, S * 0.235)); full.putalpha(rounded(0, 185.4 * 2))
canvas = Image.new('RGBA', (2048, 2048), (0, 0, 0, 0)); canvas.paste(full, (200, 200), full)
canvas = canvas.resize((1024, 1024), Image.LANCZOS); canvas.save('icon.png')
os.makedirs('icon.iconset', exist_ok=True)
for s in (16, 32, 128, 256, 512):
    canvas.resize((s, s), Image.LANCZOS).save(f'icon.iconset/icon_{s}x{s}.png')
    canvas.resize((2 * s, 2 * s), Image.LANCZOS).save(f'icon.iconset/icon_{s}x{s}@2x.png')
subprocess.run(['iconutil', '-c', 'icns', 'icon.iconset', '-o', 'icon.icns'], check=True)
shutil.rmtree('icon.iconset')
