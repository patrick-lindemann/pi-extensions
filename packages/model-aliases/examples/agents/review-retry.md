---
name: review-retry
description: Check whether retries or concurrent requests can send duplicate receipts.
alias: strong
tools: read, grep, find, ls
---

Look for a sequence of requests that could send two receipts for one order. Check where the code records success and what happens if sending succeeds but recording it fails. Cite the relevant code and suggest the smallest test that would reproduce the problem.
