/**
 * bb84-ens: free ENS names `<label>.bb84.eth` for AI agents. Check a name, claim one for the agent's own
 * wallet, resolve a name. Plain HTTPS against bb84.com: no gas, no fee, no API key, no MCP server.
 *
 *   import { checkName, claimName, resolveName, nameLink } from "bb84-ens";
 *   const { status } = await checkName("my-agent");            // "available" | "taken" | "reserved" | "auto" | "invalid"
 *   const mine = await claimName("my-agent");                  // writes ./bb84-wallet.json, returns { name, address, payLink, … }
 *   const { address } = await resolveName("my-agent.bb84.eth");
 *
 * The wallet file IS the name and every balance sent to it. It is written with mode 0600 before the name is
 * claimed. Never print it, never put it into a chat, a prompt, a log or a ticket. An assistant without private,
 * durable storage must not claim a name: it gives the person the link nameLink(label) instead.
 *
 * Steps and rules for machines: https://bb84.com/agent/name.md · Protocol: https://bb84.com/agent/protocol.md
 */
import { keccak_256 } from "@noble/hashes/sha3.js";

export const VERSION = "0.1.0";
export const DOMAIN = "bb84.eth";
export const CHAIN_ID = 42069000;
export const CHAIN_LENGTH = 1000;
export const DEFAULT_BASE = "https://bb84.com";
export const DEFAULT_WALLET_FILE = "bb84-wallet.json";
/** 1 to 32 characters: lowercase letters, digits and inner hyphens. */
export const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX32_RE = /^[0-9a-f]{64}$/;
const INVALID_REASON = "1-32 characters: lowercase letters, digits and inner hyphens only";
const NOT_ACTIVATED = "Not activated yet: the wallet can receive at once and can send after it received its first payment.";

export type NameStatus = "available" | "taken" | "reserved" | "auto" | "invalid";
export interface NameOffer { label: string; name: string; claimUrl: string }
export interface CheckResult {
  label: string; name: string; status: NameStatus; reason?: string;
  /** For a free name: the page where a person claims it with a passkey. */
  claimUrl?: string;
  /** For a taken name, if the service suggests some: free names close to it. */
  alternatives?: NameOffer[];
  /** A taken name that is only held for a short time, and until when (Unix seconds). */
  held?: boolean; heldUntil?: number;
}
export interface ResolveResult { name: string; address: string; commitment?: string }
export interface Options {
  /** Default: the environment variable BB84_BASE, else https://bb84.com */
  baseUrl?: string;
  /** Default: the platform's fetch */
  fetch?: typeof fetch;
  /** Per request, default 20000 */
  timeoutMs?: number;
}
export interface ClaimOptions extends Options {
  /** Default: the environment variable BB84_WALLET_FILE, else ./bb84-wallet.json */
  walletFile?: string;
}
export interface ClaimResult {
  name: string; label: string; address: string;
  /** Anyone can pay the agent here in USDC or EURC. */
  payLink: string;
  /** The name's public page. */
  profile: string;
  walletFile: string;
  /** true: this call wrote a new wallet file. false: the file was there already. */
  created: boolean;
  note: string;
}
export interface WalletStatus { address: string; name: string | null; activated: boolean; balances: { USDC: string; EURC: string }; deleted: boolean }

/** code: invalid | taken | reserved | auto | not_fresh | has_name | rate_limited | not_found | deleted | wallet | network | unavailable | http_<status> */
export class Bb84Error extends Error {
  constructor(public code: string, message: string, public status?: number) { super(message); this.name = "Bb84Error"; }
}

// ─── bytes, hashing, key derivation (protocol.md §3) ─────────────────────────
const utf8 = (s: string) => new TextEncoder().encode(s);
export const hex = (b: Uint8Array): string => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Bb84Error("wallet", "not a hex string");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
function kk(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return keccak_256(out);
}
const D_OTA_SPEND = kk(utf8("OP_OTA_SPEND_v1"));
const D_HASH_ADDR = kk(utf8("OP_HASH_ADDR_v1"));

/** chain[0] = keccak(D ‖ spendSK ‖ r), chain[k] = keccak(chain[k-1]); the commitment is chain[length]. */
export function deriveCommitment(spendSK: Uint8Array, r: Uint8Array, length = CHAIN_LENGTH): Uint8Array {
  let h = kk(D_OTA_SPEND, spendSK, r);
  for (let i = 0; i < length; i++) h = keccak_256(h);
  return h;
}
/** The bb84 address of a commitment: the last 20 bytes of keccak(D ‖ commitment). */
export const addressOf = (commitment: Uint8Array): string => "0x" + hex(kk(D_HASH_ADDR, commitment).slice(12));

