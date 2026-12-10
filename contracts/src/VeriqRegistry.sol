// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

interface IERC20Like {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Veriq identity registry
/// @notice Links an EVM wallet to an ML-DSA-44 (post-quantum) public key, records proofs of
/// possession, and executes transfers that carry an ML-DSA-44 attestation of the same intent.
/// Every ML-DSA-44 signature is checked on-chain by the verifier contract. There is no owner,
/// no upgrade path and no fee.
contract VeriqRegistry {
    bytes32 public constant BINDING_TYPEHASH =
        keccak256("Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)");
    /// Signed by the CURRENT key to release a wallet: `next` is the identity replacing it, or 0 to revoke.
    bytes32 public constant UNBIND_TYPEHASH = keccak256(
        "Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)"
    );
    bytes32 public constant PROOF_TYPEHASH = keccak256(
        "Veriq.Proof(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce,uint64 issuedAt,uint64 expiresAt)"
    );
    bytes32 public constant TRANSFER_TYPEHASH = keccak256(
        "Veriq.Transfer(uint256 chainId,address registry,address wallet,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)"
    );
    /// @notice Longest time a signed proof or transfer intent may stay valid.
    uint64 public constant MAX_WINDOW = 1 days;
    /// @notice Allowed clock difference between the signer's device and the chain.
    uint64 public constant CLOCK_SKEW = 10 minutes;

    IMLDSA44Verifier public immutable verifier;

    struct Identity {
        bytes32 id; // SHA-256 commitment of the public key (see Veriq.commitment)
        uint64 registeredAt;
        uint32 slot; // position in the directory, plus one
    }

    /// A published proof of possession. Proofs and attested transfers share one nonce sequence per
    /// wallet, so `nonce` is stored: a proof's position in `proofsOf` is not its nonce.
    struct Proof {
        uint256 nonce;
        bytes32 identity;
        bytes32 digest;
        uint64 issuedAt;
        uint64 expiresAt;
        uint64 publishedAt;
    }

    mapping(address wallet => Identity) private _identities;
    mapping(address wallet => bytes) private _publicKeys;
    mapping(bytes32 identity => address) public walletOf;
    /// @notice Signed-intent counter of a wallet, shared by bindings, unbinds, proofs and transfers.
    /// It never resets, so an old signature cannot be replayed.
    mapping(address wallet => uint256) public nonces;
    /// @notice Attested transfers a wallet has made. Bindings, unbinds and proofs use the nonce too, so the
    /// nonce is not a transfer count.
    mapping(address wallet => uint256) public transferCount;
    mapping(address wallet => Proof[]) private _proofs;
    mapping(address wallet => mapping(uint256 nonce => uint256)) private _proofSlot; // index + 1, 0 = none
    address[] private _directory;

    event IdentityRegistered(address indexed wallet, bytes32 indexed identity, bytes32 previous);
    event IdentityRevoked(address indexed wallet, bytes32 indexed identity);
    event ProofPublished(address indexed wallet, bytes32 indexed identity, uint256 nonce, bytes32 digest, bytes signature);
    event TransferAttested(
        address indexed wallet, address indexed to, address indexed asset, uint256 amount, uint256 nonce, bytes32 digest, bytes signature
    );

    error InvalidSignature();
    error NotRegistered();
    error IdentityInUse();
    error AlreadyRegistered();
    error Expired();
    error BadWindow();
    error TransferFailed();

    constructor(IMLDSA44Verifier verifier_) {
        verifier = verifier_;
    }

    /* ---------- Identity ---------- */

    /// @notice Digest the ML-DSA-44 key signs to bind itself to `wallet`. It covers the wallet's current
    /// nonce, which binding consumes, so a binding signature can be used once.
    function bindingDigest(address wallet, bytes32 identity) public view returns (bytes32) {
        return keccak256(abi.encode(BINDING_TYPEHASH, block.chainid, address(this), wallet, identity, nonces[wallet]));
    }

    /// @notice Digest the wallet's CURRENT key signs to release it: `next` is the identity replacing it
    /// (rotate), or zero (revoke).
    function unbindDigest(address wallet, bytes32 identity, bytes32 next, uint256 nonce, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(UNBIND_TYPEHASH, block.chainid, address(this), wallet, identity, next, nonce, expiresAt));
    }

