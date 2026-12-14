title = "Name a session from the first prompt"
replies = {
    "title only": (0.6, "Fix duplicate receipts", False),
    "order 421": (
        1.05,
        "The retry handler sends the receipt again. It never checks whether the order already has one.",
        True,
    ),
}


def record(pi):
    pi.child.send("Why did order 421 get two receipts after a retry?\r")
    # Start on the submitted prompt, after Pi has cleared the input field.
    pi.read(0.24)
    pi.expect("Working")
    pi.keys[0] = "Enter"
    pi.wait(3.4)
    pi.expect("~/shop • Fix duplicate receipts")
    pi.expect("order already has one.")
    pi.type("Can you reproduce it?")
    pi.wait(1.48)
    return pi.frames(history=8)
