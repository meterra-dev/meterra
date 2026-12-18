# Test artifacts

The backup funding tests run against the real Morpho Blue and Priors contracts, not imitations. These files
are those contracts compiled from their own source with their own compiler settings:

| File | Source | Commit | Compiler and settings |
| --- | --- | --- | --- |
| `Morpho.json` | morpho-org/morpho-blue, `src/Morpho.sol` | `a4e7e59d1260200a3e40ada6de1a4414d151ac25` | solc 0.8.19, via-IR, optimizer 999,999 runs, Paris |
| `CreditPoolV2.json` | priors-agents/priors, `src/CreditPoolV2.sol` | `26922c6d0942185d9eb6a137b626f012eb5fac05` | solc 0.8.26, via-IR, optimizer 1 run, Cancun |
| `PoolV2Lib.json` | priors-agents/priors, `src/libraries/PoolV2Lib.sol` | same | solc 0.8.26, optimizer 200 runs, Cancun |
| `MockIdentityRegistry.json` | priors-agents/priors, `src/mocks/MockIdentityRegistry.sol` | same | solc 0.8.26, optimizer 200 runs, Cancun |

`CreditPoolV2.json` links `PoolV2Lib`: its library placeholders are zeroed and their byte offsets listed in
`bytecode.linkOffsets`; `test/PriorsFunding.t.sol` deploys the library and writes its address there.

To rebuild one, with the official solc release from npm (`npm i solc@0.8.19` in a folder):

```sh
node build.cjs <solc-folder> <repo> src/Morpho.sol Morpho \
  '{"viaIR":true,"optimizer":{"enabled":true,"runs":999999},"evmVersion":"paris"}' Morpho.json
node build.cjs <solc-folder> <priors-repo> src/CreditPoolV2.sol CreditPoolV2 \
  '{"viaIR":true,"optimizer":{"enabled":true,"runs":1},"evmVersion":"cancun"}' CreditPoolV2.json \
  "@openzeppelin/contracts/=<priors-repo>/lib/openzeppelin-contracts/contracts/"
```
