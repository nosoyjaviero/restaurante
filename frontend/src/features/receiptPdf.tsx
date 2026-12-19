import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import ReceiptDocument from "./ReceiptDocument";
import type { GuestPaymentReceipt } from "./models";

type MoneyFormatter = (amount: number) => string;

export async function downloadReceiptPdf(receipt: GuestPaymentReceipt, formatMoney: MoneyFormatter): Promise<void> {
  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import("jspdf"), import("html2canvas")]);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;z-index:-1;pointer-events:none;width:210mm;";
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<ReceiptDocument receipt={receipt} formatMoney={formatMoney} />));
    const element = host.querySelector<HTMLElement>(".receipt-document");
    if (!element) throw new Error("No se pudo preparar el comprobante.");
    await Promise.all(Array.from(element.querySelectorAll("img"), (image) => image.decode()));

    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    pdf.setProperties({ title: `${receipt.snapshot.documentTitle} ${receipt.number}`, subject: "Comprobante interno no fiscal", author: receipt.snapshot.business.name });
    const bounds = element.getBoundingClientRect();
    const margin = 10;
    const widthMm = Math.min(bounds.width * 25.4 / 96, pdf.internal.pageSize.getWidth() - margin * 2);
    const heightPerPage = (pdf.internal.pageSize.getHeight() - margin * 2) * bounds.width / widthMm;
    const textBounds = Array.from(element.querySelectorAll("span, b, strong, p, h1, h3, img"), (child) => {
      const rect = child.getBoundingClientRect();
      return { top: rect.top - bounds.top, bottom: rect.bottom - bounds.top };
    });
    let offset = 0;
    while (offset < bounds.height) {
      let end = Math.min(bounds.height, offset + heightPerPage);
      if (end < bounds.height) {
        const crossing = textBounds.filter((rect) => rect.top < end && rect.bottom > end && rect.top > offset + heightPerPage / 2);
        if (crossing.length) end = Math.min(...crossing.map((rect) => rect.top));
      }
      const sliceHeight = end - offset;
      const canvas = await html2canvas(element, {
        backgroundColor: "#ffffff", logging: false, scale: 2,
        width: Math.ceil(bounds.width), height: Math.ceil(sliceHeight), y: offset,
        windowWidth: Math.max(window.innerWidth, Math.ceil(bounds.right) + 32),
      });
      if (offset > 0) pdf.addPage();
      pdf.addImage(canvas.toDataURL("image/png"), "PNG", (pdf.internal.pageSize.getWidth() - widthMm) / 2, margin, widthMm, sliceHeight * widthMm / bounds.width);
      offset = end;
    }
    const filename = `${receipt.number || "comprobante"}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "-");
    pdf.save(filename);
  } finally {
    root.unmount();
    host.remove();
  }
}
