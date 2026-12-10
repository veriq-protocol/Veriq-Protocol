// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice FIPS 204 ML-DSA-44 signature verification (pure mode, empty context).
interface IMLDSA44Verifier {
    /// @return true when `signature` (2,420 bytes) is a valid ML-DSA-44 signature of `message`
    /// under `publicKey` (1,312 bytes). Returns false for a key or signature of the wrong length or with
    /// malformed contents. A call whose ABI encoding itself is broken (an offset or length pointing outside
    /// the calldata) reverts in Solidity's decoder; `Veriq.verify` always encodes correctly.
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature) external view returns (bool);
}

/// @notice Shared constants and helpers of the Veriq protocol.
library Veriq {
    uint256 internal constant PUBLIC_KEY_BYTES = 1312;
    uint256 internal constant SIGNATURE_BYTES = 2420;

    /// @dev An identity is SHA-256 over this UTF-8 prefix followed by the raw ML-DSA-44 public key.
    /// Off-chain it is written as the prefix followed by the 64-character lowercase hex digest.
    bytes internal constant PREFIX = "veriq:v1:ml-dsa-44:";

    function commitment(bytes calldata publicKey) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(PREFIX, publicKey));
    }

    /// @dev Calls the verifier with the 32-byte digest as the signed message. A verifier that is
    /// missing, reverts or returns malformed data counts as a failed verification.
    function verify(IMLDSA44Verifier verifier, bytes memory publicKey, bytes32 digest, bytes calldata signature) internal view returns (bool ok) {
        if (publicKey.length != PUBLIC_KEY_BYTES || signature.length != SIGNATURE_BYTES) return false;
        (bool success, bytes memory data) =
            address(verifier).staticcall(abi.encodeCall(IMLDSA44Verifier.verify, (publicKey, abi.encodePacked(digest), signature)));
        if (!success || data.length != 32) return false;
        ok = abi.decode(data, (uint256)) == 1; // any word other than 1 is a failed verification, not a revert
    }
}
