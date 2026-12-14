title = "Catch up on a session with /recap"
config = {"display": {"color": "accent"}}
replies = {
    "stepped away": (
        0.9,
        "Retries send a second receipt. Next: test two requests with the same order ID.",
        False,
    ),
    "order 421": (
        0,
        "The retry handler sends the receipt again. It never checks whether the order already has one.",
        False,
    ),
}


def record(pi):
    pi.setup(
        "Why did order 421 get two receipts after a retry?", "order already has one."
    )
    pi.wait(0.32)
    pi.type("/recap")
    pi.wait(0.36)
    pi.press("Enter", 3.32)
    pi.expect("Recap: Retries send a second receipt.")
    pi.type("Write that test.")
    pi.wait(1.32)
    return pi.frames(history=6, widget=2, suggestions=1)
