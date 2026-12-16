# ThesisStamp for Primus review

ThesisStamp reviews a published trade idea and shows its PULSE Terminal setup rank when the plan matches an eligible strategy. The trader can register the frozen review on Base. Primus zkTLS then authenticates the public score evidence for that registration, and the receipt links to both Base transactions.

## System overview

```mermaid
flowchart LR
    Idea["Published trade idea"] --> Review["PULSE review and score"]
    Review -->|Setup hash| Wallet["Trader wallet"]
    Wallet -->|Register on Base| Registry["ThesisStamp registry"]
    Review -->|Frozen score record| API["Public HTTPS score evidence"]
    API -->|Selected scoreEvidence field| Primus["Primus Core SDK and attestor"]
    Registry -->|Receipt owner and proof context| Primus
    Primus -->|Signed score record| Publisher["ThesisStamp publisher"]
    Publisher -->|Proof and score hash| Registry
    Registry -->|Verify attestation| Verifier["Primus Base verifier"]
    Registry --> Receipt["Public receipt and transaction links"]
```

1. PULSE calculates the rank before the wallet transaction. The rank measures fit with a Terminal strategy using completed market candles. A separate calibrated comparison can use comparable historical paper outcomes where sufficient evidence exists.
2. The wallet registers the setup hash and anchors the owner and timestamp. The backend exposes the frozen score for that verification ID over HTTPS.
3. The Primus Core SDK requests an attestation of `$.scoreEvidence` for the registering wallet. The signed context binds the response to the chain, registry, endpoint, verification ID, and score hash. The proxy TLS attestor adds `algorithmType: "proxytls"` to the context.
4. The publisher checks the signed score against the frozen record and submits the finalization call. The registry checks the binding, calls the Primus Base verifier, and records the evidence and score commitments. The V1 ABI calls the score commitment `outcomeHash`.

The proof authenticates what the ThesisStamp endpoint disclosed. PULSE calculates the score offchain. Finalization calldata discloses the signed score record and its proof, including the verification ID, setup hash, score, model version, and evidence cutoff. Original source text, chart images, and raw candle data stay outside that payload. Any subsequent paper tracking is an optional application observation.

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

## Check a real Primus proof on Base

Use a pending ThesisStamp receipt with a registered setup hash and frozen score. Obtain its verification ID from the public receipt or the Base registration event. The synthetic browser demo cannot create that record.

Configure the review process with the values in `.env.example`. Use the App ID and App Secret from a Primus DApp Developer Hub project for the backend Core SDK. The check uses the registry and the public publisher address and does not require a publisher private key. [Primus backend SDK](https://docs.primuslabs.xyz/enterprise/core-sdk/overview/) · [Primus Base verifier](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/#base)

```sh
npm run proof:check -- <verification-id>
```

The command reads the score evidence and registry, requests the attestation, and simulates finalization. It broadcasts no transaction.

## Inspect a Base score proof

Open a proof link from a confirmed public receipt. Check that the finalization transaction used the expected registry and that its verification ID matches the receipt. Compare the attestation's `scoreEvidence` with the public HTTPS response for that ID. If you have the attestation and expected evidence as local JSON files, use `npm run validate-score -- <proof.json> <score-expected.json>` to check their correspondence. The local validator checks the disclosed data and its binding. The Base verifier checks the attestation onchain.

### Score evidence endpoint

The registry commits to the normalized HTTPS endpoint without a query string. The request adds `?verificationId=<id>` to `/v1/verify/score-evidence`. The response wraps the frozen record in a top-level `scoreEvidence` property. The Terminal rank uses `version`, `verificationId`, `setupHash`, `status`, `value`, `asOf`, and `modelVersion` with `pulse-terminal-rank-v1`. A calibrated score uses `pulse-verify-calibration-v1` and includes its aggregate return metrics, ranks, and sample sizes. The check validates the record and compares its canonical commitment with the signed response.

## Historical Base mainnet manifest smoke test

In an earlier infrastructure test, a test wallet registered a setup hash and the Core SDK attested a pinned public manifest. The registry accepted the proof through the official Primus Base verifier. These transactions document the manifest smoke test only. This repository includes no observed production score-proof transaction for this walkthrough.

- [Test registry deployment](https://basescan.org/tx/0x803252b87f5c032a385fe5898aac56693cb95b17438d7cbf80a82b912264a56b)
- [Wallet-signed setup registration](https://basescan.org/tx/0xbddb8f59a2ce706e0e8216d67ed7a140750c22a132ea34945eca90b733803ef9)
- [Historical Primus manifest proof and finalization](https://basescan.org/tx/0x5a21b9d57a648af81e1a9b56ae3760af32661ce50349b0cd806bb9c915c803e7)
