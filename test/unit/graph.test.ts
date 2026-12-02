import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, edgePath, isLinear, layoutGraph, normalizeParents } from '../../src/lib/graph';
import { toMermaid } from '../../src/lib/export';
import type { AnalysisRecord } from '../../src/lib/schema';

test('normalizeParents: legacy (missing), invalid and forward references fall back to the previous step', () => {
  assert.deepEqual(normalizeParents([{}, {}, {}]), [-1, 0, 1], 'cached analyses without parentIndex stay a chain');
  assert.deepEqual(normalizeParents([{ parentIndex: 5 }, { parentIndex: 0 }, { parentIndex: 0 }, { parentIndex: 9 }, { parentIndex: 4 }]), [-1, 0, 0, 2, 3]);
  assert.deepEqual(normalizeParents([{ parentIndex: -1 }, { parentIndex: 1.5 }, { parentIndex: -1 }]), [-1, 0, -1], 'explicit extra root allowed after the first step');
  assert.deepEqual(normalizeParents([]), []);
});

test('isLinear detects chains vs branches', () => {
  assert.equal(isLinear([{}, {}, {}]), true);
  assert.equal(isLinear([{ parentIndex: -1 }, { parentIndex: 0 }, { parentIndex: 0 }]), false);
});

// Depi-like branching: 0 → 1 → 2 ; 2 → 3 (guardrails) ; 2 → 4 (sandbox) → 5 → 6
const branching = [
  { parentIndex: -1, edgeLabel: '' },
  { parentIndex: 0, edgeLabel: 'triggered by' },
  { parentIndex: 1, edgeLabel: 'carries' },
  { parentIndex: 2, edgeLabel: 'slips past' },
  { parentIndex: 2, edgeLabel: 'runs in' },
  { parentIndex: 4, edgeLabel: 'escapes via' },
  { parentIndex: 5, edgeLabel: 'reads' },
];

test('layout: one node per step, one edge per non-root, children one level below parents', () => {
  const L = layoutGraph(branching);
  assert.equal(L.nodes.length, 7);
  assert.equal(L.edges.length, 6);
  for (const e of L.edges) {
    assert.equal(L.nodes[e.to].depth, L.nodes[e.from].depth + 1);
    assert.ok(L.nodes[e.to].y > L.nodes[e.from].y);
  }
  assert.deepEqual(L.edges.map((e) => e.label), ['triggered by', 'carries', 'slips past', 'runs in', 'escapes via', 'reads']);
});

test('layout: no two nodes overlap and siblings sit side by side', () => {
  const { nodes } = layoutGraph(branching);
  const { nodeWidth: w, nodeHeight: h } = DEFAULT_LAYOUT;
  for (let a = 0; a < nodes.length; a++) {
    for (let b = a + 1; b < nodes.length; b++) {
      const overlap = nodes[a].x < nodes[b].x + w && nodes[b].x < nodes[a].x + w && nodes[a].y < nodes[b].y + h && nodes[b].y < nodes[a].y + h;
      assert.ok(!overlap, `nodes ${a} and ${b} overlap`);
    }
  }
  assert.equal(nodes[3].y, nodes[4].y, 'branches share a row');
  assert.notEqual(nodes[3].x, nodes[4].x);
});

test('layout: a parent is centered over its children', () => {
  const { nodes } = layoutGraph(branching);
  assert.equal(nodes[2].x, (nodes[3].x + nodes[4].x) / 2);
});

test('layout: a straight chain is a single vertical column', () => {
  const { nodes, width } = layoutGraph([{}, {}, {}, {}]);
  assert.ok(nodes.every((n) => n.x === 0));
  assert.equal(width, DEFAULT_LAYOUT.nodeWidth);
});

test('edges: straight when vertically aligned, elbow when branching; labels on the child segment', () => {
  const L = layoutGraph(branching);
  const straight = L.edges.find((e) => e.to === 1)!;
  assert.equal(straight.points.length, 2);
  const elbow = L.edges.find((e) => e.to === 3)!;
  assert.equal(elbow.points.length, 4);
  assert.equal(elbow.labelAt[0], elbow.points[3][0], 'label sits on the child’s vertical segment');
  assert.match(edgePath(elbow.points), /^M[\d.]+,[\d.]+ L.* Q.* L[\d.]+,[\d.]+$/);
  assert.match(edgePath(straight.points), /^M[\d.]+,[\d.]+ L[\d.]+,[\d.]+$/);
});

test('mermaid export draws real branches from parentIndex', () => {
  const steps = branching.map((b, i) => ({
    ...b,
    title: `S${i}`,
    subtitle: '',
    description: '',
    category: 'vector' as const,
    critical: false,
    mitreId: '',
    mitreName: '',
    anchor: '',
  }));
  const record: AnalysisRecord = {
    url: 'https://x.test',
    pageTitle: 't',
    siteName: 's',
    provider: 'p',
    model: 'm',
    createdAt: '2026-01-01T00:00:00Z',
    path: { isAttackWriteup: true, title: 't', target: '', summary: '', severity: 'high', steps },
  };
  const m = toMermaid(record);
  assert.match(m, /s3 -->\|slips past\| s4/);
  assert.match(m, /s3 -->\|runs in\| s5/);
  assert.doesNotMatch(m, /s4 --> .*s5/, 'no fake chain edge between siblings');
});
