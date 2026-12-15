// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title IMeterraFundingSource
/// @notice Backup funding for one Meterra vault. When an agent opens a job the vault cannot fully cover,
///         the vault asks its sources for the shortfall; money that comes back to the vault repays them.
///         A source borrows only for its own vault and only within the limits its owner (the vault's
///         owner) set. The vault never trusts a source's return values for money: it checks its balance.
interface IMeterraFundingSource {
    /// @notice The vault this source funds. It is the only address that may call `draw`.
    function vault() external view returns (address);

    /// @notice Sends up to `amount` USDG to the vault, within the source's limits. Returns what it sent.
    ///         Sends nothing, rather than reverting, when it has no room.
    function draw(uint256 amount) external returns (uint256 sent);

    /// @notice How much the source could send right now.
    function room() external view returns (uint256);

    /// @notice How much the source wants back now to repay its lender.
    function owed() external view returns (uint256);

    /// @notice Vault money that must not be spent because a repayment falls due soon.
    function reserved() external view returns (uint256);

    /// @notice Repays the lender with the USDG the source holds, and returns anything left to the vault.
    function settle() external;
}
