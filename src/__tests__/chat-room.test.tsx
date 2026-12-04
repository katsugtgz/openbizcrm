import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Gulir otomatis ruang pesan: ikut pesan terbaru selama pembaca masih di
 * dasar, dan tidak melompat kalau pembaca sudah naik ke atas. jsdom tidak
 * punya tata letak, jadi ukuran daftar pesan dikendalikan dari tes.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/components/chat/voice-recorder", () => ({
  VoiceRecorder: () => null,
}));
vi.mock("@/app/(app)/obrolan/actions", () => ({
  sendMessageAction: vi.fn(),
}));

import { ChatRoom, type ChatMessageView } from "@/app/(app)/obrolan/chat-room";

const message = (id: string, body: string): ChatMessageView => ({
  id,
  name: "Ani",
  body,
  at: "2026-11-29T09:00:00Z",
  mine: false,
});

/** Pasang ukuran daftar yang bisa diubah: jendela 200px di dalam isi 600px. */
function listBox(list: HTMLElement) {
  const box = { scrollHeight: 600, clientHeight: 200, scrollTop: 400 };
  Object.defineProperties(list, {
    scrollHeight: { configurable: true, get: () => box.scrollHeight },
    clientHeight: { configurable: true, get: () => box.clientHeight },
    scrollTop: {
      configurable: true,
      get: () => box.scrollTop,
      // The browser clamps scrollTop to the scrollable content.
      set: (value: number) => {
        box.scrollTop = Math.max(
          0,
          Math.min(value, box.scrollHeight - box.clientHeight),
        );
      },
    },
  });
  return box;
}

function openAtBottom() {
  const view = render(
    <ChatRoom conversationId="c1" messages={[message("m1", "Halo")]} />,
  );
  const list = screen.getByRole("list", { name: "Pesan" });
  const box = listBox(list);
  fireEvent.scroll(list);
  return { ...view, box };
}

describe("chat room auto-scroll", () => {
  it("keeps following the newest message when a tall incoming message arrives", () => {
    const { rerender, box } = openAtBottom();
    // Pesan baru setinggi 300px sudah masuk daftar saat efek gulir berjalan.
    box.scrollHeight = 900;

    rerender(
      <ChatRoom
        conversationId="c1"
        messages={[
          message("m1", "Halo"),
          message("m2", "Baris satu\nBaris dua\nBaris tiga"),
        ]}
      />,
    );

    // Bottom of the list: 900px content - 200px window.
    expect(box.scrollTop).toBe(700);
  });

  it("does not jump down when the reader has scrolled up", () => {
    const { rerender, box } = openAtBottom();
    box.scrollTop = 100;
    fireEvent.scroll(screen.getByRole("list", { name: "Pesan" }));
    box.scrollHeight = 900;

    rerender(
      <ChatRoom
        conversationId="c1"
        messages={[message("m1", "Halo"), message("m2", "Halo juga")]}
      />,
    );

    expect(box.scrollTop).toBe(100);
  });

  it("follows again once the list fits after its box grows", () => {
    // Pembaca sudah naik ke atas, lalu kotak daftar membesar sampai isinya
    // pas muat (keyboard menutup, jendela membesar). Tidak ada event scroll
    // dan belum ada pesan baru: hanya pengamat ukuran yang tahu.
    const observed = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly callback: () => void;
        private readonly targets = new Set<Element>();
        constructor(callback: () => void) {
          this.callback = callback;
        }
        observe(target: Element) {
          this.targets.add(target);
          observed.set(target, this.callback);
        }
        unobserve(target: Element) {
          this.targets.delete(target);
          observed.delete(target);
        }
        disconnect() {
          for (const target of this.targets) {
            observed.delete(target);
          }
          this.targets.clear();
        }
      },
    );
    try {
      const { rerender, unmount, box } = openAtBottom();
      const list = screen.getByRole("list", { name: "Pesan" });
      expect(observed.has(list)).toBe(true);

      box.scrollTop = 0;
      fireEvent.scroll(list);
      box.clientHeight = 600;
      observed.get(list)?.();

      // Pesan berikutnya membuat daftar meluber lagi: tetap diikuti.
      box.scrollHeight = 700;
      rerender(
        <ChatRoom
          conversationId="c1"
          messages={[message("m1", "Halo"), message("m2", "Lagi")]}
        />,
      );

      // Dasar daftar: isi 700px - jendela 600px. Tanpa pengamat ukuran
      // pembaca tetap di atas (scrollTop 0): saat pesan tiba daftar sudah
      // meluber lagi.
      expect(box.scrollTop).toBe(100);

      unmount();
      expect(observed.has(list)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("chat room Jitsi video meeting embed (story 64)", () => {
  it("degrades gracefully with zero iframe, zero script, and zero fetch when unconfigured", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { container } = render(
        <ChatRoom
          conversationId="c1"
          title="Tim Produk"
          jitsi={{
            configured: false,
            meetingUrl: null,
            roomName: "openbizcrm-o1-c1",
          }}
          messages={[message("m1", "Halo")]}
        />,
      );

      const trigger = screen.getByRole("button", { name: /video meeting/i });
      fireEvent.click(trigger);

      expect(
        screen.getByText(/server Jitsi \(JITSI_DOMAIN\) belum dikonfigurasi/i),
      ).toBeInTheDocument();
      expect(container.querySelector("iframe")).toBeNull();
      expect(container.querySelector("script")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Text composer remains functional.
      expect(screen.getByLabelText("Tulis pesan")).toBeEnabled();

      // Close button hides panel cleanly.
      fireEvent.click(
        screen.getByRole("button", { name: /tutup panel video meeting/i }),
      );
      expect(
        screen.queryByText(
          /server Jitsi \(JITSI_DOMAIN\) belum dikonfigurasi/i,
        ),
      ).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("mounts Jitsi iframe and external link when configured", () => {
    const { container } = render(
      <ChatRoom
        conversationId="c1"
        title="Tim Produk"
        jitsi={{
          configured: true,
          meetingUrl: "https://meet.jit.si/openbizcrm-o1-c1",
          roomName: "openbizcrm-o1-c1",
        }}
        messages={[message("m1", "Halo")]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /video meeting/i }));
    const iframe = container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toBe(
      "https://meet.jit.si/openbizcrm-o1-c1",
    );
    const extLink = screen.getByRole("link", { name: /buka di tab baru/i });
    expect(extLink).toHaveAttribute(
      "href",
      "https://meet.jit.si/openbizcrm-o1-c1",
    );
  });
});
