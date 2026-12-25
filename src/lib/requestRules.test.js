import { describe, it, expect } from "vitest";
import { fileProblem, isNewClientRequest, sourceLabel } from "./requestRules";
import { pickVoiceFormat } from "@/components/requests/VoiceRecorder";

describe("request rules", () => {
  it("labels where a request came from", () => {
    expect(sourceLabel({ source: "link" })).toBe("From WhatsApp link");
    expect(sourceLabel({ source: "whatsapp" })).toBe("From WhatsApp");
    expect(sourceLabel({ created_by: "cust-1" })).toBe("From the portal");
    expect(sourceLabel({})).toBe("");
  });

  it("a new request is submitted, not quoted and without a project", () => {
    expect(isNewClientRequest({ status: "submitted" })).toBe(true);
    expect(isNewClientRequest({ status: "submitted", quote_amount: 5000 })).toBe(false);
    expect(isNewClientRequest({ status: "submitted", project_id: "p1" })).toBe(false);
    expect(isNewClientRequest({ status: "draft" })).toBe(false);
  });

  it("at most 10 files, 20 MB each", () => {
    const file = (size) => ({ size });
    expect(fileProblem(Array.from({ length: 10 }, () => file(1)))).toBe("");
    expect(fileProblem(Array.from({ length: 11 }, () => file(1)))).toBe("You can send up to 10 files with one request.");
    expect(fileProblem([file(20 * 1024 * 1024 + 1)])).toBe("Each file must be 20 MB or smaller.");
  });
});

describe("voice note format", () => {
  const recorder = (supported) => ({ isTypeSupported: (type) => supported.includes(type) });
  it("records MP4/AAC where the browser can, so it plays on iPhone, Android and desktop", () => {
    expect(pickVoiceFormat(recorder(["audio/mp4", "audio/webm;codecs=opus"]))).toEqual({ mimeType: "audio/mp4", ext: "m4a" });
    expect(pickVoiceFormat(recorder(["audio/mp4;codecs=mp4a.40.2", "audio/mp4"]))).toEqual({ mimeType: "audio/mp4;codecs=mp4a.40.2", ext: "m4a" });
  });
  it("falls back to WebM where MP4 can't be recorded (older Android Chrome, Firefox)", () => {
    expect(pickVoiceFormat(recorder(["audio/webm;codecs=opus", "audio/webm"]))).toEqual({ mimeType: "audio/webm;codecs=opus", ext: "webm" });
  });
});
