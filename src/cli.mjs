import { readFile } from "node:fs/promises";
import { createPublicClient, encodeFunctionData, getAddress, http, isAddress, isHash, keccak256, toHex, zeroAddress } from "viem";
import { base } from "viem/chains";
import {
  evaluatePaperObservation, marketUrl, observationWindow, outcomeDigest, planDigest, planSchema, readSnapshot,
} from "./market.mjs";
import { attestMarketSnapshot } from "./primus.mjs";
import { registryAbi } from "./registry.mjs";

const publicVerifier = "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE";
class ReviewInputError extends Error {}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new ReviewInputError("Configure " + name + " in the review environment");
  return value;
}

function marketEndpoint() {
  const url = new URL(required("VERIFY_MARKET_ENDPOINT"));
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new ReviewInputError("The market endpoint must be an HTTPS URL without embedded credentials, query or fragment");
  }
  return url.href;
}

async function main() {
  const [mode, path, verificationId] = process.argv.slice(2);
  if (!path || !["plan", "proof"].includes(mode)) {
    throw new ReviewInputError("Use npm run plan:hash -- <plan.json> or npm run proof:check -- <plan.json> <verification-id>");
  }
  const parsed = planSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!parsed.success) throw new ReviewInputError("The plan must match the example JSON and have valid entry, stop and target prices");
  const plan = parsed.data;
  const setupHash = planDigest(plan);
  if (mode === "plan") {
    console.log(JSON.stringify({
      chainId: base.id, setupHash, calldata: encodeFunctionData({ abi: registryAbi, functionName: "startVerification", args: [setupHash] }),
    }, null, 2));
    return;
  }

  if (!isHash(verificationId ?? "")) throw new ReviewInputError("Supply the VerificationStarted event ID from the registration receipt");
  const registry = required("VERIFY_BASE_REGISTRY");
  const publisher = required("VERIFY_PUBLISHER_ADDRESS");
  if (!isAddress(registry) || !isAddress(publisher)) throw new ReviewInputError("Configure valid Base registry and publisher addresses");
  const endpoint = marketEndpoint();
  const appId = required("VERIFY_PRIMUS_APP_ID");
  const appSecret = required("VERIFY_PRIMUS_APP_SECRET");
  const chain = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || "https://mainnet.base.org") });
  if (await chain.getChainId() !== base.id) throw new ReviewInputError("The RPC must point to Base mainnet");
  const [verifier, expectedEndpoint, record] = await Promise.all([
    chain.readContract({ address: registry, abi: registryAbi, functionName: "primusVerifier" }),
    chain.readContract({ address: registry, abi: registryAbi, functionName: "sourceEndpointHash" }),
    chain.readContract({ address: registry, abi: registryAbi, functionName: "verifications", args: [verificationId] }),
  ]);
  if (getAddress(verifier) !== getAddress(publicVerifier)) throw new ReviewInputError("The registry must use the documented Primus Base verifier");
  if (expectedEndpoint !== keccak256(toHex(endpoint))) throw new ReviewInputError("The market endpoint does not match the registry");
  const [owner, startedAt, finalizedAt, registeredHash] = record;
  if (owner === zeroAddress || finalizedAt !== 0n || registeredHash !== setupHash) {
    throw new ReviewInputError("The verification must be pending and committed to this review plan hash");
  }

  const now = Date.now();
  const lockedAt = Number(startedAt) * 1_000;
  if (plan.expiresAt <= lockedAt || plan.expiresAt - lockedAt > 600 * 60_000) {
    throw new ReviewInputError("The committed tracking window must end within 600 minutes of registration");
  }
  const { from, until } = observationWindow(lockedAt, plan.expiresAt, now);
  if (until <= from) throw new ReviewInputError("Wait for a complete observation interval after registration");
  const url = marketUrl(endpoint, plan.market, from, until);
  const outcome = evaluatePaperObservation(plan, await readSnapshot(url), from, until, now);
  if (!("observedAt" in outcome)) throw new ReviewInputError("The paper outcome is still pending");
  const outcomeHash = outcomeDigest(verificationId, outcome);
  const context = await chain.readContract({
    address: registry, abi: registryAbi, functionName: "attestationContext", args: [verificationId, outcomeHash],
  });

  console.log("Requesting Primus attestation for the completed paper observation");
  const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
  const sdk = new PrimusCoreTLS();
  await sdk.init(appId, appSecret);
  const { snapshot, proof } = await attestMarketSnapshot(sdk, { owner, url, context });
  const signedOutcome = evaluatePaperObservation(plan, snapshot, from, until, now);
  if (!("observedAt" in signedOutcome) || outcomeDigest(verificationId, signedOutcome) !== outcomeHash) {
    throw new ReviewInputError("The attested observation produced a different outcome");
  }
  await chain.simulateContract({
    address: registry, abi: registryAbi, functionName: "finalizeVerification",
    args: [verificationId, outcomeHash, proof], account: publisher,
  });
  console.log(JSON.stringify({ mode: "simulation", chainId: base.id, verificationId, outcomeHash, outcome: signedOutcome }, null, 2));
}

main().catch(error => {
  console.error(error instanceof ReviewInputError ? error.message
    : "The check could not complete. Verify the plan file, provider response, SDK credentials and publisher authorization.");
  process.exitCode = 1;
});
