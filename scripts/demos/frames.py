"""Draw Pi's terminal cells and encode a looping demo with one shared palette."""

import json
import os
import subprocess
from functools import lru_cache
from pathlib import Path

import pyte
from PIL import GifImagePlugin, Image, ImageChops, ImageDraw, ImageFont

COLS, FPS = 72, 25
PAD, CELL, ROW = 32, 15, 33
WIDTH = COLS * CELL + 2 * PAD
BG, HEADER, TEXT, MUTED = "#10161f", "#1a2636", "#eaf2ff", "#acbdd0"
COLORS = {
    "default": TEXT,
    "7e888e": MUTED,
    "9da5a9": MUTED,
    "6185cc": "#739cdb",
    "cd9a22": "#ffd072",
    "a798d7": "#bdb1fd",
    "9776e5": "#bdb1fd",
}


def font(size, bold=False):
    menlo = Path("/System/Library/Fonts/Menlo.ttc")
    if menlo.exists():
        return ImageFont.truetype(menlo, size, index=int(bold))
    return ImageFont.truetype(
        "DejaVuSansMono-Bold.ttf" if bold else "DejaVuSansMono.ttf", size
    )


FONTS = (font(24), font(24, True))
TITLE, LABEL = font(23, True), font(19)


def fixture(package, filename):
    result = subprocess.check_output(
        ["node", package / "docs" / filename],
        cwd=package,
        env={"PATH": os.environ["PATH"], "TZ": "UTC", "LANG": "en_US.UTF-8"},
    )
    return json.loads(result)


def ansi(lines):
    screen = pyte.Screen(COLS, len(lines) + 1)
    pyte.Stream(screen).feed("\r\n".join(lines))
    return [tuple(screen.buffer[y][x] for x in range(COLS)) for y in range(len(lines))]


EMPTY = ansi([""])[0]


@lru_cache(maxsize=512)
def row(cells):
    image = Image.new("RGB", (WIDTH, ROW), BG)
    draw = ImageDraw.Draw(image)
    for i, cell in enumerate(cells):
        x = PAD + CELL * i
        fg = COLORS.get(cell.fg, "#" + cell.fg)
        bg = BG if cell.bg == "default" else "#" + cell.bg
        if cell.reverse:
            fg, bg = bg, MUTED
        if bg != BG:
            draw.rectangle((x, 0, x + CELL - 1, ROW - 1), bg)
        ch = cell.data
        # Terminal rules and quota bars should have no seams between cells.
        if ch == "─":
            draw.rectangle((x, 15, x + 14, 16), fg)
        elif ch in ("█", "░"):
            draw.rectangle((x, 3, x + 14, ROW - 5), fg if ch == "█" else "#283649")
        elif ch == "⏸":
            for dx in (1, 9):
                draw.rectangle((x + dx, 7, x + dx + 4, 24), fg)
        elif ch == "▶":
            draw.polygon([(x + 2, 7), (x + 14, 16), (x + 2, 25)], fill=fg)
        elif ch == "↺":
            draw.arc((x, 10, x + 13, 23), -54, 264, fill=fg, width=2)
            draw.polygon([(x + 3, 10), (x + 9, 6), (x + 9, 14)], fill=fg)
        elif ch and 0x2800 <= ord(ch[0]) <= 0x28FF:
            for bit, (dx, y) in enumerate(
                [
                    (4, 6),
                    (4, 13),
                    (4, 20),
                    (11, 6),
                    (11, 13),
                    (11, 20),
                    (4, 27),
                    (11, 27),
                ]
            ):
                if ord(ch[0]) & (1 << bit):
                    draw.ellipse((x + dx - 2, y - 2, x + dx + 2, y + 2), fg)
        elif ch.strip():
            draw.text((x, 25), ch, font=FONTS[cell.bold], fill=fg, anchor="ls")
    return image


def render(lines):
    image = Image.new("RGB", (WIDTH, ROW * len(lines)), BG)
    for i, cells in enumerate(lines):
        image.paste(row(cells), (0, i * ROW))
    return image


