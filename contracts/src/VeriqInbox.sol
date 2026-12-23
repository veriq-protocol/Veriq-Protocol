// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

/// @title Veriq inbox: post-quantum encrypted messages between ML-DSA-44 identities
/// @notice An identity publishes an ML-KEM-768 (FIPS 203) encapsulation key, signed with its ML-DSA-44 key and
/// checked on-chain by the Veriq ML-DSA-44 verifier. Anyone can then send it a message: an ML-KEM-768 ciphertext
/// and an AES-256-GCM payload, both made in the sender's browser. The contract stores no message: it checks
/// their sizes and the recipient's key version and emits them in an event. Only ciphertext reaches the chain;
/// who wrote to whom, and when, is public. There is no owner, admin or upgrade path.
contract VeriqInbox {
    bytes32 public constant KEY_TYPEHASH = keccak256(
        "Veriq.InboxKey(uint256 chainId,address inbox,bytes32 identity,bytes32 kemKey,uint256 version,uint64 expiresAt)"
    );
    /// @notice What a sender may sign inside a message (checked by the recipient's browser, not here): its
    /// identity, the recipient and the keccak256 of the text. messageDigest() pins the encoding.
    bytes32 public constant MESSAGE_TYPEHASH =
        keccak256("Veriq.InboxMessage(uint256 chainId,address inbox,bytes32 identity,bytes32 to,bytes32 text)");
    /// @notice Sizes fixed by ML-KEM-768 (FIPS 203).
    uint256 public constant KEM_KEY_BYTES = 1184;
    uint256 public constant KEM_CIPHERTEXT_BYTES = 1088;
    /// @notice The largest AES-256-GCM payload (12-byte nonce, ciphertext and 16-byte tag).
    uint256 public constant MAX_PAYLOAD = 8192;
    /// @notice The longest a signed key publication stays valid.
    uint64 public constant MAX_WINDOW = 1 days;

    IMLDSA44Verifier public immutable verifier;

    /// @notice Each identity's current ML-KEM-768 key (empty when it has none, or took it down).
    mapping(bytes32 identity => bytes) private _kemKey;
    /// @notice How many times the identity has published or taken down its key; messages name the version.
    mapping(bytes32 identity => uint256) public versionOf;
    uint256 public messageCount;

    event KeyPublished(bytes32 indexed identity, uint256 indexed version, bytes32 kemKeyHash, bytes kemKey, bytes32 digest);
    event Message(bytes32 indexed to, address indexed from, uint256 indexed id, uint256 version, bytes kemCiphertext, bytes payload);

    error BadKey();
    error WrongKey();
    error InvalidSignature();
    error Expired();
    error BadWindow();
    error NoKey();
    error StaleVersion();
    error BadCiphertext();
    error BadPayload();

    constructor(IMLDSA44Verifier verifier_) {
        verifier = verifier_;
    }

    function keyDigest(bytes32 identity, bytes32 kemKeyHash, uint256 version, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(KEY_TYPEHASH, block.chainid, address(this), identity, kemKeyHash, version, expiresAt));
    }

    function messageDigest(bytes32 identity, bytes32 to, bytes32 textHash) external view returns (bytes32) {
        return keccak256(abi.encode(MESSAGE_TYPEHASH, block.chainid, address(this), identity, to, textHash));
    }

    /// @notice Publishes `kemKey` as the inbox key of the identity whose ML-DSA-44 public key is `publicKey`, or
    /// takes the inbox key down when `kemKey` is empty. The signature covers keyDigest(identity, keccak256(kemKey),
    /// versionOf[identity] + 1, expiresAt); the account that submits only pays the fee.
    function publishKey(bytes calldata kemKey, uint64 expiresAt, bytes calldata publicKey, bytes calldata signature) external returns (uint256 version) {
        if (kemKey.length != 0 && kemKey.length != KEM_KEY_BYTES) revert BadKey();
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        bytes32 identity = Veriq.commitment(publicKey);
        version = versionOf[identity] + 1;
        bytes32 kemKeyHash = keccak256(kemKey);
        bytes32 digest = keyDigest(identity, kemKeyHash, version, expiresAt);
        if (!Veriq.verify(verifier, publicKey, digest, signature)) revert InvalidSignature();
        versionOf[identity] = version;
        _kemKey[identity] = kemKey;
        emit KeyPublished(identity, version, kemKeyHash, kemKey, digest);
    }

    /// @notice The identity's inbox key and its version (an empty key: no inbox, or taken down).
    function kemKeyOf(bytes32 identity) external view returns (bytes memory kemKey, uint256 version) {
        return (_kemKey[identity], versionOf[identity]);
    }

    /// @notice Sends a message to `to`, encrypted to its inbox key of `version`, which must be its current key.
    function send(bytes32 to, uint256 version, bytes calldata kemCiphertext, bytes calldata payload) external returns (uint256 id) {
        if (_kemKey[to].length == 0) revert NoKey();
        if (version != versionOf[to]) revert StaleVersion();
        if (kemCiphertext.length != KEM_CIPHERTEXT_BYTES) revert BadCiphertext();
        if (payload.length < 28 || payload.length > MAX_PAYLOAD) revert BadPayload();
        id = messageCount;
        messageCount = id + 1;
        emit Message(to, msg.sender, id, version, kemCiphertext, payload);
    }
}
