import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ganache from "ganache";
import solc from "solc";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbiParameters,
  parseEventLogs,
  stringToHex,
} from "viem";
import { scoreContext, scoreDigest, scoreRequestUrl } from "../src/primus.mjs";

const registryPath = "contracts/PulseSetupVerificationRegistryV1.sol";
const mockPath = "test/MockPrimusVerifier.sol";
const hash = (value) => keccak256(stringToHex(value));

async function compile() {
  const sources = Object.fromEntries(await Promise.all(
    ["contracts/IPrimusZKTLS.sol", registryPath, mockPath].map(async (path) => [
      path,
      { content: await readFile(new URL(`../${path}`, import.meta.url), "utf8") },
    ]),
  ));
  const result = JSON.parse(solc.compile(JSON.stringify({
    language: "Solidity",
    sources,
    settings: {
      viaIR: true,
      evmVersion: "shanghai",
      optimizer: { enabled: true, runs: 500 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  })));
  const errors = (result.errors ?? []).filter(({ severity }) => severity === "error");
  assert.deepEqual(errors.map(({ formattedMessage }) => formattedMessage), []);
  return result.contracts;
}

test("registry accepts authorized, source-scoped attestations and finalizes once", async (t) => {
  const contracts = await compile();
  const chain = {
    id: 8453,
    name: "Ganache",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [] } },
  };
  const dbPath = await mkdtemp(fileURLToPath(new URL("../node_modules/.registry-test-", import.meta.url)));
  const provider = ganache.provider({
    chain: { chainId: chain.id, hardfork: "shanghai" },
    database: { dbPath },
    logging: { quiet: true },
  });
  t.after(async () => {
    await provider.disconnect();
    await rm(dbPath, { recursive: true, force: true });
  });
  const transport = custom(provider);
  const publicClient = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport });
  const [owner, publisher] = await wallet.getAddresses();

  async function deploy(path, name, args = []) {
    const { abi, evm } = contracts[path][name];
    const txHash = await wallet.deployContract({
      account: owner, abi, bytecode: `0x${evm.bytecode.object}`, args, gas: 5_000_000n,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    assert.equal(receipt.status, "success");
    return { address: receipt.contractAddress, abi };
  }

  async function write(contract, functionName, args, account = owner) {
    const { request } = await publicClient.simulateContract({ ...contract, account, functionName, args });
    const txHash = await wallet.writeContract({ ...request, gas: 1_000_000n });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    assert.equal(receipt.status, "success");
    return receipt.logs;
  }

  const endpoint = "https://evidence.example/score-evidence";
  const mock = await deploy(mockPath, "MockPrimusVerifier");
  const registry = await deploy(registryPath, "PulseSetupVerificationRegistryV1", [owner, mock.address, endpoint]);
  const read = (functionName, args) => publicClient.readContract({ ...registry, functionName, args });
  const events = (eventName, logs) => parseEventLogs({ abi: registry.abi, eventName, logs });
  const setupHash = hash("fixture BTC setup");
  const verificationId = keccak256(encodeAbiParameters(
    parseAbiParameters("uint256, address, address, bytes32"),
    [BigInt(chain.id), registry.address, owner, setupHash],
  ));

  const start = await write(registry, "startVerification", [setupHash]);
  assert.deepEqual(events("VerificationStarted", start)[0].args, { verificationId, owner, setupHash });
  const [storedOwner, startedAt, pendingFinalizedAt] = await read("verifications", [verificationId]);
  assert.equal(storedOwner, owner);
  assert.equal(pendingFinalizedAt, 0n);
  const duplicate = await write(registry, "startVerification", [setupHash]);
  assert.deepEqual(events("VerificationStarted", duplicate), []);
  assert.equal((await read("verifications", [verificationId]))[1], startedAt);

  const scoreEvidence = {
    version: 1, verificationId, setupHash, status: "scored", value: 72,
    asOf: "2026-01-01T00:00:00.000Z", modelVersion: "pulse-terminal-rank-v1",
  };
  const outcomeHash = scoreDigest(scoreEvidence);
  const additionParams = await read("attestationContext", [verificationId, outcomeHash]);
  const expectedBinding = keccak256(encodeAbiParameters(
    parseAbiParameters("bytes32, uint256, address, bytes32, bytes32, bytes32"),
    [hash("PULSE_SETUP_VERIFICATION_V1"), BigInt(chain.id), registry.address, verificationId, outcomeHash, hash(endpoint)],
  ));
  assert.equal(additionParams, JSON.stringify({ algorithmType: "proxytls", pulseSetupVerification: expectedBinding }));
  assert.equal(additionParams, scoreContext({ registry: registry.address, endpoint, verificationId, scoreHash: outcomeHash }));

  const proof = {
    recipient: owner,
    request: { url: scoreRequestUrl(endpoint, verificationId), header: "{}", method: "GET", body: "" },
    reponseResolve: [{ keyName: "scoreEvidence", parseType: "json", parsePath: "$.scoreEvidence" }],
    data: JSON.stringify({ scoreEvidence }),
    attConditions: "",
    timestamp: startedAt * 1000n,
    additionParams,
    attestors: [],
    signatures: [],
  };
  const evidenceHash = keccak256(encodeAbiParameters(
    parseAbiParameters(
      "address, (string url, string header, string method, string body), " +
      "(string keyName, string parseType, string parsePath)[], string, string, uint64, string",
    ),
    [proof.recipient, proof.request, proof.reponseResolve, proof.data, proof.attConditions, proof.timestamp, proof.additionParams],
  ));
  await write(mock, "approveEvidenceHash", [evidenceHash]);

  async function rejectsFinalize(errorName, value, outcome = outcomeHash, id = verificationId) {
    const data = encodeFunctionData({
      abi: registry.abi, functionName: "finalizeVerification", args: [id, outcome, value],
    });
    await assert.rejects(
      () => provider.request({
        method: "eth_call", params: [{ from: publisher, to: registry.address, data }, "latest"],
      }),
      (error) => {
        const decoded = decodeErrorResult({ abi: registry.abi, data: error.data });
        assert.equal(decoded.errorName === "Error" ? decoded.args[0] : decoded.errorName, errorName);
        return true;
      },
    );
  }
  await rejectsFinalize("Unauthorized", proof);
  await write(registry, "setPublisher", [publisher, true]);
  await rejectsFinalize("MOCK_REJECTED", { ...proof, data: JSON.stringify({ scoreEvidence: { ...scoreEvidence, value: 73 } }) });
  await rejectsFinalize("InvalidEvidence", proof, hash("different outcome"));
  await rejectsFinalize("NotPending", proof, outcomeHash, hash("unknown verification"));
  await rejectsFinalize("InvalidEvidence", { ...proof, recipient: publisher });
  await rejectsFinalize("InvalidEvidence", {
    ...proof, request: { ...proof.request, url: scoreRequestUrl(endpoint + "/other", verificationId) },
  });
  assert.equal((await read("verifications", [verificationId]))[2], 0n);

  const finalize = await write(registry, "finalizeVerification", [verificationId, outcomeHash, proof], publisher);
  assert.deepEqual(events("VerificationFinalized", finalize)[0].args, { verificationId, outcomeHash, evidenceHash });
  const stored = await read("verifications", [verificationId]);
  assert.ok(stored[2] >= startedAt);
  assert.deepEqual(stored.slice(3), [setupHash, evidenceHash, outcomeHash]);
  await rejectsFinalize("NotPending", proof);
});
