#!/usr/bin/env node
// One-time setup of a Dash Platform identity for publishing a website, built on
// pshenmic's SDKs (dash-core-sdk, dash-platform-sdk, pshenmic-dpp) and the
// Dashscan API:
//
//   1. asks for a recovery phrase; it stays in memory and is never written or sent
//   2. shows an address of that phrase and waits until the coins arrive
//   3. locks the coins into a new identity with the key set of Dash wallets (DIP-13)
//   4. registers DPNS names; a contested name enters the masternode vote
//   5. adds a deploy key limited to the Dash Sites contract, with a budget and an expiry
//   6. writes the deploy key file (0600) and, on request, stores GitHub secrets
//
// Every step is checked before it is taken, so the same command continues an
// interrupted run. Progress without secrets is kept in the state file.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { DashCoreSDK, InstantLock, Output, PrivateKey, Script, Transaction, TransactionType, Input } from 'dash-core-sdk'
import { AssetLockTx } from 'dash-core-sdk/src/types/ExtraPayload/AssetLockTx.js'
import { DashPlatformSDK } from 'dash-platform-sdk'
import createDocument from 'dash-platform-sdk/src/documents/create.js'
import createDocumentTransition from 'dash-platform-sdk/src/documents/createStateTransition.js'
import { KeyPairController } from 'dash-platform-sdk/src/keyPair/index.js'
import stringToIndexValueBytes from 'dash-platform-sdk/src/utils/stringToIndexValueBytes.js'
import { ContractBoundsWASM, IdentifierWASM, IdentityPublicKeyInCreationWASM, IdentityUpdateTransitionWASM, PrefundedVotingBalanceWASM, PrivateKeyWASM } from 'pshenmic-dpp'

const COIN_TYPE = { mainnet: 5, testnet: 1 }
const DASHSCAN = { mainnet: 'https://dashscan.pshenmic.dev', testnet: 'https://testnet.dashscan.pshenmic.dev' }
const EXPLORER = { mainnet: 'https://platform-explorer.com', testnet: 'https://testnet.platform-explorer.com' }
const SITES_CONTRACT = { mainnet: 'GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3', testnet: 'CjzpdgCPJdLgVZdUu8SNacWVnrhDv34LstjPdBeJ4dT' }
const SITE_HOST = { mainnet: 'dash.site', testnet: 'id.dashhq.org' }
const DPNS_CONTRACT_ID = 'GWRSAVFMjXx8HpQFaNJMqBV7MBgMK4br5UESsB4S31Ec'
const CONTESTED_INDEX = 'parentNameAndLabel'
const VOTE_TALLY = 1
const KEY_TYPE = 'ECDSA_SECP256K1'
const DUFFS_PER_DASH = 100_000_000n
const CREDITS_PER_DUFF = 1000n
// Paid once for a contested name on protocol 15, funds the vote of the masternodes
const CONTEST_FEE_CREDITS = 10_000_000_000n
// Rough upper bounds, shown in the plan and used to refuse a deposit that cannot cover the steps
const NAME_FEE_CREDITS = 300_000_000n
const IDENTITY_FEE_DUFFS = 300_000n
const KEY_FEE_CREDITS = 100_000_000n
const FEE_PER_BYTE = 1n
const MAX_FEE_DUFFS = 100_000n
const IDENTITY_SCAN = 10
const POLL_MS = 10_000
const PROOF_TIMEOUT_MS = 20 * 60_000

// Same set as the Dash wallets, so they can use the identity as well
const IDENTITY_KEYS = [
  { id: 0, purpose: 'AUTHENTICATION', securityLevel: 'MASTER' },
  { id: 1, purpose: 'AUTHENTICATION', securityLevel: 'CRITICAL' },
  { id: 2, purpose: 'AUTHENTICATION', securityLevel: 'HIGH' },
  { id: 3, purpose: 'ENCRYPTION', securityLevel: 'MEDIUM' },
  { id: 4, purpose: 'DECRYPTION', securityLevel: 'MEDIUM' },
  { id: 5, purpose: 'TRANSFER', securityLevel: 'CRITICAL' }
]

const USAGE = `Usage: setup-identity --network mainnet|testnet --names <label,label> [options]

Creates a Dash Platform identity from a recovery phrase, registers DPNS names
and adds a deploy key for dash-platform-deploy. Run it again to continue.

Options:
  --network <net>        mainnet or testnet (required)
  --names <list>         DPNS labels without ".dash", comma separated (required)
  --amount <dash>        deposit to wait for, default 0.5
  --budget <dash>        spending limit of the deploy key, default 0.5
  --expires-days <n>     the deploy key stops working after n days, default 365
  --key-out <file>       deploy key file, default deploy-key.<network>.json
  --state <file>         progress file, default setup-identity.<network>.json
  --identity-index <n>   use this DIP-13 identity index instead of the first free one
  --passphrase           also ask for the BIP39 passphrase of the phrase
  --github-repo <o/r>    store DASH_IDENTITY_ID and DASH_DEPLOY_KEY there with gh
  --github-env <name>    environment of those secrets, default dash-platform
  --yes                  do not ask to confirm the plan
  --help                 show this text`

class UserError extends Error {}

// Known once the options are read, for the closing message
let statePath = null

// ---------------------------------------------------------------- input

let pipedLines = null

async function readPipedLine () {
  pipedLines ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const { value, done } = await pipedLines.next()

  if (done) {
    throw new UserError('Input ended before every question was answered')
  }

  return value
}

