import { view } from "@lemma/web";
import type { FileIconProps } from "@lemma/look";
import { Icon } from "@lemma/look";

/** The default `file-icon` part: the plain `file` and `folder` icons, whatever the type. */
export const PlainFileIcon = view<FileIconProps>("PlainFileIcon", (h, props) =>
  Icon(h, { name: props.kind === "directory" ? "folder" : "file", class: props.class ?? "" }),
);
