import json
from textwrap import fill

from frames import BG, ROW, WIDTH, ansi, ease, fixture, render
from PIL import Image

title = "Customize what your footer shows and where"


def record(pi):
    layouts = fixture(pi.package, "layouts.mjs")
    pi.type("Add a regression test for duplicate receipts.", pauses=[20])
    pi.wait(0.52)
    editor = pi.frames()
    examples = []
    for name, output in layouts.items():
        config = json.loads((pi.package / f"examples/{name}.json").read_text())
        rows = [
            fill(json.dumps(line), width=69, subsequent_indent="    ")
            for line in config["lines"]
        ]
        snippet = ('"lines": [\n  ' + ",\n  ".join(rows) + "\n]").splitlines()
        assert len(snippet) <= 5 and max(map(len, snippet)) <= 72 and len(output) <= 2
        image = Image.new("RGB", (WIDTH, 10 * ROW), BG)
        image.paste(
            render(ansi([f"\x1b[38;2;134;185;255m{s}\x1b[0m" for s in snippet]))
        )
        image.paste(render(ansi(output)), (0, 8 * ROW))
        examples.append(image)

    # Keep the draft in place. Only the settings and their rendered footer change.
    frames = []
    for draft in editor:
        image = examples[0].copy()
        image.paste(draft.crop((0, 0, WIDTH, 3 * ROW)), (0, 5 * ROW))
        frames.append(image)
    for example, duration in zip(examples[1:], [76, 58, 60, 62], strict=True):
        previous = frames[-1]
        example.paste(editor[-1].crop((0, 0, WIDTH, 3 * ROW)), (0, 5 * ROW))
        frames.extend(Image.blend(previous, example, ease(t / 8)) for t in range(1, 8))
        frames.extend([example] * duration)
    return frames
