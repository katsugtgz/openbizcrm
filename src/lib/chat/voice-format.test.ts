import { describe, it, expect } from "vitest";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  VOICE_MAX_BYTES,
  VOICE_MAX_DURATION_SEC,
  VOICE_MIN_DURATION_SEC,
  clampVoiceDuration,
  formatVoiceDuration,
  newClientMsgId,
  newVoiceClientMsgId,
  voiceBodyText,
  voiceFileExtension,
} from "./voice-format";
import {
  VoiceValidationError,
  assertVoiceMime,
  assertVoiceSize,
} from "./voice-validation";

describe("VoiceValidationError", () => {
  it("extends ValidationError", () => {
    const err = new VoiceValidationError("Format audio tidak didukung.");
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.name).toBe("VoiceValidationError");
  });
});

describe("newClientMsgId", () => {
  it("generates unique non-empty client message keys", () => {
    const a = newClientMsgId();
    const b = newVoiceClientMsgId();
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });
});

describe("formatVoiceDuration", () => {
  it("formats M:SS with zero-padded seconds", () => {
    expect(formatVoiceDuration(0)).toBe("0:00");
    expect(formatVoiceDuration(7)).toBe("0:07");
    expect(formatVoiceDuration(83)).toBe("1:23");
    expect(formatVoiceDuration(600)).toBe("10:00");
  });
});

describe("voiceBodyText", () => {
  it("is deterministic per duration (idempotency winner check)", () => {
    expect(voiceBodyText(83)).toBe(voiceBodyText(83));
    expect(voiceBodyText(83)).toContain("1:23");
    expect(voiceBodyText(84)).not.toBe(voiceBodyText(83));
  });
});

describe("assertVoiceMime", () => {
  it("accepts recorder outputs and strips codec suffixes", () => {
    expect(assertVoiceMime("audio/webm")).toBe("audio/webm");
    expect(assertVoiceMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(assertVoiceMime("audio/mp4")).toBe("audio/mp4");
  });

  it("rejects non-audio and unknown types", () => {
    for (const bad of ["", "video/mp4", "audio/flac", "text/html"]) {
      expect(() => assertVoiceMime(bad)).toThrow(VoiceValidationError);
    }
  });
});

describe("assertVoiceSize", () => {
  it("accepts positive sizes within the cap", () => {
    expect(() => assertVoiceSize(1)).not.toThrow();
    expect(() => assertVoiceSize(VOICE_MAX_BYTES)).not.toThrow();
  });

  it("rejects zero, negative, and over-cap sizes", () => {
    for (const bad of [0, -10, VOICE_MAX_BYTES + 1, 1.5, NaN]) {
      expect(() => assertVoiceSize(bad)).toThrow(VoiceValidationError);
    }
  });
});

describe("clampVoiceDuration", () => {
  it("clamps client claims into 1..600", () => {
    expect(clampVoiceDuration(83.4)).toBe(83);
    expect(clampVoiceDuration(0)).toBe(VOICE_MIN_DURATION_SEC);
    expect(clampVoiceDuration(-5)).toBe(VOICE_MIN_DURATION_SEC);
    expect(clampVoiceDuration(9999)).toBe(VOICE_MAX_DURATION_SEC);
    expect(clampVoiceDuration(NaN)).toBe(VOICE_MIN_DURATION_SEC);
  });
});

describe("voiceFileExtension", () => {
  it("maps mime to extension with a webm default", () => {
    expect(voiceFileExtension("audio/mp4")).toBe("m4a");
    expect(voiceFileExtension("audio/mpeg")).toBe("mp3");
    expect(voiceFileExtension("audio/webm")).toBe("webm");
  });
});
