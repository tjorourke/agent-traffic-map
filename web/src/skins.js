// Solo brand is the one design, in light and dark: the same design with the surfaces
// swapped. Its values for the shared tokens are in skins.css.
export const SCALE = 15 / 14 // the design reads at 15px where the base sheet reads at 14

export function paint(theme) {
  const root = document.documentElement
  root.dataset.skin = 'b'
  root.dataset.theme = theme
}