async function ask (question) {
  if (!process.stdin.isTTY) {
    process.stdout.write(question + '\n')
    return (await readPipedLine()).trim()
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout })

  try {
    return await new Promise(resolve => rl.question(question, answer => resolve(answer.trim())))
  } finally {
    rl.close()
  }
}

const PHRASE_LENGTHS = new Set([12, 15, 18, 21, 24])
// The Russian keyboard layout types these letters on the keys of a-z
const RUSSIAN_LAYOUT = Object.fromEntries([...'йцукенгшщзфывапролдячсмить'].map((char, i) => [char, 'qwertyuiopasdfghjklzxcvbnm'[i]]))

/**
 * Reads the words of a typed or pasted phrase: terminal escape codes, numbering,
 * commas and line breaks are separators, and letters typed in the Russian layout
 * become the Latin letters of the same keys.
 */
function phraseWords (raw) {
  let text = raw.replace(/\x1b\[[0-9;?]*[~A-Za-z]/g, ' ').normalize('NFKC').toLowerCase()
  const russianLayout = /[а-яё]/.test(text)

  if (russianLayout) {
    text = [...text].map(char => RUSSIAN_LAYOUT[char] ?? char).join('')
  }

  return { words: text.split(/[^a-z\u0080-\uffff]+/).filter(Boolean), russianLayout }
}

// What is wrong with a phrase, told by word positions only so nothing secret reaches the screen
function checkPhrase (raw) {
  const { words, russianLayout } = phraseWords(raw)
  const phrase = words.join(' ')
  const notes = russianLayout ? ['letters typed in the Russian layout were read as the Latin letters of the same keys'] : []

  if (PHRASE_LENGTHS.has(words.length) && validateMnemonic(phrase, wordlist)) {
    return { phrase, notes, problem: null }
  }

  const known = new Set(wordlist)
  const unknown = words.map((word, index) => known.has(word) ? null : index + 1).filter(index => index != null)
  const problems = []

  if (!PHRASE_LENGTHS.has(words.length)) {
    problems.push(`it has ${words.length} word${words.length === 1 ? '' : 's'}; a phrase has 12, 15, 18, 21 or 24`)
  }

  if (unknown.length > 0) {
    problems.push(`word${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not in the BIP39 English list (a typo, or another language)`)
  } else if (PHRASE_LENGTHS.has(words.length)) {
    problems.push('every word is in the BIP39 list, but the checksum does not match: one word is wrong or two are swapped. Electrum seeds are not BIP39 and do not work here')
  }

  return { phrase: null, notes, problem: problems.join('; ') }
}

// Nothing typed is echoed, so the phrase does not stay on the screen. For a phrase,
// Enter finishes only at a full word count, so a list pasted one word per line
// arrives whole; a second Enter in a row finishes anyway
async function askHidden (question, { phrase = false } = {}) {
  if (!process.stdin.isTTY) {
    process.stdout.write(question + '\n')
    return await readPipedLine()
  }

  const { stdin } = process
  // Echo is off before the question appears, so even an instant paste is not shown
  stdin.setRawMode(true)
  process.stdout.write(question)

  return await new Promise((resolve, reject) => {
    let value = ''
    let afterEnter = false
    const finish = (error) => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
      error == null ? resolve(value) : reject(error)
    }
    const onData = (chunk) => {
      const chars = [...chunk]

      for (let i = 0; i < chars.length; i++) {
        const char = chars[i]

        if (char === '\u0003') return finish(new UserError('Cancelled'))

        if (char === '\r' || char === '\n') {
          // A pasted \r\n is one line break
          if (char === '\n' && chars[i - 1] === '\r') continue

          const count = phraseWords(value).words.length

          if (!phrase || PHRASE_LENGTHS.has(count) || afterEnter) return finish()

          value += ' '
          afterEnter = true

          // Only when typing pauses here, not in the middle of a paste
          if (count > 0 && i === chars.length - 1) {
            process.stdout.write(`\r\n   ${count} word${count === 1 ? '' : 's'} so far: type the rest, or press Enter again to check them\r\n`)
          }

          continue
        }

        afterEnter = false

        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else value += char
      }
    }

    stdin.setEncoding('utf8')
    stdin.resume()
    stdin.on('data', onData)
  })
}

async function readPhrase () {
  for (let attempt = 1; ; attempt++) {
    const { phrase, notes, problem } = checkPhrase(await askHidden('\nRecovery phrase (input is hidden): ', { phrase: true }))

    for (const note of notes) console.log(`   Note: ${note}`)

    if (phrase != null) {
      console.log(`   Phrase accepted: ${phrase.split(' ').length} words`)
      return phrase
    }

    if (attempt >= 3 || !process.stdin.isTTY) throw new UserError(`This is not a valid BIP39 recovery phrase: ${problem}`)

    console.log(`   Not a valid BIP39 phrase: ${problem}. Try again (${3 - attempt} attempt${3 - attempt === 1 ? '' : 's'} left).`)
  }
}

