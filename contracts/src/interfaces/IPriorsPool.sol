// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The subset of the Priors credit pool (priors-agents/priors, src/CreditPoolV2.sol) Meterra uses.
///         The structs match the pool's own layout field for field, so their ABI encoding is the same.
interface IPriorsPool {
    enum LoanStatus {
        None,
        Active,
        Repaid,
        Defaulted
    }

    struct Agent {
        bool enrolled;
        bool isRoot;
        bool defaulted;
        bool frozen;
        bool importedFromV1;
        uint64 enrolledAt;
        uint64 lastBorrowAt;
        uint64 lastRepayAt;
        uint256 sponsor;
        uint256 delegatedIn;
        uint256 delegatedOut;
        uint256 principalOut;
        uint256 activeLoans;
        uint256 premiumBps;
        uint256 premiumCap;
        uint256 loansRepaid;
        uint256 volumeRepaid;
        uint256 feesPaid;
        uint256 recourseHonored;
        uint256 childrenDefaulted;
        uint256 qualifiedRepaid;
        uint256 dollarSecondsRepaid;
    }

    struct Loan {
        uint256 agentId;
        uint256 sponsorId;
        uint256 principal;
        uint256 fee;
        uint256 sponsorCut;
        uint256 reserveCut;
        uint256 premium;
        address owner;
        uint64 issuedAt;
        uint64 dueAt;
        uint64 defaultableAt;
        uint64 minScoreTerm;
        uint64 closedAt;
        LoanStatus status;
    }

    struct Params {
        uint256 minLoan;
        uint256 maxLoan;
        uint64 minTerm;
        uint64 maxTerm;
        uint64 grace;
        uint64 minScoreTerm;
        uint256 feeBps;
        uint256 sponsorFeeBps;
        uint256 protocolFeeBps;
        uint256 minStake;
        uint256 maxUtilizationBps;
        uint256 keeperBounty;
    }

    function usdg() external view returns (address);
    function borrow(uint256 agentId, uint256 amount, uint64 term, address to, uint256 maxFee)
        external
        returns (uint256 loanId);
    function repay(uint256 loanId, uint256 expectedAgentId, uint256 maxDue) external;
    function quoteFee(uint256 agentId, uint256 principal, uint64 term)
        external
        view
        returns (uint256 fee, uint256 sponsorCut, uint256 reserveCut, uint256 premium);
    function isController(uint256 id, address who) external view returns (bool);
    function getParams() external view returns (Params memory);
    function getAgent(uint256 id) external view returns (Agent memory);
    function getLoan(uint256 loanId) external view returns (Loan memory);
    function poolLiquidity() external view returns (uint256);
    function totalPrincipalOut() external view returns (uint256);
    function totalAssets() external view returns (uint256);
    function pausedUntil() external view returns (uint256);

    // Used by the dashboard, not by the sources.
    function nonces(uint256 agentId) external view returns (uint256);
    function delegateOf(uint256 agentId) external view returns (address);
    function setDelegate(uint256 id, address delegate) external;
}

/// @notice Priors' SeatVaultV5: a line backed by the owner's own $PRIORS is raised by `refresh` before a borrow.
interface IPriorsSeatVault {
    function refresh(uint256 id) external;
    /// @notice Records the pool delegate of agent `id`; V5 lends to it 24 hours later. Anyone may call it.
    function noteDelegate(uint256 id) external;
}
