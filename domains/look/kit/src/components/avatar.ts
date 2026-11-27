import { view } from "@lemma/web";
import { filled, identicon } from "@lemma/look";
import type { AvatarProps } from "@lemma/look";

/** Rows and columns of an identicon, and the margin around them, in cells. */
const CELLS = [0, 1, 2, 3, 4];
const GRID = 6;

/**
 * The default `avatar` part: the seed's identicon on a tile, its cells in the seed's hue (`--avatar-hue`), at the
 * lightness and saturation the stylesheet's `--avatar-ink` sets, so a theme tunes every avatar at once. Its cells follow
 * its seed.
 */
export const IdenticonAvatar = view<AvatarProps>("IdenticonAvatar", (h, props) => {
  const picture = identicon(props.seed);
  const size = String(props.size ?? 16);
  return h.svg
    .class(`avatar ${props.class ?? ""}`)
    .attrs({ width: size, height: size, viewBox: `0 0 ${GRID} ${GRID}`, "aria-hidden": "true", "shape-rendering": "crispEdges" })
    .style({ "--avatar-hue": String(picture.hue) })
    .children(
      h.rect.class("avatar-tile").attrs({ width: String(GRID), height: String(GRID) }),
      CELLS.flatMap((row) =>
        CELLS.map((column) =>
          filled(picture, row, column)
            ? h.rect
                .key(`${row}.${column}`)
                .class("avatar-cell")
                .attrs({ x: String(0.5 + column), y: String(0.5 + row), width: "1", height: "1" })
            : null,
        ),
      ),
    );
});
