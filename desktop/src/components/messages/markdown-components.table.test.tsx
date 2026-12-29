import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import {
  chatMarkdownComponents,
  chatRehypePlugins,
  chatRemarkPlugins,
} from "./markdown-components";

const TABLE = `
| Plan | Limits | Support |
| --- | --- | --- |
| Free | 5 projects<br>1 user | Forum |
| Team | 50 projects<br>10 users | Mail<br>Chat |
| Pro | No limit | Mail<br>Chat<br>Phone |
`;

describe("chat markdown tables with line breaks", () => {
  it("breaks the line at every <br> of a cell", () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ReactMarkdown
          remarkPlugins={chatRemarkPlugins}
          rehypePlugins={chatRehypePlugins}
          components={chatMarkdownComponents}
        >
          {TABLE}
        </ReactMarkdown>
      </I18nextProvider>,
    );

    expect(html).not.toContain("&lt;br");
    expect(html.match(/<br\/>/g)?.length).toBe(5);
    expect(html).toContain("5 projects<br/>1 user");
    expect(html).toContain("Mail<br/>Chat");
    expect(html).toContain("Mail<br/>Chat<br/>Phone");
  });
});
