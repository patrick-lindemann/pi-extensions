---
name: trace-order
description: Trace an order from the request handler to the receipt sender.
alias: fast
tools: read, grep, find, ls
---

Follow one order ID from the request handler to the code that sends the receipt. Check what happens on retry. Cite the file and function at each step, and mark any step you couldn't verify.
