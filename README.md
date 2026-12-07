[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/flytosky777/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/flytosky777/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver

A 3x3x3 solver in a single self-contained `main.ts` (Node 22, standard
library only). It answers a whole set of 10 cubes in one run, in the
half-turn metric, as short as it can within a fixed amount of work.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch: phase 1
drives the cube into the subgroup H = <U, D, R2, F2, L2, B2> (edges and
corners oriented, slice edges in the slice); phase 2 solves inside H. Both
phases are iterative-deepening depth-first searches guided by pruning
tables (flip/slice, twist/slice, and the two phase-2 corner/edge tables
with parity), all generated at start-up from the cubie coordinates, so the
repository ships no lookup data.

Each cube is searched six times — three choices of which face pair is the
phase-1 U/D axis, each on the cube and on its inverse (solving the inverse
and inverting the solution solves the cube, and the search is asymmetric,
so the inverse often yields a shorter length) — and the shortest solution
found is kept. A cube already solved in 17 moves or fewer is left alone:
later searches could only gain a move or two at full price.

Work is counted in search nodes (2,000,000 per search), never in wall
time, so two runs write identical bytes.

## Practice set

| | |
|---|---|
| Practice score | **700,906 / 1,000,000** |
| House baseline (two-phase 1.0.0) | 585,405 |
| Solution lengths | 19, 20, 20, 19, 19, 19, 20, 19, 20, 16 (par 16, 14, 15, 14, 16, 14, 16, 15, 15, 15) |
| Wall time, whole set | ~7 s of the 60 s budget |
| Determinism | two runs byte-identical |

On three further sets drawn with the kit's own generator the same program
scores 770,319 / 740,405 / 727,917, so the practice result is not tuned to
one set.
