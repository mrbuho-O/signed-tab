// Buys one signed price without the Bankr CLI, for testing or for agents with their own wallet.
import { randomBytes } from 'node:crypto'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const amount = '30000' // 0.03 USDC
export const priceUrl = symbol => 'https://www.blockchainiq.co/api/x402/v1/oracle/price/' + symbol
const token = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const merchant = '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e'
const network = 'eip155:8453'
const fields = [['from', 'address'], ['to', 'address'], ['value', 'uint256'], ['validAfter', 'uint256'], ['validBefore', 'uint256'], ['nonce', 'bytes32']]
  .map(([name, type]) => ({ name, type }))

/** `spent` is true once a signed payment has left this process, whatever happened next. */
export class PaymentError extends Error {
  constructor(message, spent, transaction) {
    super(message)
    Object.assign(this, { name: 'PaymentError', spent, transaction })
  }
}

function header(response, name) {
  const value = response.headers.get(name)
  if (!value || value.length > 65536) throw Error('missing or oversized header')
  return JSON.parse(Buffer.from(value, 'base64').toString('utf8'))
}

const get = (request, url, headers) => request(url, { redirect: 'error', signal: AbortSignal.timeout(30000), headers })

/** Reads the live 402 and compares it with the pinned terms. Signs nothing. */
export async function quote(symbol, request = fetch) {
  const url = priceUrl(symbol)
  const r = await get(request, url, {})
  if (r.status !== 402) throw Error('expected HTTP 402, got ' + r.status)
  const q = header(r, 'payment-required')
  await r.body?.cancel()
  const options = q.accepts.filter(p => p.network === network)
  const p = options[0]
  if (q.x402Version !== 2 || q.resource?.url !== url || options.length !== 1 || p.scheme !== 'exact' || p.amount !== amount ||
      p.asset.toLowerCase() !== token.toLowerCase() || p.payTo.toLowerCase() !== merchant.toLowerCase() ||
      !(p.maxTimeoutSeconds >= 90) || JSON.stringify(p.extra) !== '{"name":"USD Coin","version":"2"}')
    throw Error('the payment terms changed')
  return { resource: q.resource, accepted: p }
}

/** One signature, no retry. */
export async function buyRecord(account, request = fetch, now = Date.now(), symbol = 'WETH') {
  let terms, signature
  const t = Math.floor(now / 1000)
  const authorization = { from: account.address, to: merchant, value: amount, validAfter: String(t - 5), validBefore: String(t + 90),
    nonce: '0x' + randomBytes(32).toString('hex') }
  try {
    terms = await quote(symbol, request)
    signature = await account.signTypedData({
      domain: { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: token },
      types: { TransferWithAuthorization: fields }, primaryType: 'TransferWithAuthorization', message: authorization
    })
  } catch (e) {
    throw new PaymentError('Stopped before payment: ' + e.message, false)
  }
  let transaction
  try {
    const payload = Buffer.from(JSON.stringify({ x402Version: 2, ...terms, payload: { authorization, signature } })).toString('base64')
    const r = await get(request, priceUrl(symbol), { 'PAYMENT-SIGNATURE': payload })
    const receipt = header(r, 'payment-response')
    if (/^0x[0-9a-f]{64}$/i.test(receipt.transaction)) transaction = receipt.transaction
    if (!receipt.success || receipt.network !== network || !transaction) throw Error('unexpected receipt')
    if (r.status !== 200) throw Error('HTTP ' + r.status + ' after payment')
    return { transaction, body: await r.json() }
  } catch (e) {
    throw new PaymentError(`Payment may have settled (${e.message}). Check the wallet on Base before buying again.`, true, transaction)
  }
}

async function main([command, symbol, flag, price, out = 'price.json']) {
  if (!['WETH', 'cbBTC'].includes(symbol)) throw Error('Use: quote WETH | buy WETH --pay 0.03 [FILE]')
  if (command === 'quote') {
    const { accepted } = await quote(symbol)
    return console.log(`${symbol}: ${Number(accepted.amount) / 1e6} USDC to ${accepted.payTo} on Base`)
  }
  if (command !== 'buy' || flag !== '--pay' || price !== '0.03') throw Error('Use: buy WETH --pay 0.03 [FILE]')
  const pending = out + '.pending'
  if (existsSync(out)) throw Error(out + ' already exists. Use it, or choose another file name.')
  const { privateKeyToAccount } = await import('viem/accounts')
  let account
  try { account = privateKeyToAccount(process.env.BIQ_PRIVATE_KEY) } catch { throw Error('Set BIQ_PRIVATE_KEY for a small, dedicated Base wallet') }
  try { writeFileSync(pending, account.address, { flag: 'wx' }) } catch { throw Error(`${pending} exists, so an earlier payment is unresolved. Check that wallet on Base, then delete the file.`) }
  try {
    const paid = await buyRecord(account, fetch, Date.now(), symbol)
    writeFileSync(out, JSON.stringify(paid.body), { flag: 'wx' })
    rmSync(pending)
    console.log(`Saved ${out}. Payment ${paid.transaction}`)
  } catch (e) {
    if (e.spent === false) rmSync(pending)
    throw e
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(e => {
    console.error(e.message)
    process.exitCode = 1
  })
