import { currentSlots, island, local, peek, ref, view } from "@lemma/web";
import type { Island, SlotItem } from "@lemma/web";
import { copyText } from "@lemma/web/clipboard";
import { codePlaces, createBlockLexer, CodeBlocks, Icon } from "@lemma/look";
import type { CodeBlock, CodeBlockRenderer, IconName, MarkdownBlock, MarkdownProps } from "@lemma/look";
import { errorMessage } from "@lemma/contracts";

/**
 * A code block's button's icon: the icon part, drawn into the button the block
 * builds as plain DOM (`island`), so it follows a replacement. Each button
 * keeps one, changed as its icon changes, and disposed with its block.
 */
const ButtonIcon = view<{ readonly name: IconName }>("MarkdownButtonIcon", (h, props) => Icon(h, { name: props.name }));

/**
 * Builds a fenced code block as plain DOM: the code as text, a copy button, and
 * whatever the first matching renderer makes of it. Its buttons' icons are
 * islands of the icon part, disposed by `release`.
 */
const codeBlock = (block: CodeBlock, renderers: readonly CodeBlockRenderer[]): { readonly node: HTMLElement; readonly release: () => void } => {
  const icons = new Map<HTMLButtonElement, Island<{ readonly name: IconName }>>();
  let released = false;

  /** Sets an icon button's icon and the name its tooltip and screen readers give. */
  const label = (element: HTMLButtonElement, name: string, icon: IconName): void => {
    if (released) return;
    const drawn = icons.get(element);
    if (drawn === undefined) icons.set(element, island(ButtonIcon, { name: icon }, element));
    else drawn.update({ name: icon });
    element.setAttribute("aria-label", name);
    element.dataset.tip = name;
  };

  const button = (name: string, icon: IconName, className: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = className;
    label(element, name, icon);
    element.addEventListener("click", () => onClick(element));
    return element;
  };

  const wrap = document.createElement("div");
  wrap.className = "code-block";
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = block.code;
  pre.append(code);
  const tools = document.createElement("div");
  tools.className = "code-tools";
  if (block.lang !== "") {
    const lang = document.createElement("span");
    lang.className = "code-lang";
    lang.textContent = block.lang;
    tools.append(lang);
  }
  tools.append(
    button("Copy code", "copy", "copy-code", (element) => {
      void copyText(block.code).then((ok) => {
        if (ok) label(element, "Copied", "check");
        else label(element, "Copy failed", "x");
        setTimeout(() => label(element, "Copy code", "copy"), 1200);
      });
    }),
  );
  wrap.append(pre, tools);

  // The first matching renderer fills the block: in place of the code, or for a preview, beside it behind a toggle.
  const renderer = renderers.find((candidate) => {
    try {
      return candidate.match(block.lang);
    } catch (error) {
      // Its plugin's fault, not this part's: it leaves the slot after this draw, and the next draw renders without it.
      queueMicrotask(() => currentSlots()?.fail(CodeBlocks, candidate as SlotItem<CodeBlockRenderer>, error));
      return false;
    }
  });
  if (renderer !== undefined) {
    const target = document.createElement("div");
    target.className = renderer.preview ? "code-preview" : "code-render";
    const show = () => {
      if (released || !target.hasChildNodes()) return;
      if (!renderer.preview) return pre.replaceWith(target);
      pre.hidden = true;
      wrap.insertBefore(target, pre);
      // Beside the copy button: the language label stays first, the buttons together after it.
      tools.insertBefore(
        button("Show source", "code", "code-toggle", (toggle) => {
          const source = !target.hidden;
          target.hidden = source;
          pre.hidden = !source;
          if (source) label(toggle, "Show preview", "image");
          else label(toggle, "Show source", "code");
        }),
        tools.querySelector(".copy-code"),
      );
    };
    const fail = (error: unknown) => {
      const note = document.createElement("span");
      note.className = "code-error";
      note.textContent = "Not rendered";
      note.dataset.tip = errorMessage(error);
      tools.prepend(note);
    };
    try {
      const pending = renderer.render(block, target);
      if (pending === undefined) show();
      else pending.then(show, fail);
    } catch (error) {
      fail(error);
    }
  }
  return {
    node: wrap,
    release: () => {
      released = true;
      for (const drawn of icons.values()) drawn.dispose();
      icons.clear();
    },
  };
};

