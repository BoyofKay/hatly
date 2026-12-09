"""QA app launcher icons (owner request 2026-11-30): the real icon recoloured purple with a yellow "QA" strip, so the QA apps can never be
mistaken for the real ones on a phone. Writes ic_launcher_qa*.png next to the real icons; a QA build (-P hatlyQa=true) points the manifest at
them. Re-run after the real icon changes:  python3 tools/make_qa_icons.py
"""
import colorsys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
PURPLE_HUE = 0.75  # 270°
STRIP, INK = (250, 204, 21), (59, 7, 100)


def purple(img: Image.Image) -> Image.Image:
    img = img.convert('RGB')
    px = img.load()
    for y in range(img.height):
        for x in range(img.width):
            r, g, b = (c / 255 for c in px[x, y])
            h, s, v = colorsys.rgb_to_hsv(r, g, b)
            if s > 0.25:  # the orange artwork; white/grey stays
                r, g, b = colorsys.hsv_to_rgb(PURPLE_HUE, min(1.0, s), v * 0.78)
                px[x, y] = (round(r * 255), round(g * 255), round(b * 255))
    return img


def strip(img: Image.Image, top: float, bottom: float, left: float, right: float) -> Image.Image:
    d = ImageDraw.Draw(img)
    W, H = img.size
    box = (round(W * left), round(H * top), round(W * right), round(H * bottom))
    d.rectangle(box, fill=STRIP)
    size = max(8, round((box[3] - box[1]) * 0.8))
    font = ImageFont.truetype(FONT, size)
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    d.text((cx, cy), 'QA', font=font, fill=INK, anchor='mm')
    return img


def main() -> None:
    for app in ('customer', 'driver'):
        res = ROOT / f'apps/{app}-app/android/app/src/main/res'
        for d in sorted(res.glob('mipmap-*dpi')):
            # legacy (pre-Android 8) icon: the full tile is visible; strip across its lower part
            strip(purple(Image.open(d / 'ic_launcher.png')), 0.60, 0.80, 0.14, 0.86).save(d / 'ic_launcher_qa.png', optimize=True)
            # adaptive foreground (108dp, the launcher shows the middle ~72dp): keep the strip inside the safe zone
            strip(purple(Image.open(d / 'ic_launcher_foreground.png')), 0.58, 0.74, 0.20, 0.80).save(d / 'ic_launcher_qa_foreground.png', optimize=True)
        (res / 'mipmap-anydpi-v26/ic_launcher_qa.xml').write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<!-- QA build icon (tools/make_qa_icons.py): used only when built with -P hatlyQa=true. -->\n'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '    <background android:drawable="@color/ic_launcher_background" />\n'
            '    <foreground android:drawable="@mipmap/ic_launcher_qa_foreground" />\n'
            '</adaptive-icon>\n')
        print(app, 'QA icons written')
    # iOS (customer app; signed iOS builds 2026-12-09): an AppIcon-QA set beside AppIcon. The QA build selects it
    # (.github/workflows/ios-build.yml). iOS rounds the corners itself and needs opaque PNGs (purple() returns RGB).
    import json, shutil
    src = ROOT / 'apps/customer-app/ios/Runner/Assets.xcassets/AppIcon.appiconset'
    dst = src.with_name('AppIcon-QA.appiconset')
    dst.mkdir(exist_ok=True)
    shutil.copy(src / 'Contents.json', dst / 'Contents.json')
    for img in json.loads((src / 'Contents.json').read_text())['images']:
        name = img.get('filename')
        if name:
            strip(purple(Image.open(src / name)), 0.62, 0.82, 0.12, 0.88).save(dst / name, optimize=True)
    print('customer iOS QA icons written')


if __name__ == '__main__':
    main()
