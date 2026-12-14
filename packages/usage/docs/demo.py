from frames import CELL, PAD, ansi, ease, fixture, render, row

title = "Check quotas and reset times with /usage"
replies = {
    "order 421": (
        0,
        "The retry handler sends the receipt again. It never checks whether the order already has one.",
        False,
    ),
    "test that": (
        0,
        "Send two requests with the same order ID. Check that the second request succeeds without sending another receipt.",
        False,
    ),
}


def record(pi):
    screens = fixture(pi.package, "panel.mjs")
    height = max(map(len, screens))
    panels, bounds = [], []
    for screen in screens:
        # Align the keyboard hints even when a provider has fewer quota windows.
        lines = ansi(screen[:-3] + [""] * (height - len(screen)) + screen[-3:])
        panels.append(render(lines))
        selected = [i for i, cell in enumerate(lines[0]) if cell.bg != "default"]
        bounds.append((PAD + CELL * min(selected), PAD + CELL * (max(selected) + 1)))

    frames = []
    for i, panel in enumerate(panels):
        frames.extend([panel] * [56, 56, 59, 76, 52][i])
        if i == len(panels) - 1:
            break
        pi.keys[len(frames)] = "Tab"
        start, end = bounds[i], bounds[i + 1]
        tabs = ansi([screens[i][0]])[0]
        for tick in range(1, 7):
            t = ease(tick / 7)
            left, right = [round(a + (b - a) * t) for a, b in zip(start, end)]
            cells = tuple(
                c._replace(bg="2b4b72" if left <= PAD + x * CELL < right else "default")
                for x, c in enumerate(tabs)
            )
            strip = row(cells)
            frame = (panel if tick < 4 else panels[i + 1]).copy()
            frame.paste(strip)
            frames.append(frame)

    pi.setup(
        "Why did order 421 get two receipts after a retry?", "order already has one."
    )
    pi.setup("How would you test that?", "another receipt.")
    pi.keys[len(frames)] = "Esc"
    pi.wait(0.32)
    pi.type("/usage")
    pi.wait(0.4)
    frames.extend(pi.frames(history=height - 6, suggestions=1))
    pi.keys[len(frames)] = "Enter"
    frames.extend([panels[0]] * 14)
    return frames
