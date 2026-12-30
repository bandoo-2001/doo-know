// Unpacked source still works with no build. The release bundles the main
// assistant's safe Markdown/MathML renderer in place of this text fallback.
// Without a build, panel.css uses its fallback palette.
export function applyPanelTheme() {}
export function present(text) {
  const el = document.createElement('p');
  el.textContent = text;
  return el;
}
