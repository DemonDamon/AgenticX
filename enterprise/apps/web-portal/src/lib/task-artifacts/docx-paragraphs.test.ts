import { createHash } from "node:crypto";
import { DOMParser, XMLSerializer, type Element as XmlElement } from "@xmldom/xmldom";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import {
  applyDocxParagraphEdit,
  DocxPackageError,
  DocxParagraphError,
  listDocxParagraphs,
  sha256Hex,
} from "./docx-paragraphs";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

function documentXml(bodyInner: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="${W_NS}" xmlns:m="${M_NS}"><w:body>${bodyInner}</w:body></w:document>`;
}

async function makeDocx(
  bodyInner: string,
  extraEntries: Record<string, string> = {},
): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file("word/document.xml", documentXml(bodyInner));
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}"><w:docDefaults/></w:styles>`,
  );
  for (const [name, content] of Object.entries(extraEntries)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer" });
}

function simplePara(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

/** ED-018 add_paragraph shape: bare body paragraphs, one run, one w:t each. */
const ED018_BODY = [
  simplePara("Quarterly Report"),
  simplePara("Revenue grew steadily this quarter."),
  simplePara("Marker paragraph for verification."),
].join("");

async function unzipEntries(buffer: Buffer): Promise<Map<string, Buffer>> {
  const zip = await JSZip.loadAsync(buffer);
  const entries = new Map<string, Buffer>();
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name]!;
    if (entry.dir) continue;
    entries.set(name, await entry.async("nodebuffer"));
  }
  return entries;
}

