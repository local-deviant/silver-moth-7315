// A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff), written from its documented rule:
// the common prefix is kept, then the common suffix of what is left; between them Myers's greedy search from the
// first lines, which keeps on each diagonal the path reaching furthest into the old text and, when a deletion and an
// insertion reach the same point, the deletion's, never moves past either text's end, prunes no edge diagonal, and
// follows every run of lines equal in both as far as it goes; the first path to reach both ends is the script.
// The patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each hunk "@ os ol ns nl" and one
// line per line it covers ("=" kept, "-" deleted, "+" inserted); each run of changes lists its deletions before its
// insertions and shows up to 3 kept lines before and after it, and two runs at most 6 kept lines apart share a
// hunk; a line that ends its text with no newline is written with one and followed by a line "%".
//
// Speed comes from doing the same search on interned integer line ids instead of strings, with the search's
// per-layer furthest points kept one layer per Int32Array (diagonal k at index k+d, ABSENT where no path
// reached) instead of a linked list of path objects, so the inner loop allocates nothing but one small array
// per layer and the backtrack re-derives the script from that history.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;
/** No path on a diagonal. */
const ABSENT = -2;

/** A text's lines as integer ids, interned through one shared map so equal lines share one id. */
function tokenize(text, ids, map, bareMap, strs) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) {
    const s = parts[i];
    let id = map.get(s);
    if (id === undefined) {
      id = strs.length;
      map.set(s, id);
      strs.push(`${s}\n`);
    }
    ids.push(id);
  }
  // A last line with no "\n" is a line too, but it is not the line its text with one would be: it interns apart.
  if (parts[last] !== '') {
    const s = parts[last];
    let id = bareMap.get(s);
    if (id === undefined) {
      id = strs.length;
      bareMap.set(s, id);
      strs.push(s);
    }
    ids.push(id);
  }
}

/**
 * The runs of the edit script of A into B (Int32Arrays of interned line ids, already prefix/suffix trimmed):
 * [{ kind, count }], in order. The forward search stores every layer's furthest point in `layers` (layer d's
 * diagonal k at index k+d), as s = x + 1 so a path with no old line consumed reads 0 and ABSENT (-1) marks where
 * no path reached; the script is then read back from (D, kEnd). The deletion predecessor of one diagonal is
 * the insertion predecessor of the next, so each visit reads one previous-layer point and carries it forward
 * as the next visit's deletion candidate.
 */
function editRuns(A, B) {
  const n = A.length;
  const m = B.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];

  const layers = [];
  // Layer 0: the snake from (-1, -1) on diagonal 0.
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && A[x + 1] === B[y + 1]) { x++; y++; }
  const layer0 = new Int32Array(1);
  layer0[0] = x + 1;
  layers[0] = layer0;
  let D = 0;
  let kEnd = 0;
  if (x + 1 < n || y + 1 < m) {
    let found = false;
    for (let d = 1; !found; d++) {
      const prev = layers[d - 1];
      const prevLast = 2 * (d - 1);
      const cur = new Int32Array(2 * d + 1);
      layers[d] = cur;
      let sDel = ABSENT;
      for (let k = -d, idx = 0; k <= d; k += 2, idx += 2) {
        const sIns = idx <= prevLast ? prev[idx] : ABSENT;
        const canDel = sDel !== ABSENT && sDel < n;
        const canIns = sIns !== ABSENT && sIns <= m + k;
        if (!canDel && !canIns) {
          cur[idx] = ABSENT;
          sDel = sIns;
          continue;
        }
        // The candidates in x terms are the deletion's sDel and the insertion's sIns - 1; the deletion wins
        // when both reach one point, and either way the furthest x is the larger of the two.
        let px = sDel > sIns - 1 ? sDel : sIns - 1;
        let py = px - k;
        while (px + 1 < n && py + 1 < m && A[px + 1] === B[py + 1]) { px++; py++; }
        cur[idx] = px + 1;
        if (px + 1 >= n && py + 1 >= m) {
          D = d;
          kEnd = k;
          found = true;
          break;
        }
        sDel = sIns;
      }
    }
  }

  // Backtrack from (D, kEnd): re-derive at each layer the predecessor the forward step chose, and collect the
  // kept run its snake covered plus the one edit that led into it, newest first.
  const rev = [];
  let k = kEnd;
  let s = layers[D][kEnd + D]; // the found path's furthest point, s = x + 1
  for (let d = D; d > 0; d--) {
    const prev = layers[d - 1];
    const idx = k + d;
    const sDel = idx >= 2 ? prev[idx - 2] : ABSENT;
    const sIns = idx <= 2 * (d - 1) ? prev[idx] : ABSENT;
    const canDel = sDel !== ABSENT && sDel < n;
    const canIns = sIns !== ABSENT && sIns <= m + k;
    const byDel = canDel ? sDel : ABSENT - 1;
    const byIns = canIns ? sIns - 1 : ABSENT - 1;
    let kind;
    let startX;
    let prevK;
    let prevS;
    if (byDel >= byIns) {
      // Deletion: the edit lands at x = sDel, from the predecessor's s = sDel.
      kind = DELETE;
      startX = sDel;
      prevK = k - 1;
      prevS = sDel;
    } else {
      // Insertion: the edit lands at x = sIns - 1, from the predecessor's s = sIns.
      kind = INSERT;
      startX = sIns - 1;
      prevK = k + 1;
      prevS = sIns;
    }
    const kept = s - 1 - startX;
    if (kept > 0) rev.push({ kind: KEEP, count: kept });
    rev.push({ kind, count: 1 });
    k = prevK;
    s = prevS;
  }
  // Layer 0's snake: the kept run from (-1, -1) to (x, x), of length s.
  if (s > 0) rev.push({ kind: KEEP, count: s });
  rev.reverse();
  // Merge the runs the backtrack split at layer boundaries (edits of one kind in a row, kept runs apart).
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input, as one JSON string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Intern both texts through one map: equal lines (newline included, a bare last line apart) share one id,
  // so the search and the trims compare integers and the patch still prints the line's own text.
  const map = new Map();
  const bareMap = new Map();
  const strs = [];
  const aIds = [];
  const bIds = [];
  tokenize(input.old, aIds, map, bareMap, strs);
  tokenize(input.new, bIds, map, bareMap, strs);
  const A = Int32Array.from(aIds);
  const B = Int32Array.from(bIds);
  const n = A.length;
  const m = B.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[A[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[A[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[B[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[A[at]]));
  }
  return out.join('');
}