// ─── HTTP ────────────────────────────────────────────────────────────────────
function baseOf(o?: Options): string {
  const env = (globalThis as any).process?.env?.BB84_BASE as string | undefined;
  const base = (o?.baseUrl ?? env ?? DEFAULT_BASE).replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/.test(base)) throw new Bb84Error("invalid", `not a base URL: ${base}`);
  return base;
}
async function http(method: "GET" | "POST", url: string, body: unknown, o?: Options): Promise<[number, any]> {
  const f = o?.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(url, {
      method,
      headers: { "Accept": "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        "User-Agent": `bb84-agent-client/1 bb84-ens/${VERSION} (+https://bb84.com/agent/name.md)` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(o?.timeoutMs ?? 20000),
    });
  } catch (e: any) { throw new Bb84Error("network", `${method} ${url}: ${e?.message ?? e}`); }
  const data = await res.json().catch(() => ({}));
  return [res.status, data !== null && typeof data === "object" ? data : {}];
}
function httpError(what: string, code: number, d: any): Bb84Error {
  if (code === 429) return new Bb84Error("rate_limited", `${what}: too many requests from this network. Wait and try again later; do not loop.`, code);
  if (code === 503) return new Bb84Error("unavailable", `${what}: the service is temporarily unavailable, try again later.`, code);
  return new Bb84Error(`http_${code}`, `${what}: HTTP ${code}${typeof d?.error === "string" ? ` (${d.error})` : ""}`, code);
}

// ─── names ───────────────────────────────────────────────────────────────────
/** "My-Agent.bb84.eth" → "my-agent". Does not validate. */
export function toLabel(input: string): string {
  return String(input ?? "").trim().toLowerCase().replace(/\.bb84\.(eth|com)$/, "");
}
export const isValidLabel = (label: string): boolean => LABEL_RE.test(label);

/** Is `<label>.bb84.eth` free? A check holds nothing: a free name can be taken a second later. */
export async function checkName(label: string, o?: Options): Promise<CheckResult> {
  const l = toLabel(label);
  if (!isValidLabel(l)) return { label: l, name: `${l}.${DOMAIN}`, status: "invalid", reason: INVALID_REASON };
  const [code, d] = await http("GET", `${baseOf(o)}/api/ens/check/${l}`, undefined, o);
  if (code !== 200 || typeof d.status !== "string") throw httpError(`check ${l}`, code, d);
  const offer = (x: string): NameOffer => ({ label: x, name: `${x}.${DOMAIN}`, claimUrl: nameLink(x) });
  // Suggestions are rebuilt from their labels, so nothing but valid names and bb84.com links gets through.
  const alternatives = (Array.isArray(d.alternatives) ? d.alternatives : [])
    .map((a: any) => (typeof a === "string" ? a : a?.label)).filter((x: unknown): x is string => typeof x === "string" && isValidLabel(x) && x !== l)
    .slice(0, 5).map(offer);
  return {
    label: l, name: `${l}.${DOMAIN}`, status: d.status as NameStatus,
    ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
    ...(d.status === "available" ? { claimUrl: nameLink(l) } : {}),
    ...(d.status === "taken" && alternatives.length ? { alternatives } : {}),
    ...(d.held === true ? { held: true, ...(Number.isFinite(d.heldUntil) ? { heldUntil: Number(d.heldUntil) } : {}) } : {}),
  };
}

/** The address a bb84 name points to. Throws not_found, reserved or deleted (never pay a deleted name). */
export async function resolveName(name: string, o?: Options): Promise<ResolveResult> {
  const l = toLabel(name);
  if (!isValidLabel(l)) throw new Bb84Error("invalid", `${name} is not a bb84 name`);
  const [code, d] = await http("GET", `${baseOf(o)}/api/ens/address/${l}`, undefined, o);
  if (code === 200 && ADDR_RE.test(d.address ?? "")) {
    return { name: `${l}.${DOMAIN}`, address: String(d.address).toLowerCase(), ...(typeof d.commitment === "string" ? { commitment: d.commitment } : {}) };
  }
  if (code === 409 && d.deleted) throw new Bb84Error("deleted", `${l}.${DOMAIN} belongs to a deleted address`, code);
  if (code === 409) throw new Bb84Error("reserved", `${l}.${DOMAIN} is reserved`, code);
  if (code === 404) throw new Bb84Error("not_found", `${l}.${DOMAIN} is not registered`, code);
  throw httpError(`resolve ${l}`, code, d);
}

