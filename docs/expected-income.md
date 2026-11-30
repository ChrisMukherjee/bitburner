# Expected income per source

Not a design note: a reference for judging a run. It gives what each money source should earn with every BitNode
multiplier at 1, then what BitNode 3 changes, so a figure seen in `status` can be checked against the game's own rules.
Every number here is worked out from the formulas in bitburner-src v3.0.0 (file named per section). They are
**ceilings for the stated inputs**, not measurements: a real run earns less (setup time, idle RAM, members training,
failed actions). To compare, read what the run actually earned per source on the in-game Stats page (money since the
last install, by source) or `ns.getMoneySources().sinceInstall`.

## At a glance

| Source | Formula (v3.0.0) | Neutral ballpark | Multipliers that scale it | BitNode 3 |
|---|---|---|---|---|
| Hacking (batcher) | stolen share x max money, per GB-second of HWGW threads | about $15m-$600m/s per TB of RAM (below) | `ScriptHackMoney`, `ServerMaxMoney`, `ServerGrowthRate`, `HackingLevelMultiplier` | about **0.5-0.65%** of neutral |
| Hacknet nodes | `level x 1.5 x 1.035^(ram-1) x (cores+5)/6` $/s per node | about $9.2k/s per maxed node, x the player's hacknet multiplier | `HacknetNodeMoney` | **x0.25** |
| Gang | per member, `(5 x baseMoney x weighted stats x land x wanted)^((0.2 x land + 0.8) x GangSoftcap)` per 200 ms | $0.7m-$40m/s at starting land, $0.1b-$10b/s with all land (below) | `GangSoftcap` (an exponent, so it bites harder the bigger the gang) | **about 15-40%** of neutral |
| Sleeves (crime) | crime money / crime time x chance x `crime_money` x (100 - shock)% | best is Heist, $200k/s per sleeve at 100% chance | `CrimeMoney` | **x0.25** |
| Bladeburner | $250k x level factor^(level-1) per successful contract; rank is the real output | small: tens of $k/s; rank about 1,700-2,900/h late, limited by action counts ([`bladeburner.md`](bladeburner.md)) | `BladeburnerRank`, `BladeburnerSkillCost` (rank only) | **x1** |
| Corporation | dividends: `(owned share x rate x profit x 10 s)^(1 - tribute)` per 10 s cycle | see below: under 1% of profit reaches the player until the tribute is bought down | `CorporationValuation`, `CorporationSoftcap`, `CorporationDivisions` | **x1** (BitNode 3 is the neutral corporation) |

## Hacking

`src/Hacking.ts`, `src/Server/formulas/grow.ts`. A thread steals `(100 - security)/100 x (level - required + 1)/level x
hacking_money x ScriptHackMoney / 240` of the money on the server; a grow thread multiplies it by
`exp(log1p(0.03/security) x growth/100 x ServerGrowthRate x hacking_grow)`; max money is `25 x base x ServerMaxMoney`.
With hacking money and grow multipliers of 1.5, speed 1.3, stealing half per batch, one TB of RAM fully used is worth:

| Hacking level | the-hub (max ~$4.4b) | rho-construction (~$15b) | 4sigma (~$500b) |
|---|---|---|---|
| 800 | $15m/s | $20m/s | (too hard) |
| 1,500 | $28m/s | $39m/s | $270m/s |
| 3,000 | $55m/s | $79m/s | $594m/s |

Each target only absorbs so much RAM, so more RAM goes to weaker targets: income grows slower than RAM.

