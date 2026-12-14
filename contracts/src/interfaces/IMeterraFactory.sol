// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice The settings every Meterra vault reads from the factory that created it.
interface IMeterraFactory {
    /// @notice Address allowed to settle closed jobs and collect the protocol fee.
    function settler() external view returns (address);

    /// @notice Address that receives protocol fees.
    function feeCollector() external view returns (address);

    /// @notice Protocol fee on delivered compute, in basis points. Never above MAX_FEE_BPS.
    function feeBps() external view returns (uint16);
}