function parseOptions () {
  const { values } = parseArgs({
    options: {
      network: { type: 'string' },
      names: { type: 'string' },
      amount: { type: 'string', default: '0.5' },
      budget: { type: 'string', default: '0.5' },
      'expires-days': { type: 'string', default: '365' },
      'key-out': { type: 'string' },
      state: { type: 'string' },
      'identity-index': { type: 'string' },
      passphrase: { type: 'boolean', default: false },
      'github-repo': { type: 'string' },
      'github-env': { type: 'string', default: 'dash-platform' },
      yes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  })

  if (values.help) {
    console.log(USAGE)
    process.exit(0)
  }

  const network = values.network

  if (network !== 'mainnet' && network !== 'testnet') {
    throw new UserError('--network must be mainnet or testnet\n\n' + USAGE)
  }

  const names = (values.names ?? '').split(',').map(name => name.trim()).filter(Boolean)

  if (names.length === 0) {
    throw new UserError('--names needs at least one label\n\n' + USAGE)
  }

  for (const label of names) {
    if (!isValidLabel(label)) {
      throw new UserError(`"${label}" is not a valid DPNS label: 3-63 letters, digits and inner hyphens, without ".dash"`)
    }
  }

  const days = Number(values['expires-days'])

  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new UserError('--expires-days must be a whole number from 1 to 3650')
  }

  const index = values['identity-index']

  if (index != null && !/^\d+$/.test(index)) {
    throw new UserError('--identity-index must be a whole number')
  }

  if (values['github-repo'] != null && !/^[\w.-]+\/[\w.-]+$/.test(values['github-repo'])) {
    throw new UserError('--github-repo must look like owner/repo')
  }

  return {
    network,
    names,
    amountDuffs: dashToDuffs(values.amount, '--amount'),
    budgetCredits: dashToDuffs(values.budget, '--budget') * CREDITS_PER_DUFF,
    expiresAt: Date.now() + days * 86_400_000,
    keyOut: values['key-out'] ?? `deploy-key.${network}.json`,
    statePath: values.state ?? `setup-identity.${network}.json`,
    identityIndex: index != null ? Number(index) : null,
    passphrase: values.passphrase,
    githubRepo: values['github-repo'] ?? null,
    githubEnv: values['github-env'],
    yes: values.yes
  }
}

// ---------------------------------------------------------------- values

function dashToDuffs (text, flag) {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(String(text).trim())

  if (match == null || (match[1] === '0' && /^0*$/.test(match[2] ?? ''))) {
    throw new UserError(`${flag} must be a positive amount of DASH with up to 8 decimals`)
  }

  return BigInt(match[1]) * DUFFS_PER_DASH + BigInt((match[2] ?? '').padEnd(8, '0'))
}

function formatDash (duffs) {
  const sign = duffs < 0n ? '-' : ''
  const value = duffs < 0n ? -duffs : duffs
  const fraction = (value % DUFFS_PER_DASH).toString().padStart(8, '0').replace(/0+$/, '')

  return `${sign}${value / DUFFS_PER_DASH}${fraction ? '.' + fraction : ''} DASH`
}

const creditsToDash = (credits) => formatDash(credits / CREDITS_PER_DUFF)

function isValidLabel (label) {
  return /^[a-zA-Z0-9][a-zA-Z0-9-]{1,61}[a-zA-Z0-9]$/.test(label)
}

// Letters that look alike are the same for the network: o is 0, i and l are 1
function normalizeLabel (label) {
  return label.toLowerCase().replace(/o/g, '0').replace(/[il]/g, '1')
}

// Short names without the digits 2 to 9 are given by a vote
function isContested (label) {
  return /^[a-z01-]{3,19}$/.test(normalizeLabel(label))
}

function nameHash (label, ownerId) {
  const owner = ownerId != null ? new IdentifierWASM(ownerId).bytes() : new Uint8Array()
  const inner = createHash('sha256').update(owner).update(`${normalizeLabel(label)}.dash`).digest()

  return Uint8Array.from(createHash('sha256').update(inner).digest())
}

// ---------------------------------------------------------------- state

function loadState (path, network) {
  if (!existsSync(path)) {
    return { network }
  }

  const state = JSON.parse(readFileSync(path, 'utf8'))

  if (state.network !== network) {
    throw new UserError(`${path} belongs to ${state.network}; pass --state with another file`)
  }

  return state
}

function saveState (path, state) {
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
}

// ---------------------------------------------------------------- keys

class Keys {
  constructor (seed, network) {
    this.root = HDKey.fromMasterSeed(seed)
    this.network = network
    this.coin = COIN_TYPE[network]
    this.addresses = new KeyPairController()
  }

  derive (path) {
    const { privateKey } = this.root.derive(path)

    if (privateKey == null) {
      throw new Error(`Could not derive ${path}`)
    }

    return privateKey
  }

  // DIP-13 authentication keys, shared with the other Dash Platform wallets
  identityKey (identityIndex, keyId) {
    return this.derive(`m/9'/${this.coin}'/5'/0'/0'/${identityIndex}'/${keyId}'`)
  }

  // DIP-13 registration funding key; its address also takes the deposit
  fundingKey (identityIndex) {
    return this.derive(`m/9'/${this.coin}'/5'/1'/${identityIndex}`)
  }

  platformKey (bytes) {
    return PrivateKeyWASM.fromBytes(bytes, this.network)
  }

  publicKeyHash (bytes) {
    return this.platformKey(bytes).getPublicKeyHash()
  }

  address (bytes) {
    return this.addresses.p2pkhAddress(this.platformKey(bytes).getPublicKey().bytes(), this.network)
  }

  wipe () {
    this.root.wipePrivateData()
  }
}

// ---------------------------------------------------------------- core chain

class CoreChain {
  constructor (network) {
    this.network = network
    this.core = new DashCoreSDK({ network })
  }

