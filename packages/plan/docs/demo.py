title = "Switch between plan and build modes"


def record(pi):
    pi.wait(0.32)
    for mode in ["plan", "build"]:
        pi.type(f"/mode {mode}")
        pi.wait(0.48)
        pi.press("Tab", 0.32)
        pi.press("Enter", 1.76)
        pi.expect("⏸ plan" if mode == "plan" else "▶ build")
    return pi.frames(suggestions=1, footer=3)
