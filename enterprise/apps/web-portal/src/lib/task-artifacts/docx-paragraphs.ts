/**
 * ED-020 §5.1: docx body-paragraph enumeration and single-paragraph text edits.
 *
 * Pure functions over bytes. Only "simple body paragraphs" (the ED-018
 * add_paragraph shape: direct w:body child, exactly one w:r, exactly one
 * w:t) are editable; everything else is enumerated read-only or rejected
 * at package level. No filesystem, network or storage access here.
 */
import { createHash } from "node:crypto";
import { DOMParser, XMLSerializer, type Element as XmlElement } from "@xmldom/xmldom";
import JSZip from "jszip";

type XmlDocument = ReturnType<InstanceType<typeof DOMParser>["parseFromString"]>;

export const WORD_MAIN_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const DOCUMENT_XML = "word/document.xml";

export type ParagraphRejectReason = "multi-run" | "complex-structure" | "no-text";

export interface DocxParagraph {
  paragraphIndex: number;
  text: string;
  paragraphTextSha256: string;
  editable: boolean;
  rejectReason?: ParagraphRejectReason;
}

/** Package is structurally invalid or carries package-level features: no paragraph is editable. */
export class DocxPackageError extends Error {
  readonly code = "package" as const;
  constructor(message: string) {
    super(message);
    this.name = "DocxPackageError";
  }
}

/** A single paragraph cannot be edited (or has changed / does not exist). */
export class DocxParagraphError extends Error {
  constructor(
    readonly code: ParagraphRejectReason | "paragraph-changed" | "paragraph-not-found" | "fidelity-mismatch",
    message: string,
  ) {
    super(message);
    this.name = "DocxParagraphError";
  }
}

export function sha256Hex(buffer: Buffer | Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

const REVISION_ELEMENTS = new Set([
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "moveFromRangeStart",
  "moveFromRangeEnd",
  "moveToRangeStart",
  "moveToRangeEnd",
]);

/** Elements that make a paragraph non-simple (main namespace unless noted). */
const FORBIDDEN_MAIN = new Set([
  "hyperlink",
  "smartTag",
  "fldSimple",
  "instrText",
  "fldChar",
  "drawing",
  "pict",
  "object",
  "txbxContent",
  "bookmarkStart",
  "bookmarkEnd",
  "commentRangeStart",
  "commentRangeEnd",
  "proofErr",
  "permStart",
  "permEnd",
  "ruby",
  "footnoteReference",
  "endnoteReference",
  "sym",
  "tab",
  "br",
  "cr",
  "noBreakHyphen",
  "lastRenderedPageBreak",
  "annotationRef",
  ...REVISION_ELEMENTS,
]);
const FORBIDDEN_MATH = new Set(["oMath", "oMathPara"]);

function isEl(node: XmlElement, ns: string, local: string): boolean {
  return node.namespaceURI === ns && node.localName === local;
}

function elementChildren(node: XmlElement): XmlElement[] {
  return Array.from(node.childNodes).filter((child): child is XmlElement => child.nodeType === 1);
}

function parseXmlStrict(xml: string): XmlDocument {
  const fail = () => {
    throw new DocxPackageError("Invalid document.xml");
  };
  try {
    return new DOMParser({
      onError: (level) => {
        if (level !== "warning") fail();
      },
    }).parseFromString(xml, "application/xml");
  } catch (error) {
    if (error instanceof DocxPackageError) throw error;
    fail();
    throw error;
  }
}

/** True when an XML part has children below its root element (not just prolog + empty root). */
function partHasChildElements(xml: string): boolean {
  const withoutProlog = xml.replace(/^\s*<\?xml[\s\S]*?\?>/, "");
  const rootOpen = withoutProlog.match(/<[^!?][^>]*?>/);
  if (!rootOpen || rootOpen[0].endsWith("/>")) return false;
  const rest = withoutProlog.slice(withoutProlog.indexOf(rootOpen[0]) + rootOpen[0].length);
  const rootClose = rest.lastIndexOf("</");
  const inner = rootClose >= 0 ? rest.slice(0, rootClose) : rest;
  return inner.trim().length > 0;
}

interface LoadedPackage {
  entries: Map<string, Buffer>;
  doc: XmlDocument;
  body: XmlElement;
  paragraphs: XmlElement[];
}

async function loadPackage(buffer: Buffer | Uint8Array): Promise<LoadedPackage> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new DocxPackageError("Not a valid zip package");
  }
  const entries = new Map<string, Buffer>();
  try {
    for (const name of Object.keys(zip.files)) {
      const entry = zip.files[name]!;
      if (entry.dir) continue;
      entries.set(name, await entry.async("nodebuffer"));
    }
  } catch {
    throw new DocxPackageError("Unreadable zip entry");
  }
  const documentBytes = entries.get(DOCUMENT_XML);
  if (!documentBytes) throw new DocxPackageError("Missing word/document.xml");
  const documentText = documentBytes.toString("utf8");
  if (/<!DOCTYPE/i.test(documentText)) throw new DocxPackageError("DOCTYPE is not allowed");

  for (const part of ["word/comments.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
    const bytes = entries.get(part);
    if (bytes && partHasChildElements(bytes.toString("utf8"))) {
      throw new DocxPackageError(`Package-level feature present: ${part}`);
    }
  }

  const doc = parseXmlStrict(documentText);
  const root = doc.documentElement as XmlElement | null;
  if (!root || !isEl(root, WORD_MAIN_NS, "document")) {
    throw new DocxPackageError("document.xml root is not w:document");
  }
  for (const element of Array.from(doc.getElementsByTagName("*")) as XmlElement[]) {
    if (element.namespaceURI === WORD_MAIN_NS && element.localName && REVISION_ELEMENTS.has(element.localName)) {
      throw new DocxPackageError(`Revision element present: ${element.localName}`);
    }
  }
  const body = elementChildren(root).find((child) => isEl(child, WORD_MAIN_NS, "body"));
  if (!body) throw new DocxPackageError("document.xml has no w:body");
  const paragraphs = elementChildren(body).filter((child) => isEl(child, WORD_MAIN_NS, "p"));
  return { entries, doc, body, paragraphs };
}

