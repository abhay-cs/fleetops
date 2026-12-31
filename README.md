# FleetOps

A fleet operations platform for trucking companies. Office staff send photos of paper trip sheets and work orders, a vision
model reads them, a person approves the result, and the approved records feed fuel, repair and margin reports per truck.

**[Try the live demo](https://fleetops.byabhay.com)** (read-only, no sign-in, all data made up)

![Dashboard](docs/screenshots/dashboard.png)

## Case study: Hauler King Transport

**The client.** Hauler King Transport is a trucking company in Winnipeg, Canada. I designed and built this platform for them
as the only engineer.

**The problem.** Trip sheets and work orders were on paper, and fuel purchases came in separate supplier reports. The pieces
needed to work out what each truck costs were in different places, and someone had to type them in and match them up.

**What I built.** Staff take a photo and AI fills in the form. Anything it is unsure about is highlighted, and a person
approves it. Fuel reports are matched to trips automatically. Every approved record then counts toward that truck's costs.

### KPIs the platform tracks

| KPI | Question it answers | Where it comes from |
| --- | --- | --- |
| Margin per truck | Is this truck making money? | Loads, fuel, repairs, tolls and driver pay |
| Cost per km | What does it cost to run? | All costs and odometer readings |
| Fuel cost per mile | Is fuel eating into the margin? | Fuel card reports matched to trips |
| Fuel economy against target | Which trucks need a look? | Fuel bought, distance and GPS data |
| Empty miles | How much driving is unpaid? | The gap between one load and the next |
| Maintenance spend | Which trucks cost the most to keep? | Approved work orders and purchase orders |
| Unpaid purchase orders | What still needs paying? | Purchase orders |
| Records checked | Can the office trust these numbers? | Trip sheets compared with GPS data |

### Delivery results

| | |
| --- | --- |
| Time to launch | About 3 weeks, by one engineer |
| Model choice | 8 vision models compared on the same documents before picking one |
| Reading speed | Up to 5 documents read at the same time |
| Human check | Every AI-read record needs approval before it counts |
| Tests | 666 automated tests in this repo, plus type checks |

**About the numbers.** Hauler King's business figures are confidential, so none are shown here. Every amount in the demo and the
screenshots is made up and says nothing about their results. Their files, branding and records are not in this repo.

## How the AI part works

![Review screen: the photo beside the fields the model read](docs/screenshots/review.png)

```mermaid
flowchart LR
  A[Photo from Telegram or web] --> B[(R2 storage)]
  A --> C[Queue]
  C --> D[Vision model]
  D --> E[Checks in code]
  E --> F{Person reviews}
  F -->|approve| G[(D1 database)]
  G --> H[Reports]
  C -. crashes .-> I[Dead-letter queue]
```

- **The model only reads.** Dates, totals, currency and unit conversion are done in tested code, never by the model.
- **Every field has a confidence score.** Unclear fields are highlighted, and blanks stay blank instead of being guessed.
- **Nothing counts until a person approves it.** Reports use approved records only, and edits are logged.
- **Failures are expected.** Up to 5 documents are read in parallel, with retries, a sweeper for stuck jobs and a
  dead-letter queue.

## What else it does

- **Fuel reconciliation:** imports supplier card reports (Excel, PDF), skips purchases it already has, refuses files whose
  totals don't add up, and matches each purchase to a trip.
- **Dispatch and orders:** multi-stop loads, orders shared between trips, driver pay and empty miles.
- **Per-truck reports:** earnings, fuel, repairs, margin and fuel economy by month.
- **Currency:** USD is converted at the Bank of Canada rate for that day, then frozen.
- **GPS checks:** compares trip sheets with Samsara odometer and location data.

## Stack

TypeScript throughout. React, TanStack Router/Query/Table and Tailwind on the front end. Hono on Cloudflare Workers, D1
(SQLite) with Drizzle, R2, Queues and Cron on the back end. OpenRouter for vision models, Telegram for photo capture. Vitest
runs the API tests inside the Workers runtime against a real local D1.

## Run it

Needs Node 24. No accounts or API keys are needed for the demo.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run db:seed
npm run dev
```

Open http://localhost:5173. Reading new photos needs an `OPENROUTER_API_KEY` in `.dev.vars`; the sample in the review queue
was filled in by hand, so no model is called.

```bash
npm test
npm run typecheck
```

## The public demo

The live demo runs on its own Worker, database and storage, separate from any client system. Changes are refused before they
reach any route, and it has no API keys, queues or scheduled jobs. The setup is `env.demo` in `wrangler.jsonc`.

## Decisions worth a look

| Choice | Why |
| --- | --- |
| One Worker for the API, jobs and web app | One thing to deploy and watch, which suits a small team |
| SQL migrations are the source of truth | A test fails if the Drizzle schema drifts from them |
| Money stored as whole cents with the rate used | Reports never change when exchange rates move |
| Low-confidence reads go to a person | A wrong odometer or amount costs more than a few seconds of checking |

## Not finished

Vendor merge suggestions and the fleet-wide spend charts are not built yet.
