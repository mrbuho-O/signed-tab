// Signed-price tabs. No dependencies, no keys, never sends a transaction.
// The same file ships in each skill so that every skill installs on its own.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const VERIFIER = '0x1ab62916a7978d7d700930bc9176533ce16bd330' // BIQVerifier on Base
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const CONFIRMATIONS = 50 // about 10 seconds
const CHUNK = 40000 // blocks per log request
const MAX_DRIFT = 0.02 // how far the signed rate may be from the market before a person is asked

// step and tags: each tab adds a small random number of steps, worth a cent or less, so that its
// amounts are unlikely to match another tab's.
export const assets = {
  WETH: { address: '0x4200000000000000000000000000000000000006', decimals: 18, step: 10n ** 6n, tags: 1000000,
    feedId: '0x48b1d1ffbb50aaf94817d4c1cf0901823a9788a29078dbdcd1a27c0ca1bf4f3e' }, // keccak256("BIQ_PRICE_BASE:WETH/USD")
  cbBTC: { address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8, step: 1n, tags: 10,
    feedId: '0xdcb1cb501922ffe272dca25dc579e39bc34dd3cddc04739d685d80f8376678f8' } // keccak256("BIQ_PRICE_BASE:cbBTC/USD")
}

const ADDRESS = /^0x[0-9a-f]{40}$/i
const need = (ok, message) => { if (!ok) throw Error(message) }

function decimal(units, places) {
  const s = units.toString().padStart(places + 1, '0')
  return (s.slice(0, -places) + '.' + s.slice(-places)).replace(/\.?0+$/, '')
}

function micros(usd) {
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(usd)
  need(m, 'USD amount must look like 25 or 25.50')
  const v = BigInt(m[1]) * 1000000n + BigInt((m[2] || '').padEnd(2, '0')) * 10000n
  need(v > 0n, 'USD amount must be greater than zero')
  return v
}

/** Takes the API answer, or the object inside it, and keeps only what the signature covers. */
export function readPrice(body, symbol) {
  const d = body?.data ?? body
  const asset = assets[symbol]
  need(asset, 'Asset must be WETH or cbBTC')
  const r = d?.report
  need(r && r.feedId?.toLowerCase() === asset.feedId, 'The report is not a ' + symbol + ' price')
  need(/^[1-9]\d{0,40}$/.test(r.value) && Number.isInteger(r.decimals) && r.decimals >= 0 && r.decimals <= 18, 'Unexpected price')
  need(/^\d{10}$/.test(r.observedAt) && /^\d{10}$/.test(r.expiresAt) && Number(r.expiresAt) > Number(r.observedAt), 'Unexpected price times')
  need(/^0x[0-9a-f]{64}$/i.test(r.metaHash) && /^0x[0-9a-f]{130}$/i.test(d.signature), 'Unexpected signature')
  const { feedId, value, decimals, observedAt, expiresAt, metaHash } = r
  return { report: { feedId, value, decimals, observedAt, expiresAt, metaHash }, signature: d.signature }
}

/**
 * Everything in a tab follows from these inputs, so the payer can rebuild it and compare.
 * Each share gets a slightly different amount. That amount is the payment reference.
 */
export function build({ price, symbol, usd, payee, split = 1, minutes = 60, label = '', opened }) {
  const asset = assets[symbol]
  need(asset, 'Asset must be WETH or cbBTC')
  need(ADDRESS.test(payee) && !/^0x0{40}$/.test(payee), 'Payee must be a Base address')
  need(payee.toLowerCase() !== asset.address.toLowerCase(), 'Payee is the token contract')
  need(Number.isInteger(split) && split >= 1 && split <= 20, 'Split must be 1 to 20')
  need(Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440, 'Minutes must be 5 to 1440')
  need(typeof label === 'string' && /^[\w .,#&()+-]{0,60}$/.test(label), 'Label allows 60 plain characters')
  const { report } = price
  const start = Date.parse(opened) / 1000
  need(Number.isInteger(start) && new Date(start * 1000).toISOString() === opened, 'Unexpected opening time')
  need(start >= Number(report.observedAt), 'The tab is older than its price')
  need(start + minutes * 60 <= Number(report.expiresAt), 'The price expires before the tab is due. Use fewer minutes or buy a new price')
  const total = micros(usd)
  need(total / BigInt(split) >= 10000n, 'Each share must be at least 0.01 USD')
  const terms = { version: 1, network: 'eip155:8453', asset: symbol, token: asset.address, payee: payee.toLowerCase(), usd, split, minutes, label, opened, price }
  const seed = createHash('sha256').update(JSON.stringify(terms)).digest()
  const tag = BigInt(seed.readUInt32BE(0) % asset.tags)

  const cents = total / 10000n
  // Odd cents go to the last shares, so each amount is larger than the one before and none repeat.
  const shares = Array.from({ length: split }, (_, i) => {
    const part = cents / BigInt(split) + (BigInt(split - i) <= cents % BigInt(split) ? 1n : 0n)
    const top = part * 10n ** BigInt(asset.decimals + report.decimals)
    const bottom = 100n * BigInt(report.value) * asset.step
    const units = ((top + bottom - 1n) / bottom + tag + BigInt(i) + 1n) * asset.step
    return { share: i + 1, usd: decimal(part, 2), amount: decimal(units, asset.decimals), units: units.toString() }
  })
  return { ...terms, id: seed.toString('hex').slice(0, 16), priceUsd: decimal(BigInt(report.value), report.decimals),
    priced: new Date(Number(report.observedAt) * 1000).toISOString(), due: new Date((start + minutes * 60) * 1000).toISOString(), shares }
}

/** Rebuilds the tab from its own terms. Any edited amount, payee, date or token shows up here. */
export function intact(tab) {
  try {
    const again = build({ price: readPrice(tab.price, tab.asset), symbol: tab.asset, usd: tab.usd, payee: tab.payee,
      split: tab.split, minutes: tab.minutes, label: tab.label, opened: tab.opened })
    return JSON.stringify(again) === JSON.stringify(tab)
  } catch {
    return false
  }
}

/** Reads only, so retrying is safe. */
export function reader(url = process.env.BASE_RPC_URL || 'https://base-rpc.publicnode.com', request = fetch, wait = 1500) {
  let id = 0
  const rpc = async (method, params) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await request(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })
        const d = await r.json()
        if (!r.ok || d.error || d.result == null) throw Error('RPC refused ' + method)
        return d.result
      } catch (e) {
        if (attempt === 3) throw Error('Base RPC unavailable: ' + e.message)
        await new Promise(done => setTimeout(done, wait * 2 ** attempt))
      }
    }
  }
  return async (method, params) => {
    if (!id) need(await rpc('eth_chainId', []) === '0x2105', 'RPC is not Base mainnet')
    return rpc(method, params)
  }
}

