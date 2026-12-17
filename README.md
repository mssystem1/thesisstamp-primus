# ThesisStamp for Primus review

ThesisStamp reviews a published TradingView Idea and returns a 0–100 PULSE setup score. The trader inspects the review JSON and registers its hash through their Base wallet. Primus zkTLS authenticates the frozen review, including its source URL, review text, and score. The public receipt shows the proof and links to both Base transactions.

## System overview

```mermaid
flowchart LR
    Idea["Published trade idea"] --> Review["PULSE review and score"]
    Review -->|Review JSON hash| Wallet["Trader wallet"]
    Wallet -->|Register on Base| Registry["ThesisStamp registry"]
    Review -->|Frozen review JSON| API["Public HTTPS score evidence"]
    API -->|Selected scoreEvidence field| Primus["Primus Core SDK and attestor"]
    Registry -->|Receipt owner and proof context| Primus
    Primus -->|Signed review| Publisher["ThesisStamp publisher"]
    Publisher -->|Proof and review hash| Registry
    Registry -->|Verify attestation| Verifier["Primus Base verifier"]
    Registry --> Receipt["Public receipt and transaction links"]
```

1. PULSE calculates the score before the wallet transaction. The review page shows the current step and elapsed time, then displays the score, source description, and registration controls together. Missing controls lower the score. Where exact-market history supports a PULSE Terminal match, that match contributes strategy-fit points.
2. The user inspects the exact review JSON and their wallet pays Base gas to register its Keccak-256 hash. The backend exposes the frozen review for that ID over HTTPS.
3. The Primus Core SDK requests an attestation of `$.scoreEvidence` for the registering wallet. The signed context binds the response to the chain, registry, endpoint, verification ID, and score hash. The proxy TLS attestor adds `algorithmType: "proxytls"` to the context.
4. The publisher checks the signed review against the frozen record and pays Base gas for finalization. The registry checks the binding, calls the official Primus Base verifier, and records the evidence and review commitments. The V1 ABI calls the latter `outcomeHash`.

The proof authenticates what the ThesisStamp HTTPS endpoint disclosed. PULSE calculates the score offchain. New review evidence contains the TradingView URL, PULSE's review text, the score and factor points, the model version, and the cutoff. Original source passages, chart images, and candles stay in the application data path. The public receipt automatically checks the signature and commitment on Base and offers a **Download proof JSON** link. [Primus Core SDK example](https://docs.primuslabs.xyz/enterprise/core-sdk/simpleexample/) · [Official Base verifier](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/#base)

## Confirmed Base mainnet example

The production review gave a published BTCUSD Idea 15/100. The test wallet registered the review JSON hash. The publisher later submitted the signed review through the active Base registry. The mined payload matches the original review, and the official Primus Base verifier accepted it in a read-only check. [Public receipt](https://www.ai-pulse.tech/thesisstamp/0x37494e862d48cdfa19fa989b2721b69400cedbcefcf49a2211f3c0c651ea9d2c) · [Active registry](https://basescan.org/address/0x5f764a5c0d26a1e5160b07af74bfd4409a845425) · [Registration](https://basescan.org/tx/0x226fed54a44e8ebcaa474f50b08f4888a4ed2c836e2b75ca5289ac619187cf3b) · [Published proof](https://basescan.org/tx/0x292d76abc6e1e45904173af7db5c2d6328dae4973ec6f53d061ea51050f7819b)

## Review in a browser

The `public/` page is a static walkthrough with a synthetic score, Base registration, and proof status. It needs no credentials, wallet connection, or command line. [Import the fixture demo into Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmssystem1%2Fthesisstamp-primus)

For local development, use Node.js 22 or newer.

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

Open `http://127.0.0.1:4173` for the demo. The repo's test suite exercises the proof and registry locally. [Review checks](https://github.com/mssystem1/thesisstamp-primus/actions/workflows/review-checks.yml)

Validate a synthetic proof against its expected score evidence locally without a wallet or Primus credentials.

```sh
npm run validate-score -- fixtures/score-proof.example.json fixtures/score-expected.example.json
```

Recompute the wallet commitment from a version 2 review JSON.

```sh
npm run review:hash -- fixtures/review.example.json
```

## Check a real Primus proof on Base

Use a pending ThesisStamp receipt with a registered review hash. Obtain its verification ID from the public receipt or the Base registration event. The browser walkthrough uses fictional values.

Configure the review process with the values in `.env.example`. Use the App ID and App Secret from a Primus DApp Developer Hub project for the backend Core SDK. The check uses the registry and the public publisher address and does not require a publisher private key. [Primus backend SDK](https://docs.primuslabs.xyz/enterprise/core-sdk/overview/) · [Primus Base verifier](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/#base)

```sh
npm run proof:check -- <verification-id>
```

The command reads the score evidence and registry, requests the attestation, and simulates finalization. It broadcasts no transaction.

## Inspect a Base score proof

Open a proof link from a confirmed public receipt. Check that the finalization transaction used the expected registry and that its verification ID matches the receipt. Compare the attestation's `scoreEvidence` with the public HTTPS response for that ID. If you have the attestation and expected evidence as local JSON files, use `npm run validate-score -- <proof.json> <score-expected.json>` to check their correspondence. The local validator checks the disclosed data and its binding. The Base verifier checks the attestation onchain.

### Score evidence endpoint

The registry commits to the normalized HTTPS endpoint without a query string. The request adds `?verificationId=<id>` to `/v1/verify/score-evidence`. The response wraps the frozen record in a top-level `scoreEvidence` property. Version 2 contains `version`, `ideaUrl`, `reviewText`, `score`, `factors`, `modelVersion`, and `asOf` in that canonical order. The validator checks every field and matches its compact JSON hash to the wallet's registration. The Core SDK can return the JSON response as a string beneath the selected key, so the validator checks both envelope levels against the same strict schema. Earlier version 1 score fixtures remain reproducible through the offline validator.

## Historical Base mainnet manifest smoke test

In an earlier infrastructure test, a test wallet registered a setup hash and the Core SDK attested a pinned public manifest. The registry accepted it through the official Primus Base verifier. These transactions document the historical manifest exercise.

- [Test registry deployment](https://basescan.org/tx/0x803252b87f5c032a385fe5898aac56693cb95b17438d7cbf80a82b912264a56b)
- [Wallet-signed setup registration](https://basescan.org/tx/0xbddb8f59a2ce706e0e8216d67ed7a140750c22a132ea34945eca90b733803ef9)
- [Historical Primus manifest proof and finalization](https://basescan.org/tx/0x5a21b9d57a648af81e1a9b56ae3760af32661ce50349b0cd806bb9c915c803e7)