**BitNode 3:** `ScriptHackMoney` 0.2 means five times the hack threads for the same share, `ServerGrowthRate` 0.2 five times the
grow threads, so a batch needs about five times the RAM for a pot worth `ServerMaxMoney` 0.04 of the neutral one: 0.04 / 5 =
0.8% per GB, and `HackingLevelMultiplier` 0.8 takes it to about 0.5-0.65%. A TB that earns $40m/s in a neutral BitNode earns
about $0.25m/s here. The batcher's gate ([`../hack/ready.js`](../hack/ready.js) `hackWorth`, the same per-GB model) puts
BitNode 3 at about 0.9% before the level cut, below `hackWorth.minWorth` (2%), so the batcher isn't started there and share
(faction rep, which costs three times as much here) and the XP farm get the RAM.

## Hacknet nodes

`src/Hacknet/formulas/HacknetNodes.ts`. A maxed node (level 200, 64GB, 16 cores) makes 300 x 8.73 x 3.5 = **$9.2k/s** x the
player's `hacknet_node_money` x `HacknetNodeMoney`; a mid node (level 100, 16GB, 4 cores) about $380/s. Twenty to thirty maxed
nodes with hacknet augmentations: roughly $0.3m-$1m/s. Worth it early in a run and as a side source, never the main one.
BitNode 3: x0.25. (Hacknet servers with Source-File 9 make hashes instead, not covered here.)

## Gang

`src/Gang/formulas/formulas.ts`, our copy [`../gang/formulas.js`](../gang/formulas.js). Twelve members all on Human Trafficking
with no wanted penalty, every stat at the level shown (a ceiling: a real gang has members training and at war):

| Stats | land 1/7 (start) | land 1/2 | all land | all land, BitNode 3 (softcap 0.9) |
|---|---|---|---|---|
| 200 | $0.7m/s | $8.7m/s | $92m/s | $22m/s |
| 1,000 | $5.0m/s | $71m/s | $956m/s | $182m/s |
| 3,000 | $13m/s | $207m/s | $3.1b/s | $527m/s |
| 10,000 | $37m/s | $627m/s | $10.7b/s | $1.6b/s |

Land matters more than stats: every task scales with territory, and owning it all also lifts the exponent from 0.8 to 1.
BitNode 3's `GangSoftcap` 0.9 multiplies that exponent, so it costs about 60-75% at the start of the land war and 75-85% with all land (more the stronger the gang).
Gang money ignores the player's own multipliers ([`gang.md`](gang.md)).

## Sleeves

`src/Crime/Crimes.ts`, `src/PersonObjects/Sleeve/Work/SleeveCrimeWork.ts`. Money per second at 100% chance: Heist $200k,
Assassination $40k, Kidnap $30k, Grand Theft Auto $20k, Homicide and Traffick Arms $15k, Mug $9k; times the sleeve's crime
money multiplier, `CrimeMoney`, and (100 - shock)%. Sleeves: one per Source-File 10 level (plus one inside BitNode 10, at most 3)
plus up to 5 bought from The Covenant. Three sleeves on Heist: about $0.6m/s before multipliers. Their bigger value is usually
not money: karma for a gang, Bladeburner counts, faction rep ([`sleeves.md`](sleeves.md)). BitNode 3: x0.25 on crime money.

## Bladeburner

