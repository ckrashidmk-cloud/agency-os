import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, beforeEach } from "vitest";
import { cleanup, configure, render } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

// Run the suite as if today were another day, to find tests that depend on the date:
//   AGENCY_TEST_TODAY=2027-01-31 npx vitest run
// The clock moves by whole days (in India time) and keeps running; the time of day stays.
// Tests that fix their own date (vi.setSystemTime) are not affected.
// The test databases (PGlite) keep the real date for now() and current_date.
const TEST_TODAY = typeof process !== "undefined" ? process.env.AGENCY_TEST_TODAY : "";
if (TEST_TODAY) {
  const RealDate = Date;
  const indiaDay = (ms) => new RealDate(ms + 5.5 * 3600000).toISOString().slice(0, 10);
  const offset = RealDate.parse(`${TEST_TODAY}T00:00:00Z`) - RealDate.parse(`${indiaDay(RealDate.now())}T00:00:00Z`);
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(RealDate.now() + offset);
    }
    static now() { return RealDate.now() + offset; }
  }
  globalThis.Date = ShiftedDate;
}

// When the whole suite runs at once, a large page can take more than the default
// 1 second to show what a test waits for; a different test missed it on each run.
// Waits still end as soon as the thing appears, so passing tests are not slower.
configure({ asyncUtilTimeout: 5000 });

// The app mounts one shared confirmation dialog; every test gets one too.
beforeEach(() => {
  render(React.createElement(ConfirmDialogHost));
});

afterEach(() => {
  cleanup();
  // Nothing a test saves on "this device" may leak into the next test.
  window.localStorage.clear();
});

// jsdom lacks these browser APIs that Radix Select uses.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
