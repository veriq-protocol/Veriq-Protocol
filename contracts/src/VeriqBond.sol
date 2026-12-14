// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

interface IBondToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IBondRegistry {
    function identityOf(address wallet) external view returns (bytes32 identity, uint64 registeredAt, uint256 nonce, uint256 proofCount);
}

/// @title Veriq bond
/// @notice Locks one token, fixed at deployment, under a Veriq identity until a time chosen when the
/// bond is made. Anyone can read how much an identity has bonded and until when: a public, on-chain
/// signal that the holder of the identity put those tokens out of their own reach for that long.
/// A bond earns nothing and nothing can be taken from it.
///
/// Only a wallet registered in the Veriq registry can make a bond, and only for the identity it is
/// registered with. Each bond keeps its own amount and unlock time; a new bond never changes an earlier
/// one, and no bond can be shortened or ended early. Once a bond has unlocked, it is released only with
/// an ML-DSA-44 signature from the identity's key over the bond, the recipient and an expiry, verified
/// on-chain; the account that submits the release only pays the fee and cannot change what was signed.
/// There is no owner, admin or upgrade path, and no way to move a bond other than its own release.
contract VeriqBond {
    bytes32 public constant RELEASE_TYPEHASH =
        keccak256("Veriq.Release(uint256 chainId,address bond,bytes32 identity,uint256 id,address to,uint64 expiresAt)");
    /// Shortest and longest lock a bond can have, counted from the block it is made in.
    uint64 public constant MIN_LOCK = 1 days;
    uint64 public constant MAX_LOCK = 730 days;
    /// A signed release names an expiry at most this far after the block that includes it. This bounds when
    /// it can be submitted relative to its expiry, not when it was signed: a release signed early stays
    /// usable until its expiry once the bond has unlocked, and cannot be withdrawn.
    uint64 public constant MAX_WINDOW = 1 days;
    /// Smallest bond: one whole token at 18 decimals (the token this contract is deployed for has 18). It keeps an
    /// identity's bond list from being padded with dust bonds.
    uint256 public constant MIN_AMOUNT = 1e18;

    IMLDSA44Verifier public immutable verifier;
    IBondRegistry public immutable registry;
    IBondToken public immutable token;

    struct Bond {
        bytes32 identity;
        address funder;
        uint64 unlockAt;
        bool released;
        uint256 amount;
    }

    Bond[] private _bonds;
    mapping(bytes32 identity => uint256[]) private _ids;
    /// @notice Tokens of `identity`'s bonds that are not released yet, locked or unlocked.
    mapping(bytes32 identity => uint256) public bondedOf;
    /// @notice Tokens of all bonds that are not released yet (lets anyone check solvency).
    uint256 public totalBonded;

    uint256 private _locked = 1;

    event Bonded(bytes32 indexed identity, uint256 indexed id, address indexed funder, uint256 amount, uint64 unlockAt);
    event Released(bytes32 indexed identity, uint256 indexed id, address indexed to, uint256 amount, bytes32 digest);

    error NotRegistered();
    error TooSmall();
    error BadUnlock();
    error UnknownBond();
    error AlreadyReleased();
    error StillLocked();
    error BadRecipient();
    error Expired();
    error BadWindow();
    error WrongKey();
    error InvalidSignature();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(IMLDSA44Verifier verifier_, IBondRegistry registry_, IBondToken token_) {
        verifier = verifier_;
        registry = registry_;
        token = token_;
    }

    /// @notice Pulls `amount` of the token from the caller (needs an allowance) into a new bond for the
    /// identity the caller's wallet is registered with, locked until `unlockAt` (a unix time between
    /// MIN_LOCK and MAX_LOCK from now). The bond holds what actually arrived, at least MIN_AMOUNT.
    /// @return id The new bond's number.
    function bond(uint256 amount, uint64 unlockAt) external nonReentrant returns (uint256 id) {
        if (amount < MIN_AMOUNT) revert TooSmall();
        if (unlockAt < block.timestamp + MIN_LOCK || unlockAt > block.timestamp + MAX_LOCK) revert BadUnlock();
        (bytes32 identity,,,) = registry.identityOf(msg.sender);
        if (identity == bytes32(0)) revert NotRegistered();
        address t = address(token);
        if (t.code.length == 0) revert TransferFailed();
        uint256 before = token.balanceOf(address(this));
        (bool ok, bytes memory data) = t.call(abi.encodeCall(IBondToken.transferFrom, (msg.sender, address(this), amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        uint256 received = token.balanceOf(address(this)) - before;
        if (received < MIN_AMOUNT) revert TooSmall();

        id = _bonds.length;
        _bonds.push(Bond({identity: identity, funder: msg.sender, unlockAt: unlockAt, released: false, amount: received}));
        _ids[identity].push(id);
        bondedOf[identity] += received;
        totalBonded += received;
        emit Bonded(identity, id, msg.sender, received, unlockAt);
    }

    function releaseDigest(bytes32 identity, uint256 id, address to, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(RELEASE_TYPEHASH, block.chainid, address(this), identity, id, to, expiresAt));
    }

    /// @notice Sends an unlocked bond's tokens to `to`, which cannot be this contract or the token itself.
    /// @param publicKey The ML-DSA-44 public key whose commitment is the bond's identity.
    /// @param signature ML-DSA-44 signature of releaseDigest(identity, id, to, expiresAt).
    function release(uint256 id, address to, uint64 expiresAt, bytes calldata publicKey, bytes calldata signature) external nonReentrant {
        if (id >= _bonds.length) revert UnknownBond();
        Bond storage b = _bonds[id];
        if (b.released) revert AlreadyReleased();
        if (block.timestamp < b.unlockAt) revert StillLocked();
        if (to == address(0) || to == address(this) || to == address(token)) revert BadRecipient();
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        bytes32 identity = b.identity;
        if (Veriq.commitment(publicKey) != identity) revert WrongKey();
        bytes32 digest = releaseDigest(identity, id, to, expiresAt);
        if (!Veriq.verify(verifier, publicKey, digest, signature)) revert InvalidSignature();

        uint256 amount = b.amount;
        b.released = true;
        bondedOf[identity] -= amount;
        totalBonded -= amount;
        emit Released(identity, id, to, amount, digest);

        address t = address(token);
        uint256 before = token.balanceOf(address(this));
        (bool ok, bytes memory data) = t.call(abi.encodeCall(IBondToken.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        // A token that takes more than `amount` from this contract would take it from other bonds.
        uint256 left = token.balanceOf(address(this));
        if (before > left && before - left > amount) revert TransferFailed();
    }

    /// @notice How many bonds exist, released or not. Bond numbers run from 0 to bondCount() - 1.
    function bondCount() external view returns (uint256) {
        return _bonds.length;
    }

    function bondAt(uint256 id) external view returns (Bond memory) {
        if (id >= _bonds.length) revert UnknownBond();
        return _bonds[id];
    }

    /// @notice How many bonds `identity` has, released or not.
    function bondCountOf(bytes32 identity) external view returns (uint256) {
        return _ids[identity].length;
    }

    /// @notice Up to `count` of `identity`'s bonds, oldest first, starting at its `start`-th bond.
    function bondsOf(bytes32 identity, uint256 start, uint256 count) external view returns (uint256[] memory ids, Bond[] memory bonds) {
        uint256[] storage all = _ids[identity];
        uint256 end = start >= all.length ? start : all.length - start < count ? all.length : start + count;
        uint256 n = end - start;
        ids = new uint256[](n);
        bonds = new Bond[](n);
        for (uint256 i; i < n; i++) {
            ids[i] = all[start + i];
            bonds[i] = _bonds[ids[i]];
        }
    }
}
