import { isAddress } from "viem";
import { z } from "zod";
import { marketSnapshot } from "./market.mjs";

const address = z.string().refine(value => isAddress(value));
const proofSchema = z.object({
  recipient: address,
  request: z.object({ url: z.string(), method: z.literal("GET"), header: z.enum(["", "{}"]), body: z.literal("") }),
  reponseResolve: z.array(z.object({ keyName: z.string(), parseType: z.enum(["", "json"]), parsePath: z.string() })).length(1),
  data: z.string().min(1).max(95_000),
  attConditions: z.string(),
  timestamp: z.number().int().positive(),
  additionParams: z.string(),
  attestors: z.array(z.object({ attestorAddr: address, url: z.string() })).min(1),
  signatures: z.array(z.string().regex(/^0x[\da-f]{130}$/i)).min(1),
});
const selector = { keyName: "snapshot", parseType: "json", parsePath: "$.snapshot" };

export async function attestMarketSnapshot(sdk, { owner, url, context }) {
  const request = sdk.generateRequestParams({ url, method: "GET", header: {}, body: "" }, [{ ...selector }], owner);
  request.setAttMode({ algorithmType: "proxytls" });
  const { pulseSetupVerification } = JSON.parse(context);
  request.setAdditionParams(JSON.stringify({ pulseSetupVerification }));
  const proof = proofSchema.parse(await sdk.startAttestation(request, 90_000));
  if (!sdk.verifyAttestation(proof)) throw new Error("The SDK rejected the Primus attestation signature");
  const disclosed = proof.reponseResolve[0];
  if (proof.recipient.toLowerCase() !== owner.toLowerCase() || proof.request.url !== url ||
    proof.additionParams !== context || disclosed.keyName !== selector.keyName ||
    disclosed.parsePath !== selector.parsePath) {
    throw new Error("The attestation does not match the requested market evidence");
  }
  const payload = JSON.parse(proof.data);
  const snapshot = marketSnapshot.parse(typeof payload.snapshot === "string" ? JSON.parse(payload.snapshot) : payload.snapshot);
  return { snapshot, proof: { ...proof, timestamp: BigInt(proof.timestamp) } };
}
