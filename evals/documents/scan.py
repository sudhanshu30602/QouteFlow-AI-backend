"""Turns the PDFs of scan/photo cases into degraded images, deterministically (fixed seed)."""
import json, random, subprocess, os
from PIL import Image, ImageFilter, ImageOps

OUT = "evals/documents/files"
random.seed(7)
for c in json.load(open(f"{OUT}/manifest.json")):
    if c["kind"] == "pdf":
        continue
    pdf, base = f"{OUT}/{c['id']}.pdf", f"{OUT}/{c['id']}"
    dpi = 150 if c["kind"] == "scan" else 90
    subprocess.run(["pdftoppm", "-png", "-r", str(dpi), "-f", "1", "-l", "1", "-singlefile", pdf, base + "-raw"], check=True)
    im = Image.open(base + "-raw.png").convert("L")
    im = im.rotate(random.uniform(-2.0, 2.0), resample=Image.BICUBIC, expand=True, fillcolor=235)
    px = im.load()
    for _ in range(im.width * im.height // 60):  # speckle noise
        x, y = random.randrange(im.width), random.randrange(im.height)
        px[x, y] = random.choice([60, 200])
    im = im.filter(ImageFilter.GaussianBlur(0.6 if c["kind"] == "scan" else 0.9))
    im = ImageOps.autocontrast(im, cutoff=1)
    if c["kind"] == "photo":  # warm paper tone, uneven light
        im = Image.merge("RGB", (im.point(lambda v: min(255, v + 12)), im, im.point(lambda v: max(0, v - 18))))
    im.save(base + ".jpg", quality=55 if c["kind"] == "scan" else 45)
    os.remove(base + "-raw.png"); os.remove(pdf)
    print("made", base + ".jpg", im.size)
