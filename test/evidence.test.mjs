import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeFunctionData, toFunctionSelector } from "viem";
import { evaluatePaperObservation, marketSnapshot, outcomeDigest } from "../src/market.mjs";
import { attestMarketSnapshot } from "../src/primus.mjs";
import { registryAbi } from "../src/registry.mjs";

const market = { venue: "EXAMPLE", symbol: "ETHUSD", instrumentType: "spot", timeframe: "1H" };
const plan = { market, direction: "long", entry: 100, stop: 95, target: 110, expiresAt: 240_000, costBps: 10 };
const owner = "0x1111111111111111111111111111111111111111";
const url = "https://evidence.example/snapshot";
const requestContext = '{"pulseSetupVerification":"example"}';
const context = '{"algorithmType":"proxytls","pulseSetupVerification":"example"}';
const sample = marketSnapshot.parse({
  market, from: 60_000, through: 240_000, complete: true, costBps: 10, bars: [
    { start: 60_000, end: 120_000, open: 102, high: 103, low: 100, close: 101 },
    { start: 120_000, end: 180_000, open: 102, high: 110, low: 102, close: 109 },
  ],
});
const verifiedShape = {
  recipient: owner, request: { url, method: "GET", header: "{}", body: "" },
  reponseResolve: [{ keyName: "snapshot", parseType: "", parsePath: "$.snapshot" }],
  data: JSON.stringify({ snapshot: sample }),
  attConditions: "", timestamp: 241_000, additionParams: context,
  attestors: [{ attestorAddr: owner, url: "" }], signatures: ["0x" + "ab".repeat(65)],
};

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
      assert.equal(request.url, url);
      assert.deepEqual(selectors, [{ keyName: "snapshot", parseType: "json", parsePath: "$.snapshot" }]);
      assert.equal(recipient, owner);
      return {
        setAdditionParams(value) { requestedContext = value; },
        setAttMode(mode) { assert.deepEqual(mode, { algorithmType: "proxytls" }); },
      };
    },
    async startAttestation() { return structuredClone(verifiedShape); },
    verifyAttestation() { return true; },
  };
  const result = await attestMarketSnapshot(sdk, { owner, url, context });
  assert.equal(requestedContext, requestContext);
  assert.deepEqual(result.snapshot, sample);
  assert.equal(result.proof.timestamp, 241_000n);
  async function verifyWith(overrides) {
    return attestMarketSnapshot({ ...sdk, ...overrides }, { owner, url, context });
  }
  await assert.rejects(verifyWith({ verifyAttestation: () => false }), /signature/);
  await assert.rejects(verifyWith({ startAttestation: async () => ({ ...verifiedShape, additionParams: "{}" }) }), /requested/);
  const id = "0x" + "ab".repeat(32);
  const outcome = evaluatePaperObservation(plan, result.snapshot, 60_000, 240_000, 240_000);
  const calldata = encodeFunctionData({
    abi: registryAbi, functionName: "finalizeVerification", args: [id, outcomeDigest(id, outcome), result.proof],
  });
  const expectedSelector = toFunctionSelector("finalizeVerification(bytes32,bytes32,(address,(string,string,string,string),(string,string,string)[],string,string,uint64,string,(address,string)[],bytes[]))");
  assert.equal(calldata.slice(0, 10), expectedSelector);
});