  async request (path) {
    let last = new Error('no answer')

    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await sleep(2000 * attempt)

      try {
        const response = await fetch(DASHSCAN[this.network] + path, { signal: AbortSignal.timeout(20_000), redirect: 'error' })

        if (response.status === 404) return null
        if (response.ok) return await response.json()

        last = new Error(`Dashscan answered ${response.status} for ${path}`)

        if (response.status < 500 && response.status !== 429) break
      } catch (error) {
        last = new Error(`Dashscan is not reachable: ${error.message}`)
      }
    }

    throw last
  }

  async utxos (address) {
    const list = await this.request(`/addresses/utxo?addresses=${address}`) ?? []

    return list
      .filter(utxo => utxo.address === address && /^[0-9a-f]{64}$/.test(utxo.prevTxHash))
      .map(utxo => ({ txid: utxo.prevTxHash, vout: utxo.vOutIndex, amount: BigInt(utxo.amount), address }))
  }

  async status (txid) {
    const tx = await this.request(`/transaction/${txid}`)

    return tx == null ? null : { height: tx.blockHeight, instantLock: tx.instantLock, chainLocked: tx.chainLocked === true }
  }

  // Dash signatures do not cover input values, so every coin is checked against
  // its raw transaction from a node before it is spent
  async verify (utxo) {
    const { transaction } = await this.core.getTransaction(utxo.txid)
    const previous = Transaction.fromBytes(transaction)
    const output = previous.outputs[utxo.vout]

    if (previous.hash() !== utxo.txid || output == null || output.satoshis !== utxo.amount ||
        output.script.hex() !== Output.createP2PKH(0n, utxo.address).script.hex()) {
      throw new Error(`Dashscan reported a coin that the node does not confirm: ${utxo.txid}:${utxo.vout}`)
    }
  }

  async broadcast (hex) {
    await this.core.broadcastTransaction(Transaction.fromHex(hex).bytes())
  }
}

// The whole deposit is locked; the lock names the funding key as the one that claims the credits
function buildAssetLock (utxos, address, privateKey, network) {
  const total = utxos.reduce((sum, utxo) => sum + utxo.amount, 0n)
  const assemble = (amount) => {
    const burn = new Script()
    burn.pushOpCode('OP_RETURN')
    burn.pushOpCode('OP_0')

    const payload = new AssetLockTx(1, 1, [Output.createP2PKH(amount, address)])
    const tx = new Transaction([], [], 0, 3, TransactionType.TRANSACTION_ASSET_LOCK, payload)

    for (const utxo of utxos) {
      tx.addInput(new Input(utxo.txid, utxo.vout, Output.createP2PKH(0n, address).script, 0xffffffff))
    }

    tx.addOutput(new Output(amount, burn))

    return tx
  }

  const key = PrivateKey.fromBytes(privateKey, network, true)
  // The size of a really signed draft; a signature may be a few bytes longer next time
  const draft = assemble(total)
  draft.sign(key)
  const fee = (BigInt(draft.hex().length / 2) + 10n * BigInt(utxos.length)) * FEE_PER_BYTE

  if (fee > MAX_FEE_DUFFS) {
    throw new Error(`The network fee ${formatDash(fee)} is too high, the deposit came in too many parts`)
  }

  const tx = assemble(total - fee)
  tx.sign(key)

  return { txid: tx.hash(), txHex: tx.hex(), amount: total - fee, fee }
}

// ---------------------------------------------------------------- platform

class Platform {
  constructor (network) {
    this.network = network
    this.sdk = new DashPlatformSDK({ network })
    this.dpnsContract = null
  }

  async findIdentity (publicKeyHash) {
    for (const lookup of ['getIdentityByPublicKeyHash', 'getIdentityByNonUniquePublicKeyHash']) {
      try {
        return (await this.sdk.identities[lookup](publicKeyHash)).id.base58()
      } catch (error) {
        // Only a proven absence is an absence
        if (!/^Identity with (non unique )?public key hash [0-9a-f]{40} not found$/.test(error?.message)) {
          throw error
        }
      }
    }

    return null
  }

  async identity (identityId) {
    return await this.sdk.identities.getIdentityByIdentifier(identityId)
  }

  async balance (identityId) {
    return await this.sdk.identities.getIdentityBalance(identityId)
  }

  async coreChainLockedHeight () {
    const { chain } = await this.sdk.node.status()

    return Number(chain?.coreChainLockedHeight ?? 0)
  }

  async protocolVersion () {
    return await this.sdk.node.getProtocolVersion()
  }

  // An asset lock can be spent only once, so for it "already in chain" means
  // that an earlier attempt reached the goal
  async submit (transition, idempotent = false) {
    try {
      await this.sdk.stateTransitions.broadcast(transition)
    } catch (error) {
      if (!idempotent || !/already in chain/i.test(error?.message)) {
        throw error
      }
    }

    await this.sdk.stateTransitions.waitForStateTransitionResult(transition)
  }

  async registerIdentity (privateKeys, fundingKey, proof) {
    const publicKeys = IDENTITY_KEYS.map((definition, index) => ({
      ...definition,
      keyType: KEY_TYPE,
      readOnly: false,
      data: Uint8Array.from(privateKeys[index].getPublicKey().bytes()),
      signature: undefined
    }))

    // Every key proves its possession by signing the transition without
    // signatures. The signature is copied: the next one reuses the memory
    const draft = this.sdk.identities.createStateTransition('create', { publicKeys, assetLockProof: { ...proof } })
    privateKeys.forEach((key, index) => {
      draft.signByPrivateKey(key, undefined, KEY_TYPE)
      publicKeys[index].signature = Uint8Array.from(draft.signature)
    })

    const transition = this.sdk.identities.createStateTransition('create', { publicKeys, assetLockProof: { ...proof } })
    transition.signByPrivateKey(fundingKey, undefined, KEY_TYPE)
    const identityId = transition.getOwnerId()?.base58()

    if (identityId == null) {
      throw new Error('Could not determine the identity id')
    }

    await this.submit(transition, true)

    return identityId
  }

