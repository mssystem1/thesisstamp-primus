import { readFile } from "node:fs/promises";
import { createPublicClient, encodeFunctionData, getAddress, http, isAddress, isHash, keccak256, toHex, zeroAddress } from "viem";
import { base } from "viem/chains";
import { planDigest, planSchema } from "./market.mjs";
import { attestScore, readScoreEvidence, scoreContext, scoreDigest, scoreRequestUrl, validateScoreProof } from "./primus.mjs";
import { registryAbi } from "./registry.mjs";

const publicVerifier = "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE";
class ReviewInputError extends Error {}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new ReviewInputError("Configure " + name + " in the review environment");
  return value;
}

const readJson = async path => JSON.parse(await readFile(path, "utf8"));

async function main() {
  const [mode, input, expectedPath] = process.argv.slice(2);
  if (!input || !["plan", "review", "proof", "validate-score"].includes(mode) || (mode === "validate-score" && !expectedPath)) {
    throw new ReviewInputError("Use npm run review:hash -- <review.json>, npm run proof:check -- <verification-id>, or npm run validate-score -- <proof.json> <score-expected.json>");
  }
  if (mode === "validate-score") {
    const { scoreEvidence, scoreHash } = validateScoreProof(await readJson(input), await readJson(expectedPath));
    console.log(JSON.stringify({ mode: "offline-validation", signatureVerified: false, scoreHash, scoreEvidence }, null, 2));
    return;
  }
  if (mode === "review") {
    const evidence = readScoreEvidence({ scoreEvidence: await readJson(input) });
    if (evidence.version !== 2) throw new ReviewInputError("Use the review JSON from a ThesisStamp preview or receipt");
    const setupHash = scoreDigest(evidence);
    console.log(JSON.stringify({
      chainId: base.id, setupHash, calldata: encodeFunctionData({ abi: registryAbi, functionName: "startVerification", args: [setupHash] }),
    }, null, 2));
    return;
  }
  if (mode === "plan") {
    const parsed = planSchema.safeParse(await readJson(input));
    if (!parsed.success) throw new ReviewInputError("The plan must match the example JSON and have valid entry, stop and target prices");
    const setupHash = planDigest(parsed.data);
    console.log(JSON.stringify({
      chainId: base.id, setupHash, calldata: encodeFunctionData({ abi: registryAbi, functionName: "startVerification", args: [setupHash] }),
    }, null, 2));
    return;
  }

  if (!isHash(input)) throw new ReviewInputError("Supply the VerificationStarted event ID from the registration receipt");
  const verificationId = input.toLowerCase();
  const registry = required("VERIFY_BASE_REGISTRY");
  const publisher = required("VERIFY_PUBLISHER_ADDRESS");
  if (!isAddress(registry) || !isAddress(publisher)) throw new ReviewInputError("Configure valid Base registry and publisher addresses");
  const endpoint = new URL(required("VERIFY_SCORE_EVIDENCE_URL")).href;
  const url = scoreRequestUrl(endpoint, verificationId);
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
  if (expectedEndpoint !== keccak256(toHex(endpoint))) throw new ReviewInputError("The score evidence endpoint does not match the registry");
  const [owner, , finalizedAt, setupHash] = record;
  if (owner === zeroAddress || finalizedAt !== 0n) {
    throw new ReviewInputError("The verification must be registered and pending");
  }

  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new ReviewInputError("The score evidence endpoint did not return a frozen score");
  const scoreEvidence = readScoreEvidence(await response.json());
  const scoreHash = scoreDigest(scoreEvidence);
  const matchesRegistration = scoreEvidence.version === 2 ? scoreHash === setupHash
    : scoreEvidence.verificationId === verificationId && scoreEvidence.setupHash === setupHash;
  if (!matchesRegistration) {
    throw new ReviewInputError("The frozen score does not match the onchain registration");
  }
  const expected = { owner, registry, endpoint, verificationId, setupHash, scoreHash };
  const context = await chain.readContract({
    address: registry, abi: registryAbi, functionName: "attestationContext", args: [verificationId, scoreHash],
  });
  if (context !== scoreContext(expected)) throw new ReviewInputError("The registry context does not match the V1 score binding");

  const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
  const sdk = new PrimusCoreTLS();
  try {
    await sdk.init(appId, appSecret, "wasm");
    const { proof } = await attestScore(sdk, expected);
    await chain.simulateContract({
      address: registry, abi: registryAbi, functionName: "finalizeVerification",
      args: [verificationId, scoreHash, proof], account: publisher,
    });
    console.log(JSON.stringify({ mode: "simulation", chainId: base.id, verificationId, scoreHash, scoreEvidence }, null, 2));
  } finally {
    await sdk.close().catch(() => undefined);
  }
}

main().catch(error => {
  console.error(error instanceof ReviewInputError ? error.message
    : "The check could not complete. Verify the JSON inputs or the score endpoint, SDK credentials and publisher authorization.");
  process.exitCode = 1;
});