function descendantElements(root: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (node: XmlElement) => {
    for (const child of elementChildren(node)) {
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function firstDescendantTextElement(paragraph: XmlElement): XmlElement | undefined {
  return descendantElements(paragraph).find((el) => isEl(el, WORD_MAIN_NS, "t"));
}

interface Classification {
  editable: boolean;
  rejectReason?: ParagraphRejectReason;
  text: string;
  targetTextElement?: XmlElement;
}

function classifyParagraph(paragraph: XmlElement): Classification {
  const descendants = descendantElements(paragraph);
  const hasForbidden = descendants.some(
    (el) =>
      (el.namespaceURI === WORD_MAIN_NS && el.localName && FORBIDDEN_MAIN.has(el.localName)) ||
      (el.namespaceURI === MATH_NS && el.localName && FORBIDDEN_MATH.has(el.localName)),
  );
  if (hasForbidden) {
    return { editable: false, rejectReason: "complex-structure", text: firstDescendantTextElement(paragraph)?.textContent ?? "" };
  }

  const children = elementChildren(paragraph);
  const runs = children.filter((child) => isEl(child, WORD_MAIN_NS, "r"));
  if (runs.length > 1) {
    return { editable: false, rejectReason: "multi-run", text: firstDescendantTextElement(paragraph)?.textContent ?? "" };
  }

  let rest = children;
  if (rest[0] && isEl(rest[0], WORD_MAIN_NS, "pPr")) rest = rest.slice(1);
  if (rest.length !== 1 || !isEl(rest[0]!, WORD_MAIN_NS, "r")) {
    const firstText = firstDescendantTextElement(paragraph);
    return {
      editable: false,
      rejectReason: firstText ? "complex-structure" : "no-text",
      text: firstText?.textContent ?? "",
    };
  }

  const runChildren = elementChildren(rest[0]!);
  let runRest = runChildren;
  if (runRest[0] && isEl(runRest[0], WORD_MAIN_NS, "rPr")) runRest = runRest.slice(1);
  if (runRest.length !== 1 || !isEl(runRest[0]!, WORD_MAIN_NS, "t")) {
    const firstText = firstDescendantTextElement(paragraph);
    return {
      editable: false,
      rejectReason: firstText ? "complex-structure" : "no-text",
      text: firstText?.textContent ?? "",
    };
  }

  const textElement = runRest[0]!;
  if (elementChildren(textElement).length > 0) {
    return { editable: false, rejectReason: "complex-structure", text: textElement.textContent ?? "" };
  }
  const textValue = textElement.textContent ?? "";
  if (textValue === "") {
    return { editable: false, rejectReason: "no-text", text: "" };
  }
  return { editable: true, text: textValue, targetTextElement: textElement };
}

export async function listDocxParagraphs(buffer: Buffer | Uint8Array): Promise<DocxParagraph[]> {
  const loaded = await loadPackage(buffer);
  return loaded.paragraphs.map((paragraph, index) => {
    const classified = classifyParagraph(paragraph);
    return {
      paragraphIndex: index,
      text: classified.text,
      paragraphTextSha256: sha256Hex(Buffer.from(classified.text, "utf8")),
      editable: classified.editable,
      ...(classified.rejectReason ? { rejectReason: classified.rejectReason } : {}),
    };
  });
}

function attributeSnapshot(element: XmlElement, maskXmlSpace: boolean): string[] {
  const attrs: string[] = [];
  for (let i = 0; i < element.attributes.length; i++) {
    const attr = element.attributes[i]!;
    const ns = attr.namespaceURI ?? "";
    const local = attr.localName ?? attr.name;
    if (maskXmlSpace && ((ns === XML_NS && local === "space") || attr.name === "xml:space" || local === "xml:space")) continue;
    attrs.push(`${ns}|${local}|${attr.value}`);
  }
  return attrs.sort();
}

/** Unicode-aware edge-whitespace test (covers ASCII space and non-ASCII spaces). */
function hasEdgeWhitespace(text: string): boolean {
  return text.trim() !== text;
}

/** Parallel tree compare; the target w:t subtree is masked (text + xml:space) and checked by caller. */
function treesMatchExceptTarget(before: XmlElement, after: XmlElement, targetTextElement: XmlElement, newText: string): boolean {
  const walk = (a: XmlElement, b: XmlElement, masked: boolean): boolean => {
    if (a.namespaceURI !== b.namespaceURI || a.localName !== b.localName) return false;
    const isTarget = a === targetTextElement;
    const aAttrs = attributeSnapshot(a, isTarget);
    const bAttrs = attributeSnapshot(b, isTarget);
    if (aAttrs.length !== bAttrs.length || aAttrs.some((value, i) => value !== bAttrs[i])) return false;
    if (isTarget) {
      if ((b.textContent ?? "") !== newText) return false;
      const spaceAttr = b.getAttributeNS(XML_NS, "space") ?? b.getAttribute("xml:space");
      return hasEdgeWhitespace(newText) ? spaceAttr === "preserve" : spaceAttr === null;
    }
    if (a.childNodes.length !== b.childNodes.length) return false;
    for (let i = 0; i < a.childNodes.length; i++) {
      const aChild = a.childNodes[i]!;
      const bChild = b.childNodes[i]!;
      if (aChild.nodeType !== bChild.nodeType) return false;
      if (aChild.nodeType === 1) {
        if (!walk(aChild as XmlElement, bChild as XmlElement, masked)) return false;
      } else if ((aChild.nodeValue ?? "") !== (bChild.nodeValue ?? "")) {
        return false;
      }
    }
    return true;
  };
  return walk(before, after, false);
}

async function assertFidelityPreserved(
  beforeEntries: Map<string, Buffer>,
  pristineRoot: XmlElement,
  pristineTargetTextElement: XmlElement,
  afterBuffer: Buffer,
  newText: string,
): Promise<void> {
  const fail = () => {
    throw new DocxParagraphError("fidelity-mismatch", "Edited package does not preserve non-target content");
  };
  let after: LoadedPackage;
  try {
    after = await loadPackage(afterBuffer);
  } catch {
    fail();
    return;
  }
  const beforeNames = [...beforeEntries.keys()].sort();
  const afterNames = [...after.entries.keys()].sort();
  if (beforeNames.length !== afterNames.length || beforeNames.some((name, i) => name !== afterNames[i])) fail();
  for (const name of beforeNames) {
    if (name === DOCUMENT_XML) continue;
    if (!beforeEntries.get(name)!.equals(after.entries.get(name)!)) fail();
  }
  if (
    !treesMatchExceptTarget(
      pristineRoot,
      after.doc.documentElement as XmlElement,
      pristineTargetTextElement,
      newText,
    )
  ) {
    fail();
  }
}

export async function applyDocxParagraphEdit(
  buffer: Buffer | Uint8Array,
  edit: { paragraphIndex: number; paragraphTextSha256: string; newText: string },
): Promise<Buffer> {
  if (!Number.isInteger(edit.paragraphIndex) || edit.paragraphIndex < 0) {
    throw new DocxParagraphError("paragraph-not-found", "Paragraph index is out of range");
  }
  const loaded = await loadPackage(buffer);
  const paragraph = loaded.paragraphs[edit.paragraphIndex];
  if (!paragraph) {
    throw new DocxParagraphError("paragraph-not-found", "Paragraph index is out of range");
  }
  const classified = classifyParagraph(paragraph);
  if (!classified.editable || !classified.targetTextElement) {
    throw new DocxParagraphError(
      classified.rejectReason ?? "complex-structure",
      "Paragraph is not a simple editable body paragraph",
    );
  }
  const actualDigest = sha256Hex(Buffer.from(classified.text, "utf8"));
  if (actualDigest !== edit.paragraphTextSha256) {
    throw new DocxParagraphError("paragraph-changed", "Paragraph text digest does not match the base version");
  }

  // Pristine snapshot BEFORE any mutation: an independent clone of the
  // pre-edit tree, so the fidelity self-check compares against the actual
  // pre-edit state and can detect accidental non-target changes made
  // during the write itself (the loaded.doc is mutated below).
  const pristineRoot = loaded.doc.documentElement!.cloneNode(true) as XmlElement;
  const pristineBody = elementChildren(pristineRoot).find((child) => isEl(child, WORD_MAIN_NS, "body"));
  const pristineParagraph = pristineBody
    ? elementChildren(pristineBody).filter((child) => isEl(child, WORD_MAIN_NS, "p"))[edit.paragraphIndex]
    : undefined;
  const pristineTargetTextElement = pristineParagraph
    ? classifyParagraph(pristineParagraph).targetTextElement
    : undefined;
  if (!pristineTargetTextElement) {
    throw new DocxParagraphError("fidelity-mismatch", "Pristine snapshot does not contain the target text element");
  }

  const textElement = classified.targetTextElement;
  while (textElement.firstChild) textElement.removeChild(textElement.firstChild);
  textElement.appendChild(loaded.doc.createTextNode(edit.newText));
  const hasEdgeSpace = hasEdgeWhitespace(edit.newText);
  if (hasEdgeSpace) {
    textElement.setAttribute("xml:space", "preserve");
  } else if (textElement.getAttributeNS(XML_NS, "space") !== null || textElement.getAttribute("xml:space") !== null) {
    textElement.removeAttribute("xml:space");
  }

  const serialized = new XMLSerializer().serializeToString(loaded.doc);
  const zip = new JSZip();
  for (const [name, bytes] of loaded.entries) {
    zip.file(name, name === DOCUMENT_XML ? serialized : bytes);
  }
  const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await assertFidelityPreserved(loaded.entries, pristineRoot, pristineTargetTextElement, out, edit.newText);
  return out;
}
