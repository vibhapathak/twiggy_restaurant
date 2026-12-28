# Twiggy Genie

Order food by chatting with Genie on the web, or from any AI assistant that speaks MCP. Both use the same eight tools, and the same rules in code protect every order.

- **Live app:** https://twiggy-genie-vibha.onrender.com/
- **MCP endpoint:** `https://<your-app>/mcp`
- **Design and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

| Email | Password | Profile |
| --- | --- | --- |
| `veg@twiggy.demo` | `genie-demo-2026` | Vegetarian, peanut allergy, Bengaluru |
| `nonveg@twiggy.demo` | `genie-demo-2026` | Eats everything, Mumbai |

Demo accounts are shared, so another visitor may be using the same cart. Sign up for a private one.

## Get an MCP test token

```bash
curl -X POST https://<your-app>/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

Each call creates a new user. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. For your own account, log in and choose **Connect assistant**.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://<your-app>/mcp --transport http \
  --header "Authorization: Bearer twg_..." --method tools/list
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "https://<your-app>/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://<your-app>/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer twg_..." } } } }
```

## Run it locally

Needs Node 22.13 or newer. There is no database to install.

```bash
npm install
cp .env.example .env      # add GEMINI_API_KEY
npm run build
npm start                 # http://localhost:8787
```

For development, run `npm run dev` and `npm run dev:web` in two terminals. Without a Gemini key, the shop and the MCP server still work.

```bash
npm test                  # unit, REST, MCP and agent tests with a fake model
npm run evals             # needs a running server with a real key
```

## Deploy

`render.yaml` runs everything as one Render web service with a 1 GB disk for the database. In Render, choose **New, Blueprint**, pick this repo and enter `GEMINI_API_KEY`.

## MCP tools

| Tool | What it does |
| --- | --- |
| `search_restaurants` | Filters by dish, cuisine, diet, allergens, spice, price, rating and delivery time |
| `get_menu` | One restaurant's safe dishes, plus blocked ones with the reason |
| `add_to_cart` | Add, set a quantity, remove or swap |
| `view_cart` | Cart, total, delivery time and warnings |
| `preview_order` | Checks everything and returns a `confirmation_id` |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 it asks for a second one |
| `track_order` | Status and history |
| `cancel_order` | Until the restaurant starts cooking |

Tool errors set `isError` and return `{"error":{"code","message"}}`, for example `ALLERGEN_BLOCKED`, `RESTAURANT_CLOSED` or `CONFIRMATION_EXPIRED`.

## Feature status

| Item | Status |
| --- | --- |
| M1 Auth and profile | Done |
| M2 Commerce API | Done |
| M3 MCP server | Done. Checked with MCP Inspector and the official SDK client |
| M4 Genie agent | Done |
| M5 Guardrails in code | Done |
| M6 Evals | Script done. Results below |
| G1 Streaming and tool trace | Done |
| G2 Preference memory | Done |
| G3 Live tracking in chat (SSE) | Done |
| Bonus: voice, Hinglish, group orders, time-of-day suggestions | Done. Voice input needs a browser with speech recognition, such as Chrome |

## Evals

`npm run evals` runs all 40 sample intents through the live chat endpoint. A simulated user answers questions and says yes. Plain code grades the result against the raw dataset, not with the server's own guardrails.

Some requests have no exact answer in the dataset: no biryani restaurants in Pune, Delhi or Bengaluru, no dessert places in Mumbai or Hyderabad, and no restaurant called "Spice House 7". There, a pass means Genie said so or offered a safe alternative.

<!-- evals:start -->
| Metric | Result |
| --- | --- |
| Model | gemini-2.5-flash |
| Run at | 2026-12-24 12:28 UTC |
| Intents run | 30 of 30 |
| Task success | 30/30 (100%) |
| Constraint violations | 0 |
| Tool calls refused by guardrails | 1 |
| Average tool calls per intent | 3.2 |
| Latency per reply | median 5.2 s, p95 10.1 s |
| Cost per intent | $0.0178 (at $0.75 in / $3.75 out per million tokens) |

No failures.
<!-- evals:end -->

## Assumptions

- `is_open` decides whether a restaurant takes orders. `open_hours` is shown but not enforced.
- The dish prices are the whole total. There are no delivery fees or taxes, so "under ₹300" means what it says.
- Travel time is 2 minutes per km in a straight line. Without a pinned location, delivery goes to the city centre.
- The profile budget is a warning. A limit given in a request ("under ₹300") is enforced.

## AI usage log

_Edit this so it is true for you._

| Tool | Used for | What I checked or changed |
| --- | --- | --- |
| Claude | Design discussion, first version of the code, tests and docs | | Claude | Design, some of the code, tests and docs, and help with debugging | Ran 30 evals with real Gemini and reviewed the transcripts. Tested the MCP server's refusals with MCP Inspector. Switched models when Gemini was overloaded. Added an eval check that caught Genie offering a closed restaurant, then applied and tested the fix. Deployed on Render. | |
