import type { NoteTask } from '../../shared/note-tasks';
type Check = { text: string; line: number; from: number; to: number };
const pattern = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/;
function key(text: string) {
  return text.trim().replace(pattern, '$1 $3');
}
export function mismatches(checks: Check[], tasks: NoteTask[]) {
  const found: { check: Check; task: NoteTask; done: boolean }[] = [];
  for (const task of tasks) {
    if (
      !task.quote ||
      !task.sourceLine ||
      task.quote.length >= 512 ||
      !['todo', 'done'].includes(task.status)
    )
      continue;
    const match = checks.filter((c) => key(c.text) === key(task.quote!));
    if (
      match.length !== 1 ||
      tasks.filter((t) => t.quote && key(t.quote) === key(task.quote!)).length !== 1
    )
      continue;
    const marker = match[0].text.match(pattern);
    if (!marker) continue;
    const done = marker[2] !== ' ';
    if (done !== (task.status === 'done')) found.push({ check: match[0], task, done });
  }
  return found;
}
export function changeCheck(markdown: string, check: Check, done: boolean) {
  const line = markdown.slice(check.from, check.to);
  if (line.trim() !== check.text || !pattern.test(line.trim()))
    throw Error('原文已变更，请重新核对关联');
  return (
    markdown.slice(0, check.from) +
    line.replace(
      /^(\s*(?:[-*+]|\d+[.)])\s+\[)[ xX]\]/,
      (_, prefix) => prefix + (done ? 'x' : ' ') + ']',
    ) +
    markdown.slice(check.to)
  );
}
