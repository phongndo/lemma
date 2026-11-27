import { local, peek, view } from "@lemma/web";
import { providerBrand } from "@lemma/llm/web";
import { svgSource } from "@lemma/look";
import type { ProviderLogoProps } from "@lemma/llm/web";

/**
 * A provider's logo, drawn on whatever is behind it: its brand mark (per
 * theme where the brand has two), a custom provider's own SVG, else its
 * initial. Sized by `.provider-mark`.
 */
export const ProviderLogo = view<ProviderLogoProps>("ProviderLogo", (h, props, model) => {
  const logo = providerBrand(props.id).logo;
  // A custom provider's file, encoded once rather than on each draw.
  const encoded = local<{ svg?: string | undefined; src?: string | undefined }>(model, "custom", () => ({}));
  const cache = peek(encoded);
  if (cache.svg !== props.custom) {
    cache.svg = props.custom;
    cache.src = props.custom === undefined ? undefined : svgSource(props.custom);
  }
  const custom = cache.src;
  const mono = logo !== undefined && "mono" in logo ? logo.mono : undefined;
  const files = logo !== undefined && "light" in logo ? logo : undefined;
  const mark = () => {
    // A custom provider's own file: an image, so nothing in it runs.
    if (custom) return h.img.attrs({ class: "provider-logo", src: custom, alt: "" });
    // A bundled SVG file, not host data.
    if (mono) return h.span.class("provider-logo").prop("innerHTML", mono);
    if (files)
      return [
        h.img
          .key("light")
          .class("provider-logo", files.dark !== undefined && "logo-light")
          .attrs({ src: files.light, alt: "" }),
        files.dark ? h.img.key("dark").class("provider-logo logo-dark").attrs({ src: files.dark, alt: "" }) : null,
      ];
    return h.span.class("provider-initial").children(props.name.slice(0, 1).toUpperCase());
  };
  return h.span.class("provider-mark").attr("aria-hidden", "true").children(mark());
});