describe("sha256Hex", () => {
  it("matches the known abc vector", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("listDocxParagraphs", () => {
  it("enumerates ED-018 simple paragraphs with digests", async () => {
    const buf = await makeDocx(ED018_BODY);
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs.map((p) => p.text)).toEqual([
      "Quarterly Report",
      "Revenue grew steadily this quarter.",
      "Marker paragraph for verification.",
    ]);
    for (const paragraph of paragraphs) {
      expect(paragraph.editable).toBe(true);
      expect(paragraph.rejectReason).toBeUndefined();
      expect(paragraph.paragraphTextSha256).toBe(
        createHash("sha256").update(paragraph.text, "utf8").digest("hex"),
      );
    }
    expect(paragraphs.map((p) => p.paragraphIndex)).toEqual([0, 1, 2]);
  });

  it("marks multi-style multi-run paragraphs not editable and never collapses them", async () => {
    const mixed = `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r></w:p>`;
    const buf = await makeDocx(simplePara("plain") + mixed + simplePara("tail"));
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[0]).toMatchObject({ editable: true });
    expect(paragraphs[1]).toMatchObject({ editable: false, rejectReason: "multi-run" });
    expect(paragraphs[1]!.text).toBe("bold");
    expect(paragraphs[2]).toMatchObject({ editable: true });

    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 2,
      paragraphTextSha256: createHash("sha256").update("tail").digest("hex"),
      newText: "tail changed",
    });
    const entries = await unzipEntries(out);
    const documentAfter = entries.get("word/document.xml")!.toString("utf8");
    expect(documentAfter).toContain("<w:b/>");
    expect(documentAfter).toContain("<w:i/>");
    expect(documentAfter).toContain("bold");
    expect(documentAfter).toContain("italic");
    const relisted = await listDocxParagraphs(out);
    expect(relisted[1]!.text).toBe("bold");
    expect(relisted[2]!.text).toBe("tail changed");
  });

  it("rejects complex structures per paragraph: hyperlink, drawing, bookmark, field, formula", async () => {
    const body = [
      `<w:p><w:hyperlink><w:r><w:t>link</w:t></w:r></w:hyperlink></w:p>`,
      `<w:p><w:r><w:drawing><x/></w:drawing></w:r></w:p>`,
      `<w:p><w:bookmarkStart w:id="1" w:name="bm"/><w:r><w:t>marked</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>`,
      `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>`,
      `<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>`,
      `<w:p/>`,
      `<w:p><w:r><w:t/></w:r></w:p>`,
    ].join("");
    const buf = await makeDocx(body);
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs).toHaveLength(7);
    for (const paragraph of paragraphs.slice(0, 5)) {
      expect(paragraph.editable).toBe(false);
      expect(paragraph.rejectReason).toBe("complex-structure");
      expect(paragraph.rejectReason).not.toBe("package");
    }
    expect(paragraphs[5]).toMatchObject({ editable: false, rejectReason: "no-text" });
    expect(paragraphs[6]).toMatchObject({ editable: false, rejectReason: "no-text", text: "" });
    await expect(
      applyDocxParagraphEdit(buf, {
        paragraphIndex: 6,
        paragraphTextSha256: paragraphs[6]!.paragraphTextSha256,
        newText: "filled",
      }),
    ).rejects.toMatchObject({ code: "no-text" });
  });

  it("does not enumerate non-body paragraphs and they occupy no index", async () => {
    const body =
      simplePara("before") +
      `<w:tbl><w:tr><w:tc>${simplePara("cell text")}</w:tc></w:tr></w:tbl>` +
      `<w:p><w:r><w:drawing><w:txbxContent>${simplePara("boxed text")}</w:txbxContent></w:drawing></w:r></w:p>` +
      simplePara("after");
    const buf = await makeDocx(body);
    const paragraphs = await listDocxParagraphs(buf);
    // Outer drawing paragraph is enumerated (direct body child) read-only; its
    // first descendant w:t is the nested textbox text, shown for display only.
    expect(paragraphs.map((p) => p.text)).toEqual(["before", "boxed text", "after"]);
    expect(paragraphs.map((p) => p.paragraphIndex)).toEqual([0, 1, 2]);
    expect(paragraphs[1]).toMatchObject({ editable: false });

    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 2,
      paragraphTextSha256: createHash("sha256").update("after").digest("hex"),
      newText: "after changed",
    });
    const entries = await unzipEntries(out);
    const documentAfter = entries.get("word/document.xml")!.toString("utf8");
    expect(documentAfter).toContain("cell text");
    expect(documentAfter).toContain("boxed text");
    expect(documentAfter).toContain("after changed");
  });

  it("recognizes the main namespace under a different prefix", async () => {
    const xml = `<?xml version="1.0"?><word:document xmlns:word="${W_NS}"><word:body><word:p><word:r><word:t>prefixed</word:t></word:r></word:p></word:body></word:document>`;
    const zip = new JSZip();
    zip.file("[Content_Types].xml", "<Types/>");
    zip.file("word/document.xml", xml);
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]).toMatchObject({ text: "prefixed", editable: true });
  });

  it("does not recognize w:t bound to a foreign namespace", async () => {
    const body = `<w:p><w:r><z:t xmlns:z="urn:not-word">foreign</z:t></w:r></w:p>`;
    const buf = await makeDocx(body);
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]!.editable).toBe(false);
  });
});

describe("package-level rejection (distinct from paragraph non-editable)", () => {
  it("rejects invalid zip bytes on both operations", async () => {
    const bad = Buffer.from("not a zip at all");
    await expect(listDocxParagraphs(bad)).rejects.toBeInstanceOf(DocxPackageError);
    await expect(
      applyDocxParagraphEdit(bad, { paragraphIndex: 0, paragraphTextSha256: "x".repeat(64), newText: "y" }),
    ).rejects.toBeInstanceOf(DocxPackageError);
  });

  it("rejects a package without word/document.xml", async () => {
    const zip = new JSZip();
    zip.file("[Content_Types].xml", "<Types/>");
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    await expect(listDocxParagraphs(buf)).rejects.toBeInstanceOf(DocxPackageError);
  });

  it("rejects DOCTYPE in document.xml", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      `<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY x "y">]>${documentXml(simplePara("a")).replace(/^<\?xml[^>]*\?>\n?/, "")}`,
    );
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    await expect(listDocxParagraphs(buf)).rejects.toBeInstanceOf(DocxPackageError);
  });

  it("rejects packages carrying comments or revisions anywhere", async () => {
    const withComments = await makeDocx(simplePara("a"), {
      "word/comments.xml": `<?xml version="1.0"?><w:comments xmlns:w="${W_NS}"><w:comment w:id="1"><w:p><w:r><w:t>note</w:t></w:r></w:p></w:comment></w:comments>`,
    });
    await expect(listDocxParagraphs(withComments)).rejects.toBeInstanceOf(DocxPackageError);

    const withRevision = await makeDocx(
      simplePara("a") + `<w:p><w:ins w:id="1"><w:r><w:t>inserted</w:t></w:r></w:ins></w:p>`,
    );
    await expect(listDocxParagraphs(withRevision)).rejects.toBeInstanceOf(DocxPackageError);
  });

  it("rejects malformed XML as package error, not paragraph state", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", `<w:document xmlns:w="${W_NS}"><w:body><w:p></w:body></w:document>`);
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    await expect(listDocxParagraphs(buf)).rejects.toBeInstanceOf(DocxPackageError);
  });
});

