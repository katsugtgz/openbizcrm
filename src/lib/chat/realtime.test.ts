import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock namespace ably: hanya Rest tersedia — kode yang memanggil Realtime
// akan TypeError (uji diskriminatif untuk P2 one-shot publisher).
const publish = vi.fn(async () => {});
const get = vi.fn(() => ({ publish }));
const Rest = vi.fn(function (this: unknown) {
  return { channels: { get } };
});

vi.mock("ably", () => ({ default: { Rest } }));

import { publishChatMessage, resetRealtimeClient } from "./realtime";

const event = {
  conversationId: "conv-1",
  orgId: "org-1",
  messageId: "m1",
  userId: "u1",
  body: "halo",
  createdAt: new Date().toISOString(),
};

describe("chat realtime publisher", () => {
  const prevKey = process.env.ABLY_API_KEY;

  beforeEach(() => {
    resetRealtimeClient();
    process.env.ABLY_API_KEY = "test:key";
    publish.mockClear();
    get.mockClear();
    Rest.mockClear();
  });

  afterEach(() => {
    resetRealtimeClient();
    if (prevKey === undefined) delete process.env.ABLY_API_KEY;
    else process.env.ABLY_API_KEY = prevKey;
  });

  it("publish one-shot via REST ke channel per-percakapan (bukan per-org) dan cache client per key", async () => {
    await publishChatMessage(event);
    await publishChatMessage({ ...event, messageId: "m2" });

    expect(Rest).toHaveBeenCalledTimes(1);
    expect(Rest).toHaveBeenCalledWith("test:key");
    // P1: channel scope percakapan — bukan broadcast org-wide.
    expect(get).toHaveBeenCalledWith("chat:conv:conv-1");
    expect(get).not.toHaveBeenCalledWith("chat:org-1");
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenNthCalledWith(
      1,
      "message",
      expect.objectContaining({ messageId: "m1" }),
    );
  });

  it("ABLY_API_KEY kosong -> no-op tanpa membuat client atau memanggil publish", async () => {
    delete process.env.ABLY_API_KEY;
    await expect(publishChatMessage(event)).resolves.toBeUndefined();
    expect(Rest).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("menghapus ABLY_API_KEY setelah publish sebelumnya -> tetap no-op (tidak bocor cached singleton)", async () => {
    await publishChatMessage(event);
    expect(publish).toHaveBeenCalledTimes(1);

    publish.mockClear();
    get.mockClear();
    delete process.env.ABLY_API_KEY;

    await expect(
      publishChatMessage({ ...event, messageId: "m2" }),
    ).resolves.toBeUndefined();
    expect(get).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("supports custom RealtimeClientFactory adapter and swallows publish errors/timeouts", async () => {
    const customPublish = vi.fn(async () => {
      throw new Error("network down");
    });
    const customGet = vi.fn(() => ({ publish: customPublish }));
    const customFactory = vi.fn(async () => ({
      channels: { get: customGet },
    }));
    resetRealtimeClient(customFactory);

    await expect(publishChatMessage(event)).resolves.toBeUndefined();
    expect(customFactory).toHaveBeenCalledWith("test:key");
    expect(customGet).toHaveBeenCalledWith("chat:conv:conv-1");
    expect(customPublish).toHaveBeenCalledTimes(1);

    // Timeout also resolves cleanly without propagating
    customPublish.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    await expect(publishChatMessage(event, 10)).resolves.toBeUndefined();
  });
});