/** While streaming, code whose fence has not closed is incomplete; afterwards every block is whole. */
const settled = (block: MarkdownBlock): MarkdownBlock => {
  if (block.kind === "code") return block.complete ? block : { ...block, complete: true, key: `c${block.key.slice(1)}` };
  if (block.code.every((code) => code.complete)) return block;
  return { ...block, key: `${block.key}\u0000complete`, code: block.code.map((code) => ({ ...code, complete: true })) };
};

const sameRenderers = (a: readonly CodeBlockRenderer[], b: readonly CodeBlockRenderer[]) =>
  a.length === b.length && a.every((renderer, index) => renderer === b[index]);

interface Input {
  readonly text: string;
  readonly streaming: boolean;
  readonly renderers: readonly CodeBlockRenderer[];
}

/** One markdown element's blocks: what `sync` keeps of what it last drew, block by block. */
const blocksOf = () => {
  const lex = createBlockLexer();
  let element: HTMLElement | undefined;
  let applied: Input | undefined;
  let wanted: Input | undefined;
  let mounted: { readonly key: string; readonly nodes: readonly ChildNode[]; readonly release: () => void }[] = [];
  let renderedWith: readonly CodeBlockRenderer[] = [];
  const unmount = (blocks: typeof mounted) => {
    for (const block of blocks) {
      block.release();
      for (const node of block.nodes) node.remove();
    }
  };
  const sync = () => {
    const input = wanted;
    if (element === undefined || input === undefined || input === applied) return;
    applied = input;
    const { renderers, streaming } = input;
    // A renderer added or removed changes how code looks: render every block again.
    const same = sameRenderers(renderers, renderedWith);
    if (!same) renderedWith = renderers;
    const lexed = lex(input.text);
    const blocks = streaming ? lexed : lexed.map(settled);
    let kept = 0;
    if (same) while (kept < mounted.length && kept < blocks.length && mounted[kept]!.key === blocks[kept]!.key) kept++;
    unmount(mounted.splice(kept));
    for (const block of blocks.slice(kept)) {
      if (block.kind === "code") {
        const { node, release } = codeBlock(block, renderers);
        mounted.push({ key: block.key, nodes: [node], release });
        element.append(node);
        continue;
      }
      const template = document.createElement("template");
      template.innerHTML = block.html();
      const releases: (() => void)[] = [];
      for (const [place, index] of codePlaces(template.content)) {
        const code = block.code[index];
        if (code === undefined) continue;
        const { node, release } = codeBlock(code, renderers);
        place.replaceWith(node);
        releases.push(release);
      }
      mounted.push({ key: block.key, nodes: [...template.content.childNodes], release: () => releases.forEach((release) => release()) });
      element.append(template.content);
    }
  };
  return {
    /** What the latest draw wants shown: drawn now when the element is there, else once it is. */
    want: (input: Input) => {
      const last = wanted;
      if (last !== undefined && last.text === input.text && last.streaming === input.streaming && sameRenderers(last.renderers, input.renderers)) return;
      wanted = input;
      sync();
    },
    attach: (node: HTMLElement) => {
      element = node;
      sync();
      return () => {
        for (const block of mounted) block.release();
        mounted = [];
        element = undefined;
        applied = undefined;
      };
    },
  };
};

/**
 * The default `markdown` part: sanitized markdown. Fenced code renders
 * through the `markdown.code` slot's renderers and has a copy button. Blocks whose source is
 * unchanged keep their DOM, so a streaming message re-renders only its tail
 * and a selection in earlier text survives. While `streaming`, a code block
 * whose fence has not closed is incomplete; afterwards every block is whole.
 * Its blocks are plain DOM in its element, which the view leaves to them: each
 * draw hands them what it wants shown, and a renderer added or removed draws it
 * again, as it reads the slot.
 */
export const Markdown = view<MarkdownProps>("Markdown", (h, props, model) => {
  const blocks = peek(local(model, "blocks", blocksOf));
  const renderers = currentSlots()?.list(CodeBlocks) ?? [];
  blocks.want({ text: props.text, streaming: props.streaming === true, renderers });
  return h.div.class(`md ${props.class ?? ""}`).onMount(ref<HTMLDivElement>(blocks.attach));
});