describe("applyDocxParagraphEdit", () => {
  it("edits one ED-018 paragraph and preserves every other entry byte-for-byte", async () => {
    const buf = await makeDocx(ED018_BODY);
    const before = await unzipEntries(buf);
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 1,
      paragraphTextSha256: createHash("sha256").update("Revenue grew steadily this quarter.").digest("hex"),
      newText: "Revenue grew sharply this quarter.",
    });
    const after = await unzipEntries(out);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const name of before.keys()) {
      if (name === "word/document.xml") continue;
      expect(after.get(name)!.equals(before.get(name)!)).toBe(true);
    }
    const relisted = await listDocxParagraphs(out);
    expect(relisted.map((p) => p.text)).toEqual([
      "Quarterly Report",
      "Revenue grew sharply this quarter.",
      "Marker paragraph for verification.",
    ]);
  });

  it("preserves leading and trailing spaces via xml:space=preserve", async () => {
    const buf = await makeDocx(simplePara("plain"));
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 0,
      paragraphTextSha256: createHash("sha256").update("plain").digest("hex"),
      newText: "  padded  ",
    });
    const relisted = await listDocxParagraphs(out);
    expect(relisted[0]!.text).toBe("  padded  ");
    const entries = await unzipEntries(out);
    const doc = new DOMParser().parseFromString(entries.get("word/document.xml")!.toString("utf8"), "application/xml");
    expect(doc.getElementsByTagNameNS(W_NS, "t")[0]!.getAttributeNS(XML_NS, "space")).toBe("preserve");
  });

  it("round-trips XML special characters in new text", async () => {
    const buf = await makeDocx(simplePara("a &amp; b"));
    const before = await listDocxParagraphs(buf);
    expect(before[0]!.text).toBe("a & b");
    const newText = `x < y & "z" 'q' > done`;
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 0,
      paragraphTextSha256: before[0]!.paragraphTextSha256,
      newText,
    });
    const relisted = await listDocxParagraphs(out);
    expect(relisted[0]!.text).toBe(newText);
  });

  it("rejects a stale paragraph digest without producing bytes", async () => {
    const buf = await makeDocx(ED018_BODY);
    await expect(
      applyDocxParagraphEdit(buf, {
        paragraphIndex: 1,
        paragraphTextSha256: createHash("sha256").update("some other text").digest("hex"),
        newText: "changed",
      }),
    ).rejects.toMatchObject({ code: "paragraph-changed" });
  });

  it("rejects editing a non-editable paragraph and an out-of-range index", async () => {
    const mixed = `<w:p><w:r><w:t>one</w:t></w:r><w:r><w:t>two</w:t></w:r></w:p>`;
    const buf = await makeDocx(mixed + simplePara("ok"));
    const paragraphs = await listDocxParagraphs(buf);
    await expect(
      applyDocxParagraphEdit(buf, {
        paragraphIndex: 0,
        paragraphTextSha256: paragraphs[0]!.paragraphTextSha256,
        newText: "changed",
      }),
    ).rejects.toMatchObject({ code: "multi-run" });
    await expect(
      applyDocxParagraphEdit(buf, {
        paragraphIndex: 99,
        paragraphTextSha256: "x".repeat(64),
        newText: "changed",
      }),
    ).rejects.toMatchObject({ code: "paragraph-not-found" });
    await expect(
      applyDocxParagraphEdit(buf, {
        paragraphIndex: 0,
        paragraphTextSha256: paragraphs[0]!.paragraphTextSha256,
        newText: "changed",
      }),
    ).rejects.toBeInstanceOf(DocxParagraphError);
  });

  it("keeps paragraph properties and run properties untouched on the edited paragraph", async () => {
    const styled = `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="24"/></w:rPr><w:t>styled</w:t></w:r></w:p>`;
    const buf = await makeDocx(styled);
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs[0]).toMatchObject({ editable: true });
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 0,
      paragraphTextSha256: paragraphs[0]!.paragraphTextSha256,
      newText: "restyled text",
    });
    const entries = await unzipEntries(out);
    const documentAfter = entries.get("word/document.xml")!.toString("utf8");
    expect(documentAfter).toContain(`<w:pStyle w:val="Normal"/>`);
    expect(documentAfter).toContain(`<w:sz w:val="24"/>`);
    expect(documentAfter).toContain("restyled text");
    expect(documentAfter).not.toContain("styled</w:t>");
  });

  it("preserves non-ASCII edge whitespace via xml:space=preserve", async () => {
    const buf = await makeDocx(simplePara("plain"));
    const newText = "\u3000padded\u00a0";
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 0,
      paragraphTextSha256: createHash("sha256").update("plain").digest("hex"),
      newText,
    });
    const relisted = await listDocxParagraphs(out);
    expect(relisted[0]!.text).toBe(newText);
    const entries = await unzipEntries(out);
    const doc = new DOMParser().parseFromString(entries.get("word/document.xml")!.toString("utf8"), "application/xml");
    expect(doc.getElementsByTagNameNS(W_NS, "t")[0]!.getAttributeNS(XML_NS, "space")).toBe("preserve");
  });

  it("removes an existing xml:space when the new text has no edge whitespace", async () => {
    const buf = await makeDocx(`<w:p><w:r><w:t xml:space="preserve">plain</w:t></w:r></w:p>`);
    const paragraphs = await listDocxParagraphs(buf);
    expect(paragraphs[0]).toMatchObject({ editable: true, text: "plain" });
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 0,
      paragraphTextSha256: paragraphs[0]!.paragraphTextSha256,
      newText: "changed",
    });
    const relisted = await listDocxParagraphs(out);
    expect(relisted[0]!.text).toBe("changed");
    const entries = await unzipEntries(out);
    const doc = new DOMParser().parseFromString(entries.get("word/document.xml")!.toString("utf8"), "application/xml");
    expect(doc.getElementsByTagNameNS(W_NS, "t")[0]!.getAttributeNS(XML_NS, "space")).toBeNull();
  });

  it("rejects when the write step accidentally mutates a non-target attribute", async () => {
    const buf = await makeDocx(ED018_BODY);
    const paragraphs = await listDocxParagraphs(buf);
    const proto = XMLSerializer.prototype as unknown as { serializeToString(node: unknown): string };
    const originalSerialize = proto.serializeToString.bind(new XMLSerializer());
    const spy = vi.spyOn(proto, "serializeToString").mockImplementation((node: unknown) => {
      const root = ((node as { documentElement?: XmlElement }).documentElement ?? node) as XmlElement;
      const body = Array.from(root.childNodes).find(
        (child): child is XmlElement => child.nodeType === 1,
      )!;
      const firstParagraph = Array.from(body.childNodes).find(
        (child): child is XmlElement => child.nodeType === 1 && child.localName === "p",
      )!;
      firstParagraph.setAttribute("data-accidental", "1");
      return originalSerialize(node);
    });
    try {
      await expect(
        applyDocxParagraphEdit(buf, {
          paragraphIndex: 1,
          paragraphTextSha256: paragraphs[1]!.paragraphTextSha256,
          newText: "changed",
        }),
      ).rejects.toMatchObject({ code: "fidelity-mismatch" });
    } finally {
      spy.mockRestore();
    }
    // Spy is reliably restored: a clean edit succeeds afterwards.
    const out = await applyDocxParagraphEdit(buf, {
      paragraphIndex: 1,
      paragraphTextSha256: paragraphs[1]!.paragraphTextSha256,
      newText: "changed",
    });
    expect((await listDocxParagraphs(out))[1]!.text).toBe("changed");
  });
});
