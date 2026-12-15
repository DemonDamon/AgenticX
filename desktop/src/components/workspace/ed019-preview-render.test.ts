/** @vitest-environment jsdom */
// ED-019 offline render-library reproduction: bytes are taken through the
// same dataUrl semantics as Electron `load-local-file-data-url` (mime by
// extension, base64 payload), then rendered with the exact libraries the
// desktop preview components use (mammoth / SheetJS xlsx / pdfjs-dist /
// @aiden0z/pptx-renderer). Passing here proves the render libraries handle
// real-format bytes; it does NOT prove in-application preview rendering,
// which ED-069/082 verify in the packaged app.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const MARKER = "ED019-RENDER-MARKER";
const CN = "中文渲染正文";

// Real-format pptx fixture (generated with python-pptx, docProps stripped,
// 9.7KB zip) embedded as base64 so the test stays self-contained.
const PPTX_B64 = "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";

function toDataUrl(mime: string, bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${mime};base64,${btoa(binary)}`;
}

function bytesFromDataUrl(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(",");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function crc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

function zipStore(parts: Array<[string, string]>): Uint8Array {
  const encoder = new TextEncoder();
  const table = crc32Table();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (target: Uint8Array[], bytes: Uint8Array) => {
    target.push(bytes);
    if (target === chunks) offset += bytes.length;
  };
  for (const [name, content] of parts) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    let crc = 0xffffffff;
    for (const byte of data) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    push(chunks, new Uint8Array(local.buffer));
    push(chunks, nameBytes);
    push(chunks, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset - (30 + nameBytes.length + data.length), true);
    central.push(new Uint8Array(entry.buffer), nameBytes);
  }
  const centralBytes = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, parts.length, true);
  end.setUint16(10, parts.length, true);
  end.setUint32(12, centralBytes, true);
  end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralBytes + 22);
  let pos = 0;
  for (const chunk of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function docxBytes(): Uint8Array {
  return zipStore([
    [
      "[Content_Types].xml",
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ],
    [
      "word/document.xml",
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${CN} ${MARKER}</w:t></w:r></w:p></w:body></w:document>`,
    ],
  ]);
}

function pdfBytes(): Uint8Array {
  const text = `${CN} ${MARKER}`;
  const unique = [...new Set(text)];
  const codes = new Map(unique.map((ch, i) => [ch, i + 0x100]));
  const hex = [...text].map((ch) => codes.get(ch)!.toString(16).toUpperCase().padStart(4, "0")).join("");
  const bfchar = unique
    .map((ch) => `<${codes.get(ch)!.toString(16).toUpperCase().padStart(4, "0")}> <${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`)
    .join("\n");
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${unique.length} beginbfchar\n${bfchar}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const content = `BT /F1 12 Tf 72 720 Td <${hex}> Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /ED019Fake /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ED019Fake /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 >>",
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
    "<< /Type /FontDescriptor /FontName /ED019Fake /Flags 4 /FontBBox [0 0 1000 1000] /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 9\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n `).join("\n")}\ntrailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

describe("ED-019 render-library reproduction (offline)", () => {
  it("docx mammoth render contains marker and chinese", async () => {
    // Browser build: the same entry Vite bundles for the Electron renderer
    // (the package "main" node build expects a filesystem path in vitest).
    const mammoth = await import("mammoth/mammoth.browser.js");
    const dataUrl = toDataUrl(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      docxBytes()
    );
    const result = await mammoth.convertToHtml({ arrayBuffer: bytesFromDataUrl(dataUrl) });
    expect(result.value).toContain(CN);
    expect(result.value).toContain(MARKER);
  });

  it("xlsx sheet_to_json contains rows and marker", async () => {
    const XLSX = await import("xlsx");
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ["项目", "金额"],
      [CN, MARKER],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const written = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const buffer = bytesFromDataUrl(
      toDataUrl(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        new Uint8Array(written)
      )
    );
    const parsed = XLSX.read(buffer, { type: "array" });
    const matrix = XLSX.utils.sheet_to_json<string[]>(parsed.Sheets[parsed.SheetNames[0]], {
      header: 1,
      raw: false,
      defval: "",
    });
    expect(matrix[0]).toEqual(["项目", "金额"]);
    expect(matrix[1]).toEqual([CN, MARKER]);
  });

  it("pdf pdfjs text contains chinese and marker", async () => {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // Resolve the worker module-relative (same package the component
    // bundles) instead of a vite "?url" specifier, which vitest cannot
    // load through Node's importer in every environment.
    const require = createRequire(import.meta.url);
    pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(
      require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")
    ).href;
    const buffer = bytesFromDataUrl(toDataUrl("application/pdf", pdfBytes()));
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const page = await pdf.getPage(1);
    const textContent = await page.getTextContent();
    const text = textContent.items
      .map((item) => ("str" in item ? item.str : ""))
      .join("");
    expect(text).toContain(CN);
    expect(text).toContain(MARKER);
  });

  it("pptx viewer renders slide title and marker", async () => {
    const { PptxViewer } = await import("@aiden0z/pptx-renderer");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const buffer = bytesFromDataUrl(
      toDataUrl(
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        new Uint8Array(Buffer.from(PPTX_B64, "base64"))
      )
    );
    const opened = await PptxViewer.open(buffer, host, {
      fitMode: "contain",
      renderMode: "list",
    });
    try {
      expect(opened.slideCount).toBeGreaterThanOrEqual(1);
      expect(host.textContent).toContain(CN);
      expect(host.textContent).toContain(MARKER);
    } finally {
      opened.destroy?.();
      host.remove();
    }
  });
});