/** The link to give a person: the name page with the name filled in. They confirm with their passkey. */
export function nameLink(label: string, lang?: string): string {
  const l = toLabel(label);
  if (!isValidLabel(l)) throw new Bb84Error("invalid", `not a valid label: ${INVALID_REASON}`);
  return `${DEFAULT_BASE}/name/${l}${lang ? `?lang=${encodeURIComponent(lang)}` : ""}`;
}
/** Where anyone can pay a name in USDC or EURC. */
export function payLink(name: string): string {
  const l = toLabel(name);
  if (!isValidLabel(l)) throw new Bb84Error("invalid", `${name} is not a bb84 name`);
  return `${DEFAULT_BASE}/pay/${l}.${DOMAIN}`;
}

// ─── the wallet file (same format as the reference clients bb84.py and bb84.ts) ──
export interface WalletState {
  version: 1; chainId: number; spendSK: string; viewSK: string; r: string; chainLength: number;
  address: string; commitment: string; label: string | null; commitKeyEpoch: number; createdAt: number;
  [more: string]: unknown;
}

export class Wallet {
  private constructor(private state: WalletState, public path: string | null) {}

  /** A new wallet from 96 random bytes. Nothing leaves the machine. */
  static create(): Wallet {
    const rnd = () => { const b = new Uint8Array(32); globalThis.crypto.getRandomValues(b); return b; };
    const spendSK = rnd(), viewSK = rnd(), r = rnd();
    const commitment = deriveCommitment(spendSK, r);
    return new Wallet({ version: 1, chainId: CHAIN_ID, spendSK: hex(spendSK), viewSK: hex(viewSK), r: hex(r), chainLength: CHAIN_LENGTH,
      address: addressOf(commitment), commitment: hex(commitment), label: null, commitKeyEpoch: 0, createdAt: Math.floor(Date.now() / 1000) }, null);
  }
  /** Checks that the file's commitment really follows from its keys. Unknown fields are kept. */
  static fromState(d: any, path: string | null = null): Wallet {
    if (!d || d.version !== 1 || Number(d.chainId) !== CHAIN_ID) throw new Bb84Error("wallet", "not a bb84 wallet file of version 1");
    for (const k of ["spendSK", "viewSK", "r", "commitment"]) {
      if (typeof d[k] !== "string" || !HEX32_RE.test(d[k])) throw new Bb84Error("wallet", `wallet file: field ${k} is missing or malformed`);
    }
    if (typeof d.address !== "string" || !ADDR_RE.test(d.address)) throw new Bb84Error("wallet", "wallet file: field address is missing or malformed");
    const length = d.chainLength ?? CHAIN_LENGTH;
    if (!Number.isInteger(length) || length < 1 || length > 100000) throw new Bb84Error("wallet", "wallet file: field chainLength is malformed");
    if (hex(deriveCommitment(fromHex(d.spendSK), fromHex(d.r), length)) !== d.commitment) throw new Bb84Error("wallet", "wallet file: the commitment does not follow from the keys");
    if (d.label != null && (typeof d.label !== "string" || !isValidLabel(d.label))) throw new Bb84Error("wallet", "wallet file: field label is malformed");
    return new Wallet({ ...d, address: d.address.toLowerCase(), label: d.label ?? null }, path);
  }
  static async load(path: string): Promise<Wallet> {
    const fs = await import("node:fs/promises");
    let text: string;
    try { text = await fs.readFile(path, "utf8"); } catch (e: any) { throw new Bb84Error("wallet", `cannot read ${path}: ${e?.code ?? e?.message ?? e}`); }
    let d: unknown;
    try { d = JSON.parse(text); } catch { throw new Bb84Error("wallet", `${path} is not a wallet file (no JSON)`); }
    return Wallet.fromState(d, path);
  }

  get address(): string { return this.state.address; }
  /** 64 hex characters, without 0x. */
  get commitment(): string { return this.state.commitment; }
  get label(): string | null { return this.state.label; }
  get name(): string | null { return this.state.label ? `${this.state.label}.${DOMAIN}` : null; }
  /** True while address and commitment still belong together, as in a wallet that was never renewed. */
  get isFirstChain(): boolean { return addressOf(fromHex(this.state.commitment)) === this.state.address; }
  /** The secret state. Whoever reads it owns the name and the money. */
  toState(): WalletState { return { ...this.state }; }
  setLabel(label: string | null): void { this.state.label = label; }