    /// @notice Registers the caller's first post-quantum identity. The caller's wallet signs the
    /// transaction; the ML-DSA-44 key signs the binding digest, so both keys agree to the link.
    function register(bytes calldata publicKey, bytes calldata signature) external {
        if (_identities[msg.sender].id != bytes32(0)) revert AlreadyRegistered();
        _bind(publicKey, signature, bytes32(0));
    }

    /// @notice Replaces the caller's identity. The new key signs the binding and the CURRENT key signs an
    /// Unbind naming the new identity, so the wallet key alone (for example a broken ECDSA key) cannot swap it.
    function rotate(bytes calldata publicKey, bytes calldata signature, uint64 expiresAt, bytes calldata currentSignature) external {
        bytes32 previous = _identities[msg.sender].id;
        if (previous == bytes32(0)) revert NotRegistered();
        _checkUnbind(msg.sender, previous, Veriq.commitment(publicKey), expiresAt, currentSignature);
        _bind(publicKey, signature, previous);
    }

    /// @notice Removes `wallet`'s identity from the registry and the directory. Anyone may submit it (and
    /// pay the fee): the wallet's current ML-DSA-44 key must sign an Unbind with next = 0. This lets the key
    /// holder release the key from a wallet whose ECDSA key is compromised.
    function revoke(address wallet, uint64 expiresAt, bytes calldata signature) external {
        Identity memory entry = _identities[wallet];
        if (entry.id == bytes32(0)) revert NotRegistered();
        _checkUnbind(wallet, entry.id, bytes32(0), expiresAt, signature);
        nonces[wallet]++;
        uint256 last = _directory.length - 1;
        uint256 index = entry.slot - 1;
        if (index != last) {
            address moved = _directory[last];
            _directory[index] = moved;
            _identities[moved].slot = uint32(index + 1);
        }
        _directory.pop();
        delete walletOf[entry.id];
        delete _identities[wallet];
        delete _publicKeys[wallet];
        emit IdentityRevoked(wallet, entry.id);
    }

    function _checkUnbind(address wallet, bytes32 identity, bytes32 next, uint64 expiresAt, bytes calldata signature) private view {
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        bytes32 digest = unbindDigest(wallet, identity, next, nonces[wallet], expiresAt);
        if (!Veriq.verify(verifier, _publicKeys[wallet], digest, signature)) revert InvalidSignature();
    }

    /// Binds the caller to `publicKey`, replacing `previous` (zero for a first registration).
    function _bind(bytes calldata publicKey, bytes calldata signature, bytes32 previous) private {
        bytes32 id = Veriq.commitment(publicKey);
        address holder = walletOf[id];
        if (holder != address(0) && holder != msg.sender) revert IdentityInUse();
        if (!Veriq.verify(verifier, publicKey, bindingDigest(msg.sender, id), signature)) revert InvalidSignature();
        nonces[msg.sender]++;

        Identity storage entry = _identities[msg.sender];
        if (previous != bytes32(0)) delete walletOf[previous];
        else {
            _directory.push(msg.sender);
            entry.slot = uint32(_directory.length);
        }
        entry.id = id;
        entry.registeredAt = uint64(block.timestamp);
        _publicKeys[msg.sender] = publicKey;
        walletOf[id] = msg.sender;
        emit IdentityRegistered(msg.sender, id, previous);
    }

    function identityOf(address wallet) external view returns (bytes32 identity, uint64 registeredAt, uint256 nonce, uint256 proofCount) {
        Identity memory entry = _identities[wallet];
        return (entry.id, entry.registeredAt, nonces[wallet], _proofs[wallet].length);
    }

    function publicKeyOf(address wallet) external view returns (bytes memory) {
        return _publicKeys[wallet];
    }

    function directorySize() external view returns (uint256) {
        return _directory.length;
    }

    /// @notice Registered wallets from `start`, at most `count` of them.
    function directory(uint256 start, uint256 count) external view returns (address[] memory wallets, bytes32[] memory identities) {
        uint256 size = _directory.length;
        uint256 end = start >= size ? start : (size - start < count ? size : start + count);
        wallets = new address[](end - start);
        identities = new bytes32[](end - start);
        for (uint256 i = start; i < end; i++) {
            wallets[i - start] = _directory[i];
            identities[i - start] = _identities[_directory[i]].id;
        }
    }

