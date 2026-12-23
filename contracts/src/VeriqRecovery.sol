// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

interface IERC20Recovery {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title Veriq 2-of-3 recovery vault
/// @notice Custody that moves only with two of three ML-DSA-44 (post-quantum) keys, for example your device,
/// a paper backup and someone you trust. A vault names three identities (the SHA-256 commitments of their
/// public keys, as in the Veriq registry). Anyone can open a vault and deposit ETH or ERC-20 tokens into it.
/// Moving anything out, or replacing one of the three keys, needs ML-DSA-44 signatures from two different keys
/// of the vault over the exact action, its nonce and its expiry; the Veriq ML-DSA-44 verifier checks both on-chain.
/// One key alone, or any wallet key, moves nothing: the account that submits only pays the fee and cannot
/// change any field. There is no owner, admin or upgrade path.
contract VeriqRecovery {
    bytes32 public constant WITHDRAW_TYPEHASH = keccak256(
        "Veriq.RecoveryWithdraw(uint256 chainId,address recovery,bytes32 vault,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)"
    );
    bytes32 public constant KEY_TYPEHASH = keccak256(
        "Veriq.RecoveryKey(uint256 chainId,address recovery,bytes32 vault,uint8 index,bytes32 identity,uint256 nonce,uint64 expiresAt)"
    );
    /// @notice The longest a signed action stays valid: time for the second key holder to sign.
    uint64 public constant MAX_WINDOW = 7 days;
    address public constant ETH = address(0);

    IMLDSA44Verifier public immutable verifier;

    /// @notice The three identities of each vault; all zero for a vault that was never opened.
    mapping(bytes32 vault => bytes32[3]) private _keys;
    mapping(bytes32 vault => mapping(address asset => uint256)) public balanceOf;
    /// @notice Counts the actions taken; every signature names the nonce it was made for.
    mapping(bytes32 vault => uint256) public nonceOf;
    /// @notice Total held per asset across all vaults (lets anyone check solvency).
    mapping(address asset => uint256) public totalHeld;
    uint256 public vaultCount;

    uint256 private _locked = 1;

    event Opened(bytes32 indexed vault, bytes32 key0, bytes32 key1, bytes32 key2, address indexed by);
    event Deposited(bytes32 indexed vault, address indexed asset, address indexed from, uint256 amount);
    event Withdrawn(bytes32 indexed vault, address indexed asset, address indexed to, uint256 amount, uint256 nonce, bytes32 digest, uint8 signer0, uint8 signer1);
    event KeyReplaced(bytes32 indexed vault, uint8 indexed index, bytes32 previous, bytes32 identity, uint256 nonce, bytes32 digest, uint8 signer0, uint8 signer1);

    error BadKeys();
    error AlreadyOpen();
    error UnknownVault();
    error BadSigners();
    error WrongKey();
    error InvalidSignature();
    error Expired();
    error BadWindow();
    error InsufficientBalance();
    error TransferFailed();
    error ZeroAmount();
    error BadRecipient();
    error Reentrancy();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @notice Two of the vault's keys: their positions (0, 1 or 2; different), public keys and signatures.
    struct Approval {
        uint8 index0;
        bytes publicKey0;
        bytes signature0;
        uint8 index1;
        bytes publicKey1;
        bytes signature1;
    }

    constructor(IMLDSA44Verifier verifier_) {
        verifier = verifier_;
    }

    /* ---------- Opening and reading ---------- */

    /// @notice The vault id for three identities, in any order.
    function vaultId(bytes32 a, bytes32 b, bytes32 c) public pure returns (bytes32) {
        (a, b, c) = _sorted(a, b, c);
        return keccak256(abi.encode(a, b, c));
    }

    /// @notice Opens a vault for three different, non-zero identities. Anyone can open one: only two of the
    /// three keys can ever move what it holds. The same three identities give the same vault, once.
    function open(bytes32 a, bytes32 b, bytes32 c) external returns (bytes32 vault) {
        if (a == 0 || b == 0 || c == 0 || a == b || a == c || b == c) revert BadKeys();
        (a, b, c) = _sorted(a, b, c);
        vault = keccak256(abi.encode(a, b, c));
        if (_keys[vault][0] != 0) revert AlreadyOpen();
        _keys[vault] = [a, b, c];
        vaultCount += 1;
        emit Opened(vault, a, b, c, msg.sender);
    }

    /// @notice The vault's three identities (all zero if it was never opened).
    function keysOf(bytes32 vault) external view returns (bytes32[3] memory) {
        return _keys[vault];
    }

    /* ---------- Deposits ---------- */

    /// @notice Adds the attached ETH to `vault`.
    function deposit(bytes32 vault) external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (_keys[vault][0] == 0) revert UnknownVault();
        balanceOf[vault][ETH] += msg.value;
        totalHeld[ETH] += msg.value;
        emit Deposited(vault, ETH, msg.sender, msg.value);
    }

