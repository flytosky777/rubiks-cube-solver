// Rubik's Cube solver — Kociemba two-phase, written from scratch for
// rubiks-cube-solver-01-run-20261206 (Node 22, standard library only).
//
// One run answers a whole set of 10 cubes: it reads /input/<id>/cube.txt
// (a 54-letter facelet string) and writes /output/<id>/solution.txt.
// The search is budgeted by *nodes*, never by the clock, so two runs write
// identical bytes. It runs six independent two-phase searches per cube —
// three choices of which face pair is the phase-1 U/D axis, each on the
// cube and on its inverse — and keeps the shortest solution found.
//
// Method (Herbert Kociemba's two-phase algorithm): phase 1 drives the cube
// into the subgroup H = <U, D, R2, F2, L2, B2> (all edges oriented, all
// corners oriented, slice edges in the slice); phase 2 solves inside H.
// Both phases are iterative-deepening DFS guided by pruning tables built
// at start-up from the cubie coordinates below. All tables are generated
// at run time, so the repository stays small (no shipped lookup data).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF
// DL DB FR FL BL BR (0..11). A move is face*3 + power (0 quarter, 1 half,
// 2 counter-quarter); faces are U R F D L B (0..5).

const FACES = 'URFDLB';

// The six quarter turns as cubie permutations + orientation deltas. cp[to]
// is the corner the cubie now at `to` came from; co[to] is the twist added
// to that cubie (mod 3); likewise ep/eo for edges (mod 2). Derived from the
// geometry of the cube and verified against the kit's checker cube on all
// move sequences up to length 3 and thousands of random ones.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  cornerMultiply(m) {
    const cp = new Array(8); const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12); const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m) {
    const f = BASIC[(m / 3) | 0];
    for (let k = 0; k <= (m % 3); k++) this.cornerMultiply(f).edgeMultiply(f);
    return this;
  }
  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet indices of each corner / edge, in Kociemba's facelet order
// (faces U R F D L B, nine facelets each, row-major as seen from outside).
// For a corner the first entry is its U/D facelet; for an edge the first
// entry is its U/D (or, for slice edges, F/B) facelet. These fix the
// orientation conventions used by the coordinates below.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The inverse cube: undoing a cube's permutation and orientations.
function inverseCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) {
    const j = c.cp[i];
    inv.cp[j] = i;
    inv.co[j] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = c.ep[i];
    inv.ep[j] = i;
    inv.eo[j] = c.eo[i];
  }
  return inv;
}

// ---------------------------------------------------------------- coordinates
// A coordinate indexes one aspect of a cube. A permutation coordinate
// indexes (a) which positions hold a chosen set of cubies and (b) in what
// order: index = a * k! + b, where a is the colex rank of the position set
// (a = sum of C(position_j, j+1)) and b is the Lehmer code of the order.
// The FRtoBR coordinate counts positions from the back (fromEnd), which
// makes the solved state index 0 and the phase-2 slice permutation its
// low part; the other coordinates count from the front.

const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

