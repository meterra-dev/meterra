// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IMorpho, MarketParams} from "../../src/interfaces/IMorpho.sol";

/// @dev An 18-decimal token standing in for a Robinhood stock token.
contract MockStockToken is ERC20 {
    constructor(string memory symbol) ERC20(symbol, symbol) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev A Morpho oracle with a price the test sets (loan units per collateral unit, scaled by 1e36).
contract OracleMock {
    uint256 public price;

    constructor(uint256 price_) {
        price = price_;
    }

    function setPrice(uint256 price_) external {
        price = price_;
    }
}

/// @dev A Morpho interest rate model with a fixed per-second rate (WAD).
contract IrmMock {
    uint256 public immutable RATE;

    constructor(uint256 rate) {
        RATE = rate;
    }

    function borrowRate(MarketParams memory, IMorpho.Market memory) external view returns (uint256) {
        return RATE;
    }

    function borrowRateView(MarketParams memory, IMorpho.Market memory) external view returns (uint256) {
        return RATE;
    }
}

/// @dev A funding source that misbehaves in the ways the vault must survive.
contract BrokenSource {
    address public vault;
    bool public revertDraw;
    bool public revertReserved;
    bool public lieAboutDraw;

    constructor(address vault_) {
        vault = vault_;
    }

    function set(bool revertDraw_, bool revertReserved_, bool lieAboutDraw_) external {
        revertDraw = revertDraw_;
        revertReserved = revertReserved_;
        lieAboutDraw = lieAboutDraw_;
    }

    function draw(uint256 amount) external view returns (uint256) {
        if (revertDraw) revert("broken");
        return lieAboutDraw ? amount : 0; // claims to have sent money it never sent
    }

    function room() external pure returns (uint256) {
        return 1e30;
    }

    function owed() external pure returns (uint256) {
        return 0;
    }

    function reserved() external view returns (uint256) {
        if (revertReserved) revert("broken");
        return 0;
    }

    function settle() external pure {}
}
