// Moves the keyboard to where the user carries on, unless they have gone somewhere else on the page meanwhile.
export function moveFocus(target, from) {
  const at = document.activeElement;
  if (!at || at === document.body || from.contains(at)) target.focus({ preventScroll: true });
}
