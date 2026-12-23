import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, beforeEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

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