  async dpns () {
    this.dpnsContract ??= await this.sdk.dataContracts.getDataContractByIdentifier(DPNS_CONTRACT_ID)

    return this.dpnsContract
  }

  async nameState (label) {
    const normalized = normalizeLabel(label)
    const contract = await this.dpns()
    const where = [['normalizedParentDomainName', '==', 'dash'], ['normalizedLabel', '==', normalized]]
    const [domains, tombstones, contest] = await Promise.all([
      this.sdk.documents.query(contract, 'domain', where, undefined, 1),
      this.sdk.documents.query(contract, 'tombstone', where, undefined, 1).catch(() => []),
      isContested(label) ? this.contest(contract, normalized) : null
    ])

    return { ownerId: domains[0]?.ownerId.base58() ?? null, tombstoned: tombstones.length > 0, contest }
  }

  async contest (contract, normalized) {
    try {
      const state = await this.sdk.contestedResources.getContestedResourceVoteState(contract, 'domain', CONTESTED_INDEX,
        ['dash', normalized].map(stringToIndexValueBytes), VOTE_TALLY, true)

      return {
        contenders: state.contenders.map(contender => ({ identityId: contender.identifier.base58(), votes: Number(contender.voteTally ?? 0) })),
        lockVotes: Number(state.lockVoteTally ?? 0),
        finished: state.finishedVoteInfo?.type ?? null,
        winnerId: state.finishedVoteInfo?.wonByIdentityId?.base58() ?? null
      }
    } catch (error) {
      // The answer of a node that knows no such vote
      if (error?.message === 'Vote state not found') return null
      throw error
    }
  }

  // A preorder lives for a while and is unique; a second one would be rejected
  async hasPreorder (label, ownerId) {
    const found = await this.sdk.documents.query(await this.dpns(), 'preorder',
      [['$ownerId', '==', ownerId], ['nameHash', '==', nameHash(label)]], [['nameHash', 'asc']], 1)

    return found.length > 0
  }

  async dpnsNonce (identityId) {
    return await this.sdk.identities.getIdentityContractNonce(identityId, DPNS_CONTRACT_ID)
  }

  async createPreorder (label, ownerId, nonce, signer) {
    await this.createDpnsDocument('preorder', { ownerNameHash: nameHash(label, ownerId), nameHash: nameHash(label) }, ownerId, nonce, signer)
  }

  async createName (label, ownerId, nonce, signer) {
    await this.createDpnsDocument('domain', {
      label,
      normalizedLabel: normalizeLabel(label),
      parentDomainName: 'dash',
      normalizedParentDomainName: 'dash',
      records: { identity: new IdentifierWASM(ownerId).bytes() },
      subdomainRules: { allowSubdomains: false }
    }, ownerId, nonce, signer, isContested(label) ? new PrefundedVotingBalanceWASM(CONTESTED_INDEX, CONTEST_FEE_CREDITS) : undefined)
  }

  async createDpnsDocument (type, data, ownerId, nonce, signer, prefundedVotingBalance) {
    const document = createDocument(new IdentifierWASM(DPNS_CONTRACT_ID), type, data, new IdentifierWASM(ownerId), nonce, undefined, undefined, await this.protocolVersion())
    const transition = createDocumentTransition(document, 'create', { identityContractNonce: nonce, prefundedVotingBalance })

    transition.signByPrivateKey(signer.privateKey, signer.keyId, KEY_TYPE)
    await this.submit(transition)
  }

  async addDeployKey ({ identityId, master, keyId, deployKey, contractId, budgetCredits, expiresAt }) {
    const identity = await this.identity(identityId)
    const nonce = await this.sdk.identities.getIdentityNonce(identityId) + 1n
    const make = (signature) => new IdentityUpdateTransitionWASM(identityId, identity.revision + 1n, nonce, [
      new IdentityPublicKeyInCreationWASM(keyId, 'AUTHENTICATION', 'HIGH', KEY_TYPE, false, Uint8Array.from(deployKey.getPublicKey().bytes()),
        signature, ContractBoundsWASM.SingleContract(contractId), budgetCredits, BigInt(expiresAt))
    ], []).toStateTransition()

    // The new key proves its possession first, then the master key signs the update
    const draft = make(undefined)
    draft.signByPrivateKey(deployKey, undefined, KEY_TYPE)
    const transition = make(Uint8Array.from(draft.signature))
    transition.signByPrivateKey(master.privateKey, master.keyId, KEY_TYPE)

    await this.submit(transition)
  }
}

// ---------------------------------------------------------------- steps

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function step (text) {
  console.log(`\n== ${text}`)
}

// The key of the identity that this phrase derives for a purpose and level
async function findSigner (platform, keys, identityIndex, identityId, levels) {
  const identity = await platform.identity(identityId)

  for (const level of levels) {
    for (const key of identity.getPublicKeys()) {
      if (key.purpose !== 'AUTHENTICATION' || key.securityLevel !== level || key.disabledAt != null) continue

      const bytes = keys.identityKey(identityIndex, key.keyId)

      if (keys.publicKeyHash(bytes) === key.getPublicKeyHash()) {
        return { keyId: key.keyId, privateKey: keys.platformKey(bytes) }
      }
    }
  }

  throw new UserError(`This recovery phrase holds no ${levels.join(' or ')} key of identity ${identityId}`)
}

