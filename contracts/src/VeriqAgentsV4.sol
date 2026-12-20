// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IMLDSA44Verifier, Veriq} from "./IMLDSA44Verifier.sol";
import {AgentToken} from "./VeriqAgents.sol";

interface IVeriqVaultDeposit {
    function deposit(bytes32 identity) external payable;
}

/// The parts of the Uniswap v4 PoolManager this contract uses, written out with plain types: a currency is
/// an address (address(0) is ETH), a balance delta is an int256 that holds amount0 in its upper 128 bits and
/// amount1 in its lower 128 bits, both from the caller's side (negative: the caller owes the pool manager).
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct ModifyLiquidityParams {
    int24 tickLower;
    int24 tickUpper;
    int256 liquidityDelta;
    bytes32 salt;
}

/// amountSpecified: negative for an exact input, positive for an exact output.
struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManagerV4 {
    function unlock(bytes calldata data) external returns (bytes memory);
    function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick);
    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes calldata hookData)
        external
        returns (int256 callerDelta, int256 feesAccrued);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function take(address currency, address to, uint256 amount) external;
    function mint(address to, uint256 id, uint256 amount) external;
    function burn(address from, uint256 id, uint256 amount) external;
    function balanceOf(address owner, uint256 id) external view returns (uint256);
    function extsload(bytes32 slot) external view returns (bytes32);
}

