import assert from 'node:assert/strict';

import {
  applyGroupTransform,
  composeGroupTransform,
  computeOverlapArea,
  EMU_PER_INCH,
  hitTestSlideElements,
  IDENTITY_TRANSFORM,
  moveNormalizedRect,
  normalizeRect,
  projectEmuToNorm,
  projectNormToEmu,
  projectNormToInches,
  projectNormToPx,
  projectPxToNorm,
  rectFromPoints,
  truncateExcerpt,
} from '../lib/region-geometry.mjs';
import { Arb, createSuiteRunner } from './pbt-engine.mjs';

const arbNormCoord = Arb.int(0, 10000).map((n) => n / 10000);
const arbWideCoord = Arb.int(-5000, 15000).map((n) => n / 10000);
const arbPositiveRect = Arb.tuple(
  Arb.int(0, 9000),
  Arb.int(0, 9000),
  Arb.int(1, 5000),
  Arb.int(1, 5000)
).map(([x, y, w, h]) =>
  normalizeRect({ x: x / 10000, y: y / 10000, w: w / 10000, h: h / 10000 })
);

const arbSlideDims = Arb.tuple(
  Arb.int(4, 20).map((inches) => inches * EMU_PER_INCH),
  Arb.int(3, 15).map((inches) => inches * EMU_PER_INCH)
);

