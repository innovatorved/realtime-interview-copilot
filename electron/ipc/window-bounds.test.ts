import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampNudgedWindowPosition,
  MIN_VISIBLE_OVERLAY_PX,
  WINDOW_NUDGE_STEP_PX,
  type WindowRect,
} from "./window-bounds";

const PRIMARY_WORK_AREA: WindowRect = {
  x: 0,
  y: 25,
  width: 1440,
  height: 875,
};

describe("clampNudgedWindowPosition", () => {
  it("shifts window coordinates by 48px inside display bounds", () => {
    const bounds: WindowRect = { x: 200, y: 200, width: 980, height: 460 };

    assert.deepEqual(
      clampNudgedWindowPosition(
        bounds,
        0,
        -WINDOW_NUDGE_STEP_PX,
        PRIMARY_WORK_AREA,
      ),
      { x: 200, y: 152 },
    );
    assert.deepEqual(
      clampNudgedWindowPosition(
        bounds,
        0,
        WINDOW_NUDGE_STEP_PX,
        PRIMARY_WORK_AREA,
      ),
      { x: 200, y: 248 },
    );
    assert.deepEqual(
      clampNudgedWindowPosition(
        bounds,
        -WINDOW_NUDGE_STEP_PX,
        0,
        PRIMARY_WORK_AREA,
      ),
      { x: 152, y: 200 },
    );
    assert.deepEqual(
      clampNudgedWindowPosition(
        bounds,
        WINDOW_NUDGE_STEP_PX,
        0,
        PRIMARY_WORK_AREA,
      ),
      { x: 248, y: 200 },
    );
  });

  it("clamps left and right edges so at least 48px stays inside the work area", () => {
    const bounds: WindowRect = { x: -920, y: 100, width: 980, height: 76 };
    const nudgedLeft = clampNudgedWindowPosition(
      bounds,
      -WINDOW_NUDGE_STEP_PX,
      0,
      PRIMARY_WORK_AREA,
    );
    assert.equal(
      nudgedLeft.x + bounds.width,
      PRIMARY_WORK_AREA.x + MIN_VISIBLE_OVERLAY_PX,
    );

    const nearRight: WindowRect = { x: 1380, y: 100, width: 980, height: 76 };
    const nudgedRight = clampNudgedWindowPosition(
      nearRight,
      WINDOW_NUDGE_STEP_PX,
      0,
      PRIMARY_WORK_AREA,
    );
    assert.equal(
      nudgedRight.x,
      PRIMARY_WORK_AREA.x + PRIMARY_WORK_AREA.width - MIN_VISIBLE_OVERLAY_PX,
    );
  });

  it("clamps top to workArea.y and bottom so at least 48px remains visible", () => {
    const nearTop: WindowRect = { x: 100, y: 30, width: 980, height: 460 };
    const nudgedUp = clampNudgedWindowPosition(
      nearTop,
      0,
      -WINDOW_NUDGE_STEP_PX,
      PRIMARY_WORK_AREA,
    );
    assert.equal(nudgedUp.y, PRIMARY_WORK_AREA.y);

    const nearBottom: WindowRect = { x: 100, y: 840, width: 980, height: 460 };
    const nudgedDown = clampNudgedWindowPosition(
      nearBottom,
      0,
      WINDOW_NUDGE_STEP_PX,
      PRIMARY_WORK_AREA,
    );
    assert.equal(
      nudgedDown.y,
      PRIMARY_WORK_AREA.y + PRIMARY_WORK_AREA.height - MIN_VISIBLE_OVERLAY_PX,
    );
  });

  it("supports secondary monitors with negative coordinates", () => {
    const leftMonitor: WindowRect = {
      x: -1920,
      y: 0,
      width: 1920,
      height: 1040,
    };
    const bounds: WindowRect = { x: -2880, y: 100, width: 980, height: 300 };
    const clamped = clampNudgedWindowPosition(
      bounds,
      -WINDOW_NUDGE_STEP_PX,
      0,
      leftMonitor,
    );
    assert.equal(
      clamped.x + bounds.width,
      leftMonitor.x + MIN_VISIBLE_OVERLAY_PX,
    );
  });

  it("ignores non-finite deltas safely", () => {
    const bounds: WindowRect = { x: 200, y: 200, width: 980, height: 460 };
    assert.deepEqual(
      clampNudgedWindowPosition(
        bounds,
        Number.NaN,
        Infinity,
        PRIMARY_WORK_AREA,
      ),
      { x: 200, y: 200 },
    );
  });
});
