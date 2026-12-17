import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { encodeFunctionData, keccak256, toFunctionSelector, toHex } from "viem";
import { evaluatePaperObservation, marketSnapshot } from "../src/market.mjs";
import { attestScore, scoreContext, scoreDigest, validateScoreProof } from "../src/primus.mjs";
import { registryAbi } from "../src/registry.mjs";

const market = { venue: "EXAMPLE", symbol: "ETHUSD", instrumentType: "spot", timeframe: "1H" };
const plan = { market, direction: "long", entry: 100, stop: 95, target: 110, expiresAt: 240_000, costBps: 10 };
const sample = marketSnapshot.parse({
  market, from: 60_000, through: 240_000, complete: true, costBps: 10, bars: [
    { start: 60_000, end: 120_000, open: 102, high: 103, low: 100, close: 101 },
    { start: 120_000, end: 180_000, open: 102, high: 110, low: 102, close: 109 },
  ],
});
const readFixture = async name => JSON.parse(await readFile(new URL("../fixtures/" + name, import.meta.url), "utf8"));
const expected = await readFixture("score-expected.example.json");
const syntheticProof = await readFixture("score-proof.example.json");
const { scoreEvidence } = JSON.parse(syntheticProof.data);

test("the paper evaluator retains model costs and rejects a changed market", () => {
  const actual = evaluatePaperObservation(plan, sample, 60_000, 240_000, 240_000);
  assert.deepEqual(actual, { status: "target_hit", netR: 1.958, observedAt: 180_000 });
  assert.throws(() => evaluatePaperObservation(plan, { ...sample, market: { ...market, venue: "OTHER" } },
    60_000, 240_000, 240_000), /instrument/);
  const ambiguous = { ...sample, bars: [sample.bars[0], { ...sample.bars[1], low: 95 }] };
  assert.equal(evaluatePaperObservation(plan, ambiguous, 60_000, 240_000, 240_000).status, "unresolved");
});

test("the SDK request binds the recipient, context and exact disclosure", async () => {
  let requestedContext;
  const sdk = {
    generateRequestParams(request, selectors, recipient) {
      assert.equal(request.url, syntheticProof.request.url);
      assert.deepEqual(selectors, [{ keyName: "scoreEvidence", parseType: "json", parsePath: "$.scoreEvidence" }]);
      assert.equal(recipient, expected.owner);
      return {
        setAdditionParams(value) { requestedContext = value; },
        setAttMode(mode) { assert.deepEqual(mode, { algorithmType: "proxytls" }); },
      };
    },
    async startAttestation() { return structuredClone(syntheticProof); },
    verifyAttestation() { return true; },
  };
  const result = await attestScore(sdk, expected);
  const { pulseSetupVerification } = JSON.parse(syntheticProof.additionParams);
  assert.equal(requestedContext, JSON.stringify({ pulseSetupVerification }));
  assert.deepEqual(result.scoreEvidence, scoreEvidence);
  assert.equal(result.proof.timestamp, BigInt(syntheticProof.timestamp));
  await assert.rejects(attestScore({ ...sdk, verifyAttestation: () => false }, expected), /signature/);
  const calldata = encodeFunctionData({
    abi: registryAbi, functionName: "finalizeVerification", args: [expected.verificationId, result.scoreHash, result.proof],
  });
  const expectedSelector = toFunctionSelector("finalizeVerification(bytes32,bytes32,(address,(string,string,string,string),(string,string,string)[],string,string,uint64,string,(address,string)[],bytes[]))");
  assert.equal(calldata.slice(0, 10), expectedSelector);
});

test("offline validation normalizes score key order and SDK string disclosures", () => {
  const reordered = Object.fromEntries(Object.entries(scoreEvidence).reverse());
  assert.equal(validateScoreProof({
    ...syntheticProof, data: JSON.stringify({ scoreEvidence: JSON.stringify(reordered) }),
  }, expected).scoreHash, expected.scoreHash);
  const calibrated = {
    ...scoreEvidence, modelVersion: "pulse-verify-calibration-v1",
    expectedNetR: 0.25, lossRate: 0.35, worstDecileNetR: -1, sampleSize: 100, referenceSize: 200,
    returnRank: 76, downsideRank: 69,
  };
  assert.equal(scoreDigest(calibrated), keccak256(toHex(JSON.stringify(calibrated))));
});

test("offline validation accepts one strict response body inside the SDK string disclosure", () => {
  const data = JSON.stringify({ scoreEvidence: JSON.stringify({ scoreEvidence }, null, 2) + "\n" });
  assert.equal(validateScoreProof({ ...syntheticProof, data }, expected).scoreHash, expected.scoreHash);

  for (const body of [
    { scoreEvidence, bars: [100] },
    { scoreEvidence: { ...scoreEvidence, bars: [100] } },
    { scoreEvidence: { scoreEvidence } },
    { scoreEvidence: JSON.stringify(scoreEvidence) },
  ]) {
    const data = JSON.stringify({ scoreEvidence: JSON.stringify(body) });
    assert.throws(() => validateScoreProof({ ...syntheticProof, data }, expected));
  }
});

test("a version 2 proof commits to the complete review shown before registration", async () => {
  const scoreEvidence = JSON.parse(await readFile(new URL("../fixtures/review.example.json", import.meta.url), "utf8"));
  const setupHash = scoreDigest(scoreEvidence);
  const registration = { ...expected, setupHash, scoreHash: setupHash };
  const proof = {
    ...syntheticProof, additionParams: scoreContext(registration),
    data: JSON.stringify({ scoreEvidence: JSON.stringify({ scoreEvidence }) }),
  };
  assert.deepEqual(validateScoreProof(proof, registration).scoreEvidence, scoreEvidence);
  assert.throws(() => validateScoreProof(proof, { ...registration, setupHash: expected.setupHash }));
  assert.throws(() => validateScoreProof({
    ...proof, data: JSON.stringify({ scoreEvidence: { ...scoreEvidence, reviewText: "Changed after wallet approval" } }),
  }, registration));
});

test("offline validation rejects raw data, changed scores and mismatched receipt bindings", () => {
  for (const payload of [
    { scoreEvidence, bars: [100] },
    { scoreEvidence: { ...scoreEvidence, analysis: "raw input" } },
    { scoreEvidence: { ...scoreEvidence, value: 73 } },
  ]) {
    assert.throws(() => validateScoreProof({ ...syntheticProof, data: JSON.stringify(payload) }, expected));
  }
  for (const mutation of [
    { recipient: expected.registry },
    { additionParams: "{}" },
    { request: { ...syntheticProof.request, url: syntheticProof.request.url + "&extra=1" } },
    { reponseResolve: [{ keyName: "snapshot", parseType: "", parsePath: "$.snapshot" }] },
  ]) {
    assert.throws(() => validateScoreProof({ ...syntheticProof, ...mutation }, expected));
  }
});