def terminal(shots, history=0, suggestions=0, footer=2, widget=0, trim=(0, 0)):
    """Keep the typing baseline fixed as Pi opens and closes its completion menu."""
    frames = []
    first, end = trim[0], history - trim[1]
    last = None
    cursor = None
    for tick, screen in enumerate(shots):
        if screen is not last:
            last = screen
            y, x = next(
                (y, x)
                for y, line in enumerate(screen)
                for x, c in enumerate(line)
                if c.reverse
            )
            if any(
                c.data.strip()
                for line in screen[history : y - 1 - widget]
                for c in line
            ):
                raise ValueError("Unexpected text outside the demo viewport")
            menu = screen[y + 2 : -footer]
            if len(menu) > suggestions or x < 2:
                menu = []
            for i, cells in enumerate(menu):
                # Drop the clipped second half of a long command description.
                text = "".join(c.data for c in cells)
                if len(text.rstrip()) >= 64:
                    cut = min(
                        (text.index(s) for s in (": ", ". ") if s in text), default=COLS
                    )
                    if text.rstrip().endswith(","):
                        cut = text.index(",")
                    menu[i] = cells[:cut] + EMPTY[cut:]
            # Pi normally fills the entire terminal above the editor. Collapse that space
            # on a fresh session so the first prompt sits directly below the title.
            transcript = screen[first:end]
            used = (
                len(transcript)
                if any(c.data.strip() for line in transcript for c in line)
                else 0
            )
            lines = (
                transcript[:used]
                + screen[y - 1 - widget : y + 2]
                + menu
                + [EMPTY] * (suggestions - len(menu))
            )
            image = render(
                lines + screen[-footer:] + [EMPTY] * (len(transcript) - used)
            )
            if cursor != (x, used):
                blink = tick
                cursor = (x, used)
        if (tick - blink) % 26 >= 15:
            frame = image.copy()
            left, top = PAD + CELL * x, (used + widget + 1) * ROW
            frame.paste(BG, (left, top, left + CELL, top + ROW))
            frames.append(frame)
        else:
            frames.append(image)
    return frames


def ease(t):
    return t * t * (3 - 2 * t)


def header(package, title, key):
    image = Image.new("RGB", (WIDTH, 62), HEADER)
    draw = ImageDraw.Draw(image)
    draw.text((PAD, 39), title, font=TITLE, fill=TEXT, anchor="ls")
    draw.text((WIDTH - PAD, 38), package, font=LABEL, fill="#93c7c4", anchor="rs")
    if key:
        right = WIDTH - PAD - round(LABEL.getlength(package)) - 26
        left = right - round(LABEL.getlength(key)) - 26
        assert left > PAD + TITLE.getlength(title)
        draw.rounded_rectangle(
            (left, 13, right, 48), radius=7, fill="#1d363b", outline="#558b87", width=2
        )
        draw.text(
            ((left + right) / 2, 37), key, font=LABEL, fill="#7ce0cb", anchor="ms"
        )
    return image


def save(path, title, frames, keys):
    assert frames and all(frame.size == frames[0].size for frame in frames)
    # Ease the loop back to the start without introducing a loading indicator.
    if ImageChops.difference(frames[-1], frames[0]).getbbox():
        start, end = frames[0], frames[-1]
        frames.extend(Image.blend(end, start, ease(t / 9)) for t in range(1, 9))
    package = "pi-" + path.parent.parent.name
    height = frames[0].height + 90
    labels = {key: header(package, title, key) for key in [None, *keys.values()]}

    def compose(i):
        image = Image.new("RGB", (WIDTH, height), BG)
        image.paste(frames[i], (0, 76))
        bar = labels[None]
        for t, key in keys.items():
            age = i - t
            if -2 <= age < 12:
                bar = Image.blend(
                    labels[None], labels[key], min(1, (age + 3) / 3, (12 - age) / 3)
                )
        image.paste(bar)
        return image

    # Include every keycap in the palette, even when the press falls between samples.
    samples = sorted({*range(0, len(frames), 12), *keys, len(frames) - 1})
    sheet = Image.new("RGB", (WIDTH, height * len(samples)), BG)
    for j, i in enumerate(samples):
        sheet.paste(compose(i), (0, j * height))
    palette = sheet.quantize(colors=255, dither=0)
    del sheet
    # Reserve index 255 for unchanged pixels. Small deltas keep the GIF light at 25 fps.
    palette.putpalette(palette.getpalette()[:765] + palette.getpalette()[:3])
    temp = path.with_suffix(".gif.tmp")
    try:
        with temp.open("wb") as out:
            previous = None
            for i in range(len(frames)):
                image = compose(i).quantize(palette=palette, dither=0)
                options = {"duration": 1000 // FPS, "disposal": 1}
                if previous is None:
                    for block in GifImagePlugin._get_global_header(image, {"loop": 0}):
                        out.write(block)
                    GifImagePlugin._write_frame_data(out, image, (0, 0), options)
                else:
                    diff = ImageChops.difference(previous, image)
                    box = diff.getbbox() or (0, 0, 1, 1)
                    part = image.crop(box)
                    mask = Image.frombytes(
                        "L", part.size, diff.crop(box).tobytes()
                    ).point([255] + [0] * 255)
                    part.paste(255, (0, 0, *part.size), mask)
                    GifImagePlugin._write_frame_data(
                        out, part, box[:2], {**options, "transparency": 255}
                    )
                previous = image
            out.write(b";")
        with Image.open(temp) as gif:
            assert gif.n_frames == len(frames) and gif.info["loop"] == 0
            for i in samples:
                gif.seek(i)
                expected = compose(i).quantize(palette=palette, dither=0).convert("RGB")
                assert not ImageChops.difference(gif.convert("RGB"), expected).getbbox()
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    print(
        f"{package}: {len(frames)} frames, {len(frames) / FPS:.2f}s, {path.stat().st_size:,} bytes"
    )