function makePermCoord(isCorner, start, end, fromEnd) {
  const n = isCorner ? 8 : 12;
  const k = end - start + 1;
  const kFact = factorial(k);
  const key = isCorner ? 'cp' : 'ep';
  // The order (Lehmer code) of the chosen cubies, in increasing position.
  const orderCode = (vals) => {
    let b = 0;
    const rest = vals.map((v) => v - start);
    for (let j = 0; j < k; j++) {
      let smaller = 0;
      for (let t = j + 1; t < k; t++) if (rest[t] < rest[j]) smaller++;
      b = b * (k - j) + smaller;
    }
    return b;
  };
  const orderFromCode = (b) => {
    const avail = [];
    for (let v = 0; v < k; v++) avail.push(v);
    const vals = new Array(k);
    for (let j = 0; j < k; j++) {
      const d = factorial(k - 1 - j);
      const pick = (b / d) | 0;
      b %= d;
      vals[j] = avail.splice(pick, 1)[0];
    }
    return vals;
  };
  return {
    size: cnk(n, k) * kFact,
    get(cube) {
      const perm = cube[key];
      const pos = [];
      const vals = [];
      for (let j = 0; j < n; j++) {
        if (perm[j] >= start && perm[j] <= end) { pos.push(j); vals.push(perm[j]); }
      }
      let a;
      if (fromEnd) {
        // Rank the position set counted from the back: reverse the
        // positions, then take the ordinary colex rank. The solved state
        // (slice edges in the slice) then has rank 0.
        const rev = pos.map((p) => n - 1 - p).reverse();
        a = 0;
        for (let j = 0; j < k; j++) a += cnk(rev[j], j + 1);
      } else {
        a = 0;
        for (let j = 0; j < k; j++) a += cnk(pos[j], j + 1);
      }
      return a * kFact + orderCode(vals);
    },
    set(cube, index) {
      const perm = cube[key];
      for (let i = 0; i < n; i++) perm[i] = -1;
      let b = index % kFact;
      let a = (index / kFact) | 0;
      // Unrank the position set (colex: largest position first).
      let pos;
      if (fromEnd) {
        const rev = new Array(k);
        for (let j = k - 1; j >= 0; j--) {
          let p = n - 1;
          while (cnk(p, j + 1) > a) p--;
          rev[j] = p;
          a -= cnk(p, j + 1);
        }
        pos = rev.map((p) => n - 1 - p).reverse();
      } else {
        pos = new Array(k);
        for (let j = k - 1; j >= 0; j--) {
          let p = n - 1;
          while (cnk(p, j + 1) > a) p--;
          pos[j] = p;
          a -= cnk(p, j + 1);
        }
      }
      const vals = orderFromCode(b);
      for (let j = 0; j < k; j++) perm[pos[j]] = start + vals[j];
      return cube;
    },
  };
}

const COORD = {
  twist: {
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
  },
  flip: {
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
  },
  URFtoDLF: makePermCoord(true, 0, 5, false),
  URtoUL: makePermCoord(false, 0, 2, false),
  UBtoDF: makePermCoord(false, 3, 5, false),
  URtoDF: makePermCoord(false, 0, 5, false),
  FRtoBR: makePermCoord(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495; // position sets of 4 slice edges among 12
const N_SLICE2 = 24; // permutations of the 4 slice edges
const N_URFtoDLF = 20160;
const N_URtoDF = 20160; // inside H only (URtoDF < 20160 there)
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase-2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f: no face twice in a row, and of an
// opposite pair only in the order U D, R L, F B (so U' D is allowed but
// D U' is not, which removes duplicate sequences).
function nextMoves(allowed) {
  return Array.from({ length: 7 }, (_, last) => {
    const out = [];
    for (const m of allowed) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
    }
    return Int8Array.from(out);
  });
}
const NEXT1 = nextMoves(Array.from({ length: 18 }, (_, m) => m));
const NEXT2 = nextMoves(MOVES2);

const T = {};

function moveTable(isCorner, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = isCorner ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]); // fourth quarter turn restores the set state
    }
  }
  return table;
}

function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // URtoDF inside H, from its two halves: URtoUL and UBtoDF both range
  // over the 336 states whose edges sit in the eight U/D positions.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: (flip, slice) and (twist, slice), slice = the
  // position-set part of FRtoBR (a = FRtoBR / 24). A move's effect on the
  // set part does not depend on the permutation part, so the b=0
  // representative is exact.
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (URFtoDLF, slice permutation, parity) and
  // (URtoDF, slice permutation, parity). Inside H the FRtoBR index is just
  // its permutation part (a = 0), so the representative is exact.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
// Two-phase search for one cube: phase 1 by iterative deepening into H,
// then for each phase-1 solution phase 2 inside the moves left. It keeps
// the shortest solution found within a fixed node budget and stops at
// `first` only when the caller wants the first solution. Nodes, never the
// clock, bound the work, so the result is deterministic.
function solveOne(cube, maxLength, nodes) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 solution whose last move is a phase-2 move would be
      // found again with that move counted in phase 2; skip the duplicate.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- orientations
// The two-phase search depends on which face pair is the U/D axis, so the
// same cube searched under a different axis gives a different (sometimes
// shorter) solution. A whole-cube rotation relabels faces and colours
// consistently: the rotated cube is a valid facelet string, and a solution
// for it maps back by relabelling its faces. The three axes below are the
// U/D, R/L and F/B pairs as the phase-1 axis. The geometry is derived from
// 3D coordinates: each facelet has a position (x, y, z) and a normal, and a
// rotation permutes both.
const FACE_NORM = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
const FACE_ROW = { U: [0, 0, 1], D: [0, 0, -1], R: [0, -1, 0], L: [0, -1, 0], F: [0, -1, 0], B: [0, -1, 0] };
const FACE_COL = { U: [1, 0, 0], D: [1, 0, 0], R: [0, 0, -1], L: [0, 0, 1], F: [1, 0, 0], B: [-1, 0, 0] };

