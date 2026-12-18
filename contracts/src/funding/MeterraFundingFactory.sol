// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMorpho, MarketParams} from "../interfaces/IMorpho.sol";
import {IPriorsPool, IPriorsSeatVault} from "../interfaces/IPriorsPool.sol";
import {MorphoFundingSource} from "./MorphoFundingSource.sol";
import {PriorsFundingSource} from "./PriorsFundingSource.sol";

interface IVaultOwnerOf {
    function owner() external view returns (address);
}

/// @title MeterraFundingFactory
/// @notice Creates backup funding sources for Meterra vaults. Only a vault's owner can create one for it,
///         and a source does nothing until the owner plugs it in with `setFundingSources` on the vault.
///         It has no admin and holds nothing.
contract MeterraFundingFactory {
    using SafeERC20 for IERC20;

    IMorpho public immutable MORPHO;
    IPriorsPool public immutable PRIORS_POOL;
    /// @notice Priors' SeatVaultV5, for lines backed by the owner's own $PRIORS.
    IPriorsSeatVault public immutable PRIORS_SEAT_VAULT;

    mapping(address vault => address[]) private _sourcesOf;

    event MorphoSourceCreated(address indexed vault, address indexed source, bytes32 indexed marketId);
    event PriorsSourceCreated(address indexed vault, address indexed source, uint256 indexed agentId);

    error NotVaultOwner();

    constructor(IMorpho morpho, IPriorsPool priorsPool, IPriorsSeatVault priorsSeatVault) {
        MORPHO = morpho;
        PRIORS_POOL = priorsPool;
        PRIORS_SEAT_VAULT = priorsSeatVault;
    }

    /// @notice Sources created for `vault`, oldest first. Being listed does not mean the vault uses it.
    function sourcesOf(address vault) external view returns (address[] memory) {
        return _sourcesOf[vault];
    }

    /// @notice Creates a Morpho source for `vault` and, if `collateralAmount` is not zero, posts that much
    ///         of the market's collateral from the caller (approve this factory for it first).
    function createMorphoSource(
        address vault,
        MarketParams calldata params,
        uint128 cap,
        uint16 maxLtvBps,
        uint256 collateralAmount
    ) external returns (MorphoFundingSource source) {
        if (msg.sender != IVaultOwnerOf(vault).owner()) revert NotVaultOwner();
        source = new MorphoFundingSource(MORPHO, vault, params, cap, maxLtvBps);
        _sourcesOf[vault].push(address(source));
        if (collateralAmount > 0) {
            IERC20 token = IERC20(params.collateralToken);
            token.safeTransferFrom(msg.sender, address(this), collateralAmount);
            token.forceApprove(address(source), collateralAmount);
            source.addCollateral(collateralAmount);
        }
        emit MorphoSourceCreated(vault, address(source), source.MARKET_ID());
    }

    /// @notice Creates a Priors source for `vault` drawing on agent `agentId`'s line. It can borrow only once
    ///         the identity's owner names it as the agent's delegate on the Priors pool.
    /// @param seatLine True when the line is backed by the owner's own $PRIORS on SeatVaultV5.
    function createPriorsSource(
        address vault,
        uint256 agentId,
        bool seatLine,
        uint128 cap,
        uint64 term,
        uint64 repayWindow
    ) external returns (PriorsFundingSource source) {
        if (msg.sender != IVaultOwnerOf(vault).owner()) revert NotVaultOwner();
        source = new PriorsFundingSource(
            PRIORS_POOL,
            vault,
            agentId,
            seatLine ? PRIORS_SEAT_VAULT : IPriorsSeatVault(address(0)),
            cap,
            term,
            repayWindow
        );
        _sourcesOf[vault].push(address(source));
        emit PriorsSourceCreated(vault, address(source), agentId);
    }
}