`src/Bladeburner/Bladeburner.ts`: a successful contract pays $250k x the contract's reward factor (1.041-1.085) to the power of
level - 1, times the money skill; operations pay nothing. Action counts limit everything late (about 0.05 a second over all
nine actions), so money is tens of thousands a second at best. Judge Bladeburner by rank per hour against the efficiency line
in `status` ([`bladeburner.md`](bladeburner.md#measuring-how-well-it-plays)); BitNode 3 leaves it unchanged.

## Corporation

`src/Corporation/Corporation.ts`, the in-game guide (Documentation -> Advanced Mechanics -> Corporation -> Financial statement).

- **Ownership.** In BitNode 3 the seed money gives the government 0.5b of 1.5b shares; the four rounds take 10%, 35%, 25% and 20%
  of 1b from the player. After round 4 the player owns **0.1b of 1.5b (6.7%)**, and those shares can't be bought back.
- **Dividends.** Each 10 s cycle the player gets `(0.1b/1.5b x rate x profit x 10)^(1 - tribute)`. The tribute is
  `1.15 - CorporationSoftcap` = 0.15 in BitNode 3, less 0.05 with Shady Accounting ($500t) and 0.1 with Government Partnership
  ($2q). At a 90% rate:

  | Profit | tribute 0.15 | 0.10 (Shady) | 0 (both) |
  |---|---|---|---|
  | $25m/s | $0.13m/s (0.5%) | $0.29m/s | $1.5m/s (6%) |
  | $1b/s | $2.9m/s (0.3%) | $8.0m/s | $60m/s |
  | $100b/s | $145m/s (0.15%) | $0.5b/s | $6b/s |

- **Valuation.** Once public: `(funds + asset growth per second x (1 - rate) x 85,000) x 1.008^(offices + warehouses)`,
  floored at $10b and averaged over 10 cycles. Asset growth is itself what is left after dividends, so the rate counts twice:
  with $25m/s profit and 36 offices and warehouses, a 90% rate gives about **$28b**, 50% about $0.7t, 0% about $2.8t.
- **Bribes** need a valuation of $100t and cost $1b per point of reputation, so they need a public valuation with roughly
  $1b/s of retained asset growth.
- **Selling shares** (1-hour cooldown) pays the share price with no tribute; the price is `valuation x (0.5 + sqrt(owned share)) /
  total shares`, so it too follows the valuation.

## BitNode 3 multipliers

From `src/BitNode/BitNode.tsx` (every other multiplier is 1): hacking level 0.8, server growth 0.2, server max money 0.04,
starting money 0.2, script hack money 0.2, home RAM cost 1.5, purchased servers 2x cost and 1.3 softcap, company work money,
crime money and hacknet money 0.25, favor to donate 0.5, augmentation money and rep cost 3, gang softcap 0.9, gang unique augs
0.5, Stanek power 0.75 and size -2, darknet money 0.4, world daemon difficulty 2. All corporation multipliers are 1. So in
BitNode 3 the corporation is the income; hacking, hacknet, crime and company work are cut to a quarter or far less, and every
augmentation costs three times the money and reputation.

## Reading a run: BitNode 3.1, two hours in

The run showed a public corporation with three divisions, $21m-$30m/s profit and a valuation of $12b-$42b. Checked against the
formulas above:

- **The valuation is explained by the dividends, not by the multipliers.** BitNode 3's corporation multipliers are all 1. A
  public corporation paying out most of its profit keeps a valuation near the funds plus a little: about $28b at a 90% rate,
  which is what the run shows. [`../corp/plan.js`](../corp/plan.js) then paid out everything not needed for upkeep and the
  next purchase within 10 minutes, up to `corp.dividends.maxRate` (0.9). It now also weighs each paid-out dollar against
  what it adds to the player's shares kept (`corp.dividends.weighOwnership`, see
  [`corporation.md`](corporation.md)), which gives 0% for this corporation.
- **Little of it reaches the player.** At $25m/s profit with 6.7% ownership and the 0.15 tribute, dividends bring about
  $0.13m/s, less than one sleeve on Heist in this BitNode. The 90% paid out is gone from the corporation, so profit grows only
  from the 10% left, and the valuation can't reach $100t for bribes.
- **Pace:** public within two hours is quick (the guide expects "a couple of hours"). Whether $25m/s is a good profit at this
  point can't be judged from the formulas alone; the four offers taken would tell (each offer is `valuation x share x
  multiplier`: 0.3, 0.7, 0.5 and 0.3 of the valuation for rounds 1-4).

What would change it: the dividend rate now stays at 0 while the tribute and a small owned share make a paid-out dollar worth
less to the player than it adds to their shares kept, so profit compounds and the valuation grows 85,000 times the retained
growth (built: [`corporation.md`](corporation.md)); taking cash out by selling shares is not built yet.
