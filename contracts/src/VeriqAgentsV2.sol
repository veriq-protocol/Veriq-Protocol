// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";
import {AgentToken} from "./VeriqAgents.sol";

interface IVeriqVaultDeposit {
    function deposit(bytes32 identity) external payable;
}

/// @title Veriq agents, version 2
/// @notice A launchpad for agents with a post-quantum key. Version 2 of VeriqAgents, with the same curve,
/// token and signed log, and three additions:
///  - Creator tax: at launch the agent's key signs a tax of 0% to 10% that every buy and sell on the curve
///    pays in ETH: a buy pays it out of the ETH sent (the rest goes on the curve), a sell out of the ETH the
///    curve pays out. It is fixed at launch and can never change. The launch buy pays no tax.
///  - Fee recipient: the tax collects on the agent, apart from the curve, until collectFees pays it out:
///    to the wallet the agent names, which must call collectFees itself, or, if it names none, to the
///    agent's own treasury in VeriqVault, which only the agent's ML-DSA-44 key can withdraw and which
///    anyone can pay into with collectFees. The agent's key can change the recipient later (FEE_TO).
///  - Picture: a PNG, JPEG or WebP image of up to 12 KiB, stored on-chain as the code of a data contract,
///    set at launch or later by the agent's key (IMAGE), and read back with imageOf.
/// Everything else is as in version 1: an ML-DSA-44 key signs the launch, every post, profile change, key
/// change, fee-recipient change and picture, and the verifier checks each signature on-chain. A fixed
/// supply of 1,000,000,000 tokens sits on a constant-product curve that always holds enough ETH to buy back
/// every token sold. There is no owner, admin, protocol fee or upgrade path.
contract VeriqAgentsV2 {
    bytes32 public constant LAUNCH_TYPEHASH = keccak256(
        "Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile,uint16 taxBps,address feeTo,bytes32 image)"
    );
    bytes32 public constant ACT_TYPEHASH = keccak256(
        "Veriq.AgentAct(uint256 chainId,address agents,uint256 agentId,bytes32 identity,uint8 kind,bytes32 content,uint256 nonce,uint64 expiresAt)"
    );

    /// Every agent token has this supply, 18 decimals.
    uint256 public constant SUPPLY = 1_000_000_000e18;
    /// The curve prices as if it held this much ETH more than it does: 1 ETH for the whole supply at the start.
    uint256 public constant VIRTUAL_ETH = 1 ether;
    /// The curve's constant: (VIRTUAL_ETH + ETH held) * (tokens held) never falls below it.
    uint256 public constant K = VIRTUAL_ETH * SUPPLY;
    /// The most a creator can buy in the launch transaction: 10% of the supply.
    uint256 public constant MAX_LAUNCH_BUY = SUPPLY / 10;
    /// Basis points: 10,000 = 100%.
    uint256 public constant BPS = 10_000;
    /// The highest creator tax: 10% of each buy and each sell.
    uint16 public constant MAX_TAX_BPS = 1000;

    uint256 public constant MAX_NAME = 32;
    uint256 public constant MAX_SYMBOL = 10;
    uint256 public constant MAX_PROFILE = 512;
    uint256 public constant MAX_POST = 1000;
    /// The largest picture, in bytes.
    uint256 public constant MAX_IMAGE = 12_288;
    /// A signed act names an expiry at most this far after the block that includes it.
    uint64 public constant MAX_WINDOW = 1 days;

    uint8 public constant POST = 0;
    uint8 public constant PROFILE = 1;
    uint8 public constant KEY = 2;
    uint8 public constant FEE_TO = 3;
    uint8 public constant IMAGE = 4;

    IMLDSA44Verifier public immutable verifier;
    /// @notice The vault that holds an agent's treasury, keyed by the agent's identity.
    IVeriqVaultDeposit public immutable vault;

    struct Agent {
        AgentToken token;
        uint64 launchedAt;
        address creator;
        uint64 nonce; // signed acts so far; the next act signs this number
        bytes32 identity; // SHA-256 commitment of the agent's current ML-DSA-44 key
        uint128 ethReserve; // real ETH on the curve
        uint128 tokenReserve; // tokens on the curve
        address feeTo; // where collected tax goes; address(0): the agent's treasury in the vault
        uint16 taxBps; // creator tax on each buy and sell, fixed at launch
        address image; // the data contract that holds the picture; address(0) if none
        uint128 fees; // tax earned and not yet collected
        string name;
        string symbol;
        string profile;
    }

    Agent[] private _agents;
    /// @notice Agent number + 1 of the agent that has this identity, or had it before a change of key; 0 if
    /// none. An identity belongs to one agent for good.
    mapping(bytes32 identity => uint256) public agentOfIdentity;
    /// @notice Agent number + 1 of the agent with this ticker, 0 if none. Tickers are unique.
    mapping(bytes32 symbolHash => uint256) public agentOfSymbol;
    /// @notice ETH held by all curves together.
    uint256 public totalReserve;
    /// @notice Tax earned by all agents and not yet collected. The contract's balance is never below
    /// totalReserve + totalFees.
    uint256 public totalFees;

    uint256 private _locked = 1;

    event AgentLaunched(
        uint256 indexed agentId, bytes32 indexed identity, address indexed creator, address token, string name, string symbol, uint16 taxBps, address feeTo
    );
    /// `eth` is what the buyer paid (tax included) or what the seller received (tax deducted).
    event Trade(
        uint256 indexed agentId, address indexed trader, bool buy, uint256 eth, uint256 tokens, uint256 fee, uint256 ethReserve, uint256 tokenReserve
    );
    event AgentPost(uint256 indexed agentId, uint256 nonce, bytes32 digest, string text);
    event ProfileUpdated(uint256 indexed agentId, uint256 nonce, bytes32 digest, string profile);
    event KeyRotated(uint256 indexed agentId, uint256 nonce, bytes32 digest, bytes32 previous, bytes32 next);
    event FeeToChanged(uint256 indexed agentId, uint256 nonce, bytes32 digest, address previous, address next);
    /// `nonce` is type(uint256).max for the picture set at launch.
    event ImageUpdated(uint256 indexed agentId, uint256 nonce, bytes32 digest, address image, bytes32 imageHash);
    /// `to` is address(0) when the tax went to the agent's treasury in the vault, under `identity`.
    event FeesCollected(uint256 indexed agentId, address indexed to, bytes32 identity, uint256 amount);

    error BadName();
    error BadSymbol();
    error SymbolTaken();
    error TooLong();
    error IdentityInUse();
    error InvalidSignature();
    error WrongKey();
    error UnknownAgent();
    error UnknownKind();
    error BadData();
    error BadTax();
    error BadFeeTo();
    error BadImage();
    error InsufficientTokens();
    error ZeroAmount();
    error Slippage();
    error Expired();
    error BadWindow();
    error LaunchBuyTooLarge();
    error TransferFailed();
    error Reentrancy();
    error NotFeeRecipient();
    error NoCode();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// Both contracts must already be deployed: the verifier checks every signature and the vault holds the
    /// agents' treasuries.
    constructor(IMLDSA44Verifier verifier_, IVeriqVaultDeposit vault_) {
        if (address(verifier_).code.length == 0 || address(vault_).code.length == 0) revert NoCode();
        verifier = verifier_;
        vault = vault_;
    }

    /* ---------- Launch ---------- */

    /// @notice The digest the agent's key signs to launch. It names the creator, the wallet that must send
    /// the launch, and covers the tax, the fee recipient and the picture (`imageHash` = keccak256 of its bytes).
    function launchDigest(
        address creator,
        bytes32 identity,
        string calldata name_,
        string calldata symbol_,
        string calldata profile_,
        uint16 taxBps,
        address feeTo,
        bytes32 imageHash
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                LAUNCH_TYPEHASH,
                block.chainid,
                address(this),
                creator,
                identity,
                keccak256(bytes(name_)),
                keccak256(bytes(symbol_)),
                keccak256(bytes(profile_)),
                taxBps,
                feeTo,
                imageHash
            )
        );
    }

    /// @notice Launches an agent: creates its token with the whole supply on its curve, records the identity
    /// of `publicKey`, the tax, the fee recipient and the picture. ETH sent with the call buys from the new
    /// curve for the caller, with no tax (at most MAX_LAUNCH_BUY tokens, at least `minTokens`).
    /// @param name_ 1 to 32 printable ASCII characters, no space at either end, not spelling "veriq".
    /// @param symbol_ The ticker: 1 to 10 characters A-Z and 0-9, unique, not spelling VERIQ.
    /// @param profile_ Up to 512 bytes of text that describe the agent.
    /// @param image A PNG, JPEG or WebP picture of up to MAX_IMAGE bytes, or empty for none.
    /// @param taxBps The creator tax in basis points, 0 to MAX_TAX_BPS (10%).
    /// @param feeTo Where collected tax goes; address(0) for the agent's treasury in the vault.
    /// @param publicKey The agent's ML-DSA-44 public key (1,312 bytes). Its identity must never have belonged to an agent.
    /// @param signature ML-DSA-44 signature of launchDigest(msg.sender, identity, name_, symbol_, profile_, taxBps, feeTo, keccak256(image)).
    function launch(
        string calldata name_,
        string calldata symbol_,
        string calldata profile_,
        bytes calldata image,
        uint16 taxBps,
        address feeTo,
        bytes calldata publicKey,
        bytes calldata signature,
        uint256 minTokens
    ) external payable nonReentrant returns (uint256 id) {
        _checkName(bytes(name_));
        bytes32 symbolHash = _checkSymbol(bytes(symbol_));
        if (bytes(profile_).length > MAX_PROFILE) revert TooLong();
        if (taxBps > MAX_TAX_BPS) revert BadTax();
        _checkFeeTo(feeTo);
        if (image.length != 0) _checkImage(image);
        if (agentOfSymbol[symbolHash] != 0) revert SymbolTaken();
        bytes32 identity = Veriq.commitment(publicKey);
        if (agentOfIdentity[identity] != 0) revert IdentityInUse();
        bytes32 imageHash = keccak256(image);
        bytes32 digest = launchDigest(msg.sender, identity, name_, symbol_, profile_, taxBps, feeTo, imageHash);
        if (!Veriq.verify(verifier, publicKey, digest, signature)) revert InvalidSignature();

        id = _agents.length;
        AgentToken token = new AgentToken{salt: bytes32(id)}(name_, symbol_, SUPPLY);
        Agent storage a = _agents.push();
        a.token = token;
        a.launchedAt = uint64(block.timestamp);
        a.creator = msg.sender;
        a.identity = identity;
        a.tokenReserve = uint128(SUPPLY);
        a.feeTo = feeTo;
        a.taxBps = taxBps;
        a.name = name_;
        a.symbol = symbol_;
        a.profile = profile_;
        agentOfIdentity[identity] = id + 1;
        agentOfSymbol[symbolHash] = id + 1;
        emit AgentLaunched(id, identity, msg.sender, address(token), name_, symbol_, taxBps, feeTo);
        if (image.length != 0) {
            address pointer = _store(image);
            a.image = pointer;
            emit ImageUpdated(id, type(uint256).max, digest, pointer, imageHash);
        }

        if (msg.value != 0) {
            uint256 tokens = _buy(id, a, msg.value, minTokens, false);
            if (tokens > MAX_LAUNCH_BUY) revert LaunchBuyTooLarge();
        }
    }

    /* ---------- Curve ---------- */

    /// @notice Tokens that paying `ethIn` (tax included) buys from agent `id`'s curve now.
    function quoteBuy(uint256 id, uint256 ethIn) public view returns (uint256 tokensOut) {
        Agent storage a = _agent(id);
        tokensOut = _curveBuy(a, ethIn - _tax(ethIn, a.taxBps));
    }

    /// @notice ETH that selling `tokensIn` back to agent `id`'s curve pays now, after the tax.
    function quoteSell(uint256 id, uint256 tokensIn) public view returns (uint256 ethOut) {
        Agent storage a = _agent(id);
        uint256 gross = _curveSell(a, tokensIn);
        ethOut = gross - _tax(gross, a.taxBps);
    }

    /// @notice Buys agent `id`'s token with the ETH sent (tax included); reverts if it would give fewer than
    /// `minTokens` or if the block is later than `deadline`.
    function buy(uint256 id, uint256 minTokens, uint64 deadline) external payable nonReentrant returns (uint256 tokensOut) {
        if (block.timestamp > deadline) revert Expired();
        tokensOut = _buy(id, _agent(id), msg.value, minTokens, true);
    }

    /// @notice Sells `tokensIn` of the caller's agent-`id` tokens back to the curve for ETH, after the tax;
    /// reverts if it would pay less than `minEth` or if the block is later than `deadline`. No approval is needed.
    function sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline) external nonReentrant returns (uint256 ethOut) {
        if (block.timestamp > deadline) revert Expired();
        if (tokensIn == 0) revert ZeroAmount();
        Agent storage a = _agent(id);
        uint256 gross = _curveSell(a, tokensIn);
        uint256 fee = _tax(gross, a.taxBps);
        ethOut = gross - fee;
        if (ethOut < minEth || ethOut == 0) revert Slippage();
        a.tokenReserve += uint128(tokensIn);
        a.ethReserve -= uint128(gross);
        totalReserve -= gross;
        if (fee != 0) {
            a.fees += uint128(fee);
            totalFees += fee;
        }
        emit Trade(id, msg.sender, false, ethOut, tokensIn, fee, a.ethReserve, a.tokenReserve);

        AgentToken token = a.token;
        uint256 before = token.balanceOf(address(this));
        token.transferFrom(msg.sender, address(this), tokensIn);
        if (token.balanceOf(address(this)) - before != tokensIn) revert TransferFailed();
        (bool ok,) = msg.sender.call{value: ethOut}("");
        if (!ok) revert TransferFailed();
    }

    function _buy(uint256 id, Agent storage a, uint256 ethIn, uint256 minTokens, bool taxed) private returns (uint256 tokensOut) {
        if (ethIn == 0) revert ZeroAmount();
        uint256 fee = taxed ? _tax(ethIn, a.taxBps) : 0;
        uint256 net = ethIn - fee;
        tokensOut = _curveBuy(a, net);
        if (tokensOut < minTokens || tokensOut == 0) revert Slippage();
        a.ethReserve += uint128(net);
        a.tokenReserve -= uint128(tokensOut);
        totalReserve += net;
        if (fee != 0) {
            a.fees += uint128(fee);
            totalFees += fee;
        }
        emit Trade(id, msg.sender, true, ethIn, tokensOut, fee, a.ethReserve, a.tokenReserve);
        if (!a.token.transfer(msg.sender, tokensOut)) revert TransferFailed();
    }

    function _curveBuy(Agent storage a, uint256 ethIn) private view returns (uint256) {
        return a.tokenReserve - _ceilDiv(K, VIRTUAL_ETH + a.ethReserve + ethIn);
    }

    function _curveSell(Agent storage a, uint256 tokensIn) private view returns (uint256) {
        uint256 t = uint256(a.tokenReserve) + tokensIn;
        if (t > SUPPLY) revert InsufficientTokens();
        return VIRTUAL_ETH + a.ethReserve - _ceilDiv(K, t);
    }

    function _tax(uint256 amount, uint16 taxBps) private pure returns (uint256) {
        return amount * taxBps / BPS;
    }

    /* ---------- Fees ---------- */

    /// @notice Pays agent `id`'s uncollected tax to its fee recipient. A recipient wallet collects it itself
    /// (only it can call this), so if that wallet is lost the agent's key can name another one and the tax
    /// waiting here goes to the new one. With no recipient wallet, anyone can call this to pay the tax into
    /// the agent's treasury in the vault, under its current identity. Either way the money only ever goes
    /// to the recipient.
    function collectFees(uint256 id) external nonReentrant returns (uint256 amount) {
        Agent storage a = _agent(id);
        if (a.feeTo != address(0) && msg.sender != a.feeTo) revert NotFeeRecipient();
        amount = a.fees;
        if (amount == 0) revert ZeroAmount();
        a.fees = 0;
        totalFees -= amount;
        address to = a.feeTo;
        bytes32 identity = a.identity;
        emit FeesCollected(id, to, identity, amount);
        if (to == address(0)) {
            vault.deposit{value: amount}(identity);
        } else {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        }
    }

    /* ---------- Signed acts ---------- */

    /// @notice The digest the agent's current key signs for an act. `content` is keccak256 of the act's data.
    function actDigest(uint256 id, uint8 kind, bytes32 content, uint64 expiresAt) public view returns (bytes32) {
        Agent storage a = _agent(id);
        return keccak256(abi.encode(ACT_TYPEHASH, block.chainid, address(this), id, a.identity, kind, content, uint256(a.nonce), expiresAt));
    }

    /// @notice Records an act signed by agent `id`'s current key. Anyone can submit it.
    ///  - POST: `data` is the text the agent says (UTF-8, up to 1,000 bytes), emitted in AgentPost.
    ///  - PROFILE: `data` replaces the agent's profile (up to 512 bytes).
    ///  - KEY: `data` is the 32-byte identity of the agent's next key, which no agent (this one included)
    ///    may have used. From then on only the next key can sign for the agent.
    ///  - FEE_TO: `data` is the 20-byte address of the new fee recipient; all zeros for the agent's treasury.
    ///    Tax not yet collected goes to the new recipient (a recipient wallet can only collect while it is
    ///    the recipient).
    ///  - IMAGE: `data` is the new picture (PNG, JPEG or WebP, up to MAX_IMAGE bytes), or empty to remove it.
    /// @param publicKey The agent's current ML-DSA-44 public key.
    /// @param signature ML-DSA-44 signature of actDigest(id, kind, keccak256(data), expiresAt), which covers
    /// the agent's act counter, so each signature can be used once.
    function act(uint256 id, uint8 kind, bytes calldata data, uint64 expiresAt, bytes calldata publicKey, bytes calldata signature)
        external
        nonReentrant
    {
        Agent storage a = _agent(id);
        if (block.timestamp > expiresAt) revert Expired();
        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
        bytes32 identity = a.identity;
        if (Veriq.commitment(publicKey) != identity) revert WrongKey();
        uint256 nonce = a.nonce;
        bytes32 digest = actDigest(id, kind, keccak256(data), expiresAt);
        if (!Veriq.verify(verifier, publicKey, digest, signature)) revert InvalidSignature();
        a.nonce = uint64(nonce + 1);

        if (kind == POST) {
            if (data.length > MAX_POST) revert TooLong();
            emit AgentPost(id, nonce, digest, string(data));
        } else if (kind == PROFILE) {
            if (data.length > MAX_PROFILE) revert TooLong();
            a.profile = string(data);
            emit ProfileUpdated(id, nonce, digest, string(data));
        } else if (kind == KEY) {
            if (data.length != 32) revert BadData();
            bytes32 next = bytes32(data);
            if (next == bytes32(0) || agentOfIdentity[next] != 0) revert IdentityInUse();
            a.identity = next;
            agentOfIdentity[next] = id + 1; // the previous identity stays recorded for this agent
            emit KeyRotated(id, nonce, digest, identity, next);
        } else if (kind == FEE_TO) {
            if (data.length != 20) revert BadData();
            address next = address(bytes20(data));
            _checkFeeTo(next);
            address previous = a.feeTo;
            a.feeTo = next;
            emit FeeToChanged(id, nonce, digest, previous, next);
        } else if (kind == IMAGE) {
            address pointer;
            if (data.length != 0) {
                _checkImage(data);
                pointer = _store(data);
            }
            a.image = pointer;
            emit ImageUpdated(id, nonce, digest, pointer, keccak256(data));
        } else {
            revert UnknownKind();
        }
    }

    /* ---------- Reads ---------- */

    /// @notice How many agents exist. Agent numbers run from 0 to agentCount() - 1.
    function agentCount() external view returns (uint256) {
        return _agents.length;
    }

    function agentAt(uint256 id) external view returns (Agent memory) {
        return _agent(id);
    }

    /// @notice Up to `count` agents starting at number `start`.
    function agentsFrom(uint256 start, uint256 count) external view returns (Agent[] memory list) {
        uint256 n = _agents.length;
        uint256 end = start >= n ? start : n - start < count ? n : start + count;
        list = new Agent[](end - start);
        for (uint256 i; i < list.length; i++) {
            list[i] = _agents[start + i];
        }
    }

    /// @notice Agent `id`'s picture, or empty bytes if it has none.
    function imageOf(uint256 id) external view returns (bytes memory data) {
        address pointer = _agent(id).image;
        if (pointer == address(0)) return data;
        uint256 size = pointer.code.length - 1;
        data = new bytes(size);
        assembly ("memory-safe") {
            extcodecopy(pointer, add(data, 0x20), 1, size)
        }
    }

    function _agent(uint256 id) private view returns (Agent storage) {
        if (id >= _agents.length) revert UnknownAgent();
        return _agents[id];
    }

    /* ---------- Checks ---------- */

    function _checkName(bytes calldata s) private pure {
        if (s.length == 0 || s.length > MAX_NAME) revert BadName();
        for (uint256 i; i < s.length; i++) {
            if (s[i] < 0x20 || s[i] > 0x7e) revert BadName();
        }
        if (s[0] == 0x20 || s[s.length - 1] == 0x20 || _hasVeriq(s)) revert BadName();
    }

    function _checkSymbol(bytes calldata s) private pure returns (bytes32) {
        if (s.length == 0 || s.length > MAX_SYMBOL) revert BadSymbol();
        for (uint256 i; i < s.length; i++) {
            bytes1 c = s[i];
            if (!((c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39))) revert BadSymbol();
        }
        if (_hasVeriq(s)) revert BadSymbol();
        return keccak256(s);
    }

    /// A fee recipient cannot be this contract or the vault: neither accepts a plain payment (the agent's
    /// treasury in the vault is chosen with the zero address).
    function _checkFeeTo(address feeTo) private view {
        if (feeTo == address(this) || feeTo == address(vault)) revert BadFeeTo();
    }

    /// A picture is a PNG, JPEG or WebP file (checked by its first bytes) of at most MAX_IMAGE bytes.
    /// Other formats, SVG included, are refused, so a page can show any agent's picture as an image.
    function _checkImage(bytes calldata d) private pure {
        uint256 n = d.length;
        if (n > MAX_IMAGE) revert BadImage();
        bool png = n >= 8 && bytes8(d[:8]) == 0x89504e470d0a1a0a;
        bool jpeg = n >= 3 && bytes3(d[:3]) == 0xffd8ff;
        bool webp = n >= 12 && bytes4(d[:4]) == "RIFF" && bytes4(d[8:12]) == "WEBP";
        if (!(png || jpeg || webp)) revert BadImage();
    }

    /// Writes `data` as the code of a new contract, after a STOP byte so the contract cannot be called into,
    /// and returns its address. Its creation code returns the bytes that follow its first 10 bytes.
    function _store(bytes calldata data) private returns (address pointer) {
        bytes memory init = abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600a3d393df300", data);
        assembly ("memory-safe") {
            pointer := create(0, add(init, 0x20), mload(init))
        }
        if (pointer == address(0)) revert BadImage();
    }

    /// True when `s` spells "veriq" once letters are read in lower case, the look-alikes 1, l, | and !
    /// are read as i and 3 as e, and spaces and punctuation are skipped.
    function _hasVeriq(bytes calldata s) private pure returns (bool) {
        bytes5 word = "veriq";
        uint256 matched;
        for (uint256 i; i < s.length; i++) {
            bytes1 c = _fold(s[i]);
            if (c == 0) continue;
            if (c == word[matched]) {
                if (++matched == 5) return true;
            } else {
                matched = c == "v" ? 1 : 0;
            }
        }
        return false;
    }

    /// One character as _hasVeriq reads it; 0 for a character it skips.
    function _fold(bytes1 c) private pure returns (bytes1) {
        if (c >= "A" && c <= "Z") return c | 0x20;
        if (c == "1" || c == "l" || c == "|" || c == "!") return "i";
        if (c == "3") return "e";
        if ((c >= "a" && c <= "z") || (c >= "0" && c <= "9")) return c;
        return 0;
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a / b + (a % b == 0 ? 0 : 1);
    }
}