async function scanIdentities (platform, keys) {
  const found = []

  for (let index = 0; index < IDENTITY_SCAN; index++) {
    const identityId = await platform.findIdentity(keys.publicKeyHash(keys.identityKey(index, 0)))

    if (identityId != null) found.push({ index, identityId })
  }

  return found
}

async function checkNames (platform, names, identityId) {
  const plan = []

  for (const label of names) {
    const state = await platform.nameState(label)
    const contested = isContested(label)
    const ours = identityId != null && (state.ownerId === identityId || state.contest?.contenders.some(c => c.identityId === identityId))

    if (ours) {
      plan.push({ label, contested, action: state.ownerId === identityId ? 'owned' : 'contending' })
      continue
    }

    if (state.ownerId != null) throw new UserError(`${label}.dash already belongs to identity ${state.ownerId}`)
    if (state.tombstoned) throw new UserError(`${label}.dash was deleted and can no longer be registered`)
    if (state.contest?.finished != null) throw new UserError(`The vote for ${label}.dash is over (${state.contest.finished})`)

    plan.push({ label, contested, action: 'register', rivals: state.contest?.contenders.length ?? 0 })
  }

  return plan
}

async function waitForDeposit (chain, address, amountDuffs) {
  let shown = -1n

  for (;;) {
    const utxos = await chain.utxos(address)
    const total = utxos.reduce((sum, utxo) => sum + utxo.amount, 0n)

    if (total !== shown) {
      if (total > 0n) console.log(`   received ${formatDash(total)} of ${formatDash(amountDuffs)}`)
      shown = total
    }

    if (total >= amountDuffs) return utxos

    await sleep(POLL_MS)
  }
}

async function waitForProof (chain, platform, lock, chainOnly) {
  const deadline = Date.now() + PROOF_TIMEOUT_MS

  while (Date.now() < deadline) {
    const status = await chain.status(lock.txid).catch(() => null)

    if (!chainOnly && status?.instantLock != null && InstantLock.fromHex(status.instantLock).txId === lock.txid) {
      return { type: 'instantLock', instantLock: status.instantLock, transaction: lock.txHex, outputIndex: 0 }
    }

    if (status?.chainLocked && status.height != null) {
      const height = await platform.coreChainLockedHeight().catch(() => 0)

      if (height >= status.height) {
        return { type: 'chainLock', txid: lock.txid, coreChainLockedHeight: height, outputIndex: 0 }
      }
    }

    await sleep(5000)
  }

  throw new UserError('The network did not lock the funding transaction in time. The coins are safe: run the same command again later')
}

async function createIdentity (ctx) {
  const { state, keys, chain, platform, options } = ctx
  const index = state.identityIndex
  const fundingBytes = keys.fundingKey(index)
  const address = keys.address(fundingBytes)
  state.depositAddress = address
  saveState(options.statePath, state)

  if (state.lock == null) {
    step('Deposit')
    console.log(`   Send ${formatDash(options.amountDuffs)} to this ${options.network} address:\n\n      ${address}\n`)
    console.log('   The address belongs to your recovery phrase (DIP-13 identity funding key).')
    console.log('   Waiting for the coins; you can stop with Ctrl+C and run the same command later.')

    const utxos = await waitForDeposit(chain, address, options.amountDuffs)

    for (const utxo of utxos) await chain.verify(utxo)

    const built = buildAssetLock(utxos, address, fundingBytes, options.network)
    // On the disk before the broadcast, otherwise a crash would hide the locked coins
    state.lock = { txid: built.txid, txHex: built.txHex, amount: built.amount.toString(), broadcast: false, proof: null }
    saveState(options.statePath, state)
    console.log(`   Locking ${formatDash(built.amount)} (network fee ${formatDash(built.fee)})`)
  }

  const { lock } = state

  if (!lock.broadcast) {
    try {
      await chain.broadcast(lock.txHex)
    } catch (error) {
      if (await chain.status(lock.txid).catch(() => null) == null) {
        // Refused and unknown to the network: the coins were not spent, the next run builds a new transaction
        delete state.lock
        saveState(options.statePath, state)
        throw new UserError(`The network refused the funding transaction: ${decodeURIComponent(error?.message ?? String(error))}\nNothing was spent; run the same command again`)
      }
    }

    lock.broadcast = true
    saveState(options.statePath, state)
    console.log(`   Asset lock ${lock.txid}`)
  }

  const fundingKey = keys.platformKey(fundingBytes)
  const privateKeys = IDENTITY_KEYS.map(({ id }) => keys.platformKey(keys.identityKey(index, id)))

  for (let attempt = 0; attempt < 2; attempt++) {
    // A rejected instant lock is replaced by a chain lock
    const chainOnly = attempt > 0 || lock.proof?.rejected === true

    if (lock.proof == null || chainOnly) {
      console.log('   Waiting for the network to lock the transaction...')
      lock.proof = await waitForProof(chain, platform, lock, chainOnly)
      saveState(options.statePath, state)
    }

    try {
      step('Identity')
      // An earlier attempt may have succeeded without an answer
      const known = await platform.findIdentity(keys.publicKeyHash(keys.identityKey(index, 0)))
      const identityId = known ?? await platform.registerIdentity(privateKeys, fundingKey, lock.proof)
      return identityId
    } catch (error) {
      if (lock.proof.type !== 'instantLock' || attempt > 0) throw error

      console.log(`   Platform refused the instant lock proof (${error.message}); waiting for a chain lock`)
      lock.proof = { ...lock.proof, rejected: true }
      saveState(options.statePath, state)
    }
  }
}

