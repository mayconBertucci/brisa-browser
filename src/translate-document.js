(() => {
  globalThis.brisaPageTranslation?.restore();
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
    attributeFilter: ["hidden", "aria-hidden", "class", "style", "translate", "contenteditable"],
  });

  function collect() {
    if (pending.length || (walker && !walker.currentNode.isConnected)) {
      walker = null;
      dirty = true;
    }
    if (dirty) {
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

    pending = [];
    let bytes = 0;
    if (walker) {
      for (let scanned = 0; scanned < 4_000 && pending.length < 450; scanned++) {
        const previous = walker.currentNode;
        const node = walker.nextNode();
        if (!node) {
          walker = null;
          break;
        }
        const original = node.data;
        if (original.length > 30_000 || seen.get(node) === original ||
            !/\p{Letter}/u.test(original) || !eligible(node)) continue;
        const size = JSON.stringify(original).length * 3 + 1;
        if (bytes + size > 120_000) {
          walker.currentNode = previous;
          break;
        }
        pending.push({ node, original });
        bytes += size;
      }
    }
    const language = (root.lang ||
      document.querySelector('meta[http-equiv="content-language" i]')?.content || "")
      .trim().toLowerCase().split(/[-_,]/u)[0].slice(0, 8);
    return { language, text: pending.map(({ original }) => original), more: Boolean(walker) };
  }

  globalThis.brisaPageTranslation = {
    collect,
    apply(translations) {
      if (!Array.isArray(translations) || translations.length !== pending.length) return false;
      pending.forEach(({ node, original }, index) => {
        if (node.data !== original || !eligible(node)) return;
        const translation = translations[index];
        if (translation !== original) {
          applied.set(node, { original, translation });
          node.data = translation;
        }
        seen.set(node, translation);
      });
      pending = [];
      return true;
    },
    restore() {
      observer.disconnect();
      for (const [node, { original, translation }] of applied) {
        if (node.data === translation) node.data = original;
      }
      delete globalThis.brisaPageTranslation;
    },
  };
  return collect();
})();