    /* ---------- Proofs of possession ---------- */

    function proofDigest(address wallet, bytes32 identity, uint256 nonce, uint64 issuedAt, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(PROOF_TYPEHASH, block.chainid, address(this), wallet, identity, nonce, issuedAt, expiresAt));
    }

    /// @notice Records that the holder of `wallet`'s registered ML-DSA-44 key signed a fresh challenge.
    /// Anyone may submit it (and pay the fee); the signature alone authorizes it.
    function publishProof(address wallet, uint64 issuedAt, uint64 expiresAt, bytes calldata signature) external returns (uint256 nonce) {
        Identity memory entry = _identities[wallet];
        if (entry.id == bytes32(0)) revert NotRegistered();
        _checkWindow(issuedAt, expiresAt);
        nonce = nonces[wallet]++;
        bytes32 digest = proofDigest(wallet, entry.id, nonce, issuedAt, expiresAt);
        if (!Veriq.verify(verifier, _publicKeys[wallet], digest, signature)) revert InvalidSignature();
        _proofs[wallet].push(Proof(nonce, entry.id, digest, issuedAt, expiresAt, uint64(block.timestamp)));
        _proofSlot[wallet][nonce] = _proofs[wallet].length;
        emit ProofPublished(wallet, entry.id, nonce, digest, signature);
    }

    /// @notice The proof published with `nonce`, or an empty record (publishedAt = 0) if there is none.
    function proofOf(address wallet, uint256 nonce) external view returns (Proof memory proof) {
        uint256 slot = _proofSlot[wallet][nonce];
        if (slot != 0) proof = _proofs[wallet][slot - 1];
    }

    function proofsOf(address wallet, uint256 start, uint256 count) external view returns (Proof[] memory list) {
        Proof[] storage all = _proofs[wallet];
        uint256 size = all.length;
        uint256 end = start >= size ? start : (size - start < count ? size : start + count);
        list = new Proof[](end - start);
        for (uint256 i = start; i < end; i++) list[i - start] = all[i];
    }

    /* ---------- Attested transfers ---------- */

    function transferDigest(address wallet, bytes32 identity, address asset, address to, uint256 amount, uint256 nonce, uint64 expiresAt)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(TRANSFER_TYPEHASH, block.chainid, address(this), wallet, identity, asset, to, amount, nonce, expiresAt));
    }

    /// @notice Sends the attached ETH to `to`, only if the caller's ML-DSA-44 key signed this exact transfer.
    function transfer(address to, uint64 expiresAt, bytes calldata signature) external payable {
        _attest(address(0), to, msg.value, expiresAt, signature);
        (bool ok,) = to.call{value: msg.value}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Moves `amount` of `token` from the caller to `to` (needs an allowance for this contract),
    /// only if the caller's ML-DSA-44 key signed this exact transfer.
    function transferToken(address token, address to, uint256 amount, uint64 expiresAt, bytes calldata signature) external {
        if (token.code.length == 0) revert TransferFailed();
        _attest(token, to, amount, expiresAt, signature);
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Like.transferFrom, (msg.sender, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _attest(address asset, address to, uint256 amount, uint64 expiresAt, bytes calldata signature) private {
        Identity memory entry = _identities[msg.sender];
        if (entry.id == bytes32(0)) revert NotRegistered();
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        uint256 nonce = nonces[msg.sender]++;
        transferCount[msg.sender]++;
        bytes32 digest = transferDigest(msg.sender, entry.id, asset, to, amount, nonce, expiresAt);
        if (!Veriq.verify(verifier, _publicKeys[msg.sender], digest, signature)) revert InvalidSignature();
        emit TransferAttested(msg.sender, to, asset, amount, nonce, digest, signature);
    }

    function _checkWindow(uint64 issuedAt, uint64 expiresAt) private view {
        if (block.timestamp > expiresAt) revert Expired();
        if (issuedAt > block.timestamp + CLOCK_SKEW || expiresAt <= issuedAt || expiresAt - issuedAt > MAX_WINDOW) revert BadWindow();
    }
}
