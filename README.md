# ThesisStamp for Primus review

ThesisStamp gives a proposed trade an auditable record. A trader commits to a setup on Base, and a later Primus zkTLS attestation authenticates the market data used to evaluate the paper trade. The receipt links the original commitment to the computed outcome.

## System overview

```mermaid
flowchart LR
    Plan["Original plan and rules"] -->|setup hash| Base["ThesisStamp registry on Base"]
    Feed["Authorized exact-market snapshot"] -->|HTTPS disclosure| Primus["Primus Core SDK and attestor"]
    Base -->|recipient, endpoint and context| Primus
    Primus -->|signed snapshot| Publisher["Paper evaluator and publisher"]
    Publisher -->|proof and outcome hash| Base
    Base -->|scope and signature checks| Verifier["Primus Base verifier"]
    Base --> Receipt["Public receipt and outcome evidence"]
```

The registry binds each proof to a specific verification, recipient, market endpoint, and outcome hash. The publisher recalculates the paper result from the signed snapshot before finalization. The receipt uses the resulting commitment and event history for public inspection.

## What to review

1. The registry records a setup fingerprint and the registering wallet before the observation window begins.
2. The Primus Core SDK attests the selected market snapshot. The request includes the originating wallet and the registry's context for this verification and outcome.
3. The paper evaluator applies the published price-touch rules to the signed evidence. The registry calls the Primus verifier, checks the source endpoint and proof context, then records the evidence and outcome hashes.

The outcome calculation runs offchain under an authorized publisher. The proof authenticates the source response used by that calculation. The full signed disclosure is visible in finalization calldata, so the endpoint must allow publication of those fields. A paper result measures the registered plan under the stated rules.

## Run locally

Requires Node.js 22 or newer.

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

Open `http://127.0.0.1:4173` for the fixture demo. It uses a synthetic setup and evidence. The tests compile the Solidity registry, exercise it against a local signed-proof fixture, and check the SDK request and paper result boundaries. The local workflow needs no credentials.

The [review checks](https://github.com/mssystem1/thesisstamp-primus/actions/workflows/review-checks.yml) run the local tests and plan calldata generation on GitHub Actions. The `vercel.json` configuration serves `public/` as a static fixture preview. [Import the fixture demo into Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmssystem1%2Fthesisstamp-primus)

## Check a real Primus proof on Base

```mermaid
sequenceDiagram
    actor Trader
    participant Registry as Base registry
    participant Worker as ThesisStamp proof check
    participant Primus as Primus Core SDK
    participant Market as Market evidence endpoint
    Trader->>Registry: Sign startVerification with setup hash
    Registry-->>Trader: Emit verificationId
    Worker->>Registry: Check pending registration and read context
    Worker->>Market: Read completed observation window
    Worker->>Primus: Request source proof bound to the context
    Primus->>Market: Attest the requested HTTPS response
    Primus-->>Worker: Return attestation
    Worker->>Worker: Compare outcome from attested snapshot
    Worker->>Registry: Simulate finalization using the public publisher address
```

Create a Primus Core SDK project, use an authorized HTTPS market-data endpoint, and configure the values from `.env.example`. Run `npm rebuild @primuslabs/zktls-core-sdk` if the runtime needs the SDK native installation step. The registry and public publisher address come from the Base mainnet setup being reviewed. The check uses the documented Primus Base verifier. [Primus backend SDK](https://docs.primuslabs.xyz/enterprise/core-sdk/overview/) · [Primus verifier addresses](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/#base)

Prepare a plan in the format of `fixtures/plan.example.json`. For a live check, choose an expiry within 600 minutes after registration and a market the endpoint supports. This reference implementation uses its own plan fingerprint. The plan command returns the setup hash and the calldata to register it.

```sh
npm run plan:hash -- fixtures/plan.example.json
```

The owner of a pending verification can register the output with `startVerification` using their Base wallet. After the plan resolves, use the `verificationId` emitted by that transaction with the original plan file.

```sh
npm run proof:check -- fixtures/plan.example.json <verification-id>
```

The command validates the pending registration, uses Primus to attest the exact snapshot, recalculates the outcome from the signed response, and simulates `finalizeVerification` using the public publisher address. It performs no transaction broadcast and requires no publisher private key.

### Evidence endpoint

The registry commits to the normalized HTTPS endpoint without a query. The worker requests it with `action=snapshot`, `venue`, `symbol`, `instrumentType`, `timeframe`, `from`, and `until`. The response shape is `{ snapshot: { market, from, through, complete: true, costBps, bars } }`. The `market` object echoes the requested identity, and each bar uses `{ start, end, open, high, low, close }` with Unix milliseconds. Cover the full requested window and applicable trading sessions with completed minute bars. Ambiguous ordering results in an unresolved paper outcome.

This repository contains the registry, Primus integration, paper evaluation, and synthetic demo for technical review. Production adapters, the Terminal scoring engine, and deployment secrets are maintained separately.
