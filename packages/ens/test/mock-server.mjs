// A small stand-in for bb84's name service and relay, with the rules of https://bb84.com/agent/protocol.md §8/§9.
// It keeps names in memory and can be told to misbehave (lost answers, rate limit, a rival who is faster).
import http from "node:http";
import { addressOf, fromHex } from "../dist/index.js";

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const AUTO_RE = /^[a-z]+-[a-z]+-\d{1,4}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const COMMIT_RE = /^0x[0-9a-f]{64}$/;

export async function startMock() {
  const m = {
    labels: new Map(),            // label → address
    commitments: new Map(),       // address → commitment
    reserved: new Set(["bb84", "admin", "support", "claude-test"]),
    balances: new Map(),          // address → { USDC, EURC } in base units
    requests: [],                 // { method, path, body, ua }
    // faults
    rateLimitRegister: false,
    dropNextRegisterAnswer: false,
    rivalTakes: null,             // a label somebody else takes right before the next register
    // what a newer name service may add to the check answer
    alternatives: null, held: null, claimUrl: null,
  };
  const labelOf = addr => [...m.labels].find(([, a]) => a === addr)?.[0] ?? null;

  function register(body) {
    const address = String(body.address ?? ""), label = String(body.label ?? "").toLowerCase().trim();
    if (!ADDR_RE.test(address)) return [400, { error: "invalid address" }];
    if (!LABEL_RE.test(label)) return [400, { error: "invalid label format" }];
    const addr = address.toLowerCase(), commitment = String(body.commitment ?? "").toLowerCase();
    if (AUTO_RE.test(label) && labelOf(addr) !== label) return [409, { error: "auto-shaped" }];
    const current = [...m.labels].filter(([l, a]) => a === addr && l !== label).map(([l]) => l);
    let fresh = false;
    if (current.length || m.labels.get(label) !== addr) {
      if (current.length <= 1 && current.every(l => AUTO_RE.test(l))) {
        if (!(COMMIT_RE.test(commitment) && addressOf(fromHex(commitment)) === addr)) return [409, { error: "fresh locked" }];
        fresh = true;
      } else if (current.length) return [403, { error: "ownership proof required to rename" }];
    }
    const owner = m.labels.get(label);
    if (owner !== undefined && owner !== addr) return [409, { error: "label already taken" }];
    if (owner === undefined && m.reserved.has(label)) return [409, { error: "reserved" }];
    if (fresh) {
      if (m.commitments.has(addr)) return [409, { error: "fresh locked" }];
      if (m.rateLimitRegister) return [429, { error: "too many new entries", rateLimited: true }];
    }
    for (const l of current) m.labels.delete(l);
    m.labels.set(label, addr);
    if (fresh) m.commitments.set(addr, commitment);
    return [200, { name: `${label}.bb84.eth`, label, ...(fresh ? { commitmentPublished: true } : {}) }];
  }

  function route(method, path, body) {
    let x;
    if (method === "GET" && (x = path.match(/^\/api\/ens\/check\/(.*)$/))) {
      const label = decodeURIComponent(x[1]).toLowerCase(), out = { label, name: `${label}.bb84.eth` };
      if (!LABEL_RE.test(label)) return [200, { ...out, status: "invalid", reason: "1-32 characters: lowercase letters, digits and inner hyphens only" }];
      if (AUTO_RE.test(label)) return [200, { ...out, status: "auto", reason: "assigned automatically" }];
      if (m.labels.has(label)) return [200, { ...out, status: "taken", ...(m.alternatives ? { alternatives: m.alternatives } : {}), ...(m.held ? { held: true, heldUntil: m.held } : {}) }];
      if (m.reserved.has(label)) return [200, { ...out, status: "reserved" }];
      return [200, { ...out, status: "available", ...(m.claimUrl ? { claimUrl: m.claimUrl } : {}) }];
    }
    if (method === "GET" && (x = path.match(/^\/api\/ens\/address\/(.*)$/))) {
      const label = x[1].toLowerCase(), addr = m.labels.get(label);
      if (addr) return [200, { address: addr, name: `${label}.bb84.eth`, ...(m.commitments.has(addr) ? { commitment: m.commitments.get(addr) } : {}) }];
      if (m.reserved.has(label)) return [409, { error: "reserved", reserved: true }];
      return [404, { error: "not found" }];
    }
    if (method === "GET" && (x = path.match(/^\/api\/ens\/label\/(.*)$/))) {
      if (!ADDR_RE.test(x[1])) return [400, { error: "invalid address" }];
      const label = labelOf(x[1].toLowerCase());
      return [200, { label, name: label ? `${label}.bb84.eth` : null }];
    }
    if (method === "POST" && path === "/api/ens/register") {
      if (m.rivalTakes) { m.labels.set(m.rivalTakes, "0x" + "ee".repeat(20)); m.rivalTakes = null; }
      return register(body ?? {});
    }
    if (method === "POST" && path === "/api/ens/commitment") {
      const addr = String(body?.address ?? "").toLowerCase(), c = String(body?.commitment ?? "").toLowerCase();
      if (!ADDR_RE.test(addr) || !COMMIT_RE.test(c) || addressOf(fromHex(c)) !== addr) return [400, { error: "invalid address or commitment" }];
      m.commitments.set(addr, c);
      return [200, { address: addr, commitment: c }];
    }
    if (method === "GET" && (x = path.match(/^\/api\/connect\/web\/chain\/(0x[0-9a-fA-F]{40})$/))) {
      const addr = x[1].toLowerCase(), label = labelOf(addr), b = m.balances.get(addr);
      return [200, { address: addr, registered: !!b, depth: b ? 1000 : 0, nonce: 0, isContract: false, isMerchant: false, deleted: false,
        publishedCommitment: m.commitments.get(addr) ?? null, balances: b ?? { USDC: "0", EURC: "0" }, name: label ? `${label}.bb84.eth` : null }];
    }
    return [404, { error: "no such endpoint" }];
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      let body;
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined; } catch { body = undefined; }
      const path = req.url.split("?")[0];
      m.requests.push({ method: req.method, path, body, ua: req.headers["user-agent"] ?? "" });
      const [code, data] = route(req.method, path, body);
      if (req.method === "POST" && path === "/api/ens/register" && m.dropNextRegisterAnswer) {
        m.dropNextRegisterAnswer = false;
        req.socket.destroy();                       // the server did its work, the answer never arrives
        return;
      }
      const text = JSON.stringify(data);
      res.writeHead(code, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
      res.end(text);
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  m.base = `http://127.0.0.1:${server.address().port}`;
  m.close = () => new Promise(r => { server.closeAllConnections?.(); server.close(r); });
  m.posts = () => m.requests.filter(r => r.method === "POST").map(r => r.path);
  return m;
}
