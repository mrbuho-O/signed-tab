# Signed Tab

Three Bankr skills for billing a USD amount in WETH or cbBTC on Base, at an exchange rate neither side can fudge.

"Pay me $30 in ETH" always raises the same question: at what price? If the payee picks it, the payer has to trust them, and the other way round. Blockchain IQ signs one rate per asset each day, and a [contract on Base](https://basescan.org/address/0x1ab62916a7978d7d700930bc9176533ce16bd330) can confirm the signature. Signed Tab uses that rate the way businesses use a daily reference rate. Both agents can check it, and only one of them pays the $0.03.

| Skill | Who uses it | What it does | Cost |
| --- | --- | --- | --- |
| [tab-open](skills/tab-open/SKILL.md) | Payee | Buys the day's rate and makes a tab with exact amounts and a due time. Can split a bill up to 20 ways. | $0.03 per asset per day |
| [tab-check](skills/tab-check/SKILL.md) | Payer | Checks the signature, the arithmetic, the payee and the market price, then gives the exact transfer. | Free |
| [tab-settle](skills/tab-settle/SKILL.md) | Either | Shows which shares have been paid by looking for their exact amounts on Base. | Free |

Every share has a slightly different amount, worth at most about three cents extra. That amount is the payment reference, so payers don't need a memo or a transaction hash, and the payee can see who still owes.

## Install in Bankr

```text
install the tab-open skill from https://github.com/mrbuho-O/signed-tab/tree/main/skills/tab-open
install the tab-check skill from https://github.com/mrbuho-O/signed-tab/tree/main/skills/tab-check
install the tab-settle skill from https://github.com/mrbuho-O/signed-tab/tree/main/skills/tab-settle
```

Then ask: "Split this $90 dinner three ways in WETH."

The rate is bought with `bankr x402 call ... --max-payment 0.03`, so it comes from the agent's own Bankr wallet and can't cost more than that. I tested the payment, the scripts and the reads on Base, but not a full run inside a Bankr account.

## Test it without Bankr

You need Node.js 22.14 or later.

```sh
npm ci
npm test
npm run quote
```

`quote` checks the live price and payee without signing anything. To make the paid call, use a small, dedicated Base wallet holding at least 0.03 USDC. It needs no ETH. Put its key in `BIQ_PRIVATE_KEY` through your secret manager, not in a file or on the command line. This saves the signed rate as `price.json`:

```sh
npm run buy
```

The rest is free. Replace the address with your own, and `1593.48` with the current ETH price:

```sh
node skills/tab-open/scripts/tab.mjs open --price price.json --asset WETH --usd 90 --payee 0x1111111111111111111111111111111111111111 --split 3 --label Dinner --out tab.json
node skills/tab-check/scripts/tab.mjs check --tab tab.json --share 2 --payee 0x1111111111111111111111111111111111111111 --usd 30 --market 1593.48
node skills/tab-settle/scripts/tab.mjs settle --tab tab.json
```

On December 25, 2026 the signed WETH rate was $1,560.57 and the market was at $1,593.48. The check answered `CONFIRM` with `costAgainstMarket: "+2.11%"`, because the payer would have handed over 2.11% more than the USD amount. Anything over 2% goes to a person.

The contest entry's paid call is [this one](https://basescan.org/tx/0x9d895a4913dc26ca54c51a2b7c50fffb4b2e3a5ec768f52ef81e3110fbf820ba).

## What protects each side

- **Edited tabs.** Everything in a tab follows from its terms. `tab-check` rebuilds it and refuses if one character differs.
- **Fake rates.** Blockchain IQ's verifier contract must confirm the signature. The contract, the token addresses and the two feed IDs are fixed in the script.
- **Wrong payee.** A payer gets `PAY` only after entering the address and USD amount they expected. The skill tells the agent to ask the user, not copy them from the tab.
- **Stale rates.** The payer must enter a market price. If the gap is over 2%, the user has to agree to the rate first.
- **Double payment.** The payer sends once. If the result is unclear, `tab-settle` shows whether it arrived.
- **Double purchase.** `buy-price.mjs` signs once and never retries. If the answer is lost, it leaves a `.pending` file and won't buy again until you've checked the wallet.

The scripts never hold a key or send a transfer. Only `buy-price.mjs` reads a key, and only for the $0.03 purchase.

## Limits

- Only WETH and cbBTC, because those are the rates Blockchain IQ signs. Plain ETH sent to the payee isn't recognised.
- A tab is a request, not an escrow. It can't make anyone pay.
- Two tabs could end up with the same amount. That's very unlikely in WETH but possible in cbBTC, which has only 8 decimals. `--beside` compares a new tab with the open ones and refuses a match.
- A payer who sends a rounded amount won't be matched.
- `tab-settle` covers tabs up to seven days old. It uses a public RPC by default. Set `BASE_RPC_URL` to use your own.

`tab.mjs` has no dependencies and is the same file in all three skills, so each one installs on its own. A test checks that the copies match. Only `buy-price.mjs` and the tests use `viem`.

Built with AI help. MIT license. The paid response isn't included in this repository.
