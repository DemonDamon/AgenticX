import { useTranslation } from "react-i18next";
import type { CardDiff, CardField } from "./api";
import { formatCardValue } from "./card-utils";

const FIELD_LABEL_KEY: Record<CardField, string> = {
  prompt: "teams.card.field.prompt",
  tools: "teams.card.field.tools",
  skills: "teams.card.field.skills",
  brains: "teams.card.field.brains",
};

const CELL_CLASS = "px-2 py-1.5 align-top text-xs";

type Props = {
  diff: CardDiff;
  beforeLabel: string;
  afterLabel: string;
  /** changes 为空时显示的一行提示。 */
  emptyText: string;
};

export function CardDiffTable({ diff, beforeLabel, afterLabel, emptyText }: Props) {
  const { t } = useTranslation("workspace");
  if (diff.changes.length === 0) {
    return <p className="text-xs leading-relaxed text-text-muted">{emptyText}</p>;
  }
  return (
    <table className="w-full border-collapse text-text-primary">
      <thead>
        <tr className="text-left text-xs text-text-muted">
          <th className={`${CELL_CLASS} w-20 font-medium`} />
          <th className={`${CELL_CLASS} font-medium`}>{beforeLabel}</th>
          <th className={`${CELL_CLASS} font-medium`}>{afterLabel}</th>
        </tr>
      </thead>
      <tbody>
        {diff.changes.map((change) => {
          const cellText = (value: unknown) => {
            const text = formatCardValue(value);
            return text === "" ? t("teams.card.emptyValue") : text;
          };
          return (
            <tr key={change.field} className="border-t border-border">
              <td className={`${CELL_CLASS} text-text-muted`}>{t(FIELD_LABEL_KEY[change.field])}</td>
              <td className={`${CELL_CLASS} whitespace-pre-wrap break-words`}>{cellText(change.before)}</td>
              <td className={`${CELL_CLASS} whitespace-pre-wrap break-words`}>{cellText(change.after)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