    /// @notice Pulls `amount` of `token` from the caller (needs an allowance) into `vault`. The credited amount
    /// is what actually arrived, so fee-on-transfer tokens are counted correctly.
    function depositToken(bytes32 vault, address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (_keys[vault][0] == 0) revert UnknownVault();
        if (token.code.length == 0) revert TransferFailed();
        uint256 before = IERC20Recovery(token).balanceOf(address(this));
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Recovery.transferFrom, (msg.sender, address(this), amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        uint256 received = IERC20Recovery(token).balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        balanceOf[vault][token] += received;
        totalHeld[token] += received;
        emit Deposited(vault, token, msg.sender, received);
    }

    /* ---------- Actions signed by two keys ---------- */

    function withdrawDigest(bytes32 vault, address asset, address to, uint256 amount, uint256 nonce, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(WITHDRAW_TYPEHASH, block.chainid, address(this), vault, asset, to, amount, nonce, expiresAt));
    }

    function keyDigest(bytes32 vault, uint8 index, bytes32 identity, uint256 nonce, uint64 expiresAt) public view returns (bytes32) {
        return keccak256(abi.encode(KEY_TYPEHASH, block.chainid, address(this), vault, index, identity, nonce, expiresAt));
    }

    /// @notice Sends `amount` of `asset` (address(0) for ETH) from `vault` to `to`, signed by two of its keys
    /// over withdrawDigest(vault, asset, to, amount, nonceOf[vault], expiresAt). The recipient cannot be the zero
    /// address, this contract or the token itself, where the funds would be stranded.
    function withdraw(bytes32 vault, address asset, address to, uint256 amount, uint64 expiresAt, Approval calldata approval) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0) || to == address(this) || to == asset) revert BadRecipient();
        _window(expiresAt);
        uint256 balance = balanceOf[vault][asset];
        if (balance < amount) revert InsufficientBalance();
        uint256 nonce = nonceOf[vault];
        bytes32 digest = withdrawDigest(vault, asset, to, amount, nonce, expiresAt);
        _approve(vault, digest, approval);

        nonceOf[vault] = nonce + 1;
        balanceOf[vault][asset] = balance - amount;
        totalHeld[asset] -= amount;
        emit Withdrawn(vault, asset, to, amount, nonce, digest, approval.index0, approval.index1);

        if (asset == ETH) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            if (asset.code.length == 0) revert TransferFailed();
            uint256 before = IERC20Recovery(asset).balanceOf(address(this));
            (bool ok, bytes memory data) = asset.call(abi.encodeCall(IERC20Recovery.transfer, (to, amount)));
            if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
            // A token that takes more than `amount` from this contract (a sender-side fee) is charged to this
            // vault, not to the other vaults holding the same token.
            uint256 left = IERC20Recovery(asset).balanceOf(address(this));
            if (before > left && before - left > amount) {
                uint256 extra = before - left - amount;
                if (balanceOf[vault][asset] < extra) revert InsufficientBalance();
                balanceOf[vault][asset] -= extra;
                totalHeld[asset] -= extra;
            }
        }
    }

    /// @notice Replaces the key at `index` with `identity` (for a lost or exposed key), signed by two of the
    /// vault's current keys over keyDigest(vault, index, identity, nonceOf[vault], expiresAt). The three keys stay
    /// different and non-zero. The vault keeps its id and everything it holds.
    function replaceKey(bytes32 vault, uint8 index, bytes32 identity, uint64 expiresAt, Approval calldata approval) external {
        if (index > 2) revert BadKeys();
        _window(expiresAt);
        bytes32[3] storage keys = _keys[vault];
        if (identity == 0 || identity == keys[0] || identity == keys[1] || identity == keys[2]) revert BadKeys();
        uint256 nonce = nonceOf[vault];
        bytes32 digest = keyDigest(vault, index, identity, nonce, expiresAt);
        _approve(vault, digest, approval);

        nonceOf[vault] = nonce + 1;
        bytes32 previous = keys[index];
        keys[index] = identity;
        emit KeyReplaced(vault, index, previous, identity, nonce, digest, approval.index0, approval.index1);
    }

    /* ---------- Internals ---------- */

    function _window(uint64 expiresAt) private view {
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
    }

    /// @dev Two different keys of the vault, each with a valid ML-DSA-44 signature of `digest`.
    function _approve(bytes32 vault, bytes32 digest, Approval calldata a) private view {
        bytes32[3] storage keys = _keys[vault];
        if (keys[0] == 0) revert UnknownVault();
        if (a.index0 > 2 || a.index1 > 2 || a.index0 == a.index1) revert BadSigners();
        if (Veriq.commitment(a.publicKey0) != keys[a.index0] || Veriq.commitment(a.publicKey1) != keys[a.index1]) revert WrongKey();
        if (!Veriq.verify(verifier, a.publicKey0, digest, a.signature0) || !Veriq.verify(verifier, a.publicKey1, digest, a.signature1)) {
            revert InvalidSignature();
        }
    }

    function _sorted(bytes32 a, bytes32 b, bytes32 c) private pure returns (bytes32, bytes32, bytes32) {
        if (a > b) (a, b) = (b, a);
        if (b > c) (b, c) = (c, b);
        if (a > b) (a, b) = (b, a);
        return (a, b, c);
    }
}
