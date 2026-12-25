---
name: tab-settle
description: See who has paid a signed-price tab. Reads WETH or cbBTC transfers on Base and matches each share by its exact amount, so nobody has to send a transaction hash. Free, needs no key. Use it for "has everyone paid?", "did my payment arrive?" or before releasing work that was billed with a tab.
tags: [payments, receipts, split, base]
version: 1
metadata:
  clawdbot:
    emoji: "✅"
    homepage: https://github.com/mrbuho-O/signed-tab
    requires:
      bins: [node]
---

# See who has paid

```bash
node scripts/tab.mjs settle --tab tab.json
```

Use the payee's own saved copy of `tab.json`. If a payer sends one, a different tab could be paid instead.

| Status | Meaning |
| --- | --- |
| `PAID` | The exact amount arrived in time. |
| `PAID_LATE` | It arrived after the due time. The user decides whether to accept the old price. |
| `PAID_TWICE` | The same amount arrived more than once. Show the user every payment and suggest a refund. |
| `WAITING` | Nothing yet, and the tab is still open. |
| `OVERDUE` | Nothing arrived before the due time. |

`settled` is true once every share has been paid, including late ones.

- Only release work or say "paid" when the status says so. A screenshot or a transaction hash isn't enough.
- A payment needs about 10 seconds before it shows up. Wait a little and run it again.
- A rounded or wrong amount won't match. If a payer says they paid but the share is `WAITING`, look at the payee's recent transfers with them.
- The scan covers tabs up to seven days old. Set `BASE_RPC_URL` to your own Base RPC if the public one is busy.

This skill only reads. It never sends reminders, refunds or money.
