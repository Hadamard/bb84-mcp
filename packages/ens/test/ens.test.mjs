import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Bb84Error, VERSION, Wallet, addressOf, checkName, claimName, deriveCommitment, fromHex, hex, isValidLabel, nameLink, payLink, resolveName, selftest, toLabel, walletStatus } from "../dist/index.js";
import { startMock } from "./mock-server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "..", "dist", "cli.js");
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bb84-ens-test-"));
const mode = async f => (await fs.stat(f)).mode & 0o777;
const code = async p => { try { await p; } catch (e) { assert.ok(e instanceof Bb84Error, `not a Bb84Error: ${e}`); return e.code; } return "no error"; };
const exists = f => fs.stat(f).then(() => true, () => false);
function cli(args, env = {}, cwd = os.tmpdir()) {
  return new Promise(resolve => execFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, cwd },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
}

test("selftest, version, helpers", async () => {
  assert.equal(selftest(), true);
  const pkg = JSON.parse(await fs.readFile(path.join(HERE, "..", "package.json"), "utf8"));
  assert.equal(VERSION, pkg.version);
  assert.equal(toLabel("  My-Agent.bb84.eth "), "my-agent");
  assert.equal(toLabel("anna.bb84.com"), "anna");
  for (const ok of ["a", "a1", "my-agent", "x".repeat(32)]) assert.equal(isValidLabel(ok), true, ok);
  for (const bad of ["", "-a", "a-", "a_b", "ä", "x".repeat(33), "a.b"]) assert.equal(isValidLabel(bad), false, bad);
  assert.equal(nameLink("My-Agent"), "https://bb84.com/name/my-agent");
  assert.equal(nameLink("anna", "de"), "https://bb84.com/name/anna?lang=de");
  assert.equal(payLink("anna.bb84.eth"), "https://bb84.com/pay/anna.bb84.eth");
  assert.throws(() => nameLink("not a name"), e => e.code === "invalid");
  // the address follows from the commitment, the commitment from the keys
  const w = Wallet.create(), s = w.toState();
  assert.equal(hex(deriveCommitment(fromHex(s.spendSK), fromHex(s.r))), s.commitment);
  assert.equal(addressOf(fromHex(s.commitment)), s.address);
  assert.notEqual(Wallet.create().address, w.address);
});

