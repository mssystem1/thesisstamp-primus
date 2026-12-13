// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Attestation, IPrimusZKTLS} from "../contracts/IPrimusZKTLS.sol";

/// @dev Test double that accepts only the preapproved evidence fields.
contract MockPrimusVerifier is IPrimusZKTLS {
    bytes32 private approvedEvidenceHash;

    function approveEvidenceHash(bytes32 evidenceHash) external {
        approvedEvidenceHash = evidenceHash;
    }

    function verifyAttestation(Attestation calldata proof) external view {
        bytes32 evidenceHash = keccak256(abi.encode(
            proof.recipient, proof.request, proof.reponseResolve, proof.data,
            proof.attConditions, proof.timestamp, proof.additionParams
        ));
        require(evidenceHash == approvedEvidenceHash, "MOCK_REJECTED");
    }
}
