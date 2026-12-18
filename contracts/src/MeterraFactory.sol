// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMeterraFactory} from "./interfaces/IMeterraFactory.sol";
import {MeterraVault} from "./MeterraVault.sol";
import {MeterraVaultDeployer} from "./MeterraVaultDeployer.sol";

/// @title MeterraFactory
/// @notice Creates owner-controlled budget vaults and holds the protocol settings they read.
/// @dev The admin can change who settles jobs and where fees go, and the fee itself up to a hard cap of
///      1%. The admin has no access to any vault's funds, policies, agents or destinations.
contract MeterraFactory is IMeterraFactory {
    /// @notice Hard cap on the protocol fee: 1% of delivered compute.
    uint16 public constant MAX_FEE_BPS = 100;

    /// @notice The settlement token, USDG on Robinhood Chain.
    IERC20 public immutable usdg;

    /// @notice Holds the vault code, so this contract stays under the size limit. Created with the factory.
    MeterraVaultDeployer public immutable vaultDeployer;

    address public admin;
    address public pendingAdmin;

    /// @inheritdoc IMeterraFactory
    address public settler;
    /// @inheritdoc IMeterraFactory
    address public feeCollector;
    /// @inheritdoc IMeterraFactory
    uint16 public feeBps;

    /// @notice True for every vault this factory created.
    mapping(address vault => bool) public isVault;
    mapping(address owner => address[]) private _vaultsOf;
    address[] private _allVaults;

    event VaultCreated(address indexed owner, address indexed vault, uint256 index);
    event SettlerSet(address indexed settler);
    event FeeCollectorSet(address indexed feeCollector);
    event FeeBpsSet(uint16 feeBps);
    event AdminTransferStarted(address indexed currentAdmin, address indexed pendingAdmin);
    event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);

    error NotAdmin();
    error NotPendingAdmin();
    error ZeroAddress();
    error FeeTooHigh(uint16 feeBps, uint16 maxFeeBps);

    modifier onlyAdmin() {
        _checkAdmin();
        _;
    }

    function _checkAdmin() private view {
        if (msg.sender != admin) revert NotAdmin();
    }

    constructor(IERC20 usdg_, address admin_, address settler_, address feeCollector_, uint16 feeBps_) {
        if (address(usdg_) == address(0) || admin_ == address(0) || feeCollector_ == address(0)) {
            revert ZeroAddress();
        }
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_, MAX_FEE_BPS);
        usdg = usdg_;
        vaultDeployer = new MeterraVaultDeployer();
        admin = admin_;
        settler = settler_;
        feeCollector = feeCollector_;
        feeBps = feeBps_;
        emit AdminTransferred(address(0), admin_);
        emit SettlerSet(settler_);
        emit FeeCollectorSet(feeCollector_);
        emit FeeBpsSet(feeBps_);
    }

    /// @notice Creates a new budget vault owned by `owner`.
    /// @dev Anyone can create a vault for any owner; only that owner can ever use or withdraw from it.
    function createVault(address owner) external returns (MeterraVault vault) {
        MeterraVault.Setup memory empty;
        vault = _create(owner, empty);
    }

    /// @notice Creates a vault for the caller that starts with limits, marketplaces and GPUs already set,
    ///         so it is ready to use once it is funded and an agent is added.
    function createVaultWithSetup(MeterraVault.Setup calldata setup) external returns (MeterraVault vault) {
        vault = _create(msg.sender, setup);
    }

    function _create(address owner, MeterraVault.Setup memory setup) private returns (MeterraVault vault) {
        if (owner == address(0)) revert ZeroAddress();
        vault = vaultDeployer.deploy(usdg, owner, setup);
        isVault[address(vault)] = true;
        _vaultsOf[owner].push(address(vault));
        _allVaults.push(address(vault));
        emit VaultCreated(owner, address(vault), _allVaults.length - 1);
    }

    /// @notice Vaults created for `owner`, oldest first.
    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }

    /// @notice Number of vaults this factory has created.
    function vaultCount() external view returns (uint256) {
        return _allVaults.length;
    }

    /// @notice Vault at `index` in creation order.
    function vaultAt(uint256 index) external view returns (address) {
        return _allVaults[index];
    }

    function setSettler(address settler_) external onlyAdmin {
        settler = settler_;
        emit SettlerSet(settler_);
    }

    function setFeeCollector(address feeCollector_) external onlyAdmin {
        if (feeCollector_ == address(0)) revert ZeroAddress();
        feeCollector = feeCollector_;
        emit FeeCollectorSet(feeCollector_);
    }

    function setFeeBps(uint16 feeBps_) external onlyAdmin {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_, MAX_FEE_BPS);
        feeBps = feeBps_;
        emit FeeBpsSet(feeBps_);
    }

    function transferAdmin(address newAdmin) external onlyAdmin {
        pendingAdmin = newAdmin;
        emit AdminTransferStarted(admin, newAdmin);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotPendingAdmin();
        emit AdminTransferred(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }
}
