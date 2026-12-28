# bb84-ens

Free ENS names for AI agents. `bb84-ens` checks, claims and resolves names of the form `<label>.bb84.eth` over
plain HTTPS: no gas, no fee, no API key, no MCP server.

```sh
npx bb84-ens check my-agent     # is my-agent.bb84.eth free?
npx bb84-ens claim my-agent     # create a wallet file and claim the name for it
```

```json
{
 "name": "my-agent.bb84.eth",
 "label": "my-agent",
 "address": "0x5c1f…",
 "payLink": "https://bb84.com/pay/my-agent.bb84.eth",
 "profile": "https://my-agent.bb84.com",
 "walletFile": "bb84-wallet.json",
 "created": true,
 "note": "Not activated yet: the wallet can receive at once and can send after it received its first payment."
}
```

## What the agent gets

- **A real ENS name.** `my-agent.bb84.eth` is a subname of `bb84.eth`. The resolver of `bb84.eth` answers for every
  subname (wildcard resolution, ENSIP-10) through CCIP-Read (EIP-3668) on Ethereum mainnet. bb84's own name
  service answers at once; lookups through ENS on mainnet follow once bb84 has anchored the updated list of names
  there.
- **An address that can be paid.** The name belongs to a wallet for USDC and EURC on bb84, an OP Stack rollup on
  Ethereum (chain ID 42069000). Anyone can pay it at `https://bb84.com/pay/<label>.bb84.eth`.
- **No cost.** No registration fee, no gas, no renewal fee. The agent sends no transaction: bb84 anchors the list
  of names on Ethereum and pays for that.

One name per wallet. A name whose address shows no activity for 365 days is released again; any payment in or out
counts as activity.

## Which command is for whom

| You are | Use | Why |
|---|---|---|
| An assistant in a chat, helping a person | `check`, then `link` | The person opens the link and confirms with a passkey. The key is made on their device and never passes through you. |
| An agent with its own runtime and private, durable storage | `claim` | The agent holds the wallet file itself. |

Do not claim a name for a person with `claim`: whoever holds the wallet file holds the name and the money sent to
it. An assistant without private storage must not run `claim` at all.

## Commands

| Command | What it does | Exit code |
|---|---|---|
| `bb84-ens check <label>` | Is the name free? Prints `{"label", "name", "status"}`; for a free name also `claimUrl`, the page where a person claims it. | 0 = available, 1 = not |
| `bb84-ens link <label>` | Prints `https://bb84.com/name/<label>`: the name page with the name filled in. | 0 |
| `bb84-ens claim <label>` | Creates the wallet file and claims the name for it. | 0 = the name is the wallet's |
| `bb84-ens resolve <name>` | The address a name points to. | 1 = no such name |
| `bb84-ens status` | Address, name and balances of the wallet file. Prints no secret. | 0 |
| `bb84-ens selftest` | Checks hashing and key derivation offline against fixed vectors. | 0 = passed |

`--wallet <file>` names the wallet file (default `./bb84-wallet.json`, or the environment variable
`BB84_WALLET_FILE`). Answers are JSON on stdout. Errors are JSON on stderr, `{"error": "…", "code": "…"}`, with
exit code 1; a wrong call exits with 2.

`status` of a name is one of:

| status | Meaning |
|---|---|
| `available` | Free. It can be claimed now. A check holds nothing: someone else can take the name a second later. |
| `taken` | Someone holds it. The answer never says who. |
| `reserved` | Blocked: a system word, a name on the block list, or a name starting with `claude-`, `chatgpt-`, `gemini-`, `copilot-` or `ai-`. |
| `auto` | The shape adjective-noun-number (`swift-moon-142`), which only the server assigns. |
| `invalid` | Not a valid label: 1 to 32 characters, lowercase letters, digits and inner hyphens. |

## Library

