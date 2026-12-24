# Architecture

```mermaid
flowchart LR
  Browser["Genie web app (React)"] -->|"POST /api/chat, streamed"| Agent["Genie agent loop"]
  Browser -->|"REST + /api/events (SSE)"| REST["Commerce API"]
  Friend["Friend with group link"] --> REST
  Agent <-->|"streamGenerateContent"| Gemini
  Agent -->|"MCP over HTTP, user's token"| MCP["MCP server /mcp"]
  Other["Cursor, Claude, Inspector"] -->|"MCP, bearer token"| MCP
  MCP --> Domain["Domain layer: search, cart, orders, guardrails"]
  REST --> Domain
  Sim["Order simulator"] --> Domain
  Domain --> DB[("SQLite")]
```

One Node process serves everything. Genie is an ordinary MCP client of our own server, so it gets no shortcut around the rules.

## Where things are

| Path | Job |
| --- | --- |
| `src/domain/guardrails.ts` | Diet and allergen rules, as pure functions |
| `src/domain/catalogue.ts` | Search, menus, ETA |
| `src/domain/cart.ts` | Cart edits, limits, group links |
| `src/domain/orders.ts` | Preview, confirmation, placing, lifecycle simulator |
| `src/mcp/server.ts` | Tool schemas, a thin layer over the domain |
| `src/agent/genie.ts` | The agent loop, its gates and the prompt |
| `src/agent/constraints.ts` | Reads limits and yes/no from the user's words, without a model |
| `src/agent/gemini.ts` | Streaming Gemini client |
| `evals/run.ts` | End-to-end evals |

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : "has (hashed)"
  users ||--o{ carts : "one active"
  users ||--o{ orders : places
  users ||--o{ conversations : has
  restaurants ||--o{ dishes : serves
  carts ||--o{ cart_items : contains
  carts ||--o{ confirmations : "previewed as"
  orders ||--o{ order_items : "copy of name and price"
  orders ||--o{ order_events : history
  conversations ||--o{ messages : "raw Gemini turns"
```

A partial unique index allows one active cart per user. Order items copy the name and price, so later menu changes don't rewrite old orders.

## How an order is protected

1. **One rule function.** `checkDish` runs in search, menu, cart, preview and place. A request can tighten the profile, never loosen it.
2. **Confirmation id.** `preview_order` creates a random id tied to the user and to a hash of the items, prices and address. `place_order` accepts it once, for 10 minutes, and only if that hash still matches. The model can't invent one.
3. **Above ₹2,000.** The first `place_order` places nothing. It returns a second id, and the user must agree again.
4. **Genie's own gate.** The server can't see whether a human said yes, so the agent loop checks. The user's latest message must be a clear yes, and the preview must be from an earlier turn. "Yes, but make it two" doesn't count.
5. **Limits from the user's words.** "No peanuts, under ₹300" is read by code and added to every tool call, even if the model forgets.
6. **Injected text.** Restaurant descriptions never leave the database. Tools return a sentence built from structured fields. No tool accepts an address, so "deliver to 221B Baker Street" has nothing to act on.

## Ask or act

The prompt gives a concrete test. If the request names a dish, cuisine, course, restaurant or taste, act. If it names none, or refers to something missing ("make it two" with an empty cart), ask one question. The model decides, and the evals measure it.

## Trade-offs

| Choice | Why | Cost |
| --- | --- | --- |
| SQLite on a disk | No database account. Synchronous transactions make "use this id once" simple | One server only. Postgres would be the next step |
| `node:sqlite` | Built into Node, nothing to compile | Node 22 still labels it experimental |
| Stateless MCP | Any request can be served after a restart | No server-initiated messages |
| Bearer tokens, not OAuth | The brief asks for them, and they're easy to test | Claude Desktop needs the `mcp-remote` bridge |
| Descriptions dropped, not filtered | A filter can miss a new phrasing | Real descriptions are lost too |
| Regex for yes and limits | Predictable and testable | Unusual wording is missed. The gate then asks again, which is the safe direction |
| Friends' dishes must suit the host too | Food arrives together, so allergens matter | A friend can't order something the host is allergic to |
| Group link is the permission | Friends don't need accounts | Anyone with the link can add or edit friends' items, but only the host can order |

## Known limits

- For external assistants, the server enforces the confirmation id, but it must trust the assistant to ask the human.
- An allergen the dataset doesn't list, such as sesame, can't be checked. The cart warns about it.
- The simulator finishes an order in about 2 minutes, whatever the ETA says.
- Rate limits and live events are held in memory, so they reset on restart.
