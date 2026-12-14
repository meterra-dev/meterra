// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {IMeterraFactory} from "./interfaces/IMeterraFactory.sol";

/// @title MeterraVault
/// @notice A USDG budget vault owned by one person. The owner sets spending policies and gives agents a
///         limited allowance. Agents open jobs against an approved marketplace, pay only that marketplace's
///         approved destination address, and close the job so unused funds come back to the vault.
/// @dev Every financial restriction an agent is subject to is enforced here, not off chain:
///      - an agent can never withdraw, change a policy, add a destination or raise its own allowance;
///      - every payment goes to a destination the owner approved, after its waiting period;
///      - every payment is bounded by the job's committed amount, the per-job cap, the daily limit,
///        the agent's allowance and the vault's available balance;
///      - the owner can freeze spending at any time, and can always close jobs and withdraw what is
///        not committed.
///      The factory's settler can only record a settlement and take a fee of at most 1% of the value the
///      job delivered, which is itself capped at what the job paid.
contract MeterraVault is IERC1271, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.AddressSet;
    using EnumerableSet for EnumerableSet.Bytes32Set;

    // ------------------------------------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------------------------------------

    /// @notice Owner-defined spending limits. Amounts are in USDG base units (6 decimals).
    struct Policy {
        /// Highest price per GPU per hour an agent may commit to. A rental of n GPUs may cost n times this.
        uint128 maxGpuHourlyRate;
        /// Most a single job may commit.
        uint128 maxPerJob;
        /// Most the vault may commit per day. The day starts at the owner's local midnight (`dayOffset`).
        uint128 dailyLimit;
        /// Most jobs each agent may have open at once.
        uint32 maxJobsPerAgent;
    }

    /// @notice Settings a vault can start with, so it is ready to use as soon as it is funded.
    struct Setup {
        Policy policy;
        bytes32[] marketplaces;
        bytes32[] gpus;
        /// Seconds added to UTC to find the owner's local day, from -14 to +14 hours.
        int32 dayOffset;
    }

    struct Destination {
        bytes32 marketplace;
        uint64 activeAt;
        bool listed;
    }

    struct Agent {
        bool active;
        uint128 allowance;
        uint32 openJobs;
    }

    enum JobStatus {
        None,
        Open,
        Closed,
        Settled,
        Disputed
    }

    struct OpenJobParams {
        bytes32 marketplace;
        bytes32 gpu;
        /// How many GPUs the rental has. Per-job compute counts as one.
        uint16 gpuCount;
        address destination;
        uint128 hourlyRate;
        uint128 maxAmount;
        bytes32 quoteRef;
    }

    struct Job {
        address agent;
        address destination;
        bytes32 marketplace;
        bytes32 gpu;
        bytes32 quoteRef;
        bytes32 evidence;
        uint128 hourlyRate;
        uint128 maxAmount;
        uint128 paid;
        uint128 refunded;
        uint128 deliveredValue;
        uint128 fee;
        uint64 openedAt;
        uint64 closedAt;
        uint64 day;
        uint32 deliveredSeconds;
        uint16 gpuCount;
        JobStatus status;
    }

    // ------------------------------------------------------------------------------------------------
    // Constants and immutables
    // ------------------------------------------------------------------------------------------------

    /// @notice Longest waiting period an owner may set for new payment destinations.
    uint64 public constant MAX_DESTINATION_DELAY = 30 days;
    /// @notice Waiting period a new vault starts with.
    uint64 public constant DEFAULT_DESTINATION_DELAY = 0;
    /// @notice Furthest the owner's local day may sit from UTC.
    int32 public constant MAX_DAY_OFFSET = 14 hours;

    bytes4 private constant ERC1271_MAGIC = 0x1626ba7e;
    bytes4 private constant ERC1271_INVALID = 0xffffffff;

    IERC20 public immutable usdg;
    IMeterraFactory public immutable factory;

    // ------------------------------------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------------------------------------

    address public owner;
    address public pendingOwner;
    bool public frozen;

    Policy private _policy;
    uint64 public destinationDelay;

    mapping(bytes32 marketplace => bool) public marketplaceApproved;
    mapping(bytes32 gpu => bool) public gpuApproved;
    mapping(address destination => Destination) private _destinations;
    mapping(address agent => Agent) private _agents;
    mapping(uint256 jobId => Job) private _jobs;
    mapping(bytes32 hash => bool) public approvedHashes;

    EnumerableSet.Bytes32Set private _marketplaceSet;
    EnumerableSet.Bytes32Set private _gpuSet;
    EnumerableSet.AddressSet private _destinationSet;
    EnumerableSet.AddressSet private _agentSet;

    /// @notice USDG committed to open jobs and not yet paid out.
    uint256 public committed;
    /// @notice Jobs open across all agents.
    uint32 public openJobCount;
    /// @notice Number of jobs ever opened; job ids start at 1.
    uint256 public jobCount;
    /// @notice UTC day number (timestamp / 1 day) that `spentToday` refers to.
    uint64 public currentDay;
    /// @notice Seconds added to UTC to find the owner's local day, so the daily limit resets at their midnight.
    int32 public dayOffset;
    /// @notice USDG committed on `currentDay`, net of unused amounts released back that same day.
    uint128 public spentToday;

    // ------------------------------------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------------------------------------

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event PolicySet(uint128 maxGpuHourlyRate, uint128 maxPerJob, uint128 dailyLimit, uint32 maxJobsPerAgent);
    event DayOffsetSet(int32 dayOffset);
    event MarketplaceSet(bytes32 indexed marketplace, bool approved);
    event GpuSet(bytes32 indexed gpu, bool approved);
    event DestinationDelaySet(uint64 delay);
    event DestinationProposed(address indexed destination, bytes32 indexed marketplace, uint64 activeAt);
    event DestinationRemoved(address indexed destination);
    event AgentSet(address indexed agent, bool active, uint128 allowance);
    event FrozenSet(bool frozen);
    event JobOpened(
        uint256 indexed jobId,
        address indexed agent,
        bytes32 indexed marketplace,
        bytes32 gpu,
        address destination,
        uint128 hourlyRate,
        uint128 maxAmount,
        bytes32 quoteRef
    );
    event Paid(uint256 indexed jobId, address indexed destination, uint128 amount, uint128 totalPaid);
    event JobClosed(
        uint256 indexed jobId,
        address indexed closedBy,
        uint128 paid,
        uint128 released,
        uint32 deliveredSeconds,
        bytes32 evidence
    );
    event JobSettled(
        uint256 indexed jobId, JobStatus status, uint128 deliveredValue, uint128 fee, bytes32 evidence
    );
    event JobDisputed(uint256 indexed jobId, address indexed by, bytes32 evidence);
    event RefundRecorded(uint256 indexed jobId, uint128 amount, uint128 totalRefunded, bytes32 ref);
    event HashApproved(bytes32 indexed hash, address indexed by);
    event HashRevoked(bytes32 indexed hash, address indexed by);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event Swept(address indexed token, address indexed to, uint256 amount);

    // ------------------------------------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------------------------------------

    error NotOwner();
    error NotPendingOwner();
    error NotAgent();
    error NotJobAgentOrOwner();
    error NotSettler();
    error ZeroAddress();
    error ZeroAmount();
    error IsFrozen();
    error DelayTooLong(uint64 delay, uint64 maxDelay);
    error InvalidDestination(address destination);
    error DestinationNotActive(address destination);
    error MarketplaceNotApproved(bytes32 marketplace);
    error GpuNotApproved(bytes32 gpu);
    error HourlyRateTooHigh(uint128 hourlyRate, uint256 limitForGpuCount);
    error DayOffsetOutOfRange(int32 offset);
    error PerJobLimitExceeded(uint128 amount, uint128 maxPerJob);
    error DailyLimitExceeded(uint128 wouldSpend, uint128 dailyLimit);
    error TooManyOpenJobs(uint32 maxConcurrentJobs);
    error AllowanceExceeded(uint128 amount, uint128 allowance);
    error InsufficientAvailable(uint256 amount, uint256 available);
    error JobNotFound(uint256 jobId);
    error WrongJobStatus(uint256 jobId, JobStatus status);
    error PaymentExceedsCommitted(uint128 amount, uint128 remaining);
    error DeliveredExceedsPaid(uint128 deliveredValue, uint128 paid);
    error InvalidSettlementStatus();
    error CannotSweepUsdg();

    // ------------------------------------------------------------------------------------------------
    // Modifiers
    // ------------------------------------------------------------------------------------------------

    modifier onlyOwner() {
        _checkOwner();
        _;
    }

    modifier notFrozen() {
        _checkNotFrozen();
        _;
    }

    // ------------------------------------------------------------------------------------------------
    // Construction
    // ------------------------------------------------------------------------------------------------

    constructor(IERC20 usdg_, address owner_, Setup memory setup) {
        if (address(usdg_) == address(0) || owner_ == address(0)) revert ZeroAddress();
        usdg = usdg_;
        factory = IMeterraFactory(msg.sender);
        owner = owner_;
        destinationDelay = DEFAULT_DESTINATION_DELAY;
        emit OwnershipTransferred(address(0), owner_);
        emit DestinationDelaySet(DEFAULT_DESTINATION_DELAY);

        _setDayOffset(setup.dayOffset);
        currentDay = _today();
        _setPolicy(setup.policy);
        for (uint256 i; i < setup.marketplaces.length; ++i) {
            _setMarketplace(setup.marketplaces[i], true);
        }
        for (uint256 i; i < setup.gpus.length; ++i) {
            _setGpu(setup.gpus[i], true);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    /// @notice USDG the vault holds that is not committed to an open job.
    function available() public view returns (uint256) {
        uint256 held = usdg.balanceOf(address(this));
        return held > committed ? held - committed : 0;
    }

    /// @notice Total USDG the vault holds, committed or not.
    function balance() external view returns (uint256) {
        return usdg.balanceOf(address(this));
    }

    function policy() external view returns (Policy memory) {
        return _policy;
    }

    function destination(address destination_) external view returns (Destination memory) {
        return _destinations[destination_];
    }

    /// @notice True when `destination_` is listed for `marketplace` and its waiting period has passed.
    function isDestinationActive(address destination_, bytes32 marketplace) public view returns (bool) {
        Destination memory d = _destinations[destination_];
        return d.listed && d.marketplace == marketplace && block.timestamp >= d.activeAt;
    }

    /// @notice Approved marketplace ids.
    function marketplaceList() external view returns (bytes32[] memory) {
        return _marketplaceSet.values();
    }

    /// @notice Approved GPU model ids.
    function gpuList() external view returns (bytes32[] memory) {
        return _gpuSet.values();
    }

    /// @notice Listed destinations, active or still waiting.
    function destinationList() external view returns (address[] memory) {
        return _destinationSet.values();
    }

    /// @notice Every agent the owner has configured, active or not.
    function agentList() external view returns (address[] memory) {
        return _agentSet.values();
    }

    function agent(address agent_) external view returns (Agent memory) {
        return _agents[agent_];
    }

    function job(uint256 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    /// @notice What the vault could still commit today under its daily limit.
    function remainingToday() external view returns (uint128) {
        uint128 spent = _today() == currentDay ? spentToday : 0;
        return _policy.dailyLimit > spent ? _policy.dailyLimit - spent : 0;
    }

    // ------------------------------------------------------------------------------------------------
    // Funding
    // ------------------------------------------------------------------------------------------------

    /// @notice Pulls `amount` USDG from the caller into the vault. Needs an allowance first.
    /// @dev A plain USDG transfer to the vault also works; this function only adds an event.
    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    /// @notice Sends uncommitted USDG to `to`. Works while frozen.
    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 free = available();
        if (amount > free) revert InsufficientAvailable(amount, free);
        usdg.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    /// @notice Recovers any token other than USDG, or ETH when `token` is the zero address.
    function sweep(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (token == address(usdg)) revert CannotSweepUsdg();
        if (token == address(0)) {
            Address.sendValue(payable(to), amount);
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
        emit Swept(token, to, amount);
    }

    receive() external payable {}

    // ------------------------------------------------------------------------------------------------
    // Owner controls
    // ------------------------------------------------------------------------------------------------

    function setPolicy(Policy calldata policy_) external onlyOwner {
        _setPolicy(policy_);
    }

    function setMarketplaces(bytes32[] calldata marketplaces, bool approved) external onlyOwner {
        for (uint256 i; i < marketplaces.length; ++i) {
            _setMarketplace(marketplaces[i], approved);
        }
    }

    function setGpus(bytes32[] calldata gpus, bool approved) external onlyOwner {
        for (uint256 i; i < gpus.length; ++i) {
            _setGpu(gpus[i], approved);
        }
    }

    /// @notice Moves the start of the vault's day to the owner's local midnight. Spending already counted
    ///         today stays counted, so changing it never frees extra room.
    function setDayOffset(int32 offset) external onlyOwner {
        _setDayOffset(offset);
        currentDay = _today();
    }

    /// @notice Sets the waiting period for destinations proposed from now on.
    function setDestinationDelay(uint64 delay) external onlyOwner {
        if (delay > MAX_DESTINATION_DELAY) revert DelayTooLong(delay, MAX_DESTINATION_DELAY);
        destinationDelay = delay;
        emit DestinationDelaySet(delay);
    }

    /// @notice Lists `destination_` as a payment address for `marketplace`. It becomes usable once the
    ///         waiting period has passed. Proposing an already listed address restarts its waiting period.
    function proposeDestination(address destination_, bytes32 marketplace) external onlyOwner {
        if (
            destination_ == address(0) || destination_ == address(this) || destination_ == address(usdg)
                || destination_ == owner
        ) revert InvalidDestination(destination_);
        uint64 activeAt = uint64(block.timestamp) + destinationDelay;
        _destinations[destination_] =
            Destination({marketplace: marketplace, activeAt: activeAt, listed: true});
        _destinationSet.add(destination_);
        emit DestinationProposed(destination_, marketplace, activeAt);
    }

    /// @notice Removes a destination at once, whether it was active or still waiting.
    function removeDestination(address destination_) external onlyOwner {
        delete _destinations[destination_];
        _destinationSet.remove(destination_);
        emit DestinationRemoved(destination_);
    }

    /// @notice Adds, updates or turns off an agent. `allowance` is how much more the agent may commit;
    ///         unused amounts from its jobs are added back when they close.
    function setAgent(address agent_, bool active, uint128 allowance) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        Agent storage a = _agents[agent_];
        a.active = active;
        a.allowance = allowance;
        _agentSet.add(agent_);
        emit AgentSet(agent_, active, allowance);
    }

    /// @notice Stops all new jobs and payments. Closing jobs and withdrawing still work.
    function freeze() external onlyOwner {
        frozen = true;
        emit FrozenSet(true);
    }

    function unfreeze() external onlyOwner {
        frozen = false;
        emit FrozenSet(false);
    }

    /// @notice Approves a raw hash for ERC-1271. Owner only: a raw hash can be anything, including a
    ///         typed-data digest, so only the owner may vouch for one.
    function approveHash(bytes32 hash) external onlyOwner {
        approvedHashes[hash] = true;
        emit HashApproved(hash, msg.sender);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// @notice Runs several owner calls in one transaction, for example the first setup.
    function multicall(bytes[] calldata calls) external onlyOwner returns (bytes[] memory results) {
        results = new bytes[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            results[i] = Address.functionDelegateCall(address(this), calls[i]);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Agent actions
    // ------------------------------------------------------------------------------------------------

    /// @notice Commits up to `p.maxAmount` to a new job, after checking every owner policy.
    function openJob(OpenJobParams calldata p) external notFrozen nonReentrant returns (uint256 jobId) {
        Agent storage a = _agents[msg.sender];
        if (!a.active) revert NotAgent();
        if (p.maxAmount == 0) revert ZeroAmount();
        if (!marketplaceApproved[p.marketplace]) revert MarketplaceNotApproved(p.marketplace);
        if (!gpuApproved[p.gpu]) revert GpuNotApproved(p.gpu);
        if (!isDestinationActive(p.destination, p.marketplace)) revert DestinationNotActive(p.destination);

        if (p.gpuCount == 0) revert ZeroAmount();
        Policy memory pol = _policy;
        uint256 rateLimit = uint256(pol.maxGpuHourlyRate) * p.gpuCount;
        if (p.hourlyRate > rateLimit) revert HourlyRateTooHigh(p.hourlyRate, rateLimit);
        if (p.maxAmount > pol.maxPerJob) revert PerJobLimitExceeded(p.maxAmount, pol.maxPerJob);
        if (a.openJobs >= pol.maxJobsPerAgent) revert TooManyOpenJobs(pol.maxJobsPerAgent);

        _rollDay();
        uint128 wouldSpend = spentToday + p.maxAmount;
        if (wouldSpend > pol.dailyLimit) revert DailyLimitExceeded(wouldSpend, pol.dailyLimit);
        if (p.maxAmount > a.allowance) revert AllowanceExceeded(p.maxAmount, a.allowance);
        uint256 free = available();
        if (p.maxAmount > free) revert InsufficientAvailable(p.maxAmount, free);

        spentToday = wouldSpend;
        a.allowance -= p.maxAmount;
        a.openJobs += 1;
        openJobCount += 1;
        committed += p.maxAmount;

        jobId = ++jobCount;
        Job storage j = _jobs[jobId];
        j.agent = msg.sender;
        j.destination = p.destination;
        j.marketplace = p.marketplace;
        j.gpu = p.gpu;
        j.gpuCount = p.gpuCount;
        j.quoteRef = p.quoteRef;
        j.hourlyRate = p.hourlyRate;
        j.maxAmount = p.maxAmount;
        j.openedAt = uint64(block.timestamp);
        j.day = currentDay;
        j.status = JobStatus.Open;

        emit JobOpened(
            jobId, msg.sender, p.marketplace, p.gpu, p.destination, p.hourlyRate, p.maxAmount, p.quoteRef
        );
    }

    /// @notice Pays `amount` of a job's commitment to the job's destination. Paying in several steps is
    ///         how incremental settlement works: only what has been paid is ever exposed.
    function pay(uint256 jobId, uint128 amount) external notFrozen nonReentrant {
        Job storage j = _jobs[jobId];
        if (j.status == JobStatus.None) revert JobNotFound(jobId);
        if (j.status != JobStatus.Open) revert WrongJobStatus(jobId, j.status);
        if (msg.sender != j.agent || !_agents[msg.sender].active) revert NotAgent();
        if (amount == 0) revert ZeroAmount();
        uint128 remaining = j.maxAmount - j.paid;
        if (amount > remaining) revert PaymentExceedsCommitted(amount, remaining);
        if (!isDestinationActive(j.destination, j.marketplace)) revert DestinationNotActive(j.destination);

        j.paid += amount;
        committed -= amount;
        usdg.safeTransfer(j.destination, amount);
        emit Paid(jobId, j.destination, amount, j.paid);
    }

    /// @notice Ends a job and returns what was not paid to the vault and the agent's allowance. The job's
    ///         agent or the owner may close it at any time, including while the vault is frozen.
    /// @param deliveredSeconds Compute time the closer reports as delivered.
    /// @param evidence Hash of the off-chain evidence bundle for this job.
    function closeJob(uint256 jobId, uint32 deliveredSeconds, bytes32 evidence) external nonReentrant {
        Job storage j = _jobs[jobId];
        if (j.status == JobStatus.None) revert JobNotFound(jobId);
        if (j.status != JobStatus.Open) revert WrongJobStatus(jobId, j.status);
        if (msg.sender != j.agent && msg.sender != owner) revert NotJobAgentOrOwner();

        uint128 released = j.maxAmount - j.paid;
        committed -= released;
        openJobCount -= 1;

        Agent storage a = _agents[j.agent];
        a.openJobs -= 1;
        // Saturating add, so an owner-set allowance near the type maximum can never block a close.
        uint128 room = type(uint128).max - a.allowance;
        a.allowance += released > room ? room : released;

        _rollDay();
        if (j.day == currentDay) {
            spentToday -= released;
        }

        j.status = JobStatus.Closed;
        j.closedAt = uint64(block.timestamp);
        j.deliveredSeconds = deliveredSeconds;
        j.evidence = evidence;
        emit JobClosed(jobId, msg.sender, j.paid, released, deliveredSeconds, evidence);
    }

    /// @notice Records a refund the marketplace sent back for a job. Moves no funds: refunds arrive as
    ///         plain transfers and simply raise the available balance. This keeps the job's receipt whole.
    function recordRefund(uint256 jobId, uint128 amount, bytes32 ref) external {
        Job storage j = _jobs[jobId];
        if (j.status == JobStatus.None) revert JobNotFound(jobId);
        if (msg.sender != j.agent && msg.sender != owner && msg.sender != factory.settler()) {
            revert NotJobAgentOrOwner();
        }
        if (amount == 0) revert ZeroAmount();
        j.refunded += amount;
        emit RefundRecorded(jobId, amount, j.refunded, ref);
    }

    /// @notice Lets the owner flag a closed job as disputed, with a hash of the reason.
    function disputeJob(uint256 jobId, bytes32 evidence) external onlyOwner {
        Job storage j = _jobs[jobId];
        if (j.status != JobStatus.Closed) revert WrongJobStatus(jobId, j.status);
        j.status = JobStatus.Disputed;
        j.evidence = evidence;
        emit JobDisputed(jobId, msg.sender, evidence);
    }

    /// @notice Approves an EIP-191 personal message for ERC-1271, for example a marketplace sign-in.
    /// @dev Agents may only approve personal messages, never raw hashes, so they cannot vouch for a
    ///      typed-data digest such as a token permit or transfer authorization.
    function approveMessage(bytes calldata message) external returns (bytes32 hash) {
        if (msg.sender != owner && !_agents[msg.sender].active) revert NotAgent();
        hash = MessageHashUtils.toEthSignedMessageHash(message);
        approvedHashes[hash] = true;
        emit HashApproved(hash, msg.sender);
    }

    function revokeHash(bytes32 hash) external {
        if (msg.sender != owner && !_agents[msg.sender].active) revert NotAgent();
        approvedHashes[hash] = false;
        emit HashRevoked(hash, msg.sender);
    }

    // ------------------------------------------------------------------------------------------------
    // Settlement
    // ------------------------------------------------------------------------------------------------

    /// @notice Records the reconciled outcome of a closed or disputed job and takes the protocol fee on the
    ///         value delivered. Only the factory's settler may call this.
    /// @param status Settled when delivery reconciled, Disputed when it did not (no fee).
    /// @param deliveredValue USDG value of compute delivered; at most what the job paid.
    function settleJob(uint256 jobId, JobStatus status, uint128 deliveredValue, bytes32 evidence)
        external
        nonReentrant
    {
        if (msg.sender != factory.settler()) revert NotSettler();
        if (status != JobStatus.Settled && status != JobStatus.Disputed) revert InvalidSettlementStatus();
        Job storage j = _jobs[jobId];
        if (j.status == JobStatus.None) revert JobNotFound(jobId);
        if (j.status != JobStatus.Closed && j.status != JobStatus.Disputed) {
            revert WrongJobStatus(jobId, j.status);
        }
        if (deliveredValue > j.paid) revert DeliveredExceedsPaid(deliveredValue, j.paid);

        uint128 fee;
        if (status == JobStatus.Settled) {
            fee = uint128((uint256(deliveredValue) * factory.feeBps()) / 10_000);
            uint256 free = available();
            // free < fee <= type(uint128).max here, so the cast cannot truncate.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (fee > free) fee = uint128(free);
            address collector = factory.feeCollector();
            if (fee > 0 && collector != address(0)) {
                usdg.safeTransfer(collector, fee);
            } else {
                fee = 0;
            }
        }

        j.status = status;
        j.deliveredValue = deliveredValue;
        j.fee = fee;
        if (evidence != bytes32(0)) j.evidence = evidence;
        emit JobSettled(jobId, status, deliveredValue, fee, evidence);
    }

    // ------------------------------------------------------------------------------------------------
    // ERC-1271
    // ------------------------------------------------------------------------------------------------

    /// @inheritdoc IERC1271
    /// @dev Valid only for hashes the owner or an agent approved, and never while frozen.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        return (!frozen && approvedHashes[hash]) ? ERC1271_MAGIC : ERC1271_INVALID;
    }

    // ------------------------------------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------------------------------------

    function _checkOwner() private view {
        if (msg.sender != owner) revert NotOwner();
    }

    function _checkNotFrozen() private view {
        if (frozen) revert IsFrozen();
    }

    function _rollDay() private {
        uint64 today = _today();
        if (today != currentDay) {
            currentDay = today;
            spentToday = 0;
        }
    }

    function _today() private view returns (uint64) {
        // block.timestamp is far above 14 hours, so the sum is always positive.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(uint256(int256(block.timestamp) + dayOffset) / 1 days);
    }

    function _setDayOffset(int32 offset) private {
        if (offset > MAX_DAY_OFFSET || offset < -MAX_DAY_OFFSET) revert DayOffsetOutOfRange(offset);
        dayOffset = offset;
        emit DayOffsetSet(offset);
    }

    function _setPolicy(Policy memory policy_) private {
        _policy = policy_;
        emit PolicySet(
            policy_.maxGpuHourlyRate, policy_.maxPerJob, policy_.dailyLimit, policy_.maxJobsPerAgent
        );
    }

    function _setMarketplace(bytes32 marketplace, bool approved) private {
        marketplaceApproved[marketplace] = approved;
        if (approved) _marketplaceSet.add(marketplace);
        else _marketplaceSet.remove(marketplace);
        emit MarketplaceSet(marketplace, approved);
    }

    function _setGpu(bytes32 gpu, bool approved) private {
        gpuApproved[gpu] = approved;
        if (approved) _gpuSet.add(gpu);
        else _gpuSet.remove(gpu);
        emit GpuSet(gpu, approved);
    }
}
