title = "Press Esc to edit a sent prompt"
replies = {"Draft a migration": None}


def record(pi):
    prompt = "Draft a migration for orders"
    pi.wait(0.32)
    pi.type(prompt, pauses=[16])
    pi.wait(0.4)
    pi.press("Enter", 1.24)
    pi.expect("Working")
    pi.press("Esc", 1.04)
    pi.expect(prompt)
    pi.type(" without locking the table.", pauses=[7])
    pi.wait(1.96)
    pi.expect(prompt + " without locking the table.")
    assert all(
        "Navigated to" not in "".join(c.data for c in line)
        for screen in pi.shots
        for line in screen
    )
    # Keep the submitted prompt, without Pi's two blank padding rows.
    return pi.frames(history=3, trim=(1, 1))
