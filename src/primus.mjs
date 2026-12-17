import { encodeAbiParameters, isAddress, keccak256, toHex } from "viem";
import { z } from "zod";

const abiHash = z.string().regex(/^0x[0-9a-f]{64}$/);
const receiptHash = abiHash.refine(value => value !== "0x" + "0".repeat(64));
const address = z.string().refine(value => isAddress(value));
const percentile = z.number().int().min(0).max(100);
const count = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const identity = {
  version: z.literal(1),
  verificationId: receiptHash,
  setupHash: receiptHash,
  status: z.literal("scored"),
  value: percentile,
  asOf: z.string().datetime({ precision: 3 }),
};
const legacyScore = z.discriminatedUnion("modelVersion", [
  z.object({ ...identity, modelVersion: z.literal("pulse-terminal-rank-v1") }).strict(),
  z.object({
    ...identity,
    modelVersion: z.literal("pulse-verify-calibration-v1"),
    expectedNetR: z.number().finite(),
    lossRate: z.number().min(0).max(1),
    worstDecileNetR: z.number().finite(),
    sampleSize: count,
    referenceSize: count,
    returnRank: percentile,
    downsideRank: percentile,
  }).strict(),
]);
const points = max => z.number().int().min(0).max(max);
const reviewScore = z.object({
  version: z.literal(2),
  ideaUrl: z.string().max(2_048).regex(/^https:\/\/(?:[a-z]+\.)?tradingview\.com\/chart\/[A-Za-z0-9._!%$+:-]{1,100}\/[A-Za-z0-9]{8}-[^/?#]+\/$/),
  reviewText: z.string().min(1).max(1_200),
  score: percentile,
  factors: z.object({ market: points(5), direction: points(10), entry: points(15), stop: points(25), payoff: points(20), terminal: points(25) }).strict(),
  modelVersion: z.literal("pulse-setup-v1"),
  asOf: z.string().datetime({ precision: 3 }),
}).strict().refine(({ score, factors }) => score === Object.values(factors).reduce((sum, value) => sum + value, 0));
const scoreSchema = z.union([reviewScore, legacyScore]);
const scoreBody = z.object({ scoreEvidence: scoreSchema }).strict();
const envelope = z.object({ scoreEvidence: z.union([z.string(), scoreSchema]) }).strict();
const stringDisclosure = z.union([scoreSchema, scoreBody.transform(body => body.scoreEvidence)]);
const selector = { keyName: "scoreEvidence", parseType: "json", parsePath: "$.scoreEvidence" };
const proofSchema = z.object({
  recipient: address,
  request: z.object({ url: z.string(), method: z.literal("GET"), header: z.enum(["", "{}"]), body: z.literal("") }).strict(),
  reponseResolve: z.array(z.object({
    keyName: z.literal(selector.keyName), parseType: z.enum(["", "json"]), parsePath: z.literal(selector.parsePath),
  }).strict()).length(1),
  data: z.string().min(1).max(6_000),
  attConditions: z.string(),
  timestamp: z.number().int().positive().safe(),
  additionParams: z.string(),
  attestors: z.array(z.object({ attestorAddr: address, url: z.string() }).strict()).min(1),
  signatures: z.array(z.string().regex(/^0x[\da-f]{130}$/i)).min(1),
}).strict();
const expectedSchema = z.object({
  owner: address,
  registry: address,
  endpoint: z.string(),
  verificationId: receiptHash,
  setupHash: receiptHash,
  scoreHash: receiptHash,
}).strict();
const contextTypes = ["bytes32", "uint256", "address", "bytes32", "bytes32", "bytes32"].map(type => ({ type }));
const domain = keccak256(toHex("PULSE_SETUP_VERIFICATION_V1"));

export function readScoreEvidence(value) {
  const { scoreEvidence } = envelope.parse(value);
  // Proxy TLS can return the whole JSON response body for an object selector.
  return typeof scoreEvidence === "string" ? stringDisclosure.parse(JSON.parse(scoreEvidence)) : scoreEvidence;
}

export function scoreDigest(scoreEvidence) {
  return keccak256(toHex(JSON.stringify(scoreSchema.parse(scoreEvidence))));
}

export function scoreRequestUrl(endpoint, verificationId) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href !== endpoint) {
    throw new Error("The score evidence endpoint must be a canonical HTTPS URL without credentials, query or fragment");
  }
  url.searchParams.set("verificationId", verificationId);
  return url.href;
}

export function scoreContext({ registry, endpoint, verificationId, scoreHash }) {
  const binding = keccak256(encodeAbiParameters(contextTypes, [
    domain, 8453n, registry, verificationId, scoreHash, keccak256(toHex(endpoint)),
  ]));
  return JSON.stringify({ algorithmType: "proxytls", pulseSetupVerification: binding });
}

export function validateScoreProof(input, expectation) {
  const expected = expectedSchema.parse(expectation);
  const proof = proofSchema.parse(input);
  const scoreEvidence = readScoreEvidence(JSON.parse(proof.data));
  const scoreHash = scoreDigest(scoreEvidence);
  const matchesRegistration = scoreEvidence.version === 2 ? scoreHash === expected.setupHash
    : scoreEvidence.verificationId === expected.verificationId && scoreEvidence.setupHash === expected.setupHash;
  if (proof.recipient.toLowerCase() !== expected.owner.toLowerCase() ||
    proof.request.url !== scoreRequestUrl(expected.endpoint, expected.verificationId) ||
    proof.additionParams !== scoreContext(expected) || !matchesRegistration || scoreHash !== expected.scoreHash) {
    throw new Error("The score proof does not match the expected recipient, request, registry binding or score commitment");
  }
  return { proof: { ...proof, timestamp: BigInt(proof.timestamp) }, scoreEvidence, scoreHash };
}

export async function attestScore(sdk, expected) {
  const url = scoreRequestUrl(expected.endpoint, expected.verificationId);
  const request = sdk.generateRequestParams({ url, method: "GET", header: {}, body: "" }, [{ ...selector }], expected.owner);
  request.setAttMode({ algorithmType: "proxytls" });
  const { pulseSetupVerification } = JSON.parse(scoreContext(expected));
  request.setAdditionParams(JSON.stringify({ pulseSetupVerification }));
  const input = await sdk.startAttestation(request, 90_000);
  const validated = validateScoreProof(input, expected);
  if (!sdk.verifyAttestation(input)) throw new Error("The SDK rejected the Primus attestation signature");
  return validated;
}
