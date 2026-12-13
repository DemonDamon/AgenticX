import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MessageAttachment } from "../../store";
import { renderUserMessageInlineBody } from "./user-message-inline";

function visibleText(html: string): string {
  // Chip titles legitimately carry the full path for hover; strip attrs so
  // assertions measure only what the reader sees in the bubble.
  return html.replace(/title="[^"]*"/g, "");
}

const DIR_ATTACHMENT: MessageAttachment = {
  name: "@dir:文档:/tmp/docs",
  mimeType: "text/plain",
  size: 0,
  sourcePath: "/tmp/docs",
  composerRefLabel: "文档",
  referenceToken: true,
};

describe("renderUserMessageInlineBody persisted @dir tokens", () => {
  it("renders a folder chip for a persisted @@dir token with no attachment row", () => {
    const body =
      "你就看一下这个就可以了 @@dir:Re_中移国际2026年AI平台与能力建设项目需求范围调整:/Users/damon/.agenticx/taskspaces/2d1cf495-69f0-4df2-b380-444cff07fd7a/default/Re_中移国际2026年AI平台与能力建设项目需求范围调整";
    const html = visibleText(
      renderToStaticMarkup(<>{renderUserMessageInlineBody(body, [])}</>),
    );
    expect(html).toContain("你就看一下这个就可以了");
    expect(html).toContain("agx-composer-inline-chip");
    expect(html).toContain("Re_中移国际2026年AI平台与能力建设项目需求范围调整");
    expect(html).not.toContain("@@dir:");
    expect(html).not.toContain("/Users/damon/.agenticx/taskspaces");
  });

  it("keeps trailing text after a persisted @@dir token", () => {
    const html = visibleText(
      renderToStaticMarkup(
        <>{renderUserMessageInlineBody("看下这个 @@dir:文档:/tmp/docs 后面的说明", [])}</>,
      ),
    );
    expect(html).toContain("agx-composer-inline-chip");
    expect(html).toContain("后面的说明");
    expect(html).not.toContain("@@dir:");
  });

  it("does not swallow sentence punctuation after a persisted @@dir token", () => {
    const html = visibleText(
      renderToStaticMarkup(
        <>{renderUserMessageInlineBody("看下@@dir:文档:/tmp/docs，你看下", [])}</>,
      ),
    );
    expect(html).toContain("agx-composer-inline-chip");
    expect(html).toContain("，你看下");
    expect(html).not.toContain("@@dir:");
    expect(html).not.toContain("/tmp/docs，");
  });

  it("still renders the folder chip when attachment meta is present", () => {
    const html = visibleText(
      renderToStaticMarkup(
        <>{renderUserMessageInlineBody("看下 @文档", [DIR_ATTACHMENT])}</>,
      ),
    );
    expect(html).toContain("agx-composer-inline-chip");
    expect(html).toContain("docs");
  });

  it("leaves plain @ text untouched when there is no dir token", () => {
    const html = visibleText(
      renderToStaticMarkup(<>{renderUserMessageInlineBody("邮箱是 a@b.com", [])}</>),
    );
    expect(html.replace(/<[^>]+>/g, "")).toContain("@b.com");
    expect(html).not.toContain("agx-composer-inline-chip");
  });
});