/** Asks BIQVerifier on Base whether the price is signed by Blockchain IQ and still valid. Free. */
export async function signed({ report, signature }, rpc) {
  const word = v => BigInt(v).toString(16).padStart(64, '0')
  const data = '0x8fe5b500' + // isValid((bytes32,int256,uint8,uint64,uint64,bytes32),bytes)
    [report.feedId, report.value, report.decimals, report.observedAt, report.expiresAt, report.metaHash].map(word).join('') +
    word(224) + word(65) + signature.slice(2).padEnd(192, '0')
  const answer = await rpc('eth_call', [{ to: VERIFIER, data }, 'latest'])
  need(/^0x0{63}[01]$/.test(answer), 'Unexpected verifier answer')
  return answer.endsWith('1')
}

export async function open(options, rpc, now = Date.now()) {
  const price = readPrice(options.body, options.symbol)
  const tab = build({ ...options, price, opened: new Date(Math.floor(now / 1000) * 1000).toISOString() })
  for (const other of options.beside ?? [])
    need(other.token !== tab.token || other.payee !== tab.payee || !other.shares.some(o => tab.shares.some(s => s.units === o.units)),
      'Another tab uses the same amount. Run this again for a new one')
  need(await signed(price, rpc), 'The price signature is not valid')
  return tab
}

/**
 * PAY only when the payer already knew the payee and the USD amount, both match, and the signed
 * rate is close to a market price the payer looked up, or the user agreed to the gap. `market` is
 * USD per whole token. The transfer command only appears with PAY.
 */
export async function check(tab, { payee, usd, market, rate, share = 1 } = {}, rpc, now = Date.now()) {
  need(market === undefined || (/^\d{1,9}(\.\d{1,18})?$/.test(market) && Number(market) > 0), 'Market price must look like 3120.55')
  const reasons = []
  if (!intact(tab)) return { verdict: 'REFUSE', reasons: ['tab_was_changed'] }
  const line = tab.shares[share - 1]
  if (!line) return { verdict: 'REFUSE', reasons: ['no_such_share'] }
  if (!(await signed(tab.price, rpc))) reasons.push('price_not_signed_or_expired')
  if (Date.parse(tab.opened) > now + 60000) reasons.push('tab_dated_in_future')
  if (Date.parse(tab.due) <= now) reasons.push('tab_is_past_due')
  if (payee && payee.toLowerCase() !== tab.payee) reasons.push('different_payee')
  if (usd && micros(usd) !== micros(line.usd)) reasons.push('different_usd_amount')
  const facts = { id: tab.id, payee: tab.payee, usd: line.usd, asset: tab.asset, amount: line.amount,
    signedPriceUsd: tab.priceUsd, priced: tab.priced, due: tab.due }
  const drift = market && Number(market) / Number(tab.priceUsd) - 1
  if (market) facts.costAgainstMarket = (drift >= 0 ? '+' : '') + (drift * 100).toFixed(2) + '%'
  if (reasons.length) return { verdict: 'REFUSE', reasons, ...facts }
  if (!payee) reasons.push('confirm_payee')
  if (!usd) reasons.push('confirm_usd_amount')
  if (!market) reasons.push('compare_market_price')
  else if (Math.abs(drift) > MAX_DRIFT && rate !== 'agreed') reasons.push('rate_differs_from_market')
  if (reasons.length) return { verdict: 'CONFIRM', reasons, ...facts }
  return { verdict: 'PAY', reasons, ...facts,
    command: `bankr wallet transfer --to ${tab.payee} --token ${tab.token} --amount ${line.amount} --chain base` }
}

