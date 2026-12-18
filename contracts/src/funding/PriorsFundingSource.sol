// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IMeterraFundingSource} from "../interfaces/IMeterraFundingSource.sol";
import {IPriorsPool, IPriorsSeatVault} from "../interfaces/IPriorsPool.sol";

interface IMeterraVaultOwner {
    function owner() external view returns (address);
    function usdg() external view returns (IERC20);
}

/// @title PriorsFundingSource
/// @notice Backup funding for one Meterra vault from a Priors credit line. The agent's ERC-8004 identity
///         belongs to the vault's owner, who names this contract as the identity's delegate on the Priors
///         pool. The vault then borrows from the line straight into itself when an agent needs more than it
///         holds, and repays each loan from the vault shortly before it falls due.
/// @dev Priors charges a fixed fee for a loan's whole term, so repaying early saves nothing; loans held at
///      least the pool's `minScoreTerm` also build the agent's credit record. So each loan is repaid inside
///      `repayWindow` before its due date, and the vault holds that money back from agents from then on
///      (`reserved`), so a repayment is never spent. The line can come from any Priors route (stock line,
///      treasury invite, Ethos, a backer, or the owner's $PRIORS seat); the pool decides what it allows.
contract PriorsFundingSource is IMeterraFundingSource, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Most loans open at once, which bounds the gas of every loop here.
    uint256 public constant MAX_OPEN_LOANS = 20;

    IPriorsPool public immutable POOL;
    address public immutable VAULT;
    IERC20 public immutable USDG;
    uint256 public immutable AGENT_ID;
    /// @notice Priors' SeatVaultV5 when the line is backed by the owner's own $PRIORS, else zero.
    IPriorsSeatVault public immutable SEAT_VAULT;

    /// @notice The most this source may have borrowed at once, in USDG base units.
    uint128 public cap;
    /// @notice Term of each loan, in seconds.
    uint64 public term;
    /// @notice How long before a loan's due date it is repaid (and its money held back in the vault).
    uint64 public repayWindow;
    /// @notice Principal of the loans still open.
    uint256 public outstanding;

    uint256[] private _open;

    event Drawn(uint256 indexed loanId, uint256 amount, uint256 fee, uint64 dueAt);
    event Repaid(uint256 indexed loanId, uint256 amount);
    event Dropped(uint256 indexed loanId, IPriorsPool.LoanStatus status);
    event ReturnedToVault(uint256 amount);
    event LimitsSet(uint128 cap, uint64 term, uint64 repayWindow);

    error NotVault();
    error NotOwner();
    error ZeroAddress();
    error WrongToken();
    error BadTerm(uint64 term, uint64 minTerm, uint64 maxTerm);
    error BadRepayWindow(uint64 repayWindow, uint64 term);

    modifier onlyOwner() {
        _checkOwner();
        _;
    }

    function _checkOwner() private view {
        if (msg.sender != IMeterraVaultOwner(VAULT).owner()) revert NotOwner();
    }

    constructor(
        IPriorsPool pool,
        address vault_,
        uint256 agentId,
        IPriorsSeatVault seatVault,
        uint128 cap_,
        uint64 term_,
        uint64 repayWindow_
    ) {
        if (address(pool) == address(0) || vault_ == address(0)) revert ZeroAddress();
        IERC20 usdg = IMeterraVaultOwner(vault_).usdg();
        if (pool.usdg() != address(usdg)) revert WrongToken();
        POOL = pool;
        VAULT = vault_;
        USDG = usdg;
        AGENT_ID = agentId;
        SEAT_VAULT = seatVault;
        _setLimits(cap_, term_, repayWindow_);
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    function vault() external view returns (address) {
        return VAULT;
    }

    function openLoans() external view returns (uint256[] memory) {
        return _open;
    }

    /// @notice True once the vault's owner has made this contract the identity's delegate on the pool.
    function isDelegate() public view returns (bool) {
        return POOL.isController(AGENT_ID, address(this));
    }

    function room() public view returns (uint256) {
        if (block.timestamp < POOL.pausedUntil() || !isDelegate() || _open.length >= MAX_OPEN_LOANS) return 0;
        IPriorsPool.Params memory p = POOL.getParams();
        IPriorsPool.Agent memory a = POOL.getAgent(AGENT_ID);
        if (a.defaulted || a.frozen) return 0;
        uint256 line = a.delegatedIn > a.principalOut ? a.delegatedIn - a.principalOut : 0;
        uint256 byCap = cap > outstanding ? cap - outstanding : 0;
        uint256 utilLimit = p.maxUtilizationBps * POOL.totalAssets() / 10_000;
        uint256 principalOut = POOL.totalPrincipalOut();
        uint256 byUtil = utilLimit > principalOut ? utilLimit - principalOut : 0;
        uint256 r = _min(_min(line, byCap), _min(POOL.poolLiquidity(), _min(byUtil, p.maxLoan)));
        return r < p.minLoan ? 0 : r;
    }

    /// @notice What the loans falling due within `repayWindow` cost to repay, principal plus fee.
    function owed() public view returns (uint256 total) {
        for (uint256 i; i < _open.length; ++i) {
            IPriorsPool.Loan memory l = POOL.getLoan(_open[i]);
            if (l.status == IPriorsPool.LoanStatus.Active && _dueSoon(l)) total += l.principal + l.fee;
        }
    }

    /// @notice The vault holds back what falls due soon, so agents can never spend a repayment.
    function reserved() external view returns (uint256) {
        return owed();
    }

    // ------------------------------------------------------------------------------------------------
    // Vault
    // ------------------------------------------------------------------------------------------------

    /// @notice Borrows at least the pool's minimum loan, up to `amount` and the line's room, into the vault.
    function draw(uint256 amount) external nonReentrant returns (uint256 sent) {
        if (msg.sender != VAULT) revert NotVault();
        if (address(SEAT_VAULT) != address(0)) {
            // A seat line is raised to its current size before each borrow. If it cannot be, the borrow
            // below simply finds less room.
            try SEAT_VAULT.refresh(AGENT_ID) {} catch {}
        }
        uint256 available = room();
        if (available == 0) return 0;
        uint256 minLoan = POOL.getParams().minLoan;
        sent = _min(amount < minLoan ? minLoan : amount, available);
        (uint256 fee,,,) = POOL.quoteFee(AGENT_ID, sent, term);
        uint256 loanId = POOL.borrow(AGENT_ID, sent, term, VAULT, fee);
        _open.push(loanId);
        outstanding += sent;
        emit Drawn(loanId, sent, fee, POOL.getLoan(loanId).dueAt);
    }

    /// @notice Repays every loan falling due soon that the USDG held here covers, drops loans the pool has
    ///         already closed, and returns anything left to the vault. Anyone may call it.
    function settle() external nonReentrant {
        uint256 i;
        while (i < _open.length) {
            uint256 loanId = _open[i];
            IPriorsPool.Loan memory l = POOL.getLoan(loanId);
            if (l.status != IPriorsPool.LoanStatus.Active) {
                // Repaid by someone else, or defaulted: either way it no longer needs this contract.
                _remove(i, l.principal);
                emit Dropped(loanId, l.status);
                continue;
            }
            uint256 due = l.principal + l.fee;
            if (_dueSoon(l) && USDG.balanceOf(address(this)) >= due) {
                USDG.forceApprove(address(POOL), due);
                POOL.repay(loanId, AGENT_ID, due);
                USDG.forceApprove(address(POOL), 0);
                _remove(i, l.principal);
                emit Repaid(loanId, due);
                continue;
            }
            ++i;
        }
        uint256 rest = USDG.balanceOf(address(this));
        if (rest > 0) {
            USDG.safeTransfer(VAULT, rest);
            emit ReturnedToVault(rest);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Owner
    // ------------------------------------------------------------------------------------------------

    /// @notice For a seat line: asks SeatVaultV5 to record this contract as the agent's delegate, which it
    ///         lends to 24 hours later. Anyone may call it once the owner has set the delegate.
    function prepareSeat() external {
        SEAT_VAULT.noteDelegate(AGENT_ID);
    }

    function setLimits(uint128 cap_, uint64 term_, uint64 repayWindow_) external onlyOwner {
        _setLimits(cap_, term_, repayWindow_);
    }

    /// @notice Recovers tokens sent here by mistake. USDG goes back to the vault through `settle`.
    function rescue(IERC20 token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (address(token) == address(USDG)) revert WrongToken();
        token.safeTransfer(to, amount);
    }

    // ------------------------------------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------------------------------------

    function _setLimits(uint128 cap_, uint64 term_, uint64 repayWindow_) private {
        IPriorsPool.Params memory p = POOL.getParams();
        if (term_ < p.minTerm || term_ > p.maxTerm) revert BadTerm(term_, p.minTerm, p.maxTerm);
        if (repayWindow_ == 0 || repayWindow_ >= term_) revert BadRepayWindow(repayWindow_, term_);
        cap = cap_;
        term = term_;
        repayWindow = repayWindow_;
        emit LimitsSet(cap_, term_, repayWindow_);
    }

    function _dueSoon(IPriorsPool.Loan memory l) private view returns (bool) {
        return block.timestamp + repayWindow >= l.dueAt;
    }

    function _remove(uint256 i, uint256 principal) private {
        outstanding = outstanding > principal ? outstanding - principal : 0;
        _open[i] = _open[_open.length - 1];
        _open.pop();
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}