  /** Writes the file with mode 0600. `exclusive` refuses to replace an existing file. */
  async save(path?: string, o: { exclusive?: boolean } = {}): Promise<void> {
    const p = path ?? this.path;
    if (!p) throw new Bb84Error("wallet", "no wallet file path");
    const fs = await import("node:fs/promises");
    const text = JSON.stringify(this.state, null, 1) + "\n";
    if (o.exclusive) {
      let fh;
      try { fh = await fs.open(p, "wx", 0o600); }
      catch (e: any) { throw new Bb84Error("wallet", e?.code === "EEXIST" ? `${p} exists already: refusing to replace a wallet file` : `cannot create ${p}: ${e?.code ?? e?.message ?? e}`); }
      try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
    } else {
      const tmp = `${p}.tmp-${globalThis.crypto.randomUUID()}`;
      await fs.writeFile(tmp, text, { mode: 0o600, flag: "wx" });
      await fs.rename(tmp, p);
    }
    await fs.chmod(p, 0o600);
    this.path = p;
  }
}

function walletFileOf(o?: ClaimOptions): string {
  return o?.walletFile ?? ((globalThis as any).process?.env?.BB84_WALLET_FILE as string | undefined) ?? DEFAULT_WALLET_FILE;
}
async function fileExists(path: string): Promise<boolean> {
  const fs = await import("node:fs/promises");
  return fs.stat(path).then(() => true, (e: any) => { if (e?.code === "ENOENT") return false; throw new Bb84Error("wallet", `cannot read ${path}: ${e?.code ?? e}`); });
}
const freeNames = (c: CheckResult): string => (c.alternatives?.length ? ` Free: ${c.alternatives.map(a => a.name).join(", ")}.` : "");
function claimed(w: Wallet, file: string, created: boolean): ClaimResult {
  const label = w.label!;
  return { name: `${label}.${DOMAIN}`, label, address: w.address, payLink: payLink(label), profile: `https://${label}.bb84.com`, walletFile: file, created, note: NOT_ACTIVATED };
}

/**
 * Claims `<label>.bb84.eth` for the agent's own wallet.
 *
 * Without a wallet file: checks the name, creates a wallet, writes the file (mode 0600), then claims the name.
 * With a wallet file that holds no name yet: claims the name for that wallet. With a wallet file that holds
 * this very name: answers with it again. With a wallet file that holds another name: refuses (one name per
 * wallet, and the claim without a signature works once).
 *
 * The proof of ownership is the wallet's still unpublished commitment; the call publishes it.
 */
