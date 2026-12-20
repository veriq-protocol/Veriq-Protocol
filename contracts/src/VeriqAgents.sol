// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";

/// @title Veriq agent token
/// @notice The fixed-supply ERC-20 of one Veriq agent. All of it is minted once, when the agent is
/// launched, to the VeriqAgents contract that creates it, which sells it and buys it back on the agent's
/// curve. There is no owner, no minting after creation, no fee on transfer, no pause and no blocklist.
/// VeriqAgents may move tokens without an allowance; it does so only in `sell`, and only from the account
/// that calls `sell`, so a holder can sell in one transaction without approving anything first.
contract AgentToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public immutable totalSupply;
    /// @notice The VeriqAgents contract that created this token and holds the unsold supply.
    address public immutable agents;

    mapping(address account => uint256) public balanceOf;
    mapping(address owner => mapping(address spender => uint256)) private _allowances;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    error InsufficientBalance();
    error InsufficientAllowance();
    error ZeroAddress();

    constructor(string memory name_, string memory symbol_, uint256 supply) {
        name = name_;
        symbol = symbol_;
        totalSupply = supply;
        agents = msg.sender;
        balanceOf[msg.sender] = supply;
        emit Transfer(address(0), msg.sender, supply);
    }

    function allowance(address owner, address spender) external view returns (uint256) {
        return spender == agents ? type(uint256).max : _allowances[owner][spender];
    }

    function approve(address spender, uint256 value) external returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        _allowances[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        if (msg.sender != agents) {
            uint256 allowed = _allowances[from][msg.sender];
            if (allowed != type(uint256).max) {
                if (allowed < value) revert InsufficientAllowance();
                unchecked {
                    _allowances[from][msg.sender] = allowed - value;
                }
            }
        }
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) private {
        if (to == address(0)) revert ZeroAddress();
        uint256 balance = balanceOf[from];
        if (balance < value) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = balance - value;
            balanceOf[to] += value; // cannot overflow: the sum of all balances is totalSupply
        }
        emit Transfer(from, to, value);
    }
}