export async function runRegionAnnotationProperties(baseSeed) {
  const suite = createSuiteRunner('region-annotations', baseSeed);

  // 1. normalizeRect always outputs coordinates strictly inside [0, 1] with x+w <= 1, y+h <= 1
  suite.forAll(
    'normalizeRect clamps arbitrary/negative rects strictly inside [0, 1] unit square',
    Arb.tuple(arbWideCoord, arbWideCoord, arbWideCoord, arbWideCoord),
    ([x, y, w, h]) => {
      const r = normalizeRect({ x, y, w, h });
      assert.ok(r.x >= 0 && r.x <= 1);
      assert.ok(r.y >= 0 && r.y <= 1);
      assert.ok(r.w >= 0 && r.w <= 1);
      assert.ok(r.h >= 0 && r.h <= 1);
      assert.ok(r.x + r.w <= 1 + 1e-12);
      assert.ok(r.y + r.h <= 1 + 1e-12);
    },
    { runs: 400 }
  );

  // 2. Normalized <-> Pixel round-trip invariance across arbitrary viewport dimensions
  suite.forAll(
    'Normalized <-> Pixel projection round-trip preserves rect within 1e-9',
    Arb.tuple(arbPositiveRect, Arb.int(120, 4096), Arb.int(90, 2160)),
    ([rect, vpW, vpH]) => {
      const px = projectNormToPx(rect, vpW, vpH);
      const back = projectPxToNorm(px, vpW, vpH);
      assert.ok(Math.abs(back.x - rect.x) < 1e-9);
      assert.ok(Math.abs(back.y - rect.y) < 1e-9);
      assert.ok(Math.abs(back.w - rect.w) < 1e-9);
      assert.ok(Math.abs(back.h - rect.h) < 1e-9);
    },
    { runs: 400 }
  );

  // 3. Normalized <-> EMU <-> Inches (1 inch = 914400 EMU) precision invariance
  suite.forAll(
    'Normalized <-> EMU <-> Inches projection preserves coordinates within 1 EMU rounding error',
    Arb.tuple(arbPositiveRect, arbSlideDims),
    ([rect, [slideCx, slideCy]]) => {
      const emu = projectNormToEmu(rect, slideCx, slideCy);
      const back = projectEmuToNorm(emu, slideCx, slideCy);
      const tolX = 1 / slideCx + 1e-12;
      const tolY = 1 / slideCy + 1e-12;
      assert.ok(Math.abs(back.x - rect.x) <= tolX);
      assert.ok(Math.abs(back.y - rect.y) <= tolY);
      assert.ok(Math.abs(back.w - rect.w) <= tolX);
      assert.ok(Math.abs(back.h - rect.h) <= tolY);

      const inches = projectNormToInches(rect, slideCx, slideCy);
      assert.ok(Math.abs(inches.slideWIn * EMU_PER_INCH - slideCx) < 1e-6);
      assert.ok(Math.abs(inches.slideHIn * EMU_PER_INCH - slideCy) < 1e-6);
      assert.ok(Math.abs(inches.x2In - (inches.xIn + inches.wIn)) < 1e-9);
      assert.ok(Math.abs(inches.y2In - (inches.yIn + inches.hIn)) < 1e-9);
    },
    { runs: 400 }
  );

  // 4. moveNormalizedRect preserves size (w, h) and never escapes [0, 1]
  suite.forAll(
    'moveNormalizedRect preserves width/height and stays strictly inside [0, 1]',
    Arb.tuple(arbPositiveRect, arbWideCoord, arbWideCoord),
    ([rect, dx, dy]) => {
      const moved = moveNormalizedRect(rect, dx, dy);
      assert.ok(Math.abs(moved.w - rect.w) < 1e-12);
      assert.ok(Math.abs(moved.h - rect.h) < 1e-12);
      assert.ok(moved.x >= 0 && moved.x + moved.w <= 1 + 1e-12);
      assert.ok(moved.y >= 0 && moved.y + moved.h <= 1 + 1e-12);
    },
    { runs: 300 }
  );

  // 5. rectFromPoints classifies clicks (<8px) as points and drags (>=8px) as bounded rects
  suite.forAll(
    'rectFromPoints respects click threshold and unit-square bounds',
    Arb.tuple(
      Arb.int(-50, 1050),
      Arb.int(-50, 650),
      Arb.int(-50, 1050),
      Arb.int(-50, 650),
      Arb.int(200, 1000),
      Arb.int(200, 600)
    ),
    ([x1, y1, x2, y2, w, h]) => {
      const r = rectFromPoints({ x: x1, y: y1 }, { x: x2, y: y2 }, w, h);
      assert.ok(r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1);
      assert.ok(r.x + r.w <= 1 + 1e-12 && r.y + r.h <= 1 + 1e-12);
      if (Math.hypot(x2 - x1, y2 - y1) < 8) {
        assert.equal(r.isPoint, true);
        assert.equal(r.w, 0);
        assert.equal(r.h, 0);
      }
    },
    { runs: 300 }
  );

  // 6. Group transform (grpSp) maps child space (chOff, chExt) exactly onto group box (off, ext)
  const arbGroupXfrm = Arb.tuple(
    Arb.int(0, 5000000),
    Arb.int(0, 3000000),
    Arb.int(100000, 4000000),
    Arb.int(100000, 2000000),
    Arb.int(0, 2000000),
    Arb.int(0, 2000000),
    Arb.int(100000, 4000000),
    Arb.int(100000, 2000000)
  ).map(([offX, offY, extCx, extCy, chOffX, chOffY, chExtCx, chExtCy]) => ({
    offX,
    offY,
    extCx,
    extCy,
    chOffX,
    chOffY,
    chExtCx,
    chExtCy,
  }));

  suite.forAll(
    'grpSp transform maps child frame (chOff, chExt) exactly to group frame (off, ext) and composes associatively',
    Arb.tuple(arbGroupXfrm, arbGroupXfrm),
    ([g1, g2]) => {
      const tf1 = composeGroupTransform(IDENTITY_TRANSFORM, g1);
      const mappedFrame = applyGroupTransform(tf1, {
        x: g1.chOffX,
        y: g1.chOffY,
        cx: g1.chExtCx,
        cy: g1.chExtCy,
      });
      assert.ok(Math.abs(mappedFrame.x - g1.offX) < 1e-5);
      assert.ok(Math.abs(mappedFrame.y - g1.offY) < 1e-5);
      assert.ok(Math.abs(mappedFrame.cx - g1.extCx) < 1e-5);
      assert.ok(Math.abs(mappedFrame.cy - g1.extCy) < 1e-5);

      // Nested composition matches step-by-step application
      const composed = composeGroupTransform(tf1, g2);
      const leaf = { x: g2.chOffX + 5000, y: g2.chOffY + 7000, cx: 120000, cy: 80000 };
      const viaComposed = applyGroupTransform(composed, leaf);
      const tf2 = composeGroupTransform(IDENTITY_TRANSFORM, g2);
      const viaSteps = applyGroupTransform(tf1, applyGroupTransform(tf2, leaf));
      assert.ok(Math.abs(viaComposed.x - viaSteps.x) < 1e-4);
      assert.ok(Math.abs(viaComposed.y - viaSteps.y) < 1e-4);
      assert.ok(Math.abs(viaComposed.cx - viaSteps.cx) < 1e-4);
      assert.ok(Math.abs(viaComposed.cy - viaSteps.cy) < 1e-4);
    },
    { runs: 300 }
  );

  // 7. OOXML AABB Hit-Testing invariants (top-5 cap, overlapArea desc order, no false positives, excerpt <= 40, scale invariance)
  const arbElement = Arb.tuple(
    Arb.int(1, 500),
    Arb.int(0, 8000),
    Arb.int(0, 8000),
    Arb.int(200, 4000),
    Arb.int(200, 4000),
    Arb.elements(['shape', 'image', 'table', 'chart', 'smartart']),
    Arb.safeName(0, 60)
  ).map(([id, x, y, w, h, kind, text]) => ({
    shapeId: String(id),
    name: `${kind} ${id}`,
    kind,
    x,
    y,
    cx: w,
    cy: h,
    text: `${text}\n${text}`,
  }));

  suite.forAll(
    'hitTestSlideElements enforces top-5 cap, overlapArea descending order, exact intersection, excerpt<=40, and uniform scale invariance',
    Arb.tuple(
      arbPositiveRect,
      Arb.array(arbElement, { minLen: 0, maxLen: 14 }),
      Arb.int(1, 50)
    ),
    ([region, rawElements, scaleMul]) => {
      const slideCx = 10000;
      const slideCy = 10000;
      const hits = hitTestSlideElements(region, rawElements, slideCx, slideCy, { maxHits: 5, excerptMaxLen: 40 });

      assert.ok(hits.length <= 5, 'Must return at most 5 hits');

      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        assert.ok(h.overlapArea > 0, 'Every rectangle hit must have strictly positive overlap area');
        assert.ok(Array.from(h.excerpt).length <= 40, 'Excerpt must not exceed 40 code points');
        assert.doesNotMatch(h.excerpt, /[\r\n]/, 'Excerpt must be single-line');
        if (i > 0) {
          assert.ok(
            hits[i - 1].overlapArea + 1e-12 >= h.overlapArea,
            'Hits must be ordered by overlapArea descending'
          );
        }
      }

      // Every non-returned element when hits.length < 5 must be strictly disjoint
      if (hits.length < 5) {
        const hitZ = new Set(hits.map((h) => h.zIndex));
        for (let idx = 0; idx < rawElements.length; idx++) {
          if (hitZ.has(idx)) continue;
          const el = rawElements[idx];
          const elNorm = { x: el.x / slideCx, y: el.y / slideCy, w: el.cx / slideCx, h: el.cy / slideCy };
          assert.equal(computeOverlapArea(region, elNorm), 0, 'Disjointness check for unreturned elements');
        }
      }

      // Uniform EMU scaling invariance
      const scaledElements = rawElements.map((el) => ({
        ...el,
        x: el.x * scaleMul,
        y: el.y * scaleMul,
        cx: el.cx * scaleMul,
        cy: el.cy * scaleMul,
      }));
      const scaledHits = hitTestSlideElements(region, scaledElements, slideCx * scaleMul, slideCy * scaleMul, {
        maxHits: 5,
        excerptMaxLen: 40,
      });
      assert.deepEqual(
        scaledHits.map((h) => h.zIndex),
        hits.map((h) => h.zIndex),
        'Uniform slide+element scaling must preserve exact hit ranking'
      );
    },
    { runs: 400 }
  );

  // 8. Point hit-test only returns elements containing the point, ordered by specificity (smallest area first)
  suite.forAll(
    'Point hit-testing matches only containing elements ordered by smallest element area',
    Arb.tuple(arbNormCoord, arbNormCoord, Arb.array(arbElement, { minLen: 0, maxLen: 12 })),
    ([px, py, rawElements]) => {
      const point = { x: px, y: py, w: 0, h: 0, isPoint: true };
      const hits = hitTestSlideElements(point, rawElements, 10000, 10000, { maxHits: 5 });
      assert.ok(hits.length <= 5);
      for (let i = 0; i < hits.length; i++) {
        const el = rawElements[hits[i].zIndex];
        const ex1 = el.x / 10000;
        const ey1 = el.y / 10000;
        const ex2 = (el.x + el.cx) / 10000;
        const ey2 = (el.y + el.cy) / 10000;
        assert.ok(px >= ex1 - 1e-12 && px <= ex2 + 1e-12);
        assert.ok(py >= ey1 - 1e-12 && py <= ey2 + 1e-12);
        if (i > 0) {
          assert.ok(hits[i - 1].elementArea <= hits[i].elementArea + 1e-12);
        }
      }
    },
    { runs: 300 }
  );

  // 9. truncateExcerpt never exceeds maxLen
  suite.forAll(
    'truncateExcerpt never exceeds maxLen and strips newlines',
    Arb.tuple(Arb.safeName(0, 80), Arb.int(1, 50)),
    ([txt, maxLen]) => {
      const out = truncateExcerpt(`${txt}\n  ${txt}`, maxLen);
      assert.ok(Array.from(out).length <= maxLen);
      assert.doesNotMatch(out, /[\r\n]/);
    },
    { runs: 200 }
  );

  return suite.summary();
}
