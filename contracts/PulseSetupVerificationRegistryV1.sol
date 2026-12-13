// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Attestation, AttNetworkRequest, IPrimusZKTLS} from "./IPrimusZKTLS.sol";

contract PulseSetupVerificationRegistryV1 {
    bytes32 private constant CONTEXT_DOMAIN = keccak256("PULSE_SETUP_VERIFICATION_V1");
    bytes16 private constant HEX = "0123456789abcdef";

    struct Verification {
        address owner;
        uint64 startedAt;
        uint64 finalizedAt;
        bytes32 setupHash;
        bytes32 evidenceHash;
        bytes32 outcomeHash;
    }

    address public immutable admin;
    IPrimusZKTLS public immutable primusVerifier;
    bytes32 public immutable sourceEndpointHash;
    mapping(address => bool) public approvedPublishers;
    mapping(bytes32 => Verification) public verifications;

    event VerificationStarted(bytes32 indexed verificationId, address indexed owner, bytes32 indexed setupHash);
    event VerificationFinalized(bytes32 indexed verificationId, bytes32 indexed outcomeHash, bytes32 evidenceHash);
    event PublisherSet(address indexed publisher, bool approved);

    error InvalidConfiguration();
    error InvalidSetup();
    error Unauthorized();
    error NotPending();
    error InvalidEvidence();

    constructor(address admin_, address primusVerifier_, string memory sourceEndpoint_) {
        bytes memory endpoint = bytes(sourceEndpoint_);
        if (
            admin_ == address(0) || primusVerifier_.code.length == 0 ||
            endpoint.length <= 8 || bytes8(endpoint) != "https://"
        ) revert InvalidConfiguration();
        for (uint256 i = 8; i < endpoint.length; ++i) {
            if (!_isUrlByte(endpoint[i]) || endpoint[i] == "?") revert InvalidConfiguration();
        }
        admin = admin_;
        primusVerifier = IPrimusZKTLS(primusVerifier_);
        sourceEndpointHash = keccak256(endpoint);
    }

    function setPublisher(address publisher, bool approved) external {
        if (msg.sender != admin) revert Unauthorized();
        if (publisher == address(0)) revert InvalidConfiguration();
        approvedPublishers[publisher] = approved;
        emit PublisherSet(publisher, approved);
    }

    function startVerification(bytes32 setupHash) external returns (bytes32 verificationId) {
        if (setupHash == bytes32(0)) revert InvalidSetup();
        verificationId = keccak256(abi.encode(block.chainid, address(this), msg.sender, setupHash));
        Verification storage verification = verifications[verificationId];
        if (verification.owner != address(0)) return verificationId;

        verification.owner = msg.sender;
        verification.startedAt = uint64(block.timestamp);
        verification.setupHash = setupHash;
        emit VerificationStarted(verificationId, msg.sender, setupHash);
    }

    /// @notice The exact signed context returned by the Primus proxy TLS attestor.
    function attestationContext(bytes32 verificationId, bytes32 outcomeHash) public view returns (string memory) {
        bytes32 binding = keccak256(abi.encode(
            CONTEXT_DOMAIN, block.chainid, address(this), verificationId, outcomeHash, sourceEndpointHash
        ));
        bytes memory hexBinding = new bytes(64);
        for (uint256 i; i < 32; ++i) {
            uint8 value = uint8(binding[i]);
            hexBinding[2 * i] = HEX[value >> 4];
            hexBinding[2 * i + 1] = HEX[value & 0x0f];
        }
        return string.concat('{"algorithmType":"proxytls","pulseSetupVerification":"0x', string(hexBinding), '"}');
    }

    /// @notice Authenticate the source evidence linked to an outcome computed by the publisher.
    function finalizeVerification(bytes32 verificationId, bytes32 outcomeHash, Attestation calldata proof) external {
        if (msg.sender != admin && !approvedPublishers[msg.sender]) revert Unauthorized();
        Verification storage verification = verifications[verificationId];
        if (verification.owner == address(0) || verification.finalizedAt != 0) revert NotPending();

        // Primus deployments may expose proof timestamps in seconds or milliseconds.
        uint64 proofTime = proof.timestamp >= 1e12 ? proof.timestamp / 1000 : proof.timestamp;
        if (
            outcomeHash == bytes32(0) || proof.recipient != verification.owner ||
            proofTime < verification.startedAt || proofTime > block.timestamp ||
            bytes(proof.data).length == 0 || proof.reponseResolve.length == 0 ||
            keccak256(bytes(proof.additionParams)) != keccak256(bytes(attestationContext(verificationId, outcomeHash))) ||
            !_isApprovedRequest(proof.request)
        ) revert InvalidEvidence();

        primusVerifier.verifyAttestation(proof);

        // Commit to the signed fields independently of signatures and unsigned attestor metadata.
        bytes32 evidenceHash = keccak256(abi.encode(
            proof.recipient, proof.request, proof.reponseResolve, proof.data,
            proof.attConditions, proof.timestamp, proof.additionParams
        ));
        verification.finalizedAt = uint64(block.timestamp);
        verification.evidenceHash = evidenceHash;
        verification.outcomeHash = outcomeHash;
        emit VerificationFinalized(verificationId, outcomeHash, evidenceHash);
    }

    function _isApprovedRequest(AttNetworkRequest calldata request) private view returns (bool) {
        bytes32 headerHash = keccak256(bytes(request.header));
        if (
            keccak256(bytes(request.method)) != keccak256("GET") ||
            bytes(request.body).length != 0 ||
            (headerHash != keccak256("") && headerHash != keccak256("{}"))
        ) return false;

        bytes calldata url = bytes(request.url);
        uint256 endpointLength = url.length;
        for (uint256 i; i < url.length; ++i) {
            bytes1 character = url[i];
            if (!_isUrlByte(character)) return false;
            if (character == "?" && endpointLength == url.length) endpointLength = i;
        }
        return keccak256(url[:endpointLength]) == sourceEndpointHash;
    }

    function _isUrlByte(bytes1 character) private pure returns (bool) {
        return character > 0x20 && character < 0x7f &&
            character != "#" && character != '"' && character != "\\" &&
            character != "{" && character != "}";
    }

}
