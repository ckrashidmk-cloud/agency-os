import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, beforeEach } from "vitest";
import { cleanup, configure, render } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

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