test("check and resolve", async () => {
  const m = await startMock(), o = { baseUrl: m.base };
  try {
    m.labels.set("anna", "0x" + "aa".repeat(20));
    assert.deepEqual(await checkName("zz-agent", o), { label: "zz-agent", name: "zz-agent.bb84.eth", status: "available", claimUrl: "https://bb84.com/name/zz-agent" });
    assert.deepEqual(await checkName("Anna.bb84.eth", o), { label: "anna", name: "anna.bb84.eth", status: "taken" });
    assert.equal((await checkName("claude-test", o)).status, "reserved");
    const auto = await checkName("swift-moon-142", o);
    assert.equal(auto.status, "auto"); assert.ok(auto.reason);
    const before = m.requests.length;
    const bad = await checkName("Not_A_Name", o);
    assert.equal(bad.status, "invalid"); assert.ok(bad.reason);
    assert.equal(m.requests.length, before, "an invalid label is answered without a request");
    assert.match(m.requests[0].ua, /bb84-agent-client\/1 bb84-ens\//);

    assert.deepEqual(await resolveName("anna.bb84.eth", o), { name: "anna.bb84.eth", address: "0x" + "aa".repeat(20) });
    assert.equal(await code(resolveName("nobody-here", o)), "not_found");
    assert.equal(await code(resolveName("bb84", o)), "reserved");
    assert.equal(await code(resolveName("no name", o)), "invalid");
    assert.equal(await code(checkName("zz", { baseUrl: "http://127.0.0.1:1", timeoutMs: 2000 })), "network");

    // what a newer name service adds: free names close to a taken one, and a name that is only held for a while.
    // Suggestions are rebuilt from their labels: no foreign link and no invalid name gets through.
    m.alternatives = [{ label: "anna-2", name: "anna-2.bb84.eth", claimUrl: "https://evil.example/x" }, { label: "Not Valid", claimUrl: "https://evil.example/y" },
      "anna-ai", { label: "anna" }, 7, null];
    m.held = 1798500000; m.claimUrl = "https://evil.example/z";
    assert.deepEqual(await checkName("anna", o), { label: "anna", name: "anna.bb84.eth", status: "taken", held: true, heldUntil: 1798500000, alternatives: [
      { label: "anna-2", name: "anna-2.bb84.eth", claimUrl: "https://bb84.com/name/anna-2" }, { label: "anna-ai", name: "anna-ai.bb84.eth", claimUrl: "https://bb84.com/name/anna-ai" }] });
    assert.equal((await checkName("zz-agent", o)).claimUrl, "https://bb84.com/name/zz-agent");
    const dir = await tmp(), e = await claimName("anna", { ...o, walletFile: path.join(dir, "w.json") }).catch(x => x);
    assert.equal(e.code, "taken"); assert.match(e.message, /Free: anna-2\.bb84\.eth, anna-ai\.bb84\.eth\./); assert.equal(await exists(path.join(dir, "w.json")), false);
    await fs.rm(dir, { recursive: true });
  } finally { await m.close(); }
});

test("claim: a new wallet file, private, in the format of the reference clients", async () => {
  const m = await startMock(), dir = await tmp(), file = path.join(dir, "bb84-wallet.json"), o = { baseUrl: m.base, walletFile: file };
  try {
    const r = await claimName("ZZ-Agent", o);
    assert.deepEqual(Object.keys(r).sort(), ["address", "created", "label", "name", "note", "payLink", "profile", "walletFile"]);
    assert.equal(r.name, "zz-agent.bb84.eth"); assert.equal(r.created, true); assert.equal(r.walletFile, file);
    assert.equal(r.payLink, "https://bb84.com/pay/zz-agent.bb84.eth"); assert.equal(r.profile, "https://zz-agent.bb84.com");
    assert.equal(await mode(file), 0o600);
    const s = JSON.parse(await fs.readFile(file, "utf8"));
    assert.deepEqual(Object.keys(s).sort(), ["address", "chainId", "chainLength", "commitKeyEpoch", "commitment", "createdAt", "label", "r", "spendSK", "version", "viewSK"]);
    assert.equal(s.version, 1); assert.equal(s.chainId, 42069000); assert.equal(s.chainLength, 1000); assert.equal(s.label, "zz-agent");
    for (const k of ["spendSK", "viewSK", "r", "commitment"]) assert.match(s[k], /^[0-9a-f]{64}$/, k);
    assert.equal(s.address, r.address);
    // the server knows the name, the address and the commitment
    assert.equal(m.labels.get("zz-agent"), r.address);
    assert.equal(m.commitments.get(r.address), "0x" + s.commitment);
    assert.deepEqual(await resolveName("zz-agent", o), { name: "zz-agent.bb84.eth", address: r.address, commitment: "0x" + s.commitment });
    assert.deepEqual(m.posts(), ["/api/ens/register"], "one POST: the claim publishes the commitment itself");
    const sent = m.requests.find(q => q.method === "POST").body;
    assert.deepEqual(Object.keys(sent).sort(), ["address", "commitment", "label"], "no secret leaves the machine");
    assert.ok(!JSON.stringify(m.requests).includes(s.spendSK) && !JSON.stringify(m.requests).includes(s.r) && !JSON.stringify(m.requests).includes(s.viewSK));
    assert.deepEqual((await fs.readdir(dir)).sort(), ["bb84-wallet.json"], "no temporary file is left behind");

    // again, same name: the same answer, nothing sent twice
    const again = await claimName("zz-agent", o);
    assert.deepEqual({ ...again, created: true }, r); assert.equal(again.created, false);
    assert.deepEqual(m.posts(), ["/api/ens/register"]);
    // another name for the same wallet: refused before anything is sent
    assert.equal(await code(claimName("zz-other", o)), "has_name");
    assert.deepEqual(m.posts(), ["/api/ens/register"]);
    assert.equal(m.labels.has("zz-other"), false);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), s, "the wallet file is unchanged");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("claim: a name that cannot be had leaves no wallet file", async () => {
  const m = await startMock(), dir = await tmp();
  try {
    m.labels.set("anna", "0x" + "aa".repeat(20));
    for (const [label, want] of [["anna", "taken"], ["claude-test", "reserved"], ["swift-moon-142", "auto"], ["Not_A_Name", "invalid"]]) {
      const file = path.join(dir, `${want}.json`);
      assert.equal(await code(claimName(label, { baseUrl: m.base, walletFile: file })), want);
      assert.equal(await exists(file), false, `${want}: no wallet file`);
    }
    assert.deepEqual(m.posts(), []);
    assert.equal(m.labels.get("anna"), "0x" + "aa".repeat(20));
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("claim: somebody else is faster; the wallet file is kept and used for the next name", async () => {
  const m = await startMock(), dir = await tmp(), file = path.join(dir, "w.json"), o = { baseUrl: m.base, walletFile: file };
  try {
    m.rivalTakes = "zz-race";
    const e = await claimName("zz-race", o).catch(x => x);
    assert.equal(e.code, "taken"); assert.match(e.message, /holds no name/);
    const s = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(s.label, null); assert.equal(await mode(file), 0o600);
    assert.equal(m.commitments.has(s.address), false, "nothing of this wallet was published");
    const r = await claimName("zz-second", o);
    assert.equal(r.address, s.address); assert.equal(r.created, false); assert.equal(m.labels.get("zz-second"), s.address);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).spendSK, s.spendSK, "the same key, not a new one");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("claim: the answer gets lost; the next run finds the name instead of claiming twice", async () => {
  const m = await startMock(), dir = await tmp(), file = path.join(dir, "w.json"), o = { baseUrl: m.base, walletFile: file };
  try {
    m.dropNextRegisterAnswer = true;
    assert.equal(await code(claimName("zz-lost", o)), "network");
    const s = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(s.label, null); assert.equal(m.labels.get("zz-lost"), s.address, "the server did take the name");
    // asking for another name now: the wallet already holds one
    const e = await claimName("zz-else", o).catch(x => x);
    assert.equal(e.code, "has_name"); assert.match(e.message, /zz-lost\.bb84\.eth/);
    assert.equal(m.labels.has("zz-else"), false);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).label, "zz-lost", "the file learned its name");
    const r = await claimName("zz-lost", o);
    assert.equal(r.name, "zz-lost.bb84.eth"); assert.equal(r.address, s.address); assert.equal(r.created, false);
    assert.deepEqual(m.posts(), ["/api/ens/register"], "claimed once");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("claim: the answer gets lost and the file is asked for the same name again", async () => {
  const m = await startMock(), dir = await tmp(), file = path.join(dir, "w.json"), o = { baseUrl: m.base, walletFile: file };
  try {
    m.dropNextRegisterAnswer = true;
    assert.equal(await code(claimName("zz-lost", o)), "network");
    const r = await claimName("zz-lost", o);
    assert.equal(r.name, "zz-lost.bb84.eth"); assert.equal(m.labels.get("zz-lost"), r.address);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).label, "zz-lost");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("claim: rate limit and a wallet that is not fresh", async () => {
  const m = await startMock(), dir = await tmp();
  try {
    const f1 = path.join(dir, "w1.json");
    m.rateLimitRegister = true;
    const e = await claimName("zz-limit", { baseUrl: m.base, walletFile: f1 }).catch(x => x);
    assert.equal(e.code, "rate_limited"); assert.equal(e.status, 429); assert.match(e.message, /do not loop/);
    assert.equal(m.labels.has("zz-limit"), false); assert.equal(JSON.parse(await fs.readFile(f1, "utf8")).label, null);
    assert.equal(m.posts().length, 1, "no retry on 429");
    m.rateLimitRegister = false;
    assert.equal((await claimName("zz-limit", { baseUrl: m.base, walletFile: f1 })).name, "zz-limit.bb84.eth");

    // a wallet whose commitment is public already cannot prove anything with it
    const f2 = path.join(dir, "w2.json"), w = Wallet.create();
    await w.save(f2, { exclusive: true });
    m.commitments.set(w.address, "0x" + w.commitment);
    assert.equal(await code(claimName("zz-used", { baseUrl: m.base, walletFile: f2 })), "not_fresh");
    assert.equal(m.labels.has("zz-used"), false);
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("wallet files: never replaced, checked on load, unknown fields kept", async () => {
  const m = await startMock(), dir = await tmp(), o = f => ({ baseUrl: m.base, walletFile: f });
  try {
    const junk = path.join(dir, "junk.json");
    await fs.writeFile(junk, "something else\n");
    assert.equal(await code(claimName("zz-junk", o(junk))), "wallet");
    assert.equal(await fs.readFile(junk, "utf8"), "something else\n");
    const w = Wallet.create();
    await w.save(path.join(dir, "a.json"), { exclusive: true });
    assert.equal(await code(Wallet.create().save(path.join(dir, "a.json"), { exclusive: true })), "wallet");
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, "a.json"), "utf8")).address, w.address);

    // a file whose commitment does not follow from its keys is refused
    const bad = path.join(dir, "bad.json");
    await fs.writeFile(bad, JSON.stringify({ ...w.toState(), commitment: "ab".repeat(32) }));
    assert.equal(await code(Wallet.load(bad)), "wallet");
    assert.equal(await code(claimName("zz-bad", o(bad))), "wallet");
    for (const broken of [{}, { ...w.toState(), version: 2 }, { ...w.toState(), chainId: 1 }, { ...w.toState(), spendSK: "12" }, { ...w.toState(), label: "Not A Label" }]) {
      assert.throws(() => Wallet.fromState(broken), e => e.code === "wallet");
    }
    assert.deepEqual(m.posts(), []);

    // fields other clients wrote into the file survive
    const more = path.join(dir, "more.json");
    await fs.writeFile(more, JSON.stringify({ ...Wallet.create().toState(), pendingRenewal: { r: "11".repeat(32), commitment: "22".repeat(32) }, somethingNew: [1, 2] }), { mode: 0o644 });
    await claimName("zz-more", o(more));
    const s = JSON.parse(await fs.readFile(more, "utf8"));
    assert.deepEqual(s.pendingRenewal, { r: "11".repeat(32), commitment: "22".repeat(32) }); assert.deepEqual(s.somethingNew, [1, 2]); assert.equal(s.label, "zz-more");
    assert.equal(await mode(more), 0o600, "a file that was readable by others is private afterwards");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("status: address, name and balances, no secret", async () => {
  const m = await startMock(), dir = await tmp(), file = path.join(dir, "w.json"), o = { baseUrl: m.base, walletFile: file };
  try {
    const r = await claimName("zz-status", o);
    assert.deepEqual(await walletStatus(o), { address: r.address, name: "zz-status.bb84.eth", activated: false, balances: { USDC: "0.00", EURC: "0.00" }, deleted: false });
    m.balances.set(r.address, { USDC: "1500000", EURC: "1234567" });
    assert.deepEqual((await walletStatus(o)).balances, { USDC: "1.50", EURC: "1.234567" });
    assert.equal((await walletStatus(o)).activated, true);
    m.balances.set(r.address, { USDC: "12000000000", EURC: "1" });
    assert.deepEqual((await walletStatus(o)).balances, { USDC: "12000.00", EURC: "0.000001" });
    assert.equal(await code(walletStatus({ baseUrl: m.base, walletFile: path.join(dir, "none.json") })), "wallet");
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});

test("command line: JSON out, exit codes, the wallet file never printed", async () => {
  const m = await startMock(), dir = await tmp(), env = { BB84_BASE: m.base };
  try {
    m.labels.set("anna", "0x" + "aa".repeat(20));
    let r = await cli(["check", "zz-cli"], env);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), { label: "zz-cli", name: "zz-cli.bb84.eth", status: "available", claimUrl: "https://bb84.com/name/zz-cli" });
    r = await cli(["check", "anna"], env);
    assert.equal(r.code, 1); assert.deepEqual(JSON.parse(r.stdout), { label: "anna", name: "anna.bb84.eth", status: "taken" });
    r = await cli(["link", "Anna"], env);
    assert.equal(r.code, 0); assert.equal(r.stdout.trim(), "https://bb84.com/name/anna");
    r = await cli(["resolve", "anna.bb84.eth"], env);
    assert.equal(r.code, 0); assert.equal(JSON.parse(r.stdout).address, "0x" + "aa".repeat(20));
    r = await cli(["resolve", "nobody-here"], env);
    assert.equal(r.code, 1); assert.equal(r.stdout, ""); assert.equal(JSON.parse(r.stderr).code, "not_found");

    // claim in the current directory, default file name
    r = await cli(["claim", "zz-cli"], env, dir);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout), file = path.join(dir, "bb84-wallet.json");
    assert.equal(out.name, "zz-cli.bb84.eth"); assert.equal(out.walletFile, "bb84-wallet.json");
    const s = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(await mode(file), 0o600); assert.equal(s.label, "zz-cli");
    for (const secret of [s.spendSK, s.viewSK, s.r]) assert.ok(!(r.stdout + r.stderr).includes(secret), "no secret on the terminal");
    r = await cli(["status"], env, dir);
    assert.equal(r.code, 0); assert.equal(JSON.parse(r.stdout).name, "zz-cli.bb84.eth");
    for (const secret of [s.spendSK, s.viewSK, s.r]) assert.ok(!(r.stdout + r.stderr).includes(secret));
    r = await cli(["claim", "zz-cli-two"], env, dir);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.stderr).code, "has_name"); assert.equal(m.labels.has("zz-cli-two"), false);

    // --wallet and BB84_WALLET_FILE
    const f2 = path.join(dir, "second.json"), f3 = path.join(dir, "third.json");
    r = await cli(["claim", "zz-two", "--wallet", f2], env, dir);
    assert.equal(r.code, 0, r.stderr); assert.equal(JSON.parse(r.stdout).walletFile, f2); assert.equal(await exists(f2), true);
    r = await cli(["claim", "zz-three"], { ...env, BB84_WALLET_FILE: f3 }, dir);
    assert.equal(r.code, 0, r.stderr); assert.equal(await exists(f3), true);
    r = await cli(["claim", "anna", `--wallet=${path.join(dir, "no.json")}`], env, dir);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.stderr).code, "taken"); assert.equal(await exists(path.join(dir, "no.json")), false);

    // usage
    for (const args of [[], ["claim"], ["check", "a", "b"], ["nonsense"], ["check", "a", "--nonsense"], ["status", "x"], ["claim", "a", "--wallet"]]) {
      assert.equal((await cli(args, env, dir)).code, 2, args.join(" "));
    }
    // a label that looks like an option is a label: the answer is "invalid", not a usage error
    r = await cli(["check", "-a"], env); assert.equal(r.code, 1); assert.equal(JSON.parse(r.stdout).status, "invalid");
    r = await cli(["check", "--", "--x"], env); assert.equal(r.code, 1); assert.equal(JSON.parse(r.stdout).status, "invalid");
    r = await cli(["claim", "-a", "--wallet", path.join(dir, "dash.json")], env, dir);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.stderr).code, "invalid"); assert.equal(await exists(path.join(dir, "dash.json")), false);
    r = await cli(["--help"], env); assert.equal(r.code, 0); assert.match(r.stdout, /bb84-ens claim <label>/);
    r = await cli(["--version"], env); assert.equal(r.stdout.trim(), VERSION);
    r = await cli(["selftest"], env); assert.equal(r.code, 0); assert.match(r.stdout, /selftest passed/);
  } finally { await m.close(); await fs.rm(dir, { recursive: true }); }
});
