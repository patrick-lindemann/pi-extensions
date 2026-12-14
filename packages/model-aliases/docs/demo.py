import json
from pathlib import Path

title = "Use the same model aliases across providers"
config = json.loads(
    (Path(__file__).parents[1] / "examples/model-aliases.json").read_text()
)


def record(pi):
    pi.setup("/model-aliases", "Preset daily")
    pi.wait(1.8)
    pi.type("/model-aliases use review", pauses=[13])
    pi.wait(0.52)
    pi.press("Tab", 0.32)
    pi.press("Enter", 2.68)
    pi.expect("strong: openai-codex/")
    pi.expect("fast: anthropic/claude-haiku")
    return pi.frames(history=5, suggestions=1)
