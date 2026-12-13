import { parseAbi } from "viem";

export const registryAbi = parseAbi([
  "struct AttNetworkRequest { string url; string header; string method; string body; }",
  "struct AttNetworkResponseResolve { string keyName; string parseType; string parsePath; }",
  "struct Attestor { address attestorAddr; string url; }",
  "struct Attestation { address recipient; AttNetworkRequest request; AttNetworkResponseResolve[] reponseResolve; string data; string attConditions; uint64 timestamp; string additionParams; Attestor[] attestors; bytes[] signatures; }",
  "function startVerification(bytes32 setupHash) returns (bytes32 verificationId)",
  "function verifications(bytes32 verificationId) view returns (address owner, uint64 startedAt, uint64 finalizedAt, bytes32 setupHash, bytes32 evidenceHash, bytes32 outcomeHash)",
  "function attestationContext(bytes32 verificationId, bytes32 outcomeHash) view returns (string)",
  "function sourceEndpointHash() view returns (bytes32)",
  "function primusVerifier() view returns (address)",
  "function finalizeVerification(bytes32 verificationId, bytes32 outcomeHash, Attestation proof)",
  "event VerificationStarted(bytes32 indexed verificationId, address indexed owner, bytes32 indexed setupHash)",
  "event VerificationFinalized(bytes32 indexed verificationId, bytes32 indexed outcomeHash, bytes32 evidenceHash)",
]);