async function registerNames (ctx, plan) {
  const { state, keys, platform, options } = ctx
  const pending = plan.filter(name => name.action === 'register')

  if (pending.length === 0) return

  step('Names')
  const signer = await findSigner(platform, keys, state.identityIndex, state.identityId, ['HIGH', 'CRITICAL'])
  let nonce = await platform.dpnsNonce(state.identityId)

  for (const { label, contested } of pending) {
    if (!await platform.hasPreorder(label, state.identityId)) {
      await platform.createPreorder(label, state.identityId, ++nonce, signer)
    }

    await platform.createName(label, state.identityId, ++nonce, signer)
    console.log(contested
      ? `   ${label}.dash: contest entered, masternodes vote on it now`
      : `   ${label}.dash: registered`)
  }

  state.names = options.names
  saveState(options.statePath, state)
}

function writeKeyFile (path, record) {
  if (existsSync(path)) {
    const known = JSON.parse(readFileSync(path, 'utf8'))

    if (known.identityId === record.identityId && known.keyId === record.keyId && known.privateKeyWif === record.privateKeyWif) return

    throw new UserError(`${path} already exists with another key; move it away or pass --key-out`)
  }

  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}

// A working deploy key of this phrase on the identity, if there is one
function findDeployKey (ctx, publicKeys) {
  const { state, keys, options } = ctx
  const contractId = SITES_CONTRACT[options.network]

  for (const key of publicKeys) {
    if (key.keyId < IDENTITY_KEYS.length || key.disabledAt != null) continue

    const bytes = keys.identityKey(state.identityIndex, key.keyId)

    if (keys.publicKeyHash(bytes) !== key.getPublicKeyHash()) continue

    const expiresAt = key.expiresAt != null ? Number(key.expiresAt) : null

    if (key.contractBounds?.identifier?.base58() !== contractId || (expiresAt != null && expiresAt <= Date.now())) continue

    return deployKeyRecord(options, state.identityId, key.keyId, keys.platformKey(bytes), key.totalBudget ?? options.budgetCredits, expiresAt ?? options.expiresAt, contractId)
  }

  return null
}

// The deploy key is derived from the phrase as well, so a lost file can be written again
async function ensureDeployKey (ctx) {
  const { state, keys, platform, options } = ctx
  const contractId = SITES_CONTRACT[options.network]
  const publicKeys = (await platform.identity(state.identityId)).getPublicKeys()

  step('Deploy key')
  const existing = findDeployKey(ctx, publicKeys)

  if (existing != null) {
    writeKeyFile(options.keyOut, existing)
    console.log(`   Key ${existing.keyId} already exists; ${options.keyOut} holds it`)

    return existing
  }

  const keyId = Math.max(...publicKeys.map(key => key.keyId)) + 1
  const deployKey = keys.platformKey(keys.identityKey(state.identityIndex, keyId))
  const record = deployKeyRecord(options, state.identityId, keyId, deployKey, options.budgetCredits, options.expiresAt, contractId)
  // The file first: an update without the file would register a key nobody holds
  writeKeyFile(options.keyOut, record)

  const master = await findSigner(platform, keys, state.identityIndex, state.identityId, ['MASTER'])
  await platform.addDeployKey({ identityId: state.identityId, master, keyId, deployKey, contractId, budgetCredits: options.budgetCredits, expiresAt: options.expiresAt })
  console.log(`   Key ${keyId} added: Dash Sites only, budget ${creditsToDash(options.budgetCredits)}, expires ${new Date(options.expiresAt).toISOString().slice(0, 10)}`)

  return record
}

function deployKeyRecord (options, identityId, keyId, privateKey, budgetCredits, expiresAt, contractId) {
  return {
    network: options.network,
    identityId,
    keyId,
    privateKeyWif: privateKey.WIF(),
    contractId,
    totalBudgetCredits: budgetCredits.toString(),
    expiresAt
  }
}

function storeGithubSecrets (options, record) {
  step('GitHub secrets')
  const base = ['secret', 'set', '--repo', options.githubRepo, '--env', options.githubEnv]
  // Values go through stdin, so they never appear in a process list
  for (const [name, value] of [['DASH_IDENTITY_ID', record.identityId], ['DASH_DEPLOY_KEY', record.privateKeyWif]]) {
    const result = spawnSync('gh', [...base, name], { input: value, encoding: 'utf8' })

    if (result.status !== 0) {
      throw new UserError(`gh could not set ${name}: ${(result.stderr || result.error?.message || '').trim()}`)
    }

    console.log(`   ${name} stored in ${options.githubRepo}, environment ${options.githubEnv}`)
  }
}

// ---------------------------------------------------------------- main

