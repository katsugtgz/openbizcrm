import QRCode from "qrcode";

/**
 * Bangun SVG QR code ISO/IEC 18004 yang dapat dipindai dari payload string
 * secara in-process (tanpa panggilan HTTP ke layanan QR eksternal).
 */
export async function renderQrSvg(payload: string): Promise<string> {
  const clean = payload.trim();
  if (!clean) {
    throw new Error("Payload QR tidak boleh kosong.");
  }
  return QRCode.toString(clean, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
  });
}