/// @title Veriq agents, version 4
/// @notice A launchpad for agents with a post-quantum key whose tokens trade in a Uniswap v4 pool from the
/// first block, so every agent token is a pair that DEX trackers can index. Version 4 of VeriqAgents: version
/// 3 (the same token, signed log, creator tax, fee recipient, picture and pool) plus a platform fee of 1% of
/// each buy and each sell, in ETH, on top of the creator tax, for the platform fee recipient:
///  - At launch the contract creates the agent's token (a fixed supply of 1,000,000,000) and opens one
///    Uniswap v4 pool for it, ETH against the token, with no LP fee and this contract as the pool's hook.
///    It puts the whole supply into the pool as one liquidity position, from the start price of about
///    1,000,000,000 tokens per ETH down to the pool's lowest price. That is the constant-product curve of
///    version 2 (it prices as if it held about 1 ETH more than it does) inside a standard pool.
///  - The position belongs to this contract, which has no code that removes or changes it: the liquidity is
///    locked for good, and the pool always holds enough ETH to buy back every token sold.
///  - Anyone can trade in the pool: through this contract (buy, sell) or through any Uniswap v4 router.
///    Either way the hook charges the agent's creator tax and the platform fee, in ETH, on every buy and
///    sell in the agent's pool: one cut at the two rates added together, split between the agent's fee
///    recipient (collectFees, as in version 2) and the platform fee recipient (collectPlatformFees). Both
///    are held as pool manager claims on ETH until they are collected. The launch buy pays neither.
///  - The platform fee recipient is set at deployment, in the constructor, so it is part of the init code
///    and of this contract's address. Only that wallet can collect the platform fee, and it can hand the
///    role to another wallet in two steps (offerPlatformFeeTo, then acceptPlatformFeeTo from the new one).
///    It has no other power: it cannot change the fee, the pools, the agents or their tax.
///  - Only this contract can open a pool with this hook (beforeInitialize refuses everyone else), so every
///    such pool is an agent's pool. Pools for an agent token made elsewhere, without this hook, are outside
///    this contract and pay no creator tax.
/// An ML-DSA-44 key signs the launch, every post, profile change, key change, fee-recipient change and
/// picture, and the verifier checks each signature on-chain. There is no owner, admin or upgrade path. The
/// contract must be deployed at an address whose lowest 14 bits are HOOK_FLAGS.
contract VeriqAgentsV4 {
    bytes32 public constant LAUNCH_TYPEHASH = keccak256(
        "Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile,uint16 taxBps,address feeTo,bytes32 image)"
    );
    bytes32 public constant ACT_TYPEHASH = keccak256(
        "Veriq.AgentAct(uint256 chainId,address agents,uint256 agentId,bytes32 identity,uint8 kind,bytes32 content,uint256 nonce,uint64 expiresAt)"
    );

    /// Every agent token has this supply, 18 decimals.
    uint256 public constant SUPPLY = 1_000_000_000e18;
    /// The most a creator can buy in the launch transaction: 10% of the supply.
    uint256 public constant MAX_LAUNCH_BUY = SUPPLY / 10;
    /// Basis points: 10,000 = 100%.
    uint256 public constant BPS = 10_000;
    /// The highest creator tax: 10% of each buy and each sell.
    uint16 public constant MAX_TAX_BPS = 1000;
    /// The platform fee: 1% of each buy and each sell, in ETH, on top of the creator tax.
    uint16 public constant PLATFORM_FEE_BPS = 100;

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

    /* ---------- The pool ---------- */

    /// The hook calls this contract asks the pool manager for, as the lowest 14 bits of its address:
    /// beforeInitialize (1 << 13), beforeSwap (1 << 7), afterSwap (1 << 6), beforeSwap returns a delta
    /// (1 << 3), afterSwap returns a delta (1 << 2).
    uint160 public constant HOOK_FLAGS = 0x20CC;
    /// The pool's LP fee: none. The creator tax and the platform fee are the hook's, in ETH.
    uint24 public constant POOL_FEE = 0;
    int24 public constant TICK_SPACING = 60;
    /// The start price is the price at this tick: about 999,698,000 tokens per ETH (1.0001^207240).
    int24 public constant START_TICK = 207_240;
    /// The lowest tick a position can use at TICK_SPACING.
    int24 public constant LOWER_TICK = -887_220;
    /// sqrt(price) × 2^96 at START_TICK and at LOWER_TICK, as Uniswap's TickMath computes them.
    uint160 public constant SQRT_PRICE_START = 2_505_036_234_966_386_302_045_715_536_678_303;
    uint160 public constant SQRT_PRICE_LOWER = 4_306_310_044;
    /// The launch position's liquidity: the most whose token amount over [LOWER_TICK, START_TICK] fits in
    /// SUPPLY. The tokens left over (21,584 of 10^27 base units) stay in this contract for good.
    uint128 public constant LIQUIDITY = 31_627_551_493_412_811_474_352;
    /// The price limits of a swap that may go all the way (TickMath.MIN_SQRT_PRICE + 1, MAX_SQRT_PRICE - 1).
    uint160 private constant MIN_LIMIT = 4_295_128_740;
    uint160 private constant MAX_LIMIT = 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341;
    /// The pool manager's mapping of pool states sits at this storage slot (StateLibrary.POOLS_SLOT).
    bytes32 private constant POOLS_SLOT = bytes32(uint256(6));

    uint8 private constant OP_ADD = 0;
    uint8 private constant OP_BUY = 1;
    uint8 private constant OP_SELL = 2;
    uint8 private constant OP_COLLECT = 3;
    uint8 private constant OP_QUOTE = 4;

    IMLDSA44Verifier public immutable verifier;
    /// @notice The vault that holds an agent's treasury, keyed by the agent's identity.
    IVeriqVaultDeposit public immutable vault;
    /// @notice The Uniswap v4 pool manager that holds every agent's pool.
    IPoolManagerV4 public immutable poolManager;

    struct Agent {
        AgentToken token;
        uint64 launchedAt;
        address creator;
        uint64 nonce; // signed acts so far; the next act signs this number
        bytes32 identity; // SHA-256 commitment of the agent's current ML-DSA-44 key
        address feeTo; // where collected tax goes; address(0): the agent's treasury in the vault
        uint16 taxBps; // creator tax on each buy and sell, fixed at launch
        address image; // the data contract that holds the picture; address(0) if none
        uint128 fees; // tax earned and not yet collected
        string name;
        string symbol;
        string profile;
    }

    /// An agent as agentAt and agentsFrom return it: the stored record plus its pool. The fields up to
    /// `profile` are in the order of version 2's Agent, so a reader of version 2 reads this too.
    struct AgentView {
        AgentToken token;
        uint64 launchedAt;
        address creator;
        uint64 nonce;
        bytes32 identity;
        uint256 ethReserve; // ETH in the launch position at the pool's current price
        uint256 tokenReserve; // tokens in the launch position at the pool's current price
        address feeTo;
        uint16 taxBps;
        address image;
        uint128 fees;
        string name;
        string symbol;
        string profile;
        uint160 sqrtPriceX96; // the pool's current price: sqrt(tokens per ETH) × 2^96
        bytes32 poolId;
    }

    Agent[] private _agents;
    /// @notice Agent number + 1 of the agent that has this identity, or had it before a change of key; 0 if
    /// none. An identity belongs to one agent for good.
    mapping(bytes32 identity => uint256) public agentOfIdentity;
    /// @notice Agent number + 1 of the agent with this ticker, 0 if none. Tickers are unique.
    mapping(bytes32 symbolHash => uint256) public agentOfSymbol;
    /// @notice Agent number + 1 of the agent whose token this is, 0 if none.
    mapping(address token => uint256) public agentOfToken;
    /// @notice Tax earned by all agents and not yet collected. This contract's claims on ETH in the pool
    /// manager are never below totalFees + platformFees.
    uint256 public totalFees;
    /// @notice Platform fee earned and not yet collected.
    uint256 public platformFees;
    /// @notice Where the platform fee goes: set at deployment; only this wallet can collect it or hand the
    /// role to another wallet.
    address public platformFeeTo;
    /// @notice The wallet the platform fee recipient has offered the role to, until that wallet accepts it;
    /// address(0) if none.
    address public pendingPlatformFeeTo;

    uint256 private _locked = 1;

    event AgentLaunched(
        uint256 indexed agentId, bytes32 indexed identity, address indexed creator, address token, string name, string symbol, uint16 taxBps, address feeTo
    );
    /// The agent's pool, opened at launch: its Uniswap v4 pool id.
    event PoolOpened(uint256 indexed agentId, bytes32 indexed poolId, address token);
    /// `eth` is what the buyer paid (tax included) or what the seller received (tax deducted). `trader` is
    /// the wallet for a trade through this contract, and the router (the pool manager's caller) for a
    /// trade made directly in the pool. The reserves are the launch position's after the trade.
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
    /// The platform fee on one trade in agent `agentId`'s pool, emitted just before its Trade (whose `fee`
    /// is the creator tax alone).
    event PlatformFee(uint256 indexed agentId, uint256 amount);
    event PlatformFeesCollected(address indexed to, uint256 amount);
    /// `next` is address(0) when an offer is withdrawn.
    event PlatformFeeToOffered(address indexed current, address indexed next);
    event PlatformFeeToChanged(address indexed previous, address indexed next);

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
    error NotPlatform();
    error NoCode();
    error BadHookAddress();
    error NotPoolManager();
    error NotLaunchpad();
    error UnknownPool();
    error TooLarge();
    /// How a simulated swap ended (quoteBuy, quoteSell): the balance delta, from this contract's side.
    error Quoted(int256 amount0, int256 amount1);

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    /// All three contracts must already be deployed: the verifier checks every signature, the vault holds
    /// the agents' treasuries and the pool manager holds the pools. The address this contract is deployed
    /// at must carry HOOK_FLAGS in its lowest 14 bits, and no other flag. `platformFeeTo_` is the platform
    /// fee recipient: whoever sends the deployment, the platform fee goes there.
    constructor(IMLDSA44Verifier verifier_, IVeriqVaultDeposit vault_, IPoolManagerV4 poolManager_, address platformFeeTo_) {
        if (address(verifier_).code.length == 0 || address(vault_).code.length == 0 || address(poolManager_).code.length == 0) revert NoCode();
        if (uint160(address(this)) & 0x3FFF != HOOK_FLAGS) revert BadHookAddress();
        if (platformFeeTo_ == address(0) || platformFeeTo_ == address(this) || platformFeeTo_ == address(vault_) || platformFeeTo_ == address(poolManager_)) revert BadFeeTo();
        verifier = verifier_;
        vault = vault_;
        poolManager = poolManager_;
        platformFeeTo = platformFeeTo_;
        emit PlatformFeeToChanged(address(0), platformFeeTo_);
    }

    /// Only the pool manager pays this contract (when it takes ETH out of the pool manager).
    receive() external payable onlyPoolManager {}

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

    /// @notice Launches an agent: creates its token, opens its pool with the whole supply as locked
    /// liquidity, and records the identity of `publicKey`, the tax, the fee recipient and the picture. ETH
    /// sent with the call buys in the new pool for the caller, with no tax and no platform fee (at most
    /// MAX_LAUNCH_BUY tokens, at least `minTokens`).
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
        a.feeTo = feeTo;
        a.taxBps = taxBps;
        a.name = name_;
        a.symbol = symbol_;
        a.profile = profile_;
        agentOfIdentity[identity] = id + 1;
        agentOfSymbol[symbolHash] = id + 1;
        agentOfToken[address(token)] = id + 1;
        emit AgentLaunched(id, identity, msg.sender, address(token), name_, symbol_, taxBps, feeTo);
        if (image.length != 0) {
            address pointer = _store(image);
            a.image = pointer;
            emit ImageUpdated(id, type(uint256).max, digest, pointer, imageHash);
        }

        // The pool: opened at the start price, then the whole supply goes in as one position. The pool
        // manager does not call this contract's hooks for calls this contract makes itself.
        PoolKey memory key = _key(address(token));
        poolManager.initialize(key, SQRT_PRICE_START);
        poolManager.unlock(abi.encode(OP_ADD, address(token), address(0), uint256(0), uint256(0)));
        emit PoolOpened(id, _poolId(key), address(token));

        if (msg.value != 0) {
            uint256 tokens = _buy(id, a, msg.value, minTokens, false);
            if (tokens > MAX_LAUNCH_BUY) revert LaunchBuyTooLarge();
        }
    }

    /* ---------- Trading through this contract ---------- */

    /// @notice Tokens that paying `ethIn` (tax and platform fee included) buys in agent `id`'s pool now. It
    /// simulates the swap and undoes it, so call it with eth_call; it changes nothing.
    function quoteBuy(uint256 id, uint256 ethIn) external returns (uint256 tokensOut) {
        Agent storage a = _agent(id);
        uint256 net = ethIn - _tax(ethIn, _cut(a));
        if (net == 0) return 0;
        (int256 amount0, int256 amount1) = _simulate(address(a.token), true, net);
        if (uint256(-amount0) != net) revert TooLarge();
        tokensOut = uint256(amount1);
    }

    /// @notice ETH that selling `tokensIn` in agent `id`'s pool pays now, after the tax and the platform fee.
    /// It simulates the swap and undoes it, so call it with eth_call; it changes nothing.
    function quoteSell(uint256 id, uint256 tokensIn) external returns (uint256 ethOut) {
        Agent storage a = _agent(id);
        if (tokensIn == 0) return 0;
        (int256 amount0, int256 amount1) = _simulate(address(a.token), false, tokensIn);
        if (uint256(-amount1) != tokensIn) revert InsufficientTokens();
        uint256 gross = uint256(amount0);
        ethOut = gross - _tax(gross, _cut(a));
    }

    /// @notice Buys agent `id`'s token in its pool with the ETH sent (tax and platform fee included); reverts if it would give
    /// fewer than `minTokens` or if the block is later than `deadline`.
    function buy(uint256 id, uint256 minTokens, uint64 deadline) external payable nonReentrant returns (uint256 tokensOut) {
        if (block.timestamp > deadline) revert Expired();
        tokensOut = _buy(id, _agent(id), msg.value, minTokens, true);
    }

    /// @notice Sells `tokensIn` of the caller's agent-`id` tokens in its pool for ETH, after the tax and the platform fee; reverts
    /// if it would pay less than `minEth` or if the block is later than `deadline`. No approval is needed.
    function sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline) external nonReentrant returns (uint256 ethOut) {
        if (block.timestamp > deadline) revert Expired();
        if (tokensIn == 0) revert ZeroAmount();
        Agent storage a = _agent(id);
        address token = address(a.token);
        (uint256 gross, uint256 fee) = abi.decode(poolManager.unlock(abi.encode(OP_SELL, token, msg.sender, tokensIn, _cut(a))), (uint256, uint256));
        ethOut = gross - fee;
        if (ethOut < minEth || ethOut == 0) revert Slippage();
        uint256 tax = _credit(id, a, fee);
        (uint256 ethReserve, uint256 tokenReserve) = _reserves(_sqrtPrice(token));
        emit Trade(id, msg.sender, false, ethOut, tokensIn, tax, ethReserve, tokenReserve);
        (bool ok,) = msg.sender.call{value: ethOut}("");
        if (!ok) revert TransferFailed();
    }

    function _buy(uint256 id, Agent storage a, uint256 ethIn, uint256 minTokens, bool taxed) private returns (uint256 tokensOut) {
        if (ethIn == 0) revert ZeroAmount();
        uint256 fee = taxed ? _tax(ethIn, _cut(a)) : 0;
        address token = address(a.token);
        tokensOut = abi.decode(poolManager.unlock(abi.encode(OP_BUY, token, msg.sender, ethIn, fee)), (uint256));
        if (tokensOut < minTokens || tokensOut == 0) revert Slippage();
        uint256 tax = _credit(id, a, fee);
        (uint256 ethReserve, uint256 tokenReserve) = _reserves(_sqrtPrice(token));
        emit Trade(id, msg.sender, true, ethIn, tokensOut, tax, ethReserve, tokenReserve);
    }

    /// Simulates a swap of `amountIn` (ETH if `zeroForOne`, else tokens) in the token's pool, with no tax, and
    /// returns its balance delta; the swap is undone.
    function _simulate(address token, bool zeroForOne, uint256 amountIn) private returns (int256 amount0, int256 amount1) {
        try poolManager.unlock(abi.encode(OP_QUOTE, token, address(0), amountIn, zeroForOne ? 1 : 0)) {
            revert BadData(); // unreachable: the simulation always reverts
        } catch (bytes memory reason) {
            if (reason.length != 68 || bytes4(reason) != Quoted.selector) {
                assembly ("memory-safe") {
                    revert(add(reason, 0x20), mload(reason))
                }
            }
            assembly ("memory-safe") {
                amount0 := mload(add(reason, 0x24))
                amount1 := mload(add(reason, 0x44))
            }
        }
    }

    /// @notice The pool manager calls this inside unlock, for the unlocks this contract starts. It adds the
    /// launch liquidity, makes this contract's own swaps (which the hook does not see: the pool manager skips
    /// a hook's own calls, so the tax and the platform fee are handled here), and pays out collected fees.
    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (uint8 op, address token, address account, uint256 amount, uint256 extra) = abi.decode(data, (uint8, address, address, uint256, uint256));
        if (op == OP_ADD) {
            (int256 delta,) = poolManager.modifyLiquidity(
                _key(token), ModifyLiquidityParams(LOWER_TICK, START_TICK, int256(uint256(LIQUIDITY)), bytes32(0)), ""
            );
            // The position is above the current tick's range: only tokens go in.
            if (_amount0(delta) != 0) revert BadData();
            _payTokens(token, address(this), uint256(-_amount1(delta)));
            return "";
        }
        if (op == OP_BUY) {
            // amount: the ETH paid; extra: the tax and platform fee kept from it, held as a claim on ETH in
            // the pool manager.
            uint256 net = amount - extra;
            int256 delta = poolManager.swap(_key(token), SwapParams(true, -int256(net), MIN_LIMIT), "");
            if (uint256(-_amount0(delta)) != net) revert TooLarge();
            uint256 tokensOut = uint256(_amount1(delta));
            poolManager.settle{value: amount}();
            if (extra != 0) poolManager.mint(address(this), 0, extra);
            poolManager.take(token, account, tokensOut);
            return abi.encode(tokensOut);
        }
        if (op == OP_SELL) {
            // amount: the tokens sold; extra: the agent's tax plus the platform fee, in basis points.
            int256 delta = poolManager.swap(_key(token), SwapParams(false, -int256(amount), MAX_LIMIT), "");
            if (uint256(-_amount1(delta)) != amount) revert InsufficientTokens();
            uint256 gross = uint256(_amount0(delta));
            uint256 fee = gross * extra / BPS;
            _payTokens(token, account, amount);
            poolManager.take(address(0), address(this), gross - fee);
            if (fee != 0) poolManager.mint(address(this), 0, fee);
            return abi.encode(gross, fee);
        }
        if (op == OP_COLLECT) {
            poolManager.burn(address(this), 0, amount);
            poolManager.take(address(0), address(this), amount);
            return "";
        }
        if (op == OP_QUOTE) {
            int256 delta = poolManager.swap(_key(token), SwapParams(extra == 1, -int256(amount), extra == 1 ? MIN_LIMIT : MAX_LIMIT), "");
            revert Quoted(_amount0(delta), _amount1(delta));
        }
        revert UnknownKind();
    }

    /// Pays `amount` of the token from `from` into the pool manager (sync, transfer, settle). The token lets
    /// this contract move any holder's tokens; it does so only for the seller's own sale.
    function _payTokens(address token, address from, uint256 amount) private {
        poolManager.sync(token);
        if (from == address(this)) {
            if (!AgentToken(token).transfer(address(poolManager), amount)) revert TransferFailed();
        } else {
            if (!AgentToken(token).transferFrom(from, address(poolManager), amount)) revert TransferFailed();
        }
        poolManager.settle();
    }

    /* ---------- The hook: trades made directly in the pool ---------- */

    /// Nobody else may open a pool with this hook: the pool manager skips this call for this contract's own
    /// initialize, so any call here comes from someone else.
    function beforeInitialize(address, PoolKey calldata, uint160) external view onlyPoolManager returns (bytes4) {
        revert NotLaunchpad();
    }

    /// When ETH is the swap's specified amount (an exact-ETH-in buy or an exact-ETH-out sell), the tax and
    /// the platform fee are taken here: the swap's amount changes by them, which the trader pays on top (buy)
    /// or does not receive (sell). Because they are taken on the whole amount, such a swap must fill in full:
    /// afterSwap refuses one that its price limit stopped early.
    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        view
        onlyPoolManager
        returns (bytes4, int256, uint24)
    {
        (, Agent storage a) = _agentOfPool(key);
        uint256 fee = _specifiedFee(params, uint16(_cut(a)));
        return (this.beforeSwap.selector, int256(fee) << 128, 0);
    }

    /// Records every swap in the pool: the tax and the platform fee are held as claims on ETH in the pool
    /// manager. When ETH is the unspecified amount (an exact-ETH-out buy or an exact-ETH-in sell), they are
    /// taken here, out of the ETH the trader pays (buy) or receives (sell).
    function afterSwap(address sender, PoolKey calldata key, SwapParams calldata params, int256 delta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        (uint256 id, Agent storage a) = _agentOfPool(key);
        uint256 t = _cut(a); // the tax plus the platform fee, in basis points
        bool exactIn = params.amountSpecified < 0;
        int256 amount0 = _amount0(delta); // the pool's ETH, from the trader's side, before the tax
        int256 amount1 = _amount1(delta);
        uint256 fee;
        uint256 afterFee; // the part of `fee` this call returns
        uint256 eth;
        uint256 tokens;
        if (params.zeroForOne) {
            // A buy: the trader pays ETH into the pool and receives tokens.
            uint256 ethIn = uint256(-amount0);
            tokens = uint256(amount1);
            if (exactIn) {
                fee = _specifiedFee(params, uint16(t));
                // A partial fill (a price limit stopped the swap) would pay the cut on ETH it never swapped.
                if (ethIn + fee != uint256(-params.amountSpecified)) revert TooLarge();
            } else {
                fee = afterFee = _ceilDiv(ethIn * t, BPS - t); // `fee` is t of the total paid, ethIn + fee
            }
            eth = ethIn + fee;
        } else {
            // A sell: the trader pays tokens into the pool and receives ETH.
            uint256 ethOut = uint256(amount0);
            tokens = uint256(-amount1);
            if (exactIn) {
                fee = afterFee = ethOut * t / BPS;
            } else {
                fee = _specifiedFee(params, uint16(t));
                // As for a buy: the pool must pay all the ETH asked for plus the cut, or nothing happens.
                if (ethOut != uint256(params.amountSpecified) + fee) revert InsufficientTokens();
            }
            if (ethOut < fee) revert InsufficientTokens();
            eth = ethOut - fee;
        }
        if (fee > uint256(uint128(type(int128).max))) revert TooLarge();
        // The hook's share of the swap (the delta it returns, and the one beforeSwap returned) is credited
        // to this contract once this call returns; minting a claim of the same amount settles it.
        if (fee != 0) poolManager.mint(address(this), 0, fee);
        uint256 tax = _credit(id, a, fee);
        (uint256 ethReserve, uint256 tokenReserve) = _reserves(_sqrtPrice(key.currency1));
        emit Trade(id, sender, params.zeroForOne, eth, tokens, tax, ethReserve, tokenReserve);
        return (this.afterSwap.selector, int128(int256(afterFee)));
    }

    /// The cut (tax plus platform fee, at rate t) on a swap whose specified amount is ETH, from that amount;
    /// 0 when the specified amount is the token's. Exact ETH in: t of it. Exact ETH out: the cut that makes
    /// the trader's amount 1 - t of the pool's output, rounded up.
    function _specifiedFee(SwapParams calldata params, uint16 t) private pure returns (uint256 fee) {
        bool exactIn = params.amountSpecified < 0;
        if (t == 0 || params.zeroForOne != exactIn) return 0;
        uint256 amount = exactIn ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        fee = exactIn ? amount * t / BPS : _ceilDiv(amount * t, BPS - t);
        if (fee > uint256(uint128(type(int128).max))) revert TooLarge();
    }

    /// The agent whose pool this is. Only this contract opens pools with this hook, so the check is a
    /// safeguard.
    function _agentOfPool(PoolKey calldata key) private view returns (uint256 id, Agent storage a) {
        uint256 n = agentOfToken[key.currency1];
        if (n == 0 || key.currency0 != address(0) || key.fee != POOL_FEE || key.tickSpacing != TICK_SPACING || key.hooks != address(this)) {
            revert UnknownPool();
        }
        id = n - 1;
        a = _agents[id];
    }

    function _tax(uint256 amount, uint256 taxBps) private pure returns (uint256) {
        return amount * taxBps / BPS;
    }

    /// The rate of the cut on agent `a`'s trades: its creator tax plus the platform fee, in basis points.
    function _cut(Agent storage a) private view returns (uint256) {
        return uint256(a.taxBps) + PLATFORM_FEE_BPS;
    }

    /// Splits a trade's cut `fee` (taken at _cut(a)) between the platform fee, PLATFORM_FEE_BPS of the
    /// rate's share rounded down, and the agent's tax, the rest, and records both. Returns the tax.
    function _credit(uint256 id, Agent storage a, uint256 fee) private returns (uint256 tax) {
        if (fee == 0) return 0;
        uint256 platform = fee * PLATFORM_FEE_BPS / _cut(a);
        tax = fee - platform;
        if (tax != 0) {
            a.fees += uint128(tax);
            totalFees += tax;
        }
        if (platform != 0) {
            platformFees += platform;
            emit PlatformFee(id, platform);
        }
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
        poolManager.unlock(abi.encode(OP_COLLECT, address(0), address(0), amount, uint256(0)));
        if (to == address(0)) {
            vault.deposit{value: amount}(identity);
        } else {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        }
    }

    /* ---------- The platform fee ---------- */

    /// @notice Pays the platform fee collected so far to the platform fee recipient. Only that wallet can
    /// call it.
    function collectPlatformFees() external nonReentrant returns (uint256 amount) {
        address to = platformFeeTo;
        if (msg.sender != to) revert NotPlatform();
        amount = platformFees;
        if (amount == 0) revert ZeroAmount();
        platformFees = 0;
        emit PlatformFeesCollected(to, amount);
        poolManager.unlock(abi.encode(OP_COLLECT, address(0), address(0), amount, uint256(0)));
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice The platform fee recipient offers the role to `next`, which takes it with acceptPlatformFeeTo;
    /// until then nothing changes. address(0) withdraws an offer. A later offer replaces an earlier one.
    function offerPlatformFeeTo(address next) external {
        if (msg.sender != platformFeeTo) revert NotPlatform();
        if (next == address(this) || next == address(vault) || next == address(poolManager)) revert BadFeeTo();
        pendingPlatformFeeTo = next;
        emit PlatformFeeToOffered(msg.sender, next);
    }

    /// @notice The wallet offered the role takes it: from now on the platform fee, the uncollected part
    /// included, goes to it.
    function acceptPlatformFeeTo() external {
        if (msg.sender != pendingPlatformFeeTo) revert NotPlatform();
        emit PlatformFeeToChanged(platformFeeTo, msg.sender);
        platformFeeTo = msg.sender;
        pendingPlatformFeeTo = address(0);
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

    function agentAt(uint256 id) external view returns (AgentView memory) {
        return _view(_agent(id));
    }

    /// @notice Up to `count` agents starting at number `start`.
    function agentsFrom(uint256 start, uint256 count) external view returns (AgentView[] memory list) {
        uint256 n = _agents.length;
        uint256 end = start >= n ? start : n - start < count ? n : start + count;
        list = new AgentView[](end - start);
        for (uint256 i; i < list.length; i++) {
            list[i] = _view(_agents[start + i]);
        }
    }

    /// @notice Agent `id`'s pool: its Uniswap v4 pool key (ETH, the token, no LP fee, TICK_SPACING, this hook).
    function poolKeyOf(uint256 id) external view returns (PoolKey memory) {
        return _key(address(_agent(id).token));
    }

    /// @notice Agent `id`'s Uniswap v4 pool id.
    function poolIdOf(uint256 id) external view returns (bytes32) {
        return _poolId(_key(address(_agent(id).token)));
    }

    /// @notice Agent `id`'s pool now: its price (sqrt(tokens per ETH) × 2^96) and the ETH and tokens in the
    /// launch position at that price.
    function poolOf(uint256 id) external view returns (uint160 sqrtPriceX96, uint256 ethReserve, uint256 tokenReserve) {
        sqrtPriceX96 = _sqrtPrice(address(_agent(id).token));
        (ethReserve, tokenReserve) = _reserves(sqrtPriceX96);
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

    function _view(Agent storage a) private view returns (AgentView memory v) {
        address token = address(a.token);
        v.token = a.token;
        v.launchedAt = a.launchedAt;
        v.creator = a.creator;
        v.nonce = a.nonce;
        v.identity = a.identity;
        v.sqrtPriceX96 = _sqrtPrice(token);
        (v.ethReserve, v.tokenReserve) = _reserves(v.sqrtPriceX96);
        v.feeTo = a.feeTo;
        v.taxBps = a.taxBps;
        v.image = a.image;
        v.fees = a.fees;
        v.name = a.name;
        v.symbol = a.symbol;
        v.profile = a.profile;
        v.poolId = _poolId(_key(token));
    }

    function _agent(uint256 id) private view returns (Agent storage) {
        if (id >= _agents.length) revert UnknownAgent();
        return _agents[id];
    }

    function _key(address token) private view returns (PoolKey memory) {
        return PoolKey(address(0), token, POOL_FEE, TICK_SPACING, address(this));
    }

    /// PoolIdLibrary.toId: keccak256 of the key's five words.
    function _poolId(PoolKey memory key) private pure returns (bytes32) {
        return keccak256(abi.encode(key));
    }

    /// The pool's current price, read from the pool manager's storage (slot0's lowest 160 bits).
    function _sqrtPrice(address token) private view returns (uint160) {
        bytes32 slot = keccak256(abi.encodePacked(_poolId(_key(token)), POOLS_SLOT));
        return uint160(uint256(poolManager.extsload(slot)));
    }

    /// The ETH and tokens in the launch position at price `sqrtPriceX96` (Uniswap's amount formulas for
    /// [LOWER_TICK, START_TICK], rounded down).
    function _reserves(uint160 sqrtPriceX96) private pure returns (uint256 ethReserve, uint256 tokenReserve) {
        uint256 p = sqrtPriceX96;
        if (p > SQRT_PRICE_START) p = SQRT_PRICE_START;
        if (p < SQRT_PRICE_LOWER) p = SQRT_PRICE_LOWER;
        uint256 lq = uint256(LIQUIDITY) << 96;
        ethReserve = lq / p - lq / SQRT_PRICE_START;
        tokenReserve = (uint256(LIQUIDITY) * (p - SQRT_PRICE_LOWER)) >> 96;
    }

    function _amount0(int256 delta) private pure returns (int256) {
        return delta >> 128;
    }

    function _amount1(int256 delta) private pure returns (int256) {
        return int256(int128(delta));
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

    /// A fee recipient cannot be this contract, the vault or the pool manager: none of them accepts a plain
    /// payment from here (the agent's treasury in the vault is chosen with the zero address).
    function _checkFeeTo(address feeTo) private view {
        if (feeTo == address(this) || feeTo == address(vault) || feeTo == address(poolManager)) revert BadFeeTo();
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
