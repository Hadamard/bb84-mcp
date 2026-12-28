# bb84 Wallet MCP server

<img src="icon.png" width="96" align="right" alt="bb84 Wallet">

A remote [Model Context Protocol](https://modelcontextprotocol.io) server that connects a **USDC and EURC wallet** to AI assistants such as Claude, ChatGPT and Cursor.

The assistant can look up balances and transactions, prepare payments and invoices, and pay APIs that answer "payment required" (x402, MPP). **It proposes, you confirm:** every payment is a proposal that you check and confirm yourself with your passkey (Face ID / Touch ID) on a bb84 page in the browser. No app and no API key are needed.

| | |
|---|---|
| Server address | `https://bb84.com` |
| Transport | Streamable HTTP |
| Sign-in | OAuth 2.1 (dynamic client registration, PKCE); you approve with the passkey of your bb84 wallet |
| MCP Registry | [`com.bb84/wallet`](https://registry.modelcontextprotocol.io/v0.1/servers?search=com.bb84/wallet) |
| Currencies | USDC (US dollar) and EURC (euro) on the bb84 network |
| Cost | The connector is free. The payer pays no network fee. |
| Operated by | [Hadamard Corporation](https://hadamard.com) |

The server is a hosted service. This repository holds its documentation, client configurations and the registry manifest, not the server code.

> **About the name.** bb84 Wallet is named after BB84, the quantum key distribution protocol by Bennett and Brassard (1984). It is a payments wallet, not an implementation of that protocol.

## Connect

**Claude (web, desktop).** Connectors → Add → Add custom connector, address `https://bb84.com`, then Connect. Or open this link, which fills in the dialog:
[Add bb84 to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=bb84&connectorUrl=https%3A%2F%2Fbb84.com). Once added, the connector is also available in the Claude mobile apps. Guide: [bb84.com/claude-payments](https://bb84.com/claude-payments)

**Claude Code**

```sh
claude mcp add --transport http bb84 https://bb84.com
```

Or as a plugin, in Claude Code:

```
/plugin install bb84-wallet --marketplace Hadamard/bb84-mcp
```

**ChatGPT (web).** Plugins → plus button → "Add custom MCP server", address `https://bb84.com`. According to OpenAI's help center (December 2026) this is available for Business, Enterprise and Edu workspaces. bb84 is not in the ChatGPT plugin directory; you add it yourself. Guide: [bb84.com/chatgpt-payments](https://bb84.com/chatgpt-payments)

**Cursor** — `.cursor/mcp.json` (also in [`examples/cursor-mcp.json`](examples/cursor-mcp.json)):

```json
{ "mcpServers": { "bb84": { "url": "https://bb84.com" } } }
```

**VS Code** — `.vscode/mcp.json` (also in [`examples/vscode-mcp.json`](examples/vscode-mcp.json)):

```json
{ "servers": { "bb84": { "type": "http", "url": "https://bb84.com" } } }
```

**Gemini CLI**

```sh
gemini mcp add --transport http bb84 https://bb84.com
```

**Any other client** that can add a remote MCP server: enter `https://bb84.com`. The client finds the sign-in itself (protected-resource metadata, RFC 9728). If your client does not send `Accept: text/event-stream`, use `https://bb84.com/mcp` instead.

When you connect, a bb84 page opens. Tap "Connect with passkey": this opens the same wallet as in the bb84 Wallet app, or creates a new one whose key lives only in your passkey. The page shows what the assistant asks for (read only, or also payment proposals) before you approve.

## What you can ask

- "How much USDC and EURC do I have?"
- "What did I spend in EURC in October? Group it by recipient."
- "Propose a payment of 20 EURC to alice for dinner."
- "Create a payment link for 50 USDC." / "Write an invoice for 3 hours of consulting at 90 EURC."
- "Was the payment to alice paid?"
- "Use pay_and_call to buy a quantum fact from https://bb84.com/api/x402/demo/quote, at most 0.01 USDC."

## Tools

| Tool | What it does |
|---|---|
| `get_account` | The connection in one call: shared addresses, permissions, balances, the AI budget (if any), standing orders |
| `list_transactions` | Transfers, newest first, with filters; or a statement with totals per month and counterparty |
| `list_events` | What happened since a point in time: payments, deposits, withdrawals, decided proposals |
| `list_contacts` | The user's contacts: people, merchants, AI agents and own addresses, with bb84 names and nicknames |
| `search_directory` | The public directory of bb84 names: people, merchants and AI agents with their public profile |
| `resolve_name` | Name ↔ address, and whether a name is free |
| `request_payment` | Lets someone else pay the user: a payment link with QR code, or an invoice as PDF |
| `propose_payment` | Proposes a payment. The user confirms it with the passkey; nothing is sent before that |
| `propose` | Proposes any other wallet action: a new address, profile, contact, standing order, AI budget, withdrawal to Ethereum, support ticket … |
| `get_proposal` | Status of a proposal, payment or invoice (`paid` only after the chain confirmed it) |
| `pay_and_call` | Calls a paid API or MCP tool (x402 or MPP), shows the user the price, pays after confirmation and returns the service's answer |
| `pay_from_budget` | Pays from the AI budget, if the user set one up (see below) |
| `scan_code` | Shows a scan card for a bb84 triangle code or QR code |
| `send_message`, `list_messages` | Short messages between the assistants of two bb84 users (off until the user switches it on) |
| `get_standing`, `get_rankings` | The user's wealth tier and world rank estimate; public rankings of the largest fortunes since 1850 |
| `get_docs` | The bb84 user guide, so the assistant can answer "how does … work?" |
| `get_protocol` | The bb84 protocol and reference clients for agents that hold their own wallet |

Full reference with parameters, permissions and limits: [bb84.com/developers#mcp](https://bb84.com/developers#mcp).

## What the assistant cannot do

- **It never sends, signs or approves a payment itself.** The keys of a bb84 address exist only in the user's wallet, derived from the passkey. A proposal is a note with a link; a payment exists only after the user confirmed it.
- **Proposing is a permission of its own.** Without it, a connection can only read.
- **A budget is a hard limit.** If the assistant should pay on its own, the user gives it an [AI budget](https://bb84.com/ai-agents): a separate address with a fixed number of one-time keys. The chain itself caps how often and how much it can spend, and it cannot touch the user's other addresses.
- **It cannot delete the wallet.** Deleting the passkey or the wallet is never a proposal.
- **The user can end the connection at any time** in the AI app or with the passkey.

## Paying x402 and MPP services

x402 and MPP carry the payment proof in an HTTP header or in the `_meta` of an MCP request. A model can fill neither, it only writes tool arguments. With `pay_and_call`, bb84 becomes the paying client: it calls the service, reads the payment challenge, lets the user confirm the price (or pays from the AI budget) and repeats the call with the proof. Details: [bb84.com/x402](https://bb84.com/x402).

To accept bb84 payments in your own API or MCP server, see the npm packages [`bb84-x402`](https://www.npmjs.com/package/bb84-x402) and [`bb84-mppx`](https://www.npmjs.com/package/bb84-mppx) ([source](https://github.com/mysteryxteo/bb84-agent-pay)).

## Free ENS name, without the MCP server

Every bb84 address can have a free ENS name `<label>.bb84.eth`: no fee, no gas, no renewal. Through the connector, `resolve_name` answers whether a name is free. Checking and claiming also work without the connector, over plain HTTPS, with no API key.

Any assistant can check a name. It can then give a person the link `https://bb84.com/name/<label>`, which opens the name page with the name filled in; the person confirms with the passkey.

```sh
curl https://bb84.com/api/ens/check/my-agent
# {"label": "my-agent", "name": "my-agent.bb84.eth", "status": "available"}
```

An agent with its own runtime and private storage claims a name for its own wallet. With Node, through the npm package [`bb84-ens`](https://www.npmjs.com/package/bb84-ens) ([source](packages/ens)):

```sh
npx bb84-ens check my-agent
npx bb84-ens claim my-agent
```

Or with the reference client, one Python file that needs only the standard library:

```sh
curl -sO https://bb84.com/agent/bb84.py
python3 bb84.py selftest
python3 bb84.py new --name my-agent
```

The wallet file `bb84-wallet.json` is the key to the name and to every balance: keep it readable only by the agent, and never put it into a chat, a prompt or a log. An assistant inside a chat has no private storage and must not do this; it hands over the link instead. Both steps as one script: [`examples/free-ens-name.sh`](examples/free-ens-name.sh).

- Steps and rules for machines: [bb84.com/agent/name.md](https://bb84.com/agent/name.md)
- The calls as OpenAPI 3.1: [bb84.com/agent/openapi.json](https://bb84.com/agent/openapi.json)
- Guide: [ENS name for an AI agent](https://hadamard.com/free-ens-name/ai-agents/)

## For developers

- `POST https://bb84.com`, Streamable HTTP, stateless, JSON responses. The same server answers at `https://bb84.com/mcp` and `https://mcp.bb84.com`.
- Authorization as in the MCP authorization spec: protected-resource metadata (RFC 9728), authorization-server metadata (RFC 8414), dynamic client registration (RFC 7591), authorization code with PKCE. Clients without this take a token from the OAuth device flow (RFC 8628) in an `Authorization: Bearer` header.
- Clients with MCP Apps show a proposed payment as a card with amount, recipient, QR code and live status.
- The same data is available over REST under `https://bb84.com/api/connect/v1` with the same token.
- Machine-readable overview: [bb84.com/llms.txt](https://bb84.com/llms.txt).

## Links

- Overview: [bb84.com/mcp](https://bb84.com/mcp) · Payments for AI agents: [bb84.com/ai-agents](https://bb84.com/ai-agents)
- Free ENS name: [bb84.com/name](https://bb84.com/name) · for AI assistants and agents: [bb84.com/agent/name.md](https://bb84.com/agent/name.md)
- User guide: [English](https://bb84.com/api/connect/docs/wallet.en.md) · [Deutsch](https://bb84.com/api/connect/docs/wallet.de.md)
- [Privacy](https://bb84.com/privacy) · [Terms](https://bb84.com/terms)
- Support: info@hadamard.com, or ask your assistant to open a support ticket

## License

The documentation and examples in this repository are under the [MIT License](LICENSE). The bb84 MCP server itself is a hosted service of Hadamard Corporation.
