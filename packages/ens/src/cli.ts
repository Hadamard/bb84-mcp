#!/usr/bin/env node
/**
 * bb84-ens: free ENS names <label>.bb84.eth for AI agents, from the command line.
 * Answers are JSON on stdout; errors are JSON on stderr ({"error", "code"}).
 */
import { Bb84Error, DEFAULT_WALLET_FILE, VERSION, checkName, claimName, nameLink, resolveName, selftest, walletStatus } from "./index.js";

const USAGE = `bb84-ens ${VERSION}: free ENS names <label>.bb84.eth for AI agents

  bb84-ens check <label>      is the name free?                      exit 0 = available, 1 = not
  bb84-ens link <label>       the link to give a person (they confirm with a passkey)
  bb84-ens claim <label>      create a wallet file and claim the name for it
  bb84-ens resolve <name>     the address a name points to           exit 1 = no such name
  bb84-ens status             address, name and balances of the wallet file
  bb84-ens selftest           offline check of the key derivation

Options
  --wallet <file>             the wallet file (default ./${DEFAULT_WALLET_FILE}, or BB84_WALLET_FILE)

claim is for an agent with its own runtime and private, durable storage. The wallet file is the key
to the name and to every balance: mode 0600, never in a chat, a prompt or a log. For a person, use
link instead. Steps and rules: https://bb84.com/agent/name.md`;

const out = (v: unknown) => console.log(JSON.stringify(v, null, 1));

async function main(argv: string[]): Promise<number> {
  const args: string[] = [];
  let walletFile: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--wallet") {
      walletFile = argv[++i];
      if (!walletFile) { console.error("--wallet needs a file name"); return 2; }
    } else if (a.startsWith("--wallet=")) walletFile = a.slice(9);
    else if (a === "-h" || a === "--help") { console.log(USAGE); return 0; }
    else if (a === "-v" || a === "--version") { console.log(VERSION); return 0; }
    else if (a === "--") { args.push(...argv.slice(i + 1)); break; }
    else if (a.startsWith("--")) { console.error(`unknown option ${a}\n\n${USAGE}`); return 2; }
    else args.push(a);          // "-a" is a label (an invalid one), not an option
  }
  const [cmd, arg, ...rest] = args;
  const need = (): boolean => {
    if (arg && rest.length === 0) return true;
    console.error(`usage: bb84-ens ${cmd} <${cmd === "resolve" ? "name" : "label"}>`);
    return false;
  };
  try {
    switch (cmd) {
      case "check": {
        if (!need()) return 2;
        const c = await checkName(arg);
        out(c);
        return c.status === "available" ? 0 : 1;
      }
      case "link":
        if (!need()) return 2;
        console.log(nameLink(arg));
        return 0;
      case "claim":
        if (!need()) return 2;
        out(await claimName(arg, { walletFile }));
        return 0;
      case "resolve":
        if (!need()) return 2;
        out(await resolveName(arg));
        return 0;
      case "status":
        if (arg) { console.error("usage: bb84-ens status [--wallet <file>]"); return 2; }
        out(await walletStatus({ walletFile }));
        return 0;
      case "selftest":
        return selftest(line => console.log(line)) ? 0 : 1;
      case undefined:
        console.log(USAGE);
        return 2;
      default:
        console.error(`unknown command ${cmd}\n\n${USAGE}`);
        return 2;
    }
  } catch (e: any) {
    console.error(JSON.stringify({ error: e?.message ?? String(e), code: e instanceof Bb84Error ? e.code : "error" }));
    return 1;
  }
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; });