/** Finds a block at or before a moment by reading timestamps. Block times on Base have changed before. */
async function blockBefore(seconds, head, rpc) {
  const read = async n => {
    const b = await rpc('eth_getBlockByNumber', ['0x' + n.toString(16), false])
    return { n: parseInt(b.number, 16), t: parseInt(b.timestamp, 16) }
  }
  let near = head
  let gap = 5000
  while (near.t > seconds) {
    need(gap < 20000000, 'Could not find the first block')
    const older = await read(Math.max(1, near.n - gap))
    const rate = Math.max(0.05, (near.t - older.t) / (near.n - older.n))
    near = older
    gap = Math.ceil((near.t - seconds) / rate * 1.05) + 50
  }
  return near.n
}

/** Looks for each share's exact amount arriving at the payee. No transaction hash needed. */
export async function settle(tab, rpc, now = Date.now()) {
  need(intact(tab), 'The tab was changed')
  const start = Date.parse(tab.opened) / 1000
  const due = Date.parse(tab.due) / 1000
  const latest = await rpc('eth_getBlockByNumber', ['latest', false])
  const head = { n: parseInt(latest.number, 16), t: parseInt(latest.timestamp, 16) }
  need(Math.abs(now / 1000 - head.t) < 300, 'The RPC is behind')
  need(head.t < start + 7 * 86400, 'The tab is more than seven days old. Use an archive explorer')
  const first = await blockBefore(start, head, rpc)
  const last = head.n - CONFIRMATIONS
  const logs = []
  for (let from = first; from <= last; from += CHUNK)
    logs.push(...await rpc('eth_getLogs', [{ address: tab.token, fromBlock: '0x' + from.toString(16),
      toBlock: '0x' + Math.min(last, from + CHUNK - 1).toString(16), topics: [TRANSFER, null, '0x' + tab.payee.slice(2).padStart(64, '0')] }]))

  const shares = []
  for (const s of tab.shares) {
    const hits = logs.filter(l => !l.removed && l.topics?.length === 3 && l.address.toLowerCase() === tab.token.toLowerCase() &&
      BigInt(l.topics[2]) === BigInt(tab.payee) && BigInt(l.data) === BigInt(s.units))
    const seen = []
    for (const l of hits) {
      const block = await rpc('eth_getBlockByNumber', [l.blockNumber, false])
      const t = parseInt(block.timestamp, 16)
      if (t >= start) seen.push({ tx: l.transactionHash, from: '0x' + l.topics[1].slice(26), at: new Date(t * 1000).toISOString(), late: t > due })
    }
    const status = !seen.length ? (now / 1000 > due ? 'OVERDUE' : 'WAITING') : seen.length > 1 ? 'PAID_TWICE' : seen[0].late ? 'PAID_LATE' : 'PAID'
    shares.push({ share: s.share, usd: s.usd, amount: s.amount, status, payments: seen })
  }
  return { id: tab.id, asset: tab.asset, payee: tab.payee, due: tab.due, settled: shares.every(s => s.status.startsWith('PAID')), shares }
}

function options(args) {
  const out = {}
  for (let i = 0; i < args.length; i += 2) {
    need(args[i].startsWith('--') && args[i + 1] !== undefined, 'Options look like --name value')
    out[args[i].slice(2)] = args[i + 1]
  }
  return out
}

async function main([command, ...args]) {
  const o = options(args)
  const load = file => { need(file, 'A file is missing'); return JSON.parse(readFileSync(file, 'utf8')) }
  const whole = v => v === undefined ? undefined : Number(v)
  if (command === 'open') {
    const tab = await open({ body: load(o.price), symbol: o.asset, usd: o.usd, payee: o.payee, split: whole(o.split), minutes: whole(o.minutes), label: o.label,
      beside: o.beside?.split(',').map(load) }, reader())
    if (o.out) writeFileSync(o.out, JSON.stringify(tab, null, 2) + '\n', { flag: 'wx' })
    return tab
  }
  if (command === 'check') return check(load(o.tab), { payee: o.payee, usd: o.usd, market: o.market, rate: o.rate, share: whole(o.share) }, reader())
  if (command === 'settle') return settle(load(o.tab), reader())
  throw Error('Use: open --price FILE --asset WETH|cbBTC --usd 25 --payee 0x... [--split 3] [--minutes 60] [--label TEXT] [--beside a.json,b.json] [--out FILE] | check --tab FILE [--payee 0x...] [--usd 25] [--market 3120.55] [--rate agreed] [--share 1] | settle --tab FILE')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(r => {
    console.log(JSON.stringify(r, null, 2))
    if (r.verdict === 'REFUSE') process.exitCode = 2
  }, e => {
    console.error(e.message)
    process.exitCode = 1
  })
