(() => {
  const root = document.documentElement;
  const skipped = "script,style,textarea,select,input,pre,code,svg,math,[contenteditable],[translate=no],.notranslate,[hidden],[aria-hidden=true]";
  const seen = new WeakMap();
  const applied = new Map();
  const range = document.createRange();
  let pending = [];
  let walker = null;
  let dirty = true;

  const eligible = node => {
    const parent = node.parentElement;
    if (!parent || !node.isConnected || parent.closest(skipped) ||
        getComputedStyle(parent).visibility !== "visible") return false;
    range.selectNodeContents(node);
    return range.getClientRects().length > 0;
  };

  const observer = new MutationObserver(records => {
    if (records.some(({ type, target }) =>
      type !== "characterData" || applied.get(target)?.translation !== target.data
    )) dirty = true;
  });
  observer.observe(root, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "class", "style", "translate", "contenteditable", "lang"],
  });

  function collect(selection = false) {
    if (pending.length || (walker && !walker.currentNode.isConnected)) {
      walker = null;
      dirty = true;
    }
    const selected = selection ? document.getSelection() : null;
    const picked = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null;
    pending = [];
    if (!selection && dirty) {
      for (const [node, { original, translation }] of applied) {
        if (node.data !== translation || !node.isConnected) {
          if (node.data === translation) node.data = original;
          seen.delete(node);
          applied.delete(node);
        }
      }
      if (!walker) {
        walker = document.createTreeWalker(document.body ?? root, NodeFilter.SHOW_TEXT);
        dirty = false;
      }
    }

    const language = (root.lang ||
      document.querySelector('meta[http-equiv="content-language" i]')?.content || "");
    const text = [];
    const scope = picked?.commonAncestorContainer;
    const scan = scope ? document.createTreeWalker(scope, NodeFilter.SHOW_TEXT) : walker;
    let overflow = false;
    let bytes = 0;
    if (scan && (!selection || picked)) {
      let previous = scan.currentNode;
      let scanned = 0;
      let node = scope?.nodeType === Node.TEXT_NODE ? scope : scan.nextNode();
      while (node) {
        if (++scanned > 4_000) {
          if (selection) overflow = true;
          else scan.currentNode = previous;
          break;
        }
        const original = node.data;
        if ((!picked || picked.intersectsNode(node)) &&
            (selection || seen.get(node) !== original) && /\p{Letter}/u.test(original) && eligible(node)) {
          const start = node === picked?.startContainer ? picked.startOffset : 0;
          const end = node === picked?.endContainer ? picked.endOffset : original.length;
          const phrase = original.slice(start, end);
          const hint = (node.parentElement.closest("[lang]")?.lang || language)
            .trim().toLowerCase().split(/[-_,]/u)[0].slice(0, 8);
          const size = JSON.stringify(phrase).length * 3 + 40;
          if (/\p{Letter}/u.test(phrase) && size <= 120_000) {
            if (text.length >= 450 || bytes + size > 120_000) {
              if (selection) overflow = true;
              // Revisit this text node at the start of the next page batch.
              else scan.currentNode = previous;
              break;
            }
            text.push({ text: phrase, language: hint });
            pending.push({ node, original, start, end });
            bytes += size;
          } else if (selection && size > 120_000) {
            overflow = true;
            break;
          }
        }
        previous = node;
        node = scan.nextNode();
      }
      if (!selection && !node) walker = null;
    }
    if (overflow) pending = [];
    return { text: overflow ? [] : text, more: !selection && Boolean(walker), overflow };
  }

  globalThis.brisaPageTranslation = {
    collect,
    apply(translations, selection) {
      if (!Array.isArray(translations) || translations.length !== pending.length) return false;
      pending.forEach(({ node, original, start, end }, index) => {
        if (node.data !== original || !eligible(node)) return;
        const translation = original.slice(0, start) + translations[index] + original.slice(end);
        if (translation !== original) {
          const earlier = applied.get(node);
          const initial = earlier?.translation === original ? earlier.original : original;
          applied.set(node, { original: initial, translation });
          node.data = translation;
        }
        if (!selection) seen.set(node, translation);
      });
      pending = [];
      return true;
    },
    discard() {
      if (pending.length) dirty = true;
      pending = [];
    },
    restore() {
      observer.disconnect();
      for (const [node, { original, translation }] of applied) {
        if (node.data === translation) node.data = original;
      }
      delete globalThis.brisaPageTranslation;
    },
  };
})();