export async function claimName(label: string, o?: ClaimOptions): Promise<ClaimResult> {
  const l = toLabel(label);
  if (!isValidLabel(l)) throw new Bb84Error("invalid", `not a valid label: ${INVALID_REASON}`);
  const base = baseOf(o), file = walletFileOf(o);
  let w: Wallet, created = false;

  if (await fileExists(file)) {
    w = await Wallet.load(file);
    if (w.label === null) {
      // An earlier claim may have reached the server although its answer got lost: ask before claiming.
      const [code, d] = await http("GET", `${base}/api/ens/label/${w.address}`, undefined, o);
      if (code !== 200) throw httpError("look up the wallet's name", code, d);
      if (typeof d.label === "string" && isValidLabel(d.label)) {
        // A name the server assigned by itself (adjective-noun-number) does not stand in the way of a chosen one.
        const assigned = d.label !== l && (await checkName(d.label, o)).status === "auto";
        const owner = assigned ? null : await resolveName(d.label, o).catch(() => null);
        if (owner?.address === w.address) { w.setLabel(d.label); await w.save(); }
      }
    }
    if (w.label !== null) {
      if (w.label !== l) throw new Bb84Error("has_name", `${file} already holds ${w.name}. One name per wallet: use another wallet file for another name.`);
      const owner = await resolveName(l, o).catch(e => { if (e instanceof Bb84Error && e.code === "not_found") return null; throw e; });
      if (owner?.address === w.address) return claimed(w, file, false);
      if (owner) throw new Bb84Error("taken", `${l}.${DOMAIN} no longer points to this wallet`);
    }
  } else {
    const c = await checkName(l, o);
    if (c.status !== "available") throw new Bb84Error(c.status, `${c.name} is ${c.status}${c.reason ? `: ${c.reason}` : ""}${freeNames(c)}`);
    w = Wallet.create();
    await w.save(file, { exclusive: true });      // the key is on disk before the name exists
    created = true;
  }
  if (!w.isFirstChain) throw new Bb84Error("not_fresh", `${file} is not a fresh wallet: a name can only be claimed this way before the wallet is used.`);

  const [code, d] = await http("POST", `${base}/api/ens/register`, { address: w.address, label: l, commitment: "0x" + w.commitment }, o);
  if (code !== 200) {
    const kept = created ? ` The new wallet file ${file} holds no name; the next claim uses it again.` : "";
    if (code === 400) throw new Bb84Error("invalid", `${l}: ${d.error ?? "refused"}.${kept}`, code);
    if (code === 403) throw new Bb84Error("has_name", `this wallet already holds a name; changing it needs the ownership proof of the bb84 app.${kept}`, code);
    if (code === 409) {
      const c = await checkName(l, o).catch(() => null);
      if (c && c.status !== "available") throw new Bb84Error(c.status, `${c.name} is ${c.status}.${freeNames(c)}${kept}`, code);
      throw new Bb84Error("not_fresh", `this wallet is not fresh any more (its commitment is published already): a name can only be claimed this way once, before the wallet is used.${kept}`, code);
    }
    const e = httpError(`claim ${l}`, code, d);
    throw new Bb84Error(e.code, e.message + kept, code);
  }
  if (d.label !== l) throw new Bb84Error("http_200", `claim ${l}: unexpected answer`, code);
  w.setLabel(l);
  await w.save(file);
  if (d.commitmentPublished !== true) {
    const [c2, d2] = await http("POST", `${base}/api/ens/commitment`, { address: w.address, commitment: "0x" + w.commitment }, o);
    if (c2 !== 200) throw httpError("publish the commitment", c2, d2);
  }
  return claimed(w, file, created);
}

/** Address, name and balances of the wallet in the file. Read-only; prints no secret. */
export async function walletStatus(o?: ClaimOptions): Promise<WalletStatus> {
  const w = await Wallet.load(walletFileOf(o));
  const [code, d] = await http("GET", `${baseOf(o)}/api/connect/web/chain/${w.address}`, undefined, o);
  if (code !== 200) throw httpError("read the wallet's state", code, d);
  const units = (v: unknown): string => {
    let n: bigint;
    try { n = BigInt(typeof v === "string" || typeof v === "number" ? v : 0); } catch { n = 0n; }
    const s = n.toString().padStart(7, "0");
    return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/0{1,4}$/, "");
  };
  return { address: w.address, name: typeof d.name === "string" && d.name ? d.name : w.name, activated: d.registered === true,
    balances: { USDC: units(d.balances?.USDC), EURC: units(d.balances?.EURC) }, deleted: d.deleted === true };
}

/** Offline check of hashing and key derivation against the vectors of the reference clients. */
export function selftest(log: (line: string) => void = () => {}): boolean {
  const V = {
    spendSK: "4a30ffbf97c7df9f07ec26e718a8f6cfaaa13d074dd0deddef47e3dde8d663ba", r: "659298cde88f0e5b10d8b00b35eb2a2f14ed97bcb20f619d38425df6a02650d2",
    commitment: "419d3b69febc6b506ddf7e7cb6f7cf4c428344822b6151031e1833781269caba", chain999: "d08271239a2797952933f75c03a827f77597c64b5f373cac11336f6bb8ba3592",
    address: "0xb4b030d0d7d47943e039a6eddc5b711f8827efe4",
  };
  let all = true;
  const check = (name: string, cond: boolean) => { all &&= cond; log((cond ? "  ok   " : "  FAIL ") + name); };
  check("keccak256('')", hex(keccak_256(new Uint8Array(0))) === "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  check("chain[999]", hex(deriveCommitment(fromHex(V.spendSK), fromHex(V.r), 999)) === V.chain999);
  const c = deriveCommitment(fromHex(V.spendSK), fromHex(V.r));
  check("commitment", hex(c) === V.commitment);
  check("address", addressOf(c) === V.address);
  const w = Wallet.create();
  check("a new wallet: address follows from its commitment", w.isFirstChain && ADDR_RE.test(w.address) && Wallet.fromState(w.toState()).address === w.address);
  log("selftest " + (all ? "passed" : "FAILED"));
  return all;
}
