title = "Run /thinking high with /th"


def record(pi):
    pi.wait(0.32)
    pi.type("/command-aliases set th thinking high", pauses=[15, 22])
    pi.wait(0.32)
    pi.press("Enter", 2.36)
    pi.expect("Saved /th -> /thinking high")
    pi.type("/reload")
    pi.wait(0.32)
    pi.press("Enter", 1.24)
    pi.type("/th")
    pi.wait(0.8)
    pi.press("Enter", 2.08)
    pi.expect("Thinking level: high")
    return pi.frames(history=3, trim=(1, 0), suggestions=2)