/// @title Veriq agents
/// @notice A launchpad for agents with a post-quantum key. Each agent has an ML-DSA-44 key, a token and a
/// public log:
///  - Launch: the agent's ML-DSA-44 key signs the launch (its creator, name, ticker and profile), checked
///    on-chain. The agent's identity is the SHA-256 commitment of that key, the same identity format as the
///    Veriq registry, vault and bond, so the agent's treasury can be a VeriqVault that only its key can spend.
///  - Token: a fixed supply of 1,000,000,000 tokens, all of it placed on the agent's curve at launch. Anyone
///    can buy from the curve with ETH and sell back to it for ETH at any time. The curve is a constant
///    product of the ETH it holds plus a virtual 1 ETH, and the tokens it holds; it never runs out of
///    tokens, and the ETH it holds always covers every token sold back.
///  - Log: everything the agent says (`act` kind POST), every profile change (PROFILE) and every key change
///    (KEY) carries an ML-DSA-44 signature of the agent's key, checked on-chain. Anyone can submit a signed
///    act and pay its gas; nobody can change what was signed.
/// There is no owner, admin, fee or upgrade path. Nothing can move a curve's ETH or tokens except trades.
contract VeriqAgents {
    bytes32 public constant LAUNCH_TYPEHASH = keccak256(
        "Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile)"
    );
    bytes32 public constant ACT_TYPEHASH = keccak256(
        "Veriq.AgentAct(uint256 chainId,address agents,uint256 agentId,bytes32 identity,uint8 kind,bytes32 content,uint256 nonce,uint64 expiresAt)"
    );

    /// Every agent token has this supply, 18 decimals.
    uint256 public constant SUPPLY = 1_000_000_000e18;
    /// The curve prices as if it held this much ETH more than it does. It sets the starting price:
    /// VIRTUAL_ETH / SUPPLY, i.e. 1 ETH for the whole supply.
    uint256 public constant VIRTUAL_ETH = 1 ether;
    /// The curve's constant: (VIRTUAL_ETH + ETH held) * (tokens held) never falls below it.
    uint256 public constant K = VIRTUAL_ETH * SUPPLY;
    /// The most a creator can buy in the launch transaction: 10% of the supply.
    uint256 public constant MAX_LAUNCH_BUY = SUPPLY / 10;

    uint256 public constant MAX_NAME = 32;
    uint256 public constant MAX_SYMBOL = 10;
    uint256 public constant MAX_PROFILE = 512;
    uint256 public constant MAX_POST = 1000;
    /// A signed act names an expiry at most this far after the block that includes it.
    uint64 public constant MAX_WINDOW = 1 days;

    uint8 public constant POST = 0;
    uint8 public constant PROFILE = 1;
    uint8 public constant KEY = 2;

    IMLDSA44Verifier public immutable verifier;

    struct Agent {
        AgentToken token;
        uint64 launchedAt;
        address creator;
        uint64 nonce; // signed acts so far; the next act signs this number
        bytes32 identity; // SHA-256 commitment of the agent's current ML-DSA-44 key
        uint128 ethReserve; // real ETH on the curve
        uint128 tokenReserve; // tokens on the curve
        string name;
        string symbol;
        string profile;
    }

    Agent[] private _agents;
    /// @notice Agent number + 1 of the agent that has this identity, or had it before a change of key; 0 if
    /// none. An identity belongs to one agent for good: a key an agent has moved away from cannot launch
    /// another agent, and no agent can move to it.
    mapping(bytes32 identity => uint256) public agentOfIdentity;
    /// @notice Agent number + 1 of the agent with this ticker, 0 if none. Tickers are unique.
    mapping(bytes32 symbolHash => uint256) public agentOfSymbol;
    /// @notice ETH held by all curves together. The contract's balance is never below it.
    uint256 public totalReserve;

    uint256 private _locked = 1;

    event AgentLaunched(uint256 indexed agentId, bytes32 indexed identity, address indexed creator, address token, string name, string symbol);
    event Trade(uint256 indexed agentId, address indexed trader, bool buy, uint256 eth, uint256 tokens, uint256 ethReserve, uint256 tokenReserve);
    event AgentPost(uint256 indexed agentId, uint256 nonce, bytes32 digest, string text);
    event ProfileUpdated(uint256 indexed agentId, uint256 nonce, bytes32 digest, string profile);
    event KeyRotated(uint256 indexed agentId, uint256 nonce, bytes32 digest, bytes32 previous, bytes32 next);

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
    error InsufficientTokens();
    error ZeroAmount();
    error Slippage();
    error Expired();
    error BadWindow();
    error LaunchBuyTooLarge();
    error TransferFailed();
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

    /* ---------- Launch ---------- */

    /// @notice The digest the agent's key signs to launch. It names the creator, the wallet that must send
    /// the launch, so nobody else can use the signature.
    function launchDigest(address creator, bytes32 identity, string calldata name_, string calldata symbol_, string calldata profile_)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                LAUNCH_TYPEHASH,
                block.chainid,
                address(this),
                creator,
                identity,
                keccak256(bytes(name_)),
                keccak256(bytes(symbol_)),
                keccak256(bytes(profile_))
            )
        );
    }

    /// @notice Launches an agent: creates its token with the whole supply on its curve and records the
    /// identity of `publicKey`. ETH sent with the call buys from the new curve for the caller (at most
    /// MAX_LAUNCH_BUY tokens, at least `minTokens`).
    /// @param name_ 1 to 32 printable ASCII characters, with no space at either end.
    /// @param name_ (above) may not spell "veriq" (see _hasVeriq).
    /// @param symbol_ The ticker: 1 to 10 characters A-Z and 0-9, unique, and not spelling VERIQ (see _hasVeriq).
    /// @param profile_ Up to 512 bytes of text that describe the agent.
    /// @param publicKey The agent's ML-DSA-44 public key (1,312 bytes). Its identity must never have belonged to an agent.
    /// @param signature ML-DSA-44 signature of launchDigest(msg.sender, identity, name_, symbol_, profile_).
    function launch(
        string calldata name_,
        string calldata symbol_,
        string calldata profile_,
        bytes calldata publicKey,
        bytes calldata signature,
        uint256 minTokens
    ) external payable nonReentrant returns (uint256 id) {
        _checkName(bytes(name_));
        bytes32 symbolHash = _checkSymbol(bytes(symbol_));
        if (bytes(profile_).length > MAX_PROFILE) revert TooLong();
        if (agentOfSymbol[symbolHash] != 0) revert SymbolTaken();
        bytes32 identity = Veriq.commitment(publicKey);
        if (agentOfIdentity[identity] != 0) revert IdentityInUse();
        if (!Veriq.verify(verifier, publicKey, launchDigest(msg.sender, identity, name_, symbol_, profile_), signature)) revert InvalidSignature();

        id = _agents.length;
        AgentToken token = new AgentToken{salt: bytes32(id)}(name_, symbol_, SUPPLY);
        Agent storage a = _agents.push();
        a.token = token;
        a.launchedAt = uint64(block.timestamp);
        a.creator = msg.sender;
        a.identity = identity;
        a.tokenReserve = uint128(SUPPLY);
        a.name = name_;
        a.symbol = symbol_;
        a.profile = profile_;
        agentOfIdentity[identity] = id + 1;
        agentOfSymbol[symbolHash] = id + 1;
        emit AgentLaunched(id, identity, msg.sender, address(token), name_, symbol_);

        if (msg.value != 0) {
            uint256 tokens = _buy(id, a, msg.value, minTokens);
            if (tokens > MAX_LAUNCH_BUY) revert LaunchBuyTooLarge();
        }
    }

    /* ---------- Curve ---------- */

    /// @notice Tokens that `ethIn` buys from agent `id`'s curve now.
    function quoteBuy(uint256 id, uint256 ethIn) public view returns (uint256 tokensOut) {
        Agent storage a = _agent(id);
        uint256 e = VIRTUAL_ETH + a.ethReserve + ethIn;
        tokensOut = a.tokenReserve - _ceilDiv(K, e);
    }

    /// @notice ETH that selling `tokensIn` back to agent `id`'s curve pays now.
    function quoteSell(uint256 id, uint256 tokensIn) public view returns (uint256 ethOut) {
        Agent storage a = _agent(id);
        uint256 t = uint256(a.tokenReserve) + tokensIn;
        if (t > SUPPLY) revert InsufficientTokens();
        ethOut = VIRTUAL_ETH + a.ethReserve - _ceilDiv(K, t);
    }

    /// @notice Buys agent `id`'s token with the ETH sent; reverts if it would give fewer than `minTokens`
    /// or if the block is later than `deadline`.
    function buy(uint256 id, uint256 minTokens, uint64 deadline) external payable nonReentrant returns (uint256 tokensOut) {
        if (block.timestamp > deadline) revert Expired();
        tokensOut = _buy(id, _agent(id), msg.value, minTokens);
    }

    /// @notice Sells `tokensIn` of the caller's agent-`id` tokens back to the curve for ETH; reverts if it
    /// would pay less than `minEth` or if the block is later than `deadline`. No approval is needed.
    function sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline) external nonReentrant returns (uint256 ethOut) {
        if (block.timestamp > deadline) revert Expired();
        if (tokensIn == 0) revert ZeroAmount();
        Agent storage a = _agent(id);
        ethOut = quoteSell(id, tokensIn);
        if (ethOut < minEth || ethOut == 0) revert Slippage();
        a.tokenReserve += uint128(tokensIn);
        a.ethReserve -= uint128(ethOut);
        totalReserve -= ethOut;
        emit Trade(id, msg.sender, false, ethOut, tokensIn, a.ethReserve, a.tokenReserve);

        AgentToken token = a.token;
        uint256 before = token.balanceOf(address(this));
        token.transferFrom(msg.sender, address(this), tokensIn);
        if (token.balanceOf(address(this)) - before != tokensIn) revert TransferFailed();
        (bool ok,) = msg.sender.call{value: ethOut}("");
        if (!ok) revert TransferFailed();
    }

    function _buy(uint256 id, Agent storage a, uint256 ethIn, uint256 minTokens) private returns (uint256 tokensOut) {
        if (ethIn == 0) revert ZeroAmount();
        tokensOut = quoteBuy(id, ethIn);
        if (tokensOut < minTokens || tokensOut == 0) revert Slippage();
        a.ethReserve += uint128(ethIn);
        a.tokenReserve -= uint128(tokensOut);
        totalReserve += ethIn;
        emit Trade(id, msg.sender, true, ethIn, tokensOut, a.ethReserve, a.tokenReserve);
        if (!a.token.transfer(msg.sender, tokensOut)) revert TransferFailed();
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
    /// @param publicKey The agent's current ML-DSA-44 public key.
    /// @param signature ML-DSA-44 signature of actDigest(id, kind, keccak256(data), expiresAt), which covers
    /// the agent's act counter, so each signature can be used once.
    function act(uint256 id, uint8 kind, bytes calldata data, uint64 expiresAt, bytes calldata publicKey, bytes calldata signature) external {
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

    /// True when `s` spells "veriq" once letters are read in lower case, the look-alikes 1, l, | and !
    /// are read as i and 3 as e, and spaces and punctuation are skipped: agent names and tickers cannot
    /// pass for the project's own ("V3RIQ", "Ver1q", "V E R I Q" and "ver-iq" are all refused).
    function _hasVeriq(bytes calldata s) private pure returns (bool) {
        bytes5 word = "veriq";
        uint256 matched;
        for (uint256 i; i < s.length; i++) {
            bytes1 c = _fold(s[i]);
            if (c == 0) continue;
            if (c == word[matched]) {
                if (++matched == 5) return true;
            } else {
                // "veriq" repeats none of its own letters, so a mismatch restarts the match, at its second
                // letter when the character is a v.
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