async function main () {
  const options = parseOptions()
  const { network } = options
  const state = loadState(options.statePath, network)
  const platform = new Platform(network)
  const chain = new CoreChain(network)

  console.log(`Dash Platform identity setup on ${network}`)
  console.log(`Names: ${options.names.map(name => name + '.dash').join(', ')}`)

  statePath = options.statePath
  const phrase = await readPhrase()
  const passphrase = options.passphrase ? await askHidden('BIP39 passphrase (input is hidden): ') : ''
  const seed = mnemonicToSeedSync(phrase, passphrase)
  const keys = new Keys(seed, network)
  seed.fill(0)
  const ctx = { options, state, platform, chain, keys }

  try {
    step('Identity of this phrase')

    if (state.identityIndex == null) {
      const found = await scanIdentities(platform, keys)

      for (const { index, identityId } of found) console.log(`   index ${index}: identity ${identityId}`)

      if (options.identityIndex != null) {
        state.identityIndex = options.identityIndex
      } else {
        const taken = new Set(found.map(({ index }) => index))
        let index = 0
        while (taken.has(index)) index++
        state.identityIndex = index
      }
    } else if (options.identityIndex != null && options.identityIndex !== state.identityIndex) {
      throw new UserError(`${options.statePath} continues identity index ${state.identityIndex}; pass --state with another file for index ${options.identityIndex}`)
    }

    state.identityId ??= await platform.findIdentity(keys.publicKeyHash(keys.identityKey(state.identityIndex, 0)))
    console.log(state.identityId != null
      ? `   using identity ${state.identityId} (index ${state.identityIndex})`
      : `   a new identity will be created at index ${state.identityIndex}`)

    const plan = await checkNames(platform, options.names, state.identityId)
    const nameCredits = plan.filter(name => name.action === 'register')
      .reduce((sum, name) => sum + NAME_FEE_CREDITS + (name.contested ? CONTEST_FEE_CREDITS : 0n), 0n)
    const neededCredits = nameCredits + KEY_FEE_CREDITS

    step('Plan')

    if (state.identityId == null) {
      console.log(`   Deposit ${formatDash(options.amountDuffs)}; all of it becomes credits of the new identity (about ${formatDash(IDENTITY_FEE_DUFFS)} goes to fees)`)
    } else {
      console.log(`   Identity balance ${creditsToDash(await platform.balance(state.identityId))}`)
    }

    for (const name of plan) {
      const what = name.action === 'owned'
        ? 'already yours'
        : name.action === 'contending'
          ? 'your contest is in the vote'
          : name.contested
            ? `contested: ${creditsToDash(CONTEST_FEE_CREDITS)} funds the masternode vote, plus up to ${creditsToDash(NAME_FEE_CREDITS)}${name.rivals > 0 ? `; ${name.rivals} other contender(s)` : ''}`
            : `up to ${creditsToDash(NAME_FEE_CREDITS)}`
      console.log(`   ${name.label}.dash: ${what}`)
    }

    const existingKey = state.identityId != null ? findDeployKey(ctx, (await platform.identity(state.identityId)).getPublicKeys()) : null
    console.log(existingKey != null
      ? `   Deploy key ${existingKey.keyId}: already on the identity, expires ${new Date(existingKey.expiresAt).toISOString().slice(0, 10)}`
      : `   Deploy key: Dash Sites contract only, budget ${creditsToDash(options.budgetCredits)}, expires ${new Date(options.expiresAt).toISOString().slice(0, 10)}`)
    console.log(`   Credits these steps need: up to ${creditsToDash(neededCredits)}`)

    if (state.identityId == null && options.amountDuffs * CREDITS_PER_DUFF < neededCredits + IDENTITY_FEE_DUFFS * CREDITS_PER_DUFF) {
      throw new UserError(`--amount must be at least ${creditsToDash(neededCredits + IDENTITY_FEE_DUFFS * CREDITS_PER_DUFF)}`)
    }

    if (!options.yes && state.lock == null && state.identityId == null) {
      const answer = await ask('\nContinue? Type "yes": ')

      if (answer.toLowerCase() !== 'yes') throw new UserError('Stopped, nothing was spent')
    }

    if (state.identityId == null) {
      state.identityId = await createIdentity(ctx)
      saveState(options.statePath, state)
      console.log(`   identity ${state.identityId}`)
    }

    const balance = await platform.balance(state.identityId)

    if (balance < neededCredits) {
      throw new UserError(`The identity has ${creditsToDash(balance)}, the steps need up to ${creditsToDash(neededCredits)}. Top it up and run again`)
    }

    await registerNames(ctx, plan)
    const record = await ensureDeployKey(ctx)

    if (options.githubRepo != null) storeGithubSecrets(options, record)

    step('Result')
    const final = await checkNames(platform, options.names, state.identityId)
    console.log(`   Identity  ${state.identityId}`)
    console.log(`             ${EXPLORER[network]}/identity/${state.identityId}`)
    console.log(`   Balance   ${creditsToDash(await platform.balance(state.identityId))}`)

    for (const name of final) {
      const site = `https://${name.label.toLowerCase()}.${SITE_HOST[network]}/`
      console.log(`   ${name.label}.dash  ${name.action === 'owned' ? `registered, site address ${site}` : 'in the masternode vote, it is yours if it wins'}`)
    }

    console.log(`   Deploy key ${record.keyId} is in ${options.keyOut} (keep it private; delete it once stored as a secret)`)

    if (options.githubRepo == null) {
      console.log('\n   For GitHub Actions store two secrets: DASH_IDENTITY_ID is the identity above,')
      console.log(`   DASH_DEPLOY_KEY is "privateKeyWif" from ${options.keyOut}.`)
    }
  } finally {
    keys.wipe()
  }
}

main().then(() => process.exit(0), (error) => {
  if (error instanceof UserError) {
    console.error(`\n${error.message}`)
  } else {
    console.error(`\nUnexpected error: ${error?.stack ?? error}`)
  }

  if (statePath != null && existsSync(statePath)) {
    console.error(`Progress is kept in ${statePath}; the same command continues from there.`)
  }
  process.exit(1)
})