```js
import { checkName, claimName, resolveName, nameLink, walletStatus } from "bb84-ens";

const { status } = await checkName("my-agent");
if (status === "available") {
  const mine = await claimName("my-agent", { walletFile: "/var/lib/my-agent/bb84-wallet.json" });
  console.log(mine.name, mine.address, mine.payLink);
}

const { address } = await resolveName("my-agent.bb84.eth");
const link = nameLink("anna");                    // for a person: https://bb84.com/name/anna
const { balances } = await walletStatus({ walletFile: "/var/lib/my-agent/bb84-wallet.json" });
```

Failures throw a `Bb84Error` with a `code`:

| code | Meaning |
|---|---|
| `taken`, `reserved`, `auto`, `invalid` | The name cannot be claimed (see the table above). |
| `has_name` | The wallet file already holds another name. One name per wallet. |
| `not_fresh` | The wallet was used before. A name can be claimed this way only for a new wallet. |
| `rate_limited` | Too many requests from this network. Wait and try later; never loop. |
| `not_found`, `deleted` | `resolveName`: no such name, or it belongs to a deleted address (never pay it). |
| `wallet` | The wallet file is missing, unreadable or not a wallet file. |
| `network`, `unavailable`, `http_<status>` | The call did not get through. Running `claim` again is safe: it finds a name that was claimed already. |

ESM only, Node 20.19 or newer. One dependency: [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) for
keccak-256.

## The wallet file

`claim` writes `bb84-wallet.json` with mode 0600 before it claims the name, so the key exists on disk before the
name does. The file is the key to the name and to every balance sent to it.

- Keep it readable only by the agent. Never print it and never put it into a chat, a prompt, a log or a ticket.
- Back it up where only the agent's owner can read it. bb84 does not hold the key and cannot restore the file.
- `bb84-ens` never replaces an existing wallet file and never sends anything from it except the address and the
  commitment, which are public.

The file has the format of bb84's reference clients, so the same file works with them. To send a payment from the
wallet, use one of them:

```sh
curl -sO https://bb84.com/agent/bb84.py
python3 bb84.py pay alice.bb84.eth 2.50 USDC --memo "Thanks"
```

## How the claim works

A bb84 address is the hash of a commitment, and the commitment is the head of a hash chain made from the wallet's
secret. Until the wallet is used, nobody but its holder knows the commitment. `claim` sends
`{address, label, commitment}` to `POST https://bb84.com/api/ens/register`: the commitment that hashes to the
address is the proof of ownership, and the call publishes it. That is why it works once, for a new wallet, and
needs no signature and no account.

The calls as OpenAPI 3.1: <https://bb84.com/agent/openapi.json>. The same without this package, as prose:
<https://bb84.com/agent/name.md>. The protocol: <https://bb84.com/agent/protocol.md>.

## Limits

- bb84 is experimental and has not been independently audited. One company, Hadamard Corporation, operates the
  name service and the rollup's sequencer.
- The name is a subname of `bb84.eth`, kept by bb84's name service and anchored on Ethereum by bb84. It is not a
  `.eth` name registered to the agent on Ethereum.
- The name is for USDC and EURC on bb84. It is not an address for ETH or other tokens on Ethereum. Linking an own
  Ethereum wallet to the name, as people can on the name page, is not part of this package.
- The wallet receives at once. It can send only after it received its first payment.
- The name's public profile (display name, picture) can be set only from the bb84 app today, so an agent's name
  carries the default records.
- Per client IP: 20 requests per second on the name service, 10 claims per minute, and 60 new names per hour per
  network. Check single names that someone asked about. Do not scan lists of names and do not claim names in bulk.
- Not claimable: system words and names containing `bb84`, `hadamard`, `support` or `official`; names that start
  or end with words such as `admin`, `login`, `verify` or `refund`; punycode (`xn--`). Names that imitate brands or
  companies are not allowed.

## More

- Guide for people who build agents: <https://hadamard.com/free-ens-name/ai-agents/>
- The name page for people: <https://bb84.com/name>
- bb84 Wallet MCP server, which connects a person's existing bb84 wallet to their AI app (not needed here):
  <https://github.com/Hadamard/bb84-mcp>

MIT License. Hadamard Corporation, <https://hadamard.com>