function buildRotation(rot, rotInv) {
  // One entry per facelet: its position and normal.
  const facelets = [];
  const byKey = new Map();
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const pos = [0, 1, 2].map((k) => FACE_NORM[face][k] + (r - 1) * FACE_ROW[face][k] + (c - 1) * FACE_COL[face][k]);
        const idx = f * 9 + r * 3 + c;
        facelets.push({ pos, n: FACE_NORM[face], idx });
        byKey.set(pos.join(',') + '|' + FACE_NORM[face].join(','), idx);
      }
    }
  }
  const q = new Array(54);
  for (const fl of facelets) {
    const sp = rotInv(fl.pos);
    const sn = rotInv(fl.n);
    q[fl.idx] = byKey.get(sp.join(',') + '|' + sn.join(','));
  }
  // A move on the rotated cube's face G is a move on the original cube's
  // face whose normal rotates to G's normal (faceMap), and a facelet's
  // colour letter is renamed by the same rotation (rename).
  const faceMap = {};
  const rename = {};
  for (const f of FACES) {
    const hn = rotInv(FACE_NORM[f]);
    faceMap[f] = [...FACES].find((g) => FACE_NORM[g].join(',') === hn.join(','));
    const rn = rot(FACE_NORM[f]);
    rename[f] = [...FACES].find((g) => FACE_NORM[g].join(',') === rn.join(','));
  }
  return { q, faceMap, rename };
}

const ROTATIONS = [
  { name: 'id', q: null, faceMap: null, rename: null },
  // About the z (F/B) axis: R becomes the new U.
  buildRotation(([x, y, z]) => [-y, x, z], ([x, y, z]) => [y, -x, z]),
  // About the x (R/L) axis: B becomes the new U.
  buildRotation(([x, y, z]) => [x, -z, y], ([x, y, z]) => [x, z, -y]),
];

function rotateFacelets(s, rot) {
  if (!rot.q) return s;
  let out = '';
  for (let i = 0; i < 54; i++) out += rot.rename[s[rot.q[i]]];
  return out;
}

function mapMovesBack(moves, rot) {
  if (!rot.faceMap) return moves;
  return moves.map((m) => FACES.indexOf(rot.faceMap[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}

function invertMoves(moves) {
  return [...moves].reverse().map((m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : (m % 3 === 0 ? 2 : 0)));
}

// ---------------------------------------------------------------- driver
// Six searches per cube: three axes, each on the cube and on its inverse
// (solving the inverse and inverting the solution solves the cube, and
// the search is asymmetric, so the inverse often yields a different,
// shorter length). A fixed node budget per search; a cube already solved
// in 17 moves or fewer is left alone — the remaining searches could only
// gain a move or two at full price.
const NODES_PER_SEARCH = 2000000;
const MAX_LENGTH = 22;
const GOOD_ENOUGH = 17;

function solveCube(facelets) {
  const cube = cubeFromFacelets(facelets);
  if (cube === null) return [];
  let best = null;
  for (const rot of ROTATIONS) {
    const rotated = rotateFacelets(facelets, rot);
    for (const inv of [false, true]) {
      let target = cubeFromFacelets(rotated);
      if (inv) target = inverseCube(target);
      const r = solveOne(target, MAX_LENGTH, NODES_PER_SEARCH);
      if (r.moves === null) continue;
      let moves = r.moves;
      if (inv) moves = invertMoves(moves);
      moves = mapMovesBack(moves, rot);
      if (best === null || moves.length < best.length) best = moves;
      if (best.length <= GOOD_ENOUGH) return best;
    }
    if (best !== null && best.length <= GOOD_ENOUGH) return best;
  }
  // Fallback: a long first-solution search, so no cube is ever left
  // unsolved if every budgeted search came back empty.
  if (best === null) {
    const r = solveOne(cube, MAX_LENGTH, NODES_PER_SEARCH * 6);
    if (r.moves !== null) best = r.moves;
  }
  return best === null ? [] : best;
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
