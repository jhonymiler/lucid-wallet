# Payment requests

Lucid can charge an exact amount the way Pix does in Brazil: the merchant creates a request, shows a QR code or
sends a link, and the wallet marks the request as paid when the money arrives. Every request is paid into the
**same address**. There is no address per customer, no smart contract and no server.

The hard part is not receiving the money. It is knowing **which request** a payment settles, when thousands of
payments land in one address and some of them come from exchanges that take a fee from the amount. This page
describes how Lucid answers that, and where the answer stops.

## How a payment is matched

Each incoming transfer of the requested token is checked against the open requests of that address, in this
order. The first rule that gives a single answer wins.

| # | Rule | Who produces it | Survives a fee taken from the amount |
|---|---|---|---|
| 1 | **Reference** in the transaction's calldata (ERC-8021) | Wallets that read the payment link, Lucid included | Yes |
| 2 | **Exact amount** requested | Any wallet or exchange that sends the amount as shown | No |
| 3 | **Code** in the last digits of the amount | Exchanges that take a flat withdrawal fee | Yes, within the request's tier |

A payment none of the rules ties to exactly one request is listed as **unmatched**, and the merchant links it to
the right request in one click. Lucid never guesses: a payment two requests could explain stays unmatched.

Every settled request records how it was found (`reference`, `amount`, `code` or `manual`), the transaction, the
payer and, when the payment was short, the fee that was taken.

## The amount

A request's price has at most two decimals, like any price. The four digits right after the cents are the
request's code, so the position itself separates price and code:

```text
  50.00 | 0042      ->  50.000042 USDC
  price   code
```

Tokens need at least six decimals (USDC and USDT have six, DAI has eighteen). Requests are offered in
stablecoins only, because a price in a volatile coin is not a price.

### Tiers: which fees a code survives

Withdrawal fees at exchanges are flat amounts, and almost all of them have at most four decimals (see
[Fee study](#fee-study)). A fee of `0.0098` changes the third and fourth decimal of the amount but leaves the
fifth and sixth alone. So the code does not need all four digits to be unique: only the ones a fee cannot reach.

| Tier | Trailing digits kept unique | Survives fees with | Codes per price band |
|---|---|---|---|
| 2 | 2 | up to 4 decimals (`0.0098`, `1.0522`) | 99 |
| 3 | 3 | up to 3 decimals (`0.015`) | 9 more |
| 4 | 4 | whole cents (`0.01`, `4`, `10`) | the rest, up to 9,999 |

A new request gets the best tier that is still free in its **price band**: requests whose amounts are within
`10` tokens of each other (the largest flat fee observed) plus one cent. Two requests conflict when their
amounts are in the same band and their codes agree on the digits the lower tier keeps unique. Requests far
apart in price reuse the same codes.

When a band is full, a new request still gets a code that keeps its exact amount unique. A fee-deducted payment
may then fit two requests; it is left unmatched instead of being assigned to the wrong one.

### Matching by code

A payment `v` settles a request with amount `A` and tier `k` by its code when all of these hold:

- same network, token and receiving address, and the payment arrived after the request was created;
- `v < A` and `A − v ≤ 10` tokens;
- `A − v` is a multiple of `10^k` units of `0.000001` token (the fee left the last `k` digits alone);
- no other open request satisfies the same conditions.

A payment that arrives after the request expired is still matched and marked **paid late**.

## The payment link

The QR code and the copied link are an [EIP-681](https://eips.ethereum.org/EIPS/eip-681) ERC-20 transfer, so
any wallet that scans payment QR codes fills in the token, the recipient and the amount:

```text
ethereum:<token>@<chainId>/transfer?address=<merchant>&uint256=<amount>&reference=<id>
```

`reference` is an extra parameter. Wallets that do not know it ignore it; wallets that do write it into the
payment as described below.

## The reference in the transaction (ERC-8021)

[ERC-8021](https://github.com/ethereum/ERCs/pull/1209) (Transaction Attribution, a proposal still in review) defines
a suffix appended to a transaction's calldata. The
suffix is read from the end, so the token contract never sees it: `transfer(address,uint256)` reads its two
arguments and ignores the trailing bytes. Lucid uses schema `2`, a CBOR map, and puts the request id in its
free-form metadata map `m`:

```text
calldata   = transfer(to, amount) ∥ suffix
suffix     = cbor ∥ cborLength (2 bytes) ∥ 0x02 ∥ 0x80218021802180218021802180218021
cbor       = { "m": { "ref": "<id>" } }
```

For request `CF43A5` the suffix is:

```text
a1 61 6d a1 63 726566 66 434634334135   {"m": {"ref": "CF43A5"}}
000f                                    length: 15 bytes
02                                      schema 2
80218021802180218021802180218021        ERC-8021 marker
```

The same layout is produced by `Attribution.toDataSuffix({ metadata: { ref } })` in the
[ox](https://github.com/wevm/ox) library, and a suffix that also carries other attribution keys (`a`, `w`, `s`,
`r`) is read the same way. A reference is 1 to 64 characters from `A–Z a–z 0–9 - _ .`.

To read it, Lucid fetches the transaction of each new incoming transfer (`eth_getTransactionByHash`) once and
parses the end of its input. The reference only counts for a request of the same network, token and address,
so a payment cannot settle another merchant's request by copying its id.

## What this solves, and what it does not

| Problem | Status |
|---|---|
| Which customer paid which charge, with one address for everything | Solved: reference, exact amount or code |
| Exchange withdrawal fees taken from the amount | Solved for flat fees up to `10` tokens with at most four decimals, and the fee is recorded |
| Late payments | Matched and marked as late |
| Duplicate payments, overpayments, rounded amounts | Listed as unmatched for a person to decide |
| Ambiguous payments | Never assigned automatically |
| Payments from smart-contract wallets (ERC-4337) | Matched by amount or code; the reference sits inside the bundle and is not read yet |
| Exchanges that only accept two decimals | Matched only if the exchange sends the exact amount; otherwise unmatched |
| Accounting export, invoices, webhooks to an ERP | Not part of the wallet |

## Fee study

Withdrawal fees for USDC and USDT were collected from the public fee pages of major exchanges in November 2026.

- Fees are **flat per withdrawal**, not a percentage of the amount, with rare exceptions (one exchange charges
  a percentage with a minimum on one network).
- Most are **whole cents**: `0.01`, `0.07`, `0.5`, `1.99`, `4`.
- Some have **three or four decimals**: `0.015`, `0.011`, `0.033`, `0.0098`, `1.0522`.
- One outlier had seven decimals; a fee like that breaks the code, and the payment is left unmatched.
- The largest flat fee seen was **`10`**, which sets the limit of a price band.
- Fees change often and some are dynamic, so Lucid does not keep a fee table: the tiers only assume a fee's
  number of decimals.

## Where it lives in the code

| Part | File |
|---|---|
| Code allocation, tiers, matching, EIP-681 link, ERC-8021 encode and decode (with tests) | `core/src/payment.rs` |
| Requests in storage, payment scan, reference lookup, notifications | `extension/background.js` (`watchRequests`, `createRequest`, `readPaymentLink`) |
| Request screens, pasting a payment link into Send | `extension/panel.js` |
