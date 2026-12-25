import { useId, useLayoutEffect, useRef, useState } from "react";
import { Bot, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TeamMember } from "../api";

type Agent = { id: string; name: string; label: string };
type Mention = { start: number; end: number; id: string };
type Picker = { start: number; end: number; query: string };
const boundary = /[\s@，。！？；：、,.!?:;()（）“”"']/;
const emailPrefix = /[a-zA-Z0-9._%+-]/;

export function teamAgents(teamId: string, members: TeamMember[]): Agent[] {
  const agents = members
    .filter((m) => m.team_id === teamId && m.member_kind === "agent")
    .map((m) => ({ id: m.member_id, name: m.role_name.trim() || m.role_key.trim() || m.member_id }));
  const counts = new Map<string, number>();
  for (const { name } of agents) counts.set(name, (counts.get(name) ?? 0) + 1);
  // 只有重名才附加成员标识，让复制、粘贴和重新编辑也能保留选择。
  return agents.map(({ id, name }) => ({ id, name, label: counts.get(name) === 1 ? name : `${name}[${id}]` }));
}

/** 始终从当前文本取顺序，不另外维护一份会随剪切、撤销失效的 ID 列表。 */
export function resolveMentions(text: string, agents: Agent[]) {
  const matches: Mention[] = [];
  const longestFirst = [...agents].sort((a, b) => b.label.length - a.label.length);
  for (let start = text.indexOf("@"); start !== -1; start = text.indexOf("@", start + 1)) {
    if (start && emailPrefix.test(text[start - 1])) continue;
    const rest = text.slice(start + 1);
    const fits = (label: string) =>
      rest.startsWith(label) && (rest.length === label.length || boundary.test(rest[label.length]));
    const found = longestFirst.find(({ label }) => fits(label));
    if (!found) {
      const duplicate = agents.find(({ name }) => fits(name));
      const mention = `@${duplicate?.name ?? rest.split(boundary, 1)[0]}`;
      return { matches, issue: { mention, duplicate: !!duplicate, start } };
    }
    const end = start + 1 + found.label.length;
    matches.push({ start, end, id: found.id });
    start = end - 1;
  }
  return { matches, issue: null };
}

type Props = {
  agents: Agent[];
  resolved: ReturnType<typeof resolveMentions>;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

export function FlowMentions({ agents, resolved: { matches, issue }, value, disabled, onChange }: Props) {
  const { t } = useTranslation("workspace");
  const uid = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const highlights = useRef<HTMLDivElement>(null);
  const caret = useRef<number | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [active, setActive] = useState(0);
  const options = picker ? agents.filter((a) => a.label.toLowerCase().includes(picker.query.toLowerCase())) : [];
  const open = !!picker && !disabled && (options.length > 0 || !picker.query);
  const showIssue = issue && !(open && issue.start === picker.start && !issue.duplicate);

  useLayoutEffect(() => {
    if (input.current && caret.current !== null) {
      input.current.focus();
      input.current.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [value, picker]);

  function replace(start: number, end: number, insert: string) {
    caret.current = start + insert.length;
    setPicker(null);
    onChange(value.slice(0, start) + insert + value.slice(end));
  }

  function choose(agent: Agent) {
    if (!picker) return;
    const { start, end } = picker;
    const space = start > 0 && !boundary.test(value[start - 1]) ? " " : "";
    replace(start, value[end] === " " ? end + 1 : end, `${space}@${agent.label} `);
  }

  function updatePicker(el: HTMLTextAreaElement, fromPlus = false) {
    const { value: text, selectionStart: start, selectionEnd: end } = el;
    setActive(0);
    if (text === value && start === end) {
      const current = matches.find((m) => m.start < start && start <= m.end);
      if (current) {
        // 点击角色内部可整段换人；在角色末尾点加号则追加。
        const from = fromPlus && start === current.end ? start : current.start;
        setPicker({ start: from, end: current.end, query: "" });
        return;
      }
      if (issue && issue.start < start && start <= issue.start + issue.mention.length) {
        setPicker({ start: issue.start, end: issue.start + issue.mention.length, query: "" });
        return;
      }
    }
    const prefix = text.slice(0, start);
    const at = prefix.lastIndexOf("@");
    const query = prefix.slice(at + 1);
    const typing = at >= 0 && !emailPrefix.test(text[at - 1] ?? "") && !boundary.test(query);
    setPicker(typing ? { start: at, end, query: fromPlus ? "" : query } : fromPlus ? { start, end, query: "" } : null);
  }

  return (
    <div>
      <label htmlFor={uid} className="mb-2 block font-medium text-text-primary">
        <span aria-hidden="true" className="mr-1 text-status-error">*</span>{t("teams.flows.composer.description")}
      </label>
      <div className="agx-theme-focus-ring relative rounded-2xl border border-border-strong bg-surface-cardSolid p-3">
        <div className="relative text-[15px] leading-6">
          <div ref={highlights} aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-transparent">
            {matches.map(({ start, end }, i) => (
              <span key={start}>
                {value.slice(matches[i - 1]?.end ?? 0, start)}
                <span className="rounded bg-[var(--chat-composer-chip-bg)]">{value.slice(start, end)}</span>
              </span>
            ))}
            {value.slice(matches[matches.length - 1]?.end ?? 0)}{"\u200b"}
          </div>
          <textarea ref={input} id={uid} required autoFocus disabled={disabled} value={value}
            placeholder={t("teams.flows.composer.placeholder")}
            className="relative block h-28 w-full resize-none bg-transparent p-0 text-text-primary outline-none placeholder:text-text-faint"
            aria-invalid={!!showIssue} aria-describedby={showIssue ? `${uid}-issue` : undefined}
            aria-controls={open ? `${uid}-list` : undefined} aria-autocomplete="list"
            aria-activedescendant={open && options[active] ? `${uid}-${active}` : undefined}
            onScroll={(e) => { if (highlights.current) highlights.current.scrollTop = e.currentTarget.scrollTop; }}
            onChange={(e) => { onChange(e.currentTarget.value); updatePicker(e.currentTarget); }}
            onClick={(e) => updatePicker(e.currentTarget)}
            onBlur={() => setPicker(null)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (open && e.key === "Escape") {
                e.stopPropagation();
                setPicker(null);
              } else if (open && options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                const next = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
                setActive(next);
                document.getElementById(`${uid}-${next}`)?.scrollIntoView?.({ block: "nearest" });
              } else if (open && options[active] && e.key === "Enter") {
                e.preventDefault();
                choose(options[active]);
              } else if (e.key === "Backspace" && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
                const pos = e.currentTarget.selectionStart;
                const match = matches.find(({ end }) => end === pos || (end + 1 === pos && value[end] === " "));
                if (match) { e.preventDefault(); replace(match.start, pos, ""); }
              } else if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
                setPicker(null);
              }
            }}
          />
        </div>
        <button type="button" aria-label={t("teams.flows.composer.add")} disabled={disabled}
          aria-expanded={open} aria-haspopup="listbox"
          className="mt-1 flex h-7 w-7 items-center justify-center rounded-lg text-text-primary hover:bg-surface-hover"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!input.current) return;
            input.current.focus();
            updatePicker(input.current, true);
          }}>
          <Plus size={18} />
        </button>
        {open && (
          <div id={`${uid}-list`} role="listbox" aria-label={t("teams.flows.composer.add")}
            onMouseDown={(e) => e.preventDefault()}
            className="absolute left-2 top-full z-10 mt-1 max-h-28 w-64 max-w-[95%] overflow-y-auto rounded-lg border border-border-strong bg-surface-popover p-1 shadow-md">
            {options.length === 0 && <p className="p-2 text-xs text-text-muted">{t("teams.flows.composer.empty")}</p>}
            {options.map((agent, index) => (
              <button key={agent.id} id={`${uid}-${index}`} role="option" type="button" tabIndex={-1}
                aria-selected={active === index} onMouseEnter={() => setActive(index)} onClick={() => choose(agent)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-text-primary aria-selected:bg-surface-cardStrong">
                <Bot size={15} className="shrink-0 text-text-muted" />
                <span className="truncate">{agent.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {showIssue && (
        <p id={`${uid}-issue`} role="alert" className="mt-1.5 break-words text-xs text-status-error">
          {issue.duplicate
            ? t("teams.flows.composer.duplicate", { mention: issue.mention })
            : t("teams.flows.composer.unknown", { mention: issue.mention })}
        </p>
      )}
    </div>
  );
}
