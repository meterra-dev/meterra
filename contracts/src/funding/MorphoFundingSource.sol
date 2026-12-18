// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IMeterraFundingSource} from "../interfaces/IMeterraFundingSource.sol";
import {IMorpho, IMorphoOracle, MarketParams} from "../interfaces/IMorpho.sol";

interface IMorphoIrm {
    function borrowRateView(MarketParams memory marketParams, IMorpho.Market memory market)
        external
        view
        returns (uint256);
}

interface IMeterraVaultView {
    function owner() external view returns (address);
    function usdg() external view returns (IERC20);
}

/// @title MorphoFundingSource
/// @notice Backup funding for one Meterra vault from one Morpho Blue market. The Morpho position belongs to
///         this contract, not to the owner's wallet, so no Morpho authorization is ever granted: the owner
///         posts collateral here, the vault borrows USDG against it when an agent needs more than the vault
///         holds, and money that comes back to the vault repays the loan.
/// @dev Limits the owner sets, enforced on every draw:
///      - `cap`: the most this source may owe;
///      - `maxLtvBps`: the highest loan-to-value it borrows up to, always below the market's liquidation LTV.
///      Only the vault can draw, and only to itself. Only the vault's owner can take collateral out or change
///      the limits. Anyone can add collateral or trigger repayment, which can only lower the debt.
contract MorphoFundingSource is IMeterraFundingSource, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant WAD = 1e18;
    uint256 private constant ORACLE_PRICE_SCALE = 1e36;
    uint256 private constant VIRTUAL_SHARES = 1e6;
    uint256 private constant VIRTUAL_ASSETS = 1;
    /// @notice The highest share of the market's liquidation LTV the owner may borrow up to (95%).
    uint256 public constant MAX_LTV_SHARE_OF_LLTV_BPS = 9_500;

    IMorpho public immutable MORPHO;
    address public immutable VAULT;
    IERC20 public immutable USDG;
    IERC20 public immutable COLLATERAL;
    bytes32 public immutable MARKET_ID;

    address private immutable _oracle;
    address private immutable _irm;
    uint256 private immutable _lltv;

    /// @notice The most this source may owe, in USDG base units.
    uint128 public cap;
    /// @notice The loan-to-value this source borrows up to, in basis points of the collateral's value.
    uint16 public maxLtvBps;

    event Drawn(uint256 amount, uint256 debt);
    event Repaid(uint256 amount, uint256 debt);
    event ReturnedToVault(uint256 amount);
    event CollateralAdded(address indexed from, uint256 amount);
    event CollateralWithdrawn(address indexed to, uint256 amount);
    event LimitsSet(uint128 cap, uint16 maxLtvBps);

    error NotVault();
    error NotOwner();
    error WrongLoanToken();
    error MarketNotFound();
    error LtvTooHigh(uint16 maxLtvBps, uint256 limitBps);
    error ZeroAmount();
    error ZeroAddress();
    error WouldExceedLtv();

    modifier onlyOwner() {
        _checkOwner();
        _;
    }

    function _checkOwner() private view {
        if (msg.sender != IMeterraVaultView(VAULT).owner()) revert NotOwner();
    }

    constructor(IMorpho morpho, address vault_, MarketParams memory params, uint128 cap_, uint16 maxLtvBps_) {
        if (address(morpho) == address(0) || vault_ == address(0)) revert ZeroAddress();
        IERC20 usdg = IMeterraVaultView(vault_).usdg();
        if (params.loanToken != address(usdg)) revert WrongLoanToken();
        // forge-lint: disable-next-line(asm-keccak256)
        bytes32 id = keccak256(abi.encode(params));
        if (morpho.market(id).lastUpdate == 0) revert MarketNotFound();

        MORPHO = morpho;
        VAULT = vault_;
        USDG = usdg;
        COLLATERAL = IERC20(params.collateralToken);
        MARKET_ID = id;
        _oracle = params.oracle;
        _irm = params.irm;
        _lltv = params.lltv;
        _setLimits(cap_, maxLtvBps_);
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    function vault() external view returns (address) {
        return VAULT;
    }

    function marketParams() public view returns (MarketParams memory) {
        return MarketParams({loanToken: address(USDG), collateralToken: address(COLLATERAL), oracle: _oracle, irm: _irm, lltv: _lltv});
    }

    /// @notice The market's liquidation LTV in basis points.
    function lltvBps() public view returns (uint256) {
        return _lltv / 1e14;
    }

    /// @notice What this source owes Morpho right now, interest included up to this block.
    function debt() public view returns (uint256) {
        IMorpho.Market memory m = _expectedMarket();
        return _toAssetsUp(MORPHO.position(MARKET_ID, address(this)).borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
    }

    /// @notice Collateral held in the Morpho position.
    function collateral() public view returns (uint256) {
        return MORPHO.position(MARKET_ID, address(this)).collateral;
    }

    /// @notice The collateral's value in USDG base units at the oracle price.
    function collateralValue() public view returns (uint256) {
        return _mulDivDown(collateral(), IMorphoOracle(_oracle).price(), ORACLE_PRICE_SCALE);
    }

    function room() public view returns (uint256) {
        IMorpho.Market memory m = _expectedMarket();
        uint256 owedNow = debt();
        if (owedNow >= cap) return 0;
        uint256 byCap = cap - owedNow;
        uint256 maxBorrow = collateralValue() * maxLtvBps / 10_000;
        uint256 byLtv = maxBorrow > owedNow ? maxBorrow - owedNow : 0;
        uint256 liquidity = m.totalSupplyAssets > m.totalBorrowAssets ? m.totalSupplyAssets - m.totalBorrowAssets : 0;
        return _min(byCap, _min(byLtv, liquidity));
    }

    function owed() external view returns (uint256) {
        return debt();
    }

    /// @notice Morpho loans can be repaid at any time, so nothing has to be held back in the vault.
    function reserved() external pure returns (uint256) {
        return 0;
    }

    /// @notice The position at a glance, for the dashboard.
    function status()
        external
        view
        returns (
            uint256 collateralAmount,
            uint256 value,
            uint256 owedNow,
            uint256 ltvBps,
            uint256 maxLtv,
            uint256 liquidationLtv,
            uint256 capNow,
            uint256 roomNow
        )
    {
        collateralAmount = collateral();
        value = collateralValue();
        owedNow = debt();
        ltvBps = value == 0 ? (owedNow == 0 ? 0 : type(uint256).max) : owedNow * 10_000 / value;
        maxLtv = maxLtvBps;
        liquidationLtv = lltvBps();
        capNow = cap;
        roomNow = room();
    }

    // ------------------------------------------------------------------------------------------------
    // Vault
    // ------------------------------------------------------------------------------------------------

    function draw(uint256 amount) external nonReentrant returns (uint256 sent) {
        if (msg.sender != VAULT) revert NotVault();
        MarketParams memory params = marketParams();
        MORPHO.accrueInterest(params);
        sent = _min(amount, room());
        if (sent == 0) return 0;
        MORPHO.borrow(params, sent, 0, address(this), VAULT);
        emit Drawn(sent, debt());
    }

    /// @notice Repays Morpho with the USDG this contract holds (the vault sends it), and returns any extra
    ///         to the vault. Anyone may call it: it can only lower the debt.
    function settle() external nonReentrant {
        MarketParams memory params = marketParams();
        MORPHO.accrueInterest(params);
        uint256 held = USDG.balanceOf(address(this));
        uint128 shares = MORPHO.position(MARKET_ID, address(this)).borrowShares;
        if (shares > 0 && held > 0) {
            uint256 owedNow = debt();
            USDG.forceApprove(address(MORPHO), held);
            uint256 repaid;
            if (held >= owedNow) {
                (repaid,) = MORPHO.repay(params, 0, shares, address(this), "");
            } else {
                (repaid,) = MORPHO.repay(params, held, 0, address(this), "");
            }
            USDG.forceApprove(address(MORPHO), 0);
            emit Repaid(repaid, debt());
        }
        uint256 rest = USDG.balanceOf(address(this));
        if (rest > 0) {
            USDG.safeTransfer(VAULT, rest);
            emit ReturnedToVault(rest);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Collateral and limits
    // ------------------------------------------------------------------------------------------------

    /// @notice Adds collateral from the caller to this source's Morpho position.
    function addCollateral(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        COLLATERAL.safeTransferFrom(msg.sender, address(this), amount);
        COLLATERAL.forceApprove(address(MORPHO), amount);
        MORPHO.supplyCollateral(marketParams(), amount, address(this), "");
        emit CollateralAdded(msg.sender, amount);
    }

    /// @notice Takes collateral out to `to`. While anything is owed, what stays must keep the position at or
    ///         under the owner's own LTV limit, not just Morpho's liquidation line.
    function withdrawCollateral(uint256 amount, address to) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        MarketParams memory params = marketParams();
        MORPHO.accrueInterest(params);
        MORPHO.withdrawCollateral(params, amount, address(this), to);
        uint256 owedNow = debt();
        if (owedNow > 0 && owedNow * 10_000 > collateralValue() * maxLtvBps) revert WouldExceedLtv();
        emit CollateralWithdrawn(to, amount);
    }

    function setLimits(uint128 cap_, uint16 maxLtvBps_) external onlyOwner {
        _setLimits(cap_, maxLtvBps_);
    }

    /// @notice Recovers tokens sent here by mistake. USDG goes back to the vault through `settle`.
    function rescue(IERC20 token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (address(token) == address(USDG)) revert WrongLoanToken();
        token.safeTransfer(to, amount);
    }

    // ------------------------------------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------------------------------------

    function _setLimits(uint128 cap_, uint16 maxLtvBps_) private {
        uint256 limit = lltvBps() * MAX_LTV_SHARE_OF_LLTV_BPS / 10_000;
        if (maxLtvBps_ == 0 || maxLtvBps_ > limit) revert LtvTooHigh(maxLtvBps_, limit);
        cap = cap_;
        maxLtvBps = maxLtvBps_;
        emit LimitsSet(cap_, maxLtvBps_);
    }

    /// @dev The market's totals with interest accrued to this block, as Morpho's own accrueInterest would
    ///      leave them (MorphoBalancesLib.expectedMarketBalances, borrow side).
    function _expectedMarket() private view returns (IMorpho.Market memory m) {
        m = MORPHO.market(MARKET_ID);
        uint256 elapsed = block.timestamp - m.lastUpdate;
        if (elapsed == 0 || m.totalBorrowAssets == 0 || _irm == address(0)) return m;
        uint256 rate = IMorphoIrm(_irm).borrowRateView(marketParams(), m);
        uint256 interest = _wMulDown(m.totalBorrowAssets, _wTaylorCompounded(rate, elapsed));
        m.totalBorrowAssets += SafeCast.toUint128(interest);
        m.totalSupplyAssets += SafeCast.toUint128(interest);
    }

    /// @dev Morpho's MathLib.wTaylorCompounded: e^(x*n) - 1 to the third term.
    function _wTaylorCompounded(uint256 x, uint256 n) private pure returns (uint256) {
        uint256 first = x * n;
        uint256 second = _mulDivDown(first, first, 2 * WAD);
        uint256 third = _mulDivDown(second, first, 3 * WAD);
        return first + second + third;
    }

    function _wMulDown(uint256 x, uint256 y) private pure returns (uint256) {
        return _mulDivDown(x, y, WAD);
    }

    /// @dev Morpho's SharesMathLib.toAssetsUp: what `shares` of borrow are worth, rounded against the borrower.
    function _toAssetsUp(uint256 shares, uint256 totalAssets, uint256 totalShares) private pure returns (uint256) {
        return _mulDivUp(shares, totalAssets + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES);
    }

    function _mulDivDown(uint256 x, uint256 y, uint256 d) private pure returns (uint256) {
        return (x * y) / d;
    }

    function _mulDivUp(uint256 x, uint256 y, uint256 d) private pure returns (uint256) {
        return (x * y + (d - 1)) / d;
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}
