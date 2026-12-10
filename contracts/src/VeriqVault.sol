// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title Veriq vault
/// @notice Custody that only an ML-DSA-44 (post-quantum) key can move. A vault is named by the
/// SHA-256 commitment of its public key (the same identity used by the Veriq registry). Anyone can
/// deposit ETH or ERC-20 tokens into a vault. A withdrawal needs an ML-DSA-44 signature over the
/// exact asset, recipient, amount, nonce and expiry, verified on-chain; the account that submits it
/// only pays the fee and cannot change any of those fields. There is no owner, admin or upgrade path.
contract VeriqVault {
    bytes32 public constant WITHDRAW_TYPEHASH = keccak256(
        "Veriq.Withdraw(uint256 chainId,address vault,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)"
    );
    uint64 public constant MAX_WINDOW = 1 days;
    address public constant ETH = address(0);

    IMLDSA44Verifier public immutable verifier;

    mapping(bytes32 identity => mapping(address asset => uint256)) public balanceOf;
    mapping(bytes32 identity => uint256) public nonceOf;
    /// @notice Total held per asset across all vaults (lets anyone audit solvency).
    mapping(address asset => uint256) public totalHeld;

    uint256 private _locked = 1;

    event Deposited(bytes32 indexed identity, address indexed asset, address indexed from, uint256 amount);
    event Withdrawn(bytes32 indexed identity, address indexed asset, address indexed to, uint256 amount, uint256 nonce, bytes32 digest);

    error InvalidSignature();
    error WrongKey();
    error Expired();
    error BadWindow();
    error InsufficientBalance();
    error TransferFailed();
    error ZeroAmount();
    error Reentrancy();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(IMLDSA44Verifier verifier_) {
        verifier = verifier_;
    }

    /// @notice Adds the attached ETH to `identity`'s vault.
    function deposit(bytes32 identity) external payable {
        if (msg.value == 0) revert ZeroAmount();
        balanceOf[identity][ETH] += msg.value;
        totalHeld[ETH] += msg.value;
        emit Deposited(identity, ETH, msg.sender, msg.value);
    }

    /// @notice Pulls `amount` of `token` from the caller (needs an allowance) into `identity`'s vault.
    /// The credited amount is what actually arrived, so fee-on-transfer tokens are counted correctly.
    function depositToken(bytes32 identity, address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (token.code.length == 0) revert TransferFailed();
        uint256 before = IERC20Min(token).balanceOf(address(this));
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Min.transferFrom, (msg.sender, address(this), amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        uint256 received = IERC20Min(token).balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        balanceOf[identity][token] += received;
        totalHeld[token] += received;
        emit Deposited(identity, token, msg.sender, received);
    }

    function withdrawDigest(bytes32 identity, address asset, address to, uint256 amount, uint256 nonce, uint64 expiresAt)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(WITHDRAW_TYPEHASH, block.chainid, address(this), identity, asset, to, amount, nonce, expiresAt));
    }

    /// @notice Sends `amount` of `asset` (address(0) for ETH) from `identity`'s vault to `to`.
    /// @param publicKey The ML-DSA-44 public key whose commitment is `identity`.
    /// @param signature ML-DSA-44 signature of withdrawDigest(identity, asset, to, amount, nonceOf[identity], expiresAt).
    function withdraw(
        bytes32 identity,
        address asset,
        address to,
        uint256 amount,
        uint64 expiresAt,
        bytes calldata publicKey,
        bytes calldata signature
    ) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        if (Veriq.commitment(publicKey) != identity) revert WrongKey();
        uint256 balance = balanceOf[identity][asset];
        if (balance < amount) revert InsufficientBalance();
        uint256 nonce = nonceOf[identity];
        bytes32 digest = withdrawDigest(identity, asset, to, amount, nonce, expiresAt);
        if (!Veriq.verify(verifier, publicKey, digest, signature)) revert InvalidSignature();

        nonceOf[identity] = nonce + 1;
        balanceOf[identity][asset] = balance - amount;
        totalHeld[asset] -= amount;
        emit Withdrawn(identity, asset, to, amount, nonce, digest);

        if (asset == ETH) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            if (asset.code.length == 0) revert TransferFailed();
            uint256 before = IERC20Min(asset).balanceOf(address(this));
            (bool ok, bytes memory data) = asset.call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
            if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
            // A token that takes more than `amount` from the vault (a sender-side fee) is charged to this
            // vault, not to the other vaults holding the same token.
            uint256 left = IERC20Min(asset).balanceOf(address(this));
            if (before > left && before - left > amount) {
                uint256 extra = before - left - amount;
                if (balanceOf[identity][asset] < extra) revert InsufficientBalance();
                balanceOf[identity][asset] -= extra;
                totalHeld[asset] -= extra;
            }
        }
    }
}
