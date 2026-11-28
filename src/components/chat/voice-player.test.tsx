import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { VoicePlayer } from "./voice-player";

describe("VoicePlayer", () => {
  it("renders an audio element with the signed URL and duration label", () => {
    const { container } = render(
      <VoicePlayer src="https://r2.example/voice?sig=1" durationSec={83} />,
    );
    const audio = container.querySelector("audio");
    expect(audio).not.toBeNull();
    expect(audio).toHaveAttribute("src", "https://r2.example/voice?sig=1");
    expect(audio).toHaveAttribute("preload", "none");
    expect(audio).toHaveAttribute("aria-label", "Pesan suara 1:23");
    expect(screen.getByText("1:23")).toBeInTheDocument();
  });
});
